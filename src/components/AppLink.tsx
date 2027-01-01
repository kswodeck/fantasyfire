import type { ComponentProps } from 'react';
import NextLink from 'next/link';

/**
 * The site's link: next/link with background prefetching off. Use this everywhere
 * (eslint blocks importing next/link directly).
 *
 * Next fetches the whole next page for every link that scrolls into view. Our pages are
 * big and most links go unclicked, so that was mostly waste: the header's Heat Check
 * link alone pulled ~160 KB on every desktop page view, billed as Vercel requests and
 * transfer and paid for again by visitors on phone data. Clicking still navigates
 * client-side. Pass `prefetch` explicitly on a link that nearly everyone clicks.
 */
export default function Link(props: ComponentProps<typeof NextLink>) {
  return <NextLink prefetch={false} {...props} />;
}
