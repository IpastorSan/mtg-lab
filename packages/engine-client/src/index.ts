/**
 * `@mtg-lab/engine-client` — everything TypeScript knows about the engine.
 *
 * The rules live in Rust and are reached over one seam: a JSON-RPC 2.0 bridge,
 * one message per line, LF-only framing. Start one with {@link EngineClient} and
 * play; the payload types are generated from the schema the engine exports, so
 * they cannot drift from what is on the wire.
 *
 * ```ts
 * const engine = EngineClient.start();
 * await engine.loadCards({ dir: 'data/cards/compiled' });
 * const game = await engine.newGame({ decks, seed: 'benchmark-1' });
 * let step = await engine.advance(game);
 * while (step.pending !== null) {
 *   const view = await engine.view(game, step.pending.player);
 *   step = await engine.advance(game, await pilot.decide(step.pending, view));
 * }
 * await engine.stop();
 * ```
 */
export { ENGINE_BINARY_ENV, buildEngineBinary, repoRoot, resolveEngineBinary } from './binary.js';
export {
  SCHEMA_NAMES,
  cardDefViolations,
  compileSchema,
  decisionRequestViolations,
  decisionViolations,
  gameEventViolations,
  isCardDef,
  playerViewViolations,
  schemaBundle,
} from './cards.js';
export { EngineClient, type EngineClientOptions } from './client.js';
export { RECORD_SEPARATOR, RecordSplitter, encodeRecord } from './framing.js';
export {
  BRIDGE_ERROR_CODES,
  BridgeError,
  type ActionOption,
  type AttackerOption,
  type BlockerOption,
  type BridgeErrorCode,
  type CardDef,
  type CardType,
  type CardView,
  type CardsHashResult,
  type Choice,
  type DamageOption,
  type Decision,
  type DecisionRequest,
  type DeckSpec,
  type GameEvent,
  type GameResult,
  type GameRules,
  type LegalityResult,
  type LoadCardsParams,
  type LoadCardsResult,
  type NewGameParams,
  type ObjectRef,
  type PlayerId,
  type PlayerSummary,
  type PlayerView,
  type SchemaBundle,
  type Step,
  type StepResult,
  type Supertype,
  type ValidateCardResult,
  type Violation,
} from './types.js';
