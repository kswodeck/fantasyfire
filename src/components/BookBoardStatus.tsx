'use client';

import { sourceLabel } from '@/lib/providedSources';

/** What a board shows while another book's rows load, or when they don't arrive. */
export function BookBoardStatus({
  source,
  status,
  onRetry,
}: {
  source: string;
  status: 'loading' | 'error';
  onRetry: () => void;
}) {
  if (status === 'error') {
    return (
      <div role="alert" className="rounded-xl border border-line bg-surface p-6 text-center text-sm text-muted">
        <p>{sourceLabel(source)} lines didn&rsquo;t load. Try again, or pick another book above.</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-3 min-h-[44px] rounded-lg border border-line px-4 py-2 font-medium text-brand transition-colors hover:bg-surface-2"
        >
          Try again
        </button>
      </div>
    );
  }
  return (
    <div role="status">
      <p className="sr-only">Loading {sourceLabel(source)} lines…</p>
      <div aria-hidden="true" className="space-y-2">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="h-16 animate-pulse rounded-xl border border-line bg-surface motion-reduce:animate-none" />
        ))}
      </div>
    </div>
  );
}
