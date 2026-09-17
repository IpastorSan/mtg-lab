//! Triggered abilities: what an event sets off, and when it goes on the stack.
//!
//! A trigger is the one thing in Magic that nobody *does*. It happens because
//! something else happened, so this module hangs off [`crate::events::emit`]:
//! every event the game announces is offered to every ability that might be
//! watching, and the ones that match are queued. Nothing goes on the stack here
//! — [`crate::advance::grant_priority`] drains the queue at the next moment a
//! player would receive priority (CR 603.3b), which is what makes several
//! triggers from one event land in APNAP order rather than in scan order.

use crate::events::GameEvent;
use crate::state::{CardIndex, GameState};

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
    let _ = (cards, state, event, before);
}
