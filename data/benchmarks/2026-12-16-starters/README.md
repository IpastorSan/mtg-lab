# Starter benchmark, 2026-12-16

The first whole-deck benchmark: every Standard-tier starter against all ten, the greedy pilot on both seats, 100 games per matchup (seats alternate in pairs), seed `benchmark-<opponent>`, turn limit 30, cards `3c426833fb07def6`. Nothing was dropped: every deck is 60/60 engine-supported after MTG-27, MTG-28 and MTG-58. Summary only (`--summary-only`), so there are no game files to replay; rerun the command below to get them.

Greedy is a weak, deterministic pilot (play a land, cast the biggest creature, attack when no blocker beats it), so this ranks what greedy can do with each deck, not the decks as a human plays them.

## Win rate over the ten opponents

| Deck | W-L-D | Win rate |
| --- | --- | --- |
| Path of Power | 651-332-17 | 65.1% |
| Arcane Aerialists | 613-353-34 | 61.3% |
| Learn from the Land | 592-377-31 | 59.2% |
| Vampiric Hunger | 545-419-36 | 54.5% |
| Morbid Machinations | 537-447-16 | 53.7% |
| Reckless Raid | 477-506-17 | 47.7% |
| Cat Attack | 411-570-19 | 41.1% |
| Wondrous Wizardry | 385-606-9 | 38.5% |
| Might of the Legion | 343-639-18 | 34.3% |
| Graveyard Gifts | 288-672-40 | 28.8% |

## Matrix: row deck's win rate against the column deck

| | Path of Power | Arcane Aeriali | Learn from the | Vampiric Hunge | Morbid Machina | Reckless Raid | Cat Attack | Wondrous Wizar | Might of the L | Graveyard Gift |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Path of Power | 46% | 52% | 59% | 64% | 60% | 55% | 83% | 71% | 76% | 85% |
| Arcane Aerialists | 37% | 39% | 46% | 58% | 66% | 64% | 73% | 71% | 73% | 86% |
| Learn from the Land | 46% | 36% | 45% | 49% | 52% | 54% | 71% | 76% | 77% | 86% |
| Vampiric Hunger | 40% | 39% | 44% | 52% | 48% | 49% | 76% | 61% | 59% | 77% |
| Morbid Machinations | 41% | 30% | 43% | 54% | 47% | 51% | 68% | 59% | 67% | 77% |
| Reckless Raid | 43% | 35% | 35% | 48% | 35% | 43% | 70% | 59% | 49% | 60% |
| Cat Attack | 25% | 29% | 32% | 28% | 35% | 39% | 53% | 58% | 48% | 64% |
| Wondrous Wizardry | 23% | 19% | 32% | 25% | 37% | 40% | 48% | 45% | 57% | 59% |
| Might of the Legion | 16% | 10% | 25% | 29% | 34% | 34% | 50% | 46% | 44% | 55% |
| Graveyard Gifts | 13% | 15% | 18% | 21% | 24% | 33% | 47% | 33% | 38% | 46% |

Wins over all games, draws in the denominator. Mirror matches are the same deck in both seats, so they say only how much the play/draw and the shuffle matter.

## Reproduce

```bash
mise exec -- cargo build --release --bin mtg-engine
for n in path-of-power arcane-aerialists learn-from-the-land vampiric-hunger morbid-machinations reckless-raid cat-attack wondrous-wizardry might-of-the-legion graveyard-gifts; do
  ./target/release/mtg-engine run-match --deck-a data/decks/starters/$n.json --deck-b starters \
    --pilot greedy --games 100 --cards data/cards/compiled --summary-only --out data/benchmarks/2026-12-16-starters/$n
done
```
