import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Breadcrumbs } from '@/components/Breadcrumbs';
import { SportSelect } from '@/components/SportSelect';
import { DvpExplorer } from '@/components/DvpExplorer';
import { FreshnessNote } from '@/components/FreshnessNote';
import { RelatedLinks } from '@/components/RelatedLinks';
import { JsonLd } from '@/components/JsonLd';
import { getDvpTable, getDataFreshness } from '@/lib/server/players';
import { sportMeshLinks } from '@/lib/relatedLinks';
import { breadcrumbList, datasetNode, graph } from '@/lib/jsonLd';
import { MATCHUPS, matchupCombos } from '@/lib/matchups';
import { STAT_DEFS } from '@/lib/stats';
import { SPORT_LIST, SPORTS, isSport, type Sport } from '@/lib/sports';
import type { DvpTableRow } from '@/lib/types';

export const revalidate = 21600; // 6h — the data behind it lands once a night
export const dynamicParams = false;

export function generateStaticParams() {
  return SPORT_LIST.map((sport) => ({ sport }));
}

type PageProps = { params: Promise<{ sport: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { sport } = await params;
  if (!isSport(sport)) return { title: 'Not found' };
  const { title, description } = MATCHUPS[sport];
  return {
    title,
    description,
    alternates: { canonical: `/${sport}/matchups` },
    openGraph: { type: 'website', title, description, url: `/${sport}/matchups` },
  };
}

export default async function MatchupsPage({ params }: PageProps) {
  const { sport: raw } = await params;
  if (!isSport(raw)) notFound();
  const sport: Sport = raw;
  const cfg = SPORTS[sport];
  const { stats, positions, statsByPosition, heading } = MATCHUPS[sport];

  const tables: Record<string, DvpTableRow[]> = {};
  let freshness: string | null = null;
  try {
    const entries = await Promise.all(
      matchupCombos(sport).map(
        async ({ stat, position }) =>
          [`${stat}:${position.value}`, await getDvpTable(sport, stat, position.value)] as const,
      ),
    );
    for (const [k, v] of entries) tables[k] = v;
    freshness = await getDataFreshness(sport);
  } catch {
    // DB unavailable — render the empty state.
  }

  const statOpts = stats.map((s) => ({ value: s as string, label: STAT_DEFS[s].label }));
  const unitByStat = Object.fromEntries(
    stats.map((s) => [s as string, STAT_DEFS[s].short]),
  );
  const hasData = Object.values(tables).some((t) => t.length > 0);

  const jsonLd = graph([
    breadcrumbList([
      { name: 'Home', path: '/' },
      { name: cfg.name, path: `/${sport}` },
      { name: 'Matchups', path: `/${sport}/matchups` },
    ]),
    datasetNode({
      name: `${heading} — ${cfg.name} stats allowed by team`,
      description: `How much of each stat every ${cfg.name} team allows, ranked, computed from public game logs.`,
      path: `/${sport}/matchups`,
      dateModified: freshness,
    }),
  ]);

  return (
    <div className="mx-auto w-full max-w-3xl px-2 py-8 sm:px-4">
      <JsonLd data={jsonLd} />
      <Breadcrumbs
        className="mb-4"
        items={[
          { label: 'Home', href: '/' },
          { label: cfg.name, href: `/${sport}` },
          { label: 'Matchups' },
        ]}
      />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1 className="text-3xl font-bold tracking-tight">{heading}</h1>
        <SportSelect section="matchups" value={sport} />
      </div>
      <p className="mt-2 max-w-2xl text-sm text-muted">
        {sport === 'mlb'
          ? 'How many of each stat every team’s pitching staff allows to hitters per game, ranked from the softest matchup (rank 1, allows the most) to the toughest — a quick read on which opponents inflate or suppress a prop.'
          : 'How much of each stat every team allows to a given position per game, ranked from the softest matchup (rank 1, allows the most) to the toughest — a quick read on which opponents inflate or suppress a prop.'}
      </p>
      <FreshnessNote date={freshness} className="mt-2" />

      <div className="mt-5">
        {hasData ? (
          <DvpExplorer
            sport={sport}
            tables={tables}
            stats={statOpts}
            positions={positions}
            unitByStat={unitByStat}
            statsByPosition={statsByPosition}
          />
        ) : (
          <p className="rounded-xl border border-line bg-surface p-6 text-center text-sm text-muted">
            No matchup data yet — check back after the next nightly update.
          </p>
        )}
      </div>

      <RelatedLinks links={sportMeshLinks(sport, 'matchups')} />

      <p className="mt-8 text-xs leading-relaxed text-muted">
        Descriptive research from public game logs — team-allowed averages describe past
        games and are not predictions, picks, or betting advice.
      </p>
    </div>
  );
}
