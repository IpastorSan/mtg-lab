import type { Metadata } from 'next';
import { Alegreya, Cinzel, IBM_Plex_Mono } from 'next/font/google';

import { LandPicker } from '@/components/app-shell/land-picker';
import { SiteFooter } from '@/components/app-shell/site-footer';
import { SiteHeader } from '@/components/app-shell/site-header';
import { Backdrop } from '@/components/codex/backdrop';
import { Embers } from '@/components/codex/embers';
import { Frame } from '@/components/codex/frame';
import { MilestoneStage } from '@/components/codex/milestone';
import { codexArtStyle } from '@/lib/codex/art';
import { DEFAULT_THEME, THEME_BOOTSTRAP } from '@/lib/theme';
import { DEFAULT_VIEW, VIEW_BOOTSTRAP } from '@/lib/view';

import './globals.css';

/**
 * Three faces, three jobs, all self-hosted by `next/font` — no request leaves
 * for a font CDN, and each arrives metric-matched to the fallback beneath it.
 * Beleren and MPlantin are Wizards' and cannot be used.
 *
 * - Cinzel, Roman inscription capitals, for headings, tab plaques and the
 *   small-caps labels: the observatory's carved lettering. Capitals only, so it
 *   never sets a paragraph.
 * - Alegreya, a literary serif with a calligraphic warmth, for prose, rules
 *   text and the chat (research § 2).
 * - IBM Plex Mono for every number, tabular so columns line up.
 *
 * Cinzel and Alegreya are variable fonts, so each is one WOFF2 whatever weights
 * the page uses; Plex Mono stays at the one weight the app renders.
 */
const display = Cinzel({
  subsets: ['latin'],
  variable: '--font-display-face',
  fallback: ['Trajan Pro', 'Palatino', 'Palatino Linotype', 'Georgia', 'serif'],
  display: 'swap',
});

const body = Alegreya({
  subsets: ['latin'],
  variable: '--font-body-face',
  fallback: ['Palatino', 'Georgia', 'Times New Roman', 'serif'],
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
 * and a dark mode (`src/lib/theme.ts` says why). Each land's observatory is the
 * fixed `Backdrop` behind everything, its motes the `Embers` canvas, and every
 * route renders inside one hero `Frame` — so the screens that have not had
 * their own redesign yet still live in the land, on a calm panel.
 *
 * The art manifest's stylesheet (`lib/codex/art.ts`) goes into `<head>` beside
 * the theme script: it names only files that exist, so the page never asks for
 * art that has not landed and draws the CSS fallbacks instead.
 *
 * The server can only render the default, so a remembered theme would arrive one
 * paint late and the page would flash Plains on its way to Swamp. The blocking
 * script in `<head>` is what stops that: it runs before the first paint, reads
 * the same key the land picker writes, and falls back to Swamp for a visitor whose
 * OS says dark and who has never chosen. `suppressHydrationWarning` is for the
 * attribute it just rewrote out from under React.
 *
 * `data-view` is the same arrangement one line down (`src/lib/view.ts`): which
 * of the catalogue's two grids is drawn, resolved from the URL and then from
 * storage, in the same blocking script and for the same reason.
 */
export default function RootLayout({ children }: LayoutProps<'/'>) {
  const art = codexArtStyle();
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
        {art !== '' && <style dangerouslySetInnerHTML={{ __html: art }} />}
      </head>
      <body className="flex min-h-svh flex-col">
        <Backdrop />
        <Embers />
        <SiteHeader />
        <Frame weight="hero" className="mx-2 mt-8 mb-2 flex-1 md:mx-8 md:mt-12 md:mb-6 xl:mx-14">
          {children}
        </Frame>
        <SiteFooter />
        <LandPicker />
        <MilestoneStage />
      </body>
    </html>
  );
}
