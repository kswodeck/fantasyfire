// Player identity for the NBA's ESPN fallback — pure and DB-free so the matching
// rules are unit-tested (espn-fallback.ts does the reading and writing).
//
// THE PROBLEM. NBA players are keyed by stats.nba.com PERSON_ID, and ESPN has its own
// athlete ids. The fallback used to resolve ESPN names against whatever players were
// already in the table and skip the rest. That is fine for the one-night gap it was
// written for, but stats.nba.com blocks GitHub's runners EVERY night, so the fallback
// is the pipeline: the whole rookie class was skipped (~13% of box rows), and nobody
// who changed teams was ever moved, which graded their lines against the old team's
// opponent.
//
// THE RULE is unchanged from the original: never guess. A wrong match writes one
// player's stats onto another, which is far worse than a missing row. So every step
// below needs exactly one candidate on BOTH sides, a player already claimed by a
// stronger match can't be claimed again, and anything left that merely LOOKS like an
// existing player is reported as ambiguous rather than merged or duplicated.
//
// Players created from ESPN store their athlete id NEGATED in `externalId`. The two id
// spaces overlap, so a bare ESPN id could collide with a real PERSON_ID; the sign keeps
// them apart, lets later runs match by id instead of by name, and tells
// playerHeadshotUrl which CDN has the photo. If stats.nba.com is ever reachable again,
// planAdoptions hands those rows their real PERSON_ID.

/** An NBA player row as the matcher needs it. */
export interface NbaDbPlayer {
  id: number;
  externalId: number;
  firstName: string;
  lastName: string;
  /** First season's start year (2024 for a 2024-25 rookie), when known. */
  fromYear: number | null;
  teamAbbr: string | null;
}

/** An ESPN athlete, from a team roster or (waived since) from a box score. */
export interface NbaAthlete {
  athleteId: number;
  firstName: string;
  lastName: string;
  teamAbbr: string | null;
  /** First season's start year, derived from ESPN's years of experience. */
  debutYear: number | null;
}

export type NbaResolution =
  | { kind: 'match'; playerId: number }
  | { kind: 'create' }
  | { kind: 'ambiguous'; reason: string };

const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v']);

/** Lowercase words of a name: accents and punctuation stripped. Periods and
 *  apostrophes JOIN ("P.J." → "pj", "De'Aaron" → "deaaron") because the two feeds
 *  disagree on them; a hyphen separates. */
function words(name: string): string[] {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[.'’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/** "P.J. Washington" → "pj washington". */
export function nbaNameKey(name: string): string {
  return words(name).join(' ');
}

/** The same without a generational suffix: "Jimmy Butler III" → "jimmy butler". */
export function nbaBaseKey(name: string): string {
  const w = words(name);
  while (w.length > 2 && SUFFIXES.has(w[w.length - 1])) w.pop();
  return w.join(' ');
}

/** First initial + surname: "Nicolas Claxton" and "Nic Claxton" → "n claxton". */
function initialKey(name: string): string {
  const w = nbaBaseKey(name).split(' ');
  return w.length < 2 ? w.join(' ') : `${w[0][0]} ${w.slice(1).join(' ')}`;
}

/**
 * The season (start year) an athlete debuted, from ESPN's roster fields.
 *
 * `debutYear` is exact but only present for some players. `experience.years` is 0 for a
 * rookie and otherwise counts the CURRENT season, so a second-year player reads 2, not
 * 1 (checked against the 2026-27 rosters: Flagg 2, Wembanyama 4, James 24).
 */
export function espnDebutYear(
  a: { debutYear: number | null; experienceYears: number | null },
  seasonStartYear: number,
): number | null {
  if (a.debutYear != null) return a.debutYear;
  if (a.experienceYears == null) return null;
  return seasonStartYear - Math.max(0, a.experienceYears - 1);
}

const fullName = (p: { firstName: string; lastName: string }) =>
  `${p.firstName} ${p.lastName}`.trim();

function groupBy<T>(items: readonly T[], key: (t: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    const list = out.get(k);
    if (list) list.push(it);
    else out.set(k, [it]);
  }
  return out;
}

/**
 * Could these be one player, going by when each feed says he entered the league?
 * null = can't tell. A rookie must match exactly: last year's rookie with the same
 * initial and surname is somebody else. Otherwise allow a year either way, because the
 * feeds count a first two-way season differently. ESPN reports years of SERVICE, so a
 * player back from overseas looks like a later debut than he had — that direction is
 * "can't tell", never "different".
 */
function sameDebut(
  p: NbaDbPlayer,
  a: NbaAthlete,
  seasonStartYear: number,
): boolean | null {
  if (p.fromYear == null || a.debutYear == null) return null;
  if (a.debutYear >= seasonStartYear) return p.fromYear === a.debutYear;
  if (Math.abs(p.fromYear - a.debutYear) <= 1) return true;
  return p.fromYear < a.debutYear ? null : false;
}

/** A rookie and a player who debuted years ago share a name, not an identity. */
function differentGeneration(
  p: NbaDbPlayer,
  a: NbaAthlete,
  seasonStartYear: number,
): boolean {
  return (
    a.debutYear != null &&
    a.debutYear >= seasonStartYear &&
    p.fromYear != null &&
    p.fromYear <= seasonStartYear - 3
  );
}

/** "Jr" vs "III" are two people; "Jr" vs nothing is one feed leaving it off. */
function suffixesConflict(a: string, b: string): boolean {
  const suffix = (n: string) => nbaNameKey(n).slice(nbaBaseKey(n).length).trim();
  const [x, y] = [suffix(a), suffix(b)];
  return x !== '' && y !== '' && x !== y;
}

/**
 * Decide, for every ESPN athlete, which of our players he is — or that he is new.
 * Strongest evidence first; each pass only sees what the earlier ones left unclaimed.
 */
export function resolveNbaAthletes(
  athletes: readonly NbaAthlete[],
  players: readonly NbaDbPlayer[],
  seasonStartYear: number,
): Map<number, NbaResolution> {
  const out = new Map<number, NbaResolution>();
  const claimed = new Set<number>();
  const claim = (a: NbaAthlete, p: NbaDbPlayer) => {
    out.set(a.athleteId, { kind: 'match', playerId: p.id });
    claimed.add(p.id);
  };
  const openAthletes = () => athletes.filter((a) => !out.has(a.athleteId));
  const openPlayers = () => players.filter((p) => !claimed.has(p.id));

  // 1) Created from ESPN by an earlier run: the id is the identity.
  const byExternal = new Map(players.map((p) => [p.externalId, p]));
  for (const a of athletes) {
    const p = byExternal.get(-a.athleteId);
    if (p && !out.has(a.athleteId)) claim(a, p);
  }

  // 2–4) Names, one candidate on each side: with the team, then without it (he moved),
  // then ignoring a suffix only one feed carries.
  const pass = (
    athleteKey: (a: NbaAthlete) => string | null,
    playerKey: (p: NbaDbPlayer) => string | null,
  ) => {
    const ps = groupBy(
      openPlayers().filter((p) => playerKey(p) != null),
      (p) => playerKey(p)!,
    );
    const as = groupBy(
      openAthletes().filter((a) => athleteKey(a) != null),
      (a) => athleteKey(a)!,
    );
    for (const [key, list] of as) {
      const candidates = ps.get(key);
      if (list.length !== 1 || candidates?.length !== 1) continue;
      const [a, p] = [list[0], candidates[0]];
      if (differentGeneration(p, a, seasonStartYear)) continue;
      if (suffixesConflict(fullName(a), fullName(p))) continue;
      claim(a, p);
    }
  };
  const withTeam = (x: {
    firstName: string;
    lastName: string;
    teamAbbr: string | null;
  }) => (x.teamAbbr ? `${nbaNameKey(fullName(x))}|${x.teamAbbr}` : null);
  pass(withTeam, withTeam);
  pass(
    (a) => nbaNameKey(fullName(a)),
    (p) => nbaNameKey(fullName(p)),
  );
  pass(
    (a) => nbaBaseKey(fullName(a)),
    (p) => nbaBaseKey(fullName(p)),
  );

  // 5) Short forms ("Nic"/"Nicolas"): initial + surname alone is weak evidence, so it
  // also needs both feeds to agree on when he entered the league.
  const nearByKey = groupBy(openPlayers(), (p) => initialKey(fullName(p)));
  const openByKey = groupBy(openAthletes(), (a) => initialKey(fullName(a)));
  for (const [key, list] of openByKey) {
    const near = nearByKey.get(key) ?? [];
    for (const a of list) {
      const possible = (p: NbaDbPlayer) =>
        !claimed.has(p.id) &&
        !differentGeneration(p, a, seasonStartYear) &&
        !suffixesConflict(fullName(a), fullName(p));
      // Same name and still unclaimed means two of ours share it (the passes above
      // would have taken a single one) — don't add a third.
      const namesakes = near.filter(
        (p) => possible(p) && nbaBaseKey(fullName(p)) === nbaBaseKey(fullName(a)),
      );
      const plausible = near.filter(
        (p) => possible(p) && sameDebut(p, a, seasonStartYear) !== false,
      );
      if (
        list.length === 1 &&
        plausible.length === 1 &&
        sameDebut(plausible[0], a, seasonStartYear) === true
      ) {
        claim(a, plausible[0]);
      } else if (plausible.length > 0 || namesakes.length > 0) {
        const names = (plausible.length ? plausible : namesakes).map(fullName).join(', ');
        out.set(a.athleteId, { kind: 'ambiguous', reason: `could be ${names}` });
      } else {
        out.set(a.athleteId, { kind: 'create' });
      }
    }
  }
  return out;
}

/**
 * When stats.nba.com IS reachable: which ESPN-created rows are players in its index, so
 * they can take their real PERSON_ID instead of being inserted a second time. Same
 * one-candidate-each-side rule. Returns our row id → PERSON_ID.
 */
export function planAdoptions(
  players: readonly Pick<NbaDbPlayer, 'id' | 'externalId' | 'firstName' | 'lastName'>[],
  index: readonly { personId: number; firstName: string; lastName: string }[],
): Map<number, number> {
  const known = new Set(players.map((p) => p.externalId));
  const mine = groupBy(
    players.filter((p) => p.externalId < 0),
    (p) => nbaBaseKey(fullName(p)),
  );
  const theirs = groupBy(
    index.filter((p) => !known.has(p.personId)),
    (p) => nbaBaseKey(fullName(p)),
  );
  const out = new Map<number, number>();
  for (const [key, list] of mine) {
    const candidates = theirs.get(key);
    if (list.length === 1 && candidates?.length === 1)
      out.set(list[0].id, candidates[0].personId);
  }
  return out;
}
