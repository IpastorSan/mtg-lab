//! Triggered abilities: what an event sets off, and when it goes on the stack.
//!
//! A trigger is the one thing in Magic that nobody *does*. It happens because
//! something else happened, so this module hangs off [`crate::events::emit`]:
//! every event the game announces is offered to every ability that might be
//! watching ([`scan`]), and the ones that match are queued. Nothing reaches the
//! stack there. [`put_on_stack`] drains the queue at the next moment a player
//! would receive priority (CR 603.3b), which is what makes several triggers from
//! one event land in APNAP order rather than in scan order.
//!
//! # The look-back (CR 603.10)
//!
//! "Whenever this creature dies" is checked against the game as it was *before*
//! the creature left, or there is nothing on the battlefield for the selector to
//! match. [`scan`] therefore does all of its matching against `before` when it
//! is handed one — which ability is watching, whether the selector matches, what
//! the controller was — and only the **reference it queues** comes from the
//! state as it now is, so that a dies-trigger resolving from the graveyard finds
//! its own card there.
//!
//! A trigger whose `zones` list includes the battlefield has to have *been* on
//! the battlefield in that earlier world. Listing the graveyard next to it, the
//! way a dies-trigger does, says "and keep reading me once I am there" — not
//! "trigger me while I sit in the graveyard", which would make Vengeful
//! Bloodwitch drain for every creature that dies for the rest of the game.
//!
//! "This creature" needs nothing of its own here. A selector with `self: true`
//! is matched by [`layers::matches`] against the ability's source, and an
//! [`ObjectId`] survives a zone change (only its `zcc` moves), so "when this
//! creature dies" compares the dying object with the source in the earlier
//! world and finds them the same.
//!
//! # Trigger conditions come in two flavours
//!
//! `condition` narrows *whether it triggers at all* and is checked once, here.
//! `intervening_if` is CR 603.4: checked here **and** again on resolution, so
//! that removing the Goblin in response makes the ability do nothing. The second
//! check is in [`crate::cast::resolve_top`], where resolution happens.
//!
//! # Batching (CR 603.2f)
//!
//! `oneOrMore` is "whenever one or more creatures you control attack" — one
//! trigger, not one per creature. An event that is about several objects at once
//! (attackers and blockers are declared as one event) produces several
//! *occurrences* here, and a `oneOrMore` trigger takes the first of them and
//! drops the rest. An event that is about one object at a time cannot be batched
//! this way, and is not: two creatures dying are two events, whatever the
//! wording says.

use carddsl::ability::{Ability, TriggeredAbility};
use carddsl::selector::{ObjectSelector, Zone};
use carddsl::trigger::{
    TRIGGERED_AMOUNT, TRIGGERED_OBJECT, TRIGGERED_PLAYER, TRIGGERED_SOURCE, TriggerEvent,
    TriggerStep,
};

use crate::decision::{Choice, DecisionRequest, OrderTriggersRequest};
use crate::error::EngineError;
use crate::events::GameEvent;
use crate::frames::{Env, EnvValue, Scope, triggered_key};
use crate::interpreter::eval_condition;
use crate::layers::{self, controller_of};
use crate::state::{CardIndex, GameState, ObjectId, ObjectRef, QueuedTrigger, Step};

/// Offer one event to every ability that could be watching it (CR 603.2).
///
/// `before` is the game as it was immediately before the event, for the
/// leave-the-battlefield look-back of CR 603.10; `None` when the event cannot
/// have taken anything off the battlefield.
pub(crate) fn scan(
    cards: &CardIndex,
    state: &mut GameState,
    event: &GameEvent,
    before: Option<&GameState>,
) {
    // Everything is worked out against the earlier world first and collected as
    // owned values, so the borrow of `state` is over before anything is queued.
    let mut queued = {
        let world = before.unwrap_or(state);
        let mut queued = Vec::new();
        for source in watchers(world) {
            let Ok(card) = world.card_of(cards, source) else { continue };
            let abilities = crate::keywords::abilities_of(card);
            let printed = abilities.len();
            for (index, ability) in abilities.into_iter().enumerate() {
                let Ability::Triggered(it) = ability else { continue };
                if !watches_from(world, &it, source) {
                    continue;
                }
                let scope = Scope::new(Some(source), controller_of(world, source));
                let mut found = occurrences(cards, world, scope, &it.on, event);
                if matches!(it.on, TriggerEvent::OneOrMore(_)) {
                    found.truncate(1);
                }
                for env in found {
                    if !gates_open(cards, world, scope, &it, &env) {
                        continue;
                    }
                    queued.push((source, index, None, env, it.first_time_each_turn));
                }
            }
            // Layer 6 can grant a permanent a trigger its card does not print
            // ("target creature gains 'When this creature dies, …'"). It has no
            // index on the card, so it goes on the stack as the program it is,
            // with its own targets.
            // Numbered after the printed ones, so that a granted "first time
            // each turn" is remembered apart from them.
            for (n, it) in granted_triggers(cards, world, source).into_iter().enumerate() {
                if !watches_from(world, &it, source) {
                    continue;
                }
                let scope = Scope::new(Some(source), controller_of(world, source));
                for env in occurrences(cards, world, scope, &it.on, event) {
                    if gates_open(cards, world, scope, &it, &env) {
                        let once = it.first_time_each_turn;
                        queued.push((source, printed + n, Some(it.clone()), env, once));
                    }
                }
            }
        }
        queued
    };
    for (source, index, granted, env, once) in queued.drain(..) {
        let reference = state.object(source).reference();
        // "For the first time each turn": the object and the ability are
        // remembered for the rest of the turn, and a second event finds them.
        if once {
            if state.turn.triggered_once.contains(&(reference, index)) {
                continue;
            }
            state.turn.triggered_once.push((reference, index));
        }
        state.trigger_queue.push(QueuedTrigger {
            source: reference,
            controller: controller_of(state, source),
            // A granted trigger has no index on the card; it goes on the stack
            // as its own program.
            ability_index: if granted.is_some() { 0 } else { index },
            program: granted.as_ref().map(crate::cast::triggered_program),
            targets: granted.map(|it| it.targets).unwrap_or_default(),
            env,
            ordered: false,
        });
    }
    fire_delayed(state, event);
    // The turn's own history, for the conditions that ask about it.
    state.turn_events.push(event.clone());
}

/// Everywhere a triggered ability can be watching from.
///
/// The battlefield and the graveyards, plus the stack: an ability on the stack
/// is an object like any other, and a spell that says "when you cast this" is
/// watching from there. Hands and libraries are left out — nothing in v1 of the
/// DSL triggers from one, and walking two sixty-card libraries per event is a
/// cost with nothing on the other side of it.
fn watchers(state: &GameState) -> Vec<ObjectId> {
    let mut found = state.zones.battlefield.clone();
    found.extend(state.zones.stack.iter().copied());
    for player in &state.players {
        found.extend(player.graveyard.iter().copied());
    }
    found
}

/// The triggered abilities a permanent has only because something granted
/// them: its characteristics' abilities, less the ones its card prints.
fn granted_triggers(cards: &CardIndex, world: &GameState, id: ObjectId) -> Vec<TriggeredAbility> {
    if world.object(id).zone != Zone::Battlefield {
        return Vec::new();
    }
    let (Ok(card), Ok(it)) = (world.card_of(cards, id), layers::characteristics(cards, world, id))
    else {
        return Vec::new();
    };
    let printed = crate::keywords::abilities_of(card);
    it.abilities
        .into_iter()
        .filter(|ability| !printed.contains(ability))
        .filter_map(|ability| match ability {
            Ability::Triggered(it) => Some(it),
            _ => None,
        })
        .collect()
}

/// Whether the ability is watching from a zone its source was actually in.
fn watches_from(world: &GameState, ability: &TriggeredAbility, source: ObjectId) -> bool {
    let zone = world.object(source).zone;
    if ability.zones.is_empty() {
        return zone == Zone::Battlefield;
    }
    // The battlefield wins when it is one of the choices: see the module docs
    // for why a dies-trigger listing the graveyard must not fire from there.
    if ability.zones.contains(&Zone::Battlefield) {
        return zone == Zone::Battlefield;
    }
    ability.zones.contains(&zone)
}

/// CR 603.2 and the first half of CR 603.4: both gates, checked as it triggers.
fn gates_open(
    cards: &CardIndex,
    world: &GameState,
    scope: Scope,
    ability: &TriggeredAbility,
    env: &Env,
) -> bool {
    for condition in
        [ability.condition.as_ref(), ability.intervening_if.as_ref()].into_iter().flatten()
    {
        if !eval_condition(cards, world, scope, env, condition).unwrap_or(false) {
            return false;
        }
    }
    true
}

/// Every way this one event sets off this one trigger, with what it remembers.
///
/// A list rather than an `Option` because one event can be about several objects
/// — attackers are declared together — and a trigger watching for "a creature
/// attacks" goes off once per creature (CR 603.2f, and `oneOrMore` for the
/// wording that does not).
#[expect(
    clippy::too_many_lines,
    reason = "one arm per TriggerEvent, which is the table this module exists to be: \
              splitting it would put the vocabulary in two places and let one of them \
              fall behind"
)]
fn occurrences(
    cards: &CardIndex,
    world: &GameState,
    scope: Scope,
    trigger: &TriggerEvent,
    event: &GameEvent,
) -> Vec<Env> {
    let object_matches = |selector: &ObjectSelector, id: ObjectId| {
        layers::matches(cards, world, scope, selector, id).unwrap_or(false)
    };
    let one = |env: Env| vec![env];
    match trigger {
        TriggerEvent::OneOrMore(it) => occurrences(cards, world, scope, &it.event, event),
        TriggerEvent::EntersBattlefield(it) => match event {
            GameEvent::ZoneChanged { object, to: Zone::Battlefield, .. }
            | GameEvent::TokenCreated { object, .. }
                if object_matches(&it.object, object.id) =>
            {
                one(bind_object(*object))
            }
            _ => Vec::new(),
        },
        TriggerEvent::LeavesBattlefield(it) => match event {
            GameEvent::ZoneChanged { object, from: Zone::Battlefield, .. }
            | GameEvent::CeasedToExist { object, from: Zone::Battlefield }
                if object_matches(&it.object, object.id) =>
            {
                one(bind_object(*object))
            }
            _ => Vec::new(),
        },
        TriggerEvent::Dies(it) => match event {
            GameEvent::Died { object } if object_matches(&it.object, object.id) => {
                one(bind_object(*object))
            }
            _ => Vec::new(),
        },
        TriggerEvent::Attacks(it) => match event {
            GameEvent::AttackersDeclared { attackers, .. } => {
                each_object(attackers, |id| object_matches(&it.object, id))
            }
            _ => Vec::new(),
        },
        TriggerEvent::Blocks(it) => match event {
            GameEvent::BlockersDeclared { blockers, .. } => {
                each_object(blockers, |id| object_matches(&it.object, id))
            }
            _ => Vec::new(),
        },
        TriggerEvent::BecomesBlocked(it) => match event {
            GameEvent::BecameBlocked { object } if object_matches(&it.object, object.id) => {
                one(bind_object(*object))
            }
            _ => Vec::new(),
        },
        TriggerEvent::DealsDamage(it) | TriggerEvent::DealtDamage(it) => {
            let dealt = matches!(trigger, TriggerEvent::DealsDamage(_));
            let (source, victim, hit_player, amount) = match event {
                GameEvent::ObjectDamaged { object, amount, source } => {
                    (*source, Some(*object), None, *amount)
                }
                GameEvent::PlayerDamaged { player, amount, source } => {
                    (*source, None, Some(*player), *amount)
                }
                _ => return Vec::new(),
            };
            // CR 510.2: combat damage is what the damage step itself deals.
            // Anything else in that step comes from a spell or ability
            // resolving, and that is noncombat damage.
            let combat = matches!(world.turn.step, Step::FirstStrikeDamage | Step::CombatDamage)
                && world.resolving.is_none();
            if (it.combat_only && !combat) || (it.noncombat && combat) {
                return Vec::new();
            }
            if let Some(who) = &it.to_player
                && !hit_player.is_some_and(|player| layers::is_player(world, scope, who, player))
            {
                return Vec::new();
            }
            // `dealsDamage` filters on who dealt it; `dealtDamage` on who took it.
            let watched = if dealt { source.map(|it| it.id) } else { victim.map(|it| it.id) };
            let Some(watched) = watched else { return Vec::new() };
            // A source is described wherever it is: a burn spell deals its
            // damage from the stack, and "a source you control" means it too.
            let matched = if dealt && it.object.zone.is_none() {
                layers::matches_fields(cards, world, scope, &it.object, watched, !scope.printed)
                    .unwrap_or(false)
            } else {
                object_matches(&it.object, watched)
            };
            if !matched {
                return Vec::new();
            }
            let mut env = Env::new();
            if let Some(source) = source {
                env.insert(triggered_key(TRIGGERED_SOURCE), EnvValue::Object { object: source });
            }
            match event {
                GameEvent::ObjectDamaged { object, .. } => {
                    env.insert(
                        triggered_key(TRIGGERED_OBJECT),
                        EnvValue::Object { object: *object },
                    );
                }
                GameEvent::PlayerDamaged { player, .. } => {
                    env.insert(
                        triggered_key(TRIGGERED_PLAYER),
                        EnvValue::Player { player: *player },
                    );
                }
                _ => {}
            }
            env.insert(triggered_key(TRIGGERED_AMOUNT), number(amount));
            one(env)
        }
        TriggerEvent::LifeGained(it) => match event {
            GameEvent::LifeGained { player, amount }
                if layers::is_player(world, scope, &it.player, *player) =>
            {
                one(bind_player_amount(*player, *amount))
            }
            _ => Vec::new(),
        },
        TriggerEvent::LifeLost(it) => match event {
            GameEvent::LifeLost { player, amount }
                if layers::is_player(world, scope, &it.player, *player) =>
            {
                one(bind_player_amount(*player, *amount))
            }
            _ => Vec::new(),
        },
        TriggerEvent::SpellCast(it) => match event {
            GameEvent::SpellCast { player, object }
                if layers::is_player(world, scope, &it.caster, *player) =>
            {
                // A spell is on the stack, and a selector looks at the
                // battlefield unless it is told otherwise (CR 109.2).
                let on_the_stack = ObjectSelector { zone: Some(Zone::Stack), ..it.spell.clone() };
                if !object_matches(&on_the_stack, object.id) || excluded(cards, world, *object, it)
                {
                    return Vec::new();
                }
                let mut env = bind_object(*object);
                env.insert(triggered_key(TRIGGERED_PLAYER), EnvValue::Player { player: *player });
                one(env)
            }
            _ => Vec::new(),
        },
        TriggerEvent::CounterPlaced(it) => match event {
            GameEvent::CountersAdded { object, counter, count }
                if it.counter.is_none_or(|wanted| wanted == *counter)
                    && object_matches(&it.object, object.id) =>
            {
                let mut env = bind_object(*object);
                env.insert(triggered_key(TRIGGERED_AMOUNT), number(*count));
                one(env)
            }
            _ => Vec::new(),
        },
        TriggerEvent::Draws(it) => match event {
            GameEvent::CardDrawn { player, .. }
                if layers::is_player(world, scope, &it.player, *player) =>
            {
                let mut env = Env::new();
                env.insert(triggered_key(TRIGGERED_PLAYER), EnvValue::Player { player: *player });
                one(env)
            }
            _ => Vec::new(),
        },
        TriggerEvent::Discards(it) => match event {
            GameEvent::CardDiscarded { player, object }
                if layers::is_player(world, scope, &it.player, *player)
                    && it.object.as_ref().is_none_or(|selector| {
                        object_matches(
                            &ObjectSelector { zone: Some(Zone::Graveyard), ..selector.clone() },
                            object.id,
                        )
                    }) =>
            {
                let mut env = bind_object(*object);
                env.insert(triggered_key(TRIGGERED_PLAYER), EnvValue::Player { player: *player });
                one(env)
            }
            _ => Vec::new(),
        },
        TriggerEvent::Sacrificed(it) => match event {
            GameEvent::Sacrificed { object } if object_matches(&it.object, object.id) => {
                one(bind_object(*object))
            }
            _ => Vec::new(),
        },
        TriggerEvent::Tapped(it) => match event {
            GameEvent::Tapped { object } if object_matches(&it.object, object.id) => {
                one(bind_object(*object))
            }
            _ => Vec::new(),
        },
        TriggerEvent::Untapped(it) => match event {
            GameEvent::Untapped { object } if object_matches(&it.object, object.id) => {
                one(bind_object(*object))
            }
            _ => Vec::new(),
        },
        TriggerEvent::TokenCreated(it) => match event {
            GameEvent::TokenCreated { object, .. } if object_matches(&it.object, object.id) => {
                let mut env = bind_object(*object);
                env.insert(triggered_key(TRIGGERED_AMOUNT), number(1));
                one(env)
            }
            _ => Vec::new(),
        },
        TriggerEvent::LandPlayed(it) => match event {
            GameEvent::LandPlayed { player, object }
                if layers::is_player(world, scope, &it.player, *player) =>
            {
                let mut env = bind_object(*object);
                env.insert(triggered_key(TRIGGERED_PLAYER), EnvValue::Player { player: *player });
                one(env)
            }
            _ => Vec::new(),
        },
        // "Whenever *this* becomes the target": the permanent the ability is
        // printed on, and nothing else (CR 603.2 read through the wording).
        TriggerEvent::BecomesTarget(it) => match event {
            GameEvent::BecameTarget { object, source, player }
                if Some(object.id) == scope.source
                    && layers::is_player(world, scope, &it.by, *player) =>
            {
                let mut env = Env::new();
                env.insert(triggered_key(TRIGGERED_OBJECT), EnvValue::Object { object: *source });
                env.insert(triggered_key(TRIGGERED_PLAYER), EnvValue::Player { player: *player });
                one(env)
            }
            _ => Vec::new(),
        },
        TriggerEvent::PhaseStep(it) => match event {
            GameEvent::StepBegan { step, active }
                if engine_step(it.step) == *step
                    && layers::is_player(world, scope, &it.whose, *active) =>
            {
                one(Env::new())
            }
            _ => Vec::new(),
        },
    }
}

/// Whether a spell the trigger watches is excluded by its type filter.
///
/// "Whenever you cast a noncreature spell" is `excludingTypes: ["creature"]`, so
/// a spell carrying any listed type is not one this trigger wanted.
fn excluded(
    cards: &CardIndex,
    world: &GameState,
    spell: ObjectRef,
    it: &carddsl::trigger::SpellEvent,
) -> bool {
    if it.excluding_types.is_empty() {
        return false;
    }
    let Ok(card) = world.card_of(cards, spell.id) else { return true };
    it.excluding_types.iter().any(|kind| card.printed.types.contains(kind))
}

/// One occurrence per object in a list, for the events that carry several.
fn each_object(objects: &[ObjectRef], mut wanted: impl FnMut(ObjectId) -> bool) -> Vec<Env> {
    objects.iter().filter(|it| wanted(it.id)).map(|it| bind_object(*it)).collect()
}

/// The environment a trigger about one object remembers.
fn bind_object(object: ObjectRef) -> Env {
    let mut env = Env::new();
    env.insert(triggered_key(TRIGGERED_OBJECT), EnvValue::Object { object });
    env
}

/// The environment a trigger about a player and a number remembers.
fn bind_player_amount(player: crate::state::PlayerId, amount: u32) -> Env {
    let mut env = Env::new();
    env.insert(triggered_key(TRIGGERED_PLAYER), EnvValue::Player { player });
    env.insert(triggered_key(TRIGGERED_AMOUNT), number(amount));
    env
}

/// A captured count, as the environment stores one.
fn number(value: u32) -> EnvValue {
    EnvValue::Number { value: i32::try_from(value).unwrap_or(i32::MAX) }
}

/// The engine's step a trigger's step names.
///
/// The exhaustive `match` is the point: `carddsl` cannot name [`Step`], so this
/// is what holds the two lists together.
pub(crate) const fn engine_step(step: TriggerStep) -> Step {
    match step {
        TriggerStep::Upkeep => Step::Upkeep,
        TriggerStep::Draw => Step::Draw,
        TriggerStep::PrecombatMain => Step::PrecombatMain,
        TriggerStep::BeginningOfCombat => Step::BeginningOfCombat,
        TriggerStep::DeclareAttackers => Step::DeclareAttackers,
        TriggerStep::DeclareBlockers => Step::DeclareBlockers,
        TriggerStep::EndOfCombat => Step::EndOfCombat,
        TriggerStep::PostcombatMain => Step::PostcombatMain,
        TriggerStep::EndStep => Step::EndStep,
    }
}

/// Whether the game is in the step a condition names.
#[must_use]
pub fn step_matches(state: &GameState, step: TriggerStep) -> bool {
    state.turn.step == engine_step(step)
}

/// How many times something happened this turn (the `thisTurn` condition).
///
/// Matched against the turn's recorded events with the board as it is *now*,
/// which is the one place this engine cannot look back: an event about a
/// creature that has since left is counted only if the selector still fits what
/// is left of it. A condition that asks "did a creature die this turn" with no
/// further narrowing — which is what cards actually say — is unaffected.
///
/// # Errors
///
/// Never; the `Result` is here because its caller is fallible and threading one
/// more `unwrap_or` through the condition tree would hide a real error later.
pub fn count_this_turn(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    trigger: &TriggerEvent,
) -> Result<u32, EngineError> {
    let mut count = 0;
    for event in &state.turn_events {
        count += u32::try_from(occurrences(cards, state, scope, trigger, event).len())
            .unwrap_or(u32::MAX);
    }
    Ok(count)
}

/// Fire every delayed trigger whose moment this event is (CR 603.7).
fn fire_delayed(state: &mut GameState, event: &GameEvent) {
    let mut fired = Vec::new();
    let mut waiting = std::mem::take(&mut state.delayed_triggers);
    waiting.retain(|delayed| {
        if !is_moment(delayed, event) {
            return true;
        }
        fired.push(QueuedTrigger {
            // A delayed trigger has no ability to point at: it *is* a program.
            source: delayed.source.unwrap_or(ObjectRef { id: ObjectId(u32::MAX), zcc: u32::MAX }),
            controller: delayed.controller,
            ability_index: 0,
            program: Some(delayed.program.clone()),
            targets: Vec::new(),
            env: delayed.env.clone(),
            ordered: false,
        });
        false
    });
    state.delayed_triggers = waiting;
    state.trigger_queue.extend(fired);
}

/// Whether this event is the moment a delayed trigger was waiting for.
fn is_moment(delayed: &crate::state::DelayedTrigger, event: &GameEvent) -> bool {
    use carddsl::effect::Delay;
    match (delayed.when, event) {
        (Delay::NextEndStep, GameEvent::StepBegan { step: Step::EndStep, .. })
        | (Delay::EndOfCombat, GameEvent::StepBegan { step: Step::EndOfCombat, .. }) => true,
        (Delay::YourNextUpkeep, GameEvent::StepBegan { step: Step::Upkeep, active }) => {
            *active == delayed.controller
        }
        (
            Delay::SourceLeaves,
            GameEvent::ZoneChanged { object, from: Zone::Battlefield, .. }
            | GameEvent::CeasedToExist { object, from: Zone::Battlefield },
        ) => delayed.source.is_some_and(|it| it.id == object.id),
        _ => false,
    }
}

/// Put the next queued trigger on the stack, or ask for an order first.
///
/// One trigger per call: putting one on the stack can ask its controller for a
/// target, and a question is the end of a call. `true` means something happened
/// and the caller should come round again.
///
/// # Errors
///
/// As [`crate::cast::advance_casting`].
pub(crate) fn put_on_stack(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
) -> Result<bool, EngineError> {
    let Some(player) = next_in_apnap(state) else { return Ok(false) };
    // CR 603.3b: a player with several *distinct* triggers chooses the order
    // they go on the stack in. Several copies of one trigger are the same in
    // either order, so nobody is asked.
    let waiting: Vec<usize> = state
        .trigger_queue
        .iter()
        .enumerate()
        .filter(|(_, it)| it.controller == player)
        .map(|(index, _)| index)
        .collect();
    // `ordered` is what stops the question being asked again for the ones still
    // waiting: the answer covers the whole batch, not one trigger.
    let unasked = waiting.iter().filter(|it| !state.trigger_queue[**it].ordered).count();
    if unasked > 1 && distinct(state, &waiting) > 1 {
        ask_for_order(cards, state, player, &waiting);
        return Ok(true);
    }
    let Some(index) = waiting.first().copied() else { return Ok(false) };
    let queued = state.trigger_queue.remove(index);
    crate::cast::begin_trigger(cards, state, events, &queued)?;
    Ok(true)
}

/// The player whose queued triggers go on the stack next (CR 603.3b).
fn next_in_apnap(state: &GameState) -> Option<crate::state::PlayerId> {
    state
        .turn_order()
        .into_iter()
        .find(|player| state.trigger_queue.iter().any(|it| it.controller == *player))
}

/// How many different abilities these queued triggers are.
fn distinct(state: &GameState, waiting: &[usize]) -> usize {
    let mut seen: Vec<(String, usize)> = Vec::new();
    for index in waiting {
        let queued = &state.trigger_queue[*index];
        let key = (state.object(queued.source.id).card.clone(), queued.ability_index);
        if !seen.contains(&key) {
            seen.push(key);
        }
    }
    seen.len()
}

/// Ask a player which of their triggers goes on the stack first.
fn ask_for_order(
    cards: &CardIndex,
    state: &mut GameState,
    player: crate::state::PlayerId,
    waiting: &[usize],
) {
    let triggers: Vec<Choice> = waiting
        .iter()
        .map(|index| {
            let queued = &state.trigger_queue[*index];
            let name = state
                .card_of(cards, queued.source.id)
                .map_or_else(|_| "an ability".to_owned(), |card| card.name.clone());
            Choice { id: trigger_id(*index), text: name }
        })
        .collect();
    state.ask(DecisionRequest::OrderTriggers(OrderTriggersRequest { player, triggers }));
}

/// The option id one queued trigger is named by while it is being ordered.
#[must_use]
pub fn trigger_id(index: usize) -> String {
    format!("trigger:{index}")
}

/// Read the index back out of one of those ids.
#[must_use]
pub fn trigger_in_id(id: &str) -> Option<usize> {
    id.strip_prefix("trigger:")?.parse().ok()
}

/// Put one player's triggers in the order they chose, last one first.
///
/// The stack resolves top down, so the trigger a player wants to resolve *last*
/// goes on first. The answer is read the way every list decision is read — first
/// named, first on the stack — and the queue is left in that order.
pub(crate) fn reorder(state: &mut GameState, chosen: &[usize]) {
    let mut moved: Vec<QueuedTrigger> = Vec::with_capacity(chosen.len());
    for index in chosen {
        if let Some(queued) = state.trigger_queue.get(*index) {
            let mut queued = queued.clone();
            queued.ordered = true;
            moved.push(queued);
        }
    }
    let mut left: Vec<QueuedTrigger> = state
        .trigger_queue
        .iter()
        .enumerate()
        .filter(|(index, _)| !chosen.contains(index))
        .map(|(_, it)| it.clone())
        .collect();
    moved.append(&mut left);
    state.trigger_queue = moved;
}
