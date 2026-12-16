# mtg-lab

mtg-lab is a deck builder and an agent benchmark for MTG Arena Standard: a chat agent with RAG over
the Standard card pool turns a strategy conversation into a legal 60-card deck, and our own rules
engine plays that deck out against the 15 Arena starter decks with LLM pilots making the decisions.
The engine is written from scratch in **Rust because learning Rust is an explicit goal** of the
project; XMage, Forge and mage-bench are reference material only and no code is copied from them.

## Toolchain — mise

node 26, pnpm 12 and rust stable are pinned in `mise.toml`. **Run every node/pnpm/cargo command
through `mise exec --` from inside this repo**, or you get whatever the ambient shims resolve to:

```bash
mise exec -- pnpm install
mise exec -- cargo test --workspace
mise exec -- node scripts/scrape-starters.ts   # Node 26 strips types; there is no build step
```

Never modify mise config outside this repo (`~/Work/.mise.toml` in particular).

TypeScript is held at 6.x on purpose: typescript-eslint 8 declares `typescript >=4.8.4 <6.1.0`, and
TS 7 would silently disable type-aware linting. Check with `npm view typescript-eslint peerDependencies`
before bumping it.

## Layout

| Path                     | What lives there                                                              |
| ------------------------ | ----------------------------------------------------------------------------- |
| `engine/crates/carddsl`  | serde types of the card DSL, its JSON Schema, strict validation               |
| `engine/crates/engine`   | the rules engine: state, `advance`, events, layers, combat, SBAs              |
| `engine/crates/arena`    | native match runner: scripted pilots, rayon, fuzzing, replay                  |
| `training/`              | the policy pilot's imitation and self-play training (Python, uv, PyTorch)     |
| `engine/crates/bridge`   | the `mtg-engine` binary: JSON-RPC over stdio + CLI subcommands                |
| `packages/engine-client` | typed client for the bridge; types generated from the exported schema         |
| `packages/cards`         | card pipeline (MTGA DB + Scryfall → `data/cards.sqlite`) and the DSL compiler |
| `packages/pilots`        | `PlayerAgent`: LLM pilots, autopilot, board renderer, blunder annotator       |
| `packages/arena`         | benchmark orchestrator over bridge workers                                    |
| `packages/deckbuilder`   | RAG retrieval, deck model, pi extension, Arena export                         |
| `apps/web`               | Next.js 16 + shadcn UI: camp, catalogue, decks, chat, arena, replays          |
| `data/cards/`            | `compiled/`, `tests/`, `gaps/`, `support.json` — committed                    |
| `data/tokens/`           | the hand-written token catalogue `createToken` names — committed              |
| `data/cards.sqlite`      | the Standard pool, rebuilt by `pnpm cards build` — gitignored                 |
| `data/decks/`            | `starters/` (the benchmark), `built/` (deck builder output)                   |
| `scripts/`               | one-off maintenance scripts, run directly with `node`                         |

## The Rust ↔ TypeScript contract

**Rust never calls an LLM. TypeScript never implements rules.** Everything crosses at three seams,
and nothing else:

1. **Card DSL JSON** in `data/cards/compiled/`. Rust owns the schema (`mtg-engine schema`);
   TypeScript generates cards that conform to it and uses it for structured LLM output.
2. **The bridge**: JSON-RPC 2.0 over stdin/stdout, one message per line, LF-only framing. Errors are
   data a pilot can read, never panics — `docs/plan.md` lists the codes.
3. **Result/replay JSON** written by both arenas in the same shape, so analysis and the viewer are
   shared.

If a change needs a fourth seam, that is a design decision — write it into `docs/plan.md` first.

## Commands

TypeScript, from the repo root:

```bash
mise exec -- pnpm install
mise exec -- pnpm run typecheck      # tsc --noEmit over scripts/ and every package
mise exec -- pnpm run lint           # eslint over the whole workspace
mise exec -- pnpm run test           # vitest, per package
mise exec -- pnpm run build          # tsc, per package
mise exec -- pnpm run format:check   # prettier --check . (the gate)
mise exec -- pnpm run format         # prettier --write . (the fixer, never a gate)
```

Rust, from the repo root:

```bash
mise exec -- cargo build --workspace
mise exec -- cargo test --workspace
mise exec -- cargo clippy --workspace --all-targets -- -D warnings
mise exec -- cargo fmt --all -- --check
```

Every one of those except `format` is a gate: all nine must pass before anything is called done.
`format` rewrites files and always exits 0, so it proves nothing — `format:check` is its gate.

The card pipeline has its own CLI, one module per subcommand under `packages/cards/src/cli/`:

```bash
mise exec -- pnpm cards                    # usage
mise exec -- pnpm cards build              # (re)build data/cards.sqlite, ~1 s on a warm cache
mise exec -- pnpm cards build --refresh    # ... fetching the Scryfall pool again first
mise exec -- pnpm cards stats [--json]     # pool size, per-set counts, legality, collection
mise exec -- pnpm cards tag [--limit N] [--force] [--eval]  # role tags via Clef (.env); rerun is free
mise exec -- pnpm cards import-collection <exporter.json> [--anchor "Name:count"]…  # exit 14 on a bad anchor
mise exec -- pnpm cards compile --deck data/decks/starters/<one>.json --dry-run
mise exec -- pnpm cards compile --deck data/decks/starters/<one>.json
mise exec -- pnpm cards coverage --deck data/decks/starters/<one>.json
mise exec -- pnpm cards compile --agent-bundles <dir> --deck <file> [--dry-run]  # bundles for subagents
mise exec -- pnpm cards ingest <dir> [--card <slug--id8>]  # validate + test their card.json; exit 1 if any fail
```

With no API key, cards are compiled by Claude Code subagents: `--agent-bundles` writes one
`bundle.md` per card the fast path cannot take, a subagent (~25 cards each) writes `card.json` next
to each, and `ingest` runs the API route's own validators and tests on them. `docs/compiler.md` §
"The agent route" has the protocol.

`compile` turns oracle text into the card DSL: a no-LLM fast path for the cards whose every line is
an engine keyword, a bare mana ability or a line already translated elsewhere (38.9% of the copies in
the starter decks), and `claude-sonnet-5` against the engine's own JSON Schema for the rest, with
`ajv` + `validate_card` behind it and one retry. **`docs/compiler.md` is the full account, including
how to run the first live compile once there are credentials** — there are none on this machine, and
a run without a key compiles the fast path, writes it, and says the rest are still to do rather than
failing. Re-running a deck is free: the cache key lives in each compiled card's `meta`.

The `cards` bin is `packages/cards/dist/cli/index.js`, **not** the sources: Node 26 strips types but
does not rewrite the `./x.js` specifiers the packages are written with, so the CLI runs from the
build. The root `cards` script rebuilds the package before running it, so `pnpm cards` always
reflects the working tree.

## The bridge and its client

The engine leaves Rust through one door, `mtg-engine serve`, and `@mtg-lab/engine-client` is the
only thing that knocks on it:

```bash
mise exec -- cargo build --bin mtg-engine            # what the client spawns
mise exec -- pnpm -C packages/engine-client test     # framing, the validator, and a whole game
mise exec -- pnpm engine-client gen-types            # rebuild src/generated/ from the schema
mise exec -- ./target/debug/mtg-engine schema        # the five schemas, as JSON
mise exec -- ./target/debug/mtg-engine schema --vocabulary   # the same DSL as prose
```

The client takes the binary from `MTG_ENGINE_BIN`, and otherwise the more recently built of
`target/{debug,release}/mtg-engine`. Its integration test runs `cargo build` first and then plays a
whole game against the binary with a random agent, so a green run cannot mean "passed against last
week's engine".

`packages/engine-client/src/generated/` is **committed**: the TypeScript types and the JSON Schema
`ajv` compiles, both written by `gen-types` from what `mtg-engine schema` prints. A clone therefore
typechecks with no Rust toolchain, and a diff in there is the protocol moving — regenerate it
whenever a DSL type, a decision or a view changes on the Rust side, and read the diff.

`schema --vocabulary` prints the same DSL as Markdown, generated from the `///` comments the schema
already carries. That is the compiler's prompt material, and it _is_ committed — as
`packages/cards/src/compile/prompts/vocabulary.md`, because the system prompt has to be byte-stable
to cache and a clone with no Rust toolchain still has to test the compiler. A copy on disk would be
wrong the first time somebody adds a verb, so it is gated: `prompt.test.ts` builds the engine and
compares the two byte for byte, the way `next build` compares `apps/web`'s token stylesheet.

Framing is LF-only in both directions: split records on `\n` and nothing else. Never Node's
`readline`, which also splits on U+2028 and U+2029 — both legal, unescaped, inside a JSON string.

## Scenarios: how a card is tested

A test is a JSON value, not a Rust function — `carddsl::Scenario`, specified in
`docs/engine-design.md` § Scenario DSL — so that the compiler can write one per card, the bridge can
run it, and a human can read it in a diff:

```bash
mise exec -- ./target/debug/mtg-engine test-cards engine/crates/carddsl/examples/tests \
  --cards engine/crates/carddsl/examples --cards engine/crates/engine/tests/fixtures
mise exec -- ./target/debug/mtg-engine test-cards data/cards/tests   # empty until the compiler
```

`test-cards` runs every `*.test.json` in the directory, prints a line each and exits 1 if one did
not hold; `--cards` may be repeated, defaults to the engine's fixtures, and the token catalogue
(`data/tokens/`) is always loaded on top. A directory with no scenarios in it is a **failure**, not
a green run of nothing — which is why `data/cards/tests` is not in CI until the compiler fills it. The bridge's `run_scenario` method takes one scenario
inline and answers with the same result — a scenario that fails is a _result_, not an error.

`engine::testing::auto_answer` is the one list of "questions with a single answer": pass priority,
keep this hand, attack with nothing, the cleanup discard, which lands pay a cost. A scenario that
meets any _other_ question — a target, a mode, a `may` — fails saying which one, rather than having
an answer invented for it. The rules corpus and `tests/game.rs` answer through the same function, so
what a test may ignore is defined in exactly one place.

`data/tokens/*.json` is the hand-written token catalogue, and `createToken` names an entry in it
rather than describing a token: "a 1/1 white Soldier" is then one object on every card that makes
one. It is a `CardDef` like any other; `carddsl::TokenDef` is the checked form.

## The native arena

`engine/crates/arena` plays games without an LLM: two pilots, one game loop, the match runner, the
fuzzer and replay verification. Three subcommands are the way in, and all of them want a release
build — the round-trip invariant serialises the whole game state twice per decision, and a debug
build is ten times slower:

```bash
mise exec -- cargo build --release --bin mtg-engine
./target/release/mtg-engine fuzz --seeds 1000               # ~8 s on 16 cores
./target/release/mtg-engine fuzz --seeds 1000 --threads 1   # ~72 s, the same report
./target/release/mtg-engine fuzz --seeds 100 --decks starters
./target/release/mtg-engine replay engine/crates/arena/tests/golden/replay.json
./target/release/mtg-engine run-match --deck-a data/benchmarks/2026-09-17-green-stompy/deck.json \
  --deck-b starters --pilot greedy --games 100 --cards data/cards/compiled \
  --allow-partial --out /tmp/bench            # 1000 games in ~2 s on 16 cores
mise exec -- pnpm arena verify /tmp/bench --cards data/cards/compiled --quiet
```

`fuzz` plays seeded random-pilot games and checks twelve invariants after **every** `advance` — the
table at the top of `arena/src/fuzz.rs` names each one and the bug it catches. A panic is a failure
with its seed attached, not a crash. Seeds share nothing, so the range is divided across threads;
the merged report does not depend on the thread count, which is why `--threads 1` reproduces any
failure the default run found.

`--decks fixtures` (the default) builds three sixty-card decks out of the engine's fixture cards.
`--decks starters` reads `data/decks/starters/`, strips every card the loaded index has never heard
of and says how many went — today that leaves the basic lands, because `data/cards/compiled/` is
empty until the compiler lands. `--cards <dir>` reads a real card directory instead of the fixtures.

`run-match` plays a deck against an opponent with the native pilots and writes the directory a
benchmark _is_: `game-<i>.json` per game, `summary.json` over them and `support-report.json` saying
what the decks had to lose — the same shapes `packages/arena` writes, down to the two-space JSON, so
`pnpm arena verify` reads a Rust run and the viewer will never learn two formats. A game file is
also a replay request, which is what makes that check a check of the file the run just wrote.

`--pilot random|greedy` (and `--opponent-pilot`, which mirrors `--pilot` when absent) picks who
flies. `greedy` is `arena/src/greedy.rs`: play a land, cast the most expensive creature, attack with
everything no blocker beats, block to kill or to survive, and read every other answer off the
request. It never activates an ability — a free one would be taken for ever by a pilot that always
acts — and it never touches the generator, so the same request always gets the same answer. That is
what makes the output independent of `--threads`: the per-game seed comes from the game's index
rather than being drawn, so `--threads 1` writes the same bytes as sixteen do, `seconds` aside.

`--pilot policy --policy data/policies/<weights>.json` flies the trained network of
`arena/src/policy/` instead, in `run-match`, `fuzz` (where `--pilot` defaults to `random`) and
`record`; `--temperature` above zero samples instead of taking the best score. `--cards`,
`--decks-dir` and `--threads` are spelled the same in all three. `record` is how a
policy learns: it plays a teacher (greedy by default) over every ordered pair of the starters and
writes each question it answered to `dataset.json` + `records.bin` under
`data/policies/datasets/` (gitignored). `training/` is the one Python project, run with uv:

```bash
./target/release/mtg-engine record --cards data/cards/compiled --games 3000 --seed greedy-v1 \
  --out data/policies/datasets/greedy-v1
uv run --project training train --data data/policies/datasets/greedy-v1 --out data/policies/greedy-v1.json
uv run --project training evaluate --policy data/policies/greedy-v1.json --pilot policy --opponent greedy
```

Each weights file carries the commands that made it (`training.record`, `training.command`);
`docs/engine-design.md` § Policy pilot has the feature layout and both formats. `run-match
--summary-only` skips the per-game files, which is what `evaluate` uses; `--opponent-policy`
(on `run-match` and `record`) gives the seat across its own weights.

`selfplay` is `record` with a sampling policy as the teacher (`--temperature 1` by default),
against itself, `--opponent-pilot greedy` or an older checkpoint (`--opponent-policy`); every
record carries its seat's outcome and final life margin. `uv run --project training selfplay`
drives the generations — record, PPO, held-out evaluation against greedy and `--init` — writes
checkpoints to `data/policies/selfplay/` (gitignored) and the curve to `--bench`, and promotes
the best generation to `data/policies/selfplay-v1.json` with its recipe inside:

```bash
uv run --project training selfplay --init data/policies/greedy-v1.json --hours 1.5 \
  --bench data/benchmarks/2026-12-16-selfplay
```

`--deck-b starters` means the ten Standard-tier decks of `data/decks/starters/README.md`, read out
of that table exactly as `@mtg-lab/cards/starters` reads it, one match each in its own directory.
Seats alternate in pairs (games 0–1, then 2–3 …) so neither deck lives in seat zero; who is _on the
play_ stays the engine's own coin flip, because a `startingPlayer` is not part of a replay request.
A deck that is not whole is refused with the list of cards to compile, and `--allow-partial` runs it
anyway and says under the table that the numbers are a smoke test rather than a benchmark.

`engine/crates/arena/tests/golden/replay.json` is one whole game — seed, decks and every decision —
committed next to an `insta` snapshot of the hash it replays to; the bridge's `replay` method
answers from the same code, so a recording cannot mean two things. When the engine legitimately
changes what a game does, regenerate it with
`cargo test -p arena --test golden_replay -- --ignored regenerate` and read the diff: a hash that
moves on its own is a rules change, a decision list that changes shape is a protocol change.

`pnpm arena annotate <run-dir>` is the blunder review of a TS-arena run (`docs/plan.md` §
Blunder annotator): it replays every `game-*.json` under the directory to each decision a pilot
made itself, asks a reviewer model through OpenRouter whether it was a blunder, and writes
`game-<i>.annotations.json` beside each game, a `blunders` index per pilot into `summary.json` and
`annotations.md`; the replay viewer marks the blunders it finds (`docs/design/codex.md` §
Replays). It needs `OPENROUTER_API_KEY` (environment or `.env`) and the cards the run was
played with, since a replay is refused on any other card set:

```bash
mise exec -- pnpm arena annotate data/benchmarks/<run> --sample 10 --max-cost 0.5 [--pilot llm]
mise exec -- pnpm arena compare --decks <a.json>,<b.json> --pilots llm,greedy --games 1 --max-cost 1
```

`--pilot llm` is `LlmAgent` on GPT-5 nano through OpenRouter, the same key; `--max-cost` caps both.

## The web app

`apps/web` is a Next.js 16 App Router app (React 19, Tailwind 4, shadcn `radix-nova`). The root
`web` script forwards to it, rebuilding `@mtg-lab/deckbuilder` and what it depends on first, for the
same reason `cards` does:

```bash
mise exec -- pnpm web dev              # http://localhost:3000 → /camp
mise exec -- pnpm web build            # production build
mise exec -- pnpm web e2e              # the Playwright smoke test (starts its own server on 3100)
mise exec -- pnpm web e2e --ui         # ... with the Playwright inspector
```

Next 16 allows one `next dev` per project directory, so stop `pnpm web dev` before running `e2e` —
otherwise Playwright's own server refuses to start and the run fails before the first test.

It needs `data/cards.sqlite`, which `pnpm cards build` writes and which is gitignored — a fresh
worktree has to build it once. `MTG_LAB_POOL_DB` overrides where it is looked for; otherwise the app
walks up from its working directory until it finds one.

The app **only reads the pool**: `apps/web/src/lib/pool.ts` is the single `server-only` door to
the database and opens it read-only, and every query it calls lives in `packages/cards/src/pool/queries.ts` so the
CLI, the deck builder and the UI share one implementation. Card art is hotlinked from Scryfall
uncropped, with the artist credited in the card drawer; image optimisation is off on purpose
(`next.config.ts` says why).

What it writes is decks, and the chat's sessions (below). The deck panel's server actions (`src/app/actions/deck.ts`) wrap
`@mtg-lab/deckbuilder` and save `data/decks/built/<slug>.json` on every edit, so the page and the
TUI agent edit the same files; the open deck rides in the `mtg-lab.deck` cookie.
`MTG_LAB_DECKS_ROOT` moves where built decks are written — the e2e suite points it at a scratch
directory so a test run never touches `data/decks/built/`.

`/chat` is the deck builder in the browser: the conversation where the catalogue's grid would
be and the same deck panel beside it. `POST /api/chat { message }` runs it and streams the
answer back as NDJSON frames (`src/lib/chat/frames.ts`: text deltas, each tool call with a
one-line summary and its result, `/deck` answers as notices, errors as messages, `deck` when
the chat saved its deck); `GET /api/chat` answers the transcript so far, which is how a reload
redraws it. Behind it, `src/lib/chat/sessions.ts` keeps one pi `createAgentSession` per
browser, keyed by the `mtg-lab.chat` cookie (the pi session id), and loads
`packages/deckbuilder/pi/index.ts` into it — the TUI's own extension, so the tools, `/deck
new|load|show|save`, the prompt section and the `deck-building` skill are the same ones. It
discovers nothing else (no user or project extensions, skills, context files or settings), has
no `bash`/`edit`/`write`, and its `read` opens only the skill's directory, so nothing typed in
the browser reaches `.env`. Sessions are pi session files under `data/chat/sessions/` (pi's
auth and models files beside them in `data/chat/agent/`, all gitignored, all under
`MTG_LAB_DECKS_ROOT` when it is set), so a chat survives a reload and a server restart.

The chat's deck is the panel's deck, shared through the files: after every tool call the
session's deck is saved to `data/decks/built/<slug>.json` if it changed, and the browser points
the `mtg-lab.deck` cookie at it (`followChatDeck`); before every message, a panel deck that
differs from the session's is loaded into it with `/deck load`. With no built deck open the
chat starts one under a free name, as the panel's first "Add to deck" does.

| Variable                  | What it does                                                                  |
| ------------------------- | ----------------------------------------------------------------------------- |
| `MTG_LAB_CHAT_MODEL`      | the pi model, `provider/id`; default `openrouter/openai/gpt-5-nano`           |
| `OPENROUTER_API_KEY`      | its key (`<PROVIDER>_API_KEY` for another provider): environment, then `.env` |
| `MTG_SCRIPTED_MODEL_PORT` | with `MTG_LAB_CHAT_MODEL=scripted/scripted`, the stand-in model's port        |

The key is read the way Clef's credentials are — the environment, else the nearest `.env`
walking up — handed to pi and blanked out of every frame; with none, or a model pi does not
know, the chat says so in the transcript. A real build costs about half a cent: on
2026-12-16 GPT-5 nano built, simulated (10 games × 3 starters) and exported a legal mono-red
sixty in ten calls for $0.005 (`docs/design/screenshots/chat.png`).

`pnpm web e2e` drives the chat with no key: `playwright.config.ts` starts the deck builder's
scripted stand-in (`packages/deckbuilder/scripts/scripted-model/server.ts`, port 3101) beside
the dev server and sets `MTG_LAB_CHAT_MODEL=scripted/scripted`, which also loads the
stand-in's `provider.ts`. `e2e/chat.spec.ts` sends `e2e.sh`'s request and checks the tool calls,
the export under the suite's `MTG_LAB_DECKS_ROOT` and the panel, then the `/deck` commands, a
reload and a panel edit reaching the chat. Those specs run as a second project, after the
rest: the agent works in the dev server's own process, and the other specs' five-second waits
miss while it does. To try the stand-in by hand:

```bash
node packages/deckbuilder/scripts/scripted-model/server.ts 3101 &
MTG_LAB_CHAT_MODEL=scripted/scripted MTG_SCRIPTED_MODEL_PORT=3101 mise exec -- pnpm web dev
```

`apps/web/src/components/ui/` started as vanilla shadcn and carries our class strings; the Radix
primitives and their data attributes are not ours — never fork a primitive to get a look. The look
is the **Planar Codex** (design system v2): `docs/design/codex.md` is the record of what it
decided, `docs/design/game-ui-plan.md` the approved plan, and `docs/design/brief.md` § 0 (legal)
plus its accessibility rules still bind; the rest of `brief.md` and `pass.md` are the v1 direction.

`<html data-theme>` carries one of five land themes (`src/lib/theme.ts`; the names are v1's, so
stored choices carry over), each the same observatory set in its land with its own materials. The
palettes and materials live in `docs/design/tokens.css`, the source of truth; `src/app/tokens.css`
is a copy written by `apps/web/scripts/sync-tokens.mjs`, and `next build` runs it with `--check`.
`node apps/web/scripts/contrast.mjs` prints the contrast table from it (`--check` fails under
4.5:1). The theme is chosen in the land picker, a gem pill fixed to the lower-right corner
(`components/app-shell/land-picker.tsx`), and set before the first paint by the head script.

The shell (`layout.tsx`) puts the land's `Backdrop` and `Embers` canvas behind every page and each
route inside one hero `Frame`; a route that lays out framed panels of its own (Camp, Catalogue,
Decks and Chat, Arena, Replays) puts `data-shell="open"` on its root (`CodexScreen` does) and the
hero frame steps back, so the land shows between them. Text only ever sits on opaque panels. The Codex components and their
CSS are `src/components/codex/` and `src/app/codex.css`. Their painted art (MTG-59) lives in
`public/art/codex/` with a `manifest.json`; `src/lib/codex/manifest.ts` turns it into `--art-*`
CSS variables in `<head>`, and every component draws a CSS fallback for a file the manifest does
not list, so the page never requests missing art. At most 400 KB of art per route (the e2e suite
checks it). `node apps/web/scripts/screenshots.mjs <base-url> [routes…]` writes
`docs/design/screenshots/v2/<route>-<land>.png` against a running dev server. Card art is never
tinted, filtered or blended by a theme — Scryfall's guidelines forbid it, and § 0 says why.

`/camp` is the home page (`/` redirects there): the open or last-saved deck, the newest run, the
ladder's leader, the Arena's quests and "new since last visit", all read through the doors above
(`src/lib/camp/`). The visit is kept in `localStorage`; the rule (file mtimes and a deck's
`updatedAt` against a cutoff that moves after 30 minutes away) is in `src/lib/camp/news.ts`. The
shell's one `MilestoneStage` (`components/codex/milestone.tsx`) is the one big effect: a banner,
the seal and an ember burst when a run finishes, a new pilot leads the ladder or a deck reaches
sixty (`src/lib/camp/milestones.ts`), each once per browser, recorded in `localStorage`, only
announced through its `aria-live` region under reduced motion, with a WebAudio chime that is off
until Camp's switch turns it on. `docs/design/codex.md` § Camp and the milestones has both rules.

Playwright comes from mise (`npm:playwright`), the runner from the app's own `@playwright/test`. If
the browser is missing: `mise exec -- playwright install chromium`.

## The deck builder in pi

The chat deck builder is a pi (pi-coding-agent) extension, `packages/deckbuilder/pi/index.ts`,
which `.pi/extensions/deckbuilder.ts` loads for any `pi` started in the repo once the project is
trusted (`--approve` trusts it for one run):

```bash
mise exec -- pnpm cards build --embed           # the pool
mise exec -- pnpm --filter '@mtg-lab/deckbuilder...' run build   # the builds the extension imports
mise exec -- cargo build --release --bin mtg-engine             # what simulate_deck plays on
mise exec -- pi                                 # /deck new <name>, then ask for cards
mise exec -- pi -e packages/deckbuilder/pi/index.ts   # the same, loaded explicitly
```

Tools: `search_cards`, `get_card`, `deck_add`, `deck_remove`, `deck_show`, and to finish a deck
`deck_stats` (curve to 6+, average mana value, pips against sources per colour, card types, role
counts from `card_tags` once `pnpm cards tag` has run, and a land count — the heuristic is in
`src/tools/stats.ts`), `deck_validate` (`validateDeck`'s errors, plus every card `support.json` does
not call `supported`, by name), `deck_suggest_lands` (a basic split by pips beside the deck's
non-basic lands; it proposes, the model edits) and `deck_export { format: "arena" | "json", name? }`
(writes `data/decks/built/<slug>.txt` or saves `<slug>.json`, and returns the Arena import text
either way; a `name` renames the deck first, so a `-p` run that never typed `/deck new` does not
export `untitled-deck`). Commands `/deck new <name> | load <slug> | show | save [name]` (saves to
`data/decks/built/<slug>.json`); the plan's `deck_save/load` are these commands, not tools. The
session's deck is appended as a `deck` entry after every change and restored from the branch on
`session_start`, so `pi --continue` picks the deck back up.

Two tools close the loop from the chat, both in `src/tools/` like the rest:

- `simulate_deck { games?, starters?, opponents?, pilot? }` (`simulate.ts`) is
  `arena run --allow-partial` in process: the deck goes to `runMatch` in the arena's list form
  against the first `starters` (3) Standard starters in name order, or the ones named, `games` (10)
  each, the greedy pilot on both seats unless `pilot` says `random` or `clef`. Each opponent is
  played on the seed `deckbuilder-<opponent>`, so a re-simulation after an edit meets the same
  shuffles. It streams a line per game through `onUpdate` and returns win rate per opponent, mean
  turns, games that hit the turn limit, the three most-lost matchups and every card the deck (and
  each starter) played without. 30 greedy games take about a second on the release engine. The
  games are written to `data/decks/simulations/<slug>/` (gitignored, rewritten each run,
  `pnpm arena verify` replays them), and the result is appended as a `simulation` entry, so
  `deck_show` and `/deck show` end with a line on the last simulation and whether it was this list
  or an earlier one.
- `compile_missing_cards` (`compile.ts`) lists the deck's cards that are not `supported`, with the
  compiler's reasons from `support.json`. The ones a translation can fix (`not compiled yet`,
  `needs-review`) are written as a list-form deck and exported by the cards CLI's
  `compile --agent-bundles <dir> --deck <file> --force` (run with `node`: inside pi,
  `process.execPath` is pi) to `data/cards/review/bundles/<slug>/` (gitignored); `partial` and
  `unsupported` cards are named as engine gaps, since a new translation cannot fix them. It returns
  the hand-off: a Claude Code session translates the bundles (§ the agent route above),
  `cards ingest <dir>` lands them, and `simulate_deck` plays them — `support.json` is re-read
  whenever it changes, so none of that needs a restart.

Both write under `MTG_LAB_DECKS_ROOT` when it is set, as decks do. `search_cards` and `get_card`
show every card that is not `supported` as `not simulatable yet (<status>)`.

The method lives in the `deck-building` skill, `packages/deckbuilder/pi/skills/deck-building/SKILL.md`:
archetype and win condition → colours → curve targets → roles (the tagger's names, with counts per
archetype) → land count → tune with `deck_stats`/`deck_validate` → simulate, adjust and
re-simulate with `simulate_deck` → export under the deck's name, plus the best-of-one
rules and a worked mono-red example. The extension contributes its own `skills/` dir through
`resources_discover`, so `/skill:deck-building` exists wherever the extension loads, and its
`before_agent_start` hook adds `pi/prompt.ts` to the system prompt as the `<mtg_deckbuilder>`
section: the tool order, and that only Standard-legal, non-UB, engine-`supported` cards are
suggested, owned copies first. Keep the two in step. `MTG_LAB_DECKS_ROOT` moves where decks are
written, as it does for the web app.

The end-to-end check is one `pi -p` run that must leave a legal, sixty-card, mono-red Arena export
behind (`scripts/check-export.ts` reads it back against the pool) and the eight games of the
simulation it asks for (4 against each of 2 starters), which `arena verify` must replay:

```bash
mise exec -- pnpm -C packages/deckbuilder e2e                          # skips, exit 0, with no model
MTG_E2E_MODEL=scripted mise exec -- pnpm -C packages/deckbuilder e2e   # the stand-in, no key, ~7 s
MTG_E2E_MODEL=anthropic/claude-haiku-5-5 mise exec -- pnpm -C packages/deckbuilder e2e
```

It needs the pool with the collection imported (`cards import-collection`) and tagged (`cards tag`),
and an `mtg-engine` build.
With no `MTG_E2E_MODEL` it uses Haiku when `ANTHROPIC_API_KEY` or `ANTHROPIC_OAUTH_TOKEN` is set.
`scripted` starts `scripts/scripted-model/server.ts`, an OpenAI-compatible endpoint that walks the
skill's method by reading each tool result, and stops if the prompt section or the skill did not
reach it, so the stand-in proves the wiring as well as the tools. It also scripts later turns, so
the whole loop runs in the TUI with no key: start `server.ts`, run `pi` with
`MTG_SCRIPTED_MODEL_PORT` set, both `-e` extensions the e2e loads and `--model scripted/scripted`,
ask it to build a deck, then "add 4 Lightning Strike", "compile the missing cards", "simulate 10
games against 3 starters" and "adjust the deck and re-simulate" (the priciest spell out, cheap
creatures in, before and after side by side). The model for real runs is **GPT-5 nano through OpenRouter**
(`OPENROUTER_API_KEY` in the repo's `.env`): on 2026-12-16 it built, simulated and exported a legal
deck for about $0.01, where Grok 4.3 and DeepSeek V4 Flash did the same for $0.2–0.3 and Qwen and
Gemini were excluded by the account's zero-data-retention setting. pi reads the key from the
environment, not from `.env`, so load it first:

```bash
set -a; . ./.env; set +a
mise exec -- pi --model openrouter/openai/gpt-5-nano
MTG_E2E_MODEL=openrouter/openai/gpt-5-nano mise exec -- pnpm -C packages/deckbuilder e2e
```

A Claude Pro/Max login is the alternative: pi's `/login` offers "Anthropic (Claude Pro/Max)", and
takes a `claude setup-token` token as `ANTHROPIC_OAUTH_TOKEN` — but pi warns that third-party
harness use is billed as extra usage per token, not against the plan's limits.

pi replays a resumed session's tool loadout from the transcript, so a `pi --continue` run without the
extension (the project not trusted, no `--approve`) records its tools as removed, and they would stay
off in every later run. The extension re-activates its own tools on `session_start` for that reason;
an extension's tools missing after a resume ("Tool … not found") is this.

`search_cards` runs through `src/retrieval/` when Clef's credentials are there (the repo's
`.env`): Clef reads the query and the open deck into filters (`useDeckContext`, default on) and
orders the top 30 hits, shown as a `fit` column (`rerank: false` turns that off); without
credentials it is the plain hybrid search with a one-line note. `get_card` adds "Pairs well with"
from shared tribes, keywords and mechanic words. `mise exec -- pnpm -C packages/deckbuilder run eval`
measures recall@10 on `eval/retrieval.json` with real Clef calls (a fraction of a cent); it is not
part of `pnpm test`.

The extension file is wiring only. The tools are plain functions in
`packages/deckbuilder/src/tools/`, tested against the fixture pool, that return text plus details
and answer every failure as a sentence rather than a throw. pi runs extensions from source, but the
sibling packages resolve to their `dist/` — cards, arena, pilots and engine-client — which
`pnpm --filter '@mtg-lab/deckbuilder...' run build` rebuilds (the e2e runs it). The pool is found as
the web app finds it: `MTG_LAB_POOL_DB`, otherwise walking up from the working directory.

## Conventions

- **Branches** `feat/MTG-<n>-<slug>` (also `fix`, `refactor`, `chore`, `docs`, `spike`); worktrees
  `mtg-lab-mtg-<n>`. One logical change per commit, and the message says _why_.
- **Tracker** key `MTG`, issues in `~/Documents/Moveseventyeight/003-tracker/issues/mtg-lab/`, driven
  by the `vault-tracker` skill. Update the daily note when an issue is finished.
- **Rust is being learned here.** Every crate's `lib.rs`/`main.rs` carries a `//!` header saying what
  the crate owns and which idiom it leans on; keep that up to date and keep diffs readable for a
  learner. Lints are strict on purpose: `clippy::all` denied, `clippy::pedantic` warned and turned
  into errors by `-D warnings`, `missing_docs`, `unsafe_code` forbidden.
- **TypeScript** is strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, NodeNext).
  Prettier: single quotes, semicolons, trailing commas, 100 columns — same width as rustfmt.
- **Scryfall**: go through `ScryfallClient` (`packages/cards/src/scryfall/client.ts`) — it is the
  only thing in the repo that talks to the API. It sets `User-Agent: mtg-lab/0.1`, leaves 500 ms
  between requests, caches every response under `~/.cache/mtg-lab/scryfall/`, and on a 429 waits out
  double what it asks for, because retrying earlier just re-arms the limit.
- **No Universes Beyond** (sets FIN, SPM, TLA, TMT, TRK) in the Standard benchmark; see
  `data/decks/starters/README.md` for which starter decks qualify.

## Where the design lives

- `docs/plan.md` — the whole project: layout, bridge protocol, packages, phases, verification plan.
- `docs/engine-design.md` — the engine in detail: state, interpreter, layers, DSL, scenario DSL.
- `docs/compiler.md` — the oracle→DSL compiler: the two paths, the cache key, how the structured
  output is wired to the Rust schema, and how to run it live.

Both are the approved spec. Read the relevant section before starting an issue, and change them in
their own commit when a decision changes.
