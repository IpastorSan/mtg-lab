/**
 * A deck as `deck_show` and `/deck show` present it: the main deck grouped by
 * card type, and the curve of its spells. Formatting takes a `Paint`, so the
 * text the model reads and the coloured block the TUI draws are the same lines.
 */
import { curve, isLand, landCount, totalCards, type Deck } from '../deck.js';
import { frontFaceName, type CardFacts, type CardPool } from '../pool.js';

/** Card types a deck list is grouped by, in the order they are listed. */
const GROUPS = [
  'Creature',
  'Planeswalker',
  'Battle',
  'Instant',
  'Sorcery',
  'Artifact',
  'Enchantment',
  'Land',
] as const;

export interface ViewCard {
  readonly name: string;
  readonly count: number;
  readonly manaCost: string;
  readonly manaValue: number;
}

export interface ViewGroup {
  /** One of {@link GROUPS}, or `Other` for a card the pool does not know. */
  readonly type: string;
  readonly count: number;
  readonly cards: readonly ViewCard[];
}

export interface DeckView {
  readonly name: string;
  readonly slug: string;
  readonly main: number;
  readonly sideboard: number;
  readonly lands: number;
  readonly groups: readonly ViewGroup[];
  /** Spells by mana value; the last bucket holds 7 and up. */
  readonly curve: readonly number[];
  /** The session's last `simulate_deck`, in a line, when there was one. */
  readonly simulation?: string;
}

const GROUP_PATTERNS = GROUPS.map((type) => [type, new RegExp(`\\b${type}\\b`)] as const);

/** Which group a card goes in, judged by its front face. */
function groupOf(card: CardFacts | undefined): string {
  if (card === undefined) return 'Other';
  if (isLand(card)) return 'Land';
  const front = frontFaceName(card.typeLine);
  return GROUP_PATTERNS.find(([, pattern]) => pattern.test(front))?.[0] ?? 'Other';
}

export function deckView(deck: Deck, pool: CardPool): DeckView {
  const groups = new Map<string, ViewCard[]>();
  for (const entry of deck.main) {
    const card = entry.oracleId === null ? undefined : pool.byId(entry.oracleId);
    const type = groupOf(card);
    const list = groups.get(type) ?? [];
    list.push({
      name: entry.name,
      count: entry.count,
      manaCost: card?.manaCost ?? '',
      manaValue: card?.manaValue ?? 0,
    });
    groups.set(type, list);
  }
  return {
    name: deck.name,
    slug: deck.slug,
    main: totalCards(deck, 'main'),
    sideboard: totalCards(deck, 'sideboard'),
    lands: landCount(deck, pool),
    groups: [...GROUPS, 'Other'].flatMap((type) => {
      const cards = groups.get(type);
      if (cards === undefined) return [];
      cards.sort((a, b) => a.manaValue - b.manaValue || a.name.localeCompare(b.name));
      return [{ type, count: cards.reduce((n, card) => n + card.count, 0), cards }];
    }),
    curve: curve(deck, pool),
  };
}

/** How each kind of span is drawn. The default leaves text plain. */
export interface Paint {
  readonly title: (text: string) => string;
  readonly heading: (text: string) => string;
  readonly dim: (text: string) => string;
  readonly bar: (text: string) => string;
}

const plain = (text: string): string => text;
export const PLAIN: Paint = { title: plain, heading: plain, dim: plain, bar: plain };

/** The widest a curve bar is drawn, in cells; longer bars are scaled down. */
const BAR_WIDTH = 24;

/** A curve as bar rows under a heading; the last bucket is labelled `n+`. */
export function curveLines(
  buckets: readonly number[],
  paint: Paint = PLAIN,
  heading = 'Curve',
): string[] {
  const top = Math.max(...buckets);
  if (top === 0) return [];
  const scale = top > BAR_WIDTH ? BAR_WIDTH / top : 1;
  const last = buckets.length - 1;
  return [
    paint.heading(heading),
    ...buckets.flatMap((count, value) => {
      // Mana value 0 is only worth a row when something costs it.
      if (value === 0 && count === 0) return [];
      const label = value === last ? `${String(value)}+` : `${String(value)} `;
      const bar = '█'.repeat(count === 0 ? 0 : Math.max(1, Math.round(count * scale)));
      return [`  ${label} ${paint.bar(bar)}${count === 0 ? '' : ` ${String(count)}`}`.trimEnd()];
    }),
  ];
}

export function formatDeck(view: DeckView, paint: Paint = PLAIN): string {
  const side = view.sideboard > 0 ? `, sideboard ${String(view.sideboard)}` : '';
  const title = `${paint.title(view.name)} ${paint.dim(`(${view.slug}) — ${String(view.main)} cards, ${String(view.lands)} lands${side}`)}`;
  if (view.main === 0) return `${title}\nEmpty: add cards with deck_add.`;
  const groups = view.groups.flatMap((group) => [
    paint.heading(`${group.type} (${String(group.count)})`),
    ...group.cards.map(
      (card) =>
        `  ${String(card.count)} ${card.name}${card.manaCost === '' ? '' : ` ${paint.dim(card.manaCost)}`}`,
    ),
  ]);
  const simulation = view.simulation === undefined ? [] : [paint.dim(view.simulation)];
  return [title, ...groups, ...curveLines(view.curve, paint), ...simulation].join('\n');
}
