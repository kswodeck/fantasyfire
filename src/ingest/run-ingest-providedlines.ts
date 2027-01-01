// src/ingest/run-ingest-providedlines.ts
//
// Pull REAL prop lines into the ProvidedLine table, so the board / player pages can
// show the number users actually see instead of our computed median line. Sources:
//   • prizepicks, underdog  — direct scrapers (prizepicks.ts / underdog.ts)
//   • sleeper, pick6        — direct scrapers (sleeper.ts / pick6.ts) carrying each
//                             book's payout multipliers + alternate-line ladders
//   • rotowire              — public picks aggregator (rotowire.ts) that adds RT Sports
//                             + sportsbooks in one call, each fanned out to its own
//                             `source`.
//
//   pnpm ingest:providedlines   (runs on the cloud cron — ingest-providedlines.yml)
//
// These are UNOFFICIAL public endpoints (ToS gray area, no SLA) but all reachable
// directly from GitHub Actions — no proxy. The web app only PREFERS these lines when
// PROVIDED_LINES_ENABLED=true, so ingesting alone never changes what's rendered.
import 'dotenv/config';
import { db } from '../lib/db';
import { recordIngestRun, recordUnit } from './ingestRun';
import { withDbRetry, isStatementTimeout } from './dbRetry';
import { fetchPrizePicksLines } from './prizepicks';
import { fetchUnderdogLines } from './underdog';
import { fetchSleeperLines } from './sleeper';
import { fetchPick6Lines } from './pick6';
import { fetchRotowireLines } from './rotowire';
import { pMap } from './mlb';
import type { ProvidedLineRow } from './providedTypes';
import {
  staleRows,
  normalizeClubName,
  droughtFailure,
  dedupeUpsertRows,
  buildUpsertChunk,
  writeInShrinkingChunks,
  selectBackupRows,
  UPSERT_CHUNK,
  RETIRED_SOURCE_TAGS,
  type RowKey,
} from './providedSync';
import { normalizeName } from '../lib/slate';
import { SPORT_LIST, type Sport } from '../lib/sports';
import { shouldIngest } from '../lib/seasonWindow';
import { isPropStat } from '../lib/propStats';
import { SITE } from '../lib/site';
import { submitRevalidate } from '../lib/revalidate';
import { bookAlert, bookJob, BOOK_FEEDS, DOWN_AFTER, type BookFeed } from '../lib/bookHealth';
import { sourceLabel } from '../lib/providedSources';
import { postToDiscordWebhook } from '../lib/social/discord';

const SOURCES: Array<{ id: BookFeed; fetch: () => Promise<ProvidedLineRow[]> }> = [
  { id: 'prizepicks', fetch: fetchPrizePicksLines },
  { id: 'underdog', fetch: fetchUnderdogLines },
  // Sleeper + DK Pick6 scraped DIRECTLY (not via RotoWire) so we get their exact payout
  // multipliers / alternate-line ladders — RotoWire only exposes the line + odds.
  { id: 'sleeper', fetch: fetchSleeperLines },
  { id: 'pick6', fetch: fetchPick6Lines },
  // RotoWire aggregator — one public, proxy-free call returns rows for the remaining
  // books (RT Sports + sportsbooks). Each row carries its own `source`. It also returns
  // standard lines for Underdog and Pick6, flagged `backup` and used only while the
  // direct scraper for that book is down.
  { id: 'rotowire', fetch: fetchRotowireLines },
];

/** name → playerId for a sport, with collisions collapsed to null so we never guess. */
async function playerIndex(sport: Sport): Promise<Map<string, number | null>> {
  const players = await withDbRetry(
    () =>
      db.player.findMany({
        where: { sport },
        select: { id: true, firstName: true, lastName: true },
      }),
    `playerIndex(${sport})`,
  );
  const map = new Map<string, number | null>();
  for (const p of players) {
    const key = normalizeName(`${p.firstName} ${p.lastName}`);
    map.set(key, map.has(key) ? null : p.id); // second sighting → ambiguous
  }
  return map;
}

interface FeedHistory {
  /** Consecutive failures before this run. */
  priorFailures: number;
  lastGood: Date | null;
}

/** Each feed's record so far. Best-effort: without it nothing counts as down yet, so
 *  the run behaves exactly as it did before backups existed. */
async function feedHistories(): Promise<Map<BookFeed, FeedHistory>> {
  const out = new Map<BookFeed, FeedHistory>();
  await pMap(
    [...BOOK_FEEDS],
    async (feed) => {
      try {
        const job = bookJob(feed);
        const good = await withDbRetry(
          () =>
            db.ingestRun.findFirst({
              where: { job, status: 'success' },
              orderBy: { startedAt: 'desc' },
              select: { startedAt: true },
            }),
          `last good ${feed}`,
        );
        const priorFailures = await withDbRetry(
          () =>
            db.ingestRun.count({
              where: { job, status: 'failure', ...(good ? { startedAt: { gt: good.startedAt } } : {}) },
            }),
          `failures ${feed}`,
        );
        out.set(feed, { priorFailures, lastGood: good?.startedAt ?? null });
      } catch (e) {
        console.warn(`[providedlines:${feed}] could not read its history: ${(e as Error).message}`);
      }
    },
    3,
  );
  return out;
}

/** Record every feed's result and tell the owner when one goes down or comes back. */
async function reportFeeds(
  startedAt: Date,
  histories: Map<BookFeed, FeedHistory>,
  results: Map<BookFeed, { error: string | null; rows: number }>,
): Promise<void> {
  const alerts: string[] = [];
  for (const [feed, { error, rows }] of results) {
    await recordUnit(bookJob(feed), startedAt, { rowsWritten: rows, error });
    const history = histories.get(feed);
    if (!history) continue;
    const label = feed === 'rotowire' ? 'RotoWire (RT Sports + sportsbooks)' : sourceLabel(feed);
    const alert = bookAlert({ label, ...history, error, backupRows: error === null ? 0 : rows });
    if (alert) alerts.push(alert);
  }
  if (alerts.length === 0) return;
  for (const a of alerts) console.log(`[providedlines] alert: ${a}`);
  const webhook = process.env.DISCORD_CONTENT_PACK_WEBHOOK_URL;
  if (!webhook) {
    console.warn('[providedlines] DISCORD_CONTENT_PACK_WEBHOOK_URL is not set — alert only logged.');
    return;
  }
  try {
    await postToDiscordWebhook(webhook, { content: `${alerts.join('\n\n')}\n\n${SITE.url}/status`.slice(0, 2000) });
  } catch (e) {
    console.warn(`[providedlines] could not post the alert: ${(e as Error).message}`);
  }
}

async function main(): Promise<number> {
  const startedAt = new Date();
  let rows: ProvidedLineRow[] = [];
  const fetched = new Map<string, number>();
  const failed = new Map<string, string>();
  // Scraped CONCURRENTLY: five independent endpoints on five different hosts, so the
  // run costs the slowest source rather than their sum. Sequentially this stacked to
  // ~9.5 min and brushed the workflow's 10-minute timeout — runs were being killed at
  // the boundary (some after the work had actually finished) and every one of those
  // minutes is billed. `allSettled`, not `all`, so one dead book still can't take the
  // others down; the per-source failure bookkeeping below is unchanged.
  const [settled, histories] = await Promise.all([
    Promise.allSettled(SOURCES.map((s) => s.fetch())),
    feedHistories(),
  ]);
  settled.forEach((res, i) => {
    const s = SOURCES[i];
    if (res.status === 'fulfilled') {
      const own = res.value.filter((r) => !r.backup).length;
      fetched.set(s.id, own);
      console.log(`[providedlines:${s.id}] fetched ${own} mapped lines`);
      // Appended in a loop, not `push(...res.value)`: spreading pushes every element
      // onto the argument stack, which caps out around 125k args on this Node before
      // it throws RangeError. A multi-sport board is comfortably under that today, so
      // this is headroom rather than a live bug — but the loop costs nothing and the
      // board only grows as sports and books are added.
      for (const r of res.value) rows.push(r);
    } else {
      const msg = (res.reason as Error)?.message ?? String(res.reason);
      failed.set(s.id, msg);
      console.warn(`[providedlines:${s.id}] fetch failed: ${msg}`);
    }
  });
  // The per-source scoreboard, logged BEFORE any early return. The old code only
  // printed per-source counts in the final summary, which the no-rows path returned
  // past — so the one run you most needed to read said nothing about which book
  // broke. A source at 0 that did NOT fail is a book with a genuinely empty board.
  console.log(
    `[providedlines] source scoreboard: ` +
      SOURCES.map((s) => `${s.id}=${failed.has(s.id) ? 'FAILED' : (fetched.get(s.id) ?? 0)}`).join(', '),
  );

  // A book whose own scraper has now failed DOWN_AFTER runs in a row takes RotoWire's
  // lines for it; for every other book those rows are dropped.
  const down = new Set(
    [...failed.keys()].filter(
      (id) => (histories.get(id as BookFeed)?.priorFailures ?? 0) + 1 >= DOWN_AFTER,
    ),
  );
  rows = selectBackupRows(rows, down);
  const backupRows = new Map<string, number>();
  for (const r of rows) if (r.backup) backupRows.set(r.source, (backupRows.get(r.source) ?? 0) + 1);
  for (const [source, n] of backupRows) {
    console.warn(`[providedlines:${source}] still down — using ${n} standard lines from RotoWire.`);
  }
  await reportFeeds(
    startedAt,
    histories,
    new Map(
      SOURCES.map(({ id }) => {
        const error = failed.get(id) ?? null;
        return [id, { error, rows: (error === null ? fetched.get(id) : backupRows.get(id)) ?? 0 }];
      }),
    ),
  );

  // Drop off-season sports. The books post season-long futures months out (NFL
  // props in June), and we have no current-season game logs to project them from —
  // so they'd render as a board full of lines with no FireFactor behind them.
  const offSeason = new Set(rows.map((r) => r.sport).filter((s) => !shouldIngest(s)));
  if (offSeason.size) {
    const before = rows.length;
    // Rebind rather than truncate-and-respread: identical result, and it drops the
    // second pass that pushed the whole kept board back through the argument stack.
    rows = rows.filter((r) => !offSeason.has(r.sport));
    console.log(
      `[providedlines] dropped ${before - rows.length} off-season lines ` +
        `(${[...offSeason].join(', ')})`,
    );
  }
  if (rows.length === 0) {
    const drought = droughtFailure(SPORT_LIST.filter((s) => shouldIngest(s)), failed);
    if (drought) throw new Error(drought);
    console.log('[providedlines] no lines fetched — every sport is off-season, nothing to write.');
    return 0;
  }

  // Per-sport name→id index (built once). One independent query per sport, so they
  // go out together rather than one-after-another — an evening slate spans up to
  // eight sports, which was eight serial round trips to a remote pooler for nothing.
  const sportsInPlay = [...new Set(rows.map((r) => r.sport))];
  const indexBySport = new Map<Sport, Map<string, number | null>>(
    await pMap(sportsInPlay, async (sport) => [sport, await playerIndex(sport)] as const, 4),
  );

  // MLS rows come from COMBINED soccer feeds (PP folds MLS/NWSL/EPL/… into one
  // SOCCER league), so name matching alone could attach another competition's
  // same-named player to ours. Gate: an MLS row must carry a club that matches an
  // MLS team of ours — rows without a club, or from any other competition, drop.
  const mlsClubs = new Set<string>();
  if (rows.some((r) => r.sport === 'mls')) {
    const teams = await withDbRetry(
      () => db.team.findMany({ where: { sport: 'mls' }, select: { name: true } }),
      'teamIndex(mls)',
    );
    for (const t of teams) mlsClubs.add(normalizeClubName(t.name));
  }

  type Resolved = {
    sport: Sport;
    playerId: number;
    stat: string;
    source: string;
    gameDate: Date;
    line: number;
    overOdds: number | null;
    underOdds: number | null;
    oddsType: string;
    multiplier: number | null;
  };

  let unmatched = 0;
  let clubRejected = 0;
  const resolved: Resolved[] = [];
  const perSource = new Map<string, number>();
  for (const r of rows) {
    if (r.sport === 'mls') {
      const club = r.externalTeamName ? normalizeClubName(r.externalTeamName) : '';
      if (!club || !mlsClubs.has(club)) {
        clubRejected++; // another competition (NWSL/EPL/…) or no club context
        continue;
      }
    }
    const playerId = indexBySport.get(r.sport)?.get(normalizeName(r.externalPlayerName));
    if (!playerId) {
      unmatched++;
      continue;
    }
    perSource.set(r.source, (perSource.get(r.source) ?? 0) + 1);
    resolved.push({
      sport: r.sport,
      playerId,
      stat: r.stat,
      source: r.source,
      gameDate: r.gameDate,
      line: r.line,
      overOdds: r.overOdds ?? null,
      underOdds: r.underOdds ?? null,
      // The column is NOT NULL (part of the unique key): books with no variant
      // concept store 'standard', which the app treats as the plain line.
      oddsType: r.oddsType ?? 'standard',
      multiplier: r.multiplier ?? null,
    });
  }

  // Which player+stat lines actually MOVED this run — computed against the current
  // rows BEFORE we overwrite them, so on-demand revalidation touches only the pages
  // whose number changed (the whole point: don't regenerate identical HTML).
  const changed = await changedPlayerStats(resolved);

  // BULK upsert. Prisma has no multi-row upsert, so this was one `providedLine
  // .upsert()` per line — a round trip each, run in waves of 20 against a remote
  // transaction pooler. On a full evening slate that is thousands of sequential
  // waves and it dominated the job's wall clock, which is what the billed Actions
  // minute is actually measuring. One `INSERT … ON CONFLICT DO UPDATE` per 1000
  // rows collapses the same work into a handful of statements.
  //
  // Rows are keyed by line AND oddsType, so a source's variant rungs (PrizePicks
  // demon/goblin, Underdog alternates) coexist instead of overwriting the standard
  // line — even when a variant shares the standard line's number.
  //
  // Deduped last-wins before writing — see dedupeUpsertRows for why Postgres makes
  // that mandatory rather than cosmetic. The SQL assembly is pure and unit-tested in
  // providedSync.ts; only the execution loop lives here.
  const toWrite = dedupeUpsertRows(resolved);
  const collapsed = resolved.length - toWrite.length;
  const fetchedAt = new Date();
  // Connection blips are retried inside each write; a statement TIMEOUT falls through
  // withDbRetry untouched and is handled by the loop, which re-sends the same rows as
  // smaller statements. See writeInShrinkingChunks for why shrinking beats retrying.
  const write = await writeInShrinkingChunks(
    toWrite,
    (chunk) => {
      const { sql, values } = buildUpsertChunk(chunk, fetchedAt);
      return withDbRetry(() => db.$executeRawUnsafe(sql, ...values), `upsert ${chunk.length} rows`);
    },
    {
      isTimeout: isStatementTimeout,
      onShrink: ({ from, to, atRow }) =>
        console.warn(
          `[providedlines] a ${from}-row upsert hit statement_timeout at row ${atRow} of ` +
            `${toWrite.length} — the database is running slow; resending as ${to}-row statements.`,
        ),
    },
  );
  if (write.finalChunk < UPSERT_CHUNK) {
    console.warn(
      `[providedlines] write phase finished at ${write.finalChunk}-row statements ` +
        `(${write.statements} total) after shrinking — the database was degraded this run.`,
    );
  }

  // Authoritative sync: a successful scrape returns a source's ENTIRE current board for
  // a slate, so any stored row for that (source, sport, gameDate) we did NOT just write
  // is a line the book no longer offers — dropped (scratch, news, board tightening) or
  // re-classified under a different oddsType — and is deleted so the site stops showing
  // it. We only touch slates we actually fetched (a failed source contributes no rows →
  // no deletes), and a suspiciously thin slate falls back to the narrow
  // re-classification-only prune (see providedSync.ts), so a half-broken scraper can't
  // erase a valid board.
  // Deduped rows, deliberately — not `resolved`. staleRows() switches from the narrow
  // thin-board prune to the destructive authoritative one at AUTHORITATIVE_MIN_ROWS
  // written rows, so counting the same rung twice could carry a genuinely thin board
  // over that line and let it delete every stored row it failed to re-fetch — the
  // exact "half-broken scraper erases a valid board" case the threshold exists to
  // stop. The distinct-key count is the honest board size.
  const pruned = await pruneStaleRows(toWrite);

  // Retired tag vocabularies (see RETIRED_SOURCE_TAGS): rows tagged with a kind a
  // source's scraper no longer emits are definitionally stale, and the slate-scoped
  // prune above can't reach them on past game days that are never re-fetched but
  // still sit inside the read windows. Swept every run — indexed, idempotent, and
  // empty once the backlog clears.
  const retired = await sweepRetiredTags();

  const summary = [...perSource.entries()].map(([s, n]) => `${s}=${n}`).join(', ');
  console.log(
    `[providedlines] upserted ${toWrite.length} (${summary}); ${unmatched} skipped; ${clubRejected} non-MLS soccer row(s) club-gated; ` +
      `${collapsed} duplicate key(s) collapsed; ${pruned.removed} stale + ${retired.removed} retired-tag row(s) removed.`,
  );
  // A PARTIAL failure is loud but not fatal. These books rate-limit and blip
  // constantly (hence the 429 backoff in prizepicks.ts), and this job runs ~35×/day
  // — failing the run on any single blip would train the owner to ignore a red
  // ingest, which is exactly how the total outage went unnoticed. The drought check
  // above is the one unambiguous, actionable signal, so it alone fails the job.
  if (failed.size) {
    console.warn(
      `[providedlines] ${failed.size} of ${SOURCES.length} sources failed this run — ` +
        `${[...failed.keys()].join(', ')}. Lines from the rest were still written; a book ` +
        "stays on the site for 3 days after its last good scrape (the board's recency " +
        'window). A book that keeps failing alerts Discord and shows on /status.',
    );
  }

  // Revalidate the changed pages — best-effort, only when the site actually shows
  // these lines (PROVIDED_LINES_ENABLED). Removed lines count as changes too: the
  // player page's static HTML must stop showing a rung the book pulled.
  for (const key of pruned.changedKeys) changed.add(key);
  for (const key of retired.changedKeys) changed.add(key);
  await revalidateChanged(changed);

  return toWrite.length;
}

/** Delete rows whose oddsType a source's scraper has retired (RETIRED_SOURCE_TAGS).
 *  Best-effort: a failure is logged, never fatal. Returns the count plus the
 *  `${sport}|${playerId}|${stat}` keys of removed rows for revalidation. */
async function sweepRetiredTags(): Promise<{ removed: number; changedKeys: Set<string> }> {
  const changedKeys = new Set<string>();
  let removed = 0;
  // One independent scan+delete per retired source, run together instead of in
  // series. Normally every one of these comes back empty (the backlog is cleared),
  // so this is pure round-trip latency on the critical path of every single run.
  const perSource = await pMap(
    Object.entries(RETIRED_SOURCE_TAGS),
    async ([source, tags]) => {
      try {
        const where = { source, oddsType: { in: [...tags] } };
        const stale = await withDbRetry(
          () => db.providedLine.findMany({ where, select: { sport: true, playerId: true, stat: true } }),
          `retired-tag scan ${source}`,
        );
        if (stale.length === 0) return null;
        await withDbRetry(
          () => db.providedLine.deleteMany({ where }),
          `retired-tag delete ${source}`,
        );
        return stale;
      } catch (e) {
        console.warn(`[providedlines] retired-tag sweep failed for ${source}: ${(e as Error).message}`);
        return null;
      }
    },
    4,
  );
  for (const stale of perSource) {
    if (!stale) continue;
    for (const r of stale) changedKeys.add(`${r.sport}|${r.playerId}|${r.stat}`);
    removed += stale.length;
  }
  return { removed, changedKeys };
}

/**
 * Delete the stored rows of each fetched slate that this run proved stale — the
 * decision logic lives in providedSync.ts (pure, unit-tested): full boards sync
 * authoritatively, thin boards only prune re-classifications. Best-effort per
 * slate; a failure is logged, never fatal. Returns the count plus the
 * `${sport}|${playerId}|${stat}` keys of removed rows for revalidation.
 */
async function pruneStaleRows(
  resolved: Array<{
    sport: Sport;
    playerId: number;
    stat: string;
    source: string;
    gameDate: Date;
    line: number;
    oddsType: string;
  }>,
): Promise<{ removed: number; changedKeys: Set<string> }> {
  const changedKeys = new Set<string>();
  if (resolved.length === 0) return { removed: 0, changedKeys };

  // Group this run's writes per slate (source, sport, gameDate).
  const writtenBySlate = new Map<string, RowKey[]>();
  const slates = new Map<string, { source: string; sport: Sport; gameDate: Date }>();
  for (const d of resolved) {
    const slate = `${d.source}|${d.sport}|${d.gameDate.getTime()}`;
    if (!slates.has(slate)) slates.set(slate, { source: d.source, sport: d.sport, gameDate: d.gameDate });
    let written = writtenBySlate.get(slate);
    if (!written) writtenBySlate.set(slate, (written = []));
    written.push({ playerId: d.playerId, stat: d.stat, line: d.line, oddsType: d.oddsType });
  }

  // Slates are independent, so they are swept with bounded concurrency rather than
  // one after another. A full evening can span ~5 sources × 8 sports × a few game
  // days — well over a hundred serial scan+delete round trips, all of them waiting
  // on network rather than work. The cap keeps us from opening more pooler
  // connections than the transaction pooler will hand out; each slate keeps its own
  // try/catch so one bad slate still cannot fail the run.
  let removed = 0;
  const perSlate = await pMap(
    [...slates.entries()],
    async ([slate, { source, sport, gameDate }]) => {
      try {
        const existing = await withDbRetry(
          () =>
            db.providedLine.findMany({
              where: { source, sport, gameDate },
              select: { id: true, playerId: true, stat: true, line: true, oddsType: true },
            }),
          `stale scan ${slate}`,
        );
        const stale = staleRows(existing, writtenBySlate.get(slate)!);
        const staleIds = stale.map((e) => e.id);
        for (let i = 0; i < staleIds.length; i += 200) {
          const chunk = staleIds.slice(i, i + 200);
          await withDbRetry(
            () => db.providedLine.deleteMany({ where: { id: { in: chunk } } }),
            `stale delete ${slate}`,
          );
        }
        return { stale, sport, count: staleIds.length };
      } catch (e) {
        console.warn(`[providedlines] stale prune failed for ${slate}: ${(e as Error).message}`);
        return null;
      }
    },
    6,
  );
  for (const r of perSlate) {
    if (!r) continue;
    for (const e of r.stale) changedKeys.add(`${r.sport}|${e.playerId}|${e.stat}`);
    removed += r.count;
  }
  return { removed, changedKeys };
}

/**
 * Set of `${sport}|${playerId}|${stat}` whose line/odds differ from what's already
 * stored (or are brand new). Reads existing rows once for the sports + game days in
 * play; `fetchedAt` is ignored (it always moves). Best-effort: a read failure just
 * means we revalidate nothing rather than failing the run.
 */
async function changedPlayerStats(
  resolved: Array<{
    sport: Sport;
    playerId: number;
    stat: string;
    source: string;
    gameDate: Date;
    line: number;
    oddsType: string;
    overOdds: number | null;
    underOdds: number | null;
  }>,
): Promise<Set<string>> {
  const changed = new Set<string>();
  if (resolved.length === 0) return changed;

  // Include `line` + `oddsType` (the unique key's tail) so each variant rung is
  // compared to its own prior value; a page is flagged changed if any rung moved.
  const keyOf = (x: {
    sport: string;
    playerId: number;
    stat: string;
    source: string;
    gameDate: Date;
    line: number;
    oddsType: string;
  }) => `${x.sport}|${x.playerId}|${x.stat}|${x.source}|${x.gameDate.getTime()}|${x.line}|${x.oddsType}`;

  // Odds micro-jiggle almost every scrape (a -110 drifting to -112), which — because
  // the key above already pins line+oddsType — was the dominant source of on-demand
  // ISR-write churn: nearly every active prop re-flagged every 15 min. Bucket odds to
  // ~10¢ so only a MATERIAL move (which actually shifts the de-vigged breakeven / +EV
  // panel) re-flags a page, while trivial jiggle no longer forces a rewrite. Line
  // moves are unaffected — a moved line is a brand-new key and flags via `!p` below.
  const oddsBucket = (o: number | null): number | null =>
    o == null ? null : Math.round(o / 10) * 10;

  try {
    const sports = [...new Set(resolved.map((d) => d.sport))];
    const gameDates = [...new Set(resolved.map((d) => d.gameDate.getTime()))].map((t) => new Date(t));
    const existing = await withDbRetry(
      () =>
        db.providedLine.findMany({
          where: { sport: { in: sports }, gameDate: { in: gameDates } },
          select: { sport: true, playerId: true, stat: true, source: true, gameDate: true, line: true, oddsType: true, overOdds: true, underOdds: true },
        }),
      'providedLine.findMany(existing)',
    );
    const prev = new Map(existing.map((e) => [keyOf(e), e] as const));

    for (const d of resolved) {
      const p = prev.get(keyOf(d));
      if (
        !p ||
        oddsBucket(p.overOdds ?? null) !== oddsBucket(d.overOdds) ||
        oddsBucket(p.underOdds ?? null) !== oddsBucket(d.underOdds)
      ) {
        changed.add(`${d.sport}|${d.playerId}|${d.stat}`);
      }
    }
  } catch (e) {
    console.warn('[providedlines] change detection failed (skipping revalidate):', (e as Error).message);
    return new Set();
  }
  return changed;
}

/** POST the changed player/stat paths to the site's on-demand revalidation route. */
async function revalidateChanged(changed: Set<string>): Promise<void> {
  if (changed.size === 0) return;
  // Only meaningful when the site renders these lines; otherwise revalidating would
  // just burn ISR Writes regenerating pages that show our daily computed line.
  if (process.env.PROVIDED_LINES_ENABLED !== 'true') {
    console.log(`[providedlines] ${changed.size} player/stat lines moved; PROVIDED_LINES_ENABLED off — skipping revalidate.`);
    return;
  }

  try {
    const ids = [...new Set([...changed].map((k) => Number(k.split('|')[1])))];
    const players = await withDbRetry(
      () => db.player.findMany({ where: { id: { in: ids } }, select: { id: true, slug: true } }),
      'player slugs for revalidate',
    );
    const slugById = new Map(players.map((p) => [p.id, p.slug] as const));

    const paths = new Set<string>();
    for (const key of changed) {
      const [sport, idStr, stat] = key.split('|');
      const slug = slugById.get(Number(idStr));
      if (!slug) continue;
      paths.add(`/${sport}/${slug}`); // player page (default view)
      if (isPropStat(sport as Sport, stat)) paths.add(`/${sport}/${slug}/${stat}`); // per-stat page
    }

    const result = await submitRevalidate([...paths], SITE.url);
    if (result.skippedReason) {
      console.log(`[providedlines] revalidate skipped: ${result.skippedReason} (${paths.size} paths).`);
    } else if (result.ok) {
      console.log(`[providedlines] revalidated ${result.submitted} paths (${changed.size} lines moved).`);
    } else {
      console.warn(`[providedlines] revalidate not accepted (HTTP ${result.status}, ${paths.size} paths).`);
    }
  } catch (e) {
    console.warn('[providedlines] revalidate error (non-fatal):', (e as Error).message);
  }
}

recordIngestRun('providedlines', main)
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
