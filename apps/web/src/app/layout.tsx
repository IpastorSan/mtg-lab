import type { Metadata } from 'next';
import { Alegreya_SC, IBM_Plex_Mono, Spectral } from 'next/font/google';

import { SiteFooter } from '@/components/app-shell/site-footer';
import { SiteHeader } from '@/components/app-shell/site-header';
import { DEFAULT_THEME, THEME_BOOTSTRAP } from '@/lib/theme';
import { DEFAULT_VIEW, VIEW_BOOTSTRAP } from '@/lib/view';

import './globals.css';

/**
 * Three faces, three jobs, all self-hosted by `next/font` — no request leaves
 * for a font CDN, and each one arrives metric-matched to the fallback beneath
 * it. Beleren and MPlantin are Wizards' and cannot be used; these are the open
 * faces closest to them by construction, not by vibe (brief § 4).
 *
 * The `fallback` stacks are the brief's, and they are what the tokens resolve
 * to before the WOFF2 lands: `--font-display-face` already contains the whole
 * chain, so `globals.css` points `--font-display` at it and nothing else has to
 * repeat the list.
 *
 * One weight each, because every surface in this app renders at 400 upright —
 * the brief's § 4 scale puts its personality in the register, not in the weight.
 * `next/font` preloads what it is given, so the brief's other weights would be
 * seven WOFF2 files competing with the CSS for the first paint and never
 * rendering a glyph. Spectral Italic 300 comes back with flavour text, and the
 * other weights with the surfaces that need them.
 */
const display = Alegreya_SC({
  subsets: ['latin'],
  weight: ['400'],
  variable: '--font-display-face',
  fallback: ['Alegreya', 'Palatino', 'Palatino Linotype', 'Georgia', 'serif'],
  display: 'swap',
});

const body = Spectral({
  subsets: ['latin'],
  weight: ['400'],
  variable: '--font-body-face',
  fallback: ['Alegreya', 'Palatino', 'Georgia', 'Times New Roman', 'serif'],
  display: 'swap',
});

const data = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400'],
  variable: '--font-data-face',
  fallback: ['ui-monospace', 'SF Mono', 'Menlo', 'Consolas', 'monospace'],
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'mtg-lab',
  description: 'Browse the MTG Arena Standard pool the deck builder and the engine share.',
};

/**
 * `data-theme` on `<html>` is the palette hook: one of five lands, never a light
 * and a dark mode (`src/lib/theme.ts` says why).
 *
 * The server can only render the default, so a remembered theme would arrive one
 * paint late and the page would flash Plains on its way to Swamp. The blocking
 * script in `<head>` is what stops that: it runs before the first paint, reads
 * the same key the switcher writes, and falls back to Swamp for a visitor whose
 * OS says dark and who has never chosen. `suppressHydrationWarning` is for the
 * attribute it just rewrote out from under React.
 *
 * `data-view` is the same arrangement one line down (`src/lib/view.ts`): which
 * of the catalogue's two grids is drawn, resolved from the URL and then from
 * storage, in the same blocking script and for the same reason.
 */
export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html
      lang="en"
      data-theme={DEFAULT_THEME}
      data-view={DEFAULT_VIEW}
      suppressHydrationWarning
      className={`${display.variable} ${body.variable} ${data.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: `${THEME_BOOTSTRAP}${VIEW_BOOTSTRAP}` }} />
      </head>
      <body className="flex min-h-svh flex-col">
        <SiteHeader />
        <div className="flex-1">{children}</div>
        <SiteFooter />
      </body>
    </html>
  );
}
