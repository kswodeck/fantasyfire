// src/ingest/run-injuries.ts
//
// Pulls the public ESPN injuries feed for each sport into PlayerInjury (idea #5),
// matching athletes to our players by normalized name. The sport's statuses are
// replaced wholesale each run, so a player who's been removed from the feed (i.e.
// recovered) has their row cleared. Best-effort: a fetch failure for one sport is
// logged and skipped, never fatal. Sports whose injuries changed have their boards
// rebuilt: a player ruled out drops off the board.
//
//   pnpm tsx src/ingest/run-injuries.ts
import 'dotenv/config';
import { db } from '../lib/db';
import { recordIngestRun } from './ingestRun';
import { withDbRetry } from './dbRetry';
import { normalizeName } from '../lib/slate';
import { BOARD_INJURY_FIELDS, fetchEspnInjuries, sameOnBoards, type InjuryRow } from './injuries';
import { shouldIngest, offSeasonReason } from '../lib/seasonWindow';
import { SPORT_LIST, type Sport } from '../lib/sports';
import { refreshBoards } from './boardRefresh';

const SPORTS: Sport[] = SPORT_LIST;

interface SportResult {
  stored: number;
  /** Whether the sport's boards would now show something different. */
  changed: boolean;
}

async function ingestSport(sport: Sport): Promise<SportResult> {
  // Off-season: don't fetch at all. Still clear this sport's rows (a no-op after
  // the first skipped run) so last season's injuries don't linger all summer.
  if (!shouldIngest(sport)) {
    const cleared = await withDbRetry(
      () => db.playerInjury.deleteMany({ where: { sport } }),
      `injuries clear ${sport} (off-season)`,
    );
    console.log(`[injuries:${sport}] ${offSeasonReason(sport)}`);
    return { stored: 0, changed: cleared.count > 0 };
  }

  let rows: InjuryRow[] = [];
  try {
    rows = await fetchEspnInjuries(sport);
  } catch (err) {
    console.warn(`[injuries:${sport}] fetch failed: ${(err as Error).message}`);
    return { stored: 0, changed: false };
  }

  // Empty feed (out-of-season sport, or simply no injuries): nothing can match, so
  // skip the expensive full-roster scan — the dominant egress cost of this job, run
  // every 15 min against every sport including the huge off-season college rosters.
  // Still clear this sport's stored rows so recovered/off-season injuries don't
  // linger; final DB state is identical to the full path (createMany never fires
  // when there are no matches anyway).
  if (rows.length === 0) {
    const cleared = await withDbRetry(
      () => db.playerInjury.deleteMany({ where: { sport } }),
      `injuries clear ${sport} (empty feed)`,
    );
    console.log(`[injuries:${sport}] empty feed — cleared stored injuries, skipped roster scan`);
    return { stored: 0, changed: cleared.count > 0 };
  }

  const players = await withDbRetry(
    () =>
      db.player.findMany({
        where: { sport },
        select: { id: true, firstName: true, lastName: true },
      }),
    `injuries roster ${sport}`,
  );
  // Normalized name -> playerId. Duplicate names map to null so we never guess which
  // player a name refers to (better to drop than mis-attribute an injury).
  const byName = new Map<string, number | null>();
  for (const p of players) {
    const key = normalizeName(`${p.firstName} ${p.lastName}`);
    byName.set(key, byName.has(key) ? null : p.id);
  }

  const seen = new Set<number>();
  const records = [] as {
    sport: string;
    playerId: number;
    status: string;
    rawStatus: string;
    fantasyStatus: string | null;
    detail: string | null;
    returnDate: Date | null;
    comment: string | null;
    news: string | null;
    reportedAt: Date | null;
  }[];
  for (const r of rows) {
    const pid = byName.get(normalizeName(r.externalName));
    if (!pid || seen.has(pid)) continue;
    seen.add(pid);
    const returnDate = r.returnDate ? new Date(r.returnDate) : null;
    records.push({
      sport,
      playerId: pid,
      status: r.status,
      rawStatus: r.rawStatus,
      fantasyStatus: r.fantasyStatus,
      detail: r.detail,
      returnDate: returnDate && !Number.isNaN(returnDate.getTime()) ? returnDate : null,
      comment: r.comment,
      news: r.news,
      reportedAt: r.reportedAt ? new Date(r.reportedAt) : null,
    });
  }

  const before = await withDbRetry(
    () => db.playerInjury.findMany({ where: { sport }, select: BOARD_INJURY_FIELDS }),
    `injuries before ${sport}`,
  );

  // Replace this sport's statuses wholesale so recovered players clear.
  //
  // Explicit timeout: Prisma's default is 5s, and on a healthy database this delete +
  // insert lands in a fraction of that (the whole 8-sport step runs in ~3s). But in the
  // ~09:40 UTC window where the database runs ~20x slow it took 6-11s, so Prisma
  // expired the transaction client-side and three sports kept stale injuries. Nobody
  // waits on this job, so a generous ceiling costs nothing; the batch is atomic, so
  // an expired attempt leaves the previous statuses fully intact.
  await withDbRetry(
    () =>
      db.$transaction(
        [
          db.playerInjury.deleteMany({ where: { sport } }),
          ...(records.length ? [db.playerInjury.createMany({ data: records })] : []),
        ],
        { maxWait: 15_000, timeout: 30_000 },
      ),
    `injuries write ${sport}`,
  );
  console.log(`[injuries:${sport}] ${rows.length} feed rows, ${records.length} matched + stored`);
  return { stored: records.length, changed: !sameOnBoards(before, records) };
}

async function main(): Promise<number> {
  let total = 0;
  const changed: Sport[] = [];
  const failed = new Map<Sport, string>();
  for (const s of SPORTS) {
    // The header promises best-effort per sport, but only the FETCH was ever
    // guarded — a DB call threw straight out of the loop and failed the whole run.
    // This job shares a cadence (~35x/day) with the provided-lines scrape and runs
    // immediately after its heavy write phase, so it meets the pooler at its
    // busiest; a single connect blip was taking the entire workflow red even though
    // every sport's feed had been fetched fine. Retried above, and isolated here.
    try {
      const result = await ingestSport(s);
      total += result.stored;
      if (result.changed) changed.push(s);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      failed.set(s, msg);
      console.warn(`[injuries:${s}] failed: ${msg}`);
    }
  }
  // Every sport failing is not a blip — that is an outage (bad credentials, the
  // pooler refusing every connection) and must stay loud, the same way the
  // provided-lines drought check refuses to report a dead pipeline as green.
  if (failed.size === SPORTS.length) {
    throw new Error(
      `Injuries: all ${SPORTS.length} sports failed — ` +
        [...failed].map(([s, m]) => `${s} (${m})`).join('; '),
    );
  }
  if (failed.size) {
    console.warn(
      `[injuries] ${failed.size} of ${SPORTS.length} sports failed this run ` +
        `(${[...failed.keys()].join(', ')}); the rest were stored. Stored statuses for a ` +
        'failed sport keep their previous values rather than being cleared.',
    );
  }
  await refreshBoards(changed, 'injuries');
  return total;
}

recordIngestRun('injuries', main)
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
