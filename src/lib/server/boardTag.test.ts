import { afterEach, describe, expect, it, vi } from 'vitest';

const revalidateTag = vi.fn();
const reads: unknown[] = [];
vi.mock('next/cache', () => ({
  revalidateTag,
  unstable_cache: (fn: () => unknown, key: string[], opts: unknown) => () => {
    reads.push({ key, opts });
    return fn();
  },
}));

const { orRetrySoon, revalidateBoards, tagBoard } = await import('./boardTag');

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  revalidateTag.mockClear();
  reads.length = 0;
});

describe('board tags', () => {
  it('files a page under its tag without setting a timer on it', async () => {
    await tagBoard('nba');
    // A numeric `revalidate` here would silently become the page's own.
    expect(reads).toEqual([{ key: ['board-tag', 'nba'], opts: { tags: ['board:nba'], revalidate: false } }]);
  });

  it('marks the changed sports and the mixed boards stale, serving the old one meanwhile', () => {
    revalidateBoards(new Set(['nba', 'nhl'] as const));
    expect(revalidateTag.mock.calls).toEqual([
      ['board:nba', 'max'],
      ['board:nhl', 'max'],
      ['board:all', 'max'],
    ]);
  });

  it('leaves every board alone when nothing changed', () => {
    revalidateBoards(new Set());
    expect(revalidateTag).not.toHaveBeenCalled();
  });
});

describe('orRetrySoon', () => {
  it('passes a result through without touching the timer', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    await expect(orRetrySoon(Promise.resolve([1]), [])).resolves.toEqual([1]);
    expect(reads).toEqual([]);
  });

  it('falls back and shortens the page timer when the work fails', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(orRetrySoon(Promise.reject(new Error('pool timeout')), [])).resolves.toEqual([]);
    expect(reads).toEqual([{ key: ['retry-soon'], opts: { revalidate: 300 } }]);
  });

  it('only falls back outside Next, where there is no page', async () => {
    vi.stubEnv('NEXT_RUNTIME', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(orRetrySoon(Promise.reject(new Error('down')), 0)).resolves.toBe(0);
    expect(reads).toEqual([]);
  });
});
