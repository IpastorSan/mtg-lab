//! The core loop: one call takes the game as far as it can go on its own.
//!
//! ```text
//! advance(cards, state, input) -> StepResult { state, events, pending }
//! ```
//!
//! The state goes **in by value and comes out by value**. That is the whole
//! concurrency and replay story of this engine: there is no shared game object,
//! so a caller holds exactly one version of the game at a time and can keep the
//! previous one by keeping its own copy. `cards` goes in **by shared reference**
//! because card definitions are immutable for a whole benchmark run and are read
//! by every game at once (see [`crate::state`]).
//!
//! One call does as much as it can without asking anybody anything: it applies
//! the decision it was handed, runs frames, moves through steps and turns, and
//! stops at the first of three things — a question for a player, the end of the
//! game, or nothing left to do. Everything that happened on the way is in
//! `events`, and the question, if any, is in `pending`.
//!
//! # Errors keep the state, not the caller
//!
//! An `Err` consumes the `GameState` it was given: that is the price of moving
//! it. The engine therefore **validates before it mutates** — see
//! [`legality_of`], which asks the same question through a shared reference — so
//! a bridge can check an id first and keep its game alive, and a caller that
//! prefers to be optimistic can clone before it calls. An illegal id is never a
//! panic and never a guess: it is
//! [`EngineError::IllegalDecision`] with
//! the id echoed back.
//!
//! # What this milestone's loop knows
//!
//! Turn structure (CR 500s) with every step present, priority passing, the
//! London mulligan, playing a land, casting, the stack, resolution and
//! state-based actions — and, new in MTG-17, combat: the three combat
//! turn-based actions hang off [`begin_step`] and the rules behind them are in
//! [`crate::combat`]. Triggers and replacement effects are M2.
//!
//! The loop has five things it can be doing, checked in this order, and it does
//! the first one that applies:
//!
//! 1. the mulligan, until everybody has a hand;
//! 2. a cast that has been announced and is not finished ([`crate::cast`]);
//! 3. a resolution in progress ([`crate::frames`]);
//! 4. the last part of a resolution, once its effects have all run;
//! 5. asking whoever has priority what they want to do — and if nobody has it,
//!    moving to the next step.

use carddsl::amount::{Amount, ConstAmount};
use carddsl::card::CardType;
use carddsl::effect::{Effect, PlayerAmount};
use carddsl::selector::Ref;
use serde::{Deserialize, Serialize};

use crate::cast::{self, CastAction};
use crate::combat;
use crate::decision::{
    ActionKind, ActionOption, BottomCardsRequest, CARD, Choice, ChooseCardsRequest, ChoosePurpose,
    Decision, DecisionRequest, KEEP, MULLIGAN, MulliganRequest, PASS, PriorityRequest, Timing,
    choice_for, land_id, object_in_id,
};
use crate::error::EngineError;
use crate::events::{self, GameEvent};
use crate::frames::{self, Frame};
use crate::sba;
use crate::state::{
    CardIndex, CardKey, GameObject, GameResult, GameRules, GameState, ManaPool, MulliganStage,
    MulliganState, ObjectId, Pending, PlayerId, PlayerState, Step, Turn, Zone, Zones,
};

/// How a game is set up.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameConfig {
    /// The seed every shuffle and coin flip in this game follows from.
    pub seed: String,
    /// One deck per player, in seat order.
    pub decks: Vec<DeckConfig>,
    /// Who takes the first turn; a coin flip when absent.
    pub starting_player: Option<PlayerId>,
    /// The dials that stay constant while the game runs.
    pub rules: GameRules,
}

/// One player's deck.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeckConfig {
    /// A label for renderers and logs.
    pub name: String,
    /// The cards, one key per physical card, in any order: it gets shuffled.
    pub cards: Vec<CardKey>,
}

/// What one call to [`advance`] produced.
#[derive(Debug, Clone, PartialEq)]
pub struct StepResult {
    /// The game, as it now is.
    pub state: GameState,
    /// Everything that happened during this call, in order.
    pub events: Vec<GameEvent>,
    /// What the game is waiting for, if anything.
    pub pending: Option<crate::state::Pending>,
}

/// Set a game up: objects, shuffled libraries, and who goes first.
///
/// No cards are drawn yet — the first [`advance`] deals the opening hands, so
/// that the events for them are reported like every other event rather than
/// happening before anybody is listening.
///
/// Unknown card keys are not rejected here: a game is built from whatever the
/// caller hands it, and the missing definition surfaces as
/// [`EngineError::UnknownCard`] the first time
/// the engine needs to know what the card *is*. That keeps this function
/// infallible, which is what makes setting up a scenario in a test one line.
#[must_use]
pub fn new_game(cards: &CardIndex, config: GameConfig) -> GameState {
    // The index is part of the signature because setting a game up is where a
    // scenario (MTG-18) will want to put cards straight onto the battlefield,
    // which needs to know what they are. Shuffling up a library does not.
    let _ = cards;
    let mut rng = crate::rng::RngState::from_seed(&config.seed);
    let mut players = Vec::with_capacity(config.decks.len());
    let mut objects: Vec<GameObject> = Vec::new();

    for (seat, deck) in config.decks.iter().enumerate() {
        let id = PlayerId(u8::try_from(seat).unwrap_or(u8::MAX));
        let mut library: Vec<ObjectId> = Vec::with_capacity(deck.cards.len());
        for key in &deck.cards {
            let object = ObjectId(u32::try_from(objects.len()).unwrap_or(u32::MAX));
            objects.push(GameObject {
                id: object,
                zcc: 0,
                card: key.clone(),
                owner: id,
                controller: id,
                zone: Zone::Library,
                tapped: false,
                damage: 0,
                deathtouch_damaged: false,
                counters: Vec::new(),
                attached_to: None,
                attachments: Vec::new(),
                entered_turn: None,
                graveyard_turn: None,
                timestamp: 0,
                memory: crate::frames::Env::new(),
                token: false,
                ability: None,
                program: None,
                targets: Vec::new(),
                last_known: None,
            });
            library.push(object);
        }
        rng.shuffle(&mut library);
        players.push(PlayerState {
            id,
            name: deck.name.clone(),
            life: config.rules.starting_life,
            poison: 0,
            library,
            hand: Vec::new(),
            graveyard: Vec::new(),
            mana_pool: ManaPool::default(),
            mulligans: 0,
            cards_to_bottom: 0,
            drew_from_empty_library: false,
            has_lost: false,
            loss_reason: None,
        });
    }

    let seats = u32::try_from(players.len()).unwrap_or(1).max(1);
    let starting_player = config
        .starting_player
        .unwrap_or_else(|| PlayerId(u8::try_from(rng.below(seats)).unwrap_or(0)));

    GameState {
        version: 0,
        rng,
        rules: config.rules,
        starting_player,
        players,
        objects,
        zones: Zones::default(),
        // Turn zero, already at its end: the first thing the loop does is begin
        // turn one, so there is one code path for starting a turn and not two.
        turn: Turn {
            number: 0,
            active: starting_player,
            step: Step::Cleanup,
            priority: None,
            consecutive_passes: 0,
            lands_played: 0,
            extra_combats: 0,
            triggered_once: Vec::new(),
        },
        combat: None,
        effects: Vec::new(),
        delayed_triggers: Vec::new(),
        trigger_queue: Vec::new(),
        turn_events: Vec::new(),
        frames: Vec::new(),
        casting: None,
        resolving: None,
        pending: None,
        mulligan: Some(MulliganState { stage: MulliganStage::Opening, seat: 0 }),
        result: None,
        next_timestamp: 1,
    }
}

/// Take the game as far as it can go, given this answer.
///
/// Pass `None` when nothing is pending — at the start of a game, or after a call
/// that ended with `pending: None`. Once the game is over, further calls are a
/// no-op that returns the same state, so a naive `while pending.is_some()` loop
/// always terminates.
///
/// # Errors
///
/// - [`EngineError::MissingDecision`] if a
///   question is pending and no answer came.
/// - [`EngineError::UnexpectedDecision`]
///   if an answer came when nothing was asked, or answers a different question.
/// - [`EngineError::IllegalDecision`] for an
///   id that is not on offer.
/// - [`EngineError::NotImplemented`] or
///   [`EngineError::UnknownCard`] from the
///   interpreter.
pub fn advance(
    cards: &CardIndex,
    mut state: GameState,
    input: Option<Decision>,
) -> Result<StepResult, EngineError> {
    let mut events = Vec::new();
    if state.is_over() {
        return Ok(StepResult { state, events, pending: None });
    }
    match (state.pending.take(), input) {
        (Some(pending), Some(decision)) => {
            apply(cards, &mut state, &mut events, pending, &decision)?;
        }
        (Some(pending), None) => {
            return Err(EngineError::MissingDecision {
                expected: pending.request.kind().to_owned(),
            });
        }
        (None, Some(decision)) => {
            return Err(EngineError::UnexpectedDecision { got: decision.kind().to_owned() });
        }
        (None, None) => {}
    }
    run(cards, &mut state, &mut events)?;
    let pending = state.pending.clone();
    Ok(StepResult { state, events, pending })
}

/// Whether this decision would be accepted, without touching the game.
///
/// Exactly the validation [`advance`] runs — the same `validate` call — but
/// through a shared reference: a bridge can ask before it commits, and a pilot
/// can be told why an id is wrong without the game having to survive being
/// consumed.
///
/// # Errors
///
/// The same errors [`advance`] would have raised for this decision.
pub fn legality_of(state: &GameState, decision: &Decision) -> Result<(), EngineError> {
    let Some(pending) = state.pending.as_ref() else {
        return Err(EngineError::UnexpectedDecision { got: decision.kind().to_owned() });
    };
    validate(pending, decision).map(|_| ())
}

/// A decision that has been checked against the question that was asked.
///
/// Validation and mutation are two steps on purpose: everything that can refuse
/// a decision happens while the state is still only borrowed, so
/// [`legality_of`] and [`advance`] cannot drift apart, and an illegal id cannot
/// leave a half-applied game behind.
enum Action {
    /// Act, or pass.
    Priority(PriorityAction),
    /// Attack, block, or divide combat damage; combat knows which.
    Combat(combat::CombatAction),
    /// Keep this hand, or take another mulligan.
    Mulligan {
        /// Whether the hand is kept.
        keep: bool,
    },
    /// Put these cards on the bottom, in this order.
    BottomCards(Vec<ObjectId>),
    /// Discard these, down to the maximum hand size (CR 514.1).
    Discard(Vec<ObjectId>),
    /// Put these queued triggers on the stack in this order (CR 603.3b).
    OrderTriggers(Vec<usize>),
    /// A cast or a frame parked for this answer; it knows what to do with it.
    Resume,
}

/// Check an answer against the question, without changing anything.
fn validate(pending: &Pending, decision: &Decision) -> Result<Action, EngineError> {
    let request = &pending.request;
    if request.kind() != decision.kind() {
        return Err(EngineError::UnexpectedDecision { got: decision.kind().to_owned() });
    }
    match (request, decision) {
        (DecisionRequest::Priority(request), Decision::Priority(answer)) => {
            priority_action(request, &answer.option).map(Action::Priority)
        }
        // The three combat questions are checked against the request alone; see
        // [`crate::combat`] for why the request carries every legal answer.
        (
            DecisionRequest::DeclareAttackers(_)
            | DecisionRequest::DeclareBlockers(_)
            | DecisionRequest::AssignCombatDamage(_),
            _,
        ) => combat::read(request, decision).map(Action::Combat),
        (DecisionRequest::Mulligan(request), Decision::Mulligan(answer)) => {
            mulligan_choice(request, &answer.option).map(|keep| Action::Mulligan { keep })
        }
        (DecisionRequest::BottomCards(request), Decision::BottomCards(answer)) => {
            bottom_choice(request, &answer.ids).map(Action::BottomCards)
        }
        // The trigger order is the turn structure's too: the queue lives on the
        // state and no frame is waiting on the answer.
        (DecisionRequest::OrderTriggers(request), Decision::OrderTriggers(answer)) => {
            let mut chosen = Vec::with_capacity(answer.ids.len());
            for id in &answer.ids {
                if !request.triggers.iter().any(|it| it.id == *id) {
                    return Err(EngineError::IllegalDecision {
                        id: id.clone(),
                        reason: "that trigger is not one of yours to order".to_owned(),
                    });
                }
                let index = crate::triggers::trigger_in_id(id).ok_or_else(|| {
                    EngineError::IllegalDecision {
                        id: id.clone(),
                        reason: "not a trigger id".to_owned(),
                    }
                })?;
                if chosen.contains(&index) {
                    return Err(EngineError::IllegalDecision {
                        id: id.clone(),
                        reason: "that trigger was named twice".to_owned(),
                    });
                }
                chosen.push(index);
            }
            if chosen.len() != request.triggers.len() {
                return Err(EngineError::IllegalDecision {
                    id: answer.ids.join(","),
                    reason: "put every one of them in the order".to_owned(),
                });
            }
            Ok(Action::OrderTriggers(chosen))
        }
        // The cleanup discard is the one `chooseCards` the turn structure asks:
        // it has no frame waiting on it, so there is nothing to resume into.
        (DecisionRequest::ChooseCards(request), Decision::ChooseCards(answer))
            if pending.resume_key.is_none() && request.purpose == ChoosePurpose::Discard =>
        {
            chosen_cards(&request.choices, &answer.ids, request.min, request.max)
                .map(Action::Discard)
        }
        // A mode answer is checked against the request alone, so a pilot can be
        // told before it commits that it named a mode twice.
        (DecisionRequest::ChooseMode(request), Decision::ChooseMode(answer)) => {
            cast::modes_in(request, &answer.ids).map(|_| Action::Resume)
        }
        // So is an "up to" target answer: how many, and whether one is twice.
        (DecisionRequest::ChooseTargets(request), Decision::ChooseTargets(answer))
            if cast::is_up_to(request) =>
        {
            cast::targets_in(request, &answer.ids).map(|()| Action::Resume)
        }
        // Every other kind was parked by a cast or by a frame, which is the only
        // code that knows what shape of answer it asked for.
        _ => Ok(Action::Resume),
    }
}

/// Apply an answer to the question that was pending.
fn apply(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    pending: Pending,
    decision: &Decision,
) -> Result<(), EngineError> {
    let action = validate(&pending, decision)?;
    let player = pending.request.player();
    match action {
        Action::Priority(PriorityAction::Pass) => pass_priority(cards, state, events, player)?,
        Action::Priority(PriorityAction::PlayLand(land)) => {
            play_land(cards, state, events, player, land);
        }
        Action::Priority(PriorityAction::Cast(action)) => {
            cast::begin(cards, state, events, player, action)?;
        }
        Action::Combat(action) => combat::apply(cards, state, events, player, &action)?,
        Action::Mulligan { keep } => resolve_mulligan(cards, state, events, player, keep),
        Action::BottomCards(chosen) => bottom_cards(cards, state, events, player, &chosen),
        Action::Discard(chosen) => {
            discard_cards(cards, state, events, player, &chosen);
            wear_off(state);
        }
        Action::OrderTriggers(chosen) => crate::triggers::reorder(state, &chosen),
        // A cast asked this, or a frame did; whichever it was takes the answer.
        Action::Resume if state.casting.is_some() => {
            cast::resume(cards, state, events, &pending, decision)?;
        }
        Action::Resume => {
            // The question goes back on the state, `resume_key` and all, because
            // the interpreter takes it off again as it writes the answer into
            // the frame that asked for it.
            state.pending = Some(pending);
            frames::run_frames(cards, state, events, Some(decision.clone()))?;
        }
    }
    Ok(())
}

/// Run the game until it needs something, or ends.
fn run(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
) -> Result<(), EngineError> {
    while state.pending.is_none() && !state.is_over() {
        if state.mulligan.is_some() {
            mulligan_step(cards, state, events);
            continue;
        }
        if state.casting.is_some() {
            cast::advance_casting(cards, state, events)?;
            continue;
        }
        if !state.frames.is_empty() {
            frames::run_frames(cards, state, events, None)?;
            continue;
        }
        if state.resolving.is_some() {
            cast::finish_resolution(cards, state, events);
            continue;
        }
        if state.turn.priority.is_some() {
            // CR 704.3: state-based actions are checked every time a player
            // would receive priority, and this is that moment — whatever just
            // resolved may have killed something. Then the triggers that went
            // off in the meantime go on the stack (CR 603.3b).
            if grant_priority(cards, state, events)? {
                continue;
            }
            if state.is_over() || state.pending.is_some() || !state.frames.is_empty() {
                continue;
            }
            // Putting a trigger on the stack can have changed who holds it.
            let Some(player) = state.turn.priority else { continue };
            ask_for_priority(cards, state, player)?;
            continue;
        }
        step_forward(cards, state, events)?;
    }
    Ok(())
}

// --- the mulligan (CR 103.4-103.5, London) -----------------------------------

/// Move the mulligan procedure along by one question.
fn mulligan_step(cards: &CardIndex, state: &mut GameState, events: &mut Vec<GameEvent>) {
    let Some(mulligan) = state.mulligan else { return };
    let next = match mulligan.stage {
        MulliganStage::Opening => {
            open_hands(cards, state, events);
            MulliganState { stage: MulliganStage::Deciding, seat: 0 }
        }
        MulliganStage::Deciding => match seat_at(state, mulligan.seat) {
            Some(player) => {
                ask_for_mulligan(cards, state, player);
                mulligan
            }
            // Everybody has decided; now the ones who mulliganed pay for it.
            None => MulliganState { stage: MulliganStage::Bottoming, seat: 0 },
        },
        MulliganStage::Bottoming => match seat_at(state, mulligan.seat) {
            Some(player) if state.player(player).cards_to_bottom > 0 => {
                ask_for_bottom(cards, state, player);
                mulligan
            }
            Some(_) => mulligan.next_seat(),
            // Everybody has a hand they are happy with: the game can begin.
            None => {
                state.mulligan = None;
                return;
            }
        },
    };
    state.mulligan = Some(next);
}

/// Announce the game and deal everybody an opening hand.
fn open_hands(cards: &CardIndex, state: &mut GameState, events: &mut Vec<GameEvent>) {
    let seed = state.rng.seed().to_owned();
    let starting_player = state.starting_player;
    events::emit(cards, state, events, GameEvent::GameStarted { starting_player, seed });
    for player in state.seats_from(state.starting_player) {
        events::emit(cards, state, events, GameEvent::LibraryShuffled { player });
        deal_hand(cards, state, events, player);
    }
}

/// The nth seat in turn order, or `None` once the procedure has run out of them.
fn seat_at(state: &GameState, seat: u8) -> Option<PlayerId> {
    state.seat_after(state.starting_player, usize::from(seat))
}

/// Deal a fresh opening hand.
fn deal_hand(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
) {
    let count = state.rules.starting_hand_size;
    for _ in 0..count {
        crate::interpreter::draw_card(cards, state, events, player);
    }
    events::emit(cards, state, events, GameEvent::HandDealt { player, count });
}

/// Ask a player whether to keep.
fn ask_for_mulligan(cards: &CardIndex, state: &mut GameState, player: PlayerId) {
    let taken = state.player(player).mulligans;
    let hand = hand_choices(cards, state, player);
    let mut options = vec![Choice { id: KEEP.to_owned(), text: "Keep this hand".to_owned() }];
    // CR 103.5: a hand may be mulliganed down to nothing, and no further — which
    // is what `checked_sub` says here. The one subtraction decides both the size
    // and whether the option is offered at all, because they are the same fact:
    // a `downTo` next to no `mulligan` option would be a number nobody can reach.
    let down_to = state.rules.starting_hand_size.checked_sub(taken + 1);
    if down_to.is_some() {
        options.push(Choice { id: MULLIGAN.to_owned(), text: "Mulligan".to_owned() });
    }
    state.ask(DecisionRequest::Mulligan(MulliganRequest { player, taken, down_to, hand, options }));
}

/// Read a mulligan answer: `true` to keep.
fn mulligan_choice(request: &MulliganRequest, option: &str) -> Result<bool, EngineError> {
    if !request.options.iter().any(|it| it.id == option) {
        return Err(EngineError::IllegalDecision {
            id: option.to_owned(),
            reason: format!("answer a mulligan with `{KEEP}` or `{MULLIGAN}`"),
        });
    }
    Ok(option == KEEP)
}

/// Keep, or shuffle back and draw a fresh seven.
fn resolve_mulligan(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
    keep: bool,
) {
    if keep {
        // The London tax: you keep the cards you drew and put back as many as
        // you have mulliganed.
        let to_bottom = state.player(player).mulligans;
        state.player_mut(player).cards_to_bottom = to_bottom;
        events::emit(cards, state, events, GameEvent::HandKept { player, to_bottom });
        state.mulligan = state.mulligan.map(MulliganState::next_seat);
        return;
    }
    for card in std::mem::take(&mut state.player_mut(player).hand) {
        events::move_zone(cards, state, events, card, Zone::Library);
    }
    let mut library = std::mem::take(&mut state.player_mut(player).library);
    state.rng.shuffle(&mut library);
    state.player_mut(player).library = library;
    events::emit(cards, state, events, GameEvent::LibraryShuffled { player });
    let taken = state.player(player).mulligans + 1;
    state.player_mut(player).mulligans = taken;
    events::emit(cards, state, events, GameEvent::MulliganTaken { player, taken });
    deal_hand(cards, state, events, player);
}

/// Ask a player which cards go back on the bottom.
fn ask_for_bottom(cards: &CardIndex, state: &mut GameState, player: PlayerId) {
    let count = state.player(player).cards_to_bottom;
    let choices = hand_choices(cards, state, player);
    state.ask(DecisionRequest::BottomCards(BottomCardsRequest { player, count, choices }));
}

/// Read a bottom-cards answer: exactly `count` distinct cards from that hand.
fn bottom_choice(
    request: &BottomCardsRequest,
    ids: &[String],
) -> Result<Vec<ObjectId>, EngineError> {
    chosen_cards(&request.choices, ids, request.count, request.count)
}

/// Put the chosen cards on the bottom of the library, first one deepest.
fn bottom_cards(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
    chosen: &[ObjectId],
) {
    for card in chosen {
        // A zone list is appended to, and a library is stored top-first, so
        // appending is exactly "put it on the bottom".
        events::move_zone(cards, state, events, *card, Zone::Library);
    }
    let count = u32::try_from(chosen.len()).unwrap_or(u32::MAX);
    state.player_mut(player).cards_to_bottom = 0;
    events::emit(cards, state, events, GameEvent::CardsBottomed { player, count });
    state.mulligan = state.mulligan.map(MulliganState::next_seat);
}

/// A player's hand as a list of choices.
fn hand_choices(cards: &CardIndex, state: &GameState, player: PlayerId) -> Vec<Choice> {
    state.player(player).hand.iter().map(|id| choice_for(cards, state, *id)).collect()
}

// --- priority and actions (CR 117) -------------------------------------------

/// Ask the player with priority what they want to do.
fn ask_for_priority(
    cards: &CardIndex,
    state: &mut GameState,
    player: PlayerId,
) -> Result<(), EngineError> {
    let options = priority_options(cards, state, player)?;
    state.ask(DecisionRequest::Priority(PriorityRequest { player, options }));
    Ok(())
}

/// Everything this player may do right now: pass, a land drop, and whatever
/// [`crate::cast`] says they can cast or activate.
fn priority_options(
    cards: &CardIndex,
    state: &GameState,
    player: PlayerId,
) -> Result<Vec<ActionOption>, EngineError> {
    let mut options = vec![ActionOption {
        id: PASS.to_owned(),
        text: "Pass".to_owned(),
        kind: ActionKind::Pass,
        object: None,
        cost: None,
        needs_targets: false,
        timing: Timing::Instant,
    }];
    if can_play_land(cards, state, player)? {
        let permitted = crate::layers::may_play(state, player);
        for card in state.player(player).hand.iter().chain(&permitted) {
            let definition = state.card_of(cards, *card)?;
            if definition.printed.types.contains(&CardType::Land) {
                options.push(ActionOption {
                    id: land_id(*card),
                    text: format!("Play {}", definition.name),
                    kind: ActionKind::Land,
                    object: Some(*card),
                    cost: None,
                    needs_targets: false,
                    timing: Timing::Sorcery,
                });
            }
        }
    }
    options.extend(cast::options(cards, state, player)?);
    Ok(options)
}

/// Whether this player could play a land right now (CR 305.1).
fn can_play_land(
    cards: &CardIndex,
    state: &GameState,
    player: PlayerId,
) -> Result<bool, EngineError> {
    // CR 305.2: the format allows one, and a static ability can add more.
    let extra = crate::layers::player_rule(
        cards,
        state,
        player,
        crate::layers::PlayerRule::AdditionalLandDrop,
    )?;
    Ok(player == state.turn.active
        && state.turn.step.is_main()
        && state.zones.stack.is_empty()
        && state.frames.is_empty()
        && state.turn.lands_played < state.rules.land_drops_per_turn + extra)
}

/// What a player chose to do with priority.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PriorityAction {
    /// Pass priority.
    Pass,
    /// Play this land from hand.
    PlayLand(ObjectId),
    /// Cast this spell, or activate this ability.
    Cast(CastAction),
}

/// Read a priority answer, refusing anything that was not on offer.
///
/// Checked against the options the request actually carried rather than against
/// a freshly derived list: the engine is then bound by what it offered, and a
/// pilot can never be refused something it was shown.
fn priority_action(request: &PriorityRequest, option: &str) -> Result<PriorityAction, EngineError> {
    let offered = request.options.iter().find(|it| it.id == option).ok_or_else(|| {
        EngineError::IllegalDecision {
            id: option.to_owned(),
            reason: "not one of the options offered".to_owned(),
        }
    })?;
    match offered.kind {
        ActionKind::Pass => Ok(PriorityAction::Pass),
        ActionKind::Land => offered.object.map(PriorityAction::PlayLand).ok_or_else(|| {
            EngineError::IllegalDecision {
                id: option.to_owned(),
                reason: "that option names no card".to_owned(),
            }
        }),
        ActionKind::Cast | ActionKind::Activate => cast::action_in_id(&offered.id)
            .map(PriorityAction::Cast)
            .ok_or_else(|| EngineError::IllegalDecision {
                id: option.to_owned(),
                reason: "that option names nothing to cast".to_owned(),
            }),
    }
}

/// Pass priority; resolve the top of the stack once everybody has (CR 117.4).
fn pass_priority(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
) -> Result<(), EngineError> {
    events::emit(cards, state, events, GameEvent::PriorityPassed { player });
    state.turn.consecutive_passes += 1;
    let everybody_passed =
        state.turn.consecutive_passes >= u32::try_from(state.players.len()).unwrap_or(2);
    if !everybody_passed {
        give_priority(state, state.next_player(player));
        return Ok(());
    }
    state.turn.consecutive_passes = 0;
    // CR 117.4: a round of passes over a non-empty stack resolves its top
    // object; over an empty one it ends the step.
    if state.zones.stack.is_empty() {
        state.turn.priority = None;
        return Ok(());
    }
    cast::resolve_top(cards, state, events)
}

/// Play a land: a special action, no stack, once per turn (CR 116.2a, 305.1).
fn play_land(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
    land: ObjectId,
) {
    let object = events::move_zone(cards, state, events, land, Zone::Battlefield);
    state.object_mut(land).controller = player;
    events::emit(cards, state, events, GameEvent::LandPlayed { player, object });
    state.turn.lands_played += 1;
    // CR 117.3c: the player who took the action keeps priority, and the round of
    // passes starts over.
    state.turn.consecutive_passes = 0;
    give_priority(state, player);
}

// --- turn structure (CR 500s) -------------------------------------------------

/// Move to the next step, or to the next turn.
///
/// Two of the combat steps are conditional, and this is where the condition is
/// asked — [`Step::next`] is a plain successor function and knows nothing about
/// the board.
fn step_forward(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
) -> Result<(), EngineError> {
    let ending = state.turn.step;
    events::emit(cards, state, events, GameEvent::StepEnded { step: ending });
    end_step(state, ending);
    let next = match ending {
        // CR 506.5: nothing attacked, so there is nothing to block and no combat
        // damage to deal.
        Step::DeclareAttackers if combat::nobody_attacked(state) => Some(Step::EndOfCombat),
        // CR 510.4: the first-strike damage step exists only when it is needed.
        Step::DeclareBlockers if combat::needs_first_strike_step(cards, state)? => {
            Some(Step::FirstStrikeDamage)
        }
        // CR 500.8: an additional combat phase comes straight after this one.
        Step::EndOfCombat if state.turn.extra_combats > 0 => {
            state.turn.extra_combats -= 1;
            Some(Step::BeginningOfCombat)
        }
        other => other.next(),
    };
    match next {
        Some(step) => begin_step(cards, state, events, step),
        None => begin_turn(cards, state, events),
    }
}

/// Leave a step: the turn-based actions that happen *as* it ends.
///
/// The mirror of [`begin_step`], and a `match` for the same reason: "what
/// happens at the end of this step" is a question the rules ask of every step,
/// and one arm each is how the next one — M2's "until end of combat" effects
/// wearing off — is added without inventing a third place to put it.
fn end_step(state: &mut GameState, step: Step) {
    match step {
        // CR 511.3: everything leaves combat as the end of combat step ends.
        Step::EndOfCombat => combat::end(state),
        Step::Untap
        | Step::Upkeep
        | Step::Draw
        | Step::PrecombatMain
        | Step::BeginningOfCombat
        | Step::DeclareAttackers
        | Step::DeclareBlockers
        | Step::FirstStrikeDamage
        | Step::CombatDamage
        | Step::PostcombatMain
        | Step::EndStep
        | Step::Cleanup => {}
    }
}

/// Begin a turn, or end the game if the turn limit says so.
fn begin_turn(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
) -> Result<(), EngineError> {
    let number = state.turn.number + 1;
    if state.rules.turn_limit.is_some_and(|limit| number > limit) {
        let result = GameResult::Draw { reason: crate::state::GameEndReason::TurnLimit };
        state.result = Some(result.clone());
        events::emit(cards, state, events, GameEvent::GameEnded { result });
        return Ok(());
    }
    // Turn one goes to whoever won the coin flip; after that the seats alternate.
    let active = if state.turn.number == 0 {
        state.starting_player
    } else {
        state.next_player(state.turn.active)
    };
    state.turn = Turn {
        number,
        active,
        step: Step::Untap,
        priority: None,
        consecutive_passes: 0,
        lands_played: 0,
        extra_combats: 0,
        triggered_once: Vec::new(),
    };
    // A turn's history is about this turn, and nothing in v1 looks further back.
    state.turn_events.clear();
    events::emit(cards, state, events, GameEvent::TurnBegan { number, active });
    begin_step(cards, state, events, Step::Untap)
}

/// Enter a step: turn-based actions first, then priority if the step gives any.
///
/// A turn-based action may park a question — declaring attackers is one — in
/// which case priority is handed over all the same: [`run`] stops at the pending
/// question, and gets to the priority check once it has been answered.
fn begin_step(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    step: Step,
) -> Result<(), EngineError> {
    state.turn.step = step;
    state.turn.consecutive_passes = 0;
    let active = state.turn.active;
    events::emit(cards, state, events, GameEvent::StepBegan { step, active });
    empty_mana_pools(cards, state, events);

    match step {
        Step::Untap => untap_step(cards, state, events),
        Step::Draw => draw_step(state),
        Step::Cleanup => cleanup_step(cards, state)?,
        // The combat turn-based actions (CR 506-510); the rules themselves are
        // in [`crate::combat`].
        Step::BeginningOfCombat => combat::begin(state),
        Step::DeclareAttackers => combat::declare_attackers_step(cards, state)?,
        Step::DeclareBlockers => combat::declare_blockers_step(cards, state)?,
        Step::FirstStrikeDamage | Step::CombatDamage => {
            combat::damage_step(cards, state, events)?;
        }
        Step::Upkeep
        | Step::PrecombatMain
        | Step::EndOfCombat
        | Step::PostcombatMain
        | Step::EndStep => {}
    }
    if step.grants_priority() {
        give_priority(state, active);
    } else {
        state.turn.priority = None;
    }
    Ok(())
}

/// Hand priority to a player (CR 117.1).
///
/// Says who is next; it does not ask them anything. What happens *before* they
/// are asked is [`grant_priority`], and it happens in the loop rather than here
/// so that every path into a question goes through it exactly once.
pub(crate) const fn give_priority(state: &mut GameState, player: PlayerId) {
    state.turn.priority = Some(player);
}

/// Everything that happens as a player is about to receive priority (CR 704.3).
///
/// One function and one call site, in [`run`], because "a player would receive
/// priority" is the moment state-based actions run to a fixpoint and the moment
/// queued triggers go on the stack. Every question a player is asked comes
/// through here, whether priority was handed over by a pass, a land drop, a
/// spell being cast or something resolving.
///
/// `true` means it did something and the loop should come round again rather
/// than asking anybody anything yet.
fn grant_priority(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
) -> Result<bool, EngineError> {
    sba::run_to_fixpoint(cards, state, events)?;
    if state.is_over() {
        return Ok(false);
    }
    // A replacement's program the checks queued runs first; the loop comes
    // back here once it has.
    if !state.frames.is_empty() {
        return Ok(true);
    }
    // One trigger per call: putting one on the stack can ask for its targets,
    // and the loop comes back round for the next.
    crate::triggers::put_on_stack(cards, state, events)
}

/// Empty every mana pool (CR 500.4).
fn empty_mana_pools(cards: &CardIndex, state: &mut GameState, events: &mut Vec<GameEvent>) {
    for seat in 0..state.players.len() {
        let player = state.players[seat].id;
        if !state.player(player).mana_pool.is_empty() {
            state.player_mut(player).mana_pool = ManaPool::default();
            events::emit(cards, state, events, GameEvent::ManaPoolEmptied { player });
        }
    }
}

/// Untap everything the active player controls (CR 502.2).
fn untap_step(cards: &CardIndex, state: &mut GameState, events: &mut Vec<GameEvent>) {
    let active = state.turn.active;
    let tapped: Vec<ObjectId> = state
        .zones
        .battlefield
        .iter()
        .copied()
        .filter(|id| {
            let object = state.object(*id);
            object.controller == active && object.tapped
        })
        // CR 502.3: "doesn't untap during your untap step" is a static ability
        // the step reads; a card the index lost untaps, as it always did.
        .filter(|id| {
            !crate::layers::is_restricted(cards, state, *id, crate::layers::Restricted::Untapping)
                .unwrap_or(false)
        })
        .collect();
    for id in tapped {
        events::set_tapped(cards, state, events, id, false);
    }
}

/// Draw for the turn, unless this is the starting player's first one (CR 103.7a).
fn draw_step(state: &mut GameState) {
    let active = state.turn.active;
    if state.turn.number == 1 && active == state.starting_player {
        return;
    }
    // Through a frame, and therefore through `Effect::Draw`, so that every draw
    // in the game has one implementation for M2's replacement effects to hook.
    state.frames.push(Frame::new(
        vec![Effect::Draw(PlayerAmount {
            player: Ref::Controller,
            amount: Amount::Const(ConstAmount { value: 1 }),
        })],
        active,
    ));
}

/// Clean up at the end of the turn (CR 514).
///
/// Two turn-based actions, in this order: the active player discards down to
/// their maximum hand size (514.1), and then damage and "until end of turn"
/// effects go away (514.2). The discard is the only one that can ask a question,
/// so when it does, [`wear_off`] is what the answer runs into.
fn cleanup_step(cards: &CardIndex, state: &mut GameState) -> Result<(), EngineError> {
    let active = state.turn.active;
    let hand = u32::try_from(state.player(active).hand.len()).unwrap_or(u32::MAX);
    // CR 402.2: the format's maximum, unless a static ability says another —
    // and `None` from one of those is "no maximum at all".
    let maximum = match crate::layers::max_hand_size(cards, state, active)? {
        Some(None) => None,
        Some(Some(size)) => Some(size),
        None => Some(state.rules.max_hand_size),
    };
    let Some(maximum) = maximum else {
        wear_off(state);
        return Ok(());
    };
    let over = hand.saturating_sub(maximum);
    if over == 0 {
        wear_off(state);
        return Ok(());
    }
    let choices = hand_choices(cards, state, active);
    state.ask(DecisionRequest::ChooseCards(ChooseCardsRequest {
        player: active,
        purpose: ChoosePurpose::Discard,
        choices,
        min: over,
        max: over,
    }));
    Ok(())
}

/// CR 514.2: damage is removed and "until end of turn" effects end.
fn wear_off(state: &mut GameState) {
    for object in &mut state.objects {
        if object.zone == Zone::Battlefield {
            object.damage = 0;
        }
    }
    // CR 514.2: "until end of turn" and "this turn" both end in the cleanup step,
    // and "until the end of your next turn" in the cleanup of its controller's
    // next turn.
    let (active, turn) = (state.turn.active, state.turn.number);
    state.effects.retain(|effect| match effect.duration {
        carddsl::duration::Duration::EndOfTurn | carddsl::duration::Duration::ThisTurn => false,
        carddsl::duration::Duration::YourNextTurn => {
            !(effect.controller == active && effect.since_turn.is_some_and(|it| it < turn))
        }
        _ => true,
    });
}

/// Put the chosen cards into their owner's graveyard (CR 701.8).
fn discard_cards(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
    chosen: &[ObjectId],
) {
    for card in chosen {
        let object = events::move_zone(cards, state, events, *card, Zone::Graveyard);
        events::emit(cards, state, events, GameEvent::CardDiscarded { player, object });
    }
}

/// Read a list of chosen cards, refusing anything that was not on offer.
fn chosen_cards(
    choices: &[Choice],
    ids: &[String],
    min: u32,
    max: u32,
) -> Result<Vec<ObjectId>, EngineError> {
    let count = u32::try_from(ids.len()).unwrap_or(u32::MAX);
    if count < min || count > max {
        return Err(EngineError::IllegalDecision {
            id: ids.join(","),
            reason: format!("choose between {min} and {max} card(s)"),
        });
    }
    let mut chosen = Vec::with_capacity(ids.len());
    for id in ids {
        if !choices.iter().any(|it| it.id == *id) {
            return Err(EngineError::IllegalDecision {
                id: id.clone(),
                reason: "that card was not among the choices".to_owned(),
            });
        }
        let object = object_in_id(id, CARD).ok_or_else(|| EngineError::IllegalDecision {
            id: id.clone(),
            reason: "not a card id".to_owned(),
        })?;
        if chosen.contains(&object) {
            return Err(EngineError::IllegalDecision {
                id: id.clone(),
                reason: "that card was named twice".to_owned(),
            });
        }
        chosen.push(object);
    }
    Ok(chosen)
}
