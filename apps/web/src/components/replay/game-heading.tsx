import { costText } from '@/lib/replay/describe';
import type { GameSummary } from '@/lib/replay/game-file';

/** How a game ended, in a few words: "Cat Attack won" or "Draw · turn limit". */
export function resultText(summary: GameSummary): string {
  if (summary.winner === null) {
    return summary.reason === 'turnLimit' ? 'Draw · turn limit' : `Draw · ${summary.reason}`;
  }
  return `${summary.decks[summary.winner] ?? `Seat ${String(summary.winner + 1)}`} won`;
}

/** The game's title and its facts, in one line under it. */
export function GameHeading({ summary, where }: { summary: GameSummary; where: string }) {
  return (
    <header className="space-y-1.5">
      <p className="eyebrow">{where}</p>
      <h1 className="text-2xl">{summary.decks.join(' vs ')}</h1>
      <p className="text-muted-foreground flex flex-wrap gap-x-4 text-sm">
        <span className="text-foreground">{resultText(summary)}</span>
        <span>
          <span className="font-data">{summary.turns}</span> turns
        </span>
        <span>
          <span className="font-data">{summary.decisions}</span> decisions
        </span>
        <span>{summary.pilots.join(' vs ')}</span>
        <span className="font-data">{costText(summary.costUsd)}</span>
      </p>
    </header>
  );
}
