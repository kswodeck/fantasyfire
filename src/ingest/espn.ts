// ESPN hidden-endpoint client — the documented fallback for when stats.nba.com
// IP-blocks the runner. ESPN rarely blocks datacenter IPs. It uses its OWN
// athlete/game ids (NOT NBA PERSON_ID/GAME_ID), so the orchestrator reconciles
// players (nbaRoster.ts) and games by matchup key (espn-fallback.ts). No db here.
import { normalizeNbaAbbr } from './schedule';
import { getEspnRoster, getEspnTeams, getJson, splitName, type EspnRosterEntry } from './espnSports';

export interface EspnBoxRow {
  athleteId: number;
  firstName: string;
  lastName: string;
  jersey: string | null;
  position: string | null;
  teamAbbr: string;
  opponentAbbr: string;
  isHome: boolean;
  gameDate: string; // YYYY-MM-DD
  eventId: string;
  minutes: number | null;
  fgm: number;
  fga: number;
  fg3m: number;
  fg3a: number;
  ftm: number;
  fta: number;
  oreb: number;
  dreb: number;
  reb: number;
  ast: number;
  stl: number;
  blk: number;
  tov: number;
  pf: number;
  pts: number;
  plusMinus: number | null;
}

const PATH = 'basketball/nba';
const SITE = `https://site.api.espn.com/apis/site/v2/sports/${PATH}`;

/** ESPN season type for exhibition games. 2 = regular, 3 = playoffs, 5 = play-in. */
const PRESEASON = 1;

function intOr(s: string | undefined, fallback = 0): number {
  const n = parseInt(s ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
}
/** Parse "made-attempted" (e.g. "12-22") to [made, attempted]. */
function madeAtt(s: string | undefined): [number, number] {
  const parts = (s ?? '').split('-');
  return [intOr(parts[0]), intOr(parts[1])];
}

type AthleteStats = Omit<
  EspnBoxRow,
  | 'athleteId'
  | 'firstName'
  | 'lastName'
  | 'jersey'
  | 'position'
  | 'teamAbbr'
  | 'opponentAbbr'
  | 'isHome'
  | 'gameDate'
  | 'eventId'
>;

/**
 * Map one ESPN athlete's stat array (aligned to `names`) to our box fields.
 * Pure + unit-tested. ESPN names: MIN PTS FG 3PT FT REB AST TO STL BLK OREB DREB PF +/-.
 */
export function parseEspnAthlete(names: string[], stats: string[]): AthleteStats {
  const at = (name: string): string | undefined => {
    const i = names.indexOf(name);
    return i >= 0 ? stats[i] : undefined;
  };
  const [fgm, fga] = madeAtt(at('FG'));
  const [fg3m, fg3a] = madeAtt(at('3PT'));
  const [ftm, fta] = madeAtt(at('FT'));
  const min = at('MIN');
  const pm = at('+/-');
  return {
    minutes: min == null || min === '' ? null : intOr(min),
    fgm,
    fga,
    fg3m,
    fg3a,
    ftm,
    fta,
    oreb: intOr(at('OREB')),
    dreb: intOr(at('DREB')),
    reb: intOr(at('REB')),
    ast: intOr(at('AST')),
    stl: intOr(at('STL')),
    blk: intOr(at('BLK')),
    tov: intOr(at('TO')),
    pf: intOr(at('PF')),
    pts: intOr(at('PTS')),
    plusMinus: pm == null || pm === '' ? null : intOr(pm.replace('+', '')),
  };
}

interface EspnCompetitor {
  homeAway?: string;
  team?: { abbreviation?: string };
}
export interface EspnSummary {
  boxscore?: {
    players?: {
      team?: { abbreviation?: string };
      statistics?: {
        names?: string[];
        athletes?: {
          athlete?: {
            id?: string;
            firstName?: string;
            lastName?: string;
            displayName?: string;
            jersey?: string;
            position?: { abbreviation?: string };
          };
          didNotPlay?: boolean;
          stats?: string[];
        }[];
      }[];
    }[];
  };
  header?: { competitions?: { competitors?: EspnCompetitor[] }[] };
}
export interface EspnScoreboard {
  events?: {
    id?: string | number;
    season?: { type?: number };
    competitions?: { status?: { type?: { state?: string } }; competitors?: EspnCompetitor[] }[];
  }[];
}

/** A completed NBA game, as the scoreboard lists it. */
export interface EspnNbaEvent {
  eventId: string;
  date: string; // YYYY-MM-DD, the Eastern slate day it was listed under
  preseason: boolean;
  homeAbbr: string;
  awayAbbr: string;
}

const sideAbbr = (competitors: EspnCompetitor[] | undefined, side: string): string =>
  normalizeNbaAbbr(competitors?.find((c) => c.homeAway === side)?.team?.abbreviation ?? '');

/** Completed games in one day's scoreboard. Pure + unit-tested. */
export function parseNbaEvents(sb: EspnScoreboard, date: string): EspnNbaEvent[] {
  return (sb.events ?? [])
    .filter((e) => e.competitions?.[0]?.status?.type?.state === 'post')
    .map((e) => ({
      eventId: String(e.id),
      date,
      preseason: e.season?.type === PRESEASON,
      homeAbbr: sideAbbr(e.competitions?.[0]?.competitors, 'home'),
      awayAbbr: sideAbbr(e.competitions?.[0]?.competitors, 'away'),
    }));
}

/** Completed games on one date (YYYY-MM-DD, Eastern), exhibitions included and flagged. */
export async function fetchEspnNbaEvents(date: string): Promise<EspnNbaEvent[]> {
  return parseNbaEvents(
    await getJson<EspnScoreboard>(`${SITE}/scoreboard?dates=${date.replace(/-/g, '')}`),
    date,
  );
}

/** One game's player lines. Pure + unit-tested. */
export function parseNbaBoxScore(sum: EspnSummary, event: { eventId: string; date: string }): EspnBoxRow[] {
  const competitors = sum.header?.competitions?.[0]?.competitors ?? [];
  const homeAwayByAbbr = new Map(
    competitors.map((c) => [normalizeNbaAbbr(c.team?.abbreviation ?? ''), c.homeAway]),
  );
  const abbrs = [...homeAwayByAbbr.keys()];

  const rows: EspnBoxRow[] = [];
  for (const tb of sum.boxscore?.players ?? []) {
    const teamAbbr = normalizeNbaAbbr(tb.team?.abbreviation ?? '');
    const opponentAbbr = abbrs.find((a) => a !== teamAbbr) ?? '';
    const isHome = homeAwayByAbbr.get(teamAbbr) === 'home';
    const block = tb.statistics?.[0];
    const names = block?.names ?? [];
    for (const a of block?.athletes ?? []) {
      if (a.didNotPlay) continue;
      const athleteId = Number(a.athlete?.id);
      if (!athleteId || !a.stats || a.stats.length === 0) continue;
      rows.push({
        athleteId,
        ...splitName(a.athlete?.displayName, a.athlete?.firstName, a.athlete?.lastName),
        jersey: a.athlete?.jersey ?? null,
        position: a.athlete?.position?.abbreviation ?? null,
        teamAbbr,
        opponentAbbr,
        isHome,
        gameDate: event.date,
        eventId: event.eventId,
        ...parseEspnAthlete(names, a.stats),
      });
    }
  }
  return rows;
}

export async function fetchEspnNbaBoxScore(event: EspnNbaEvent): Promise<EspnBoxRow[]> {
  return parseNbaBoxScore(await getJson<EspnSummary>(`${SITE}/summary?event=${event.eventId}`), event);
}

/** Every NBA team's ESPN id, with the abbreviation normalized to ours. */
export async function fetchEspnNbaTeams(): Promise<{ externalId: number; abbr: string }[]> {
  const teams = await getEspnTeams(PATH);
  return teams.map((t) => ({ externalId: t.externalId, abbr: normalizeNbaAbbr(t.abbreviation) }));
}

export async function fetchEspnNbaRoster(teamExternalId: number): Promise<EspnRosterEntry[]> {
  return getEspnRoster(PATH, teamExternalId);
}
