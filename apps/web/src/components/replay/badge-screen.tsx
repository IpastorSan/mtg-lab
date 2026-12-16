import { Frame } from '@/components/codex/frame';
import { Seal } from '@/components/codex/seal';
import { resultText } from '@/components/replay/game-heading';
import { BlunderMark } from '@/components/replay/marks';
import { blundersOf, SEVERITIES, type GameReview } from '@/lib/replay/annotations';
import { badgesOf } from '@/lib/replay/badges';
import { total } from '@/lib/replay/describe';
import { summarize, type GameFile } from '@/lib/replay/game-file';

/**
 * The end-of-game screen, shown on the last decision: how it ended, the final
 * totals, the badges it earned as wax seals with the reason under each, and —
 * when it was reviewed — each seat's blunders by severity. Mounted only there,
 * so the badges' fold over the events runs only when it is seen.
 */
export function BadgeScreen({ game, review }: { game: GameFile; review: GameReview | null }) {
  const summary = summarize(game);
  const badges = badgesOf(game);
  const blunders = blundersOf(review);
  return (
    <Frame
      weight="panel"
      className="frame-card space-y-4 p-5"
      data-testid="badge-screen"
      role="region"
      aria-label="End of game"
    >
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div className="space-y-1">
          <p className="eyebrow">The game is over</p>
          <p className="font-display text-2xl" data-testid="badge-result">
            {resultText(summary)}
          </p>
        </div>
        <p className="text-muted-foreground text-sm">
          Turn <span className="font-data">{summary.turns}</span> · final life{' '}
          <span className="font-data text-foreground">
            {summary.finalLife.map(total).join(' – ')}
          </span>
        </p>
      </div>

      {badges.length === 0 ? (
        <p className="text-muted-foreground text-sm italic">No badges: an ordinary game.</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Badges">
          {badges.map((badge) => (
            <li key={badge.id} data-testid="badge" data-badge={badge.id} className="space-y-1">
              <Seal label={badge.label} />
              <p className="text-muted-foreground ps-12 text-sm">{badge.reason}</p>
            </li>
          ))}
        </ul>
      )}

      {review !== null && (
        <div className="space-y-1.5" data-testid="badge-blunders">
          <p className="eyebrow">Blunders found by {review.model}</p>
          <ul className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
            {summary.decks.map((deck, seat) => {
              const mine = blunders.filter((it) => it.seat === seat);
              return (
                <li key={`${deck}-${String(seat)}`} className="flex items-center gap-2">
                  <span>{deck}</span>
                  {mine.length === 0 ? (
                    <span className="text-muted-foreground">none</span>
                  ) : (
                    SEVERITIES.map((severity) => {
                      const count = mine.filter((it) => it.blunder.severity === severity).length;
                      return count === 0 ? null : (
                        <span key={severity} className="flex items-center gap-1">
                          <BlunderMark severity={severity} />
                          <span className="font-data">×{count}</span>
                        </span>
                      );
                    })
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Frame>
  );
}
