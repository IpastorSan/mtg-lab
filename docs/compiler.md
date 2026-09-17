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
`packages/cards/prompts/vocabulary.md` plus five worked examples read from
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
| `<slug>--<id8>.baseline.test.json` | `baseline.ts`, no model | The card can be cast for exactly the mana it prints, it lands where its type says, a permanent arrives with its printed power and toughness and keywords, every target it asks for is on offer, and an activated ability pays and resolves. |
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

Two things `docs/plan.md` asks for that the generator does not write, and why:

- **A fizzle scenario.** The only way a scenario can move a permanent off the battlefield is to cast
  something else at it, and for a spell whose whole effect is on the target that left, the final
  state is identical whether it resolved or did nothing at all — so a generated "and it fizzles"
  would pass either way. The other half is generated (the cast names one choice per `TargetSpec`, and
  the engine refuses a choice it never offered). The rule itself is pinned in the engine's own corpus,
  `engine/crates/engine/tests/rules/fizzling.rs`.
- **A mana ability.** The engine never offers one as an action — paying a cost is what activates one
  (CR 605.1b) — so there is no `activate` step that could take it. It is exercised by the cast
  scenario of every card that needs its mana.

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
