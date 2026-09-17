//! Running a [`carddsl::Scenario`], and the one pilot the tests share.
//!
//! This is test machinery that ships in the library rather than in `tests/`,
//! because three different callers need it: the engine's own rules corpus, the
//! bridge's `run_scenario` method, and `mtg-engine test-cards`. A `#[cfg(test)]`
//! module would be visible to exactly one of them.
//!
//! # The two halves
//!
//! [`auto_answer`] is the boring half: the answer to a question that has only
//! one sensible answer — pass priority, keep this hand, attack with nothing.
//! [`scenario`] is the interesting half: it drives a game from a board and a
//! list of moves, and hands every *other* question to [`auto_answer`].
//!
//! The split is what makes "fails on an unexpected decision" mean something.
//! `auto_answer` returns `None` for every question that is a real choice —
//! targets, modes, a `may`, dividing combat damage — so a scenario that walks
//! into one is told which question it did not answer, rather than having an
//! answer invented for it and passing for the wrong reason.

pub mod scenario;

use crate::decision::{ChoosePurpose, Decision, DecisionRequest, KEEP, PASS};

pub use crate::testing::scenario::{Failure, ScenarioResult, run_scenario};

/// The one answer a question has, or `None` when answering it is a choice.
///
/// "Only one answer" is not "the first legal answer": it is a question where
/// every answer a test could have meant is the same. Passing priority does not
/// change the game, attacking with nothing is the board a test that did not
/// mention combat expects, and the cleanup discard is the game tidying up after
/// a test that never cared how big the hand was.
///
/// Everything else — what to target, which mode, whether to take a `may`, how to
/// divide damage — changes what the test is testing, so it comes back `None` and
/// the caller says so out loud.
#[must_use]
pub fn auto_answer(request: &DecisionRequest) -> Option<Decision> {
    match request {
        DecisionRequest::Priority(_) => Some(Decision::priority(PASS)),
        DecisionRequest::Mulligan(_) => Some(Decision::mulligan(KEEP)),
        DecisionRequest::BottomCards(it) => Some(Decision::bottom_cards(&first(
            it.choices.iter().map(|choice| choice.id.clone()),
            it.count as usize,
        ))),
        DecisionRequest::DeclareAttackers(_) => Some(Decision::declare_attackers(&[])),
        DecisionRequest::DeclareBlockers(_) => Some(Decision::declare_blockers(&[])),
        // Discarding down to the maximum hand size (CR 514.1) is the turn
        // ending, not a decision a test is about. Every other purpose — a
        // sacrifice, a search — is the card doing something, and is a choice.
        DecisionRequest::ChooseCards(it) if it.purpose == ChoosePurpose::Discard => {
            Some(Decision::choose_cards(&first(
                it.choices.iter().map(|choice| choice.id.clone()),
                it.min as usize,
            )))
        }
        // Which mana abilities pay a cost is arithmetic, not a preference:
        // tapping one ability on every source offered pays whatever the
        // auto-tapper could have paid, and floating mana empties at the end of
        // the step (CR 500.4).
        DecisionRequest::PayMana(it) => {
            Some(Decision::pay_mana(&crate::cast::one_ability_per_source(it)))
        }
        // A target slot with exactly one legal choice is not a choice: every
        // answer a test could have meant is that one. A trigger that targets
        // "an opponent" in a two-player game is the case this is for, and a
        // scenario should not have to script the answer to a question with one.
        DecisionRequest::ChooseTargets(it) if it.legal.len() == 1 && it.min == 1 && it.max == 1 => {
            Some(Decision::choose_targets(&[it.legal[0].id.clone()]))
        }
        // Several triggers in an order nobody can distinguish: the engine only
        // asks when they are distinct, and a test that cares says so with a
        // `decide` step.
        DecisionRequest::OrderTriggers(it) => {
            Some(Decision::OrderTriggers(crate::decision::IdsDecision {
                ids: it.triggers.iter().map(|choice| choice.id.clone()).collect(),
            }))
        }
        DecisionRequest::ChooseCards(_)
        | DecisionRequest::AssignCombatDamage(_)
        | DecisionRequest::ChooseTargets(_)
        | DecisionRequest::ChooseMode(_)
        | DecisionRequest::ChooseX(_)
        | DecisionRequest::PayAdditional(_)
        | DecisionRequest::ArrangeCards(_)
        | DecisionRequest::YesNo(_) => None,
    }
}

/// The first `count` of something, as a list of ids.
fn first(ids: impl Iterator<Item = String>, count: usize) -> Vec<String> {
    ids.take(count).collect()
}
