//! A board you can set up in three lines, and a pilot that answers one question.
//!
//! The rules tests are about one rule each, so the setup has to disappear:
//! [`Table`] starts a game that is already in seat zero's first main phase with
//! two empty hands, and then the test says what is where. Everything after that
//! goes through the public API — `advance`, the decision requests, the option
//! ids — because a rule that only holds when you reach into the state is a rule
//! the bridge and the pilots do not have.
//!
//! This is the hand-rolled ancestor of the scenario DSL in
//! `docs/engine-design.md`, which arrives with MTG-18 and will replace it.

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use carddsl::CardDef;
use engine::advance::{DeckConfig, GameConfig, advance};
use engine::decision::{ActionOption, Decision, DecisionRequest};
use engine::state::{CardIndex, GameRules, GameState, ObjectId, PlayerId, Step, Zone};
use engine::{GameEvent, new_game};

/// The seat that acts first in every one of these tests.
pub const YOU: PlayerId = PlayerId(0);

/// The other seat.
pub const THEM: PlayerId = PlayerId(1);

/// How many calls a helper will make before it decides the game is stuck.
const PATIENCE: usize = 200;

/// Every fixture card in `tests/fixtures`, keyed as the card files key
/// themselves.
///
/// The keys are labels (`fixture:grizzly-bears`) and not Scryfall `oracle_id`s:
/// these cards are written for the engine's own tests, and a real id would
/// invite somebody to treat them as compiled cards.
pub fn fixtures() -> CardIndex {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let mut cards = HashMap::new();
    for entry in fs::read_dir(&dir).expect("the fixtures directory exists") {
        let path = entry.expect("the directory is readable").path();
        if path.extension().is_none_or(|it| it != "json") {
            continue;
        }
        let source = fs::read_to_string(&path).expect("the fixture is readable");
        let card: CardDef = serde_json::from_str(&source)
            .unwrap_or_else(|error| panic!("{}: {error}", path.display()));
        cards.insert(card.key.clone(), card);
    }
    assert!(!cards.is_empty(), "no fixtures in {}", dir.display());
    cards
}

/// A game in progress, and the cards it is played with.
pub struct Table {
    /// Every fixture card.
    pub cards: CardIndex,
    /// The game.
    pub state: GameState,
    /// Everything that has happened since the table was set up.
    pub events: Vec<GameEvent>,
}

impl Table {
    /// A game already under way: turn one, seat zero's precombat main phase,
    /// both hands empty and both libraries deep enough never to run out.
    pub fn new() -> Self {
        let cards = fixtures();
        let rules = GameRules {
            // Nobody is dealt a hand: a test that wants a card in hand says so.
            starting_hand_size: 0,
            turn_limit: Some(20),
            ..GameRules::default()
        };
        let deck = |name: &str, key: &str| DeckConfig {
            name: name.to_owned(),
            cards: vec![key.to_owned(); 30],
        };
        let state = new_game(
            &cards,
            GameConfig {
                seed: "rules".to_owned(),
                decks: vec![deck("You", "fixture:forest"), deck("Them", "fixture:plains")],
                starting_player: Some(YOU),
                rules,
            },
        );
        let mut table = Self { cards, state, events: Vec::new() };
        table.drive_to_main();
        table
    }

    /// Put a card into a player's hand.
    pub fn hand(&mut self, player: PlayerId, key: &str) -> ObjectId {
        self.changed();
        self.state.add_object(key.to_owned(), player, Zone::Hand, false)
    }

    /// Put a permanent onto the battlefield, settled in as if it had been there
    /// since before the game: untapped, and not summoning sick.
    pub fn board(&mut self, player: PlayerId, key: &str) -> ObjectId {
        self.changed();
        let id = self.state.add_object(key.to_owned(), player, Zone::Battlefield, false);
        self.state.object_mut(id).entered_turn = Some(0);
        id
    }

    /// The same, but the permanent is a token.
    pub fn token(&mut self, player: PlayerId, key: &str) -> ObjectId {
        self.changed();
        let id = self.state.add_object(key.to_owned(), player, Zone::Battlefield, true);
        self.state.object_mut(id).entered_turn = Some(0);
        id
    }

    /// Several untapped lands of one kind.
    pub fn lands(&mut self, player: PlayerId, key: &str, count: usize) {
        for _ in 0..count {
            self.board(player, key);
        }
    }

    /// Say that the board has been rearranged behind the engine's back.
    ///
    /// The options a player was offered were worked out before the test put
    /// anything on the battlefield, so they are stale; dropping the question
    /// makes the engine ask it again, with the board as it now is.
    fn changed(&mut self) {
        self.state.pending = None;
    }

    /// Ask the pending question again if the board has moved since.
    fn ensure_asked(&mut self) {
        if self.state.pending.is_some() || self.state.is_over() {
            return;
        }
        let state = std::mem::replace(&mut self.state, empty_state());
        let result = advance(&self.cards, state, None).expect("nothing was pending");
        self.state = result.state;
        self.events.extend(result.events);
    }

    /// What the player being asked may do right now.
    ///
    /// # Panics
    ///
    /// If the game is not asking for a priority decision.
    pub fn options(&mut self) -> &[ActionOption] {
        match self.request() {
            DecisionRequest::Priority(request) => &request.options,
            other => panic!("expected priority, got {}", other.kind()),
        }
    }

    /// Whether an option with this id is on offer.
    pub fn can(&mut self, id: &str) -> bool {
        self.options().iter().any(|it| it.id == id)
    }

    /// The question the game is waiting on.
    ///
    /// # Panics
    ///
    /// If it is not waiting on anything.
    pub fn request(&mut self) -> &DecisionRequest {
        self.ensure_asked();
        &self.state.pending.as_ref().expect("the game is waiting for something").request
    }

    /// Answer whatever is pending.
    ///
    /// # Panics
    ///
    /// If the engine refuses the answer, with the reason it gave.
    pub fn answer(&mut self, decision: &Decision) -> &mut Self {
        self.ensure_asked();
        let state = std::mem::replace(&mut self.state, empty_state());
        let result = advance(&self.cards, state, Some(decision.clone()))
            .unwrap_or_else(|error| panic!("{decision:?} was refused: {error}"));
        self.state = result.state;
        self.events.extend(result.events);
        self
    }

    /// Take one of the actions on offer.
    pub fn act(&mut self, id: &str) -> &mut Self {
        let offered = self.option_ids();
        assert!(offered.iter().any(|it| it == id), "`{id}` is not on offer: {offered:?}");
        self.answer(&Decision::priority(id))
    }

    /// Cast a card from hand, letting the auto-tapper pay for it.
    pub fn cast(&mut self, card: ObjectId) -> &mut Self {
        self.act(&engine::decision::cast_id(card))
    }

    /// Answer a `chooseTargets` question with one object.
    pub fn target(&mut self, object: ObjectId) -> &mut Self {
        self.answer(&Decision::choose_targets(&[engine::decision::card_id(object)]))
    }

    /// Answer a `chooseTargets` question with a player.
    pub fn target_player(&mut self, player: PlayerId) -> &mut Self {
        self.answer(&Decision::choose_targets(&[engine::decision::player_choice_id(player)]))
    }

    /// Pass priority once.
    pub fn pass(&mut self) -> &mut Self {
        self.answer(&Decision::priority("pass"))
    }

    /// Pass until the stack is empty, which is how a spell gets to resolve.
    ///
    /// # Panics
    ///
    /// If the stack never empties, rather than looping forever.
    pub fn resolve(&mut self) -> &mut Self {
        for _ in 0..PATIENCE {
            if self.state.zones.stack.is_empty() && self.state.pending.is_some() {
                return self;
            }
            if self.state.is_over() {
                return self;
            }
            self.pass();
        }
        panic!("the stack never emptied");
    }

    /// Play on until the given player has priority in their own main phase
    /// again, which is one turn later.
    ///
    /// # Panics
    ///
    /// If that never happens.
    pub fn next_turn(&mut self) -> &mut Self {
        let until = self.state.turn.number + 1;
        for _ in 0..PATIENCE {
            if self.state.is_over() {
                return self;
            }
            if self.state.turn.number > until
                || (self.state.turn.number == until && self.state.turn.step.is_main())
            {
                return self;
            }
            let answer = match self.request() {
                DecisionRequest::ChooseCards(request) => {
                    let ids: Vec<String> = request
                        .choices
                        .iter()
                        .take(request.min as usize)
                        .map(|it| it.id.clone())
                        .collect();
                    Decision::choose_cards(&ids)
                }
                _ => Decision::priority("pass"),
            };
            self.answer(&answer);
        }
        panic!("the turn never came round");
    }

    /// What a permanent's power and toughness currently are, after layers.
    ///
    /// # Panics
    ///
    /// If the card is not in the index.
    pub fn pt(&self, id: ObjectId) -> (i32, i32) {
        let it = engine::characteristics(&self.cards, &self.state, id)
            .expect("the fixture is in the index");
        (it.power, it.toughness)
    }

    /// Where an object is; `None` once it has stopped existing.
    pub fn zone(&self, id: ObjectId) -> Option<Zone> {
        self.state.is_somewhere(id).then(|| self.state.object(id).zone)
    }

    /// Whether an event matching this shape has happened.
    pub fn saw(&self, matches: impl Fn(&GameEvent) -> bool) -> bool {
        self.events.iter().any(matches)
    }

    /// The ids of everything on offer, for an assertion message.
    fn option_ids(&mut self) -> Vec<String> {
        self.options().iter().map(|it| it.id.clone()).collect()
    }

    /// Keep the opening hand and pass through to the first main phase.
    fn drive_to_main(&mut self) {
        for _ in 0..PATIENCE {
            let done = self.state.turn.step == Step::PrecombatMain
                && self.state.turn.priority == Some(YOU)
                && self.state.pending.is_some();
            if done {
                self.events.clear();
                return;
            }
            let answer = match self.state.pending.as_ref().map(|it| &it.request) {
                Some(DecisionRequest::Mulligan(_)) => Decision::mulligan("keep"),
                Some(DecisionRequest::Priority(_)) => Decision::priority("pass"),
                Some(other) => panic!("setting up should not ask for {}", other.kind()),
                None => {
                    let state = std::mem::replace(&mut self.state, empty_state());
                    let result = advance(&self.cards, state, None).expect("nothing was pending");
                    self.state = result.state;
                    self.events.extend(result.events);
                    continue;
                }
            };
            self.answer(&answer);
        }
        panic!("the game never reached a main phase");
    }
}

/// A placeholder state, so that `advance` can take the real one by value.
///
/// [`advance`] consumes the game, which is the whole point of its ownership
/// story — but a `&mut self` helper cannot give away a field it borrows. Leaving
/// an empty game behind for the length of one call is the usual `mem::replace`
/// answer, and nothing can observe it.
fn empty_state() -> GameState {
    new_game(
        &CardIndex::new(),
        GameConfig {
            seed: "placeholder".to_owned(),
            decks: Vec::new(),
            starting_player: Some(YOU),
            rules: GameRules::default(),
        },
    )
}
