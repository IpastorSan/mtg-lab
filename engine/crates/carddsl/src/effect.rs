//! The verbs: what actually happens when a spell or ability resolves.
//!
//! An ability is a list of these, resolved in order. v1 carries the whole
//! vocabulary `docs/engine-design.md` lists — the ten verbs v0 had plus the rest
//! of the list — and the set is closed on purpose: a text the compiler cannot
//! express with these verbs has to come back as
//! [`crate::ability::Ability::Unsupported`] instead of as a plausible-looking
//! approximation, which is how gaps get counted rather than played.
//!
//! **Declared here, interpreted in MTG-21.** This crate describes what a card
//! does; `engine` is what does it, and it implements the v0 ten today. A verb
//! the interpreter has not reached yet is not a silent no-op — it is
//! `EngineError::NotImplemented` naming the verb, which a test sees and a game
//! reports.
//!
//! # How to read the list
//!
//! The verbs fall into six groups, and the enum is written in that order:
//!
//! 1. **damage and removal** — what happens to a permanent;
//! 2. **zones** — moving objects between them;
//! 3. **cards, life and mana** — what happens to a player;
//! 4. **characteristics** — what an object temporarily becomes;
//! 5. **counters and control**;
//! 6. **control flow** — the verbs whose arguments are other verbs.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::amount::{Amount, CounterKind};
use crate::card::CardType;
use crate::condition::Condition;
use crate::cost::Cost;
use crate::duration::Duration;
use crate::keyword::Keyword;
use crate::selector::{ObjectSelector, Ref, TargetSpec, Zone};

/// One thing that happens when an ability resolves.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Effect {
    // --- what happens to a permanent ---
    /// Deal damage to a creature, a player, a planeswalker or a battle.
    DealDamage(DealDamage),
    /// Destroy a permanent. Indestructible and regeneration are the engine's problem.
    Destroy(Destroy),
    /// Tap a permanent.
    Tap(Tap),
    /// Untap a permanent.
    Untap(Untap),
    /// Two creatures deal damage equal to their power to each other (CR 701.13).
    Fight(Fight),
    /// Prevent damage that would be dealt (CR 615).
    PreventDamage(PreventDamage),
    /// Counter a spell or ability on the stack (CR 701.5).
    Counter(CounterSpell),

    // --- zones ---
    /// Exile an object, optionally until something brings it back.
    Exile(Exile),
    /// Put an object into its owner's hand.
    ReturnToHand(ReturnToHand),
    /// Put an object onto the battlefield from wherever it is.
    PutOntoBattlefield(PutOntoBattlefield),
    /// Its controller sacrifices it (CR 701.17).
    Sacrifice(Sacrifice),
    /// Attach an Aura or an Equipment to something (CR 701.3).
    Attach(Attach),
    /// Search a library for cards, then shuffle it (CR 701.19).
    SearchLibrary(SearchLibrary),
    /// Exile the top cards of a library; the player chooses some of them and
    /// may play those for a while ("impulse draw").
    ExileTopMayPlay(ExileTopMayPlay),
    /// Reveal cards from the top of a library until one matches; that one
    /// goes to a zone and the rest to the bottom in a random order.
    RevealUntil(RevealUntil),
    /// Look at the top cards of a library, take up to some that match to a
    /// zone, and put the rest on the bottom in a random order.
    LookAtTop(LookAtTop),
    /// Look at the top cards of a library, split them into two piles, and let
    /// a player pick one; each pile goes to its own zone.
    SeparatePiles(SeparatePiles),
    /// Create token copies of a token definition.
    CreateToken(CreateToken),
    /// Create a token that is a copy of an object (CR 707.2), with exceptions.
    CreateTokenCopy(CreateTokenCopy),

    // --- cards, life and mana ---
    /// A player draws cards.
    Draw(PlayerAmount),
    /// A player discards cards.
    Discard(Discard),
    /// A player puts cards from the top of their library into their graveyard.
    Mill(PlayerAmount),
    /// A player gains life.
    GainLife(PlayerAmount),
    /// A player loses life.
    LoseLife(PlayerAmount),
    /// Look at the top cards and put any of them on the bottom (CR 701.18).
    Scry(PlayerAmount),
    /// Look at the top cards and put any of them in the graveyard (CR 701.44).
    Surveil(PlayerAmount),
    /// Add mana to a player's pool.
    AddMana(AddMana),

    // --- characteristics ---
    /// Change power and toughness for a while.
    PumpPt(PumpPt),
    /// Set power and toughness to fixed values for a while.
    SetPt(SetPt),
    /// Grant keyword abilities for a while.
    GainKeyword(GainKeyword),
    /// Grant a whole ability for a while.
    GrantAbility(GrantAbility),
    /// Remove every ability an object has (CR 613.1f, layer 6).
    LoseAllAbilities(LoseAllAbilities),
    /// Add card types, e.g. "becomes a creature in addition to its other types".
    AddType(AddType),
    /// The affected creature can't attack for a while.
    CantAttack(RestrictionEffect),
    /// The affected creature can't block for a while.
    CantBlock(RestrictionEffect),
    /// The affected creature can't be blocked for a while.
    CantBeBlocked(RestrictionEffect),

    // --- counters and control ---
    /// Put counters on an object.
    AddCounters(AddCounters),
    /// Take counters off an object.
    RemoveCounters(RemoveCounters),
    /// A player gains control of a permanent (CR 613.1c, layer 2).
    GainControl(GainControl),

    // --- control flow ---
    /// Branch on a condition.
    If(IfEffect),
    /// Run the same effects once per matching object, bound to a variable.
    ForEach(ForEach),
    /// Bind a value to a name the rest of the ability can read.
    Let(LetEffect),
    /// Ask a player to choose objects, and bind what they chose.
    Choose(Choose),
    /// Ask a player whether to do this at all ("you may …").
    May(May),
    /// Run the same effects a number of times.
    Repeat(Repeat),
    /// Set up something that happens later ("at the beginning of the next end step, …").
    DelayedTrigger(DelayedTrigger),
    /// Do this unless a player pays a cost.
    UnlessPays(UnlessPays),
    /// A player may pay a cost; if they do, this happens ("you may pay {R}.
    /// If you do, …"). Same shape as `unlessPays`, the other way round.
    MayPay(UnlessPays),
    /// "When you do, …": a trigger that goes on the stack after this
    /// resolution, with targets of its own chosen then (CR 603.12).
    ReflexiveTrigger(ReflexiveTrigger),
    /// "If that creature would die this turn, exile it instead": a
    /// replacement effect a resolution leaves on some objects for a while
    /// (CR 614.1).
    CreateReplacement(CreateReplacement),

    // --- the turn ---
    /// "After this phase, there is an additional combat phase" (CR 500.8).
    AdditionalCombatPhase(AdditionalCombatPhase),
}

impl Effect {
    /// The wire name of this verb, as `kind` spells it.
    ///
    /// The interpreter names the verb it has not reached yet in its
    /// `NotImplemented` error, and a renderer names it in a log. One `match`
    /// here beats a `serde_json` round trip at each of those call sites, and it
    /// stops compiling when a verb is added without one.
    #[must_use]
    pub const fn kind(&self) -> &'static str {
        match self {
            Self::DealDamage(_) => "dealDamage",
            Self::Destroy(_) => "destroy",
            Self::Tap(_) => "tap",
            Self::Untap(_) => "untap",
            Self::Fight(_) => "fight",
            Self::PreventDamage(_) => "preventDamage",
            Self::Counter(_) => "counter",
            Self::Exile(_) => "exile",
            Self::ReturnToHand(_) => "returnToHand",
            Self::PutOntoBattlefield(_) => "putOntoBattlefield",
            Self::Sacrifice(_) => "sacrifice",
            Self::Attach(_) => "attach",
            Self::SearchLibrary(_) => "searchLibrary",
            Self::ExileTopMayPlay(_) => "exileTopMayPlay",
            Self::RevealUntil(_) => "revealUntil",
            Self::LookAtTop(_) => "lookAtTop",
            Self::SeparatePiles(_) => "separatePiles",
            Self::CreateToken(_) => "createToken",
            Self::CreateTokenCopy(_) => "createTokenCopy",
            Self::Draw(_) => "draw",
            Self::Discard(_) => "discard",
            Self::Mill(_) => "mill",
            Self::GainLife(_) => "gainLife",
            Self::LoseLife(_) => "loseLife",
            Self::Scry(_) => "scry",
            Self::Surveil(_) => "surveil",
            Self::AddMana(_) => "addMana",
            Self::PumpPt(_) => "pumpPt",
            Self::SetPt(_) => "setPt",
            Self::GainKeyword(_) => "gainKeyword",
            Self::GrantAbility(_) => "grantAbility",
            Self::LoseAllAbilities(_) => "loseAllAbilities",
            Self::AddType(_) => "addType",
            Self::CantAttack(_) => "cantAttack",
            Self::CantBlock(_) => "cantBlock",
            Self::CantBeBlocked(_) => "cantBeBlocked",
            Self::AddCounters(_) => "addCounters",
            Self::RemoveCounters(_) => "removeCounters",
            Self::GainControl(_) => "gainControl",
            Self::If(_) => "if",
            Self::ForEach(_) => "forEach",
            Self::Let(_) => "let",
            Self::Choose(_) => "choose",
            Self::May(_) => "may",
            Self::Repeat(_) => "repeat",
            Self::DelayedTrigger(_) => "delayedTrigger",
            Self::UnlessPays(_) => "unlessPays",
            Self::MayPay(_) => "mayPay",
            Self::ReflexiveTrigger(_) => "reflexiveTrigger",
            Self::CreateReplacement(_) => "createReplacement",
            Self::AdditionalCombatPhase(_) => "additionalCombatPhase",
        }
    }
}

/// Deal damage to something.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DealDamage {
    /// What is dealt damage.
    pub target: Ref,
    /// How much.
    pub amount: Amount,
    /// The object that deals it, when that is not the source of the ability:
    /// "that creature deals damage equal to its power to target creature" is a
    /// one-sided fight. Its lifelink, deathtouch and controller are what count
    /// (CR 120.3), and when it is no longer there no damage is dealt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<Ref>,
}

/// Destroy a permanent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Destroy {
    /// What is destroyed.
    pub target: Ref,
}

/// Tap a permanent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Tap {
    /// What is tapped.
    pub target: Ref,
}

/// Untap a permanent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Untap {
    /// What is untapped.
    pub target: Ref,
}

/// Two creatures deal damage equal to their power to each other (CR 701.13).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Fight {
    /// The creature on this side, usually the source.
    pub first: Ref,
    /// The creature on the other side.
    pub second: Ref,
}

/// Prevent damage that would be dealt (CR 615).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PreventDamage {
    /// Who or what is being protected.
    pub target: Ref,
    /// How much damage is prevented; absent prevents all of it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub amount: Option<Amount>,
    /// How long the shield lasts.
    pub duration: Duration,
}

/// Counter a spell or ability on the stack (CR 701.5).
///
/// Named `CounterSpell` in Rust because a "counter" is a `+1/+1` counter
/// everywhere else in this DSL; on the wire it is `"counter"`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CounterSpell {
    /// The spell or ability being countered.
    pub target: Ref,
    /// A cost its controller may pay to keep it ("unless its controller pays {3}").
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unless_pays: Vec<Cost>,
}

/// Exile an object.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Exile {
    /// What is exiled.
    pub target: Ref,
    /// When it comes back; absent exiles it for good.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<Delay>,
}

/// Put an object into its owner's hand.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ReturnToHand {
    /// What is returned.
    pub target: Ref,
}

/// Put an object onto the battlefield.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PutOntoBattlefield {
    /// What arrives.
    pub target: Ref,
    /// Who controls it; its owner when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub controller: Option<Ref>,
    /// Whether it arrives tapped.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub tapped: bool,
    /// Counters it arrives with: "with a +1/+1 counter on it".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub counters: Option<EntryCounters>,
}

/// The counters something enters the battlefield with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EntryCounters {
    /// Which kind.
    pub counter: CounterKind,
    /// How many.
    pub amount: Amount,
}

/// Its controller sacrifices it (CR 701.17).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Sacrifice {
    /// What is sacrificed.
    pub target: Ref,
}

/// Attach an Aura or an Equipment to something (CR 701.3).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Attach {
    /// The Aura or Equipment being moved; the source when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachment: Option<Ref>,
    /// What it becomes attached to.
    pub to: Ref,
}

/// "Reveal cards from the top of your library until you reveal a creature
/// card. Put that card into your hand and the rest on the bottom of your
/// library in a random order."
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RevealUntil {
    /// Whose library.
    pub player: Ref,
    /// What the revealing stops at.
    pub selector: ObjectSelector,
    /// Where that card goes.
    pub to: Zone,
}

/// "Look at the top six cards of your library. You may put a creature card
/// from among them onto the battlefield. Put the rest on the bottom in a
/// random order."
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct LookAtTop {
    /// Whose library.
    pub player: Ref,
    /// How many cards are looked at.
    pub count: Amount,
    /// What may be taken from among them.
    pub selector: ObjectSelector,
    /// How many may be taken, at most; the player may take fewer.
    pub up_to: Amount,
    /// Where what is taken goes.
    pub to: Zone,
}

/// "Look at the top five cards of your library and separate them into a
/// face-down pile and a face-up pile. An opponent chooses one of those piles.
/// Put that pile into your hand and the other into your graveyard."
///
/// `player` both owns the library and separates the cards; either pile may be
/// empty.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SeparatePiles {
    /// Whose library, and who separates its top cards.
    pub player: Ref,
    /// How many cards are looked at.
    pub count: Amount,
    /// Who chooses a pile.
    pub chooser: Ref,
    /// Whether one of the piles is face down, so the chooser does not see it.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub face_down: bool,
    /// Where the chosen pile goes.
    pub chosen_to: Zone,
    /// Where the other pile goes.
    pub other_to: Zone,
}

/// "Exile the top two cards of your library. Choose one of them. Until the
/// end of your next turn, you may play that card."
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ExileTopMayPlay {
    /// Whose library, and who may play the chosen cards.
    pub player: Ref,
    /// How many cards are exiled.
    pub count: Amount,
    /// How many of them may be played; all of them when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choose: Option<Amount>,
    /// How long they may be played for.
    pub duration: Duration,
}

/// Search a library for cards, then shuffle it (CR 701.19).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SearchLibrary {
    /// Whose library is searched.
    pub player: Ref,
    /// What may be found.
    pub selector: ObjectSelector,
    /// How many cards may be found.
    pub count: Amount,
    /// Where what was found goes.
    pub to: Zone,
    /// Whether what was found arrives tapped, when it goes to the battlefield.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub tapped: bool,
}

/// Create tokens.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CreateToken {
    /// Who gets them.
    pub controller: Ref,
    /// The key of the token definition, e.g. `"token:food"`.
    ///
    /// Tokens are hand-written [`crate::card::CardDef`]s in `data/tokens/`, not
    /// something the compiler invents, so that "a Food token" means exactly one
    /// thing across every card that makes one.
    pub token: String,
    /// How many.
    pub count: Amount,
    /// Whether they arrive tapped.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub tapped: bool,
    /// The name the tokens just made are bound to inside `effects`, read as
    /// [`crate::selector::Ref::Var`]: the "they" in "They gain haste until end
    /// of turn".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bind: Option<String>,
    /// What happens with them bound.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub effects: Vec<Effect>,
}

/// Create a token that's a copy of an object.
///
/// The copy takes the object's card as it is printed (CR 707.2), wherever the
/// object is — a card in a graveyard is copied as well as a permanent — and
/// `addSubtypes` is the "except it's a Nightmare in addition to its other
/// types" exception, which is part of what the copy is (CR 707.9b).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CreateTokenCopy {
    /// What is copied.
    pub of: Ref,
    /// Who gets the token.
    pub controller: Ref,
    /// Subtypes the copy has in addition to the original's, e.g. `"Nightmare"`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub add_subtypes: Vec<String>,
}

/// A player, and how many.
///
/// One payload for `draw`, `mill`, `gainLife`, `loseLife`, `scry` and
/// `surveil`: they differ in what the engine does with the number, never in the
/// shape of the effect, and six identical structs would be six entries in the
/// schema for one idea. `discard` keeps its own, because it also has to say
/// whether the cards are chosen at random.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PlayerAmount {
    /// Who it happens to.
    pub player: Ref,
    /// How much, or how many.
    pub amount: Amount,
}

/// A player discards cards.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Discard {
    /// Who discards.
    pub player: Ref,
    /// How many cards.
    pub amount: Amount,
    /// Whether the cards are chosen at random rather than by the player.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub at_random: bool,
}

/// Add mana to a player's pool.
///
/// The symbols are kept as a string for the same reason [`crate::cost::ManaCost`]
/// keeps them: the engine owns the one parser, so a hybrid symbol surprises us
/// in one place rather than two.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AddMana {
    /// Whose pool it goes in.
    pub player: Ref,
    /// What is added, in Scryfall symbol notation, e.g. `"{G}{G}"` or `"{C}"`.
    ///
    /// "One mana of any color" is the five-way hybrid `"{W/U/B/R/G}"`, which is
    /// the symbol set's own way of writing a choice between colours — a Treasure
    /// token says exactly that. Spelling it as a symbol rather than as a flag
    /// keeps every mana an ability can produce in one string the parser already
    /// has to read.
    pub mana: String,
    /// "Spend this mana only to cast an Angel spell": the spells it may pay
    /// for (CR 106.6). Only on a mana ability, which the engine taps while it
    /// pays for a spell; matched against the spell wherever it is cast from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spend_only: Option<ObjectSelector>,
}

impl AddMana {
    /// The `spendOnly` of the first `addMana` among these effects that has one.
    #[must_use]
    pub fn restriction(effects: &[Effect]) -> Option<&ObjectSelector> {
        effects.iter().find_map(|effect| match effect {
            Effect::AddMana(it) => it.spend_only.as_ref(),
            _ => None,
        })
    }
}

/// Change power and toughness for a while.
///
/// The wire name is `pumpPt`: every `kind` in this DSL is the camelCase of its
/// Rust variant, with no exceptions to remember.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PumpPt {
    /// What is pumped.
    pub target: Ref,
    /// Power change; negative shrinks.
    pub power: Amount,
    /// Toughness change; negative shrinks.
    pub toughness: Amount,
    /// How long it lasts.
    pub duration: Duration,
}

/// Set power and toughness to fixed values for a while (layer 7b).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SetPt {
    /// What is being set.
    pub target: Ref,
    /// Its new power.
    pub power: Amount,
    /// Its new toughness.
    pub toughness: Amount,
    /// How long it lasts.
    pub duration: Duration,
}

/// Grant keyword abilities for a while.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct GainKeyword {
    /// What gains them.
    pub target: Ref,
    /// The keywords it gains.
    pub keywords: Vec<Keyword>,
    /// How long it lasts.
    pub duration: Duration,
}

/// Grant a whole ability for a while.
///
/// The granted ability is boxed because the types are mutually recursive — an
/// [`crate::ability::Ability`] holds effects and an effect can grant an ability —
/// and Rust wants one pointer somewhere in that loop so the size is finite.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct GrantAbility {
    /// What gains it.
    pub target: Ref,
    /// The ability it gains.
    pub ability: Box<crate::ability::Ability>,
    /// How long it lasts.
    pub duration: Duration,
}

/// Remove every ability an object has (CR 613.1f).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct LoseAllAbilities {
    /// What loses them.
    pub target: Ref,
    /// How long it lasts.
    pub duration: Duration,
}

/// Add card types to an object (layer 4).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AddType {
    /// What gains them.
    pub target: Ref,
    /// The card types it gains, in addition to the ones it has.
    pub types: Vec<CardType>,
    /// Subtypes it gains at the same time, e.g. `"Elemental"`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub subtypes: Vec<String>,
    /// How long it lasts.
    pub duration: Duration,
}

/// Something the affected creature may not do, for a while.
///
/// One struct for `cantAttack`, `cantBlock` and `cantBeBlocked`, the way
/// [`crate::static_effect::Restriction`] is one struct for the static forms:
/// they say only who is stopped and for how long, and which action is stopped is
/// the variant of [`Effect`] it sits in.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RestrictionEffect {
    /// Who is stopped.
    pub target: Ref,
    /// How long for.
    pub duration: Duration,
}

/// Put counters on an object.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AddCounters {
    /// What gets them.
    pub target: Ref,
    /// Which kind.
    pub counter: CounterKind,
    /// How many.
    pub amount: Amount,
}

/// Take counters off an object.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RemoveCounters {
    /// What loses them.
    pub target: Ref,
    /// Which kind.
    pub counter: CounterKind,
    /// How many.
    pub amount: Amount,
}

/// A player gains control of a permanent (layer 2).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct GainControl {
    /// What changes hands.
    pub target: Ref,
    /// Who gains control of it.
    pub controller: Ref,
    /// How long for.
    pub duration: Duration,
}

/// Branch on a condition.
///
/// Named `IfEffect` because `If` is a Rust keyword; on the wire it is `"if"`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct IfEffect {
    /// What decides the branch.
    pub condition: Condition,
    /// What happens when it holds.
    pub then: Vec<Effect>,
    /// What happens when it does not; nothing when absent.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub otherwise: Vec<Effect>,
}

/// Run the same effects once per matching object.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ForEach {
    /// What to iterate over.
    pub selector: ObjectSelector,
    /// The name each object is bound to inside `effects`, read as
    /// [`crate::selector::Ref::Var`].
    pub bind: String,
    /// What happens for each of them.
    pub effects: Vec<Effect>,
}

/// Bind a value to a name the rest of the ability can read.
///
/// Named `LetEffect` because `let` is a Rust keyword; on the wire it is `"let"`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct LetEffect {
    /// The name, read as [`crate::amount::Amount::Var`].
    pub name: String,
    /// What it is bound to.
    pub amount: Amount,
    /// What happens with it bound.
    pub effects: Vec<Effect>,
}

/// Ask a player to choose objects, and bind what they chose.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Choose {
    /// Who chooses.
    pub player: Ref,
    /// What they may choose from.
    pub selector: ObjectSelector,
    /// How many they choose.
    pub count: Amount,
    /// The name their choice is bound to, read as
    /// [`crate::selector::Ref::Var`].
    pub bind: String,
    /// What happens with it bound.
    pub effects: Vec<Effect>,
}

/// Ask a player whether to do this at all.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct May {
    /// Who is asked; the controller when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub player: Option<Ref>,
    /// The question, as a renderer would show it.
    pub prompt: String,
    /// What happens if they say yes.
    pub effects: Vec<Effect>,
}

/// Run the same effects a number of times.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Repeat {
    /// How many times.
    pub times: Amount,
    /// What happens each time.
    pub effects: Vec<Effect>,
}

/// Set up something that happens later.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DelayedTrigger {
    /// When it goes off.
    pub when: Delay,
    /// What happens then.
    pub effects: Vec<Effect>,
}

/// A moment later in the game.
///
/// Shared by [`DelayedTrigger`] and by [`Exile`]: "at the beginning of the next
/// end step" is the same moment whether something *happens* then or something
/// *comes back* then. Two enums three values apart would have been two entries
/// in the vocabulary a compiler has to tell apart, and one of them would
/// eventually gain a moment the other did not.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Delay {
    /// At the beginning of the next end step.
    NextEndStep,
    /// At the beginning of the controller's next upkeep.
    YourNextUpkeep,
    /// At the beginning of the next end-of-combat step.
    EndOfCombat,
    /// When the source leaves the battlefield — the "oblivion ring" wording,
    /// when it is what brings an exiled card back.
    SourceLeaves,
}

/// A replacement effect created by a resolution, on the objects it names.
///
/// The event is about those objects, so its selector is usually `{}`; inside
/// `replaceWith`, `{"kind": "triggered", "var": "object"}` is the object
/// the event was about, as in a printed replacement.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CreateReplacement {
    /// The objects it watches.
    pub target: Ref,
    /// What it watches them for.
    pub event: crate::trigger::ReplacementEvent,
    /// What happens instead.
    pub replace_with: crate::ability::ReplaceWith,
    /// How long it lasts.
    pub duration: Duration,
}

/// An extra combat phase in this turn (CR 500.8).
///
/// It comes straight after the combat phase in progress — "after this phase" —
/// or, resolved outside combat, after the turn's next one. No main phase comes
/// with it: a card that adds one says so, and this one does not.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AdditionalCombatPhase {}

/// A trigger an effect sets off as it resolves (CR 603.12).
///
/// Its `target` references count in its own `targets`, which are chosen as it
/// goes on the stack, the way any trigger's are; what the resolution bound is
/// still readable.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ReflexiveTrigger {
    /// What it targets.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub targets: Vec<TargetSpec>,
    /// What happens when it resolves.
    pub effects: Vec<Effect>,
}

/// Do this unless a player pays a cost.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct UnlessPays {
    /// Who may pay.
    pub player: Ref,
    /// What it would cost them.
    pub cost: Vec<Cost>,
    /// What happens if they do not pay, for `unlessPays`; if they do, for
    /// `mayPay`.
    pub effects: Vec<Effect>,
}
