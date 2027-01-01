// Which player and game pages are worth a search engine's time.
//
// The sitemap used to list every player ever stored: about 28,000, most of them college
// bench players with a couple of appearances. Pages like that have nothing to say, and
// listing them spends the crawling Google allows the site on them instead of on players
// people look up. They are still served, linked and open to indexing, just not advertised.
import { cache } from 'react';
import { db } from '@/lib/db';
import { PROP_STATS } from '@/lib/propStats';
import { defaultStatForSport, statKeysForSport, type StatKey } from '@/lib/stats';
import type { Sport } from '@/lib/sports';

/** Games a player needs in the last year for the page to hold a real hit rate. */
export const MIN_RECENT_GAMES = 5;
const RECENT_DAYS = 365;
/** A book pricing a player this recently means people are looking them up, however few
 *  games they have. */
const LINED_DAYS = 14;
/** Basketball box scores list everyone who checked in, so a game there has to be more
 *  than a cameo. Other feeds only record players who did something. */
const MIN_MINUTES: Partial<Record<Sport, number>> = { nba: 10, wnba: 10, cbb: 10 };

const DAY_MS = 86_400_000;

export interface SearchPlayer {
  slug: string;
  posBucket: string | null;
  lastGameDate: Date;
}

/**
 * The players whose pages belong in the sitemap, the ones people are likeliest to search
 * for first: those with a recent line, then by games played in the last year.
 *
 * cache(): the sitemap asks for the players and for their per-stat pages.
 */
export const getSearchPlayers = cache(async (sport: Sport): Promise<SearchPlayer[]> => {
  const now = Date.now();
  return db.$queryRaw<SearchPlayer[]>`
    SELECT p.slug, p."posBucket", MAX(s."gameDate") AS "lastGameDate"
    FROM "Player" p
    JOIN "PlayerGameStat" s ON s."playerId" = p.id
    LEFT JOIN (
      SELECT DISTINCT "playerId" FROM "ProvidedLine"
      WHERE sport = ${sport} AND "gameDate" >= ${new Date(now - LINED_DAYS * DAY_MS)}
    ) l ON l."playerId" = p.id
    WHERE p.sport = ${sport} AND s.sport = ${sport}
      AND s."gameDate" >= ${new Date(now - RECENT_DAYS * DAY_MS)}
    GROUP BY p.id, l."playerId"
    HAVING l."playerId" IS NOT NULL
      OR COUNT(*) FILTER (WHERE COALESCE(s.minutes, 999) >= ${MIN_MINUTES[sport] ?? 0}) >= ${MIN_RECENT_GAMES}
    ORDER BY (l."playerId" IS NOT NULL) DESC, COUNT(*) DESC, p.slug
  `;
});

/**
 * Valid (slug, stat) combos for the per-player prop pages: the top `limit` players above ×
 * PROP_STATS, skipping MLB pitchers (who have no hitting prop pages). The single source
 * for generateStaticParams and the sitemap.
 */
export async function getPropStatParams(
  sport: Sport,
  limit = 120,
): Promise<{ slug: string; stat: string; lastGameDate: Date }[]> {
  const players = (await getSearchPlayers(sport)).slice(0, limit);
  const out: { slug: string; stat: string; lastGameDate: Date }[] = [];
  for (const { slug, posBucket, lastGameDate } of players) {
    if (sport === 'mlb' && posBucket === 'P') continue;
    // The default stat's content lives on the base player page — skip it here so
    // /[slug]/[defaultStat] is never built or sitemapped (no near-duplicate).
    const def = defaultStatForSport(sport, posBucket);
    // Only the stats valid for this player's role — so an NFL WR never gets a
    // passing-yards page (a no-op intersection for NBA / MLB hitters).
    const valid = new Set<StatKey>(statKeysForSport(sport, posBucket));
    for (const stat of PROP_STATS[sport]) {
      if (stat !== def && valid.has(stat)) out.push({ slug, stat, lastGameDate });
    }
  }
  return out;
}
