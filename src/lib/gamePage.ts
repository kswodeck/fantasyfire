// The words on a game page, and when the game is over. Pure.
import { ordinal } from '@/lib/format';
import type { Sport } from '@/lib/sports';
import { STAT_DEFS } from '@/lib/stats';
import { getTeam } from '@/lib/teams';
import type { BoardRow, TonightGame } from '@/lib/types';

const HOUR_MS = 3_600_000;
/** Long enough for extra innings, or a game that started late. */
const GAME_HOURS = 6;
/** With no start time, a game's date runs to 5am Eastern the next day. */
const UNTIMED_HOURS = 34;

/** When a game is certainly finished. */
export function gameEnd(game: Pick<TonightGame, 'date' | 'startTime'>): Date {
  return game.startTime
    ? new Date(Date.parse(game.startTime) + GAME_HOURS * HOUR_MS)
    : new Date(Date.parse(`${game.date}T00:00:00Z`) + UNTIMED_HOURS * HOUR_MS);
}

export const isOver = (game: Pick<TonightGame, 'date' | 'startTime'>, now: Date): boolean =>
  now > gameEnd(game);

/** Postponed or canceled, in the schedule feed's words. */
export const isCalledOff = (game: Pick<TonightGame, 'status'>): boolean =>
  /postpone|cancel/i.test(game.status ?? '');

/** A row worth showing on a game page: a genuine lean, not every line we looked at. */
export const isRead = (row: BoardRow): boolean =>
  row.fireScore.tier !== 'Pass' && row.fireScore.tier !== 'No lean';

type Side = TonightGame['home'];

/** What people call a team: "Lakers". Colleges only have a full name on file. */
export const shortName = (sport: Sport, t: Side): string =>
  getTeam(sport, t.abbr).name || t.name || t.abbr || 'TBD';

/** The same inside a sentence: "the Lakers", but "Georgia Bulldogs" and "Atlanta United". */
export const theTeam = (sport: Sport, t: Side): string =>
  sport !== 'mls' && getTeam(sport, t.abbr).name
    ? `the ${shortName(sport, t)}`
    : shortName(sport, t);

const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const fullName = (t: Side): string => t.name ?? t.abbr ?? 'TBD';

/** "Lakers vs Celtics", away team first. */
export const matchup = (sport: Sport, g: TonightGame): string =>
  `${shortName(sport, g.away)} vs ${shortName(sport, g.home)}`;

/** "Los Angeles Lakers vs Boston Celtics". */
export const fullMatchup = (g: TonightGame): string => `${fullName(g.away)} vs ${fullName(g.home)}`;

/** A start time in the audience's clock, e.g. "7:30 PM ET". */
export const easternTime = (iso: string): string =>
  `${new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso))} ET`;

/** Sports where the spread is a real points margin, not a fixed 1.5. */
const POINT_SPREAD: ReadonlySet<Sport> = new Set<Sport>(['nba', 'wnba', 'nfl', 'cfb', 'cbb']);

/** "The Celtics are favored by 4.5, with a total of 228.5." Empty without odds. */
export function marketSentence(
  sport: Sport,
  g: TonightGame & { gameTotal: number | null; homeSpread: number | null },
): string {
  const total = g.gameTotal === null ? '' : `a total of ${g.gameTotal}`;
  if (!g.homeSpread) return total && `The game has ${total}.`;
  const favorite = capitalize(theTeam(sport, g.homeSpread < 0 ? g.home : g.away));
  const by = POINT_SPREAD.has(sport) ? ` by ${Math.abs(g.homeSpread)}` : '';
  return `${favorite} are favored${by}${total && `, with ${total}`}.`;
}

/** "The strongest read is LeBron James over 25.5 points, which has hit in 8 of the last 10
 *  games." Empty without a row. */
export function topReadSentence(row: BoardRow | undefined): string {
  if (!row) return '';
  const { side } = row.fireScore;
  const record = row.hitRate?.recentDecided
    ? `, which has hit in ${row.hitRate.recentHits} of the last ${row.hitRate.recentDecided} games`
    : '';
  return `The strongest read is ${row.player.fullName} ${side} ${row.line} ${statWords(row.stat)}${record}.`;
}

/** "4th-most of 30" for a soft spot, "2nd-fewest of 30" for a tough one. */
export function allowedRank(rank: number, totalRanked: number): string {
  const fromBottom = totalRanked - rank + 1;
  const [n, word] = rank <= fromBottom ? [rank, 'most'] : [fromBottom, 'fewest'];
  return `${n === 1 ? word : `${ordinal(n)}-${word}`} of ${totalRanked}`;
}

/** A stat's name mid-sentence: "points", "passing TDs". */
export const statWords = (stat: BoardRow['stat']): string =>
  STAT_DEFS[stat].label.replace(/\b[A-Z][a-z]+\b/g, (w) => w.toLowerCase());
