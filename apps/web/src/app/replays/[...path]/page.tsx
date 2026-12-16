import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { GameHeading } from '@/components/replay/game-heading';
import { ReplayViewer } from '@/components/replay/replay-viewer';
import { summarize } from '@/lib/replay/game-file';
import { FRAME_PARAM } from '@/lib/replay/timeline';
import { readReplay } from '@/lib/replays';

export const metadata: Metadata = {
  title: 'Replay · mtg-lab',
};

/**
 * One game file from disk, played back. The server reads the file and looks
 * its cards up in the pool; the viewer does the rest in the browser.
 */
export default async function ReplayPage({
  params,
  searchParams,
}: PageProps<'/replays/[...path]'>) {
  const { path } = await params;
  let replay;
  try {
    replay = readReplay(path);
  } catch (error) {
    return (
      <main className="mx-auto max-w-3xl space-y-3 px-4 py-8">
        <h1 className="text-2xl">This game file cannot be read</h1>
        <p className="text-muted-foreground">
          {error instanceof Error ? error.message : String(error)}
        </p>
        <Link href="/replays" className="text-primary text-sm hover:underline">
          Back to the replays
        </Link>
      </main>
    );
  }
  if (replay === null) notFound();

  const requested = Number((await searchParams)[FRAME_PARAM]);
  return (
    <main className="mx-auto max-w-[96rem] space-y-6 px-4 py-6">
      <nav className="text-sm">
        <Link href="/replays" className="text-muted-foreground hover:text-foreground">
          ‹ Replays
        </Link>
      </nav>
      <GameHeading summary={summarize(replay.game)} where={`${replay.label} · ${replay.file}`} />
      <ReplayViewer
        game={replay.game}
        cards={replay.cards}
        initialFrame={Number.isInteger(requested) && requested > 0 ? requested - 1 : 0}
      />
    </main>
  );
}
