//! When a triggered ability goes off, and what it remembers about why.
//!
//! A triggered ability is "when/whenever/at *this*, do *that*", and this module
//! is the *this*: the closed list of events a card may watch for. Every variant
//! that watches an object carries an [`ObjectSelector`], so "whenever a creature
//! you control dies" and "whenever a Goblin dies" are the same event with a
//! different filter rather than two events.
//!
//! # What a trigger remembers
//!
//! An event happens to something, and the ability usually needs to talk about
//! it — "that creature", "that much damage". The engine captures those as named
//! values when the trigger goes off, and the ability reads them back as
//! [`crate::selector::Ref::Triggered`] and
//! [`crate::amount::Amount::Triggered`]. The names are fixed per event and
//! listed on each variant below, so a compiler can look them up and
//! [`crate::validate`] can check that nothing reads a name its trigger never
//! captured.
//!
//! **Declared here, interpreted in MTG-21.** The engine has no trigger scan yet;
//! a card with a triggered ability loads and its trigger simply never fires.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::amount::CounterKind;
use crate::card::CardType;
use crate::selector::{ObjectSelector, PlayerSelector, Zone};

/// The name a trigger gives the object the event happened to.
pub const TRIGGERED_OBJECT: &str = "object";

/// The name a trigger gives the player the event happened to.
pub const TRIGGERED_PLAYER: &str = "player";

/// The name a trigger gives the amount the event carried.
pub const TRIGGERED_AMOUNT: &str = "amount";

/// The name a damage trigger gives the source of the damage.
pub const TRIGGERED_SOURCE: &str = "source";

/// What a triggered ability watches for.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TriggerEvent {
    /// A permanent entered the battlefield. Captures `object`.
    EntersBattlefield(ObjectEvent),
    /// A permanent left the battlefield, however it left. Captures `object`.
    LeavesBattlefield(ObjectEvent),
    /// A creature died — went from the battlefield to a graveyard. Captures `object`.
    Dies(ObjectEvent),
    /// A creature was declared as an attacker. Captures `object`.
    Attacks(ObjectEvent),
    /// A creature was declared as a blocker. Captures `object`.
    Blocks(ObjectEvent),
    /// An attacking creature became blocked. Captures `object`.
    BecomesBlocked(ObjectEvent),
    /// Something dealt damage. Captures `source`, `amount` and `object` or
    /// `player`, whichever was hit.
    DealsDamage(DamageEvent),
    /// Something was dealt damage. Captures `source`, `amount` and the same.
    DealtDamage(DamageEvent),
    /// A player gained life. Captures `player` and `amount`.
    LifeGained(PlayerAmountEvent),
    /// A player lost life. Captures `player` and `amount`.
    LifeLost(PlayerAmountEvent),
    /// A spell was cast. Captures `object` — the spell on the stack — and `player`.
    SpellCast(SpellEvent),
    /// One or more counters were put on a permanent. Captures `object` and `amount`.
    CounterPlaced(CounterEvent),
    /// A player drew a card. Captures `player`.
    Draws(PlayerEvent),
    /// A player discarded a card. Captures `player` and `object`.
    Discards(PlayerEvent),
    /// A permanent was sacrificed. Captures `object`.
    Sacrificed(ObjectEvent),
    /// A permanent became tapped. Captures `object`.
    Tapped(ObjectEvent),
    /// A permanent became untapped. Captures `object`.
    Untapped(ObjectEvent),
    /// One or more tokens were created. Captures `object` and `amount`.
    TokenCreated(ObjectEvent),
    /// A player played a land. Captures `player` and `object`.
    LandPlayed(PlayerEvent),
    /// This permanent became the target of a spell or ability. Captures
    /// `object` — what targeted it — and `player`, who controls that.
    BecomesTarget(TargetedEvent),
    /// The game reached a step. Captures nothing.
    PhaseStep(PhaseStepEvent),
    /// Several objects doing the same thing trigger this once, not once each —
    /// the "whenever one or more creatures you control attack" wording
    /// (CR 603.2f). Captures whatever the inner event captures, of the first.
    OneOrMore(OneOrMoreEvent),
}

impl TriggerEvent {
    /// The wire name of this event, as `kind` spells it.
    #[must_use]
    pub const fn kind(&self) -> &'static str {
        match self {
            Self::EntersBattlefield(_) => "entersBattlefield",
            Self::LeavesBattlefield(_) => "leavesBattlefield",
            Self::Dies(_) => "dies",
            Self::Attacks(_) => "attacks",
            Self::Blocks(_) => "blocks",
            Self::BecomesBlocked(_) => "becomesBlocked",
            Self::DealsDamage(_) => "dealsDamage",
            Self::DealtDamage(_) => "dealtDamage",
            Self::LifeGained(_) => "lifeGained",
            Self::LifeLost(_) => "lifeLost",
            Self::SpellCast(_) => "spellCast",
            Self::CounterPlaced(_) => "counterPlaced",
            Self::Draws(_) => "draws",
            Self::Discards(_) => "discards",
            Self::Sacrificed(_) => "sacrificed",
            Self::Tapped(_) => "tapped",
            Self::Untapped(_) => "untapped",
            Self::TokenCreated(_) => "tokenCreated",
            Self::LandPlayed(_) => "landPlayed",
            Self::BecomesTarget(_) => "becomesTarget",
            Self::PhaseStep(_) => "phaseStep",
            Self::OneOrMore(_) => "oneOrMore",
        }
    }

    /// The names this event captures, which an ability may read back.
    ///
    /// [`crate::validate`] checks every `triggered` reference against this, so a
    /// trigger that never captured a `"damage"` cannot have an effect that reads
    /// one.
    #[must_use]
    pub fn captures(&self) -> &'static [&'static str] {
        match self {
            Self::EntersBattlefield(_)
            | Self::LeavesBattlefield(_)
            | Self::Dies(_)
            | Self::Attacks(_)
            | Self::Blocks(_)
            | Self::BecomesBlocked(_)
            | Self::Sacrificed(_)
            | Self::Tapped(_)
            | Self::Untapped(_) => &[TRIGGERED_OBJECT],
            Self::DealsDamage(_) | Self::DealtDamage(_) => {
                &[TRIGGERED_SOURCE, TRIGGERED_OBJECT, TRIGGERED_PLAYER, TRIGGERED_AMOUNT]
            }
            Self::LifeGained(_) | Self::LifeLost(_) => &[TRIGGERED_PLAYER, TRIGGERED_AMOUNT],
            Self::SpellCast(_)
            | Self::Discards(_)
            | Self::LandPlayed(_)
            | Self::BecomesTarget(_) => &[TRIGGERED_OBJECT, TRIGGERED_PLAYER],
            Self::CounterPlaced(_) | Self::TokenCreated(_) => &[TRIGGERED_OBJECT, TRIGGERED_AMOUNT],
            Self::Draws(_) => &[TRIGGERED_PLAYER],
            Self::PhaseStep(_) => &[],
            Self::OneOrMore(it) => it.event.captures(),
        }
    }
}

/// An event about one object.
///
/// One struct for the dozen events that are only "this happened to something
/// matching this": which of them it is, is the variant of [`TriggerEvent`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ObjectEvent {
    /// What the event has to have happened to; `{}` watches everything.
    #[serde(default)]
    pub object: ObjectSelector,
}

/// An event about damage.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DamageEvent {
    /// What dealt or was dealt the damage, depending on the variant.
    #[serde(default)]
    pub object: ObjectSelector,
    /// Whether only combat damage counts.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub combat_only: bool,
}

/// An event about a player and a number.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PlayerAmountEvent {
    /// Which players it has to have happened to.
    pub player: PlayerSelector,
}

/// An event about a player.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PlayerEvent {
    /// Which players it has to have happened to.
    pub player: PlayerSelector,
    /// What the card involved has to be, where there is one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub object: Option<ObjectSelector>,
}

/// A spell being cast.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SpellEvent {
    /// Who cast it.
    pub caster: PlayerSelector,
    /// What the spell has to be; `{}` watches every spell.
    #[serde(default)]
    pub spell: ObjectSelector,
    /// Card types the spell must have, for the common "whenever you cast a
    /// noncreature spell" wording without spelling out a selector.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub excluding_types: Vec<CardType>,
}

/// Counters being put on a permanent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CounterEvent {
    /// What they were put on.
    #[serde(default)]
    pub object: ObjectSelector,
    /// Which kind of counter; any kind when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub counter: Option<CounterKind>,
}

/// This permanent becoming the target of something.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TargetedEvent {
    /// Whose spells and abilities count.
    pub by: PlayerSelector,
}

/// The game reaching a step.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PhaseStepEvent {
    /// Which step.
    pub step: TriggerStep,
    /// Whose turn it has to be.
    pub whose: PlayerSelector,
}

/// The steps a trigger can name.
///
/// A subset of the engine's own steps: the ones cards actually say. "At the
/// beginning of your upkeep" is a trigger; "during the untap step" is not
/// something a card says, so it is not here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum TriggerStep {
    /// The upkeep step.
    Upkeep,
    /// The draw step.
    Draw,
    /// The precombat main phase.
    PrecombatMain,
    /// The beginning of combat step.
    BeginningOfCombat,
    /// The declare attackers step.
    DeclareAttackers,
    /// The declare blockers step.
    DeclareBlockers,
    /// The end of combat step.
    EndOfCombat,
    /// The postcombat main phase.
    PostcombatMain,
    /// The end step.
    EndStep,
}

/// Several objects doing one thing, triggering once (CR 603.2f).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct OneOrMoreEvent {
    /// The event that would otherwise trigger once per object.
    pub event: Box<TriggerEvent>,
}

/// What a replacement ability watches for (CR 614).
///
/// A replacement is not a trigger: it does not use the stack and it does not
/// wait for priority. It watches an event that is *about to* happen and swaps it
/// for something else — which is why the list is short and every name starts
/// with "would".
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ReplacementEvent {
    /// Damage about to be dealt to something.
    WouldBeDealtDamage(DamageEvent),
    /// A creature about to be destroyed or take lethal damage.
    WouldDie(ObjectEvent),
    /// A permanent about to enter the battlefield — how "enters tapped" and
    /// "enters with counters" are said when they are not static effects.
    WouldEnterBattlefield(ObjectEvent),
    /// A player about to draw a card.
    WouldDraw(PlayerAmountEvent),
    /// A player about to gain life.
    WouldGainLife(PlayerAmountEvent),
    /// A card about to be put into a graveyard from anywhere.
    WouldBePutIntoGraveyard(ZoneEvent),
}

impl ReplacementEvent {
    /// The wire name of this event, as `kind` spells it.
    #[must_use]
    pub const fn kind(&self) -> &'static str {
        match self {
            Self::WouldBeDealtDamage(_) => "wouldBeDealtDamage",
            Self::WouldDie(_) => "wouldDie",
            Self::WouldEnterBattlefield(_) => "wouldEnterBattlefield",
            Self::WouldDraw(_) => "wouldDraw",
            Self::WouldGainLife(_) => "wouldGainLife",
            Self::WouldBePutIntoGraveyard(_) => "wouldBePutIntoGraveyard",
        }
    }

    /// The names this event captures, as [`TriggerEvent::captures`] does.
    #[must_use]
    pub const fn captures(&self) -> &'static [&'static str] {
        match self {
            Self::WouldBeDealtDamage(_) => {
                &[TRIGGERED_SOURCE, TRIGGERED_OBJECT, TRIGGERED_PLAYER, TRIGGERED_AMOUNT]
            }
            Self::WouldDie(_) | Self::WouldEnterBattlefield(_) => &[TRIGGERED_OBJECT],
            Self::WouldDraw(_) | Self::WouldGainLife(_) => &[TRIGGERED_PLAYER, TRIGGERED_AMOUNT],
            Self::WouldBePutIntoGraveyard(_) => &[TRIGGERED_OBJECT, TRIGGERED_PLAYER],
        }
    }
}

/// A card about to move between zones.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ZoneEvent {
    /// What is moving.
    #[serde(default)]
    pub object: ObjectSelector,
    /// Where from; anywhere when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<Zone>,
}
