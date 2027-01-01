import { cache } from 'react';
import type { Metadata } from 'next';
import Link from '@/components/AppLink';
import { notFound } from 'next/navigation';
import { Breadcrumbs } from '@/components/Breadcrumbs';
import { GameLeans } from '@/components/GameLeans';
import { GameLinks } from '@/components/GameLinks';
import { GameTeamNotes } from '@/components/GameTeamNotes';
import { JsonLd } from '@/components/JsonLd';
import { ParkFactorNote } from '@/components/ParkFactorNote';
import { TeamLogo } from '@/components/TeamLogo';
import { MatchupTime } from '@/components/MatchupTime';
import { getBoard, getInjuryReport, getSourcedBoards } from '@/lib/server/players';
import {
  getDefenseNotes,
  getGame,
  getNextGames,
  getSearchGames,
  isSearchable,
} from '@/lib/server/games';
import { orRetrySoon, tagBoard } from '@/lib/server/boardTag';
import { getAvailableSources } from '@/lib/server/providedLines';
import { DEFAULT_PROVIDED_SOURCE } from '@/lib/providedSources';
import {
  easternTime,
  fullMatchup,
  gameEnd,
  isCalledOff,
  isOver,
  isRead,
  marketSentence,
  matchup,
  topReadSentence,
} from '@/lib/gamePage';
import { breadcrumbList, graph } from '@/lib/jsonLd';
import { formatIsoDate } from '@/lib/format';
import { SPORTS, isSport, type Sport } from '@/lib/sports';
import type { BoardRow, TonightGame } from '@/lib/types';

// Rebuilt when this sport's lines, injuries or stats change (see tagBoard); 6h is only
// the fallback.
export const revalidate = 21600;
export const dynamicParams = true;

export function generateStaticParams() {
  // Game ids are ephemeral (one slate's worth), so render on demand + ISR-cache rather
  // than pre-building — pre-rendering would run a board scan per game at build time.
  return [];
}

type PageProps = { params: Promise<{ sport: string; gameId: string }> };

/**
 * The game and its reads, once per render: the metadata needs them too, to decide whether
 * the page is worth indexing. Null for an id we don't have.
 *
 * The game lookup is deliberately not wrapped in orRetrySoon: a failed query must surface
 * as an error (search engines retry, and a cached page stays up), never as a 404.
 */
const loadGame = cache(async (sport: Sport, gameId: string) => {
  await tagBoard(sport);
  const game = await getGame(sport, gameId);
  if (!game) return null;
  const now = new Date();
  const over = isOver(game, now) || isCalledOff(game);
  if (over) return { game, over, sources: [], boards: {}, medianRows: [], index: false };

  // Same board as the sport's Heat Check, but only these two rosters are loaded and
  // ranked, with caps generous enough that neither team is truncated.
  const teams = [game.home.abbr, game.away.abbr].filter((a): a is string => !!a);
  const depth = { limit: 600, perStatCap: 60, teams };
  // Real book lines (PrizePicks, …) where any book has posted this game, else our own.
  const posted = await getAvailableSources(sport);
  const boards: Record<string, BoardRow[]> | null = posted.length
    ? await orRetrySoon(getSourcedBoards(sport, posted, depth), null)
    : {};
  const sources = posted.filter((s) => boards?.[s]?.length);
  const medianRows =
    sources.length > 0 ? [] : await orRetrySoon<BoardRow[] | null>(getBoard(sport, depth), null);

  const reads = [...Object.values(boards ?? {}).flat(), ...(medianRows ?? [])].filter(isRead);
  // A query that failed says nothing about the game, so it must not drop the page.
  const unknown = boards === null || medianRows === null;
  return {
    game,
    over,
    sources,
    boards: boards ?? {},
    medianRows: medianRows ?? [],
    index:
      unknown || isSearchable(sport, game, { reads: reads.length, hasLines: sources.length > 0 }, now),
  };
});

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { sport, gameId } = await params;
  const page = isSport(sport) ? await loadGame(sport, gameId) : null;
  if (!isSport(sport) || !page) return { title: 'Game not found' };
  const { game, index } = page;
  const title = `${matchup(sport, game)} Player Props, ${formatIsoDate(game.date)}`;
  const description = `${fullMatchup(game)} player props: the strongest reads on both teams with their hit rates, what each defense allows, and who is injured. Free, no login.`;
  const url = `/${sport}/game/${gameId}`;
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { type: 'website', title, description, url },
    // Once the game is over the page has no reads left, so it asks to be dropped then. The
    // date does it on time even if no search engine comes back to see the new page.
    robots: index
      ? { index: true, follow: true, unavailable_after: gameEnd(game).toISOString() }
      : { index: false, follow: true },
  };
}

export default async function GamePage({ params }: PageProps) {
  const { sport: raw, gameId } = await params;
  if (!isSport(raw)) notFound();
  const sport: Sport = raw;
  const page = await loadGame(sport, gameId);
  if (!page) notFound();
  const { game, over, sources, boards, medianRows } = page;
  const cfg = SPORTS[sport];
  const name = matchup(sport, game);

  return (
    <div className="mx-auto w-full max-w-3xl px-2 py-8 sm:px-4">
      <JsonLd
        data={graph([
          breadcrumbList([
            { name: 'Home', path: '/' },
            { name: cfg.name, path: `/${sport}` },
            { name, path: `/${sport}/game/${gameId}` },
          ]),
        ])}
      />
      <Breadcrumbs
        className="mb-4"
        items={[
          { label: 'Home', href: '/' },
          { label: cfg.name, href: `/${sport}` },
          { label: name },
        ]}
      />
      <GameHeader sport={sport} game={game} />
      <h1 className="mt-6 text-2xl font-bold tracking-tight">{name} player props</h1>
      {over ? (
        <FinishedGame sport={sport} game={game} />
      ) : (
        <>
          <p className="mb-5 mt-2 max-w-2xl text-sm text-muted">
            {fullMatchup(game)}, {formatIsoDate(game.date)}
            {game.startTime && ` at ${easternTime(game.startTime)}`}. {marketSentence(sport, game)}{' '}
            {topReadSentence((boards[topSource(sources)] ?? medianRows).find(isRead))}{' '}
            {sources.length > 0
              ? 'Lines are the real book numbers; switch books below.'
              : 'No book has posted this game yet, so each line is our own, centered on the player’s typical game.'}
          </p>
          <GameLeans
            sport={sport}
            game={game}
            boardsBySource={boards}
            sources={sources}
            defaultSource={topSource(sources)}
            medianRows={medianRows}
          />
          <GameContext sport={sport} game={game} />
        </>
      )}
      <p className="mt-8 text-xs leading-relaxed text-muted">
        Descriptive research from public game logs, ranked by a sample-size–adjusted FireFactor — not
        predictions, picks, or betting advice. Confirm lineups, scratches, and injuries yourself.
      </p>
    </div>
  );
}

const topSource = (sources: string[]): string =>
  sources.includes(DEFAULT_PROVIDED_SOURCE)
    ? DEFAULT_PROVIDED_SOURCE
    : (sources[0] ?? DEFAULT_PROVIDED_SOURCE);

function GameHeader({ sport, game }: { sport: Sport; game: TonightGame }) {
  const pitchers =
    sport === 'mlb' && (game.awayProbablePitcher || game.homeProbablePitcher)
      ? `${game.awayProbablePitcher ?? 'TBD'} vs ${game.homeProbablePitcher ?? 'TBD'}`
      : null;
  return (
    <header className="rounded-2xl border border-line bg-surface p-5">
      <div className="flex items-center justify-center gap-4">
        <TeamSide sport={sport} team={game.away} />
        <span className="text-sm font-semibold text-muted">@</span>
        <TeamSide sport={sport} team={game.home} />
      </div>
      <div className="mt-3 text-center text-xs text-muted">
        <span>{formatIsoDate(game.date)}</span>
        <MatchupTime iso={game.startTime} className="ml-1" />
        {pitchers && <div className="mt-1">Probables: {pitchers}</div>}
      </div>
    </header>
  );
}

/** What surrounds the reads: each defense, the injured, the ballpark, the other games. */
async function GameContext({ sport, game }: { sport: Sport; game: TonightGame }) {
  const teams = [game.away.abbr, game.home.abbr].filter((a): a is string => !!a);
  const [defense, injuries, games] = await Promise.all([
    orRetrySoon(getDefenseNotes(sport, teams), new Map()),
    orRetrySoon(getInjuryReport(sport, teams), []),
    orRetrySoon(getSearchGames(sport), []),
  ]);
  return (
    <>
      <GameTeamNotes sport={sport} game={game} defense={defense} injuries={injuries} />
      {/* Ballpark context for the venue (the home team's park) — MLB only. */}
      {sport === 'mlb' && (
        <div className="mt-6">
          <ParkFactorNote
            teamExternalId={game.home.externalId}
            teamName={game.home.name}
            context="game"
          />
        </div>
      )}
      <GameLinks
        sport={sport}
        title={`More ${SPORTS[sport].name} games`}
        games={games.filter((g) => g.externalId !== game.externalId)}
      />
    </>
  );
}

/** A played (or called-off) game has no live reads: send the visitor to what's next. */
async function FinishedGame({ sport, game }: { sport: Sport; game: TonightGame }) {
  const next = await orRetrySoon(getNextGames(sport, game), []);
  const cfg = SPORTS[sport];
  return (
    <>
      <p className="mt-2 max-w-2xl text-sm text-muted">
        {isCalledOff(game)
          ? `This game was called off (${game.status?.toLowerCase()}), so its reads are down.`
          : 'This game is over, so its reads are down.'}{' '}
        See{' '}
        <Link href={`/${sport}/accuracy`} className="text-brand hover:text-brand-strong">
          how past {cfg.name} reads did
        </Link>{' '}
        or the{' '}
        <Link href={`/${sport}`} className="text-brand hover:text-brand-strong">
          current {cfg.name} board
        </Link>
        .
      </p>
      <GameLinks sport={sport} title="Up next for these teams" games={next} />
    </>
  );
}

function TeamSide({ sport, team }: { sport: Sport; team: TonightGame['home'] }) {
  return (
    <div className="flex items-center gap-2">
      <TeamLogo sport={sport} externalId={team.externalId} abbr={team.abbr} size={32} />
      <span className="text-lg font-bold">{team.abbr ?? team.name}</span>
    </div>
  );
}
