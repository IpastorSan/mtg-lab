//! The game, as plain data.
//!
//! Everything a game of Magic is at one instant lives in [`GameState`], and
//! nothing else does. It is `Serialize + Deserialize + Clone + PartialEq`, so a
//! game can be written to a file, sent over the bridge, snapshotted for a search
//! or compared with another game field by field — which is what makes replays
//! and the determinism tests possible.
//!
//! # Ownership: the state machine *is* the ownership
//!
//! [`crate::advance::advance`] takes a `GameState` by value and hands a new one
//! back. There is no `Rc`, no `RefCell` and no long-lived `&mut` anywhere, so
//! two parts of the engine can never disagree about the state and a caller that
//! wants the previous position simply keeps its own copy. Rust's move semantics
//! make "the old state is gone unless you kept it" a compile-time fact rather
//! than a convention.
//!
//! # What is deliberately *not* in here
//!
//! - **Card definitions.** A [`CardIndex`] is passed to every call by shared
//!   reference. Thousands of `CardDef`s are immutable for the whole run and are
//!   shared by every game in a parallel benchmark; cloning them into each state
//!   would make snapshots enormous for no gain. An object therefore stores a
//!   [`CardKey`] and looks its printed side up.
//! - **Anything computed.** Characteristics after layers, legality, the view: all
//!   derived, none stored. [`GameState::version`] is bumped by every event and is
//!   the memo key those derivations will use.
//!
//! # Objects and `zcc`
//!
//! [`GameState::objects`] is a `Vec` indexed by [`ObjectId`]: ids are handed out
//! in order and an object is never removed, so the index *is* the id and lookup
//! is an array read. What changes is the zone, and CR 400.7 says a card that
//! changes zones becomes a **new object** with no memory of the old one. That is
//! what [`ObjectRef`] encodes: it carries the zone-change counter the object had
//! when the reference was taken, so a reference to "the creature I targeted"
//! stops resolving the moment that creature blinks out and back.

use std::collections::BTreeMap;
use std::collections::HashMap;

use carddsl::amount::CounterKind;
use carddsl::card::CardDef;
use carddsl::duration::Duration;
use carddsl::static_effect::StaticEffect;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::decision::DecisionRequest;
use crate::frames::{Env, Frame};
use crate::rng::RngState;

/// The key a [`CardDef`] is filed under: a Scryfall `oracle_id`, or `token:<slug>`.
pub type CardKey = String;

/// Every card definition a game may need, owned by the caller.
///
/// Passed to every engine call as `&CardIndex` — see the module docs for why it
/// is not part of the state.
pub type CardIndex = HashMap<CardKey, CardDef>;

/// The zones of a game of Magic.
///
/// Re-exported from the DSL rather than redefined: a selector that says
/// "creature card in a graveyard" and an object that says "I am in a graveyard"
/// have to mean the same six zones, and one type is how that stays true.
pub use carddsl::selector::Zone;

/// A seat at the table.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
pub struct PlayerId(pub u8);

impl PlayerId {
    /// The index of this player in [`GameState::players`].
    #[must_use]
    pub const fn index(self) -> usize {
        self.0 as usize
    }
}

/// The identity of one card, token, spell or ability in the game.
///
/// Also its index into [`GameState::objects`].
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
pub struct ObjectId(pub u32);

impl ObjectId {
    /// The index of this object in [`GameState::objects`].
    #[must_use]
    pub const fn index(self) -> usize {
        self.0 as usize
    }
}

/// A reference to an object *as it was*, per CR 400.7.
///
/// Holding one of these and finding [`GameState::resolve`] return `None` is the
/// normal way a spell learns its target left the battlefield.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ObjectRef {
    /// Which object.
    pub id: ObjectId,
    /// The zone-change counter it had when this reference was taken.
    pub zcc: u32,
}

/// One card, token, spell or ability, wherever it currently is.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameObject {
    /// Its identity, equal to its index in [`GameState::objects`].
    pub id: ObjectId,
    /// How many times it has changed zones; part of every [`ObjectRef`] to it.
    pub zcc: u32,
    /// The card it is a copy of, looked up in the [`CardIndex`].
    pub card: CardKey,
    /// Who owns it: whose deck it started in, and where it goes when it dies.
    pub owner: PlayerId,
    /// Who controls it right now.
    pub controller: PlayerId,
    /// Where it is.
    pub zone: Zone,
    /// Whether it is tapped. Only meaningful on the battlefield.
    pub tapped: bool,
    /// Damage marked on it this turn.
    pub damage: u32,
    /// Whether something with deathtouch has damaged it since the last time
    /// state-based actions were checked (CR 704.5h).
    ///
    /// A flag rather than a comparison, because deathtouch is about *who dealt*
    /// the damage and not about how much of it there is: one point from a
    /// deathtouch source kills a 6/6, and the amount marked cannot say that.
    /// [`crate::sba`] clears it on every pass, which is what "since the last
    /// time" means.
    #[serde(default)]
    pub deathtouch_damaged: bool,
    /// Counters on it, one entry per kind.
    pub counters: Vec<CounterStack>,
    /// What this Aura or Equipment is attached to.
    pub attached_to: Option<ObjectRef>,
    /// What is attached to it.
    pub attachments: Vec<ObjectRef>,
    /// The turn it came under its controller's control; `None` off the battlefield.
    pub entered_turn: Option<u32>,
    /// The turn it was put into the graveyard it is in; `None` anywhere else,
    /// and for a card that started the game there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub graveyard_turn: Option<u32>,
    /// Its timestamp, which orders continuous effects (CR 613.7).
    pub timestamp: u64,
    /// Values an ability asked this object to remember, such as a chosen color.
    pub memory: Env,
    /// Whether it is a token rather than a card.
    pub token: bool,
    /// Which of the card's abilities this object *is*.
    ///
    /// `None` for a card or a token. An activated ability on the stack is an
    /// object of its own (CR 602.2a) that borrows its source's [`CardKey`] and
    /// names the ability here, which is what lets it outlive the permanent it
    /// came from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ability: Option<usize>,
    /// The program this stack object runs, when it has no ability to point at.
    ///
    /// A delayed trigger ("at the beginning of the next end step, sacrifice
    /// it") is a program that was parked rather than one of a card's abilities,
    /// so there is no index that would name it. It still goes on the stack like
    /// any other trigger, and this is what it resolves into.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub program: Option<Vec<carddsl::effect::Effect>>,
    /// What that program targets, chosen as it goes on the stack: a reflexive
    /// trigger's or a granted trigger's own targets, never the card's.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub targets: Vec<carddsl::selector::TargetSpec>,
    /// What it looked like as it last left the battlefield, while that is the
    /// last move it made: CR 608.2h's last known information.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_known: Option<LastKnown>,
}

/// A permanent's power and toughness as it left the battlefield (CR 608.2h).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct LastKnown {
    /// Its power then, after layers.
    pub power: i32,
    /// Its toughness then, after layers.
    pub toughness: i32,
}

impl GameObject {
    /// A reference to this object as it is right now.
    #[must_use]
    pub const fn reference(&self) -> ObjectRef {
        ObjectRef { id: self.id, zcc: self.zcc }
    }

    /// How many counters of one kind sit on it.
    #[must_use]
    pub fn counters(&self, kind: CounterKind) -> i32 {
        self.counters.iter().find(|it| it.kind == kind).map_or(0, |it| it.count)
    }
}

/// Counters of one kind on one object.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CounterStack {
    /// Which counters.
    pub kind: CounterKind,
    /// How many. Kept as a list rather than a map because `CounterKind` is a
    /// handful of values and a `Vec` serialises without map-key gymnastics.
    pub count: i32,
}

/// One player.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerState {
    /// Their seat.
    pub id: PlayerId,
    /// A label for renderers and logs; the engine never reads it.
    pub name: String,
    /// Life total. Signed, because it goes below zero before SBAs notice.
    pub life: i32,
    /// Poison counters.
    pub poison: u32,
    /// Their library, top card first.
    pub library: Vec<ObjectId>,
    /// Their hand, in the order cards arrived.
    pub hand: Vec<ObjectId>,
    /// Their graveyard, oldest card first, so the last entry is the top.
    pub graveyard: Vec<ObjectId>,
    /// Mana they have floating, emptied between steps (CR 500.4).
    pub mana_pool: ManaPool,
    /// How many mulligans they took this game.
    pub mulligans: u32,
    /// How many cards they still owe the bottom of their library (London).
    pub cards_to_bottom: u32,
    /// Whether they have tried to draw from an empty library (CR 704.5b).
    ///
    /// The draw itself does not end the game; the state-based action that reads
    /// this flag does, and that lands with the rest of the SBAs in MTG-16. Until
    /// then this is the flag the tests assert on.
    pub drew_from_empty_library: bool,
    /// Whether they have lost.
    pub has_lost: bool,
    /// Why they lost.
    pub loss_reason: Option<LossReason>,
}

/// Mana floating in a player's pool.
///
/// Six counts rather than a list of symbols: a pool holds amounts, not an
/// ordered sequence, and comparing two pools for equality should not depend on
/// what order the mana was added in. Paying with it arrives with casting in
/// MTG-16; what is live now is CR 500.4, emptying it between steps.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManaPool {
    /// White mana.
    pub white: u32,
    /// Blue mana.
    pub blue: u32,
    /// Black mana.
    pub black: u32,
    /// Red mana.
    pub red: u32,
    /// Green mana.
    pub green: u32,
    /// Colorless mana.
    pub colorless: u32,
}

impl ManaPool {
    /// Whether the pool holds nothing.
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.total() == 0
    }

    /// How much mana the pool holds, of any kind.
    #[must_use]
    pub const fn total(&self) -> u32 {
        self.white + self.blue + self.black + self.red + self.green + self.colorless
    }
}

/// Why a player lost.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum LossReason {
    /// Life total zero or less (CR 704.5a).
    LifeTotal,
    /// Tried to draw from an empty library (CR 704.5b).
    EmptyLibrary,
    /// Ten or more poison counters (CR 704.5c).
    Poison,
    /// They conceded (CR 104.3a).
    Concession,
    /// An effect said so.
    Effect,
}

/// The zones nobody owns.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Zones {
    /// Every permanent, in the order it arrived.
    pub battlefield: Vec<ObjectId>,
    /// The stack, bottom first, so the last entry resolves next.
    pub stack: Vec<ObjectId>,
    /// Exile.
    pub exile: Vec<ObjectId>,
}

/// Where in the turn the game is, and who is acting.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    /// Turn number, counting from 1.
    pub number: u32,
    /// Whose turn it is.
    pub active: PlayerId,
    /// Which step. The phase is [`Step::phase`] and not a field of its own:
    /// state you can derive is state that can go stale.
    pub step: Step,
    /// Who holds priority; `None` in steps that give none (CR 500.2).
    pub priority: Option<PlayerId>,
    /// How many players have passed in succession without anything happening.
    pub consecutive_passes: u32,
    /// How many lands the active player has played this turn.
    pub lands_played: u32,
    /// Combat phases still to come after the one in progress (CR 500.8).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub extra_combats: u32,
    /// The "first time each turn" triggers that have gone off this turn: the
    /// object, and which of its abilities.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub triggered_once: Vec<(ObjectRef, usize)>,
}

/// Whether a count is zero, for `skip_serializing_if`.
#[expect(clippy::trivially_copy_pass_by_ref, reason = "serde hands it a reference")]
const fn is_zero(count: &u32) -> bool {
    *count == 0
}

/// The phases of a turn (CR 500.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    /// Untap, upkeep and draw.
    Beginning,
    /// The first main phase.
    PrecombatMain,
    /// Combat, all five steps of it.
    Combat,
    /// The second main phase.
    PostcombatMain,
    /// End step and cleanup.
    Ending,
}

/// The steps of a turn, in the order they happen (CR 500s).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Step {
    /// Untap step: no priority (CR 502.3).
    Untap,
    /// Upkeep step.
    Upkeep,
    /// Draw step.
    Draw,
    /// The first main phase, which is its own single step.
    PrecombatMain,
    /// Beginning of combat step.
    BeginningOfCombat,
    /// Declare attackers step.
    DeclareAttackers,
    /// Declare blockers step.
    DeclareBlockers,
    /// First-strike combat damage step: only entered when something in combat
    /// has first or double strike (CR 510.4).
    FirstStrikeDamage,
    /// Combat damage step.
    CombatDamage,
    /// End of combat step.
    EndOfCombat,
    /// The second main phase.
    PostcombatMain,
    /// End step.
    EndStep,
    /// Cleanup step: normally no priority (CR 514.3).
    Cleanup,
}

impl Step {
    /// The phase this step belongs to.
    #[must_use]
    pub const fn phase(self) -> Phase {
        match self {
            Self::Untap | Self::Upkeep | Self::Draw => Phase::Beginning,
            Self::PrecombatMain => Phase::PrecombatMain,
            Self::BeginningOfCombat
            | Self::DeclareAttackers
            | Self::DeclareBlockers
            | Self::FirstStrikeDamage
            | Self::CombatDamage
            | Self::EndOfCombat => Phase::Combat,
            Self::PostcombatMain => Phase::PostcombatMain,
            Self::EndStep | Self::Cleanup => Phase::Ending,
        }
    }

    /// Whether players get priority in this step (CR 500.2).
    #[must_use]
    pub const fn grants_priority(self) -> bool {
        !matches!(self, Self::Untap | Self::Cleanup)
    }

    /// Whether this is a main phase, where sorcery-speed actions are legal.
    #[must_use]
    pub const fn is_main(self) -> bool {
        matches!(self, Self::PrecombatMain | Self::PostcombatMain)
    }

    /// The step after this one, or `None` after cleanup, where the turn ends.
    ///
    /// A plain successor function that knows nothing about the board, so the
    /// two conditional combat steps are not its business: CR 506.5's skip and
    /// CR 510.4's first-strike step are decided by
    /// [`crate::advance`], which can see whether they are needed. This says what
    /// follows when nothing is skipped and nothing is inserted.
    #[must_use]
    pub const fn next(self) -> Option<Self> {
        match self {
            Self::Untap => Some(Self::Upkeep),
            Self::Upkeep => Some(Self::Draw),
            Self::Draw => Some(Self::PrecombatMain),
            Self::PrecombatMain => Some(Self::BeginningOfCombat),
            Self::BeginningOfCombat => Some(Self::DeclareAttackers),
            Self::DeclareAttackers => Some(Self::DeclareBlockers),
            Self::DeclareBlockers | Self::FirstStrikeDamage => Some(Self::CombatDamage),
            Self::CombatDamage => Some(Self::EndOfCombat),
            Self::EndOfCombat => Some(Self::PostcombatMain),
            Self::PostcombatMain => Some(Self::EndStep),
            Self::EndStep => Some(Self::Cleanup),
            Self::Cleanup => None,
        }
    }
}

/// What is attacking what this turn, and how the damage has been divided.
///
/// The rules that fill this in live in [`crate::combat`]; the shape lives here
/// because it is state, and everything a game is at one instant is in
/// [`GameState`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Combat {
    /// Who is attacking, and whom.
    pub attackers: Vec<Attack>,
    /// Who is blocking what.
    pub blocks: Vec<Block>,
    /// How each creature's controller has divided its combat damage, while a
    /// damage step is collecting the answers; emptied once it is dealt.
    #[serde(default)]
    pub damage_assigned: Vec<AssignedDamage>,
}

impl Combat {
    /// The attack one creature is making, if it is attacking.
    #[must_use]
    pub fn attack_by(&self, attacker: ObjectId) -> Option<&Attack> {
        self.attackers.iter().find(|it| it.attacker.id == attacker)
    }

    /// The attack one creature is making, mutably.
    pub fn attack_by_mut(&mut self, attacker: ObjectId) -> Option<&mut Attack> {
        self.attackers.iter_mut().find(|it| it.attacker.id == attacker)
    }

    /// Everything blocking one attacker, in the order the blocks were declared.
    #[must_use]
    pub fn blockers_of(&self, attacker: ObjectId) -> Vec<ObjectRef> {
        self.blocks.iter().filter(|it| it.attacker.id == attacker).map(|it| it.blocker).collect()
    }

    /// What one creature is blocking, if it is blocking.
    #[must_use]
    pub fn blocked_by(&self, blocker: ObjectId) -> Option<ObjectRef> {
        self.blocks.iter().find(|it| it.blocker.id == blocker).map(|it| it.attacker)
    }
}

/// One attacking creature and its defender.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attack {
    /// The attacking creature.
    pub attacker: ObjectRef,
    /// The player being attacked; planeswalkers and battles come later.
    pub defender: PlayerId,
    /// Whether anything blocked it (CR 509.1h).
    ///
    /// Not the same question as "is anything blocking it now": a creature whose
    /// blockers all died to first strike stays *blocked* and deals no combat
    /// damage (CR 510.1a), which is a fact about the declaration and cannot be
    /// read off the list of blocks that are left.
    #[serde(default)]
    pub blocked: bool,
}

/// One blocking creature and what it blocks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Block {
    /// The blocking creature.
    pub blocker: ObjectRef,
    /// The creature it blocks.
    pub attacker: ObjectRef,
}

/// How one creature's combat damage has been divided up (CR 510.1c).
///
/// Parked on the state rather than held in a local, because dividing damage can
/// be a question for a player and everything the engine is in the middle of has
/// to survive being serialised — see [`crate::frames`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssignedDamage {
    /// The creature dealing it.
    pub source: ObjectRef,
    /// How much each creature is assigned.
    pub to_creatures: Vec<DamagePortion>,
    /// How much is assigned to the player being attacked — an unblocked
    /// attacker's whole power, or what tramples over (CR 702.19b).
    pub to_player: u32,
}

/// One creature's share of an attacker's combat damage.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DamagePortion {
    /// Who takes it.
    pub object: ObjectRef,
    /// How much.
    pub amount: u32,
}

/// A continuous effect that is not printed on anything: "until end of turn" and
/// friends (CR 611).
///
/// A floating effect is exactly a continuous effect plus who made it, when, and
/// for how long.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FloatingEffect {
    /// What created it, if anything still identifiable.
    pub source: Option<ObjectRef>,
    /// Whose effect it is.
    pub controller: PlayerId,
    /// What it applies to, fixed when the effect was created (CR 611.2c).
    pub affected: Vec<ObjectRef>,
    /// The players it applies to, for the one effect that can protect one: a
    /// damage shield (CR 615) is put on "any target", and half of those are
    /// people.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub affected_players: Vec<PlayerId>,
    /// What it does.
    pub effect: Continuous,
    /// How long it lasts.
    pub duration: Duration,
    /// Its timestamp in layer order.
    pub timestamp: u64,
    /// The turn it was created in, for a duration that ends on a later turn
    /// ("until the end of your next turn").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since_turn: Option<u32>,
}

/// What a continuous effect does while it applies.
///
/// Almost always a [`StaticEffect`], because almost everything a resolution can
/// leave behind is something a card could also have said as a static ability —
/// `pumpPt` and an anthem are one `modifyPt` with different durations, and one
/// type means [`crate::layers`] reads them in one pass.
///
/// The two exceptions are effects a card has no static way to declare and that
/// only ever come from a resolution: gaining control of a permanent (layer 2)
/// and losing every ability (layer 6). They are engine-side variants rather than
/// additions to the DSL because a compiler cannot produce them: no oracle text
/// says "this permanent has no abilities" *statically*, it says it as an effect.
///
/// The `Static` arm is boxed because a [`StaticEffect`] is a whole DSL subtree
/// and the other arms are one field each; without the box every floating effect
/// in the state would be as big as the largest thing a card can say.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Continuous {
    /// A rule a card's own vocabulary can say.
    Static {
        /// Which rule.
        effect: Box<StaticEffect>,
    },
    /// Layer 2: somebody else controls the affected permanents now (CR 613.1c).
    Control {
        /// Who.
        controller: PlayerId,
    },
    /// Layer 6: the affected objects have no abilities at all (CR 613.1f).
    LoseAllAbilities,
    /// A replacement effect a resolution created (CR 614.1), watching the
    /// affected objects.
    Replacement {
        /// What it watches them for.
        event: Box<carddsl::trigger::ReplacementEvent>,
        /// What happens instead.
        replace_with: Box<carddsl::ability::ReplaceWith>,
    },
    /// The controller may play the affected cards from where they are, for
    /// as long as the effect lasts (CR 601.2a, 305.1).
    MayPlay,
    /// A shield against damage (CR 615), which is not a layer at all.
    ///
    /// It lives here because it is the other thing a resolution leaves behind
    /// that has a duration, and because `remaining` is *spent*: a shield that
    /// prevents three damage is a number that goes down, which is why this is
    /// state and not a re-derived rule.
    PreventDamage {
        /// How much is left to prevent; `None` prevents all of it.
        remaining: Option<u32>,
    },
}

impl Continuous {
    /// The rule a card could have said, if this is one.
    #[must_use]
    pub const fn as_static(&self) -> Option<&StaticEffect> {
        match self {
            Self::Static { effect } => Some(effect),
            Self::Control { .. }
            | Self::LoseAllAbilities
            | Self::PreventDamage { .. }
            | Self::Replacement { .. }
            | Self::MayPlay => None,
        }
    }
}

/// An effect waiting for a moment to trigger ("at the beginning of the next end
/// step, sacrifice it").
///
/// Set up by the `delayedTrigger` effect, and by an `exile … until`, which is
/// the same idea said from the other side: something happens later, and what it
/// happens *to* was decided now. That is what `env` is for — it carries the
/// bindings the program was written against, so "return **it**" still names the
/// card that was exiled and not whatever is there when the moment arrives.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DelayedTrigger {
    /// What set it up.
    pub source: Option<ObjectRef>,
    /// Whose trigger it is.
    pub controller: PlayerId,
    /// The moment it goes off.
    pub when: carddsl::effect::Delay,
    /// What happens then.
    pub program: Vec<carddsl::effect::Effect>,
    /// What the program was written against.
    #[serde(default)]
    pub env: Env,
}

/// A trigger that has gone off and is waiting to be put on the stack.
///
/// Filled in by the trigger scan in [`crate::triggers`]; the next priority
/// check empties it in APNAP order (CR 603.3b).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedTrigger {
    /// The object whose ability triggered.
    pub source: ObjectRef,
    /// Whose trigger it is, and who therefore puts it on the stack.
    pub controller: PlayerId,
    /// Which of the source's abilities it is.
    ///
    /// Past the end of the printed list for a keyword the engine writes an
    /// ability for — ward is one — which is why every reader of this goes
    /// through [`crate::keywords::abilities_of`] rather than through the card.
    pub ability_index: usize,
    /// The program to run, when it is not one of the source's own abilities.
    ///
    /// A delayed trigger has no ability to point at: it *is* a program that was
    /// parked. `None` for the ordinary case of an ability that triggered.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub program: Option<Vec<carddsl::effect::Effect>>,
    /// What the program targets, when it is a trigger with targets of its own.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub targets: Vec<carddsl::selector::TargetSpec>,
    /// The values the trigger captured when it went off.
    pub env: Env,
    /// Whether its controller has already put it in the order they want.
    ///
    /// CR 603.3b is asked once per batch, not once per trigger, so this is what
    /// stops the question being asked again for the ones still waiting.
    #[serde(default)]
    pub ordered: bool,
}

/// A question the game is waiting on.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pending {
    /// What is being asked.
    pub request: DecisionRequest,
    /// Where the answer goes when it arrives.
    ///
    /// `None` for a question the turn structure asked (priority, mulligan).
    /// `Some(key)` when a frame parked mid-program: the answer is written into
    /// that frame's environment under this key and the effect runs again, now
    /// able to read it. See [`crate::frames`].
    pub resume_key: Option<String>,
}

/// How the game ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum GameResult {
    /// Somebody won.
    Winner {
        /// The winner.
        player: PlayerId,
        /// Why.
        reason: GameEndReason,
    },
    /// Nobody did.
    Draw {
        /// Why.
        reason: GameEndReason,
    },
}

/// Why a game ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum GameEndReason {
    /// An opponent lost the game.
    OpponentLost,
    /// Every remaining player lost at once (CR 104.4b).
    SimultaneousLoss,
    /// The benchmark's turn limit ran out; nobody won.
    TurnLimit,
    /// An effect ended the game.
    Effect,
}

/// The dials a game is set up with that stay constant while it runs.
///
/// In the state rather than in the call, because a replay has to reproduce a
/// game from the serialised state alone, and "20 turns then a draw" is part of
/// what that game was.
///
/// # Every dial is optional on the way in
///
/// `#[serde(default)]` fills a missing field from [`GameRules::default`], so a
/// caller asking for a twenty-turn limit writes `{ "turnLimit": 20 }` and no
/// more; `deny_unknown_fields` is what keeps that from swallowing a
/// misspelling. It costs a piece of the replay guarantee on the way back out —
/// `docs/engine-design.md` § State and core loop argues the trade and names what
/// would close it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct GameRules {
    /// Life each player starts with.
    pub starting_life: i32,
    /// Cards in an opening hand.
    pub starting_hand_size: u32,
    /// Maximum hand size at cleanup. Not enforced yet: discarding down needs a
    /// `chooseCards` decision, which lands with the rest of them in MTG-16.
    pub max_hand_size: u32,
    /// Lands the active player may play per turn (CR 305.2).
    pub land_drops_per_turn: u32,
    /// Turn after which the game is called a draw; `None` for no limit.
    pub turn_limit: Option<u32>,
}

impl Default for GameRules {
    fn default() -> Self {
        Self {
            starting_life: 20,
            starting_hand_size: 7,
            max_hand_size: 7,
            land_drops_per_turn: 1,
            turn_limit: None,
        }
    }
}

/// Where the London mulligan has got to (CR 103.5).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MulliganState {
    /// Which part of the procedure is happening.
    pub stage: MulliganStage,
    /// How far through the turn order the procedure has got.
    pub seat: u8,
}

impl MulliganState {
    /// The same stage, one seat further through the turn order.
    #[must_use]
    pub const fn next_seat(self) -> Self {
        Self { seat: self.seat + 1, ..self }
    }
}

/// The three parts of the mulligan procedure.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MulliganStage {
    /// Nobody has a hand yet; deal the opening hands.
    Opening,
    /// Players are deciding whether to keep, in turn order.
    Deciding,
    /// Players who mulliganed are putting cards on the bottom, in turn order.
    Bottoming,
}

/// A whole game of Magic at one instant.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameState {
    /// Bumped by every event; the memo key for anything derived from the state.
    pub version: u64,
    /// The random number generator, seed and all, so a replay reproduces it.
    pub rng: RngState,
    /// The dials this game was set up with.
    pub rules: GameRules,
    /// Who took the first turn.
    pub starting_player: PlayerId,
    /// The players, in seat order.
    pub players: Vec<PlayerState>,
    /// Every object in the game, indexed by [`ObjectId`].
    pub objects: Vec<GameObject>,
    /// The shared zones.
    pub zones: Zones,
    /// Where in the turn we are.
    pub turn: Turn,
    /// Combat, while there is one.
    pub combat: Option<Combat>,
    /// Floating continuous effects (CR 611).
    pub effects: Vec<FloatingEffect>,
    /// Triggers waiting for their moment.
    pub delayed_triggers: Vec<DelayedTrigger>,
    /// Triggers that have gone off and are waiting for the stack.
    pub trigger_queue: Vec<QueuedTrigger>,
    /// Everything that has happened this turn, for the conditions that ask
    /// ("if a creature died this turn").
    ///
    /// A question about history rather than about the board, so there is nowhere
    /// else it could be answered from; emptied as each turn begins, because no
    /// v1 condition looks further back than that.
    #[serde(default)]
    pub turn_events: Vec<crate::events::GameEvent>,
    /// Parked continuations, innermost last (see [`crate::frames`]).
    pub frames: Vec<Frame>,
    /// A spell or ability that has been announced but not finished (CR 601).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub casting: Option<crate::cast::Casting>,
    /// The object currently resolving, until its effects have all run.
    ///
    /// CR 608.2m puts a spell into its owner's graveyard as the *last* part of
    /// resolving, which is after the frame its effects run in has emptied — so
    /// the engine has to remember what it was resolving until then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolving: Option<ObjectId>,
    /// The question the game is waiting on, if any.
    pub pending: Option<Pending>,
    /// The mulligan procedure, until it finishes.
    pub mulligan: Option<MulliganState>,
    /// How the game ended, once it has.
    pub result: Option<GameResult>,
    /// The next timestamp to hand out (CR 613.7).
    pub next_timestamp: u64,
}

impl GameState {
    /// One player.
    ///
    /// # Panics
    ///
    /// If the id is not a seat in this game. Ids only ever come out of the state
    /// itself, so that is a bug in the engine and not something a caller can
    /// provoke.
    #[must_use]
    pub fn player(&self, id: PlayerId) -> &PlayerState {
        &self.players[id.index()]
    }

    /// One player, mutably.
    ///
    /// # Panics
    ///
    /// If the id is not a seat in this game; see [`GameState::player`].
    pub fn player_mut(&mut self, id: PlayerId) -> &mut PlayerState {
        &mut self.players[id.index()]
    }

    /// One object.
    ///
    /// # Panics
    ///
    /// If the id was not handed out by this game.
    #[must_use]
    pub fn object(&self, id: ObjectId) -> &GameObject {
        &self.objects[id.index()]
    }

    /// One object, mutably.
    ///
    /// # Panics
    ///
    /// If the id was not handed out by this game.
    pub fn object_mut(&mut self, id: ObjectId) -> &mut GameObject {
        &mut self.objects[id.index()]
    }

    /// The object a reference points at, or `None` if it has changed zones since
    /// the reference was taken (CR 400.7).
    #[must_use]
    pub fn resolve(&self, reference: ObjectRef) -> Option<&GameObject> {
        self.objects.get(reference.id.index()).filter(|it| it.zcc == reference.zcc)
    }

    /// The card definition behind an object.
    ///
    /// # Errors
    ///
    /// [`crate::EngineError::UnknownCard`] if the index handed in does not
    /// contain the card, which means the caller loaded the wrong deck.
    pub fn card_of<'a>(
        &self,
        cards: &'a CardIndex,
        id: ObjectId,
    ) -> Result<&'a CardDef, crate::EngineError> {
        let key = &self.object(id).card;
        cards.get(key).ok_or_else(|| crate::EngineError::UnknownCard { key: key.clone() })
    }

    /// The seats in turn order, starting with whoever is active (APNAP order).
    #[must_use]
    pub fn turn_order(&self) -> Vec<PlayerId> {
        self.seats_from(self.turn.active)
    }

    /// The seats in turn order, starting from a given one.
    ///
    /// Turn order answers "who acts next" everywhere in Magic — APNAP for
    /// triggers, seat order for the mulligan — so the rotation is written once
    /// here and the caller says where it starts.
    #[must_use]
    pub fn seats_from(&self, first: PlayerId) -> Vec<PlayerId> {
        let count = self.players.len();
        (0..count).map(|offset| self.players[(first.index() + offset) % count].id).collect()
    }

    /// The nth seat after `first` in turn order, or `None` past the last one.
    #[must_use]
    pub fn seat_after(&self, first: PlayerId, offset: usize) -> Option<PlayerId> {
        let count = self.players.len();
        (offset < count).then(|| self.players[(first.index() + offset) % count].id)
    }

    /// The player after this one in seat order.
    #[must_use]
    pub fn next_player(&self, after: PlayerId) -> PlayerId {
        self.players[(after.index() + 1) % self.players.len()].id
    }

    /// The other player. Two-player Magic is the only format this engine plays.
    #[must_use]
    pub fn opponent_of(&self, player: PlayerId) -> PlayerId {
        self.next_player(player)
    }

    /// Whether the game is over.
    #[must_use]
    pub const fn is_over(&self) -> bool {
        self.result.is_some()
    }

    /// Park a question for a player, with no frame waiting on the answer.
    ///
    /// `resume_key` is `None`: nothing is mid-resolution, so the answer goes to
    /// [`crate::advance`]'s `apply` rather than into a frame's environment. The
    /// turn structure, casting and combat all ask this way, and parking a
    /// question is a thing a game *is* rather than something the turn loop does
    /// — which is why it lives here and none of the three owns it.
    pub fn ask(&mut self, request: DecisionRequest) {
        self.pending = Some(Pending { request, resume_key: None });
    }

    /// Hand out the next timestamp (CR 613.7).
    pub const fn take_timestamp(&mut self) -> u64 {
        let stamp = self.next_timestamp;
        self.next_timestamp += 1;
        stamp
    }

    /// The zone list an object of this owner and zone is in.
    #[must_use]
    pub fn zone_list(&self, owner: PlayerId, zone: Zone) -> &[ObjectId] {
        match zone {
            Zone::Library => &self.player(owner).library,
            Zone::Hand => &self.player(owner).hand,
            Zone::Graveyard => &self.player(owner).graveyard,
            Zone::Battlefield => &self.zones.battlefield,
            Zone::Stack => &self.zones.stack,
            Zone::Exile => &self.zones.exile,
        }
    }

    /// Whether an object is still in the zone it says it is in.
    ///
    /// `false` for something that has stopped existing (see
    /// [`crate::events::cease_to_exist`]), which is the only way the two can
    /// disagree.
    #[must_use]
    pub fn is_somewhere(&self, id: ObjectId) -> bool {
        let object = self.object(id);
        self.zone_list(object.owner, object.zone).contains(&id)
    }

    /// Put a brand-new object into the game.
    ///
    /// A token, an activated ability on the stack, or a card a scenario puts
    /// straight into a zone without anybody having played it. Ids are handed out
    /// in order and never reused, so the new id is simply the length of
    /// `objects` — see the module docs.
    pub fn add_object(
        &mut self,
        card: CardKey,
        controller: PlayerId,
        zone: Zone,
        token: bool,
    ) -> ObjectId {
        let id = ObjectId(u32::try_from(self.objects.len()).unwrap_or(u32::MAX));
        let timestamp = self.take_timestamp();
        self.objects.push(GameObject {
            id,
            zcc: 0,
            card,
            owner: controller,
            controller,
            zone,
            tapped: false,
            damage: 0,
            deathtouch_damaged: false,
            counters: Vec::new(),
            attached_to: None,
            attachments: Vec::new(),
            entered_turn: (zone == Zone::Battlefield).then_some(self.turn.number),
            graveyard_turn: None,
            timestamp,
            memory: BTreeMap::new(),
            token,
            ability: None,
            program: None,
            targets: Vec::new(),
            last_known: None,
        });
        self.zone_list_mut(controller, zone).push(id);
        id
    }

    /// Take an object out of every zone, for good.
    ///
    /// Returns where it was and the reference that has just stopped resolving;
    /// [`crate::events::cease_to_exist`] is the only caller, and its doc
    /// comment says why this is not a zone change.
    pub(crate) fn remove_object(&mut self, id: ObjectId) -> (Zone, ObjectRef) {
        let object = self.object(id);
        let (owner, from) = (object.owner, object.zone);
        self.zone_list_mut(owner, from).retain(|it| *it != id);
        let object = self.object_mut(id);
        object.zcc += 1;
        object.attached_to = None;
        object.attachments.clear();
        (from, object.reference())
    }

    /// The zone list an object of this owner and zone belongs to.
    ///
    /// Zones are stored as ordered lists of ids — the player-owned three on
    /// [`PlayerState`], the shared three on [`Zones`] — because order matters in
    /// every one of them and a `Vec` is the honest way to say so.
    fn zone_list_mut(&mut self, owner: PlayerId, zone: Zone) -> &mut Vec<ObjectId> {
        match zone {
            Zone::Library => &mut self.player_mut(owner).library,
            Zone::Hand => &mut self.player_mut(owner).hand,
            Zone::Graveyard => &mut self.player_mut(owner).graveyard,
            Zone::Battlefield => &mut self.zones.battlefield,
            Zone::Stack => &mut self.zones.stack,
            Zone::Exile => &mut self.zones.exile,
        }
    }

    /// Move an object from wherever it is to the end of another zone.
    ///
    /// Bumps its zone-change counter, which is what makes it a new object
    /// (CR 400.7) and quietly invalidates every [`ObjectRef`] anyone was holding.
    /// Returns the zone it came from, so the caller has it for the event.
    ///
    /// Private to the crate on purpose: [`crate::events::move_zone`] is the way
    /// anything moves a card, because a move nobody announced is a move the
    /// renderer, the replay and M2's triggers never see.
    pub(crate) fn move_object(&mut self, id: ObjectId, to: Zone) -> Zone {
        let object = self.object(id);
        let (owner, from) = (object.owner, object.zone);
        let list = self.zone_list_mut(owner, from);
        list.retain(|it| *it != id);
        self.zone_list_mut(owner, to).push(id);
        let turn = self.turn.number;
        let stamp = self.take_timestamp();
        let object = self.object_mut(id);
        object.zone = to;
        object.zcc += 1;
        object.timestamp = stamp;
        object.tapped = false;
        object.damage = 0;
        object.deathtouch_damaged = false;
        object.counters.clear();
        // A permanent spell that resolves remembers whether it was kicked: "if
        // it was kicked" on an enters trigger reads the permanent, which is the
        // spell's continuation (CR 702.33d). Nothing else survives the move.
        let kicked = (from == Zone::Stack && to == Zone::Battlefield)
            .then(|| object.memory.remove(crate::frames::KICKED_KEY))
            .flatten();
        object.memory = BTreeMap::new();
        object.last_known = None;
        if let Some(kicked) = kicked {
            object.memory.insert(crate::frames::KICKED_KEY.to_owned(), kicked);
        }
        object.entered_turn = (to == Zone::Battlefield).then_some(turn);
        object.graveyard_turn = (to == Zone::Graveyard).then_some(turn);
        from
    }
}
