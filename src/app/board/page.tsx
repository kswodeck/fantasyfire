import type { Metadata } from 'next';
import Link from '@/components/AppLink';
import { Breadcrumbs } from '@/components/Breadcrumbs';
import { SportSelect } from '@/components/SportSelect';
import { AllBoardExplorer } from '@/components/AllBoardExplorer';
import { getAllSportsBoard } from '@/lib/server/allSports';
import { AllSportsNav } from '@/components/AllSportsNav';
import { tagBoard } from '@/lib/server/boardTag';

// Rebuilt when any sport's lines change (see tagBoard); 6h is only the fallback.
export const revalidate = 21600;

export const metadata: Metadata = {
  title: 'Heat Check — Player Props Ranked by FireFactor',
  description:
    'The strongest recent-form player-prop reads across every in-season league, merged into one board and ranked by our sample-size-adjusted FireFactor. Switch books or pick a single sport. Free, no login.',
  alternates: { canonical: '/board' },
  openGraph: { type: 'website', title: 'Heat Check', url: '/board' },
};

export default async function AllBoardPage() {
  await tagBoard('all');
  const { board, hasBoard, todayTeamsBySport, anyUpcoming } = await getAllSportsBoard();

  return (
    <div className="mx-auto w-full max-w-3xl px-2 py-8 sm:px-4">
      {/* Cross-surface tabs (Heat Check / Trends / Accuracy), mirroring the
          single-sport section nav. */}
      <AllSportsNav />
      <Breadcrumbs
        className="mb-4"
        items={[{ label: 'Home', href: '/' }, { label: 'Heat Check' }]}
      />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1 className="text-3xl font-bold tracking-tight">Heat Check</h1>
        <SportSelect section="board" value="all" includeAll />
      </div>
      <p className="mt-2 max-w-2xl text-sm text-muted">
        The strongest recent-form reads across every in-season league, merged into one
        board and ranked by our sample-size-adjusted{' '}
        <strong className="text-foreground">FireFactor</strong>. Each row is tagged with
        its sport — switch books with the selector, or pick a single sport above.
      </p>

      {!anyUpcoming || !hasBoard ? (
        <p className="mt-6 rounded-xl border border-line bg-surface p-6 text-center text-sm text-muted">
          No games on the board across any sport right now. Browse the season&rsquo;s{' '}
          <Link href="/nba/leaders" className="text-brand hover:text-brand-strong">
            leaders
          </Link>{' '}
          instead, or open a single sport above.
        </p>
      ) : (
        <div className="mt-6">
          <AllBoardExplorer board={board} todayTeamsBySport={todayTeamsBySport} />
        </div>
      )}

      <p className="mt-6 text-xs leading-relaxed text-muted">
        Descriptive research from public game logs, ranked by a sample-size–adjusted
        FireFactor — not predictions, picks, or betting advice. We don&rsquo;t track
        who&rsquo;s active; confirm lineups, scratches, and injuries yourself.
      </p>
    </div>
  );
}
