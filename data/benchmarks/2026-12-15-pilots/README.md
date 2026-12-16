# Pilot comparison, 2026-12-16

10 decks (Arcane Aerialists, Cat Attack, Graveyard Gifts, Learn from the Land, Might of the Legion, Morbid Machinations, Path of Power, Reckless Raid, Vampiric Hunger, Wondrous Wizardry), every ordered pair of them for each pair of pilots, seats alternating, the same seeds across pilots. Seed `benchmark`, turn limit 30, cards `7c7b2ceba2c8f013`, $0.3656 in all.

**Partial decks.** Run with `--allow-partial`: cards the engine cannot play yet were dropped, so the decks are not the decks Arena deals, and the numbers compare pilots on these decks rather than measure the decks. Copies dropped: Arcane Aerialists 8, Cat Attack 11, Graveyard Gifts 5, Learn from the Land 9, Might of the Legion 9, Morbid Machinations 17, Path of Power 13, Reckless Raid 15, Vampiric Hunger 10, Wondrous Wizardry 12.

**Incomplete.** 58 match(es) were not played: Clef refused the request with 429: Clef -> 429 : AiError: AiError: you have used up your daily free allocation of 10,000 neurons, please upgrade to Cloudflare's Workers Paid plan if you would like to continue usage. (3770e04a-c9f3-4d86-a98f-03574f1e9d73). `--resume` plays only those.

## Win rate, row pilot against column pilot

|  | greedy | random | clef |
| --- | --- | --- | --- |
| greedy | — | 77.0% | 77.2% |
| random | 20.3% | — | 28.1% |
| clef | 21.7% | 67.2% | — |

Wins over all games, draws in the denominator.

## Pilot pairs

| Pair | Deck pairs | Games per deck pair | Games | W-L-D | Win rate | Mean turns | Turn limit | Failed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| greedy vs random | 90/90 | 10 | 900 | 693-183-22 | 77.0% | 17.3 | 22 | 2 |
| greedy vs clef | 90/90 | 2 | 180 | 139-39-2 | 77.2% | 16.3 | 2 | 0 |
| random vs clef | 32/90 | 2 | 64 | 18-43-3 | 28.1% | 19.0 | 3 | 0 |

W-L-D is from the first pilot’s side. Turn limit: games that ended as a draw at the limit.

## Pilots

| Pilot | Games | Decisions/game | Model calls/game | Mean latency | Cost | Cost/game | Fallbacks | Concessions |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| greedy | 1078 | 216.1 | 0.0 | no model | $0.0000 | $0.0000 | 0 | 0 |
| random | 962 | 214.2 | 0.0 | no model | $0.0000 | $0.0000 | 0 | 0 |
| clef | 244 | 208.8 | 34.2 | 667 ms | $0.3656 | $0.0015 | 0 | 0 |

Decisions count every question a pilot answered, the autopilot’s included; latency is per model call. Fallbacks are decisions a recovery rule answered because the model did not.
