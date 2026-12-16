//! [`PolicyPilot`]: the trained network, flying a seat.
//!
//! Five kinds of question go to the network — priority, mulligan, each
//! attacker, each attacker's blocks, targets — and everything else (paying
//! mana, dividing damage, `{X}`, ordering triggers …) is answered the way
//! [`GreedyPilot`] answers it, because those are arithmetic or a pick the
//! teacher makes without looking, and there is nothing in them to learn yet.
//!
//! | Request | How the network answers it |
//! | --- | --- |
//! | priority | the best-scoring option, `pass` among them |
//! | mulligan | `keep` or `mulligan`, whichever scores higher |
//! | declare attackers | one question per creature: hold or attack (a creature that must attack does) |
//! | declare blockers | one question per attacker, in order: no block, or the best free blocker — topped up from the next best for menace |
//! | choose targets | the best-scoring targets, as many as the slot asks for (at least one) |
//!
//! # A budget on activations
//!
//! The teacher never activates an ability, so a network trained on it rarely
//! wants to; but a pilot that always acts would take a free ability for ever,
//! and a hung thousand-game run is the one failure a policy may not have. So
//! after [`ACTIVATIONS_PER_STEP`] activations in one step the pilot stops
//! offering itself the option — the same reasoning as greedy's rule, held as a
//! budget rather than a ban so self-play (MTG-49) can still learn to activate.

use std::sync::Arc;

use engine::decision::{
    ActionKind, ActionOption, CARD, Decision, DecisionRequest, DeclareAttackersRequest,
    DeclareBlockersRequest, PASS, object_in_id, player_in_id,
};
use engine::rng::RngState;
use engine::state::{CardIndex, ObjectId, Step};
use engine::view::PlayerView;

use crate::greedy::GreedyPilot;
use crate::pilot::Pilot;
use crate::policy::features::{
    Board, CardTable, QuestionKind, asks_attack, attack_rows, block_rows, facing_lethal,
    free_blockers, mulligan_rows, priority_rows, target_rows,
};
use crate::policy::net::{Network, WeightsError};

/// How many abilities the pilot activates in one step before it stops looking.
pub const ACTIVATIONS_PER_STEP: u32 = 3;

/// A trained network and the card facts its features read: everything a
/// [`PolicyPilot`] needs, loaded once and shared by every seat of a run.
#[derive(Debug, Clone)]
pub struct Policy {
    network: Network,
    table: CardTable,
}

impl Policy {
    /// Load a weights file for a run over these cards.
    ///
    /// # Errors
    ///
    /// [`WeightsError`] when the file is not weights this build can run.
    pub fn from_json(source: &str, cards: &CardIndex) -> Result<Self, WeightsError> {
        Ok(Self { network: Network::from_json(source)?, table: CardTable::new(cards) })
    }

    /// A policy from a network already in hand; the tests build theirs.
    #[must_use]
    pub fn new(network: Network, cards: &CardIndex) -> Self {
        Self { network, table: CardTable::new(cards) }
    }
}

/// Answers with the network; see the module docs for which questions.
#[derive(Debug, Clone)]
pub struct PolicyPilot {
    policy: Arc<Policy>,
    /// Zero for argmax; above zero, a softmax draw at this temperature.
    temperature: f32,
    /// How many abilities it has activated in the step it last acted in.
    activations: Activations,
}

/// The activation budget's bookkeeping: which step, and how many so far.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Activations {
    step: (u32, Step),
    count: u32,
}

impl PolicyPilot {
    /// A pilot over a shared policy.
    #[must_use]
    pub fn new(policy: Arc<Policy>, temperature: f32) -> Self {
        let activations = Activations { step: (0, Step::Untap), count: 0 };
        Self { policy, temperature, activations }
    }

    /// The index of the option to take: the best score, or a draw from them.
    ///
    /// The draw comes from the run's own pilot generator, so a sampled run is
    /// still reproducible from its seed.
    fn pick(&self, scores: &[f32], rng: &mut RngState) -> usize {
        if self.temperature <= 0.0 {
            return argmax(scores);
        }
        let best = scores.iter().copied().fold(f32::NEG_INFINITY, f32::max);
        let weights: Vec<f64> =
            scores.iter().map(|it| f64::from((it - best) / self.temperature).exp()).collect();
        let total: f64 = weights.iter().sum();
        let mut left = f64::from(rng.next_u32()) / f64::from(u32::MAX) * total;
        for (index, weight) in weights.iter().enumerate() {
            if left < *weight {
                return index;
            }
            left -= weight;
        }
        argmax(scores)
    }

    /// Ask one question and take the answer.
    fn ask(
        &self,
        board: &Board<'_>,
        kind: QuestionKind,
        options: &[Vec<f32>],
        rng: &mut RngState,
    ) -> usize {
        let scores = self.policy.network.scores(&board.state_for(kind), options);
        self.pick(&scores, rng)
    }

    fn priority(
        &mut self,
        request: &engine::decision::PriorityRequest,
        view: &PlayerView,
        rng: &mut RngState,
    ) -> Decision {
        let step = (view.turn.number, view.turn.step);
        if self.activations.step != step {
            self.activations = Activations { step, count: 0 };
        }
        let spent = self.activations.count >= ACTIVATIONS_PER_STEP;
        let options: Vec<&ActionOption> = request
            .options
            .iter()
            .filter(|it| !(spent && it.kind == ActionKind::Activate))
            .collect();
        // Most priority requests in a game are `pass` and nothing else.
        if options.len() <= 1 {
            return Decision::priority(options.first().map_or(PASS, |it| &it.id));
        }
        let board = Board::new(&self.policy.table, view);
        let rows = priority_rows(&board, &options);
        let chosen = options[self.ask(&board, QuestionKind::Priority, &rows, rng)];
        if chosen.kind == ActionKind::Activate {
            self.activations.count += 1;
        }
        Decision::priority(&chosen.id)
    }

    fn declare_attackers(
        &self,
        request: &DeclareAttackersRequest,
        view: &PlayerView,
        rng: &mut RngState,
    ) -> Decision {
        let board = Board::new(&self.policy.table, view);
        // One context for every candidate: the state is the same for all.
        let context = self.policy.network.context(&board.state_for(QuestionKind::Attack));
        let mut attacks = Vec::new();
        for candidate in &request.candidates {
            let (Some(attacker), Some(defender)) = (
                object_in_id(&candidate.attacker.id, CARD),
                candidate.defenders.first().and_then(|it| player_in_id(&it.id)),
            ) else {
                continue;
            };
            let attacks_it = !asks_attack(candidate) || {
                let rows = attack_rows(&board, &candidate.attacker.id);
                self.pick(&self.policy.network.score(&context, &rows), rng) == 1
            };
            if attacks_it {
                attacks.push((attacker, defender));
            }
        }
        Decision::declare_attackers(&attacks)
    }

    fn declare_blockers(
        &self,
        request: &DeclareBlockersRequest,
        view: &PlayerView,
        rng: &mut RngState,
    ) -> Decision {
        let board = Board::new(&self.policy.table, view);
        let attackers: Vec<&str> =
            request.attackers.iter().map(|it| it.attacker.id.as_str()).collect();
        let lethal = facing_lethal(&board, &attackers);
        let context = self.policy.network.context(&board.state_for(QuestionKind::Block));

        let mut taken: Vec<&str> = Vec::new();
        let mut blocks: Vec<(ObjectId, ObjectId)> = Vec::new();
        for option in &request.attackers {
            let Some(attacker) = object_in_id(&option.attacker.id, CARD) else { continue };
            let Some(free) = free_blockers(option, &taken) else { continue };
            let rows = block_rows(&board, &option.attacker.id, &free, lethal);
            let scores = self.policy.network.score(&context, &rows);
            let chosen = self.pick(&scores, rng);
            if chosen == 0 {
                continue;
            }
            // Row `i` is blocker `i - 1`. Menace wants `min_blockers` of them:
            // the one chosen, then the best of the rest by the same scores.
            let needed = option.min_blockers.max(1) as usize;
            for row in ranked_from(chosen, &scores[1..], 1, needed) {
                let Some(blocker) = object_in_id(free[row], CARD) else { continue };
                taken.push(free[row]);
                blocks.push((blocker, attacker));
            }
        }
        Decision::declare_blockers(&blocks)
    }

    fn choose_targets(
        &self,
        request: &engine::decision::ChooseTargetsRequest,
        view: &PlayerView,
        rng: &mut RngState,
    ) -> Decision {
        let board = Board::new(&self.policy.table, view);
        let rows = target_rows(&board, request);
        let scores = self.policy.network.scores(&board.state_for(QuestionKind::Target), &rows);
        let first = self.pick(&scores, rng);
        let wanted = request.min.max(1).min(request.max) as usize;
        let ids: Vec<String> = ranked_from(first, &scores, 0, wanted)
            .into_iter()
            .filter_map(|index| request.legal.get(index).map(|it| it.id.clone()))
            .collect();
        Decision::choose_targets(&ids)
    }
}

impl Pilot for PolicyPilot {
    fn decide(
        &mut self,
        request: &DecisionRequest,
        view: &PlayerView,
        rng: &mut RngState,
    ) -> Decision {
        match request {
            DecisionRequest::Priority(it) => self.priority(it, view, rng),
            DecisionRequest::Mulligan(it) if it.options.len() > 1 => {
                let board = Board::new(&self.policy.table, view);
                let rows = mulligan_rows(&it.options);
                let index = self.ask(&board, QuestionKind::Mulligan, &rows, rng);
                Decision::mulligan(&it.options[index].id)
            }
            DecisionRequest::DeclareAttackers(it) => self.declare_attackers(it, view, rng),
            DecisionRequest::DeclareBlockers(it) => self.declare_blockers(it, view, rng),
            DecisionRequest::ChooseTargets(it) if !it.legal.is_empty() => {
                self.choose_targets(it, view, rng)
            }
            _ => GreedyPilot.decide(request, view, rng),
        }
    }

    fn name(&self) -> &'static str {
        "policy"
    }
}

/// `count` indices into `scores`: `first` (an index offset by `skip` rows),
/// then the rest from the best score down.
///
/// How a question that picks one row becomes an answer that needs several —
/// a menace block, a spell with two targets — without a second network.
fn ranked_from(first: usize, scores: &[f32], skip: usize, count: usize) -> Vec<usize> {
    let first = first - skip;
    let mut rest: Vec<usize> = (0..scores.len()).filter(|it| *it != first).collect();
    rest.sort_by(|left, right| scores[*right].total_cmp(&scores[*left]));
    std::iter::once(first).chain(rest).take(count).collect()
}

/// The index of the highest score; the first one on a tie, so it is stable.
fn argmax(scores: &[f32]) -> usize {
    let mut best = 0;
    for (index, score) in scores.iter().enumerate() {
        if *score > scores[best] {
            best = index;
        }
    }
    best
}
