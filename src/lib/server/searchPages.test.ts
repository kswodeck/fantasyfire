import { beforeEach, expect, it, vi } from 'vitest';
import { PROP_STATS } from '@/lib/propStats';

const queryRaw = vi.fn();
vi.mock('@/lib/db', () => ({ db: { $queryRaw: queryRaw } }));

const { getPropStatParams } = await import('./searchPages');

const player = (slug: string, posBucket: string) => ({
  slug,
  posBucket,
  lastGameDate: new Date('2027-01-01T00:00:00Z'),
});

beforeEach(() => {
  queryRaw.mockReset();
});

it('builds a prop page per stat, except the one the player page already leads with', async () => {
  queryRaw.mockResolvedValue([player('a', 'G')]);
  const stats = (await getPropStatParams('nba')).map((p) => p.stat);
  expect(stats).toHaveLength(PROP_STATS.nba.length - 1);
  expect(stats).not.toContain('pts');
});

it("keeps to the player's own markets", async () => {
  queryRaw.mockResolvedValue([player('wideout', 'WR')]);
  expect((await getPropStatParams('nfl')).map((p) => p.stat)).not.toContain('passYds');
  queryRaw.mockResolvedValue([player('pitcher', 'P')]);
  expect(await getPropStatParams('mlb')).toEqual([]);
});

it('takes the players people are likeliest to search for', async () => {
  queryRaw.mockResolvedValue([player('first', 'G'), player('second', 'G')]);
  const slugs = (await getPropStatParams('nba', 1)).map((p) => p.slug);
  expect(new Set(slugs)).toEqual(new Set(['first']));
});
