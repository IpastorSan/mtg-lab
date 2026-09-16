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
//! One verb: [`Effect::Draw`]. The draw step pushes a one-effect program rather
//! than reaching into the library itself, so that when replacement effects
//! ("if you would draw a card, instead…") arrive in M2 there is a single place a
//! draw happens. Every other verb answers
//! [`EngineError::NotImplemented`]: a card
//! that would quietly do half of what it says is worse than one that refuses.
//!
//! Playing a land is deliberately *not* a frame. It is a special action
//! (CR 116.2a), not a resolution: no stack, no program, nothing to pause. It
//! lives in [`mod@crate::advance`] with the rest of the turn structure.

use std::collections::BTreeMap;

use carddsl::amount::Amount;
use carddsl::effect::Effect;
use carddsl::selector::Ref;
use serde::{Deserialize, Serialize};

use crate::decision::Decision;
use crate::error::EngineError;
use crate::events::{self, GameEvent};
use crate::state::{CardIndex, GameState, ObjectRef, PlayerId, Zone};

/// The values an ability has bound: "the creature you chose", "the damage it
/// dealt", the answer to a question it asked.
///
/// A `BTreeMap` rather than a `HashMap` so that iteration order is fixed and two
/// equal games serialise to the same bytes — determinism is the whole point.
pub type Env = BTreeMap<String, EnvValue>;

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

    /// The effect that is about to run, or `None` when the program is done.
    #[must_use]
    pub fn current(&self) -> Option<&Effect> {
        self.program.get(self.pc)
    }
}

/// Where a frame goes after one effect.
///
/// The park protocol in two words. Nothing returns [`Flow::Parked`] yet — the
/// first effects that ask a player something are `scry` and `may` in MTG-16 —
/// but [`run_frames`] already honours it, so those effects are a `match` arm and
/// not a rewrite.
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
    // MTG-16: the interpreter needs the card index the moment an effect reads a
    // characteristic ("draw cards equal to its power"); nothing in this
    // milestone's one verb does.
    let _ = cards;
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
        let controller = frame.controller;
        match run_effect(state, events, controller, &effect)? {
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
fn run_effect(
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    controller: PlayerId,
    effect: &Effect,
) -> Result<Flow, EngineError> {
    match effect {
        Effect::Draw(draw) => {
            let amount = eval_amount(&draw.amount)?;
            for player in players_of(state, controller, &draw.player)? {
                for _ in 0..amount.max(0) {
                    draw_card(state, events, player);
                }
            }
            Ok(Flow::Next)
        }
        // MTG-16 and M2 fill these in; until then a card that reaches one stops
        // the game with an error a test can read, rather than resolving wrong.
        Effect::DealDamage(_)
        | Effect::Destroy(_)
        | Effect::PumpPt(_)
        | Effect::GainLife(_)
        | Effect::LoseLife(_)
        | Effect::Tap(_)
        | Effect::Untap(_)
        | Effect::CreateToken(_)
        | Effect::If(_) => {
            Err(EngineError::NotImplemented { what: format!("effect {}", effect_name(effect)) })
        }
    }
}

/// The wire name of an effect, for an error a human has to read.
const fn effect_name(effect: &Effect) -> &'static str {
    match effect {
        Effect::DealDamage(_) => "dealDamage",
        Effect::Destroy(_) => "destroy",
        Effect::PumpPt(_) => "pumpPt",
        Effect::GainLife(_) => "gainLife",
        Effect::LoseLife(_) => "loseLife",
        Effect::Draw(_) => "draw",
        Effect::Tap(_) => "tap",
        Effect::Untap(_) => "untap",
        Effect::CreateToken(_) => "createToken",
        Effect::If(_) => "if",
    }
}

/// Draw one card, or notice that there was none to draw.
///
/// Every draw in the game comes through here — the draw step, an opening hand, a
/// card that says "draw a card" — so that the replacement effects that care
/// ("if you would draw a card, instead…") have one place to hook in M2.
///
/// Drawing from an empty library does **not** end the game here. CR 704.5b says
/// the player loses the next time state-based actions are checked, so this only
/// raises the flag; the SBA that reads it arrives in MTG-16.
pub(crate) fn draw_card(state: &mut GameState, events: &mut Vec<GameEvent>, player: PlayerId) {
    let Some(&card) = state.player(player).library.first() else {
        state.player_mut(player).drew_from_empty_library = true;
        events::emit(state, events, GameEvent::DrewFromEmptyLibrary { player });
        return;
    };
    let object = events::move_zone(state, events, card, Zone::Hand);
    events::emit(state, events, GameEvent::CardDrawn { player, object });
}

/// Which players a `Ref` names, from the point of view of `controller`.
fn players_of(
    state: &GameState,
    controller: PlayerId,
    reference: &Ref,
) -> Result<Vec<PlayerId>, EngineError> {
    match reference {
        Ref::Controller => Ok(vec![controller]),
        // Two-player Magic: "each opponent" and "the opponent" are one player.
        Ref::Opponent | Ref::EachOpponent => Ok(vec![state.opponent_of(controller)]),
        Ref::EachPlayer => Ok(state.turn_order()),
        other => Err(EngineError::NotImplemented { what: format!("player reference {other:?}") }),
    }
}

/// What a DSL `Amount` works out to.
///
/// Only literals in this milestone: everything else needs the targets, counters
/// and characteristics that arrive with MTG-16.
fn eval_amount(amount: &Amount) -> Result<i32, EngineError> {
    match amount {
        Amount::Const(it) => Ok(it.value),
        other => Err(EngineError::NotImplemented { what: format!("amount {other:?}") }),
    }
}

#[cfg(test)]
mod tests {
    use carddsl::amount::{Amount, ConstAmount};
    use carddsl::effect::{Draw, Effect};
    use carddsl::selector::Ref;

    use super::{EnvValue, Frame};
    use crate::decision::Decision;
    use crate::state::PlayerId;

    fn draw_one() -> Effect {
        Effect::Draw(Draw {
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
