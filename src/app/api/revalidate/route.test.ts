import { beforeEach, describe, expect, it, vi } from 'vitest';

const revalidatePath = vi.fn();
const revalidateTag = vi.fn();
vi.mock('next/cache', () => ({
  revalidatePath,
  revalidateTag,
  unstable_cache: (fn: unknown) => fn,
}));

const { POST } = await import('./route');

const post = (body: unknown, secret = 's3cret') =>
  POST(
    new Request('https://example.test/api/revalidate', {
      method: 'POST',
      headers: { 'x-revalidate-secret': secret },
      body: JSON.stringify(body),
    }) as never,
  );

beforeEach(() => {
  vi.stubEnv('REVALIDATE_SECRET', 's3cret');
  revalidatePath.mockClear();
  revalidateTag.mockClear();
});

describe('POST /api/revalidate', () => {
  it('refreshes player pages by path and boards by sport', async () => {
    const res = await post({ paths: ['/nba/lebron-james', '/nba/lebron-james'], boards: ['nba'] });
    expect(await res.json()).toEqual({ revalidated: 2 });
    expect(revalidatePath.mock.calls).toEqual([['/nba/lebron-james']]);
    expect(revalidateTag.mock.calls.map(([tag]) => tag)).toEqual(['board:nba', 'board:all']);
  });

  it('still takes paths alone, without touching a board', async () => {
    expect((await post({ paths: ['/nba/lebron-james/pts'] })).status).toBe(200);
    expect(revalidateTag).not.toHaveBeenCalled();
  });

  it.each([{}, { boards: [] }, { boards: ['cricket'] }, { paths: ['//evil.test'] }])(
    'refuses %j',
    async (body) => {
      expect((await post(body)).status).toBe(400);
      expect(revalidatePath).not.toHaveBeenCalled();
      expect(revalidateTag).not.toHaveBeenCalled();
    },
  );

  it('needs the secret', async () => {
    expect((await post({ boards: ['nba'] }, 'wrong')).status).toBe(401);
    expect(revalidateTag).not.toHaveBeenCalled();
  });
});
