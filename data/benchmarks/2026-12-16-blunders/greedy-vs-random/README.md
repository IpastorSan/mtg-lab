# Pilot comparison, 2026-12-16

5 decks (Path of Power, Arcane Aerialists, Cat Attack, Reckless Raid, Vampiric Hunger), every ordered pair of them for each pair of pilots, seats alternating, the same seeds across pilots. Seed `blunders`, turn limit 30, cards `3c426833fb07def6`, $0.0000 in all.

## Win rate, row pilot against column pilot

|  | greedy | random |
| --- | --- | --- |
| greedy | — | 80.0% |
| random | 20.0% | — |

Wins over all games, draws in the denominator.

## Pilot pairs

| Pair | Deck pairs | Games per deck pair | Games | W-L-D | Win rate | Mean turns | Turn limit | Failed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| greedy vs random | 20/20 | 1 | 20 | 16-4-0 | 80.0% | 16.4 | 0 | 0 |

W-L-D is from the first pilot’s side. Turn limit: games that ended as a draw at the limit.

## Pilots

| Pilot | Games | Decisions/game | Model calls/game | Mean latency | Cost | Cost/game | Fallbacks | Concessions |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| greedy | 20 | 203.1 | 0.0 | no model | $0.0000 | $0.0000 | 0 | 0 |
| random | 20 | 198.7 | 0.0 | no model | $0.0000 | $0.0000 | 0 | 0 |

Decisions count every question a pilot answered, the autopilot’s included; latency is per model call. Fallbacks are decisions a recovery rule answered because the model did not.
