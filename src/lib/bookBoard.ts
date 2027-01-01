// A Heat Check board as a page ships it: one book's rows, plus the names of the other
// books, whose rows the browser asks for when someone picks them. Pure and client-safe.
//
// Every book's board used to be in the page. Most visitors look at one, and the rest made
// /board 2.2 MB of HTML that every visit downloaded and every rebuild stored again.
import { bestVariantScore } from '@/lib/payoutVariant';
import { DEFAULT_PROVIDED_SOURCE } from '@/lib/providedSources';
import type { Sport } from '@/lib/sports';
import { FIREFACTOR_TIER_CUTOFFS } from '@/lib/stats';
import type { BoardRow } from '@/lib/types';

/** One sport's board, or every in-season sport merged. */
export type BoardScope = Sport | 'all';

export interface BookBoard {
  /** The book `rows` belong to. Null when no book has a read worth showing. */
  source: string | null;
  rows: BoardRow[];
  /** Every book with at least one readable row, in display order. */
  sources: string[];
  /** The same board against our own line. Only filled in when `source` is null. */
  medianRows: BoardRow[];
  /** When this board was built. Asking for another book sends it back, so a board and the
   *  books loaded into it always come from the same set of lines. */
  version: number;
}

export const EMPTY_BOARD: BookBoard = { source: null, rows: [], sources: [], medianRows: [], version: 0 };

/**
 * Whether SOME line on a row (the shown one or any scored rung) reaches at least a faint
 * read. Chance-floored single digits are "almost certainly not" territory and would flood
 * the board with noise, so the boards drop them. A book left with nothing is not offered
 * at all: it would be an empty board under its own name.
 */
export const isReadable = (r: BoardRow): boolean =>
  bestVariantScore(r.fireScore.score, r.variants) >= FIREFACTOR_TIER_CUTOFFS.none;

type UnrankedRow = Omit<BoardRow, 'rank'>;

/**
 * Board order: the shown line's read first, so the board looks strictly FireFactor-sorted,
 * then the row whose best rung is stronger. What is left is tied on every number, and goes
 * by name and stat so that a board and a book loaded into it later list ties the same way.
 */
export function compareRows(a: UnrankedRow, b: UnrankedRow): number {
  const best = (r: UnrankedRow) => bestVariantScore(r.fireScore.score, r.variants);
  const id = (r: UnrankedRow) => `${r.player.slug}:${r.stat}:${r.player.sport}`;
  return (
    b.fireScore.score - a.fireScore.score ||
    best(b) - best(a) ||
    (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0)
  );
}

/** Keep the default book's readable rows (or the first live book's) and name the rest. */
export function shipOneBook(
  boardsBySource: Readonly<Record<string, BoardRow[]>>,
  sources: readonly string[],
  medianRows: readonly BoardRow[],
  version: number = Date.now(),
): BookBoard {
  const live = sources.filter((s) => (boardsBySource[s] ?? []).some(isReadable));
  const source = live.includes(DEFAULT_PROVIDED_SOURCE) ? DEFAULT_PROVIDED_SOURCE : (live[0] ?? null);
  return {
    source,
    rows: source === null ? [] : boardsBySource[source].filter(isReadable),
    sources: live,
    medianRows: source === null ? medianRows.filter(isReadable) : [],
    version,
  };
}

/** Where the browser gets another book's rows for a board built at `version`. */
export const bookBoardUrl = (scope: BoardScope, source: string, version: number): string =>
  `/api/board/${scope}/${source}?v=${version}`;
