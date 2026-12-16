//! What a static ability does, for as long as it is there.
//!
//! Static effects are not events: nothing "happens" when one starts applying.
//! The engine re-derives the characteristics of every object from the printed
//! card plus every static effect that applies to it, in layer order, whenever it
//! needs them — so these describe a *rule*, where [`crate::effect::Effect`]
//! describes a *change*.
//!
//! # Two families, one enum
//!
//! Some of these change what an object *is* and are read by the layer system
//! ([`StaticEffect::ModifyPt`] and its neighbours, layers 2–7). The rest change
//! what the rules *allow* — who may attack, what may be targeted, what a spell
//! costs — and are read by the legality functions instead of by layers;
//! `docs/engine-design.md` calls them the rule-modifying statics. They share one
//! enum because a card does not know the difference: both are "while this is
//! here, this holds".
//!
//! v0 declared four of these and the engine consults two. The rest are declared
//! here in v1 so a compiler can express them; the engine reaches them in MTG-21.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::amount::{Amount, CounterKind};
use crate::card::CardType;
use crate::keyword::Keyword;
use crate::selector::{Affected, ObjectSelector, PlayerSelector};

/// A rule a static ability imposes while it applies.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum StaticEffect {
    // --- what an object is (the layer system) ---
    /// Add to power and toughness — layer 7c, where anthems live.
    ModifyPt(ModifyPt),
    /// Set power and toughness outright — layer 7b.
    SetPt(SetPt),
    /// Grant keyword abilities — layer 6.
    GrantKeywords(GrantKeywords),
    /// Grant a whole ability — layer 6.
    GrantAbility(GrantAbility),
    /// Add card types and subtypes — layer 4.
    AddTypes(AddTypes),
    /// A characteristic-defining ability: power and toughness that are a count
    /// of something, as `*/*` creatures have (CR 604.3, layer 7a).
    Cda(Cda),

    // --- what the rules allow (the legality functions) ---
    /// The affected creatures can't attack.
    CantAttack(Restriction),
    /// The affected creatures can't block.
    CantBlock(Restriction),
    /// The affected creatures can't be blocked by creatures matching a selector.
    CantBeBlockedBy(CantBeBlockedBy),
    /// The affected creatures attack each combat if able (CR 508.1d).
    MustAttack(Restriction),
    /// The affected objects can't be the target of some spells and abilities —
    /// how hexproof, shroud and protection are expressed.
    CantBeTargeted(CantBeTargeted),
    /// Spells and abilities cost more or less to play.
    CostModification(CostModification),
    /// The affected permanents enter the battlefield tapped.
    EntersTapped(Restriction),
    /// The affected permanents enter the battlefield with counters on them.
    EntersWithCounters(EntersWithCounters),
    /// The affected cards may be cast any time their controller could cast an
    /// instant — how a card grants flash to something other than itself.
    HasFlash(Restriction),
    /// Its controller may play additional lands each turn (CR 305.2).
    AdditionalLandDrop(PlayerRule),
    /// The affected players' maximum hand size changes (CR 402.2).
    MaxHandSize(MaxHandSize),
    /// The affected players can't gain life.
    CantGainLife(PlayerRule),
    /// The affected permanents don't untap during their controller's untap step
    /// (CR 502.3).
    DoesntUntap(Restriction),
    /// "This spell can't be countered" (CR 101.2): read off the spell itself,
    /// so `affects` is `{"kind": "object", "object": {"kind": "self"}}`.
    CantBeCountered(Restriction),
    /// "You may cast this card from your graveyard by … in addition to paying
    /// its other costs": read off the card while it is in its owner's
    /// graveyard, the way flashback is.
    CastFromGraveyard(CastFromGraveyard),
    /// The affected players may look at the top card of their library any
    /// time.
    LookAtTopOfLibrary(PlayerRule),
    /// The affected players may cast spells matching `spells` from the top of
    /// their library; they see that card while they may.
    CastFromLibraryTop(PlayerSpells),
    /// The affected players may spend mana as though it were mana of any type
    /// to cast spells matching `spells` (CR 609.4b).
    SpendManaAsAnyType(PlayerSpells),
}

/// A permission some players have for some spells.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PlayerSpells {
    /// Which players it is for.
    pub players: PlayerSelector,
    /// Which spells: "creature spells" is `{"types": ["creature"]}`. Matched
    /// against the card wherever it is cast from.
    #[serde(default)]
    pub spells: ObjectSelector,
}

/// This card may be cast from its owner's graveyard, paying more.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CastFromGraveyard {
    /// Paid on top of its mana cost and any additional cost it prints.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub additional_costs: Vec<crate::cost::Cost>,
}

/// Add to power and toughness.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ModifyPt {
    /// Which objects this applies to.
    pub affects: Affected,
    /// Added to power; negative shrinks.
    pub power: Amount,
    /// Added to toughness; negative shrinks.
    pub toughness: Amount,
}

/// Set power and toughness outright.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SetPt {
    /// Which objects this applies to.
    pub affects: Affected,
    /// Their power.
    pub power: Amount,
    /// Their toughness.
    pub toughness: Amount,
}

/// Grant keyword abilities.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct GrantKeywords {
    /// Which objects this applies to.
    pub affects: Affected,
    /// The keywords they gain.
    pub keywords: Vec<Keyword>,
}

/// Grant a whole ability.
///
/// Boxed for the same reason [`crate::effect::GrantAbility`] boxes its: an
/// ability holds static effects, and a static effect can grant an ability.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct GrantAbility {
    /// Which objects this applies to.
    pub affects: Affected,
    /// The ability they gain.
    pub ability: Box<crate::ability::Ability>,
}

/// Add card types and subtypes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AddTypes {
    /// Which objects this applies to.
    pub affects: Affected,
    /// The card types they gain, in addition to the ones they have.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub types: Vec<CardType>,
    /// The subtypes they gain, spelled as Scryfall spells them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub subtypes: Vec<String>,
}

/// Power and toughness that are a count of something (CR 604.3).
///
/// The `*/*` creatures: "its power and toughness are each equal to the number of
/// Goblins you control". A characteristic-defining ability applies in layer 7a,
/// before anything that adds to it, and it applies in every zone — which is why
/// it is a static effect and not a [`crate::effect::SetPt`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Cda {
    /// Which objects this applies to; usually the source itself.
    pub affects: Affected,
    /// What their power is; absent leaves the printed one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power: Option<Amount>,
    /// What their toughness is; absent leaves the printed one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub toughness: Option<Amount>,
}

/// Something the affected creatures may not do, or must do.
///
/// One struct serves `cantAttack`, `cantBlock`, `mustAttack`, `entersTapped` and
/// `hasFlash`: all of them say only which objects the rule is about, and which
/// rule it is, is the variant of [`StaticEffect`] it sits in.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Restriction {
    /// Which objects this applies to.
    pub affects: Affected,
}

/// The affected creatures can't be blocked by some creatures.
///
/// "Can't be blocked by creatures with power 2 or less", and the degenerate case
/// of an empty selector, which is "can't be blocked" at all.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CantBeBlockedBy {
    /// Which attacking creatures this applies to.
    pub affects: Affected,
    /// Which creatures may not block them.
    pub blockers: ObjectSelector,
}

/// The affected objects can't be targeted by some spells and abilities.
///
/// Hexproof is this with `by: opponent`; shroud is `by: eachPlayer`. The engine
/// implements the keyword natively — this is for the cards that say it the long
/// way, and for protection from a colour.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CantBeTargeted {
    /// Which objects this protects.
    pub affects: Affected,
    /// Whose spells and abilities can't target them.
    pub by: PlayerSelector,
}

/// Spells and abilities cost more or less to play.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CostModification {
    /// Which spells this applies to, selected as the cards they are cast from.
    /// `{"self": true}` is "this spell costs … less": the card's own cost,
    /// read from wherever it is cast, with "you" as its caster and the
    /// ability's `condition` asked as the cost is worked out.
    pub affects: ObjectSelector,
    /// Whose spells; every player's when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caster: Option<PlayerSelector>,
    /// How much generic mana is added to the cost; negative makes it cheaper,
    /// and a reduction never takes a cost below its coloured pips (CR 601.2f).
    pub generic: Amount,
}

/// The affected permanents enter the battlefield with counters on them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EntersWithCounters {
    /// Which permanents this applies to.
    pub affects: Affected,
    /// Which kind of counter.
    pub counter: CounterKind,
    /// How many.
    pub amount: Amount,
}

/// A rule about players rather than about objects.
///
/// One struct for `additionalLandDrop` and `cantGainLife`: both say only which
/// players they are about.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PlayerRule {
    /// Which players this applies to.
    pub players: PlayerSelector,
}

/// The affected players' maximum hand size changes (CR 402.2).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MaxHandSize {
    /// Which players this applies to.
    pub players: PlayerSelector,
    /// Their new maximum hand size; absent means no maximum.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<Amount>,
}
