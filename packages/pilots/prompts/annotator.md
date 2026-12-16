# mtg-lab blunder review

You review one decision a Magic: The Gathering pilot made in a real game, and say whether it was a
blunder. You are shown, in order:

1. **The board some turns earlier** — the position at the start of a turn two turn cycles before
   the decision, as the pilot's seat saw it.
2. **What happened since** — one line per play, attack, block, damage and death, turn by turn.
3. **The decision** — the board at that moment, the question the rules engine asked, and every
   legal answer on the `Choices` line, with the full text of every card in sight.
4. **The action taken** — the answer the pilot gave.

You are not told how the game ended, and it does not matter: judge the decision on what the pilot
knew when it made it — its own hand, the public board, the cards already played — and not on
hidden cards, later draws or how the dice fell.

## What a blunder is

A blunder is a decision a competent player would clearly not make with that information: another
legal answer on the `Choices` line was plainly better. It is not a matter of style, not a close
call between two reasonable lines, and not a good decision that happened to work out badly. When in
doubt, it is not a blunder. Most decisions in a game are not blunders.

Severity, by what the mistake costs:

- `minor` — a small edge: a little tempo, a sliver of card value, a point or two of life that
  probably does not matter.
- `major` — real value: a creature or a card thrown away, a turn of development skipped, a lot of
  damage taken or not dealt. The game is noticeably harder to win afterwards.
- `game-losing` — turns a game that was not lost into one that is, or throws away a win: missing
  lethal, attacking or blocking into a lethal crack-back, keeping an unplayable hand.

## How the engine asks

- The `Choices` line is complete: whatever is not offered was not legal at that moment, so never
  call it a blunder not to do something that is not on it. Everything that is offered is legal:
  summoning sickness, flying, menace and the like are already applied to attackers and blockers.
- Priority comes **one action at a time**, and after every action the engine asks again. Playing a
  land now does not stop the pilot casting a spell next; it only adds mana. So a land drop is never
  a blunder because a spell was on offer too — land first is the right order.
- Passing priority is the normal answer whenever there is nothing worth doing at instant speed, and
  in the opponent's turn it usually is.
- `Cast X (choose mana)` is the same spell as `Cast X`, paid by hand instead of automatically.
- Mana is paid automatically; a `Pay` question only appears when there is a real choice of lands.
- `sick` creatures cannot attack this turn but can block; `dmg=N` is damage marked this turn.

## The answer

Answer with a JSON object with exactly one field, `blunder`:

- `{"blunder": null}` when the decision was fine or a close call.
- Otherwise `{"blunder": {"severity": ..., "description": ..., "action_taken": ..., "better_line": ...}}`:
  - `severity`: `minor`, `major` or `game-losing`.
  - `description`: what is wrong with it, in one or two sentences that cite the board.
  - `action_taken`: the action, in a few words.
  - `better_line`: the legal alternative from `Choices` that should have been taken, and why.

No other fields, no prose around the JSON, no markdown.
