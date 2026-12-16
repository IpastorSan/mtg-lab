//! What the engine asks a player, and what a player may answer.
//!
//! Every question is a [`DecisionRequest`] and every answer a [`Decision`], and
//! the pair is the **only** way a player affects a game. There is no callback and
//! no agent trait in this crate: the engine returns a request as data and is
//! handed an answer as data, which is what lets a pilot be a Rust function, an
//! LLM behind a JSON-RPC bridge, or a line in a replay file, with the engine
//! unable to tell the difference.
//!
//! # Every choice is a string id
//!
//! An option is `{ id, text }`, where the id is stable and human-readable —
//! `"pass"`, `"land:17"`, `"cast:42"`, `"activate:42:1"`, `"keep"` — and `text`
//! is for a renderer and for a model to read. Ids are what an answer names, so:
//!
//! - a model answers with a flat string, never a nested object (the mage-bench
//!   lesson: nested JSON is where small models fall over);
//! - an illegal id is [`crate::EngineError::IllegalDecision`] carrying the id
//!   back, never a guess and never a panic;
//! - a replay is a list of strings, and stays readable in a diff.
//!
//! # All the kinds exist, few are asked yet
//!
//! Every kind `docs/plan.md` lists is declared here, because the shape of the
//! wire protocol and of the TypeScript client is generated from these types and
//! should not change under them milestone by milestone. What is *produced* so
//! far: priority, the mulligan and the London bottoming (MTG-15), targets, modes
//! and paying by hand (MTG-16), and the combat three (MTG-17). `arrangeCards`,
//! `yesNo` and `orderTriggers` wait for M2.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::state::{CardIndex, GameState, ObjectId, ObjectRef, PlayerId};

/// One thing a player may choose, and how to describe it.
///
/// The `{ id, text }` pair every list of choices is made of: the id is what an
/// answer names, the text is what a renderer or a model reads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    /// The stable id an answer names.
    pub id: String,
    /// A line a renderer or a model reads, e.g. `"Play Forest"`.
    pub text: String,
}

/// What kind of action an option on a priority request is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ActionKind {
    /// Pass priority.
    Pass,
    /// Play a land, which is a special action and uses no stack (CR 116.2a).
    Land,
    /// Cast a spell.
    Cast,
    /// Activate an ability.
    Activate,
}

/// When an action may be taken.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Timing {
    /// Only with an empty stack, in your own main phase.
    Sorcery,
    /// Any time you have priority.
    Instant,
}

/// One thing a player may do with priority.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ActionOption {
    /// The stable id an answer names, e.g. `"land:17"`.
    pub id: String,
    /// A line a renderer or a model reads.
    pub text: String,
    /// What sort of action it is.
    pub kind: ActionKind,
    /// The object it would play, cast or activate; absent for `pass`.
    pub object: Option<ObjectId>,
    /// Its mana cost as printed, when it has one.
    pub cost: Option<String>,
    /// Whether taking it will ask for targets next.
    pub needs_targets: bool,
    /// When it may be taken.
    pub timing: Timing,
}

/// A question the engine is waiting on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DecisionRequest {
    /// You have priority: act or pass.
    Priority(PriorityRequest),
    /// Declare attackers (MTG-17).
    DeclareAttackers(DeclareAttackersRequest),
    /// Declare blockers (MTG-17).
    DeclareBlockers(DeclareBlockersRequest),
    /// Divide an attacker's combat damage among its blockers (MTG-17).
    AssignCombatDamage(AssignCombatDamageRequest),
    /// Choose the targets of a spell or ability (MTG-16).
    ChooseTargets(ChooseTargetsRequest),
    /// Choose which modes a modal spell uses (MTG-16).
    ChooseMode(ChooseModeRequest),
    /// Choose a value for `{X}` (MTG-16).
    ChooseX(ChooseXRequest),
    /// Choose whether to pay an optional additional cost, such as kicker (MTG-16).
    PayAdditional(PayAdditionalRequest),
    /// Pay a mana cost by hand, when the auto-tapper was declined or failed (MTG-16).
    PayMana(PayManaRequest),
    /// Choose cards from a set: discard, sacrifice, search, reveal (MTG-16/M2).
    ChooseCards(ChooseCardsRequest),
    /// Put a set of cards in an order: scry, surveil, stack order (M2).
    ArrangeCards(ArrangeCardsRequest),
    /// Answer a yes/no question, usually a `may` (M2).
    YesNo(YesNoRequest),
    /// Put several of your triggers on the stack in an order (M2).
    OrderTriggers(OrderTriggersRequest),
    /// Keep this opening hand or take a mulligan (CR 103.5).
    Mulligan(MulliganRequest),
    /// Put cards from your hand on the bottom of your library (the London tax).
    BottomCards(BottomCardsRequest),
}

impl DecisionRequest {
    /// Who is being asked.
    #[must_use]
    pub const fn player(&self) -> PlayerId {
        match self {
            Self::Priority(it) => it.player,
            Self::DeclareAttackers(it) => it.player,
            Self::DeclareBlockers(it) => it.player,
            Self::AssignCombatDamage(it) => it.player,
            Self::ChooseTargets(it) => it.player,
            Self::ChooseMode(it) => it.player,
            Self::ChooseX(it) => it.player,
            Self::PayAdditional(it) => it.player,
            Self::PayMana(it) => it.player,
            Self::ChooseCards(it) => it.player,
            Self::ArrangeCards(it) => it.player,
            Self::YesNo(it) => it.player,
            Self::OrderTriggers(it) => it.player,
            Self::Mulligan(it) => it.player,
            Self::BottomCards(it) => it.player,
        }
    }

    /// The wire name of this kind, as it appears in errors and logs.
    #[must_use]
    pub const fn kind(&self) -> &'static str {
        match self {
            Self::Priority(_) => "priority",
            Self::DeclareAttackers(_) => "declareAttackers",
            Self::DeclareBlockers(_) => "declareBlockers",
            Self::AssignCombatDamage(_) => "assignCombatDamage",
            Self::ChooseTargets(_) => "chooseTargets",
            Self::ChooseMode(_) => "chooseMode",
            Self::ChooseX(_) => "chooseX",
            Self::PayAdditional(_) => "payAdditional",
            Self::PayMana(_) => "payMana",
            Self::ChooseCards(_) => "chooseCards",
            Self::ArrangeCards(_) => "arrangeCards",
            Self::YesNo(_) => "yesNo",
            Self::OrderTriggers(_) => "orderTriggers",
            Self::Mulligan(_) => "mulligan",
            Self::BottomCards(_) => "bottomCards",
        }
    }
}

/// You have priority: act or pass.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PriorityRequest {
    /// Who is being asked.
    pub player: PlayerId,
    /// Everything they may do, `pass` always among them.
    pub options: Vec<ActionOption>,
}

/// Declare attackers (CR 508.1).
///
/// The request carries the answer: every creature that may legally attack, and
/// for each of them everyone it may legally attack. A pilot never has to know
/// what defender, summoning sickness or an aura do — and the engine is bound by
/// what it offered, because [`crate::advance::legality_of`] checks an answer
/// against this list and nothing else.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeclareAttackersRequest {
    /// Who is being asked.
    pub player: PlayerId,
    /// One entry per creature that could attack; attacking with none is legal.
    pub candidates: Vec<AttackerOption>,
}

/// One creature that could attack, and who it could attack (CR 508.1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AttackerOption {
    /// The creature, as `"card:<id>"`.
    pub attacker: Choice,
    /// Who it may attack, as `"player:<seat>"`.
    pub defenders: Vec<Choice>,
    /// Whether it *must* attack if it can (CR 508.1d).
    ///
    /// On the request rather than left to the engine to enforce silently: a
    /// pilot that can see the requirement can satisfy it, and a pilot that
    /// ignores it is told which creature it forgot.
    #[serde(default)]
    pub must_attack: bool,
}

/// Declare blockers (CR 509.1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeclareBlockersRequest {
    /// Who is being asked.
    pub player: PlayerId,
    /// One entry per attacking creature; blocking with nothing is legal.
    pub attackers: Vec<BlockerOption>,
}

/// One attacking creature and what may block it (CR 509.1b).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BlockerOption {
    /// The attacker, as `"card:<id>"`.
    pub attacker: Choice,
    /// The creatures that may block it, as `"card:<id>"`; evasion has already
    /// been applied, so anything listed here is a legal block.
    pub blockers: Vec<Choice>,
    /// How many creatures must block it together if any do — two for menace
    /// (CR 702.110b), one otherwise.
    pub min_blockers: u32,
}

/// Divide one creature's combat damage (CR 510.1c).
///
/// Only asked when the division is a real choice: two or more blockers, or
/// trample. One blocker and no trample is assigned everything without anybody
/// being asked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AssignCombatDamageRequest {
    /// Who is being asked.
    pub player: PlayerId,
    /// The creature dealing the damage, as `"card:<id>"`.
    pub attacker: Choice,
    /// How much damage there is to divide; the answer must use all of it.
    pub amount: u32,
    /// Everything blocking it, and what counts as lethal damage on each.
    pub blockers: Vec<DamageOption>,
    /// The player the excess may be assigned to, when the attacker has trample
    /// (CR 702.19b), as `"player:<seat>"`; absent when it has not.
    pub trample_to: Option<Choice>,
}

/// One creature combat damage may be assigned to (CR 510.1c).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DamageOption {
    /// The creature, as `"card:<id>"`.
    pub object: Choice,
    /// What counts as lethal damage on it right now: its remaining toughness,
    /// or 1 if the damage comes from a source with deathtouch (CR 702.2b).
    /// Only trample has to respect this — without it the division is free.
    pub lethal: u32,
}

/// Choose the targets of a spell or ability (MTG-16).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ChooseTargetsRequest {
    /// Who is being asked.
    pub player: PlayerId,
    /// What is asking.
    pub source: ObjectRef,
    /// Which of the source's target slots this is.
    pub index: u32,
    /// The legal choices.
    pub legal: Vec<Choice>,
    /// How many must be chosen, at least.
    pub min: u32,
    /// How many may be chosen, at most.
    pub max: u32,
}

/// Choose which modes a modal spell uses (MTG-16).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ChooseModeRequest {
    /// Who is being asked.
    pub player: PlayerId,
    /// What is asking.
    pub source: ObjectRef,
    /// The modes.
    pub options: Vec<Choice>,
    /// How many must be chosen, at least.
    pub min: u32,
    /// How many may be chosen, at most.
    pub max: u32,
}

/// Choose a value for `{X}` (MTG-16).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ChooseXRequest {
    /// Who is being asked.
    pub player: PlayerId,
    /// What is asking.
    pub source: ObjectRef,
    /// The smallest legal value.
    pub min: u32,
    /// The largest value they can pay for.
    pub max: u32,
}

/// Choose whether to pay an optional additional cost (MTG-16).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PayAdditionalRequest {
    /// Who is being asked.
    pub player: PlayerId,
    /// What is asking.
    pub source: ObjectRef,
    /// The costs on offer, e.g. a kicker.
    pub options: Vec<Choice>,
}

/// Pay a mana cost by hand (MTG-16).
///
/// The request carries its answers, like every other one: `plans` are complete
/// payments, each a set of `options` that pays `remaining`, found by the same
/// solver the auto-tapper uses and checked by the same function payment uses
/// ([`crate::mana::plans_for`]). Which mana abilities cover a cost is
/// arithmetic, so a pilot picks a whole plan rather than assembling one, and an
/// answer copied out of `plans` is one the engine cannot refuse.
///
/// The answer is still a list of ids, so the engine also takes any other set of
/// `options` that pays — a scenario's `decide` step names lands that way — and
/// refuses a set that does not, or that names one permanent twice.
///
/// `plans` is never empty: when no set of the abilities on offer pays the cost,
/// the engine does not ask.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PayManaRequest {
    /// Who is being asked.
    pub player: PlayerId,
    /// What is being paid for.
    pub source: ObjectRef,
    /// What the mana abilities still have to pay, in Scryfall symbol notation:
    /// the cost less what the mana floating in this player's pool covers, since
    /// floating mana pays first and needs no answer. The pool itself is on the
    /// view, as [`crate::view::PlayerSummary::pool`].
    pub remaining: String,
    /// The mana abilities they could activate.
    pub options: Vec<Choice>,
    /// Complete payments to choose from, each the ids out of `options` to
    /// activate; at most [`crate::mana::MAX_PLANS`] of them.
    ///
    /// The first is the payment the auto-tapper would have made, when it found
    /// one; the rest tap no permanent the payment does not need, one plan per
    /// set of permanents, fewest sacrifices and fewest taps first.
    pub plans: Vec<Vec<String>>,
}

impl PayManaRequest {
    /// The first plan: the auto-tapper's payment when it found one, and the
    /// answer every pilot with no opinion about which lands to tap gives.
    ///
    /// Empty only for a request the engine never sends — `plans` always has
    /// one — and then an empty answer, which it refuses.
    #[must_use]
    pub fn first_plan(&self) -> &[String] {
        self.plans.first().map_or(&[], Vec::as_slice)
    }
}

/// Why a player is being asked to pick cards.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ChoosePurpose {
    /// Discard them.
    Discard,
    /// Sacrifice them.
    Sacrifice,
    /// Find them in a library.
    Search,
    /// Reveal them.
    Reveal,
    /// Return them to a zone.
    Return,
    /// Exile them.
    Exile,
    /// Take these counters off the permanents they are on, one choice per
    /// counter, to pay a cost.
    RemoveCounters,
    /// Put them in a pile of their own, apart from the rest of the cards
    /// looked at: the face-down pile, when one of the two is face down.
    Pile,
}

/// Choose cards from a set (MTG-16/M2).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ChooseCardsRequest {
    /// Who is being asked.
    pub player: PlayerId,
    /// Why.
    pub purpose: ChoosePurpose,
    /// What they may choose from.
    pub choices: Vec<Choice>,
    /// How many must be chosen, at least.
    pub min: u32,
    /// How many may be chosen, at most.
    pub max: u32,
}

/// What an arrangement is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ArrangePurpose {
    /// Scry: keep on top or put on the bottom.
    Scry,
    /// Surveil: keep on top or put in the graveyard.
    Surveil,
    /// Put these cards back in an order.
    Order,
}

/// Put a set of cards in an order (M2).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ArrangeCardsRequest {
    /// Who is being asked.
    pub player: PlayerId,
    /// What the arrangement is for.
    pub purpose: ArrangePurpose,
    /// The cards being arranged, as they are now.
    pub cards: Vec<Choice>,
}

/// Answer a yes/no question (M2).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct YesNoRequest {
    /// Who is being asked.
    pub player: PlayerId,
    /// What is asking, when something is.
    pub source: Option<ObjectRef>,
    /// The question, as a renderer would show it.
    pub question: String,
}

/// Put several of your triggers on the stack in an order (M2).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct OrderTriggersRequest {
    /// Who is being asked.
    pub player: PlayerId,
    /// The triggers, in the order they went off.
    pub triggers: Vec<Choice>,
}

/// Keep this opening hand or take a mulligan.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MulliganRequest {
    /// Who is being asked.
    pub player: PlayerId,
    /// How many mulligans they have already taken.
    pub taken: u32,
    /// How many cards they would end up keeping if they mulligan now; `None`
    /// when there is no mulligan left to take.
    ///
    /// The London mulligan draws a fresh seven every time and taxes the *keep*
    /// (CR 103.5), so "how many have I taken" and "how big will my hand be" are
    /// two different numbers and only the engine knows the second one — it is
    /// the starting hand size less the mulligans, and the starting hand size is
    /// a dial ([`crate::state::GameRules`]). A renderer working it out from
    /// `taken` and a hard-coded seven is a prompt describing a different game
    /// from the one being played.
    pub down_to: Option<u32>,
    /// The hand they are looking at.
    pub hand: Vec<Choice>,
    /// `keep`, and `mulligan` while one is left to take.
    pub options: Vec<Choice>,
}

/// Put cards from your hand on the bottom of your library.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BottomCardsRequest {
    /// Who is being asked.
    pub player: PlayerId,
    /// Exactly how many cards they must put back.
    pub count: u32,
    /// Their hand.
    pub choices: Vec<Choice>,
}

/// What a player answers with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Decision {
    /// Take one of the actions offered, or `pass`.
    Priority(OptionDecision),
    /// Attack with these creatures (MTG-17).
    DeclareAttackers(DeclareAttackersDecision),
    /// Block like this (MTG-17).
    DeclareBlockers(DeclareBlockersDecision),
    /// Divide combat damage like this (MTG-17).
    AssignCombatDamage(AssignCombatDamageDecision),
    /// Target these (MTG-16).
    ChooseTargets(IdsDecision),
    /// Use these modes (MTG-16).
    ChooseMode(IdsDecision),
    /// `{X}` is this (MTG-16).
    ChooseX(ChooseXDecision),
    /// Pay this additional cost, or none (MTG-16).
    PayAdditional(IdsDecision),
    /// Pay mana like this (MTG-16).
    PayMana(IdsDecision),
    /// These cards (MTG-16/M2).
    ChooseCards(IdsDecision),
    /// In this order (M2).
    ArrangeCards(ArrangeCardsDecision),
    /// Yes or no (M2).
    YesNo(YesNoDecision),
    /// Triggers in this order (M2).
    OrderTriggers(IdsDecision),
    /// Keep or mulligan.
    Mulligan(OptionDecision),
    /// These cards go on the bottom.
    BottomCards(IdsDecision),
}

impl Decision {
    /// The wire name of this kind, as it appears in errors and logs.
    #[must_use]
    pub const fn kind(&self) -> &'static str {
        match self {
            Self::Priority(_) => "priority",
            Self::DeclareAttackers(_) => "declareAttackers",
            Self::DeclareBlockers(_) => "declareBlockers",
            Self::AssignCombatDamage(_) => "assignCombatDamage",
            Self::ChooseTargets(_) => "chooseTargets",
            Self::ChooseMode(_) => "chooseMode",
            Self::ChooseX(_) => "chooseX",
            Self::PayAdditional(_) => "payAdditional",
            Self::PayMana(_) => "payMana",
            Self::ChooseCards(_) => "chooseCards",
            Self::ArrangeCards(_) => "arrangeCards",
            Self::YesNo(_) => "yesNo",
            Self::OrderTriggers(_) => "orderTriggers",
            Self::Mulligan(_) => "mulligan",
            Self::BottomCards(_) => "bottomCards",
        }
    }

    /// Take one of the actions a priority request offered.
    #[must_use]
    pub fn priority(option: &str) -> Self {
        Self::Priority(OptionDecision { option: option.to_owned() })
    }

    /// Answer a mulligan request with `"keep"` or `"mulligan"`.
    #[must_use]
    pub fn mulligan(option: &str) -> Self {
        Self::Mulligan(OptionDecision { option: option.to_owned() })
    }

    /// Answer a bottom-cards request with the card ids to put back.
    #[must_use]
    pub fn bottom_cards(ids: &[String]) -> Self {
        Self::BottomCards(IdsDecision { ids: ids.to_vec() })
    }

    /// Target these, in the order the request asked for them.
    #[must_use]
    pub fn choose_targets(ids: &[String]) -> Self {
        Self::ChooseTargets(IdsDecision { ids: ids.to_vec() })
    }

    /// Activate these mana abilities to pay a cost by hand.
    #[must_use]
    pub fn pay_mana(ids: &[String]) -> Self {
        Self::PayMana(IdsDecision { ids: ids.to_vec() })
    }

    /// Choose these cards — to discard, to sacrifice, to find.
    #[must_use]
    pub fn choose_cards(ids: &[String]) -> Self {
        Self::ChooseCards(IdsDecision { ids: ids.to_vec() })
    }

    /// `{X}` is this.
    #[must_use]
    pub const fn choose_x(value: u32) -> Self {
        Self::ChooseX(ChooseXDecision { value })
    }

    /// Attack with these creatures, each against the player it names.
    #[must_use]
    pub fn declare_attackers(attacks: &[(ObjectId, PlayerId)]) -> Self {
        let attackers = attacks
            .iter()
            .map(|(attacker, defender)| AttackerChoice {
                attacker: card_id(*attacker),
                defender: player_choice_id(*defender),
            })
            .collect();
        Self::DeclareAttackers(DeclareAttackersDecision { attackers })
    }

    /// Block like this: each blocker against the attacker it blocks.
    #[must_use]
    pub fn declare_blockers(blocks: &[(ObjectId, ObjectId)]) -> Self {
        let blocks = blocks
            .iter()
            .map(|(blocker, attacker)| BlockerChoice {
                blocker: card_id(*blocker),
                attacker: card_id(*attacker),
            })
            .collect();
        Self::DeclareBlockers(DeclareBlockersDecision { blocks })
    }

    /// Divide combat damage like this, naming each recipient by its option id.
    #[must_use]
    pub fn assign_combat_damage(assignments: &[(String, u32)]) -> Self {
        let assignments = assignments
            .iter()
            .map(|(object, amount)| DamageAssignment { object: object.clone(), amount: *amount })
            .collect();
        Self::AssignCombatDamage(AssignCombatDamageDecision { assignments })
    }
}

/// One option id, chosen from the ones a request offered.
///
/// Shared by `priority` and `mulligan` for the same reason [`IdsDecision`] is
/// shared: they differ in what the engine does with the id, never in the shape
/// of the answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct OptionDecision {
    /// The id of the option taken.
    pub option: String,
}

/// A list of option ids, in the order they were chosen.
///
/// One struct for every decision that is "these ids, in this order": choosing
/// targets, modes, cards to discard, cards to bottom. They differ in what the
/// engine does with the list, never in its shape, and one type means one
/// validator.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct IdsDecision {
    /// The chosen ids, in order.
    pub ids: Vec<String>,
}

/// Attack with these creatures (CR 508.1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeclareAttackersDecision {
    /// One entry per attacking creature; an empty list attacks with nothing.
    pub attackers: Vec<AttackerChoice>,
}

/// One creature attacking one defender (MTG-17).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AttackerChoice {
    /// The id of the attacking creature, as the request offered it.
    pub attacker: String,
    /// The id of who it attacks.
    pub defender: String,
}

/// Block like this (MTG-17).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeclareBlockersDecision {
    /// One entry per blocking creature.
    pub blocks: Vec<BlockerChoice>,
}

/// One creature blocking one attacker (MTG-17).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BlockerChoice {
    /// The id of the blocking creature.
    pub blocker: String,
    /// The id of the attacker it blocks.
    pub attacker: String,
}

/// Divide combat damage like this (MTG-17).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AssignCombatDamageDecision {
    /// How much damage each blocker is assigned, in the request's order.
    pub assignments: Vec<DamageAssignment>,
}

/// How much damage one creature is assigned (MTG-17).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DamageAssignment {
    /// The id of the creature being assigned damage.
    pub object: String,
    /// How much.
    pub amount: u32,
}

/// `{X}` is this (MTG-16).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ChooseXDecision {
    /// The chosen value.
    pub value: u32,
}

/// Cards in this order (M2).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ArrangeCardsDecision {
    /// The ids that stay on top, topmost first.
    pub top: Vec<String>,
    /// The ids that go elsewhere — the bottom of the library, or the graveyard.
    pub rest: Vec<String>,
}

/// Yes or no (M2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct YesNoDecision {
    /// The answer.
    pub yes: bool,
}

/// The option id for passing priority.
pub const PASS: &str = "pass";

/// The option id for keeping an opening hand.
pub const KEEP: &str = "keep";

/// The option id for taking a mulligan.
pub const MULLIGAN: &str = "mulligan";

/// The id prefix of a card in a hand or a list to choose from.
pub const CARD: &str = "card";

/// The id prefix of a land drop.
pub const LAND: &str = "land";

/// The id prefix of a player among a list of choices, e.g. a target.
pub const PLAYER: &str = "player";

/// The suffix on a `cast:` id that declines the auto-tapper (MTG-16).
///
/// `cast:17` lets the engine pick the lands; `cast:17:manual` asks to be handed
/// a [`DecisionRequest::PayMana`] and choose them by hand.
pub const CHOOSE_MANUALLY: &str = "manual";

/// The id prefix of casting a spell (MTG-16).
pub const CAST: &str = "cast";

/// The id prefix of activating an ability (MTG-16).
pub const ACTIVATE: &str = "activate";

/// The option id of an object under one of the prefixes above.
#[must_use]
pub fn object_id(prefix: &str, object: ObjectId) -> String {
    format!("{prefix}:{}", object.0)
}

/// The option id of a card, as hands and choice lists spell it.
#[must_use]
pub fn card_id(object: ObjectId) -> String {
    object_id(CARD, object)
}

/// The option id for playing a land from hand.
#[must_use]
pub fn land_id(object: ObjectId) -> String {
    object_id(LAND, object)
}

/// The option id for casting a spell from hand (MTG-16).
#[must_use]
pub fn cast_id(object: ObjectId) -> String {
    object_id(CAST, object)
}

/// The option id for activating an object's nth ability (MTG-16).
#[must_use]
pub fn activate_id(object: ObjectId, ability: usize) -> String {
    format!("{ACTIVATE}:{}:{ability}", object.0)
}

/// The option id for tapping a mana ability that makes this mana.
///
/// `activate:11:0:G`, with a fourth segment [`activate_id`] does not have,
/// because one printed ability can be several offers: "add one mana of any
/// color" is five, and `mana_abilities` returns five entries that all say
/// `index: 0`. An id naming only the ability would therefore mean five things
/// at once — the engine would offer a payment in red and read the answer back
/// as white, then refuse it as not paying the cost. The mana is in the id so
/// that one id resolves to one thing in both directions.
#[must_use]
pub fn mana_ability_id(object: ObjectId, ability: usize, produces: &str) -> String {
    format!("{ACTIVATE}:{}:{ability}:{produces}", object.0)
}

/// Read an id [`mana_ability_id`] wrote: the object, the ability, the mana.
///
/// `None` for anything else, which is the caller's cue to raise
/// [`crate::EngineError::IllegalDecision`].
#[must_use]
pub fn mana_ability_in_id(id: &str) -> Option<(ObjectId, usize, &str)> {
    let rest = id.strip_prefix(ACTIVATE)?.strip_prefix(':')?;
    let (object, rest) = rest.split_once(':')?;
    let (ability, produces) = rest.split_once(':')?;
    Some((ObjectId(object.parse().ok()?), ability.parse().ok()?, produces))
}

/// The option id of a player, as a target list spells it.
#[must_use]
pub fn player_choice_id(player: PlayerId) -> String {
    format!("{PLAYER}:{}", player.0)
}

/// Read the player out of a `"player:<seat>"` id.
#[must_use]
pub fn player_in_id(id: &str) -> Option<PlayerId> {
    id.strip_prefix(PLAYER)?.strip_prefix(':')?.parse().ok().map(PlayerId)
}

/// One object as a choice a player can name, labelled with the card's name.
///
/// Every list a pilot reads — a hand to discard from, the legal targets of a
/// spell, the creatures that may attack — goes through here, so a model never
/// sees `fixture:grizzly-bears` in one question and `Grizzly Bears` in the next.
#[must_use]
pub fn choice_for(cards: &CardIndex, state: &GameState, id: ObjectId) -> Choice {
    let key = &state.object(id).card;
    let text = cards.get(key).map_or_else(|| key.clone(), |card| card.name.clone());
    Choice { id: card_id(id), text }
}

/// One player as a choice, labelled the way a renderer would show them.
///
/// The other half of [`choice_for`]: a question that offers a player — who to
/// attack, who to target — names them the same way everywhere.
#[must_use]
pub fn player_choice(state: &GameState, player: PlayerId) -> Choice {
    Choice { id: player_choice_id(player), text: state.player(player).name.clone() }
}

/// Read the object out of an id of the form `"<prefix>:<id>"`.
///
/// Returns `None` for an id with the wrong prefix or a number that is not one,
/// which is the caller's cue to raise
/// [`crate::EngineError::IllegalDecision`] — the engine never guesses what a
/// malformed id meant.
#[must_use]
pub fn object_in_id(id: &str, prefix: &str) -> Option<ObjectId> {
    let rest = id.strip_prefix(prefix)?.strip_prefix(':')?;
    rest.parse().ok().map(ObjectId)
}

#[cfg(test)]
mod tests {
    use super::{Decision, ObjectId, card_id, land_id, object_in_id};

    #[test]
    fn an_id_names_its_object() {
        assert_eq!(land_id(ObjectId(17)), "land:17");
        assert_eq!(object_in_id("land:17", "land"), Some(ObjectId(17)));
        assert_eq!(object_in_id(&card_id(ObjectId(3)), "card"), Some(ObjectId(3)));
    }

    #[test]
    fn a_malformed_id_is_not_guessed_at() {
        assert_eq!(object_in_id("land:", "land"), None);
        assert_eq!(object_in_id("land:seventeen", "land"), None);
        assert_eq!(object_in_id("cast:17", "land"), None);
        assert_eq!(object_in_id("pass", "land"), None);
    }

    #[test]
    fn a_decision_survives_a_round_trip_as_its_wire_kind() {
        let decision = Decision::priority("land:17");
        let json = serde_json::to_string(&decision).expect("a decision serialises");
        assert!(json.contains("\"kind\":\"priority\""), "{json}");
        assert_eq!(serde_json::from_str::<Decision>(&json).expect("and back"), decision);
    }
}
