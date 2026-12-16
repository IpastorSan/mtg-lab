//! A pilot that plays the obvious line, so a benchmark has a free opponent.
//!
//! [`RandomPilot`](crate::pilot::RandomPilot) is a fuzzer: it walks into every
//! corner of the rules, which is exactly what makes it useless as an opponent —
//! a win rate against somebody who blocks a 4/4 with a 1/1 measures nothing.
//! [`GreedyPilot`] is the other end: four heuristics, no search, no model, and
//! therefore no network call in a loop measured in microseconds.
//!
//! | Question | What it answers |
//! | --- | --- |
//! | priority | play a land; else cast the most expensive creature; else the most expensive other spell; else pass |
//! | declare attackers | attack with everything no blocker beats, and with anything that *must* attack |
//! | declare blockers | block to kill, to survive, or — facing lethal — to stay alive |
//! | assign damage | lethal on each blocker in turn, the rest over with trample |
//! | everything else | the first legal answer, read off the request |
//!
//! # Why it never activates an ability
//!
//! Casting is bounded: every spell leaves the hand, so a priority round ends.
//! An activated ability is not — one with a cost the board can pay again would
//! be taken again, for ever, by a pilot that always acts. The random pilot
//! escapes by eventually passing; a deterministic one cannot, so it passes on
//! activations rather than hanging a thousand-game run. When the arena wants
//! equip and pump abilities, that wants a *plan* rather than one more `if`.
//!
//! # Determinism, and why it does not touch the generator
//!
//! The same request always gets the same answer: nothing here reads `rng`, and
//! every "best" is settled by a total order with the option id as the last
//! tiebreak. That is what makes a greedy match reproducible from its seed alone
//! and — with `rayon` in [`crate::run`] — independent of the thread count.
//!
//! # What it reads, and what that costs
//!
//! Unlike the random pilot this one does read the [`PlayerView`]: it needs to
//! know a creature is a creature and what it would trade with. Those are
//! *printed* characteristics — the view carries no layers — so an anthem or a
//! +1/+1 counter is invisible to it, and a pumped 3/3 is attacked into as if it
//! were a 2/2. Deliberate: [`engine::characteristics`] wants the whole state,
//! which a pilot does not have, and the pilot that should know better is an LLM.
//!
//! # Rust idiom this module leans on: total orders instead of branches
//!
//! "The best attacker", "the best blocker", "the best spell" are all the same
//! move — build a key that sorts, sort, take the first — rather than a chain of
//! `if` arms whose precedence a reader has to reconstruct. The key is a tuple,
//! and `#[derive(PartialOrd, Ord)]` on tuples compares them left to right, so
//! the priority order *is* the field order.

use std::collections::{BTreeMap, BTreeSet};

use carddsl::card::CardType;
use engine::decision::{
    ActionKind, ActionOption, ArrangeCardsDecision, ArrangeCardsRequest, AssignCombatDamageRequest,
    BottomCardsRequest, CARD, CHOOSE_MANUALLY, Choice, ChooseCardsRequest, ChooseModeRequest,
    ChooseTargetsRequest, Decision, DecisionRequest, DeclareAttackersRequest,
    DeclareBlockersRequest, IdsDecision, KEEP, MulliganRequest, PayManaRequest, PriorityRequest,
    YesNoDecision, object_in_id, player_in_id,
};
use engine::rng::RngState;
use engine::state::ObjectId;
use engine::view::{CardView, HandView, PlayerView};

use crate::pilot::Pilot;

/// Plays the obvious line: curve out, attack when it is safe, block to kill.
///
/// A unit struct because the policy has no memory — every answer is a function
/// of the request and the view, which is what makes it replayable and what lets
/// one value be shared by every seat of a run.
#[derive(Debug, Clone, Copy, Default)]
pub struct GreedyPilot;

impl Pilot for GreedyPilot {
    fn decide(
        &mut self,
        request: &DecisionRequest,
        view: &PlayerView,
        rng: &mut RngState,
    ) -> Decision {
        // Deliberately untouched: a greedy answer is a function of the request
        // and the board, so two runs of the same seed ask the generator for the
        // same numbers however the games were spread over threads.
        let _ = rng;
        match request {
            DecisionRequest::Priority(it) => priority(it, view),
            DecisionRequest::Mulligan(it) => mulligan(it),
            DecisionRequest::BottomCards(it) => bottom_cards(it),
            DecisionRequest::DeclareAttackers(it) => declare_attackers(it, view),
            DecisionRequest::DeclareBlockers(it) => declare_blockers(it, view),
            DecisionRequest::AssignCombatDamage(it) => assign_damage(it),
            DecisionRequest::ChooseTargets(it) => choose_targets(it, view),
            DecisionRequest::ChooseMode(it) => choose_mode(it),
            DecisionRequest::ChooseX(it) => Decision::choose_x(it.max),
            DecisionRequest::PayAdditional(_) => pay_additional(),
            DecisionRequest::PayMana(it) => pay_mana(it),
            DecisionRequest::ChooseCards(it) => choose_cards(it),
            DecisionRequest::ArrangeCards(it) => arrange_cards(it),
            DecisionRequest::YesNo(_) => Decision::YesNo(YesNoDecision { yes: true }),
            DecisionRequest::OrderTriggers(it) => {
                Decision::OrderTriggers(IdsDecision { ids: ids_of(&it.triggers) })
            }
        }
    }

    fn name(&self) -> &'static str {
        "greedy"
    }
}

/// One greedy pilot per seat, for [`crate::run::run_match`] and the tests.
#[must_use]
pub fn greedy_pilots(seats: usize) -> Vec<Box<dyn Pilot>> {
    (0..seats).map(|_| Box::new(GreedyPilot) as Box<dyn Pilot>).collect()
}

// --- what to do with priority -------------------------------------------------

/// Land first, then the biggest creature, then the biggest other spell.
///
/// The land goes down before anything is cast because a land drop is free and
/// the mana it adds is only available this turn if it arrives first; every other
/// ordering costs a turn of development somewhere. The engine only offers a
/// `cast` option it has already found mana for
/// ([`engine::cast::options`]), so "affordable" needs no arithmetic here —
/// being on the list *is* affordable.
fn priority(request: &PriorityRequest, view: &PlayerView) -> Decision {
    let lands = request.options.iter().filter(|it| it.kind == ActionKind::Land);
    if let Some(land) = lands.min_by_key(|it| it.id.as_str()) {
        return Decision::priority(&land.id);
    }
    let castable: Vec<&ActionOption> = request
        .options
        .iter()
        // `cast:17:manual` is the same spell with the auto-tapper declined. A
        // pilot that cannot plan its mana has nothing to say the auto-tapper
        // does not, and taking both would cast the same spell twice as often.
        .filter(|it| it.kind == ActionKind::Cast && !it.id.ends_with(CHOOSE_MANUALLY))
        .collect();
    if castable.is_empty() {
        return Decision::priority(engine::decision::PASS);
    }
    // The hand is read only to tell a creature from a spell, so it is built
    // only when there is something to sort — most priority requests in a game
    // are answered `pass` on the line above.
    let hand = hand_of(view);
    match best(castable.into_iter(), |option| spell_rank(option, &hand)) {
        Some(spell) => Decision::priority(&spell.id),
        None => Decision::priority(engine::decision::PASS),
    }
}

/// How much a spell is worth casting: creatures first, then the expensive ones.
///
/// Mana value as the second key is the whole of the "greedy" in the name — with
/// no evaluation of what a card *does*, the biggest thing the board can pay for
/// is the best proxy for the strongest play, and it is what makes the pilot
/// curve out instead of dumping one-drops.
fn spell_rank(option: &ActionOption, hand: &BTreeMap<ObjectId, &CardView>) -> (u8, u32) {
    let creature = option.object.and_then(|id| hand.get(&id)).is_some_and(|card| is_creature(card));
    (u8::from(creature), mana_value(option.cost.as_deref()))
}

/// The mana value of a printed cost, e.g. `{2}{G}` is 3.
///
/// [`engine::ManaCost`] does the reading, because mana notation is parsed in
/// exactly one place in this repository and a second parser here would be the
/// one that forgets `{2/W}` is worth two. `{X}` counts for nothing outside the
/// stack (CR 202.3b), which is what `mana_value(0)` says. A cost the engine
/// could not parse would never have been offered, so an unreadable one here is a
/// card with no cost at all: zero.
pub(crate) fn mana_value(cost: Option<&str>) -> u32 {
    cost.and_then(|it| engine::ManaCost::parse(it).ok()).map_or(0, |it| it.mana_value(0))
}

// --- combat -------------------------------------------------------------------

/// Attack with everything no blocker beats, plus anything that must attack.
///
/// "Beats" is the trade a pilot would regret: a creature that kills ours and
/// survives it. Trading evenly is fine (both die), being bigger is fine, and
/// being chump-blocked is fine — the only line refused is the one that loses a
/// creature for nothing. Which defender is not a choice worth making in a
/// two-player game, so the first one offered is taken.
fn declare_attackers(request: &DeclareAttackersRequest, view: &PlayerView) -> Decision {
    let board = battlefield(view);
    let blockers: Vec<Body> = view
        .battlefield
        .iter()
        .filter(|card| card.controller != view.viewer && !card.tapped && is_creature(card))
        .map(Body::of)
        .collect();

    let mut attacks = Vec::new();
    for candidate in &request.candidates {
        let (Some(attacker), Some(defender)) = (
            object_in_id(&candidate.attacker.id, CARD),
            candidate.defenders.first().and_then(|it| player_in_id(&it.id)),
        ) else {
            continue;
        };
        let body = body_in(&board, attacker);
        // CR 508.1d: a creature that must attack is declared whatever the board
        // looks like, because the alternative is an illegal declaration.
        if candidate.must_attack || !blockers.iter().any(|it| it.beats(body)) {
            attacks.push((attacker, defender));
        }
    }
    Decision::declare_attackers(&attacks)
}

/// Block to kill the attacker, to survive it, or — facing lethal — at all.
///
/// Attackers are taken in the order the request offered them and each blocker is
/// used once (CR 509.1a); menace is `min_blockers`, so a gang block is only
/// formed when that many are free and the group is worth forming. A block is
/// worth forming when it kills the attacker or when everybody in it lives
/// through the attack — and when the unblocked damage would end the game, any
/// block beats none, which is the one line a life total changes.
fn declare_blockers(request: &DeclareBlockersRequest, view: &PlayerView) -> Decision {
    let board = battlefield(view);
    let incoming: i32 = request
        .attackers
        .iter()
        .filter_map(|option| object_in_id(&option.attacker.id, CARD))
        .filter_map(|id| board.get(&id))
        .map(|card| Body::of(card).power)
        .sum();
    let facing_lethal = incoming >= life_of(view);

    let mut taken: BTreeSet<ObjectId> = BTreeSet::new();
    let mut blocks: Vec<(ObjectId, ObjectId)> = Vec::new();
    for option in &request.attackers {
        let Some(attacker) = object_in_id(&option.attacker.id, CARD) else { continue };
        let attacking = body_in(&board, attacker);

        let mut free: Vec<(BlockRank, Body, ObjectId)> = option
            .blockers
            .iter()
            .filter_map(|it| object_in_id(&it.id, CARD))
            .filter(|it| !taken.contains(it))
            .map(|id| {
                let body = body_in(&board, id);
                (rank_block(attacking, body), body, id)
            })
            .collect();
        // Best first, and the id breaks every tie so two equal blockers are
        // always picked in the same order.
        free.sort_by(|left, right| right.0.cmp(&left.0).then_with(|| left.2.cmp(&right.2)));

        let needed = option.min_blockers.max(1) as usize;
        if free.len() < needed {
            continue;
        }
        // In bounds by the guard above — which is also what makes a menace
        // attacker blocked by `min_blockers` creatures or by nobody.
        let group = &free[..needed];
        let kills: i32 = group.iter().map(|(_, body, _)| body.power).sum();
        let all_survive = group.iter().all(|(rank, _, _)| rank.survives);
        if !(facing_lethal || all_survive || kills >= attacking.toughness) {
            continue;
        }
        for &(_, _, blocker) in group {
            taken.insert(blocker);
            blocks.push((blocker, attacker));
        }
    }
    Decision::declare_blockers(&blocks)
}

/// How good one blocker is against one attacker.
///
/// Ordered as a tuple, so "kills it and lives" beats "kills it", which beats
/// "lives", which beats a chump block — and the derived `Ord` is that sentence.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default)]
struct BlockRank {
    /// Whether the blocker kills the attacker on its own.
    kills: bool,
    /// Whether the blocker lives through the attacker's damage.
    survives: bool,
}

/// Rank one blocker against one attacker.
fn rank_block(attacker: Body, blocker: Body) -> BlockRank {
    BlockRank {
        kills: blocker.power >= attacker.toughness,
        survives: attacker.power < blocker.toughness,
    }
}

/// Lethal on each blocker in turn, and the rest over the top with trample.
///
/// The request already says what lethal is on each blocker (CR 510.1c), so this
/// is arithmetic rather than a choice: walk them in order, then hand what is
/// left to the defending player if the attacker tramples (CR 702.19b) and to the
/// first blocker if it does not, because every point has to be assigned.
fn assign_damage(request: &AssignCombatDamageRequest) -> Decision {
    let mut left = request.amount;
    let mut assignments: Vec<(String, u32)> = Vec::new();
    for option in &request.blockers {
        let share = option.lethal.min(left);
        left -= share;
        assignments.push((option.object.id.clone(), share));
    }

    if left > 0 {
        match request.trample_to.as_ref() {
            Some(trample) => assignments.push((trample.id.clone(), left)),
            None => {
                if let Some(first) = assignments.first_mut() {
                    first.1 += left;
                }
            }
        }
    }
    assignments.retain(|(_, amount)| *amount > 0);
    Decision::assign_combat_damage(&assignments)
}

// --- the answers that are a pick from a list ----------------------------------

/// Keep every opening hand.
///
/// A mulligan rule wants to know what is castable off what lands, which is the
/// deck's business rather than the board's, and a wrong one is worse than none:
/// London is a free look at seven and a card down, so shipping a keepable hand
/// is a loss the pilot cannot see it took.
fn mulligan(request: &MulliganRequest) -> Decision {
    match request.options.iter().find(|it| it.id == KEEP).or_else(|| request.options.first()) {
        Some(option) => Decision::mulligan(&option.id),
        None => Decision::mulligan(KEEP),
    }
}

/// Put the first cards back, as many as the London tax asks for.
fn bottom_cards(request: &BottomCardsRequest) -> Decision {
    Decision::bottom_cards(&first(&request.choices, request.count))
}

/// Target the opponent, then their permanents, then whatever is left.
///
/// The pilot cannot read what a spell does — that is the compiler's DSL and the
/// LLM's job — so it points every target at the other side. Right for burn and
/// removal, which is most of what targets in an aggro deck, and wrong for a pump
/// spell, which it will happily waste on the opponent's creature. A pilot that
/// knows the difference is a pilot that reads the card.
fn choose_targets(request: &ChooseTargetsRequest, view: &PlayerView) -> Decision {
    let board = battlefield(view);
    let mut legal: Vec<(u8, &Choice)> =
        request.legal.iter().map(|it| (hostility(it, view, &board), it)).collect();
    legal.sort_by(|left, right| right.0.cmp(&left.0).then_with(|| left.1.id.cmp(&right.1.id)));
    let ids = legal
        .into_iter()
        .take(request.min.max(1).min(request.max) as usize)
        .map(|(_, choice)| choice.id.clone())
        .collect::<Vec<_>>();
    Decision::choose_targets(&ids)
}

/// How much a choice belongs to the other side: 2 the opponent, 1 their cards.
fn hostility(choice: &Choice, view: &PlayerView, board: &BTreeMap<ObjectId, &CardView>) -> u8 {
    if let Some(player) = player_in_id(&choice.id) {
        return u8::from(player != view.viewer) * 2;
    }
    let theirs = object_in_id(&choice.id, CARD)
        .and_then(|id| board.get(&id).map(|card| card.controller != view.viewer))
        .unwrap_or(false);
    u8::from(theirs)
}

/// Take the modes the request insists on, in the order it offered them.
fn choose_mode(request: &ChooseModeRequest) -> Decision {
    Decision::ChooseMode(IdsDecision { ids: first(&request.options, request.min.max(1)) })
}

/// Decline every optional additional cost.
///
/// Kicker is only worth paying if the kicked half is worth the mana, which is
/// again a question about what the card says, and the mana is wanted for the
/// next spell on the curve.
fn pay_additional() -> Decision {
    Decision::PayAdditional(IdsDecision { ids: Vec::new() })
}

/// Pay a cost with the request's first plan.
///
/// A `payMana` request carries whole payments (MTG-44), and the first is the
/// solver's own, so which subset of a board's mana abilities pays `{1}{G}` is
/// arithmetic the engine has already done. Reading it back is an answer that
/// cannot be refused, and it taps what the auto-tapper would have tapped.
fn pay_mana(request: &PayManaRequest) -> Decision {
    Decision::pay_mana(request.plans.first().map_or(&[][..], Vec::as_slice))
}

/// Choose as few cards as the request allows, from the front of the list.
///
/// Discarding, sacrificing and searching are one question with three meanings,
/// and the pilot has no way to tell a good card from a bad one — so it gives up
/// the minimum and does not pretend the order means anything.
fn choose_cards(request: &ChooseCardsRequest) -> Decision {
    Decision::choose_cards(&first(&request.choices, request.min))
}

/// Keep every card where it is: nothing to the bottom, nothing to the graveyard.
fn arrange_cards(request: &ArrangeCardsRequest) -> Decision {
    Decision::ArrangeCards(ArrangeCardsDecision { top: ids_of(&request.cards), rest: Vec::new() })
}

// --- reading the board --------------------------------------------------------

/// A creature's printed body, with damage already taken off its toughness.
///
/// `i32` rather than `u32` because a `-1/-1` counter on a printed 1/1 is a real
/// position and `0 - 1` must not wrap; the comparisons that use it are all
/// "would this kill that", which is only sound with signed arithmetic.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct Body {
    /// Printed power.
    pub(crate) power: i32,
    /// Printed toughness, less the damage already marked on it.
    pub(crate) toughness: i32,
}

impl Body {
    /// Read one off a card view; a card with no printed box is a 0/0.
    pub(crate) fn of(card: &CardView) -> Self {
        let damage = i32::try_from(card.damage).unwrap_or(i32::MAX);
        Self {
            power: number(card.power.as_deref()),
            toughness: number(card.toughness.as_deref()).saturating_sub(damage),
        }
    }

    /// Whether this creature kills `other` in combat and lives through it.
    pub(crate) fn beats(self, other: Self) -> bool {
        self.power >= other.toughness && other.power < self.toughness
    }
}

/// A printed power or toughness, or zero for `*` and anything else unreadable.
pub(crate) fn number(printed: Option<&str>) -> i32 {
    printed.and_then(|it| it.parse::<i32>().ok()).unwrap_or(0)
}

/// The body of an object on the battlefield, or a 0/0 if it has left.
fn body_in(board: &BTreeMap<ObjectId, &CardView>, id: ObjectId) -> Body {
    board.get(&id).map(|card| Body::of(card)).unwrap_or_default()
}

/// Whether a card view is a creature.
pub(crate) fn is_creature(card: &CardView) -> bool {
    card.types.contains(&CardType::Creature)
}

/// The battlefield by object id, so a decision id can be looked up in one step.
fn battlefield(view: &PlayerView) -> BTreeMap<ObjectId, &CardView> {
    view.battlefield.iter().map(|card| (card.object.id, card)).collect()
}

/// The viewer's own hand by object id; empty when it is somebody else's view.
fn hand_of(view: &PlayerView) -> BTreeMap<ObjectId, &CardView> {
    own_hand(view).iter().map(|card| (card.object.id, card)).collect()
}

/// The cards in the viewer's own hand; none when the view hides them.
pub(crate) fn own_hand(view: &PlayerView) -> &[CardView] {
    let player = view.players.iter().find(|it| it.id == view.viewer);
    match player.map(|it| &it.hand) {
        Some(HandView::Cards { cards }) => cards,
        Some(HandView::Hidden { .. }) | None => &[],
    }
}

/// The viewer's life total; a seat that is not in the view cannot be at risk.
pub(crate) fn life_of(view: &PlayerView) -> i32 {
    view.players.iter().find(|it| it.id == view.viewer).map_or(i32::MAX, |it| it.life)
}

/// The highest-ranking option, ties broken by the smaller id so it is stable.
fn best<'a, K: Ord>(
    options: impl Iterator<Item = &'a ActionOption>,
    rank: impl Fn(&ActionOption) -> K,
) -> Option<&'a ActionOption> {
    options.max_by(|left, right| rank(left).cmp(&rank(right)).then_with(|| right.id.cmp(&left.id)))
}

/// The first `count` ids of a list of choices.
fn first(choices: &[Choice], count: u32) -> Vec<String> {
    choices.iter().take(count as usize).map(|it| it.id.clone()).collect()
}

/// Every id of a list of choices, in the order it came in.
fn ids_of(choices: &[Choice]) -> Vec<String> {
    choices.iter().map(|it| it.id.clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::{GreedyPilot, mana_value};
    use crate::cards::fixtures;
    use crate::deck::fixture_decks;
    use crate::pilot::Pilot;
    use crate::run::{arena_rules, run_game};
    use engine::advance::{GameConfig, new_game};
    use engine::decision::{
        ArrangeCardsRequest, ArrangePurpose, AssignCombatDamageRequest, BlockerOption, Choice,
        ChooseCardsRequest, ChooseModeRequest, ChoosePurpose, ChooseTargetsRequest, ChooseXRequest,
        Decision, DecisionRequest, DeclareBlockersRequest, MulliganRequest, OrderTriggersRequest,
        PayAdditionalRequest, PayManaRequest, YesNoRequest,
    };
    use engine::rng::RngState;
    use engine::state::{CardIndex, GameRules, ObjectId, ObjectRef, PlayerId};
    use engine::view::PlayerView;
    use engine::view_for;

    /// A view of a real game, for the requests that read the board.
    fn view() -> PlayerView {
        let cards = CardIndex::new();
        let state = new_game(
            &cards,
            GameConfig {
                seed: "greedy-test".to_owned(),
                decks: vec![engine::advance::DeckConfig {
                    name: "none".to_owned(),
                    cards: Vec::new(),
                }],
                starting_player: Some(PlayerId(0)),
                rules: GameRules::default(),
            },
        );
        view_for(&cards, &state, PlayerId(0))
    }

    fn card(id: u32) -> Choice {
        Choice { id: format!("card:{id}"), text: format!("card {id}") }
    }

    fn source() -> ObjectRef {
        ObjectRef { id: ObjectId(1), zcc: 0 }
    }

    /// Every id a decision named, whatever shape the decision has.
    fn ids(decision: &Decision) -> Vec<String> {
        match decision {
            Decision::Priority(it) | Decision::Mulligan(it) => vec![it.option.clone()],
            Decision::ChooseTargets(it)
            | Decision::ChooseMode(it)
            | Decision::PayAdditional(it)
            | Decision::PayMana(it)
            | Decision::ChooseCards(it)
            | Decision::OrderTriggers(it)
            | Decision::BottomCards(it) => it.ids.clone(),
            Decision::ArrangeCards(it) => it.top.iter().chain(it.rest.iter()).cloned().collect(),
            Decision::DeclareAttackers(it) => it
                .attackers
                .iter()
                .flat_map(|attack| [attack.attacker.clone(), attack.defender.clone()])
                .collect(),
            Decision::DeclareBlockers(it) => it
                .blocks
                .iter()
                .flat_map(|block| [block.blocker.clone(), block.attacker.clone()])
                .collect(),
            Decision::AssignCombatDamage(it) => {
                it.assignments.iter().map(|it| it.object.clone()).collect()
            }
            Decision::ChooseX(_) | Decision::YesNo(_) => Vec::new(),
        }
    }

    /// One request of every kind the greedy pilot handles, with its legal ids.
    fn corpus() -> Vec<(DecisionRequest, Vec<String>)> {
        [before_combat(), in_combat(), while_resolving()].concat()
    }

    /// The three cards every request below offers, and their ids.
    fn offered() -> (Vec<Choice>, Vec<String>) {
        let choices = vec![card(10), card(11), card(12)];
        let ids = choices.iter().map(|it| it.id.clone()).collect();
        (choices, ids)
    }

    /// The questions asked before a spell is cast: the hand and the library.
    fn before_combat() -> Vec<(DecisionRequest, Vec<String>)> {
        let (choices, all) = offered();
        vec![
            (
                DecisionRequest::Mulligan(MulliganRequest {
                    player: PlayerId(0),
                    taken: 0,
                    down_to: Some(6),
                    hand: choices.clone(),
                    options: vec![
                        Choice { id: "keep".to_owned(), text: "Keep".to_owned() },
                        Choice { id: "mulligan".to_owned(), text: "Mulligan".to_owned() },
                    ],
                }),
                vec!["keep".to_owned(), "mulligan".to_owned()],
            ),
            (
                DecisionRequest::BottomCards(engine::decision::BottomCardsRequest {
                    player: PlayerId(0),
                    count: 2,
                    choices: choices.clone(),
                }),
                all.clone(),
            ),
        ]
    }

    /// The combat three, minus the attack, which wants a board to read.
    fn in_combat() -> Vec<(DecisionRequest, Vec<String>)> {
        let (choices, all) = offered();
        vec![
            (
                DecisionRequest::DeclareBlockers(DeclareBlockersRequest {
                    player: PlayerId(0),
                    attackers: vec![BlockerOption {
                        attacker: card(1),
                        blockers: choices.clone(),
                        min_blockers: 1,
                    }],
                }),
                [all.clone(), vec!["card:1".to_owned()]].concat(),
            ),
            (
                DecisionRequest::AssignCombatDamage(AssignCombatDamageRequest {
                    player: PlayerId(0),
                    attacker: card(1),
                    amount: 4,
                    blockers: vec![
                        engine::decision::DamageOption { object: card(10), lethal: 2 },
                        engine::decision::DamageOption { object: card(11), lethal: 2 },
                    ],
                    trample_to: None,
                }),
                all.clone(),
            ),
        ]
    }

    /// Everything a spell asks on its way to resolving.
    fn while_resolving() -> Vec<(DecisionRequest, Vec<String>)> {
        let (choices, all) = offered();
        vec![
            (
                DecisionRequest::ChooseTargets(ChooseTargetsRequest {
                    player: PlayerId(0),
                    source: source(),
                    index: 0,
                    legal: choices.clone(),
                    min: 1,
                    max: 1,
                }),
                all.clone(),
            ),
            (
                DecisionRequest::ChooseMode(ChooseModeRequest {
                    player: PlayerId(0),
                    source: source(),
                    options: choices.clone(),
                    min: 1,
                    max: 2,
                }),
                all.clone(),
            ),
            (
                DecisionRequest::ChooseX(ChooseXRequest {
                    player: PlayerId(0),
                    source: source(),
                    min: 0,
                    max: 3,
                }),
                Vec::new(),
            ),
            (
                DecisionRequest::PayAdditional(PayAdditionalRequest {
                    player: PlayerId(0),
                    source: source(),
                    options: choices.clone(),
                }),
                all.clone(),
            ),
            (
                DecisionRequest::PayMana(PayManaRequest {
                    player: PlayerId(0),
                    source: source(),
                    remaining: "{1}{G}".to_owned(),
                    options: vec![
                        Choice { id: "activate:10:0:G".to_owned(), text: "{G}".to_owned() },
                        Choice { id: "activate:11:0:G".to_owned(), text: "{G}".to_owned() },
                    ],
                    plans: vec![vec!["activate:10:0:G".to_owned(), "activate:11:0:G".to_owned()]],
                }),
                vec!["activate:10:0:G".to_owned(), "activate:11:0:G".to_owned()],
            ),
            (
                DecisionRequest::ChooseCards(ChooseCardsRequest {
                    player: PlayerId(0),
                    purpose: ChoosePurpose::Discard,
                    choices: choices.clone(),
                    min: 1,
                    max: 1,
                }),
                all.clone(),
            ),
            (
                DecisionRequest::ArrangeCards(ArrangeCardsRequest {
                    player: PlayerId(0),
                    purpose: ArrangePurpose::Scry,
                    cards: choices.clone(),
                }),
                all.clone(),
            ),
            (
                DecisionRequest::YesNo(YesNoRequest {
                    player: PlayerId(0),
                    source: None,
                    question: "Do it?".to_owned(),
                }),
                Vec::new(),
            ),
            (
                DecisionRequest::OrderTriggers(OrderTriggersRequest {
                    player: PlayerId(0),
                    triggers: choices.clone(),
                }),
                all,
            ),
        ]
    }

    #[test]
    fn every_answer_names_only_ids_the_request_offered() {
        let view = view();
        for (request, legal) in corpus() {
            let mut rng = RngState::from_seed("greedy");
            let answer = GreedyPilot.decide(&request, &view, &mut rng);
            for id in ids(&answer) {
                assert!(
                    legal.contains(&id),
                    "{} answered `{id}`, which it was not offered: {legal:?}",
                    request.kind()
                );
            }
        }
    }

    #[test]
    fn the_same_request_always_gets_the_same_answer() {
        let view = view();
        for (request, _) in corpus() {
            let mut first = RngState::from_seed("one");
            let mut second = RngState::from_seed("two");
            assert_eq!(
                GreedyPilot.decide(&request, &view, &mut first),
                GreedyPilot.decide(&request, &view, &mut second),
                "{} is not deterministic",
                request.kind()
            );
        }
    }

    #[test]
    fn every_point_of_combat_damage_is_assigned() {
        let view = view();
        let request = DecisionRequest::AssignCombatDamage(AssignCombatDamageRequest {
            player: PlayerId(0),
            attacker: card(1),
            amount: 5,
            blockers: vec![
                engine::decision::DamageOption { object: card(10), lethal: 2 },
                engine::decision::DamageOption { object: card(11), lethal: 2 },
            ],
            trample_to: Some(Choice { id: "player:1".to_owned(), text: "Them".to_owned() }),
        });
        let mut rng = RngState::from_seed("damage");
        let Decision::AssignCombatDamage(answer) = GreedyPilot.decide(&request, &view, &mut rng)
        else {
            panic!("a damage request gets a damage answer");
        };
        assert_eq!(answer.assignments.iter().map(|it| it.amount).sum::<u32>(), 5);
        assert_eq!(
            answer.assignments.last().map(|it| it.object.as_str()),
            Some("player:1"),
            "the point over lethal on both blockers tramples through: {answer:?}"
        );
    }

    #[test]
    fn a_cost_is_worth_what_its_symbols_add_up_to() {
        assert_eq!(mana_value(Some("{2}{G}")), 3);
        assert_eq!(mana_value(Some("{G}{G}")), 2);
        assert_eq!(mana_value(Some("{X}{R}")), 1);
        assert_eq!(mana_value(Some("{10}")), 10);
        // The engine's parser is the one that knows a mono-hybrid symbol is
        // worth its generic half (CR 202.3) and a hybrid one is worth one.
        assert_eq!(mana_value(Some("{2/W}{W/U}")), 3);
        assert_eq!(mana_value(None), 0);
        assert_eq!(mana_value(Some("not a cost")), 0);
    }

    #[test]
    fn a_menace_attacker_is_blocked_by_two_or_by_nobody() {
        let view = view();
        let request = DecisionRequest::DeclareBlockers(DeclareBlockersRequest {
            player: PlayerId(0),
            attackers: vec![BlockerOption {
                attacker: card(1),
                blockers: vec![card(10), card(11), card(12)],
                min_blockers: 2,
            }],
        });
        let mut rng = RngState::from_seed("menace");
        let Decision::DeclareBlockers(answer) = GreedyPilot.decide(&request, &view, &mut rng)
        else {
            panic!("a blockers request gets a blockers answer");
        };
        assert_ne!(answer.blocks.len(), 1, "menace was blocked by one: {answer:?}");
    }

    #[test]
    fn greedy_beats_random_over_a_handful_of_fixture_games() {
        let cards = fixtures().expect("the fixtures load");
        let decks = fixture_decks(&cards);
        let mut wins = 0;
        for game in 0..8_u32 {
            let mut pilots: Vec<Box<dyn Pilot>> =
                vec![Box::new(GreedyPilot), Box::new(crate::pilot::RandomPilot)];
            let record = run_game(
                &cards,
                vec![decks[0].clone(), decks[1].clone()],
                &format!("greedy-vs-random-{game}"),
                &mut pilots,
                arena_rules(30),
            )
            .expect("a greedy game finishes");
            if record.result.winner == Some(PlayerId(0)) {
                wins += 1;
            }
        }
        assert!(wins >= 5, "greedy won only {wins} of 8 games against a random pilot");
    }

    #[test]
    fn a_greedy_game_is_the_same_game_twice() {
        let cards = fixtures().expect("the fixtures load");
        let decks = fixture_decks(&cards);
        let play = || {
            run_game(
                &cards,
                vec![decks[0].clone(), decks[1].clone()],
                "greedy-mirror",
                &mut super::greedy_pilots(2),
                arena_rules(30),
            )
            .expect("a greedy game finishes")
        };
        assert_eq!(play(), play());
    }
}
