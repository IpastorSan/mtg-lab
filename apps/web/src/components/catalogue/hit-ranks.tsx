import { LIST_DEPTH, RRF_K } from '@mtg-lab/cards/search';

import type { CatalogueResults, HitRanks } from '@/lib/search';

/**
 * Where a search hit's place came from, for someone learning how hybrid
 * retrieval works: its rank in the BM25 list, its rank in the vector list, and
 * the reciprocal-rank-fusion score those two add up to.
 *
 * Server components only — the constants come from the search module, which is
 * native code and never goes near the browser.
 */

const rank = (value: number | undefined) => (value === undefined ? '—' : `#${String(value)}`);

/** One line of figures under a tile, behind the toolbar's "Ranks" toggle. */
export function HitRanksLine({ ranks }: { ranks: HitRanks }) {
  return (
    <span
      data-testid="hit-ranks"
      className="font-data text-muted-foreground flex w-full gap-2 text-xs"
      title="BM25 rank · vector rank · fused score"
    >
      <span>BM25 {rank(ranks.ftsRank)}</span>
      <span>vec {rank(ranks.vecRank)}</span>
      <span className="text-foreground ml-auto">{ranks.score.toFixed(4)}</span>
    </span>
  );
}

/** The same figures in the drawer, with the sum written out. */
export function HitRanksDetail({
  ranks,
  mode,
}: {
  ranks: HitRanks;
  mode: NonNullable<CatalogueResults['mode']>;
}) {
  const terms = [ranks.ftsRank, ranks.vecRank]
    .filter((value) => value !== undefined)
    .map((value) => `1/(${String(RRF_K)}+${String(value)})`);
  const missing = `not in its top ${String(LIST_DEPTH)}`;

  return (
    <section className="space-y-2" data-testid="hit-ranks-detail">
      <h3 className="typeline eyebrow">Why it matched</h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Words (BM25)</dt>
        <dd className="font-data">
          {ranks.ftsRank === undefined ? missing : `${rank(ranks.ftsRank)} of the text list`}
        </dd>
        <dt className="text-muted-foreground">Meaning (vector)</dt>
        <dd className="font-data">
          {mode === 'text'
            ? 'no vectors in the pool yet'
            : ranks.vecRank === undefined
              ? missing
              : `${rank(ranks.vecRank)} of the nearest cards`}
        </dd>
        <dt className="text-muted-foreground">Fused score</dt>
        <dd className="font-data">
          {terms.join(' + ')} = {ranks.score.toFixed(4)}
        </dd>
      </dl>
      <p className="text-muted-foreground text-xs">
        Reciprocal-rank fusion adds 1/({RRF_K}+rank) for every list a card is in, so a card both
        searches agree on outranks one only one of them found.
      </p>
    </section>
  );
}
