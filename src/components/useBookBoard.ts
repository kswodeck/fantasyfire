'use client';

import { useQuery } from '@tanstack/react-query';
import { bookBoardUrl, type BoardScope, type BookBoard } from '@/lib/bookBoard';
import type { BoardRow } from '@/lib/types';
import { useSelectedSource } from './SelectedSourceProvider';

export interface ShownBook {
  /** The book on screen, or null when no book has a readable row. */
  source: string | null;
  setSource: (next: string) => void;
  rows: BoardRow[];
  /** 'loading' and 'error' only happen for a book the page did not ship. */
  status: 'ready' | 'loading' | 'error';
  retry: () => void;
}

/**
 * The reader's book on a board that ships one and fetches the rest. Uses their site-wide
 * pick when this board has it, else the book in the page. Each fetched book is kept, so
 * switching back is instant.
 */
export function useBookBoard(scope: BoardScope, board: BookBoard): ShownBook {
  const { source: selected, setSource } = useSelectedSource();
  const source = board.sources.includes(selected) ? selected : board.source;
  const shipped = source === board.source;
  const query = useQuery<BoardRow[]>({
    queryKey: ['book-board', scope, source, board.version],
    queryFn: async ({ signal }) => {
      const res = await fetch(bookBoardUrl(scope, source!, board.version), { signal });
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      return ((await res.json()) as { rows: BoardRow[] }).rows;
    },
    enabled: !shipped,
    staleTime: Infinity,
  });
  return {
    source,
    setSource,
    rows: shipped ? board.rows : (query.data ?? []),
    status: shipped || query.data ? 'ready' : query.isError ? 'error' : 'loading',
    retry: () => void query.refetch(),
  };
}
