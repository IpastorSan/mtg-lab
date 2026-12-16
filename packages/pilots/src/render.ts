/**
 * The board, as a pilot reads it.
 *
 * One renderer, three readers: the LLM pilot at game time, the blunder
 * annotator at analysis time, and the golden snapshots that make prompt drift a
 * reviewable diff. The format is mage-bench's — dense, flat, one line per
 * player, ids in brackets — because their published error statistics are about
 * *this* shape of prompt, and a format we invented would throw that away. It is
 * matched, not copied: mage-bench is MIT-licensed Python we read and did not
 * import.
 *
 * Two rules the format lives by:
 *
 * - **Flat strings, never nested JSON.** Every answer a model gives is a line
 *   like `choice=land:17`, so the prompt shows ids exactly as they must be typed
 *   back.
 * - **Oracle text once per game.** The `Card Reference` section only ever grows,
 *   so everything before the current decision stays byte-identical from one
 *   prompt to the next and prompt caching keeps working. That is what
 *   {@link RenderContext} remembers, and why it is per game rather than per call.
 */
import type {
  ActionOption,
  CardDef,
  BlockerOption,
  CardView,
  Choice,
  DecisionRequest,
  ObjectRef,
  PlayerSummary,
  PlayerView,
} from '@mtg-lab/engine-client';

import { MAIN_STEPS } from './steps.js';

/** What the `Card Reference` section prints about one card. */
export interface OracleEntry {
  /** The card name, as printed. */
  readonly name: string;
  /** Its mana cost in Scryfall symbol notation, when it has one. */
  readonly manaCost?: string | null;
  /** The full type line. */
  readonly typeLine: string;
  /** Printed power, for creatures. */
  readonly power?: string | null;
  /** Printed toughness, for creatures. */
  readonly toughness?: string | null;
  /** The oracle text, newlines and all. */
  readonly oracleText: string;
}

/**
 * Where oracle text comes from, keyed by the name a view shows a card under.
 *
 * A {@link PlayerView} names cards, never keys — `CardView.name` falls back to
 * the card key only when the index has never heard of it — so the key this is
 * asked about is whatever string the board line printed. Returning `undefined`
 * means "say nothing about it", which is how a caller drops basic lands from the
 * reference section without the renderer owning a list of English card names.
 */
export type OracleSource = (cardKey: string) => OracleEntry | undefined;

/**
 * What one game remembers between renders.
 *
 * Only the oracle text, and only whether it has been printed. Everything else in
 * a render is a function of the view and the request, which is what makes two
 * renders of the same state identical.
 */
export interface RenderContext {
  /**
   * The oracle text of a card, whenever it is asked for.
   *
   * For a pilot that wants to look a card up again — mage-bench's
   * `get_oracle_text` — rather than for the reference section, which must record
   * what it has shown.
   */
  oracle(cardKey: string): OracleEntry | undefined;
  /**
   * The oracle text of a card, but only the first time this game.
   *
   * One method rather than a lookup and a separate "have I shown this?", because
   * the two only make sense in that order: a card the source knows nothing about
   * must not be recorded as shown, or it would stay unprinted forever.
   */
  firstOracle(cardKey: string): OracleEntry | undefined;
}

/** A {@link RenderContext} for one game, reading oracle text from `oracle`. */
export function renderContext(oracle: OracleSource): RenderContext {
  const shown = new Set<string>();
  return {
    oracle,
    firstOracle(cardKey: string): OracleEntry | undefined {
      if (shown.has(cardKey)) return undefined;
      const entry = oracle(cardKey);
      if (entry !== undefined) shown.add(cardKey);
      return entry;
    },
  };
}

/** An {@link OracleSource} over the card definitions a game was loaded with. */
export function oracleFromCards(cards: Iterable<CardDef>): OracleSource {
  const byName = new Map<string, OracleEntry>();
  for (const card of cards) {
    const entry: OracleEntry = {
      name: card.name,
      manaCost: card.printed.manaCost ?? null,
      typeLine: card.printed.typeLine,
      power: card.printed.power ?? null,
      toughness: card.printed.toughness ?? null,
      oracleText: card.printed.oracleText,
    };
    // Keyed both ways: a view shows the name when the index knows the card and
    // the key when it does not, and the reference should survive either.
    byName.set(card.name, entry);
    byName.set(card.key, entry);
  }
  return (cardKey) => byName.get(cardKey);
}

/**
 * One decision, rendered for a pilot to read.
 *
 * `view` is the deciding player's own view, so hand redaction needs no argument:
 * their hand arrives as cards and everyone else's as a count, and the render
 * shows exactly what the engine was willing to show.
 */
export function renderDecision(
  view: PlayerView,
  request: DecisionRequest,
  ctx: RenderContext,
): string {
  const board = new Board(view);
  const sections = requestSections(request, board);
  const lines: string[] = [header(view, request)];

  lines.push(`  Board: ${boardLine(view)}`);
  if (view.stack.length > 0) {
    lines.push(`  Stack: [${view.stack.map((it) => permanent(it)).join(', ')}]`);
  }
  if (sections.combat !== undefined) lines.push(`  Combat: ${sections.combat}`);
  lines.push(`  ${manaLine(view, request)}`);
  lines.push(`  Message: ${sections.message}`);
  for (const extra of sections.extra ?? []) lines.push(`  ${extra}`);
  lines.push(choicesLine(sections.choices));
  lines.push(`  Respond: ${sections.respond}`);

  const reference = cardReference(board, ctx);
  const decision = `## Decision\n${lines.join('\n')}`;
  return reference === '' ? decision : `${reference}\n\n${decision}`;
}

/**
 * The board alone, with no question attached.
 *
 * What the blunder annotator shows of the position some turns before the
 * decision it is judging: the same `Board:` and `Stack:` lines a pilot reads,
 * under a header that names whose turn it was rather than who was asked.
 */
export function renderBoard(view: PlayerView): string {
  const active = view.players.find((it) => it.id === view.turn.active)?.name ?? 'nobody';
  const lines = [
    `Turn ${String(view.turn.number)} ${view.turn.step} - ${active}'s turn`,
    `  Board: ${boardLine(view)}`,
  ];
  if (view.stack.length > 0) {
    lines.push(`  Stack: [${view.stack.map((it) => permanent(it)).join(', ')}]`);
  }
  return lines.join('\n');
}

/**
 * One line saying what was asked, for a pilot's own memory of it.
 *
 * A pilot carries its last dozen decisions as context, and twelve whole boards
 * would be most of the prompt and almost none of the value — what it needs from
 * its own past is what it was asked and what it answered, and the board it is
 * looking at now is already in front of it. Built from the same two pieces the
 * full render's first and message lines are, so a summary cannot describe a
 * different question from the one that was asked.
 */
export function renderSummary(view: PlayerView, request: DecisionRequest): string {
  return `${header(view, request)} — ${requestSections(request, new Board(view)).message}`;
}

/**
 * The view, plus the index a render keeps asking it for.
 *
 * Combat requests name objects by id, and every one of them has to be turned
 * back into a name and a power/toughness. Walking the zones per reference is
 * quadratic in a board that is already the biggest thing in the prompt, so the
 * walk happens once and the answers come out of a map.
 */
class Board {
  /** The view this reads. */
  readonly view: PlayerView;
  readonly #byId: Map<number, CardView>;

  constructor(view: PlayerView) {
    this.view = view;
    this.#byId = new Map(everyCard(view).map((card) => [card.object.id, card]));
  }

  /** The card a reference points at, wherever in the view it currently is. */
  resolve(ref: ObjectRef): CardView | undefined {
    return this.#byId.get(ref.id);
  }

  /** What a referenced object looks like, with its power and toughness. */
  label(ref: ObjectRef): string {
    const card = this.resolve(ref);
    return card === undefined ? `#${String(ref.id)}` : permanent(card);
  }

  /** What a referenced object is called, with nothing else attached. */
  name(ref: ObjectRef): string {
    return this.resolve(ref)?.name ?? `#${String(ref.id)}`;
  }

  /** The name of the object an option id names, e.g. `Forest` for `activate:11:0:G`. */
  nameIn(id: string): string | undefined {
    return this.#cardIn(id)?.name;
  }

  /** `Savannah Lions 2/1 [id=42]`. */
  choice(ref: ObjectRef): string {
    return `${this.label(ref)} [id=${String(ref.id)}]`;
  }

  /**
   * The same, for a choice a request offered: `Savannah Lions 2/1 [id=card:42]`.
   *
   * The id comes from the request and is printed exactly as it must be typed
   * back; the power and toughness come from the board, because a request says
   * what a thing is called and not what it currently is. A card the board has
   * never heard of falls back to the name the request gave it.
   */
  offered(option: Choice): string {
    return `${this.shown(option)} [id=${option.id}]`;
  }

  /** The same without the id, for the combat picture rather than the choices. */
  shown(option: Choice): string {
    const card = this.#cardIn(option.id);
    return card === undefined ? option.text : permanent(card);
  }

  /** The card an option id names, if it is in the view. */
  #cardIn(id: string): CardView | undefined {
    return this.#byId.get(objectIn(id) ?? -1);
  }

  /** Every distinct card name in sight. */
  names(): Iterable<string> {
    const seen = new Set<string>();
    for (const card of this.#byId.values()) seen.add(card.name);
    return seen;
  }
}

/** Everything a render says that depends on which question is being asked. */
interface RequestSections {
  /** The one-line prompt, e.g. `Play spells and abilities`. */
  readonly message: string;
  /** What combat looks like; absent unless the question is about combat. */
  readonly combat?: string;
  /** Lines between the message and the choices, e.g. the defenders on offer. */
  readonly extra?: readonly string[];
  /** The choices, already formatted. */
  readonly choices: readonly string[];
  /** How to answer, in the flat form the answer is typed in. */
  readonly respond: string;
}

/**
 * The per-kind half of a render.
 *
 * Exhaustive over {@link DecisionRequest} on purpose: the engine only asks
 * `priority`, `mulligan` and `bottomCards` today, and the day it learns to ask
 * something else this switch is what refuses to compile until the renderer has
 * words for it.
 */
function requestSections(request: DecisionRequest, board: Board): RequestSections {
  const view = board.view;
  switch (request.kind) {
    case 'priority':
      return {
        message: sorcerySpeed(view, request.player)
          ? 'Play spells and abilities'
          : 'Play instants and activated abilities',
        choices: request.options.map(actionChoice),
        respond: 'choice=<id> to act, or choice=pass',
      };

    case 'declareAttackers':
      return {
        message: 'Declare attackers',
        combat: 'attackers not yet declared',
        extra: request.candidates.map(
          (it) =>
            `  ${board.offered(it.attacker)} may attack ${it.defenders.map(choice).join(', ')}`,
        ),
        choices: request.candidates.map((it) => board.offered(it.attacker)),
        respond: 'attackers=<creature>:<defender>,... or attackers= to attack with nobody',
      };

    case 'declareBlockers':
      return {
        message: 'Declare blockers',
        combat: `${request.attackers.map((it) => board.shown(it.attacker)).join(', ')} -> you`,
        // One line per attacker: which creatures may block it is a rule the
        // engine has already applied, and a pilot should never re-derive it.
        extra: request.attackers.map(
          (it) => `  ${board.offered(it.attacker)}${blockedBy(board, it)}`,
        ),
        choices: blockerChoices(board, request.attackers),
        respond: 'blocks=<blocker>:<attacker>,... or blocks= to block with nobody',
      };

    case 'assignCombatDamage':
      return {
        message: `Assign ${String(request.amount)} combat damage from ${request.attacker.text}`,
        combat: `${board.shown(request.attacker)} blocked by ${request.blockers
          .map((it) => `${board.shown(it.object)} (lethal ${String(it.lethal)})`)
          .join(', ')}`,
        choices: [
          ...request.blockers.map((it) => board.offered(it.object)),
          ...(request.trampleTo ? [`${choice(request.trampleTo)} (trample)`] : []),
        ],
        respond: `amounts=<id>:<n>,... — summing to ${String(request.amount)}`,
      };

    case 'chooseTargets':
      return {
        message: `Choose ${range(request.min, request.max)} target(s) for ${board.name(request.source)} (slot ${String(request.index)})`,
        choices: request.legal.map(choice),
        respond: `ids=<id>,... — ${range(request.min, request.max)} of them`,
      };

    case 'chooseMode':
      return {
        message: `Choose ${range(request.min, request.max)} mode(s) for ${board.name(request.source)}`,
        choices: request.options.map(choice),
        respond: `ids=<id>,... — ${range(request.min, request.max)} of them, in the order they apply`,
      };

    case 'chooseX':
      return {
        message: `Choose X for ${board.name(request.source)}`,
        choices: [],
        respond: `value=<n> — between ${String(request.min)} and ${String(request.max)}`,
      };

    case 'payAdditional':
      return {
        message: `Pay an additional cost for ${board.name(request.source)}?`,
        choices: request.options.map(choice),
        respond: 'ids=<id>,... or ids= to pay none of them',
      };

    case 'payMana':
      return {
        // `remaining` is already the cost less what is floating, and every plan
        // is a whole payment the engine checked: the arithmetic is done, and
        // the choice left is which permanents to tap.
        message: `Pay ${request.remaining === '' ? 'nothing more' : request.remaining} for ${board.name(request.source)}`,
        choices: request.plans.map(
          (plan, index) => `${payment(board, request.options, plan)} [plan=${String(index)}]`,
        ),
        respond: `plan=<n> — the number of the plan to pay with`,
      };

    case 'chooseCards':
      return {
        message: `Choose ${range(request.min, request.max)} card(s) to ${request.purpose}`,
        choices: request.choices.map(choice),
        respond: `ids=<id>,... — ${range(request.min, request.max)} of them`,
      };

    case 'arrangeCards':
      return {
        message: `Arrange ${String(request.cards.length)} card(s) (${request.purpose})`,
        choices: request.cards.map(choice),
        respond: 'top=<id>,... and rest=<id>,... — every card in exactly one list, topmost first',
      };

    case 'yesNo':
      return {
        message: request.question,
        choices: [],
        respond: 'yes=true or yes=false',
      };

    case 'orderTriggers':
      return {
        message: `Order ${String(request.triggers.length)} triggered abilities`,
        choices: request.triggers.map(choice),
        respond: 'ids=<id>,... — every trigger, the one that resolves first last',
      };

    case 'mulligan':
      // Facts only, and `downTo` is now one of them: the London rule draws a
      // fresh seven and taxes the keep, so what a mulligan costs is a number the
      // engine states rather than one this file derives from `taken` and a
      // hard-coded seven. Absent means there is no mulligan left to take.
      return {
        message:
          request.downTo == null
            ? `Keep this hand of ${String(request.hand.length)}? (${String(request.taken)} taken, no mulligan left)`
            : `Keep this hand of ${String(request.hand.length)}, or mulligan down to ${String(request.downTo)}? (${String(request.taken)} taken)`,
        choices: request.options.map(choice),
        respond: 'choice=keep or choice=mulligan',
      };

    case 'bottomCards':
      return {
        message: `Put ${String(request.count)} card(s) on the bottom of your library`,
        choices: request.choices.map(choice),
        respond: `ids=<id>,... — exactly ${String(request.count)} of them`,
      };
  }
}

/** `Turn 3 precombatMain - North (seat 0)`. */
function header(view: PlayerView, request: DecisionRequest): string {
  const name =
    view.players.find((it) => it.id === request.player)?.name ?? `seat ${request.player}`;
  return `Turn ${String(view.turn.number)} ${view.turn.step} - ${name} (seat ${String(request.player)})`;
}

/** Every player on one line, separated by ` | `. */
function boardLine(view: PlayerView): string {
  return view.players.map((player) => playerLine(player, view)).join(' | ');
}

/** `North: 20hp hand=[Forest, Forest] lib=53 top=Forest bf=[Forest (tapped)]`. */
function playerLine(player: PlayerSummary, view: PlayerView): string {
  const hand =
    player.hand.kind === 'cards'
      ? `hand=[${player.hand.cards.map((card) => card.name).join(', ')}]`
      : `hand=${String(player.hand.count)}`;
  const parts = [`${player.name}: ${String(player.life)}hp`, hand, `lib=${String(player.library)}`];
  // Only in the viewer's own summary, and only while a static lets them see it.
  if (player.libraryTop != null) parts.push(`top=${player.libraryTop.name}`);
  if (player.poison > 0) parts.push(`poison=${String(player.poison)}`);
  if (player.hasLost) parts.push('(lost)');

  const zone = (
    label: string,
    cards: readonly CardView[],
    show: (card: CardView) => string,
  ): void => {
    if (cards.length > 0) parts.push(`${label}=[${cards.map(show).join(', ')}]`);
  };
  zone('bf', controlledBy(view.battlefield, player.id), permanent);
  zone('gy', player.graveyard, (card) => card.name);
  zone('exile', controlledBy(view.exile, player.id), (card) => card.name);
  return parts.join(' ');
}

/** `Savannah Lions 2/1 (tapped, sick, dmg=1, token)`. */
function permanent(card: CardView): string {
  const name =
    card.power == null ? card.name : `${card.name} ${card.power}/${card.toughness ?? '?'}`;
  const extras: string[] = [];
  if (card.tapped) extras.push('tapped');
  if (card.summoningSick) extras.push('sick');
  if (card.damage > 0) extras.push(`dmg=${String(card.damage)}`);
  if (card.token) extras.push('token');
  // Counters and the power/toughness a card *currently* has are the layer
  // system's answer; `CardView` grows them in M2 and they belong in `extras`.
  return extras.length === 0 ? name : `${name} (${extras.join(', ')})`;
}

/**
 * One plan, as the permanents it taps: `Forest {G} + Llanowar Elves {G}`, or
 * `nothing` when the pool pays it all.
 *
 * The mana each makes is the text the request gave its option; the name is the
 * board's, found by the object the option id names.
 */
function payment(board: Board, options: readonly Choice[], plan: readonly string[]): string {
  if (plan.length === 0) return 'nothing';
  return plan
    .map((id) => {
      const text = options.find((it) => it.id === id)?.text ?? id;
      const name = board.nameIn(id);
      return name === undefined ? text : `${name} ${text}`;
    })
    .join(' + ');
}

/** `Untapped lands: 2, Floating: {G}, Land drops remaining: 1`. */
function manaLine(view: PlayerView, request: DecisionRequest): string {
  // Card types as the engine states them, never read back out of a type line.
  const untapped = controlledBy(view.battlefield, request.player).filter(
    (card) => !card.tapped && card.types.includes('land'),
  ).length;
  const parts = [`Untapped lands: ${String(untapped)}`];
  // Mana in the pool is the engine's to state and is on the view for every
  // prompt, because it can be spent at any priority, not only on a `payMana`.
  const pool = view.players.find((it) => it.id === request.player)?.pool ?? '';
  if (pool !== '') parts.push(`Floating: ${pool}`);
  // Only where a land could actually be played: a land drop is a sorcery-speed
  // action, so saying anything about it during a mulligan or in combat is noise
  // in a prompt that is paid for by the token. How many are left is read off the
  // view rather than worked out from `landsPlayed` and a hard-coded one — the
  // rule is a dial, and an effect can grant an extra drop.
  if (sorcerySpeed(view, request.player)) {
    parts.push(`Land drops remaining: ${String(view.turn.landDropsRemaining)}`);
  }
  return parts.join(', ');
}

/** `  Choices (2): Play Forest [id=land:17, land], Pass [id=pass, pass]`. */
function choicesLine(choices: readonly string[]): string {
  const header = `  Choices (${String(choices.length)}):`;
  return choices.length === 0 ? header : `${header} ${choices.join(', ')}`;
}

/** `Play Forest [id=land:17, land, {G}]`. */
function actionChoice(option: ActionOption): string {
  const parts = [`id=${option.id}`, option.kind];
  if (option.cost != null && option.cost !== '') parts.push(option.cost);
  return `${option.text} [${parts.join(', ')}]`;
}

/** `Keep this hand [id=keep]`. */
function choice(option: Choice): string {
  return `${option.text} [id=${option.id}]`;
}

/** What may block one attacker, or why nothing may. */
function blockedBy(board: Board, option: BlockerOption): string {
  if (option.blockers.length < option.minBlockers) return ' cannot be blocked';
  const crew = option.minBlockers > 1 ? ` (needs ${String(option.minBlockers)} at once)` : '';
  return `${crew} may be blocked by ${option.blockers.map((it) => board.offered(it)).join(', ')}`;
}

/** Every creature that may block anything, each listed once. */
function blockerChoices(board: Board, attackers: readonly BlockerOption[]): string[] {
  const seen = new Map<string, Choice>();
  for (const option of attackers) {
    for (const blocker of option.blockers) seen.set(blocker.id, blocker);
  }
  return [...seen.values()].map((it) => board.offered(it));
}

/** The object a `card:42` option id names, or `undefined` if it names none. */
function objectIn(id: string): number | undefined {
  const digits = id.split(':')[1];
  if (digits === undefined) return undefined;
  const object = Number(digits);
  return Number.isInteger(object) ? object : undefined;
}

/** The `Card Reference` section, or `''` when every card in sight is old news. */
function cardReference(board: Board, ctx: RenderContext): string {
  const entries: OracleEntry[] = [];
  for (const name of board.names()) {
    const entry = ctx.firstOracle(name);
    if (entry !== undefined) entries.push(entry);
  }
  if (entries.length === 0) return '';
  // Sorted, so the order a card first appears in cannot make two otherwise
  // identical prompts differ. Only the new ones are sorted: after the opening
  // turns this list is almost always empty.
  entries.sort((left, right) => left.name.localeCompare(right.name));
  return `## Card Reference\n${entries.map(referenceEntry).join('\n')}`;
}

/** `- Savannah Lions {W} -- Creature — Cat 2/1`. */
function referenceEntry(entry: OracleEntry): string {
  let line = `- ${entry.name}`;
  if (entry.manaCost != null && entry.manaCost !== '') line += ` ${entry.manaCost}`;
  line += ` -- ${entry.typeLine}`;
  if (entry.power != null) line += ` ${entry.power}/${entry.toughness ?? '?'}`;
  // Oracle text is condensed onto one line: the format is one fact per line, and
  // a card's own line breaks would make the reference section ambiguous.
  if (entry.oracleText !== '') line += `: ${entry.oracleText.replaceAll('\n', ' / ')}`;
  return line;
}

/** Every card anywhere in the view, in a stable order. */
export function everyCard(view: PlayerView): CardView[] {
  const cards = [...view.battlefield, ...view.stack, ...view.exile];
  for (const player of view.players) {
    if (player.hand.kind === 'cards') cards.push(...player.hand.cards);
    cards.push(...player.graveyard);
  }
  return cards;
}

/** The cards in a zone that one player controls. */
function controlledBy(cards: readonly CardView[], player: number): CardView[] {
  return cards.filter((card) => card.controller === player);
}

/** Whether this player could take a sorcery-speed action right now. */
function sorcerySpeed(view: PlayerView, player: number): boolean {
  return view.turn.active === player && view.stack.length === 0 && MAIN_STEPS.has(view.turn.step);
}

/** `2` when a range is a single number, `1-3` when it is not. */
function range(min: number, max: number): string {
  return min === max ? String(min) : `${String(min)}-${String(max)}`;
}
