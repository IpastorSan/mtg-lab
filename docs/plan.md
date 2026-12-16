# mtg-lab — Deck builder, Rust rules engine and agent benchmark for MTG Arena Standard

## Context

`mtga-linux-exporter` (`~/Work/moveseventyeight/mtga-linux-exporter`) already extracts the owned
collection from a running MTGA client and enriches it (`enriched.json`: 2,544 owned printings, full
card model, Scryfall images and legality). Its README/AGENTS.md reserve a "downstream processing
module" that consumes that output. This plan is that module, grown into a full project:

1. **Deck builder**: a chat agent (pi) with RAG over the Standard card pool that turns a strategy
   conversation into a legal 60-card deck; TUI first (pi itself), later a Next.js + shadcn UI.
2. **Deck testing**: our own rules engine plus LLM pilots, running many games of a built deck
   against the fixed MTG Arena starter decks (benchmark) or against another built deck.

Decisions taken with the user on 2026-09-15/16:

| Question | Decision |
|---|---|
| Rules engine | **Build our own, in Rust** (learning goal). XMage/Forge rejected as engine; reference material only, no code copied. |
| Agents / LLM code | **TypeScript**: pi extension for the deck builder, LLM pilots, card compiler, Next.js UI. Pilots talk to the engine over a **JSON-RPC stdio bridge**. |
| Repo layout | **One monorepo** `~/Work/moveseventyeight/mtg-lab`: a Cargo workspace (`engine/`) next to pnpm packages. Exporter stays its own repo. |
| Pilots | **API models first** (Haiku 4.5 / Sonnet 5), collect logs + blunder annotations, LoRA a local 7B later (RTX 2070 Super, 8 GB). |
| Format | Standard constructed 1v1 (Bo1), **no Universes Beyond** (exclude FIN, SPM, TLA, TMT, TRK). 17 Standard sets today, next rotation Feb 2027. |

Facts that shape the design (measured from MTGA's own DB, non-UB Standard sets): ~2,550 cards,
~2,990 distinct ability texts, **2,711 used by exactly one card**, 87 reused by 5+ cards. The engine
therefore cannot be hand-scripted card by card; cards are *compiled* from oracle text into a finite
effect DSL by Claude, checked in as JSON, and validated by generated tests. The pool grows **on
demand** (cards that appear in a deck being played), starting with the 15 Arena starter decks
(~180 distinct non-land cards).

Parallelism, stated plainly: one game is sequential by the rules. Parallelism is across games
(rayon in Rust, one bridge process per worker) and inside LLM I/O (async in TS). Engine speed
matters for fuzzing, heuristic pilots and future self-play, not for LLM-piloted benchmarks where a
1–3 s API call per decision dominates.

Reference material (read-only, for implementing agents):
- Forge card-scripting wiki: `gh repo clone Card-Forge/forge.wiki -- --depth 1` → `Card-scripting-API/*.md`.
- mage-bench (MIT): `gh repo clone GregorStocks/mage-bench -- --depth 1` → `doc/architecture.md`,
  `puppeteer/prompts/default.md`, `src/magebench/game/decision_renderer.py`, `src/magebench/pilot/`,
  `src/magebench/analysis/blunder/blunder_prompts.py`, `data/decks/standard/*.json`, `doc/export-schema.md`,
  blog `website/src/content/blog/2026-03-04-mcp-tool-design-is-not-api-design.md`.
- MTGA card DB: `/run/media/ignacio/Adeptus/SteamLibrary/steamapps/common/MTGA/MTGA_Data/Downloads/Raw/Raw_CardDatabase_*.mtga`
  (`Cards`, `Abilities`, `Enums`, `Localizations_enUS`; join logic in `mtga-linux-exporter/card_db.py`).
- Scryfall per-card cache (owned cards): `~/.cache/mtg-explorer/scryfall/<grp_id>.json`.
- Starter decklists: https://draftsim.com/mtg-arena-starter-decks/ (15 lists, 60 cards each).
- Claude API skill (`/claude-api`): TS docs `typescript/claude-api/{README,tool-use,streaming}.md`
  (structured outputs via `client.messages.parse` + `output_config.format`; caching). Compiler on
  `claude-opus-5`; pilots on `claude-haiku-4-5` / `claude-sonnet-5` by the user's choice.
- pi extension/SDK docs: `~/.local/share/mise/installs/pi/latest/pi/docs/{extensions,sdk,rpc}.md`,
  examples in `.../pi/examples/extensions/`.

---

## Monorepo layout

```
mtg-lab/
  CLAUDE.md  AGENTS.md  mise.toml (node 26, pnpm 12, rust stable)  pnpm-workspace.yaml  Cargo.toml (workspace)
  engine/                       Rust workspace — the game
    crates/carddsl/             serde types of the card DSL + schemars JSON Schema export + strict validation
    crates/engine/              pure rules engine: state, advance, events, layers, combat, interpreter, testing (scenario runner)
    crates/arena/               native match runner: random/greedy pilots, rayon, fuzz, replay, result JSON
    crates/bridge/              `mtg-engine` binary: JSON-RPC 2.0 over stdio (JSONL) + CLI subcommands
  packages/                     TypeScript — data, LLMs, agents, UI
    engine-client/              typed client for the bridge; DSL/view types generated from the exported JSON Schema
    cards/                      card data pipeline → data/cards.sqlite; the oracle→DSL compiler (Claude); card test generation
    pilots/                     PlayerAgent (TS side): LlmAgent, autopilot wrapper, board renderer, blunder annotator
    arena/                      benchmark orchestrator: spawns bridge workers, drives games with TS pilots, writes results
    deckbuilder/                RAG retrieval + deck model + pi extension + Arena export
  apps/web/                     Next.js + shadcn: chat deck builder (pi SDK), deck view, match dashboard/replay viewer
  data/
    cards/compiled/*.json  cards/tests/*.json  cards/support.json  cards/gaps/*.json  tokens/*.json   (committed)
    decks/starters/*.json  decks/built/*.json
    cards.sqlite, embeddings                                                                              (generated, gitignored)
```

Contract between the halves: (1) card DSL JSON files under `data/cards/compiled/`, whose schema is
exported by Rust (`mtg-engine schema`) and consumed by TS for structured outputs and generated
types; (2) the bridge protocol (below); (3) replay/result JSON written by `arena` (both sides).
Rust never calls an LLM. TS never implements rules.

Conventions: mise-pinned toolchain (run node/pnpm/cargo through `mise exec --` as in
`sente/CLAUDE.md`), strict TS + root eslint/prettier, `cargo fmt` + `clippy -D warnings`, vitest and
`cargo test`, root scripts `pnpm run typecheck|lint|test|build` plus `cargo test --workspace`.
Because learning Rust is a goal, engine crates carry module-level docs explaining the idioms chosen
(ownership of `GameState`, enums for the DSL, error types), and PRs are kept readable for a learner.
Tracker project `mtg-lab`, key `MTG`.

---

## Bridge protocol (`engine/crates/bridge`, consumed by `packages/engine-client`)

JSON-RPC 2.0 over stdin/stdout, one message per line, LF-only framing (split on `\n` only; the pi
RPC doc explains why generic line readers break). One process hosts many games keyed by `game_id`.

Methods: `schema()` → JSON Schema of CardDef/View/DecisionRequest; `load_cards(paths|dir)`;
`cards_hash()` → the fingerprint of the loaded set and how many definitions that is;
`validate_card(def)`; `new_game({decks, seed, starting_player?})` → `game_id`;
`advance(game_id, decision?)` → `{pending, events, game_over?}`; `view(game_id, player)` → redacted
`PlayerView`; `state(game_id)` (full, for the UI/replay); `legality(game_id, decision)`;
`run_scenario(scenario)` → assertions result; `replay({cards_hash, seed, decks, decisions})` →
final state hash; `close(game_id)`. Errors: `illegal_decision`, `unknown_game`, `invalid_card`,
`unsupported_card`, each with a message the pilot can read (mage-bench lesson: errors are data).

`cards_hash` exists for one caller: the TS arena writes a game file that is *also* a replay request,
and a replay request carries the hash of the cards its decisions were recorded against. That hash is
over `carddsl::to_canonical_json` of every definition, which only the engine writes — a client that
computed its own would be guessing — so the orchestrator asks for it and writes it down. The wrong
hash is refused by `replay` rather than silently replaying into a different game.

CLI (no bridge): `mtg-engine run-match --deck-a --deck-b --pilot random|greedy --games N --seed`
(rayon), `fuzz --seeds N`, `replay file.json`, `test-cards data/cards/tests`, `schema > schema.json`,
`serve` (the bridge).

---

## Package: cards (data pipeline + compiler, TS)

Pool: port `card_db.py` to TS (`node:sqlite` read-only). Scryfall search
`f:standard game:arena -is:ub` (175/page, 100 ms delay, cache `~/.cache/mtg-lab/scryfall/`), joined
by `arena_id`, fallback by name; keep `oracle_id`, `legalities`, `keywords`, `layout`,
`card_faces`, `produced_mana`, `image_uris`. Owned counts from `enriched.json`. Tables `cards`
(one per oracle card), `printings`, `abilities` (MTGA text + Category/SubCategory/Tags),
`owned`, `card_tags`, `cards_fts` (FTS5), `cards_vec` (sqlite-vec via
`DatabaseSync({allowExtension:true}).loadExtension`, verified working on this Node). Embeddings
local via `@huggingface/transformers` (`Xenova/bge-small-en-v1.5`): raw oracle text and an
LLM-written function summary. CLI `cards build|import-collection|stats|search`.

Compiler (`cards compile --deck|--card|--all-missing`): per card, deterministic input bundle
(Scryfall text/types/keywords/mana/P-T/layout + MTGA per-line classification + DSL schema +
`VOCABULARY.md` generated from the schema descriptions + up to 5 few-shot neighbours sharing an
MTGA ability id or normalised text) → `sourceHash`. **Fast path, no LLM** when every line is a
known keyword, a `{T}: Add {X}` mana ability, or an exact already-compiled text (≈40% of starter
cards). Otherwise `client.messages.parse` on `claude-opus-5`, adaptive thinking, effort `high`,
structured output built from the Rust-exported schema (wire shape `{type:"json_schema", schema}`;
confirm against the SDK types, `zodOutputFormat` is the documented zod path), stable cached system
prompt, streaming. Validation = `validate_card` on the bridge (serde `deny_unknown_fields`, target
indices, bound variables, `text` ⊂ oracle) → re-ask with the messages, max 2. Cache key
hash(sourceHash, schemaVersion, promptVersion, model).

Tests per card in `data/cards/tests/`, one scenario per file with the source in the file *name*
(`<slug>--<id8>.baseline|llm|human[-n].test.json`) because `carddsl::Scenario` denies unknown fields:
**baseline** (generated, no LLM: castable for the printed cost, resolves, lands with printed P/T and
keywords, every `TargetSpec` has a legal target on the canonical board, activated abilities pay and
resolve — a fizzle scenario is *not* generated, since for a spell whose whole effect is on the target
that left, fizzling and resolving leave the same state, so such a test would assert nothing),
**behaviour** (`claude-sonnet-5`, 2–4 scenarios asserting the text, checked by the engine rather than
by a hand-mirrored schema), **human** regressions (never overwritten). Review loop: fail → recompile
with `{previousOutput, failingTests, engineErrors}` (max 3; every repair is `claude-opus-5` at effort
`xhigh`) → `needs-review` in `support.json` + a report in `data/cards/review/`. Failures classified as
card-compile-wrong / engine-bug (the fixture canary failed in the same session; no card marked, retry
skipped) / vocabulary-gap (the card already records an `unsupported` line) / test-wrong (the
generator's own board or target, never a reason to recompile).
`cards test` runs the same loop over already-compiled cards, `cards coverage --deck|--standard`,
`cards gaps` (dedupes `Unsupported.proposal` into `data/cards/gaps/`), `cards eval` (hand-verified
cards, exact-match and test-pass rate per prompt version).

The package's subpaths are its contract with the other TypeScript: `.` for the pool, `./options` for
the browser-safe half, `./support` (`data/cards/support.json` as `SupportIndex`) and `./decks` (a
decklist read back into entries) for the deck builder and the arena, and `./starters` for the
Standard-legal starter list. A consumer importing a subpath is the reason each of these has one
implementation: the arena resolves a decklist with the parser `cards compile --deck` uses, and asks
the same file who is playable.

## Package: deckbuilder (RAG + pi extension, TS)

RAG, in order added: structured filters (colors, mana value, types, rarity, owned, legal,
engine-supported via `support.json`); hybrid FTS5 + vector with reciprocal-rank fusion; role
tagging at index time (Clef, cached: 14 roles plus speed and archetype); intent classification in
place of HyDE — there is no text-generating model on this machine, so Clef reads the ask and the
open deck into the filters above (role, colours, mana value, type, owned) plus role boosts, in one
call; re-ranking of the top 30 against the ask and the deck's summary, Clef yes/no questions in
batches of ten, cached; synergy hints from shared tribes/keywords/mechanic words, no model.
`packages/deckbuilder/src/retrieval/` holds the steps and `eval/` measures them (recall@10).

Deck model `{name, format, main[], sideboard[], notes, strategy}` in `data/decks/built/<slug>.json`,
export to Arena import text and to the mage-bench list form `"4 [SET:123] Name"`. Validation: 60
cards, ≤4 copies except basics, Standard-legal, non-UB, engine coverage.

pi extension (`packages/deckbuilder/pi/index.ts`, loaded via the repo's `.pi/extensions` or
`pi -e`): tools `search_cards`, `get_card`, `deck_add`, `deck_remove`, `deck_show`, `deck_stats`
(curve, pips vs sources, roles, land count), `deck_validate`, `deck_export`, `deck_save/load`,
`simulate_deck` (the arena's `runMatch` in process, `--allow-partial` semantics, greedy pilots by
default, fixed per-opponent seeds so runs compare) and `compile_missing_cards` (the `cards` CLI's
`--agent-bundles` export; with no API key a Claude Code session translates and `cards ingest`
lands them). Commands `/deck new|load|show|save`. A skill carries the method (archetype → mana →
curve → roles → tune → simulate → export). State via `pi.appendEntry`.
TUI = pi with a custom deck-list renderer.

## Package: pilots (TS) — decision interface and what we take from mage-bench

Engine-side `DecisionRequest` kinds (Rust, serialised): `priority{options[{id:"cast:42"|
"land:17"|"activate:42:1"|"pass", text, kind, object, cost, needsTargets, timing}]}` (`kind` and
`object` so a renderer does not have to parse the id back apart), `declareAttackers`,
`declareBlockers`, `assignCombatDamage`, `chooseTargets{legal,min,max}`, `chooseMode`, `chooseX`,
`payAdditional`, `payMana{remaining,options,plans}` (only if auto-tap declined/fails), `chooseCards{purpose}`,
`arrangeCards{scry|surveil|order}`, `yesNo`, `orderTriggers`, `mulligan{keep|mulligan}`,
`bottomCards{choices[{id:"card:17"}]}`. Ids are stable and human-readable; illegal ids return
`illegal_decision`, the engine never guesses.

TS `PlayerAgent { decide(req, view, ctx) → Decision }` with `LlmAgent` and `ScriptedAgent`
(random/greedy live in Rust for speed), wrapped by `withAutopilot`: auto mana plan, auto-pass when
only `pass` is legal or in opponent steps without instant-speed plays, `yieldUntil` step yields that
always break for combat and for a sorcery-speed action in the seat's own main phase, auto-answer
single-option requests, default damage assignment, a loop guard of 30 pilot decisions per step
(auto-answers do not count), full decision log (request, decision, latency, tokens, cost).

Renderer (TS, shared by pilots, blunder analysis and golden snapshots), mage-bench format: one line
per player `20hp hand=[...]|hand=<n> lib=N bf=[Name P/T (tapped, sick, +1/+1=2, token)]`, then
`Stack:`, `Combat:`, `Untapped lands / Land drops remaining`, `Choices (N): Name [id, cast|land|
activate, {mana}]`, `Respond:` hint. Oracle text printed once per game per card, then
`get_oracle_text(id)`. Flat-string answers, never nested JSON (their blog post and error stats).

`LlmAgent`: one `messages.parse` per decision, default `claude-haiku-4-5`, structured output whose
`choice` is a `z.enum` of the legal ids plus a bounded `reasoning`; cached system prompt = interface
contract + board-reading guide; messages = last 12 decisions as compact pairs + current render with
a "Card reference" section that only grows. Recovery constants from mage-bench: 120 s timeout →
auto-pass + context reset, 3 in a row → concede `pilot_error`; 20 turns without a state-advancing
call = stall → auto-pass. Known failure modes to test: mulligan yes/no confusion, wrong parameter
shape, illegal menace blocks, misreading P/T after counters; no personalities. With no Anthropic
key on this machine, `--pilot llm` (MTG-29) flies it on `openrouter/openai/gpt-5-nano` through
`openRouterPilotClient` (`src/openrouter.ts`): the same Messages call translated into one chat
completion with the choice schema as a non-strict `json_schema` response format, low reasoning
effort, and room for 8192 output tokens because reasoning tokens count against it.

`ClefAgent` (MTG-46, `src/clef-agent.ts`): the decision-model pilot, **Jev-compatible**. Cloudflare's
Clef (`clef-flash` on Workers AI, $0.038 per M input tokens, no output) reads one text and answers up
to 64 typed questions with probabilities; Jev takes the same state + typed questions, so a Jev
backend is one more `Classifier` (`@mtg-lab/cards/clef`, the client MTG-12 wrote) behind the same
pilot. One call per decision: `state` = a framing line + `renderDecision` with the full card
reference every time (Clef remembers nothing), `questions` built from the request's own legal
options so every answer is legal by construction — a `choice` over priority/mulligan/X/trigger
options, a `noul` per creature for attackers and blockers plus a `choice` of attacker per blocker
that may block several (asked in the same call; an under-crewed menace block is dropped), top-k by
probability for fixed counts and clamped yeses for free ones, lethal-first damage with a trample
yes/no, and `payMana` answered with its first plan without a call. Argmax by default, `sampleSeed` draws
from the probabilities. The decision log carries questions, probabilities, confidence, latency and
cost. Recovery: a failed or 30 s call → `autoPass`, logged and counted; three in a row concede
`pilot_error`; a 4xx the client will not retry (`ClefHttpError`) is a `PilotApiError` that stops the run. `arena run --pilot clef`
(or `--opponent-pilot clef`) refuses to start without `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN`.
First smoke (20 games, Cat Attack vs the ten Standard starters, partial decks): ~29 calls and
$0.0013 per game, 248 ms mean latency per call, zero fallbacks, zero illegal decisions.

`PolicyPilot` (MTG-48, Rust, `engine/crates/arena/src/policy/`): the flywheel's native pilot, a
68k-parameter network that scores one feature row per legal option, so it is legal by
construction and needs no model call. It answers priority, mulligan, each attacker, each
attacker's blocks and targets, and leaves the arithmetic requests to greedy's answers.
`mtg-engine record` writes a teacher's answers as (question, option) records, `training/` (uv,
PyTorch) fits it by imitation and exports plain JSON weights, and `--pilot policy --policy
<weights>` flies it in `run-match`, `fuzz` and `record`. The teacher is greedy, not Clef: greedy
beats Clef 77%, so imitating Clef would start the flywheel below the free opponent. First weights
`data/policies/greedy-v1.json`: 89.0% held-out agreement with greedy (97.7% up to options no
feature tells apart), 70.5% against random and 49.6% against greedy over the ten Standard
starters. Self-play (MTG-49, `mtg-engine selfplay` + PPO in `training/`) took it to
`data/policies/selfplay-v1.json`: 66.5% against greedy and 65.8% against `greedy-v1` on held-out
seeds after 46 generations (73 minutes), the strongest pilot that needs no model call. Clef's game logs are not converted into records yet, and the policy is not reachable
from the TS arena (the bridge has no method that runs a native pilot), so there is no policy vs
Clef number. Feature layout, record and weight formats: `docs/engine-design.md` § Policy pilot.

Blunder annotator (`packages/pilots/src/analysis/`, MTG-29): one decision per call, outcome
withheld, board from two turn cycles back + action log, JSON `null | {severity:
minor|major|game-losing, description, action_taken, better_line}`. Label source for Phase 5.
`arena annotate <run-dir>` replays each game file to every decision a reviewed pilot made itself —
the autopilot's answers (`autoAnswer(…, 'endStep')`, the seats' default) are left out, and so is
`random` unless `--pilot` names it — and asks the reviewer once per decision, `--sample N` spread
evenly over each game. The prompt is the seat's view at the start of the turn four turns back
(`renderBoard`), the events since as that seat saw them (an opponent's draw is "a card"), the
pilot's own render of the decision with a fresh card reference, and the answer in words; the
rubric is `prompts/annotator.md`, versioned like the pilot's. The answer is OpenRouter structured
output (`{"blunder": null | {…}}`), checked again by zod, one retry with the error attached, a
second failure logged with no verdict. Results: `game-<i>.annotations.json` beside each game,
`blunders` (per pilot: reviewed, failed, counts and rate per 100 by severity, cost) in the run's
`summary.json`, and `annotations.md` with every major and game-losing blunder. `--max-cost` (default
$1) stops new calls once spent. The reviewer is **GPT-5 nano** at its default (medium) reasoning:
on a 10-decision sanity check (2026-12-16) GPT-5 nano, GPT-5 mini and Grok 4.3 all answered valid
JSON 10/10, at $0.0029, $0.0062 and $0.0051 a decision; nano was the cheapest, and its verdicts
agreed with Grok's on the one clear blunder, where mini flagged land-before-spell plays the rubric
calls correct. Nano at `--effort low` was five times cheaper ($0.0006) and missed that blunder, so
the default stays medium. Results so far: `data/benchmarks/2026-12-16-blunders/`.

## Package: arena (TS orchestrator) + `engine/crates/arena` (native)

TS `runMatch({deckA, deckB, agentA, agentB, games, seed, parallelism, outDir})`: spawns one bridge
process per worker, per-game seed `hash(seed,i)`, seats alternate, LLM concurrency bounded by an API
semaphore. Output `game-<i>.json` `{seed, decks, agents, result{winner, reason, turns, finalLife},
decisions (replayable), events, pilotLog[{render, response, model, tokens, costUsd, latencyMs}]}`,
`summary.json`, `support-report.json` (unsupported cards → refused unless `--allow-partial`). Rust
`mtg-engine run-match --pilot random|greedy|policy` does the same for non-LLM pilots at thousands of games;
both write the same JSON so the viewer and analysis are shared. Formats stay compatible with
mage-bench's deck JSON and export shape.

As built (MTG-26), and the four decisions worth knowing before reading the code:

- **A game file is also a replay request.** Every field of `arena::ReplayRequest` — `cardsHash`,
  `seed`, `decks`, `decisions`, `turnLimit` — is written into `game-<i>.json` beside the Rust
  runner's `result` and `events`, so `mtg-engine replay game-0.json --cards data/cards/compiled`
  and the bridge's `replay` method both take a file the run just wrote, with no converter between
  them. `pnpm arena verify <dir>` is that check over a whole run, and it is the only claim about a
  benchmark that can be checked without re-running it.
- **Seats alternate; play/draw is the engine's coin flip.** The subject deck takes seat zero for two
  games and seat one for the next two, and nobody passes `startingPlayer` — a replay request has no
  room for one, so a game that forced the die could not be played back. Who took the turn is in the
  file (`gameStarted` names the player and the seed), so a reader can check the split rather than
  assume it.
- **`greedy` in the TS arena is a placeholder.** The real one is the Rust pilot in MTG-35; here it
  means a trivial legal-choice policy (take any action on offer, attack with everything, block
  everything blockable, spend the maximum), which is enough to run a benchmark with no API key and
  should be replaced by the Rust pilot the moment there is a Rust match runner to put it in.
- **A deck that is not whole is refused.** `support.json` is the verdict and only `supported` counts
  (`SupportStatus::is_playable`), so a starter with forty uncompiled cards is not a benchmark
  opponent until those cards are compiled; `--allow-partial` runs anyway, drops what the engine
  cannot play, and writes `runnable: false` into the support report and a warning under the table.
  `data/benchmarks/` holds the runs: the summary is committed, the game files are ignored.
- **A yield never passes the seat's own turn (MTG-46, MTG-55).** Seats flew with
  `yieldUntil: 'endStep'`, which passed every main-phase priority, so no TS-arena pilot ever played
  a land or a sorcery and every game was a 30-turn draw; MTG-46 turned the yield off. MTG-55 fixed
  the autopilot instead: a yield gives up instant-speed windows before the end step (combat aside)
  but never a land drop, castable spell or activatable ability at sorcery speed in the seat's own
  main phase. `SeatOptions.yieldUntil` is `endStep` again by default, `null` for none. The loop guard
  counts only the decisions that reach the pilot: the greedy-vs-random games MTG-47 counted as
  failed were long but finite steps (rerun on today's cards, ten of them: a reanimation's cascade of
  trigger passes the autopilot answered itself, greedy sinking every land into re-equipping one
  creature), not loops, and none fail now.
- **Pilot comparison (MTG-47).** `arena compare --pilots greedy,random,clef` plays every pilot pair
  over every ordered pair of the ten starters on the same seeds (`data/benchmarks/2026-12-15-pilots/`,
  partial decks, cards `7c7b2ceba2c8f013`): greedy beats random 77.0% and Clef 77.2%; Clef beats
  random 67.2% over the 32 of 90 deck pairs played before Cloudflare's free 10,000 daily neurons ran
  out (`--resume` finishes it; ~250 Clef games a day fit). Clef: 34 calls and $0.0015 list price per
  game, 667 ms a call, zero fallbacks. So the TS greedy stays the opponent, and Clef is a real but
  weaker player than greedy's attack-everything line.

## App: web (`apps/web`)

Replay viewer (MTG-56): `/replays` lists `game-<i>.json` under `data/decks/simulations/` and `data/benchmarks/` (or opens an uploaded file), and `/replays/<path>` steps through one decision at a time — both boards, life, turn and phase, the stack, the request and answer, the pilot log entry.
The table is folded client-side from the file's `events` (`src/lib/replay/board.ts`), each decision anchored on the first event it caused (`timeline.ts`), because the engine's `replay` returns only the final hash and a stepped re-run would tie every file to the cards on disk.

Benchmark dashboard (MTG-57): `/benchmarks` lists every run under `data/benchmarks/` (`MTG_LAB_BENCHMARKS_DIR` moves it) and `data/decks/simulations/`; a pilot comparison shows its win-rate matrix as a heat-table (lapis above even, cinnabar below, the constant pigments mixed into `--card`) with the pair and pilot tables, a deck run its record and a W-L-D bar per opponent, and each matchup page lists its games, each opening `/replays/...`; partial-deck runs are marked smoke tests.
One reader (`src/lib/benchmarks/read.ts`) tells the kinds apart by shape — `summary.json` with `pairs` is a comparison, opponent directories holding match summaries are a deck run — and parses files once per mtime; game files are gitignored, so anything counted from them (turn-limit draws, the game lists) says "not on disk" rather than zero.

---

## Engine design (Rust: `carddsl`, `engine`)

**Keystone: a resumable interpreter over plain data.**
`fn advance(cards: &CardIndex, state: GameState, input: Option<Decision>) -> StepResult
{ state, events, pending }` is pure. Anything that would need to "call back into the player"
mid-resolution parks a continuation as data (`state.frames`) and returns a `DecisionRequest`. This
gives determinism, serialisation, replay, snapshots, parallel games and pilot interchangeability.
`engine` depends only on `carddsl`, `serde`, `rand_xoshiro`; no I/O, no clock.

### State and core loop

- `GameState` (all `Serialize`/`Deserialize`): `rng` (xoshiro128** state, string seed), `players`
  (life, poison, ordered library/hand/graveyard, mana pool, mulligans), `objects: HashMap<ObjectId,
  GameObject>` (every card/token in any zone: `card: CardKey`, owner/controller, zone, tapped,
  damage, counters, attachments, `entered_turn`, `timestamp`, `memory` for remembered values),
  `zones` (battlefield, stack, exile), `turn` (number, active, phase/step, priority, passes, lands
  played), `combat`, `effects` (floating continuous effects with duration + timestamp),
  `delayed_triggers`, `trigger_queue`, `frames`, `pending`, `result`, `version` (memo key).
  Cards are **not** in state: a `CardIndex` is passed to every call. `ObjectRef { id, zcc }` so a
  card that changed zones is a new object (CR 400.7).
- API: `new_game`, `advance`, `view_for(player)` (redacted), `legality_of`, `characteristics(id)`
  (layer-resolved, memoised on `version`).
- Every mutation goes through `emit(state, ProposedEvent)`: replacement/prevention pass (CR 616,
  the affected controller chooses when several apply) → apply a concrete `GameEvent` (enum, ~30
  variants) → trigger scan with look-back for leaves-the-battlefield triggers, captured
  triggered-variables → at next priority: SBAs to fixpoint, queued triggers onto the stack in APNAP
  order (`orderTriggers` decision only for several distinct ones). Intervening-if re-checked on
  resolution.
- Layers 1 (slot only) 2 4 5 6 7a–7d, timestamp order; CR 613.8 dependency deliberately not
  implemented (documented). Rule-modifying statics (CantAttack/Block, CantBeBlockedBy, MustAttack,
  CostModification, CantBeTargeted for hexproof/ward, EntersTapped, MaxHandSize, extra land drop)
  are consulted by legality functions.
- Turn structure per CR 500s (draw skipped turn 1 for the starter, first-strike step only when
  needed, pools empty between steps); casting per CR 601 (modes → targets → cost determination →
  payment frames → cast event). Combat: no damage-assignment order (2024 rules), attacker divides
  damage under the lethal constraint (deathtouch = 1), trample, menace, flying/reach, vigilance;
  single-blocker assignment automatic.
- Costs: mana symbols incl. hybrid `{W/U}`, `{2/W}`, `{X}`, `{C}`; auto-tap solver over `{T}`-only
  mana abilities (colored pips first, keep colors open, prefer basics), overridable by `mana_plan`;
  Tap/Untap/Sacrifice/Discard/PayLife/RemoveCounters/ExileFrom/Loyalty; additional costs incl.
  optional kicker.
- SBAs (CR 704): life/poison/empty-library loss, toughness ≤ 0, lethal/deathtouch damage,
  indestructible, illegal attachments, legend rule, planeswalker 0 loyalty, +1/+1 vs −1/−1
  annihilation, tokens off the battlefield, simultaneous loss = draw.
- Keywords: flying, reach, menace, defender, vigilance, haste, trample, first/double strike,
  deathtouch, lifelink, indestructible, hexproof, flash as flags read by engine code; ward as static
  + engine template; prowess expands to a trigger; enchant/equip via attachment rules; scry/surveil
  as effects with `arrangeCards`; kicker as optional cost + `WasKicked`; tokens from a hand-written
  `TokenDef` catalogue (`data/tokens/*.json`). **Deferred**: adventure, DFC/MDFC, sagas, rooms,
  mutate, disguise, impending, offspring, gift, day/night, escape, foretell, copy effects;
  planeswalkers in M4 only if a starter deck has one. Unsupported cards are marked at pool build
  (layout/keyword deny-list), at compile (`Unsupported` ability → `partial`) and by failing tests
  (`needs-review`), all in `data/cards/support.json`, which the deck builder filters on.

### carddsl (Rust enums with serde `#[serde(tag = "kind")]`, `deny_unknown_fields`, schemars)

```
CardDef  { key: oracle_id | "token:<slug>", name, printed{…from Scryfall, never LLM}, abilities: Vec<Ability>,
           support{status: supported|partial|unsupported|needs-review, reasons}, meta{compiler_version, schema_version, source_hash, model} }
Ability  = Keyword{keyword, params?} | Spell{targets?, modes?, additional_costs?, effects} | Activated{cost, targets?, effects, restrictions?, is_mana_ability?}
         | Triggered{on: TriggerEvent, condition?, intervening_if?, optional?, targets?, effects, zones?}
         | Static{effect: StaticEffect, condition?} | Replacement{event, condition?, replace_with: Vec<Effect> | Prevent}
         | Unsupported{text, reason, proposal?{name, description, example_params}}
Ref      = Self | Controller | Opponent | EachPlayer | EachOpponent | Target{index} | Triggered{var} | Enchanted | Equipped | Var{name} | TargetController…
ObjectSelector { zone?, controller?, types?, subtypes?, colors?, keywords?, tapped?, token?, attacking?, other?, power/toughness/mana_value cmp?, with_counters?, named?, entered_this_turn?, attached_to? }
Amount   = Const(n) | X | Var | Count{of} | CountersOn | PowerOf | Life | HandSize | TriggeredAmount | Add/Sub/Mul/Max/Min | Half
Condition= Compare | Exists | IsYourTurn | Phase | WasKicked | Matches | ThisTurn{event} | Not/And/Or | SelfIsAttacking…
Effect   (42) DealDamage, Destroy, Exile{until?}, ReturnToHand, PutOntoBattlefield, Sacrifice, Tap/Untap, Attach, Fight, Counter{unless_pays?},
         Draw, Discard, Mill, GainLife, LoseLife, Scry, Surveil, SearchLibrary, AddMana, CreateToken, PumpPT, SetPT, GainKeyword, LoseAllAbilities,
         AddType, CantAttack/Block, CantBeBlocked, GainControl, PreventDamage, GrantAbility, AddCounters, RemoveCounters,
         If, ForEach, Let, Choose, May, Repeat, DelayedTrigger, UnlessPays          (with `duration` where a floating effect is created)
StaticEffect: ModifyPT, SetPT, GrantKeywords, GrantAbility, AddTypes, CDA, CantAttack, CantBlock, CantBeBlockedBy, MustAttack, CantBeTargeted,
         CostModification, EntersTapped, EntersWithCounters, HasFlash, AdditionalLandDrop, MaxHandSize, CantGainLife
TriggerEvent (~25): EntersBattlefield, LeavesBattlefield, Dies, Attacks, Blocks, BecomesBlocked, DealsDamage, DealtDamage, LifeGained, LifeLost,
         SpellCast, CounterPlaced, Draws, Discards, Sacrificed, Tapped, TokenCreated, PhaseStep{step, whose}, LandPlayed, BecomesTarget, OneOrMore{…}
ReplacementEvent: WouldBeDealtDamage, WouldDie, WouldEnterBattlefield, WouldDraw, WouldGainLife, WouldBePutIntoGraveyard
Duration: EndOfTurn | YourNextTurn | Permanent | WhileAttached | WhileSourceOnBattlefield | ThisTurn
```

Why it stays finite: the ~3,000 texts factor into a few hundred shapes (trigger × condition ×
effect list) over 42 verbs; the long tail lives in parameters. The schema is closed and strict, so
the compiler can only compose; a missing verb can only be expressed as `Unsupported{proposal}`,
which is how gaps are detected. Every ability carries its oracle `text`. Keywords and tokens are
engine-owned templates the LLM never compiles. Rust exhaustive `match` guarantees every variant is
handled by the interpreter, the renderer and the legality code.

Worked examples (oracle text from the Scryfall cache):
- **Pacifism** → `Keyword Enchant{creature}` + `Static CantAttack{Enchanted}` + `Static CantBlock{Enchanted}`.
- **Bake into a Pie** → `Spell{targets:[creature], effects:[Destroy{Target}, CreateToken{Food}]}`; `Food` =
  `token:food` with `Activated{cost:[{2}, Tap, Sacrifice Self], effects:[GainLife You 3]}`.
- **Vengeful Bloodwitch** → `Triggered{on: Dies{creature, controller You}, zones:[Battlefield, Graveyard],
  targets:[player Opponent], effects:[LoseLife Target 1, GainLife You 1]}`.
- **Burst Lightning** → `Keyword Kicker{{4}}` + `Spell{targets:[AnyTarget], effects:[If{WasKicked, DealDamage 4, DealDamage 2}]}`.
- **Serra Angel** → two `Keyword`s; fast path, never reaches the LLM.

### Scenario DSL (`engine::testing`, also served over the bridge as `run_scenario`)

`setup{turn, phase, players{life, hand, battlefield[{card, tapped, counters, attached_to}],
graveyard, library}}`, `steps[cast|activate|play_land|pass|pass_until|attack|block|decide|
resolve_stack|end_turn]`, `expect[zone|life|pt|counters|tapped|has_keyword|tokens|hand_size|
stack_empty|winner|can_attack|legal_targets]`. The runner builds state directly, drives `advance`
with a scripted agent that answers exactly the steps and fails on any unexpected request. Used by
the rules corpus, per-card tests, and golden replays.

---

## Verification

Rust (`cargo test --workspace`, `cargo clippy -D warnings`, `cargo fmt --check`):
1. Rules corpus `engine/crates/engine/tests/rules/<CR-section>_<topic>.rs` over fixture cards
   (vanilla, flyer, first striker, deathtoucher, Pacifism-like aura, Bolt-like, anthem, ETB
   lifegain, enters tapped): CR 104, 302.6, 500–514, 601, 603 (603.4, 603.10), 608, 613, 614, 616,
   702.x per keyword, 704, combat 508–510 incl. trample+deathtouch, menace, first-strike step, lifelink.
2. Per-card tests: `mtg-engine test-cards data/cards/tests` in CI (pure engine, ms each).
3. Property tests (`proptest` + native random pilot): 500 seeds × random supported-starter pairs
   never panic, end within 150 turns (turn-limit draw is a legal result), and after every `advance`:
   object conservation, one zone per object, no tapped objects off the battlefield, stack sources
   live or LKI, pools empty at step boundaries, `frames` empty when `pending` is `None`, `version`
   strictly increasing, `view_for(P1)` never leaks P2's hand/library, and advancing a
   serialise→deserialise round-trip of the state equals advancing the original.
4. Golden replays `{cards_hash, seed, decks, decisions} → {final_state_hash, event_count, result}`
   (`insta` snapshots).

TypeScript (`pnpm run typecheck && lint && test`):
5. `engine-client` integration test spawns the real binary, plays a full random-pilot game over
   the bridge, checks LF framing and error codes.
6. Golden renders: vitest snapshots of the first 20 decision texts of one golden game so prompt
   drift is reviewable.
7. Cards: `pnpm cards build && pnpm cards stats` → ~2,500 oracle cards, zero unknown grp_ids for the
   owned collection, exporter anchor cards (Lyra Dawnbringer ×2 …) resolve with the right counts;
   `cards eval` on prompt changes.
8. Deck builder: scripted `pi -p` session with the extension builds and exports a legal mono-red
   aggro deck from a two-line brief; the export re-imports and passes `deck_validate`.
9. Arena: `pnpm arena run --deck <file> --vs starters --games 20 --seed 1` writes `game-<i>.json`,
   `summary.json` and `support-report.json` per opponent and prints the win-rate table with what the
   run cost; `pnpm arena verify <dir>` replays every file it wrote and every one has to come out the
   same game. A deck that is not whole stops the run before a game unless `--allow-partial`.
   `mtg-engine run-match --pilot random --games 1000` finishes with zero engine errors.

---

## Phases and engine milestones

**Phase 0 — Bootstrap (S).** Monorepo scaffold (pnpm + Cargo workspaces, mise with node/pnpm/rust,
lint/test wiring, CLAUDE.md, `docs/plan.md` + `docs/engine-design.md` from this plan), tracker
project `MTG`, starter decklists scraped from Draftsim into `data/decks/starters/*.json` and
legality-checked (record which of the 15 are fully Standard-legal; the benchmark uses that subset).

**Phase 1 — Cards pipeline + RAG (M).** `packages/cards` build, FTS + vectors, `search` CLI.

**Phase 2 — Deck builder TUI (M).** pi extension, deck model, export, validation.

**Phase 3 — Engine M0–M3.**

| # | Deliverable | Size |
|---|---|---|
| M0 | `carddsl` v0 in Rust (Keyword, Spell, Static ModifyPT/CantAttack/CantBlock, Effects DealDamage/Destroy/PumpPT/GainLife/Draw, selectors, const amounts) + `schema` export; TS `engine-client` with generated types; `support.json` deny-list; bridge skeleton (`serve`, `new_game`, `advance`, `view`) | S |
| M1 first game | engine: state, RNG, zones, turn/steps, priority, stack, basics + auto-tap, casting, combat with combat keywords, SBAs, minimal layers 6/7, targets + fizzle, **frames interpreter built now** (costs, scry) so M2 does not rewrite resolution; fixture cards; rules corpus for 500s/510/702; proptest fuzz with the native random pilot; `mtg-engine run-match --pilot random` between two starters restricted to supported cards; TS integration test over the bridge | L |
| M2 DSL + compiler | full `carddsl` v1, triggers, auras/equipment, tokens, counters, activated abilities, basic replacements, `run_scenario` + `validate_card` on the bridge; TS `cards compile` with fast path, cache, baseline + LLM tests, review loop, coverage + gaps. Target: 5 starters ≥ 95% supported | L |
| M3 LLM pilots | TS renderer, `LlmAgent`, `withAutopilot`, decision logs + cost, TS `arena` with bridge workers, replay + goldens; first real benchmark (user deck vs 5 starters, 20 games each) | M |

**Phase 4 — Engine M4–M5 + benchmark UX.**

| M4 long tail | ward, prowess, scry/surveil, kicker, flash, gain control, CDAs, delayed triggers, search, conditional statics, `orderTriggers`, multi-blocker damage, planeswalkers if needed; all Standard-legal starters fully supported | L |
| M5 hardening | compiler evals, rules corpus to the CR checklist, extended invariants, `simulate_deck` + `compile_missing_cards` in the deck builder, blunder annotation pass, web UI (chat + deck + replay viewer on result JSON), pilot prompt tuning from blunder review (`claude-opus-5`) | M |

**Phase 5 — Data flywheel.** Decision logs + blunder labels → fine-tuning set; LoRA a 7B on the
8 GB GPU; add it as a pilot behind the same `PlayerAgent` interface and compare.

M1 (Rust engine) and M2's TS compiler can run in parallel worktrees once M0 freezes the schema.
Risks: the frames interpreter is the keystone (build it in M1); write the CR 613 layer tests before
the first anthem; per-card tests are the only defence against text↔behaviour drift, so baseline
generation lands with the compiler; keep the bridge surface small so Rust learning happens in the
engine, not in plumbing.

## Reactivation — 2026-12-15

Decisions taken when the project resumed after a pause since 2026-09-18:

| Question | Decision |
|---|---|
| Manual learning track (MTG-5…13, 40, 41) | **Dropped.** Every issue is agent work now. |
| Card compilation | **No Anthropic API key.** Claude Code subagents on the subscription translate oracle text into DSL JSON from exported bundles (MTG-45 `cards compile --agent-bundles` + `cards ingest`); the validators, tests and review loop stay the gate. The API route stays in the code. Full pool in waves, the 239 starter cards first (MTG-36). |
| Pilots | **Decision models instead of LLMs.** A decision model answers each `DecisionRequest` as typed probabilities over the legal ids the request already carries (MTG-46) — Cloudflare's Clef, because Jev's sign-in is blocked; the request shape stays Jev-compatible; a comparison benchmark greedy/random/Clef (MTG-47); then the model is distilled into a small native policy pilot (MTG-48) and improved by self-play on the native runner at ~2,500 games/s (MTG-49). The QLoRA-a-7B flywheel (MTG-32–34) is canceled. Decisions may leave the machine. |
| Publishing | `main` pushed to the public repo `IpastorSan/mtg-lab`. |

Order of work: (1) MTG-45 → MTG-36 unblocks real benchmarks; (2) deck builder MTG-5…13 + 30 in parallel waves; (3) web MTG-40, 41, then 31 split into replay viewer + dashboard and chat panel; (4) pilots MTG-46 → 47 → 29, then 48 → 49; MTG-27/28 from MTG-36's gap ranking; MTG-44 when the engine is open anyway.

## Execution protocol (Opus does the work)

1. On approval: create `~/Work/moveseventyeight/mtg-lab`, copy this plan to `docs/plan.md` (engine
   section also as `docs/engine-design.md`), Phase 0 by one Opus subagent.
2. `tracker.py new-project mtg-lab --key MTG --name "MTG Lab"`, then `/ralph-planning` **per phase**
   so issues stay one-context-window sized, acceptance criteria taken from the phase text and the
   milestone tables above.
3. `/ralph-implement` with subagents on `model: opus`, `isolation: "worktree"`, the `coding-rules`
   and `delegate` skills; branches `feat/MTG-<n>-<slug>`, worktrees `mtg-lab-mtg-<n>`. Rust engine
   (M1) and TS compiler (M2) issues are the parallel pair.
4. Every finished issue updates the daily note and the tracker per the global CLAUDE.md.
5. Save a project memory: "mtg-lab (2026-09-16): rules engine in Rust (learning goal), agents/LLM
   code in TS over a stdio bridge; XMage/Forge/mage-bench are reference only." Not derivable from code.
