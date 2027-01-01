// Per-book health for the lines ingest — pure and DB-free (same split as
// ingestHealth.ts), shared by the ingest, which writes it, and /status, which shows it.
//
// One dead book is invisible from the job level: the run succeeds because the others
// worked, so the job stays green while that book's board ages out of the 3-day window
// and disappears. Underdog was down for three months and DK Pick6 for six weeks that
// way, both on a green pipeline. So every run also records one IngestRun per feed, and
// a feed that keeps failing alerts, shows on /status, and falls back to RotoWire.

/** The feeds the lines ingest reads, by id. RotoWire carries RT Sports + sportsbooks. */
export const BOOK_FEEDS = [
  'prizepicks',
  'underdog',
  'sleeper',
  'pick6',
  'rotowire',
] as const;
export type BookFeed = (typeof BOOK_FEEDS)[number];

const JOB_PREFIX = 'lines:';
/** The IngestRun.job a feed's per-run record is stored under. */
export const bookJob = (feed: string): string => `${JOB_PREFIX}${feed}`;
/** Matches every per-feed record, for queries that want them or must exclude them. */
export const BOOK_JOB_FILTER = { startsWith: JOB_PREFIX } as const;

/** Consecutive failures before a feed counts as down. These books rate-limit and blip
 *  all the time and the lines already stored stay valid, so one or two means nothing. */
export const DOWN_AFTER = 3;
/** Repeat the alert this often while it stays down — about every two days. */
export const REMIND_EVERY = 24;

export type BookState =
  /** Last pull worked, or it has only just started failing and stored lines still hold. */
  | 'live'
  /** Down, but RotoWire's main lines are filling in (no alternate rungs). */
  | 'backup'
  /** Down with nothing filling in: its lines age off the site. */
  | 'down';

export function bookState(run: {
  failures: number;
  rowsWritten: number | null;
}): BookState {
  if (run.failures < DOWN_AFTER) return 'live';
  return (run.rowsWritten ?? 0) > 0 ? 'backup' : 'down';
}

/** Failures since the last success, from a feed's runs newest-first. */
export function failureStreak(runs: readonly { status: string }[]): number {
  const firstGood = runs.findIndex((r) => r.status === 'success');
  return firstGood === -1 ? runs.length : firstGood;
}

/**
 * What to tell the owner about a feed after this run, or null for nothing: once when
 * it goes down, a reminder while it stays down, and once when it comes back.
 */
export function bookAlert(feed: {
  label: string;
  /** Consecutive failures before this run. */
  priorFailures: number;
  /** This run's error, or null if it worked. */
  error: string | null;
  /** Backup lines written for it this run. */
  backupRows: number;
  /** When it last worked. */
  lastGood: Date | null;
}): string | null {
  const { label, priorFailures, error } = feed;
  if (error === null) {
    return priorFailures >= DOWN_AFTER
      ? `✅ **${label}** lines are coming in again.`
      : null;
  }
  const failures = priorFailures + 1;
  if (failures < DOWN_AFTER || (failures - DOWN_AFTER) % REMIND_EVERY !== 0) return null;
  const since = feed.lastGood
    ? ` Last good pull: ${feed.lastGood.toISOString().slice(0, 16).replace('T', ' ')} UTC.`
    : '';
  const effect =
    feed.backupRows > 0
      ? `Showing ${feed.backupRows.toLocaleString('en-US')} main lines from RotoWire instead, without the alternate lines.`
      : 'Nothing is filling in, so its lines will drop off the site within 3 days.';
  return `⚠️ **${label}** has failed ${failures} runs in a row. ${effect}${since}\n> ${error.slice(0, 400)}`;
}
