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
export { SeatNames, renderActions } from './analysis/action-log.js';
export {
  ANNOTATOR_REVISION,
  SEVERITIES,
  VERDICT_JSON_SCHEMA,
  VerdictError,
  annotateDecision,
  annotatorPrompt,
  blunderIndex,
  describeDecision,
  parseVerdict,
  renderAnnotation,
  type AnnotateOptions,
  type AnnotationInput,
  type AnnotationResult,
  type AnnotatorPrompt,
  type Blunder,
  type DecisionAnnotation,
  type PilotBlunderIndex,
  type Severity,
  type SeverityCounts,
  type Verdict,
} from './analysis/blunder.js';
export {
  RandomAgent,
  ScriptedAgent,
  autoPass,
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
  CLEF_QUESTIONS_VERSION,
  CLEF_TIMEOUT_MS,
  ClefAgent,
  picker,
  planFor,
  type ClefAgentOptions,
  type ClefPlan,
  type Picker,
} from './clef-agent.js';
export { IllegalAnswerError, REASONING_LIMIT, choiceSchema, type ChoiceSchema } from './choice.js';
export {
  gameJsonlSink,
  jsonlSink,
  memorySink,
  type DecisionSink,
  type MemorySink,
  type PilotDecisionEntry,
  type PilotRecovery,
  type PilotResponse,
} from './decision-log.js';
export {
  DECISION_TIMEOUT_MS,
  DEFAULT_MAX_HISTORY,
  LlmAgent,
  MAX_CONSECUTIVE_TIMEOUTS,
  MAX_TURNS_WITHOUT_PROGRESS,
  PilotApiError,
  type LlmAgentOptions,
  type PilotClient,
  type PilotConcession,
  type PilotReply,
  type PilotSpend,
} from './llm-agent.js';
export {
  CACHE_MINIMUM_TOKENS,
  DEFAULT_PILOT_MODEL,
  MODEL_PRICES,
  NO_USAGE,
  addUsage,
  costUsd,
  isOpenRouterModel,
  usageOf,
  type ClaudeModel,
  type ModelPrice,
  type OpenRouterModel,
  type PilotModel,
  type TokenUsage,
} from './pricing.js';
export {
  OPENROUTER_URL,
  OpenRouterClient,
  OpenRouterError,
  openRouterFromEnv,
  openRouterPilotClient,
  type ChatClient,
  type ChatMessage,
  type ChatReply,
  type ChatRequest,
  type OpenRouterOptions,
  type OpenRouterPilotOptions,
  type ReasoningEffort,
} from './openrouter.js';
export { PROMPT_MINIMUM_CHARS, PROMPT_REVISION, pilotPrompt, type PilotPrompt } from './prompt.js';
export {
  oracleFromCards,
  everyCard,
  renderBoard,
  renderContext,
  renderDecision,
  renderSummary,
  type OracleEntry,
  type OracleSource,
  type RenderContext,
} from './render.js';
export { COMBAT_STEPS, MAIN_STEPS, STEP_ORDER, stepPrecedes } from './steps.js';
