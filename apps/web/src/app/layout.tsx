import type { Metadata } from 'next';
import { Geist } from 'next/font/google';

import { SiteHeader } from '@/components/app-shell/site-header';
import { DEFAULT_THEME } from '@/lib/theme';
import { cn } from '@/lib/utils';

import './globals.css';

const geist = Geist({ subsets: ['latin'], variable: '--font-sans' });

export const metadata: Metadata = {
  title: 'mtg-lab',
  description: 'Browse the MTG Arena Standard pool the deck builder and the engine share.',
};

/**
 * `data-theme` is the hook the brand pass hangs its palette on; `src/lib/theme.ts`
 * says why there are five of them and no dark mode.
 */
export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" data-theme={DEFAULT_THEME} className={cn('font-sans', geist.variable)}>
      <body className="bg-background text-foreground min-h-svh">
        <SiteHeader />
        {children}
      </body>
    </html>
  );
}
