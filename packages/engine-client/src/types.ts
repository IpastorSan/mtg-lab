/**
 * The protocol, as TypeScript sees it.
 *
 * The payload types — `CardDef`, `PlayerView`, `DecisionRequest`, `Decision` —
 * are **generated** from the schema the engine exports and live in
 * `generated/`. What is hand-written here is only the envelope around them: the
 * params and results of each method, and the error a failure arrives as. If you
 * find yourself hand-writing a payload type, the schema is missing it.
 */
import type { CardDef, Supertype } from './generated/card-def.js';
import type { Decision } from './generated/decision.js';
import type {
  AttackerOption,
  BlockerOption,
  DamageOption,
  DecisionRequest,
} from './generated/decision-request.js';
import type {
  ActionOption,
  CardType,
  CardView,
  Choice,
  GameResult,
  ObjectRef,
  PlayerId,
  PlayerSummary,
  PlayerView,
  Step,
} from './generated/player-view.js';

/**
 * Every code the bridge answers with, as `data.code` in a JSON-RPC error.
 *
 * The first four are the ones a pilot is expected to meet and act on: an id that
 * was not on offer, a game that is gone, a card file that will not load, a card
 * the engine cannot play. The rest mean the caller and the bridge disagree about
 * the protocol itself.
 */
export const BRIDGE_ERROR_CODES = [
  'illegal_decision',
  'unknown_game',
  'invalid_card',
  'unsupported_card',
  'parse_error',
  'invalid_request',
  'method_not_found',
  'invalid_params',
  'internal_error',
] as const;

/** One of {@link BRIDGE_ERROR_CODES}. */
export type BridgeErrorCode = (typeof BRIDGE_ERROR_CODES)[number];

/**
 * A refusal from the engine, thrown by every client method.
 *
 * Errors are data: `code` is what a pilot branches on, `message` is what it
 * reads. Catching one is normal — an LLM answering with an id that does not
 * exist is `illegal_decision`, and the game on the other side is untouched and
 * still waiting for a better answer.
 */
export class BridgeError extends Error {
  /**
   * What kind of refusal this is: a {@link BridgeErrorCode}, in practice.
   *
   * Typed as a plain string so that a bridge newer than this client — one that
   * has learned a code the list above has not — arrives as data rather than as a
   * lie about an exhaustive union. Use {@link BridgeError.is} to compare.
   */
  readonly code: string;

  /** The JSON-RPC number the code came with. */
  readonly rpcCode: number;

  /** The method that was called. */
  readonly method: string;

  constructor(method: string, code: string, rpcCode: number, message: string) {
    // The bridge's own sentence, verbatim: it is written to be read, and the
    // method it came from is a field right here rather than a prefix.
    super(message);
    this.name = 'BridgeError';
    this.method = method;
    this.code = code;
    this.rpcCode = rpcCode;
  }

  /** Whether this is the code you were thinking of. */
  is(code: BridgeErrorCode): boolean {
    return this.code === code;
  }
}

/**
 * One thing that happened, from `advance`.
 *
 * Deliberately open: events are the one part of the protocol the engine does not
 * yet export a schema for, so a pilot reads `kind` and whatever fields it knows
 * that kind carries. It tightens into a generated union the moment
 * `mtg-engine schema` grows a fifth entry.
 */
export interface GameEvent {
  /** Which kind of event, e.g. `"cardDrawn"`, `"turnBegan"`. */
  readonly kind: string;
  /** Everything else the kind carries. */
  readonly [field: string]: unknown;
}

/** One player's deck, as `new_game` takes it. */
export interface DeckSpec {
  /** A label for renderers and logs. */
  readonly name: string;
  /** One card key per physical card; it gets shuffled. */
  readonly cards: readonly string[];
}

/** The dials a game runs with; every one of them optional. */
export interface GameRules {
  /** Life each player starts with. */
  readonly startingLife?: number;
  /** Cards in an opening hand. */
  readonly startingHandSize?: number;
  /** Maximum hand size at cleanup. */
  readonly maxHandSize?: number;
  /** Lands the active player may play per turn. */
  readonly landDropsPerTurn?: number;
  /** Turn after which the game is a draw; absent for no limit. */
  readonly turnLimit?: number | null;
}

/** What `new_game` needs. */
export interface NewGameParams {
  /** One deck per seat. */
  readonly decks: readonly DeckSpec[];
  /** The seed every shuffle and coin flip follows from. */
  readonly seed: string;
  /** Who takes the first turn; a coin flip when absent. */
  readonly startingPlayer?: PlayerId;
  /** The dials; the engine's defaults when absent. */
  readonly rules?: GameRules;
}

/** What `load_cards` reads. */
export interface LoadCardsParams {
  /** Card files to read. */
  readonly paths?: readonly string[];
  /** A directory whose `*.json` files are all card files. */
  readonly dir?: string;
}

/** What `load_cards` loaded. */
export interface LoadCardsResult {
  /** How many definitions are now in the index. */
  readonly loaded: number;
  /** Their keys, in the order the files were read. */
  readonly keys: readonly string[];
}

/** What `cards_hash` says about the loaded card set. */
export interface CardsHashResult {
  /**
   * The fingerprint a replay of a game played against these cards must carry.
   *
   * Sixteen hex digits, the same shape as a final state hash, because both come
   * from the engine's one hash function — a card set and a game position are
   * hashed the same way so they can be compared like with like.
   */
  readonly cardsHash: string;
  /** How many definitions that is a fingerprint of. */
  readonly loaded: number;
}

/** One reason a card was rejected. */
export interface Violation {
  /** Where in the card, e.g. `abilities[1].effects[0].target`. */
  readonly path: string;
  /** What is wrong with it. */
  readonly message: string;
}

/** What `validate_card` thinks of a card. */
export interface ValidateCardResult {
  /** Whether it would load. */
  readonly valid: boolean;
  /** Every reason it would not, not just the first. */
  readonly violations: readonly Violation[];
}

/** What one `advance` did. */
export interface StepResult {
  /** What the game is waiting for, or `null` when it is waiting for nothing. */
  readonly pending: DecisionRequest | null;
  /** Everything that happened during this step, in order. */
  readonly events: readonly GameEvent[];
  /** How the game ended, once it has. */
  readonly gameOver: GameResult | null;
}

/** What `legality` thinks of a decision. */
export interface LegalityResult {
  /** Whether the engine would accept it. */
  readonly legal: boolean;
  /** Which refusal it would be, when it would not; a {@link BridgeErrorCode}. */
  readonly code?: string;
  /** Why, in a sentence. */
  readonly reason?: string;
}

/** The four schemas `mtg-engine schema` prints. */
export interface SchemaBundle {
  /** The bundle's own identity, versioned with the DSL. */
  readonly $id: string;
  /** The DSL version these schemas describe. */
  readonly schemaVersion: number;
  /** The JSON Schema of a compiled card. */
  readonly cardDef: object;
  /** The JSON Schema of what a player may see. */
  readonly playerView: object;
  /** The JSON Schema of every question the engine asks. */
  readonly decisionRequest: object;
  /** The JSON Schema of every answer it accepts. */
  readonly decision: object;
}

export type {
  ActionOption,
  AttackerOption,
  BlockerOption,
  CardDef,
  CardType,
  CardView,
  Choice,
  DamageOption,
  Decision,
  DecisionRequest,
  GameResult,
  ObjectRef,
  PlayerId,
  PlayerSummary,
  PlayerView,
  Step,
  Supertype,
};
