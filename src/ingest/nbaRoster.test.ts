import { describe, it, expect } from 'vitest';
import {
  espnDebutYear,
  nbaBaseKey,
  nbaNameKey,
  planAdoptions,
  resolveNbaAthletes,
  type NbaAthlete,
  type NbaDbPlayer,
} from './nbaRoster';

const SEASON = 2026;

let nextId = 1;
function player(name: string, over: Partial<NbaDbPlayer> = {}): NbaDbPlayer {
  const [firstName, ...rest] = name.split(' ');
  const id = nextId++;
  return {
    id,
    externalId: 1_600_000 + id,
    firstName,
    lastName: rest.join(' '),
    fromYear: 2020,
    teamAbbr: null,
    ...over,
  };
}
let nextAthlete = 4_000_000;
function athlete(name: string, over: Partial<NbaAthlete> = {}): NbaAthlete {
  const [firstName, ...rest] = name.split(' ');
  return {
    athleteId: nextAthlete++,
    firstName,
    lastName: rest.join(' '),
    teamAbbr: null,
    debutYear: 2020,
    ...over,
  };
}
const resolve = (a: NbaAthlete[], p: NbaDbPlayer[]) => resolveNbaAthletes(a, p, SEASON);

describe('name keys', () => {
  it('joins initials and apostrophes, because the two feeds disagree on them', () => {
    expect(nbaNameKey('P.J. Washington')).toBe(nbaNameKey('PJ Washington'));
    expect(nbaNameKey("De'Aaron Fox")).toBe('deaaron fox');
    expect(nbaNameKey('Nikola Vučević')).toBe('nikola vucevic');
    expect(nbaNameKey('Shai Gilgeous-Alexander')).toBe('shai gilgeous alexander');
  });
  it('drops a generational suffix, but never a real surname', () => {
    expect(nbaBaseKey('Jimmy Butler III')).toBe('jimmy butler');
    expect(nbaBaseKey('Gary Trent Jr.')).toBe('gary trent');
    expect(nbaBaseKey('Johnny V')).toBe('johnny v');
  });
});

describe('espnDebutYear', () => {
  const debut = (experienceYears: number | null, debutYear: number | null = null) =>
    espnDebutYear({ experienceYears, debutYear }, SEASON);
  it('reads 0 as a rookie and counts the current season after that', () => {
    expect(debut(0)).toBe(2026);
    expect(debut(2)).toBe(2025); // Cooper Flagg
    expect(debut(4)).toBe(2023); // Victor Wembanyama
    expect(debut(24)).toBe(2003); // LeBron James
  });
  it('prefers the exact year when ESPN gives one', () => {
    expect(debut(9, 2016)).toBe(2016);
    expect(debut(null)).toBeNull();
  });
});

describe('resolveNbaAthletes', () => {
  it('follows a player to his new team', () => {
    const p = player('LeBron James', { teamAbbr: 'LAL' });
    const a = athlete('LeBron James', { teamAbbr: 'CLE' });
    expect(resolve([a], [p]).get(a.athleteId)).toEqual({ kind: 'match', playerId: p.id });
  });

  it('creates a rookie nobody has seen', () => {
    const a = athlete('AJ Dybantsa', { debutYear: SEASON });
    expect(resolve([a], [player('Anthony Davis')]).get(a.athleteId)).toEqual({
      kind: 'create',
    });
  });

  it('matches by id once a player has been created from ESPN', () => {
    const a = athlete('Renamed Player', { debutYear: SEASON });
    const p = player('Old Spelling', { externalId: -a.athleteId, fromYear: SEASON });
    expect(resolve([a], [p]).get(a.athleteId)).toEqual({ kind: 'match', playerId: p.id });
  });

  it('matches a suffix only one feed carries', () => {
    const p = player('Jimmy Butler III');
    const a = athlete('Jimmy Butler');
    expect(resolve([a], [p]).get(a.athleteId)).toEqual({ kind: 'match', playerId: p.id });
  });

  it('never merges two different suffixes', () => {
    const p = player('Gary Payton II', { fromYear: 2016 });
    const a = athlete('Gary Payton III', { debutYear: SEASON });
    expect(resolve([a], [p]).get(a.athleteId)).toEqual({ kind: 'create' });
  });

  it('does not hand a rookie a veteran namesake’s record', () => {
    const p = player('Brandon Williams', { fromYear: 2012 });
    const a = athlete('Brandon Williams', { debutYear: SEASON });
    expect(resolve([a], [p]).get(a.athleteId)).toEqual({ kind: 'create' });
  });

  it('uses the team to separate namesakes, and refuses when it cannot', () => {
    const atl = player('Jalen Johnson', { teamAbbr: 'ATL' });
    const sac = player('Jalen Johnson', { teamAbbr: 'SAC' });
    const known = athlete('Jalen Johnson', { teamAbbr: 'ATL' });
    expect(resolve([known], [atl, sac]).get(known.athleteId)).toEqual({
      kind: 'match',
      playerId: atl.id,
    });
    const moved = athlete('Jalen Johnson', { teamAbbr: 'BOS' });
    expect(resolve([moved], [atl, sac]).get(moved.athleteId)?.kind).toBe('ambiguous');
  });

  it('matches a short form when both feeds agree on his debut', () => {
    const p = player('Nicolas Claxton', { fromYear: 2019 });
    const a = athlete('Nic Claxton', { debutYear: 2019 });
    expect(resolve([a], [p]).get(a.athleteId)).toEqual({ kind: 'match', playerId: p.id });
  });

  it('reports a short form it cannot confirm instead of duplicating or merging', () => {
    const p = player('Nicolas Claxton', { fromYear: null });
    const a = athlete('Nic Claxton', { debutYear: 2019 });
    expect(resolve([a], [p]).get(a.athleteId)).toMatchObject({
      kind: 'ambiguous',
      reason: expect.stringContaining('Nicolas Claxton'),
    });
  });

  it('treats a long absence as unknown, not as a different player', () => {
    // ESPN counts seasons of service: 3 years in, but first drafted in 2018.
    const p = player('Cameron Payne', { fromYear: 2015 });
    const a = athlete('Cam Payne', { debutYear: 2020 });
    expect(resolve([a], [p]).get(a.athleteId)?.kind).toBe('ambiguous');
  });

  it('keeps a same-initial rookie apart from last year’s rookie', () => {
    const p = player('Caleb Wilson', { fromYear: SEASON - 1 });
    const a = athlete('Cam Wilson', { debutYear: SEASON });
    expect(resolve([a], [p]).get(a.athleteId)).toEqual({ kind: 'create' });
  });

  it('never lets weak evidence take a player a stronger match already claimed', () => {
    const jalen = player('Jalen Williams', { fromYear: 2022, teamAbbr: 'OKC' });
    const a1 = athlete('Jalen Williams', { debutYear: 2022, teamAbbr: 'OKC' });
    const a2 = athlete('Jaylin Williams', { debutYear: 2022, teamAbbr: 'OKC' });
    const r = resolve([a2, a1], [jalen]);
    expect(r.get(a1.athleteId)).toEqual({ kind: 'match', playerId: jalen.id });
    expect(r.get(a2.athleteId)).toEqual({ kind: 'create' });
  });

  it('never gives one player two athletes', () => {
    const p = player('Marcus Morris');
    const a = athlete('Marcus Morris', { teamAbbr: 'PHI' });
    const b = athlete('Marcus Morris', { teamAbbr: 'CLE' });
    const r = resolve([a, b], [p]);
    expect([...r.values()].filter((x) => x.kind === 'match')).toHaveLength(0);
  });
});

describe('planAdoptions', () => {
  it('gives an ESPN-created row its real PERSON_ID', () => {
    const p = player('AJ Dybantsa', { externalId: -5_100_000 });
    const out = planAdoptions(
      [p],
      [{ personId: 1_643_000, firstName: 'AJ', lastName: 'Dybantsa' }],
    );
    expect(out).toEqual(new Map([[p.id, 1_643_000]]));
  });
  it('leaves canonical rows, taken ids and namesakes alone', () => {
    const canonical = player('Cooper Flagg', { externalId: 1_642_843 });
    const created = player('John Smith', { externalId: -1 });
    const index = [
      { personId: 1_642_843, firstName: 'Cooper', lastName: 'Flagg' },
      { personId: 11, firstName: 'John', lastName: 'Smith' },
      { personId: 12, firstName: 'John', lastName: 'Smith Jr.' },
    ];
    expect(planAdoptions([canonical, created], index).size).toBe(0);
  });
});
