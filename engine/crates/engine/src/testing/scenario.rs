//! Running one [`Scenario`]: build the board, play the moves, check the claims.
//!
//! ```text
//! run_scenario(cards, scenario) -> ScenarioResult { passed, failures }
//! ```
//!
//! # Three stages, and why they are separate
//!
//! **Setup** builds the [`GameState`] directly. A scenario about lifelink should
//! not have to cast six creatures to get a board, so permanents are placed with
//! [`GameState::add_object`] and settled in as if they had been there since
//! before the game. The one thing setup does *not* fake is the turn: it reaches
//! the requested step by passing priority, because the steps a game can actually
//! be in — and the turn-based actions that got it there — are the engine's to
//! decide and not a test's to assert.
//!
//! **Steps** are moves, not decisions. `cast` names a card and its targets; the
//! runner turns that into the four or five questions CR 601 makes the engine
//! ask. Everything the scenario did not mention is answered by
//! [`super::auto_answer`], and a question it has no forced answer for stops the
//! run with a message naming the question and the step it happened during. That
//! is the whole point: a scenario that silently had a target chosen for it would
//! pass while testing something else.
//!
//! **Expectations** are all checked, against the state the steps left behind, so
//! one run reports every way a card is wrong rather than the first.
//!
//! # Naming
//!
//! A setup entry may carry a `label`, and steps and expectations use it.
//! Without one, a card key works while there is exactly one object of that card;
//! two is an error that says so, because "the Forest" is not a thing when there
//! are four of them.

use std::collections::BTreeMap;
use std::fmt;

use carddsl::scenario::{
    AttackStep, BlockStep, CardPlacement, CastStep, DecideStep, Expectation, Phase, PlayerSetup,
    Scenario, Seat, Setup, Step as ScenarioStep,
};
use serde::{Deserialize, Serialize};

use crate::advance::{DeckConfig, GameConfig, advance, new_game};
use crate::decision::{Choice, Decision, DecisionRequest, card_id, player_choice_id, player_in_id};
use crate::layers::characteristics;
use crate::state::{
    CardIndex, CardKey, GameResult, GameRules, GameState, ObjectId, PlayerId, Step, Zone,
};

/// How many calls the runner will make before it decides the game is stuck.
///
/// A scenario that cannot get where it is going is a failure with a message, not
/// a test run that never ends.
const PATIENCE: usize = 500;

/// How deep a library a player gets when the scenario does not say.
const FILLER_LIBRARY: usize = 40;

/// What running a scenario came to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioResult {
    /// The scenario's own name, so a report reads without the input next to it.
    pub name: String,
    /// Whether every expectation held and every step ran.
    pub passed: bool,
    /// Everything that went wrong, in the order it was found.
    pub failures: Vec<Failure>,
}

impl ScenarioResult {
    /// A result that failed before it could get started.
    fn refused(name: &str, at: &str, message: String) -> Self {
        Self {
            name: name.to_owned(),
            passed: false,
            failures: vec![Failure { at: at.to_owned(), message }],
        }
    }
}

/// One thing that went wrong, and where.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    /// Where it happened: `setup`, `steps[2] (cast)`, or `expect[0] (life)`.
    pub at: String,
    /// What went wrong, in a sentence.
    pub message: String,
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.at, self.message)
    }
}

/// Build the board, play the steps, and check every expectation.
///
/// Never panics on a bad scenario and never returns `Err`: a scenario that does
/// not make sense is a failed scenario with a message, because the caller is a
/// test report or a compiler loop, and both want the reason rather than an
/// exception.
#[must_use]
pub fn run_scenario(cards: &CardIndex, scenario: &Scenario) -> ScenarioResult {
    let mut runner = match Runner::new(cards, scenario) {
        Ok(runner) => runner,
        Err(message) => return ScenarioResult::refused(&scenario.name, "setup", message),
    };

    let mut failures = Vec::new();
    for (index, step) in scenario.steps.iter().enumerate() {
        if let Err(message) = runner.step(step) {
            failures.push(Failure { at: format!("steps[{index}] ({})", step.kind()), message });
            // The board is no longer the one the rest of the scenario was
            // written against, so going on would only produce noise.
            break;
        }
    }
    if failures.is_empty() {
        for (index, expectation) in scenario.expect.iter().enumerate() {
            if let Err(message) = runner.check(expectation) {
                let at = format!("expect[{index}] ({})", expectation.kind());
                failures.push(Failure { at, message });
            }
        }
    }

    ScenarioResult { name: scenario.name.clone(), passed: failures.is_empty(), failures }
}

/// A scenario in flight: the game, and what the scenario calls things.
struct Runner<'a> {
    cards: &'a CardIndex,
    state: GameState,
    /// Label to object, filled in by the setup.
    labels: BTreeMap<String, ObjectId>,
}

impl<'a> Runner<'a> {
    /// Build the board a scenario asks for.
    fn new(cards: &'a CardIndex, scenario: &Scenario) -> Result<Self, String> {
        let setup = &scenario.setup;
        if setup.players.len() < 2 {
            return Err(format!("a game needs two seats; this setup has {}", setup.players.len()));
        }

        let state = open_game(cards, scenario)?;
        let mut runner = Self { cards, state, labels: BTreeMap::new() };
        runner.deal_hands()?;

        for (seat, player) in setup.players.iter().enumerate() {
            let id = PlayerId(u8::try_from(seat).unwrap_or(u8::MAX));
            runner.place(id, player)?;
        }
        runner.set_turn(setup)?;
        Ok(runner)
    }

    /// Keep every opening hand, so the game is under way before anything is put
    /// on the board.
    ///
    /// The hands are empty — the runner sets `startingHandSize` to zero and the
    /// scenario says what is in hand — so keeping is the only answer there is.
    fn deal_hands(&mut self) -> Result<(), String> {
        for _ in 0..PATIENCE {
            if self.state.mulligan.is_none() {
                return Ok(());
            }
            self.pump()?;
        }
        Err("the opening hands never finished being dealt".to_owned())
    }

    /// Put one player's cards where the scenario says they are.
    fn place(&mut self, player: PlayerId, setup: &PlayerSetup) -> Result<(), String> {
        if let Some(life) = setup.life {
            self.state.player_mut(player).life = life;
        }
        for placement in &setup.hand {
            self.add(player, placement, Zone::Hand)?;
        }
        for placement in &setup.battlefield {
            self.add(player, placement, Zone::Battlefield)?;
        }
        for placement in &setup.graveyard {
            self.add(player, placement, Zone::Graveyard)?;
        }
        // Top first, so the scenario reads the way a library is drawn from: each
        // card goes above the filler the game was opened with.
        for (index, placement) in setup.library.iter().enumerate() {
            let id = self.add(player, placement, Zone::Library)?;
            let library = &mut self.state.player_mut(player).library;
            library.pop();
            library.insert(index.min(library.len()), id);
        }
        Ok(())
    }

    /// Put one card into a zone, with everything the placement says about it.
    fn add(
        &mut self,
        player: PlayerId,
        placement: &CardPlacement,
        zone: Zone,
    ) -> Result<ObjectId, String> {
        if !self.cards.contains_key(&placement.card) {
            return Err(format!("no card `{}` is loaded", placement.card));
        }
        let id = self.state.add_object(placement.card.clone(), player, zone, placement.token);
        let turn = self.state.turn.number;
        let object = self.state.object_mut(id);
        object.tapped = placement.tapped;
        // Zero is "before the game", which is what makes a placed creature able
        // to attack: it is not the turn number of any turn that was played.
        let arrived = if placement.summoning_sick { turn } else { 0 };
        object.entered_turn = (zone == Zone::Battlefield).then_some(arrived);
        for counter in &placement.counters {
            if counter.count < 0 {
                return Err(format!(
                    "`{}` cannot start with {} {:?} counters",
                    placement.card, counter.count, counter.counter
                ));
            }
            object
                .counters
                .push(crate::state::CounterStack { kind: counter.counter, count: counter.count });
        }

        if let Some(label) = &placement.label {
            if self.labels.insert(label.clone(), id).is_some() {
                return Err(format!("two cards are labelled `{label}`"));
            }
        }
        if let Some(host) = &placement.attached_to {
            let host = self.object_named(host)?;
            // Through the engine's own `attach`, and not by writing the two
            // references here: a board built by a second code path would be one
            // where nothing that hangs off attachment ever applied.
            crate::attach::attach(self.cards, &mut self.state, &mut Vec::new(), id, host);
        }
        Ok(id)
    }

    /// Get the game to the turn and step the scenario starts in.
    fn set_turn(&mut self, setup: &Setup) -> Result<(), String> {
        // The turn *number* is a counter and setting it is harmless. The turn's
        // *step* is not: the engine got to one by taking turn-based actions, so
        // the runner passes priority to move on rather than assigning it.
        if let Some(turn) = setup.turn {
            self.state.turn.number = turn;
        }
        // The board changed behind the engine's back, so the options it worked
        // out before are stale; dropping the question makes it ask again.
        self.state.pending = None;
        let Some(phase) = setup.phase else { return self.drive_to_step(Step::PrecombatMain) };
        self.drive_to_step(step_of(phase))
    }

    /// Play one move.
    fn step(&mut self, step: &ScenarioStep) -> Result<(), String> {
        match step {
            ScenarioStep::Cast(it) => self.cast(it),
            ScenarioStep::Activate(it) => {
                let object = self.object_named(&it.card)?;
                let id = crate::decision::activate_id(object, it.ability as usize);
                self.take_action(&id)?;
                self.finish_announcing(&it.modes, &it.targets, None, false)
            }
            ScenarioStep::PlayLand(it) => {
                let object = self.object_named(&it.card)?;
                self.take_action(&crate::decision::land_id(object))
            }
            ScenarioStep::Pass => self.pump(),
            ScenarioStep::PassUntil(it) => self.drive_to_step(step_of(it.phase)),
            ScenarioStep::Attack(it) => self.attack(it),
            ScenarioStep::Block(it) => self.block(it),
            ScenarioStep::Decide(it) => self.decide(it),
            ScenarioStep::ResolveStack => self.resolve_stack(),
            ScenarioStep::EndTurn => self.end_turn(),
        }
    }

    /// Cast a spell, and answer everything CR 601 asks on the way.
    fn cast(&mut self, step: &CastStep) -> Result<(), String> {
        let object = self.object_named(&step.card)?;
        self.take_action(&crate::decision::cast_id(object))?;
        self.finish_announcing(&step.modes, &step.targets, step.x, step.kicked)
    }

    /// Answer the questions between announcing a spell and it being on the stack.
    ///
    /// Modes, targets, `{X}` and an optional additional cost, in whatever order
    /// the engine asks for them; paying the mana is [`super::auto_answer`]'s,
    /// because which lands pay a cost is arithmetic and not a choice a test is
    /// about.
    fn finish_announcing(
        &mut self,
        modes: &[u32],
        targets: &[String],
        x: Option<u32>,
        kicked: bool,
    ) -> Result<(), String> {
        for _ in 0..PATIENCE {
            let answer = match self.request() {
                Some(DecisionRequest::ChooseMode(request)) => {
                    // A step that names no modes leaves the question to a
                    // `decide` step: it may be a cost's choice ("sacrifice a
                    // creature or pay {3}{B}") rather than the spell's modes.
                    if modes.is_empty() {
                        return Ok(());
                    }
                    let ids = modes
                        .iter()
                        .map(|mode| {
                            self.choice_named(
                                &crate::cast::mode_id(*mode as usize),
                                &request.options,
                            )
                        })
                        .collect::<Result<Vec<_>, _>>()?;
                    Decision::ChooseMode(crate::decision::IdsDecision { ids })
                }
                Some(DecisionRequest::ChooseTargets(request)) => {
                    let index = request.index as usize;
                    // An "up to" slot the step names nothing for is for a
                    // `decide` step to fill, with as many as it likes.
                    if crate::cast::is_up_to(request) && targets.get(index).is_none() {
                        return Ok(());
                    }
                    let wanted = targets.get(index).ok_or_else(|| {
                        format!(
                            "the spell asks for target {index} and the step names {} target(s)",
                            targets.len()
                        )
                    })?;
                    Decision::choose_targets(&[self.choice_named(wanted, &request.legal)?])
                }
                Some(DecisionRequest::ChooseX(_)) => {
                    let value = x.ok_or("the spell asks for {X} and the step does not say")?;
                    Decision::choose_x(value)
                }
                Some(DecisionRequest::PayAdditional(request)) => {
                    let ids: Vec<String> = match (kicked, request.options.first()) {
                        (true, Some(option)) => vec![option.id.clone()],
                        (true, None) => {
                            return Err("the step kicks a spell with no additional cost".to_owned());
                        }
                        (false, _) => Vec::new(),
                    };
                    Decision::PayAdditional(crate::decision::IdsDecision { ids })
                }
                // Everything else is either the spell being finished or a
                // question the scenario has to answer itself.
                _ => return Ok(()),
            };
            self.answer(answer)?;
        }
        Err("the spell was never finished being cast".to_owned())
    }

    /// Declare attackers.
    fn attack(&mut self, step: &AttackStep) -> Result<(), String> {
        self.drive_to_kind("declareAttackers")?;
        let mut attacks = Vec::new();
        for declaration in &step.attackers {
            let attacker = self.object_named(&declaration.attacker)?;
            attacks.push((attacker, self.seat(declaration.defender)?));
        }
        self.answer(Decision::declare_attackers(&attacks))
    }

    /// Declare blockers.
    fn block(&mut self, step: &BlockStep) -> Result<(), String> {
        self.drive_to_kind("declareBlockers")?;
        let mut blocks = Vec::new();
        for declaration in &step.blocks {
            let blocker = self.object_named(&declaration.blocker)?;
            blocks.push((blocker, self.object_named(&declaration.attacker)?));
        }
        self.answer(Decision::declare_blockers(&blocks))
    }

    /// Answer whatever is pending, by hand.
    fn decide(&mut self, step: &DecideStep) -> Result<(), String> {
        let request = self
            .request()
            .ok_or_else(|| {
                format!("the game is asking nothing, and the step answers `{}`", step.decision)
            })?
            .clone();
        if request.kind() != step.decision {
            return Err(format!(
                "the step answers `{}` and the game asked for `{}`",
                step.decision,
                request.kind()
            ));
        }
        let answer = self.answer_by_hand(&request, step)?;
        self.answer(answer)
    }

    /// Build the decision a `decide` step describes.
    fn answer_by_hand(
        &self,
        request: &DecisionRequest,
        step: &DecideStep,
    ) -> Result<Decision, String> {
        let ids = |choices: &[Choice]| -> Result<Vec<String>, String> {
            step.ids.iter().map(|name| self.choice_named(name, choices)).collect()
        };
        match request {
            DecisionRequest::Priority(it) => {
                let option = step.option.as_deref().ok_or("a priority step needs an `option`")?;
                let offered = it.options.iter().any(|choice| choice.id == option);
                if !offered {
                    return Err(format!("`{option}` is not on offer"));
                }
                Ok(Decision::priority(option))
            }
            DecisionRequest::Mulligan(_) => Ok(Decision::mulligan(
                step.option.as_deref().ok_or("a mulligan step needs an `option`")?,
            )),
            DecisionRequest::ChooseTargets(it) => Ok(Decision::choose_targets(&ids(&it.legal)?)),
            DecisionRequest::ChooseMode(it) => {
                Ok(Decision::ChooseMode(crate::decision::IdsDecision { ids: ids(&it.options)? }))
            }
            DecisionRequest::ChooseCards(it) => Ok(Decision::choose_cards(&ids(&it.choices)?)),
            DecisionRequest::BottomCards(it) => Ok(Decision::bottom_cards(&ids(&it.choices)?)),
            DecisionRequest::OrderTriggers(it) => {
                Ok(Decision::OrderTriggers(crate::decision::IdsDecision {
                    ids: ids(&it.triggers)?,
                }))
            }
            DecisionRequest::PayAdditional(it) => {
                Ok(Decision::PayAdditional(crate::decision::IdsDecision { ids: ids(&it.options)? }))
            }
            DecisionRequest::PayMana(it) => Ok(Decision::pay_mana(&ids(&it.options)?)),
            DecisionRequest::ChooseX(_) => {
                Ok(Decision::choose_x(step.value.ok_or("a chooseX step needs a `value`")?))
            }
            DecisionRequest::YesNo(_) => Ok(Decision::YesNo(crate::decision::YesNoDecision {
                yes: step.yes.ok_or("a yesNo step needs a `yes`")?,
            })),
            DecisionRequest::AssignCombatDamage(it) => {
                let choices: Vec<Choice> = it
                    .blockers
                    .iter()
                    .map(|option| option.object.clone())
                    .chain(it.trample_to.clone())
                    .collect();
                let mut assignments = Vec::new();
                for share in &step.assign {
                    assignments.push((self.choice_named(&share.object, &choices)?, share.amount));
                }
                Ok(Decision::assign_combat_damage(&assignments))
            }
            DecisionRequest::ArrangeCards(it) => {
                // The named cards go to the bottom (or the graveyard, for surveil); the engine
                // keeps every unnamed card on top in the order it was looked at, so an empty
                // `ids` means "leave them as they are".
                Ok(Decision::ArrangeCards(crate::decision::ArrangeCardsDecision {
                    top: Vec::new(),
                    rest: ids(&it.cards)?,
                }))
            }
            DecisionRequest::DeclareAttackers(_) | DecisionRequest::DeclareBlockers(_) => {
                Err("use the `attack` and `block` steps for combat".to_owned())
            }
        }
    }

    /// Pass until the stack is empty, which is how a spell gets to resolve.
    fn resolve_stack(&mut self) -> Result<(), String> {
        for _ in 0..PATIENCE {
            if self.state.is_over() || self.state.zones.stack.is_empty() {
                return Ok(());
            }
            self.pump()?;
        }
        Err("the stack never emptied".to_owned())
    }

    /// Play on until the next turn's precombat main phase.
    fn end_turn(&mut self) -> Result<(), String> {
        let until = self.state.turn.number + 1;
        for _ in 0..PATIENCE {
            if self.state.is_over() {
                return Ok(());
            }
            let there = self.state.turn.number >= until && self.state.turn.step.is_main();
            if there && self.state.pending.is_some() {
                return Ok(());
            }
            self.pump()?;
        }
        Err("the turn never ended".to_owned())
    }

    /// Pass priority until the game offers this option, then take it.
    fn take_action(&mut self, id: &str) -> Result<(), String> {
        for _ in 0..PATIENCE {
            let offered = match self.request() {
                Some(DecisionRequest::Priority(request)) => {
                    request.options.iter().any(|option| option.id == id)
                }
                _ => false,
            };
            if offered {
                return self.answer(Decision::priority(id));
            }
            if self.state.is_over() {
                return Err(format!("the game ended before `{id}` was on offer"));
            }
            self.pump()?;
        }
        Err(format!("`{id}` was never on offer"))
    }

    /// Answer everything until the game is in this step and asking something.
    fn drive_to_step(&mut self, step: Step) -> Result<(), String> {
        for _ in 0..PATIENCE {
            if self.state.turn.step == step && self.state.pending.is_some() {
                return Ok(());
            }
            if self.state.is_over() {
                return Err(format!("the game ended before the {step:?} step"));
            }
            self.pump()?;
        }
        Err(format!(
            "the game never reached the {step:?} step; it is in {:?} on turn {}",
            self.state.turn.step, self.state.turn.number
        ))
    }

    /// Answer everything until the game asks this kind of question.
    fn drive_to_kind(&mut self, kind: &str) -> Result<(), String> {
        for _ in 0..PATIENCE {
            if self.request().is_some_and(|request| request.kind() == kind) {
                return Ok(());
            }
            if self.state.is_over() {
                return Err(format!("the game ended before it asked for {kind}"));
            }
            self.pump()?;
        }
        Err(format!("the game never asked for {kind}"))
    }

    /// Take the game one call further, answering whatever it asks if the answer
    /// is forced.
    ///
    /// This is where an unscripted choice stops the run. The message names the
    /// question, who was asked and what it was about, because "unexpected
    /// decision" on its own sends the reader back to the engine to find out
    /// which one.
    fn pump(&mut self) -> Result<(), String> {
        let answer = match self.request() {
            None => None,
            Some(request) => Some(super::auto_answer(request).ok_or_else(|| {
                format!(
                    "the game asked seat {} for `{}` and the scenario has no answer for it; \
                     add a `decide` step",
                    request.player().0,
                    request.kind()
                )
            })?),
        };
        self.answer_maybe(answer)
    }

    /// Answer the pending question.
    fn answer(&mut self, decision: Decision) -> Result<(), String> {
        self.answer_maybe(Some(decision))
    }

    /// One call to [`advance`], moving the state through it.
    ///
    /// `advance` takes the game by value, which is the engine's whole ownership
    /// story; a `&mut self` method cannot give away a field it borrows, so the
    /// game is swapped out for the length of the call. Nothing can observe the
    /// hole, and an `Err` is reported rather than losing the game, because the
    /// state that produced it is not what the next step needs anyway.
    fn answer_maybe(&mut self, decision: Option<Decision>) -> Result<(), String> {
        let kind = decision.as_ref().map_or("nothing", Decision::kind);
        let state = std::mem::replace(&mut self.state, placeholder());
        match advance(self.cards, state, decision) {
            Ok(step) => {
                self.state = step.state;
                Ok(())
            }
            Err(error) => Err(format!("the engine refused `{kind}`: {error}")),
        }
    }

    /// The question the game is waiting on, if any.
    fn request(&self) -> Option<&DecisionRequest> {
        self.state.pending.as_ref().map(|pending| &pending.request)
    }

    /// The object a scenario calls this: a label, or a card key there is one of.
    fn object_named(&self, name: &str) -> Result<ObjectId, String> {
        if let Some(id) = self.labels.get(name) {
            return Ok(*id);
        }
        let mut found = self
            .state
            .objects
            .iter()
            .filter(|object| object.card == *name && self.state.is_somewhere(object.id));
        match (found.next(), found.next()) {
            (Some(object), None) => Ok(object.id),
            (Some(_), Some(_)) => Err(format!(
                "`{name}` is more than one object; give the one you mean a `label` in the setup"
            )),
            (None, _) => Err(format!("nothing in this game is called `{name}`")),
        }
    }

    /// The option id a scenario's name picks out of a list of choices.
    ///
    /// A `player:<seat>` passes straight through; anything else is an object,
    /// named the way [`Runner::object_named`] names one. Checking it against the
    /// list the engine offered is what turns "target the bear" into an error
    /// when the bear was not a legal target, rather than into a refusal from the
    /// engine three lines later.
    fn choice_named(&self, name: &str, choices: &[Choice]) -> Result<String, String> {
        // An id the engine offered verbatim — `mode:1` — names itself; only a
        // label or a seat needs translating into one.
        if choices.iter().any(|choice| choice.id == name) {
            return Ok(name.to_owned());
        }
        let wanted = self.id_named(name)?;
        if choices.iter().any(|choice| choice.id == wanted) {
            return Ok(wanted);
        }
        let offered: Vec<&str> = choices.iter().map(|choice| choice.text.as_str()).collect();
        Err(format!("`{name}` is not one of the choices on offer: {offered:?}"))
    }

    /// The seat a scenario names, checked against the game.
    fn seat(&self, seat: Seat) -> Result<PlayerId, String> {
        let player = PlayerId(seat.0);
        if player.index() < self.state.players.len() {
            return Ok(player);
        }
        Err(format!("there is no seat {}", seat.0))
    }

    /// Check one expectation against the board the steps left behind.
    fn check(&self, expectation: &Expectation) -> Result<(), String> {
        match expectation {
            Expectation::Zone(it) => {
                let id = self.object_named(&it.card)?;
                let object = self.state.object(id);
                let actual = self.state.is_somewhere(id).then_some(object.zone);
                expect(&it.zone, &actual, "zone")
            }
            Expectation::Life(it) => {
                let player = self.seat(it.player)?;
                expect(&it.value, &self.state.player(player).life, "life")
            }
            Expectation::Pt(it) => {
                let (power, toughness) = self.pt(&it.card)?;
                expect(&(it.power, it.toughness), &(power, toughness), "power/toughness")
            }
            Expectation::Counters(it) => {
                let id = self.object_named(&it.card)?;
                expect(&it.count, &self.state.object(id).counters(it.counter), "counters")
            }
            Expectation::Tapped(it) => {
                let id = self.object_named(&it.card)?;
                expect(&it.tapped, &self.state.object(id).tapped, "tapped")
            }
            Expectation::HasKeyword(it) => {
                let id = self.object_named(&it.card)?;
                let it_has = characteristics(self.cards, &self.state, id)
                    .map_err(|error| error.to_string())?
                    .has(&it.keyword);
                expect(&it.has, &it_has, "keyword")
            }
            Expectation::Tokens(it) => {
                let player = self.seat(it.player)?;
                let count = self
                    .state
                    .zones
                    .battlefield
                    .iter()
                    .map(|id| self.state.object(*id))
                    .filter(|object| object.token && object.controller == player)
                    .filter(|object| it.token.as_ref().is_none_or(|key| object.card == *key))
                    .count();
                expect(&(it.count as usize), &count, "tokens")
            }
            Expectation::HandSize(it) => {
                let player = self.seat(it.player)?;
                expect(&(it.count as usize), &self.state.player(player).hand.len(), "hand size")
            }
            Expectation::StackEmpty => {
                expect(&true, &self.state.zones.stack.is_empty(), "an empty stack")
            }
            Expectation::Winner(it) => {
                let winner = match &self.state.result {
                    Some(GameResult::Winner { player, .. }) => Some(Seat(player.0)),
                    Some(GameResult::Draw { .. }) => None,
                    None => return Err("the game is not over".to_owned()),
                };
                expect(&it.player, &winner, "winner")
            }
            Expectation::CanAttack(it) => self.can_attack(it),
            Expectation::CanBlock(it) => self.can_block(it),
            Expectation::LegalTargets(it) => self.legal_targets(it),
        }
    }

    /// Whether a creature is on offer as an attacker, per the pending question.
    fn can_attack(&self, it: &carddsl::scenario::CanAttackExpectation) -> Result<(), String> {
        let id = self.object_named(&it.card)?;
        let Some(DecisionRequest::DeclareAttackers(request)) = self.request() else {
            return Err("canAttack reads the declare-attackers question, and the game is not \
                        asking it; get there with a `passUntil` step"
                .to_owned());
        };
        let wanted = card_id(id);
        let offered = request.candidates.iter().any(|option| option.attacker.id == wanted);
        expect(&it.can, &offered, "whether it may attack")
    }

    /// The same for blocking, which is a question about a pair.
    fn can_block(&self, it: &carddsl::scenario::CanBlockExpectation) -> Result<(), String> {
        let id = self.object_named(&it.card)?;
        let attacker = self.object_named(&it.attacker)?;
        let Some(DecisionRequest::DeclareBlockers(request)) = self.request() else {
            return Err("canBlock reads the declare-blockers question, and the game is not \
                        asking it; get there with an `attack` step"
                .to_owned());
        };
        let wanted = card_id(id);
        let attacking = card_id(attacker);
        let offered = request
            .attackers
            .iter()
            .filter(|option| option.attacker.id == attacking)
            .any(|option| option.blockers.iter().any(|it| it.id == wanted));
        expect(&it.can, &offered, "whether it may block")
    }

    /// Everything the pending targeting question is offering, exhaustively.
    fn legal_targets(&self, it: &carddsl::scenario::LegalTargetsExpectation) -> Result<(), String> {
        let Some(DecisionRequest::ChooseTargets(request)) = self.request() else {
            return Err("legalTargets reads the targeting question, and the game is not asking \
                        one; cast the spell without naming its targets first"
                .to_owned());
        };
        let mut wanted: Vec<String> =
            it.targets.iter().map(|name| self.id_named(name)).collect::<Result<_, _>>()?;
        let mut offered: Vec<String> =
            request.legal.iter().map(|choice| choice.id.clone()).collect();
        wanted.sort();
        offered.sort();
        expect(&wanted, &offered, "the legal targets")
    }

    /// The option id of something a scenario names, without checking a list.
    fn id_named(&self, name: &str) -> Result<String, String> {
        Ok(match player_in_id(name) {
            Some(player) => player_choice_id(player),
            None => card_id(self.object_named(name)?),
        })
    }

    /// A creature's power and toughness after layers.
    fn pt(&self, name: &str) -> Result<(i32, i32), String> {
        let id = self.object_named(name)?;
        let it = characteristics(self.cards, &self.state, id).map_err(|it| it.to_string())?;
        Ok((it.power, it.toughness))
    }
}

/// Open the game a scenario is played in.
///
/// One filler card fills out a library the scenario did not describe, so that a
/// test about lifelink does not lose to decking on turn three. Which card it is
/// does not matter and is therefore not chosen at random: the first key in the
/// index, in sorted order, so two runs of the same scenario are the same game.
fn open_game(cards: &CardIndex, scenario: &Scenario) -> Result<GameState, String> {
    let filler: CardKey =
        cards.keys().min().ok_or("no cards are loaded, so there is nothing to play with")?.clone();
    let decks = scenario
        .setup
        .players
        .iter()
        .enumerate()
        .map(|(seat, _)| DeckConfig {
            name: format!("seat {seat}"),
            cards: vec![filler.clone(); FILLER_LIBRARY],
        })
        .collect();
    let active = scenario.setup.active.unwrap_or(Seat(0));
    Ok(new_game(
        cards,
        GameConfig {
            // The name, so the same scenario is the same game every time and two
            // scenarios do not share one.
            seed: scenario.name.clone(),
            decks,
            starting_player: Some(PlayerId(active.0)),
            rules: GameRules {
                // The scenario says what is in hand; a dealt one would be a
                // board the test did not ask for.
                starting_hand_size: 0,
                turn_limit: Some(40),
                ..GameRules::default()
            },
        },
    ))
}

/// The engine's step a scenario's phase names.
///
/// The exhaustive `match` is the point: `carddsl` cannot name [`Step`], so this
/// is the only thing holding the two lists together, and it stops compiling if
/// either of them moves.
const fn step_of(phase: Phase) -> Step {
    match phase {
        Phase::Untap => Step::Untap,
        Phase::Upkeep => Step::Upkeep,
        Phase::Draw => Step::Draw,
        Phase::PrecombatMain => Step::PrecombatMain,
        Phase::BeginningOfCombat => Step::BeginningOfCombat,
        Phase::DeclareAttackers => Step::DeclareAttackers,
        Phase::DeclareBlockers => Step::DeclareBlockers,
        Phase::FirstStrikeDamage => Step::FirstStrikeDamage,
        Phase::CombatDamage => Step::CombatDamage,
        Phase::EndOfCombat => Step::EndOfCombat,
        Phase::PostcombatMain => Step::PostcombatMain,
        Phase::EndStep => Step::EndStep,
        Phase::Cleanup => Step::Cleanup,
    }
}

/// Compare what was expected with what happened, and say both when they differ.
fn expect<T: PartialEq + fmt::Debug>(wanted: &T, got: &T, what: &str) -> Result<(), String> {
    if wanted == got {
        return Ok(());
    }
    Err(format!("expected {what} {wanted:?}, got {got:?}"))
}

/// A game to leave behind while the real one is being advanced.
fn placeholder() -> GameState {
    new_game(
        &CardIndex::new(),
        GameConfig {
            seed: String::new(),
            decks: Vec::new(),
            starting_player: Some(PlayerId(0)),
            rules: GameRules::default(),
        },
    )
}
