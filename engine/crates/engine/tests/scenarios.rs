//! The scenario runner, driven the way `mtg-engine test-cards` drives it.
//!
//! Two jobs. The first is the format itself: a scenario file is read, its board
//! is built, its steps are played and its claims are checked, over cards that
//! already work — Pacifism stopping an attack, a Lightning Strike killing a
//! bear. Those pass today and would keep passing if the DSL never grew again,
//! which is what makes them a test of the *runner* rather than of a card.
//!
//! The second is the worked examples of `docs/engine-design.md`, which live in
//! `carddsl/examples/tests/`. All of them pass now that the interpreter runs the
//! whole v1 vocabulary; the list of the ones that did not is kept below and is
//! empty, because "the gap is a line in a file" is worth more as a habit than as
//! a one-off — the next milestone's gap goes in the same place.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use carddsl::{CardDef, Scenario};
use engine::state::CardIndex;
use engine::testing::{ScenarioResult, run_scenario};

/// The scenarios whose assertions the engine cannot meet yet, and why.
///
/// They are *run*, not skipped: the setup, the steps and the failure report all
/// have to work. Only the assertion at the end is expected to be wrong, and this
/// list is what says so out loud rather than leaving somebody to remember it.
///
/// Empty since MTG-21, which is the point — a worked example that stops passing
/// is a regression, and one that is *expected* to fail has to be written down
/// here before the suite will tolerate it.
const WAITING: &[(&str, &str)] = &[];

/// Every card a worked example needs: the examples, the token catalogue and the
/// engine's own fixtures, which is where the lands and the removal come from.
fn cards() -> CardIndex {
    let mut index = CardIndex::new();
    for dir in [examples_dir(), tokens_dir(), fixtures_dir()] {
        for path in json_files_in(&dir) {
            let source = fs::read_to_string(&path).expect("the card is readable");
            let card: CardDef = serde_json::from_str(&source)
                .unwrap_or_else(|error| panic!("{}: {error}", path.display()));
            index.insert(card.key.clone(), card);
        }
    }
    index
}

fn examples_dir() -> PathBuf {
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../carddsl/examples"))
}

fn tokens_dir() -> PathBuf {
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../data/tokens"))
}

fn fixtures_dir() -> PathBuf {
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures"))
}

/// The `*.json` files in a directory, in a stable order.
fn json_files_in(dir: &Path) -> Vec<PathBuf> {
    let mut paths: Vec<PathBuf> = fs::read_dir(dir)
        .unwrap_or_else(|error| panic!("{}: {error}", dir.display()))
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|it| it == "json"))
        .collect();
    paths.sort();
    paths
}

/// Every committed worked-example scenario, by file name.
fn worked_examples() -> BTreeMap<String, Scenario> {
    let dir = examples_dir().join("tests");
    let mut scenarios = BTreeMap::new();
    for path in json_files_in(&dir) {
        let source = fs::read_to_string(&path).expect("the scenario is readable");
        let scenario: Scenario = serde_json::from_str(&source)
            .unwrap_or_else(|error| panic!("{}: {error}", path.display()));
        let name = path.file_name().expect("a file name").to_string_lossy().into_owned();
        scenarios.insert(name, scenario);
    }
    assert!(!scenarios.is_empty(), "no scenarios in {}", dir.display());
    scenarios
}

/// Read a scenario written inline in a test.
fn scenario(json: &str) -> Scenario {
    serde_json::from_str(json).expect("the scenario parses")
}

/// Run one and insist it passed, printing every failure if it did not.
fn passes(result: &ScenarioResult) {
    assert!(result.passed, "{}: {:?}", result.name, result.failures);
}

// --- the runner, over cards the engine already plays -------------------------

#[test]
fn pacifism_takes_a_creature_out_of_combat() {
    let scenario = scenario(
        r#"{
          "name": "a pacified bear cannot attack",
          "setup": {
            "players": [
              {
                "battlefield": [
                  { "card": "fixture:grizzly-bears", "label": "bear" },
                  { "card": "fixture:hill-giant", "label": "giant" },
                  { "card": "fixture:pacifism", "label": "aura", "attachedTo": "bear" }
                ]
              },
              {}
            ]
          },
          "steps": [{ "kind": "passUntil", "phase": "declareAttackers" }],
          "expect": [
            { "kind": "canAttack", "card": "bear", "can": false },
            { "kind": "canAttack", "card": "giant", "can": true }
          ]
        }"#,
    );
    passes(&run_scenario(&cards(), &scenario));
}

#[test]
fn a_bolt_kills_the_bear_it_is_cast_at() {
    let scenario = scenario(
        r#"{
          "name": "Lightning Strike kills a 2/2",
          "setup": {
            "players": [
              {
                "hand": [{ "card": "fixture:lightning-strike", "label": "strike" }],
                "battlefield": [{ "card": "fixture:mountain" }, { "card": "fixture:mountain" }]
              },
              { "battlefield": [{ "card": "fixture:grizzly-bears", "label": "bear" }] }
            ]
          },
          "steps": [
            { "kind": "cast", "card": "strike", "targets": ["bear"] },
            { "kind": "resolveStack" }
          ],
          "expect": [
            { "kind": "zone", "card": "bear", "zone": "graveyard" },
            { "kind": "stackEmpty" }
          ]
        }"#,
    );
    passes(&run_scenario(&cards(), &scenario));
}

#[test]
fn an_attack_takes_the_life_it_should() {
    let scenario = scenario(
        r#"{
          "name": "a 2/2 attacking an empty board takes two",
          "setup": {
            "players": [
              { "battlefield": [{ "card": "fixture:grizzly-bears", "label": "bear" }] },
              {}
            ]
          },
          "steps": [
            { "kind": "attack", "attackers": [{ "attacker": "bear", "defender": 1 }] },
            { "kind": "passUntil", "phase": "postcombatMain" }
          ],
          "expect": [
            { "kind": "life", "player": 1, "value": 18 },
            { "kind": "tapped", "card": "bear", "tapped": true }
          ]
        }"#,
    );
    passes(&run_scenario(&cards(), &scenario));
}

#[test]
fn a_library_the_scenario_names_is_drawn_from_the_top() {
    // Seat zero skips its draw step on turn one (CR 103.7a), so the card that
    // proves the order is seat one's, drawn on turn two.
    let scenario = scenario(
        r#"{
          "name": "the top of the library is the first card listed",
          "setup": {
            "players": [
              {},
              {
                "library": [
                  { "card": "fixture:grizzly-bears", "label": "top" },
                  { "card": "fixture:hill-giant", "label": "under" }
                ]
              }
            ]
          },
          "steps": [{ "kind": "endTurn" }],
          "expect": [
            { "kind": "zone", "card": "top", "zone": "hand" },
            { "kind": "zone", "card": "under", "zone": "library" }
          ]
        }"#,
    );
    passes(&run_scenario(&cards(), &scenario));
}

#[test]
fn an_anthem_is_read_through_the_layers() {
    let scenario = scenario(
        r#"{
          "name": "an anthem pumps the team",
          "setup": {
            "players": [
              {
                "battlefield": [
                  { "card": "fixture:grizzly-bears", "label": "bear" },
                  { "card": "fixture:anthem-of-champions" }
                ]
              },
              {}
            ]
          },
          "expect": [{ "kind": "pt", "card": "bear", "power": 3, "toughness": 3 }]
        }"#,
    );
    passes(&run_scenario(&cards(), &scenario));
}

// --- what a scenario does when it is wrong -----------------------------------

#[test]
fn a_question_the_scenario_never_answered_is_a_failure_that_names_it() {
    // Casting a spell that targets and saying nothing about what it targets.
    let scenario = scenario(
        r#"{
          "name": "a bolt with nowhere to point",
          "setup": {
            "players": [
              {
                "hand": [{ "card": "fixture:lightning-strike", "label": "strike" }],
                "battlefield": [{ "card": "fixture:mountain" }, { "card": "fixture:mountain" }]
              },
              { "battlefield": [{ "card": "fixture:grizzly-bears" }] }
            ]
          },
          "steps": [
            { "kind": "cast", "card": "strike" },
            { "kind": "resolveStack" }
          ]
        }"#,
    );
    let result = run_scenario(&cards(), &scenario);
    assert!(!result.passed, "a scenario that answers nothing must not pass");
    let [failure] = &result.failures[..] else { panic!("{:?}", result.failures) };
    assert_eq!(failure.at, "steps[0] (cast)");
    assert!(failure.message.contains("target 0"), "{failure}");
    assert!(failure.message.contains("names 0 target"), "{failure}");
}

#[test]
fn an_unscripted_choice_says_which_question_it_was() {
    // `resolveStack` passes priority, and passing is fine — until the game asks
    // something that is a real choice. Targeting is the one every card has.
    let scenario = scenario(
        r#"{
          "name": "priority passed into a question",
          "setup": {
            "players": [
              {
                "hand": [{ "card": "fixture:lightning-strike", "label": "strike" }],
                "battlefield": [{ "card": "fixture:mountain" }, { "card": "fixture:mountain" }]
              },
              {}
            ]
          },
          "steps": [
            { "kind": "decide", "decision": "priority", "option": "cast:0" }
          ]
        }"#,
    );
    let result = run_scenario(&cards(), &scenario);
    assert!(!result.passed);
    assert!(result.failures[0].message.contains("not on offer"), "{:?}", result.failures);
}

#[test]
fn a_card_nobody_loaded_is_refused_at_setup() {
    let scenario = scenario(
        r#"{
          "name": "a board of cards that do not exist",
          "setup": { "players": [{ "battlefield": [{ "card": "fixture:nonesuch" }] }, {}] }
        }"#,
    );
    let result = run_scenario(&cards(), &scenario);
    assert!(!result.passed);
    assert_eq!(result.failures[0].at, "setup");
    assert!(result.failures[0].message.contains("fixture:nonesuch"), "{:?}", result.failures);
}

#[test]
fn an_expectation_that_does_not_hold_says_both_numbers() {
    let scenario = scenario(
        r#"{
          "name": "a life total that is simply wrong",
          "setup": { "players": [{}, {}] },
          "expect": [{ "kind": "life", "player": 0, "value": 17 }]
        }"#,
    );
    let result = run_scenario(&cards(), &scenario);
    assert!(!result.passed);
    assert_eq!(result.failures[0].at, "expect[0] (life)");
    assert!(result.failures[0].message.contains("expected life 17, got 20"), "{result:?}");
}

// --- the worked examples of the design doc -----------------------------------

#[test]
fn every_worked_example_scenario_is_a_scenario_the_runner_can_read() {
    let cards = cards();
    for (name, scenario) in worked_examples() {
        let result = run_scenario(&cards, &scenario);
        // Whatever the assertions come to, the file has to have been read, its
        // board built and its steps played — a failure in `setup` is the format
        // itself being wrong, and that is never expected.
        for failure in &result.failures {
            assert_ne!(failure.at, "setup", "{name}: {failure}");
        }
    }
}

#[test]
fn every_worked_example_passes() {
    let cards = cards();
    for (name, scenario) in worked_examples() {
        if let Some((_, why)) = WAITING.iter().find(|(file, _)| *file == name) {
            let result = run_scenario(&cards, &scenario);
            assert!(!result.passed, "{name} passes now: drop it from WAITING ({why})");
            continue;
        }
        passes(&run_scenario(&cards, &scenario));
    }
}

#[test]
fn a_worked_example_scenario_is_written_the_way_rust_writes_one() {
    let dir = examples_dir().join("tests");
    for path in json_files_in(&dir) {
        let source = fs::read_to_string(&path).expect("the scenario is readable");
        let scenario: Scenario = serde_json::from_str(&source).expect("it parses");
        let written = serde_json::to_string_pretty(&scenario).expect("it serialises") + "\n";
        assert_eq!(written, source, "{} is not in canonical form", path.display());
    }
}
