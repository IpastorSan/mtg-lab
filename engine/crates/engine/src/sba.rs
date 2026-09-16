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
//! # What this milestone checks
//!
//! 704.5a life at or below zero, 704.5b drawing from an empty library, 704.5c
//! ten poison counters, 704.5f toughness at or below zero, 704.5g lethal damage
//! (indestructible survives it), 704.5j the legend rule, 704.5m an Aura attached
//! to something illegal, and 704.5e a token that has left the battlefield.
//! CR 104.4b — everybody losing at once is a draw — is checked with them.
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
        if !run(cards, state, events)? {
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
    let mut acted = losses(state, events);
    if state.is_over() {
        return Ok(true);
    }
    acted |= creatures(cards, state, events)?;
    acted |= attachments(cards, state, events)?;
    acted |= legend_rule(cards, state, events)?;
    acted |= vanished_tokens(state, events);
    Ok(acted)
}

/// 704.5a-c and 104.4b: who has lost, and what that makes the game.
fn losses(state: &mut GameState, events: &mut Vec<GameEvent>) -> bool {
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
        events::emit(state, events, GameEvent::PlayerLost { player: *player, reason: *reason });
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
        events::emit(state, events, GameEvent::GameEnded { result });
    }
    true
}

/// 704.5f and 704.5g: creatures with no toughness left, or lethal damage on
/// them.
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
        if it.toughness <= 0 {
            no_toughness.push(id);
        } else if i64::from(state.object(id).damage) >= i64::from(it.toughness) {
            lethal.push(id);
        }
    }
    for id in &no_toughness {
        // 704.5f is not destruction: indestructible does not save it, and
        // nothing "destroys" it on the way to the graveyard.
        die(state, events, *id);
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
        die(state, events, *id);
    }
    Ok(!falling.is_empty())
}

/// The subtype an Aura carries; the DSL spells subtypes as Scryfall does.
const AURA: &str = "Aura";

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
    let scope = Scope { source: Some(id), controller: state.object(id).controller };
    // The Enchant keyword says what it may be on; an Aura without one can stay
    // wherever it was put.
    for selector in enchant_selectors(card) {
        if !layers::matches(cards, state, scope, selector, host)? {
            return Ok(false);
        }
    }
    // CR 303.4h: an opponent's hexproof creature is not a legal host either.
    Ok(!is_untargetable_by(cards, state, host, state.object(id).controller)?)
}

/// What the Enchant keyword on a card says it may be attached to.
#[must_use]
pub fn enchant_selectors(card: &CardDef) -> Vec<&carddsl::selector::ObjectSelector> {
    card.abilities
        .iter()
        .filter_map(|ability| match ability {
            carddsl::ability::Ability::Keyword(it) => match &it.keyword {
                Keyword::Enchant(enchant) => Some(&enchant.selector),
                _ => None,
            },
            _ => None,
        })
        .collect()
}

/// Whether a permanent cannot be chosen by this player (CR 702.11, 702.21).
///
/// Hexproof and ward both end up here: v0 has no way to pay a ward cost, so a
/// warded permanent is simply not offered to an opponent, which is the strictest
/// reading and never lets a spell resolve that should have been countered.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] if the permanent's card is missing.
pub fn is_untargetable_by(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
    chooser: PlayerId,
) -> Result<bool, EngineError> {
    if state.object(id).controller == chooser {
        return Ok(false);
    }
    let it = layers::characteristics(cards, state, id)?;
    Ok(it.has(&Keyword::Hexproof)
        || it.has(&Keyword::Ward(carddsl::keyword::Ward { cost: vec![] })))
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
        die(state, events, *id);
    }
    Ok(!doomed.is_empty())
}

/// 704.5e: a token that is no longer on the battlefield stops existing.
fn vanished_tokens(state: &mut GameState, events: &mut Vec<GameEvent>) -> bool {
    let gone: Vec<ObjectId> = state
        .objects
        .iter()
        .filter(|it| it.token && it.zone != Zone::Battlefield && state.is_somewhere(it.id))
        .map(|it| it.id)
        .collect();
    for id in &gone {
        events::cease_to_exist(state, events, *id);
    }
    !gone.is_empty()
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
    events::emit(state, events, GameEvent::Destroyed { object });
    die(state, events, id);
    Ok(())
}

/// Put a permanent into its owner's graveyard, attachments and all.
///
/// `Died` is emitted for a creature, because "dies" means exactly "went from the
/// battlefield to a graveyard" (CR 700.4) and M2's triggers listen for it.
pub(crate) fn die(state: &mut GameState, events: &mut Vec<GameEvent>, id: ObjectId) {
    if state.object(id).zone != Zone::Battlefield {
        return;
    }
    detach(state, events, id);
    let was_creature = state.object(id).card.clone();
    let _ = was_creature;
    let object = events::move_zone(state, events, id, Zone::Graveyard);
    events::emit(state, events, GameEvent::Died { object });
}

/// Take a permanent off whatever it was attached to, and off whatever is
/// attached to it.
fn detach(state: &mut GameState, events: &mut Vec<GameEvent>, id: ObjectId) {
    if let Some(host) =
        state.object(id).attached_to.and_then(|it| state.resolve(it)).map(|it| it.id)
    {
        let leaving = state.object(id).reference();
        state.object_mut(host).attachments.retain(|it| it.id != id);
        state.object_mut(id).attached_to = None;
        events::emit(state, events, GameEvent::Unattached { object: leaving });
    }
    for attached in std::mem::take(&mut state.object_mut(id).attachments) {
        if let Some(other) = state.resolve(attached).map(|it| it.id) {
            state.object_mut(other).attached_to = None;
            events::emit(state, events, GameEvent::Unattached { object: attached });
        }
    }
}
