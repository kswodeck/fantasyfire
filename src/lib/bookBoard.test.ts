import { describe, expect, it } from 'vitest';
import { bookBoardUrl, compareRows, shipOneBook } from './bookBoard';
import { FIREFACTOR_TIER_CUTOFFS } from './stats';
import type { BoardRow } from './types';

const row = (slug: string, score: number, variantScore?: number): BoardRow =>
  ({
    player: { slug },
    fireScore: { score },
    variants:
      variantScore === undefined ? undefined : [{ line: 1.5, read: { score: variantScore } }],
  }) as unknown as BoardRow;

const good = FIREFACTOR_TIER_CUTOFFS.none + 20;
const bad = FIREFACTOR_TIER_CUTOFFS.none - 5;

describe('shipOneBook', () => {
  it('ships the default book and only names the others', () => {
    const board = shipOneBook(
      { fanduel: [row('a', good)], prizepicks: [row('b', good)] },
      ['prizepicks', 'fanduel'],
      [],
      7,
    );
    expect(board).toMatchObject({
      source: 'prizepicks',
      sources: ['prizepicks', 'fanduel'],
      medianRows: [],
      version: 7,
    });
    expect(board.rows.map((r) => r.player.slug)).toEqual(['b']);
  });

  it('drops rows with no read, keeping one whose alternate rung has it', () => {
    const board = shipOneBook(
      { prizepicks: [row('read', good), row('none', bad), row('demon', bad, good)] },
      ['prizepicks'],
      [],
      1,
    );
    expect(board.rows.map((r) => r.player.slug)).toEqual(['read', 'demon']);
  });

  it('falls to the first book with a read when the default has none', () => {
    const board = shipOneBook(
      { prizepicks: [row('x', bad)], sleeper: [], fanduel: [row('a', good)] },
      ['prizepicks', 'sleeper', 'fanduel'],
      [row('ours', good)],
      1,
    );
    expect(board.source).toBe('fanduel');
    expect(board.sources).toEqual(['fanduel']);
    expect(board.medianRows).toEqual([]);
  });

  it('ships our own line only when no book has a read', () => {
    const board = shipOneBook({ prizepicks: [row('x', bad)] }, ['prizepicks'], [row('ours', good)], 1);
    expect(board.source).toBeNull();
    expect(board.rows).toEqual([]);
    expect(board.medianRows.map((r) => r.player.slug)).toEqual(['ours']);
  });
});

describe('compareRows', () => {
  const order = (rows: BoardRow[]) => [...rows].sort(compareRows).map((r) => r.player.slug);

  it('ranks by the shown line, then by the best other rung', () => {
    expect(order([row('low', 40, 95), row('plain', 60), row('rung', 60, 80)])).toEqual([
      'rung',
      'plain',
      'low',
    ]);
  });

  it('puts exact ties in the same order however the rows arrive', () => {
    const rows = [row('b', 60), row('a', 60), row('c', 60)];
    expect(order(rows)).toEqual(['a', 'b', 'c']);
    expect(order(rows.reverse())).toEqual(['a', 'b', 'c']);
  });
});

it('ties a request for another book to the board that made it', () => {
  expect(bookBoardUrl('nba', 'fanduel', 1234)).toBe('/api/board/nba/fanduel?v=1234');
});
