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
  timestamp order. "Exile it instead" of dying is done on the spot rather than queued, so a
  creature with lethal damage is not destroyed again by the next state-based action pass.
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

---

