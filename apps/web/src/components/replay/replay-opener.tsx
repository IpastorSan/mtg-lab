'use client';

import { useState } from 'react';

import { lookUpReplayCards } from '@/app/actions/replay';
import { GameHeading } from '@/components/replay/game-heading';
import { ReplayViewer } from '@/components/replay/replay-viewer';
import type { CardLookup } from '@/lib/replay/describe';
import type { Intent } from '@/lib/replay/intent';
import { parseGameFile, summarize, type GameFile } from '@/lib/replay/game-file';
import { cn } from '@/lib/utils';

type Opened = { name: string; game: GameFile; cards: CardLookup };

/**
 * A game file from anywhere on this machine, chosen or dropped here. It is
 * read in the browser; the server only names its cards.
 */
export function ReplayOpener({ intentArt }: { intentArt: readonly Intent[] }) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  async function open(file: File | undefined) {
    if (file === undefined) return;
    setBusy(true);
    setProblem(null);
    try {
      const game = parseGameFile(JSON.parse(await file.text()));
      const cards = await lookUpReplayCards(game.decks.flatMap((deck) => deck.cards));
      setOpened({ name: file.name, game, cards });
    } catch (error) {
      setProblem(
        `${file.name} cannot be replayed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <label
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          void open(event.dataTransfer.files[0]);
        }}
        className={cn(
          'border-border hover:border-foreground/40 flex cursor-pointer flex-wrap items-center gap-x-4 gap-y-1 rounded-sm border border-dashed px-4 py-3 transition-colors duration-120',
          over && 'border-primary bg-secondary',
        )}
      >
        <span className="eyebrow text-foreground">
          {opened === null ? 'Choose a game file' : 'Open another'}
        </span>
        <span className="text-muted-foreground text-sm">
          {busy ? 'Reading…' : 'a game-<i>.json from a run, or drop one here'}
        </span>
        <input
          type="file"
          accept="application/json,.json"
          data-testid="replay-file"
          className="sr-only"
          onChange={(event) => void open(event.target.files?.[0])}
        />
      </label>
      {problem !== null && (
        <p role="alert" className="text-destructive text-sm">
          {problem}
        </p>
      )}
      {opened !== null && (
        <>
          <GameHeading summary={summarize(opened.game)} where={`Opened file · ${opened.name}`} />
          <ReplayViewer
            key={opened.name}
            game={opened.game}
            cards={opened.cards}
            intentArt={intentArt}
          />
        </>
      )}
    </div>
  );
}
