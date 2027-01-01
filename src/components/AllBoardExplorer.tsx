'use client';

import { useMemo, useState } from 'react';
import { BoardTable } from './BoardTable';
import { SourceSelector } from './SourceSelector';
import { BoardPayoutControls } from './BoardPayoutControls';
import { useBoardPayoutFilter } from './useBoardPayoutFilter';
import { useBookBoard } from './useBookBoard';
import { BookBoardStatus } from './BookBoardStatus';
import { useSelectedSlate } from './SelectedSlateProvider';
import { SlateSwitch } from './SlateSwitch';
import type { LeanFilter } from './useListFilter';
import type { BookBoard } from '@/lib/bookBoard';
import { normalizeName } from '@/lib/slate';

const STEP = 25;

/**
 * The cross-sport ("All Sports") Heat Check board: every active league's reads merged
 * and ranked together by FireFactor, with a per-row league chip. Keeps the shared book
 * selector (a book just contributes the sports it lists; the page ships one book and the
 * others load when picked), the site-synced "Today only"
 * switch (each row checks its own sport's slate), the payout-variant filter
 * (PrizePicks demons/goblins, Underdog alternates + multiplier range), and a lean
 * (Over / Under) select. Name search + "show more" only — team/position filters are
 * sport-specific, so they live on the per-sport pages.
 */
export function AllBoardExplorer({
  board,
  todayTeamsBySport = {},
}: {
  board: BookBoard;
  /** Teams on each sport's current slate (today; this week for NFL). */
  todayTeamsBySport?: Record<string, string[]>;
}) {
  const book = useBookBoard('all', board);
  // No book has a readable row (all off-slate, all Passes, or a scrape gap) — show the
  // median-line board rather than an empty page, and say so below. Same substitution
  // the home cards make per league, for the same reason: our own line is a real read.
  //
  // The caption covers "no books at ALL" too, not just "books exist, none readable".
  // A row never says whose number it is, so the selector disappearing was the only
  // signal that the whole board had switched from a book's lines to ours — which
  // reads as the site quietly changing its mind rather than a stated substitution.
  const rows = book.source === null ? board.medianRows : book.rows;
  const usingMedian = book.source === null && rows.length > 0;

  // "Today only" (site-synced, default on) — a row is on the slate when its player's
  // team appears under its OWN sport's slate teams. No slate data → always all.
  const hasSlate = Object.keys(todayTeamsBySport).length > 0;
  const { mode, setMode } = useSelectedSlate();
  const effectiveMode = hasSlate ? mode : 'all';
  const teamSets = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const [sport, teams] of Object.entries(todayTeamsBySport)) m.set(sport, new Set(teams));
    return m;
  }, [todayTeamsBySport]);
  const slateRows =
    effectiveMode === 'all'
      ? rows
      : rows.filter(
          (r) =>
            r.player.teamAbbreviation != null &&
            teamSets.get(r.player.sport)?.has(r.player.teamAbbreviation) === true,
        );

  // Payout filter (variant kinds / Underdog multiplier range) over the current book.
  const payout = useBoardPayoutFilter(slateRows);

  const [query, setQuery] = useState('');
  const [lean, setLean] = useState<LeanFilter>('');
  const [visible, setVisible] = useState(STEP);
  const nq = normalizeName(query);
  const filtered = useMemo(
    () =>
      payout.rows.filter(
        (r) =>
          (nq === '' || normalizeName(r.player.fullName).includes(nq)) &&
          (lean === '' || r.fireScore.side === lean),
      ),
    [payout.rows, nq, lean],
  );
  const shown = filtered.slice(0, visible);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        {hasSlate ? (
          <SlateSwitch
            on={mode === 'today'}
            onChange={(on) => setMode(on ? 'today' : 'all')}
            label="Today only"
          />
        ) : (
          <span />
        )}
        {book.source !== null && (
          <SourceSelector sources={board.sources} value={book.source} onChange={book.setSource} />
        )}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input
          type="search"
          aria-label="Search players by name"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setVisible(STEP);
          }}
          placeholder="Search players…"
          className="w-40 rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand sm:w-44"
        />
        <select
          aria-label="Filter by lean direction"
          value={lean}
          onChange={(e) => {
            setLean(e.target.value as LeanFilter);
            setVisible(STEP);
          }}
          className="rounded-lg border border-line bg-surface px-3 py-2 text-sm text-foreground outline-none focus:border-brand"
        >
          <option value="">All leans</option>
          <option value="over">Over</option>
          <option value="under">Under</option>
        </select>
      </div>

      {book.source !== null && (payout.kindOptions.length >= 2 || payout.hasMult) && (
        <div className="mb-4">
          <BoardPayoutControls filter={payout} />
        </div>
      )}

      {/* State the substitution rather than passing our own line off as a book's. */}
      {usingMedian && (
        <p className="mb-3 rounded-xl border border-line bg-surface px-4 py-3 text-xs text-muted">
          No book has lines on the board right now, so these reads are priced against{' '}
          <strong className="text-foreground">our own median line</strong> instead of a
          book&rsquo;s number.
        </p>
      )}

      {book.source !== null && book.status !== 'ready' ? (
        <BookBoardStatus source={book.source} status={book.status} onRetry={book.retry} />
      ) : filtered.length === 0 ? (
        <p role="status" className="rounded-xl border border-line bg-surface p-6 text-center text-sm text-muted">
          {/* Never a bare "nothing matches" — say which of the three it is, since the
              reader can act on the first two and only wait out the third. */}
          {nq !== '' || lean !== '' || payout.active
            ? 'No reads match these filters.'
            : effectiveMode === 'today'
              ? 'Nothing on today’s slate clears a read yet. Switch off "Today only" to see every active player.'
              : 'No reads on the board right now — every line we have is too close to a coin flip to call. New lines land as the books post them.'}
        </p>
      ) : (
        <>
          <BoardTable
            rows={shown}
            source={book.source ?? undefined}
            initialLines={payout.initialLines}
            showSport
          />
          {visible < filtered.length && (
            <button
              type="button"
              onClick={() => setVisible((v) => v + STEP)}
              className="mt-3 w-full rounded-xl border border-line bg-surface py-2.5 text-sm font-medium text-brand transition-colors hover:bg-surface-2"
            >
              Show more ({filtered.length - visible} more)
            </button>
          )}
        </>
      )}
    </div>
  );
}
