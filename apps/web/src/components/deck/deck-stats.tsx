import { COLOR_LABELS } from '@/lib/catalogue-params';
import { DECK_COLORS, type DeckColor } from '@/lib/deck-view';
import { pigmentVars } from '@/lib/identity';

/**
 * The curve as a column of ruled bars, one per mana value, with the count
 * written at the end of each — the number is the reading, the bar is only how
 * fast the eye finds the hump.
 */
export function DeckCurve({ curve }: { curve: readonly number[] }) {
  const most = Math.max(1, ...curve);
  return (
    <section className="space-y-2" data-testid="deck-curve">
      <h3 className="typeline eyebrow">Curve</h3>
      <dl className="font-data space-y-0.5 text-xs">
        {curve.map((count, value) => (
          <div key={value} className="flex items-center gap-2">
            <dt className="text-muted-foreground w-5 text-right">
              {value === curve.length - 1 ? `${String(value)}+` : value}
            </dt>
            <dd className="flex flex-1 items-center gap-2">
              <span
                aria-hidden
                className="bg-primary h-2 rounded-[1px]"
                style={{ width: `${String((count / most) * 85)}%` }}
              />
              <span>{count}</span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/**
 * The deck's colours: the identity bar — the wash at deck scale, each colour's
 * share of the coloured pips as a band of pigment — and under it, per colour,
 * the pips the spells ask for against the lands that can pay them. The names
 * and the numbers say everything the pigment does.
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
              className="border-border flex h-3 overflow-hidden rounded-[2px] border"
            >
              {colors.map((color) => (
                <span
                  key={color}
                  className="bg-(--pigment) [mask-image:var(--paper-texture)] [mask-size:64px_64px]"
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
                    <span className="flex items-center gap-1.5 font-body text-sm">
                      <span aria-hidden className="identity-chip" style={pigmentVars(color)} />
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
