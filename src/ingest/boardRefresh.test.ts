import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sleep = vi.fn();
vi.mock('node:timers/promises', () => ({ setTimeout: sleep }));
vi.mock('../lib/site', () => ({ SITE: { url: 'https://site.test' } }));

const { boardPaths, refreshBoards } = await import('./boardRefresh');

const fetchMock = vi.fn();
const log = vi.spyOn(console, 'log');
const warn = vi.spyOn(console, 'warn');

beforeEach(() => {
  vi.stubEnv('REVALIDATE_SECRET', 's3cret');
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset().mockImplementation(async () => new Response('ok'));
  log.mockReset().mockImplementation(() => {});
  warn.mockReset().mockImplementation(() => {});
  sleep.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('lists the mixed boards and each changed sport', () => {
  expect(boardPaths(['nba', 'nhl'])).toEqual(['/', '/board', '/nba', '/nhl']);
  expect(boardPaths([])).toEqual([]);
});

describe('refreshBoards', () => {
  const requested = () => fetchMock.mock.calls.map(([url]) => String(url));

  it('marks the boards stale first, then opens each one', async () => {
    await refreshBoards(['nba'], 'test');
    expect(requested()).toEqual([
      'https://site.test/api/revalidate',
      'https://site.test/',
      'https://site.test/board',
      'https://site.test/nba',
    ]);
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({ boards: ['nba'] });
    expect(init.headers['x-revalidate-secret']).toBe('s3cret');
  });

  it('gives the site a moment to mark them before opening any', async () => {
    sleep.mockImplementation(async () => {
      expect(requested()).toEqual(['https://site.test/api/revalidate']);
    });
    await refreshBoards(['nba'], 'test');
    expect(sleep).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('/nba 200'));
  });

  it('asks nothing when no board changed', async () => {
    await refreshBoards([], 'test');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('only logs when the secret is missing', async () => {
    vi.stubEnv('REVALIDATE_SECRET', '');
    await refreshBoards(['nba'], 'test');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('skipped: no-secret'));
  });

  it('does not open pages the site refused to mark stale', async () => {
    fetchMock.mockResolvedValueOnce(new Response('no', { status: 401 }));
    await refreshBoards(['nba'], 'test');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('HTTP 401'));
  });

  it('never fails the ingest when the site is down', async () => {
    fetchMock.mockRejectedValue(new Error('connect refused'));
    await expect(refreshBoards(['nba'], 'test')).resolves.toBeUndefined();
  });

  it('carries on when one page does not open', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('ok'))
      .mockRejectedValueOnce(new Error('timed out'));
    await refreshBoards(['nba'], 'test');
    expect(requested().at(-1)).toBe('https://site.test/nba');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('/ failed (timed out)'));
  });
});
