//! A board you can set up in three lines, and a pilot that answers one question.
//!
//! The rules tests are about one rule each, so the setup has to disappear:
//! [`Table`] starts a game that is already in seat zero's first main phase with
//! two empty hands, and then the test says what is where. Everything after that
//! goes through the public API — `advance`, the decision requests, the option
//! ids — because a rule that only holds when you reach into the state is a rule
//! the bridge and the pilots do not have.
//!
//! [`Table`] is the fluent, Rust-side way to write one of these; the JSON one is
//! `carddsl::Scenario`, run by `engine::testing::scenario`. Both exist on
//! purpose — a rule test wants to check what the engine *offered* and what it
//! *refused*, which is a Rust assertion and not a JSON claim — and they share
//! the one thing they must not disagree about: which questions have a single
//! answer, which is [`engine::testing::auto_answer`].

use std::fs;
use std::path::PathBuf;

use carddsl::CardDef;
use carddsl::ability::Ability;
use carddsl::card::{CardType, Meta, Printed, Support, SupportStatus};
use engine::advance::{DeckConfig, GameConfig, advance};
use engine::decision::{ActionOption, Decision, DecisionRequest};
use engine::state::{CardIndex, GameRules, GameState, ObjectId, PlayerId, Step, Zone};
use engine::testing::auto_answer;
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
    fixture_sources()
        .into_iter()
        .map(|(name, source)| {
            let card: CardDef =
                serde_json::from_str(&source).unwrap_or_else(|error| panic!("{name}: {error}"));
            (card.key.clone(), card)
        })
        .collect()
}

/// The fixture files as they are on disk, keyed by file name.
///
/// Separate from [`fixtures`] because one test is about what the bytes say and
/// not about what they parse into.
pub fn fixture_sources() -> Vec<(String, String)> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let mut sources = Vec::new();
    for entry in fs::read_dir(&dir).expect("the fixtures directory exists") {
        let path = entry.expect("the directory is readable").path();
        if path.extension().is_none_or(|it| it != "json") {
            continue;
        }
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        sources.push((name, fs::read_to_string(&path).expect("the fixture is readable")));
    }
    assert!(!sources.is_empty(), "no fixtures in {}", dir.display());
    sources.sort();
    sources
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

    /// Add a card to this table's index, written for this test alone.
    ///
    /// The fixture directory is the fuzzer's card pool as well as the rules
    /// corpus's, so a card that exists to check one rule does not belong in it:
    /// it would be shuffled into three decks and played ten thousand times for
    /// no reason at all. One table's index is where it belongs instead.
    pub fn define(&mut self, card: CardDef) -> String {
        let key = card.key.clone();
        let violations = carddsl::validate(&card);
        assert!(violations.is_empty(), "{key}: {violations:?}");
        self.cards.insert(key.clone(), card);
        key
    }

    /// Rearrange the board directly, for a fact no move can set up.
    ///
    /// A card already in a graveyard when the test starts is the case this is
    /// for: there is no legal sequence of moves that puts one there without
    /// also doing four other things the test is not about.
    pub fn with_state(&mut self, change: impl FnOnce(&mut GameState)) -> &mut Self {
        self.changed();
        change(&mut self.state);
        self
    }

    /// Pass priority until the game is in this step and asking something.
    ///
    /// # Panics
    ///
    /// If it never gets there, or is asked something no test answer covers.
    pub fn pass_until_step(&mut self, step: Step) -> &mut Self {
        for _ in 0..PATIENCE {
            if self.state.is_over() {
                return self;
            }
            if self.state.turn.step == step && self.state.pending.is_some() {
                return self;
            }
            let answer = self.boring_answer();
            self.answer(&answer);
        }
        panic!("the game never reached {step:?}");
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

    /// The same, but it arrived *this* turn, so it is summoning sick (CR 302.6).
    pub fn arrived(&mut self, player: PlayerId, key: &str) -> ObjectId {
        let id = self.board(player, key);
        self.state.object_mut(id).entered_turn = Some(self.state.turn.number);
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

    /// Pass on until the game asks a combat question, then answer it.
    ///
    /// The three combat requests come from turn-based actions rather than from
    /// priority, so a test that wants to attack has to get the game as far as
    /// the declare attackers step first. Passing priority is all it takes, and
    /// doing it here keeps the tests to the rule they are about.
    ///
    /// # Panics
    ///
    /// If a different question turns up first, or the step never arrives.
    pub fn attack(&mut self, attacks: &[(ObjectId, PlayerId)]) -> &mut Self {
        self.pass_until("declareAttackers");
        self.answer(&Decision::declare_attackers(attacks))
    }

    /// The same, for blocks: pass on until blockers are asked for, then declare.
    ///
    /// # Panics
    ///
    /// As [`Table::attack`].
    pub fn block(&mut self, blocks: &[(ObjectId, ObjectId)]) -> &mut Self {
        self.pass_until("declareBlockers");
        self.answer(&Decision::declare_blockers(blocks))
    }

    /// The same, for dividing combat damage: `(option id, amount)` pairs.
    ///
    /// # Panics
    ///
    /// As [`Table::attack`].
    pub fn assign(&mut self, assignments: &[(String, u32)]) -> &mut Self {
        self.pass_until("assignCombatDamage");
        self.answer(&Decision::assign_combat_damage(assignments))
    }

    /// The creatures the game is offering as attackers, by option id.
    ///
    /// # Panics
    ///
    /// If attackers are never asked for.
    pub fn attackers_offered(&mut self) -> Vec<String> {
        self.pass_until("declareAttackers");
        match self.request() {
            DecisionRequest::DeclareAttackers(request) => {
                request.candidates.iter().map(|it| it.attacker.id.clone()).collect()
            }
            other => panic!("expected declareAttackers, got {}", other.kind()),
        }
    }

    /// What the game is offering as blockers of one attacker, and how many of
    /// them have to block it at once.
    ///
    /// # Panics
    ///
    /// If blockers are never asked for, or that creature is not attacking.
    pub fn blockers_offered(&mut self, attacker: ObjectId) -> (Vec<String>, u32) {
        self.pass_until("declareBlockers");
        let wanted = engine::decision::card_id(attacker);
        match self.request() {
            DecisionRequest::DeclareBlockers(request) => {
                let option = request
                    .attackers
                    .iter()
                    .find(|it| it.attacker.id == wanted)
                    .unwrap_or_else(|| panic!("{wanted} is not attacking"));
                let ids = option.blockers.iter().map(|it| it.id.clone()).collect();
                (ids, option.min_blockers)
            }
            other => panic!("expected declareBlockers, got {}", other.kind()),
        }
    }

    /// Whether the engine would refuse this answer.
    ///
    /// Asked through [`engine::legality_of`], the public "would this be
    /// accepted?" door, so a test cannot check a rule the bridge and the pilots
    /// do not also get to check.
    pub fn refuses(&mut self, decision: &Decision) -> bool {
        self.ensure_asked();
        engine::legality_of(&self.state, decision).is_err()
    }

    /// Pass priority until the game asks this kind of question.
    ///
    /// # Panics
    ///
    /// If another kind is asked first — a test that meant to be asked something
    /// and was asked something else should say so loudly.
    pub fn pass_until(&mut self, kind: &str) -> &mut Self {
        for _ in 0..PATIENCE {
            if self.request().kind() == kind {
                return self;
            }
            self.pass_expecting(kind);
        }
        panic!("the game never asked for {kind}");
    }

    /// Pass priority once, insisting that priority is what was asked for.
    ///
    /// A test that is waiting for one question and is handed another should say
    /// so, rather than answering it by reflex and failing three asserts later.
    fn pass_expecting(&mut self, wanted: &str) -> &mut Self {
        let asked = self.request().kind();
        assert_eq!(asked, "priority", "expected {wanted}, and the game asked for {asked}");
        self.pass()
    }

    /// Play on until the given player has priority in their own main phase
    /// again, which is one turn later.
    ///
    /// Combat is passed through without attacking or blocking, so a test that
    /// only wants the turn to end does not have to know there is a combat phase.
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
            let answer = self.boring_answer();
            self.answer(&answer);
        }
        panic!("the turn never came round");
    }

    /// Play on to the end of this combat phase, answering nothing on the way.
    ///
    /// # Panics
    ///
    /// If the game asks anything but for priority, or combat never ends.
    pub fn through_combat(&mut self) -> &mut Self {
        for _ in 0..PATIENCE {
            if self.state.is_over() || self.state.turn.step == Step::PostcombatMain {
                return self;
            }
            self.pass_expecting("the end of combat");
        }
        panic!("combat never ended");
    }

    /// The most boring legal answer to whatever is pending.
    ///
    /// [`engine::testing::auto_answer`] is the one place that knows which
    /// questions have only one answer, because the scenario runner has to know
    /// the same thing: anything it will not answer is a choice, and a test that
    /// walks into one meant to say what it chose.
    fn boring_answer(&mut self) -> Decision {
        let request = self.request();
        auto_answer(request)
            .unwrap_or_else(|| panic!("`{}` is a choice; the test has to make it", request.kind()))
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
            let Some(request) = self.state.pending.as_ref().map(|it| &it.request) else {
                let state = std::mem::replace(&mut self.state, empty_state());
                let result = advance(&self.cards, state, None).expect("nothing was pending");
                self.state = result.state;
                self.events.extend(result.events);
                continue;
            };
            let answer = auto_answer(request)
                .unwrap_or_else(|| panic!("setting up should not ask for {}", request.kind()));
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

/// A card written for one test: the printed half, filled in the boring way.
///
/// Every rules test that needs a card the fixtures do not have builds one of
/// these and hands it to [`Table::define`]. The abilities are the interesting
/// part, so everything else has a default: no mana cost, no colour, and a name
/// made out of the key.
pub fn test_card(
    key: &str,
    type_line: &str,
    types: Vec<CardType>,
    abilities: Vec<Ability>,
) -> CardDef {
    CardDef {
        key: key.to_owned(),
        name: key.rsplit(':').next().unwrap_or(key).to_owned(),
        printed: Printed {
            mana_cost: None,
            mana_value: 0,
            type_line: type_line.to_owned(),
            supertypes: Vec::new(),
            types,
            subtypes: Vec::new(),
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
            schema_version: carddsl::SCHEMA_VERSION,
            source_hash: String::new(),
            model: None,
        },
    }
}

/// A creature written for one test.
pub fn test_creature(key: &str, power: i32, toughness: i32, abilities: Vec<Ability>) -> CardDef {
    let mut card = test_card(key, "Creature", vec![CardType::Creature], abilities);
    card.printed.power = Some(power.to_string());
    card.printed.toughness = Some(toughness.to_string());
    card
}

/// An instant written for one test: what it asks for, and what it does.
pub fn test_instant(
    key: &str,
    targets: Vec<carddsl::selector::TargetSpec>,
    effects: Vec<carddsl::effect::Effect>,
) -> CardDef {
    test_card(
        key,
        "Instant",
        vec![CardType::Instant],
        vec![Ability::Spell(carddsl::ability::SpellAbility {
            modal: None,
            text: String::new(),
            targets,
            additional_costs: Vec::new(),
            effects,
        })],
    )
}

/// "Target creature", the target spec half the rules corpus wants.
pub fn target_creature() -> carddsl::selector::TargetSpec {
    target_object(CardType::Creature)
}

/// "Target <type>", for the other half.
pub fn target_object(card_type: CardType) -> carddsl::selector::TargetSpec {
    carddsl::selector::TargetSpec::Object(carddsl::selector::ObjectTarget {
        up_to: None,
        selector: carddsl::selector::ObjectSelector { types: vec![card_type], ..selector() },
    })
}

/// The nth target of the ability being written.
pub fn target(index: u32) -> carddsl::selector::Ref {
    carddsl::selector::Ref::Target(carddsl::selector::TargetRef { index })
}

/// A literal amount, which is nearly every number a test writes.
pub fn amount(value: i32) -> carddsl::amount::Amount {
    carddsl::amount::Amount::Const(carddsl::amount::ConstAmount { value })
}

/// A triggered ability, with the two conditions left empty.
pub fn triggered(
    on: carddsl::trigger::TriggerEvent,
    effects: Vec<carddsl::effect::Effect>,
) -> Ability {
    Ability::Triggered(carddsl::ability::TriggeredAbility {
        modal: None,
        text: String::new(),
        on,
        condition: None,
        intervening_if: None,
        optional: false,
        first_time_each_turn: false,
        targets: Vec::new(),
        effects,
        zones: Vec::new(),
    })
}

/// A static ability with no condition on it.
pub fn statically(effect: carddsl::static_effect::StaticEffect) -> Ability {
    Ability::Static(carddsl::ability::StaticAbility {
        text: String::new(),
        effect,
        condition: None,
    })
}

/// Everything a selector could match, narrowed by the caller.
pub fn selector() -> carddsl::selector::ObjectSelector {
    carddsl::selector::ObjectSelector::default()
}

/// The `affects` of a static ability that applies to the card it is printed on.
pub fn affects_self() -> carddsl::selector::Affected {
    carddsl::selector::Affected::Object(carddsl::selector::AffectedObject {
        object: carddsl::selector::Ref::This,
    })
}
