import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DvpTableRow } from '@/lib/types';

const findMany = vi.fn();
vi.mock('@/lib/db', () => ({ db: { scheduledGame: { findMany } } }));
vi.mock('./players', () => ({ getDvpTable: vi.fn() }));

const { defenseNotes, getNextGames, getSearchGames, isSearchable } = await import('./games');

const team = (abbreviation: string, externalId: number) => ({ abbreviation, name: '', externalId });
const row = (over: object = {}) => ({
  externalId: 'g1',
  date: new Date('2027-01-02T00:00:00Z'),
  startTime: new Date('2027-01-03T00:30:00Z'),
  status: 'Scheduled',
  homeProbablePitcher: null,
  awayProbablePitcher: null,
  gameTotal: null,
  homeSpread: null,
  homeTeam: team('BOS', 2),
  awayTeam: team('LAL', 1),
  ...over,
});

beforeEach(() => {
  findMany.mockReset().mockResolvedValue([row()]);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('getSearchGames', () => {
  it('names the teams and leaves out games that were called off', async () => {
    findMany.mockResolvedValue([row(), row({ externalId: 'g2', status: 'Postponed' })]);
    const games = await getSearchGames('nba');
    expect(games.map((g) => g.externalId)).toEqual(['g1']);
    expect(games[0].away.name).toBe('Los Angeles Lakers');
  });

  it('asks for a posted line only in the college leagues', async () => {
    await getSearchGames('nba');
    expect(findMany.mock.calls[0][0].where.AND).toBeUndefined();
    await getSearchGames('cbb');
    expect(JSON.stringify(findMany.mock.calls[1][0].where.AND)).toContain('providedLines');
  });

  it("still counts tonight's lines once the UTC date has rolled over", async () => {
    vi.useFakeTimers({ now: new Date('2027-01-03T01:00:00Z') }); // 8pm Eastern on the 2nd
    await getSearchGames('cfb');
    expect(JSON.stringify(findMany.mock.calls[0][0].where.AND)).toContain('2027-01-02T00:00:00');
  });
});

describe('getNextGames', () => {
  const played = {
    externalId: 'g0',
    home: { abbr: 'BOS', name: 'Boston Celtics', externalId: 2 },
    away: { abbr: 'LAL', name: 'Los Angeles Lakers', externalId: 1 },
  } as Parameters<typeof getNextGames>[1];

  it("returns each team's first game only", async () => {
    findMany.mockResolvedValue([
      row({ externalId: 'lal', homeTeam: team('DEN', 3) }),
      row({ externalId: 'lal-later', homeTeam: team('UTA', 4) }),
      row({ externalId: 'bos', awayTeam: team('NYK', 5) }),
    ]);
    expect((await getNextGames('nba', played)).map((g) => g.externalId)).toEqual(['lal', 'bos']);
  });

  it('lists a rematch once', async () => {
    expect(await getNextGames('nba', played)).toHaveLength(1);
  });
});

describe('isSearchable', () => {
  const now = new Date('2027-01-02T20:00:00Z');
  const game = async (over: object = {}) => {
    findMany.mockResolvedValue([row(over)]);
    return (await getSearchGames('nba'))[0];
  };

  it('needs something to show', async () => {
    const g = await game();
    expect(isSearchable('nba', g, { reads: 3, hasLines: false }, now)).toBe(true);
    expect(isSearchable('nba', g, { reads: 0, hasLines: true }, now)).toBe(false);
  });

  it('needs a posted line in the college leagues', async () => {
    const g = await game();
    expect(isSearchable('cbb', g, { reads: 3, hasLines: false }, now)).toBe(false);
    expect(isSearchable('cbb', g, { reads: 3, hasLines: true }, now)).toBe(true);
  });

  it('ends with the game', async () => {
    const g = await game();
    const after = new Date('2027-01-03T12:00:00Z');
    expect(isSearchable('nba', g, { reads: 3, hasLines: true }, after)).toBe(false);
  });
});

describe('defenseNotes', () => {
  const table = (stat: 'pts' | 'reb', label: string, rank: number, over: object = {}) => ({
    combo: { stat, position: { value: label[0] as 'G' | 'F' | 'C', label } },
    rows: [
      { teamAbbreviation: 'BOS', rank, totalRanked: 30, avgAllowed: 10, lowSample: false, ...over },
    ] as DvpTableRow[],
  });
  const notes = (...tables: ReturnType<typeof table>[]) => {
    const { soft, tough } = defenseNotes('BOS', tables);
    return { soft: soft.map((n) => n.position), tough: tough.map((n) => n.position) };
  };

  it('keeps the two ends of the league and skips the middle', () => {
    expect(
      notes(table('pts', 'Guards', 2), table('pts', 'Forwards', 15), table('pts', 'Centers', 29)),
    ).toEqual({ soft: ['Guards'], tough: ['Centers'] });
  });

  it('lists a position once, by its most extreme stat', () => {
    const { soft } = defenseNotes('BOS', [
      table('pts', 'Guards', 5),
      table('reb', 'Guards', 1),
      table('pts', 'Forwards', 15),
    ]);
    expect(soft.map((n) => n.stat)).toEqual(['reb']);
  });

  it('goes by stat when every table is for the same position', () => {
    const { soft } = defenseNotes('BOS', [table('pts', 'Hitters', 1), table('reb', 'Hitters', 3)]);
    expect(soft.map((n) => n.stat)).toEqual(['pts', 'reb']);
  });

  it('draws nothing from a thin sample or a team it has no row for', () => {
    expect(notes(table('pts', 'Guards', 1, { lowSample: true }))).toEqual({ soft: [], tough: [] });
    expect(defenseNotes('NYK', [table('pts', 'Guards', 1)])).toEqual({ soft: [], tough: [] });
  });
});
