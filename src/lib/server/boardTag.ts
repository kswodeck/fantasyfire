// Rebuild the boards when their lines change, not on a clock.
//
// Every board page calls tagBoard() while it renders, which files the page under a cache
// tag. After an ingest changes a sport's lines, injuries or stats it posts that sport to
// /api/revalidate, and revalidateBoards() marks every page under the tag stale. The pages'
// own `revalidate` (6h) is only the safety net, for a ping that never arrived and for the
// slate rolling over.
//
// Tags rather than revalidatePath(), for two reasons:
//  - 'max' keeps serving the current board while the new one is built, so nobody waits
//    for a rebuild. revalidatePath() makes the next visitor wait.
//  - revalidatePath() also expires everything the page read through sharedCache, so each
//    ping would rerun the season-wide defence queries that only change once a night.
import { revalidateTag, unstable_cache } from 'next/cache';
import { SPORT_LIST, type Sport } from '@/lib/sports';

/** A board for one sport, or one that mixes them all (home and /board). */
type Board = Sport | 'all';

const tagOf = (board: Board): string => `board:${board}`;

// Next 16 attaches a tag to a page only through something cached with that tag, and
// cacheTag() needs the cacheComponents mode this app does not use. So each tag has an
// empty cached value whose only job is to carry it. `revalidate: false` matters: a
// number here would become the page's own timer (see sharedCache.ts).
const markers = new Map(
  ([...SPORT_LIST, 'all'] as Board[]).map((board) => [
    board,
    unstable_cache(async () => true, ['board-tag', board], { tags: [tagOf(board)], revalidate: false }),
  ]),
);

/** Call once while rendering a board page: files it under the board's tag. */
export async function tagBoard(board: Board): Promise<void> {
  await markers.get(board)?.();
}

/** Mark the boards showing these sports stale. Route handlers only. */
export function revalidateBoards(sports: ReadonlySet<Sport>): void {
  if (sports.size === 0) return;
  for (const board of [...sports, 'all'] as Board[]) revalidateTag(tagOf(board), 'max');
}

/** How soon a page built without some of its data is allowed to rebuild, in seconds. */
const RETRY_SECONDS = 5 * 60;
const shortTimer = unstable_cache(async () => true, ['retry-soon'], { revalidate: RETRY_SECONDS });

/**
 * `work`, or `fallback` when it fails, in which case the page being rendered rebuilds
 * within minutes. Without this a database blip during a rebuild would leave a board with
 * a hole in it, or an empty one, until the next ping or the six-hour fallback.
 *
 * Reading a short-lived cached value is what shortens the timer: see sharedCache.ts.
 * Outside Next (ingest scripts, tests) there is no page, so it only falls back.
 */
export async function orRetrySoon<T>(work: Promise<T>, fallback: T): Promise<T> {
  try {
    return await work;
  } catch (e) {
    console.warn('[boards] rendering without some data:', e instanceof Error ? e.message : e);
    if (process.env.NEXT_RUNTIME) await shortTimer();
    return fallback;
  }
}
