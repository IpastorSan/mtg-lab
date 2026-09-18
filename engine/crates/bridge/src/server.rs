//! The bridge: one process, many games, one method table.
//!
//! A [`Session`] owns the card index everything is played with and a
//! `HashMap<GameId, GameState>` of the games in flight. Nothing else is shared,
//! which is what makes a hundred games in one process independent by
//! construction: two games are two values in a map, and the only thing they have
//! in common is the immutable [`CardIndex`] they both read.
//!
//! # Why a game survives a bad answer
//!
//! [`engine::advance`] takes the [`GameState`] **by value**, so an `Err`
//! consumes the game. A pilot sending an id that does not exist is the normal
//! case, not an exceptional one, so every refusable thing is refused *before*
//! the state is moved: [`engine::legality_of`] checks the decision through a
//! shared reference, and a missing answer is caught by looking at
//! `state.pending`. Only a failure the engine raises mid-resolution — a card it
//! cannot play, a definition that is not in the index — can reach `advance`, and
//! that one really does end the game, so the game is dropped and the caller is
//! told why. It is the difference between "your message was wrong" and "your
//! game is over"; both are data, and the second one is rare.
//!
//! # Names on the wire
//!
//! Methods are `snake_case` as `docs/plan.md` spells them (`new_game`,
//! `load_cards`); every field this module names is `camelCase`, because the
//! engine's own types serialise that way and a pilot should not have to remember
//! which half of a message it is looking at. One thing does not follow the rule
//! yet: [`engine::GameEvent`] renames its variants but not their fields, so an
//! event reads `starting_player` where everything else reads `startingPlayer`.
//! That is the engine's to fix — the bridge deliberately renames nothing on its
//! way past, because a bridge that "helpfully" rewrote the engine's vocabulary
//! is how a replay stops matching the state it came from.

use std::collections::{BTreeSet, HashMap};
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};

use carddsl::CardDef;
use engine::{
    CardIndex, Decision, DeckConfig, GameConfig, GameState, PlayerId, advance, legality_of,
    new_game, view_for,
};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::rpc::{self, BridgeError, ErrorCode, Request, Response};
use crate::schema;

/// The handle a client holds a game by.
pub type GameId = String;

/// One bridge process: the cards, the games, and nothing else.
#[derive(Debug, Default)]
pub struct Session {
    /// Every card definition the games in this session may name.
    cards: CardIndex,
    /// The games in flight.
    games: HashMap<GameId, GameState>,
    /// The counter game ids are minted from.
    next_game: u64,
}

impl Session {
    /// A session with the token catalogue loaded, no other cards, and no games
    /// open.
    ///
    /// The tokens are there from the start because a client cannot know it
    /// needs them: `load_cards` on a compiled directory brings in Bake into a
    /// Pie, and the first time it resolves the engine asks for `token:food`.
    /// Making the caller pass `data/tokens` as a second directory is the flag
    /// that gets forgotten — the offline subcommands learned that the hard way.
    /// A checkout without the catalogue still gets a working session; it just
    /// cannot play a card that makes a token, and says so then.
    #[must_use]
    pub fn new() -> Self {
        let mut session = Self::default();
        match arena::cards::tokens() {
            Ok(tokens) => session.cards = tokens,
            Err(error) => eprintln!("mtg-engine: token catalogue not loaded: {error}"),
        }
        session
    }

    /// Answer one call.
    ///
    /// # Errors
    ///
    /// [`ErrorCode::MethodNotFound`] for a name that is not in the table,
    /// [`ErrorCode::InvalidParams`] for params that do not fit it, and whatever
    /// the method itself refuses.
    pub fn handle(&mut self, method: &str, params: Value) -> Result<Value, BridgeError> {
        match method {
            "schema" => Ok(schema::bundle()),
            "load_cards" => self.load_cards(&parse(method, params)?),
            "cards_hash" => Ok(self.cards_hash()),
            "validate_card" => Ok(validate_card(parse::<ValidateCardParams>(method, params)?)),
            "new_game" => self.new_game(parse(method, params)?),
            "advance" => self.advance(parse(method, params)?),
            "view" => self.view(&parse(method, params)?),
            "state" => self.state(&parse(method, params)?),
            "legality" => self.legality(&parse(method, params)?),
            "close" => self.close(&parse(method, params)?),
            "replay" => self.replay(&parse(method, params)?),
            "run_scenario" => self.run_scenario(&parse(method, params)?),
            _ => Err(BridgeError::new(
                ErrorCode::MethodNotFound,
                format!("no method `{method}`; see docs/plan.md for the ones there are"),
            )),
        }
    }

    /// Read card definitions off disk, by path and by directory.
    fn load_cards(&mut self, params: &LoadCardsParams) -> Result<Value, BridgeError> {
        let mut paths = params.paths.clone();
        if let Some(dir) = &params.dir {
            paths.extend(arena::cards::json_files_in(dir).map_err(|error| invalid_card(&error))?);
        }
        if paths.is_empty() {
            return Err(BridgeError::new(
                ErrorCode::InvalidParams,
                "load_cards needs `paths`, `dir`, or both",
            ));
        }

        // Every file is read and checked before any of them is kept: a half
        // loaded index is a game that fails in the middle instead of at the
        // start.
        let mut loaded = Vec::with_capacity(paths.len());
        for path in &paths {
            loaded.push(read_card(path)?);
        }
        let keys: Vec<String> = loaded.iter().map(|card| card.key.clone()).collect();
        for card in loaded {
            self.cards.insert(card.key.clone(), card);
        }
        Ok(json!({ "loaded": keys.len(), "keys": keys }))
    }

    /// The fingerprint of the card set this session has loaded.
    ///
    /// A replay request carries the hash of the cards its decisions were
    /// recorded against ([`arena::ReplayRequest::cards_hash`]), and the bridge
    /// is the only side that can say what it is: `arena::cards::cards_hash`
    /// hashes the *canonical* form of every definition, which is `carddsl`'s to
    /// write and nothing a client could reproduce from the files. So the
    /// orchestrator asks for it, writes it into every `game-<i>.json` it
    /// produces, and can then replay what it just played — against the same
    /// cards, or not at all.
    fn cards_hash(&self) -> Value {
        json!({
            "cardsHash": arena::cards::cards_hash(&self.cards),
            "loaded": self.cards.len(),
        })
    }

    /// Shuffle up a new game and hand back the id it is played by.
    fn new_game(&mut self, params: NewGameParams) -> Result<Value, BridgeError> {
        for deck in &params.decks {
            self.check_deck(deck)?;
        }
        let config = GameConfig {
            seed: params.seed,
            decks: params.decks,
            starting_player: params.starting_player,
            rules: params.rules.unwrap_or_default().into_rules(),
        };
        let state = new_game(&self.cards, config);

        self.next_game += 1;
        let id = format!("game-{}", self.next_game);
        self.games.insert(id.clone(), state);
        Ok(json!({ "gameId": id }))
    }

    /// Take a game as far as this answer lets it go.
    fn advance(&mut self, params: AdvanceParams) -> Result<Value, BridgeError> {
        // Refuse everything refusable while the game is still only borrowed;
        // see the module docs for why that is the whole point.
        let state = self.game(&params.game_id)?;
        match (state.pending.as_ref(), params.decision.as_ref()) {
            (Some(pending), None) => {
                // The engine's own refusal, raised here only because `advance`
                // would have had to eat the game to say it.
                return Err(engine::EngineError::MissingDecision {
                    expected: pending.request.kind().to_owned(),
                }
                .into());
            }
            (_, Some(decision)) => legality_of(state, decision)?,
            (None, None) => {}
        }

        let state = self.games.remove(&params.game_id).expect("the game was there a line ago");
        let step = advance(&self.cards, state, params.decision)?;
        let over = step.state.result.clone();
        self.games.insert(params.game_id, step.state);

        Ok(json!({
            "pending": step.pending.map(|it| it.request),
            "events": step.events,
            "gameOver": over,
        }))
    }

    /// The game as one seat sees it.
    fn view(&self, params: &ViewParams) -> Result<Value, BridgeError> {
        let state = self.game(&params.game_id)?;
        if params.player.index() >= state.players.len() {
            return Err(BridgeError::new(
                ErrorCode::InvalidParams,
                format!(
                    "seat {} does not exist; this game has {}",
                    params.player.0,
                    state.players.len()
                ),
            ));
        }
        to_value(view_for(&self.cards, state, params.player))
    }

    /// The whole game, hidden zones and all: for the UI, replays and debugging.
    fn state(&self, params: &GameParams) -> Result<Value, BridgeError> {
        to_value(self.game(&params.game_id)?)
    }

    /// Whether this decision would be accepted, without playing it.
    fn legality(&self, params: &LegalityParams) -> Result<Value, BridgeError> {
        let state = self.game(&params.game_id)?;
        Ok(match legality_of(state, &params.decision) {
            Ok(()) => json!({ "legal": true }),
            Err(error) => {
                let refusal = BridgeError::from(error);
                json!({ "legal": false, "code": refusal.code.name(), "reason": refusal.message })
            }
        })
    }

    /// Re-run a recorded decision list and say what it came to.
    ///
    /// The same `arena::replay` the CLI calls, against the cards *this session*
    /// has loaded — which is why the request carries a `cardsHash`: replaying a
    /// recording against a different card set would either fail confusingly or,
    /// worse, succeed. No game is opened and none is closed; a replay is a pure
    /// function of the request and the index.
    fn replay(&self, params: &ReplayParams) -> Result<Value, BridgeError> {
        match arena::replay(&self.cards, &params.request) {
            Ok(result) => to_value(result),
            // A recording against another card set is the card set's problem,
            // not the pilot's, so it gets `invalid_card` rather than the
            // `illegal_decision` a refused answer would get.
            Err(error @ arena::replay::ReplayError::WrongCards { .. }) => {
                Err(BridgeError::new(ErrorCode::InvalidCard, error.to_string()))
            }
            Err(error) => Err(BridgeError::new(ErrorCode::IllegalDecision, error.to_string())),
        }
    }

    /// Play one scenario against the cards this session has loaded.
    ///
    /// No game is opened and none is closed: a scenario builds its own board,
    /// plays it out and throws it away, so this is a pure function of the
    /// request and the index — which is what lets the compiler's review loop
    /// fire thousands of them at one `serve` process without bookkeeping.
    ///
    /// A scenario that fails is a **result**, not an error: "this card does not
    /// do what its text says" is the answer the caller asked for. Only a
    /// scenario that does not parse is refused.
    fn run_scenario(&self, params: &RunScenarioParams) -> Result<Value, BridgeError> {
        to_value(engine::testing::run_scenario(&self.cards, &params.scenario))
    }

    /// Forget a game. An id that was never a game is an error, so a client that
    /// closes twice hears about it.
    fn close(&mut self, params: &GameParams) -> Result<Value, BridgeError> {
        match self.games.remove(&params.game_id) {
            Some(_) => Ok(json!({ "closed": true })),
            None => Err(unknown_game(&params.game_id)),
        }
    }

    /// Look a game up, or say so.
    fn game(&self, id: &str) -> Result<&GameState, BridgeError> {
        self.games.get(id).ok_or_else(|| unknown_game(id))
    }

    /// Turn one record into the reply it deserves, or `None` for a notification.
    fn respond(&mut self, record: &str) -> Option<Response> {
        let request: Request = match serde_json::from_str(record) {
            Ok(request) => request,
            Err(error) => {
                return Some(Response::failed(
                    Value::Null,
                    &BridgeError::new(ErrorCode::ParseError, error.to_string()),
                ));
            }
        };
        // A notification gets no reply, not even a failure: there is no id to
        // correlate one with.
        let id = request.id.clone()?;

        if request.jsonrpc.as_deref().is_some_and(|it| it != rpc::VERSION) {
            let refusal = BridgeError::new(
                ErrorCode::InvalidRequest,
                format!("this bridge speaks JSON-RPC {}", rpc::VERSION),
            );
            return Some(Response::failed(id, &refusal));
        }

        Some(match self.handle(&request.method, request.params) {
            Ok(result) => Response::ok(id, result),
            Err(error) => Response::failed(id, &error),
        })
    }

    /// Refuse a deck this session could not play before a game exists.
    ///
    /// One pass over the *distinct* keys — a sixty-card deck is a dozen cards
    /// repeated, and a player reading "Grizzly Bears is unsupported" four times
    /// learns nothing the first line did not tell them.
    fn check_deck(&self, deck: &DeckConfig) -> Result<(), BridgeError> {
        let keys: BTreeSet<&str> = deck.cards.iter().map(String::as_str).collect();
        let mut missing = Vec::new();
        let mut refused = Vec::new();
        for key in keys {
            match self.cards.get(key) {
                None => missing.push(key),
                Some(card) if !card.support.status.is_playable() => {
                    refused.push(format!("{} ({})", card.name, card.support.reasons.join("; ")));
                }
                Some(_) => {}
            }
        }

        if !missing.is_empty() {
            return Err(BridgeError::new(
                ErrorCode::InvalidCard,
                format!(
                    "deck `{}` names cards that are not loaded: {}; call load_cards first",
                    deck.name,
                    missing.join(", ")
                ),
            ));
        }
        if refused.is_empty() {
            return Ok(());
        }
        Err(BridgeError::new(
            ErrorCode::UnsupportedCard,
            format!(
                "deck `{}` uses cards the engine cannot play: {}",
                deck.name,
                refused.join(", ")
            ),
        ))
    }
}

/// Serve the bridge until the input ends.
///
/// One record in, one record out, in order: a client correlates by `id` because
/// that is the protocol, not because anything here reorders. A line that is not
/// a request is answered and the loop carries on — the only thing that stops it
/// is end of input or a broken pipe.
///
/// # Errors
///
/// Only what the streams raise.
pub fn serve(input: &mut impl BufRead, output: &mut impl Write) -> io::Result<()> {
    let mut session = Session::new();
    while let Some(record) = rpc::read_record(input)? {
        if record.trim().is_empty() {
            continue;
        }
        let Some(response) = session.respond(&record) else { continue };
        rpc::write_record(output, &response)?;
    }
    Ok(())
}

/// What the engine refuses, said in the bridge's vocabulary.
impl From<engine::EngineError> for BridgeError {
    fn from(error: engine::EngineError) -> Self {
        use engine::EngineError::{
            IllegalDecision, InvalidCost, MissingDecision, NotImplemented, UnexpectedDecision,
            UnknownCard,
        };
        let code = match &error {
            // All three are "your message does not answer the question I asked",
            // which is the one a pilot can fix by sending a different one.
            IllegalDecision { .. } | MissingDecision { .. } | UnexpectedDecision { .. } => {
                ErrorCode::IllegalDecision
            }
            // Both are about the cards that were loaded, not about the game: a
            // cost the engine cannot read is a card file the compiler got wrong.
            UnknownCard { .. } | InvalidCost { .. } => ErrorCode::InvalidCard,
            NotImplemented { .. } => ErrorCode::UnsupportedCard,
        };
        Self::new(code, error.to_string())
    }
}

/// `{ "gameId": "game-1" }`, the params of everything that names a game.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct GameParams {
    /// Which game.
    game_id: GameId,
}

/// The params of `load_cards`.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct LoadCardsParams {
    /// Card files to read.
    #[serde(default)]
    paths: Vec<PathBuf>,
    /// A directory whose `*.json` files are all card files.
    #[serde(default)]
    dir: Option<PathBuf>,
}

/// The params of `validate_card`.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ValidateCardParams {
    /// The card, as JSON. Deliberately untyped: a card that does not parse is
    /// the answer this method exists to give, not an error it should raise.
    card: Value,
}

/// The params of `new_game`.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct NewGameParams {
    /// One deck per seat.
    decks: Vec<DeckConfig>,
    /// The seed every shuffle follows from.
    seed: String,
    /// Who goes first; a coin flip when absent.
    #[serde(default)]
    starting_player: Option<PlayerId>,
    /// The dials of the game; the defaults when absent.
    #[serde(default)]
    rules: Option<RulesParams>,
}

/// The dials a caller may turn, each one optional.
///
/// Not `GameRules` itself: serde asks for every one of its fields, so requesting
/// a twenty-turn limit would mean restating the starting life, the hand size and
/// the land drops as well — four chances to typo a rule you did not mean to
/// change. Here, what is absent is what the engine already thinks.
///
/// The deeper fix is `#[serde(default)]` on `GameRules` in the engine crate,
/// which would delete this struct. That crate belongs to another milestone this
/// week, so the seam holds the adapter for now.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RulesParams {
    /// Life each player starts with.
    #[serde(default)]
    starting_life: Option<i32>,
    /// Cards in an opening hand.
    #[serde(default)]
    starting_hand_size: Option<u32>,
    /// Maximum hand size at cleanup.
    #[serde(default)]
    max_hand_size: Option<u32>,
    /// Lands the active player may play per turn.
    #[serde(default)]
    land_drops_per_turn: Option<u32>,
    /// Turn after which the game is a draw; absent for no limit.
    #[serde(default)]
    turn_limit: Option<u32>,
}

impl RulesParams {
    /// The engine's dials, with the ones that were asked for turned.
    fn into_rules(self) -> engine::state::GameRules {
        let defaults = engine::state::GameRules::default();
        engine::state::GameRules {
            starting_life: self.starting_life.unwrap_or(defaults.starting_life),
            starting_hand_size: self.starting_hand_size.unwrap_or(defaults.starting_hand_size),
            max_hand_size: self.max_hand_size.unwrap_or(defaults.max_hand_size),
            land_drops_per_turn: self.land_drops_per_turn.unwrap_or(defaults.land_drops_per_turn),
            turn_limit: self.turn_limit.or(defaults.turn_limit),
        }
    }
}

/// The params of `advance`.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AdvanceParams {
    /// Which game.
    game_id: GameId,
    /// The answer to what it was waiting for; absent when it was waiting for
    /// nothing, which is how a game is started.
    #[serde(default)]
    decision: Option<Decision>,
}

/// The params of `view`.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ViewParams {
    /// Which game.
    game_id: GameId,
    /// Whose seat to look from.
    player: PlayerId,
}

/// The params of `replay`.
///
/// The request itself is the params — `{ cardsHash, seed, decks, decisions }` —
/// so the JSON a `mtg-engine replay` file holds is the JSON this method takes,
/// and a recording can be moved between the two without a converter.
#[derive(Debug, Clone, Deserialize)]
#[serde(transparent)]
struct ReplayParams {
    /// The recording to play again.
    request: arena::ReplayRequest,
}

/// The params of `run_scenario`.
///
/// The scenario itself is typed rather than a bare `Value`: a scenario that does
/// not fit the DSL is `invalid_params` with serde's own message, which names the
/// field, and never a run that half-happened.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RunScenarioParams {
    /// The scenario to play.
    scenario: carddsl::Scenario,
}

/// The params of `legality`.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct LegalityParams {
    /// Which game.
    game_id: GameId,
    /// The decision to weigh.
    decision: Decision,
}

/// Read the params of a method, or say what did not fit.
fn parse<T: DeserializeOwned>(method: &str, params: Value) -> Result<T, BridgeError> {
    serde_json::from_value(params)
        .map_err(|error| BridgeError::new(ErrorCode::InvalidParams, format!("{method}: {error}")))
}

/// Serialise a result, or admit the bridge broke.
fn to_value<T: serde::Serialize>(value: T) -> Result<Value, BridgeError> {
    serde_json::to_value(value)
        .map_err(|error| BridgeError::new(ErrorCode::Internal, error.to_string()))
}

/// The one message for a game that is not here.
fn unknown_game(id: &str) -> BridgeError {
    BridgeError::new(
        ErrorCode::UnknownGame,
        format!("no game `{id}`: it was never opened, or it was closed"),
    )
}

/// Read one card file, refusing it with every reason at once.
///
/// `load_cards`, `mtg-engine validate-card` and every offline subcommand go
/// through `arena::cards::read_card`, so none of them can disagree about whether
/// a file would load. All the bridge adds is the error code a client matches on.
pub fn read_card(path: &Path) -> Result<CardDef, BridgeError> {
    arena::cards::read_card(path).map_err(|error| invalid_card(&error))
}

/// Turn a file the arena refused into a code a client can match on.
fn invalid_card(error: &arena::cards::PathError) -> BridgeError {
    BridgeError::new(ErrorCode::InvalidCard, error.to_string())
}

/// Check one card, reporting every problem rather than raising the first.
fn validate_card(params: ValidateCardParams) -> Value {
    let card: CardDef = match serde_json::from_value(params.card) {
        Ok(card) => card,
        Err(error) => {
            return json!({
                "valid": false,
                "violations": [{ "path": "", "message": error.to_string() }],
            });
        }
    };
    let violations: Vec<Value> = carddsl::validate(&card)
        .iter()
        .map(|it| json!({ "path": it.path, "message": it.message }))
        .collect();
    json!({ "valid": violations.is_empty(), "violations": violations })
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use serde_json::{Value, json};

    use super::{Session, serve};
    use crate::rpc::ErrorCode;

    /// The one-card deck every test in here is played with.
    fn fixtures() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
    }

    /// A session with the fixture cards loaded.
    fn loaded() -> Session {
        let mut session = Session::new();
        let dir = fixtures();
        session.handle("load_cards", json!({ "dir": dir })).expect("the fixture cards load");
        session
    }

    /// A deck of `count` copies of the fixture land.
    fn deck(name: &str, count: usize) -> Value {
        json!({ "name": name, "cards": vec!["fixture:forest"; count] })
    }

    /// Open a game and return its id.
    fn open(session: &mut Session, seed: &str) -> String {
        let started = session
            .handle("new_game", json!({ "decks": [deck("A", 60), deck("B", 60)], "seed": seed }))
            .expect("the game opens");
        started["gameId"].as_str().expect("an id").to_owned()
    }

    #[test]
    fn loading_a_directory_fills_the_index() {
        let mut session = loaded();
        let again = session
            .handle("load_cards", json!({ "paths": [fixtures().join("forest.json")] }))
            .expect("the same card loads by path too");
        assert_eq!(again["loaded"], 1);
        assert_eq!(again["keys"][0], "fixture:forest");
    }

    #[test]
    fn the_cards_hash_is_what_a_replay_would_have_to_match() {
        // The bridge is the only side that can answer this: the hash is over
        // the canonical form of every definition, which only `carddsl` writes.
        // A fresh session holds the token catalogue and nothing else, and that
        // is a set with a hash too — so the check is that it moves when the
        // cards do.
        let tokens = arena::cards::tokens().expect("the token catalogue loads").len();
        let mut fresh = Session::new();
        let none = fresh.handle("cards_hash", json!({})).expect("the tokens alone have a hash");
        assert_eq!(none["loaded"], tokens);

        let mut session = loaded();
        let one = session.handle("cards_hash", json!({})).expect("the fixture cards hash");
        assert_eq!(one["loaded"], tokens + 1);
        assert_ne!(one["cardsHash"], none["cardsHash"], "a card is a different set");

        let hash = one["cardsHash"].as_str().expect("a fingerprint").to_owned();
        assert_eq!(hash.len(), 16, "the same sixteen hex digits a state hash is");
        assert_eq!(
            session.handle("cards_hash", json!({})).expect("and again")["cardsHash"],
            one["cardsHash"],
            "the same cards have to hash the same way twice"
        );
    }

    #[test]
    fn a_card_that_will_not_load_says_which_file_and_why() {
        let mut session = Session::new();
        let error = session
            .handle("load_cards", json!({ "paths": ["does-not-exist.json"] }))
            .expect_err("a missing file is refused");
        assert_eq!(error.code, ErrorCode::InvalidCard);
        assert!(error.message.contains("does-not-exist.json"), "{}", error.message);
    }

    #[test]
    fn validate_card_answers_with_reasons_rather_than_failing() {
        let mut session = Session::new();
        let answer = session
            .handle("validate_card", json!({ "card": { "name": "Nonsense" } }))
            .expect("an unparseable card is an answer, not an error");
        assert_eq!(answer["valid"], false);
        assert!(!answer["violations"].as_array().expect("a list").is_empty());
    }

    #[test]
    fn validate_card_refuses_a_card_from_another_schema_version() {
        let mut session = Session::new();
        let mut card: Value =
            serde_json::from_str(&std::fs::read_to_string(fixtures().join("forest.json")).unwrap())
                .expect("the fixture parses");
        card["meta"]["schemaVersion"] = json!(carddsl::SCHEMA_VERSION + 1);
        let answer = session.handle("validate_card", json!({ "card": card })).expect("it answers");
        assert_eq!(answer["valid"], false);
        assert_eq!(answer["violations"][0]["path"], "meta.schemaVersion");
    }

    #[test]
    fn run_scenario_plays_a_board_and_reports_what_held() {
        let mut session = loaded();
        let scenario = json!({
            "name": "a forest is a forest",
            "setup": {
                "players": [
                    { "battlefield": [{ "card": "fixture:forest", "label": "wood" }] },
                    {},
                ],
            },
            "expect": [
                { "kind": "tapped", "card": "wood", "tapped": false },
                { "kind": "life", "player": 0, "value": 20 },
            ],
        });
        let result = session
            .handle("run_scenario", json!({ "scenario": scenario }))
            .expect("a scenario runs");
        assert_eq!(result["passed"], true, "{result}");
        assert_eq!(result["name"], "a forest is a forest");
        assert!(result["failures"].as_array().expect("a list").is_empty());
    }

    #[test]
    fn a_scenario_that_does_not_hold_is_a_result_and_not_an_error() {
        let mut session = loaded();
        let scenario = json!({
            "name": "a life total that is simply wrong",
            "setup": { "players": [{}, {}] },
            "expect": [{ "kind": "life", "player": 0, "value": 3 }],
        });
        let result = session
            .handle("run_scenario", json!({ "scenario": scenario }))
            .expect("a failing card is an answer, not a refusal");
        assert_eq!(result["passed"], false);
        assert_eq!(result["failures"][0]["at"], "expect[0] (life)");
        assert!(
            result["failures"][0]["message"].as_str().expect("a message").contains("got 20"),
            "{result}"
        );
    }

    #[test]
    fn a_scenario_that_is_not_a_scenario_is_refused_by_name() {
        let mut session = loaded();
        let error = session
            .handle("run_scenario", json!({ "scenario": { "name": "half a test" } }))
            .expect_err("a scenario with no setup is not a scenario");
        assert_eq!(error.code, ErrorCode::InvalidParams);
        assert!(error.message.contains("setup"), "{}", error.message);
    }

    #[test]
    fn a_deck_of_cards_nobody_loaded_is_refused_before_a_game_exists() {
        let mut session = loaded();
        let error = session
            .handle(
                "new_game",
                json!({ "decks": [deck("A", 1), { "name": "B", "cards": ["nope"] }], "seed": "s" }),
            )
            .expect_err("an unknown card is refused");
        assert_eq!(error.code, ErrorCode::InvalidCard);
        assert!(error.message.contains("nope"), "{}", error.message);
    }

    #[test]
    fn a_game_takes_the_dials_it_is_given_and_keeps_the_rest() {
        let mut session = loaded();
        let started = session
            .handle(
                "new_game",
                json!({
                    "decks": [deck("A", 4), deck("B", 4)],
                    "seed": "s",
                    "rules": { "turnLimit": 3 },
                }),
            )
            .expect("one dial is enough");
        let id = started["gameId"].as_str().expect("an id");
        let state = session.handle("state", json!({ "gameId": id })).expect("the state");
        assert_eq!(state["rules"]["turnLimit"], 3);
        assert_eq!(state["rules"]["startingLife"], 20, "the dials nobody touched are the defaults");
    }

    #[test]
    fn a_game_is_waiting_for_somebody_as_soon_as_it_is_opened() {
        let mut session = loaded();
        let id = open(&mut session, "seed");
        let step = session.handle("advance", json!({ "gameId": id })).expect("it starts");
        assert_eq!(step["pending"]["kind"], "mulligan");
        assert!(step["gameOver"].is_null());
        assert!(!step["events"].as_array().expect("a list").is_empty());
    }

    #[test]
    fn an_illegal_id_costs_a_message_and_not_the_game() {
        let mut session = loaded();
        let id = open(&mut session, "seed");
        session.handle("advance", json!({ "gameId": id })).expect("it starts");

        let error = session
            .handle(
                "advance",
                json!({ "gameId": id, "decision": { "kind": "mulligan", "option": "shuffle" } }),
            )
            .expect_err("`shuffle` is not on offer");
        assert_eq!(error.code, ErrorCode::IllegalDecision);
        assert!(error.message.contains("shuffle"), "{}", error.message);

        // The game is still there, still waiting for the same question.
        let legal = session
            .handle(
                "advance",
                json!({ "gameId": id, "decision": { "kind": "mulligan", "option": "keep" } }),
            )
            .expect("and the right answer still works");
        assert!(!legal["events"].as_array().expect("a list").is_empty());
    }

    #[test]
    fn a_game_waiting_for_an_answer_says_so_rather_than_moving() {
        let mut session = loaded();
        let id = open(&mut session, "seed");
        session.handle("advance", json!({ "gameId": id })).expect("it starts");
        let error = session
            .handle("advance", json!({ "gameId": id }))
            .expect_err("it is waiting for a mulligan");
        assert_eq!(error.code, ErrorCode::IllegalDecision);
        assert!(error.message.contains("mulligan"), "{}", error.message);
    }

    #[test]
    fn legality_weighs_a_decision_without_playing_it() {
        let mut session = loaded();
        let id = open(&mut session, "seed");
        session.handle("advance", json!({ "gameId": id })).expect("it starts");

        let good = session
            .handle(
                "legality",
                json!({ "gameId": id, "decision": { "kind": "mulligan", "option": "keep" } }),
            )
            .expect("the question is answerable");
        assert_eq!(good["legal"], true);

        let bad = session
            .handle(
                "legality",
                json!({ "gameId": id, "decision": { "kind": "mulligan", "option": "shuffle" } }),
            )
            .expect("so is the bad one");
        assert_eq!(bad["legal"], false);
        assert_eq!(bad["code"], "illegal_decision");

        // Weighing it changed nothing: the same question is still pending.
        let view = session.handle("view", json!({ "gameId": id, "player": 0 })).expect("a view");
        assert_eq!(view["pending"]["kind"], "mulligan");
    }

    #[test]
    fn a_view_shows_one_hand_and_counts_the_other() {
        let mut session = loaded();
        let id = open(&mut session, "seed");
        session.handle("advance", json!({ "gameId": id })).expect("it starts");
        let view = session.handle("view", json!({ "gameId": id, "player": 0 })).expect("a view");
        assert_eq!(view["players"][0]["hand"]["kind"], "cards");
        assert_eq!(view["players"][1]["hand"]["kind"], "hidden");
        assert_eq!(view["players"][1]["hand"]["count"], 7);
    }

    #[test]
    fn a_seat_that_does_not_exist_is_refused() {
        let mut session = loaded();
        let id = open(&mut session, "seed");
        let error = session
            .handle("view", json!({ "gameId": id, "player": 9 }))
            .expect_err("there is no ninth seat");
        assert_eq!(error.code, ErrorCode::InvalidParams);
    }

    #[test]
    fn closing_a_game_makes_its_id_unknown() {
        let mut session = loaded();
        let id = open(&mut session, "seed");
        let closed = session.handle("close", json!({ "gameId": id })).expect("it closes");
        assert_eq!(closed["closed"], true);
        let error = session.handle("state", json!({ "gameId": id })).expect_err("it is gone");
        assert_eq!(error.code, ErrorCode::UnknownGame);
        assert!(error.message.contains(&id), "{}", error.message);
    }

    #[test]
    fn two_games_in_one_session_are_two_games() {
        let mut session = loaded();
        let first = open(&mut session, "one");
        let second = open(&mut session, "two");
        assert_ne!(first, second);

        session.handle("advance", json!({ "gameId": first })).expect("the first starts");
        let untouched = session
            .handle("state", json!({ "gameId": second }))
            .expect("the second is still in its box");
        assert_eq!(untouched["turn"]["number"], 0);
        assert_eq!(untouched["rng"]["seed"], "two");
    }

    #[test]
    fn a_method_nobody_has_heard_of_is_refused_with_somewhere_to_look() {
        let mut session = Session::new();
        let error = session.handle("run_match", json!({})).expect_err("there is no such method");
        assert_eq!(error.code, ErrorCode::MethodNotFound);
        assert!(error.message.contains("docs/plan.md"), "{}", error.message);
    }

    #[test]
    fn a_replay_over_the_wire_answers_what_the_cli_would_print() {
        // The golden recording the arena crate commits, played through the
        // bridge: the two doors into `arena::replay` have to agree, or a
        // benchmark run and a `mtg-engine replay` of the same file could report
        // different games.
        // The engine's own fixture cards, not this crate's one-card set: the
        // golden recording was played with those and says so in its hash.
        let mut session = Session::new();
        session
            .handle("load_cards", json!({ "dir": arena::cards::fixture_dir() }))
            .expect("the engine's fixture cards load");
        let recording = std::fs::read_to_string(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../arena/tests/golden/replay.json"),
        )
        .expect("the golden replay is committed");
        let request: Value = serde_json::from_str(&recording).expect("it is JSON");

        let answer = session.handle("replay", request.clone()).expect("the recording replays");
        // The two numbers the arena crate's `insta` snapshot also holds: this
        // is the one place they are asserted from the other side of the wire.
        assert_eq!(answer["eventCount"], 1501);
        assert_eq!(answer["result"]["turns"], 26);
        assert!(answer["finalStateHash"].as_str().is_some_and(|it| it.len() == 16));

        let again = session.handle("replay", request).expect("and replays again");
        assert_eq!(answer, again, "a replay over the bridge is not reproducible");
    }

    #[test]
    fn a_replay_recorded_against_other_cards_says_so() {
        let mut session = loaded();

        let error = session
            .handle(
                "replay",
                json!({
                    "cardsHash": "0000000000000000",
                    "seed": "nope",
                    "decks": [],
                    "decisions": [],
                }),
            )
            .expect_err("the card set does not match");
        assert_eq!(error.code, ErrorCode::InvalidCard);
        assert!(error.message.contains("0000000000000000"), "{}", error.message);
    }

    #[test]
    fn an_unknown_method_and_wrong_params_are_told_apart() {
        let mut session = Session::new();
        assert_eq!(
            session.handle("brew_tea", json!({})).expect_err("no such method").code,
            ErrorCode::MethodNotFound
        );
        assert_eq!(
            session.handle("view", json!({ "gameId": "game-1" })).expect_err("no player").code,
            ErrorCode::InvalidParams
        );
        assert_eq!(
            session
                .handle("close", json!({ "gameId": "game-1", "typo": true }))
                .expect_err("an unknown field is a typo, not something to ignore")
                .code,
            ErrorCode::InvalidParams
        );
    }

    #[test]
    fn the_loop_answers_every_line_and_survives_the_bad_ones() {
        let input = concat!(
            "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"schema\"}\n",
            "\n",
            "not json at all\n",
            "{\"jsonrpc\":\"2.0\",\"method\":\"schema\"}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":\"two\",\"method\":\"brew_tea\"}\n",
        );
        let mut output = Vec::new();
        serve(&mut input.as_bytes(), &mut output).expect("the loop runs to the end of the input");

        let replies: Vec<Value> = String::from_utf8(output)
            .expect("the output is UTF-8")
            .lines()
            .map(|line| serde_json::from_str(line).expect("every line is a response"))
            .collect();
        assert_eq!(replies.len(), 3, "the blank line and the notification got no reply");
        assert!(replies[0]["result"]["cardDef"].is_object());
        assert_eq!(replies[1]["id"], Value::Null);
        assert_eq!(replies[1]["error"]["data"]["code"], "parse_error");
        assert_eq!(replies[2]["id"], "two");
        assert_eq!(replies[2]["error"]["data"]["code"], "method_not_found");
    }
}
