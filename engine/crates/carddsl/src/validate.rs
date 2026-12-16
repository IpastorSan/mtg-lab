//! The checks a card must pass before a game will load it.
//!
//! The JSON Schema says what *shape* a card has. These are the rules a
//! perfectly-shaped card can still break, because they are about agreement
//! between parts of the file rather than about any part on its own: an effect
//! that points at "the second target" of an ability that only asks for one, a
//! variable nothing binds, `enchanted` on a card that is not an Aura. Each of
//! those would compile, load and then hand the engine a reference it cannot
//! resolve halfway through a resolution, which is the worst moment to find out.
//!
//! Validation returns a list rather than a `Result`: a card with three problems
//! should report three problems, because the caller is usually a compiler loop
//! writing the reasons into `data/cards/gaps/` and not a program deciding
//! whether to continue.
//!
//! One check `docs/plan.md` asks of `validate_card` is **not** here yet: that
//! each ability's `text` is part of the printed oracle text, which is what
//! catches a model translating a card it half-remembers. It needs the compiler's
//! notion of how oracle text is split into abilities to say anything useful, and
//! that lands with the compiler in M2.

use std::collections::BTreeSet;
use std::fmt;

use crate::SCHEMA_VERSION;
use crate::ability::{Ability, Modal, ReplaceWith};
use crate::amount::{Amount, Comparison};
use crate::card::CardDef;
use crate::condition::Condition;
use crate::cost::Cost;
use crate::effect::Effect;
use crate::keyword::Keyword;
use crate::selector::{Affected, ObjectSelector, Ref, TargetSpec};
use crate::static_effect::StaticEffect;
use crate::trigger::{ReplacementEvent, TriggerEvent};

/// The subtype an Aura must have for `enchanted` to mean anything.
const AURA: &str = "Aura";

/// The subtype an Equipment must have for `equipped` to mean anything.
const EQUIPMENT: &str = "Equipment";

/// One reason a card was rejected.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Violation {
    /// Where in the card it was found, e.g. `abilities[1].effects[0].target`.
    pub path: String,
    /// What is wrong with it, in one line.
    pub message: String,
}

impl fmt::Display for Violation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.path, self.message)
    }
}

impl Violation {
    /// Record a problem found at `path`.
    fn new(path: impl Into<String>, message: impl Into<String>) -> Self {
        Self { path: path.into(), message: message.into() }
    }
}

/// Check a card for the rules the schema cannot express.
///
/// An empty list means the card is loadable. It does not mean the card is
/// *right* — that is what the per-card scenario tests are for.
#[must_use]
pub fn validate(def: &CardDef) -> Vec<Violation> {
    let mut violations = Vec::new();

    if def.meta.schema_version != SCHEMA_VERSION {
        violations.push(Violation::new(
            "meta.schemaVersion",
            format!(
                "card was compiled against schema version {}, this engine speaks {SCHEMA_VERSION}",
                def.meta.schema_version
            ),
        ));
    }

    for (index, ability) in def.abilities.iter().enumerate() {
        let path = format!("abilities[{index}]");
        let mut walk = Walk::default();
        walk.ability(&path, ability);
        let mut nested = std::mem::take(&mut walk.nested);
        check(def, ability, walk, ability.targets().len(), &mut violations);
        // A granted ability and a reflexive trigger are scopes of their own:
        // their targets are their own, and a granted trigger captures what its
        // own event does.
        while let Some((path, scope)) = nested.pop() {
            let mut walk = Walk::default();
            let (owner, declared) = match &scope {
                Nested::Granted(granted) => {
                    walk.ability(&path, granted);
                    (granted.as_ref(), granted.targets().len())
                }
                Nested::Reflexive(it) => {
                    walk.targets(&path, &it.targets);
                    walk.effects(&format!("{path}.effects"), &it.effects);
                    (ability, it.targets.len())
                }
            };
            nested.append(&mut walk.nested);
            check(def, owner, walk, declared, &mut violations);
        }

        // A mode is its own little ability: its `target` references count in
        // its own `targets`, and what it binds is its own.
        if let Some(modal) = ability.modal() {
            modal_shape(&path, ability, modal, &mut violations);
            for (index, mode) in modal.modes.iter().enumerate() {
                let path = format!("{path}.modal.modes[{index}]");
                let mut walk = Walk::default();
                walk.targets(&path, &mode.targets);
                walk.effects(&format!("{path}.effects"), &mode.effects);
                check(def, ability, walk, mode.targets.len(), &mut violations);
            }
        }
    }

    violations
}

/// The rules a `modal` has to keep that its shape alone does not say.
fn modal_shape(path: &str, ability: &Ability, modal: &Modal, violations: &mut Vec<Violation>) {
    let path = format!("{path}.modal");
    let count = u32::try_from(modal.modes.len()).unwrap_or(u32::MAX);
    if count < 2 {
        violations.push(Violation::new(
            format!("{path}.modes"),
            "a modal ability offers at least two modes; one mode is just the ability",
        ));
    }
    if modal.min == 0 || modal.min > modal.max || modal.max > count {
        violations.push(Violation::new(
            path.clone(),
            format!(
                "choose between {} and {} of {count} modes cannot be done: 1 <= min <= max <= \
                 the number of modes",
                modal.min, modal.max
            ),
        ));
    }
    if !ability.targets().is_empty() || !ability_effects(ability).is_empty() {
        violations.push(Violation::new(
            path.clone(),
            "a modal ability says everything in its modes: its own `targets` and `effects` \
             stay empty",
        ));
    }
    if matches!(ability, Ability::Triggered(it) if it.optional) {
        violations.push(Violation::new(
            path,
            "an optional trigger cannot also be modal; put the `may` inside the modes",
        ));
    }
}

/// The effects an ability lists outside any mode.
fn ability_effects(ability: &Ability) -> &[Effect] {
    match ability {
        Ability::Spell(it) => &it.effects,
        Ability::Activated(it) => &it.effects,
        Ability::Triggered(it) => &it.effects,
        Ability::Keyword(_)
        | Ability::Static(_)
        | Ability::Replacement(_)
        | Ability::CastingCost(_)
        | Ability::Unsupported(_) => &[],
    }
}

/// Hold what one walk found to the ability it was found in.
///
/// `declared` is how many targets the scope asks for: the ability's own, or a
/// mode's.
fn check(
    def: &CardDef,
    ability: &Ability,
    walk: Walk,
    declared: usize,
    violations: &mut Vec<Violation>,
) {
    let declared = u32::try_from(declared).unwrap_or(u32::MAX);
    // Only a trigger or a replacement captures the values a `triggered`
    // reference reads, and each event captures its own fixed set of names,
    // so one anywhere else has nothing to resolve against.
    let captured = captured_names(ability);
    let Walk { found, bound, .. } = walk;
    for (path, found) in found {
        match found {
            Found::TargetIndex(index) if index >= declared => violations.push(Violation::new(
                path,
                format!(
                    "target {index} does not exist: the ability asks for {declared}, \
                     numbered from 0"
                ),
            )),
            Found::Var(name) if !bound.contains(&name) => violations.push(Violation::new(
                path,
                format!(
                    "nothing binds the variable {name:?}; only `let`, `forEach` and \
                     `choose` bind one"
                ),
            )),
            Found::TriggerValue(name) if !captured.contains(&name.as_str()) => {
                violations.push(Violation::new(
                    path,
                    if captured.is_empty() {
                        format!(
                            "nothing captures {name:?}; only a triggered or replacement \
                             ability captures values"
                        )
                    } else {
                        format!("this event captures {captured:?}, not {name:?}")
                    },
                ));
            }
            Found::Enchanted if !def.has_subtype(AURA) => violations
                .push(Violation::new(path, format!("only an {AURA} has something it enchants"))),
            Found::Equipped if !def.has_subtype(EQUIPMENT) => violations.push(Violation::new(
                path,
                format!("only an {EQUIPMENT} has something it is attached to"),
            )),
            Found::ThisAndOther => violations.push(Violation::new(
                path,
                "`self` and `other` contradict each other: one is only the source, the \
                 other everything but it",
            )),
            Found::Shape(message) => violations.push(Violation::new(path, message)),
            Found::IsNeedsChoices => violations.push(Violation::new(
                path,
                "a selector's `is` may only be `self`, `enchanted` or `equipped`: a selector \
                 is read when no target or variable has been chosen",
            )),
            Found::AlternativeZone => violations.push(Violation::new(
                path,
                "an `anyOf` alternative is looked for in the zone of the selector around it; \
                 put the `zone` there",
            )),
            Found::This if matches!(ability, Ability::Spell(_)) => {
                violations.push(Violation::new(
                    path,
                    "a spell has no permanent for `self` to be; it means the source of a \
                     permanent's ability",
                ));
            }
            Found::TargetIndex(_)
            | Found::Var(_)
            | Found::TriggerValue(_)
            | Found::Enchanted
            | Found::Equipped
            | Found::This => {}
        }
    }
}

/// The names this ability's event captures, which its effects may read back.
///
/// Empty for the five shapes that watch no event, which is what makes a
/// `triggered` reference on a plain spell a violation rather than a lookup.
fn captured_names(ability: &Ability) -> &'static [&'static str] {
    match ability {
        Ability::Triggered(it) => it.on.captures(),
        Ability::Replacement(it) => it.event.captures(),
        Ability::Keyword(_)
        | Ability::Spell(_)
        | Ability::Activated(_)
        | Ability::Static(_)
        | Ability::CastingCost(_)
        | Ability::Unsupported(_) => &[],
    }
}

/// Something a walk found that [`validate`] has an opinion about.
#[derive(Debug)]
enum Found {
    /// A reference to the ability's nth target.
    TargetIndex(u32),
    /// A reference to a named variable.
    Var(String),
    /// A reference to a value the trigger captured.
    TriggerValue(String),
    /// A reference to what an Aura enchants.
    Enchanted,
    /// A reference to what an Equipment is attached to.
    Equipped,
    /// A selector with `self: true`, which only an ability of a permanent can mean.
    This,
    /// A selector with both `self: true` and `other: true`, which matches nothing.
    ThisAndOther,
    /// An `anyOf` alternative with a `zone` of its own, which is never read.
    AlternativeZone,
    /// A selector `is` naming something only a resolving ability knows.
    IsNeedsChoices,
    /// A shape the schema allows and the rules do not, said in one line.
    Shape(&'static str),
}

/// What a sacrifice cost with neither half is told.
const SACRIFICE_NAMES_NOTHING: &str =
    "a sacrifice cost says `what` (the card names it) or `selector` (the payer picks one)";

/// What a `oneOf` cost with fewer than two alternatives is told.
const ONE_OPTION: &str = "a `oneOf` cost offers at least two alternatives; one is just the cost";

/// Collects every mention worth checking, tagged with where it was found.
///
/// The walk is one method per type of the DSL, which is tedious to read once and
/// then never surprising: when a new variant is added, the `match` here stops
/// compiling until someone decides what validation thinks of it.
///
/// Binding is collected in the same pass rather than in a second one. Scope is
/// deliberately flat: a name bound anywhere in the ability counts as bound
/// everywhere in it. Checking that a `let` encloses its readers would mean
/// modelling scope, and the shape it would catch — a variable read in a branch
/// that never binds it — is one the interpreter reports the moment it resolves.
#[derive(Debug, Default)]
struct Walk {
    /// Every reference worth an opinion, with the path it was found at.
    found: Vec<(String, Found)>,
    /// Every name a binding effect introduces.
    bound: BTreeSet<String>,
    /// The scopes found inside this one, checked on their own afterwards.
    nested: Vec<(String, Nested)>,
}

/// A scope inside an ability, whose `target` references count in its own list.
#[derive(Debug)]
enum Nested {
    /// An ability granted to something else, which is its own ability.
    Granted(Box<Ability>),
    /// A reflexive trigger, with its own targets.
    Reflexive(crate::effect::ReflexiveTrigger),
}

impl Walk {
    fn ability(&mut self, path: &str, ability: &Ability) {
        match ability {
            Ability::Keyword(it) => self.keyword(&format!("{path}.keyword"), &it.keyword),
            Ability::Spell(it) => {
                self.targets(path, &it.targets);
                self.costs(&format!("{path}.additionalCosts"), &it.additional_costs);
                self.effects(&format!("{path}.effects"), &it.effects);
            }
            Ability::Activated(it) => {
                self.targets(path, &it.targets);
                self.costs(&format!("{path}.costs"), &it.costs);
                self.effects(&format!("{path}.effects"), &it.effects);
            }
            Ability::Triggered(it) => {
                self.trigger(&format!("{path}.on"), &it.on);
                self.targets(path, &it.targets);
                for (name, condition) in
                    [("condition", &it.condition), ("interveningIf", &it.intervening_if)]
                {
                    if let Some(condition) = condition {
                        self.condition(&format!("{path}.{name}"), condition);
                    }
                }
                self.effects(&format!("{path}.effects"), &it.effects);
            }
            Ability::Static(it) => {
                self.static_effect(&format!("{path}.effect"), &it.effect);
                if let Some(condition) = &it.condition {
                    self.condition(&format!("{path}.condition"), condition);
                }
            }
            Ability::CastingCost(it) => self.costs(&format!("{path}.costs"), &it.costs),
            Ability::Replacement(it) => {
                self.replacement(&format!("{path}.event"), &it.event);
                if let Some(condition) = &it.condition {
                    self.condition(&format!("{path}.condition"), condition);
                }
                match &it.replace_with {
                    ReplaceWith::Effects(with) => {
                        self.effects(&format!("{path}.replaceWith.effects"), &with.effects);
                    }
                    ReplaceWith::Prevent => {}
                }
            }
            Ability::Unsupported(_) => {}
        }
    }

    fn targets(&mut self, path: &str, targets: &[TargetSpec]) {
        for (index, target) in targets.iter().enumerate() {
            let path = format!("{path}.targets[{index}]");
            match target {
                TargetSpec::Object(it) => self.selector(&format!("{path}.selector"), &it.selector),
                TargetSpec::Player(_) | TargetSpec::Any => {}
            }
        }
    }

    fn costs(&mut self, path: &str, costs: &[Cost]) {
        for (index, cost) in costs.iter().enumerate() {
            let path = format!("{path}[{index}]");
            match cost {
                Cost::Sacrifice(it) => {
                    if let Some(what) = &it.what {
                        self.reference(&format!("{path}.what"), what);
                    } else if it.selector.is_none() {
                        self.found.push((path.clone(), Found::Shape(SACRIFICE_NAMES_NOTHING)));
                    }
                    self.maybe_selector(&format!("{path}.selector"), it.selector.as_ref());
                }
                Cost::OneOf(it) => {
                    if it.options.len() < 2 {
                        self.found.push((format!("{path}.options"), Found::Shape(ONE_OPTION)));
                    }
                    for (index, option) in it.options.iter().enumerate() {
                        self.costs(&format!("{path}.options[{index}]"), option);
                    }
                }
                Cost::PayLife(it) => self.amount(&format!("{path}.amount"), &it.amount),
                Cost::Discard(it) => {
                    self.amount(&format!("{path}.amount"), &it.amount);
                    self.maybe_selector(&format!("{path}.selector"), it.selector.as_ref());
                }
                Cost::RemoveCounters(it) => {
                    self.reference(&format!("{path}.what"), &it.what);
                    self.amount(&format!("{path}.amount"), &it.amount);
                }
                Cost::RemoveCountersAmong(it) => {
                    self.selector(&format!("{path}.selector"), &it.selector);
                    self.amount(&format!("{path}.amount"), &it.amount);
                }
                Cost::ExileFrom(it) => {
                    self.maybe_selector(&format!("{path}.selector"), it.selector.as_ref());
                    self.amount(&format!("{path}.amount"), &it.amount);
                }
                Cost::Mana(_) | Cost::Tap | Cost::Untap | Cost::Loyalty(_) => {}
            }
        }
    }

    fn keyword(&mut self, path: &str, keyword: &Keyword) {
        match keyword {
            Keyword::Enchant(it) => self.selector(&format!("{path}.selector"), &it.selector),
            Keyword::Equip(it) => self.costs(&format!("{path}.cost"), &it.cost),
            Keyword::Kicker(it) => self.costs(&format!("{path}.cost"), &it.cost),
            Keyword::Ward(it) => self.costs(&format!("{path}.cost"), &it.cost),
            Keyword::Flashback(it) => self.costs(&format!("{path}.cost"), &it.cost),
            Keyword::Affinity(it) => self.selector(&format!("{path}.selector"), &it.selector),
            Keyword::HexproofFrom(it) => {
                self.selector(&format!("{path}.selector"), &it.selector);
            }
            Keyword::Prowess
            | Keyword::Flying
            | Keyword::Reach
            | Keyword::Menace
            | Keyword::Defender
            | Keyword::Vigilance
            | Keyword::Haste
            | Keyword::Trample
            | Keyword::FirstStrike
            | Keyword::DoubleStrike
            | Keyword::Deathtouch
            | Keyword::Lifelink
            | Keyword::Indestructible
            | Keyword::Hexproof
            | Keyword::Flash => {}
        }
    }

    fn effects(&mut self, path: &str, effects: &[Effect]) {
        for (index, effect) in effects.iter().enumerate() {
            self.effect(&format!("{path}[{index}]"), effect);
        }
    }

    #[expect(
        clippy::too_many_lines,
        reason = "one arm per verb of the DSL: splitting it up would only hide which verbs are \
                  covered, and the compiler checks that all of them are"
    )]
    fn effect(&mut self, path: &str, effect: &Effect) {
        match effect {
            Effect::DealDamage(it) => {
                self.reference(&format!("{path}.target"), &it.target);
                self.amount(&format!("{path}.amount"), &it.amount);
                if let Some(source) = &it.source {
                    self.reference(&format!("{path}.source"), source);
                }
            }
            Effect::Destroy(it) => self.reference(&format!("{path}.target"), &it.target),
            Effect::Tap(it) => self.reference(&format!("{path}.target"), &it.target),
            Effect::Untap(it) => self.reference(&format!("{path}.target"), &it.target),
            Effect::Fight(it) => {
                self.reference(&format!("{path}.first"), &it.first);
                self.reference(&format!("{path}.second"), &it.second);
            }
            Effect::PreventDamage(it) => {
                self.reference(&format!("{path}.target"), &it.target);
                if let Some(amount) = &it.amount {
                    self.amount(&format!("{path}.amount"), amount);
                }
            }
            Effect::Counter(it) => {
                self.reference(&format!("{path}.target"), &it.target);
                self.costs(&format!("{path}.unlessPays"), &it.unless_pays);
            }
            Effect::Exile(it) => self.reference(&format!("{path}.target"), &it.target),
            Effect::ReturnToHand(it) => self.reference(&format!("{path}.target"), &it.target),
            Effect::PutOntoBattlefield(it) => {
                self.reference(&format!("{path}.target"), &it.target);
                if let Some(controller) = &it.controller {
                    self.reference(&format!("{path}.controller"), controller);
                }
                if let Some(counters) = &it.counters {
                    self.amount(&format!("{path}.counters.amount"), &counters.amount);
                }
            }
            Effect::Sacrifice(it) => self.reference(&format!("{path}.target"), &it.target),
            Effect::Attach(it) => {
                if let Some(attachment) = &it.attachment {
                    self.reference(&format!("{path}.attachment"), attachment);
                }
                self.reference(&format!("{path}.to"), &it.to);
            }
            Effect::ExileTopMayPlay(it) => {
                self.reference(&format!("{path}.player"), &it.player);
                self.amount(&format!("{path}.count"), &it.count);
                if let Some(choose) = &it.choose {
                    self.amount(&format!("{path}.choose"), choose);
                }
            }
            Effect::RevealUntil(it) => {
                self.reference(&format!("{path}.player"), &it.player);
                self.selector(&format!("{path}.selector"), &it.selector);
            }
            Effect::LookAtTop(it) => {
                self.reference(&format!("{path}.player"), &it.player);
                self.selector(&format!("{path}.selector"), &it.selector);
                self.amount(&format!("{path}.count"), &it.count);
                self.amount(&format!("{path}.upTo"), &it.up_to);
            }
            Effect::SearchLibrary(it) => {
                self.reference(&format!("{path}.player"), &it.player);
                self.selector(&format!("{path}.selector"), &it.selector);
                self.amount(&format!("{path}.count"), &it.count);
            }
            Effect::CreateToken(it) => {
                self.reference(&format!("{path}.controller"), &it.controller);
                self.amount(&format!("{path}.count"), &it.count);
                if let Some(bind) = &it.bind {
                    self.bound.insert(bind.clone());
                }
                self.effects(&format!("{path}.effects"), &it.effects);
            }
            Effect::SeparatePiles(it) => {
                self.reference(&format!("{path}.player"), &it.player);
                self.amount(&format!("{path}.count"), &it.count);
                self.reference(&format!("{path}.chooser"), &it.chooser);
            }
            Effect::CreateTokenCopy(it) => {
                self.reference(&format!("{path}.of"), &it.of);
                self.reference(&format!("{path}.controller"), &it.controller);
            }
            Effect::Draw(it)
            | Effect::Mill(it)
            | Effect::GainLife(it)
            | Effect::LoseLife(it)
            | Effect::Scry(it)
            | Effect::Surveil(it) => self.player_and_amount(path, &it.player, &it.amount),
            Effect::Discard(it) => self.player_and_amount(path, &it.player, &it.amount),
            Effect::AddMana(it) => {
                self.reference(&format!("{path}.player"), &it.player);
                if let Some(only) = &it.spend_only {
                    self.selector(&format!("{path}.spendOnly"), only);
                }
            }
            Effect::PumpPt(it) => {
                self.reference(&format!("{path}.target"), &it.target);
                self.amount(&format!("{path}.power"), &it.power);
                self.amount(&format!("{path}.toughness"), &it.toughness);
            }
            Effect::SetPt(it) => {
                self.reference(&format!("{path}.target"), &it.target);
                self.amount(&format!("{path}.power"), &it.power);
                self.amount(&format!("{path}.toughness"), &it.toughness);
            }
            Effect::GainKeyword(it) => {
                self.reference(&format!("{path}.target"), &it.target);
                self.keywords(&format!("{path}.keywords"), &it.keywords);
            }
            Effect::GrantAbility(it) => {
                self.reference(&format!("{path}.target"), &it.target);
                self.nested.push((format!("{path}.ability"), Nested::Granted(it.ability.clone())));
            }
            Effect::LoseAllAbilities(it) => self.reference(&format!("{path}.target"), &it.target),
            Effect::AddType(it) => self.reference(&format!("{path}.target"), &it.target),
            Effect::CantAttack(it) | Effect::CantBlock(it) | Effect::CantBeBlocked(it) => {
                self.reference(&format!("{path}.target"), &it.target);
            }
            Effect::AddCounters(it) => {
                self.reference(&format!("{path}.target"), &it.target);
                self.amount(&format!("{path}.amount"), &it.amount);
            }
            Effect::RemoveCounters(it) => {
                self.reference(&format!("{path}.target"), &it.target);
                self.amount(&format!("{path}.amount"), &it.amount);
            }
            Effect::GainControl(it) => {
                self.reference(&format!("{path}.target"), &it.target);
                self.reference(&format!("{path}.controller"), &it.controller);
            }
            Effect::If(it) => {
                self.condition(&format!("{path}.condition"), &it.condition);
                self.effects(&format!("{path}.then"), &it.then);
                self.effects(&format!("{path}.otherwise"), &it.otherwise);
            }
            Effect::ForEach(it) => {
                self.selector(&format!("{path}.selector"), &it.selector);
                self.bound.insert(it.bind.clone());
                self.effects(&format!("{path}.effects"), &it.effects);
            }
            Effect::Let(it) => {
                self.amount(&format!("{path}.amount"), &it.amount);
                self.bound.insert(it.name.clone());
                self.effects(&format!("{path}.effects"), &it.effects);
            }
            Effect::Choose(it) => {
                self.reference(&format!("{path}.player"), &it.player);
                self.selector(&format!("{path}.selector"), &it.selector);
                self.amount(&format!("{path}.count"), &it.count);
                self.bound.insert(it.bind.clone());
                self.effects(&format!("{path}.effects"), &it.effects);
            }
            Effect::May(it) => {
                if let Some(player) = &it.player {
                    self.reference(&format!("{path}.player"), player);
                }
                self.effects(&format!("{path}.effects"), &it.effects);
            }
            Effect::Repeat(it) => {
                self.amount(&format!("{path}.times"), &it.times);
                self.effects(&format!("{path}.effects"), &it.effects);
            }
            Effect::DelayedTrigger(it) => self.effects(&format!("{path}.effects"), &it.effects),
            Effect::UnlessPays(it) | Effect::MayPay(it) => {
                self.reference(&format!("{path}.player"), &it.player);
                self.costs(&format!("{path}.cost"), &it.cost);
                self.effects(&format!("{path}.effects"), &it.effects);
            }
            Effect::ReflexiveTrigger(it) => {
                self.nested.push((path.to_owned(), Nested::Reflexive(it.clone())));
            }
            Effect::AdditionalCombatPhase(_) => {}
            // Checked as the replacement ability it amounts to, so that its
            // `triggered` values are its event's.
            Effect::CreateReplacement(it) => {
                self.reference(&format!("{path}.target"), &it.target);
                let ability = Ability::Replacement(crate::ability::ReplacementAbility {
                    text: String::new(),
                    event: it.event.clone(),
                    condition: None,
                    replace_with: it.replace_with.clone(),
                });
                self.nested.push((path.to_owned(), Nested::Granted(Box::new(ability))));
            }
        }
    }

    /// The effects that are only ever "this player, this many".
    fn player_and_amount(&mut self, path: &str, player: &Ref, amount: &Amount) {
        self.reference(&format!("{path}.player"), player);
        self.amount(&format!("{path}.amount"), amount);
    }

    fn static_effect(&mut self, path: &str, effect: &StaticEffect) {
        match effect {
            StaticEffect::ModifyPt(it) => {
                self.affected(&format!("{path}.affects"), &it.affects);
                self.amount(&format!("{path}.power"), &it.power);
                self.amount(&format!("{path}.toughness"), &it.toughness);
            }
            StaticEffect::SetPt(it) => {
                self.affected(&format!("{path}.affects"), &it.affects);
                self.amount(&format!("{path}.power"), &it.power);
                self.amount(&format!("{path}.toughness"), &it.toughness);
            }
            StaticEffect::GrantKeywords(it) => {
                self.affected(&format!("{path}.affects"), &it.affects);
                self.keywords(&format!("{path}.keywords"), &it.keywords);
            }
            StaticEffect::GrantAbility(it) => {
                self.affected(&format!("{path}.affects"), &it.affects);
                self.nested.push((format!("{path}.ability"), Nested::Granted(it.ability.clone())));
            }
            StaticEffect::AddTypes(it) => self.affected(&format!("{path}.affects"), &it.affects),
            StaticEffect::Cda(it) => {
                self.affected(&format!("{path}.affects"), &it.affects);
                for (name, amount) in [("power", &it.power), ("toughness", &it.toughness)] {
                    if let Some(amount) = amount {
                        self.amount(&format!("{path}.{name}"), amount);
                    }
                }
            }
            StaticEffect::CantAttack(it)
            | StaticEffect::CantBlock(it)
            | StaticEffect::MustAttack(it)
            | StaticEffect::EntersTapped(it)
            | StaticEffect::DoesntUntap(it)
            | StaticEffect::CantBeCountered(it)
            | StaticEffect::HasFlash(it) => {
                self.affected(&format!("{path}.affects"), &it.affects);
            }
            StaticEffect::CantBeBlockedBy(it) => {
                self.affected(&format!("{path}.affects"), &it.affects);
                self.selector(&format!("{path}.blockers"), &it.blockers);
            }
            StaticEffect::CantBeTargeted(it) => {
                self.affected(&format!("{path}.affects"), &it.affects);
            }
            StaticEffect::CostModification(it) => {
                self.selector(&format!("{path}.affects"), &it.affects);
                self.amount(&format!("{path}.generic"), &it.generic);
            }
            StaticEffect::EntersWithCounters(it) => {
                self.affected(&format!("{path}.affects"), &it.affects);
                self.amount(&format!("{path}.amount"), &it.amount);
            }
            StaticEffect::MaxHandSize(it) => {
                if let Some(size) = &it.size {
                    self.amount(&format!("{path}.size"), size);
                }
            }
            StaticEffect::AdditionalLandDrop(_)
            | StaticEffect::CantGainLife(_)
            | StaticEffect::LookAtTopOfLibrary(_) => {}
            StaticEffect::CastFromLibraryTop(it) | StaticEffect::SpendManaAsAnyType(it) => {
                self.selector(&format!("{path}.spells"), &it.spells);
            }
            StaticEffect::CastFromGraveyard(it) => {
                self.costs(&format!("{path}.additionalCosts"), &it.additional_costs);
            }
        }
    }

    fn trigger(&mut self, path: &str, event: &TriggerEvent) {
        match event {
            TriggerEvent::EntersBattlefield(it)
            | TriggerEvent::LeavesBattlefield(it)
            | TriggerEvent::Dies(it)
            | TriggerEvent::Attacks(it)
            | TriggerEvent::Blocks(it)
            | TriggerEvent::BecomesBlocked(it)
            | TriggerEvent::Sacrificed(it)
            | TriggerEvent::Tapped(it)
            | TriggerEvent::Untapped(it)
            | TriggerEvent::TokenCreated(it) => {
                self.selector(&format!("{path}.object"), &it.object);
            }
            TriggerEvent::DealsDamage(it) | TriggerEvent::DealtDamage(it) => {
                self.selector(&format!("{path}.object"), &it.object);
            }
            TriggerEvent::SpellCast(it) => self.selector(&format!("{path}.spell"), &it.spell),
            TriggerEvent::CounterPlaced(it) => {
                self.selector(&format!("{path}.object"), &it.object);
            }
            TriggerEvent::Discards(it) | TriggerEvent::LandPlayed(it) => {
                self.maybe_selector(&format!("{path}.object"), it.object.as_ref());
            }
            TriggerEvent::OneOrMore(it) => self.trigger(&format!("{path}.event"), &it.event),
            TriggerEvent::LifeGained(_)
            | TriggerEvent::LifeLost(_)
            | TriggerEvent::Draws(_)
            | TriggerEvent::BecomesTarget(_)
            | TriggerEvent::PhaseStep(_) => {}
        }
    }

    fn replacement(&mut self, path: &str, event: &ReplacementEvent) {
        match event {
            ReplacementEvent::WouldBeDealtDamage(it) | ReplacementEvent::WouldDealDamage(it) => {
                self.selector(&format!("{path}.object"), &it.object);
            }
            ReplacementEvent::WouldDie(it) | ReplacementEvent::WouldEnterBattlefield(it) => {
                self.selector(&format!("{path}.object"), &it.object);
            }
            ReplacementEvent::WouldBePutIntoGraveyard(it) => {
                self.selector(&format!("{path}.object"), &it.object);
            }
            ReplacementEvent::WouldDraw(_) | ReplacementEvent::WouldGainLife(_) => {}
        }
    }

    fn affected(&mut self, path: &str, affected: &Affected) {
        match affected {
            Affected::Object(it) => self.reference(&format!("{path}.object"), &it.object),
            Affected::Matching(it) => self.selector(&format!("{path}.selector"), &it.selector),
        }
    }

    fn condition(&mut self, path: &str, condition: &Condition) {
        match condition {
            Condition::Compare(it) => {
                self.amount(&format!("{path}.left"), &it.left);
                self.amount(&format!("{path}.right"), &it.right);
            }
            Condition::Exists(it) => self.selector(&format!("{path}.selector"), &it.selector),
            Condition::Matches(it) => {
                self.reference(&format!("{path}.object"), &it.object);
                self.selector(&format!("{path}.selector"), &it.selector);
            }
            Condition::ThisTurn(it) => {
                self.trigger(&format!("{path}.event"), &it.event);
                if let Some(at_least) = &it.at_least {
                    self.amount(&format!("{path}.atLeast"), at_least);
                }
            }
            Condition::Not(it) => self.condition(&format!("{path}.condition"), &it.condition),
            Condition::And(it) => self.conditions(&format!("{path}.conditions"), &it.conditions),
            Condition::Or(it) => self.conditions(&format!("{path}.conditions"), &it.conditions),
            Condition::WasKicked
            | Condition::IsYourTurn
            | Condition::Phase(_)
            | Condition::SelfIsAttacking
            | Condition::SelfIsBlocking => {}
        }
    }

    fn conditions(&mut self, path: &str, conditions: &[Condition]) {
        for (index, condition) in conditions.iter().enumerate() {
            self.condition(&format!("{path}[{index}]"), condition);
        }
    }

    fn amount(&mut self, path: &str, amount: &Amount) {
        match amount {
            Amount::Var(it) => self.found.push((path.to_owned(), Found::Var(it.name.clone()))),
            Amount::Count(it) => self.selector(&format!("{path}.of"), &it.of),
            Amount::CountersOn(it) => self.reference(&format!("{path}.object"), &it.object),
            Amount::PowerOf(it) => self.reference(&format!("{path}.object"), &it.object),
            Amount::ToughnessOf(it) => self.reference(&format!("{path}.object"), &it.object),
            Amount::ManaValueOf(it) => self.reference(&format!("{path}.object"), &it.object),
            Amount::Life(it) => self.reference(&format!("{path}.player"), &it.player),
            Amount::HandSize(it) => self.reference(&format!("{path}.player"), &it.player),
            Amount::Add(it)
            | Amount::Sub(it)
            | Amount::Mul(it)
            | Amount::Max(it)
            | Amount::Min(it) => {
                self.amount(&format!("{path}.left"), &it.left);
                self.amount(&format!("{path}.right"), &it.right);
            }
            Amount::Half(it) => self.amount(&format!("{path}.of"), &it.of),
            Amount::Triggered(it) => {
                self.found.push((path.to_owned(), Found::TriggerValue(it.var.clone())));
            }
            Amount::Const(_) | Amount::X => {}
        }
    }

    fn keywords(&mut self, path: &str, keywords: &[Keyword]) {
        for (index, keyword) in keywords.iter().enumerate() {
            self.keyword(&format!("{path}[{index}]"), keyword);
        }
    }

    /// Walk a selector that may not be there.
    ///
    /// `path` is the field's whole path and not the struct around it: the field
    /// is called `selector` on a cost and `object` on a trigger, and a violation
    /// reported at a path the card file does not have is worse than no path.
    fn maybe_selector(&mut self, path: &str, selector: Option<&ObjectSelector>) {
        if let Some(selector) = selector {
            self.selector(path, selector);
        }
    }

    fn selector(&mut self, path: &str, selector: &ObjectSelector) {
        for (name, comparison) in [
            ("power", &selector.power),
            ("toughness", &selector.toughness),
            ("manaValue", &selector.mana_value),
        ] {
            if let Some(Comparison { value, .. }) = comparison {
                self.amount(&format!("{path}.{name}.value"), value);
            }
        }
        self.keywords(&format!("{path}.keywords"), &selector.keywords);
        self.keywords(&format!("{path}.excludingKeywords"), &selector.excluding_keywords);
        if selector.this == Some(true) {
            let found =
                if selector.other == Some(true) { Found::ThisAndOther } else { Found::This };
            self.found.push((format!("{path}.self"), found));
        }
        if let Some(attached_to) = &selector.attached_to {
            self.reference(&format!("{path}.attachedTo"), attached_to);
        }
        if let Some(is) = &selector.is {
            let path = format!("{path}.is");
            match is {
                Ref::This | Ref::Enchanted | Ref::Equipped => self.reference(&path, is),
                _ => self.found.push((path, Found::IsNeedsChoices)),
            }
        }
        for (index, alternative) in selector.any_of.iter().enumerate() {
            let path = format!("{path}.anyOf[{index}]");
            if alternative.zone.is_some() {
                self.found.push((format!("{path}.zone"), Found::AlternativeZone));
            }
            self.selector(&path, alternative);
        }
    }

    fn reference(&mut self, path: &str, reference: &Ref) {
        let found = match reference {
            Ref::Target(it) | Ref::TargetController(it) => Found::TargetIndex(it.index),
            Ref::Var(it) => Found::Var(it.name.clone()),
            Ref::Triggered(it) => Found::TriggerValue(it.var.clone()),
            Ref::Enchanted => Found::Enchanted,
            Ref::Equipped => Found::Equipped,
            Ref::DefenderOf(it) => {
                self.reference(&format!("{path}.object"), &it.object);
                return;
            }
            Ref::This
            | Ref::FollowSource
            | Ref::Controller
            | Ref::Opponent
            | Ref::EachPlayer
            | Ref::EachOpponent => {
                return;
            }
        };
        self.found.push((path.to_owned(), found));
    }
}

#[cfg(test)]
mod tests {
    use super::{Violation, validate};
    use crate::SCHEMA_VERSION;
    use crate::ability::{Ability, Modal, Mode, SpellAbility, StaticAbility, TriggeredAbility};
    use crate::amount::{Amount, ConstAmount, TriggeredAmount};
    use crate::card::{CardDef, CardType, Meta, Printed, Support, SupportStatus};
    use crate::effect::{DealDamage, Effect, PlayerAmount};
    use crate::selector::{
        Affected, AffectedObject, ObjectSelector, ObjectTarget, Ref, TargetRef, TargetSpec, VarRef,
    };
    use crate::static_effect::{Restriction, StaticEffect};
    use crate::trigger::{ObjectEvent, TriggerEvent};

    /// A card with the given subtypes and abilities and nothing else going on.
    fn card(subtypes: &[&str], abilities: Vec<Ability>) -> CardDef {
        CardDef {
            key: "00000000-0000-0000-0000-000000000000".to_owned(),
            name: "Test Card".to_owned(),
            printed: Printed {
                mana_cost: Some("{1}{W}".to_owned()),
                mana_value: 2,
                type_line: "Enchantment".to_owned(),
                supertypes: Vec::new(),
                types: vec![CardType::Enchantment],
                subtypes: subtypes.iter().map(|it| (*it).to_owned()).collect(),
                colors: Vec::new(),
                power: None,
                toughness: None,
                loyalty: None,
                oracle_text: String::new(),
            },
            abilities,
            support: Support { status: SupportStatus::Supported, reasons: Vec::new() },
            meta: Meta {
                compiler_version: "test".to_owned(),
                schema_version: SCHEMA_VERSION,
                source_hash: "test".to_owned(),
                model: None,
            },
        }
    }

    /// A spell that deals 1 damage to the target at `index`, asking for `targets` targets.
    fn bolt(targets: usize, index: u32) -> Ability {
        Ability::Spell(SpellAbility {
            modal: None,
            text: "Test deals 1 damage to any target.".to_owned(),
            targets: (0..targets).map(|_| TargetSpec::Any).collect(),
            additional_costs: Vec::new(),
            effects: vec![Effect::DealDamage(DealDamage {
                source: None,
                target: Ref::Target(TargetRef { index }),
                amount: Amount::Const(ConstAmount { value: 1 }),
            })],
        })
    }

    fn paths(violations: &[Violation]) -> Vec<&str> {
        violations.iter().map(|it| it.path.as_str()).collect()
    }

    #[test]
    fn a_well_formed_card_has_nothing_to_say() {
        assert_eq!(validate(&card(&[], vec![bolt(1, 0)])), Vec::new());
    }

    #[test]
    fn a_target_the_ability_never_asked_for_is_caught() {
        let violations = validate(&card(&[], vec![bolt(1, 1)]));
        assert_eq!(paths(&violations), ["abilities[0].effects[0].target"]);
        assert!(violations[0].message.contains("asks for 1"), "{}", violations[0]);
    }

    #[test]
    fn enchanted_is_only_meaningful_on_an_aura() {
        let pacify = || {
            Ability::Static(StaticAbility {
                text: "Enchanted creature can't attack.".to_owned(),
                effect: StaticEffect::CantAttack(Restriction {
                    affects: Affected::Object(AffectedObject { object: Ref::Enchanted }),
                }),
                condition: None,
            })
        };
        assert_eq!(
            paths(&validate(&card(&[], vec![pacify()]))),
            ["abilities[0].effect.affects.object"]
        );
        assert_eq!(validate(&card(&["Aura"], vec![pacify()])), Vec::new());
    }

    #[test]
    fn a_variable_nothing_binds_is_caught() {
        let ability = Ability::Spell(SpellAbility {
            modal: None,
            text: "Destroy it.".to_owned(),
            targets: vec![TargetSpec::Object(ObjectTarget {
                selector: ObjectSelector::default(),
                up_to: None,
            })],
            additional_costs: Vec::new(),
            effects: vec![Effect::Destroy(crate::effect::Destroy {
                target: Ref::Var(VarRef { name: "chosen".to_owned() }),
            })],
        });
        let violations = validate(&card(&[], vec![ability]));
        assert_eq!(paths(&violations), ["abilities[0].effects[0].target"]);
        assert!(violations[0].message.contains("\"chosen\""), "{}", violations[0]);
    }

    #[test]
    fn a_value_only_a_trigger_could_capture_is_caught() {
        let ability = Ability::Spell(SpellAbility {
            modal: None,
            text: "You gain life equal to the damage dealt.".to_owned(),
            targets: Vec::new(),
            additional_costs: Vec::new(),
            effects: vec![Effect::GainLife(PlayerAmount {
                player: Ref::Controller,
                amount: Amount::Triggered(TriggeredAmount { var: "damage".to_owned() }),
            })],
        });
        let violations = validate(&card(&[], vec![ability]));
        assert_eq!(paths(&violations), ["abilities[0].effects[0].amount"]);
        assert!(violations[0].message.contains("\"damage\""), "{}", violations[0]);
    }

    /// "When this creature dies, you gain 1 life", with whatever selector is given.
    fn dies_trigger(object: ObjectSelector) -> Ability {
        Ability::Triggered(TriggeredAbility {
            modal: None,
            text: "When this creature dies, you gain 1 life.".to_owned(),
            on: TriggerEvent::Dies(ObjectEvent { object }),
            condition: None,
            intervening_if: None,
            optional: false,
            first_time_each_turn: false,
            targets: Vec::new(),
            effects: vec![Effect::GainLife(PlayerAmount {
                player: Ref::Controller,
                amount: Amount::Const(ConstAmount { value: 1 }),
            })],
            zones: Vec::new(),
        })
    }

    #[test]
    fn self_on_a_permanents_trigger_is_fine() {
        let this = ObjectSelector { this: Some(true), ..ObjectSelector::default() };
        assert_eq!(validate(&card(&[], vec![dies_trigger(this)])), Vec::new());
    }

    #[test]
    fn self_and_other_together_are_refused() {
        let both =
            ObjectSelector { this: Some(true), other: Some(true), ..ObjectSelector::default() };
        let violations = validate(&card(&[], vec![dies_trigger(both)]));
        assert_eq!(paths(&violations), ["abilities[0].on.object.self"]);
        assert!(violations[0].message.contains("`other`"), "{}", violations[0]);
    }

    #[test]
    fn self_on_a_spell_is_refused() {
        let ability = Ability::Spell(SpellAbility {
            modal: None,
            text: "Destroy target creature.".to_owned(),
            targets: vec![TargetSpec::Object(ObjectTarget {
                up_to: None,
                selector: ObjectSelector { this: Some(true), ..ObjectSelector::default() },
            })],
            additional_costs: Vec::new(),
            effects: vec![Effect::Destroy(crate::effect::Destroy {
                target: Ref::Target(TargetRef { index: 0 }),
            })],
        });
        let violations = validate(&card(&[], vec![ability]));
        assert_eq!(paths(&violations), ["abilities[0].targets[0].selector.self"]);
        assert!(violations[0].message.contains("spell"), "{}", violations[0]);
    }

    #[test]
    fn a_card_from_another_schema_version_is_refused() {
        let mut def = card(&[], vec![bolt(1, 0)]);
        def.meta.schema_version = SCHEMA_VERSION + 1;
        assert_eq!(paths(&validate(&def)), ["meta.schemaVersion"]);
    }

    #[test]
    fn an_alternative_keeps_to_the_zone_of_the_selector_around_it() {
        let Ability::Spell(mut spell) = bolt(1, 0) else { unreachable!("bolt is a spell") };
        let alternative = ObjectSelector {
            zone: Some(crate::selector::Zone::Graveyard),
            ..ObjectSelector::default()
        };
        spell.targets = vec![TargetSpec::Object(ObjectTarget {
            up_to: None,
            selector: ObjectSelector { any_of: vec![alternative], ..ObjectSelector::default() },
        })];
        let violations = validate(&card(&[], vec![Ability::Spell(spell)]));
        assert_eq!(paths(&violations), ["abilities[0].targets[0].selector.anyOf[0].zone"]);
    }

    #[test]
    fn a_selectors_is_names_only_what_needs_no_choice() {
        let Ability::Spell(mut spell) = bolt(1, 0) else { unreachable!("bolt is a spell") };
        let named = |is| ObjectSelector { is: Some(is), ..ObjectSelector::default() };
        spell.targets = vec![
            TargetSpec::Object(ObjectTarget {
                selector: named(Ref::Target(TargetRef { index: 0 })),
                up_to: None,
            }),
            TargetSpec::Object(ObjectTarget { selector: named(Ref::This), up_to: None }),
        ];
        let violations = validate(&card(&[], vec![Ability::Spell(spell)]));
        assert_eq!(paths(&violations), ["abilities[0].targets[0].selector.is"]);
    }

    /// A modal spell whose modes each deal 1 damage to their target at `index`.
    fn charm(modes: usize, index: u32, min: u32, max: u32) -> Ability {
        let Ability::Spell(bolt) = bolt(1, index) else { unreachable!("bolt is a spell") };
        Ability::Spell(SpellAbility {
            modal: Some(Modal {
                min,
                max,
                modes: (0..modes)
                    .map(|_| Mode {
                        text: "Deal 1 damage to any target.".to_owned(),
                        targets: bolt.targets.clone(),
                        effects: bolt.effects.clone(),
                    })
                    .collect(),
            }),
            targets: Vec::new(),
            effects: Vec::new(),
            ..bolt
        })
    }

    #[test]
    fn a_well_formed_modal_spell_has_nothing_to_say() {
        assert_eq!(validate(&card(&[], vec![charm(2, 0, 1, 2)])), Vec::new());
    }

    #[test]
    fn a_modes_target_counts_in_the_modes_own_list() {
        let violations = validate(&card(&[], vec![charm(2, 1, 1, 1)]));
        assert_eq!(
            paths(&violations),
            [
                "abilities[0].modal.modes[0].effects[0].target",
                "abilities[0].modal.modes[1].effects[0].target"
            ]
        );
    }

    #[test]
    fn a_modal_needs_two_modes_and_a_count_it_can_meet() {
        let violations = validate(&card(&[], vec![charm(1, 0, 1, 1)]));
        assert_eq!(paths(&violations), ["abilities[0].modal.modes"]);
        let violations = validate(&card(&[], vec![charm(2, 0, 1, 3)]));
        assert_eq!(paths(&violations), ["abilities[0].modal"]);
    }

    #[test]
    fn a_modal_keeps_its_own_effects_empty() {
        let Ability::Spell(mut spell) = charm(2, 0, 1, 1) else { unreachable!("a spell") };
        let Ability::Spell(bolt) = bolt(1, 0) else { unreachable!("a spell") };
        spell.effects = bolt.effects;
        let violations = validate(&card(&[], vec![Ability::Spell(spell)]));
        assert_eq!(paths(&violations), ["abilities[0].effects[0].target", "abilities[0].modal"]);
    }
}
