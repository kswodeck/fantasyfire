import type { Sport } from './sports';
import type { PosBucket, StatKey } from './stats';

// Per-sport matchup-table config: which stats × positions have a meaningful
// "allowed by team" read, plus the SEO copy. `statsByPosition` (when set) scopes
// each position to its real markets instead of the full cartesian.
export interface MatchupsConfig {
  stats: StatKey[];
  positions: { value: PosBucket; label: string }[];
  statsByPosition?: Record<string, StatKey[]>;
  heading: string;
  title: string;
  description: string;
}

const BASKETBALL_MATCHUPS = (league: 'NBA' | 'WNBA' | 'CBB'): MatchupsConfig => ({
  stats: ['pts', 'reb', 'ast', 'fg3m', 'pra'],
  positions: [
    { value: 'G', label: 'Guards' },
    { value: 'F', label: 'Forwards' },
    { value: 'C', label: 'Centers' },
  ],
  heading: `${league} Defense vs Position`,
  title: `${league} Defense vs Position — Stats Allowed by Team`,
  description: `${league} defense vs position: which teams allow the most points, rebounds, assists and threes to guards, forwards and centers — ranked softest to toughest, from public box scores.`,
});

const SOCCER_MATCHUPS = (league: 'MLS'): MatchupsConfig => ({
  stats: ['shots', 'sot', 'goals', 'saves', 'ga'],
  positions: [
    { value: 'F', label: 'Forwards' },
    { value: 'M', label: 'Midfielders' },
    { value: 'D', label: 'Defenders' },
    { value: 'G', label: 'Goalkeepers' },
  ],
  statsByPosition: {
    F: ['shots', 'sot', 'goals'],
    M: ['shots', 'sot', 'goals'],
    D: ['shots', 'sot', 'goals'],
    G: ['saves', 'ga'],
  },
  heading: `${league} Defense vs Position`,
  title: `${league} Defense vs Position — Stats Allowed by Team`,
  description: `${league} defense vs position: which teams concede the most shots, shots on target and goals to forwards, midfielders and defenders — ranked softest to toughest, from public match stats.`,
});

export const MATCHUPS: Record<Sport, MatchupsConfig> = {
  nba: BASKETBALL_MATCHUPS('NBA'),
  wnba: BASKETBALL_MATCHUPS('WNBA'),
  mlb: {
    stats: ['hits', 'tb', 'hr', 'rbi', 'runs'],
    positions: [{ value: 'H', label: 'Hitters' }],
    heading: 'MLB Pitching Allowed',
    title: 'MLB Pitching Allowed — Stats Given Up by Team',
    description:
      "Which MLB teams' pitching gives up the most hits, total bases, home runs, RBIs and runs per game — ranked softest to toughest, from public box scores.",
  },
  nfl: {
    stats: ['passYds', 'passTds', 'passCmp', 'rushYds', 'carries', 'rushTds', 'rec', 'recYds', 'recTds', 'targets'],
    positions: [
      { value: 'QB', label: 'Quarterbacks' },
      { value: 'RB', label: 'Running Backs' },
      { value: 'WR', label: 'Wide Receivers' },
      { value: 'TE', label: 'Tight Ends' },
    ],
    // NFL stats are position-specific, so each position offers only its real markets.
    statsByPosition: {
      QB: ['passYds', 'passTds', 'passCmp', 'rushYds'],
      RB: ['rushYds', 'carries', 'rushTds', 'rec', 'recYds'],
      WR: ['recYds', 'rec', 'recTds', 'targets'],
      TE: ['recYds', 'rec', 'recTds', 'targets'],
    },
    heading: 'NFL Defense vs Position',
    title: 'NFL Defense vs Position — Stats Allowed by Team',
    description:
      'NFL defense vs position: which teams allow the most passing yards, rushing yards and receiving yards to QBs, RBs, WRs and TEs — ranked softest to toughest, from public game logs.',
  },
  nhl: {
    stats: ['sog', 'pts', 'goals', 'nhlHits', 'blocked', 'saves', 'ga'],
    positions: [
      { value: 'F', label: 'Forwards' },
      { value: 'D', label: 'Defensemen' },
      { value: 'G', label: 'Goalies' },
    ],
    statsByPosition: {
      F: ['sog', 'pts', 'goals', 'nhlHits'],
      D: ['sog', 'pts', 'blocked', 'nhlHits'],
      G: ['saves', 'ga'],
    },
    heading: 'NHL Defense vs Position',
    title: 'NHL Defense vs Position — Stats Allowed by Team',
    description:
      'NHL defense vs position: which teams give up the most shots on goal, points and goals to forwards and defensemen (and force the most goalie saves) — ranked softest to toughest, from public box scores.',
  },
  mls: SOCCER_MATCHUPS('MLS'),
  cbb: BASKETBALL_MATCHUPS('CBB'),
  cfb: {
    stats: ['passYds', 'passTds', 'passCmp', 'rushYds', 'carries', 'rushTds', 'rec', 'recYds', 'recTds'],
    positions: [
      { value: 'QB', label: 'Quarterbacks' },
      { value: 'RB', label: 'Running Backs' },
      { value: 'WR', label: 'Wide Receivers' },
      { value: 'TE', label: 'Tight Ends' },
    ],
    // Same position-scoping as the NFL, minus targets (absent from the feed).
    statsByPosition: {
      QB: ['passYds', 'passTds', 'passCmp', 'rushYds'],
      RB: ['rushYds', 'carries', 'rushTds', 'rec', 'recYds'],
      WR: ['recYds', 'rec', 'recTds'],
      TE: ['recYds', 'rec', 'recTds'],
    },
    heading: 'CFB Defense vs Position',
    title: 'CFB Defense vs Position — Stats Allowed by Team',
    description:
      'College football defense vs position: which teams allow the most passing, rushing and receiving yards to QBs, RBs, WRs and TEs — ranked softest to toughest, from public game logs.',
  },
};

export interface MatchupCombo {
  stat: StatKey;
  position: { value: PosBucket; label: string };
}

/** Every (stat, position) pair worth a table: each position's own markets where a sport
 *  scopes them, else every stat for every position. */
export function matchupCombos(sport: Sport): MatchupCombo[] {
  const { stats, positions, statsByPosition } = MATCHUPS[sport];
  return positions.flatMap((position) =>
    (statsByPosition ? (statsByPosition[position.value] ?? []) : stats).map((stat) => ({
      stat,
      position,
    })),
  );
}
