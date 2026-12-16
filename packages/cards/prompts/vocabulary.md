# Card DSL vocabulary

Schema version 2. Generated from the exported JSON Schema by `mtg-engine schema --vocabulary`; the source of every line below is a `///` comment in `engine/crates/carddsl`. Do not edit by hand.

## Ability

One ability of a card.

Every variant carries the oracle `text` it was compiled from. That is what makes a mis-compiled card reviewable: the text and its translation sit next to each other in the file.

### `keyword`

A keyword the engine implements itself.

- `keyword`: `Keyword` — The keyword, with its parameter where it has one.
- `text`: `string` — The oracle line, e.g. `"Flying"`.

### `spell`

What an instant or sorcery does when it resolves.

- `additionalCosts?`: list of `Cost` — Costs paid on top of the mana cost, such as "as an additional cost, discard a card".
- `effects`: list of `Effect` — What happens on resolution, in order; `[]` when `modal` says it instead.
- `modal?`: `Modal` — The modes, for a spell that says "choose one —". Its own `targets` and `effects` are then empty, and every mode carries its own.
- `targets?`: list of `TargetSpec` — The choices made as the spell is cast.
- `text`: `string` — The oracle text this was compiled from.

### `activated`

An ability a player can activate by paying its cost.

- `costs`: list of `Cost` — What activating it costs.
- `effects`: list of `Effect` — What happens on resolution, in order; `[]` when `modal` says it instead.
- `isManaAbility?`: `boolean` — Whether it is a mana ability — one that produces mana, targets nothing and therefore never uses the stack (CR 605).
- `limit?`: `ActivationLimit` — "Activate only once", "activate only once each turn" (CR 602.5b): how often this object may activate it. A new object — one that changed zones — starts counting again.
- `modal?`: `Modal` — The modes, for an ability that says "choose one —", as on a spell.
- `targets?`: list of `TargetSpec` — The choices made as it is activated.
- `text`: `string` — The oracle text this was compiled from.
- `zones?`: list of `Zone` — The zones it can be activated from, when that is not the battlefield: `["graveyard"]` for "return this card from your graveyard to the battlefield" (CR 602.1).

### `triggered`

An ability that triggers on an event.

- `condition?`: `Condition` — When set, the event only triggers it while this holds.
- `effects`: list of `Effect` — What happens on resolution, in order; `[]` when `modal` says it instead.
- `firstTimeEachTurn?`: `boolean` — "For the first time each turn": it triggers at most once per turn for each object it is on, however often the event happens.
- `interveningIf?`: `Condition` — When set, it is re-checked on resolution and the ability does nothing if it no longer holds (CR 603.4).
- `modal?`: `Modal` — The modes, for a trigger that says "choose one —", chosen as it goes on the stack (CR 603.3c), as on a spell.
- `on`: `TriggerEvent` — The event it watches for.
- `optional?`: `boolean` — Whether its controller may decline it ("you may draw a card").
- `targets?`: list of `TargetSpec` — The choices made as it goes on the stack.
- `text`: `string` — The oracle text this was compiled from.
- `zones?`: list of `Zone` — The zones the source triggers from; the battlefield when absent. This is what makes a dies-trigger work: the ability has to be watching from the battlefield *and* still be read off the card once it is in the graveyard, so such a card lists both (CR 603.6d, and the look-back the engine's event pipeline does for leave-the-battlefield triggers).

### `static`

A rule that applies while the source is where it applies from.

- `condition?`: `Condition` — When set, the rule applies only while this holds.
- `effect`: `StaticEffect` — The rule it imposes.
- `text`: `string` — The oracle text this was compiled from.

### `replacement`

An ability that replaces an event with another.

- `condition?`: `Condition` — When set, it only applies while this holds.
- `event`: `ReplacementEvent` — The event it watches for.
- `replaceWith`: `ReplaceWith` — What happens instead.
- `text`: `string` — The oracle text this was compiled from.

### `castingCost`

"As an additional cost to cast this spell, …" on a permanent card, which has no `spell` ability to carry `additionalCosts` (CR 601.2f).

- `costs`: list of `Cost` — What has to be paid besides the mana cost.
- `text`: `string` — The oracle line.

### `unsupported`

Text the compiler could not express in this DSL.

- `proposal?`: `Proposal` — What would be needed to support it.
- `reason`: `string` — Why, in one line: which verb or shape was missing.
- `text`: `string` — The oracle text that could not be compiled.

## Effect

One thing that happens when an ability resolves.

### `dealDamage`

Deal damage to a creature, a player, a planeswalker or a battle.

- `amount`: `Amount` — How much.
- `source?`: `Ref` — The object that deals it, when that is not the source of the ability: "that creature deals damage equal to its power to target creature" is a one-sided fight. Its lifelink, deathtouch and controller are what count (CR 120.3), and when it is no longer there no damage is dealt.
- `target`: `Ref` — What is dealt damage.

### `destroy`

Destroy a permanent. Indestructible and regeneration are the engine's problem.

- `target`: `Ref` — What is destroyed.

### `tap`

Tap a permanent.

- `target`: `Ref` — What is tapped.

### `untap`

Untap a permanent.

- `target`: `Ref` — What is untapped.

### `fight`

Two creatures deal damage equal to their power to each other (CR 701.13).

- `first`: `Ref` — The creature on this side, usually the source.
- `second`: `Ref` — The creature on the other side.

### `preventDamage`

Prevent damage that would be dealt (CR 615).

- `amount?`: `Amount` — How much damage is prevented; absent prevents all of it.
- `duration`: `Duration` — How long the shield lasts.
- `target`: `Ref` — Who or what is being protected.

### `counter`

Counter a spell or ability on the stack (CR 701.5).

- `target`: `Ref` — The spell or ability being countered.
- `unlessPays?`: list of `Cost` — A cost its controller may pay to keep it ("unless its controller pays {3}").

### `exile`

Exile an object, optionally until something brings it back.

- `target`: `Ref` — What is exiled.
- `until?`: `Delay` — When it comes back; absent exiles it for good.

### `returnToHand`

Put an object into its owner's hand.

- `target`: `Ref` — What is returned.

### `putOntoBattlefield`

Put an object onto the battlefield from wherever it is.

- `controller?`: `Ref` — Who controls it; its owner when absent.
- `counters?`: `EntryCounters` — Counters it arrives with: "with a +1/+1 counter on it".
- `tapped?`: `boolean` — Whether it arrives tapped.
- `target`: `Ref` — What arrives.

### `sacrifice`

Its controller sacrifices it (CR 701.17).

- `target`: `Ref` — What is sacrificed.

### `attach`

Attach an Aura or an Equipment to something (CR 701.3).

- `attachment?`: `Ref` — The Aura or Equipment being moved; the source when absent.
- `to`: `Ref` — What it becomes attached to.

### `searchLibrary`

Search a library for cards, then shuffle it (CR 701.19).

- `count`: `Amount` — How many cards may be found.
- `player`: `Ref` — Whose library is searched.
- `selector`: `ObjectSelector` — What may be found.
- `tapped?`: `boolean` — Whether what was found arrives tapped, when it goes to the battlefield.
- `to`: `Zone` — Where what was found goes.

### `exileTopMayPlay`

Exile the top cards of a library; the player chooses some of them and may play those for a while ("impulse draw").

- `choose?`: `Amount` — How many of them may be played; all of them when absent.
- `count`: `Amount` — How many cards are exiled.
- `duration`: `Duration` — How long they may be played for.
- `player`: `Ref` — Whose library, and who may play the chosen cards.

### `revealUntil`

Reveal cards from the top of a library until one matches; that one goes to a zone and the rest to the bottom in a random order.

- `player`: `Ref` — Whose library.
- `selector`: `ObjectSelector` — What the revealing stops at.
- `to`: `Zone` — Where that card goes.

### `lookAtTop`

Look at the top cards of a library, take up to some that match to a zone, and put the rest on the bottom in a random order.

- `count`: `Amount` — How many cards are looked at.
- `player`: `Ref` — Whose library.
- `selector`: `ObjectSelector` — What may be taken from among them.
- `to`: `Zone` — Where what is taken goes.
- `upTo`: `Amount` — How many may be taken, at most; the player may take fewer.

### `separatePiles`

Look at the top cards of a library, split them into two piles, and let a player pick one; each pile goes to its own zone.

- `chooser`: `Ref` — Who chooses a pile.
- `chosenTo`: `Zone` — Where the chosen pile goes.
- `count`: `Amount` — How many cards are looked at.
- `faceDown?`: `boolean` — Whether one of the piles is face down, so the chooser does not see it.
- `otherTo`: `Zone` — Where the other pile goes.
- `player`: `Ref` — Whose library, and who separates its top cards.

### `createToken`

Create token copies of a token definition.

- `bind?`: `any` — The name the tokens just made are bound to inside `effects`, read as [`crate::selector::Ref::Var`]: the "they" in "They gain haste until end of turn".
- `controller`: `Ref` — Who gets them.
- `count`: `Amount` — How many.
- `effects?`: list of `Effect` — What happens with them bound.
- `tapped?`: `boolean` — Whether they arrive tapped.
- `token`: `string` — The key of the token definition, e.g. `"token:food"`. Tokens are hand-written [`crate::card::CardDef`]s in `data/tokens/`, not something the compiler invents, so that "a Food token" means exactly one thing across every card that makes one.

### `createTokenCopy`

Create a token that is a copy of an object (CR 707.2), with exceptions.

- `addSubtypes?`: list of `string` — Subtypes the copy has in addition to the original's, e.g. `"Nightmare"`.
- `controller`: `Ref` — Who gets the token.
- `of`: `Ref` — What is copied.

### `draw`

A player draws cards.

- `amount`: `Amount` — How much, or how many.
- `player`: `Ref` — Who it happens to.

### `discard`

A player discards cards.

- `amount`: `Amount` — How many cards.
- `atRandom?`: `boolean` — Whether the cards are chosen at random rather than by the player.
- `player`: `Ref` — Who discards.

### `mill`

A player puts cards from the top of their library into their graveyard.

- `amount`: `Amount` — How much, or how many.
- `player`: `Ref` — Who it happens to.

### `gainLife`

A player gains life.

- `amount`: `Amount` — How much, or how many.
- `player`: `Ref` — Who it happens to.

### `loseLife`

A player loses life.

- `amount`: `Amount` — How much, or how many.
- `player`: `Ref` — Who it happens to.

### `scry`

Look at the top cards and put any of them on the bottom (CR 701.18).

- `amount`: `Amount` — How much, or how many.
- `player`: `Ref` — Who it happens to.

### `surveil`

Look at the top cards and put any of them in the graveyard (CR 701.44).

- `amount`: `Amount` — How much, or how many.
- `player`: `Ref` — Who it happens to.

### `addMana`

Add mana to a player's pool.

- `mana`: `string` — What is added, in Scryfall symbol notation, e.g. `"{G}{G}"` or `"{C}"`. "One mana of any color" is the five-way hybrid `"{W/U/B/R/G}"`, which is the symbol set's own way of writing a choice between colours — a Treasure token says exactly that. Spelling it as a symbol rather than as a flag keeps every mana an ability can produce in one string the parser already has to read.
- `player`: `Ref` — Whose pool it goes in.
- `spendOnly?`: `ObjectSelector` — "Spend this mana only to cast an Angel spell": the spells it may pay for (CR 106.6). Only on a mana ability, which the engine taps while it pays for a spell; matched against the spell wherever it is cast from.

### `pumpPt`

Change power and toughness for a while.

- `duration`: `Duration` — How long it lasts.
- `power`: `Amount` — Power change; negative shrinks.
- `target`: `Ref` — What is pumped.
- `toughness`: `Amount` — Toughness change; negative shrinks.

### `setPt`

Set power and toughness to fixed values for a while.

- `duration`: `Duration` — How long it lasts.
- `power`: `Amount` — Its new power.
- `target`: `Ref` — What is being set.
- `toughness`: `Amount` — Its new toughness.

### `gainKeyword`

Grant keyword abilities for a while.

- `duration`: `Duration` — How long it lasts.
- `keywords`: list of `Keyword` — The keywords it gains.
- `target`: `Ref` — What gains them.

### `grantAbility`

Grant a whole ability for a while.

- `ability`: `Ability` — The ability it gains.
- `duration`: `Duration` — How long it lasts.
- `target`: `Ref` — What gains it.

### `loseAllAbilities`

Remove every ability an object has (CR 613.1f, layer 6).

- `duration`: `Duration` — How long it lasts.
- `target`: `Ref` — What loses them.

### `addType`

Add card types, e.g. "becomes a creature in addition to its other types".

- `duration`: `Duration` — How long it lasts.
- `subtypes?`: list of `string` — Subtypes it gains at the same time, e.g. `"Elemental"`.
- `target`: `Ref` — What gains them.
- `types`: list of `CardType` — The card types it gains, in addition to the ones it has.

### `cantAttack`

The affected creature can't attack for a while.

- `duration`: `Duration` — How long for.
- `target`: `Ref` — Who is stopped.

### `cantBlock`

The affected creature can't block for a while.

- `duration`: `Duration` — How long for.
- `target`: `Ref` — Who is stopped.

### `cantBeBlocked`

The affected creature can't be blocked for a while.

- `duration`: `Duration` — How long for.
- `target`: `Ref` — Who is stopped.

### `addCounters`

Put counters on an object.

- `amount`: `Amount` — How many.
- `counter`: `CounterKind` — Which kind.
- `target`: `Ref` — What gets them.

### `removeCounters`

Take counters off an object.

- `amount`: `Amount` — How many.
- `counter`: `CounterKind` — Which kind.
- `target`: `Ref` — What loses them.

### `gainControl`

A player gains control of a permanent (CR 613.1c, layer 2).

- `controller`: `Ref` — Who gains control of it.
- `duration`: `Duration` — How long for.
- `target`: `Ref` — What changes hands.

### `if`

Branch on a condition.

- `condition`: `Condition` — What decides the branch.
- `otherwise?`: list of `Effect` — What happens when it does not; nothing when absent.
- `then`: list of `Effect` — What happens when it holds.

### `forEach`

Run the same effects once per matching object, bound to a variable.

- `bind`: `string` — The name each object is bound to inside `effects`, read as [`crate::selector::Ref::Var`].
- `effects`: list of `Effect` — What happens for each of them.
- `selector`: `ObjectSelector` — What to iterate over.

### `let`

Bind a value to a name the rest of the ability can read.

- `amount`: `Amount` — What it is bound to.
- `effects`: list of `Effect` — What happens with it bound.
- `name`: `string` — The name, read as [`crate::amount::Amount::Var`].

### `choose`

Ask a player to choose objects, and bind what they chose.

- `bind`: `string` — The name their choice is bound to, read as [`crate::selector::Ref::Var`].
- `count`: `Amount` — How many they choose.
- `effects`: list of `Effect` — What happens with it bound.
- `player`: `Ref` — Who chooses.
- `selector`: `ObjectSelector` — What they may choose from.

### `may`

Ask a player whether to do this at all ("you may …").

- `effects`: list of `Effect` — What happens if they say yes.
- `player?`: `Ref` — Who is asked; the controller when absent.
- `prompt`: `string` — The question, as a renderer would show it.

### `repeat`

Run the same effects a number of times.

- `effects`: list of `Effect` — What happens each time.
- `times`: `Amount` — How many times.

### `delayedTrigger`

Set up something that happens later ("at the beginning of the next end step, …").

- `effects`: list of `Effect` — What happens then.
- `when`: `Delay` — When it goes off.

### `unlessPays`

Do this unless a player pays a cost.

- `cost`: list of `Cost` — What it would cost them.
- `effects`: list of `Effect` — What happens if they do not pay, for `unlessPays`; if they do, for `mayPay`.
- `player`: `Ref` — Who may pay.

### `mayPay`

A player may pay a cost; if they do, this happens ("you may pay {R}. If you do, …"). Same shape as `unlessPays`, the other way round.

- `cost`: list of `Cost` — What it would cost them.
- `effects`: list of `Effect` — What happens if they do not pay, for `unlessPays`; if they do, for `mayPay`.
- `player`: `Ref` — Who may pay.

### `reflexiveTrigger`

"When you do, …": a trigger that goes on the stack after this resolution, with targets of its own chosen then (CR 603.12).

- `effects`: list of `Effect` — What happens when it resolves.
- `targets?`: list of `TargetSpec` — What it targets.

### `createReplacement`

"If that creature would die this turn, exile it instead": a replacement effect a resolution leaves on some objects for a while (CR 614.1).

- `duration`: `Duration` — How long it lasts.
- `event`: `ReplacementEvent` — What it watches them for.
- `replaceWith`: `ReplaceWith` — What happens instead.
- `target`: `Ref` — The objects it watches.

### `additionalCombatPhase`

"After this phase, there is an additional combat phase" (CR 500.8).

## StaticEffect

A rule a static ability imposes while it applies.

### `modifyPt`

Add to power and toughness — layer 7c, where anthems live.

- `affects`: `Affected` — Which objects this applies to.
- `power`: `Amount` — Added to power; negative shrinks.
- `toughness`: `Amount` — Added to toughness; negative shrinks.

### `setPt`

Set power and toughness outright — layer 7b.

- `affects`: `Affected` — Which objects this applies to.
- `power`: `Amount` — Their power.
- `toughness`: `Amount` — Their toughness.

### `grantKeywords`

Grant keyword abilities — layer 6.

- `affects`: `Affected` — Which objects this applies to.
- `keywords`: list of `Keyword` — The keywords they gain.

### `grantAbility`

Grant a whole ability — layer 6.

- `ability`: `Ability` — The ability they gain.
- `affects`: `Affected` — Which objects this applies to.

### `addTypes`

Add card types and subtypes — layer 4.

- `affects`: `Affected` — Which objects this applies to.
- `subtypes?`: list of `string` — The subtypes they gain, spelled as Scryfall spells them.
- `types?`: list of `CardType` — The card types they gain, in addition to the ones they have.

### `cda`

A characteristic-defining ability: power and toughness that are a count of something, as `*/*` creatures have (CR 604.3, layer 7a).

- `affects`: `Affected` — Which objects this applies to; usually the source itself.
- `power?`: `Amount` — What their power is; absent leaves the printed one.
- `toughness?`: `Amount` — What their toughness is; absent leaves the printed one.

### `cantAttack`

The affected creatures can't attack.

- `affects`: `Affected` — Which objects this applies to.

### `cantBlock`

The affected creatures can't block.

- `affects`: `Affected` — Which objects this applies to.

### `cantBeBlockedBy`

The affected creatures can't be blocked by creatures matching a selector.

- `affects`: `Affected` — Which attacking creatures this applies to.
- `blockers`: `ObjectSelector` — Which creatures may not block them.

### `mustAttack`

The affected creatures attack each combat if able (CR 508.1d).

- `affects`: `Affected` — Which objects this applies to.

### `cantBeTargeted`

The affected objects can't be the target of some spells and abilities — how hexproof, shroud and protection are expressed.

- `affects`: `Affected` — Which objects this protects.
- `by`: `PlayerSelector` — Whose spells and abilities can't target them.

### `costModification`

Spells and abilities cost more or less to play.

- `affects`: `ObjectSelector` — Which spells this applies to, selected as the cards they are cast from. `{"self": true}` is "this spell costs … less": the card's own cost, read from wherever it is cast, with "you" as its caster and the ability's `condition` asked as the cost is worked out.
- `caster?`: `PlayerSelector` — Whose spells; every player's when absent.
- `generic`: `Amount` — How much generic mana is added to the cost; negative makes it cheaper, and a reduction never takes a cost below its coloured pips (CR 601.2f).

### `entersTapped`

The affected permanents enter the battlefield tapped.

- `affects`: `Affected` — Which objects this applies to.

### `entersWithCounters`

The affected permanents enter the battlefield with counters on them.

- `affects`: `Affected` — Which permanents this applies to.
- `amount`: `Amount` — How many.
- `counter`: `CounterKind` — Which kind of counter.

### `hasFlash`

The affected cards may be cast any time their controller could cast an instant — how a card grants flash to something other than itself.

- `affects`: `Affected` — Which objects this applies to.

### `additionalLandDrop`

Its controller may play additional lands each turn (CR 305.2).

- `players`: `PlayerSelector` — Which players this applies to.

### `maxHandSize`

The affected players' maximum hand size changes (CR 402.2).

- `players`: `PlayerSelector` — Which players this applies to.
- `size?`: `Amount` — Their new maximum hand size; absent means no maximum.

### `cantGainLife`

The affected players can't gain life.

- `players`: `PlayerSelector` — Which players this applies to.

### `doesntUntap`

The affected permanents don't untap during their controller's untap step (CR 502.3).

- `affects`: `Affected` — Which objects this applies to.

### `cantBeCountered`

"This spell can't be countered" (CR 101.2): read off the spell itself, so `affects` is `{"kind": "object", "object": {"kind": "self"}}`.

- `affects`: `Affected` — Which objects this applies to.

### `castFromGraveyard`

"You may cast this card from your graveyard by … in addition to paying its other costs": read off the card while it is in its owner's graveyard, the way flashback is.

- `additionalCosts?`: list of `Cost` — Paid on top of its mana cost and any additional cost it prints.

### `lookAtTopOfLibrary`

The affected players may look at the top card of their library any time.

- `players`: `PlayerSelector` — Which players this applies to.

### `castFromLibraryTop`

The affected players may cast spells matching `spells` from the top of their library; they see that card while they may.

- `players`: `PlayerSelector` — Which players it is for.
- `spells?`: `ObjectSelector` — Which spells: "creature spells" is `{"types": ["creature"]}`. Matched against the card wherever it is cast from.

### `spendManaAsAnyType`

The affected players may spend mana as though it were mana of any type to cast spells matching `spells` (CR 609.4b).

- `players`: `PlayerSelector` — Which players it is for.
- `spells?`: `ObjectSelector` — Which spells: "creature spells" is `{"types": ["creature"]}`. Matched against the card wherever it is cast from.

## TriggerEvent

What a triggered ability watches for.

### `entersBattlefield`

A permanent entered the battlefield. Captures `object`.

- `object?`: `ObjectSelector` — What the event has to have happened to; `{}` watches everything.

### `leavesBattlefield`

A permanent left the battlefield, however it left. Captures `object`.

- `object?`: `ObjectSelector` — What the event has to have happened to; `{}` watches everything.

### `dies`

A creature died — went from the battlefield to a graveyard. Captures `object`.

- `object?`: `ObjectSelector` — What the event has to have happened to; `{}` watches everything.

### `attacks`

A creature was declared as an attacker. Captures `object`.

- `object?`: `ObjectSelector` — What the event has to have happened to; `{}` watches everything.

### `blocks`

A creature was declared as a blocker. Captures `object`.

- `object?`: `ObjectSelector` — What the event has to have happened to; `{}` watches everything.

### `becomesBlocked`

An attacking creature became blocked. Captures `object`.

- `object?`: `ObjectSelector` — What the event has to have happened to; `{}` watches everything.

### `dealsDamage`

Something dealt damage. Captures `source`, `amount` and `object` or `player`, whichever was hit.

- `combatOnly?`: `boolean` — Whether only combat damage counts.
- `noncombat?`: `boolean` — Whether only damage that is not combat damage counts.
- `object?`: `ObjectSelector` — What dealt or was dealt the damage, depending on the variant. For `dealsDamage` this is the source, wherever it is: a selector with no `zone` matches it in any zone, so "a source you control" counts the controller's burn spells on the stack too.
- `toPlayer?`: `PlayerSelector` — When set, only damage dealt to one of these players counts: "deals combat damage to a player" is `{"kind": "eachPlayer"}`, "to an opponent" `{"kind": "opponent"}`.

### `dealtDamage`

Something was dealt damage. Captures `source`, `amount` and the same.

- `combatOnly?`: `boolean` — Whether only combat damage counts.
- `noncombat?`: `boolean` — Whether only damage that is not combat damage counts.
- `object?`: `ObjectSelector` — What dealt or was dealt the damage, depending on the variant. For `dealsDamage` this is the source, wherever it is: a selector with no `zone` matches it in any zone, so "a source you control" counts the controller's burn spells on the stack too.
- `toPlayer?`: `PlayerSelector` — When set, only damage dealt to one of these players counts: "deals combat damage to a player" is `{"kind": "eachPlayer"}`, "to an opponent" `{"kind": "opponent"}`.

### `lifeGained`

A player gained life. Captures `player` and `amount`.

- `player`: `PlayerSelector` — Which players it has to have happened to.

### `lifeLost`

A player lost life. Captures `player` and `amount`.

- `player`: `PlayerSelector` — Which players it has to have happened to.

### `spellCast`

A spell was cast. Captures `object` — the spell on the stack — and `player`.

- `caster`: `PlayerSelector` — Who cast it.
- `excludingTypes?`: list of `CardType` — Card types the spell must have, for the common "whenever you cast a noncreature spell" wording without spelling out a selector.
- `spell?`: `ObjectSelector` — What the spell has to be; `{}` watches every spell.

### `counterPlaced`

One or more counters were put on a permanent. Captures `object` and `amount`.

- `counter?`: `CounterKind` — Which kind of counter; any kind when absent.
- `object?`: `ObjectSelector` — What they were put on.

### `draws`

A player drew a card. Captures `player`.

- `object?`: `ObjectSelector` — What the card involved has to be, where there is one.
- `player`: `PlayerSelector` — Which players it has to have happened to.

### `discards`

A player discarded a card. Captures `player` and `object`.

- `object?`: `ObjectSelector` — What the card involved has to be, where there is one.
- `player`: `PlayerSelector` — Which players it has to have happened to.

### `sacrificed`

A permanent was sacrificed. Captures `object`.

- `object?`: `ObjectSelector` — What the event has to have happened to; `{}` watches everything.

### `tapped`

A permanent became tapped. Captures `object`.

- `object?`: `ObjectSelector` — What the event has to have happened to; `{}` watches everything.

### `untapped`

A permanent became untapped. Captures `object`.

- `object?`: `ObjectSelector` — What the event has to have happened to; `{}` watches everything.

### `tokenCreated`

One or more tokens were created. Captures `object` and `amount`.

- `object?`: `ObjectSelector` — What the event has to have happened to; `{}` watches everything.

### `landPlayed`

A player played a land. Captures `player` and `object`.

- `object?`: `ObjectSelector` — What the card involved has to be, where there is one.
- `player`: `PlayerSelector` — Which players it has to have happened to.

### `becomesTarget`

This permanent became the target of a spell or ability. Captures `object` — what targeted it — and `player`, who controls that.

- `by`: `PlayerSelector` — Whose spells and abilities count.

### `phaseStep`

The game reached a step. Captures nothing.

- `step`: `TriggerStep` — Which step.
- `whose`: `PlayerSelector` — Whose turn it has to be.

### `oneOrMore`

Several objects doing the same thing trigger this once, not once each — the "whenever one or more creatures you control attack" wording (CR 603.2f). Captures whatever the inner event captures, of the first.

- `event`: `TriggerEvent` — The event that would otherwise trigger once per object.

## ReplacementEvent

What a replacement ability watches for (CR 614).

A replacement is not a trigger: it does not use the stack and it does not wait for priority. It watches an event that is *about to* happen and swaps it for something else — which is why the list is short and every name starts with "would".

### `wouldBeDealtDamage`

Damage about to be dealt to something.

- `combatOnly?`: `boolean` — Whether only combat damage counts.
- `noncombat?`: `boolean` — Whether only damage that is not combat damage counts.
- `object?`: `ObjectSelector` — What dealt or was dealt the damage, depending on the variant. For `dealsDamage` this is the source, wherever it is: a selector with no `zone` matches it in any zone, so "a source you control" counts the controller's burn spells on the stack too.
- `toPlayer?`: `PlayerSelector` — When set, only damage dealt to one of these players counts: "deals combat damage to a player" is `{"kind": "eachPlayer"}`, "to an opponent" `{"kind": "opponent"}`.

### `wouldDealDamage`

Damage about to be dealt *by* an object: its `object` is the source, whatever the damage is dealt to ("prevent all combat damage that would be dealt by this creature").

- `combatOnly?`: `boolean` — Whether only combat damage counts.
- `noncombat?`: `boolean` — Whether only damage that is not combat damage counts.
- `object?`: `ObjectSelector` — What dealt or was dealt the damage, depending on the variant. For `dealsDamage` this is the source, wherever it is: a selector with no `zone` matches it in any zone, so "a source you control" counts the controller's burn spells on the stack too.
- `toPlayer?`: `PlayerSelector` — When set, only damage dealt to one of these players counts: "deals combat damage to a player" is `{"kind": "eachPlayer"}`, "to an opponent" `{"kind": "opponent"}`.

### `wouldDie`

A creature about to be destroyed or take lethal damage.

- `object?`: `ObjectSelector` — What the event has to have happened to; `{}` watches everything.

### `wouldEnterBattlefield`

A permanent about to enter the battlefield — how "enters tapped" and "enters with counters" are said when they are not static effects.

- `object?`: `ObjectSelector` — What the event has to have happened to; `{}` watches everything.

### `wouldDraw`

A player about to draw a card.

- `player`: `PlayerSelector` — Which players it has to have happened to.

### `wouldGainLife`

A player about to gain life.

- `player`: `PlayerSelector` — Which players it has to have happened to.

### `wouldBePutIntoGraveyard`

A card about to be put into a graveyard from anywhere.

- `from?`: `Zone` — Where from; anywhere when absent.
- `object?`: `ObjectSelector` — What is moving.

## Condition

Something the engine can check about the current game state.

### `compare`

Compare two amounts.

- `left`: `Amount` — The left-hand amount.
- `op`: `CompareOp` — How to compare the two.
- `right`: `Amount` — The right-hand amount.

### `exists`

At least one object matches a selector.

- `selector`: `ObjectSelector` — What has to exist.

### `matches`

One named object matches a selector — "if it is a creature", "if the target is tapped".

- `object`: `Ref` — Which object is being asked about.
- `selector`: `ObjectSelector` — What it has to be.

### `wasKicked`

The spell was kicked.

### `isYourTurn`

It is the controller's turn.

### `phase`

The game is in a given step.

- `step`: `TriggerStep` — Which step.
- `whose`: `PlayerSelector` — Whose turn it has to be.

### `selfIsAttacking`

The source is attacking.

### `selfIsBlocking`

The source is blocking.

### `thisTurn`

Something happened earlier this turn — the "if a creature died this turn" wording, which needs the turn's history rather than its state.

- `atLeast?`: `Amount` — How many times it has to have happened.
- `event`: `TriggerEvent` — The event to look back for, described the way a trigger describes one.

### `not`

The negation of another condition.

- `condition`: `Condition` — The condition being negated.

### `and`

Every listed condition holds.

- `conditions`: list of `Condition` — The conditions, all of which must hold.

### `or`

At least one listed condition holds.

- `conditions`: list of `Condition` — The conditions, one of which must hold.

## Amount

A number the engine computes when the ability resolves.

### `const`

A literal number. Negative values are allowed, for `-1/-1` style effects.

- `value`: `integer` — The number itself.

### `x`

The value chosen for `{X}` when the spell or ability was paid for.

### `var`

A value bound earlier in the same ability by a binding effect.

- `name`: `string` — The name the binding effect gave it.

### `count`

How many objects match a selector.

- `of`: `ObjectSelector` — The objects to count, for example "creatures you control".

### `countersOn`

How many counters of one kind sit on an object.

- `counter`: `CounterKind` — Which counters to count.
- `object`: `Ref` — The object whose counters are being counted.

### `powerOf`

The current power of an object, after layers.

- `object`: `Ref` — The object to read power from.

### `toughnessOf`

The current toughness of an object, after layers.

- `object`: `Ref` — The object to read toughness from.

### `manaValueOf`

The mana value of an object (CR 202.3), counting the X chosen for a spell while it is on the stack.

- `object`: `Ref` — The object to read it from; read from where it was if it has moved.

### `life`

A player's current life total.

- `player`: `Ref` — Whose life total to read.

### `handSize`

How many cards a player is holding.

- `player`: `Ref` — Whose hand to count.

### `triggered`

A value captured when the ability triggered, such as the damage dealt.

- `var`: `string` — The name the trigger gave the captured value, such as `"damage"`.

### `add`

`left + right`.

- `left`: `Amount` — The left operand.
- `right`: `Amount` — The right operand.

### `sub`

`left - right`, floored at nothing: the engine may produce a negative.

- `left`: `Amount` — The left operand.
- `right`: `Amount` — The right operand.

### `mul`

`left * right`.

- `left`: `Amount` — The left operand.
- `right`: `Amount` — The right operand.

### `max`

The larger of the two.

- `left`: `Amount` — The left operand.
- `right`: `Amount` — The right operand.

### `min`

The smaller of the two.

- `left`: `Amount` — The left operand.
- `right`: `Amount` — The right operand.

### `half`

Half of another amount, rounded as Magic always makes you say.

- `of`: `Amount` — The amount to halve.
- `round`: `Rounding` — Which way to round, because Magic never leaves that implicit.

## Cost

One component of a cost.

### `mana`

Mana, in Scryfall symbol notation.

- `mana`: `string` — The symbols, e.g. `"{2}{B}"`.

### `tap`

Tap the source — the `{T}` symbol.

### `untap`

Untap the source — the `{Q}` symbol.

### `sacrifice`

Sacrifice a permanent.

- `selector?`: `ObjectSelector` — What it has to be, when the payer picks: one permanent they control that matches it, chosen as the cost is paid.
- `what?`: `Ref` — What is sacrificed, when the card names it; `self` is the common case.

### `payLife`

Pay life.

- `amount`: `Amount` — How much life.

### `discard`

Discard cards.

- `amount`: `Amount` — How many cards.
- `selector?`: `ObjectSelector` — What the discarded cards have to be; any card when absent.

### `removeCounters`

Take counters off a permanent.

- `amount`: `Amount` — How many.
- `counter`: `CounterKind` — Which kind.
- `what`: `Ref` — What they come off; `self` is the common case.

### `removeCountersAmong`

Take counters off any of the payer's permanents matching a selector, spread however the payer likes: "removing six counters from among creatures you control".

- `amount`: `Amount` — How many, in all.
- `counter?`: `CounterKind` — Which kind; any kind at all when absent.
- `selector`: `ObjectSelector` — The permanents they may come off; the payer's own, on the battlefield.

### `exileFrom`

Exile cards from a zone, as a graveyard cost does.

- `amount`: `Amount` — How many.
- `selector?`: `ObjectSelector` — What they have to be; any card when absent.
- `zone`: `Zone` — Which zone they come from.

### `loyalty`

Spend loyalty counters, which is how a planeswalker ability is activated (CR 606.2): positive adds them, negative removes them.

- `change`: `integer` — The printed number: `+1` adds a counter, `-3` removes three.

### `oneOf`

One of several costs, the payer's choice: "sacrifice a creature or pay {3}{B}". Only the alternatives the payer could pay are offered.

- `options`: list of list of `Cost` — The alternatives, each a whole cost paid in full; at least two.

## Ref

One thing an ability points at.

### `self`

The object this ability is printed on.

Spelled `self` on the wire; `Self` is a reserved word in Rust, so the variant is `This` and serde renames it.

### `followSource`

The source's card where it went when it left the battlefield: "return this card to its owner's hand" on a leaves-the-battlefield or dies trigger, which `self` cannot say because the card is a new object there (CR 400.7). Names nothing once the card has moved again.

### `controller`

The player who controls the source.

### `opponent`

The single opponent of the source's controller (this is a two-player game).

### `eachPlayer`

Every player, in turn order.

### `eachOpponent`

Every opponent, in turn order.

### `target`

A choice the player made when casting or activating.

- `index`: `integer` — Zero-based index into the ability's `targets`; validation checks it exists.

### `targetController`

The controller of a chosen target.

- `index`: `integer` — Zero-based index into the ability's `targets`; validation checks it exists.

### `triggered`

A value captured when the ability triggered.

- `var`: `string` — The name the trigger gave it, such as `"source"` or `"attacker"`.

### `enchanted`

The permanent this Aura is attached to.

### `equipped`

The creature this Equipment is attached to.

### `var`

Something bound earlier in the same ability by a binding effect.

- `name`: `string` — The name the binding effect gave it.

### `defenderOf`

The player an attacking creature is attacking: "the player or planeswalker that creature is attacking" (CR 506.3). Names nothing once that creature is not attacking.

- `object`: `Ref` — The attacking creature, usually `{"kind": "triggered", "var": "object"}`.

## TargetSpec

One choice a player makes when putting a spell or ability on the stack.

The order of these in an ability's `targets` is the order the player is asked in, and it is the index [`Ref::Target`] uses; an ability that needs two choices lists two of them.

### `object`

Choose an object matching a selector.

- `selector`: `ObjectSelector` — What the chosen object has to be.
- `upTo?`: `any` — "Up to N target …": the player chooses between none and this many different objects, and `{"kind": "target", "index": i}` then names all of them — an effect on it happens to each. Absent means exactly one. A slot with nothing to choose never stops the spell being cast, and one left empty is not a target the spell can lose (CR 115.3, 608.2b).

### `player`

Choose a player.

- `who`: `PlayerSelector` — Which players are legal choices.

### `any`

"Any target": a creature, a player, a planeswalker or a battle.

## ObjectSelector

A set of objects, described by what is true of them.

Every field is optional and all of them must hold, so `{}` matches every object in the game and each field you add narrows it. That is what keeps the vocabulary finite: "creatures you control", "tapped artifacts" and "other Goblins" are all the same shape with different fields filled in.

- `anyOf?`: list of `ObjectSelector` — Alternatives, at least one of which it must also match: "creature or planeswalker" is two entries, one per type. Every other field still holds as well, so what the alternatives share is said once, outside them. An alternative never names a `zone`; it is looked for where the selector around it looks.
- `attachedTo?`: `Ref` — Something it must be attached to.
- `attacking?`: `any` — Whether it is attacking.
- `colors?`: list of `Color` — Colors it must all be.
- `controller?`: `PlayerSelector` — Who controls it.
- `enteredThisTurn?`: `any` — Whether it came under its controller's control this turn.
- `excludingKeywords?`: list of `Keyword` — Keywords it must have none of: "creature without flying".
- `excludingSubtypes?`: list of `string` — Subtypes it must have none of, as Scryfall spells them: "non-Bear".
- `excludingTypes?`: list of `CardType` — Card types it must have none of: the "non" in "nonland permanent" and "noncreature spell".
- `is?`: `Ref` — The one object it must be: `{"kind": "equipped"}` for "equipped creature", `{"kind": "enchanted"}` for "enchanted creature". Only those two and `self` are allowed, because a selector is read with no choices made.
- `keywords?`: list of `Keyword` — Keywords it must all have.
- `manaValue?`: `Comparison` — A comparison its mana value must satisfy.
- `named?`: `any` — The exact card name it must have.
- `other?`: `any` — `true` excludes the source itself — the "other" in "other creatures you control".
- `power?`: `Comparison` — A comparison its power must satisfy.
- `putIntoGraveyardThisTurn?`: `any` — Whether it was put into the graveyard it is in this turn: "creature card from a graveyard that was put there this turn". Only ever true of a card in a graveyard.
- `self?`: `any` — `true` matches only the source itself — the "this creature" in "when this creature enters", "whenever this creature attacks" or "when this creature dies". The mirror of `other`; never both on one selector, and never on a spell, which has no permanent to be.
- `subtypes?`: list of `string` — Subtypes it must all have, spelled as Scryfall spells them ("Goblin").
- `supertypes?`: list of `Supertype` — Supertypes it must all have: `basic` for "basic land card".
- `tapped?`: `any` — Whether it is tapped.
- `token?`: `any` — Whether it is a token.
- `toughness?`: `Comparison` — A comparison its toughness must satisfy.
- `types?`: list of `CardType` — Card types it must all have.
- `withCounters?`: `CounterKind` — A kind of counter it must have at least one of.
- `zone?`: `Zone` — Where the object is. Defaults to the battlefield when the engine needs one.

## Affected

What a static ability applies to.

A static ability is the one place where "one object" and "every object like this" are equally common — Pacifism stops the creature it enchants, an anthem pumps a whole team — so it takes either.

### `object`

One object the engine can already name.

- `object`: `Ref` — The object in question.

### `matching`

Every object matching a selector.

- `selector`: `ObjectSelector` — What the affected objects have to be.

## Keyword

A keyword ability the engine implements natively.

Most are flags combat and legality code reads. The ones with a struct carry a parameter, which is the only reason this is a tagged enum rather than a string.

### `flying`

Can only be blocked by creatures with flying or reach.

### `reach`

Can block creatures with flying.

### `menace`

Can't be blocked except by two or more creatures.

### `defender`

Can't attack.

### `vigilance`

Attacking doesn't cause it to tap.

### `haste`

Can attack and tap the turn it comes under your control.

### `trample`

Assigns excess combat damage to the defending player.

### `firstStrike`

Deals combat damage in the first-strike step.

### `doubleStrike`

Deals combat damage in both damage steps.

### `deathtouch`

Any damage it deals to a creature is lethal.

### `lifelink`

Damage it deals also gains its controller that much life.

### `indestructible`

Destruction doesn't destroy it.

### `hexproof`

Can't be the target of spells or abilities opponents control.

### `flash`

Can be cast any time you could cast an instant.

### `enchant`

What this Aura can be attached to.

- `selector`: `ObjectSelector` — The permanents this Aura may enchant, e.g. "creature".

### `equip`

What it costs to attach this Equipment.

- `cost`: list of `Cost` — The activation cost, paid at sorcery speed.

### `kicker`

An optional additional cost paid as the spell is cast.

- `cost`: list of `Cost` — What kicking it costs; whether it was paid is readable as a condition.

### `ward`

Taxes an opponent who targets this permanent.

- `cost`: list of `Cost` — The tax; the targeting spell or ability is countered unless it is paid.

### `flashback`

"Flashback {4}{R}{R}": it may be cast from its owner's graveyard for this cost instead of its mana cost, and is exiled whenever it would leave the stack (CR 702.34).

- `cost`: list of `Cost` — The cost paid instead of the card's mana cost.

### `hexproofFrom`

"Hexproof from instants": it can't be the target of matching spells or abilities from matching sources an opponent controls (CR 702.11d).

- `selector`: `ObjectSelector` — The sources it is hexproof from, as cards: `{"types": ["instant"]}`, `{"colors": ["black"]}`. Never names a zone.

### `prowess`

Whenever its controller casts a noncreature spell, it gets +1/+1 until end of turn (CR 702.108).

### `affinity`

"Affinity for Cats": this spell costs {1} less for each permanent its caster controls that matches (CR 702.41).

- `selector`: `ObjectSelector` — The permanents counted, among those the caster controls, e.g. `{"subtypes": ["Cat"]}`.

## Duration

How long a continuous effect created during resolution lasts.

No variant carries data, so this one is *not* tagged: it is a plain JSON string (`"endOfTurn"`). Tagging it would only add a `kind` wrapper around a word, and the engine never does anything with a duration but compare it.

- `"endOfTurn"` — Until the cleanup step of this turn — the usual duration of a pump spell.
- `"yourNextTurn"` — Until the end of the controller's next turn.
- `"permanent"` — Until something removes it; the duration of an Aura or an anthem.
- `"whileAttached"` — While the source stays attached to something (Auras and Equipment).
- `"whileSourceOnBattlefield"` — While the source is on the battlefield.
- `"thisTurn"` — For the rest of this turn, including checks that look back at earlier steps.

## ActivationLimit

How many times an activated ability may be activated, and over what.

- `per`: `LimitPeriod` — The span they are counted over.
- `times`: `integer` — How many activations are allowed.

## CardType

The card types.

- `"artifact"` — Artifact.
- `"battle"` — Battle.
- `"creature"` — Creature.
- `"enchantment"` — Enchantment.
- `"instant"` — Instant.
- `"kindred"` — Kindred (formerly tribal).
- `"land"` — Land.
- `"planeswalker"` — Planeswalker.
- `"sorcery"` — Sorcery.

## Color

The five colors, spelled with their Scryfall letters.

- `"W"` — White.
- `"U"` — Blue.
- `"B"` — Black.
- `"R"` — Red.
- `"G"` — Green.

## CompareOp

The comparison operators.

- `"eq"` — Equal to.
- `"ne"` — Not equal to.
- `"lt"` — Strictly less than.
- `"le"` — Less than or equal to.
- `"gt"` — Strictly greater than.
- `"ge"` — Greater than or equal to.

## Comparison

A comparison an `ObjectSelector` or a condition applies to a number.

The compared-against amount is boxed because the types are mutually recursive — "creatures with power greater than the number of Goblins you control" is an `Amount` inside a selector inside an `Amount` — and Rust wants one pointer somewhere in that loop so the size is finite.

- `op`: `CompareOp` — How to compare.
- `value`: `Amount` — What to compare against.

## CounterKind

The kinds of counter the v0 engine knows about.

The names are the ones printed on cards, so the compiler can copy them straight out of the oracle text.

- `"+1/+1"` — A `+1/+1` counter.
- `"-1/-1"` — A `-1/-1` counter.
- `"loyalty"` — A loyalty counter on a planeswalker.
- `"charge"` — A charge counter.
- `"stun"` — A stun counter.
- `"shield"` — A shield counter.
- `"incubation"` — An incubation counter, which a card counts up to make something.

## Delay

A moment later in the game.

Shared by [`DelayedTrigger`] and by [`Exile`]: "at the beginning of the next end step" is the same moment whether something *happens* then or something *comes back* then. Two enums three values apart would have been two entries in the vocabulary a compiler has to tell apart, and one of them would eventually gain a moment the other did not.

- `"nextEndStep"` — At the beginning of the next end step.
- `"yourNextUpkeep"` — At the beginning of the controller's next upkeep.
- `"endOfCombat"` — At the beginning of the next end-of-combat step.
- `"sourceLeaves"` — When the source leaves the battlefield — the "oblivion ring" wording, when it is what brings an exiled card back.

## EntryCounters

The counters something enters the battlefield with.

- `amount`: `Amount` — How many.
- `counter`: `CounterKind` — Which kind.

## LimitPeriod

The span an activation limit counts over.

- `"game"` — The whole game: "activate only once".
- `"turn"` — Each turn: "activate only once each turn".

## Meta

Where a compiled card came from.

This is the cache key of the compiler: change the schema, the prompt or the oracle text and the card is recompiled instead of quietly kept.

- `compilerVersion`: `string` — Version of the compiler that produced this file.
- `model?`: `any` — The model that compiled it; absent when a human or the fast path did.
- `schemaVersion`: `integer` — The [`crate::SCHEMA_VERSION`] this file was written against.
- `sourceHash`: `string` — Hash of the Scryfall data it was compiled from.

## Modal

The modes of a modal spell or ability, and how many of them are chosen (CR 700.2).

The modes are chosen as the spell or ability is put on the stack, before its targets, and only the chosen modes ask for targets: a mode whose targets cannot all be chosen cannot be chosen (CR 700.2a). On resolution the chosen modes run in the order they are printed, whatever order they were picked in.

"Choose one —" is `min: 1, max: 1`, which is also what both default to; "choose one or both —" is `max: 2`.

- `max?`: `integer` — The most modes that may be chosen; no mode is chosen twice.
- `min?`: `integer` — The fewest modes that must be chosen.
- `modes`: list of `Mode` — The modes, in the order they are printed.

## Mode

One mode of a modal spell or ability: one bullet of its text.

- `effects`: list of `Effect` — What this mode does on resolution, in order.
- `targets?`: list of `TargetSpec` — The choices this mode asks for when it is chosen. A `target` reference inside the mode's `effects` counts in this list, not the ability's.
- `text`: `string` — The bullet's oracle text, without the bullet.

## PlayerSelector

Which players something applies to.

### `you`

The controller of the source.

### `opponent`

The controller's opponent.

### `eachPlayer`

Every player.

### `eachOpponent`

Every opponent.

### `target`

The player chosen as a target.

- `index`: `integer` — Zero-based index into the ability's `targets`; validation checks it exists.

## Printed

The printed characteristics of a card.

Every field here comes from the Scryfall cache. The LLM compiler reads this half and writes the `abilities` half; nothing it produces is ever allowed to land in here, because a hallucinated mana cost would silently change the game rather than merely break a card.

- `colors?`: list of `Color` — Colors of the card.
- `loyalty?`: `any` — Printed starting loyalty, for planeswalkers.
- `manaCost?`: `any` — The mana cost in Scryfall symbol notation; absent for lands and tokens.
- `manaValue`: `integer` — The mana value (converted mana cost).
- `oracleText`: `string` — The oracle text, newlines and all. The abilities are a translation of it.
- `power?`: `any` — Printed power, as printed: `"2"`, but also `"*"`.
- `subtypes?`: list of `string` — Subtypes as Scryfall spells them, e.g. `"Aura"`, `"Angel"`.
- `supertypes?`: list of `Supertype` — Supertypes, e.g. legendary.
- `toughness?`: `any` — Printed toughness, as printed.
- `typeLine`: `string` — The full type line as printed, e.g. `"Enchantment — Aura"`.
- `types`: list of `CardType` — Card types.

## Proposal

A proposed addition to the DSL, written by whatever failed to compile a card.

- `description`: `string` — What it would do.
- `exampleParams`: `any` — A sketch of the parameters it would take. Free-form JSON: it is a suggestion for a human, not something the engine ever executes.
- `name`: `string` — The verb or variant being proposed, e.g. `"exile"`.

## ReplaceWith

What a replacement effect puts in the event's place.

### `effects`

These effects, instead of the event.

- `effects`: list of `Effect` — What happens instead, in order.

### `prevent`

Nothing at all: the event simply does not happen. Damage prevention and "if a creature would die, exile it instead" with nothing else to do.

## Rounding

Which way a division rounds.

- `"up"` — Round up, as "half of X, rounded up" does.
- `"down"` — Round down.

## Supertype

The supertypes.

- `"basic"` — Basic, as in basic lands.
- `"legendary"` — Legendary, which the legend rule reads.
- `"snow"` — Snow.
- `"world"` — World.

## Support

How much of a card the engine can actually play.

- `reasons?`: list of `string` — Why, when it is not `supported`: one line per missing piece.
- `status`: `SupportStatus` — The verdict.

## SupportStatus

How well the engine can play a given card.

Recorded per card in `data/cards/support.json`, which the deck builder filters on so a deck can never contain something the engine would choke on.

- `"supported"` — Every ability compiles to DSL the interpreter implements.
- `"partial"` — Some abilities compiled; at least one is `unsupported`.
- `"unsupported"` — The card cannot be expressed in the DSL at all (layout or keyword).
- `"needs-review"` — It compiled, but its generated tests fail; a human has to look.

## TriggerStep

The steps a trigger can name.

A subset of the engine's own steps: the ones cards actually say. "At the beginning of your upkeep" is a trigger; "during the untap step" is not something a card says, so it is not here.

- `"upkeep"` — The upkeep step.
- `"draw"` — The draw step.
- `"precombatMain"` — The precombat main phase.
- `"beginningOfCombat"` — The beginning of combat step.
- `"declareAttackers"` — The declare attackers step.
- `"declareBlockers"` — The declare blockers step.
- `"endOfCombat"` — The end of combat step.
- `"postcombatMain"` — The postcombat main phase.
- `"endStep"` — The end step.

## Zone

The zones of a game of Magic.

- `"battlefield"` — The battlefield.
- `"hand"` — A player's hand.
- `"graveyard"` — A player's graveyard.
- `"library"` — A player's library.
- `"exile"` — The shared exile zone.
- `"stack"` — The stack.

