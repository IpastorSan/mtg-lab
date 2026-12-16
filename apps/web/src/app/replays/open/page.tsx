import type { Metadata } from 'next';
import Link from 'next/link';

import { ReplayOpener } from '@/components/replay/replay-opener';

export const metadata: Metadata = {
  title: 'Open a replay · mtg-lab',
};

export default function OpenReplayPage() {
  return (
    <main className="mx-auto max-w-[96rem] space-y-6 px-4 py-6">
      <nav className="text-sm">
        <Link href="/replays" className="text-muted-foreground hover:text-foreground">
          ‹ Replays
        </Link>
      </nav>
      <ReplayOpener />
    </main>
  );
}
