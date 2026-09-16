import type { NextConfig } from 'next';

/* Card art is hotlinked from Scryfall, and deliberately not optimised.
 *
 * Scryfall's guidelines ask that you load images from their CDN rather than
 * re-host them, and Next's image optimiser is a re-host: it fetches the file,
 * re-encodes it and serves it from this origin. `unoptimized` turns that off, so
 * every `<Image>` renders the Scryfall URL the pool database stored — already
 * CDN-cached, already the right size (488×680 "normal"), and credited to its
 * artist in the card drawer.
 *
 * `remotePatterns` stays here anyway. It costs nothing while the optimiser is
 * off and it is the allowlist anyone would have to edit first if a later issue
 * turns optimisation back on for a subset of images. */
const nextConfig: NextConfig = {
  images: {
    unoptimized: true,
    remotePatterns: [
      new URL('https://cards.scryfall.io/**'),
      new URL('https://api.scryfall.com/cards/**'),
    ],
  },
  /* `node:sqlite` is a builtin, but `@mtg-lab/cards` reaches for the MTGA client
   * database and the Scryfall cache at import time in code the UI never calls.
   * Leaving it external keeps the bundler from following those paths. */
  serverExternalPackages: ['@mtg-lab/cards'],

  /* There is one view in this app, so `/` is not a landing page — it is the
   * catalogue under a shorter name. Redirecting here rather than rendering a
   * `page.tsx` that calls `redirect()` keeps it a 307 the browser follows before
   * React is involved. It stays temporary: `/` becomes a real home the moment
   * the deck builder has something to show there. */
  redirects() {
    return Promise.resolve([{ source: '/', destination: '/catalogue', permanent: false }]);
  },
};

export default nextConfig;
