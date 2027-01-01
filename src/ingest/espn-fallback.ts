// NBA via ESPN: rosters, players and box scores for when stats.nba.com is blocked.
//
// Written as a stopgap for the odd blocked night, but stats.nba.com times out on
// GitHub's runners every night, so in practice this IS the NBA pipeline and has to keep
// everything the canonical ingest keeps — not just box scores:
//   - Players resolve through nbaRoster.ts: never guessed, and created when they are
//     genuinely new (rookies, mid-season signings).
//   - Each player's team follows his current ESPN roster, so a trade moves him.
//   - Games are keyed by matchup (`espn:{date}:{away}:{home}`). cleanupEspnDuplicates()
//     deletes an ESPN fill-in once the canonical stats.nba.com game for the same
//     matchup exists, so the two sources never double-count.
//   - Preseason is excluded, and any stored by earlier versions is removed.
//
// A normal run walks the last few days. When that turns up a batch of players we have
// never seen, the table has been stale for a while and earlier box scores were dropped
// too, so the run walks back to the season start and fills them in. That makes the
// backfill automatic instead of a step someone has to remember. INGEST_START_DATE
// (YYYY-MM-DD) forces the start, as in run-ingest-espn.ts.
import { db } from '../lib/db';
import { configuredSeason } from '../lib/season';
import { etDateIso } from '../lib/social/schedule';
import { pMap } from './mlb';
import { slugify } from './nba';
import { retryInPasses } from './retryPasses';
import { toCbbPosBucket, type EspnBio, type EspnRosterEntry } from './espnSports';
import {
  fetchEspnNbaBoxScore,
  fetchEspnNbaEvents,
  fetchEspnNbaRoster,
  fetchEspnNbaTeams,
  type EspnBoxRow,
  type EspnNbaEvent,
} from './espn';
import {
  espnDebutYear,
  resolveNbaAthletes,
  type NbaAthlete,
  type NbaResolution,
} from './nbaRoster';

const DAY_MS = 86_400_000;
/** Walked every run, and re-UPSERTED so late stat corrections land. */
export const WINDOW_DAYS = 5;
/** This many never-seen players in one window means the table went stale, not that a
 *  team signed someone: re-walk the season. */
export const STALE_ROSTER_MIN = 10;
/** Rows written per createMany. */
const CHUNK = 1000;

/** NBA season string ("2025-26") for a date — Oct..June spans year..year+1. */
function nbaSeasonForDate(dateIso: string): string {
  const [y, m] = dateIso.split('-').map(Number);
  return m >= 10
    ? `${y}-${String((y + 1) % 100).padStart(2, '0')}`
    : `${y - 1}-${String(y % 100).padStart(2, '0')}`;
}

/** Every YYYY-MM-DD from `startIso` to `endIso`, inclusive. */
export function datesBetween(startIso: string, endIso: string): string[] {
  const out: string[] = [];
  const end = Date.parse(`${endIso}T00:00:00Z`);
  for (let t = Date.parse(`${startIso}T00:00:00Z`); t <= end; t += DAY_MS) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

const shiftDays = (iso: string, days: number): string =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

const matchupKey = (e: { date: string; awayAbbr: string; homeAbbr: string }): string =>
  `espn:${e.date.replace(/-/g, '')}:${e.awayAbbr}:${e.homeAbbr}`;

/** ESPN writes 6' 9"; the rest of the NBA table stores 6-9. */
export function nbaHeight(h: string | null): string | null {
  const m = /^(\d+)'\s*(\d+)/.exec(h ?? '');
  return m ? `${m[1]}-${m[2]}` : h || null;
}

/** Completed games + their player lines for a set of dates. A date or game that still
 *  fails after the slow retries is logged and skipped; the daily window comes back to
 *  it on the next few runs. Throws when nothing at all could be read. */
async function walk(
  dates: string[],
): Promise<{ events: EspnNbaEvent[]; rows: EspnBoxRow[] }> {
  const events: EspnNbaEvent[] = [];
  const failedDates: string[] = [];
  await pMap(
    dates,
    async (d) => {
      try {
        events.push(...(await fetchEspnNbaEvents(d)));
      } catch (e) {
        console.warn(`[espn] scoreboard ${d} failed: ${(e as Error).message}`);
        failedDates.push(d);
      }
    },
    4,
  );
  const lostDates = await retryInPasses(
    '[espn] scoreboard',
    failedDates,
    async (d) => void events.push(...(await fetchEspnNbaEvents(d))),
    (d) => d,
  );
  if (dates.length > 0 && lostDates.length === dates.length) {
    throw new Error(`ESPN scoreboard unreachable for all ${dates.length} dates`);
  }

  const rows: EspnBoxRow[] = [];
  const failedGames: EspnNbaEvent[] = [];
  await pMap(
    events.filter((e) => !e.preseason),
    async (e) => {
      try {
        rows.push(...(await fetchEspnNbaBoxScore(e)));
      } catch (err) {
        console.warn(`[espn] summary ${e.eventId} failed: ${(err as Error).message}`);
        failedGames.push(e);
      }
    },
    5,
  );
  const lostGames = await retryInPasses(
    '[espn] summary',
    failedGames,
    async (e) => void rows.push(...(await fetchEspnNbaBoxScore(e))),
    (e) => e.eventId,
  );
  const lost = [
    ...lostDates,
    ...lostGames.map((e) => `${e.date} (game ${e.eventId})`),
  ].sort();
  if (lost.length > 0) {
    console.warn(
      `[espn] could not read ${lost.join(', ')}. The daily walk covers the last ${WINDOW_DAYS} days; ` +
        `for anything older, re-run with INGEST_START_DATE=${lost[0].slice(0, 10)}.`,
    );
  }
  return { events, rows };
}

type RosterAthlete = NbaAthlete & { bio: EspnBio };

/** Everyone on a current roster. A roster that won't load is skipped with a warning:
 *  those players keep the team they have until tomorrow. */
async function loadRosters(seasonStartYear: number): Promise<Map<number, RosterAthlete>> {
  const out = new Map<number, RosterAthlete>();
  const teams = await fetchEspnNbaTeams();
  const failed: string[] = [];
  await pMap(
    teams,
    async (t) => {
      let roster: EspnRosterEntry[];
      try {
        roster = await fetchEspnNbaRoster(t.externalId);
      } catch {
        failed.push(t.abbr);
        return;
      }
      for (const r of roster) {
        out.set(r.athleteId, {
          athleteId: r.athleteId,
          firstName: r.firstName,
          lastName: r.lastName,
          teamAbbr: t.abbr,
          debutYear: espnDebutYear(r, seasonStartYear),
          bio: r.bio,
        });
      }
    },
    6,
  );
  if (failed.length > 0) console.warn(`[espn] no roster for ${failed.join(', ')}`);
  return out;
}

export interface EspnNbaResult {
  rows: number;
  written: number;
  created: number;
  moved: number;
  skipped: number;
}

export async function ingestEspnNbaFallback(
  now: Date = new Date(),
): Promise<EspnNbaResult> {
  const seasonStartYear = Number(configuredSeason(now).slice(0, 4));
  const seasonStart = `${seasonStartYear}-10-01`;
  const today = etDateIso(now);
  const forced = process.env.INGEST_START_DATE?.trim();
  const windowStart =
    forced && /^\d{4}-\d{2}-\d{2}$/.test(forced)
      ? forced
      : shiftDays(today, -WINDOW_DAYS);

  const teamRows = await db.team.findMany({
    where: { sport: 'nba' },
    select: { id: true, abbreviation: true },
  });
  const teamIdByAbbr = new Map(teamRows.map((t) => [t.abbreviation, t.id]));
  const playerRows = await db.player.findMany({
    where: { sport: 'nba' },
    select: {
      id: true,
      externalId: true,
      firstName: true,
      lastName: true,
      slug: true,
      jersey: true,
      fromYear: true,
      teamId: true,
      team: { select: { abbreviation: true } },
    },
  });
  const players = playerRows.map((p) => ({
    ...p,
    teamAbbr: p.team?.abbreviation ?? null,
  }));

  const roster = await loadRosters(seasonStartYear);
  const { events, rows } = await walk(datesBetween(windowStart, shiftDays(today, -1)));

  // Rostered athletes, plus anyone who played and has since been waived.
  const athletesIn = (box: EspnBoxRow[]): Map<number, NbaAthlete> => {
    const all = new Map<number, NbaAthlete>(roster);
    for (const r of box) {
      if (all.has(r.athleteId)) continue;
      all.set(r.athleteId, {
        athleteId: r.athleteId,
        firstName: r.firstName,
        lastName: r.lastName,
        teamAbbr: r.teamAbbr,
        debutYear: null,
      });
    }
    return all;
  };
  let athletes = athletesIn(rows);
  let resolved = resolveNbaAthletes([...athletes.values()], players, seasonStartYear);
  const unseen = (): number[] => {
    // Only someone who has PLAYED gets a page; a rostered player who never appears
    // would be an empty one.
    const played = new Set(rows.map((r) => r.athleteId));
    return [...played].filter((id) => resolved.get(id)?.kind === 'create');
  };

  if (unseen().length >= STALE_ROSTER_MIN && windowStart > seasonStart) {
    console.log(
      `[espn] ${unseen().length} players we have never stored — the roster was stale, so ` +
        `walking back to ${seasonStart} to recover the games they were dropped from.`,
    );
    const earlier = await walk(datesBetween(seasonStart, shiftDays(windowStart, -1)));
    events.push(...earlier.events);
    for (const r of earlier.rows) rows.push(r);
    athletes = athletesIn(rows);
    resolved = resolveNbaAthletes([...athletes.values()], players, seasonStartYear);
  }

  const removed = await removePreseason(events.filter((e) => e.preseason));
  if (removed > 0) console.log(`[espn] removed ${removed} stored preseason game(s)`);

  // ---- Players: create the new, move the traded ----
  const playerIdByAthlete = new Map<number, number>();
  for (const [athleteId, r] of resolved) {
    if (r.kind === 'match') playerIdByAthlete.set(athleteId, r.playerId);
  }
  const created = await createPlayers(unseen(), {
    athletes,
    roster,
    rows,
    players,
    teamIdByAbbr,
  });
  for (const [athleteId, playerId] of created) playerIdByAthlete.set(athleteId, playerId);

  // A player's team is his roster; failing that (waived, or the roster didn't load) the
  // team he most recently played for.
  const latestBox = new Map<number, EspnBoxRow>();
  for (const r of rows) {
    const prev = latestBox.get(r.athleteId);
    if (!prev || r.gameDate > prev.gameDate) latestBox.set(r.athleteId, r);
  }
  const playerById = new Map(players.map((p) => [p.id, p]));
  const moves: { id: number; teamId: number; jersey?: string }[] = [];
  for (const [athleteId, playerId] of playerIdByAthlete) {
    const p = playerById.get(playerId);
    const onRoster = roster.get(athleteId);
    const abbr = onRoster?.teamAbbr ?? latestBox.get(athleteId)?.teamAbbr;
    const teamId = abbr ? teamIdByAbbr.get(abbr) : undefined;
    if (!p || !teamId) continue;
    const jersey = onRoster?.bio.jersey ?? undefined;
    if (p.teamId === teamId && (jersey === undefined || jersey === p.jersey)) continue;
    moves.push({ id: playerId, teamId, jersey });
  }
  await pMap(
    moves,
    ({ id, ...data }) => db.player.update({ where: { id }, data, select: { id: true } }),
    8,
  );
  const moved = moves.filter((m) => playerById.get(m.id)?.teamId !== m.teamId).length;

  // ---- Games + stat lines ----
  const { written, unplaced } = await writeStats(rows, {
    playerIdByAthlete,
    teamIdByAbbr,
    recentFrom: forced ? windowStart : shiftDays(today, -WINDOW_DAYS),
  });

  logAmbiguous(resolved, athletes, rows);
  const skipped =
    rows.filter((r) => !playerIdByAthlete.has(r.athleteId)).length + unplaced;
  console.log(
    `[espn] ${rows.length} box rows → ${written} stats written, ${skipped} skipped; ` +
      `${created.size} players added, ${moved} moved to a new team`,
  );
  return { rows: rows.length, written, created: created.size, moved, skipped };
}

/** Insert new players. `externalId` is the ESPN athlete id NEGATED — see nbaRoster.ts. */
async function createPlayers(
  athleteIds: number[],
  ctx: {
    athletes: Map<number, NbaAthlete>;
    roster: Map<number, RosterAthlete>;
    rows: EspnBoxRow[];
    players: { slug: string }[];
    teamIdByAbbr: Map<string, number>;
  },
): Promise<Map<number, number>> {
  if (athleteIds.length === 0) return new Map();
  const boxByAthlete = new Map(ctx.rows.map((r) => [r.athleteId, r]));
  const usedSlugs = new Set(ctx.players.map((p) => p.slug));
  const data = [...athleteIds]
    .sort((a, b) => a - b)
    .map((id) => {
      const a = ctx.athletes.get(id)!;
      const box = boxByAthlete.get(id);
      const bio = ctx.roster.get(id)?.bio;
      const base = slugify(`${a.firstName} ${a.lastName}`) || `player-${id}`;
      let slug = base;
      for (let i = 2; usedSlugs.has(slug); i++) slug = `${base}-${i}`;
      usedSlugs.add(slug);
      const position = bio?.position ?? box?.position ?? null;
      return {
        sport: 'nba',
        externalId: -id,
        firstName: a.firstName,
        lastName: a.lastName,
        slug,
        position,
        posBucket: toCbbPosBucket(position),
        jersey: bio?.jersey ?? box?.jersey ?? null,
        height: nbaHeight(bio?.height ?? null),
        weight: bio?.weight ?? null,
        college: bio?.college ?? null,
        draftYear: bio?.draftYear ?? null,
        draftRound: bio?.draftRound ?? null,
        draftNumber: bio?.draftNumber ?? null,
        fromYear: a.debutYear,
        teamId: (a.teamAbbr ? ctx.teamIdByAbbr.get(a.teamAbbr) : undefined) ?? null,
      };
    });
  await db.player.createMany({ data, skipDuplicates: true });
  const stored = await db.player.findMany({
    where: { sport: 'nba', externalId: { in: data.map((d) => d.externalId) } },
    select: { id: true, externalId: true },
  });
  console.log(
    `[espn] added ${data.map((d) => `${d.firstName} ${d.lastName}`).join(', ')}`,
  );
  return new Map(stored.map((p) => [-p.externalId, p.id]));
}

/** Write box rows for every resolved player: recent games upsert (corrections land),
 *  older ones insert-only. Reuses the canonical game when one already exists. */
async function writeStats(
  rows: EspnBoxRow[],
  ctx: {
    playerIdByAthlete: Map<number, number>;
    teamIdByAbbr: Map<string, number>;
    recentFrom: string;
  },
): Promise<{ written: number; unplaced: number }> {
  interface Placed {
    r: EspnBoxRow;
    playerId: number;
    teamId: number;
    opponentTeamId: number;
    homeTeamId: number;
    awayTeamId: number;
    key: string;
  }
  const placed: Placed[] = [];
  let unplaced = 0;
  for (const r of rows) {
    const playerId = ctx.playerIdByAthlete.get(r.athleteId);
    if (!playerId) continue;
    const teamId = ctx.teamIdByAbbr.get(r.teamAbbr);
    const opponentTeamId = ctx.teamIdByAbbr.get(r.opponentAbbr);
    if (!teamId || !opponentTeamId) {
      unplaced++; // not two NBA teams (All-Star, exhibition)
      continue;
    }
    const [homeTeamId, awayTeamId] = r.isHome
      ? [teamId, opponentTeamId]
      : [opponentTeamId, teamId];
    const key = matchupKey({
      date: r.gameDate,
      homeAbbr: r.isHome ? r.teamAbbr : r.opponentAbbr,
      awayAbbr: r.isHome ? r.opponentAbbr : r.teamAbbr,
    });
    placed.push({ r, playerId, teamId, opponentTeamId, homeTeamId, awayTeamId, key });
  }
  if (placed.length === 0) return { written: 0, unplaced };

  const gameDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
  const firstDate = placed.reduce(
    (min, p) => (p.r.gameDate < min ? p.r.gameDate : min),
    placed[0].r.gameDate,
  );
  const loadGames = async (): Promise<Map<string, number>> => {
    const games = await db.game.findMany({
      where: { sport: 'nba', date: { gte: gameDate(firstDate) } },
      select: {
        id: true,
        externalId: true,
        date: true,
        homeTeamId: true,
        awayTeamId: true,
      },
    });
    const byMatchup = new Map<string, number>();
    // Canonical games last, so they win over an ESPN fill-in for the same matchup.
    games.sort(
      (a, b) =>
        Number(!a.externalId.startsWith('espn:')) -
        Number(!b.externalId.startsWith('espn:')),
    );
    for (const g of games) {
      byMatchup.set(
        `${g.date.toISOString().slice(0, 10)}|${g.homeTeamId}|${g.awayTeamId}`,
        g.id,
      );
    }
    return byMatchup;
  };
  const slot = (p: Placed) => `${p.r.gameDate}|${p.homeTeamId}|${p.awayTeamId}`;

  let gameIds = await loadGames();
  const missing = new Map(
    placed.filter((p) => !gameIds.has(slot(p))).map((p) => [p.key, p]),
  );
  if (missing.size > 0) {
    await db.game.createMany({
      data: [...missing].map(([externalId, p]) => ({
        sport: 'nba',
        externalId,
        date: gameDate(p.r.gameDate),
        season: nbaSeasonForDate(p.r.gameDate),
        homeTeamId: p.homeTeamId,
        awayTeamId: p.awayTeamId,
      })),
      skipDuplicates: true,
    });
    gameIds = await loadGames();
  }

  const stats = placed.flatMap((p) => {
    const gameId = gameIds.get(slot(p));
    if (!gameId) return [];
    const { r } = p;
    return [
      {
        sport: 'nba',
        playerId: p.playerId,
        gameId,
        teamId: p.teamId,
        opponentTeamId: p.opponentTeamId,
        isHome: r.isHome,
        season: nbaSeasonForDate(r.gameDate),
        gameDate: gameDate(r.gameDate),
        minutes: r.minutes,
        points: r.pts,
        rebounds: r.reb,
        oreb: r.oreb,
        dreb: r.dreb,
        assists: r.ast,
        steals: r.stl,
        blocks: r.blk,
        turnovers: r.tov,
        fouls: r.pf,
        fgm: r.fgm,
        fga: r.fga,
        fg3m: r.fg3m,
        fg3a: r.fg3a,
        ftm: r.ftm,
        fta: r.fta,
        plusMinus: r.plusMinus,
      },
    ];
  });

  const recentFrom = gameDate(ctx.recentFrom);
  const older = stats.filter((s) => s.gameDate < recentFrom);
  let written = 0;
  for (let i = 0; i < older.length; i += CHUNK) {
    const res = await db.playerGameStat.createMany({
      data: older.slice(i, i + CHUNK),
      skipDuplicates: true,
    });
    written += res.count;
  }
  const recent = stats.filter((s) => s.gameDate >= recentFrom);
  await pMap(
    recent,
    ({ playerId, gameId, ...rest }) =>
      db.playerGameStat.upsert({
        where: { playerId_gameId: { playerId, gameId } },
        create: { playerId, gameId, ...rest },
        update: rest,
        select: { id: true },
      }),
    8,
  );
  return { written: written + recent.length, unplaced };
}

/** Delete exhibition games an earlier version stored. Only ESPN's own fill-ins, and only
 *  ones this run just saw ESPN label preseason. */
async function removePreseason(events: EspnNbaEvent[]): Promise<number> {
  if (events.length === 0) return 0;
  const stored = await db.game.findMany({
    where: { sport: 'nba', externalId: { in: events.map(matchupKey) } },
    select: { id: true },
  });
  const ids = stored.map((g) => g.id);
  if (ids.length === 0) return 0;
  await db.playerGameStat.deleteMany({ where: { gameId: { in: ids } } });
  await db.game.deleteMany({ where: { id: { in: ids } } });
  return ids.length;
}

/** Name the players we refused to guess about, so a person can settle it. */
function logAmbiguous(
  resolved: Map<number, NbaResolution>,
  athletes: Map<number, NbaAthlete>,
  rows: EspnBoxRow[],
): void {
  const games = new Map<number, number>();
  for (const r of rows) games.set(r.athleteId, (games.get(r.athleteId) ?? 0) + 1);
  for (const [id, r] of resolved) {
    if (r.kind !== 'ambiguous' || !games.has(id)) continue;
    const a = athletes.get(id)!;
    console.warn(
      `[espn] skipped ${games.get(id)} game(s) for ${a.firstName} ${a.lastName} ` +
        `(${a.teamAbbr ?? 'no team'}, ESPN ${id}): ${r.reason}`,
    );
  }
}

/**
 * Remove ESPN fill-in games once the canonical stats.nba.com game for the same
 * matchup exists — so the two sources never double-count. Safe to run anytime.
 */
export async function cleanupEspnDuplicates(): Promise<number> {
  const espnGames = await db.game.findMany({
    where: { sport: 'nba', externalId: { startsWith: 'espn:' } },
    select: { id: true, date: true, homeTeamId: true, awayTeamId: true },
  });
  let removed = 0;
  for (const g of espnGames) {
    const canonical = await db.game.findFirst({
      where: {
        sport: 'nba',
        date: g.date,
        homeTeamId: g.homeTeamId,
        awayTeamId: g.awayTeamId,
        externalId: { not: { startsWith: 'espn:' } },
      },
      select: { id: true },
    });
    if (!canonical) continue;
    await db.playerGameStat.deleteMany({ where: { gameId: g.id } });
    await db.game.delete({ where: { id: g.id } });
    removed++;
  }
  if (removed) console.log(`[espn] cleanup removed ${removed} duplicate fill-in game(s)`);
  return removed;
}
