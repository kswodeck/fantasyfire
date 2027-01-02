import Link from '@/components/AppLink';
import { allowedRank, shortName, statWords, theTeam } from '@/lib/gamePage';
import type { DefenseNote, DefenseNotes } from '@/lib/server/games';
import type { Sport } from '@/lib/sports';
import type { InjuryReportRow, TonightGame } from '@/lib/types';
import { InjuryBadge } from './InjuryBadge';

/** Both teams of a game side by side: what their defense allows, and who is injured. */
export function GameTeamNotes({
  sport,
  game,
  defense,
  injuries,
}: {
  sport: Sport;
  game: TonightGame;
  defense: ReadonlyMap<string, DefenseNotes>;
  injuries: readonly InjuryReportRow[];
}) {
  const teams = [game.away, game.home];
  const notesFor = (abbr: string | null): DefenseNotes =>
    defense.get(abbr ?? '') ?? { soft: [], tough: [] };
  const hasDefense = teams.some(
    (t) => notesFor(t.abbr).soft.length + notesFor(t.abbr).tough.length > 0,
  );
  return (
    <>
      {hasDefense && (
        <section className="mt-10">
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h2 className="text-lg font-semibold tracking-tight">What each team allows</h2>
            <Link
              prefetch={false}
              href={`/${sport}/matchups`}
              className="shrink-0 text-sm text-brand hover:text-brand-strong"
            >
              All teams →
            </Link>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {teams.map((t) => (
              <div key={t.externalId} className="rounded-xl border border-line bg-surface p-4">
                <h3 className="text-sm font-semibold">Against {theTeam(sport, t)}</h3>
                <NoteList title="Softest" notes={notesFor(t.abbr).soft} tone="text-over" />
                <NoteList title="Toughest" notes={notesFor(t.abbr).tough} tone="text-under" />
              </div>
            ))}
          </div>
        </section>
      )}
      {/* Left out when neither team has anyone: some leagues have no injury feed, and "no
          one listed" would read as a clean bill of health. */}
      {injuries.length > 0 && (
        <section className="mt-10">
          <h2 className="mb-3 text-lg font-semibold tracking-tight">Injury report</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {teams.map((t) => (
              <TeamInjuries
                key={t.externalId}
                sport={sport}
                team={shortName(sport, t)}
                rows={injuries.filter((r) => r.team === t.abbr)}
              />
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function NoteList({ title, notes, tone }: { title: string; notes: DefenseNote[]; tone: string }) {
  if (notes.length === 0) return null;
  return (
    <>
      <h4 className={`mt-3 text-xs font-semibold uppercase tracking-wide ${tone}`}>{title}</h4>
      <ul className="mt-1 space-y-1 text-sm">
        {notes.map((n) => (
          <li key={`${n.position}:${n.stat}`}>
            {n.position}: {n.avgAllowed.toFixed(1)} {statWords(n.stat)} a game{' '}
            <span className="text-muted">({allowedRank(n.rank, n.totalRanked)})</span>
          </li>
        ))}
      </ul>
    </>
  );
}

function TeamInjuries({
  sport,
  team,
  rows,
}: {
  sport: Sport;
  team: string;
  rows: InjuryReportRow[];
}) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <h3 className="text-sm font-semibold">{team}</h3>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-muted">No one listed.</p>
      ) : (
        <ul className="mt-2 space-y-1.5 text-sm">
          {rows.map((r) => (
            <li key={r.slug} className="flex items-center gap-2">
              <Link
                prefetch={false}
                href={`/${sport}/${r.slug}`}
                className="truncate hover:text-brand"
              >
                {r.name}
              </Link>
              <InjuryBadge injury={r} />
              {r.detail && <span className="truncate text-xs text-muted">{r.detail}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
