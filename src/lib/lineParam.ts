// Parsing a prop line from a `?line=` query value. Kept free of zod so the client
// components that read it don't ship a 75 KB (gzipped) validation library for one number.

/** The largest line any market posts. Shared with lineSchema, its server-side twin. */
export const MAX_LINE = 500;

/** The line, or null when the value is missing, blank or not a usable number. */
export function parseLineParam(raw: string | null): number | null {
  if (raw == null || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= MAX_LINE ? n : null;
}
