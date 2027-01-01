import { describe, it, expect } from 'vitest';
import {
  bookAlert,
  bookState,
  DOWN_AFTER,
  failureStreak,
  REMIND_EVERY,
} from './bookHealth';

const base = { label: 'Underdog', error: 'HTTP 426', backupRows: 0, lastGood: null };

describe('failureStreak', () => {
  const runs = (s: string) =>
    [...s].map((c) => ({ status: c === '.' ? 'success' : 'failure' }));
  it('counts failures since the last success, newest first', () => {
    expect(failureStreak(runs('.xx'))).toBe(0);
    expect(failureStreak(runs('xx.x'))).toBe(2);
    expect(failureStreak(runs('xxx'))).toBe(3);
    expect(failureStreak([])).toBe(0);
  });
});

describe('bookState', () => {
  it('does not call a blip an outage', () => {
    expect(bookState({ failures: DOWN_AFTER - 1, rowsWritten: 0 })).toBe('live');
  });
  it('separates an outage with a backup from one without', () => {
    expect(bookState({ failures: DOWN_AFTER, rowsWritten: 900 })).toBe('backup');
    expect(bookState({ failures: DOWN_AFTER, rowsWritten: 0 })).toBe('down');
    expect(bookState({ failures: DOWN_AFTER, rowsWritten: null })).toBe('down');
  });
});

describe('bookAlert', () => {
  it('stays quiet through a blip, then fires once', () => {
    const fired = Array.from(
      { length: DOWN_AFTER + 3 },
      (_, prior) => bookAlert({ ...base, priorFailures: prior }) !== null,
    );
    expect(fired).toEqual([false, false, true, false, false, false]);
  });
  it('reminds while the book stays down', () => {
    expect(
      bookAlert({ ...base, priorFailures: DOWN_AFTER - 1 + REMIND_EVERY }),
    ).not.toBeNull();
  });
  it('says what visitors see, either way', () => {
    const prior = { ...base, priorFailures: DOWN_AFTER - 1 };
    expect(bookAlert(prior)).toContain('drop off the site');
    expect(bookAlert({ ...prior, backupRows: 1234 })).toContain('1,234 main lines');
  });
  it('announces recovery only from a real outage', () => {
    expect(bookAlert({ ...base, error: null, priorFailures: DOWN_AFTER })).toContain(
      'again',
    );
    expect(bookAlert({ ...base, error: null, priorFailures: 1 })).toBeNull();
  });
});
