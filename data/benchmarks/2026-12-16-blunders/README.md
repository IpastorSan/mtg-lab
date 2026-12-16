# Blunder review and one prompt revision, 2026-12-16

The first blunder annotation (MTG-29). It covers three runs, all on the same five Standard starters
(Path of Power, Arcane Aerialists, Cat Attack, Reckless Raid, Vampiric Hunger). Each run is every
ordered pair of those decks, one game per pair, so 20 games. All three use seed `blunders`, turn
limit 30 and cards `3c426833fb07def6`, and every deck is whole (60/60 supported).

The reviewer is `openai/gpt-5-nano` through OpenRouter, rubric `1-2a84e94f`
(`packages/pilots/prompts/annotator.md`). It saw up to 10 pilot decisions per game, spread evenly
over the game. Only the decisions the pilot made itself were reviewed; the autopilot's answers were
left out. Each directory has the comparison table (`README.md`), its `summary.json` with the blunder
index under `blunders`, and `annotations.md`, which lists every major and game-losing blunder. The
game files and their `game-<i>.annotations.json` are gitignored.

## Blunder rates per pilot

| Run | Pilot | Reviewed | Minor | Major | Game-losing | Blunders/100 | Major+/100 | Review cost |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `greedy-vs-random` | greedy | 196 | 25 | 35 | 0 | 30.61 | 17.86 | $0.56 |
| `llm-v1` | llm, prompt 1 | 199 | 26 | 33 | 0 | 29.65 | 16.58 | $0.51 |
| `llm-v2` | llm, prompt 2 | 200 | 30 | 35 | 1 | 33.00 | 18.00 | $0.55 |

`random` is never reviewed: a coin flip has no blunders to learn from.

There are no Clef numbers. The Clef games from `2026-12-15-pilots` were recorded on card set
`7c7b2ceba2c8f013`. No commit has that set (the benchmark's own commit has `6da8e4cc208983cd`), so
those games no longer replay. Fresh Clef games were refused, because Cloudflare's free 10,000
neurons for the day were already spent. To get Clef numbers on another day, run
`arena compare --pilots greedy,clef` with the command below, then `arena annotate`.

## The tuning loop: prompt 1 → prompt 2

The `llm` pilot is `LlmAgent` on `openrouter/openai/gpt-5-nano` with low reasoning effort. It played
greedy in 20 games, before and after one revision of `packages/pilots/prompts/pilot.md`.
`PROMPT_REVISION` went from 1 to 2. Both runs use the same seeds.

| | Prompt 1 (`llm-v1`) | Prompt 2 (`llm-v2`) |
| --- | --- | --- |
| W-L-D against greedy | 5-14-1 | 9-10-1 |
| Win rate | 25.0% | 45.0% |
| Mulligans taken (20 games) | 41 | 25 |
| Games with 4+ mulligans | 6 | 3 |
| Blunders per 100 reviewed decisions | 29.65 | 33.00 |
| Major + game-losing per 100 | 16.58 | 18.00 |
| Major mulligan blunders / mulligans reviewed | 6 / 28 | 4 / 13 |
| Pilot cost (20 games) | $0.29 | $0.35 |

**What the first review found.** The pilot's worst habit was the mulligan. It sent back 14 of 20
opening hands, and six of them went down to three cards or fewer. Each time it reasoned "no
untapped lands, nothing castable this turn". That reading comes from the `Untapped lands: 0` that
the board line prints before any land can be in play. The review also caught buffs put on the
opponent's creatures: Angelic Destiny on their Healer's Hawk, Bulk Up on their Perforating Artist.

**The revision** was one change to the prompt with two parts. The mulligan section now says that
`Untapped lands: 0` means nothing before the game starts, that a hand is judged by the lands in it,
and that any seven with two to five lands is a keep. The target section now says that a buff goes on
your own creature and removal on theirs.

**What happened.** The pilot mulliganed far less: 25 mulligans instead of 41. Its win rate against
greedy went from 25% to 45%. The blunder index did not fall; it went up slightly, from 29.65 to
33.00 per 100. The difference is well inside the noise. There are about 200 reviewed decisions per
run, and moving the rate by 3.35 points takes about 7 more blunders. The reviewer is also a cheap
model that sometimes gets things wrong. For example, it twice called an offered attack with a
summoning-sick creature illegal, even though the rubric says that everything offered is legal.
Fewer mulligans also means fewer of the easy mulligan decisions get reviewed, so the reviewed sample
shifts toward the harder decisions in combat and the main phase. So the revision clearly fixed the
habit it was aimed at and played better. Whether it lowered the blunder rate per decision cannot be
measured at 20 games with this reviewer. A larger sample, or a stronger reviewer on the same
decisions, is what would answer that.

## Choosing the reviewer

Every candidate reviewed the same 10 greedy decisions, all with the tightened rubric:

| Model | Valid JSON | Cost per decision | Verdicts |
| --- | --- | --- | --- |
| `openai/gpt-5-nano` (medium reasoning) | 10/10 | $0.0029 | 1 major. It matches Grok's. |
| `openai/gpt-5-nano` (`--effort low`) | 10/10 | $0.0006 | 2 minor. It flags a land played before a spell and misses the major. |
| `x-ai/grok-4.3` | 10/10 | $0.0051 | 1 minor and 1 major. Both are sound. |
| `openai/gpt-5-mini` | 10/10 | $0.0062 | 6, including a land played before a spell, which the rubric says is correct. |

Nano at its default reasoning effort is the cheapest model that passes, so it is the default.
Qwen and Gemini were not tried, because the account's zero-data-retention setting excludes them.

## Commands

```bash
D=data/decks/starters
DECKS=$D/path-of-power.json,$D/arcane-aerialists.json,$D/cat-attack.json,$D/reckless-raid.json,$D/vampiric-hunger.json
OUT=data/benchmarks/2026-12-16-blunders
pnpm arena compare --decks $DECKS --pilots greedy,random --games 1 --seed blunders --out $OUT/greedy-vs-random
pnpm arena annotate $OUT/greedy-vs-random --sample 10 --max-cost 0.8
pnpm arena compare --decks $DECKS --pilots llm,greedy --games 1 --seed blunders --max-cost 0.8 --out $OUT/llm-v1
pnpm arena annotate $OUT/llm-v1 --pilot llm --sample 10 --max-cost 0.8 --concurrency 16
# prompt revision 2, then the same two commands into $OUT/llm-v2
```

The OpenRouter key spent $2.46 on this issue in all. That covers the sanity check, the three
reviews, the two pilot runs, and an aborted first `llm-v1` run, which was restarted after an illegal
trample assignment ended one of its games.
