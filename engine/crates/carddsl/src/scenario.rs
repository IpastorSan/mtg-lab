//! The scenario DSL: a board, some moves, and what should be true afterwards.
//!
//! A scenario is the test format of this repository — for the rules corpus, for
//! the per-card tests the compiler writes in `data/cards/tests/`, and for
//! anything a bug report wants to pin down. It is plain data so that a test can
//! be written by a model, shipped in a JSON file, run over the bridge
//! (`run_scenario`) or from the shell (`mtg-engine test-cards`), and read in a
//! diff by a human. `engine::testing::scenario` is what runs one.
//!
//! ```json
//! {
//!   "name": "Pacifism stops an attack",
//!   "setup": {
//!     "players": [
//!       { "battlefield": [{ "card": "fixture:grizzly-bears", "label": "bear" }] },
//!       {}
//!     ]
//!   },
//!   "steps": [{ "kind": "attack", "attackers": [{ "attacker": "bear", "defender": 1 }] }],
//!   "expect": [{ "kind": "life", "player": 1, "value": 18 }]
//! }
//! ```
//!
//! # Why it lives in `carddsl`
//!
//! Because both halves of the repository need it: the engine runs scenarios and
//! the TypeScript compiler writes them, and the schema they agree on is
//! generated from these types the same way the card schema is. The cost is that
//! this crate cannot name the engine's own types — so [`Phase`] below is a
//! second spelling of the engine's `Step`, and the runner maps between them with
//! an exhaustive `match` that stops compiling if either list moves.
//!
//! # How a scenario names things
//!
//! Objects are named by **label**: a setup entry may carry one, and every step
//! and expectation refers to it. An entry with no label can still be referred to
//! by its card key, which is what makes the short scenarios short. Players are
//! named by **seat**, the index into `setup.players`, so seat 0 is the player the
//! scenario is written from.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::amount::CounterKind;
use crate::keyword::Keyword;
use crate::selector::Zone;

/// One test: a board, the moves played on it, and what should then be true.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Scenario {
    /// What this scenario is checking, in a line — it is what a failure is
    /// reported under.
    pub name: String,
    /// The card under test, when there is one: the key a per-card test is about.
    /// Absent for a rules test, which is about the engine rather than a card.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card: Option<String>,
    /// The board to start from.
    pub setup: Setup,
    /// What to do, in order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub steps: Vec<Step>,
    /// What should be true once the steps have run.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub expect: Vec<Expectation>,
}

/// The board a scenario starts from.
///
/// The runner builds this state directly rather than playing towards it: a test
/// about lifelink should not have to cast six creatures first.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Setup {
    /// Which turn it is; the first turn when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn: Option<u32>,
    /// Whose turn it is, as a seat; seat 0 when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active: Option<Seat>,
    /// Which step the game starts in; the precombat main phase when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phase: Option<Phase>,
    /// One entry per seat, in seat order. Two of them, in this two-player game.
    pub players: Vec<PlayerSetup>,
}

/// One player's half of the board.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PlayerSetup {
    /// Their life total; the game's starting life when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub life: Option<i32>,
    /// What is in their hand, by card key.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hand: Vec<CardPlacement>,
    /// What they control, settled in as if it had been there since before the
    /// game: untapped and not summoning sick, unless the entry says otherwise.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub battlefield: Vec<CardPlacement>,
    /// What is in their graveyard, bottom first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub graveyard: Vec<CardPlacement>,
    /// What is in their library, top first. A scenario that does not care can
    /// leave it out: the runner gives every player a library deep enough that
    /// nobody decks out mid-test.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub library: Vec<CardPlacement>,
}

/// One card put somewhere before the game starts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CardPlacement {
    /// The card key, e.g. `"fixture:grizzly-bears"` or a Scryfall `oracle_id`.
    pub card: String,
    /// A name the steps and expectations refer to it by. Without one it is
    /// referred to by its card key, which only works while there is one of it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// Whether it starts tapped.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub tapped: bool,
    /// Whether it arrived this turn, and is therefore summoning sick (CR 302.6).
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub summoning_sick: bool,
    /// Whether it is a token rather than a card.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub token: bool,
    /// Counters it starts with.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub counters: Vec<CounterPlacement>,
    /// The label of the permanent it is attached to, for an Aura or an
    /// Equipment. The permanent must be placed before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attached_to: Option<String>,
}

/// Counters a placed card starts with.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CounterPlacement {
    /// Which kind.
    pub counter: CounterKind,
    /// How many; negative is meaningless and is refused by the runner.
    pub count: i32,
}

/// A seat at the table: the index into [`Setup::players`].
///
/// A newtype so that a seat cannot be passed where a count was meant. It
/// serialises as the bare number, so a scenario file says `"player": 1`.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, JsonSchema,
)]
#[serde(transparent)]
pub struct Seat(pub u8);

/// The steps of a turn a scenario can name.
///
/// The same names and the same order as the engine's own `Step`, spelled again
/// here because `carddsl` is below `engine` and cannot name its types. The
/// runner's `match` is what holds the two together.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    /// Untap step.
    Untap,
    /// Upkeep step.
    Upkeep,
    /// Draw step.
    Draw,
    /// The first main phase.
    PrecombatMain,
    /// Beginning of combat step.
    BeginningOfCombat,
    /// Declare attackers step.
    DeclareAttackers,
    /// Declare blockers step.
    DeclareBlockers,
    /// First-strike combat damage step.
    FirstStrikeDamage,
    /// Combat damage step.
    CombatDamage,
    /// End of combat step.
    EndOfCombat,
    /// The second main phase.
    PostcombatMain,
    /// End step.
    EndStep,
    /// Cleanup step.
    Cleanup,
}

/// One move a scenario makes.
///
/// A step is an *instruction to the pilot*, not a decision on the wire: `cast`
/// takes a card and its targets, and the runner turns that into the four or five
/// decisions the engine actually asks for. Anything the engine asks that no step
/// accounts for is answered by the runner if the answer is forced, and is a
/// failure otherwise — see `engine::testing`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Step {
    /// Cast a spell from hand, letting the auto-tapper pay for it.
    Cast(CastStep),
    /// Activate an ability of a permanent.
    Activate(ActivateStep),
    /// Play a land from hand.
    PlayLand(PlayLandStep),
    /// Pass priority once.
    Pass,
    /// Pass priority until the game reaches a step.
    PassUntil(PassUntilStep),
    /// Declare attackers.
    Attack(AttackStep),
    /// Declare blockers.
    Block(BlockStep),
    /// Answer whatever the game is asking, by hand.
    Decide(DecideStep),
    /// Pass until the stack is empty, which is how a spell gets to resolve.
    ResolveStack,
    /// Play on until the next turn's precombat main phase.
    EndTurn,
}

impl Step {
    /// The wire name of this step, as `kind` spells it.
    #[must_use]
    pub const fn kind(&self) -> &'static str {
        match self {
            Self::Cast(_) => "cast",
            Self::Activate(_) => "activate",
            Self::PlayLand(_) => "playLand",
            Self::Pass => "pass",
            Self::PassUntil(_) => "passUntil",
            Self::Attack(_) => "attack",
            Self::Block(_) => "block",
            Self::Decide(_) => "decide",
            Self::ResolveStack => "resolveStack",
            Self::EndTurn => "endTurn",
        }
    }
}

/// Cast a spell from hand.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CastStep {
    /// The card, by label or key.
    pub card: String,
    /// For a modal spell, the modes to choose, counting its modes from 0.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub modes: Vec<u32>,
    /// What it targets, in the order the spell asks: a label for an object, or
    /// `"player:0"` for a seat. For a modal spell, the chosen modes' targets
    /// one after the other, in the modes' printed order. An "up to" slot takes
    /// the one label given for it; one with no label left is a `decide` step's.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub targets: Vec<String>,
    /// The value to choose for `{X}`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<u32>,
    /// Whether to pay an optional additional cost, such as a kicker.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub kicked: bool,
}

/// Activate an ability of a permanent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ActivateStep {
    /// The permanent, by label or key.
    pub card: String,
    /// Which of its abilities, counting the card's abilities from 0.
    pub ability: u32,
    /// For a modal ability, the modes to choose, as [`CastStep::modes`] says.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub modes: Vec<u32>,
    /// What it targets, as [`CastStep::targets`] spells them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub targets: Vec<String>,
}

/// Play a land from hand.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PlayLandStep {
    /// The land, by label or key.
    pub card: String,
}

/// Pass priority until the game reaches a step.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PassUntilStep {
    /// The step to stop at.
    pub phase: Phase,
}

/// Declare attackers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AttackStep {
    /// Who attacks whom; an empty list attacks with nothing, which is a legal
    /// and sometimes interesting answer.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attackers: Vec<AttackDeclaration>,
}

/// One creature attacking one player.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AttackDeclaration {
    /// The creature, by label or key.
    pub attacker: String,
    /// The seat it attacks.
    pub defender: Seat,
}

/// Declare blockers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct BlockStep {
    /// Who blocks what; an empty list blocks with nothing.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub blocks: Vec<BlockDeclaration>,
}

/// One creature blocking one attacker.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct BlockDeclaration {
    /// The blocking creature, by label or key.
    pub blocker: String,
    /// The attacker it blocks, by label or key.
    pub attacker: String,
}

/// Answer whatever the game is asking, by hand.
///
/// The escape hatch: every other step is a named move, and this one is for the
/// questions that have no named move — dividing combat damage, ordering
/// triggers, a `may` the scenario wants to decline. The `kind` is the decision
/// kind the engine asked for, so a scenario that answers the wrong question is
/// told which one it was.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DecideStep {
    /// The kind of decision being answered, e.g. `"chooseCards"`.
    pub decision: String,
    /// The ids or labels chosen, for the decisions that are a list of choices. For
    /// `arrangeCards` they are the cards sent away (to the bottom, or the graveyard for
    /// surveil); the rest stay on top in order, so no ids keeps the order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ids: Vec<String>,
    /// The single option chosen, for the decisions that are one of a list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub option: Option<String>,
    /// The answer to a yes/no question.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub yes: Option<bool>,
    /// The value, for `chooseX`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<u32>,
    /// How much damage goes where, for `assignCombatDamage`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub assign: Vec<DamageShare>,
}

/// One share of a divided damage assignment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DamageShare {
    /// What is assigned damage, by label, or `"player:<seat>"` for trample.
    pub object: String,
    /// How much.
    pub amount: u32,
}

/// Something that should be true once the steps have run.
///
/// Expectations are checked against the **final** state, all of them, so one
/// scenario reports every way it went wrong rather than only the first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Expectation {
    /// A card is in a zone — or nowhere at all, for a token that has stopped
    /// existing.
    Zone(ZoneExpectation),
    /// A player's life total.
    Life(LifeExpectation),
    /// A creature's power and toughness, after layers.
    Pt(PtExpectation),
    /// How many counters of one kind sit on a permanent.
    Counters(CountersExpectation),
    /// Whether a permanent is tapped.
    Tapped(TappedExpectation),
    /// Whether a permanent has a keyword, after layers.
    HasKeyword(KeywordExpectation),
    /// How many tokens a player controls.
    Tokens(TokensExpectation),
    /// How many cards a player is holding.
    HandSize(HandSizeExpectation),
    /// The stack is empty.
    StackEmpty,
    /// Who won, or that the game is a draw.
    Winner(WinnerExpectation),
    /// Whether a creature is being offered as an attacker.
    CanAttack(CanAttackExpectation),
    /// Whether a creature is being offered as a blocker.
    CanBlock(CanBlockExpectation),
    /// What the pending targeting question is offering.
    LegalTargets(LegalTargetsExpectation),
}

impl Expectation {
    /// The wire name of this expectation, as `kind` spells it.
    #[must_use]
    pub const fn kind(&self) -> &'static str {
        match self {
            Self::Zone(_) => "zone",
            Self::Life(_) => "life",
            Self::Pt(_) => "pt",
            Self::Counters(_) => "counters",
            Self::Tapped(_) => "tapped",
            Self::HasKeyword(_) => "hasKeyword",
            Self::Tokens(_) => "tokens",
            Self::HandSize(_) => "handSize",
            Self::StackEmpty => "stackEmpty",
            Self::Winner(_) => "winner",
            Self::CanAttack(_) => "canAttack",
            Self::CanBlock(_) => "canBlock",
            Self::LegalTargets(_) => "legalTargets",
        }
    }
}

/// A card is in a zone.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ZoneExpectation {
    /// The card, by label or key.
    pub card: String,
    /// Where it should be; absent means it should have stopped existing, which
    /// is where a token off the battlefield goes (CR 111.7).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone: Option<Zone>,
}

/// A player's life total.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct LifeExpectation {
    /// Whose.
    pub player: Seat,
    /// What it should be.
    pub value: i32,
}

/// A creature's power and toughness.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PtExpectation {
    /// The creature, by label or key.
    pub card: String,
    /// Its power.
    pub power: i32,
    /// Its toughness.
    pub toughness: i32,
}

/// How many counters of one kind sit on a permanent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CountersExpectation {
    /// The permanent, by label or key.
    pub card: String,
    /// Which kind.
    pub counter: CounterKind,
    /// How many.
    pub count: i32,
}

/// Whether a permanent is tapped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TappedExpectation {
    /// The permanent, by label or key.
    pub card: String,
    /// Whether it should be tapped.
    pub tapped: bool,
}

/// Whether a permanent has a keyword.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct KeywordExpectation {
    /// The permanent, by label or key.
    pub card: String,
    /// The keyword.
    pub keyword: Keyword,
    /// Whether it should have it; `true` when absent.
    #[serde(default = "yes")]
    pub has: bool,
}

/// How many tokens a player controls.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TokensExpectation {
    /// Whose.
    pub player: Seat,
    /// Only tokens of this definition, by key; every token when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    /// How many.
    pub count: u32,
}

/// How many cards a player is holding.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct HandSizeExpectation {
    /// Whose.
    pub player: Seat,
    /// How many.
    pub count: u32,
}

/// Who won.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct WinnerExpectation {
    /// The seat that should have won; absent expects a draw.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub player: Option<Seat>,
}

/// Whether a creature is being offered as an attacker.
///
/// Checked against the pending declare-attackers question, so a scenario that
/// asks it has to have got the game as far as that step — `passUntil` does it.
/// That is deliberate: "can this attack?" is only a meaningful question at the
/// moment the engine offers the answer, and asking the engine is the only way to
/// check the rule the engine actually applies.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CanAttackExpectation {
    /// The creature, by label or key.
    pub card: String,
    /// Whether it should be on offer.
    pub can: bool,
}

/// Whether a creature is being offered as a blocker of one attacker.
///
/// The mirror of [`CanAttackExpectation`], and read the same way: against the
/// pending declare-blockers question, because "can this block?" is only a real
/// question at the moment the engine offers the answer. A scenario that asks it
/// has to have got that far and has to leave the defender *something* that can
/// block — the engine does not ask a question whose only answer is "nothing".
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CanBlockExpectation {
    /// The would-be blocker, by label or key.
    pub card: String,
    /// The attacker it would block, by label or key.
    pub attacker: String,
    /// Whether it should be on offer.
    pub can: bool,
}

/// What the pending targeting question is offering.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct LegalTargetsExpectation {
    /// Every legal choice, by label or `"player:<seat>"`, in any order. The list
    /// is exhaustive: a target the engine offers and the scenario does not list
    /// is a failure, because an over-broad target list is the bug this catches.
    pub targets: Vec<String>,
}

/// The default of [`KeywordExpectation::has`].
const fn yes() -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::{Expectation, Scenario, Seat, Step};

    /// The scenario from this module's own documentation.
    const EXAMPLE: &str = r#"{
      "name": "Pacifism stops an attack",
      "setup": {
        "players": [
          { "battlefield": [{ "card": "fixture:grizzly-bears", "label": "bear" }] },
          {}
        ]
      },
      "steps": [{ "kind": "attack", "attackers": [{ "attacker": "bear", "defender": 1 }] }],
      "expect": [{ "kind": "life", "player": 1, "value": 18 }]
    }"#;

    #[test]
    fn the_documented_example_is_a_scenario() {
        let scenario: Scenario = serde_json::from_str(EXAMPLE).expect("the example parses");
        assert_eq!(scenario.setup.players.len(), 2);
        let [placed] = &scenario.setup.players[0].battlefield[..] else {
            panic!("one creature was placed");
        };
        assert_eq!(placed.label.as_deref(), Some("bear"));
        assert!(!placed.tapped, "a placed permanent is settled in unless it says otherwise");

        let [Step::Attack(attack)] = &scenario.steps[..] else { panic!("one step") };
        assert_eq!(attack.attackers[0].defender, Seat(1));
        let [Expectation::Life(life)] = &scenario.expect[..] else { panic!("one expectation") };
        assert_eq!((life.player, life.value), (Seat(1), 18));
    }

    #[test]
    fn a_step_the_dsl_does_not_have_is_refused() {
        let json = r#"{"kind":"concede"}"#;
        let error = serde_json::from_str::<Step>(json).expect_err("`concede` is not a step");
        assert!(error.to_string().contains("unknown variant"), "{error}");
    }

    #[test]
    fn a_scenario_round_trips_through_json() {
        let scenario: Scenario = serde_json::from_str(EXAMPLE).expect("the example parses");
        let json = serde_json::to_string(&scenario).expect("a scenario serialises");
        assert_eq!(serde_json::from_str::<Scenario>(&json).expect("and back"), scenario);
    }
}
