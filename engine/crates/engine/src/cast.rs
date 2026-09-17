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
//! # What this milestone casts
//!
//! Instants, sorceries and permanents, with targets, paid with the auto-tapper
//! (see [`crate::mana`]) or by hand; and activated abilities that cost mana,
//! `{T}`, life, or sacrificing themselves. Modes, kicker and other optional
//! additional costs are v1: a card with one is simply not offered.

use carddsl::ability::Ability;
use carddsl::card::{CardDef, CardType};
use carddsl::cost::Cost;
use carddsl::keyword::Keyword;
use carddsl::selector::{ObjectSelector, ObjectTarget, TargetSpec};
use serde::{Deserialize, Serialize};

use crate::decision::{
    ACTIVATE, ActionKind, ActionOption, CAST, CHOOSE_MANUALLY, Choice, ChooseTargetsRequest,
    ChooseXRequest, Decision, DecisionRequest, PayManaRequest, Timing, activate_id, card_id,
    cast_id, choice_for, object_in_id, player_choice_id, player_in_id,
};
use crate::error::EngineError;
use crate::events::{self, GameEvent};
use crate::frames::{Env, EnvValue, Frame, Scope, X_KEY, is_permanent, target_key};
use crate::mana::{
    ManaCost, ManaPlan, ManaSource, ManaTap, auto_tap, mana_abilities, mana_sources, plan_for,
    spend, symbols,
};
use crate::state::{CardIndex, GameState, ObjectId, ObjectRef, Pending, PlayerId, Zone};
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
}

/// How far through CR 601 a cast has got.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CastStage {
    /// 601.2b: choose a value for `{X}`.
    ChooseX,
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
fn costs_of(card: &CardDef, index: usize) -> &[Cost] {
    match card.abilities.get(index) {
        Some(Ability::Activated(it)) => &it.costs,
        _ => &[],
    }
}

/// What a spell or ability asks a player to target.
///
/// An Aura is the special case: nothing is printed in its `targets`, but CR
/// 303.4a makes the Aura spell target what its Enchant keyword describes.
#[must_use]
pub fn target_specs(card: &CardDef, ability: Option<usize>) -> Vec<TargetSpec> {
    if let Some(index) = ability {
        return card.abilities.get(index).map(|it| it.targets().to_vec()).unwrap_or_default();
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
    let scope = Scope { source, controller: chooser };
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
        let timing = timing_of(card);
        if !timing_allows(state, player, timing) {
            continue;
        }
        let cost = mana_cost_of(card, None)?;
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
        if state.object(id).controller != player {
            continue;
        }
        let card = state.card_of(cards, id)?;
        for (index, ability) in card.abilities.iter().enumerate() {
            let Ability::Activated(activated) = ability else { continue };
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
                timing: Timing::Instant,
            });
        }
    }
    Ok(options)
}

/// When a card may be cast: instants and anything with flash, any time.
fn timing_of(card: &CardDef) -> Timing {
    let flash = card.abilities.iter().any(
        |it| matches!(it, Ability::Keyword(keyword) if matches!(keyword.keyword, Keyword::Flash)),
    );
    if flash || card.printed.types.contains(&CardType::Instant) {
        Timing::Instant
    } else {
        Timing::Sorcery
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
        let payable = match cost {
            Cost::Mana(_) => true,
            Cost::Tap => {
                !state.object(source).tapped && !layers::is_summoning_sick(cards, state, source)?
            }
            Cost::Sacrifice(it) => matches!(it.what, carddsl::selector::Ref::This),
            Cost::PayLife(it) => {
                let scope = Scope { source: Some(source), controller: player };
                let amount =
                    crate::frames::eval_amount(cards, state, scope, &Env::new(), &it.amount)?;
                state.player(player).life > amount
            }
            // Discarding as a cost needs a `chooseCards` decision *during* cost
            // payment, which CR 601.2h allows but this milestone does not do;
            // such an ability is not offered rather than half-paid.
            //
            // The four v1 cost atoms below are the same answer for the same
            // reason: the DSL can say them (MTG-20), the interpreter pays them
            // in MTG-21, and until then an ability whose cost the engine cannot
            // pay must not appear on a priority request at all.
            Cost::Discard(_)
            | Cost::Untap
            | Cost::RemoveCounters(_)
            | Cost::ExileFrom(_)
            | Cost::Loyalty(_) => false,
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

/// One mana ability per source, out of the ones a `payMana` request offered.
///
/// The answer to "which of these pay the cost" that is not a preference:
/// tapping one ability on every source pays whatever the auto-tapper could have
/// paid, and naming two abilities of one land would tap it once and take mana
/// twice. It lives next to [`action_in_id`] because that is the grammar it
/// reads, and both the random pilot and the scenario runner need the rule.
///
/// A `BTreeMap` so the answer comes out in object order whatever order the
/// request offered them in: a replay is a list of ids, and one that depended on
/// how the options happened to be built would stop matching the day they are
/// built differently.
#[must_use]
pub fn one_ability_per_source(request: &crate::decision::PayManaRequest) -> Vec<String> {
    let mut per_source: std::collections::BTreeMap<ObjectId, &str> =
        std::collections::BTreeMap::new();
    for option in &request.options {
        if let Some(action) = action_in_id(&option.id) {
            per_source.entry(action.object).or_insert(&option.id);
        }
    }
    per_source.into_values().map(ToOwned::to_owned).collect()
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
    state.casting = Some(Casting {
        player,
        object,
        ability: action.ability,
        stage: CastStage::ChooseX,
        x: 0,
        manual: action.manual,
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
        let cost = mana_cost_of(&card, casting.ability)?;
        match casting.stage {
            CastStage::ChooseX => {
                if cost.has_x() {
                    ask_for_x(cards, state, &casting, &cost)?;
                    return Ok(());
                }
                set_stage(state, CastStage::Targets { index: 0 });
            }
            CastStage::Targets { index } => {
                let specs = target_specs(&card, casting.ability);
                match specs.get(index as usize) {
                    Some(spec) => {
                        ask_for_targets(cards, state, &casting, index, spec)?;
                        return Ok(());
                    }
                    None => set_stage(state, CastStage::Pay),
                }
            }
            CastStage::Pay => {
                let plan = if casting.manual {
                    None
                } else {
                    auto_tap(cards, state, casting.player, &cost, casting.x)?
                };
                let Some(plan) = plan else {
                    ask_for_mana(cards, state, &casting, &cost)?;
                    return Ok(());
                };
                pay(cards, state, events, &casting, &cost, &plan)?;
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

/// Ask for one target slot.
fn ask_for_targets(
    cards: &CardIndex,
    state: &mut GameState,
    casting: &Casting,
    index: u32,
    spec: &TargetSpec,
) -> Result<(), EngineError> {
    let source = source_of(state, casting.object);
    let targets = legal_targets(cards, state, casting.player, source, spec)?;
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
    Ok(())
}

/// Ask the player to tap for mana themselves.
fn ask_for_mana(
    cards: &CardIndex,
    state: &mut GameState,
    casting: &Casting,
    cost: &ManaCost,
) -> Result<(), EngineError> {
    let options = mana_sources(cards, state, casting.player)?
        .into_iter()
        .flat_map(|source| {
            source.abilities.into_iter().map(move |ability| Choice {
                id: activate_id(source.object, ability.index),
                text: symbols(&ability.produces),
            })
        })
        .collect();
    let source = state.object(casting.object).reference();
    state.ask(DecisionRequest::PayMana(PayManaRequest {
        player: casting.player,
        source,
        remaining: cost.to_symbols(),
        options,
    }));
    Ok(())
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
            set_stage(state, CastStage::Targets { index: 0 });
        }
        (DecisionRequest::ChooseTargets(request), Decision::ChooseTargets(answer)) => {
            let chosen = one_of(&request.legal, &answer.ids)?;
            let target = target_in_id(state, &chosen)?;
            state
                .object_mut(casting.object)
                .memory
                .insert(target_key(request.index), target.env_value());
            set_stage(state, CastStage::Targets { index: request.index + 1 });
        }
        (DecisionRequest::PayMana(request), Decision::PayMana(answer)) => {
            let card = state.card_of(cards, casting.object)?.clone();
            let cost = mana_cost_of(&card, casting.ability)?;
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
    for id in ids {
        if !request.options.iter().any(|it| it.id == *id) {
            return Err(EngineError::IllegalDecision {
                id: id.clone(),
                reason: "that mana ability was not on offer".to_owned(),
            });
        }
        let action = action_in_id(id).ok_or_else(|| EngineError::IllegalDecision {
            id: id.clone(),
            reason: "not an ability id".to_owned(),
        })?;
        let index = action.ability.unwrap_or_default();
        let card = state.card_of(cards, action.object)?;
        let ability =
            mana_abilities(card)?.into_iter().find(|it| it.index == index).ok_or_else(|| {
                EngineError::IllegalDecision {
                    id: id.clone(),
                    reason: "not a mana ability".to_owned(),
                }
            })?;
        for mana in &ability.produces {
            pool.add(*mana, 1);
        }
        plan.taps.push(ManaTap {
            source: action.object,
            ability: index,
            produces: ability.produces,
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
    for tap in &plan.taps {
        events::set_tapped(cards, state, events, tap.source, true);
        for produced in &tap.produces {
            state.player_mut(casting.player).mana_pool.add(*produced, 1);
        }
        let mana = symbols(&tap.produces);
        events::emit(cards, state, events, GameEvent::ManaAdded { player: casting.player, mana });
    }
    let pool = state.player(casting.player).mana_pool;
    let left = spend(pool, cost, casting.x).ok_or_else(|| EngineError::IllegalDecision {
        id: cost.to_symbols(),
        reason: "the mana did not cover the cost".to_owned(),
    })?;
    state.player_mut(casting.player).mana_pool = left;
    let player = casting.player;
    let mana = cost.to_symbols();
    events::emit(cards, state, events, GameEvent::ManaSpent { player, mana });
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
    for cost in costs_of(&card, index) {
        match cost {
            Cost::Tap => events::set_tapped(cards, state, events, source, true),
            Cost::Sacrifice(_) => {
                let object = state.object(source).reference();
                events::emit(cards, state, events, GameEvent::Sacrificed { object });
                sba::die(cards, state, events, source);
            }
            Cost::PayLife(it) => {
                let scope = Scope { source: Some(source), controller: casting.player };
                let amount =
                    crate::frames::eval_amount(cards, state, scope, &Env::new(), &it.amount)?;
                state.player_mut(casting.player).life -= amount;
                let amount = u32::try_from(amount.max(0)).unwrap_or(0);
                events::emit(
                    cards,
                    state,
                    events,
                    GameEvent::LifeLost { player: casting.player, amount },
                );
            }
            // Mana was paid by the plan; the costs `can_pay_costs` refuses
            // never reach here, because an ability carrying one is never
            // offered in the first place.
            Cost::Mana(_)
            | Cost::Discard(_)
            | Cost::Untap
            | Cost::RemoveCounters(_)
            | Cost::ExileFrom(_)
            | Cost::Loyalty(_) => {}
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
    let event = match casting.ability {
        None => GameEvent::SpellCast { player: casting.player, object },
        Some(index) => {
            let source = source_ref(state, casting.object).unwrap_or(object);
            GameEvent::AbilityActivated { player: casting.player, source, index }
        }
    };
    events::emit(cards, state, events, event);
    state.casting = None;
    // CR 117.3c: whoever took the action keeps priority, and the round of passes
    // starts over.
    state.turn.consecutive_passes = 0;
    crate::advance::give_priority(state, casting.player);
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
    match ability {
        Some(index) => {
            let effects = match card.abilities.get(index) {
                Some(Ability::Activated(it)) => it.effects.clone(),
                _ => Vec::new(),
            };
            let real_source = source_ref(state, id).unwrap_or(source);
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
        attach(cards, state, events, id, host);
    }
}

/// Attach an Aura or Equipment to a permanent (CR 301.5c, 303.4).
///
/// Crate-visible because a scenario's setup attaches an Aura too
/// ([`crate::testing::scenario`]), and a board built by a second code path that
/// forgot the `Attached` event is a board where nothing hung off attachment
/// applies — the exact class of bug a scenario exists to catch.
pub(crate) fn attach(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
    host: ObjectId,
) {
    let to = state.object(host).reference();
    let object = state.object(id).reference();
    state.object_mut(id).attached_to = Some(to);
    state.object_mut(host).attachments.push(object);
    events::emit(cards, state, events, GameEvent::Attached { object, to });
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
