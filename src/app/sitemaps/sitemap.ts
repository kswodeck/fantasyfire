import type { MetadataRoute } from 'next';
import { LEADER_STATS } from '@/lib/leaderStats';
import { getDataFreshness } from '@/lib/server/players';
import { getPropStatParams, getSearchPlayers } from '@/lib/server/searchPages';
import { getSearchGames } from '@/lib/server/games';
import { absoluteUrl } from '@/lib/site';
import { sectionHref, sportSections } from '@/lib/sportNav';
import { isSport, SPORT_LIST, type Sport } from '@/lib/sports';

// One file per league, one for upcoming games and one for everything else, served at
// /sitemaps/sitemap/<id>.xml and listed by /sitemap.xml (see ../sitemap.xml/route.ts; Next
// won't build both from the app root). Separate files show in Search Console how much of
// each league is indexed, and the short games file can be re-read daily without the
// player lists.
export const revalidate = 21600; // 6h

type Entry = MetadataRoute.Sitemap[number];

export function generateSitemaps(): { id: string }[] {
  return ['pages', 'games', ...SPORT_LIST].map((id) => ({ id }));
}

/** The address of every file generateSitemaps() builds. */
export const sitemapUrls = (): string[] =>
  generateSitemaps().map(({ id }) => absoluteUrl(`/sitemaps/sitemap/${id}.xml`));

export default async function sitemap({
  id,
}: {
  id: Promise<string>;
}): Promise<MetadataRoute.Sitemap> {
  const file = await id;
  if (isSport(file)) return sportPages(file);
  return file === 'games' ? gamePages() : generalPages();
}

// A search engine only trusts `lastModified` while it is accurate, so it is left out of
// anything we can't date. Every query falls back to nothing: a database blip costs some
// URLs until the next rebuild, not the file.
const on = (path: string, lastModified?: Date | string | null, rest: Partial<Entry> = {}): Entry => ({
  url: absoluteUrl(path),
  ...(lastModified ? { lastModified } : {}),
  ...rest,
});

async function sportPages(sport: Sport): Promise<MetadataRoute.Sitemap> {
  const [fresh, players, props] = await Promise.all([
    getDataFreshness(sport).catch(() => null),
    getSearchPlayers(sport).catch(() => []),
    getPropStatParams(sport).catch(() => []),
  ]);
  const sections = sportSections(sport).filter((s) => s.seg !== 'leaders');
  return [
    ...sections.map((s) => on(sectionHref(sport, s.seg), fresh, { priority: s.seg ? 0.7 : 0.9 })),
    ...LEADER_STATS[sport].map((stat) => on(`/${sport}/leaders/${stat}`, fresh, { priority: 0.6 })),
    ...players.map((p) => on(`/${sport}/${p.slug}`, p.lastGameDate, { priority: 0.7 })),
    ...props.map((p) => on(`/${sport}/${p.slug}/${p.stat}`, p.lastGameDate, { priority: 0.6 })),
  ];
}

async function gamePages(): Promise<MetadataRoute.Sitemap> {
  const perSport = await Promise.all(
    SPORT_LIST.map(async (sport) => {
      const games = await getSearchGames(sport).catch(() => []);
      return games.map((g) =>
        on(`/${sport}/game/${g.externalId}`, null, { priority: 0.8, changeFrequency: 'hourly' }),
      );
    }),
  );
  return perSport.flat();
}

async function generalPages(): Promise<MetadataRoute.Sitemap> {
  const dates = await Promise.all(SPORT_LIST.map((s) => getDataFreshness(s).catch(() => null)));
  const fresh = dates.filter((d) => d !== null).sort().at(-1);
  return [
    on('/', fresh, { priority: 1 }),
    on('/board', fresh, { priority: 0.9 }),
    on('/trends', fresh, { priority: 0.7 }),
    on('/accuracy', fresh, { priority: 0.7 }),
    ...[
      '/how-it-works',
      '/methodology',
      '/glossary',
      '/faq',
      '/about',
      '/books',
      '/responsible-gaming',
      '/contact',
      '/privacy',
      '/terms',
    ].map((path) => on(path, null, { priority: 0.4 })),
  ];
}
