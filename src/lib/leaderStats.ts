import type { Sport } from './sports';
import type { StatKey } from './stats';

/** The stats with their own leaderboard page (those with a clean per-game average). */
export const LEADER_STATS: Record<Sport, StatKey[]> = {
  nba: ['pts', 'reb', 'ast', 'fg3m', 'stl', 'blk', 'pra'],
  mlb: ['hits', 'tb', 'hr', 'rbi', 'runs', 'sb', 'bb', 'so'],
  nfl: ['passYds', 'passTds', 'rushYds', 'rushTds', 'rec', 'recYds', 'recTds'],
  nhl: ['pts', 'goals', 'ast', 'sog', 'nhlHits', 'blocked', 'saves'],
  wnba: ['pts', 'reb', 'ast', 'fg3m', 'stl', 'blk', 'pra'],
  mls: ['goals', 'ast', 'shots', 'sot', 'saves'],
  cfb: ['passYds', 'passTds', 'rushYds', 'rushTds', 'rec', 'recYds', 'recTds'],
  cbb: ['pts', 'reb', 'ast', 'fg3m', 'stl', 'blk', 'pra'],
};
