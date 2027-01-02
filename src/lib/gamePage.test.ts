import { describe, expect, it } from 'vitest';
import {
  allowedRank,
  easternTime,
  isCalledOff,
  isOver,
  marketSentence,
  matchup,
  statWords,
  topReadSentence,
} from './gamePage';
import type { BoardRow, TonightGame } from './types';

const team = (abbr: string, name: string) => ({ abbr, name, externalId: 1 });
const game = (over: object = {}) => ({
  externalId: '1',
  date: '2027-01-02',
  startTime: '2027-01-03T00:30:00.000Z',
  status: 'Scheduled',
  away: team('LAL', 'Los Angeles Lakers'),
  home: team('BOS', 'Boston Celtics'),
  homeProbablePitcher: null,
  awayProbablePitcher: null,
  gameTotal: 228.5,
  homeSpread: -4.5,
  ...over,
});

describe('isOver', () => {
  it('waits out a long game before calling it over', () => {
    expect(isOver(game(), new Date('2027-01-03T06:00:00Z'))).toBe(false);
    expect(isOver(game(), new Date('2027-01-03T07:00:00Z'))).toBe(true);
  });

  it('keeps a game with no start time up through its Eastern night', () => {
    const untimed = game({ startTime: null });
    expect(isOver(untimed, new Date('2027-01-03T09:00:00Z'))).toBe(false); // 4am ET
    expect(isOver(untimed, new Date('2027-01-03T11:00:00Z'))).toBe(true); // 6am ET
  });
});

describe('isCalledOff', () => {
  it.each(['Postponed', 'Canceled', 'Cancelled'])('reads %s', (status) => {
    expect(isCalledOff({ status })).toBe(true);
  });

  it('is false for a game going ahead', () => {
    expect(isCalledOff({ status: 'In Progress' })).toBe(false);
    expect(isCalledOff({ status: null })).toBe(false);
  });
});

describe('matchup', () => {
  it('uses the nickname people search for', () => {
    expect(matchup('nba', game())).toBe('Lakers vs Celtics');
  });

  it('uses the full name for colleges, which have no nickname on file', () => {
    const college: TonightGame = game({
      away: team('BYU', 'BYU Cougars'),
      home: team('UGA', 'Georgia Bulldogs'),
    });
    expect(matchup('cfb', college)).toBe('BYU Cougars vs Georgia Bulldogs');
  });
});

it('gives start times in Eastern', () => {
  expect(easternTime('2027-01-03T00:30:00.000Z')).toBe('7:30 PM ET');
});

describe('marketSentence', () => {
  it('names the favorite from the home side of the spread', () => {
    expect(marketSentence('nba', game())).toBe(
      'The Celtics are favored by 4.5, with a total of 228.5.',
    );
    expect(marketSentence('nba', game({ homeSpread: 3, gameTotal: null }))).toBe(
      'The Lakers are favored by 3.',
    );
  });

  it('leaves out the margin where the spread is always 1.5', () => {
    const nhl = game({ away: team('NYR', 'New York Rangers'), homeSpread: 1.5, gameTotal: 6 });
    expect(marketSentence('nhl', nhl)).toBe('The Rangers are favored, with a total of 6.');
  });

  it('copes with an even game, and with no odds at all', () => {
    expect(marketSentence('nba', game({ homeSpread: 0 }))).toBe('The game has a total of 228.5.');
    expect(marketSentence('nba', game({ homeSpread: null, gameTotal: null }))).toBe('');
  });
});

describe('topReadSentence', () => {
  const row = {
    player: { fullName: 'LeBron James' },
    stat: 'pts',
    line: 25.5,
    fireScore: { side: 'over' },
    hitRate: { recentHits: 8, recentDecided: 10 },
  } as BoardRow;

  it('says what the read rests on', () => {
    expect(topReadSentence(row)).toBe(
      'The strongest read is LeBron James over 25.5 points, which has hit in 8 of the last 10 games.',
    );
  });

  it('claims no record it does not have', () => {
    expect(topReadSentence({ ...row, hitRate: null })).toBe(
      'The strongest read is LeBron James over 25.5 points.',
    );
    expect(topReadSentence(undefined)).toBe('');
  });
});

it('counts the rank from the nearer end', () => {
  expect(allowedRank(1, 30)).toBe('most of 30');
  expect(allowedRank(4, 30)).toBe('4th-most of 30');
  expect(allowedRank(30, 30)).toBe('fewest of 30');
  expect(allowedRank(28, 30)).toBe('3rd-fewest of 30');
});

it('lowercases a stat for mid-sentence, but not its abbreviations', () => {
  expect(statWords('pts')).toBe('points');
  expect(statWords('passTds')).toMatch(/^passing (TDs|touchdowns)$/);
});
