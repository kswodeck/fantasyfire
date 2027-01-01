import type { MetadataRoute } from 'next';
import { SITE, absoluteUrl } from '@/lib/site';
import { sitemapUrls } from './sitemaps/sitemap';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: '/' },
    // The index first, then its files by name: a sitemap may only list pages outside its
    // own folder when robots.txt points at it.
    sitemap: [absoluteUrl('/sitemap.xml'), ...sitemapUrls()],
    host: SITE.url,
  };
}
