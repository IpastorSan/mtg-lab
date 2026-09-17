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

Two attempts, and no more: the test-driven review loop that escalates to Opus is MTG-23's.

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
