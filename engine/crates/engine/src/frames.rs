//! The interpreter: resolution as data you can pause.
//!
//! A spell that says "draw a card, then discard a card" cannot be a Rust
//! function that calls back into the player halfway through — not if the game is
//! to serialise mid-resolution, replay, or run a thousand times in parallel. So
//! resolution is a little machine instead: a [`Frame`] is a program (the DSL
//! effects), a program counter, and the values bound so far. [`run_frames`] runs
//! the top frame until an effect needs an answer, at which point it *parks*: the
//! question goes in [`crate::state::Pending`] with a `resume_key`, the frame
//! stays exactly where it is, and [`advance`](crate::advance::advance) returns.
//!
//! When the answer arrives it is written into that frame's environment under the
//! resume key and **the same effect runs again**, this time finding what it
//! asked for already in `env`. One code path for "ask" and "resume", no
//! continuation to keep in sync with the effect it belongs to.
//!
//! # Why frames are data and not closures
//!
//! A closure captures its environment in the stack and cannot be serialised, so
//! a game paused inside one could not be written to disk, sent over the bridge
//! or snapshotted for a search. `Vec<Frame>` is just data: `Serialize`,
//! `Clone`, `PartialEq`, and inspectable in a test. The cost is that the
//! interpreter must be explicit about its own state — which is also the benefit,
//! because that state is now something a replay can diff.
//!
//! Frames are a stack: an effect that resolves another ability pushes a frame,
//! and the innermost one (`frames.last()`) is the one running.
//!
//! # What runs in this milestone
//!
//! All ten v0 verbs. The choices a spell made on the way to the stack — its
//! targets — are already in the frame's `env` under `target:0`, `target:1`, …
//! when resolution starts, which is why [`Effect::DealDamage`] can just look up
//! [`Ref::Target`] and find something there.
//!
//! Nothing parks yet: none of the ten verbs asks a question mid-resolution
//! (`scry`, `may` and `choose` are v1). [`Flow::Parked`] is honoured all the
//! same, so the first one that does is a `match` arm and not a rewrite.
//!
//! Playing a land is deliberately *not* a frame. It is a special action
//! (CR 116.2a), not a resolution: no stack, no program, nothing to pause. It
//! lives in [`mod@crate::advance`] with the rest of the turn structure.

use std::collections::BTreeMap;

use carddsl::amount::{Amount, Rounding};
use carddsl::card::CardType;
use carddsl::condition::Condition;
use carddsl::duration::Duration;
use carddsl::effect::Effect;
use carddsl::selector::{Affected, AffectedMatching, ObjectSelector, Ref};
use carddsl::static_effect::{ModifyPt, StaticEffect};
use serde::{Deserialize, Serialize};

use crate::decision::Decision;
use crate::error::EngineError;
use crate::events::{self, GameEvent};
use crate::layers;
use crate::state::{CardIndex, FloatingEffect, GameState, ObjectId, ObjectRef, PlayerId, Zone};

/// The values an ability has bound: "the creature you chose", "the damage it
/// dealt", the answer to a question it asked.
///
/// A `BTreeMap` rather than a `HashMap` so that iteration order is fixed and two
/// equal games serialise to the same bytes — determinism is the whole point.
pub type Env = BTreeMap<String, EnvValue>;

/// The key the nth target of a spell or ability is bound under.
#[must_use]
pub fn target_key(index: u32) -> String {
    format!("target:{index}")
}

/// One value an ability remembers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum EnvValue {
    /// A number, such as the value chosen for `{X}`.
    Number {
        /// The number.
        value: i32,
    },
    /// One object.
    Object {
        /// Which.
        object: ObjectRef,
    },
    /// Several objects, in the order they were chosen.
    Objects {
        /// Which.
        objects: Vec<ObjectRef>,
    },
    /// One player.
    Player {
        /// Which.
        player: PlayerId,
    },
    /// A word, such as a chosen color.
    Text {
        /// Which.
        text: String,
    },
    /// The answer to a question this frame parked for.
    ///
    /// Stored raw, under the `resume_key`: the effect that asked is the only
    /// code that knows what shape of answer it wanted, so it does the reading.
    Answer {
        /// What the player said.
        decision: Decision,
    },
}

/// Who an ability is acting for, and what it is printed on.
///
/// Passed to everything that has to read a [`Ref`] or a selector: "you" is
/// [`Scope::controller`] and "this" is [`Scope::source`]. It is `Copy` and two
/// small fields, so it travels by value and nothing has to borrow the frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Scope {
    /// The object the ability is printed on, when there is one.
    pub source: Option<ObjectId>,
    /// The player the ability acts for.
    pub controller: PlayerId,
}

/// A program being resolved, and where it has got to.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    /// The effects to run, in order.
    pub program: Vec<Effect>,
    /// How many of them are done: the program counter.
    pub pc: usize,
    /// What this resolution has bound so far.
    pub env: Env,
    /// The object this program came from, when there is one.
    pub source: Option<ObjectRef>,
    /// Whose ability it is: the player who makes its choices and is "you".
    pub controller: PlayerId,
}

impl Frame {
    /// A frame that will run this program on behalf of this player.
    #[must_use]
    pub fn new(program: Vec<Effect>, controller: PlayerId) -> Self {
        Self { program, pc: 0, env: Env::new(), source: None, controller }
    }

    /// A frame for an ability of an object, with its choices already bound.
    ///
    /// `source` is an `Option` because an effect that pushes a subframe passes
    /// on whatever its own source was, and a spell resolving has already left
    /// the zone it was cast from.
    #[must_use]
    pub fn for_source(
        program: Vec<Effect>,
        controller: PlayerId,
        source: Option<ObjectRef>,
        env: Env,
    ) -> Self {
        Self { program, pc: 0, env, source, controller }
    }

    /// The effect that is about to run, or `None` when the program is done.
    #[must_use]
    pub fn current(&self) -> Option<&Effect> {
        self.program.get(self.pc)
    }

    /// Who this frame acts for, and what it is printed on.
    #[must_use]
    pub fn scope(&self, state: &GameState) -> Scope {
        Scope {
            // The source may have left the zone it was in — a spell resolving is
            // the usual case — and then "this" simply names nothing.
            source: self.source.and_then(|it| state.resolve(it)).map(|it| it.id),
            controller: self.controller,
        }
    }
}

/// Where a frame goes after one effect.
pub enum Flow {
    /// On to the next effect.
    Next,
    /// Stop: the frame needs an answer first, and has parked for it.
    Parked,
}

/// Run the frame stack until it empties or something needs a decision.
///
/// `answer` is the decision that was asked for by a parked frame, if the caller
/// has one; it is written into the top frame's environment under the pending
/// `resume_key` and the effect that asked runs again.
///
/// # Errors
///
/// [`EngineError::NotImplemented`] for a DSL verb this milestone does not run,
/// and [`EngineError::UnknownCard`] if a card in play is missing from `cards`.
pub fn run_frames(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    answer: Option<Decision>,
) -> Result<(), EngineError> {
    if let Some(decision) = answer {
        resume(state, decision);
    }
    while state.pending.is_none() {
        let Some(index) = state.frames.len().checked_sub(1) else { return Ok(()) };
        let frame = &state.frames[index];
        let Some(effect) = frame.current().cloned() else {
            state.frames.pop();
            continue;
        };
        // The effect is cloned out of the frame because running it needs `&mut
        // GameState`, and the frame lives inside that state. DSL effects are
        // small trees of plain data, and one clone per effect resolved is not a
        // cost this engine can measure.
        let scope = frame.scope(state);
        let env = frame.env.clone();
        match run_effect(cards, state, events, scope, &env, &effect)? {
            // The index, not `frames.last()`: an effect that pushes a subframe
            // must not leave the interpreter bumping the subframe's counter.
            Flow::Next => state.frames[index].pc += 1,
            Flow::Parked => return Ok(()),
        }
    }
    Ok(())
}

/// Write an answer into the frame that asked for it.
///
/// Crate-visible rather than private so the parking protocol can be tested on
/// its own: this is the half of it that is exercised before any effect in the
/// DSL asks a question.
pub(crate) fn resume(state: &mut GameState, decision: Decision) {
    let Some(pending) = state.pending.take() else { return };
    let (Some(key), Some(frame)) = (pending.resume_key, state.frames.last_mut()) else { return };
    frame.env.insert(key, EnvValue::Answer { decision });
}

/// Run one effect on behalf of the player whose frame it is.
#[expect(
    clippy::too_many_lines,
    reason = "one arm per verb of the DSL, including the ones that are not \
              implemented yet: naming them is what makes MTG-21 a checklist the \
              compiler keeps, and hiding them behind a wildcard is the bug"
)]
fn run_effect(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    scope: Scope,
    env: &Env,
    effect: &Effect,
) -> Result<Flow, EngineError> {
    match effect {
        Effect::Draw(it) => {
            let amount = eval_amount(cards, state, scope, env, &it.amount)?;
            for player in players_of(state, scope, env, &it.player)? {
                for _ in 0..amount.max(0) {
                    draw_card(cards, state, events, player);
                }
            }
        }
        Effect::DealDamage(it) => {
            let amount = eval_count(cards, state, scope, env, &it.amount)?;
            let source = DamageSource::of(cards, state, scope.source, scope.controller)?;
            let mut dealt = 0;
            for hit in hits_of(state, scope, env, &it.target)? {
                dealt += match hit {
                    Hit::Object(id) => damage_object(cards, state, events, id, amount, &source),
                    Hit::Player(player) => {
                        damage_player(cards, state, events, player, amount, &source)
                    }
                };
            }
            gain_lifelink(cards, state, events, &source, dealt);
        }
        Effect::Destroy(it) => {
            for object in objects_of(state, scope, env, &it.target)? {
                crate::sba::destroy(cards, state, events, object)?;
            }
        }
        Effect::PumpPt(it) => {
            let power = eval_amount(cards, state, scope, env, &it.power)?;
            let toughness = eval_amount(cards, state, scope, env, &it.toughness)?;
            let affected: Vec<ObjectRef> = objects_of(state, scope, env, &it.target)?
                .into_iter()
                .map(|id| state.object(id).reference())
                .collect();
            pump(state, scope, affected, power, toughness, it.duration);
        }
        Effect::GainLife(it) => {
            let amount = eval_count(cards, state, scope, env, &it.amount)?;
            for player in players_of(state, scope, env, &it.player)? {
                change_life(cards, state, events, player, amount, true);
            }
        }
        Effect::LoseLife(it) => {
            let amount = eval_count(cards, state, scope, env, &it.amount)?;
            for player in players_of(state, scope, env, &it.player)? {
                change_life(cards, state, events, player, amount, false);
            }
        }
        Effect::Tap(it) => tap_targets(cards, state, events, scope, env, &it.target, true)?,
        Effect::Untap(it) => tap_targets(cards, state, events, scope, env, &it.target, false)?,
        Effect::CreateToken(it) => {
            let count = eval_count(cards, state, scope, env, &it.count)?;
            for player in players_of(state, scope, env, &it.controller)? {
                for _ in 0..count {
                    create_token(cards, state, events, player, &it.token)?;
                }
            }
        }
        Effect::If(it) => {
            let taken = if eval_condition(cards, state, scope, env, &it.condition)? {
                it.then.clone()
            } else {
                it.otherwise.clone()
            };
            if !taken.is_empty() {
                let source = scope.source.map(|id| state.object(id).reference());
                state.frames.push(Frame::for_source(taken, scope.controller, source, env.clone()));
            }
        }
        // The rest of the v1 vocabulary. `carddsl` declares every verb
        // `docs/engine-design.md` lists so that the compiler can only compose
        // (MTG-20); the interpreter for them is MTG-21. Refusing by name is the
        // point: a card that quietly did half of what it says would pass its own
        // test, and this is what puts it in `data/cards/support.json` instead.
        //
        // Listed one by one rather than caught by a wildcard, which is the rule
        // the other three interpretation sites follow: a verb added to the DSL
        // after this has to stop the build until somebody decides whether it is
        // implemented, instead of falling silently into this arm.
        Effect::Fight(_)
        | Effect::PreventDamage(_)
        | Effect::Counter(_)
        | Effect::Exile(_)
        | Effect::ReturnToHand(_)
        | Effect::PutOntoBattlefield(_)
        | Effect::Sacrifice(_)
        | Effect::Attach(_)
        | Effect::SearchLibrary(_)
        | Effect::Discard(_)
        | Effect::Mill(_)
        | Effect::Scry(_)
        | Effect::Surveil(_)
        | Effect::AddMana(_)
        | Effect::SetPt(_)
        | Effect::GainKeyword(_)
        | Effect::GrantAbility(_)
        | Effect::LoseAllAbilities(_)
        | Effect::AddType(_)
        | Effect::CantAttack(_)
        | Effect::CantBlock(_)
        | Effect::CantBeBlocked(_)
        | Effect::AddCounters(_)
        | Effect::RemoveCounters(_)
        | Effect::GainControl(_)
        | Effect::ForEach(_)
        | Effect::Let(_)
        | Effect::Choose(_)
        | Effect::May(_)
        | Effect::Repeat(_)
        | Effect::DelayedTrigger(_)
        | Effect::UnlessPays(_) => {
            return Err(EngineError::NotImplemented { what: format!("effect {}", effect.kind()) });
        }
    }
    Ok(Flow::Next)
}

/// What a source's damage does besides taking a number off something.
///
/// Deathtouch and lifelink are both properties of the **source**, not of the
/// amount or of what is hit, and both apply to *any* damage it deals — combat,
/// a burn spell, an activated ability. Reading them once into this and passing
/// it along is what keeps them from being re-derived (and forgotten) at every
/// place damage is dealt; a third such keyword is a field here and nothing else.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct DamageSource {
    /// What is dealing it, for the event; `None` for a source that has gone.
    pub object: Option<ObjectRef>,
    /// Whose life lifelink gains.
    pub controller: PlayerId,
    /// Any damage it deals to a creature is lethal (CR 702.2b).
    pub deathtouch: bool,
    /// Damage it deals gains its controller that much life (CR 702.15b).
    pub lifelink: bool,
}

impl DamageSource {
    /// Read what one object's damage does, right now.
    ///
    /// # Errors
    ///
    /// [`EngineError::UnknownCard`] if the source's card is missing.
    pub(crate) fn of(
        cards: &CardIndex,
        state: &GameState,
        source: Option<ObjectId>,
        controller: PlayerId,
    ) -> Result<Self, EngineError> {
        let Some(id) = source else {
            return Ok(Self { object: None, controller, deathtouch: false, lifelink: false });
        };
        Ok(Self::new(
            state.object(id).reference(),
            controller,
            &crate::layers::characteristics(cards, state, id)?,
        ))
    }

    /// The same, for a caller that has the characteristics already.
    pub(crate) fn new(
        object: ObjectRef,
        controller: PlayerId,
        it: &crate::layers::Characteristics,
    ) -> Self {
        Self {
            object: Some(object),
            controller,
            deathtouch: it.has(&carddsl::keyword::Keyword::Deathtouch),
            lifelink: it.has(&carddsl::keyword::Keyword::Lifelink),
        }
    }
}

/// CR 702.15b: lifelink gains the life as part of the damage event itself.
///
/// Not a trigger and nothing to respond to — which is why every caller that
/// deals damage from one source ends with this rather than putting something on
/// the stack.
pub(crate) fn gain_lifelink(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    source: &DamageSource,
    dealt: u32,
) {
    if source.lifelink && dealt > 0 {
        change_life(cards, state, events, source.controller, dealt, true);
    }
}

/// A gain or a loss of life, which differ only in the sign and the event.
pub(crate) fn change_life(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
    amount: u32,
    gained: bool,
) {
    let change = i32::try_from(amount).unwrap_or(i32::MAX);
    let life = &mut state.player_mut(player).life;
    *life += if gained { change } else { -change };
    let event = if gained {
        GameEvent::LifeGained { player, amount }
    } else {
        GameEvent::LifeLost { player, amount }
    };
    events::emit(cards, state, events, event);
}

/// Mark damage on a permanent (CR 120.3); lethal damage is an SBA's business.
///
/// Returns how much was actually dealt, which is what lifelink is owed.
pub(crate) fn damage_object(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
    amount: u32,
    source: &DamageSource,
) -> u32 {
    if amount == 0 {
        return 0;
    }
    let object = state.object_mut(id);
    object.damage += amount;
    object.deathtouch_damaged |= source.deathtouch;
    let object = state.object(id).reference();
    events::emit(
        cards,
        state,
        events,
        GameEvent::ObjectDamaged { object, amount, source: source.object },
    );
    amount
}

/// Damage a player: it is life loss, and the SBA that reads it comes later.
///
/// Returns how much was actually dealt, as [`damage_object`] does.
pub(crate) fn damage_player(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
    amount: u32,
    source: &DamageSource,
) -> u32 {
    if amount == 0 {
        return 0;
    }
    state.player_mut(player).life -= i32::try_from(amount).unwrap_or(i32::MAX);
    events::emit(
        cards,
        state,
        events,
        GameEvent::PlayerDamaged { player, amount, source: source.object },
    );
    amount
}

/// Create the floating continuous effect a pump spell leaves behind (CR 611).
fn pump(
    state: &mut GameState,
    scope: Scope,
    affected: Vec<ObjectRef>,
    power: i32,
    toughness: i32,
    duration: Duration,
) {
    if affected.is_empty() {
        return;
    }
    let timestamp = state.take_timestamp();
    state.effects.push(FloatingEffect {
        source: scope.source.map(|id| state.object(id).reference()),
        controller: scope.controller,
        // CR 611.2c: the set of affected objects is fixed now, so the layer code
        // reads this list and not the selector below.
        affected,
        effect: StaticEffect::ModifyPt(ModifyPt {
            affects: Affected::Matching(AffectedMatching { selector: ObjectSelector::default() }),
            power: const_amount(power),
            toughness: const_amount(toughness),
        }),
        duration,
        timestamp,
    });
}

/// A literal `Amount`, for an effect the engine builds rather than reads.
fn const_amount(value: i32) -> Amount {
    Amount::Const(carddsl::amount::ConstAmount { value })
}

/// Tap or untap every permanent a reference names.
fn tap_targets(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    scope: Scope,
    env: &Env,
    reference: &Ref,
    tapped: bool,
) -> Result<(), EngineError> {
    for id in objects_of(state, scope, env, reference)? {
        if state.object(id).zone == Zone::Battlefield {
            events::set_tapped(cards, state, events, id, tapped);
        }
    }
    Ok(())
}

/// Put a token onto the battlefield under a player's control (CR 111).
fn create_token(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    controller: PlayerId,
    key: &str,
) -> Result<(), EngineError> {
    if !cards.contains_key(key) {
        return Err(EngineError::UnknownCard { key: key.to_owned() });
    }
    let id = state.add_object(key.to_owned(), controller, Zone::Battlefield, true);
    let object = state.object(id).reference();
    events::emit(cards, state, events, GameEvent::TokenCreated { object, controller });
    Ok(())
}

/// Draw one card, or notice that there was none to draw.
///
/// Every draw in the game comes through here — the draw step, an opening hand, a
/// card that says "draw a card" — so that the replacement effects that care
/// ("if you would draw a card, instead…") have one place to hook in M2.
///
/// Drawing from an empty library does **not** end the game here. CR 704.5b says
/// the player loses the next time state-based actions are checked, so this only
/// raises the flag; [`crate::sba`] is what reads it.
pub(crate) fn draw_card(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
) {
    let Some(&card) = state.player(player).library.first() else {
        state.player_mut(player).drew_from_empty_library = true;
        events::emit(cards, state, events, GameEvent::DrewFromEmptyLibrary { player });
        return;
    };
    let object = events::move_zone(cards, state, events, card, Zone::Hand);
    events::emit(cards, state, events, GameEvent::CardDrawn { player, object });
}

/// Which players a `Ref` names, from the point of view of the scope.
///
/// # Errors
///
/// [`EngineError::NotImplemented`] for a reference v0 cannot resolve.
pub fn players_of(
    state: &GameState,
    scope: Scope,
    env: &Env,
    reference: &Ref,
) -> Result<Vec<PlayerId>, EngineError> {
    match reference {
        Ref::Controller => Ok(vec![scope.controller]),
        // Two-player Magic: "each opponent" and "the opponent" are one player.
        Ref::Opponent | Ref::EachOpponent => Ok(vec![state.opponent_of(scope.controller)]),
        Ref::EachPlayer => Ok(state.turn_order()),
        Ref::Target(it) => Ok(match env.get(&target_key(it.index)) {
            Some(EnvValue::Player { player }) => vec![*player],
            _ => Vec::new(),
        }),
        Ref::TargetController(it) => Ok(match env.get(&target_key(it.index)) {
            Some(EnvValue::Player { player }) => vec![*player],
            Some(EnvValue::Object { object }) => {
                state.resolve(*object).map(|it| it.controller).into_iter().collect()
            }
            _ => Vec::new(),
        }),
        other => Err(EngineError::NotImplemented { what: format!("player reference {other:?}") }),
    }
}

/// Which objects a `Ref` names, skipping any that have since changed zones.
///
/// # Errors
///
/// [`EngineError::NotImplemented`] for a reference v0 cannot resolve.
pub fn objects_of(
    state: &GameState,
    scope: Scope,
    env: &Env,
    reference: &Ref,
) -> Result<Vec<ObjectId>, EngineError> {
    let refs: Vec<ObjectRef> = match reference {
        Ref::This => scope.source.into_iter().map(|id| state.object(id).reference()).collect(),
        Ref::Enchanted | Ref::Equipped => {
            scope.source.and_then(|id| state.object(id).attached_to).into_iter().collect()
        }
        Ref::Target(it) => objects_in_env(env, &target_key(it.index)),
        Ref::Var(it) => objects_in_env(env, &it.name),
        // A player reference names no object; a caller that accepts either asks
        // through [`hits_of`].
        Ref::Controller
        | Ref::Opponent
        | Ref::EachPlayer
        | Ref::EachOpponent
        | Ref::TargetController(_) => Vec::new(),
        other @ Ref::Triggered(_) => {
            return Err(EngineError::NotImplemented {
                what: format!("object reference {other:?}"),
            });
        }
    };
    // CR 400.7: a reference to an object that has changed zones resolves to
    // nothing, which is how a spell finds out its target is gone.
    Ok(refs.into_iter().filter_map(|it| state.resolve(it)).map(|it| it.id).collect())
}

/// The objects bound in an environment under one key.
fn objects_in_env(env: &Env, key: &str) -> Vec<ObjectRef> {
    match env.get(key) {
        Some(EnvValue::Object { object }) => vec![*object],
        Some(EnvValue::Objects { objects }) => objects.clone(),
        _ => Vec::new(),
    }
}

/// Something an effect can point at: "any target" is either of these.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hit {
    /// A permanent, or anything else that is an object.
    Object(ObjectId),
    /// A player.
    Player(PlayerId),
}

/// What a reference names, whether that is objects or players.
///
/// `dealDamage` is the reason this exists: "any target" is one `Ref` that may
/// have been answered with either, and an effect should not have to guess which
/// resolver to call.
///
/// # Errors
///
/// [`EngineError::NotImplemented`] for a reference v0 cannot resolve.
pub fn hits_of(
    state: &GameState,
    scope: Scope,
    env: &Env,
    reference: &Ref,
) -> Result<Vec<Hit>, EngineError> {
    match reference {
        Ref::Controller
        | Ref::Opponent
        | Ref::EachPlayer
        | Ref::EachOpponent
        | Ref::TargetController(_) => {
            Ok(players_of(state, scope, env, reference)?.into_iter().map(Hit::Player).collect())
        }
        Ref::Target(it)
            if matches!(env.get(&target_key(it.index)), Some(EnvValue::Player { .. })) =>
        {
            Ok(players_of(state, scope, env, reference)?.into_iter().map(Hit::Player).collect())
        }
        other => Ok(objects_of(state, scope, env, other)?.into_iter().map(Hit::Object).collect()),
    }
}

/// What a DSL `Amount` works out to, as a count: never negative.
///
/// "Deal -1 damage" and "draw -1 cards" are not things, so every verb that takes
/// a number of times to do something clamps the same way, in one place.
///
/// # Errors
///
/// As [`eval_amount`].
pub fn eval_count(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    env: &Env,
    amount: &Amount,
) -> Result<u32, EngineError> {
    let value = eval_amount(cards, state, scope, env, amount)?;
    Ok(u32::try_from(value.max(0)).unwrap_or(0))
}

/// What a DSL `Amount` works out to.
///
/// # Errors
///
/// [`EngineError::NotImplemented`] for an amount v0 cannot evaluate, and
/// [`EngineError::UnknownCard`] for a card missing from the index.
pub fn eval_amount(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    env: &Env,
    amount: &Amount,
) -> Result<i32, EngineError> {
    let binary = |it: &carddsl::amount::BinaryAmount| -> Result<(i32, i32), EngineError> {
        Ok((
            eval_amount(cards, state, scope, env, &it.left)?,
            eval_amount(cards, state, scope, env, &it.right)?,
        ))
    };
    match amount {
        Amount::Const(it) => Ok(it.value),
        Amount::X => Ok(match env.get(X_KEY) {
            Some(EnvValue::Number { value }) => *value,
            _ => 0,
        }),
        Amount::Var(it) => Ok(match env.get(&it.name) {
            Some(EnvValue::Number { value }) => *value,
            _ => 0,
        }),
        Amount::Count(it) => {
            let found = layers::matching(cards, state, scope, &it.of)?;
            Ok(i32::try_from(found.len()).unwrap_or(i32::MAX))
        }
        Amount::CountersOn(it) => Ok(objects_of(state, scope, env, &it.object)?
            .first()
            .map_or(0, |id| state.object(*id).counters(it.counter))),
        Amount::PowerOf(it) => match objects_of(state, scope, env, &it.object)?.first() {
            Some(id) => Ok(layers::characteristics(cards, state, *id)?.power),
            None => Ok(0),
        },
        Amount::Life(it) => Ok(players_of(state, scope, env, &it.player)?
            .first()
            .map_or(0, |player| state.player(*player).life)),
        Amount::HandSize(it) => {
            Ok(players_of(state, scope, env, &it.player)?.first().map_or(0, |player| {
                i32::try_from(state.player(*player).hand.len()).unwrap_or(i32::MAX)
            }))
        }
        Amount::Add(it) => binary(it).map(|(left, right)| left + right),
        Amount::Sub(it) => binary(it).map(|(left, right)| left - right),
        Amount::Mul(it) => binary(it).map(|(left, right)| left * right),
        Amount::Max(it) => binary(it).map(|(left, right)| left.max(right)),
        Amount::Min(it) => binary(it).map(|(left, right)| left.min(right)),
        Amount::Half(it) => {
            let value = eval_amount(cards, state, scope, env, &it.of)?;
            Ok(match it.round {
                Rounding::Up => value.div_euclid(2) + value.rem_euclid(2),
                Rounding::Down => value.div_euclid(2),
            })
        }
        other @ Amount::Triggered(_) => {
            Err(EngineError::NotImplemented { what: format!("amount {other:?}") })
        }
    }
}

/// The key the value chosen for `{X}` is bound under.
pub const X_KEY: &str = "x";

/// Whether a DSL `Condition` holds right now.
///
/// # Errors
///
/// [`EngineError::NotImplemented`] for a condition v0 cannot evaluate.
pub fn eval_condition(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    env: &Env,
    condition: &Condition,
) -> Result<bool, EngineError> {
    match condition {
        Condition::Compare(it) => {
            let left = eval_amount(cards, state, scope, env, &it.left)?;
            let right = eval_amount(cards, state, scope, env, &it.right)?;
            Ok(layers::compare(it.op, left, right))
        }
        Condition::Exists(it) => {
            Ok(!layers::matching(cards, state, scope, &it.selector)?.is_empty())
        }
        Condition::IsYourTurn => Ok(state.turn.active == scope.controller),
        // Kicker is an optional additional cost, and nothing pays one in v0, so
        // a spell was never kicked rather than "we do not know".
        Condition::WasKicked => Ok(false),
        Condition::Not(it) => Ok(!eval_condition(cards, state, scope, env, &it.condition)?),
        Condition::And(it) => {
            for inner in &it.conditions {
                if !eval_condition(cards, state, scope, env, inner)? {
                    return Ok(false);
                }
            }
            Ok(true)
        }
        Condition::Or(it) => {
            for inner in &it.conditions {
                if eval_condition(cards, state, scope, env, inner)? {
                    return Ok(true);
                }
            }
            Ok(false)
        }
        // The v1 questions, declared in MTG-20 and answered in MTG-21. A
        // condition the engine cannot evaluate is never guessed at: guessing
        // `false` would silently take the wrong branch of an `if`. Named one by
        // one for the same reason the effects above are.
        Condition::Matches(_)
        | Condition::Phase(_)
        | Condition::SelfIsAttacking
        | Condition::SelfIsBlocking
        | Condition::ThisTurn(_) => {
            Err(EngineError::NotImplemented { what: format!("condition {}", condition.kind()) })
        }
    }
}

/// Whether a card is a permanent: it stays on the battlefield when it resolves.
#[must_use]
pub fn is_permanent(card: &carddsl::card::CardDef) -> bool {
    card.printed.types.iter().any(|it| {
        matches!(
            it,
            CardType::Artifact
                | CardType::Battle
                | CardType::Creature
                | CardType::Enchantment
                | CardType::Land
                | CardType::Planeswalker
        )
    })
}

#[cfg(test)]
mod tests {
    use carddsl::amount::{Amount, ConstAmount};
    use carddsl::effect::{Effect, PlayerAmount};
    use carddsl::selector::Ref;

    use super::{EnvValue, Frame};
    use crate::decision::Decision;
    use crate::state::PlayerId;

    fn draw_one() -> Effect {
        Effect::Draw(PlayerAmount {
            player: Ref::Controller,
            amount: Amount::Const(ConstAmount { value: 1 }),
        })
    }

    #[test]
    fn a_frame_points_at_the_effect_it_is_about_to_run() {
        let mut frame = Frame::new(vec![draw_one(), draw_one()], PlayerId(0));
        assert_eq!(frame.current(), Some(&draw_one()));
        frame.pc = 2;
        assert_eq!(frame.current(), None);
    }

    #[test]
    fn an_answer_lands_in_the_frame_under_its_resume_key() {
        let mut frame = Frame::new(vec![draw_one()], PlayerId(0));
        frame
            .env
            .insert("choice".to_owned(), EnvValue::Answer { decision: Decision::priority("pass") });
        assert_eq!(
            frame.env.get("choice"),
            Some(&EnvValue::Answer { decision: Decision::priority("pass") })
        );
    }

    #[test]
    fn a_frame_survives_a_round_trip() {
        let frame = Frame::new(vec![draw_one()], PlayerId(1));
        let json = serde_json::to_string(&frame).expect("a frame serialises");
        assert_eq!(serde_json::from_str::<Frame>(&json).expect("and back"), frame);
    }
}
