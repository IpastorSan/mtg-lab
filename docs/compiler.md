# The card compiler

Oracle text in, card DSL out. `packages/cards/src/compile/` is the whole of it, and
`cards compile` is the door.

Two paths, and which one a card takes is decided by the card:

- **The fast path** (`fastpath.ts`) compiles a card with no API call when *every* one of its oracle
  lines is either engine keywords, a bare `{T}: Add {X}` mana ability, or a line some other compiled
  card has already had translated. That is 38.9% of the copies in the fifteen starter decks today —
  a basic land, a bear, a 4/4 flier with vigilance. It grows as the corpus does.
- **The model** (`compiler.ts`) takes everything else: `claude-sonnet-5`, adaptive thinking, effort
  `high`, structured output against the engine's own JSON Schema, then validation and one retry.

Everything it writes lands in `data/cards/compiled/` and is committed, and `data/cards/support.json`
is the index the deck builder and the catalogue filter on.

## Running it

```bash
mise exec -- pnpm cards compile --deck data/decks/starters/keep-the-peace.json --dry-run
mise exec -- pnpm cards compile --deck data/decks/starters/keep-the-peace.json
mise exec -- pnpm cards compile --card 'Serra Angel' --card Pacifism
mise exec -- pnpm cards compile --all-missing --limit 50      # the whole pool, in bites
mise exec -- pnpm cards coverage --deck data/decks/starters/keep-the-peace.json
```

| Flag                             | What it does                                                            |
| -------------------------------- | ----------------------------------------------------------------------- |
| `--deck <file>`                  | every distinct card of a deck list                                      |
| `--card <name>`                  | one card; repeatable                                                    |
| `--all-missing [--limit n]`      | every Standard-legal card with no compiled file yet                     |
| `--set <CODE>`                   | every card of the pool printed in one set                               |
| `--agent-bundles <dir>`          | no model: write a bundle per card it would ask about; see below         |
| `--dry-run`                      | say fast path or model per card, and estimate the cost. No API call     |
| `--force`                        | recompile even when the file on disk matches the cache key              |
| `--model <id>`                   | defaults to `claude-sonnet-5`                                           |
| `--source pool\|scryfall-cache`  | where the card facts come from; see below                               |

`--dry-run` builds no client and opens no bridge, so it works before either exists.

## Compiling for real, once there are credentials

There are none on this machine today, and the compiler is written so that this is not a blocker:
a run without a key compiles everything the fast path can take, writes it, says once that the rest
still need the model, and exits 0. Nothing about the LLM path has been exercised against the live
API — only against a stubbed client — so the **first live run should be one card**:

```bash
# 1. A key. Either an environment variable…
export ANTHROPIC_API_KEY=sk-ant-…
#    …or a profile the SDK picks up with no env var at all:
ant auth login && ant auth status

# 2. The bridge, which validates every card the model writes.
mise exec -- cargo build --bin mtg-engine

# 3. The pool, which is gitignored.
mise exec -- pnpm cards build

# 4. One card, and read what comes back.
mise exec -- pnpm cards compile --card 'Cloudkin Seer'
git diff data/cards/compiled

# 5. Then a deck. ~$0.10 per starter deck at Sonnet 5 prices, by the dry run's estimate.
mise exec -- pnpm cards compile --deck data/decks/starters/keep-the-peace.json
```

Every run prints what it cost from the response's `usage`, counting cache writes and cache reads
apart from plain input tokens, because they are billed at about 1.25× and 0.1× of one.

Re-running the same deck costs nothing at all: the compiled card carries the cache key in its
`meta`, and a match is a skip.

## The agent route: Claude Code subagents instead of the API

There is no API key, and the cards are compiled anyway: a Claude Code subagent on the subscription
reads an exported bundle and writes the card by hand, and `cards ingest` holds what it wrote to
exactly what the API route holds a model's answer to. It is a second **transport**, not a second
compiler — the facts, the neighbours, the rules, the validators, the test generator and the
review classification are all the API route's own functions.

```bash
mise exec -- pnpm cards compile --agent-bundles /tmp/wave-1 --deck data/decks/starters/goblins-everywhere.json --dry-run
mise exec -- pnpm cards compile --agent-bundles /tmp/wave-1 --deck data/decks/starters/goblins-everywhere.json
# … a subagent translates every bundle in /tmp/wave-1 …
mise exec -- pnpm cards ingest /tmp/wave-1            # exit 1 while any card is not accepted
mise exec -- pnpm cards ingest /tmp/wave-1 --card molten-ravager--697c851d
```

**Export** (`compile/agent-bundles.ts`) runs the ordinary compile first — the fast path writes what
it can and a card already compiled by either route under the current prompt is skipped — and then
writes, for every card it would have asked the model about:

| File | Once per | What it holds |
| --- | --- | --- |
| `<slug>--<id8>/bundle.md` | card | the API turn's own facts (`cardFacts`: printed facts, numbered oracle lines, MTGA's per-line classification), the oracle text verbatim, the faces, the lines that kept it off the fast path, the rules section of `prompts/compiler.md` verbatim plus the agent's own rules, up to five neighbours picked and rendered exactly as the API turn does, and the `card.json` skeleton to fill in — `key`, `name`, `printed` and `meta` already written, `abilities` empty |
| `VOCABULARY.md` | batch | `prompts/vocabulary.md`, which `prompt.test.ts` gates against `mtg-engine schema --vocabulary` |
| `EXAMPLES.md` | batch | the hand-written cards (`EXAMPLE_CARDS` in `prompt.ts`) the API's system block shows as worked examples |
| `TOKENS.md` | batch | the token catalogue `createToken` names, one row per token |
| `README.md` | batch | the protocol below, and the list of card directories |

`meta` is `{compilerVersion: "agent-p<promptVersion>", schemaVersion, sourceHash}` and no `model`,
because a subagent's model is whatever the session runs on. The prompt version is the API route's,
so an edit to `compiler.md` makes both routes' cards stale at once. The export is deterministic: no
clock and no set order, so the same cards export to the same bytes. A `card.json` already in a
directory survives a re-export; `bundle.md` is rewritten.

**Ingest** (`compile/ingest.ts`) takes every `card.json` and runs, in order: `ajv` (with a first line
naming any `kind` the vocabulary has never heard of, which `ajv` alone buries in a dozen `oneOf`
misses); the check that `key`, `name`, `printed` and `meta` are the bundle's — the one check the API
route never needs, because there the model only writes `abilities`; `text ⊂ oracle`; and the
bridge's `validate_card`. The card written to `data/cards/compiled/` is re-assembled from the card
source, so only `abilities` is ever the subagent's word. Then the review session runs with no
compiler attached: baseline scenarios over `run_scenario`, the four-way classification, the files in
`data/cards/tests/` and `data/cards/review/`, and the verdict into `support.json` — `needs-review` when
a failure is the translation's, otherwise the card's own `supported` or `partial`. A card that is
rejected or `needs-review` gets its reasons — the violations, or each failing scenario with what the
engine said and the scenario JSON — written under `## Last ingest failures` at the end of its
`bundle.md`, replacing the last ones, so the next pass reads them in the bundle. A repair is the
subagent's next pass, not a model call.

### Batches and waves

Hand a subagent **about 25 cards**. A bundle is 1.5–3.5k tokens with its neighbours (the goblins
batch: 6–13 kB each) and `VOCABULARY.md` another ~10k read once, so 25 cards is under 100k tokens
of reading and leaves room for a second pass over the rejects inside one context. It is also a
deck's worth of distinct cards, so a starter deck is one batch.

The protocol in each `README.md`, which the pool-wide compile (MTG-36) follows:

1. The coordinator exports one batch per subagent (`--deck`, `--set` or `--all-missing --limit 25`),
   each into its own directory, and starts the subagents in parallel — one batch each, nothing
   shared but the repository.
2. A subagent reads `VOCABULARY.md`, `EXAMPLES.md` and `TOKENS.md` once, writes a `card.json` for
   every bundle (a line it cannot express is `unsupported` with a `proposal`, never a skipped card),
   and runs `cards ingest <dir>`.
3. It fixes what ingest appended to each rejected or `needs-review` bundle and runs ingest again,
   until it exits 0 or a card has failed three passes, which it leaves and names in its report.
4. The coordinator ingests every directory once more on the merged tree — `support.json` and the
   corpus are shared state, so the last word on them is a sequential run — runs `cards gaps` over the
   proposals, and commits the wave. The next wave is exported **after** that commit, so its
   neighbours include everything the last wave compiled.

What translating the first bundles by hand turned up: "When this creature enters" and "When this
creature dies" cannot be said exactly — an `ObjectSelector` has no field for the source itself, so
only "this creature *or another* you control" is expressible — and a spell that scries stopped its
cast scenario at an `arrangeCards` question the baseline generator did not answer. The generator now
answers it (see "Testing a card" below), but the engine's scenario runner still refuses a scripted
`arrangeCards`, so such a card's scenario is still `test-wrong` and uncommitted until it does.

## How it is wired

**The structured-output schema is the engine's.** `output_config.format` takes a raw JSON Schema —
`{type: "json_schema", schema}` — and the schema handed over is built at runtime from what
`mtg-engine schema` exported into `packages/engine-client/src/generated/schema.json`: `cardDef`'s
`abilities` property verbatim, its 31 `$defs` carried across whole, wrapped in the `notes` and
`confidence` the compiler also wants. A verb added in Rust therefore reaches the model as soon as
`pnpm engine-client gen-types` is re-run, and there is no second copy of the DSL to keep in step.
The zod path (`zodOutputFormat`) is deliberately **not** used: mirroring 172 variants in zod would be
that second copy.

The cost of the raw path is that the SDK cannot type what comes back — `parsed_output` is typed
`null` unless the format carries a `parse` function — so the answer is parsed in `compiler.ts` and
checked before any field of it is read.

**Validation is three checks in widening circles**, and everything they find goes back to the model
in one message:

1. `ajv` against the same committed schema, in process — catches a hallucinated `kind` without a
   round trip.
2. Every ability's `text` is part of the card's printed oracle text. `carddsl::validate` leaves this
   one to the compiler on purpose, because only the compiler knows how the text was split into
   lines; it is the cheapest catch there is for a model translating a card it half-remembers.
3. `validate_card` over the bridge — the engine's own serde types and its cross-field rules.

Two attempts, and no more: a card that still does not validate is a card for a person. What happens
*after* it validates — whether the card does what its text says — is the review loop below.

**The prompt is split so it caches.** `packages/cards/prompts/compiler.md` plus
`packages/cards/prompts/vocabulary.md` plus the worked examples read from
`engine/crates/carddsl/examples/` make one system block — about 12,000
tokens, byte-identical for every card in a run, marked `cache_control` — and the per-card facts and
its few-shot neighbours ride in the user turn. The neighbours are there rather than in the system
block precisely because they grow: a growing system block caches nothing.

`prompts/vocabulary.md` is a **committed copy** of what `mtg-engine schema --vocabulary` prints.
`prompt.test.ts` builds the engine and compares the two byte for byte, so the copy cannot quietly
stop being true. Regenerate it with:

```bash
mise exec -- ./target/debug/mtg-engine schema --vocabulary > packages/cards/prompts/vocabulary.md
```

**The cache key** is `sha256(sourceHash, schemaVersion, promptVersion, model)`, and every one of
those lives in the compiled card's own `meta` — the prompt version inside `compilerVersion`, which
reads `fastpath` or `llm-p1-caa45e7e`. That last part is a revision number plus a hash of the
rendered system prompt, so an edit to `compiler.md` that nobody remembered to bump for still
recompiles every card rather than leaving them reading as current under a contract that no longer
exists. There is no manifest, because a manifest could only get out of step with the files it
describes. `sourceHash` covers exactly the card facts the model is shown and
**not** the few-shot neighbours: those grow as the run goes, and hashing them would invalidate every
card in a deck on every card in a deck.

**Where the facts come from** is a `CardSource` (`source.ts`). `--source pool` is `data/cards.sqlite`
with the Scryfall cache chained behind it, because a starter deck plays cards that are not
Standard-legal and are therefore not in the pool at all — 73 of the 269. The pool is the better
source where it has an answer: it alone carries MTGA's per-line classification of the rules text,
which is the strongest hint the prompt can carry about the *shape* of a line.
`--source scryfall-cache` is the cache alone, for a machine with no pool database.

## Testing a card, and what a failing test means

A compile that validates is a compile whose *shape* is right. Whether the card does what its text
says is a different question, and the only thing that answers it is playing the card. A test is a
scenario — `carddsl::Scenario`, the same JSON the engine's own rules corpus is written in — so it is
a value the compiler can write, the bridge can run, and a human can read in a diff. `packages/cards/src/compile/tests/` is
the whole of it, and `cards test` is the door.

Three kinds of test live in `data/cards/tests/`, told apart by their **file name**, one scenario per
file:

| File | Written by | What it asserts |
| --- | --- | --- |
| `<slug>--<id8>.baseline.test.json` | `baseline.ts`, no model | The card can be cast for exactly the mana it prints, it lands where its type says, a permanent arrives with its printed power and toughness and keywords, every target it asks for is on offer, an activated ability pays and resolves, a land enters tapped or untapped as it says and makes every colour it claims, and a counterspell counters. |
| `<slug>--<id8>.llm[-n].test.json` | `claude-sonnet-5`, `behaviour.ts` | Two to four scenarios that would fail if any compiled ability said something the oracle text does not. |
| `<slug>--<id8>.human[-n].test.json` | a person | A regression somebody wrote by hand. Never written and never overwritten by anything in this package. |

Provenance is in the **name** rather than in the file because `carddsl::Scenario` denies unknown
fields: a `source` key inside the scenario would make `mtg-engine test-cards` refuse its own tests,
and `test-cards` is how a scenario is run from the shell. The name costs nothing — the first part is
the compiled card's own file name, so a card and its tests sort together — and it is what makes
"never overwrite a human test" a rule about a file name rather than about a field somebody has to
remember to set.

The baseline generator is deliberately dumb about effects. It cannot know that "destroy target
creature" means the bear ends up in the graveyard; that is what the behaviour tests are for and what
a human regression is for. It asserts the card's own printed facts, on a **canonical board** built
from the cards the engine has loaded — the compiled basics for mana, a creature or two to point an
effect at — and it **refuses to write a scenario it cannot support**: a card whose target has to be
an artifact, or whose cost a scenario cannot pay, is skipped with the reason recorded rather than
guessed at, because a scenario that fails for the generator's reasons would read as the card being
wrong.

Some questions come up while the spell or ability resolves, and `engine::testing::auto_answer`
leaves them to the scenario on purpose. The generator answers three of them the least eventful way,
with explicit steps rather than a wider auto-answer, and writes what it assumed into the scenario's
**name** (the only free text a `carddsl::Scenario` has): a scry or a surveil keeps every card where
it was (`decide arrangeCards` with no `ids`), a `may` is declined (`decide yesNo`, `yes: false`), and
`{X}` is 1, answered by the `cast` step itself because it is asked as the spell is cast, not as it
resolves. Since `resolveStack` cannot stop half-way and a `decide` answers only the pending question,
such a scenario resolves with two `pass` steps — both seats passing in succession, CR 117.4 — and
then the `decide` steps in resolution order:

```json
"name": "Storm Strike is cast for its printed cost and resolves (assuming scry keeps the order, nothing to the bottom)",
"steps": [
  { "kind": "cast", "card": "card", "targets": ["foe"] },
  { "kind": "pass" }, { "kind": "pass" },
  { "kind": "decide", "decision": "arrangeCards" },
  { "kind": "resolveStack" }
]
```

A question nested under an `if`, a `forEach`, a `repeat` or an `unlessPays` is asked a number of
times only the game knows, so that scenario is skipped with the reason. A `decide` the runner cannot
play — it met a different question, or the runner cannot script that kind — is `test-wrong`.

## The review loop

`compile` tests every card it writes, and a card whose tests fail goes back to the model:

1. **Run.** Every generated scenario goes over the bridge's `run_scenario`, which is a pure function
   of the request and the card index — no game is opened — so a thousand scenarios cost a thousand
   lines on one `serve` process.
2. **Classify.** A failure is not automatically the compiler's fault, and the four verdicts send it
   four different ways. `card-compile-wrong` (a claim the card makes that does not hold) goes back to
   the model. `test-wrong` (a board the index cannot build, a target the engine never offered, a
   question no step answers) is *this package's* mistake and never a reason to spend a request.
   `vocabulary-gap` (the card already carries an `unsupported` line) belongs in `data/cards/gaps/`.
   `engine-bug` means the engine failed the fixture canary — two `fixture:`-only scenarios run at the
   start of every session — and then nothing in the run is the card's fault and no card is marked.
3. **Repair.** A failure that is the card's goes back as `{previousOutput, failingTests, engineErrors}`
   — the abilities it wrote, the scenarios that failed and what the engine said — twice more at most.
   **Every repair is `claude-opus-5` at effort `xhigh`**: the expensive model is spent only on the
   cards Sonnet got wrong, which is the whole reason Sonnet goes first.

A card that still fails after three compiles is `needs-review` in `support.json` — the deck builder
filters on that file, and a card whose behaviour is wrong must not read as playable — and gets a
report at `data/cards/review/<slug>--<id8>.md`: the oracle text, the abilities, the failing scenario,
and which of the four verdicts it came to. The report is removed when a later run comes out clean, so
the directory is the current list of cards waiting for a person.

A card ends in one of three states, and every summary — `compile`, `ingest`, `cards test` — counts
them apart: `supported`; `partial`, a card that records an `unsupported` line and whose only
failures, if any, are `vocabulary-gap` — accepted, waiting on the engine rather than on a person,
and its failing scenario is not committed; and `needs-review`, a translation that does not hold.
A card left with no committed scenario at all — everything skipped, or dropped as `test-wrong` or
`vocabulary-gap` — keeps its status, but `ingest` puts the generator's reasons on its row (`none
committed — …`) and counts it apart (`N with no committed scenario`), so a `supported` that was never
played is never read as one that was.

Lands, mana and spells that target spells get scenarios of their own:

- **A land** is played from hand and expected untapped, or tapped when the card carries a static
  `entersTapped` on itself; a conditional one asserts neither, since the condition turns on a board
  the scenario does not build.
- **A land's mana ability** is never an `activate` step — the engine does not offer one as an action,
  because paying a cost is what activates it (CR 605.1b). It is spent the way the rules spend it
  instead: for every colour a `{T}`-only mana ability's `addMana` names (both halves of `"{W/U}"`),
  the land is the only source on the board and a *probe* is cast — the first compiled creature that
  costs exactly one mana of that colour and carries nothing but keywords and activated abilities.
  A land that made the wrong colour leaves the cast never on offer. A colour with no probe is skipped.
- **A spell that targets a spell** (`zone: stack`) gets the opponent's spell to point at: seat 1 is
  the active player and casts a probe, which stays on the stack while seat 0 casts the card at it.
  A probe is a creature spell, so it meets "target creature spell" and "target spell"; a selector that
  asks for more is skipped. When the card `counter`s that target the probe is expected in its owner's
  graveyard; a counter the opponent may pay off (`unlessPays`) is skipped, since seat 1's answer
  cannot be scripted.

Two things `docs/plan.md` asks for that the generator does not write, and why:

- **A fizzle scenario.** The only way a scenario can move a permanent off the battlefield is to cast
  something else at it, and for a spell whose whole effect is on the target that left, the final
  state is identical whether it resolved or did nothing at all — so a generated "and it fizzles"
  would pass either way. The other half is generated (the cast names one choice per `TargetSpec`, and
  the engine refuses a choice it never offered). The rule itself is pinned in the engine's own corpus,
  `engine/crates/engine/tests/rules/fizzling.rs`.
- **A mana ability on anything but a land.** A creature's or an artifact's is not spent by a
  scenario of its own; it is exercised by the cast scenario of every card that needs its mana.

## Coverage, gaps, and what the compiler is worth

Each of these is a question the compiler leaves open, answered off committed data:

```bash
mise exec -- pnpm cards test [--deck <file> …] [--card <name> …] [--standard] [--write] [--repair]
mise exec -- pnpm cards coverage --standard [--detail] [--json]
mise exec -- pnpm cards gaps [--dry-run] [--json]
mise exec -- pnpm cards eval [--dir <dir>] [--limit n] [--no-tests] [--json]
```

`test` is the review loop over cards that are already compiled, and it is what a machine with no
credentials can still run: it plays each card's generated tests, writes the tests and the verdicts
with `--write`, and repairs with `--repair` if there is a key. A re-run is free — a card's tests are a
pure function of its compiled file — which is what makes them worth committing.

`coverage` joins `support.json` to a deck and reports the four verdicts by card and by copy, with the
missing vocabulary weighted by how many copies of that deck are waiting on it. Cards **and** copies,
because they disagree by design: a deck plays four copies of a card it cannot play.

`gaps` is the per-verb view of the same thing: every `unsupported` ability in `data/cards/compiled/`,
folded by its proposal's name into one file per verb in `data/cards/gaps/`, plus a README table. It is
the input to an M4 issue list rather than a build product, so it is committed.

`eval` measures the compiler against the **hand-verified** cards — the engine's own examples, which a
person wrote and which every Rust test already loads — reporting two numbers: exact match (the
abilities the compiler wrote are the ones a human wrote, field for field) and test pass rate (how many
of the card's scenarios hold, which is the number that matters for a new card, where there is no
hand-written answer to compare with). Both are grouped by the `compilerVersion` in each compiled
card's `meta`, because the question an eval is asked is almost always "is this prompt better than the
last one". It needs 30 hand-verified cards and has the 9 the engine ships, so it says so: copying the
compiled output into the set would make the number meaningless.
