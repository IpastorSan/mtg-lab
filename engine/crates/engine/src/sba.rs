//! State-based actions: the rules that fire themselves (CR 704).
//!
//! Nothing puts these on the stack and nobody may respond to them. The game
//! simply *notices* — a creature with lethal damage is dead, a player at zero
//! life has lost, an Aura enchanting nothing falls off — and it notices at one
//! moment only: **just before a player would receive priority** (CR 704.3).
//! That is why [`run`] is called from one place,
//! [`crate::advance::grant_priority`], and not sprinkled through the effects
//! that cause the damage.
//!
//! # Why a fixpoint
//!
//! The checks are simultaneous and they cascade: an Aura on a creature that dies
//! goes to the graveyard, and if that Aura was an anthem the creature next to it
//! may now have zero toughness. CR 704.3 says to repeat the whole check until a
//! pass finds nothing to do, and [`run`] is that pass — [`run_to_fixpoint`]
//! repeats it. Each pass collects everything it will do *before* it does any of
//! it, so no action inside a pass can see another's half-finished work.
//!
//! A pass can also queue work rather than do it: a replacement whose "instead"
//! is a program puts that program on the frame stack ([`crate::replacements`]).
//! The fixpoint stops there, the program runs, and the next time a player would
//! receive priority the check starts again from a board where it has happened.
//!
//! # What this milestone checks
//!
//! 704.5a life at or below zero, 704.5b drawing from an empty library, 704.5c
//! ten poison counters, 704.5f toughness at or below zero, 704.5g lethal damage
//! (indestructible survives it), 704.5h damage from a source with deathtouch,
//! 704.5j the legend rule, 704.5m an Aura attached to something illegal, and
//! 704.5e a token that has left the battlefield. CR 104.4b — everybody losing at
//! once is a draw — is checked with them.
//!
//! The legend rule is the one place a player is meant to choose. v0 keeps the
//! newest copy and puts the rest in the graveyard rather than parking a
//! decision, because a state-based action that can ask a question has to be
//! resumable, and a resumable SBA loop is a lot of machinery for a rule two
//! starter decks will hit. `docs/engine-design.md` records the deviation.

use carddsl::card::{CardDef, CardType, Supertype};
use carddsl::keyword::Keyword;

use crate::error::EngineError;
use crate::events::{self, GameEvent};
use crate::frames::Scope;
use crate::layers;
use crate::state::{
    CardIndex, GameEndReason, GameResult, GameState, LossReason, ObjectId, PlayerId, Zone,
};

/// How many passes to allow before calling it a loop.
///
/// A pass that changes nothing ends the fixpoint, so this is only ever reached
/// by a bug; the cap is here so that the bug is a stalled game rather than a
/// hung process.
const MAX_PASSES: u32 = 64;

/// Run state-based actions until a pass finds nothing to do (CR 704.3).
///
/// # Errors
///
/// [`EngineError::UnknownCard`] if a permanent's card is missing from the index.
pub fn run_to_fixpoint(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
) -> Result<(), EngineError> {
    for _ in 0..MAX_PASSES {
        // A pass that queued a replacement's "instead" program has to let it
        // run before the next look: until it does, the creature it saved is
        // still there with its lethal damage, and a second pass would replace
        // the same death again (CR 614.1). The caller runs the frames and
        // comes back.
        if !run(cards, state, events)? || !state.frames.is_empty() {
            return Ok(());
        }
    }
    Ok(())
}

/// One pass over every state-based action; `true` if anything happened.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] if a permanent's card is missing from the index.
pub fn run(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
) -> Result<bool, EngineError> {
    if state.is_over() {
        return Ok(false);
    }
    let mut acted = losses(cards, state, events);
    if state.is_over() {
        return Ok(true);
    }
    acted |= creatures(cards, state, events)?;
    acted |= attachments(cards, state, events)?;
    acted |= legend_rule(cards, state, events)?;
    acted |= annihilate_counters(cards, state, events);
    acted |= vanished_tokens(cards, state, events);
    forget_deathtouch(state);
    Ok(acted)
}

/// 704.5h reads "since the last time state-based actions were checked", and
/// this is the end of that check.
///
/// Here rather than inside [`creatures`] because it is a fact about the whole
/// pass and not about one rule: whatever any check did with the flag, nothing
/// carries it into the next pass. Only an indestructible creature is still
/// standing to care.
fn forget_deathtouch(state: &mut GameState) {
    for id in &state.zones.battlefield {
        state.objects[id.index()].deathtouch_damaged = false;
    }
}

/// 704.5a-c and 104.4b: who has lost, and what that makes the game.
fn losses(cards: &CardIndex, state: &mut GameState, events: &mut Vec<GameEvent>) -> bool {
    let losers: Vec<(PlayerId, LossReason)> = state
        .players
        .iter()
        .filter(|player| !player.has_lost)
        .filter_map(|player| {
            let reason = if player.life <= 0 {
                LossReason::LifeTotal
            } else if player.drew_from_empty_library {
                LossReason::EmptyLibrary
            } else if player.poison >= 10 {
                LossReason::Poison
            } else {
                return None;
            };
            Some((player.id, reason))
        })
        .collect();
    if losers.is_empty() {
        return false;
    }
    for (player, reason) in &losers {
        state.player_mut(*player).has_lost = true;
        state.player_mut(*player).loss_reason = Some(*reason);
        events::emit(
            cards,
            state,
            events,
            GameEvent::PlayerLost { player: *player, reason: *reason },
        );
    }
    let standing: Vec<PlayerId> =
        state.players.iter().filter(|it| !it.has_lost).map(|it| it.id).collect();
    // CR 104.4b: if every player still in the game lost simultaneously, the game
    // is a draw — which is what an empty list of survivors means here.
    let result = match standing.as_slice() {
        [] => Some(GameResult::Draw { reason: GameEndReason::SimultaneousLoss }),
        [winner] => {
            Some(GameResult::Winner { player: *winner, reason: GameEndReason::OpponentLost })
        }
        _ => None,
    };
    if let Some(result) = result {
        state.result = Some(result.clone());
        events::emit(cards, state, events, GameEvent::GameEnded { result });
    }
    true
}

/// 704.5f, 704.5g and 704.5h: creatures with no toughness left, with lethal
/// damage on them, or touched by deathtouch.
fn creatures(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
) -> Result<bool, EngineError> {
    let mut no_toughness = Vec::new();
    let mut lethal = Vec::new();
    for id in state.zones.battlefield.clone() {
        let card = state.card_of(cards, id)?;
        if !card.printed.types.contains(&CardType::Creature) {
            continue;
        }
        let it = layers::characteristics(cards, state, id)?;
        let object = state.object(id);
        if it.toughness <= 0 {
            no_toughness.push(id);
        } else if i64::from(object.damage) >= i64::from(it.toughness) || object.deathtouch_damaged {
            lethal.push(id);
        }
    }
    for id in &no_toughness {
        // 704.5f is not destruction: indestructible does not save it, and
        // nothing "destroys" it on the way to the graveyard.
        die(cards, state, events, *id);
    }
    for id in &lethal {
        destroy(cards, state, events, *id)?;
    }
    Ok(!no_toughness.is_empty() || !lethal.is_empty())
}

/// 704.5m: an Aura attached to something it cannot legally enchant.
fn attachments(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
) -> Result<bool, EngineError> {
    let mut falling = Vec::new();
    for id in state.zones.battlefield.clone() {
        let card = state.card_of(cards, id)?;
        if !card.has_subtype(AURA) {
            continue;
        }
        if !aura_is_legally_attached(cards, state, card, id)? {
            falling.push(id);
        }
    }
    for id in &falling {
        die(cards, state, events, *id);
    }
    Ok(!falling.is_empty())
}

/// The subtype an Aura carries; the DSL spells subtypes as Scryfall does.
///
/// Shared with [`crate::cast`], because the rule that attaches an Aura and the
/// rule that makes it fall off have to agree about what an Aura is.
pub const AURA: &str = "Aura";

/// Whether an Aura on the battlefield is attached to something it may enchant.
fn aura_is_legally_attached(
    cards: &CardIndex,
    state: &GameState,
    card: &CardDef,
    id: ObjectId,
) -> Result<bool, EngineError> {
    let Some(host) = state.object(id).attached_to.and_then(|it| state.resolve(it)) else {
        return Ok(false);
    };
    if host.zone != Zone::Battlefield {
        return Ok(false);
    }
    let host = host.id;
    let scope = Scope::new(Some(id), crate::layers::controller_of(state, id));
    // The Enchant keyword says what it may be on; an Aura without one can stay
    // wherever it was put.
    for selector in layers::enchant_selectors(card) {
        if !layers::matches(cards, state, scope, selector, host)? {
            return Ok(false);
        }
    }
    // CR 303.4h: an opponent's hexproof creature is not a legal host either.
    Ok(!layers::is_untargetable_by(cards, state, host, state.object(id).controller, None)?)
}

/// 704.5j: two legendary permanents with the same name under one controller.
fn legend_rule(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
) -> Result<bool, EngineError> {
    let mut legends: Vec<(PlayerId, String, ObjectId, u64)> = Vec::new();
    for id in state.zones.battlefield.clone() {
        let card = state.card_of(cards, id)?;
        if card.printed.supertypes.contains(&Supertype::Legendary) {
            let object = state.object(id);
            legends.push((object.controller, card.name.clone(), id, object.timestamp));
        }
    }
    let mut doomed = Vec::new();
    for (index, (controller, name, id, timestamp)) in legends.iter().enumerate() {
        let newer = legends.iter().enumerate().any(|(other, it)| {
            other != index && it.0 == *controller && it.1 == *name && it.3 > *timestamp
        });
        if newer {
            doomed.push(*id);
        }
    }
    for id in &doomed {
        die(cards, state, events, *id);
    }
    Ok(!doomed.is_empty())
}

/// 704.5e: a token that is no longer on the battlefield stops existing.
fn vanished_tokens(cards: &CardIndex, state: &mut GameState, events: &mut Vec<GameEvent>) -> bool {
    let gone: Vec<ObjectId> = state
        .objects
        .iter()
        .filter(|it| it.token && it.zone != Zone::Battlefield && state.is_somewhere(it.id))
        .map(|it| it.id)
        .collect();
    for id in &gone {
        events::cease_to_exist(cards, state, events, *id);
    }
    !gone.is_empty()
}

/// 704.5q: a permanent with both `+1/+1` and `-1/-1` counters loses as many of
/// each as it can.
///
/// Not a rule about power and toughness — the two kinds cancel whatever they are
/// on — so it is here and not in [`crate::layers`], which only ever reads what
/// is left.
fn annihilate_counters(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
) -> bool {
    let mut cancelling = Vec::new();
    for id in &state.zones.battlefield {
        let object = state.object(*id);
        let both = object
            .counters(carddsl::amount::CounterKind::PlusOnePlusOne)
            .min(object.counters(carddsl::amount::CounterKind::MinusOneMinusOne));
        if both > 0 {
            cancelling.push((*id, u32::try_from(both).unwrap_or(0)));
        }
    }
    for (id, both) in &cancelling {
        for kind in [
            carddsl::amount::CounterKind::PlusOnePlusOne,
            carddsl::amount::CounterKind::MinusOneMinusOne,
        ] {
            crate::interpreter::remove_counters(cards, state, events, *id, kind, *both);
        }
    }
    !cancelling.is_empty()
}

/// Destroy a permanent, unless it is indestructible (CR 701.7, 702.12).
///
/// The one way anything is destroyed — a `destroy` effect, lethal damage — so
/// that indestructible is checked once.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] if the permanent's card is missing.
pub(crate) fn destroy(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
) -> Result<(), EngineError> {
    if state.object(id).zone != Zone::Battlefield {
        return Ok(());
    }
    if layers::characteristics(cards, state, id)?.has(&Keyword::Indestructible) {
        return Ok(());
    }
    let object = state.object(id).reference();
    events::emit(cards, state, events, GameEvent::Destroyed { object });
    die(cards, state, events, id);
    Ok(())
}

/// Put a permanent into its owner's graveyard, attachments and all.
///
/// `Died` is emitted as well as the zone change, because "dies" means exactly
/// "went from the battlefield to a graveyard" (CR 700.4) and that is the shape
/// M2's triggers listen for.
pub(crate) fn die(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
) {
    if state.object(id).zone != Zone::Battlefield {
        return;
    }
    // CR 614: "if it would die, exile it instead" gets its say before anything
    // dies, and before any look-back is taken.
    if !crate::replacements::would_die(cards, state, id) {
        return;
    }
    // One snapshot, shared by the zone change and by the `Died` that follows it:
    // CR 603.10 wants the board as it was, and two clones would be two moments.
    let before = events::leaving_snapshot(state, id);
    crate::attach::detach_all(cards, state, events, id);
    let object =
        events::move_zone_after(cards, state, events, id, Zone::Graveyard, before.as_ref());
    if state.object(id).zone == Zone::Graveyard {
        events::emit_after(cards, state, events, GameEvent::Died { object }, before.as_ref());
    }
}
