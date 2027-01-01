// This file configures the initialization of Sentry on the client.
// The added config here will be used whenever a users loads a page in their browser.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from '@sentry/nextjs';
import { THIRD_PARTY_SCRIPT_URLS } from '@/lib/sentryFilters';

Sentry.init({
  dsn: 'https://600bb557d0cf1045efa23a124c7d556a@o4512274507038720.ingest.us.sentry.io/4512274513592320',

  // Drop errors thrown from third-party scripts we load but don't own (Vercel Speed
  // Insights, analytics tags, browser extensions) — see src/lib/sentryFilters.ts.
  denyUrls: THIRD_PARTY_SCRIPT_URLS,

  // Share of page loads traced for performance. Errors are always reported in full.
  // Session replay is deliberately not enabled: it added 40 KB (gzipped) of script to
  // every page, and its recordings upload through our own /monitoring tunnel, so each one
  // was billed as Vercel requests and transfer.
  tracesSampleRate: 0.05,

  // Turns off collection of data that could identify users. Adjust per category:
  // https://docs.sentry.io/platforms/javascript/configuration/options/#dataCollection
  dataCollection: {
    userInfo: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    httpBodies: [],
    httpHeaders: { deny: ['forwarded', '-ip', 'remote-', 'via', '-user'] },
    cookies: { deny: ['forwarded', '-ip', 'remote-', 'via', '-user'] },
    urlQueryParams: { deny: ['forwarded', '-ip', 'remote-', 'via', '-user'] },
  },
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
