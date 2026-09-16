/**
 * `@mtg-lab/pilots` — the toolkit a pilot is built out of.
 *
 * Three pieces, each useful on its own:
 *
 * - {@link renderDecision} turns a view and a question into the flat, id-carrying
 *   text an LLM reads, in mage-bench's format.
 * - {@link PlayerAgent} is the one-method interface every pilot implements, with
 *   a scripted and a random one here and the LLM one in MTG-25.
 * - {@link withAutopilot} answers the hundreds of questions per game that have
 *   one legal answer, and logs every decision either way.
 *
 * ```ts
 * const ctx = renderContext(oracleFromCards(cards));
 * const pilot = withAutopilot(new RandomAgent(1), { yieldUntil: 'endStep' });
 * const decision = await pilot.decide(request, view, { gameId, index: 0, render: ctx });
 * ```
 */
export {
  RandomAgent,
  ScriptedAgent,
  defaultDamage,
  seededRandom,
  type AgentContext,
  type PlayerAgent,
} from './agent.js';
export {
  AutopilotLoopError,
  autoAnswer,
  withAutopilot,
  type AutoReason,
  type AutopilotAgent,
  type AutopilotOptions,
  type LoggedDecision,
} from './autopilot.js';
export {
  oracleFromCards,
  renderContext,
  renderDecision,
  type OracleEntry,
  type OracleSource,
  type RenderContext,
} from './render.js';
export { COMBAT_STEPS, MAIN_STEPS, STEP_ORDER, stepPrecedes } from './steps.js';
