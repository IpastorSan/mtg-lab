//! Auras and Equipment: what is stuck to what (CR 301.5, CR 303.4, CR 701.3).
//!
//! An attachment is two references that must agree — the Aura says what it is on
//! and the creature says what is on it — and the whole reason this is a module
//! rather than two lines in three places is that a board where they disagree is
//! a board where Pacifism is stopping a creature that is no longer there.
//! Everything that attaches or unattaches goes through here: casting an Aura,
//! resolving an `attach` effect, activating equip, a permanent dying, and a
//! scenario's setup.
//!
//! Attaching is not a zone change and not an event a replacement can touch, so
//! there is no funnel ceremony: it is [`attach`], [`unattach`] and
//! [`detach_all`], each announcing what it did.

use crate::events::{self, GameEvent};
use crate::state::{CardIndex, GameState, ObjectId};

/// Attach an Aura or Equipment to a permanent, taking it off whatever it was on.
///
/// CR 701.3c: moving an attachment is one action, not an unattach and an
/// attach, which is why equip does not make an "it came off" moment an opponent
/// could respond to.
pub(crate) fn attach(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
    host: ObjectId,
) {
    if id == host {
        return;
    }
    unlink(state, id);
    let to = state.object(host).reference();
    let object = state.object(id).reference();
    state.object_mut(id).attached_to = Some(to);
    state.object_mut(host).attachments.push(object);
    events::emit(cards, state, events, GameEvent::Attached { object, to });
}

/// Take an attachment off whatever it is on, and say so.
pub(crate) fn unattach(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
) {
    if unlink(state, id) {
        let object = state.object(id).reference();
        events::emit(cards, state, events, GameEvent::Unattached { object });
    }
}

/// Take a permanent off whatever it was attached to, and off whatever is
/// attached to it.
///
/// What a permanent leaving the battlefield does to the things hanging off it:
/// the Aura stays on the battlefield for now and CR 704.5m is what puts it in
/// the graveyard on the next state-based check.
pub(crate) fn detach_all(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
) {
    unattach(cards, state, events, id);
    for attached in std::mem::take(&mut state.object_mut(id).attachments) {
        if let Some(other) = state.resolve(attached).map(|it| it.id) {
            state.object_mut(other).attached_to = None;
            events::emit(cards, state, events, GameEvent::Unattached { object: attached });
        }
    }
}

/// Break the two references, and say whether there was anything to break.
///
/// Private because an unlink nobody announced is exactly the half-done state
/// this module exists to prevent; the two public doors above both announce.
fn unlink(state: &mut GameState, id: ObjectId) -> bool {
    let Some(host) = state.object(id).attached_to.and_then(|it| state.resolve(it)).map(|it| it.id)
    else {
        state.object_mut(id).attached_to = None;
        return false;
    };
    state.object_mut(host).attachments.retain(|it| it.id != id);
    state.object_mut(id).attached_to = None;
    true
}
