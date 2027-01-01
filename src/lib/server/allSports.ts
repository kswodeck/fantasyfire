// Cross-sport ("All Sports") aggregation for the Heat Check + Trends boards. Loads
// each in-season sport's per-book boards (or its median-line board when no book lines
// exist) and merges them into one list per book, re-ranked across leagues by the same
// key the single-sport boards use — FireFactor for Heat Check, the Wilson lower bound
// for Trends. Each row already carries its own sport (row.player.sport), so the UI
// links and the league chip stay correct in a mixed list.
import { SPORT_LIST, type Sport } from '@/lib/sports';
import { orderSources } from '@/lib/providedSources';
import {
  compareRows,
  EMPTY_BOARD,
  isReadable,
  shipOneBook,
  type BoardScope,
  type BookBoard,
} from '@/lib/bookBoard';
import type { BoardRow, TrendRow } from '@/lib/types';
import {
  getBoard,
  getSourcedBoards,
  getTodaySlateTeams,
  getTrendBoard,
  getSourcedTrends,
  hasUpcomingGames,
} from './players';
import { orRetrySoon } from './boardTag';
import { getAvailableSources } from './providedLines';

// Top-N kept after merging the (up to 3) per-sport lists — a deep-enough cross-sport
// board without shipping every sport's full 150 rows three times over.
const MERGE_CAP = 200;

/** The sports with games on the board right now (off-season sports are skipped). */
async function activeSports(): Promise<Sport[]> {
  const flags = await Promise.all(
    SPORT_LIST.map(async (s) =>
      (await orRetrySoon(hasUpcomingGames(s), false)) ? s : null,
    ),
  );
  return flags.filter((s): s is Sport => s !== null);
}

function rankBoard(rows: BoardRow[]): BoardRow[] {
  return [...rows]
    .sort(compareRows)
    .slice(0, MERGE_CAP)
    .map((r, i) => ({ ...r, rank: i + 1 }));
}

function rankTrends(rows: TrendRow[]): TrendRow[] {
  return [...rows]
    .sort((a, b) => b.recentLower - a.recentLower)
    .slice(0, MERGE_CAP)
    .map((r, i) => ({ ...r, rank: i + 1 }));
}

/** How deep each sport's board goes, before the client's filters. */
export const BOARD_DEPTH = { limit: 150, perStatCap: 30 } as const;

export interface AllSportsBoard {
  board: BookBoard;
  /** Whether any sport produced a row at all, readable or not. */
  hasBoard: boolean;
  /** Teams playing on each sport's current slate — drives the "Today only" switch
   *  (a row is on the slate when its player's team appears under its sport). */
  todayTeamsBySport: Record<string, string[]>;
  /** false when every sport is off-season (no games anywhere). */
  anyUpcoming: boolean;
}

export async function getAllSportsBoard(): Promise<AllSportsBoard> {
  const active = await activeSports();
  if (active.length === 0) {
    return { board: EMPTY_BOARD, hasBoard: false, todayTeamsBySport: {}, anyUpcoming: false };
  }

  // Per sport: its real-book boards when any book is ingested, else its median board
  // (mirrors the single-sport Heat Check page's source/median split).
  // One concurrent phase per sport: board/source loads and the slate (for the
  // "Today only" switch) run together instead of the slate waiting in a second wave.
  const perSport = await Promise.all(
    active.map(async (sport) => {
      const [boards, slate] = await Promise.all([
        (async () => {
          const sources = await getAvailableSources(sport);
          if (sources.length > 0) {
            const bySource = await orRetrySoon(getSourcedBoards(sport, sources, BOARD_DEPTH), {});
            return { sources, bySource, median: [] as BoardRow[] };
          }
          const median = await orRetrySoon(getBoard(sport, BOARD_DEPTH), []);
          return {
            sources: [] as string[],
            bySource: {} as Record<string, BoardRow[]>,
            median,
          };
        })(),
        // TODAY, not "the next slate": the merged board's switch says "Today only",
        // so a weekly league whose next kickoff is days away must contribute no
        // teams rather than its whole upcoming week (see getTodaySlateTeams).
        orRetrySoon(getTodaySlateTeams(sport), []),
      ]);
      return { sport, ...boards, slate };
    }),
  );

  const sources = orderSources([...new Set(perSport.flatMap((p) => p.sources))]);
  const boardsBySource: Record<string, BoardRow[]> = {};
  for (const src of sources) {
    boardsBySource[src] = rankBoard(perSport.flatMap((p) => p.bySource[src] ?? []));
  }
  const medianRows = rankBoard(perSport.flatMap((p) => p.median));

  // Each sport's teams playing TODAY for the "Today only" switch. A sport with
  // nothing on today is simply absent, so its rows drop out under the filter.
  const todayTeamsBySport: Record<string, string[]> = {};
  for (const { sport, slate } of perSport) {
    if (slate.length > 0) todayTeamsBySport[sport] = slate;
  }

  return {
    board: shipOneBook(boardsBySource, sources, medianRows),
    hasBoard: medianRows.length > 0 || Object.values(boardsBySource).some((r) => r.length > 0),
    todayTeamsBySport,
    anyUpcoming: true,
  };
}

/** One book's rows for one sport, exactly as the sport's own board would list them. */
async function sportBookRows(sport: Sport, source: string): Promise<BoardRow[]> {
  const sources = await getAvailableSources(sport);
  if (!sources.includes(source)) return [];
  // Only this book's players are loaded, but its prices are still compared with every book.
  const boards = await getSourcedBoards(sport, [source], { ...BOARD_DEPTH, compareWith: sources });
  return boards[source] ?? [];
}

/** The rows a board left out for one of its other books (see lib/bookBoard.ts). */
export async function getBookRows(scope: BoardScope, source: string): Promise<BoardRow[]> {
  if (scope !== 'all') return (await sportBookRows(scope, source)).filter(isReadable);
  const perSport = await Promise.all(
    (await activeSports()).map((sport) => sportBookRows(sport, source)),
  );
  return rankBoard(perSport.flat()).filter(isReadable);
}

export interface AllSportsTrends {
  bySource: Record<string, TrendRow[]>;
  sources: string[];
  /** Median-line fallback merged across sports — used only when no book lines exist. */
  rows: TrendRow[];
  anyUpcoming: boolean;
}

export async function getAllSportsTrends(): Promise<AllSportsTrends> {
  const active = await activeSports();
  if (active.length === 0)
    return { bySource: {}, sources: [], rows: [], anyUpcoming: false };

  const perSport = await Promise.all(
    active.map(async (sport) => {
      const sources = await getAvailableSources(sport).catch((): string[] => []);
      if (sources.length > 0) {
        const bySource = await getSourcedTrends(sport, sources).catch(
          (): Record<string, TrendRow[]> => ({}),
        );
        return { sources, bySource, median: [] as TrendRow[] };
      }
      const median = await getTrendBoard(sport).catch((): TrendRow[] => []);
      return {
        sources: [] as string[],
        bySource: {} as Record<string, TrendRow[]>,
        median,
      };
    }),
  );

  const sources = orderSources([...new Set(perSport.flatMap((p) => p.sources))]);
  const bySource: Record<string, TrendRow[]> = {};
  for (const src of sources) {
    bySource[src] = rankTrends(perSport.flatMap((p) => p.bySource[src] ?? []));
  }
  const rows = rankTrends(perSport.flatMap((p) => p.median));

  return { bySource, sources, rows, anyUpcoming: true };
}
