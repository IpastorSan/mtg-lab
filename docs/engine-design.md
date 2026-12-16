## Engine design (Rust: `carddsl`, `engine`)

**Keystone: a resumable interpreter over plain data.**
`fn advance(cards: &CardIndex, state: GameState, input: Option<Decision>) -> StepResult
{ state, events, pending }` is pure. Anything that would need to "call back into the player"
mid-resolution parks a continuation as data (`state.frames`) and returns a `DecisionRequest`. This
gives determinism, serialisation, replay, snapshots, parallel games and pilot interchangeability.
`engine` depends only on `carddsl`, `serde`, `rand_xoshiro`; no I/O, no clock.

### State and core loop

- `GameState` (all `Serialize`/`Deserialize`): `rng` (xoshiro128** state, string seed), `players`
  (life, poison, ordered library/hand/graveyard, mana pool, mulligans), `objects: Vec<GameObject>`
  indexed by `ObjectId` (every card/token in any zone: `card: CardKey`, owner/controller, zone,
  tapped, damage, counters, attachments, `entered_turn`, `timestamp`, `memory` for remembered
  values — ids are handed out in order and an object is never removed, so the index is the id and
  no map key has to survive JSON),
  `zones` (battlefield, stack, exile), `turn` (number, active, step — the phase is derived from it —
  priority, passes, lands played), `combat`, `effects` (floating continuous effects with duration + timestamp),
  `delayed_triggers`, `trigger_queue`, `frames`, `pending`, `result`, `version` (memo key).
  Cards are **not** in state: a `CardIndex` is passed to every call. `ObjectRef { id, zcc }` so a
  card that changed zones is a new object (CR 400.7).
- API: `new_game`, `advance`, `view_for(player)` (redacted), `legality_of`, `characteristics(id)`
  (layer-resolved, memoised on `version`). The view carries the combat unredacted — attackers and
  blocks are announced as they are declared, so there is nothing in it to hide — plus a card's types
  and the land drops left, so that a renderer never re-derives a rule and disagrees with the engine.
- Every mutation goes through `emit(state, ProposedEvent)`: replacement/prevention pass (CR 616,
  the affected controller chooses when several apply) → apply a concrete `GameEvent` (enum, ~30
  variants) → trigger scan with look-back for leaves-the-battlefield triggers, captured
  triggered-variables → at next priority: SBAs to fixpoint, queued triggers onto the stack in APNAP
  order (`orderTriggers` decision only for several distinct ones). Intervening-if re-checked on
  resolution.
- Layers 1 (slot only) 2 4 5 6 7a–7d, timestamp order; CR 613.8 dependency deliberately not
  implemented (documented). Rule-modifying statics (CantAttack/Block, CantBeBlockedBy, MustAttack,
  CostModification, CantBeTargeted for hexproof/ward, EntersTapped, MaxHandSize, extra land drop)
  are consulted by legality functions — of these v0 of the DSL declares only `CantAttack` and
  `CantBlock`, and combat consults exactly those two; the rest are a v1 vocabulary question rather
  than an engine one, and a card needing them compiles to `Unsupported` today.
  `characteristics` is **not** memoised as first planned: it is
  recomputed per call. The only place a cache could live without interior mutability in the state is
  a thread-local, and one keyed on `version` cannot tell two games apart — a wrong power rather than
  a slow one. `version` remains the memo key for when a caller-owned cache is worth it. A selector
  consulted *while* the layers run reads the printed card, which is the CR 613.8 case again.
- Turn structure per CR 500s (draw skipped turn 1 for the starter, first-strike step only when
  needed, pools empty between steps); casting per CR 601 (modes → targets → cost determination →
  payment frames → cast event). Combat: no damage-assignment order (2024 rules), attacker divides
  damage under the lethal constraint (deathtouch = 1), trample, menace, flying/reach, vigilance;
  single-blocker assignment automatic. Three decisions of M1c differ from what this said:
  (a) the **lethal constraint only binds trample** (CR 702.19b). With the assignment order gone
  there is nothing left in CR 510.1c to order, so damage among two or more blockers divides freely —
  the constraint is what trample owes before it may reach the player, not a rule about blockers;
  (b) a combat decision with **one legal answer is not asked**. Nothing can attack, nothing can
  block, no division is a choice: in each case the engine takes the only answer, because a question
  a pilot cannot get wrong is tokens spent and a chance to time out. CR 506.5 is the same thought in
  the rules themselves, and the steps it skips are skipped;
  (c) an attacker **stays blocked when its blockers die** (CR 510.1a), which the list of blocks
  cannot say once they are gone, so `Attack` carries a `blocked` flag that the declaration sets.
  A creature damaged by deathtouch is likewise a flag on the object (`deathtouch_damaged`, cleared
  by every SBA pass) rather than a number, because CR 704.5h is about the source and not the amount.
- Costs: mana symbols incl. hybrid `{W/U}`, `{2/W}`, `{X}`, `{C}`; auto-tap solver over `{T}`-only
  mana abilities (colored pips first, keep colors open, prefer basics), which proposes a plan and
  then checks it with the same function payment uses. The override is the declared `payMana`
  decision rather than a `mana_plan` field on the answer: a player declines the auto-tapper with the
  option id `cast:<id>:manual`, and the engine also asks when the solver cannot find a plan.
  **A `payMana` request carries its answers whole (MTG-44)**: `plans` lists complete payments,
  each the option ids to activate and each checked with `spend`, so a pilot picks a plan instead of
  assembling one, and an answer copied from `plans` cannot be refused. `mana::plans_for` builds the
  list: the solver's own plan first (what the auto-tapper would have tapped), then the _minimal_
  payments — no tap whose mana is all left over — found by an exhaustive depth-first search that
  treats permanents with the same abilities as one kind (lowest id first, so two Forests never make
  two plans), one plan per set of permanents, ordered by fewest sacrifices, fewest taps, least mana
  left floating, then permanent and ability numbers; at most `MAX_PLANS` (8), with a search budget of 20 000 nodes that no
  starter board approaches. The answer keeps its shape (`ids`), so the engine still takes any other
  set of offered abilities that pays — scenario `decide` steps and old recordings rely on it — and
  the pilots migrated to `plans[0]` (greedy, random, policy via greedy, `auto_answer`, autopilot,
  Clef) or to a plan index (the LLM's schema is `plan=<n>`). An empty search means nothing on
  offer pays, so the engine refuses the cast as unpayable rather than ask a question with no
  answer. `remaining` is the cost less the floating pool, and the pool itself is
  `PlayerSummary.pool` on the view (omitted when empty), so every prompt can show it. The fuzzer
  pays every plan of every `payMana` it meets on a copy (invariant 12), which is what the "never
  refused" claim rests on.
  Tap/Untap/Sacrifice/Discard/PayLife/RemoveCounters/ExileFrom/Loyalty/OneOf; additional costs incl.
  optional kicker. A cost's choices — which `oneOf` alternative (a `chooseMode` with `mode:<n>`
  ids), which permanent a `sacrifice{selector}` takes, which cards a discard takes (`chooseCards`)
  — are walked by one module, `engine/src/costs.rs`, for both callers: a cast parks the answers in
  the stack object's memory under `cost:<path>`, a resolution ("unless they sacrifice a creature")
  in its frame. Only alternatives the payer could pay, mana included, are offered, and a spell or
  ability with no payable way is not offered at all. "This spell costs {1} less" is a
  `costModification` whose `affects` is `self: true`: `layers::cost_modification` reads it off the
  card being cast, wherever it is, with its `condition` asked then. An activated ability's
  `limit{times, per: game|turn}` (CR 602.5b) is counted in the permanent's own memory, so a
  permanent that changes zones starts counting again (CR 400.7). Affinity (CR 702.41) is a keyword
  with a selector, read by the same function as the card's own cost statics. A basic land's mana
  ability is intrinsic (CR 305.6) and engine-owned; any other mana ability has to say what it adds
  in its oracle line, until v1 of the DSL has an `AddMana` verb to read instead.
- `doesntUntap` (CR 502.3) is a restriction the untap step reads; `cantBeCountered` (CR 101.2) is
  read off the spell's own card by `counter_spell`, since a spell's statics do not apply from the
  stack the way a permanent's do from the battlefield.
- Hexproof from a quality (CR 702.11d) is a keyword with a selector, matched against the targeting
  spell or the permanent an ability comes from, as the card it is where it is.
- A kicked permanent spell carries its `kicked` memory onto the battlefield, the one thing a zone
  change keeps (CR 702.33d), so "when this enters, if it was kicked" reads it off its source.
- An activated ability's `zones` (empty = battlefield) say where it works from; a graveyard
  ability is offered for the cards in its owner's graveyard.
- Flashback (CR 702.34) is a keyword with a cost: the priority options offer the card from its
  owner's graveyard for that cost instead of its mana cost, the cast carries `flashback`, and the
  stack object's `flashback` memory sends it to exile wherever else it would go.
- `mayPay{player, cost, effects}` is `unlessPays` the other way round. `reflexiveTrigger{targets,
  effects}` (CR 603.12) queues a program trigger whose stack object carries its own `targets`, so
  a program never borrows its card's targets or modes. Validation checks a reflexive trigger and
  a granted ability as scopes of their own: their `target` indexes count in their own lists, and
  a granted trigger's `triggered` values are its own event's. A trigger granted by layer 6 fires:
  the trigger scan also reads each permanent's characteristics, and a granted trigger goes on the
  stack as a program with its own targets (its `interveningIf` is checked when it triggers only).
  `putOntoBattlefield` takes `counters{counter, amount}` for "with a +1/+1 counter on it".
- Last known information (CR 608.2h): a permanent leaving the battlefield keeps its power and
  toughness as `last_known` until its next move, `powerOf`/`toughnessOf` of an object off the
  battlefield read it, and a frame whose source has gone keeps it as `Scope::gone`, so "sacrifice
  this: it deals damage equal to its power" deals the power it was sacrificed with.
- `createReplacement{target, event, replaceWith, duration}` leaves a floating `Replacement` on the
  objects it names; the CR 616 pass considers floating replacements beside printed ones, in
  timestamp order. A state-based action pass that queues an "instead" program stops the
  fixpoint until the program has run (CR 704.3), so a creature with lethal damage is not
  destroyed again — and its replacement not applied again — by the next pass.
  `thisTurn` durations now wear off in the cleanup step with `endOfTurn` ones.
- `wouldDealDamage` is the replacement event for damage about to be dealt *by* an object: its
  `object` selector matches the source, whatever the damage hits, so "prevent all combat damage
  that would be dealt by this creature" is `{"kind": "wouldDealDamage", "combatOnly": true,
  "object": {"self": true}}` with `replaceWith: prevent`.
- A `castingCost{costs}` ability is "as an additional cost to cast this spell" on a permanent card,
  which has no `spell` ability to hold `additionalCosts`; the cast pays it with the spell's own.
- `followSource` is the `Ref` for the source's card where it went when it left the battlefield
  ("return this card to its owner's hand" on a dies trigger): it names the object the frame's
  `Scope::gone` holds, which only lasts until the card moves again (CR 400.7).
- `revealUntil{player, selector, to}` reveals from the top until a card matches and moves it;
  `lookAtTop{player, count, selector, upTo, to}` asks which of the top `count` matching cards to
  take (a `chooseCards` with `min: 0` and the `search` purpose, since it is the same private
  look). Both put what is left on the bottom in an order drawn
  from the game's generator, so a replay reproduces it.
- `exileTopMayPlay{player, count, choose?, duration}` exiles the top cards, asks which of them to
  keep playable (from exile, so no question ever names a library card), then leaves a floating `MayPlay` on the chosen ones: the priority
  options offer those cards (lands as land drops) for as long as the effect lasts and the card
  stays where it is. `yourNextTurn` effects remember the turn they began in (`since_turn`) and
  wear off in the cleanup step of their controller's next turn.
- `additionalCombatPhase` (CR 500.8) counts an extra combat on the turn: leaving the end of
  combat step with one owed goes back to the beginning of combat. A trigger's
  `firstTimeEachTurn` is kept in turn memory as the object and the ability that fired, so
  "attacks for the first time each turn" does not fire again in the extra combat, and a
  permanent that changes zones is a new object that may fire again (CR 400.7).
- `addMana.spendOnly` (CR 106.6) is a selector on a mana ability's mana: such an ability is a
  mana source only while a spell it admits is being paid for (`mana::mana_sources_for`), never
  for an ability, a ward or an "unless pays". Mana abilities make mana only while paying, and the
  solver taps one only for a pip the pool cannot already cover, so restricted mana never floats
  and the pool carries no tags; an `addMana` with `spendOnly` that resolves outside a mana
  ability is refused as not implemented rather than added untagged.
- A `castFromGraveyard{additionalCosts}` static is read off the card in its owner's graveyard,
  the way flashback is: the priority options offer it from there, the cast carries
  `from_graveyard`, and the permission's costs are paid with the spell's own, its mana cost
  unchanged. `removeCountersAmong{selector, counter?, amount}` is the cost that takes counters
  from any of the payer's matching permanents; with more counters than it needs it asks a
  `chooseCards` with the `removeCounters` purpose, one choice per counter (`counter:<n>`).
- Three statics open the top of a library to its owner. `lookAtTopOfLibrary{players}` puts the
  top card in that player's own `PlayerSummary.libraryTop` (nobody else's view changes, and the
  fuzzer's redaction invariant allows exactly that card). `castFromLibraryTop{players, spells}`
  offers the top card among the priority options when it matches `spells`, and also shows it, since
  a player cannot choose to cast a card they cannot see. `spendManaAsAnyType{players, spells}`
  (CR 609.4b) is priced as the same cost with every coloured, hybrid and mono-hybrid pip turned
  into `{1}` — mana of any type is exactly what a generic pip asks for — worked out as the spell is
  announced, like a cost modification, and kept on the cast as `any_mana_type`.
- `createTokenCopy{of, controller, addSubtypes}` (CR 707.2) makes a token whose card key is the
  original's — a card in a graveyard copies as well as a permanent — and gives it `addSubtypes` with
  a permanent floating type-adding effect rather than a layer-1 exception (CR 707.9b); the two only
  differ under an effect that later sets the token's subtypes, which nothing in the pool does. The
  selector field `putIntoGraveyardThisTurn` reads `GameObject.graveyard_turn`, set whenever an
  object is moved into a graveyard and cleared when it leaves.
- `createToken` takes an optional `bind` and `effects`: the tokens it just made are bound under that
  name as a list, and `effects` run with them in scope, the way `choose` binds its choice. The
  amount `manaValueOf{object}` reads the card's mana value from wherever the object is, adding the X
  chosen for it while it is a spell on the stack (CR 202.3e).
- `separatePiles{player, count, chooser, faceDown, chosenTo, otherTo}` asks two questions under one
  effect. `player` separates their top cards with a `chooseCards` of purpose `pile` (the cards for
  the first pile — the face-down one when `faceDown` — and any number of them, since a pile may be
  empty); it is a private look, which the fuzzer's redaction invariant allows as it does a search.
  `chooser` then picks a pile with a `chooseMode` whose two options are `mode:0` and `mode:1`, the
  face-up pile named card by card and the face-down one only counted. No new request kind: picking
  one of two labelled options is what `chooseMode` is, and every pilot already answers it.
- SBAs (CR 704): life/poison/empty-library loss, toughness ≤ 0, lethal/deathtouch damage,
  indestructible, illegal attachments, legend rule, planeswalker 0 loyalty, +1/+1 vs −1/−1
  annihilation, tokens off the battlefield, simultaneous loss = draw. The legend rule keeps the
  newest copy **without asking**: a state-based action that can ask a question has to be resumable,
  and that is a lot of machinery for a rule two starter decks will meet. An object that ceases to
  exist (a resolved ability, CR 608.2m; a token off the battlefield, CR 111.7) is removed from its
  zone list and added to no other, so every reference to it stops resolving.
- Keywords: flying, reach, menace, defender, vigilance, haste, trample, first/double strike,
  deathtouch, lifelink, indestructible, hexproof, flash as flags read by engine code; ward as static
  + engine template — until a cost can be paid on the way to the stack, a warded permanent is simply
  not offered to an opponent as a target, which is the reading that can never let a spell resolve
  that should have been countered; prowess expands to a trigger; enchant/equip via attachment rules; scry/surveil
  as effects with `arrangeCards`; kicker as optional cost + `WasKicked`; tokens from a hand-written
  `TokenDef` catalogue (`data/tokens/*.json`). **Deferred**: adventure, DFC/MDFC, sagas, rooms,
  mutate, disguise, impending, offspring, gift, day/night, escape, foretell, copy effects;
  planeswalkers in M4 only if a starter deck has one. Unsupported cards are marked at pool build
  (layout/keyword deny-list), at compile (`Unsupported` ability → `partial`) and by failing tests
  (`needs-review`), all in `data/cards/support.json`, which the deck builder filters on.
- `GameRules` — the dials, in the state because a replay reproduces a game from the serialised state
  alone — is `#[serde(default, deny_unknown_fields)]`. On the way **in** that is what it should be:
  `new_game` takes `{ "turnLimit": 20 }` without restating the starting life, the hand size and the
  land drops, and a misspelled dial is refused by name rather than silently dropped. On the way
  **out** it costs a piece of the replay guarantee, and this is the deliberate part: a state written
  by an engine that had one dial fewer now loads under today's default for it instead of failing, so
  a replay can disagree with the game it recorded and say nothing. The trade is taken because the
  alternative was an adapter struct per caller (`bridge::server::RulesParams`) that had exactly the
  same hole and one more place to forget a dial in. What actually closes it is a schema version on
  the recording, checked the way a replay already checks its `cardsHash` — not a stricter struct,
  which only moves the failure to "this file will not load" without saying which rule moved.

### carddsl (Rust enums with serde `#[serde(tag = "kind")]`, `deny_unknown_fields`, schemars)

```
CardDef  { key: oracle_id | "token:<slug>", name, printed{…from Scryfall, never LLM}, abilities: Vec<Ability>,
           support{status: supported|partial|unsupported|needs-review, reasons}, meta{compiler_version, schema_version, source_hash, model} }
Ability  = Keyword{keyword, params?} | Spell{targets?, additional_costs?, effects, modal?} | Activated{cost, targets?, effects, modal?, restrictions?, is_mana_ability?}
         | Triggered{on: TriggerEvent, condition?, intervening_if?, optional?, targets?, effects, modal?, zones?}
         (modal = {min = 1, max = 1, modes: [{text, targets?, effects}]}: chosen before targets, CR 700.2; a mode's Target{index} counts in its own targets)
         | Static{effect: StaticEffect, condition?} | Replacement{event, condition?, replace_with: Vec<Effect> | Prevent}
         | Unsupported{text, reason, proposal?{name, description, example_params}}
TargetSpec = Object{selector, upTo?} | Player{who} | Any   (upTo = N: none to N different objects, one Target{index} naming them all)
Ref      = Self | Controller | Opponent | EachPlayer | EachOpponent | Target{index} | Triggered{var} | Enchanted | Equipped | Var{name} | TargetController | DefenderOf{object}…
ObjectSelector { zone?, controller?, types?, subtypes?, supertypes?, colors?, keywords?, excludingTypes?, excludingSubtypes?, excludingKeywords?, anyOf?: [ObjectSelector], tapped?, token?, attacking?, other?, self?, power/toughness/mana_value cmp?, with_counters?, named?, entered_this_turn?, attached_to?, is?: Self|Enchanted|Equipped }
Amount   = Const(n) | X | Var | Count{of} | CountersOn | PowerOf | ToughnessOf | Life | HandSize | TriggeredAmount | Add/Sub/Mul/Max/Min | Half
Condition= Compare | Exists | IsYourTurn | Phase | WasKicked | Matches | ThisTurn{event} | Not/And/Or | SelfIsAttacking…
Effect   (42) DealDamage{source?}, Destroy, Exile{until?}, ReturnToHand, PutOntoBattlefield, Sacrifice, Tap/Untap, Attach, Fight, Counter{unless_pays?},
         Draw, Discard, Mill, GainLife, LoseLife, Scry, Surveil, SearchLibrary, AddMana, CreateToken, PumpPT, SetPT, GainKeyword, LoseAllAbilities,
         AddType, CantAttack/Block, CantBeBlocked, GainControl, PreventDamage, GrantAbility, AddCounters, RemoveCounters,
         If, ForEach, Let, Choose, May, Repeat, DelayedTrigger, UnlessPays          (with `duration` where a floating effect is created)
StaticEffect: ModifyPT, SetPT, GrantKeywords, GrantAbility, AddTypes, CDA, CantAttack, CantBlock, CantBeBlockedBy, MustAttack, CantBeTargeted,
         CostModification, EntersTapped, EntersWithCounters, HasFlash, AdditionalLandDrop, MaxHandSize, CantGainLife
TriggerEvent (~25): EntersBattlefield, LeavesBattlefield, Dies, Attacks, Blocks, BecomesBlocked, DealsDamage/DealtDamage{object, combatOnly?, noncombat?, toPlayer?}, LifeGained, LifeLost,
         SpellCast, CounterPlaced, Draws, Discards, Sacrificed, Tapped, TokenCreated, PhaseStep{step, whose}, LandPlayed, BecomesTarget, OneOrMore{…}
ReplacementEvent: WouldBeDealtDamage, WouldDie, WouldEnterBattlefield, WouldDraw, WouldGainLife, WouldBePutIntoGraveyard
Duration: EndOfTurn | YourNextTurn | Permanent | WhileAttached | WhileSourceOnBattlefield | ThisTurn
```

Why it stays finite: the ~3,000 texts factor into a few hundred shapes (trigger × condition ×
effect list) over 42 verbs; the long tail lives in parameters. The schema is closed and strict, so
the compiler can only compose; a missing verb can only be expressed as `Unsupported{proposal}`,
which is how gaps are detected. Every ability carries its oracle `text`. Keywords and tokens are
engine-owned templates the LLM never compiles. Rust exhaustive `match` guarantees every variant is
handled by the interpreter, the renderer and the legality code.

Worked examples (oracle text from the Scryfall cache):
- **Pacifism** → `Keyword Enchant{creature}` + `Static CantAttack{Enchanted}` + `Static CantBlock{Enchanted}`.
- **Bake into a Pie** → `Spell{targets:[creature], effects:[Destroy{Target}, CreateToken{Food}]}`; `Food` =
  `token:food` with `Activated{cost:[{2}, Tap, Sacrifice Self], effects:[GainLife You 3]}`.
- **Vengeful Bloodwitch** → `Triggered{on: Dies{creature, controller You}, zones:[Battlefield, Graveyard],
  targets:[player Opponent], effects:[LoseLife Target 1, GainLife You 1]}`.
- **Burst Lightning** → `Keyword Kicker{{4}}` + `Spell{targets:[AnyTarget], effects:[If{WasKicked, DealDamage 4, DealDamage 2}]}`.
- **Serra Angel** → two `Keyword`s; fast path, never reaches the LLM.
- **Abrade** → `Spell{effects: [], modal{min 1, max 1, modes: [{targets:[creature], effects:[DealDamage Target 3]},
  {targets:[artifact], effects:[Destroy Target]}]}}`; each mode's `Target{0}` is its own target.

### Scenario DSL (`engine::testing`, also served over the bridge as `run_scenario`)

`setup{turn, phase, players{life, hand, battlefield[{card, tapped, counters, attached_to}],
graveyard, library}}`, `steps[cast|activate|play_land|pass|pass_until|attack|block|decide|
resolve_stack|end_turn]`, `expect[zone|life|pt|counters|tapped|has_keyword|tokens|hand_size|
stack_empty|winner|can_attack|legal_targets]`. The runner builds state directly, drives `advance`
with a scripted agent that answers exactly the steps and fails on any unexpected request. Used by
the rules corpus, per-card tests, and golden replays.

### Policy pilot (`arena::policy`, MTG-48)

A pilot that is a trained network, answering inside the native arena at engine speed. The
pipeline is four pieces: `features` (a view and a question as numbers), `mtg-engine record` (a
teacher's answers as records), `training/` (PyTorch, the only Python in the repo) and `net` +
`PolicyPilot` (the weights, run with a hand-rolled multiply — no ML crate).

```bash
mise exec -- cargo build --release --bin mtg-engine
./target/release/mtg-engine record --cards data/cards/compiled --pilot greedy \
  --games 3000 --seed greedy-v1 --out data/policies/datasets/greedy-v1
uv run --project training train --data data/policies/datasets/greedy-v1 \
  --out data/policies/greedy-v1.json
uv run --project training evaluate --policy data/policies/greedy-v1.json \
  --pilot policy --opponent random --games 50
./target/release/mtg-engine fuzz --seeds 200 --pilot policy --policy data/policies/greedy-v1.json
```

**Questions.** A request is split into the questions the network answers, each a pick of one row
out of the legal options, so the pilot is legal by construction:

| Request | Questions | Rows |
|---|---|---|
| `priority` | one | every option, `pass` among them (activations stop after 3 in one step) |
| `mulligan` | one | `keep`, `mulligan` |
| `declareAttackers` | one per candidate that need not attack | hold, attack |
| `declareBlockers` | one per attacker, in request order, while enough blockers are free (`min_blockers`) | no block, then each free blocker; menace takes the next best by score |
| `chooseTargets` | one | every legal target; the best `max(min, 1)` are taken |

Everything else (`payMana`, damage assignment, `{X}`, modes, costs, card choices, arranging,
yes/no, trigger order) is answered as `GreedyPilot` answers it. A question with one row is
never recorded and never asks the network.

**Features** (`FEATURE_VERSION` 1). A card is 38 numbers: mana value; colours W U B R G;
colourless; creature, land, instant, sorcery, artifact, enchantment, planeswalker, battle; printed
power, printed toughness, damage; tapped, summoning sick, token; attacking, blocking; flying,
reach, trample, deathtouch, lifelink, first/double strike, vigilance, haste, menace,
hexproof/ward, indestructible, defender, flash; has a non-mana activated ability, has a
triggered ability. Mana value, colours, keywords and abilities come from the card index by name
(`CardTable`), because a `CardView` carries none of them; counters and continuous effects are
invisible, as they are to greedy, because the view is printed characteristics only.

The **state vector** (311) is the same for every question off one view:

| Offset | Size | What |
|---|---|---|
| 0 | 11 | me: life, poison, library, hand, graveyard, mulligans, lands, untapped lands, creatures, their power, their toughness |
| 11 | 11 | the opponent, the same |
| 22 | 18 | turn number, my turn?, on the play?, step one-hot (13), land drops left, stack size |
| 40 | 7 × 38 | summed card features of my hand, my battlefield, their battlefield, my graveyard, their graveyard, the stack, exile |
| 306 | 5 | question kind one-hot: priority, mulligan, attack, block, target |

An **option row** (98) is: the option kind one-hot (13: pass, land, cast, cast-manually,
activate, keep, mulligan, hold, attack, no-block, block, target-player, target-card), the
subject card's 38 features (the card played, cast, activated, attacking, blocking or targeted;
zeros for none), a context card's 38 (the attacker a blocker would block, the spell a target is
for), and 9 relations: subject is mine, is theirs, the option's mana value, needs targets, how
many of their untapped creatures kill this attacker and live, how many untapped creatures they
have, the blocker kills the attacker, the blocker survives it, the attack is lethal unblocked.
`features.rs` pins both lengths in a test; a change to either bumps `FEATURE_VERSION`.

**Records** (`record.rs`). `dataset.json` names the layout, dimensions, the question
kinds in `kind`-byte order, teacher, opponent (`null` when the teacher played itself and both
seats were recorded; otherwise only the teacher's seat is), seed, `cardsHash` and counts; `records.bin` is the records end to end, little-endian: `u32` game index,
`u8` question kind, `u8` seat, `i8` outcome for that seat (1, 0, −1), `i8` its final life minus
the other seat's, clamped to ±127 (padding, zero, before MTG-49), `u16` option
count `n`, `u16` the teacher's option, then 311 `f32` of state and `n × 98` `f32` of rows. Every
ordered pair of the decks is played in turn on per-game seeds, so the file is the same bytes
whatever the thread count. Datasets live under `data/policies/datasets/` and are gitignored (a
3,000-game greedy dataset is 251,086 records, 593 MB). The splitting into questions lives once,
in `features.rs` (`asks_attack`, `free_blockers`), for the pilot that asks and the recorder that
writes down.

**Network and weights.** A state tower `311 → 128 → 64` (Linear + ReLU each) whose output is
concatenated to each row, and an option tower `64 + 98 → 96 → 48 → 1` (ReLU between, the last
linear); 68,545 parameters. Training is cross-entropy over each record's rows against the
teacher's pick; agreement is measured on games held out whole (every tenth game index). The
weights are one JSON object:

```json
{ "format": "mtg-lab-policy", "featureVersion": 1, "stateDim": 311, "optionDim": 98,
  "stateMean": [311], "stateStd": [311], "optionMean": [98], "optionStd": [98],
  "stateLayers": [{ "weight": [[out][in]], "bias": [out] }, …],
  "optionLayers": [{ "weight": [[out][in]], "bias": [out] }, …],
  "training": { "record": "…", "command": "…", "cardsHash": "…", "heldOut": { … } } }
```

Inputs are normalised as `(x − mean) / std` before the first layer (a `std` of zero is written as
one). `Network::from_json` refuses a file whose `format`, `featureVersion` or dimensions differ
from the build, or whose layers do not chain, and ignores `training`, which is there for the
reader. Rust multiplies the first option layer's state half once per question and only the row
half per option.

`data/policies/greedy-v1.json` (720 KB) is the first: greedy as the teacher, held-out agreement
89.0% (97.7% counting a pick whose row is identical to the teacher's — two copies of a land in
hand — which no feature can separate), 100% on attacks and mulligans, 98.0% on priority and 96.8%
on blocks by that measure, 70% on targets (greedy breaks ties between opposing cards by object
id). Over the ten Standard starters, 50 games per ordered pair, it wins 70.5% against random
(greedy: 70.5%) and 49.6% against greedy. It costs about 1 ms per game over greedy's 11.8 ms on
one thread; with 16 threads the starters run at ~670 games/s against greedy's ~730, both bound
by the engine's own `advance`.

**Self-play** (MTG-49). `mtg-engine selfplay` is `record` with the policy as the teacher,
sampling at `--temperature` (1 by default), against itself (both seats recorded), greedy or an
older checkpoint (`--opponent-policy`, only the learner's seat recorded); it records ~250 games/s.
`training/src/mtg_policy/selfplay.py` runs generations of record → PPO → held-out evaluation:
each generation is 4,000 mirror games, 3,000 against greedy and 3,000 against a league opponent
drawn from `greedy-v1` and every earlier generation. The return is the outcome (±1, a draw 0)
plus 0.1 × the life margin over 20, clamped; advantages are GAE(λ = 0.95, γ = 1) along each
seat's decisions, against a value network that exists only in Python (state plus which slot the
game was in). The loss is the clipped PPO objective at the sampling temperature, plus
0.02 × KL(generation that played ‖ new) and a 0.003 entropy bonus; Adam at 3e-4, four epochs of
4,096-record batches. Imitation leaves the scores so far apart that sampling never leaves the
argmax — attacks and mulligans have no entropy even at temperature 3 — so the init's last
layer is divided by 5 first (`--soften 5`), which keeps every argmax; without it, two runs
(temperature 1 and 1.5) stayed within a point of greedy for five generations. Each generation
plays greedy and `greedy-v1` at argmax on the seed `heldout-eval`, 20 games per ordered pair of
the ten starters, and the best by the lower of the two is played again on `heldout-final`, 40
games per pair; training seeds are `selfplay-g<n>-<slot>`, so no evaluated game was trained on.
`data/policies/selfplay-v1.json` (712 KB) is generation 46 of that recipe, 460,000 training games
in 73 minutes, with the recipe and both evaluations in `training`; on `heldout-final` it wins
66.5% against greedy, 65.8% against `greedy-v1` (4,000 games each, draws in the denominator) and
87.8% against random. It is the first pilot that activates abilities (Krenko, Mob Boss, every
turn), so a game can end with a thousand tokens and take a minute and a half on one thread.
`data/benchmarks/2026-12-16-selfplay/` has the curve.

---

