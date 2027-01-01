import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const getBookRows = vi.fn();
vi.mock('@/lib/server/allSports', () => ({ getBookRows }));

const { GET } = await import('./route');

const get = (scope: string, source: string, query = '?v=1234') =>
  GET(new NextRequest(`https://example.test/api/board/${scope}/${source}${query}`), {
    params: Promise.resolve({ scope, source }),
  });

beforeEach(() => {
  getBookRows.mockReset().mockResolvedValue([{ rank: 1 }]);
});

describe('GET /api/board/[scope]/[source]', () => {
  it("returns a book's rows, kept by the CDN for that board version", async () => {
    const res = await get('nba', 'fanduel');
    expect(getBookRows).toHaveBeenCalledWith('nba', 'fanduel');
    expect(await res.json()).toEqual({ rows: [{ rank: 1 }] });
    expect(res.headers.get('cache-control')).toContain('s-maxage=3600');
  });

  it('serves the merged board', async () => {
    expect((await get('all', 'fanduel')).status).toBe(200);
  });

  it('does not let an empty answer, or one with no version, be remembered', async () => {
    expect((await get('nba', 'fanduel', '')).headers.get('cache-control')).toBeNull();
    getBookRows.mockResolvedValue([]);
    expect((await get('nba', 'fanduel')).headers.get('cache-control')).toBeNull();
  });

  it.each([
    ['cricket', 'fanduel'],
    ['nba', 'madeup'],
    ['nba', 'constructor'],
  ])('404s %s/%s without a query', async (scope, source) => {
    expect((await get(scope, source)).status).toBe(404);
    expect(getBookRows).not.toHaveBeenCalled();
  });

  it('reports a failure instead of an empty board', async () => {
    getBookRows.mockRejectedValue(new Error('db down'));
    expect((await get('nba', 'fanduel')).status).toBe(503);
  });
});
