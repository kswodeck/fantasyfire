import type { Metadata } from 'next';
import Link from '@/components/AppLink';
import { notFound } from 'next/navigation';
import { Breadcrumbs } from '@/components/Breadcrumbs';
import { BoardExplorer } from '@/components/BoardExplorer';
import { GameLinks } from '@/components/GameLinks';
import { SportHubTiles } from '@/components/SportHubTiles';
import { SportSelect } from '@/components/SportSelect';
import {
  getBoard,
  getInjuryReport,
  getSourcedBoardsAndTrends,
  getTonightSlate,
  hasUpcomingGames,
} from '@/lib/server/players';
import { BOARD_DEPTH } from '@/lib/server/allSports';
import { orRetrySoon, tagBoard } from '@/lib/server/boardTag';
import { getSearchGames } from '@/lib/server/games';
import { getAvailableSources } from '@/lib/server/providedLines';
import { shipOneBook } from '@/lib/bookBoard';
import { DEFAULT_PROVIDED_SOURCE } from '@/lib/providedSources';
import { isOverOnly } from '@/lib/payoutVariant';
import { SPORT_LIST, SPORTS, isSport, type Sport } from '@/lib/sports';
import type { BoardRow, InjuryReportRow, TonightGame, TrendRow } from '@/lib/types';
import { OffSeasonFallback } from '@/components/OffSeasonFallback';

// Rebuilt when this sport's lines, injuries or stats change (see tagBoard); 6h is only
// the fallback.
export const revalidate = 21600;
export const dynamicParams = false;

export function generateStaticParams() {
  return SPORT_LIST.map((sport) => ({ sport }));
}

type PageProps = { params: Promise<{ sport: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { sport } = await params;
  if (!isSport(sport)) return { title: 'Not found' };
  const cfg = SPORTS[sport];
  const title = `${cfg.name} Heat Check — Today's Slate & Player Props`;
  const description = `The strongest recent-form ${cfg.name} player-prop reads, ranked by a sample-size-adjusted FireFactor from public game logs. Filter to today's slate or a single matchup, switch books, and open any player for the full read. Free, no login.`;
  return {
    title,
    description,
    alternates: { canonical: `/${sport}` },
    openGraph: { type: 'website', title, description, url: `/${sport}` },
  };
}

/**
 * The sport home IS the Heat Check — the full board (filters, player search,
 * matchups, every read) with the section tiles (Trends, Injuries, Players, …)
 * below. The old /[sport]/board URL permanently redirects here (next.config.ts), so
 * there is exactly one ranked list per sport instead of a hub that mirrored it.
 */
export default async function SportHome({ params }: PageProps) {
  const { sport: raw } = await params;
  if (!isSport(raw)) notFound();
  const sport: Sport = raw;
  await tagBoard(sport);
  const cfg = SPORTS[sport];
  // NFL plays weekly, so "today's slate" is framed as the week.
  const slateWord = sport === 'nfl' || sport === 'mls' || sport === 'cfb' ? 'This week' : 'Today';

  // Off-season (no scheduled games) → the auto board's "current" reads are stale,
  // so we show a season-leaders fallback instead. Default to in-season on error.
  const upcoming = await orRetrySoon(hasUpcomingGames(sport), true);

  // Real book lines available for this sport (PrizePicks, Underdog, …). Empty when
  // the feature is off / nothing's ingested — then we fall back to our median line.
  const sources = upcoming ? await getAvailableSources(sport) : [];
  const hasSources = sources.length > 0;
  const initialSource = sources.includes(DEFAULT_PROVIDED_SOURCE)
    ? DEFAULT_PROVIDED_SOURCE
    : (sources[0] ?? DEFAULT_PROVIDED_SOURCE);

  // One board per book (ranked vs that book's real line) + the slate, so the client can
  // toggle today / filter by matchup instantly (static/ISR). The page ships one book and
  // the names of the rest (see shipOneBook). The Trends tile's headline row shares the
  // boards' pool load (no extra egress).
  let boardsBySource: Record<string, BoardRow[]> = {};
  let medianRows: BoardRow[] = [];
  let slate: { date: string | null; games: TonightGame[] } = { date: null, games: [] };
  let topTrend: TrendRow | null = null;
  if (upcoming) {
    // A query that fails leaves its part of the page empty and the page rebuilds soon.
    const loadSlate = orRetrySoon(getTonightSlate(sport), slate);
    const medianBoard = () => orRetrySoon(getBoard(sport, BOARD_DEPTH), []);
    if (hasSources) {
      const [s, { boards, trends }] = await Promise.all([
        loadSlate,
        orRetrySoon(getSourcedBoardsAndTrends(sport, sources, BOARD_DEPTH, { limit: 3 }), {
          boards: {},
          trends: {},
        }),
      ]);
      slate = s;
      boardsBySource = boards;
      // The tile headlines a STANDARD-line trend when one exists (matching the
      // site-wide standard-first default); variant-only swings are the fallback.
      const trendList = trends[initialSource] ?? [];
      topTrend = trendList.find((r) => !isOverOnly(r.oddsType ?? null)) ?? trendList[0] ?? null;
      // Books are posting lines but not one produced a row (a scrape that landed
      // names we can't join, or a slate of props we hold no history for). Without
      // this the page dead-ends: BoardExplorer's median fallback is handed an empty
      // array, so it renders "no reads" while our own lines would have served. Only
      // pay for it on that path — the normal case has already returned rows.
      if (!Object.values(boards).some((r) => r.length > 0)) medianRows = await medianBoard();
    } else {
      [slate, medianRows] = await Promise.all([loadSlate, medianBoard()]);
    }
  }
  // Injuries are a nice-to-have on the tile — without them it shows the static hint.
  const [injuries, games] = await Promise.all([
    orRetrySoon<InjuryReportRow[]>(getInjuryReport(sport), []),
    orRetrySoon(getSearchGames(sport), []),
  ]);

  const board = shipOneBook(boardsBySource, sources, medianRows);
  const hasBoard =
    medianRows.length > 0 ||
    (hasSources && Object.values(boardsBySource).some((r) => r.length > 0));

  return (
    <div className="mx-auto w-full max-w-3xl px-2 py-8 sm:px-4">
      <Breadcrumbs
        className="mb-4"
        items={[{ label: 'Home', href: '/' }, { label: cfg.name }]}
      />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1 className="text-3xl font-bold tracking-tight">{cfg.name} Heat Check</h1>
        <SportSelect section="board" value={sport} includeAll />
      </div>
      <p className="mt-2 max-w-2xl text-sm text-muted">
        The strongest recent-form reads across{' '}
        {hasSources
          ? `every ${cfg.name} player the books have a line on`
          : `the most active ${cfg.name} players`}
        , ranked by our sample-size-adjusted{' '}
        <strong className="text-foreground">FireFactor</strong>.{' '}
        {hasSources ? (
          <>Lines are the real book numbers — switch books with the selector. </>
        ) : (
          <>
            Lines are our own book-style half-point line, centered on each
            player&rsquo;s typical game — not a sportsbook&rsquo;s posted number.{' '}
          </>
        )}
        Filter to {slateWord.toLowerCase()}&rsquo;s slate or a single matchup, and open a
        player to enter your own line and odds.
      </p>

      {!upcoming ? (
        <div className="mt-6">
          <OffSeasonFallback sport={sport} what="live reads" />
        </div>
      ) : hasBoard || slate.games.length > 0 ? (
        <div className="mt-6">
          <BoardExplorer
            sport={sport}
            board={board}
            games={slate.games}
            slateWord={slateWord}
            slateDate={slate.date}
          />
        </div>
      ) : (
        <p className="mt-6 rounded-xl border border-line bg-surface p-6 text-center text-sm text-muted">
          No board data yet — check back after the next nightly update, or{' '}
          <Link href={`/${sport}/players`} className="text-brand hover:text-brand-strong">
            browse all {cfg.name} players
          </Link>
          .
        </p>
      )}

      {/* Section hub — Trends, Injuries, Players, Leaders, Matchups at a glance.
          This IS the page's internal-link mesh: the tiles cover every section the
          old "Keep exploring" RelatedLinks listed (plus Injuries) with live
          one-liners instead of static hints, so a second links section would just
          repeat them. Sub-pages without tiles keep their RelatedLinks mesh. */}
      <section aria-labelledby="explore-heading" className="mt-10">
        <h2
          id="explore-heading"
          className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted"
        >
          Explore {cfg.name}
        </h2>
        <SportHubTiles
          sport={sport}
          games={slate.games}
          slateWord={slateWord}
          injuries={injuries}
          topTrend={topTrend}
        />
      </section>

      <GameLinks sport={sport} title={`Upcoming ${cfg.name} games`} games={games} />

      <p className="mt-4 text-xs leading-relaxed text-muted">
        Descriptive research from public game logs, ranked by a sample-size–adjusted
        FireFactor (recent hit rate vs the line, discounted for thin samples via a 95%
        Wilson interval) — not predictions, picks, or betting advice. We don&rsquo;t track
        who&rsquo;s active; confirm lineups, scratches, and injuries yourself.
      </p>
    </div>
  );
}
