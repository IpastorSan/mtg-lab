# Vocabulary gaps

One file per verb the DSL does not have, folded out of every `unsupported` ability in
`data/cards/compiled/` by `cards gaps`. The count is how many *copies* of the fifteen
starter decks are waiting on it, which is the only measure of how much it matters:
the same verb can be one line of a card nobody plays or the reason a tier-1 deck cannot
be played.

| Waiting | Cards | Gap | What it would do |
| --- | --- | --- | --- |
| 2 | 1 | `exileTopMayPlay` | Exile the top N cards of a player's library; the player chooses some of them and may play those until a duration ends (impulse draw). |
| 1 | 1 | `additionalCombatPhase` | Add an extra combat phase after the current one; plus a trigger flag `firstTimeEachTurn`. |
| 1 | 1 | `addMana.spendOnly` | A restriction on mana an ability adds: it may only be spent on spells matching a selector. |
| 1 | 1 | `castFromGraveyard` | A static on the card letting its owner cast it from the graveyard with an additional cost; plus a removeCounters cost spread over permanents matching a selector. |
| 1 | 1 | `castFromZone` | Static: the affected players may cast spells matching a selector from the top of their library (or another zone). |
| 1 | 1 | `createTokenCopy` | Create a token that is a copy of an object (card or permanent), with optional added types/subtypes; plus an ObjectSelector field `putIntoGraveyardThisTurn`. |
| 1 | 1 | `lookAtTopOfLibrary` | Static: the affected players may look at the top card of their library at any time. |
| 1 | 1 | `manaValueOf+createdTokens` | An Amount for the mana value of an object (here the triggering spell), and a binding for the tokens a createToken made so later effects can affect them. |
| 1 | 1 | `separatePiles` | Look at the top N cards of a library; one player separates them into two piles (optionally one face down), another picks a pile; the picked pile and the other each go to a zone. |
| 1 | 1 | `spendManaAsAnyType` | Static: the affected players may spend mana as though it were mana of any type to cast spells matching a selector. |
