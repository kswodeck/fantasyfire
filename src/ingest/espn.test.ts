import { describe, it, expect } from 'vitest';
import { parseEspnAthlete, parseNbaBoxScore, parseNbaEvents, type EspnSummary } from './espn';

const NAMES = [
  'MIN', 'PTS', 'FG', '3PT', 'FT', 'REB', 'AST', 'TO', 'STL', 'BLK', 'OREB', 'DREB', 'PF', '+/-',
];

describe('parseEspnAthlete', () => {
  it('parses a full stat line (made-attempted split, signed +/-)', () => {
    // Jaren Jackson Jr.: 33 MIN, 30 PTS, 12-22 FG, 3-5 3PT, 3-3 FT, ...
    const stats = ['33', '30', '12-22', '3-5', '3-3', '3', '1', '4', '2', '2', '0', '3', '3', '-21'];
    expect(parseEspnAthlete(NAMES, stats)).toEqual({
      minutes: 33,
      pts: 30,
      fgm: 12,
      fga: 22,
      fg3m: 3,
      fg3a: 5,
      ftm: 3,
      fta: 3,
      reb: 3,
      ast: 1,
      tov: 4,
      stl: 2,
      blk: 2,
      oreb: 0,
      dreb: 3,
      pf: 3,
      plusMinus: -21,
    });
  });

  it('handles a positive +/- and zeros', () => {
    const stats = ['12', '0', '0-3', '0-1', '0-0', '5', '2', '1', '0', '1', '2', '3', '4', '+8'];
    const r = parseEspnAthlete(NAMES, stats);
    expect(r.pts).toBe(0);
    expect(r.fga).toBe(3);
    expect(r.plusMinus).toBe(8);
  });

  it('tolerates a missing/empty +/- and minutes (DNP-ish edge)', () => {
    const stats = ['', '', '0-0', '0-0', '0-0', '', '', '', '', '', '', '', '', ''];
    const r = parseEspnAthlete(NAMES, stats);
    expect(r.minutes).toBeNull();
    expect(r.plusMinus).toBeNull();
    expect(r.pts).toBe(0);
  });
});

describe('parseNbaEvents', () => {
  const event = (id: string, state: string, type?: number) => ({
    id,
    season: type == null ? undefined : { type },
    competitions: [
      {
        status: { type: { state } },
        competitors: [
          { homeAway: 'home', team: { abbreviation: 'GS' } },
          { homeAway: 'away', team: { abbreviation: 'WSH' } },
        ],
      },
    ],
  });

  it('keeps finished games and normalizes the teams', () => {
    const out = parseNbaEvents({ events: [event('1', 'post', 2), event('2', 'in', 2)] }, '2026-12-25');
    expect(out).toEqual([
      { eventId: '1', date: '2026-12-25', preseason: false, homeAbbr: 'GSW', awayAbbr: 'WAS' },
    ]);
  });

  it('flags only season type 1 as preseason — playoffs and the play-in count', () => {
    const types = [1, 2, 3, 5, undefined];
    const out = parseNbaEvents({ events: types.map((t, i) => event(String(i), 'post', t)) }, '2026-10-16');
    expect(out.map((e) => e.preseason)).toEqual([true, false, false, false, false]);
  });
});

describe('parseNbaBoxScore', () => {
  const line = ['33', '30', '12-22', '3-5', '3-3', '3', '1', '4', '2', '2', '0', '3', '3', '-21'];
  const summary: EspnSummary = {
    header: {
      competitions: [
        {
          competitors: [
            { homeAway: 'home', team: { abbreviation: 'LAL' } },
            { homeAway: 'away', team: { abbreviation: 'NY' } },
          ],
        },
      ],
    },
    boxscore: {
      players: [
        {
          team: { abbreviation: 'NY' },
          statistics: [
            {
              names: NAMES,
              athletes: [
                {
                  athlete: { id: '3934672', displayName: 'Jalen Brunson', jersey: '11', position: { abbreviation: 'G' } },
                  stats: line,
                },
                { athlete: { id: '1', displayName: 'Did Not Play' }, didNotPlay: true, stats: [] },
                { athlete: { displayName: 'No Id' }, stats: line },
              ],
            },
          ],
        },
      ],
    },
  };

  it('carries the athlete id, team, opponent and side', () => {
    const rows = parseNbaBoxScore(summary, { eventId: '9', date: '2026-12-25' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      athleteId: 3934672,
      firstName: 'Jalen',
      lastName: 'Brunson',
      position: 'G',
      teamAbbr: 'NYK',
      opponentAbbr: 'LAL',
      isHome: false,
      gameDate: '2026-12-25',
      pts: 30,
    });
  });
});
