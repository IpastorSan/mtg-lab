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

use std::fmt;

use crate::SCHEMA_VERSION;
use crate::ability::Ability;
use crate::amount::{Amount, Comparison};
use crate::card::CardDef;
use crate::condition::Condition;
use crate::cost::Cost;
use crate::effect::Effect;
use crate::keyword::Keyword;
use crate::selector::{Affected, ObjectSelector, Ref, TargetSpec};
use crate::static_effect::StaticEffect;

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
        let mut walk = Walk::default();
        walk.ability(&format!("abilities[{index}]"), ability);
        let declared = u32::try_from(ability.targets().len()).unwrap_or(u32::MAX);
        // Only a trigger captures the values a `triggered` reference reads, so
        // one anywhere else has nothing to resolve against.
        let captures_trigger_values = matches!(ability, Ability::Triggered(_));

        for (path, found) in walk.found {
            match found {
                Found::TargetIndex(index) if index >= declared => violations.push(Violation::new(
                    path,
                    format!(
                        "target {index} does not exist: the ability asks for {declared}, \
                         numbered from 0"
                    ),
                )),
                Found::Var(name) => violations.push(Violation::new(
                    path,
                    format!("nothing binds the variable {name:?}; no v0 effect binds one"),
                )),
                Found::TriggerValue(name) if !captures_trigger_values => {
                    violations.push(Violation::new(
                        path,
                        format!("nothing captures {name:?}; only a triggered ability does"),
                    ));
                }
                Found::Enchanted if !def.has_subtype(AURA) => violations.push(Violation::new(
                    path,
                    format!("only an {AURA} has something it enchants"),
                )),
                Found::Equipped if !def.has_subtype(EQUIPMENT) => violations.push(Violation::new(
                    path,
                    format!("only an {EQUIPMENT} has something it is attached to"),
                )),
                Found::TargetIndex(_)
                | Found::TriggerValue(_)
                | Found::Enchanted
                | Found::Equipped => {}
            }
        }
    }

    violations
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
}

/// Collects every mention worth checking, tagged with where it was found.
///
/// The walk is one method per type of the DSL, which is tedious to read once and
/// then never surprising: when a new variant is added, the `match` here stops
/// compiling until someone decides what validation thinks of it.
#[derive(Debug, Default)]
struct Walk {
    found: Vec<(String, Found)>,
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
            Ability::Static(it) => {
                self.static_effect(&format!("{path}.effect"), &it.effect);
                if let Some(condition) = &it.condition {
                    self.condition(&format!("{path}.condition"), condition);
                }
            }
            Ability::Triggered(_) | Ability::Replacement(_) | Ability::Unsupported(_) => {}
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
                Cost::Sacrifice(it) => self.reference(&format!("{path}.what"), &it.what),
                Cost::PayLife(it) => self.amount(&format!("{path}.amount"), &it.amount),
                Cost::Discard(it) => {
                    self.amount(&format!("{path}.amount"), &it.amount);
                    if let Some(selector) = &it.selector {
                        self.selector(&format!("{path}.selector"), selector);
                    }
                }
                Cost::Mana(_) | Cost::Tap => {}
            }
        }
    }

    fn keyword(&mut self, path: &str, keyword: &Keyword) {
        match keyword {
            Keyword::Enchant(it) => self.selector(&format!("{path}.selector"), &it.selector),
            Keyword::Equip(it) => self.costs(&format!("{path}.cost"), &it.cost),
            Keyword::Kicker(it) => self.costs(&format!("{path}.cost"), &it.cost),
            Keyword::Ward(it) => self.costs(&format!("{path}.cost"), &it.cost),
            Keyword::Flying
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

    fn effect(&mut self, path: &str, effect: &Effect) {
        match effect {
            Effect::DealDamage(it) => {
                self.reference(&format!("{path}.target"), &it.target);
                self.amount(&format!("{path}.amount"), &it.amount);
            }
            Effect::Destroy(it) => self.reference(&format!("{path}.target"), &it.target),
            Effect::PumpPt(it) => {
                self.reference(&format!("{path}.target"), &it.target);
                self.amount(&format!("{path}.power"), &it.power);
                self.amount(&format!("{path}.toughness"), &it.toughness);
            }
            Effect::GainLife(it) => self.player_and_amount(path, &it.player, &it.amount),
            Effect::LoseLife(it) => self.player_and_amount(path, &it.player, &it.amount),
            Effect::Draw(it) => self.player_and_amount(path, &it.player, &it.amount),
            Effect::Tap(it) => self.reference(&format!("{path}.target"), &it.target),
            Effect::Untap(it) => self.reference(&format!("{path}.target"), &it.target),
            Effect::CreateToken(it) => {
                self.reference(&format!("{path}.controller"), &it.controller);
                self.amount(&format!("{path}.count"), &it.count);
            }
            Effect::If(it) => {
                self.condition(&format!("{path}.condition"), &it.condition);
                self.effects(&format!("{path}.then"), &it.then);
                self.effects(&format!("{path}.otherwise"), &it.otherwise);
            }
        }
    }

    /// The three effects that are only ever "this player, this many".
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
            StaticEffect::GrantKeywords(it) => {
                self.affected(&format!("{path}.affects"), &it.affects);
                for (index, keyword) in it.keywords.iter().enumerate() {
                    self.keyword(&format!("{path}.keywords[{index}]"), keyword);
                }
            }
            StaticEffect::CantAttack(it) | StaticEffect::CantBlock(it) => {
                self.affected(&format!("{path}.affects"), &it.affects);
            }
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
            Condition::Not(it) => self.condition(&format!("{path}.condition"), &it.condition),
            Condition::And(it) => self.conditions(&format!("{path}.conditions"), &it.conditions),
            Condition::Or(it) => self.conditions(&format!("{path}.conditions"), &it.conditions),
            Condition::WasKicked | Condition::IsYourTurn => {}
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
        for (index, keyword) in selector.keywords.iter().enumerate() {
            self.keyword(&format!("{path}.keywords[{index}]"), keyword);
        }
        if let Some(attached_to) = &selector.attached_to {
            self.reference(&format!("{path}.attachedTo"), attached_to);
        }
    }

    fn reference(&mut self, path: &str, reference: &Ref) {
        let found = match reference {
            Ref::Target(it) | Ref::TargetController(it) => Found::TargetIndex(it.index),
            Ref::Var(it) => Found::Var(it.name.clone()),
            Ref::Triggered(it) => Found::TriggerValue(it.var.clone()),
            Ref::Enchanted => Found::Enchanted,
            Ref::Equipped => Found::Equipped,
            Ref::This | Ref::Controller | Ref::Opponent | Ref::EachPlayer | Ref::EachOpponent => {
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
    use crate::ability::{Ability, SpellAbility, StaticAbility};
    use crate::amount::{Amount, ConstAmount, TriggeredAmount};
    use crate::card::{CardDef, CardType, Meta, Printed, Support, SupportStatus};
    use crate::effect::{DealDamage, Effect, GainLife};
    use crate::selector::{
        Affected, AffectedObject, ObjectSelector, ObjectTarget, Ref, TargetRef, TargetSpec, VarRef,
    };
    use crate::static_effect::{Restriction, StaticEffect};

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
            text: "Test deals 1 damage to any target.".to_owned(),
            targets: (0..targets).map(|_| TargetSpec::Any).collect(),
            additional_costs: Vec::new(),
            effects: vec![Effect::DealDamage(DealDamage {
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
            text: "Destroy it.".to_owned(),
            targets: vec![TargetSpec::Object(ObjectTarget { selector: ObjectSelector::default() })],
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
            text: "You gain life equal to the damage dealt.".to_owned(),
            targets: Vec::new(),
            additional_costs: Vec::new(),
            effects: vec![Effect::GainLife(GainLife {
                player: Ref::Controller,
                amount: Amount::Triggered(TriggeredAmount { var: "damage".to_owned() }),
            })],
        });
        let violations = validate(&card(&[], vec![ability]));
        assert_eq!(paths(&violations), ["abilities[0].effects[0].amount"]);
        assert!(violations[0].message.contains("\"damage\""), "{}", violations[0]);
    }

    #[test]
    fn a_card_from_another_schema_version_is_refused() {
        let mut def = card(&[], vec![bolt(1, 0)]);
        def.meta.schema_version = SCHEMA_VERSION + 1;
        assert_eq!(paths(&validate(&def)), ["meta.schemaVersion"]);
    }
}
