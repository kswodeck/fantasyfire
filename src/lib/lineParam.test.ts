import { describe, it, expect } from 'vitest';
import { MAX_LINE, parseLineParam } from './lineParam';
import { lineSchema } from './schemas';

describe('parseLineParam', () => {
  it('agrees with the server-side schema on every value the URL can carry', () => {
    for (const raw of ['0', '0.5', '24.5', '500', '500.5', '-1', 'abc', 'NaN', 'Infinity', '1e2', ' 7.5 ']) {
      const parsed = lineSchema.safeParse(raw);
      expect(parseLineParam(raw), raw).toBe(parsed.success ? parsed.data : null);
    }
    expect(parseLineParam(String(MAX_LINE))).toBe(MAX_LINE);
  });
  it('reads a blank ?line= as absent, not as a line of 0', () => {
    expect(parseLineParam('')).toBeNull();
    expect(parseLineParam('  ')).toBeNull();
    expect(parseLineParam(null)).toBeNull();
  });
});
