//! The machine that runs a resolution, and the paperwork it pauses with.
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
//! What each verb *does* is [`crate::interpreter`]'s business; this module owns
//! only the shape of a paused program. The split is the same one the rest of the
//! engine makes: a small machine that says what it is, next to the rules it runs.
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
//! # How an effect asks a question
//!
//! [`ask_key`] is the whole protocol. An effect that needs an answer builds the
//! key out of its own position in the program, looks for it in `env`, and either
//! finds the answer already there (and carries on) or parks with that key. The
//! key has to be *derived* rather than invented, because the frame is serialised
//! between the question and the answer, and a counter kept on the side would be
//! one more thing that has to survive the round trip.
//!
//! Playing a land is deliberately *not* a frame. It is a special action
//! (CR 116.2a), not a resolution: no stack, no program, nothing to pause. It
//! lives in [`mod@crate::advance`] with the rest of the turn structure.

use std::collections::BTreeMap;

use carddsl::effect::Effect;
use serde::{Deserialize, Serialize};

use crate::decision::Decision;
use crate::error::EngineError;
use crate::events::GameEvent;
use crate::state::{CardIndex, GameState, ObjectId, ObjectRef, PlayerId};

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

/// The key a trigger's captured value is bound under, e.g. `"triggered:object"`.
///
/// Prefixed so that a card whose `let` is called `object` cannot shadow what the
/// trigger remembered — a bug that would show up on exactly the one card that
/// did it, and nowhere a test would look.
#[must_use]
pub fn triggered_key(var: &str) -> String {
    format!("triggered:{var}")
}

/// The key an effect at this point in a program parks its answer under.
///
/// `suffix` separates the answers of one effect that asks several players the
/// same question; it is empty for the usual case of one question, one answer.
#[must_use]
pub fn ask_key(pc: usize, suffix: &str) -> String {
    if suffix.is_empty() { format!("ask:{pc}") } else { format!("ask:{pc}:{suffix}") }
}

/// The key the value chosen for `{X}` is bound under.
pub const X_KEY: &str = "x";

/// The key that records that an optional additional cost was paid (CR 601.2b).
pub const KICKED_KEY: &str = "kicked";

/// The key a spell cast with flashback carries on the stack, which sends it to
/// exile instead of anywhere else it would go (CR 702.34a).
pub const FLASHBACK_KEY: &str = "flashback";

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

/// Who an ability is acting for, what it is printed on, and how much of the
/// rules it may consult.
///
/// Passed to everything that has to read a [`carddsl::selector::Ref`] or a
/// selector: "you" is [`Scope::controller`] and "this" is [`Scope::source`]. It
/// is `Copy` and three small fields, so it travels by value and nothing has to
/// borrow the frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Scope {
    /// The object the ability is printed on, when there is one.
    pub source: Option<ObjectId>,
    /// The player the ability acts for.
    pub controller: PlayerId,
    /// Whether a selector read under this scope must stop at the printed card.
    ///
    /// `true` only while [`crate::layers`] is computing characteristics, where
    /// asking for them again would be an infinite loop — CR 613.8's dependency
    /// case, which this engine does not implement. Everywhere else it is
    /// `false`, and a selector sees the game as it really is.
    pub printed: bool,
    /// The source, when it has left the battlefield since: "its power" is
    /// then read from its last known information (CR 608.2h), though "this"
    /// names nothing any more.
    pub gone: Option<ObjectId>,
}

impl Scope {
    /// A scope that may consult the layers, which is nearly all of them.
    #[must_use]
    pub const fn new(source: Option<ObjectId>, controller: PlayerId) -> Self {
        Self { source, controller, printed: false, gone: None }
    }

    /// The same scope, restricted to what is printed on a card.
    #[must_use]
    pub const fn as_printed(self) -> Self {
        Self { printed: true, ..self }
    }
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
        // The source may have left the zone it was in — a spell resolving is
        // the usual case — and then "this" simply names nothing; a permanent
        // that left the battlefield still has a last known power.
        let source = self.source.and_then(|it| state.resolve(it)).map(|it| it.id);
        let gone = self
            .source
            .filter(|_| source.is_none())
            .and_then(|it| state.objects.get(it.id.index()))
            .filter(|it| it.last_known.is_some())
            .map(|it| it.id);
        Scope { gone, ..Scope::new(source, self.controller) }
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
/// [`EngineError::NotImplemented`] for a DSL verb the engine does not run, and
/// [`EngineError::UnknownCard`] if a card in play is missing from `cards`.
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
        let pc = frame.pc;
        match crate::interpreter::run_effect(cards, state, events, scope, &env, pc, &effect)? {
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
/// its own.
pub(crate) fn resume(state: &mut GameState, decision: Decision) {
    let Some(pending) = state.pending.take() else { return };
    let (Some(key), Some(frame)) = (pending.resume_key, state.frames.last_mut()) else { return };
    frame.env.insert(key, EnvValue::Answer { decision });
}

#[cfg(test)]
mod tests {
    use carddsl::amount::{Amount, ConstAmount};
    use carddsl::effect::{Effect, PlayerAmount};
    use carddsl::selector::Ref;

    use super::{EnvValue, Frame, ask_key, triggered_key};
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

    #[test]
    fn a_key_says_which_effect_and_which_player_it_belongs_to() {
        assert_eq!(ask_key(3, ""), "ask:3");
        assert_eq!(ask_key(3, "p1"), "ask:3:p1");
        assert_eq!(triggered_key("object"), "triggered:object", "and cannot collide with a `let`");
    }
}
