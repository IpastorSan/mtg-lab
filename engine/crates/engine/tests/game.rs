//! A whole game, driven the way a pilot drives one.
//!
//! These are integration tests on purpose: they go through the public API —
//! [`new_game`], [`advance`], [`view_for`] — and never reach inside the state to
//! set something up, because what they are checking is the contract the bridge
//! and the pilots see. The fixture cards are built here rather than read from
//! `data/`, so a failure is about the engine and never about a file.

use carddsl::card::{CardDef, CardType, Meta, Printed, Supertype, Support, SupportStatus};
use engine::advance::{DeckConfig, GameConfig, advance, new_game};
use engine::decision::{Choice, Decision, DecisionRequest};
use engine::state::{CardIndex, GameRules, GameState, PlayerId, Step, Zone};
use engine::{EngineError, view_for};

// --- fixtures ----------------------------------------------------------------

/// A basic land, the only card a game needs before anything can be cast.
fn basic_land(name: &str) -> CardDef {
    CardDef {
        key: name.to_lowercase(),
        name: name.to_owned(),
        printed: Printed {
            mana_cost: None,
            mana_value: 0,
            type_line: format!("Basic Land — {name}"),
            supertypes: vec![Supertype::Basic],
            types: vec![CardType::Land],
            subtypes: vec![name.to_owned()],
            colors: Vec::new(),
            power: None,
            toughness: None,
            loyalty: None,
            oracle_text: String::new(),
        },
        abilities: Vec::new(),
        support: Support { status: SupportStatus::Supported, reasons: Vec::new() },
        meta: Meta {
            compiler_version: "test".to_owned(),
            schema_version: carddsl::SCHEMA_VERSION,
            source_hash: String::new(),
            model: None,
        },
    }
}

/// The two basics these tests play with.
fn card_index() -> CardIndex {
    ["Forest", "Mountain"].into_iter().map(|name| (name.to_lowercase(), basic_land(name))).collect()
}

/// A deck of `count` copies of one card.
fn deck(name: &str, key: &str, count: usize) -> DeckConfig {
    DeckConfig { name: name.to_owned(), cards: vec![key.to_owned(); count] }
}

/// The rules these tests use: a turn limit, so a passing game ends.
fn rules(turn_limit: u32) -> GameRules {
    GameRules { turn_limit: Some(turn_limit), ..GameRules::default() }
}

/// A game of two sixty-basic decks, first turn to seat zero.
fn lands_only_game(seed: &str, turn_limit: u32) -> (CardIndex, GameState) {
    let cards = card_index();
    let state = new_game(
        &cards,
        GameConfig {
            seed: seed.to_owned(),
            decks: vec![deck("Forests", "forest", 60), deck("Mountains", "mountain", 60)],
            starting_player: Some(PlayerId(0)),
            rules: rules(turn_limit),
        },
    );
    (cards, state)
}

// --- pilots ------------------------------------------------------------------

/// Answer anything with the most boring legal answer.
fn pass_everything(request: &DecisionRequest) -> Decision {
    match request {
        DecisionRequest::Priority(_) => Decision::priority("pass"),
        DecisionRequest::Mulligan(_) => Decision::mulligan("keep"),
        DecisionRequest::BottomCards(request) => {
            let ids: Vec<String> = request
                .choices
                .iter()
                .take(request.count as usize)
                .map(|it| it.id.clone())
                .collect();
            Decision::bottom_cards(&ids)
        }
        // The cleanup discard: throw away whatever is at the front of the hand.
        DecisionRequest::ChooseCards(request) => {
            let ids: Vec<String> =
                request.choices.iter().take(request.min as usize).map(|it| it.id.clone()).collect();
            Decision::choose_cards(&ids)
        }
        other => panic!("this milestone should not ask for {}", other.kind()),
    }
}

/// Answer whatever is pending, and take the game one call further.
fn step(
    cards: &CardIndex,
    state: GameState,
    mut pilot: impl FnMut(&DecisionRequest) -> Decision,
) -> GameState {
    let input = state.pending.as_ref().map(|it| pilot(&it.request));
    advance(cards, state, input).expect("the pilot only answers what it was offered").state
}

/// Drive a game with one pilot until `done`, and panic rather than loop forever.
fn drive(
    cards: &CardIndex,
    mut state: GameState,
    mut pilot: impl FnMut(&DecisionRequest) -> Decision,
    done: impl Fn(&GameState) -> bool,
) -> GameState {
    for _ in 0..100_000 {
        if done(&state) {
            return state;
        }
        state = step(cards, state, &mut pilot);
    }
    panic!("the game never got where the test was waiting for");
}

/// Drive a game to its end.
fn play_out(
    cards: &CardIndex,
    state: GameState,
    pilot: impl FnMut(&DecisionRequest) -> Decision,
) -> GameState {
    drive(cards, state, pilot, GameState::is_over)
}

/// A fingerprint of a whole game, for "the same seed plays the same game".
fn fingerprint(state: &GameState) -> u64 {
    let json = serde_json::to_string(state).expect("a state serialises");
    engine::rng::hash_seed(&json)
}

// --- the tests ---------------------------------------------------------------

#[test]
fn a_lands_only_game_runs_to_the_turn_limit() {
    let (cards, state) = lands_only_game("seed-1", 20);
    let state = play_out(&cards, state, pass_everything);

    assert_eq!(state.turn.number, 20, "the last turn played");
    assert_eq!(
        state.result,
        Some(engine::state::GameResult::Draw { reason: engine::state::GameEndReason::TurnLimit })
    );
    // Nobody's hand grows: CR 514.1 discards it back down every cleanup.
    assert_eq!(state.player(PlayerId(0)).hand.len(), 7);
    assert_eq!(state.player(PlayerId(1)).hand.len(), 7);
    // Ten draw steps each, minus the one the starting player skips (CR 103.7a),
    // and every card drawn past seven ends up discarded.
    assert_eq!(state.player(PlayerId(0)).graveyard.len(), 9);
    assert_eq!(state.player(PlayerId(1)).graveyard.len(), 10);
}

#[test]
fn the_same_seed_plays_the_same_game() {
    let (cards, first) = lands_only_game("seed-1", 20);
    let (_, second) = lands_only_game("seed-1", 20);
    let (_, other) = lands_only_game("seed-2", 20);

    let first = play_out(&cards, first, pass_everything);
    let second = play_out(&cards, second, pass_everything);
    let other = play_out(&cards, other, pass_everything);

    assert_eq!(fingerprint(&first), fingerprint(&second));
    assert_eq!(first, second, "and not just the hash");
    assert_ne!(fingerprint(&first), fingerprint(&other), "a different seed shuffles differently");
}

#[test]
fn a_game_survives_a_round_trip_mid_flight() {
    let (cards, state) = lands_only_game("seed-3", 20);
    // Get somewhere interesting: a few decisions in, with a hand and a turn.
    let mut state = state;
    for _ in 0..12 {
        state = step(&cards, state, pass_everything);
    }

    let json = serde_json::to_string(&state).expect("a state serialises");
    let restored: GameState = serde_json::from_str(&json).expect("and deserialises");
    assert_eq!(restored, state, "a round trip changes nothing");

    let answer = state.pending.as_ref().map(|it| pass_everything(&it.request));
    let direct = advance(&cards, state, answer.clone()).expect("legal");
    let after_trip = advance(&cards, restored, answer).expect("legal");
    assert_eq!(direct.state, after_trip.state, "and the next step is the same step");
    assert_eq!(direct.events, after_trip.events);
}

#[test]
fn a_land_can_be_played_once_a_turn() {
    let (cards, state) = lands_only_game("seed-4", 3);
    let mut state = state;
    let mut played: Option<String> = None;

    // Play the first land offered, passing on everything else.
    while played.is_none() {
        let input = state.pending.as_ref().map(|pending| match &pending.request {
            DecisionRequest::Priority(request) => {
                match request.options.iter().find(|it| it.id.starts_with("land:")) {
                    Some(option) => {
                        played = Some(option.id.clone());
                        Decision::priority(&option.id)
                    }
                    None => Decision::priority("pass"),
                }
            }
            other => pass_everything(other),
        });
        state = advance(&cards, state, input).expect("legal").state;
    }
    let played = played.expect("a land was played");

    assert_eq!(state.turn.number, 1);
    assert!(state.turn.step.is_main(), "lands are a main-phase action");
    assert_eq!(state.turn.lands_played, 1);
    assert_eq!(state.zones.battlefield.len(), 1);
    assert_eq!(state.object(state.zones.battlefield[0]).zone, Zone::Battlefield);

    // The same player still has priority, and is no longer offered a land.
    let DecisionRequest::Priority(request) = &state.pending.as_ref().expect("still asking").request
    else {
        panic!("a land drop keeps priority");
    };
    assert_eq!(request.player, PlayerId(0));
    assert!(
        !request.options.iter().any(|it| it.id.starts_with("land:")),
        "one land drop a turn (CR 305.2)"
    );

    // And asking for the same land again is refused, not obeyed.
    let refused = advance(&cards, state, Some(Decision::priority(&played)));
    assert!(
        matches!(refused, Err(EngineError::IllegalDecision { ref id, .. }) if *id == played),
        "a second land drop is an illegal decision"
    );
}

#[test]
fn drawing_from_an_empty_library_loses_the_game() {
    let cards = card_index();
    // Seat zero keeps one card behind its opening hand, so it runs out first.
    let state = new_game(
        &cards,
        GameConfig {
            seed: "seed-5".to_owned(),
            decks: vec![deck("Thin", "forest", 8), deck("Fat", "mountain", 60)],
            starting_player: Some(PlayerId(0)),
            rules: rules(10),
        },
    );
    let state = play_out(&cards, state, pass_everything);

    assert!(state.player(PlayerId(0)).drew_from_empty_library, "the flag went up");
    assert!(!state.player(PlayerId(1)).drew_from_empty_library);
    // CR 704.5b: the draw itself does not end the game; the next state-based
    // action check does, and the other player wins by being the last one left.
    assert!(state.player(PlayerId(0)).has_lost);
    assert_eq!(
        state.player(PlayerId(0)).loss_reason,
        Some(engine::state::LossReason::EmptyLibrary)
    );
    assert_eq!(
        state.result,
        Some(engine::state::GameResult::Winner {
            player: PlayerId(1),
            reason: engine::state::GameEndReason::OpponentLost,
        })
    );
}

#[test]
fn the_london_mulligan_puts_cards_back() {
    let (cards, state) = lands_only_game("seed-6", 3);
    let mut mulliganed = false;
    let mut state = state;

    // Seat zero mulligans exactly once, then keeps; seat one keeps at once.
    while state.mulligan.is_some() {
        let input = state.pending.as_ref().map(|pending| match &pending.request {
            DecisionRequest::Mulligan(it) if it.player == PlayerId(0) && !mulliganed => {
                mulliganed = true;
                Decision::mulligan("mulligan")
            }
            other => pass_everything(other),
        });
        state = advance(&cards, state, input).expect("legal").state;
    }

    let player = state.player(PlayerId(0));
    assert_eq!(player.mulligans, 1);
    assert_eq!(player.hand.len(), 6, "seven drawn, one back on the bottom");
    assert_eq!(player.library.len(), 54);
    assert_eq!(player.cards_to_bottom, 0);
    assert_eq!(state.player(PlayerId(1)).hand.len(), 7);
    assert_eq!(state.turn.number, 1, "and the game starts");
}

#[test]
fn an_illegal_decision_is_refused_rather_than_guessed_at() {
    let (cards, state) = lands_only_game("seed-7", 3);
    // The opening question is a mulligan, for seat zero.
    let state = advance(&cards, state, None).expect("legal").state;
    assert!(matches!(
        state.pending.as_ref().map(|it| &it.request),
        Some(DecisionRequest::Mulligan(_))
    ));

    let refused = advance(&cards, state.clone(), Some(Decision::mulligan("keeep")));
    assert!(matches!(refused, Err(EngineError::IllegalDecision { ref id, .. }) if id == "keeep"));

    let wrong_kind = advance(&cards, state.clone(), Some(Decision::priority("pass")));
    assert!(
        matches!(wrong_kind, Err(EngineError::UnexpectedDecision { ref got }) if got == "priority")
    );

    let nothing = advance(&cards, state.clone(), None);
    assert!(
        matches!(nothing, Err(EngineError::MissingDecision { ref expected }) if expected == "mulligan")
    );

    // And an option id that is well-formed but not on offer.
    let state = play_until_priority(&cards, state);
    let refused = advance(&cards, state, Some(Decision::priority("cast:999")));
    assert!(
        matches!(refused, Err(EngineError::IllegalDecision { ref id, .. }) if id == "cast:999")
    );
}

#[test]
fn a_player_sees_their_own_hand_and_not_the_others() {
    let (cards, state) = lands_only_game("seed-8", 3);
    let state = play_until_priority(&cards, state);
    let view = view_for(&cards, &state, PlayerId(0));

    let mine = &view.players[PlayerId(0).index()];
    let theirs = &view.players[PlayerId(1).index()];
    assert!(matches!(&mine.hand, engine::view::HandView::Cards { cards } if cards.len() == 7));
    assert!(matches!(theirs.hand, engine::view::HandView::Hidden { count: 7 }));
    assert_eq!(mine.library, 53, "a count, never an order");
    assert_eq!(view.turn.step, Step::Upkeep);
    assert!(view.pending.is_some(), "seat zero is the one being asked");
    assert!(view_for(&cards, &state, PlayerId(1)).pending.is_none());
}

#[test]
fn every_option_carries_a_readable_id() {
    let (cards, state) = lands_only_game("seed-9", 3);
    // The mulligan: `keep` / `mulligan`, over a hand of `card:<id>`.
    let state = advance(&cards, state, None).expect("legal").state;
    let DecisionRequest::Mulligan(request) = &state.pending.as_ref().expect("asking").request
    else {
        panic!("a mulligan was expected first");
    };
    assert_eq!(ids(&request.options), ["keep", "mulligan"]);
    assert!(request.hand.iter().all(|it| it.id.starts_with("card:")), "{:?}", request.hand);

    // Priority in the upkeep: nothing to do but pass.
    let state = play_until_priority(&cards, state);
    let DecisionRequest::Priority(request) = &state.pending.as_ref().expect("asking").request
    else {
        panic!("priority was expected");
    };
    assert_eq!(request.options.iter().map(|it| it.id.as_str()).collect::<Vec<_>>(), ["pass"]);

    // And the main phase, where a land is `land:<id>` with a line to read.
    let state = play_until_main_phase(&cards, state);
    let DecisionRequest::Priority(request) = &state.pending.as_ref().expect("asking").request
    else {
        panic!("priority was expected");
    };
    let land = request
        .options
        .iter()
        .find(|it| it.id.starts_with("land:"))
        .expect("a hand of basics offers a land drop");
    assert_eq!(land.text, "Play Forest");
    assert_eq!(land.kind, engine::decision::ActionKind::Land);
    assert_eq!(land.timing, engine::decision::Timing::Sorcery);
}

/// The ids of a list of choices, for a readable assertion.
fn ids(choices: &[Choice]) -> Vec<&str> {
    choices.iter().map(|it| it.id.as_str()).collect()
}

/// Keep passing until the active player has priority in a main phase.
fn play_until_main_phase(cards: &CardIndex, state: GameState) -> GameState {
    drive(cards, state, pass_everything, |state| {
        state.turn.step.is_main() && state.turn.priority == Some(state.turn.active)
    })
}

/// Keep answering until somebody has priority.
fn play_until_priority(cards: &CardIndex, mut state: GameState) -> GameState {
    loop {
        if matches!(
            state.pending.as_ref().map(|it| &it.request),
            Some(DecisionRequest::Priority(_))
        ) {
            return state;
        }
        let input = state.pending.as_ref().map(|it| pass_everything(&it.request));
        state = advance(cards, state, input).expect("legal").state;
    }
}
