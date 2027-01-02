import { formatIsoDate } from '@/lib/format';
import { easternTime, matchup } from '@/lib/gamePage';
import type { Sport } from '@/lib/sports';
import type { TonightGame } from '@/lib/types';
import { RelatedLinks } from './RelatedLinks';

/** A busy college Saturday would otherwise be a wall of tiles; the sitemap has the rest. */
const MAX_GAMES = 15;

/** Links to game pages as plain server-rendered anchors. The board's own games picker is
 *  closed until tapped, so without these no crawler would find a game from the site. */
export function GameLinks({
  sport,
  title,
  games,
}: {
  sport: Sport;
  title: string;
  games: readonly TonightGame[];
}) {
  return (
    <RelatedLinks
      title={title}
      links={games.slice(0, MAX_GAMES).map((g) => ({
        label: matchup(sport, g),
        href: `/${sport}/game/${g.externalId}`,
        hint: `${formatIsoDate(g.date)}${g.startTime ? `, ${easternTime(g.startTime)}` : ''}`,
      }))}
    />
  );
}
