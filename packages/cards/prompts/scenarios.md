# Writing a scenario

A scenario is a board, some moves, and what should be true afterwards. The engine builds the board
directly — nothing is cast to get a permanent onto it — so a test about an Aura does not have to
draft one first. Everything is JSON, `kind` is the tag, and every key is camelCase.

```json
{
  "name": "Pacifism keeps the creature it enchants out of combat",
  "card": "<the oracle id of the card under test>",
  "setup": {
    "players": [
      {
        "battlefield": [
          { "card": "<a creature's key>", "label": "bear" },
          { "card": "<pacifism's key>", "label": "aura", "attachedTo": "bear" }
        ]
      },
      {}
    ]
  },
  "steps": [{ "kind": "passUntil", "phase": "declareAttackers" }],
  "expect": [{ "kind": "canAttack", "card": "bear", "can": false }]
}
```

## Naming things

`setup.players` is a list of exactly two seats: seat 0 is the player the scenario is written from,
and it is their turn unless `active` says otherwise. A card is placed by its **key** — the key of
the card under test is the one in the `card` field of this request, and every card key you may use
is on the compiled card in front of you.

Give a placement a `label` and refer to it by that label from then on. Without a label a card is
named by its key, which only works while there is exactly one of it on the board. **Label anything
you will name twice or cast twice**: an unlabelled card that appears in two places is refused.

## Setup

```json
{
  "turn": 1, // optional; the first turn when absent
  "active": 0, // optional; seat 0 when absent
  "phase": "precombatMain", // optional; the first main phase when absent
  "players": [
    // two seats, in order
    {
      "life": 20, // optional; the game's starting life when absent
      "hand": [{ "card": "<key>", "label": "spell" }],
      "battlefield": [{ "card": "<key>", "label": "bear", "tapped": false }],
      "graveyard": [],
      "library": []
    },
    {}
  ]
}
```

A placement is `{card, label?, tapped?, summoningSick?, token?, counters?[{counter, count}],
attachedTo?}`. A permanent is settled in as if it had been there since before the game: untapped
and **not** summoning sick, so it can attack the turn the scenario starts on. `attachedTo` names
the label of the permanent an Aura or Equipment is on, and that permanent must be placed first.

`phase` is one of `untap`, `upkeep`, `draw`, `precombatMain`, `beginningOfCombat`,
`declareAttackers`, `declareBlockers`, `firstStrikeDamage`, `combatDamage`, `endOfCombat`,
`postcombatMain`, `endStep`, `cleanup`.

## Steps

A step is an instruction to the pilot, not a decision on the wire. `cast` turns into the four or
five questions CR 601 makes the engine ask.

| Step                                                                     | What it does                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{"kind":"cast","card":"spell","targets":["bear"],"x":2,"kicked":false}` | Cast from hand, letting the auto-tapper pay. `targets` is one entry per target the spell asks for, in order; a label or `"player:1"` for a seat. `x` is required by a spell with `{X}`, `kicked` opts into an optional additional cost. |
| `{"kind":"activate","card":"elf","ability":0,"targets":["bear"]}`        | Activate the card's ability number `ability`, counting its `abilities` from 0.                                                                                                                                                          |
| `{"kind":"playLand","card":"forest"}`                                    | Play a land from hand.                                                                                                                                                                                                                  |
| `{"kind":"pass"}`                                                        | Pass priority once.                                                                                                                                                                                                                     |
| `{"kind":"passUntil","phase":"declareAttackers"}`                        | Pass until the game reaches that step.                                                                                                                                                                                                  |
| `{"kind":"attack","attackers":[{"attacker":"bear","defender":1}]}`       | Declare attackers.                                                                                                                                                                                                                      |
| `{"kind":"block","blocks":[{"blocker":"wall","attacker":"bear"}]}`       | Declare blockers.                                                                                                                                                                                                                       |
| `{"kind":"decide","decision":"yesNo","yes":true}`                        | Answer whatever is pending by hand: `ids`, `option`, `yes`, `value` or `assign`. Use it only when a scenario has to make a real choice — a mode, a `may`, a divided damage assignment.                                                  |
| `{"kind":"resolveStack"}`                                                | Pass until the stack is empty, which is how a spell resolves.                                                                                                                                                                           |
| `{"kind":"endTurn"}`                                                     | Play on to the next turn's first main phase.                                                                                                                                                                                            |

## Expectations

Every expectation is checked against the final state, and all of them are checked, so one scenario
reports everything that went wrong.

| Expectation                                                                  | Meaning                                                                                                                                                              |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{"kind":"zone","card":"bear","zone":"graveyard"}`                           | Where a card is. Omit `zone` for "it has stopped existing", which is where a token goes.                                                                             |
| `{"kind":"life","player":1,"value":18}`                                      | A player's life total.                                                                                                                                               |
| `{"kind":"pt","card":"bear","power":3,"toughness":3}`                        | Power and toughness after layers.                                                                                                                                    |
| `{"kind":"counters","card":"bear","counter":"+1/+1","count":2}`              | Counters on a permanent.                                                                                                                                             |
| `{"kind":"tapped","card":"bear","tapped":true}`                              | Whether a permanent is tapped.                                                                                                                                       |
| `{"kind":"hasKeyword","card":"bear","keyword":{"kind":"flying"},"has":true}` | Whether a permanent has a keyword, after layers. A parameterised keyword spells its parameter too, e.g. `{"kind":"protection","from":{"kind":"color","color":"R"}}`. |
| `{"kind":"tokens","player":0,"token":"token:food","count":1}`                | How many tokens a player controls; omit `token` to count all of them.                                                                                                |
| `{"kind":"handSize","player":0,"count":7}`                                   | Cards in hand.                                                                                                                                                       |
| `{"kind":"stackEmpty"}`                                                      | The stack is empty.                                                                                                                                                  |
| `{"kind":"winner","player":0}`                                               | Who won; omit `player` for a draw.                                                                                                                                   |
| `{"kind":"canAttack","card":"bear","can":false}`                             | Whether the pending declare-attackers question offers this creature. Get there with `passUntil`, `declareAttackers`.                                                 |
| `{"kind":"canBlock","card":"wall","attacker":"bear","can":true}`             | Whether the pending declare-blockers question offers this pair. Get there with an `attack` step.                                                                     |
| `{"kind":"legalTargets","targets":["bear","player:1"]}`                      | **Every** legal choice the pending targeting question offers, by label. Cast the spell and name no targets to get there.                                             |

## What the runner answers for you, and what it will not

Passing priority, keeping a hand, attacking with nothing, the cleanup discard and which lands pay a
cost are answered automatically. **Anything else stops the run**: a scenario that meets a target, a
mode or a `may` it did not account for fails saying which question it was. So name every target a
spell asks for, and add a `decide` step for every other real choice the card creates.

A scenario that fails is a result; a scenario the engine cannot read at all is refused, and that is
what happens when a step `kind` does not exist, a key is not loaded, or a label is used twice.
