//! Paying for things: what a cost asks of its payer, and paying it.
//!
//! A cost is a list of [`Cost`] atoms, and most of them need nothing from
//! anybody: `{T}` taps the source, "sacrifice this" sacrifices it. Three do. A
//! `oneOf` asks which alternative (CR 601.2b's "sacrifice a creature or pay
//! {3}{B}"), a sacrifice with a `selector` asks which permanent ("Sacrifice a
//! Goblin"), and a discard asks which cards. Those questions are asked while
//! the cost is being paid (CR 601.2h), by two very different callers: a cast,
//! which parks on [`crate::cast::Casting`], and a resolution — "unless that
//! player sacrifices a nonland permanent" — which parks in a frame.
//!
//! So this module never parks anything itself. [`next`] walks the cost and
//! hands back either the next question, keyed by where in the cost it was
//! asked, or the whole cost turned into [`Leaf`]s with every choice made. The
//! caller looks its answers up by that key in whatever it parks on — the stack
//! object's memory, or the frame's environment — and pays the leaves with
//! [`pay`] once [`next`] says it is [`Step::Ready`]. The same walk answers both
//! callers' first question too: [`feasible`] is "could this be paid at all?",
//! which decides whether a spell is offered and whether a tax is worth asking
//! about.
//!
//! # Rust idiom this module leans on: a closure as the lookup
//!
//! [`next`] takes the answers as `impl Fn(&str) -> Option<Decision>` rather than
//! as an [`Env`]: a cast keeps them under `cost:<key>` in an object's memory and
//! a frame under `ask:<pc>:<key>`, and a closure lets each caller say how its
//! own keys are spelled without this module knowing either.

use carddsl::amount::CounterKind;
use carddsl::cost::Cost;
use carddsl::selector::{ObjectSelector, PlayerSelector, Ref};

use crate::decision::{
    CARD, Choice, ChooseCardsRequest, ChooseModeRequest, ChoosePurpose, Decision, DecisionRequest,
    choice_for, object_in_id,
};
use crate::error::EngineError;
use crate::events::GameEvent;
use crate::frames::{Env, Scope};
use crate::layers;
use crate::mana::{ManaCost, ManaSource, plan_for};
use crate::state::{CardIndex, GameState, ManaPool, ObjectId, ObjectRef, PlayerId, Zone};

/// One part of a cost with every choice in it made: what will actually be paid.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Leaf {
    /// Mana, paid with the rest of the cost's mana in one plan.
    Mana(ManaCost),
    /// Tap the source.
    Tap,
    /// Sacrifice the source.
    SacrificeSource,
    /// Sacrifice these permanents, which the payer chose.
    Sacrifice(Vec<ObjectId>),
    /// Pay this much life.
    PayLife(u32),
    /// Discard these cards, which the payer chose.
    Discard(Vec<ObjectId>),
    /// Take counters of one kind off the source.
    RemoveCounters(CounterKind, u32),
    /// Take these counters off these permanents, which the payer chose.
    RemoveCountersFrom(Vec<(ObjectId, CounterKind)>),
    /// Move loyalty counters on the source, either way (CR 606.2).
    Loyalty(i32),
}

/// Where walking a cost got to.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Step {
    /// Every choice is made; this is what will be paid.
    Ready(Vec<Leaf>),
    /// The payer has to answer this first; the answer goes under `key`.
    Ask {
        /// Where in the cost the question was asked, e.g. `"0"` or `"0.1"`.
        key: String,
        /// The question.
        request: DecisionRequest,
    },
    /// It cannot be paid at all.
    Unpayable,
}

/// Who is paying, for what, and with which mana.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Payer<'a> {
    /// The card index.
    pub cards: &'a CardIndex,
    /// The game, before anything is paid.
    pub state: &'a GameState,
    /// The player paying.
    pub player: PlayerId,
    /// The permanent the cost belongs to, which `{T}` and "this" name.
    pub source: Option<ObjectId>,
    /// The spell being paid for, if this is a spell: it cannot pay for itself
    /// (it is not discarded for its own cost while it is still being priced in
    /// hand), and it is what a question about its costs is about.
    pub spell: Option<ObjectId>,
    /// The mana the rest of the payment needs and what can pay it, so that an
    /// alternative is only offered when the lands could pay for it as well.
    pub budget: &'a Budget<'a>,
}

/// The mana side of a payment: what else is being paid and with what.
#[derive(Debug, Clone)]
pub(crate) struct Budget<'a> {
    /// Mana owed besides this cost: the spell's own, or nothing.
    pub base: ManaCost,
    /// The chosen `{X}`.
    pub x: u32,
    /// The payer's floating mana.
    pub pool: ManaPool,
    /// What they could tap.
    pub sources: &'a [ManaSource],
}

impl Payer<'_> {
    /// The scope a cost's selectors and amounts are read in: "you" is the payer.
    const fn scope(&self) -> Scope {
        Scope::new(self.source, self.player)
    }
}

/// Walk a cost to its next question, or to the leaves it comes to.
///
/// `answer` looks an answer up by the key a question was asked under.
///
/// # Errors
///
/// [`EngineError::IllegalDecision`] for an answer that was not on offer, and
/// [`EngineError::InvalidCost`] for mana the engine cannot parse.
pub(crate) fn next(
    payer: &Payer,
    costs: &[Cost],
    answer: &impl Fn(&str) -> Option<Decision>,
) -> Result<Step, EngineError> {
    let mut leaves = Vec::new();
    for (index, cost) in costs.iter().enumerate() {
        match walk(payer, cost, &index.to_string(), answer, &mut leaves)? {
            None => {}
            Some(step) => return Ok(step),
        }
    }
    Ok(Step::Ready(leaves))
}

/// One atom of a cost: push its leaves, or stop with a question or a refusal.
fn walk(
    payer: &Payer,
    cost: &Cost,
    key: &str,
    answer: &impl Fn(&str) -> Option<Decision>,
    leaves: &mut Vec<Leaf>,
) -> Result<Option<Step>, EngineError> {
    let state = payer.state;
    let source = payer.source.filter(|id| state.object(*id).zone == Zone::Battlefield);
    let scope = payer.scope();
    let leaf = match cost {
        Cost::Mana(it) => Leaf::Mana(ManaCost::parse(&it.mana)?),
        Cost::Tap => match source {
            Some(id)
                if !state.object(id).tapped
                    && !layers::is_summoning_sick(payer.cards, state, id)? =>
            {
                Leaf::Tap
            }
            _ => return Ok(Some(Step::Unpayable)),
        },
        Cost::Sacrifice(it) => match (&it.what, &it.selector) {
            (Some(Ref::This), _) if source.is_some() => Leaf::SacrificeSource,
            (None, Some(selector)) => {
                let found = candidates(payer, selector, Zone::Battlefield)?;
                match choose(payer, &found, 1, key, ChoosePurpose::Sacrifice, answer)? {
                    Ok(chosen) => Leaf::Sacrifice(chosen),
                    Err(step) => return Ok(Some(step)),
                }
            }
            _ => return Ok(Some(Step::Unpayable)),
        },
        Cost::PayLife(it) => {
            let amount = crate::interpreter::eval_amount(
                payer.cards,
                state,
                scope,
                &Env::new(),
                &it.amount,
            )?;
            if state.player(payer.player).life <= amount {
                return Ok(Some(Step::Unpayable));
            }
            Leaf::PayLife(u32::try_from(amount.max(0)).unwrap_or(0))
        }
        Cost::Discard(it) => {
            let count =
                crate::interpreter::eval_count(payer.cards, state, scope, &Env::new(), &it.amount)?;
            let selector = it.selector.clone().unwrap_or_default();
            let found = candidates(payer, &selector, Zone::Hand)?;
            match choose(payer, &found, count, key, ChoosePurpose::Discard, answer)? {
                Ok(chosen) => Leaf::Discard(chosen),
                Err(step) => return Ok(Some(step)),
            }
        }
        Cost::RemoveCounters(it) => {
            let amount =
                crate::interpreter::eval_count(payer.cards, state, scope, &Env::new(), &it.amount)?;
            match source {
                Some(id)
                    if it.what == Ref::This
                        && state.object(id).counters(it.counter)
                            >= i32::try_from(amount).unwrap_or(i32::MAX) =>
                {
                    Leaf::RemoveCounters(it.counter, amount)
                }
                _ => return Ok(Some(Step::Unpayable)),
            }
        }
        Cost::RemoveCountersAmong(it) => {
            let amount =
                crate::interpreter::eval_count(payer.cards, state, scope, &Env::new(), &it.amount)?;
            let found = counters_among(payer, &it.selector, it.counter)?;
            match choose_counters(payer, &found, amount, key, answer)? {
                Ok(chosen) => Leaf::RemoveCountersFrom(chosen),
                Err(step) => return Ok(Some(step)),
            }
        }
        // CR 606.3: a planeswalker has to have the counters it spends.
        Cost::Loyalty(it) => match source {
            Some(id)
                if it.change >= 0
                    || state.object(id).counters(CounterKind::Loyalty) >= -it.change =>
            {
                Leaf::Loyalty(it.change)
            }
            _ => return Ok(Some(Step::Unpayable)),
        },
        Cost::OneOf(it) => return one_of(payer, &it.options, key, answer, leaves),
        // Neither has been a cost anything in the pool needs paid: an engine
        // that half-paid one would be worse than one that says it cannot.
        Cost::Untap | Cost::ExileFrom(_) => return Ok(Some(Step::Unpayable)),
    };
    leaves.push(leaf);
    Ok(None)
}

/// A `oneOf`: the alternatives that could be paid, which one the payer took,
/// and that one walked in turn.
fn one_of(
    payer: &Payer,
    options: &[Vec<Cost>],
    key: &str,
    answer: &impl Fn(&str) -> Option<Decision>,
    leaves: &mut Vec<Leaf>,
) -> Result<Option<Step>, EngineError> {
    let mut payable = Vec::new();
    for (index, option) in options.iter().enumerate() {
        if feasible(payer, option)? {
            payable.push(index);
        }
    }
    let chosen = match (payable.as_slice(), answer(key)) {
        ([], _) => return Ok(Some(Step::Unpayable)),
        // The protocol never asks a question with one answer.
        ([only], _) => *only,
        (_, Some(decision)) => option_in(&decision, &payable)?,
        (_, None) => {
            let options = payable
                .iter()
                .map(|index| Choice {
                    id: crate::cast::mode_id(*index),
                    text: describe(&options[*index]),
                })
                .collect();
            let state = payer.state;
            let source = payer
                .source
                .or(payer.spell)
                // No object at all: an id no object can have, never a real card's.
                .map_or(ObjectRef { id: ObjectId(u32::MAX), zcc: u32::MAX }, |id| {
                    state.object(id).reference()
                });
            let request = DecisionRequest::ChooseMode(ChooseModeRequest {
                player: payer.player,
                source,
                options,
                min: 1,
                max: 1,
            });
            return Ok(Some(Step::Ask { key: key.to_owned(), request }));
        }
    };
    for (index, part) in options[chosen].iter().enumerate() {
        let key = format!("{key}.{chosen}.{index}");
        if let Some(step) = walk(payer, part, &key, answer, leaves)? {
            return Ok(Some(step));
        }
    }
    Ok(None)
}

/// Whether this cost could be paid, together with the budget's base mana.
///
/// Tries every combination of `oneOf` alternatives, because the mana one of
/// them adds is what decides whether the lands can pay for it.
///
/// # Errors
///
/// [`EngineError::InvalidCost`] for mana the engine cannot parse.
pub(crate) fn feasible(payer: &Payer, costs: &[Cost]) -> Result<bool, EngineError> {
    if let Some(position) = costs.iter().position(|it| matches!(it, Cost::OneOf(_))) {
        let Cost::OneOf(it) = &costs[position] else { return Ok(false) };
        for option in &it.options {
            let mut expanded = costs[..position].to_vec();
            expanded.extend(option.iter().cloned());
            expanded.extend(costs[position + 1..].iter().cloned());
            if feasible(payer, &expanded)? {
                return Ok(true);
            }
        }
        return Ok(false);
    }
    // With no alternative left, every question is "which ones", and whether
    // there is an answer at all is already part of the walk: only the mana is
    // left to price, and a choice never changes how much of it there is.
    let budget = payer.budget;
    let mut mana = budget.base.clone();
    match next(payer, costs, &|_| None)? {
        Step::Unpayable => return Ok(false),
        Step::Ready(_) | Step::Ask { .. } => {
            for cost in costs {
                if let Cost::Mana(it) = cost {
                    mana.symbols.extend(ManaCost::parse(&it.mana)?.symbols);
                }
            }
        }
    }
    Ok(plan_for(budget.pool, budget.sources, &mana, budget.x).is_some())
}

/// A base mana cost with every mana leaf of a cost added to it.
#[must_use]
pub(crate) fn with_mana(base: &ManaCost, leaves: &[Leaf]) -> ManaCost {
    let mut total = base.clone();
    for leaf in leaves {
        if let Leaf::Mana(mana) = leaf {
            total.symbols.extend(mana.symbols.iter().copied());
        }
    }
    total
}

/// The payer's own objects in a zone that match a selector, minus the excluded.
fn candidates(
    payer: &Payer,
    selector: &ObjectSelector,
    zone: Zone,
) -> Result<Vec<ObjectId>, EngineError> {
    let selector = ObjectSelector {
        zone: Some(zone),
        controller: Some(PlayerSelector::You),
        ..selector.clone()
    };
    Ok(layers::matching(payer.cards, payer.state, payer.scope(), &selector)?
        .into_iter()
        .filter(|id| Some(*id) != payer.spell)
        .collect())
}

/// Pick `count` of the candidates: by the answer, by default when there is no
/// choice, or by asking.
///
/// The outer `Result` is the engine's; the inner one is "chosen" or "stop here
/// with this step".
fn choose(
    payer: &Payer,
    found: &[ObjectId],
    count: u32,
    key: &str,
    purpose: ChoosePurpose,
    answer: &impl Fn(&str) -> Option<Decision>,
) -> Result<Result<Vec<ObjectId>, Step>, EngineError> {
    let count = count as usize;
    if found.len() < count {
        return Ok(Err(Step::Unpayable));
    }
    if found.len() == count {
        return Ok(Ok(found.to_vec()));
    }
    let choices: Vec<Choice> =
        found.iter().map(|id| choice_for(payer.cards, payer.state, *id)).collect();
    let Some(decision) = answer(key) else {
        let wanted = u32::try_from(count).unwrap_or(u32::MAX);
        let request = DecisionRequest::ChooseCards(ChooseCardsRequest {
            player: payer.player,
            purpose,
            choices,
            min: wanted,
            max: wanted,
        });
        return Ok(Err(Step::Ask { key: key.to_owned(), request }));
    };
    let Decision::ChooseCards(it) = &decision else {
        return Err(EngineError::UnexpectedDecision { got: decision.kind().to_owned() });
    };
    let illegal = |reason: &str| EngineError::IllegalDecision {
        id: it.ids.join(","),
        reason: reason.to_owned(),
    };
    if it.ids.len() != count {
        return Err(illegal("choose exactly as many as the cost asks for"));
    }
    let mut chosen = Vec::with_capacity(count);
    for id in &it.ids {
        let object = object_in_id(id, CARD)
            .filter(|object| found.contains(object) && !chosen.contains(object))
            .ok_or_else(|| illegal("that is not one of the choices, or it is named twice"))?;
        chosen.push(object);
    }
    Ok(Ok(chosen))
}

/// Every counter on the payer's permanents matching a selector, one entry per
/// counter, in battlefield order: the list a `removeCountersAmong` question
/// offers, which is rebuilt the same way when the answer comes back.
fn counters_among(
    payer: &Payer,
    selector: &ObjectSelector,
    kind: Option<CounterKind>,
) -> Result<Vec<(ObjectId, CounterKind)>, EngineError> {
    let mut found = Vec::new();
    for id in candidates(payer, selector, Zone::Battlefield)? {
        for stack in &payer.state.object(id).counters {
            if kind.is_some_and(|it| it != stack.kind) {
                continue;
            }
            let count = usize::try_from(stack.count.max(0)).unwrap_or(0);
            found.extend(std::iter::repeat_n((id, stack.kind), count));
        }
    }
    Ok(found)
}

/// The id a counter is offered under: its place in [`counters_among`]'s list.
fn counter_id(index: usize) -> String {
    format!("counter:{index}")
}

/// Pick `count` of the counters: all of them when that is every one there is,
/// by the answer, or by asking.
fn choose_counters(
    payer: &Payer,
    found: &[(ObjectId, CounterKind)],
    count: u32,
    key: &str,
    answer: &impl Fn(&str) -> Option<Decision>,
) -> Result<Result<Vec<(ObjectId, CounterKind)>, Step>, EngineError> {
    let count = count as usize;
    if found.len() < count {
        return Ok(Err(Step::Unpayable));
    }
    // Every counter there is, or counters that are all alike: no choice to make.
    let first = found.first().copied();
    if found.len() == count || found.iter().all(|it| Some(*it) == first) {
        return Ok(Ok(found[..count].to_vec()));
    }
    let Some(decision) = answer(key) else {
        let choices = found
            .iter()
            .enumerate()
            .map(|(index, (id, kind))| Choice {
                id: counter_id(index),
                text: format!(
                    "a {} counter on {}",
                    kind.name(),
                    choice_for(payer.cards, payer.state, *id).text
                ),
            })
            .collect();
        let wanted = u32::try_from(count).unwrap_or(u32::MAX);
        let request = DecisionRequest::ChooseCards(ChooseCardsRequest {
            player: payer.player,
            purpose: ChoosePurpose::RemoveCounters,
            choices,
            min: wanted,
            max: wanted,
        });
        return Ok(Err(Step::Ask { key: key.to_owned(), request }));
    };
    let Decision::ChooseCards(it) = &decision else {
        return Err(EngineError::UnexpectedDecision { got: decision.kind().to_owned() });
    };
    let illegal = |reason: &str| EngineError::IllegalDecision {
        id: it.ids.join(","),
        reason: reason.to_owned(),
    };
    if it.ids.len() != count {
        return Err(illegal("choose exactly as many counters as the cost asks for"));
    }
    let mut taken: Vec<usize> = Vec::with_capacity(count);
    for id in &it.ids {
        let index = (0..found.len())
            .find(|index| counter_id(*index) == *id && !taken.contains(index))
            .ok_or_else(|| illegal("that is not one of the counters, or it is named twice"))?;
        taken.push(index);
    }
    Ok(Ok(taken.into_iter().map(|index| found[index]).collect()))
}

/// Read which alternative a `oneOf` answer named.
fn option_in(decision: &Decision, payable: &[usize]) -> Result<usize, EngineError> {
    let Decision::ChooseMode(it) = decision else {
        return Err(EngineError::UnexpectedDecision { got: decision.kind().to_owned() });
    };
    let chosen = match it.ids.as_slice() {
        [id] => id.strip_prefix(crate::cast::MODE_PREFIX).and_then(|it| it.parse::<usize>().ok()),
        _ => None,
    };
    chosen.filter(|index| payable.contains(index)).ok_or_else(|| EngineError::IllegalDecision {
        id: it.ids.join(","),
        reason: "choose exactly one of the costs offered".to_owned(),
    })
}

/// A cost the way a question shows it: "{3}{B}", "sacrifice a permanent".
#[must_use]
pub(crate) fn describe(costs: &[Cost]) -> String {
    let parts: Vec<String> = costs
        .iter()
        .map(|cost| match cost {
            Cost::Mana(it) => it.mana.clone(),
            Cost::Tap => "{T}".to_owned(),
            Cost::Untap => "{Q}".to_owned(),
            Cost::Sacrifice(it) if it.is_self() => "sacrifice this".to_owned(),
            Cost::Sacrifice(_) => "sacrifice a permanent".to_owned(),
            Cost::PayLife(_) => "life".to_owned(),
            Cost::Discard(_) => "discard".to_owned(),
            Cost::RemoveCounters(_) | Cost::RemoveCountersAmong(_) => "counters".to_owned(),
            Cost::ExileFrom(_) => "an exile".to_owned(),
            Cost::Loyalty(it) => format!("{:+} loyalty", it.change),
            Cost::OneOf(it) => {
                it.options.iter().map(|option| describe(option)).collect::<Vec<_>>().join(" or ")
            }
        })
        .collect();
    parts.join(", ")
}

/// Pay every leaf but the mana, which the caller has already paid with its plan.
pub(crate) fn pay(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
    source: Option<ObjectId>,
    leaves: &[Leaf],
) {
    use crate::interpreter::{add_counters, change_life, discard_card, remove_counters, sacrifice};
    for leaf in leaves {
        match leaf {
            Leaf::Mana(_) => {}
            Leaf::Tap => {
                if let Some(id) = source {
                    crate::events::set_tapped(cards, state, events, id, true);
                }
            }
            Leaf::SacrificeSource => {
                if let Some(id) = source {
                    sacrifice(cards, state, events, id);
                }
            }
            Leaf::Sacrifice(ids) => {
                for id in ids {
                    sacrifice(cards, state, events, *id);
                }
            }
            Leaf::PayLife(amount) => change_life(cards, state, events, player, *amount, false),
            Leaf::Discard(ids) => {
                for id in ids {
                    discard_card(cards, state, events, player, *id);
                }
            }
            Leaf::RemoveCounters(kind, amount) => {
                if let Some(id) = source {
                    remove_counters(cards, state, events, id, *kind, *amount);
                }
            }
            Leaf::RemoveCountersFrom(taken) => {
                for (id, kind) in taken {
                    remove_counters(cards, state, events, *id, *kind, 1);
                }
            }
            Leaf::Loyalty(change) => {
                let Some(id) = source else { continue };
                let amount = change.unsigned_abs();
                if *change >= 0 {
                    add_counters(cards, state, events, id, CounterKind::Loyalty, amount);
                } else {
                    remove_counters(cards, state, events, id, CounterKind::Loyalty, amount);
                }
            }
        }
    }
}
