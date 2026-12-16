import Link from 'next/link';

import { Gem } from '@/components/codex/gem';
import { StatBar } from '@/components/codex/stat-bar';
import { percent } from '@/lib/benchmarks/report';
import { COLOR_LABELS } from '@/lib/catalogue-params';
import { DECK_COLORS, type DeckColor, type SimulationRecord } from '@/lib/deck-view';
import { pigmentVars } from '@/lib/identity';

/**
 * The curve as a spell-slot bar: one column per mana value, its notched slots
 * filled from the bottom, the count printed over it and the mana value under
 * it. The number is the reading; the column is how fast the eye finds the hump.
 */
export function DeckCurve({ curve }: { curve: readonly number[] }) {
  const most = Math.max(1, ...curve);
  return (
    <section className="space-y-2" data-testid="deck-curve">
      <h3 className="typeline eyebrow">Curve</h3>
      <dl className="font-data grid grid-cols-7 gap-1.5 text-xs">
        {curve.map((count, value) => (
          <div key={value} className="flex flex-col items-stretch gap-1 text-center">
            <dt className="text-muted-foreground order-3">
              {value === curve.length - 1 ? `${String(value)}+` : value}
            </dt>
            <dd className="order-1 tabular-nums">{count}</dd>
            <span aria-hidden className="spell-slot-column order-2">
              <span
                className="spell-slot-fill"
                style={{ height: `${String((count / most) * 100)}%` }}
              />
            </span>
          </div>
        ))}
      </dl>
    </section>
  );
}

/**
 * The deck's colours: the band — each colour's share of the coloured pips as a
 * band of pigment — and under it, per colour, its gem sigil and name, the pips
 * the spells ask for and the lands that can pay them. Gems, never circles: a
 * coloured circle is a mana symbol (brief § 0). The names and the numbers say
 * everything the colour does.
 */
export function DeckIdentity({
  pips,
  sources,
}: {
  pips: Readonly<Record<DeckColor, number>>;
  sources: Readonly<Record<DeckColor, number>>;
}) {
  const colors = DECK_COLORS.filter((color) => pips[color] > 0 || sources[color] > 0);
  const totalPips = DECK_COLORS.reduce((total, color) => total + pips[color], 0);

  return (
    <section className="space-y-2" data-testid="deck-identity">
      <h3 className="typeline eyebrow">Colours</h3>
      {colors.length === 0 ? (
        <p className="text-muted-foreground text-sm">No coloured mana yet.</p>
      ) : (
        <>
          {totalPips > 0 && (
            <div
              aria-hidden
              className="border-border flex h-2.5 overflow-hidden rounded-[2px] border"
            >
              {colors.map((color) => (
                <span
                  key={color}
                  className="bg-(--pigment)"
                  style={{ ...pigmentVars(color), flexGrow: pips[color] }}
                />
              ))}
            </div>
          )}
          <table className="font-data w-full text-xs">
            <thead>
              <tr className="text-muted-foreground">
                <th className="eyebrow text-left font-normal">
                  <span className="sr-only">Colour</span>
                </th>
                <th className="eyebrow text-right font-normal">Pips</th>
                <th className="eyebrow text-right font-normal">Share</th>
                <th className="eyebrow text-right font-normal">Sources</th>
              </tr>
            </thead>
            <tbody>
              {colors.map((color) => (
                <tr key={color} data-color={color}>
                  <td className="py-0.5">
                    <span className="font-body flex items-center gap-1.5 text-sm">
                      <Gem color={color} className="[--gem-size:1.1rem]" />
                      {COLOR_LABELS[color]}
                    </span>
                  </td>
                  <td className="text-right tabular-nums">{pips[color]}</td>
                  <td className="text-muted-foreground text-right tabular-nums">
                    {totalPips === 0
                      ? '—'
                      : `${String(Math.round((pips[color] / totalPips) * 100))}%`}
                  </td>
                  <td className="text-right tabular-nums">{sources[color]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

/**
 * The deck's power line: the last `simulate_deck` run's win rate as a stat
 * bar, how many games against how many starters, who flew them, and whether
 * that was this list or an earlier one. The run itself opens in the Arena.
 */
export function DeckSimulation({
  simulation,
  slug,
}: {
  simulation: SimulationRecord | null;
  slug: string;
}) {
  if (simulation === null) {
    return (
      <p className="text-muted-foreground text-sm" data-testid="deck-simulation">
        Not simulated yet. Ask the Deckwright in{' '}
        <Link href="/chat" className="text-foreground underline underline-offset-2">
          Chat
        </Link>{' '}
        to play it against the starters.
      </p>
    );
  }
  const shown = percent(simulation.winRate);
  return (
    <div className="space-y-1" data-testid="deck-simulation">
      <StatBar label="Last simulation, won" value={simulation.winRate} display={shown} />
      <p className="text-muted-foreground font-data text-xs">
        {simulation.wins}/{simulation.games} games against {simulation.opponents}{' '}
        {simulation.opponents === 1 ? 'starter' : 'starters'} · {simulation.pilot} ·{' '}
        <span className={simulation.current ? 'text-foreground' : undefined}>
          {simulation.current ? 'this list' : 'an earlier list'}
        </span>{' '}
        ·{' '}
        <Link
          href={`/benchmarks/simulations/${slug}`}
          className="text-foreground underline underline-offset-2"
        >
          games
        </Link>
      </p>
    </div>
  );
}
