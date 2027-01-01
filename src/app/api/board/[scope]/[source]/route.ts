// GET /api/board/[scope]/[source]?v=<board version>
//
// One book's rows for a Heat Check board. The page ships one book and the browser asks
// here for the others (see lib/bookBoard.ts). Internal to the site, so not under /api/v1.
//
// `v` is the page's build time. It is not read: it makes the CDN keep one copy per board
// build, so an answer can be kept for an hour and is never older than the page asking.
import type { NextRequest } from 'next/server';
import type { BoardScope } from '@/lib/bookBoard';
import { jsonResponse } from '@/lib/api';
import { PROVIDED_SOURCE_LABELS } from '@/lib/providedSources';
import { getBookRows } from '@/lib/server/allSports';
import { isSport } from '@/lib/sports';

export const dynamic = 'force-dynamic';

const CACHE_SECONDS = 60 * 60;

const isScope = (s: string): s is BoardScope => s === 'all' || isSport(s);

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ scope: string; source: string }> },
): Promise<Response> {
  const { scope, source } = await params;
  if (!isScope(scope) || !Object.hasOwn(PROVIDED_SOURCE_LABELS, source)) {
    return jsonResponse({ error: 'Not found' }, { status: 404, request });
  }
  try {
    const rows = await getBookRows(scope, source);
    // A page only offers books that had rows, so an empty answer means a database blip or
    // lines pulled since. Neither should be remembered.
    const cacheSeconds =
      rows.length > 0 && request.nextUrl.searchParams.has('v') ? CACHE_SECONDS : undefined;
    return jsonResponse({ rows }, { request, cacheSeconds });
  } catch {
    return jsonResponse({ error: 'Service unavailable' }, { status: 503, request });
  }
}
