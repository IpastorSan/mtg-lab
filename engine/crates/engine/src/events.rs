//! What happened, as a list of facts.
//!
//! Every change to a [`GameState`] is announced as a [`GameEvent`], and
//! [`advance`](crate::advance::advance) hands the caller the list produced by
//! that step. Events are what a renderer prints, what a replay diffs and what a
//! blunder annotator reads — and, from M2, what triggers listen to.
//!
//! # Why one funnel
//!
//! [`emit`] is the only place an event is created, and the reason it exists as a
//! function rather than as `events.push(..)` scattered around is the pipeline
//! CR 616 and CR 603 need:
//!
//! ```text
//! proposed event
//!   → replacement / prevention pass (CR 616)   ← M2 hook
//!   → the concrete event, applied
//!   → trigger scan, with look-back (CR 603.10) ← M2 hook
//!   → version bump
//! ```
//!
//! Only the last step is implemented in this milestone, and only one kind of
//! mutation has moved inside the funnel so far — `move_zone`, because a card
//! changing zones is what most replacement effects are about. The two hooks are
//! marked in [`emit`]; a mutation that stays at its call site has to move in
//! here before a replacement effect can touch it.
//!
//! The variants below are declared in full even though this milestone emits a
//! dozen of them. A `match` over `GameEvent` in the renderer, the trigger scan
//! and the replay reader has to be exhaustive, so knowing the whole vocabulary
//! now is what keeps those from being written twice.

use serde::{Deserialize, Serialize};

use crate::state::{GameResult, GameState, LossReason, ObjectId, ObjectRef, PlayerId, Step, Zone};

/// One thing that happened.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum GameEvent {
    /// The game began.
    GameStarted {
        /// Who takes the first turn.
        starting_player: PlayerId,
        /// The seed everything random in this game follows from.
        seed: String,
    },
    /// A library was shuffled.
    LibraryShuffled {
        /// Whose.
        player: PlayerId,
    },
    /// An opening hand was dealt.
    HandDealt {
        /// To whom.
        player: PlayerId,
        /// How many cards.
        count: u32,
    },
    /// A player took a mulligan.
    MulliganTaken {
        /// Who.
        player: PlayerId,
        /// Their nth, counting from 1.
        taken: u32,
    },
    /// A player kept their hand.
    HandKept {
        /// Who.
        player: PlayerId,
        /// How many cards they must put on the bottom.
        to_bottom: u32,
    },
    /// Cards went from a hand to the bottom of a library.
    CardsBottomed {
        /// Whose.
        player: PlayerId,
        /// How many.
        count: u32,
    },
    /// A turn began.
    TurnBegan {
        /// Which.
        number: u32,
        /// Whose.
        active: PlayerId,
    },
    /// A step began.
    StepBegan {
        /// Which.
        step: Step,
        /// Whose turn it is.
        active: PlayerId,
    },
    /// A step ended.
    StepEnded {
        /// Which.
        step: Step,
    },
    /// A player passed priority.
    PriorityPassed {
        /// Who.
        player: PlayerId,
    },
    /// A mana pool was emptied between steps (CR 500.4).
    ManaPoolEmptied {
        /// Whose.
        player: PlayerId,
    },
    /// A card moved from one zone to another; per CR 400.7 the object that
    /// arrives is a new one, with a bumped `zcc`.
    ZoneChanged {
        /// What moved, as it is now it has arrived.
        object: ObjectRef,
        /// Where it came from.
        from: Zone,
        /// Where it went.
        to: Zone,
    },
    /// An object stopped existing: a resolved ability, or a token that left the
    /// battlefield.
    CeasedToExist {
        /// What, as it last was.
        object: ObjectRef,
        /// The zone it was in.
        from: Zone,
    },
    /// A card was drawn.
    CardDrawn {
        /// Who drew it.
        player: PlayerId,
        /// The card, in its new life in the hand.
        object: ObjectRef,
    },
    /// A player tried to draw from an empty library (CR 704.5b).
    ///
    /// Not a loss in itself: the state-based action that reads the flag this
    /// sets is what ends the game, and that arrives in MTG-16.
    DrewFromEmptyLibrary {
        /// Who.
        player: PlayerId,
    },
    /// A land was played (CR 305.1). Not a spell, never on the stack.
    LandPlayed {
        /// Who played it.
        player: PlayerId,
        /// The land, now on the battlefield.
        object: ObjectRef,
    },
    /// A spell was cast (MTG-16).
    SpellCast {
        /// Who cast it.
        player: PlayerId,
        /// The spell on the stack.
        object: ObjectRef,
    },
    /// An ability was activated (MTG-16).
    AbilityActivated {
        /// Who activated it.
        player: PlayerId,
        /// The source.
        source: ObjectRef,
        /// Which of its abilities.
        index: usize,
    },
    /// An ability triggered (M2).
    AbilityTriggered {
        /// The source.
        source: ObjectRef,
        /// Which of its abilities.
        index: usize,
    },
    /// Something on the stack resolved (MTG-16).
    Resolved {
        /// What.
        object: ObjectRef,
    },
    /// A spell was countered (M2).
    Countered {
        /// What.
        object: ObjectRef,
    },
    /// A spell or ability was removed from the stack for having no legal targets
    /// (CR 608.2b).
    Fizzled {
        /// What.
        object: ObjectRef,
    },
    /// A permanent was tapped.
    Tapped {
        /// What.
        object: ObjectRef,
    },
    /// A permanent was untapped.
    Untapped {
        /// What.
        object: ObjectRef,
    },
    /// Mana was added to a pool (MTG-16).
    ManaAdded {
        /// Whose pool.
        player: PlayerId,
        /// How much, in Scryfall symbol notation.
        mana: String,
    },
    /// Mana was taken out of a pool to pay for something (MTG-16).
    ///
    /// Without this, a pool rebuilt from the event stream alone would only ever
    /// grow — and a renderer that cannot say where the mana went is a renderer
    /// that disagrees with the game.
    ManaSpent {
        /// Whose pool.
        player: PlayerId,
        /// How much, in Scryfall symbol notation.
        mana: String,
    },
    /// Damage was dealt to a player.
    PlayerDamaged {
        /// Who took it.
        player: PlayerId,
        /// How much.
        amount: u32,
        /// What dealt it.
        source: Option<ObjectRef>,
    },
    /// Damage was marked on a permanent.
    ObjectDamaged {
        /// What took it.
        object: ObjectRef,
        /// How much.
        amount: u32,
        /// What dealt it.
        source: Option<ObjectRef>,
    },
    /// A player gained life.
    LifeGained {
        /// Who.
        player: PlayerId,
        /// How much.
        amount: u32,
    },
    /// A player lost life.
    LifeLost {
        /// Who.
        player: PlayerId,
        /// How much.
        amount: u32,
    },
    /// A player discarded a card.
    CardDiscarded {
        /// Who.
        player: PlayerId,
        /// Which card, in the graveyard.
        object: ObjectRef,
    },
    /// A player milled a card.
    CardMilled {
        /// Who.
        player: PlayerId,
        /// Which card, in the graveyard.
        object: ObjectRef,
    },
    /// Counters were put on an object.
    CountersAdded {
        /// On what.
        object: ObjectRef,
        /// Which kind, as the DSL spells it.
        counter: carddsl::amount::CounterKind,
        /// How many.
        count: u32,
    },
    /// Counters were taken off an object.
    CountersRemoved {
        /// From what.
        object: ObjectRef,
        /// Which kind.
        counter: carddsl::amount::CounterKind,
        /// How many.
        count: u32,
    },
    /// A token was created.
    TokenCreated {
        /// The token.
        object: ObjectRef,
        /// Who controls it.
        controller: PlayerId,
    },
    /// A permanent was destroyed.
    Destroyed {
        /// What.
        object: ObjectRef,
    },
    /// A permanent was sacrificed.
    Sacrificed {
        /// What.
        object: ObjectRef,
    },
    /// A creature died: it went from the battlefield to a graveyard.
    Died {
        /// What.
        object: ObjectRef,
    },
    /// A permanent was exiled.
    Exiled {
        /// What.
        object: ObjectRef,
    },
    /// An Aura or Equipment was attached to something.
    Attached {
        /// What was attached.
        object: ObjectRef,
        /// To what.
        to: ObjectRef,
    },
    /// An Aura or Equipment came off.
    Unattached {
        /// What came off.
        object: ObjectRef,
    },
    /// Control of a permanent changed.
    ControlChanged {
        /// What.
        object: ObjectRef,
        /// Who controls it now.
        controller: PlayerId,
    },
    /// Attackers were declared (MTG-17).
    AttackersDeclared {
        /// Who attacked.
        player: PlayerId,
        /// With what.
        attackers: Vec<ObjectRef>,
    },
    /// Blockers were declared (MTG-17).
    BlockersDeclared {
        /// Who blocked.
        player: PlayerId,
        /// With what.
        blockers: Vec<ObjectRef>,
    },
    /// A creature became blocked (MTG-17).
    BecameBlocked {
        /// What.
        object: ObjectRef,
    },
    /// A player lost the game.
    PlayerLost {
        /// Who.
        player: PlayerId,
        /// Why.
        reason: LossReason,
    },
    /// The game ended.
    GameEnded {
        /// How.
        result: GameResult,
    },
}

/// Announce that something happened.
///
/// The one funnel every mutation ends with: see the module docs for the pipeline
/// this will grow into. Today it bumps [`GameState::version`] — the memo key
/// everything derived from the state is cached on — and appends to the list the
/// current [`advance`](crate::advance::advance) call will return.
pub fn emit(state: &mut GameState, events: &mut Vec<GameEvent>, event: GameEvent) {
    // M2 hook: the replacement and prevention pass (CR 616) belongs here, above
    // the mutation, and may turn this one proposed event into another, into
    // several, or into none at all.
    state.version += 1;
    // M2 hook: the trigger scan (CR 603.10, with look-back for
    // leaves-the-battlefield triggers) belongs here, below the mutation, and
    // appends to `state.trigger_queue` for the next priority check to drain.
    events.push(event);
}

/// Move a card to another zone and announce it.
///
/// The one way anything changes zones. It exists so that no call site can move a
/// card and forget the event — and so that when M2 adds the replacement pass
/// ("if it would go to a graveyard, exile it instead") there is a single place
/// that decides where a card actually ends up.
///
/// Returns the object as it is *after* the move, whose [`ObjectRef`] is the only
/// one that still resolves (CR 400.7).
pub(crate) fn move_zone(
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
    to: Zone,
) -> ObjectRef {
    let from = state.move_object(id, to);
    let object = state.object(id).reference();
    emit(state, events, GameEvent::ZoneChanged { object, from, to });
    object
}

/// Tap or untap a permanent, and announce it.
///
/// The one way anything's `tapped` flag changes, for the same reason
/// [`move_zone`] is the one way a card changes zones: "doesn't untap during
/// your untap step" and "taps for an additional mana" are replacement effects
/// that will need a single place to hook (CR 701.20a). A permanent that is
/// already the way it is asked to be is not announced twice.
pub(crate) fn set_tapped(
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
    tapped: bool,
) {
    if state.object(id).tapped == tapped {
        return;
    }
    state.object_mut(id).tapped = tapped;
    let object = state.object(id).reference();
    let event = if tapped { GameEvent::Tapped { object } } else { GameEvent::Untapped { object } };
    emit(state, events, event);
}

/// Take an object out of the game entirely.
///
/// Two things in Magic stop existing rather than going somewhere: a resolved
/// ability (CR 608.2m) and a token that has left the battlefield (CR 111.7).
/// Neither has a zone to be in, so the object is removed from the list it was in
/// and added to none — its zone-change counter is bumped, so every
/// [`ObjectRef`] to it stops resolving, and nothing that reads the game through
/// its zones can see it again. The [`crate::state::GameObject`] itself stays in
/// `objects` because ids are indexes there and are never reused.
pub(crate) fn cease_to_exist(state: &mut GameState, events: &mut Vec<GameEvent>, id: ObjectId) {
    let (from, object) = state.remove_object(id);
    emit(state, events, GameEvent::CeasedToExist { object, from });
}
