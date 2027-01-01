import { beforeEach, describe, expect, it, vi } from 'vitest';

const findMany = vi.fn();
const groupBy = vi.fn();
vi.mock('@/lib/db', () => ({ db: { providedLine: { findMany, groupBy } } }));
vi.mock('next/cache', () => ({ revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn }));

const { getBoardLines, getLinedPlayerIds, rankLinedPlayers } = await import('./providedLines');

const DAY = (d: string) => new Date(`2027-01-${d}T00:00:00Z`);

beforeEach(() => {
  vi.stubEnv('PROVIDED_LINES_ENABLED', 'true');
  findMany.mockReset().mockResolvedValue([]);
  groupBy.mockReset().mockResolvedValue([]);
});

describe('getBoardLines', () => {
  const line = (over: object) => ({
    playerId: 1,
    stat: 'pts',
    source: 'prizepicks',
    line: 20.5,
    oddsType: 'standard',
    multiplier: null,
    overOdds: null,
    underOdds: null,
    gameDate: DAY('02'),
    ...over,
  });

  it('reads every book and the quotes in one query', async () => {
    findMany.mockResolvedValue([
      line({ line: 24.5, oddsType: 'demon' }),
      line({}),
      line({ source: 'fanduel', line: 21.5, overOdds: -120, underOdds: -102 }),
    ]);
    const { ladders, quotes } = await getBoardLines('nba', [1]);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect([...ladders.keys()]).toEqual(['prizepicks', 'fanduel']);
    expect(ladders.get('fanduel')?.get('1:pts')?.map((v) => v.line)).toEqual([21.5]);
    expect(quotes.get('1:pts')).toEqual([{ line: 21.5, overOdds: -120, underOdds: -102 }]);
  });

  it('lists rungs by line, however recently each was written', async () => {
    findMany.mockResolvedValue([
      line({ line: 24.5, oddsType: 'demon' }),
      line({ line: 16.5, oddsType: 'goblin' }),
      line({}),
    ]);
    const { ladders } = await getBoardLines('nba', [1]);
    expect(ladders.get('prizepicks')?.get('1:pts')?.map((v) => v.line)).toEqual([16.5, 20.5, 24.5]);
  });

  it("keeps each book's own newest day", async () => {
    findMany.mockResolvedValue([
      line({ source: 'prizepicks', gameDate: DAY('02') }),
      line({ source: 'prizepicks', gameDate: DAY('01'), line: 18.5 }),
      line({ source: 'sleeper', gameDate: DAY('01'), line: 19.5 }),
    ]);
    const { ladders } = await getBoardLines('nba', [1]);
    expect(ladders.get('prizepicks')?.get('1:pts')?.map((v) => v.line)).toEqual([20.5]);
    expect(ladders.get('sleeper')?.get('1:pts')?.map((v) => v.line)).toEqual([19.5]);
  });

  it('asks nothing when the feature is off', async () => {
    vi.stubEnv('PROVIDED_LINES_ENABLED', 'false');
    expect((await getBoardLines('nba', [1])).ladders.size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe('rankLinedPlayers', () => {
  const today = DAY('02');
  const on = (playerId: number, d: string, lines = 10) => ({ playerId, gameDate: DAY(d), lines });

  it('puts the soonest slate to come first and finished days last', () => {
    const rows = [on(1, '01'), on(2, '05'), on(3, '02'), on(4, '03')];
    expect(rankLinedPlayers(rows, today, 10)).toEqual([3, 4, 2, 1]);
  });

  it('breaks a tie by how much the books offer on the player', () => {
    expect(rankLinedPlayers([on(1, '02', 3), on(2, '02', 40)], today, 10)).toEqual([2, 1]);
  });

  it('counts a player once, by their best day, and cuts at the limit', () => {
    const rows = [on(1, '01', 99), on(1, '02', 5), on(2, '02', 4), on(3, '04', 50)];
    expect(rankLinedPlayers(rows, today, 2)).toEqual([1, 2]);
  });
});

describe('getLinedPlayerIds', () => {
  it('narrows by book and team in the database', async () => {
    await getLinedPlayerIds('nba', { sources: ['fanduel'], teams: ['BOS'], limit: 5 });
    expect(groupBy.mock.calls[0][0].where).toMatchObject({
      sport: 'nba',
      source: { in: ['fanduel'] },
      player: { team: { abbreviation: { in: ['BOS'] } } },
    });
  });

  it('reads no teams as nobody, and an absent filter as everybody', async () => {
    await getLinedPlayerIds('nba', { teams: [], limit: 5 });
    await getLinedPlayerIds('nba', { limit: 5 });
    expect(groupBy.mock.calls[0][0].where.player).toEqual({ team: { abbreviation: { in: [] } } });
    expect(groupBy.mock.calls[1][0].where).not.toHaveProperty('player');
  });
});
