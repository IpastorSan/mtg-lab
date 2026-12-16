---
name: deck-building
description: The method for building a 60-card MTG Arena Standard best-of-one deck with the deck builder's tools — archetype, colours, curve, roles, lands, tuning, simulation, export. Use whenever the user asks for a deck, or to change or finish one.
---

# Building a Standard Bo1 deck

Work through the steps in order. Each ends with something to tell the user or a tool result to read;
do not reach for `deck_add` before steps 1 and 2 are settled.

## The cards you may use

- **Standard-legal, never Universes Beyond.** The pool is Standard already; sets FIN, SPM, TLA, TRK and
  TMT are Universes Beyond and are left out of the benchmark. `deck_validate` refuses both.
- **Engine-supported.** The `sim` column of `search_cards` must read `supported`; anything else
  reads `not simulatable yet (<status>)`, and `simulate_deck` plays the deck without it. Take a
  `partial` card only when no supported card fills its role, and tell the user its games are
  played without it. Never add one that is `not compiled yet` or `needs-review`.
- **Owned first, wildcards second.** Search with `ownedOnly: true` first and build from what the
  user has. Reach for an unowned card (its `owned` column names the wildcard it costs, such as
  `0 (rare wc)`) only when it is clearly better than every owned option for the slot, and prefer
  common and uncommon wildcards to rare and mythic ones. Copies beyond those owned are wildcards
  too: count them.

## 1. Archetype and win condition

Settle what the deck does before picking a card: **aggro** (cheap creatures and burn, wins by turn
5 or 6), **midrange** (efficient threats and answers, wins in the middle turns), **control**
(answers, sweepers and card draw, wins late with a few finishers), or tempo and combo when the user
asks for one. Name the win condition in one sentence ("go wide with goblins and burn the last
points"). If the user gave an archetype, use it; if not, ask one question or pick the one their
collection supports.

## 2. Colours and mana

One colour is the most consistent; two is the most a deck should want without the dual lands to
match. Pick colours from the archetype and from what is owned (`search_cards` with `colors` and
`ownedOnly: true`). In a two-colour deck keep the second colour's pips light, above all in the one-
and two-drops.

## 3. Curve targets

Copies of non-land cards by mana value, for 60 cards:

| Mana value | Aggro | Midrange | Control |
| ---------- | ----- | -------- | ------- |
| 1          | 8–14  | 0–4      | 0–4     |
| 2          | 10–14 | 8–10     | 6–10    |
| 3          | 6–10  | 8–10     | 6–8     |
| 4          | 2–6   | 6–8      | 4–6     |
| 5          | 0–2   | 3–4      | 2–4     |
| 6+         | 0     | 0–2      | 1–3     |
| Average    | ≤ 2.3 | 2.8–3.3  | 3.0–3.6 |

Search one slot of the curve at a time (`maxManaValue`, `types`) rather than with one broad query.

## 4. Roles to fill

`deck_stats` counts these roles from the pool's tags, copies counted:

| Role                  | Aggro | Midrange | Control |
| --------------------- | ----- | -------- | ------- |
| `threat`              | 20–28 | 14–18    | 2–6     |
| `removal-creature`    | 4–10  | 6–10     | 8–12    |
| `removal-noncreature` | 0–4   | 2–4      | 2–4     |
| `sweeper`             | 0     | 0–2      | 3–5     |
| `counterspell`        | 0     | 0–4      | 4–8     |
| `card-advantage`      | 0–4   | 4–6      | 6–10    |
| `finisher`            | 0–2   | 3–6      | 3–5     |
| `ramp`                | 0     | 0–4      | 0–4     |

The other roles — `token-maker`, `anthem`, `lifegain-payoff`, `combat-trick`, `protection`,
`utility-land` — are synergy, not quota: play them when the plan calls for them (`anthem` beside
`token-maker` in a go-wide deck), never to fill a slot. A card can fill two roles; burn that hits
any target is `removal-creature` and reach at once.

Add the spells with `deck_add`, four copies of the cards the plan leans on and fewer of the rest,
then run `deck_stats` and hold its curve and roles against the two tables.

## 5. Land count

`deck_stats` suggests a land count from the average mana value (24 at 3.0, two more or fewer per
point, kept within 20–27): about 21–22 for aggro, 23–25 for midrange, 25–27 for control. Take its
number, run `deck_suggest_lands` for the basic split by pips, and add the lands with `deck_add`.
Spells and lands together make exactly 60.

## 6. Tune

Run `deck_stats` and `deck_validate` and fix what they show:

- a curve slot outside its range, or a role short of its count: swap the weakest card for one that
  fills it;
- a colour whose pips outrun its sources: more lands of that colour, or fewer of its pips;
- every `deck_validate` error (size, copies, legality, Universes Beyond), and every card it lists as
  not simulatable that a supported card could replace.

Repeat until `deck_validate` says **Legal for Standard** and every card can be simulated.

## 7. Simulate before you export

`simulate_deck` plays the deck against starter decks in the rules engine — 10 games against each of
the first 3 Standard starters by default, a greedy pilot on both sides, a few seconds — and returns
the win rate per opponent, the mean game length, the games that ran into the turn limit and the
three matchups it lost most.

- Read the most-lost matchups against the plan: an aggro deck losing long games to fliers wants
  reach or removal for them; one running into the turn limit is not closing games.
- Make one change at a time with `deck_add`/`deck_remove`, keep the deck at sixty and legal, and
  simulate again: every run uses the same opponents and seeds, so two runs compare.
- When it says the deck played without cards the engine cannot simulate yet, the numbers are for a
  smaller deck. If the user wants those cards, `compile_missing_cards` exports what can be compiled
  and returns the steps (a Claude Code session translates them): give the user those steps as they
  are. Otherwise swap them for supported cards.
- The greedy pilot is a fixed, simple player, not a good one: treat the numbers as a comparison
  between versions of the deck, not as the deck's real win rate.

## 8. Export

`deck_export` with `format: "arena"` and the deck's `name` writes the import text under that name
and returns it. Show it to the user in a code block, with the last simulation's overall line, the
wildcards still to spend by rarity and one line on how the deck wins.

## Best-of-one

- **No sideboard.** Every answer has to be in the main deck, so prefer flexible ones (damage to any
  target, removal that also hits artifacts or enchantments) to narrow hate.
- **The hand smoother.** Arena deals a best-of-one opening hand from two candidates and keeps the
  one whose land count is closer to the deck's land ratio. Hands are steadier than in best-of-three,
  which rewards proactive decks and an honest land count; it does not make cutting lands below the
  table safe.
- **Speed pays.** Nobody sideboards against it, so aggro and tempo gain the most; slow, reactive
  decks need more card advantage to be worth it.

## Worked example: mono-red aggro from the collection

1. Aggro, mono-red: cheap creatures, then burn to finish. One colour, so the mana is all Mountains.
2. `search_cards` for red creatures at mana value 1, 2, 3 and 4, and for red instants that deal
   damage, each with `colors: "R"` and `ownedOnly: true`; keep the rows whose `sim` is `supported`.
3. Add owned copies along the curve:

   | MV  | Cards                                                                       | Copies |
   | --- | --------------------------------------------------------------------------- | ------ |
   | 1   | 4 Ghitu Lavarunner, 3 Fanatical Firebrand, 4 Shock, 4 Burst Lightning       | 15     |
   | 2   | 4 Axgard Cavalry, 3 Courageous Goblin, 1 Searslicer Goblin, 2 Dragon Fodder | 10     |
   | 3   | 4 Goblin Boarders, 2 Giant Cindermaw                                        | 6      |
   | 4   | 3 Krenko, Mob Boss, 3 Battlesong Berserker, 1 Skyraker Giant                | 7      |

4. `deck_stats`: 38 spells averaging 2.1, about 30 `threat` and 8 `removal-creature` copies, inside
   the aggro ranges, and a suggestion of 22 lands. 38 + 22 = 60.
5. `deck_suggest_lands` proposes 22 Mountain; `deck_add` them.
6. `deck_validate`: legal, and every card can be simulated. Nothing to tune.
7. `simulate_deck`: the games it loses are the long ones against the fliers deck. Trade a
   Battlesong Berserker for a fourth Fanatical Firebrand to lower the curve, simulate again with the
   same arguments, and keep the version that won more.
8. `deck_export { format: "arena", name: "Mono-Red Aggro" }`, then the text, the simulation's
   overall line, "no wildcards needed", and "curve out with cheap attackers, burn blockers early and
   the opponent's face late".
