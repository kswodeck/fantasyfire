// GET /sitemap.xml: the list of sitemap files (see ../sitemaps/sitemap.ts). Next builds the
// files but not an index, and this is the address submitted to Search Console.
import { sitemapUrls } from '../sitemaps/sitemap';

export const dynamic = 'force-static';

export function GET(): Response {
  const files = sitemapUrls().map((url) => `<sitemap><loc>${url}</loc></sitemap>`);
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${files.join('\n')}\n</sitemapindex>\n`,
    { headers: { 'Content-Type': 'application/xml' } },
  );
}
