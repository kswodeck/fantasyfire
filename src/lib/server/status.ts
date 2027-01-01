// Ingest health + data-freshness, read from the IngestRun audit table and the data
// tables. Powers /status and /api/v1/status. Server-only (touches the DB).
import 'server-only';
import { db } from '@/lib/db';
import { SPORT_LIST, type Sport } from '@/lib/sports';
import {
  BOOK_FEEDS,
  BOOK_JOB_FILTER,
  bookJob,
  bookState,
  failureStreak,
  type BookFeed,
  type BookState,
} from '@/lib/bookHealth';
// Pure freshness rules live in a DB-free module so they can be unit-tested
// (this file is server-only). Re-exported so existing importers are unaffected.
import {
  affectsHealthBanner,
  runIsStale,
  HEALTH_CRITICAL_OPTIONAL,
  STALE_AFTER_MS,
  ZERO_ROWS_IS_STALE,
} from '@/lib/ingestHealth';
export { affectsHealthBanner, runIsStale, HEALTH_CRITICAL_OPTIONAL, STALE_AFTER_MS, ZERO_ROWS_IS_STALE };

/** Jobs we expect to run nightly, in pipeline order. */
export const KNOWN_JOBS = ['nba', 'mlb', 'nfl', 'nhl', 'wnba', 'mls', 'cfb', 'cbb', 'schedule', 'injuries', 'indexnow'] as const;
/** Best-effort / opt-in jobs (provided lines, social, push, metrics, prune): shown
 *  when they've ever run so the page reflects the whole pipeline. Most never flip
 *  the health banner — each is inert until its env/secrets are configured — but see
 *  HEALTH_CRITICAL_OPTIONAL: provided lines does, because the boards depend on it. */
export const OPTIONAL_JOBS = ['providedlines', 'social', 'push', 'metrics', 'prune'] as const;
export type JobName = (typeof KNOWN_JOBS)[number] | (typeof OPTIONAL_JOBS)[number];

export interface JobStatus {
  job: JobName;
  lastStatus: 'success' | 'failure' | null;
  /** ISO timestamp of the last run's start, or null if it has never run. */
  lastRunAt: string | null;
  durationMs: number | null;
  rowsWritten: number | null;
  error: string | null;
  /** Last successful run missing, older than the cadence, or (for jobs in
   *  ZERO_ROWS_IS_STALE) successful but empty-handed. See runIsStale. */
  stale: boolean;
  /** True for a sport pull whose sport has no upcoming slate or recent games —
   *  staleness is expected and shouldn't read as a problem. */
  offSeason?: boolean;
}

export interface SportFreshness {
  sport: Sport;
  /** ISO date (YYYY-MM-DD) of the most recent completed game in the DB. */
  lastGameDate: string | null;
  /** Total player-game stat rows for the sport. */
  statRows: number;
  /** Scheduled games today or later (the upcoming slate). */
  upcomingGames: number;
}

/** One book feed inside the lines ingest (see src/lib/bookHealth.ts). */
export interface BookStatus {
  feed: BookFeed;
  state: BookState;
  /** ISO timestamp of its last successful pull, or null if none is on record. */
  lastGoodAt: string | null;
  /** Lines from its last good pull, or from RotoWire when `state` is "backup". */
  lines: number | null;
}

export interface IngestStatus {
  generatedAt: string;
  jobs: JobStatus[];
  sports: SportFreshness[];
  /** Empty until the lines ingest has recorded its first per-book results. */
  books: BookStatus[];
  /** True when every job that gates the banner ran successfully within the cadence:
   *  the in-season sport pulls, plus provided lines. See affectsHealthBanner. A book
   *  that is down with no backup also clears it. */
  healthy: boolean;
}

async function getBookStatus(): Promise<BookStatus[]> {
  const [recent, lastGood] = await Promise.all([
    db.ingestRun.findMany({
      where: { job: BOOK_JOB_FILTER },
      orderBy: { startedAt: 'desc' },
      take: BOOK_FEEDS.length * 10, // enough runs each to tell a blip from an outage
      select: { job: true, status: true, rowsWritten: true },
    }),
    db.ingestRun.groupBy({
      by: ['job'],
      where: { job: BOOK_JOB_FILTER, status: 'success' },
      _max: { startedAt: true },
    }),
  ]);
  const goodByJob = new Map(lastGood.map((g) => [g.job, g._max.startedAt]));
  return BOOK_FEEDS.flatMap((feed) => {
    const runs = recent.filter((r) => r.job === bookJob(feed));
    if (runs.length === 0) return [];
    const state = bookState({ failures: failureStreak(runs), rowsWritten: runs[0].rowsWritten });
    // Through a blip the site is still showing the last good pull, so count that one.
    const shown = state === 'live' ? runs.find((r) => r.status === 'success') : runs[0];
    return [
      {
        feed,
        state,
        lastGoodAt: goodByJob.get(bookJob(feed))?.toISOString() ?? null,
        lines: shown?.rowsWritten ?? null,
      },
    ];
  });
}

function startOfTodayUtc(now: Date): Date {
  const d = new Date(now);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

export async function getIngestStatus(now: Date = new Date()): Promise<IngestStatus> {
  // Latest run per job from a single recent slice (cheap; indexed by job+startedAt).
  // The per-book records are far more numerous and read separately, so they are left
  // out here — otherwise they'd push the daily jobs out of the slice.
  const [recent, books] = await Promise.all([
    db.ingestRun.findMany({
      where: { NOT: { job: BOOK_JOB_FILTER } },
      orderBy: { startedAt: 'desc' },
      take: 200,
      select: {
        job: true,
        status: true,
        startedAt: true,
        durationMs: true,
        rowsWritten: true,
        error: true,
      },
    }),
    getBookStatus(),
  ]);
  const latestByJob = new Map<string, (typeof recent)[number]>();
  for (const r of recent) if (!latestByJob.has(r.job)) latestByJob.set(r.job, r);

  const toStatus = (job: JobName): JobStatus => {
    const r = latestByJob.get(job);
    if (!r) {
      return {
        job,
        lastStatus: null,
        lastRunAt: null,
        durationMs: null,
        rowsWritten: null,
        error: null,
        stale: true,
      };
    }
    const stale = runIsStale(job, r, now);
    return {
      job,
      lastStatus: r.status === 'success' ? 'success' : 'failure',
      lastRunAt: r.startedAt.toISOString(),
      durationMs: r.durationMs,
      rowsWritten: r.rowsWritten,
      error: r.error,
      stale,
    };
  };
  const jobs: JobStatus[] = [
    ...KNOWN_JOBS.map(toStatus),
    // Optional jobs only appear once they've actually run — an unconfigured
    // (inert) job isn't a health problem, it just doesn't exist yet.
    ...OPTIONAL_JOBS.filter((job) => latestByJob.has(job)).map(toStatus),
  ];

  const todayUtc = startOfTodayUtc(now);
  const sports: SportFreshness[] = await Promise.all(
    SPORT_LIST.map(async (sport) => {
      const [agg, upcoming] = await Promise.all([
        db.playerGameStat.aggregate({ where: { sport }, _max: { gameDate: true }, _count: true }),
        db.scheduledGame.count({ where: { sport, date: { gte: todayUtc } } }),
      ]);
      return {
        sport,
        lastGameDate: agg._max.gameDate ? agg._max.gameDate.toISOString().slice(0, 10) : null,
        statRows: agg._count,
        upcomingGames: upcoming,
      };
    }),
  );

  // "Healthy" tracks the data-pull jobs plus provided lines — schedule/indexnow/
  // injuries and the remaining optional jobs are best-effort and shouldn't flip the
  // top-line indicator red.
  // A pull only counts while its sport is IN SEASON (an upcoming slate, or a
  // completed game within the last 10 days): a paused off-season workflow is not
  // a data problem, and without this gate the banner would warn all summer.
  const IN_SEASON_RECENT_MS = 10 * 24 * 60 * 60 * 1000;
  const freshnessBySport = new Map(sports.map((s) => [s.sport, s]));
  const inSeason = (sport: Sport): boolean => {
    const f = freshnessBySport.get(sport);
    if (!f) return false;
    if (f.upcomingGames > 0) return true;
    return (
      f.lastGameDate !== null &&
      now.getTime() - new Date(`${f.lastGameDate}T00:00:00Z`).getTime() < IN_SEASON_RECENT_MS
    );
  };
  const pulls: JobName[] = ['nba', 'mlb', 'nfl', 'nhl', 'wnba', 'mls', 'cfb', 'cbb'];
  // Un-flag stale OFF-SEASON pulls in the table too — an amber dot on "NBA ingest"
  // in July reads as a problem when it's just the calendar.
  const displayJobs = jobs.map((j) =>
    pulls.includes(j.job) && !inSeason(j.job as Sport)
      ? { ...j, stale: false, offSeason: true }
      : j,
  );
  const anySportInSeason = SPORT_LIST.some(inSeason);
  const jobsHealthy = displayJobs
    .filter((j) =>
      affectsHealthBanner(j.job, {
        isSportPull: pulls.includes(j.job),
        sportInSeason: pulls.includes(j.job) && inSeason(j.job as Sport),
        anySportInSeason,
      }),
    )
    .every((j) => !j.stale);

  const healthy = jobsHealthy && !(anySportInSeason && books.some((b) => b.state === 'down'));

  return { generatedAt: now.toISOString(), jobs: displayJobs, sports, books, healthy };
}
