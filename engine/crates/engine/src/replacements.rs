//! Replacement effects: the events that never happen (CR 614, CR 616).
//!
//! A replacement is not a trigger. Nothing goes on the stack, nobody gets
//! priority, and there is nothing to respond to: the event a replacement watches
//! for simply does not occur, and something else occurs in its place. "If a
//! creature would die, exile it instead" means the creature never died, so a
//! dies-trigger never saw anything.
//!
//! That shape is why this cannot live inside [`crate::events::emit`]. An event
//! is announced *after* the change it describes, and a replacement has to run
//! *before* it — so each of the mutating funnels asks here first, and the answer
//! it gets back is what it actually does:
//!
//! | Funnel | Asks |
//! | --- | --- |
//! | [`crate::interpreter::damage_object`] / `damage_player` | [`would_be_dealt_damage`] |
//! | [`crate::interpreter::change_life`] | [`would_gain_life`] |
//! | [`crate::interpreter::draw_card`] | [`would_draw`] |
//! | [`crate::sba::die`] | [`would_die`] |
//! | [`crate::events::move_zone`] into a graveyard | [`to_graveyard`] |
//! | [`crate::events::move_zone`] onto the battlefield | [`entering`] |
//!
//! # Applied once, then checked again (CR 616.1)
//!
//! A replacement that has applied to an event cannot apply to it again, or "if
//! damage would be dealt, prevent 1 of it" would prevent all of it one point at
//! a time. Every pass therefore keeps the list of `(source, ability)` pairs it
//! has already used and goes round again until nothing new applies, which is
//! exactly what CR 616.1 describes.
//!
//! # Two deviations, both deliberate
//!
//! **Nobody is asked which one applies first.** CR 616.1 gives the choice to the
//! affected object's controller when several replacements could apply. A
//! question asked here would have to be resumable, and a replacement runs deep
//! inside a state-based action and inside combat damage, neither of which can
//! park — the same reason `docs/engine-design.md` already records for the legend
//! rule. They are applied in timestamp order instead.
//!
//! **A replacement that says "instead, do this" queues its effects.** The
//! effects go on the frame stack rather than running here, because running a
//! program is what [`crate::frames`] is for and it is what can pause. The
//! original event does not happen, which is the part that matters, and the
//! replacement's own effects happen a moment later than the rules say — after
//! the funnel that asked has returned, rather than in place of it.
//!
//! Entering the battlefield is the exception to that second rule, and it is the
//! exception in the rules too (CR 614.1c): "enters tapped" and "enters with two
//! `+1/+1` counters" *modify* the event rather than replacing it, so the
//! permanent still arrives and the modifications are applied to it before
//! anything is announced.

use carddsl::ability::{Ability, ReplaceWith};
use carddsl::amount::CounterKind;
use carddsl::selector::{ObjectSelector, Zone};
use carddsl::trigger::{ReplacementEvent, TRIGGERED_OBJECT, TRIGGERED_PLAYER};

use crate::error::EngineError;
use crate::events::GameEvent;
use crate::frames::{Env, EnvValue, Frame, Scope, triggered_key};
use crate::interpreter::Hit;
use crate::layers;
use crate::state::{CardIndex, Continuous, GameState, ObjectId, ObjectRef, PlayerId, Step};

/// What a funnel proposes to do, before anything has been allowed to change it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Proposed {
    /// Damage is about to be dealt to something, by this source if it is
    /// still an object.
    Damage(Hit, Option<ObjectId>),
    /// A permanent is about to be destroyed or take lethal damage.
    Die(ObjectId),
    /// A permanent is about to arrive on the battlefield.
    Enter(ObjectId),
    /// A player is about to draw.
    Draw(PlayerId),
    /// A player is about to gain life.
    GainLife(PlayerId),
    /// A card is about to be put into a graveyard.
    ToGraveyard(ObjectId, Zone),
}

/// Where a replacement comes from: one of a card's abilities, or a floating
/// effect a resolution created, which has no index and is named by its
/// timestamp instead.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Origin {
    /// The nth ability of this permanent.
    Printed(ObjectId, usize),
    /// The floating effect with this timestamp.
    Floating(u64),
}

/// One replacement that could apply to a proposed event.
struct Candidate {
    /// Where it comes from, which is how a pass remembers it was used.
    origin: Origin,
    /// Its place in timestamp order, which is the order they are applied in.
    timestamp: u64,
    /// What happens instead.
    replace_with: ReplaceWith,
    /// What its program runs as the source of.
    source: Option<ObjectRef>,
    /// Who it acts for.
    controller: PlayerId,
}

/// How much damage is actually dealt, after shields and replacements.
///
/// Returns what is left of it; zero means the damage event does not happen at
/// all, which is what CR 615.1 calls prevention.
pub(crate) fn would_be_dealt_damage(
    cards: &CardIndex,
    state: &mut GameState,
    hit: Hit,
    source: Option<ObjectId>,
    amount: u32,
) -> u32 {
    if amount == 0 {
        return 0;
    }
    let mut left = spend_shields(state, hit, amount);
    if left == 0 {
        return 0;
    }
    if applies(cards, state, Proposed::Damage(hit, source)) {
        left = 0;
    }
    left
}

/// Whether the permanent actually dies (CR 614: "instead" may say otherwise).
///
/// "Exile it instead" is done here and now rather than queued: a creature
/// with lethal damage left on the battlefield until a frame ran would be
/// destroyed again by every state-based action pass in between.
pub(crate) fn would_die(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
) -> bool {
    let queued = state.frames.len();
    if !applies(cards, state, Proposed::Die(id)) {
        return true;
    }
    if state.frames.len() == queued + 1
        && state.frames.last().is_some_and(|it| exiles_it(&it.program))
    {
        state.frames.pop();
        crate::events::move_zone(cards, state, events, id, Zone::Exile);
    }
    false
}

/// Whether a replacement's program is exactly "exile it", the object the event
/// was about.
fn exiles_it(program: &[carddsl::effect::Effect]) -> bool {
    let it = carddsl::selector::Ref::Triggered(carddsl::selector::TriggeredRef {
        var: TRIGGERED_OBJECT.to_owned(),
    });
    matches!(program, [carddsl::effect::Effect::Exile(exile)] if exile.target == it && exile.until.is_none())
}

/// Whether the card actually reaches the graveyard.
pub(crate) fn to_graveyard(
    cards: &CardIndex,
    state: &mut GameState,
    id: ObjectId,
    from: Zone,
) -> bool {
    !applies(cards, state, Proposed::ToGraveyard(id, from))
}

/// Whether the player actually draws.
pub(crate) fn would_draw(cards: &CardIndex, state: &mut GameState, player: PlayerId) -> bool {
    !applies(cards, state, Proposed::Draw(player))
}

/// How much life is actually gained.
///
/// Zero for a player who can't gain life at all (CR 614.6 read as a static),
/// which is the one replacement-shaped rule the DSL says as a static ability.
pub(crate) fn would_gain_life(
    cards: &CardIndex,
    state: &mut GameState,
    player: PlayerId,
    amount: u32,
) -> u32 {
    let stopped = layers::player_rule(cards, state, player, layers::PlayerRule::CantGainLife)
        .unwrap_or(0)
        > 0;
    if stopped || applies(cards, state, Proposed::GainLife(player)) {
        return 0;
    }
    amount
}

/// Apply everything that modifies a permanent as it arrives (CR 614.1c).
///
/// Called from inside the zone-change funnel, after the move and before the
/// event is announced, so that whatever sees the permanent arrive sees it tapped
/// and with its counters already on it.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] for a card missing from the index.
pub(crate) fn entering(
    cards: &CardIndex,
    state: &mut GameState,
    id: ObjectId,
) -> Result<(), EngineError> {
    let (tapped, counters) = layers::entry_modifiers(cards, state, id)?;
    if tapped {
        state.object_mut(id).tapped = true;
    }
    for (kind, count) in counters {
        add_entry_counters(state, id, kind, count);
    }
    // A card may also say it as a replacement ability rather than as a static,
    // and then what it says is a little program; see the module docs for why the
    // permanent still arrives.
    applies(cards, state, Proposed::Enter(id));
    Ok(())
}

/// Put the counters a permanent enters with on it, without an event.
///
/// CR 614.1c again: it *enters with* them, so nothing "put counters on" it and
/// a counter trigger has nothing to see.
fn add_entry_counters(state: &mut GameState, id: ObjectId, kind: CounterKind, count: i32) {
    if count <= 0 {
        return;
    }
    crate::interpreter::put_counters(state, id, kind, count);
}

/// Spend any prevention shields protecting this, and say what is left.
fn spend_shields(state: &mut GameState, hit: Hit, amount: u32) -> u32 {
    let mut left = amount;
    for floating in &mut state.effects {
        if left == 0 {
            break;
        }
        let Continuous::PreventDamage { remaining } = &mut floating.effect else { continue };
        let protects = match hit {
            Hit::Object(id) => floating.affected.iter().any(|it| it.id == id),
            Hit::Player(player) => floating.affected_players.contains(&player),
        };
        if !protects {
            continue;
        }
        match remaining {
            None => return 0,
            Some(shield) => {
                let spent = (*shield).min(left);
                *shield -= spent;
                left -= spent;
            }
        }
    }
    // A shield with nothing left to prevent is over (CR 615.4).
    state
        .effects
        .retain(|it| !matches!(it.effect, Continuous::PreventDamage { remaining: Some(0) }));
    left
}

/// Run the CR 616 pass, and say whether the event was replaced away.
///
/// `true` means the proposed event does not happen. Whatever happens instead has
/// been queued as a frame by then, or applied directly for the one event that is
/// modified rather than replaced.
fn applies(cards: &CardIndex, state: &mut GameState, proposed: Proposed) -> bool {
    let mut used: Vec<Origin> = Vec::new();
    let mut replaced = false;
    // CR 616.1: apply one, then look again — a replacement that was not
    // applicable before the last one ran may be applicable now.
    while let Some(candidate) = next_candidate(cards, state, proposed, &used) {
        used.push(candidate.origin);
        match candidate.replace_with {
            ReplaceWith::Prevent => replaced = true,
            ReplaceWith::Effects(it) => {
                queue(state, candidate.source, candidate.controller, proposed, it.effects);
                // Entering the battlefield is modified, not replaced; every
                // other event the instead-effects stand in for.
                replaced |= !matches!(proposed, Proposed::Enter(_));
            }
        }
    }
    replaced
}

/// The next replacement that applies and has not been used on this event yet.
fn next_candidate(
    cards: &CardIndex,
    state: &GameState,
    proposed: Proposed,
    used: &[Origin],
) -> Option<Candidate> {
    let mut found: Option<Candidate> = None;
    let mut consider = |candidate: Candidate| {
        if found.as_ref().is_none_or(|best| candidate.timestamp < best.timestamp) {
            found = Some(candidate);
        }
    };
    for source in sources(state, proposed) {
        let Ok(card) = state.card_of(cards, source) else { continue };
        for (index, ability) in crate::keywords::abilities_of(card).iter().enumerate() {
            let Ability::Replacement(it) = ability else { continue };
            let origin = Origin::Printed(source, index);
            if used.contains(&origin) {
                continue;
            }
            let controller = layers::controller_of(state, source);
            let scope = Scope::new(Some(source), controller);
            if !watches(cards, state, scope, &it.event, proposed) {
                continue;
            }
            if let Some(condition) = &it.condition {
                let holds =
                    crate::interpreter::eval_condition(cards, state, scope, &Env::new(), condition);
                if !holds.unwrap_or(false) {
                    continue;
                }
            }
            consider(Candidate {
                origin,
                timestamp: state.object(source).timestamp,
                replace_with: it.replace_with.clone(),
                source: Some(state.object(source).reference()),
                controller,
            });
        }
    }
    // A replacement a resolution left behind watches the objects it was put
    // on, by reference: the same card back from another zone is a new object.
    let about = about(proposed).map(|id| state.object(id).reference());
    for floating in &state.effects {
        let Continuous::Replacement { event, replace_with } = &floating.effect else { continue };
        let origin = Origin::Floating(floating.timestamp);
        if used.contains(&origin) || about.is_none_or(|it| !floating.affected.contains(&it)) {
            continue;
        }
        let source = floating.source.and_then(|it| state.resolve(it)).map(|it| it.id);
        let scope = Scope::new(source, floating.controller);
        if !watches(cards, state, scope, event, proposed) {
            continue;
        }
        consider(Candidate {
            origin,
            timestamp: floating.timestamp,
            replace_with: (**replace_with).clone(),
            source: floating.source,
            controller: floating.controller,
        });
    }
    found
}

/// The object a proposed event is about, if it is about one.
const fn about(proposed: Proposed) -> Option<ObjectId> {
    match proposed {
        Proposed::Die(id)
        | Proposed::Enter(id)
        | Proposed::ToGraveyard(id, _)
        | Proposed::Damage(Hit::Object(id), _) => Some(id),
        Proposed::Damage(Hit::Player(_), _) | Proposed::Draw(_) | Proposed::GainLife(_) => None,
    }
}

/// Where a replacement for this event could be printed.
///
/// The battlefield, plus the object the event is about: a permanent replaces its
/// own arrival, and a creature replaces its own death (CR 614.12).
fn sources(state: &GameState, proposed: Proposed) -> Vec<ObjectId> {
    let mut found = state.zones.battlefield.clone();
    if let Some(id) = about(proposed) {
        if !found.contains(&id) {
            found.push(id);
        }
    }
    found
}

/// Whether one replacement event is watching for this proposed event.
fn watches(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    event: &ReplacementEvent,
    proposed: Proposed,
) -> bool {
    let object_matches = |selector: &ObjectSelector, id: ObjectId| {
        layers::matches(cards, state, scope, selector, id).unwrap_or(false)
    };
    match (event, proposed) {
        // CR 615: "damage that would be dealt by this creature" watches the
        // source, whatever it is dealt to.
        (ReplacementEvent::WouldDealDamage(it), Proposed::Damage(_, source)) => {
            if it.combat_only && !is_combat_damage(state) {
                return false;
            }
            source.is_some_and(|id| object_matches(&it.object, id))
        }
        (ReplacementEvent::WouldBeDealtDamage(it), Proposed::Damage(hit, _)) => {
            if it.combat_only && !is_combat_damage(state) {
                return false;
            }
            match hit {
                Hit::Object(id) => object_matches(&it.object, id),
                // A damage replacement that names an object cannot be watching a
                // player; an empty selector is the one that can.
                Hit::Player(_) => it.object == ObjectSelector::default(),
            }
        }
        (ReplacementEvent::WouldDie(it), Proposed::Die(id)) => object_matches(&it.object, id),
        (ReplacementEvent::WouldEnterBattlefield(it), Proposed::Enter(id)) => {
            object_matches(&it.object, id)
        }
        (ReplacementEvent::WouldDraw(it), Proposed::Draw(player))
        | (ReplacementEvent::WouldGainLife(it), Proposed::GainLife(player)) => {
            layers::is_player(state, scope, &it.player, player)
        }
        (ReplacementEvent::WouldBePutIntoGraveyard(it), Proposed::ToGraveyard(id, from)) => {
            it.from.is_none_or(|wanted| wanted == from) && object_matches(&it.object, id)
        }
        _ => false,
    }
}

/// Whether the game is in a step where damage is combat damage.
fn is_combat_damage(state: &GameState) -> bool {
    matches!(state.turn.step, Step::FirstStrikeDamage | Step::CombatDamage)
}

/// Park what happens instead, with the event's own values bound.
fn queue(
    state: &mut GameState,
    source: Option<ObjectRef>,
    controller: PlayerId,
    proposed: Proposed,
    program: Vec<carddsl::effect::Effect>,
) {
    let mut env = Env::new();
    match proposed {
        Proposed::Die(id)
        | Proposed::Enter(id)
        | Proposed::ToGraveyard(id, _)
        | Proposed::Damage(Hit::Object(id), _) => {
            let object = state.object(id).reference();
            env.insert(triggered_key(TRIGGERED_OBJECT), EnvValue::Object { object });
        }
        Proposed::Damage(Hit::Player(player), _)
        | Proposed::Draw(player)
        | Proposed::GainLife(player) => {
            env.insert(triggered_key(TRIGGERED_PLAYER), EnvValue::Player { player });
        }
    }
    state.frames.push(Frame::for_source(program, controller, source, env));
}
