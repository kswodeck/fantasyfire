// One game's page (/[sport]/game/[gameId]), and which games are worth listing.
import { cache } from 'react';
import { db } from '@/lib/db';
import { isCalledOff, isOver } from '@/lib/gamePage';
import { matchupCombos, type MatchupCombo } from '@/lib/matchups';
import { etDateIso } from '@/lib/social/schedule';
import type { Sport } from '@/lib/sports';
import { getTeam } from '@/lib/teams';
import type { DvpTableRow, TonightGame } from '@/lib/types';
import { getDvpTable } from './players';

const TEAM = { select: { abbreviation: true, name: true, externalId: true } } as const;

const GAME_SELECT = {
  externalId: true,
  date: true,
  startTime: true,
  status: true,
  homeProbablePitcher: true,
  awayProbablePitcher: true,
  gameTotal: true,
  homeSpread: true,
  homeTeam: TEAM,
  awayTeam: TEAM,
} as const;

/** A scheduled game with its betting market, as the game page shows it. */
export interface GameInfo extends TonightGame {
  gameTotal: number | null;
  /** From the home side: negative means the home team is favored. */
  homeSpread: number | null;
}

type Row = {
  externalId: string;
  date: Date;
  startTime: Date | null;
  status: string | null;
  homeProbablePitcher: string | null;
  awayProbablePitcher: string | null;
  gameTotal: number | null;
  homeSpread: number | null;
  homeTeam: { abbreviation: string; name: string; externalId: number };
  awayTeam: { abbreviation: string; name: string; externalId: number };
};

function toGame(sport: Sport, r: Row): GameInfo {
  const side = (t: Row['homeTeam']) => ({
    abbr: t.abbreviation,
    name: getTeam(sport, t.abbreviation).fullName || t.name || t.abbreviation,
    externalId: t.externalId,
  });
  return {
    externalId: r.externalId,
    date: r.date.toISOString().slice(0, 10),
    startTime: r.startTime?.toISOString() ?? null,
    status: r.status,
    home: side(r.homeTeam),
    away: side(r.awayTeam),
    homeProbablePitcher: r.homeProbablePitcher,
    awayProbablePitcher: r.awayProbablePitcher,
    gameTotal: r.gameTotal,
    homeSpread: r.homeSpread,
  };
}

/** One game, played or not. Null for an id we don't have; the schedule keeps games for
 *  three days after they are played. */
export const getGame = cache(async (sport: Sport, externalId: string): Promise<GameInfo | null> => {
  const row = await db.scheduledGame.findUnique({
    where: { sport_externalId: { sport, externalId } },
    select: GAME_SELECT,
  });
  return row && toGame(sport, row);
});

/** College leagues play up to 150 games a day, and the books price a handful. */
const COLLEGE: ReadonlySet<Sport> = new Set<Sport>(['cfb', 'cbb']);

/**
 * The games still to start that are worth a search engine's time, soonest first. A college
 * game has to have a player with a posted line: nobody searches for props on the rest.
 */
export const getSearchGames = cache(async (sport: Sport): Promise<GameInfo[]> => {
  const now = new Date();
  const lined = { some: { providedLines: { some: { gameDate: { gte: today(now) } } } } };
  const rows = await db.scheduledGame.findMany({
    where: {
      sport,
      ...stillToStart(now),
      ...(COLLEGE.has(sport)
        ? { AND: [{ OR: [{ homeTeam: { players: lined } }, { awayTeam: { players: lined } }] }] }
        : {}),
    },
    orderBy: [{ startTime: 'asc' }, { externalId: 'asc' }],
    select: GAME_SELECT,
  });
  return rows.map((r) => toGame(sport, r)).filter((g) => !isCalledOff(g));
});

/** Today's slate date. Slates are filed under the Eastern calendar day at UTC midnight, so
 *  the UTC date would drop tonight's games from 7pm Eastern. */
const today = (now: Date): Date => new Date(`${etDateIso(now)}T00:00:00Z`);

const stillToStart = (now: Date) => ({
  OR: [{ startTime: { gt: now } }, { startTime: null, date: { gte: today(now) } }],
});

/** Each team's next game after this one, for a page whose game has been played. */
export async function getNextGames(sport: Sport, game: TonightGame): Promise<GameInfo[]> {
  const ids = [game.away.externalId, game.home.externalId].filter((id) => id !== null);
  const either = { externalId: { in: ids } };
  const rows = await db.scheduledGame.findMany({
    where: {
      sport,
      externalId: { not: game.externalId },
      ...stillToStart(new Date()),
      AND: [{ OR: [{ homeTeam: either }, { awayTeam: either }] }],
    },
    orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
    select: GAME_SELECT,
  });
  const upcoming = rows.map((r) => toGame(sport, r)).filter((g) => !isCalledOff(g));
  const next = ids.map((id) =>
    upcoming.find((g) => g.home.externalId === id || g.away.externalId === id),
  );
  return [...new Set(next)].filter((g) => g !== undefined);
}

/** Whether search engines should keep this game's page, given what it has to show. Keep the
 *  rules in step with getSearchGames, or the sitemap lists pages that ask to be left out.
 *  (The odd one still does: a college game where no posted line amounts to a read.) */
export function isSearchable(
  sport: Sport,
  game: GameInfo,
  shown: { reads: number; hasLines: boolean },
  now: Date,
): boolean {
  if (isOver(game, now) || isCalledOff(game)) return false;
  return shown.reads > 0 && (shown.hasLines || !COLLEGE.has(sport));
}

export interface DefenseNote {
  position: string;
  stat: MatchupCombo['stat'];
  rank: number;
  totalRanked: number;
  avgAllowed: number;
}

export interface DefenseNotes {
  /** Where this team gives up the most, softest first. */
  soft: DefenseNote[];
  /** Where it gives up the least, toughest first. */
  tough: DefenseNote[];
}

/** What each of these teams allows, by position, from the nightly defense tables. */
export async function getDefenseNotes(
  sport: Sport,
  teams: readonly string[],
): Promise<Map<string, DefenseNotes>> {
  const combos = matchupCombos(sport);
  const tables = await Promise.all(
    combos.map(async (combo) => ({
      combo,
      rows: await getDvpTable(sport, combo.stat, combo.position.value),
    })),
  );
  return new Map(teams.map((team) => [team, defenseNotes(team, tables)]));
}

const SOFT_NOTES = 3;
const TOUGH_NOTES = 2;
/** Only the top and bottom quarter of the league: "14th-most" tells a reader nothing. */
const NOTABLE = 0.25;

/** Pure half of getDefenseNotes, exported for tests. */
export function defenseNotes(
  team: string,
  tables: readonly { combo: MatchupCombo; rows: readonly DvpTableRow[] }[],
): DefenseNotes {
  const notes = tables.flatMap(({ combo, rows }) => {
    const row = rows.find((r) => r.teamAbbreviation === team);
    if (!row || row.lowSample || row.totalRanked < 2) return [];
    const { rank, totalRanked, avgAllowed } = row;
    return [{ position: combo.position.label, stat: combo.stat, rank, totalRanked, avgAllowed }];
  });
  // 0 = allows the most in the league, 1 = allows the least.
  const toughness = (n: DefenseNote) => (n.rank - 1) / (n.totalRanked - 1);
  const ranked = [...notes].sort((a, b) => toughness(a) - toughness(b));
  // One note per position, so a soft spot for guards isn't listed as points, assists and
  // threes in a row. A sport with a single position goes by stat instead.
  const onePosition = new Set(tables.map((t) => t.combo.position.value)).size <= 1;
  const pick = (from: DefenseNote[], count: number) => {
    const seen = new Set<string>();
    return from
      .filter((n) => {
        const key = onePosition ? n.stat : n.position;
        return !seen.has(key) && seen.add(key);
      })
      .slice(0, count);
  };
  return {
    soft: pick(ranked.filter((n) => toughness(n) <= NOTABLE), SOFT_NOTES),
    tough: pick(ranked.filter((n) => toughness(n) >= 1 - NOTABLE).reverse(), TOUGH_NOTES),
  };
}
