# Vocabulary gaps

One file per verb the DSL does not have, folded out of every `unsupported` ability in
`data/cards/compiled/` by `cards gaps`. The count is how many *copies* of the fifteen
starter decks are waiting on it, which is the only measure of how much it matters:
the same verb can be one line of a card nobody plays or the reason a tier-1 deck cannot
be played.

| Waiting | Cards | Gap | What it would do |
| --- | --- | --- | --- |
| 12 | 6 | `anyOf` | An ObjectSelector field holding alternative selectors, any one of which may match, plus a supertypes field. |
| 12 | 15 | `modal` | A spell or ability whose controller chooses one (or more) of several listed modes as it is put on the stack; each mode carries its own targets and effects. |
| 8 | 1 | `dealDamage.source` | An optional source on dealDamage so another object deals the damage, with its lifelink, deathtouch and colour (one-sided fight, CR 120.3). |
| 5 | 2 | `costChoice` | A Cost variant offering alternatives, one of which the player pays. |
| 5 | 2 | `selfCostModification` | A cost change that applies to the card itself while it is being cast, gated by a condition. |
| 4 | 1 | `activationLimit` | Limit how many times an activated ability may be activated over the game (or per turn). |
| 4 | 1 | `affinity` | Keyword: this spell costs {1} less for each permanent matching the selector its caster controls. |
| 4 | 2 | `createReplacement` | An effect that sets up a replacement on a named object for a duration ("if that creature would die this turn, exile it instead"), plus TargetSpec.upTo for the optional Equipment target. |
| 4 | 1 | `dealsDamage.toPlayer+ObjectSelector.is` | A selector field matching one named object ("is": {"kind": "equipped"}) and a dealsDamage flag restricting it to damage dealt to a player. |
| 4 | 1 | `dealsDamageTo` | A field on dealsDamage/dealtDamage saying what was hit: a player, an object, or either. |
| 4 | 2 | `excludingTypes` | ObjectSelector field listing card types the object must not have, for 'nonland', 'noncreature' and the like. |
| 4 | 2 | `grantAbility.scope` | Validate and run an ability granted by grantAbility in the scope of the object that gains it, so its self, triggered captures and zones refer to that permanent. |
| 3 | 2 | `cantBeCountered` | Static that works on the stack: this spell can't be countered by spells or abilities. |
| 3 | 1 | `doesntUntap` | StaticEffect: the affected permanents don't untap during their controller's untap step (CR 502.3). |
| 3 | 2 | `flashback` | Keyword: the card may be cast from its owner's graveyard for the given cost, and is exiled instead of going anywhere else afterwards. |
| 3 | 2 | `prowess` | Keyword: whenever you cast a noncreature spell, this creature gets +1/+1 until end of turn. |
| 3 | 2 | `SacrificeCost.chosen` | A sacrifice cost paid with any permanent matching the selector the player picks, the chosen one readable by the effects. |
| 2 | 1 | `activated.zones` | Let an activated ability name the zones it can be activated from, as triggered abilities do. |
| 2 | 1 | `castingCost` | An ability kind carrying additional costs paid as a permanent spell is cast. |
| 2 | 1 | `defenderOf` | A Ref to the player, planeswalker or battle a given attacking creature is attacking. |
| 2 | 1 | `enchantedBySelf` | ObjectSelector field matching the permanent the source Aura or Equipment is attached to, read with last-known information when it dies. |
| 2 | 1 | `excludingKeywords` | ObjectSelector field listing keywords the object must not have, for "without flying" and the like. |
| 2 | 1 | `exileTopMayPlay` | Exile the top N cards of a player's library; the player chooses some of them and may play those until a duration ends (impulse draw). |
| 2 | 1 | `mayPay` | An effect that asks a player whether to pay a cost and runs its effects only if they did. |
| 2 | 3 | `modes` | A spell or ability with modes, each its own targets and effects, of which the caster chooses N as it is cast (CR 700.2). |
| 2 | 1 | `ObjectSelector.excludingSubtypes` | A selector field listing subtypes the object must not have, for "non-Bear", "non-Human" and the like. |
| 2 | 1 | `reflexiveTrigger` | An effect that, when the preceding effects happened, puts a triggered ability with its own targets on the stack ("When you do, …", CR 603.12). |
| 2 | 1 | `revealUntil` | Reveal cards from the top of a player's library until one matching a selector is revealed; put that one in a zone and the rest on the bottom in a random order. |
| 2 | 1 | `TargetSpec.upTo` | A target spec that lets the player choose between zero and N distinct objects matching a selector, read back with forEach over the chosen targets. |
| 2 | 1 | `toughnessOf` | An Amount reading an object's current (or last-known) toughness, the mirror of powerOf. |
| 2 | 1 | `wouldDealDamage` | A replacement event for damage an object is about to deal, so "prevent all combat damage dealt by this creature" can be said. |
| 1 | 1 | `additionalCombatPhase` | Add an extra combat phase after the current one; plus a trigger flag `firstTimeEachTurn`. |
| 1 | 1 | `addMana.spendOnly` | A restriction on mana an ability adds: it may only be spent on spells matching a selector. |
| 1 | 1 | `castFromGraveyard` | A static on the card letting its owner cast it from the graveyard with an additional cost; plus a removeCounters cost spread over permanents matching a selector. |
| 1 | 1 | `castFromZone` | Static: the affected players may cast spells matching a selector from the top of their library (or another zone). |
| 1 | 1 | `createTokenCopy` | Create a token that is a copy of an object (card or permanent), with optional added types/subtypes; plus an ObjectSelector field `putIntoGraveyardThisTurn`. |
| 1 | 1 | `dealsDamage.noncombatToPlayer` | Let dealsDamage filter on noncombat damage only and on the player who was dealt it. |
| 1 | 1 | `hexproofFrom` | Keyword or cantBeTargeted option: can't be the target of opponents' spells/abilities matching a selector. |
| 1 | 2 | `incubationCounter` | Add "incubation" to CounterKind so effects and costs can put and remove incubation counters. |
| 1 | 1 | `lookAtTop` | Look at the top N cards of a player's library, let them choose up to M matching a selector and move them to a zone, and put the rest on the bottom in a random order. |
| 1 | 1 | `lookAtTopOfLibrary` | Static: the affected players may look at the top card of their library at any time. |
| 1 | 1 | `manaValueOf+createdTokens` | An Amount for the mana value of an object (here the triggering spell), and a binding for the tokens a createToken made so later effects can affect them. |
| 1 | 1 | `separatePiles` | Look at the top N cards of a library; one player separates them into two piles (optionally one face down), another picks a pile; the picked pile and the other each go to a zone. |
| 1 | 1 | `spendManaAsAnyType` | Static: the affected players may spend mana as though it were mana of any type to cast spells matching a selector. |
