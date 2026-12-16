import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { Frame } from '@/components/codex/frame';
import { GameHeading } from '@/components/replay/game-heading';
import { ReplayViewer } from '@/components/replay/replay-viewer';
import { summarize } from '@/lib/replay/game-file';
import { intentArt } from '@/lib/replay/intent-art';
import { FRAME_PARAM } from '@/lib/replay/timeline';
import { readReplay } from '@/lib/replays';

export const metadata: Metadata = {
  title: 'Replay · mtg-lab',
};

/**
 * One game file from disk, played back as a chronicle. The server reads the
 * file, its review if `arena annotate` wrote one, and which intent icons the
 * art manifest has, and looks the cards up in the pool; the viewer does the
 * rest in the browser. `data-shell="open"` lets the land show between the panels
 * (`app/codex.css`), so everything here sits in a Frame.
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
    <main data-shell="open" className="mx-auto max-w-[96rem] space-y-5 py-2">
      <Frame weight="panel" className="frame-card space-y-3 px-5 py-4">
        <nav className="text-sm">
          <Link href="/replays" className="text-muted-foreground hover:text-foreground">
            ‹ Replays
          </Link>
        </nav>
        <GameHeading summary={summarize(replay.game)} where={`${replay.label} · ${replay.file}`} />
      </Frame>
      <ReplayViewer
        game={replay.game}
        cards={replay.cards}
        initialFrame={Number.isInteger(requested) && requested > 0 ? requested - 1 : 0}
        review={replay.review}
        intentArt={intentArt()}
      />
    </main>
  );
}
