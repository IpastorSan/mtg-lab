# mtg-lab

A deck builder and an agent benchmark for **MTG Arena Standard**. A chat agent
with RAG over the Standard card pool turns a strategy conversation into a legal
60-card deck; a rules engine written from scratch in Rust then plays that deck
against the Arena starter decks, with LLM pilots making the decisions.

This is early. The spec is in [`docs/plan.md`](docs/plan.md). The engine design
is in [`docs/engine-design.md`](docs/engine-design.md). Neither is implemented
end-to-end yet.

## Status

Phase 0 (monorepo, toolchain, starter lists) is in. Milestone M0 of the card DSL
is in: Rust types, JSON Schema export, strict validation, and a handful of
worked cards. The TypeScript packages are placeholders. The engine does not yet
play a game.

| Piece                                     | Today                              |
| ----------------------------------------- | ---------------------------------- |
| `engine/crates/carddsl`                   | v0 types, schema, `validate`       |
| `mtg-engine schema` / `validate-card`     | works                              |
| `mtg-engine serve` / `run-match` / `fuzz` | stub (exit 2)                      |
| `packages/*`                              | scaffold only                      |
| `apps/web`                                | not started (Phase 4)              |
| Starter decks                             | 15 lists in `data/decks/starters/` |

## Why two languages

Rust owns the rules. TypeScript owns data, LLMs, and agents. They meet at three
seams and nowhere else:

1. **Card DSL JSON** under `data/cards/compiled/`. Rust exports the schema
   (`mtg-engine schema`); TypeScript will generate cards that conform to it.
2. **A JSON-RPC 2.0 bridge** over stdin/stdout (one message per line, LF-only).
3. **Result / replay JSON** written in the same shape by both arenas.

Rust never calls an LLM. TypeScript never implements rules.

We read XMage, Forge, and [mage-bench](https://github.com/GregorStocks/mage-bench);
we do not copy them. The engine is in Rust because learning Rust is part of the
point, so the crates are documented for someone still learning the language.

## Format

Standard constructed, best-of-one, 1v1. **No Universes Beyond** (sets FIN, SPM,
TLA, TMT). The benchmark is the Arena starter decks that are fully
Standard-legal and non-UB; today that is 10 of the 15. See
[`data/decks/starters/README.md`](data/decks/starters/README.md).

Cards are compiled from oracle text into a closed effect DSL, not hand-scripted
one-by-one. The pool grows on demand, starting with those starters.

## Layout

```
engine/crates/carddsl     serde types of the card DSL, schema, validation
engine/crates/engine      rules engine (state, advance, layers, combat, SBAs)
engine/crates/arena       native match runner (scripted pilots, rayon, fuzz)
engine/crates/bridge      `mtg-engine` binary: JSON-RPC + CLI
packages/engine-client    typed client; types from the exported schema
packages/cards            MTGA DB + Scryfall → sqlite; oracle → DSL compiler
packages/pilots           PlayerAgent: LLM pilots, autopilot, renderer
packages/arena            benchmark orchestrator over bridge workers
packages/deckbuilder      RAG, deck model, pi extension, Arena export
apps/web                  Next.js UI — Phase 4, does not exist yet
data/decks/starters/      the 15 Arena starter lists (committed)
```

## Toolchain

Node 26, pnpm 12, and Rust stable are pinned in `mise.toml`. Run every
node/pnpm/cargo command through `mise exec --` from inside this repo.

```bash
mise exec -- pnpm install
mise exec -- cargo test --workspace
mise exec -- cargo run -p bridge -- schema
mise exec -- cargo run -p bridge -- validate-card engine/crates/carddsl/examples/pacifism.json
```

Gates, once the rest of the tree exists: `pnpm run typecheck`, `lint`, `test`,
`build`, `format:check`, plus `cargo clippy --workspace --all-targets -- -D warnings`
and `cargo fmt --all -- --check`.

## Legal

> mtg-lab is unofficial Fan Content permitted under the
> [Wizards of the Coast Fan Content Policy](https://company.wizards.com/en/legal/fancontentpolicy).
> Not approved/endorsed by Wizards. Portions of the materials used are
> property of Wizards of the Coast. ©Wizards of the Coast LLC.

**Magic: The Gathering** and **MTG Arena** are trademarks of Wizards of
the Coast LLC. This project is **not affiliated with, endorsed by, or
sponsored by** Wizards of the Coast or Hasbro. No Wizards trademarks,
logos, mana symbols, or card art assets are distributed in this
repository. Card names, oracle text, and related metadata that appear in
example JSON and starter lists are Wizards intellectual property used
under the Fan Content Policy quoted above. Runtime card data is read from
the user's own MTG Arena install and from [Scryfall](https://scryfall.com/docs/api).

Downstream users of Scryfall data and images must follow
[Scryfall's guidelines](https://scryfall.com/docs/api) (don't modify or crop
card images, don't obscure artist credits, don't imply Scryfall endorsement,
don't paywall Scryfall data).
