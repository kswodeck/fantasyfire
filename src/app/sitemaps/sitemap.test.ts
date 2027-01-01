import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SPORT_LIST } from '@/lib/sports';

const getDataFreshness = vi.fn();
const getSearchPlayers = vi.fn();
const getPropStatParams = vi.fn();
const getSearchGames = vi.fn();
vi.mock('@/lib/server/players', () => ({ getDataFreshness }));
vi.mock('@/lib/server/searchPages', () => ({ getSearchPlayers, getPropStatParams }));
vi.mock('@/lib/server/games', () => ({ getSearchGames }));

const { default: sitemap, generateSitemaps, sitemapUrls } = await import('./sitemap');
const { GET } = await import('../sitemap.xml/route');

const urls = async (id: string) =>
  (await sitemap({ id: Promise.resolve(id) })).map((e) => new URL(e.url).pathname);

beforeEach(() => {
  const played = new Date('2027-01-01T00:00:00Z');
  getDataFreshness.mockReset().mockResolvedValue('2027-01-01');
  getSearchPlayers
    .mockReset()
    .mockResolvedValue([{ slug: 'lebron-james', posBucket: 'F', lastGameDate: played }]);
  getPropStatParams
    .mockReset()
    .mockResolvedValue([{ slug: 'lebron-james', stat: 'reb', lastGameDate: played }]);
  getSearchGames
    .mockReset()
    .mockImplementation(async (sport: string) => (sport === 'nba' ? [{ externalId: '42' }] : []));
});

it('has a file for every league, and the index lists every file', async () => {
  const ids = generateSitemaps().map((f) => f.id);
  expect(ids).toEqual(['pages', 'games', ...SPORT_LIST]);
  const index = await GET().text();
  for (const url of sitemapUrls()) expect(index).toContain(`<loc>${url}</loc>`);
});

describe('a league file', () => {
  it('lists its sections, leaderboards, players and prop pages', async () => {
    const paths = await urls('nba');
    expect(paths).toEqual(
      expect.arrayContaining([
        '/nba',
        '/nba/players',
        '/nba/leaders/pts',
        '/nba/lebron-james',
        '/nba/lebron-james/reb',
      ]),
    );
    // Only redirects to a leaderboard.
    expect(paths).not.toContain('/nba/leaders');
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('survives a failed query', async () => {
    getSearchPlayers.mockRejectedValue(new Error('down'));
    expect(await urls('nba')).toContain('/nba/trends');
  });
});

it('lists upcoming games', async () => {
  expect(await urls('games')).toEqual(['/nba/game/42']);
});

it('dates only the pages whose last change it knows', async () => {
  const pages = await sitemap({ id: Promise.resolve('pages') });
  const date = (path: string) => pages.find((e) => new URL(e.url).pathname === path)?.lastModified;
  expect(date('/board')).toBe('2027-01-01');
  expect(date('/terms')).toBeUndefined();
});
