//! What happened, as a list of facts.
//!
//! Every change to a [`GameState`] is announced as a [`GameEvent`], and
//! [`advance`](crate::advance::advance) hands the caller the list produced by
//! that step. Events are what a renderer prints, what a replay diffs, what a
//! blunder annotator reads — and what triggers listen to.
//!
//! # Why one funnel
//!
//! [`emit`] is the only place an event is created, and the reason it exists as a
//! function rather than as `events.push(..)` scattered around is the pipeline
//! CR 616 and CR 603 need:
//!
//! ```text
//! proposed event
//!   → replacement / prevention pass (CR 616)   ← the mutating funnels below
//!   → the concrete event, applied
//!   → trigger scan, with look-back (CR 603.10) ← [`emit`]
//!   → version bump
//! ```
//!
//! The replacement pass cannot live *inside* [`emit`], because by the time an
//! event is announced the change it describes has already happened. It lives in
//! [`crate::replacements`] instead, consulted by each of the mutating funnels
//! this module owns ([`move_zone`], [`set_tapped`]) and by the handful in
//! [`crate::interpreter`] that change life, damage and counters. The trigger
//! scan *is* in [`emit`], because a trigger watches something that already
//! happened.
//!
//! # Why [`emit`] takes the card index
//!
//! A trigger is printed on a card, so the scan has to be able to read one. That
//! is the whole reason every mutation in this engine threads a `&CardIndex`
//! through to here: an event nobody could match triggers against would be an
//! event that silently does not trigger anything.
//!
//! # The look-back (CR 603.10)
//!
//! "Whenever this creature dies" has to be checked against the game as it was
//! *before* the creature left, or the creature is not there to match the
//! selector. [`emit_after`] therefore takes a snapshot of the state from before
//! the mutation, which the two funnels that can move something off the
//! battlefield ([`move_zone`] and [`crate::sba::die`]) hand it. It is a whole
//! `GameState` clone rather than a clever diff because a board is a few dozen
//! small objects and a leave-the-battlefield event is rare — and because a
//! partial snapshot is exactly where a look-back bug would hide.
//!
//! The variants below are declared in full even though a given milestone emits
//! a subset. A `match` over `GameEvent` in the renderer, the trigger scan and
//! the replay reader has to be exhaustive, so knowing the whole vocabulary is
//! what keeps those from being written twice.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::state::{
    CardIndex, GameResult, GameState, LossReason, ObjectId, ObjectRef, PlayerId, Step, Zone,
};

/// One thing that happened.
///
/// `rename_all_fields` as well as `rename_all`: the variant names have always
/// been camelCase on the wire, and without the second attribute their *fields*
/// were not — an event read `starting_player` where every other engine type
/// reads `startingPlayer`, and a TypeScript pilot had to remember which half of
/// a message it was holding. One vocabulary, everywhere.
///
/// The `JsonSchema` derive is the other half of that: `mtg-engine schema`
/// exports this enum as `gameEvent`, so `@mtg-lab/engine-client` generates a
/// discriminated union from it instead of hand-writing `{ kind, ...unknown }`
/// and hoping.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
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
    /// An ability triggered and was put on the stack (CR 603.3).
    AbilityTriggered {
        /// The source.
        source: ObjectRef,
        /// Which of its abilities.
        index: usize,
    },
    /// Something on the stack chose a permanent as one of its targets.
    ///
    /// Announced as the choice is made (CR 601.2c), which is what "becomes the
    /// target of" means: ward and its cousins trigger then, not on resolution.
    BecameTarget {
        /// The permanent that was chosen.
        object: ObjectRef,
        /// The spell or ability that chose it.
        source: ObjectRef,
        /// Who controls that spell or ability.
        player: PlayerId,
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
/// The one funnel every mutation ends with: it bumps [`GameState::version`] —
/// the memo key everything derived from the state is cached on — runs the
/// trigger scan, and appends to the list the current
/// [`advance`](crate::advance::advance) call will return.
pub fn emit(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    event: GameEvent,
) {
    emit_after(cards, state, events, event, None);
}

/// The same, with the game as it was before the change this announces.
///
/// Only the two funnels that can take something off the battlefield pass a
/// snapshot; see the module docs for why CR 603.10 needs one.
pub(crate) fn emit_after(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    event: GameEvent,
    before: Option<&GameState>,
) {
    state.version += 1;
    crate::triggers::scan(cards, state, &event, before);
    events.push(event);
}

/// Move a card to another zone and announce it.
///
/// The one way anything changes zones. It exists so that no call site can move a
/// card and forget the event — and so that the replacement pass ("if it would
/// go to a graveyard, exile it instead") has a single place to decide where a
/// card actually ends up.
///
/// Returns the object as it is *after* the move, whose [`ObjectRef`] is the only
/// one that still resolves (CR 400.7).
pub(crate) fn move_zone(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
    to: Zone,
) -> ObjectRef {
    let before = leaving_snapshot(state, id);
    move_zone_after(cards, state, events, id, to, before.as_ref())
}

/// The same, with a look-back snapshot the caller already took.
///
/// [`crate::sba::die`] takes one before it detaches the permanent's auras, and
/// has to hand the *same* snapshot to the zone change and to the `Died` event
/// that follows it — two clones would be two different moments.
pub(crate) fn move_zone_after(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
    to: Zone,
    before: Option<&GameState>,
) -> ObjectRef {
    let from = state.object(id).zone;
    // CR 702.34a: a spell cast with flashback is exiled instead of going
    // anywhere else when it leaves the stack.
    let to = if from == Zone::Stack
        && to != Zone::Battlefield
        && state.object(id).memory.contains_key(crate::frames::FLASHBACK_KEY)
    {
        Zone::Exile
    } else {
        to
    };
    // CR 614: "if it would be put into a graveyard, exile it instead" is asked
    // before the card goes anywhere, so that it can go somewhere else.
    if to == Zone::Graveyard && !crate::replacements::to_graveyard(cards, state, id, from) {
        return state.object(id).reference();
    }
    // CR 608.2h: what it was as it left is what "its power" means afterwards.
    let last_known = (from == Zone::Battlefield)
        .then(|| crate::layers::characteristics(cards, state, id).ok())
        .flatten()
        .map(|it| crate::state::LastKnown { power: it.power, toughness: it.toughness });
    let from = state.move_object(id, to);
    state.object_mut(id).last_known = last_known;
    if to == Zone::Battlefield {
        // CR 614.1c: "enters tapped" and "enters with counters" modify the event
        // itself, so they are applied before anything is told it happened.
        let _ = crate::replacements::entering(cards, state, id);
    }
    let object = state.object(id).reference();
    emit_after(cards, state, events, GameEvent::ZoneChanged { object, from, to }, before);
    object
}

/// A snapshot of the game, if this move is one a leave-trigger could watch.
///
/// `None` for everything else: a card going from a library to a hand has nothing
/// to look back at, and cloning the game for every draw would be a real cost for
/// no rule.
pub(crate) fn leaving_snapshot(state: &GameState, id: ObjectId) -> Option<GameState> {
    (state.object(id).zone == Zone::Battlefield).then(|| state.clone())
}

/// Tap or untap a permanent, and announce it.
///
/// The one way anything's `tapped` flag changes, for the same reason
/// [`move_zone`] is the one way a card changes zones: "doesn't untap during
/// your untap step" and "taps for an additional mana" are replacement effects
/// that will need a single place to hook (CR 701.20a). A permanent that is
/// already the way it is asked to be is not announced twice.
pub(crate) fn set_tapped(
    cards: &CardIndex,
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
    emit(cards, state, events, event);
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
pub(crate) fn cease_to_exist(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
) {
    let before = leaving_snapshot(state, id);
    let (from, object) = state.remove_object(id);
    emit_after(cards, state, events, GameEvent::CeasedToExist { object, from }, before.as_ref());
}
