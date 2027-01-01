import { SPORT_LIST, SPORTS } from '@/lib/sports';
import { MoreLinksRow } from '@/components/RelatedLinks';

/** An id we don't have: a mistyped link, or a game played more than a few days ago. */
export default function GameNotFound() {
  return (
    <div className="mx-auto w-full max-w-3xl px-2 py-8 sm:px-4">
      <h1 className="text-2xl font-bold tracking-tight">We don&rsquo;t have that game</h1>
      <p className="mt-2 text-sm text-muted">
        Game pages come down a few days after the game is played. Pick a sport for the games coming
        up.
      </p>
      <MoreLinksRow
        label="Current boards"
        links={SPORT_LIST.map((sport) => ({ label: SPORTS[sport].name, href: `/${sport}` }))}
      />
    </div>
  );
}
