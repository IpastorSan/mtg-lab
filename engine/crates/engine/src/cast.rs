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
//! for a keyword (see [`crate::keywords`]). Modes are the one part of CR 601.2b
//! still missing: no v1 card in the fixture set is modal, and a modal one is not
//! offered rather than cast with every mode.

use carddsl::ability::Ability;
use carddsl::card::{CardDef, CardType};
use carddsl::cost::Cost;
use carddsl::keyword::Keyword;
use carddsl::selector::{ObjectSelector, ObjectTarget, TargetSpec};
use serde::{Deserialize, Serialize};

use crate::decision::{
    ACTIVATE, ActionKind, ActionOption, CAST, CHOOSE_MANUALLY, Choice, ChooseTargetsRequest,
    ChooseXRequest, Decision, DecisionRequest, PayAdditionalRequest, PayManaRequest, Timing,
    activate_id, card_id, cast_id, choice_for, mana_ability_id, mana_ability_in_id, object_in_id,
    player_choice_id, player_in_id,
};
use crate::error::EngineError;
use crate::events::{self, GameEvent};
use crate::frames::{Env, EnvValue, Frame, KICKED_KEY, Scope, X_KEY, target_key};
use crate::interpreter::{eval_condition, is_permanent};
use crate::keywords::abilities_of;
use crate::mana::{
    ManaCost, ManaPlan, ManaSource, ManaSymbol, ManaTap, auto_tap, letters, mana_abilities,
    mana_sources, pay_with, plan_for, spend, symbols,
};
use crate::state::{
    CardIndex, GameState, ManaPool, ObjectId, ObjectRef, Pending, PlayerId, QueuedTrigger, Zone,
};
use crate::{layers, sba};

/// A cast or an activation that has been announced but is not finished.
///
/// One at a time: CR 601 does not let a player start casting something in the
/// middle of casting something else.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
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
}

/// How far through CR 601 a cast has got.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CastStage {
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

/// The whole mana cost of what is being cast: printed, kicked and taxed.
fn total_cost(card: &CardDef, casting: &Casting) -> Result<ManaCost, EngineError> {
    let mut cost = mana_cost_of(card, casting.ability)?;
    if casting.kicked {
        for part in kicker_of(card).unwrap_or_default() {
            if let Cost::Mana(mana) = part {
                cost.symbols.extend(ManaCost::parse(&mana.mana)?.symbols);
            }
        }
    }
    Ok(taxed(cost, casting.cost_delta))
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
        .map(|selector| TargetSpec::Object(ObjectTarget { selector: selector.clone() }))
        .collect()
}

/// The spell ability of a card, if it has one.
fn spell_ability(ability: &Ability) -> Option<&carddsl::ability::SpellAbility> {
    match ability {
        Ability::Spell(it) => Some(it),
        _ => None,
    }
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
                if !layers::is_untargetable_by(cards, state, id, chooser)? {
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
                if !layers::is_untargetable_by(cards, state, id, chooser)? {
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
    let sources = mana_sources(cards, state, player)?;
    for id in &state.player(player).hand {
        let id = *id;
        let card = state.card_of(cards, id)?;
        if card.printed.types.contains(&CardType::Land) {
            continue;
        }
        let timing = timing_of(cards, state, card, id)?;
        if !timing_allows(state, player, timing) {
            continue;
        }
        let delta = layers::cost_modification(cards, state, player, id)?;
        let cost = taxed(mana_cost_of(card, None)?, delta);
        let Some(plan) = plan_for(state.player(player).mana_pool, &sources, &cost, 0) else {
            continue;
        };
        let specs = target_specs(card, None);
        if !all_targets_available(cards, state, player, None, &specs)? {
            continue;
        }
        let option = ActionOption {
            id: cast_id(id),
            text: format!("Cast {}", card.name),
            kind: ActionKind::Cast,
            object: Some(id),
            cost: card.printed.mana_cost.clone(),
            needs_targets: !specs.is_empty(),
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
    for id in &state.zones.battlefield {
        let id = *id;
        if layers::controller_of(state, id) != player {
            continue;
        }
        let card = state.card_of(cards, id)?;
        for (index, ability) in abilities_of(card).into_iter().enumerate() {
            let Ability::Activated(activated) = ability else { continue };
            let timing = crate::keywords::timing_of(card, index);
            if !timing_allows(state, player, timing) {
                continue;
            }
            // Mana abilities never go on the stack and are never an action a
            // player takes for its own sake (CR 605.1b); paying a cost is what
            // activates one, and that is [`crate::mana`]'s business.
            if activated.is_mana_ability
                || !can_pay_costs(cards, state, player, &sources, id, index)?
            {
                continue;
            }
            let specs = target_specs(card, Some(index));
            if !all_targets_available(cards, state, player, Some(id), &specs)? {
                continue;
            }
            options.push(ActionOption {
                id: activate_id(id, index),
                text: format!("{}: {}", card.name, activated.text),
                kind: ActionKind::Activate,
                object: Some(id),
                cost: None,
                needs_targets: !specs.is_empty(),
                timing,
            });
        }
    }
    Ok(options)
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
        if legal_targets(cards, state, player, source, spec)?.is_empty() {
            return Ok(false);
        }
    }
    Ok(true)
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
    for cost in costs_of(card, index) {
        let payable = match &cost {
            Cost::Mana(_) => true,
            Cost::Tap => {
                !state.object(source).tapped && !layers::is_summoning_sick(cards, state, source)?
            }
            Cost::Sacrifice(it) => matches!(it.what, carddsl::selector::Ref::This),
            Cost::PayLife(it) => {
                let scope = Scope::new(Some(source), player);
                let amount =
                    crate::interpreter::eval_amount(cards, state, scope, &Env::new(), &it.amount)?;
                state.player(player).life > amount
            }
            // A loyalty cost is paid by moving counters, and a planeswalker has
            // to have enough of them to spend (CR 606.3).
            Cost::Loyalty(it) => {
                it.change >= 0
                    || state.object(source).counters(carddsl::amount::CounterKind::Loyalty)
                        >= -it.change
            }
            Cost::RemoveCounters(it) => {
                let scope = Scope::new(Some(source), player);
                let amount =
                    crate::interpreter::eval_amount(cards, state, scope, &Env::new(), &it.amount)?;
                state.object(source).counters(it.counter) >= amount
            }
            // Discarding as a cost needs a `chooseCards` decision *during* cost
            // payment, which CR 601.2h allows but this milestone does not do;
            // such an ability is not offered rather than half-paid.
            //
            // The four v1 cost atoms below are the same answer for the same
            // reason: the DSL can say them (MTG-20), the interpreter pays them
            // in MTG-21, and until then an ability whose cost the engine cannot
            // pay must not appear on a priority request at all.
            Cost::Discard(_) | Cost::Untap | Cost::ExileFrom(_) => false,
        };
        if !payable {
            return Ok(false);
        }
    }
    let cost = mana_cost_of(card, Some(index))?;
    Ok(plan_for(state.player(player).mana_pool, sources, &cost, 0).is_some())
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
    let specs = target_specs(&card, action.ability);
    if !all_targets_available(cards, state, player, Some(action.object), &specs)? {
        return Err(illegal("nothing legal to target"));
    }
    let object = match action.ability {
        // CR 601.2a: the card goes on the stack, where it *is* the spell.
        None => {
            events::move_zone(cards, state, events, action.object, Zone::Stack);
            state.object_mut(action.object).controller = player;
            action.object
        }
        // CR 602.2a: an activated ability is a new object on the stack, which is
        // why it can outlive the permanent it came from.
        Some(index) => {
            let source = state.object(action.object).reference();
            let id = state.add_object(card.key.clone(), player, Zone::Stack, false);
            let object = state.object_mut(id);
            object.ability = Some(index);
            object.memory.insert(SOURCE_KEY.to_owned(), EnvValue::Object { object: source });
            id
        }
    };
    let cost_delta = match action.ability {
        // A cost-modifying static is written about the card a spell is cast
        // from, so it is read while the card is still there (CR 601.2f).
        None => layers::cost_modification(cards, state, player, action.object)?,
        Some(_) => 0,
    };
    state.casting = Some(Casting {
        player,
        object,
        ability: action.ability,
        stage: CastStage::ChooseX,
        x: 0,
        manual: action.manual,
        kicked: false,
        cost_delta,
        trigger: false,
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
        object.ability = queued.program.is_none().then_some(queued.ability_index);
        object.program.clone_from(&queued.program);
        object.memory = queued.env.clone();
        object.memory.insert(SOURCE_KEY.to_owned(), EnvValue::Object { object: source });
    }
    state.casting = Some(Casting {
        player: queued.controller,
        object: id,
        ability: Some(queued.ability_index),
        stage: CastStage::Targets { index: 0 },
        x: 0,
        manual: false,
        kicked: false,
        cost_delta: 0,
        trigger: true,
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
                let specs = target_specs(&card, casting.ability);
                match specs.get(index as usize) {
                    Some(spec) => {
                        if !ask_for_targets(cards, state, &casting, index, spec)? {
                            remove_untargeted_trigger(cards, state, events, &casting);
                        }
                        return Ok(());
                    }
                    None => set_stage(state, CastStage::Pay),
                }
            }
            CastStage::Pay if casting.trigger => {
                // CR 603.3: a trigger is simply on the stack once its targets
                // are chosen. Nobody announced it and nobody pays for it.
                finish(cards, state, events, &casting);
            }
            CastStage::Pay => {
                // One walk of the battlefield and one solve, whichever way this
                // goes: the plan is what an automatic payment spends, and what a
                // manual request hands over as its `payable` answer.
                let sources = mana_sources(cards, state, casting.player)?;
                let pool = state.player(casting.player).mana_pool;
                let found = plan_for(pool, &sources, &cost, casting.x);
                let automatic = if casting.manual { None } else { found.as_ref() };
                let Some(plan) = automatic else {
                    ask_for_mana(state, &casting, &cost, sources, pool, found.as_ref());
                    return Ok(());
                };
                pay(cards, state, events, &casting, &cost, plan)?;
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
    while auto_tap(cards, state, casting.player, cost, max + 1)?.is_some() {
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
    if auto_tap(cards, state, casting.player, &cost, casting.x)?.is_none() {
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

/// Ask for one target slot.
///
/// `false` when a trigger has nothing it could target, and nothing was asked:
/// a request with an empty `legal` list has no answer `one_of` would take. A
/// spell never gets here empty-handed, because [`begin`] refuses one whose
/// targets are not all available (CR 601.2c) — a trigger nobody chose to put
/// on the stack has no such gate in front of it.
fn ask_for_targets(
    cards: &CardIndex,
    state: &mut GameState,
    casting: &Casting,
    index: u32,
    spec: &TargetSpec,
) -> Result<bool, EngineError> {
    let source = source_of(state, casting.object);
    let targets = legal_targets(cards, state, casting.player, source, spec)?;
    if targets.is_empty() && casting.trigger {
        return Ok(false);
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
        min: 1,
        max: 1,
    }));
    Ok(true)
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
/// Takes the sources and the plan the [`CastStage::Pay`] arm already worked out
/// rather than asking for them again: the same battlefield answered both
/// questions a moment ago. `found` is what [`PayManaRequest::payable`] becomes —
/// `None` there means the solver could not pay the cost, and the request says so
/// by carrying no answer rather than by pretending to.
fn ask_for_mana(
    state: &mut GameState,
    casting: &Casting,
    cost: &ManaCost,
    sources: Vec<ManaSource>,
    pool: ManaPool,
    found: Option<&ManaPlan>,
) {
    let payable = found.map_or_else(Vec::new, |plan| {
        plan.taps
            .iter()
            .map(|tap| mana_ability_id(tap.source, tap.ability, &letters(&tap.produces)))
            .collect()
    });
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
        remaining: cost.to_symbols(),
        pool: pool.to_symbols(),
        options,
        payable,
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
    match (&pending.request, decision) {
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
            let chosen = one_of(&request.legal, &answer.ids)?;
            let target = target_in_id(state, &chosen)?;
            state
                .object_mut(casting.object)
                .memory
                .insert(target_key(request.index), target.env_value());
            // CR 603.2: "whenever this becomes the target of a spell" — ward is
            // built on it — is announced as the choice is made, not later.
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
            set_stage(state, CastStage::Targets { index: request.index + 1 });
        }
        (DecisionRequest::PayMana(request), Decision::PayMana(answer)) => {
            let card = state.card_of(cards, casting.object)?.clone();
            let cost = total_cost(&card, &casting)?;
            let plan = plan_from_ids(cards, state, &casting, request, &answer.ids, &cost)?;
            pay(cards, state, events, &casting, &cost, &plan)?;
            finish(cards, state, events, &casting);
        }
        _ => {
            return Err(EngineError::UnexpectedDecision { got: decision.kind().to_owned() });
        }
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
) -> Result<(), EngineError> {
    pay_with(cards, state, events, casting.player, cost, plan, casting.x)?;
    if let Some(index) = casting.ability {
        pay_other_costs(cards, state, events, casting, index)?;
    }
    Ok(())
}

/// Pay the non-mana costs of an activated ability.
fn pay_other_costs(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    casting: &Casting,
    index: usize,
) -> Result<(), EngineError> {
    let Some(source) = source_of(state, casting.object) else { return Ok(()) };
    let card = state.card_of(cards, source)?.clone();
    let scope = Scope::new(Some(source), casting.player);
    for cost in costs_of(&card, index) {
        match &cost {
            Cost::Tap => events::set_tapped(cards, state, events, source, true),
            Cost::Sacrifice(_) => crate::interpreter::sacrifice(cards, state, events, source),
            Cost::PayLife(it) => {
                let amount =
                    crate::interpreter::eval_count(cards, state, scope, &Env::new(), &it.amount)?;
                crate::interpreter::change_life(
                    cards,
                    state,
                    events,
                    casting.player,
                    amount,
                    false,
                );
            }
            Cost::RemoveCounters(it) => {
                let amount =
                    crate::interpreter::eval_count(cards, state, scope, &Env::new(), &it.amount)?;
                crate::interpreter::remove_counters(
                    cards, state, events, source, it.counter, amount,
                );
            }
            // CR 606.2: a loyalty cost moves loyalty counters, either way.
            Cost::Loyalty(it) => {
                let kind = carddsl::amount::CounterKind::Loyalty;
                let amount = u32::try_from(it.change.abs()).unwrap_or(0);
                if it.change >= 0 {
                    crate::interpreter::add_counters(cards, state, events, source, kind, amount);
                } else {
                    crate::interpreter::remove_counters(cards, state, events, source, kind, amount);
                }
            }
            // Mana was paid by the plan; the two costs `can_pay_costs` refuses
            // never reach here, because an ability carrying one is never
            // offered in the first place.
            Cost::Mana(_) | Cost::Discard(_) | Cost::Untap | Cost::ExileFrom(_) => {}
        }
    }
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
    let specs = target_specs(&card, ability);
    let env = memory_env(state, id);

    // CR 608.2b: a spell or ability with targets, none of which is still legal,
    // is removed from the stack without doing anything at all.
    if !specs.is_empty() && !any_target_legal(cards, state, id, controller, &specs, &env)? {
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
            let effects = match abilities_of(&card).get(index) {
                Some(Ability::Activated(it)) => it.effects.clone(),
                Some(Ability::Triggered(it)) => triggered_program(cards, state, scope, &env, it)?,
                _ => Vec::new(),
            };
            state.frames.push(Frame::for_source(effects, controller, Some(real_source), env));
        }
        None if is_permanent(&card) => enter_battlefield(cards, state, events, id, &card, &env),
        None => {
            let effects = card
                .abilities
                .iter()
                .find_map(spell_ability)
                .map(|it| it.effects.clone())
                .unwrap_or_default();
            state.frames.push(Frame::for_source(effects, controller, Some(source), env));
        }
    }
    events::emit(cards, state, events, GameEvent::Resolved { object: source });
    Ok(())
}

/// What a triggered ability actually does when it resolves.
///
/// Two rules live here and nowhere else. CR 603.4: an intervening-if clause is
/// checked **again** now, and an ability whose clause has stopped holding does
/// nothing at all — which is the whole reason losing the Goblin in response is
/// worth doing. And an `optional` trigger is wrapped in a `may`, because "you
/// may draw a card" is a question asked on resolution and the interpreter
/// already knows how to ask one.
fn triggered_program(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    env: &Env,
    ability: &carddsl::ability::TriggeredAbility,
) -> Result<Vec<carddsl::effect::Effect>, EngineError> {
    if let Some(condition) = &ability.intervening_if {
        if !eval_condition(cards, state, scope, env, condition)? {
            return Ok(Vec::new());
        }
    }
    if !ability.optional {
        return Ok(ability.effects.clone());
    }
    Ok(vec![carddsl::effect::Effect::May(carddsl::effect::May {
        player: None,
        prompt: ability.text.clone(),
        effects: ability.effects.clone(),
    })])
}

/// A stack object's remembered choices, as a resolution's environment.
fn memory_env(state: &GameState, id: ObjectId) -> Env {
    state.object(id).memory.clone()
}

/// Whether at least one of a spell's targets is still legal (CR 608.2b).
fn any_target_legal(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
    controller: PlayerId,
    specs: &[TargetSpec],
    env: &Env,
) -> Result<bool, EngineError> {
    let source = source_ref(state, id).and_then(|it| state.resolve(it)).map_or(id, |it| it.id);
    for (index, spec) in specs.iter().enumerate() {
        let key = target_key(u32::try_from(index).unwrap_or(u32::MAX));
        let chosen = match env.get(&key) {
            Some(EnvValue::Object { object }) => Target::Object(*object),
            Some(EnvValue::Player { player }) => Target::Player(*player),
            _ => continue,
        };
        let legal = legal_targets(cards, state, controller, Some(source), spec)?;
        if legal.contains(&chosen) {
            return Ok(true);
        }
    }
    Ok(false)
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
