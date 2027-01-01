// src/ingest/run-refresh-boards.ts
//
// Rebuild the boards of every in-season sport. Runs at the end of the nightly data
// pull, once the night's stats and the new schedule are in. The lines and injuries jobs
// refresh the boards themselves.
//
//   pnpm boards:refresh
import 'dotenv/config';
import { SPORT_LIST } from '../lib/sports';
import { shouldIngest } from '../lib/seasonWindow';
import { refreshBoards } from './boardRefresh';

refreshBoards(
  SPORT_LIST.filter((s) => shouldIngest(s)),
  'boards',
);
