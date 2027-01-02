// src/ingest/boardRefresh.ts
//
// Tell the site a sport's boards are out of date, then open them so the next visitor
// already gets the new version. Best-effort: a failure here never fails an ingest, since
// every board also rebuilds on its own timer (see lib/server/boardTag.ts).
import { setTimeout as sleep } from 'node:timers/promises';
import { submitBoardRevalidate } from '../lib/revalidate';
import { SITE } from '../lib/site';
import type { Sport } from '../lib/sports';

/** A rebuild scores every player with a line, so allow well past a normal page load. */
const OPEN_TIMEOUT_MS = 30_000;

/** Marking a page stale takes a moment to reach the CDN. Opened sooner, a page is served
 *  from cache as if nothing had changed, and is left for a visitor to rebuild. */
const SETTLE_MS = 2_000;

/** The boards that show any of these sports. Game pages are left to their visitors. */
export function boardPaths(sports: readonly Sport[]): string[] {
  return sports.length === 0 ? [] : ['/', '/board', ...sports.map((s) => `/${s}`)];
}

export async function refreshBoards(sports: readonly Sport[], job: string): Promise<void> {
  if (sports.length === 0) return;
  try {
    const result = await submitBoardRevalidate(sports, SITE.url);
    if (result.skippedReason) {
      console.log(`[${job}] board refresh skipped: ${result.skippedReason}.`);
      return;
    }
    if (!result.ok) {
      console.warn(`[${job}] board refresh not accepted (HTTP ${result.status}).`);
      return;
    }
    await sleep(SETTLE_MS);
    const opened: string[] = [];
    for (const path of boardPaths(sports)) opened.push(await openPage(path));
    console.log(`[${job}] refreshed boards: ${opened.join(', ')}.`);
  } catch (e) {
    console.warn(`[${job}] board refresh error (non-fatal): ${(e as Error).message}`);
  }
}

/** Load one page, which makes the site rebuild it if it is stale. */
async function openPage(path: string): Promise<string> {
  try {
    const res = await fetch(new URL(path, SITE.url), { signal: AbortSignal.timeout(OPEN_TIMEOUT_MS) });
    await res.arrayBuffer();
    return `${path} ${res.status} ${res.headers.get('x-vercel-cache') ?? ''}`.trim();
  } catch (e) {
    return `${path} failed (${(e as Error).message})`;
  }
}
