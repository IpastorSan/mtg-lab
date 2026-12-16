//! Casting a spell, activating an ability, and what happens when one resolves.
//!
//! CR 601 is a sequence of steps with a question in most of them, so casting is
//! the first thing in this engine that cannot be one function call: the game has
//! to stop, ask, and pick up where it left off. [`Casting`] is that bookmark —
//! plain data on the state, like everything else here — and
//! [`advance_casting`] is the loop that walks it forward one step per answer:
//!
//! ```text
//! announce (card → stack) → {X} → targets → costs → cast
//! ```
//!
//! # Why not a frame?
//!
//! [`crate::frames`] parks *resolutions*, and its unit of work is a DSL effect.
//! Casting is not a program in the DSL: its steps are rules, not verbs, and the
//! thing being built is a stack object rather than a sequence of effects. Two
//! small machines that each say what they are beat one machine with a mode flag
//! — and they never run at the same time, because a cast finishes before the
//! spell it announced can resolve.
//!
//! # Targets live on the stack object
//!
//! What a spell chose is written into the stack object's
//! [`memory`](crate::state::GameObject::memory) under `target:0`, `target:1`, …
//! and copied into the frame's environment when it resolves, which is how
//! [`carddsl::selector::Ref::Target`] finds something to point at. Keeping them
//! on the object rather than in a side table is what makes CR 608.2b free: the
//! targets are [`ObjectRef`]s, and a target that has changed zones stops
//! resolving on its own (CR 400.7).
//!
//! # Triggers come through here too
//!
//! A triggered ability is put on the stack by the same machine, with
//! [`begin_trigger`] rather than [`begin`] as the door: it is a stack object
//! that chooses targets (CR 603.3d) and then simply *is* on the stack, because
//! nobody pays for a trigger. That is what [`Casting::trigger`] is — the two
//! stages a trigger skips — and it is worth a flag rather than a second machine,
//! because everything else about going on the stack is identical.
//!
//! # What this casts
//!
//! Instants, sorceries and permanents, with targets and with an optional
//! additional cost (kicker), paid with the auto-tapper (see [`crate::mana`]) or
//! by hand; and activated abilities, including the ones the engine writes itself
//! for a keyword (see [`crate::keywords`]).
//!
//! # Modes come first
//!
//! A modal spell or ability chooses its modes before anything else (CR 601.2b,
//! 603.3c), and only the chosen modes ask for targets. The choice is written into
//! the stack object's memory as `mode:0`, `mode:1`, … in printed order, and the
//! chosen modes' targets are stored end to end as ordinary `target:n` keys, so
//! the target loop and the fizzle check need not know a spell was modal
//! ([`chosen_specs`]). Only resolution does: it runs each mode in its own frame
//! with its own targets numbered from zero again (`push_mode_frames`).

use carddsl::ability::{Ability, Modal};
use carddsl::ability::{ActivationLimit, LimitPeriod};
use carddsl::card::{CardDef, CardType};
use carddsl::cost::Cost;
use carddsl::keyword::Keyword;
use carddsl::selector::{ObjectSelector, ObjectTarget, TargetSpec};
use serde::{Deserialize, Serialize};

use crate::decision::{
    ACTIVATE, ActionKind, ActionOption, CAST, CHOOSE_MANUALLY, Choice, ChooseModeRequest,
    ChooseTargetsRequest, ChooseXRequest, Decision, DecisionRequest, PayAdditionalRequest,
    PayManaRequest, Timing, activate_id, card_id, cast_id, choice_for, mana_ability_id,
    mana_ability_in_id, object_in_id, player_choice_id, player_in_id,
};
use crate::error::EngineError;
use crate::events::{self, GameEvent};
use crate::frames::{Env, EnvValue, FLASHBACK_KEY, Frame, KICKED_KEY, Scope, X_KEY, target_key};
use crate::interpreter::{eval_condition, is_permanent};
use crate::keywords::abilities_of;
use crate::mana::{
    ManaCost, ManaPlan, ManaSource, ManaSymbol, ManaTap, admitted, every_mana_source, letters,
    mana_abilities, mana_sources, mana_sources_for, pay_with, plan_for, plan_ids, plans_for, spend,
    symbols,
};
use crate::state::{
    CardIndex, GameState, ManaPool, ObjectId, ObjectRef, Pending, PlayerId, QueuedTrigger, Zone,
};
use crate::{costs, layers, sba};

/// A cast or an activation that has been announced but is not finished.
///
/// One at a time: CR 601 does not let a player start casting something in the
/// middle of casting something else.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "four independent facts CR 601.2 announces, not a state machine in disguise"
)]
pub struct Casting {
    /// Who is casting or activating.
    pub player: PlayerId,
    /// The spell or ability on the stack.
    pub object: ObjectId,
    /// Which of the card's abilities is being activated; `None` for a spell.
    pub ability: Option<usize>,
    /// Where the procedure has got to.
    pub stage: CastStage,
    /// The value chosen for `{X}`.
    pub x: u32,
    /// Whether the player asked to choose their own mana.
    pub manual: bool,
    /// Whether an optional additional cost was taken (CR 601.2b).
    #[serde(default)]
    pub kicked: bool,
    /// How much a static ability changes the cost by, in generic mana.
    ///
    /// Worked out once, as the spell is announced, because the card is in hand
    /// then and a cost-modifying selector is written about the card it applies
    /// to — once it is on the stack it is somewhere else (CR 601.2f).
    #[serde(default)]
    pub cost_delta: i32,
    /// Whether this is a triggered ability rather than something anybody did.
    #[serde(default)]
    pub trigger: bool,
    /// Whether a spell is being cast from the graveyard with flashback, paying
    /// that cost instead of its own (CR 702.34a).
    #[serde(default)]
    pub flashback: bool,
    /// Whether a spell is being cast from the graveyard because its own card
    /// says it may be, paying that permission's costs on top of its own.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub from_graveyard: bool,
    /// Whether its caster may spend mana as though it were mana of any type on
    /// it (CR 609.4b), worked out as it is announced, like `cost_delta`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub any_mana_type: bool,
}

/// Where a spell is cast from, as far as what it costs is concerned.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Via {
    /// Its owner's hand, or wherever a `mayPlay` lets it be cast from.
    Hand,
    /// Its owner's graveyard, for its flashback cost (CR 702.34a).
    Flashback,
    /// Its owner's graveyard, by the permission its card prints.
    Graveyard,
}

impl Via {
    /// How a cast in progress is being paid for.
    const fn of(casting: &Casting) -> Self {
        if casting.flashback {
            Self::Flashback
        } else if casting.from_graveyard {
            Self::Graveyard
        } else {
            Self::Hand
        }
    }
}

/// How far through CR 601 a cast has got.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CastStage {
    /// 601.2b and 603.3c: choose the modes of a modal spell or ability. The
    /// first stage of both doors, and a step straight through for anything
    /// that is not modal.
    Modes,
    /// 601.2b: choose a value for `{X}`.
    ChooseX,
    /// 601.2b: take an optional additional cost, such as a kicker.
    Additional,
    /// 601.2c: choose the nth target.
    Targets {
        /// Which target slot.
        index: u32,
    },
    /// 601.2h: pay the costs.
    Pay,
}

/// The mana cost of a spell, or of one of a card's abilities.
///
/// # Errors
///
/// [`EngineError::InvalidCost`] if the card's printed cost cannot be parsed.
pub fn mana_cost_of(card: &CardDef, ability: Option<usize>) -> Result<ManaCost, EngineError> {
    match ability {
        None => match &card.printed.mana_cost {
            Some(cost) => ManaCost::parse(cost),
            None => Ok(ManaCost::default()),
        },
        Some(index) => {
            let mut cost = ManaCost::default();
            for part in costs_of(card, index) {
                if let Cost::Mana(mana) = part {
                    cost.symbols.extend(ManaCost::parse(&mana.mana)?.symbols);
                }
            }
            Ok(cost)
        }
    }
}

/// The costs of one of a card's abilities, or nothing if it has no such ability.
fn costs_of(card: &CardDef, index: usize) -> Vec<Cost> {
    match abilities_of(card).get(index) {
        Some(Ability::Activated(it)) => it.costs.clone(),
        _ => Vec::new(),
    }
}

/// What kicking this spell costs, if it can be kicked at all (CR 702.33).
fn kicker_of(card: &CardDef) -> Option<Vec<Cost>> {
    card.abilities.iter().find_map(|ability| match ability {
        Ability::Keyword(it) => match &it.keyword {
            Keyword::Kicker(kicker) => Some(kicker.cost.clone()),
            _ => None,
        },
        _ => None,
    })
}

/// What casting this card with flashback costs, if it has flashback.
fn flashback_of(card: &CardDef) -> Option<&[Cost]> {
    card.abilities.iter().find_map(|ability| match ability {
        Ability::Keyword(it) => match &it.keyword {
            Keyword::Flashback(flashback) => Some(flashback.cost.as_slice()),
            _ => None,
        },
        _ => None,
    })
}

/// What casting this card from its owner's graveyard costs on top of its own
/// costs, if its card says it may be cast from there.
fn graveyard_permission(card: &CardDef) -> Option<&[Cost]> {
    card.abilities.iter().find_map(|ability| match ability {
        Ability::Static(it) => match &it.effect {
            carddsl::static_effect::StaticEffect::CastFromGraveyard(it) => {
                Some(it.additional_costs.as_slice())
            }
            _ => None,
        },
        _ => None,
    })
}

/// The mana parts of a cost, as one mana cost.
fn mana_of(costs: &[Cost]) -> Result<ManaCost, EngineError> {
    let mut cost = ManaCost::default();
    for part in costs {
        if let Cost::Mana(mana) = part {
            cost.symbols.extend(ManaCost::parse(&mana.mana)?.symbols);
        }
    }
    Ok(cost)
}

/// The mana a spell costs before kicker and taxes: its own, or its flashback.
fn base_cost(card: &CardDef, via: Via) -> Result<ManaCost, EngineError> {
    match flashback_of(card).filter(|_| via == Via::Flashback) {
        Some(costs) => mana_of(costs),
        None => mana_cost_of(card, None),
    }
}

/// The whole mana cost of what is being cast: printed, kicked and taxed.
fn total_cost(card: &CardDef, casting: &Casting) -> Result<ManaCost, EngineError> {
    let mut cost = match casting.ability {
        None => base_cost(card, Via::of(casting))?,
        Some(_) => mana_cost_of(card, casting.ability)?,
    };
    if casting.kicked {
        for part in kicker_of(card).unwrap_or_default() {
            if let Cost::Mana(mana) = part {
                cost.symbols.extend(ManaCost::parse(&mana.mana)?.symbols);
            }
        }
    }
    Ok(priced(cost, casting.cost_delta, casting.any_mana_type))
}

/// A cost with the board's say in it: taxed or discounted, and with its
/// colours let go when its caster may spend mana of any type on it.
fn priced(cost: ManaCost, delta: i32, any_mana_type: bool) -> ManaCost {
    let cost = taxed(cost, delta);
    if any_mana_type { cost.of_any_type() } else { cost }
}

/// What a spell costs to cast from where it is, priced as [`total_cost`]
/// will price it once it is announced. `any_type_here` says whether any
/// static lets this player spend mana as any type at all, so the per-spell
/// question is only asked when one does.
fn spell_cost(
    cards: &CardIndex,
    state: &GameState,
    player: PlayerId,
    (card, id, via): (&CardDef, ObjectId, Via),
    any_type_here: bool,
) -> Result<ManaCost, EngineError> {
    let delta = layers::cost_modification(cards, state, player, id)?;
    let any = any_type_here && any_mana_type(cards, state, player, Some(id))?;
    Ok(priced(base_cost(card, via)?, delta, any))
}

/// Whether this player may spend mana as though it were any type on this
/// spell, or on some spell when none is named.
fn any_mana_type(
    cards: &CardIndex,
    state: &GameState,
    player: PlayerId,
    spell: Option<ObjectId>,
) -> Result<bool, EngineError> {
    layers::spell_permission(
        cards,
        state,
        player,
        layers::SpellPermission::SpendManaAsAnyType,
        spell,
    )
}

/// Add or take away generic mana, never below the coloured pips (CR 601.2f).
fn taxed(mut cost: ManaCost, delta: i32) -> ManaCost {
    match delta.cmp(&0) {
        std::cmp::Ordering::Greater => {
            cost.symbols.push(ManaSymbol::Generic { amount: u32::try_from(delta).unwrap_or(0) });
        }
        std::cmp::Ordering::Less => {
            let mut left = u32::try_from(-delta).unwrap_or(0);
            for symbol in &mut cost.symbols {
                if let ManaSymbol::Generic { amount } = symbol {
                    let taken = (*amount).min(left);
                    *amount -= taken;
                    left -= taken;
                }
            }
            cost.symbols.retain(|it| !matches!(it, ManaSymbol::Generic { amount: 0 }));
        }
        std::cmp::Ordering::Equal => {}
    }
    cost
}

/// What a spell or ability asks a player to target.
///
/// An Aura is the special case: nothing is printed in its `targets`, but CR
/// 303.4a makes the Aura spell target what its Enchant keyword describes.
#[must_use]
pub fn target_specs(card: &CardDef, ability: Option<usize>) -> Vec<TargetSpec> {
    if let Some(index) = ability {
        return abilities_of(card).get(index).map(|it| it.targets().to_vec()).unwrap_or_default();
    }
    if let Some(spell) = card.abilities.iter().find_map(spell_ability) {
        return spell.targets.clone();
    }
    layers::enchant_selectors(card)
        .into_iter()
        .map(|selector| {
            TargetSpec::Object(ObjectTarget { selector: selector.clone(), up_to: None })
        })
        .collect()
}

/// The spell ability of a card, if it has one.
fn spell_ability(ability: &Ability) -> Option<&carddsl::ability::SpellAbility> {
    match ability {
        Ability::Spell(it) => Some(it),
        _ => None,
    }
}

/// The modes of a spell or of one of a card's abilities, when it is modal.
///
/// Read off the printed abilities: [`abilities_of`] keeps their indices and
/// only appends what keywords grant, and no keyword grants a modal ability.
fn modal_of(card: &CardDef, ability: Option<usize>) -> Option<&Modal> {
    match ability {
        Some(index) => card.abilities.get(index)?.modal(),
        None => card.abilities.iter().find(|it| matches!(it, Ability::Spell(_)))?.modal(),
    }
}

/// What a mode's option id, and the memory key of the nth chosen mode, start
/// with: `mode:1`.
pub const MODE_PREFIX: &str = "mode:";

/// The option id a mode is offered and answered by, and the memory key the
/// nth chosen mode is remembered under: the same shape, `mode:<n>`.
#[must_use]
pub fn mode_id(n: usize) -> String {
    format!("{MODE_PREFIX}{n}")
}

/// The modes a stack object chose, in printed order (CR 700.2).
///
/// Written into its memory as it was put on the stack, one key per mode, so a
/// resolution and a fizzle check read the same answer the cast recorded.
#[must_use]
pub fn chosen_modes(memory: &Env) -> Vec<usize> {
    (0..)
        .map_while(|nth| match memory.get(&mode_id(nth)) {
            Some(EnvValue::Number { value }) => usize::try_from(*value).ok(),
            _ => None,
        })
        .collect()
}

/// What a spell or ability on the stack targets, given what it chose so far.
///
/// [`target_specs`] for anything that is not modal. For a modal one it is the
/// chosen modes' targets end to end, in printed order: the stack object stores
/// them as `target:0`, `target:1`, … in that order, and [`mode_frames`] hands
/// each mode its own slice back numbered from zero.
#[must_use]
pub fn chosen_specs(card: &CardDef, ability: Option<usize>, memory: &Env) -> Vec<TargetSpec> {
    let Some(modal) = modal_of(card, ability) else { return target_specs(card, ability) };
    chosen_modes(memory)
        .into_iter()
        .filter_map(|index| modal.modes.get(index))
        .flat_map(|mode| mode.targets.iter().cloned())
        .collect()
}

/// What a stack object targets: a program's own targets, or what its card's
/// spell or ability (and its chosen modes) ask for.
fn specs_of(
    state: &GameState,
    card: &CardDef,
    id: ObjectId,
    ability: Option<usize>,
) -> Vec<TargetSpec> {
    let object = state.object(id);
    if object.program.is_some() {
        return object.targets.clone();
    }
    chosen_specs(card, ability, &object.memory)
}

/// The modes that could be chosen right now: each one whose every target slot
/// has a legal choice (CR 700.2a).
fn available_modes(
    cards: &CardIndex,
    state: &GameState,
    player: PlayerId,
    source: Option<ObjectId>,
    modal: &Modal,
) -> Result<Vec<usize>, EngineError> {
    let mut available = Vec::new();
    for (index, mode) in modal.modes.iter().enumerate() {
        if all_targets_available(cards, state, player, source, &mode.targets)? {
            available.push(index);
        }
    }
    Ok(available)
}

/// Whether a spell or ability could be put on the stack as far as its targets
/// go: every target slot fillable, or for a modal one, enough modes that are.
fn targets_allow(
    cards: &CardIndex,
    state: &GameState,
    player: PlayerId,
    source: Option<ObjectId>,
    card: &CardDef,
    ability: Option<usize>,
) -> Result<bool, EngineError> {
    match modal_of(card, ability) {
        Some(modal) => {
            Ok(available_modes(cards, state, player, source, modal)?.len() >= modal.min as usize)
        }
        None => all_targets_available(cards, state, player, source, &target_specs(card, ability)),
    }
}

/// Whether taking an action will ask a question about what it points at.
fn asks_for_targets(card: &CardDef, ability: Option<usize>) -> bool {
    modal_of(card, ability).is_some() || !target_specs(card, ability).is_empty()
}

/// One thing a spell or ability has chosen to point at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    /// A permanent, or any other object.
    Object(ObjectRef),
    /// A player.
    Player(PlayerId),
}

impl Target {
    /// The id a decision names this target by.
    #[must_use]
    pub fn id(self) -> String {
        match self {
            Self::Object(it) => card_id(it.id),
            Self::Player(it) => player_choice_id(it),
        }
    }

    /// The value this target is bound as in a resolution's environment.
    #[must_use]
    pub const fn env_value(self) -> EnvValue {
        match self {
            Self::Object(object) => EnvValue::Object { object },
            Self::Player(player) => EnvValue::Player { player },
        }
    }
}

/// Everything a player could legally choose for one target slot (CR 115.4).
///
/// # Errors
///
/// [`EngineError::UnknownCard`] for a card missing from the index.
pub fn legal_targets(
    cards: &CardIndex,
    state: &GameState,
    chooser: PlayerId,
    source: Option<ObjectId>,
    spec: &TargetSpec,
) -> Result<Vec<Target>, EngineError> {
    let scope = Scope::new(source, chooser);
    let mut found = Vec::new();
    match spec {
        TargetSpec::Object(it) => {
            for id in layers::matching(cards, state, scope, &it.selector)? {
                if !layers::is_untargetable_by(cards, state, id, chooser, source)? {
                    found.push(Target::Object(state.object(id).reference()));
                }
            }
        }
        TargetSpec::Player(it) => {
            for player in &state.players {
                if layers::is_player(state, scope, &it.who, player.id) && !player.has_lost {
                    found.push(Target::Player(player.id));
                }
            }
        }
        TargetSpec::Any => {
            // CR 115.4: "any target" is a creature, a player, a planeswalker or
            // a battle; v0 has the first two.
            let creatures =
                ObjectSelector { types: vec![CardType::Creature], ..Default::default() };
            for id in layers::matching(cards, state, scope, &creatures)? {
                if !layers::is_untargetable_by(cards, state, id, chooser, source)? {
                    found.push(Target::Object(state.object(id).reference()));
                }
            }
            found.extend(
                state.players.iter().filter(|it| !it.has_lost).map(|it| Target::Player(it.id)),
            );
        }
    }
    Ok(found)
}

/// The spells this player could cast right now, and the abilities they could
/// activate.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] for a card missing from the index, and
/// [`EngineError::InvalidCost`] for a cost the engine cannot parse.
pub fn options(
    cards: &CardIndex,
    state: &GameState,
    player: PlayerId,
) -> Result<Vec<ActionOption>, EngineError> {
    let mut options = Vec::new();
    // One walk of the battlefield for the whole list: the board cannot change
    // while a player is being asked what they want to do.
    let every = every_mana_source(cards, state, player)?;
    // Restricted mana is rare: only when some is on the board does each spell
    // need its own list, and only then is the whole list kept to sort from.
    let restricted = every.iter().any(|it| it.abilities.iter().any(|ability| ability.restricted));
    let (sources, every) = if restricted {
        (admitted(cards, state, every.clone(), None), Some(every))
    } else {
        (every, None)
    };
    let any_type_here = any_mana_type(cards, state, player, None)?;
    for (id, via) in castable(cards, state, player) {
        let card = state.card_of(cards, id)?;
        if card.printed.types.contains(&CardType::Land) {
            continue;
        }
        let timing = timing_of(cards, state, card, id)?;
        if !timing_allows(state, player, timing) {
            continue;
        }
        let cost = spell_cost(cards, state, player, (card, id, via), any_type_here)?;
        let pool = state.player(player).mana_pool;
        let for_spell = every.as_ref().map(|it| admitted(cards, state, it.clone(), Some(id)));
        let sources = for_spell.as_deref().unwrap_or(&sources);
        let Some(plan) = plan_for(pool, sources, &cost, 0) else {
            continue;
        };
        let additional = spell_costs(card, via);
        if !additional.is_empty() {
            let budget = costs::Budget { base: cost, x: 0, pool, sources };
            let paying = costs::Payer {
                cards,
                state,
                player,
                source: None,
                spell: Some(id),
                budget: &budget,
            };
            if !costs::feasible(&paying, &additional)? {
                continue;
            }
        }
        if !targets_allow(cards, state, player, Some(id), card, None)? {
            continue;
        }
        let option = ActionOption {
            id: cast_id(id),
            text: format!("Cast {}", card.name),
            kind: ActionKind::Cast,
            object: Some(id),
            cost: card.printed.mana_cost.clone(),
            needs_targets: asks_for_targets(card, None),
            timing,
        };
        // The auto-tapper is a heuristic, so a player who can see a better line
        // may take the mana into their own hands (CR 601.2g) — but only offer
        // that when there is a choice to make, which is when the solver would
        // leave a source it could have tapped untouched.
        if plan.taps.len() < sources.len() {
            options.push(ActionOption {
                id: format!("{}:{CHOOSE_MANUALLY}", cast_id(id)),
                text: format!("Cast {} (choose mana)", card.name),
                ..option.clone()
            });
        }
        options.push(option);
    }
    // CR 602.1: a permanent's abilities from the battlefield, and the ones a
    // card says work from its owner's graveyard from there.
    let mine =
        state.zones.battlefield.iter().filter(|id| layers::controller_of(state, **id) == player);
    for id in mine.chain(&state.player(player).graveyard) {
        let id = *id;
        let zone = state.object(id).zone;
        let card = state.card_of(cards, id)?;
        for (index, ability) in abilities_of(card).into_iter().enumerate() {
            let Ability::Activated(activated) = ability else { continue };
            if !activated.works_from(zone) {
                continue;
            }
            let timing = crate::keywords::timing_of(card, index);
            if !timing_allows(state, player, timing) {
                continue;
            }
            // Mana abilities never go on the stack and are never an action a
            // player takes for its own sake (CR 605.1b); paying a cost is what
            // activates one, and that is [`crate::mana`]'s business.
            if activated.is_mana_ability
                || used_up(state, id, index, activated.limit)
                || !can_pay_costs(cards, state, player, &sources, id, index)?
            {
                continue;
            }
            if !targets_allow(cards, state, player, Some(id), card, Some(index))? {
                continue;
            }
            options.push(ActionOption {
                id: activate_id(id, index),
                text: format!("{}: {}", card.name, activated.text),
                kind: ActionKind::Activate,
                object: Some(id),
                cost: None,
                needs_targets: asks_for_targets(card, Some(index)),
                timing,
            });
        }
    }
    Ok(options)
}

/// Every card this player might cast from where it is, and how.
///
/// The hand; the graveyard for a card with flashback (CR 702.34a) or one that
/// says it may be cast from there; and whatever a `mayPlay` permits.
fn castable(cards: &CardIndex, state: &GameState, player: PlayerId) -> Vec<(ObjectId, Via)> {
    let zones = state.player(player);
    let from_graveyard = zones.graveyard.iter().filter_map(|id| {
        let card = state.card_of(cards, *id).ok()?;
        if flashback_of(card).is_some() {
            Some((*id, Via::Flashback))
        } else {
            graveyard_permission(card).map(|_| (*id, Via::Graveyard))
        }
    });
    let hand = zones.hand.iter().map(|id| (*id, Via::Hand));
    let permitted = layers::may_play(state, player).into_iter().map(|id| (id, Via::Hand));
    let top = zones.library.first().copied().filter(|id| {
        let permission = layers::SpellPermission::CastFromLibraryTop;
        layers::spell_permission(cards, state, player, permission, Some(*id)).unwrap_or(false)
    });
    let top = top.map(|id| (id, Via::Hand));
    hand.chain(from_graveyard).chain(permitted).chain(top).collect()
}

/// When a card may be cast: instants and anything with flash, any time.
///
/// The keyword on the card, and the static ability that hands flash to something
/// else (CR 702.8), which is why this needs the board and not just the card.
fn timing_of(
    cards: &CardIndex,
    state: &GameState,
    card: &CardDef,
    id: ObjectId,
) -> Result<Timing, EngineError> {
    let flash = card.abilities.iter().any(
        |it| matches!(it, Ability::Keyword(keyword) if matches!(keyword.keyword, Keyword::Flash)),
    );
    if flash
        || card.printed.types.contains(&CardType::Instant)
        || layers::has_granted_flash(cards, state, id)?
    {
        Ok(Timing::Instant)
    } else {
        Ok(Timing::Sorcery)
    }
}

/// Whether the game is in a state where an action of this timing is legal.
///
/// Sorcery speed is CR 307.1: your own main phase, an empty stack, and nothing
/// else going on. A player only ever asks this while holding priority.
fn timing_allows(state: &GameState, player: PlayerId, timing: Timing) -> bool {
    match timing {
        Timing::Instant => true,
        Timing::Sorcery => {
            player == state.turn.active
                && state.turn.step.is_main()
                && state.zones.stack.is_empty()
                && state.frames.is_empty()
        }
    }
}

/// Whether every target slot has at least one legal choice (CR 601.2c).
fn all_targets_available(
    cards: &CardIndex,
    state: &GameState,
    player: PlayerId,
    source: Option<ObjectId>,
    specs: &[TargetSpec],
) -> Result<bool, EngineError> {
    for spec in specs {
        if spec.counts().0 > 0 && legal_targets(cards, state, player, source, spec)?.is_empty() {
            return Ok(false);
        }
    }
    Ok(true)
}

/// The memory keys a permanent counts one ability's activations under: in
/// the game, the turn of the latest one, and how many in that turn.
fn activation_keys(index: usize) -> [String; 3] {
    [
        format!("activations:{index}"),
        format!("activations:{index}:turn"),
        format!("activations:{index}:thisTurn"),
    ]
}

/// How often this object has activated this ability: in the game, and this turn.
///
/// Kept in the permanent's own memory, which a zone change wipes (CR 400.7):
/// a creature that leaves and comes back may activate "only once" again.
fn activations(state: &GameState, id: ObjectId, index: usize) -> (i32, i32) {
    let memory = &state.object(id).memory;
    let number = |key: &String| crate::interpreter::number_in_env(memory, key);
    let [total, turn, this_turn] = activation_keys(index);
    let now = i32::try_from(state.turn.number).unwrap_or(i32::MAX);
    let in_turn = if number(&turn) == now { number(&this_turn) } else { 0 };
    (number(&total), in_turn)
}

/// Whether an ability has been activated as often as its limit allows (CR 602.5b).
fn used_up(state: &GameState, id: ObjectId, index: usize, limit: Option<ActivationLimit>) -> bool {
    let Some(limit) = limit else { return false };
    let (total, in_turn) = activations(state, id, index);
    let used = match limit.per {
        LimitPeriod::Game => total,
        LimitPeriod::Turn => in_turn,
    };
    used >= i32::try_from(limit.times).unwrap_or(i32::MAX)
}

/// Count one activation of an ability.
fn count_activation(state: &mut GameState, id: ObjectId, index: usize) {
    let (total, in_turn) = activations(state, id, index);
    let now = i32::try_from(state.turn.number).unwrap_or(i32::MAX);
    let [total_key, turn_key, this_turn_key] = activation_keys(index);
    let memory = &mut state.object_mut(id).memory;
    memory.insert(total_key, EnvValue::Number { value: total + 1 });
    memory.insert(turn_key, EnvValue::Number { value: now });
    memory.insert(this_turn_key, EnvValue::Number { value: in_turn + 1 });
}

/// Whether this player could pay every cost of an activated ability.
fn can_pay_costs(
    cards: &CardIndex,
    state: &GameState,
    player: PlayerId,
    sources: &[ManaSource],
    source: ObjectId,
    index: usize,
) -> Result<bool, EngineError> {
    let card = state.card_of(cards, source)?;
    let budget = costs::Budget {
        base: mana_cost_of(card, Some(index))?,
        x: 0,
        pool: state.player(player).mana_pool,
        sources,
    };
    let paying =
        costs::Payer { cards, state, player, source: Some(source), spell: None, budget: &budget };
    costs::feasible(&paying, &without_mana(costs_of(card, index)))
}

/// A cost with its mana taken out, for when the mana is priced elsewhere.
fn without_mana(costs: Vec<Cost>) -> Vec<Cost> {
    costs.into_iter().filter(|it| !matches!(it, Cost::Mana(_))).collect()
}

/// The additional costs printed on a spell ("As an additional cost to cast
/// this spell, sacrifice a creature"), which CR 601.2b makes part of casting it,
/// and the non-mana half of a flashback cost when it is cast that way, or what
/// a graveyard permission adds when it is cast by that.
fn spell_costs(card: &CardDef, via: Via) -> Vec<Cost> {
    let mut costs: Vec<Cost> = card
        .abilities
        .iter()
        .find_map(spell_ability)
        .map(|it| it.additional_costs.clone())
        .unwrap_or_default();
    for ability in &card.abilities {
        if let carddsl::ability::Ability::CastingCost(it) = ability {
            costs.extend(it.costs.iter().cloned());
        }
    }
    match via {
        Via::Flashback => {
            costs.extend(without_mana(flashback_of(card).unwrap_or_default().to_vec()));
        }
        Via::Graveyard => costs.extend(graveyard_permission(card).unwrap_or_default().to_vec()),
        Via::Hand => {}
    }
    costs
}

/// What a cast pays besides its mana: an ability's `{T}` and sacrifices, a
/// spell's additional costs, and nothing for a trigger.
fn other_costs(card: &CardDef, casting: &Casting) -> Vec<Cost> {
    match (casting.trigger, casting.ability) {
        (true, _) => Vec::new(),
        (false, Some(index)) => without_mana(costs_of(card, index)),
        (false, None) => spell_costs(card, Via::of(casting)),
    }
}

/// What may pay for this cast: a spell's own sources include the mana that
/// may only be spent on spells like it (CR 106.6); an ability's do not.
fn casting_sources(
    cards: &CardIndex,
    state: &GameState,
    casting: &Casting,
) -> Result<Vec<ManaSource>, EngineError> {
    if casting.ability.is_none() && !casting.trigger {
        mana_sources_for(cards, state, casting.player, casting.object)
    } else {
        mana_sources(cards, state, casting.player)
    }
}

/// Where a cast keeps its answers to the questions its costs asked: the stack
/// object's memory, under `cost:<where in the cost>`.
const COST_PREFIX: &str = "cost:";

/// Walk a cast's non-mana costs with the answers it has been given so far.
fn cost_step(
    cards: &CardIndex,
    state: &GameState,
    casting: &Casting,
    card: &CardDef,
    base: &ManaCost,
) -> Result<costs::Step, EngineError> {
    let sources = casting_sources(cards, state, casting)?;
    let budget = costs::Budget {
        base: base.clone(),
        x: casting.x,
        pool: state.player(casting.player).mana_pool,
        sources: &sources,
    };
    let paying = costs::Payer {
        cards,
        state,
        player: casting.player,
        source: casting.ability.and_then(|_| source_of(state, casting.object)),
        spell: Some(casting.object),
        budget: &budget,
    };
    let memory = &state.object(casting.object).memory;
    costs::next(&paying, &other_costs(card, casting), &|key| match memory
        .get(&format!("{COST_PREFIX}{key}"))
    {
        Some(EnvValue::Answer { decision }) => Some(decision.clone()),
        _ => None,
    })
}

/// What a `cast:` or `activate:` option id asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CastAction {
    /// The card in hand, or the permanent whose ability it is.
    pub object: ObjectId,
    /// Which ability, for an activation.
    pub ability: Option<usize>,
    /// Whether the player wants to choose their own mana.
    pub manual: bool,
}

/// Read a `cast:<id>`, `cast:<id>:manual` or `activate:<id>:<n>` option id.
#[must_use]
pub fn action_in_id(id: &str) -> Option<CastAction> {
    if let Some(rest) = id.strip_prefix(CAST).and_then(|it| it.strip_prefix(':')) {
        let (object, manual) = match rest.split_once(':') {
            Some((object, CHOOSE_MANUALLY)) => (object, true),
            Some(_) => return None,
            None => (rest, false),
        };
        return object.parse().ok().map(|it| CastAction {
            object: ObjectId(it),
            ability: None,
            manual,
        });
    }
    let rest = id.strip_prefix(ACTIVATE)?.strip_prefix(':')?;
    let (object, ability) = rest.split_once(':')?;
    Some(CastAction {
        object: ObjectId(object.parse().ok()?),
        ability: Some(ability.parse().ok()?),
        manual: false,
    })
}

/// Announce a spell or an ability: put it on the stack and start CR 601.
///
/// # Errors
///
/// [`EngineError::IllegalDecision`] if the action is not legal after all, and
/// whatever [`advance_casting`] raises.
pub fn begin(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
    action: CastAction,
) -> Result<(), EngineError> {
    let illegal = |reason: &str| EngineError::IllegalDecision {
        id: action
            .ability
            .map_or_else(|| cast_id(action.object), |index| activate_id(action.object, index)),
        reason: reason.to_owned(),
    };
    let card = state.card_of(cards, action.object)?.clone();
    if !targets_allow(cards, state, player, Some(action.object), &card, action.ability)? {
        return Err(illegal("nothing legal to target"));
    }
    let from_graveyard =
        action.ability.is_none() && state.object(action.object).zone == Zone::Graveyard;
    let flashback = from_graveyard && flashback_of(&card).is_some();
    let object = match action.ability {
        // CR 601.2a: the card goes on the stack, where it *is* the spell.
        None => {
            events::move_zone(cards, state, events, action.object, Zone::Stack);
            state.object_mut(action.object).controller = player;
            if flashback {
                let memory = &mut state.object_mut(action.object).memory;
                memory.insert(FLASHBACK_KEY.to_owned(), EnvValue::Number { value: 1 });
            }
            action.object
        }
        // CR 602.2a: an activated ability is a new object on the stack, which is
        // why it can outlive the permanent it came from.
        Some(index) => {
            count_activation(state, action.object, index);
            let source = state.object(action.object).reference();
            let id = state.add_object(card.key.clone(), player, Zone::Stack, false);
            let object = state.object_mut(id);
            object.ability = Some(index);
            object.memory.insert(SOURCE_KEY.to_owned(), EnvValue::Object { object: source });
            id
        }
    };
    let (cost_delta, any_mana_type) = match action.ability {
        // A cost-modifying static is written about the card a spell is cast
        // from, so it is read while the card is still there (CR 601.2f).
        None => (
            layers::cost_modification(cards, state, player, action.object)?,
            any_mana_type(cards, state, player, Some(action.object))?,
        ),
        Some(_) => (0, false),
    };
    state.casting = Some(Casting {
        player,
        object,
        ability: action.ability,
        stage: CastStage::Modes,
        x: 0,
        manual: action.manual,
        kicked: false,
        cost_delta,
        trigger: false,
        flashback,
        from_graveyard: from_graveyard && !flashback,
        any_mana_type,
    });
    advance_casting(cards, state, events)
}

/// Put a triggered ability on the stack (CR 603.3).
///
/// The same machine as [`begin`], minus the two stages a trigger has no use for:
/// nobody chose to do this, so there is no `{X}` and nothing to pay. What the
/// trigger remembered travels with it as the stack object's memory, which is
/// where a resolution reads its environment from.
///
/// # Errors
///
/// As [`advance_casting`].
pub(crate) fn begin_trigger(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    queued: &QueuedTrigger,
) -> Result<(), EngineError> {
    let source = queued.source;
    let Some(key) = state.objects.get(source.id.index()).map(|it| it.card.clone()) else {
        // A delayed trigger whose source is not an object any more has no card
        // to be an ability *of*; it is a program, and it simply runs.
        let program = queued.program.clone().unwrap_or_default();
        state.frames.push(Frame::for_source(program, queued.controller, None, queued.env.clone()));
        return Ok(());
    };
    let id = state.add_object(key, queued.controller, Zone::Stack, false);
    {
        let object = state.object_mut(id);
        // A program trigger is an ability too (CR 113.7a): it ceases to exist
        // when it leaves the stack rather than going to a graveyard as a card.
        // Resolution reads its `program` before its index.
        object.ability = Some(queued.ability_index);
        object.program.clone_from(&queued.program);
        object.targets.clone_from(&queued.targets);
        object.memory = queued.env.clone();
        object.memory.insert(SOURCE_KEY.to_owned(), EnvValue::Object { object: source });
    }
    state.casting = Some(Casting {
        player: queued.controller,
        object: id,
        ability: Some(queued.ability_index),
        stage: CastStage::Modes,
        x: 0,
        manual: false,
        kicked: false,
        cost_delta: 0,
        trigger: true,
        flashback: false,
        from_graveyard: false,
        any_mana_type: false,
    });
    advance_casting(cards, state, events)
}

/// The memory key an activated ability remembers its source under.
pub const SOURCE_KEY: &str = "source";

/// Walk a cast forward until it needs an answer or is finished (CR 601).
///
/// # Errors
///
/// [`EngineError::UnknownCard`] for a card missing from the index, and
/// [`EngineError::InvalidCost`] for a cost the engine cannot parse.
pub fn advance_casting(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
) -> Result<(), EngineError> {
    while let Some(casting) = state.casting.clone() {
        let card = state.card_of(cards, casting.object)?.clone();
        let cost = if casting.trigger { ManaCost::default() } else { total_cost(&card, &casting)? };
        match casting.stage {
            CastStage::Modes => match modal_of(&card, casting.ability)
                .filter(|_| state.object(casting.object).program.is_none())
            {
                None => set_stage(state, after_modes(&casting)),
                Some(modal) => match ask_for_modes(cards, state, &casting, modal)? {
                    Modes::Asked => return Ok(()),
                    Modes::Chosen => set_stage(state, after_modes(&casting)),
                    // CR 603.3c: a modal trigger with no mode it could
                    // choose is removed from the stack, as an untargeted
                    // one is. A spell never gets here: `begin` refuses it.
                    Modes::None => {
                        remove_untargeted_trigger(cards, state, events, &casting);
                        return Ok(());
                    }
                },
            },
            CastStage::ChooseX => {
                if cost.has_x() {
                    ask_for_x(cards, state, &casting, &cost)?;
                    return Ok(());
                }
                set_stage(state, CastStage::Additional);
            }
            CastStage::Additional => {
                if ask_for_additional(cards, state, &casting, &card)? {
                    return Ok(());
                }
                set_stage(state, CastStage::Targets { index: 0 });
            }
            CastStage::Targets { index } => {
                let specs = specs_of(state, &card, casting.object, casting.ability);
                match specs.get(index as usize) {
                    Some(spec) => match ask_for_targets(cards, state, &casting, index, spec)? {
                        Slot::Asked => return Ok(()),
                        Slot::Empty => set_stage(state, CastStage::Targets { index: index + 1 }),
                        Slot::Unfillable => {
                            remove_untargeted_trigger(cards, state, events, &casting);
                            return Ok(());
                        }
                    },
                    None => set_stage(state, CastStage::Pay),
                }
            }
            CastStage::Pay if casting.trigger => {
                // CR 603.3: a trigger is simply on the stack once its targets
                // are chosen. Nobody announced it and nobody pays for it.
                finish(cards, state, events, &casting);
            }
            CastStage::Pay => {
                // CR 601.2h: the choices inside the costs — which alternative,
                // which creature to sacrifice — come first, then the mana,
                // which an alternative may have added to.
                let leaves = match cost_step(cards, state, &casting, &card, &cost)? {
                    costs::Step::Ready(leaves) => leaves,
                    costs::Step::Ask { key, request } => {
                        state.pending = Some(Pending {
                            request,
                            resume_key: Some(format!("{COST_PREFIX}{key}")),
                        });
                        return Ok(());
                    }
                    // `options` only offers what can be paid, and nothing a
                    // cast does before paying can take that away.
                    costs::Step::Unpayable => {
                        return Err(EngineError::IllegalDecision {
                            id: cast_id(casting.object),
                            reason: "that cost can no longer be paid".to_owned(),
                        });
                    }
                };
                let cost = costs::with_mana(&cost, &leaves);
                // One walk of the battlefield and one solve, whichever way this
                // goes: the plan is what an automatic payment spends, and what a
                // manual request puts first among its `plans`.
                let sources = casting_sources(cards, state, &casting)?;
                let pool = state.player(casting.player).mana_pool;
                let found = plan_for(pool, &sources, &cost, casting.x);
                let automatic = if casting.manual { None } else { found.as_ref() };
                let Some(plan) = automatic else {
                    // Asked by hand, or because the greedy missed a payment the
                    // exhaustive search may still find. When that finds none
                    // either, there is no answer to ask for.
                    let plans = plans_for(pool, &sources, &cost, casting.x, found.as_ref());
                    if plans.is_empty() {
                        return Err(EngineError::IllegalDecision {
                            id: cast_id(casting.object),
                            reason: "that cost can no longer be paid".to_owned(),
                        });
                    }
                    ask_for_mana(state, &casting, &cost, sources, pool, &plans);
                    return Ok(());
                };
                pay(cards, state, events, &casting, &cost, plan, &leaves)?;
                finish(cards, state, events, &casting);
            }
        }
    }
    Ok(())
}

/// Move a cast to its next step.
fn set_stage(state: &mut GameState, next: CastStage) {
    if let Some(casting) = state.casting.as_mut() {
        casting.stage = next;
    }
}

/// Where a cast goes once its modes are settled: a trigger has no `{X}` and
/// no additional cost, so it goes straight to its targets.
const fn after_modes(casting: &Casting) -> CastStage {
    if casting.trigger { CastStage::Targets { index: 0 } } else { CastStage::ChooseX }
}

/// What asking for modes came to.
enum Modes {
    /// A question was parked.
    Asked,
    /// There was only one answer, and it is already written down.
    Chosen,
    /// Not enough modes can be chosen at all.
    None,
}

/// Offer the modes that could be chosen (CR 700.2a), unless there is only one
/// way to choose them.
///
/// A mode whose targets cannot all be chosen is not offered. When what is left
/// is exactly as many as must be chosen, that is the answer and nobody is
/// asked: the protocol never asks a question with one answer.
fn ask_for_modes(
    cards: &CardIndex,
    state: &mut GameState,
    casting: &Casting,
    modal: &Modal,
) -> Result<Modes, EngineError> {
    let source = source_of(state, casting.object);
    let available = available_modes(cards, state, casting.player, source, modal)?;
    let min = modal.min as usize;
    if available.len() < min {
        return Ok(Modes::None);
    }
    if available.len() == min {
        remember_modes(state, casting.object, &available);
        return Ok(Modes::Chosen);
    }
    let options = available
        .iter()
        .map(|&index| Choice { id: mode_id(index), text: modal.modes[index].text.clone() })
        .collect::<Vec<_>>();
    let max = modal.max.min(u32::try_from(options.len()).unwrap_or(u32::MAX));
    let source = state.object(casting.object).reference();
    state.ask(DecisionRequest::ChooseMode(ChooseModeRequest {
        player: casting.player,
        source,
        options,
        min: modal.min,
        max,
    }));
    Ok(Modes::Asked)
}

/// Write the chosen modes into the stack object's memory, in printed order.
fn remember_modes(state: &mut GameState, object: ObjectId, modes: &[usize]) {
    let mut sorted = modes.to_vec();
    sorted.sort_unstable();
    let memory = &mut state.object_mut(object).memory;
    for (nth, index) in sorted.into_iter().enumerate() {
        let value = i32::try_from(index).unwrap_or(i32::MAX);
        memory.insert(mode_id(nth), EnvValue::Number { value });
    }
}

/// Check a many-ids answer: as many as `min..=max`, all on offer, none twice.
fn distinct_offered(
    offered: &[Choice],
    ids: &[String],
    (min, max): (u32, u32),
    what: &str,
    twice: &str,
) -> Result<(), EngineError> {
    let illegal = |reason: String| EngineError::IllegalDecision { id: ids.join(","), reason };
    let count = u32::try_from(ids.len()).unwrap_or(u32::MAX);
    if count < min || count > max {
        return Err(illegal(format!("choose between {min} and {max} {what}")));
    }
    for (nth, id) in ids.iter().enumerate() {
        if !offered.iter().any(|it| it.id == *id) {
            return Err(illegal(format!("{id} is not one of the {what} offered")));
        }
        if ids[..nth].contains(id) {
            return Err(illegal(format!("{id} is chosen twice ({twice})")));
        }
    }
    Ok(())
}

/// Read a mode answer: distinct ids, all on offer, as many as the request said.
pub(crate) fn modes_in(
    request: &ChooseModeRequest,
    ids: &[String],
) -> Result<Vec<usize>, EngineError> {
    let span = (request.min, request.max);
    distinct_offered(&request.options, ids, span, "modes", "CR 700.2d")?;
    ids.iter()
        .map(|id| {
            id.strip_prefix(MODE_PREFIX).and_then(|it| it.parse::<usize>().ok()).ok_or_else(|| {
                EngineError::IllegalDecision {
                    id: id.clone(),
                    reason: format!("{id} is not a mode id"),
                }
            })
        })
        .collect()
}

/// Read a target answer for an "up to" slot: distinct objects, all on offer,
/// no more than the slot holds (CR 115.3: one object is not chosen twice for
/// the same word "target").
pub(crate) fn targets_in(
    request: &ChooseTargetsRequest,
    ids: &[String],
) -> Result<(), EngineError> {
    let span = (request.min, request.max);
    distinct_offered(&request.legal, ids, span, "targets", "CR 115.3")
}

/// Whether a target request is for an "up to" slot rather than exactly one.
pub(crate) const fn is_up_to(request: &ChooseTargetsRequest) -> bool {
    !(request.min == 1 && request.max == 1)
}

/// Ask for a value for `{X}`.
fn ask_for_x(
    cards: &CardIndex,
    state: &mut GameState,
    casting: &Casting,
    cost: &ManaCost,
) -> Result<(), EngineError> {
    let mut max = 0;
    // The largest `{X}` the player could pay for, found by trying: the solver is
    // the only thing that knows what their lands can do.
    let sources = casting_sources(cards, state, casting)?;
    let pool = state.player(casting.player).mana_pool;
    while plan_for(pool, &sources, cost, max + 1).is_some() {
        max += 1;
    }
    let source = state.object(casting.object).reference();
    state.ask(DecisionRequest::ChooseX(ChooseXRequest {
        player: casting.player,
        source,
        min: 0,
        max,
    }));
    Ok(())
}

/// Offer an optional additional cost, if there is one the player could pay.
///
/// `true` when a question was parked. A kicker nobody can afford is not offered:
/// a question with one answer is a round trip and a chance to time out, which is
/// the rule the whole decision protocol follows.
fn ask_for_additional(
    cards: &CardIndex,
    state: &mut GameState,
    casting: &Casting,
    card: &CardDef,
) -> Result<bool, EngineError> {
    if casting.ability.is_some() {
        return Ok(false);
    }
    let Some(cost_parts) = kicker_of(card) else { return Ok(false) };
    let with_kicker = Casting { kicked: true, ..casting.clone() };
    let cost = total_cost(card, &with_kicker)?;
    let sources = casting_sources(cards, state, casting)?;
    let pool = state.player(casting.player).mana_pool;
    if plan_for(pool, &sources, &cost, casting.x).is_none() {
        return Ok(false);
    }
    let source = state.object(casting.object).reference();
    let text = cost_parts
        .iter()
        .filter_map(|it| match it {
            Cost::Mana(mana) => Some(mana.mana.clone()),
            _ => None,
        })
        .collect::<String>();
    state.ask(DecisionRequest::PayAdditional(PayAdditionalRequest {
        player: casting.player,
        source,
        options: vec![Choice { id: KICKER.to_owned(), text: format!("Kicker {text}") }],
    }));
    Ok(true)
}

/// The option id that takes a kicker.
pub const KICKER: &str = "kicker";

/// What asking for one target slot came to.
enum Slot {
    /// A question was parked.
    Asked,
    /// An "up to" slot with nothing to choose, bound as chosen-nothing.
    Empty,
    /// A trigger's required slot with nothing to choose.
    Unfillable,
}

/// Ask for one target slot.
///
/// A required slot with nothing legal is [`Slot::Unfillable`], and nothing is
/// asked: a request with an empty `legal` list has no answer `one_of` would
/// take. A spell never gets there, because [`begin`] refuses one whose
/// required targets are not all available (CR 601.2c) — a trigger nobody
/// chose to put on the stack has no such gate in front of it. An "up to" slot
/// with nothing legal is simply left empty.
fn ask_for_targets(
    cards: &CardIndex,
    state: &mut GameState,
    casting: &Casting,
    index: u32,
    spec: &TargetSpec,
) -> Result<Slot, EngineError> {
    let source = source_of(state, casting.object);
    let targets = legal_targets(cards, state, casting.player, source, spec)?;
    let (min, max) = spec.counts();
    if targets.is_empty() && min == 0 {
        let empty = EnvValue::Objects { objects: Vec::new() };
        state.object_mut(casting.object).memory.insert(target_key(index), empty);
        return Ok(Slot::Empty);
    }
    if targets.is_empty() && casting.trigger {
        return Ok(Slot::Unfillable);
    }
    let legal = targets
        .iter()
        .map(|target| Choice { id: target.id(), text: describe(cards, state, *target) })
        .collect();
    let source = state.object(casting.object).reference();
    state.ask(DecisionRequest::ChooseTargets(ChooseTargetsRequest {
        player: casting.player,
        source,
        index,
        legal,
        min,
        max: max.min(u32::try_from(targets.len()).unwrap_or(u32::MAX)),
    }));
    Ok(Slot::Asked)
}

/// CR 603.3d: a triggered ability with no legal choice for a target is removed
/// from the stack as it is put there — it never triggered as far as the game
/// is concerned, so nothing announces it.
fn remove_untargeted_trigger(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    casting: &Casting,
) {
    events::cease_to_exist(cards, state, events, casting.object);
    state.casting = None;
}

/// Ask the player to tap for mana themselves.
///
/// Takes the sources and the plans the [`CastStage::Pay`] arm already worked
/// out rather than asking for them again: the same battlefield answered both
/// questions a moment ago.
fn ask_for_mana(
    state: &mut GameState,
    casting: &Casting,
    cost: &ManaCost,
    sources: Vec<ManaSource>,
    pool: ManaPool,
    plans: &[ManaPlan],
) {
    let options = sources
        .into_iter()
        .flat_map(|source| {
            source.abilities.into_iter().map(move |ability| Choice {
                id: mana_ability_id(source.object, ability.index, &letters(&ability.produces)),
                text: symbols(&ability.produces),
            })
        })
        .collect();
    let source = state.object(casting.object).reference();
    state.ask(DecisionRequest::PayMana(PayManaRequest {
        player: casting.player,
        source,
        remaining: cost.unpaid(pool, casting.x).to_symbols(),
        options,
        plans: plans.iter().map(plan_ids).collect(),
    }));
}

/// A line describing a target, for a renderer and for a model to read.
fn describe(cards: &CardIndex, state: &GameState, target: Target) -> String {
    match target {
        Target::Object(it) => state.resolve(it).map_or_else(
            || "an object".to_owned(),
            |object| choice_for(cards, state, object.id).text,
        ),
        Target::Player(it) => state.player(it).name.clone(),
    }
}

/// The permanent an ability on the stack came from.
///
/// `None` for a spell, which *is* its own source, and for an ability whose
/// source has left the zone it was in (CR 400.7).
fn source_ref(state: &GameState, id: ObjectId) -> Option<ObjectRef> {
    match state.object(id).memory.get(SOURCE_KEY) {
        Some(EnvValue::Object { object }) => Some(*object),
        _ => None,
    }
}

/// The object an ability's `this` names: its source, or the spell itself.
fn source_of(state: &GameState, id: ObjectId) -> Option<ObjectId> {
    match source_ref(state, id) {
        Some(source) => state.resolve(source).map(|it| it.id),
        None => Some(id),
    }
}

/// Take the answer to a question a cast asked.
///
/// # Errors
///
/// [`EngineError::IllegalDecision`] for an answer that was not on offer.
pub fn resume(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    pending: &Pending,
    decision: &Decision,
) -> Result<(), EngineError> {
    let Some(casting) = state.casting.clone() else {
        return Err(EngineError::UnexpectedDecision { got: decision.kind().to_owned() });
    };
    if let Some(key) = pending.resume_key.as_ref().filter(|it| it.starts_with(COST_PREFIX)) {
        return resume_cost(cards, state, events, &casting, key, decision);
    }
    match (&pending.request, decision) {
        (DecisionRequest::ChooseMode(request), Decision::ChooseMode(answer)) => {
            let modes = modes_in(request, &answer.ids)?;
            remember_modes(state, casting.object, &modes);
            set_stage(state, after_modes(&casting));
        }
        (DecisionRequest::ChooseX(request), Decision::ChooseX(answer)) => {
            if answer.value < request.min || answer.value > request.max {
                return Err(EngineError::IllegalDecision {
                    id: answer.value.to_string(),
                    reason: format!("X must be between {} and {}", request.min, request.max),
                });
            }
            if let Some(it) = state.casting.as_mut() {
                it.x = answer.value;
            }
            state.object_mut(casting.object).memory.insert(
                X_KEY.to_owned(),
                EnvValue::Number { value: i32::try_from(answer.value).unwrap_or(i32::MAX) },
            );
            set_stage(state, CastStage::Additional);
        }
        (DecisionRequest::PayAdditional(request), Decision::PayAdditional(answer)) => {
            let kicked = match answer.ids.as_slice() {
                [] => false,
                [id] if request.options.iter().any(|it| it.id == *id) => true,
                _ => {
                    return Err(EngineError::IllegalDecision {
                        id: answer.ids.join(","),
                        reason: "take the additional cost, or take none".to_owned(),
                    });
                }
            };
            if let Some(it) = state.casting.as_mut() {
                it.kicked = kicked;
            }
            if kicked {
                // `wasKicked` is a question the spell asks itself as it
                // resolves, so the answer travels on the stack object.
                state
                    .object_mut(casting.object)
                    .memory
                    .insert(KICKED_KEY.to_owned(), EnvValue::Number { value: 1 });
            }
            set_stage(state, CastStage::Targets { index: 0 });
        }
        (DecisionRequest::ChooseTargets(request), Decision::ChooseTargets(answer)) => {
            let (chosen, value) = if is_up_to(request) {
                targets_in(request, &answer.ids)?;
                let chosen = answer.ids.iter().map(|id| target_in_id(state, id)).collect::<Result<
                    Vec<_>,
                    _,
                >>(
                )?;
                let objects = chosen
                    .iter()
                    .filter_map(|it| match it {
                        Target::Object(object) => Some(*object),
                        Target::Player(_) => None,
                    })
                    .collect();
                (chosen, EnvValue::Objects { objects })
            } else {
                let target = target_in_id(state, &one_of(&request.legal, &answer.ids)?)?;
                (vec![target], target.env_value())
            };
            state.object_mut(casting.object).memory.insert(target_key(request.index), value);
            // CR 603.2: "whenever this becomes the target of a spell" — ward is
            // built on it — is announced as the choice is made, not later.
            for target in chosen {
                if let Target::Object(object) = target {
                    let source = state.object(casting.object).reference();
                    let player = casting.player;
                    events::emit(
                        cards,
                        state,
                        events,
                        GameEvent::BecameTarget { object, source, player },
                    );
                }
            }
            set_stage(state, CastStage::Targets { index: request.index + 1 });
        }
        (DecisionRequest::PayMana(request), Decision::PayMana(answer)) => {
            pay_by_hand(cards, state, events, &casting, request, &answer.ids)?;
        }
        _ => {
            return Err(EngineError::UnexpectedDecision { got: decision.kind().to_owned() });
        }
    }
    advance_casting(cards, state, events)
}

/// Pay with the mana abilities a player named, and finish the cast.
fn pay_by_hand(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    casting: &Casting,
    request: &PayManaRequest,
    ids: &[String],
) -> Result<(), EngineError> {
    let card = state.card_of(cards, casting.object)?.clone();
    let base = total_cost(&card, casting)?;
    // The cost walk finished before mana was asked for, so it is ready now.
    let costs::Step::Ready(leaves) = cost_step(cards, state, casting, &card, &base)? else {
        return Err(EngineError::UnexpectedDecision { got: "payMana".to_owned() });
    };
    let cost = costs::with_mana(&base, &leaves);
    let plan = plan_from_ids(cards, state, casting, request, ids, &cost)?;
    pay(cards, state, events, casting, &cost, &plan, &leaves)?;
    finish(cards, state, events, casting);
    Ok(())
}

/// Take the answer to a question one of the costs asked.
///
/// Checked by walking the cost again with the answer in place: the walk is
/// what knows which answers were on offer.
fn resume_cost(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    casting: &Casting,
    key: &str,
    decision: &Decision,
) -> Result<(), EngineError> {
    let answer = EnvValue::Answer { decision: decision.clone() };
    state.object_mut(casting.object).memory.insert(key.to_owned(), answer);
    let card = state.card_of(cards, casting.object)?.clone();
    let base = total_cost(&card, casting)?;
    if let Err(error) = cost_step(cards, state, casting, &card, &base) {
        state.object_mut(casting.object).memory.remove(key);
        return Err(error);
    }
    advance_casting(cards, state, events)
}

/// Read exactly one id out of an answer, checked against what was offered.
fn one_of(legal: &[Choice], ids: &[String]) -> Result<String, EngineError> {
    let [id] = ids else {
        return Err(EngineError::IllegalDecision {
            id: ids.join(","),
            reason: "choose exactly one".to_owned(),
        });
    };
    if !legal.iter().any(|it| it.id == *id) {
        return Err(EngineError::IllegalDecision {
            id: id.clone(),
            reason: "not one of the choices offered".to_owned(),
        });
    }
    Ok(id.clone())
}

/// Read a target out of the id a decision named it by.
fn target_in_id(state: &GameState, id: &str) -> Result<Target, EngineError> {
    if let Some(player) = player_in_id(id) {
        return Ok(Target::Player(player));
    }
    let object = object_in_id(id, crate::decision::CARD).ok_or_else(|| {
        EngineError::IllegalDecision { id: id.to_owned(), reason: "not a target id".to_owned() }
    })?;
    Ok(Target::Object(state.object(object).reference()))
}

/// Turn the mana abilities a player named into a plan, and check it pays.
fn plan_from_ids(
    cards: &CardIndex,
    state: &GameState,
    casting: &Casting,
    request: &PayManaRequest,
    ids: &[String],
    cost: &ManaCost,
) -> Result<ManaPlan, EngineError> {
    let mut plan = ManaPlan::default();
    let mut pool = state.player(casting.player).mana_pool;
    let mut tapped: std::collections::BTreeSet<ObjectId> = std::collections::BTreeSet::new();
    for id in ids {
        if !request.options.iter().any(|it| it.id == *id) {
            return Err(EngineError::IllegalDecision {
                id: id.clone(),
                reason: "that mana ability was not on offer".to_owned(),
            });
        }
        let (object, index, produces) =
            mana_ability_in_id(id).ok_or_else(|| EngineError::IllegalDecision {
                id: id.clone(),
                reason: "not a mana ability id".to_owned(),
            })?;
        if !tapped.insert(object) {
            // One `{T}` cost, one activation: naming two abilities of a land
            // would tap it once and take its mana twice, which is the rule the
            // pilots used to be trusted with and the engine now holds.
            return Err(EngineError::IllegalDecision {
                id: id.clone(),
                reason: "that source is already being tapped".to_owned(),
            });
        }
        let card = state.card_of(cards, object)?;
        // By index *and* by what it makes: one printed ability can be several
        // offers, and an id that named only the index would resolve to the
        // first of them whichever one was chosen.
        let ability = mana_abilities(card)?
            .into_iter()
            .find(|it| it.index == index && letters(&it.produces) == produces)
            .ok_or_else(|| EngineError::IllegalDecision {
                id: id.clone(),
                reason: "not a mana ability".to_owned(),
            })?;
        for mana in &ability.produces {
            pool.add(*mana, 1);
        }
        plan.taps.push(ManaTap {
            source: object,
            ability: index,
            produces: ability.produces,
            taps: ability.taps,
            sacrifices: ability.sacrifices,
        });
    }
    if spend(pool, cost, casting.x).is_none() {
        return Err(EngineError::IllegalDecision {
            id: ids.join(","),
            reason: format!("that does not pay {}", cost.to_symbols()),
        });
    }
    Ok(plan)
}

/// Pay for a spell or ability: mana abilities first, then the rest (CR 601.2h).
fn pay(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    casting: &Casting,
    cost: &ManaCost,
    plan: &ManaPlan,
    leaves: &[costs::Leaf],
) -> Result<(), EngineError> {
    pay_with(cards, state, events, casting.player, cost, plan, casting.x)?;
    let source = casting.ability.and_then(|_| source_of(state, casting.object));
    costs::pay(cards, state, events, casting.player, source, leaves);
    Ok(())
}

/// The last step of CR 601: the spell is cast, and its caster keeps priority.
fn finish(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    casting: &Casting,
) {
    let object = state.object(casting.object).reference();
    let source = source_ref(state, casting.object).unwrap_or(object);
    let event = match (casting.trigger, casting.ability) {
        (true, index) => GameEvent::AbilityTriggered { source, index: index.unwrap_or_default() },
        (false, None) => GameEvent::SpellCast { player: casting.player, object },
        (false, Some(index)) => {
            GameEvent::AbilityActivated { player: casting.player, source, index }
        }
    };
    events::emit(cards, state, events, event);
    state.casting = None;
    // CR 117.3c: whoever took the action keeps priority, and the round of passes
    // starts over. A trigger is nobody's action, so priority stays where it was
    // — but the stack changed, so the round of passes starts over all the same.
    state.turn.consecutive_passes = 0;
    if !casting.trigger {
        crate::advance::give_priority(state, casting.player);
    }
}

/// Resolve the top object of the stack (CR 608).
///
/// # Errors
///
/// [`EngineError::UnknownCard`] for a card missing from the index.
pub fn resolve_top(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
) -> Result<(), EngineError> {
    let Some(&id) = state.zones.stack.last() else { return Ok(()) };
    let card = state.card_of(cards, id)?.clone();
    let ability = state.object(id).ability;
    let controller = state.object(id).controller;
    let env = memory_env(state, id);
    let specs = specs_of(state, &card, id, ability);

    // CR 608.2b: a spell or ability with targets, none of which is still legal,
    // is removed from the stack without doing anything at all.
    if all_targets_illegal(cards, state, id, controller, &specs, &env)? {
        let object = state.object(id).reference();
        events::emit(cards, state, events, GameEvent::Fizzled { object });
        state.resolving = Some(id);
        return Ok(());
    }

    state.resolving = Some(id);
    let source = state.object(id).reference();
    let real_source = source_ref(state, id).unwrap_or(source);
    let scope = Scope::new(source_of(state, id), controller);
    match ability {
        // A delayed trigger is a program that was parked rather than one of a
        // card's abilities, so the object carries the program itself.
        _ if state.object(id).program.is_some() => {
            let program = state.object(id).program.clone().unwrap_or_default();
            state.frames.push(Frame::for_source(program, controller, Some(real_source), env));
        }
        Some(index) => {
            let ability = abilities_of(&card).get(index).cloned();
            let (effects, holds) = match &ability {
                Some(Ability::Activated(it)) => (it.effects.clone(), true),
                Some(Ability::Triggered(it)) => {
                    let holds = intervening_holds(cards, state, scope, &env, it)?;
                    let effects = if holds { triggered_program(it) } else { Vec::new() };
                    (effects, holds)
                }
                _ => (Vec::new(), true),
            };
            match ability.as_ref().and_then(Ability::modal) {
                Some(modal) if holds => {
                    push_mode_frames(state, modal, controller, Some(real_source), &env);
                }
                _ => {
                    state.frames.push(Frame::for_source(
                        effects,
                        controller,
                        Some(real_source),
                        env,
                    ));
                }
            }
        }
        None if is_permanent(&card) => enter_battlefield(cards, state, events, id, &card, &env),
        None => {
            let spell = card.abilities.iter().find_map(spell_ability);
            if let Some(modal) = spell.and_then(|it| it.modal.as_ref()) {
                push_mode_frames(state, modal, controller, Some(source), &env);
            } else {
                let effects = spell.map(|it| it.effects.clone()).unwrap_or_default();
                state.frames.push(Frame::for_source(effects, controller, Some(source), env));
            }
        }
    }
    events::emit(cards, state, events, GameEvent::Resolved { object: source });
    Ok(())
}

/// CR 603.4: whether a trigger's intervening-if clause still holds as it
/// resolves. It is checked **again** now, and an ability whose clause has
/// stopped holding does nothing at all — which is the whole reason losing the
/// Goblin in response is worth doing.
fn intervening_holds(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    env: &Env,
    ability: &carddsl::ability::TriggeredAbility,
) -> Result<bool, EngineError> {
    match &ability.intervening_if {
        Some(condition) => eval_condition(cards, state, scope, env, condition),
        None => Ok(true),
    }
}

/// What a triggered ability actually does when it resolves.
///
/// An `optional` trigger is wrapped in a `may`, because "you may draw a card"
/// is a question asked on resolution and the interpreter already knows how to
/// ask one.
pub(crate) fn triggered_program(
    ability: &carddsl::ability::TriggeredAbility,
) -> Vec<carddsl::effect::Effect> {
    if !ability.optional {
        return ability.effects.clone();
    }
    vec![carddsl::effect::Effect::May(carddsl::effect::May {
        player: None,
        prompt: ability.text.clone(),
        effects: ability.effects.clone(),
    })]
}

/// Resolve the chosen modes of a modal spell or ability, in printed order.
///
/// One frame per mode, pushed last-first so the first mode is on top and runs
/// first. Each frame gets the stack object's memory with *its own* targets
/// renumbered from zero, because a mode's `target` references count in the
/// mode's list: the stack object holds every chosen mode's targets end to end
/// (see [`chosen_specs`]), and this is where they are handed back.
fn push_mode_frames(
    state: &mut GameState,
    modal: &Modal,
    controller: PlayerId,
    source: Option<ObjectRef>,
    env: &Env,
) {
    let mut shared = env.clone();
    shared.retain(|key, _| !key.starts_with(TARGET_PREFIX));
    let mut offset = 0;
    let mut frames = Vec::new();
    for index in chosen_modes(env) {
        let Some(mode) = modal.modes.get(index) else { continue };
        let mut own = shared.clone();
        let slots = u32::try_from(mode.targets.len()).unwrap_or(u32::MAX);
        for slot in 0..slots {
            if let Some(chosen) = env.get(&target_key(offset + slot)) {
                own.insert(target_key(slot), chosen.clone());
            }
        }
        offset += slots;
        frames.push(Frame::for_source(mode.effects.clone(), controller, source, own));
    }
    state.frames.extend(frames.into_iter().rev());
}

/// What every [`target_key`] starts with.
const TARGET_PREFIX: &str = "target:";

/// A stack object's remembered choices, as a resolution's environment.
fn memory_env(state: &GameState, id: ObjectId) -> Env {
    state.object(id).memory.clone()
}

/// Whether a spell chose targets and every one of them is now illegal, which
/// is what makes it do nothing (CR 608.2b). One whose "up to" slots were all
/// left empty has no targets to lose.
fn all_targets_illegal(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
    controller: PlayerId,
    specs: &[TargetSpec],
    env: &Env,
) -> Result<bool, EngineError> {
    let source = source_ref(state, id).and_then(|it| state.resolve(it)).map_or(id, |it| it.id);
    let mut chose_any = false;
    for (index, spec) in specs.iter().enumerate() {
        let key = target_key(u32::try_from(index).unwrap_or(u32::MAX));
        let chosen = match env.get(&key) {
            Some(EnvValue::Object { object }) => vec![Target::Object(*object)],
            Some(EnvValue::Objects { objects }) => {
                objects.iter().map(|it| Target::Object(*it)).collect()
            }
            Some(EnvValue::Player { player }) => vec![Target::Player(*player)],
            _ => continue,
        };
        if chosen.is_empty() {
            continue;
        }
        chose_any = true;
        let legal = legal_targets(cards, state, controller, Some(source), spec)?;
        if chosen.iter().any(|it| legal.contains(it)) {
            return Ok(false);
        }
    }
    Ok(chose_any)
}

/// A permanent spell resolves: it becomes a permanent (CR 608.3).
fn enter_battlefield(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
    card: &CardDef,
    env: &Env,
) {
    // An Aura's target is what it will enchant, and it has to be read before the
    // move: changing zones invalidates every reference the spell was holding.
    let host = card
        .has_subtype(sba::AURA)
        .then(|| match env.get(&target_key(0)) {
            Some(EnvValue::Object { object }) => state.resolve(*object).map(|it| it.id),
            _ => None,
        })
        .flatten();
    events::move_zone(cards, state, events, id, Zone::Battlefield);
    if let Some(host) = host {
        crate::attach::attach(cards, state, events, id, host);
    }
}

/// The last part of a resolution: the spell leaves the stack (CR 608.2m).
///
/// Called once the frame a resolution pushed has run out, so that an effect that
/// reads "this" still finds the spell where it was.
pub fn finish_resolution(cards: &CardIndex, state: &mut GameState, events: &mut Vec<GameEvent>) {
    let Some(id) = state.resolving.take() else { return };
    if state.zones.stack.contains(&id) {
        if state.object(id).ability.is_some() {
            // CR 608.2m: an ability that has resolved ceases to exist.
            events::cease_to_exist(cards, state, events, id);
        } else {
            events::move_zone(cards, state, events, id, Zone::Graveyard);
        }
    }
    // CR 117.3b: the active player gets priority after something resolves.
    state.turn.consecutive_passes = 0;
    crate::advance::give_priority(state, state.turn.active);
}
