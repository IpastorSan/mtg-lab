# Green Stompy vs the Standard starters — 2026-09-17

The first run of `packages/arena` (MTG-26): what it was, what it came to, and what it is not.

```bash
pnpm arena run --deck data/benchmarks/2026-09-17-green-stompy/deck.json \
  --vs starters --games 20 --pilot greedy --opponent-pilot greedy --allow-partial --parallelism 8
```

Seed `benchmark`, turn limit 30, 200 games in 6.5 s of wall clock on eight workers, **$0.00** — no
model was called. The run is deterministic: the same command on the same cards plays the same games.

## What it came to

| Opponent             | W-L-D   | Win rate | Mean turns | Cards the engine could play | Decisions |
| -------------------- | ------- | -------- | ---------- | --------------------------- | --------- |
| Arcane Aerialists    | 12-0-8  | 60%      | 30.0       | 21 of 60                    | 10,040    |
| Cat Attack           | 20-0-0  | 100%     | 26.6       | 19 of 60                    | 8,747     |
| Graveyard Gifts      | 20-0-0  | 100%     | 22.6       | 17 of 60                    | 7,387     |
| Learn from the Land  | 0-0-20  | 0%       | 30.0       | 24 of 60                    | 10,220    |
| Might of the Legion  | 7-0-13  | 35%      | 30.0       | 21 of 60                    | 10,115    |
| Morbid Machinations  | 20-0-0  | 100%     | 24.6       | 18 of 60                    | 8,084     |
| Path of Power        | 20-0-0  | 100%     | 28.4       | 20 of 60                    | 9,376     |
| Reckless Raid        | 20-0-0  | 100%     | 22.6       | 17 of 60                    | 7,404     |
| Vampiric Hunger      | 11-0-9  | 55%      | 30.0       | 21 of 60                    | 10,055    |
| Wondrous Wizardry    | 20-0-0  | 100%     | 26.6       | 19 of 60                    | 8,747     |
| **all (10)**         | **150-0-50** | **75%** |            |                             | **90,175** |

Every one of the 200 game files replays to the same game:

```bash
pnpm arena verify data/benchmarks/2026-09-17-green-stompy   # 200/200
```

## What this is not

- **No LLM was flying.** There is no `ANTHROPIC_API_KEY` on the machine this ran on, so both seats
  were `greedy` — the TS arena's placeholder for the Rust pilot in MTG-35. The pilot a benchmark is
  *for*, `--pilot haiku`, needs a key; that part of MTG-26's acceptance criteria is unmet.
- **The opponents are partial decks.** The compiler has reached 17–24 of each starter's 60 cards, so
  `--allow-partial` dropped the rest — `support-report.json` beside each summary names every card
  that went, and the run prints `PARTIAL DECKS` under its table. Green Stompy itself is whole:
  `stripped: []`, 60 cards, every one compiled and supported.
- **So 150-0-50 is a smoke test and not a deck result.** It says the orchestrator spawns workers,
  seats pilots, writes games that replay and adds the numbers up. It says nothing about how strong
  the deck is, and the numbers would change completely against whole decks: the 50 are turn-limit
  *draws*, not losses — no game was lost, which is what a 60-card deck against a 17-card one looks
  like.

## The first real benchmark

```bash
# 1. compile what the opponents are missing (needs credentials; see docs/compiler.md)
pnpm cards compile --deck data/decks/starters/goblins-everywhere.json

# 2. the same run, with a model on both sides and nothing dropped
pnpm arena run --deck data/benchmarks/2026-09-17-green-stompy/deck.json \
  --vs starters --games 20 --pilot haiku --opponent-pilot haiku
```

`pnpm arena run` refuses a deck that is not whole — that is what `--allow-partial` overrides, and a
run without it will say which cards are missing and who has to compile them.

## What is committed

`run.json` (the whole run), one `summary.json` and one `support-report.json` per opponent, and
`deck.json` (the subject deck, so the command above is reproducible from this directory alone). The
`game-*.json` files — 28 MB of every event and every decision — are gitignored; they are what
`pnpm arena verify` reads, and the run regenerates them.
