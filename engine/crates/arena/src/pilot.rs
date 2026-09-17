//! Somebody to answer the engine's questions, without an LLM in the loop.
//!
//! The engine never calls a player: it hands out a [`DecisionRequest`] and is
//! handed a [`Decision`] back (see `engine::decision`). A [`Pilot`] is the
//! Rust-side shape of that exchange, and the only shape the native runner knows.
//! LLM pilots live in TypeScript behind the bridge, because anything that waits
//! on a network call does not belong in a loop measured in microseconds.
//!
//! # Why [`RandomPilot`] cannot answer illegally
//!
//! Every request carries its own legal answers — the option ids of a priority
//! request, the candidates of a declare-attackers request, what may block what,
//! what counts as lethal on each blocker. So the pilot never consults the game
//! state at all: it picks out of the lists it was handed. That is the point of
//! the decision protocol, and a fuzzer built on it has a useful property — if
//! the engine ever refuses one of these answers, the engine offered something it
//! would not accept, and *that is the bug*, reported as such rather than
//! shrugged off as a bad pilot.
//!
//! The one place where the request alone is not enough is
//! [`DecisionRequest::PayMana`]: which mana abilities pay a cost is arithmetic
//! the request does not do for you. The pilot taps one ability on every source
//! it was offered, which pays whatever the auto-tapper could have paid — see
//! [`RandomPilot::pay_mana`].
//!
//! # Rust idiom this module leans on: trait objects at the seam
//!
//! `run_game` takes `&mut [Box<dyn Pilot>]`, not a generic parameter per seat.
//! Two seats can then hold two different pilots, a `Vec` of them can be built at
//! runtime from a command-line flag, and adding a pilot never touches the
//! runner. The cost is one virtual call per decision, against a `GameState`
//! clone per transition — it does not show up.

use std::collections::{BTreeMap, BTreeSet};

use engine::cast::action_in_id;
use engine::decision::{
    ArrangeCardsDecision, ArrangeCardsRequest, AssignCombatDamageRequest, BottomCardsRequest,
    Choice, ChooseCardsRequest, ChooseModeRequest, ChooseTargetsRequest, ChooseXRequest, Decision,
    DecisionRequest, DeclareAttackersRequest, DeclareBlockersRequest, IdsDecision, MulliganRequest,
    PayAdditionalRequest, PayManaRequest, PriorityRequest, YesNoDecision, object_in_id,
    player_in_id,
};
use engine::rng::RngState;
use engine::state::{ObjectId, PlayerId};
use engine::view::PlayerView;

/// Anything that can answer the engine's questions.
///
/// `&mut self` because a pilot is allowed to remember things between decisions —
/// a plan, a log, a cache. The randomness is *not* one of those things: it comes
/// in as `rng` so that a whole run, pilots included, follows from one seed.
pub trait Pilot {
    /// Answer one question.
    ///
    /// The answer must be legal, or the runner reports the game as failed. The
    /// `view` is the game as this player may see it, redacted; the `request`
    /// carries the legal answers themselves.
    fn decide(
        &mut self,
        request: &DecisionRequest,
        view: &PlayerView,
        rng: &mut RngState,
    ) -> Decision;

    /// A name for logs and result files.
    fn name(&self) -> &'static str;
}

/// Picks uniformly at random from what it was offered.
///
/// Not a good player — it will Lightning Strike its own creature and block a 4/4
/// with a 1/1. That is what makes it a good fuzzer: it walks into every corner
/// of the rules a careful pilot would steer around.
#[derive(Debug, Clone, Copy, Default)]
pub struct RandomPilot;

impl Pilot for RandomPilot {
    fn decide(
        &mut self,
        request: &DecisionRequest,
        view: &PlayerView,
        rng: &mut RngState,
    ) -> Decision {
        // The view is deliberately unused: everything this pilot needs is in the
        // request. A pilot that reads the board is MTG-35's greedy one.
        let _ = view;
        match request {
            DecisionRequest::Priority(it) => priority(it, rng),
            DecisionRequest::Mulligan(it) => mulligan(it, rng),
            DecisionRequest::BottomCards(it) => bottom_cards(it, rng),
            DecisionRequest::DeclareAttackers(it) => declare_attackers(it, rng),
            DecisionRequest::DeclareBlockers(it) => declare_blockers(it, rng),
            DecisionRequest::AssignCombatDamage(it) => assign_damage(it, rng),
            DecisionRequest::ChooseTargets(it) => choose_targets(it, rng),
            DecisionRequest::ChooseMode(it) => choose_mode(it, rng),
            DecisionRequest::ChooseX(it) => choose_x(it, rng),
            DecisionRequest::PayAdditional(it) => pay_additional(it, rng),
            DecisionRequest::PayMana(it) => Self::pay_mana(it),
            DecisionRequest::ChooseCards(it) => choose_cards(it, rng),
            DecisionRequest::ArrangeCards(it) => arrange_cards(it, rng),
            DecisionRequest::YesNo(_) => yes_no(rng),
            DecisionRequest::OrderTriggers(it) => order_triggers(&it.triggers, rng),
        }
    }

    fn name(&self) -> &'static str {
        "random"
    }
}

impl RandomPilot {
    /// Pay a cost by hand, by tapping everything that was offered.
    ///
    /// The one answer that is not a pick from a list: the request says which
    /// mana abilities exist, not which subset pays `{1}{G}`. Tapping one ability
    /// on **every** source pays whatever the auto-tapper could have paid, and
    /// overpaying is legal (the leftover floats until the step ends and CR 500.4
    /// empties the pool). One ability per source, because naming two abilities
    /// of one land would tap it once and take mana twice.
    fn pay_mana(request: &PayManaRequest) -> Decision {
        let mut per_source: BTreeMap<ObjectId, &str> = BTreeMap::new();
        for option in &request.options {
            // `engine::cast` owns the `activate:<object>:<n>` grammar and is the
            // only thing that should read it; the object is what may be tapped
            // only once.
            if let Some(action) = action_in_id(&option.id) {
                per_source.entry(action.object).or_insert(&option.id);
            }
        }
        let ids: Vec<String> = per_source.into_values().map(ToOwned::to_owned).collect();
        Decision::pay_mana(&ids)
    }
}

/// Take one of the actions on offer, `pass` among them.
fn priority(request: &PriorityRequest, rng: &mut RngState) -> Decision {
    match pick(&request.options, rng) {
        Some(option) => Decision::priority(&option.id),
        // The engine always offers `pass`, so this is unreachable; answering
        // `pass` rather than panicking keeps a fuzz failure about the engine.
        None => Decision::priority(engine::decision::PASS),
    }
}

/// Keep or mulligan, at random.
fn mulligan(request: &MulliganRequest, rng: &mut RngState) -> Decision {
    match pick(&request.options, rng) {
        Some(option) => Decision::mulligan(&option.id),
        None => Decision::mulligan(engine::decision::KEEP),
    }
}

/// Put exactly as many cards back as the London tax asks for.
fn bottom_cards(request: &BottomCardsRequest, rng: &mut RngState) -> Decision {
    Decision::bottom_cards(&sample(&request.choices, request.count as usize, rng))
}

/// Attack with a random subset, each against a random legal defender.
fn declare_attackers(request: &DeclareAttackersRequest, rng: &mut RngState) -> Decision {
    let mut attacks = Vec::new();
    for candidate in &request.candidates {
        let Some(defender) = pick(&candidate.defenders, rng) else { continue };
        if !coin(rng) {
            continue;
        }
        let (Some(attacker), Some(defender)) = (
            object_in_id(&candidate.attacker.id, engine::decision::CARD),
            player_in_id(&defender.id),
        ) else {
            continue;
        };
        attacks.push((attacker, defender));
    }
    Decision::declare_attackers(&attacks)
}

/// Block with a random subset, respecting menace and one block per creature.
///
/// The two things that make this more than a coin flip per creature are in
/// CR 509: a creature blocks one attacker (509.1a), and menace wants
/// `min_blockers` at once or none at all (702.110b). Both are in the request —
/// `min_blockers` is a field and a blocker appearing under two attackers is what
/// `taken` is for.
fn declare_blockers(request: &DeclareBlockersRequest, rng: &mut RngState) -> Decision {
    let mut taken: BTreeSet<ObjectId> = BTreeSet::new();
    let mut blocks: Vec<(ObjectId, ObjectId)> = Vec::new();

    for option in take(&request.attackers, request.attackers.len(), rng) {
        let Some(attacker) = object_in_id(&option.attacker.id, engine::decision::CARD) else {
            continue;
        };
        if !coin(rng) {
            continue;
        }
        let free: Vec<ObjectId> = option
            .blockers
            .iter()
            .filter_map(|it| object_in_id(&it.id, engine::decision::CARD))
            .filter(|it| !taken.contains(it))
            .collect();
        let least = option.min_blockers.max(1) as usize;
        if free.len() < least {
            continue;
        }
        let how_many = least + below(rng, free.len() - least + 1);
        for blocker in take(&free, how_many, rng) {
            taken.insert(*blocker);
            blocks.push((*blocker, attacker));
        }
    }
    Decision::declare_blockers(&blocks)
}

/// Divide combat damage, either lethal-first over the blockers or at random.
///
/// Both branches assign every point, which CR 510.1c requires. The lethal-first
/// branch is the only one that can send damage over with trample (CR 702.19b
/// wants lethal on every blocker first), so it is also the only branch that
/// names `trample_to`.
fn assign_damage(request: &AssignCombatDamageRequest, rng: &mut RngState) -> Decision {
    let mut left = request.amount;
    let mut assignments: Vec<(String, u32)> = Vec::new();
    for option in &request.blockers {
        let share = option.lethal.min(left);
        left -= share;
        assignments.push((option.object.id.clone(), share));
    }

    if left > 0
        && let Some(trample) = request.trample_to.as_ref()
    {
        // Everything blocking has lethal on it, so the rest may trample over.
        assignments.push((trample.id.clone(), left));
        left = 0;
    }
    if left > 0 {
        // No trample: the remainder is free, so pile it on a random blocker.
        let index = below(rng, assignments.len().max(1));
        if let Some(entry) = assignments.get_mut(index) {
            entry.1 += left;
        }
    }
    assignments.retain(|(_, amount)| *amount > 0);
    Decision::assign_combat_damage(&assignments)
}

/// Target at random, taking as many as the slot allows.
fn choose_targets(request: &ChooseTargetsRequest, rng: &mut RngState) -> Decision {
    Decision::choose_targets(&between(&request.legal, request.min, request.max, rng))
}

/// Choose modes at random.
fn choose_mode(request: &ChooseModeRequest, rng: &mut RngState) -> Decision {
    Decision::ChooseMode(IdsDecision {
        ids: between(&request.options, request.min, request.max, rng),
    })
}

/// A random legal `{X}`.
fn choose_x(request: &ChooseXRequest, rng: &mut RngState) -> Decision {
    let span = request.max.saturating_sub(request.min);
    Decision::choose_x(request.min + u32::try_from(below(rng, span as usize + 1)).unwrap_or(0))
}

/// Pay a random subset of the optional additional costs, possibly none.
fn pay_additional(request: &PayAdditionalRequest, rng: &mut RngState) -> Decision {
    let max = u32::try_from(request.options.len()).unwrap_or(u32::MAX);
    Decision::PayAdditional(IdsDecision { ids: between(&request.options, 0, max, rng) })
}

/// Choose cards at random, as many as the request allows.
fn choose_cards(request: &ChooseCardsRequest, rng: &mut RngState) -> Decision {
    Decision::choose_cards(&between(&request.choices, request.min, request.max, rng))
}

/// Split the cards at a random point, in a random order.
fn arrange_cards(request: &ArrangeCardsRequest, rng: &mut RngState) -> Decision {
    let shuffled = sample(&request.cards, request.cards.len(), rng);
    let kept = below(rng, shuffled.len() + 1);
    let (top, rest) = shuffled.split_at(kept);
    Decision::ArrangeCards(ArrangeCardsDecision { top: top.to_vec(), rest: rest.to_vec() })
}

/// Yes half the time.
fn yes_no(rng: &mut RngState) -> Decision {
    Decision::YesNo(YesNoDecision { yes: coin(rng) })
}

/// Put the triggers on the stack in a random order.
fn order_triggers(triggers: &[Choice], rng: &mut RngState) -> Decision {
    Decision::OrderTriggers(IdsDecision { ids: sample(triggers, triggers.len(), rng) })
}

// --- picking things out of a list --------------------------------------------

/// One of them, or `None` if there are none.
fn pick<'a, T>(items: &'a [T], rng: &mut RngState) -> Option<&'a T> {
    items.get(below(rng, items.len()))
}

/// `count` of these, in a random order.
///
/// Shuffling an index vector rather than the list itself, because every caller
/// has a borrowed slice it may not disturb — and because the generator that does
/// the shuffling has to be the game's own [`RngState::shuffle`], or a seed stops
/// reproducing a run.
fn take<'a, T>(items: &'a [T], count: usize, rng: &mut RngState) -> Vec<&'a T> {
    let mut order: Vec<usize> = (0..items.len()).collect();
    rng.shuffle(&mut order);
    order.truncate(count.min(items.len()));
    order.into_iter().map(|index| &items[index]).collect()
}

/// `count` distinct ids, in a random order.
fn sample(choices: &[Choice], count: usize, rng: &mut RngState) -> Vec<String> {
    take(choices, count, rng).into_iter().map(|it| it.id.clone()).collect()
}

/// Between `min` and `max` distinct ids, in a random order.
fn between(choices: &[Choice], min: u32, max: u32, rng: &mut RngState) -> Vec<String> {
    let min = (min as usize).min(choices.len());
    let max = (max as usize).min(choices.len());
    let count = min + below(rng, max.saturating_sub(min) + 1);
    sample(choices, count, rng)
}

/// A number below `bound`; zero when there is nothing to pick from.
fn below(rng: &mut RngState, bound: usize) -> usize {
    if bound <= 1 {
        return 0;
    }
    let bound = u32::try_from(bound).unwrap_or(u32::MAX);
    rng.below(bound) as usize
}

/// Heads or tails.
fn coin(rng: &mut RngState) -> bool {
    rng.next_u32() % 2 == 0
}

/// One random pilot per seat.
#[must_use]
pub fn random_pilots(seats: usize) -> Vec<Box<dyn Pilot>> {
    (0..seats).map(|_| Box::new(RandomPilot) as Box<dyn Pilot>).collect()
}

/// The pilot in a seat, or the first one if the seat is out of range.
///
/// A game with more seats than pilots is a caller's bug, not a rules question,
/// and falling back beats panicking in the middle of a fuzz run.
pub(crate) fn for_seat(pilots: &mut [Box<dyn Pilot>], player: PlayerId) -> &mut dyn Pilot {
    let index = player.index().min(pilots.len().saturating_sub(1));
    &mut *pilots[index]
}

#[cfg(test)]
mod tests {
    use super::{Pilot, RandomPilot};
    use engine::decision::{
        AssignCombatDamageRequest, BlockerOption, Choice, DamageOption, Decision, DecisionRequest,
        DeclareBlockersRequest,
    };
    use engine::rng::RngState;
    use engine::state::PlayerId;

    /// The pilot never reads the view, so the tests may hand it any one.
    fn view() -> engine::view::PlayerView {
        let cards = engine::state::CardIndex::new();
        let state = engine::new_game(
            &cards,
            engine::advance::GameConfig {
                seed: "pilot-test".to_owned(),
                decks: vec![engine::advance::DeckConfig {
                    name: "none".to_owned(),
                    cards: Vec::new(),
                }],
                starting_player: Some(PlayerId(0)),
                rules: engine::state::GameRules::default(),
            },
        );
        engine::view_for(&cards, &state, PlayerId(0))
    }

    fn card(id: u32) -> Choice {
        Choice { id: format!("card:{id}"), text: format!("card {id}") }
    }

    #[test]
    fn one_source_is_tapped_once_however_many_abilities_it_offers() {
        let request = DecisionRequest::PayMana(engine::decision::PayManaRequest {
            player: PlayerId(0),
            source: engine::state::ObjectRef { id: engine::state::ObjectId(1), zcc: 0 },
            remaining: "{1}{G}".to_owned(),
            options: vec![
                Choice { id: "activate:10:0".to_owned(), text: "{G}".to_owned() },
                Choice { id: "activate:10:1".to_owned(), text: "{W}".to_owned() },
                Choice { id: "activate:11:0".to_owned(), text: "{G}".to_owned() },
            ],
        });
        let mut rng = RngState::from_seed("mana");
        let Decision::PayMana(answer) = RandomPilot.decide(&request, &view(), &mut rng) else {
            panic!("a mana request gets a mana answer");
        };
        assert_eq!(answer.ids, ["activate:10:0", "activate:11:0"]);
    }

    #[test]
    fn a_blocker_is_never_asked_to_block_twice() {
        let request = DecisionRequest::DeclareBlockers(DeclareBlockersRequest {
            player: PlayerId(1),
            attackers: vec![
                BlockerOption {
                    attacker: card(1),
                    blockers: vec![card(10), card(11)],
                    min_blockers: 1,
                },
                BlockerOption {
                    attacker: card(2),
                    blockers: vec![card(10), card(11)],
                    min_blockers: 1,
                },
            ],
        });
        let view = view();
        for seed in 0..200_u32 {
            let mut rng = RngState::from_seed(&format!("blocks-{seed}"));
            let Decision::DeclareBlockers(answer) = RandomPilot.decide(&request, &view, &mut rng)
            else {
                panic!("a blockers request gets a blockers answer");
            };
            let mut seen: Vec<&str> = answer.blocks.iter().map(|it| it.blocker.as_str()).collect();
            let before = seen.len();
            seen.sort_unstable();
            seen.dedup();
            assert_eq!(seen.len(), before, "a creature blocked twice: {answer:?}");
        }
    }

    #[test]
    fn menace_is_blocked_by_two_or_by_nobody() {
        let request = DecisionRequest::DeclareBlockers(DeclareBlockersRequest {
            player: PlayerId(1),
            attackers: vec![BlockerOption {
                attacker: card(1),
                blockers: vec![card(10), card(11), card(12)],
                min_blockers: 2,
            }],
        });
        let view = view();
        for seed in 0..200_u32 {
            let mut rng = RngState::from_seed(&format!("menace-{seed}"));
            let Decision::DeclareBlockers(answer) = RandomPilot.decide(&request, &view, &mut rng)
            else {
                panic!("a blockers request gets a blockers answer");
            };
            assert_ne!(answer.blocks.len(), 1, "menace was blocked by one: {answer:?}");
        }
    }

    #[test]
    fn every_point_of_combat_damage_is_assigned() {
        let request = DecisionRequest::AssignCombatDamage(AssignCombatDamageRequest {
            player: PlayerId(0),
            attacker: card(1),
            amount: 5,
            blockers: vec![
                DamageOption { object: card(10), lethal: 2 },
                DamageOption { object: card(11), lethal: 4 },
            ],
            trample_to: Some(Choice { id: "player:1".to_owned(), text: "Them".to_owned() }),
        });
        let view = view();
        for seed in 0..200_u32 {
            let mut rng = RngState::from_seed(&format!("damage-{seed}"));
            let Decision::AssignCombatDamage(answer) =
                RandomPilot.decide(&request, &view, &mut rng)
            else {
                panic!("a damage request gets a damage answer");
            };
            let total: u32 = answer.assignments.iter().map(|it| it.amount).sum();
            assert_eq!(total, 5, "{answer:?}");
            assert!(
                answer.assignments.iter().all(|it| it.object != "player:1"),
                "five points cannot make both blockers lethal, so nothing tramples: {answer:?}"
            );
        }
    }
}
