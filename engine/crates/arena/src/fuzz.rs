//! The safety net: thousands of random games, and twelve things that must never
//! stop being true.
//!
//! A rules engine has no oracle. Nobody can say what the right answer to turn 14
//! of a random game is, so the fuzzer does not check answers — it checks
//! **invariants**: statements about the shape of a [`GameState`] that hold after
//! every single call to [`engine::advance`], whatever the pilots did. A random
//! pilot is what drives it, because a random pilot walks into the corners a
//! careful one steers around: blocking a 4/4 with a 1/1, Lightning Striking its
//! own creature, attacking into three untapped blockers.
//!
//! # The invariants, and what each one catches
//!
//! | # | Invariant | The bug it catches |
//! | --- | --- | --- |
//! | 1 | object conservation: no card appears or disappears, only tokens and abilities are new | a zone move that copies instead of moving |
//! | 2 | every object is in exactly one zone list, and its `zone` field agrees | a zone move that forgets one of the two lists |
//! | 3 | nothing tapped is off the battlefield | tapping something on the stack, or a stale tap surviving a zone change |
//! | 4 | every stack object's source is still an object, live or as LKI | an ability outliving its permanent and dangling |
//! | 5 | mana pools are empty across a step boundary | CR 500.4 not running, i.e. free mana |
//! | 6 | `frames` is empty whenever `pending` is `None` | a resolution parked with nobody to resume it |
//! | 7 | `version` never goes backwards, and moves whenever an event does | a mutation that skipped `events::emit` |
//! | 8 | `view_for(P1)` names nothing in a hidden zone, past what its own scry, search or pile separation shows it and the library top a static lets it see | the redaction leaking a hand or a library |
//! | 9 | `advance(round-trip(state)) == advance(state)` | state that lives outside serde, so replays drift |
//! | 10 | the game ends, and within the turn limit | a loop with no exit |
//! | 11 | nothing panics | all of Rust's own |
//! | 12 | every plan a `payMana` request offers is a payment the engine takes | a plan the solver proposed and the payer refuses, so a pilot copying it is refused |
//!
//! Number 9 is the expensive one — it serialises, deserialises and runs the
//! whole call a second time — and it is also the one that protects every replay
//! and every bridge restart, so it runs on every transition rather than on a
//! sample.
//!
//! # Rust idiom this module leans on: `catch_unwind` at the edge
//!
//! A panic in the engine is a failure, not a crash of the fuzzer: [`fuzz_seed`]
//! catches it, attaches the seed and carries on to the next one, so a thousand
//! seeds produce a list of failures rather than one stack trace. `AssertUnwindSafe`
//! is honest here — the closure owns everything it touches, and nothing is
//! observed after the unwind except the message.

use std::collections::{BTreeMap, BTreeSet};
use std::panic::{AssertUnwindSafe, catch_unwind};

use engine::advance::{DeckConfig, advance};
use engine::decision::{ChoosePurpose, DecisionRequest};
use engine::state::{CardIndex, GameState, ObjectId, PlayerId, Zone};
use engine::view::HandView;
use engine::view_for;
use serde::{Deserialize, Serialize};

use crate::run::{GameOutcome, GameRecord, PilotKind, Transition, arena_rules, run_game_watching};

/// The turn a fuzz game is called a draw on.
///
/// `docs/plan.md` § Verification says 150, which is far past anything two
/// sixty-card decks do on their own and near enough that a game that never ends
/// fails in seconds.
pub const TURN_LIMIT: u32 = 150;

/// Why one seed failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FuzzFailure {
    /// The seed, which is all anybody needs to reproduce it.
    pub seed: String,
    /// The decks that were being played, by name.
    pub decks: Vec<String>,
    /// What went wrong: an invariant, an engine error, or a panic.
    pub problem: String,
}

impl std::fmt::Display for FuzzFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "seed `{}` ({}): {}", self.seed, self.decks.join(" vs "), self.problem)
    }
}

/// What a whole fuzz run found.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FuzzReport {
    /// How many games were played.
    pub games: usize,
    /// How many decisions the pilots made, over all of them.
    pub decisions: usize,
    /// How many turns were played, over all of them.
    pub turns: u32,
    /// How many ended each way, by reason.
    pub endings: BTreeMap<String, usize>,
    /// Everything that failed. Empty is the only acceptable value.
    pub failures: Vec<FuzzFailure>,
}

impl FuzzReport {
    /// Fold one finished game into the report.
    fn record(&mut self, record: &GameRecord) {
        self.games += 1;
        self.decisions += record.decisions.len();
        self.turns += record.result.turns;
        *self.endings.entry(ending_of(&record.result)).or_default() += 1;
    }

    /// Fold another report into this one.
    fn absorb(&mut self, other: Self) {
        self.games += other.games;
        self.decisions += other.decisions;
        self.turns += other.turns;
        for (ending, count) in other.endings {
            *self.endings.entry(ending).or_default() += count;
        }
        self.failures.extend(other.failures);
    }
}

/// Play `seeds` games over every ordered pair of these decks, on one thread.
///
/// Seeds are `"<label>-<n>"` so a failure names something that can be typed back
/// in. Deck pairs rotate rather than being drawn at random: with three decks and
/// a thousand seeds, every pairing gets the same number of games, which a random
/// draw only gets to eventually.
#[must_use]
pub fn fuzz(cards: &CardIndex, decks: &[DeckConfig], label: &str, seeds: usize) -> FuzzReport {
    fuzz_range(cards, &deck_pairs(decks), label, 0..seeds, &PilotKind::Random)
}

/// The same, with the seed range split across `threads` worker threads.
///
/// A fuzz run is the one place in this crate where parallelism is free: seed
/// `n` shares nothing with seed `n + 1` except the [`CardIndex`], which is
/// immutable and therefore `Sync`, so `thread::scope` can hand every worker a
/// `&CardIndex` and Rust checks the rest. Each worker returns its own report and
/// they are merged, so **the result does not depend on the thread count** —
/// which is what keeps a failing seed reproducible with `--threads 1`.
///
/// `std::thread` rather than rayon on purpose: the rayon fan-out belongs to the
/// match runner (MTG-35), and a fuzz run does not need a work-stealing pool to
/// divide a range of integers in equal parts.
///
/// `pilot` flies both seats. The random one is the fuzzer's own; any other is
/// the invariants held up against a pilot that plays like somebody — the
/// policy pilot's "legal games" claim is this run with `--pilot policy`.
#[must_use]
pub fn fuzz_on(
    cards: &CardIndex,
    decks: &[DeckConfig],
    label: &str,
    seeds: usize,
    threads: usize,
    pilot: &PilotKind,
) -> FuzzReport {
    let pairs = deck_pairs(decks);
    let threads = threads.clamp(1, seeds.max(1));
    let chunk = seeds.div_ceil(threads);
    let parts: Vec<FuzzReport> = std::thread::scope(|scope| {
        let workers: Vec<_> = (0..threads)
            .map(|worker| {
                let range = (worker * chunk).min(seeds)..((worker + 1) * chunk).min(seeds);
                let pairs = &pairs;
                scope.spawn(move || fuzz_range(cards, pairs, label, range, pilot))
            })
            .collect();
        workers
            .into_iter()
            // A worker that died took a whole range of seeds with it, and a
            // report short of a hundred games with no failure in it reads
            // exactly like a clean run. `fuzz_seed` catches the panics that are
            // the engine's; anything that gets past it is the fuzzer's own bug
            // and has to be loud.
            .map(|worker| worker.join().unwrap_or_else(|panic| std::panic::resume_unwind(panic)))
            .collect()
    });

    let mut report = FuzzReport::default();
    for part in parts {
        report.absorb(part);
    }
    report.failures.sort_by(|left, right| left.seed.cmp(&right.seed));
    report
}

/// Play one contiguous range of seeds.
fn fuzz_range(
    cards: &CardIndex,
    pairs: &[(DeckConfig, DeckConfig)],
    label: &str,
    seeds: std::ops::Range<usize>,
    pilot: &PilotKind,
) -> FuzzReport {
    let mut report = FuzzReport::default();
    if pairs.is_empty() {
        return report;
    }
    for index in seeds {
        let (left, right) = &pairs[index % pairs.len()];
        let seed = format!("{label}-{index}");
        match fuzz_seed_with(cards, vec![left.clone(), right.clone()], &seed, pilot) {
            Ok(record) => report.record(&record),
            Err(failure) => report.failures.push(failure),
        }
    }
    report
}

/// Play one seeded game with every invariant checked, and survive a panic.
///
/// # Errors
///
/// [`FuzzFailure`] for a broken invariant, an engine error, or a panic — all
/// three carrying the seed that produced them.
pub fn fuzz_seed(
    cards: &CardIndex,
    decks: Vec<DeckConfig>,
    seed: &str,
) -> Result<GameRecord, FuzzFailure> {
    fuzz_seed_with(cards, decks, seed, &PilotKind::Random)
}

/// The same, with `pilot` in both seats.
///
/// # Errors
///
/// As [`fuzz_seed`].
pub fn fuzz_seed_with(
    cards: &CardIndex,
    decks: Vec<DeckConfig>,
    seed: &str,
    pilot: &PilotKind,
) -> Result<GameRecord, FuzzFailure> {
    let names: Vec<String> = decks.iter().map(|it| it.name.clone()).collect();
    let failed =
        |problem: String| FuzzFailure { seed: seed.to_owned(), decks: names.clone(), problem };

    let played = catch_unwind(AssertUnwindSafe(|| {
        run_game_watching(
            cards,
            decks,
            seed,
            &mut [pilot.build(), pilot.build()],
            arena_rules(TURN_LIMIT),
            &mut |transition| invariants(cards, transition),
        )
    }));

    match played {
        Ok(Ok(record)) => {
            ended_in_time(&record.result).map_err(&failed)?;
            Ok(record)
        }
        Ok(Err(error)) => Err(failed(error.to_string())),
        Err(panic) => Err(failed(format!("panicked: {}", panic_message(&panic)))),
    }
}

/// Every ordered pair of distinct decks.
///
/// Ordered, because who is on the play is half of a game of Magic and the two
/// seats are not symmetric: seat zero skips its first draw (CR 103.7a).
#[must_use]
pub fn deck_pairs(decks: &[DeckConfig]) -> Vec<(DeckConfig, DeckConfig)> {
    let mut pairs = Vec::new();
    for (left, deck) in decks.iter().enumerate() {
        for (right, other) in decks.iter().enumerate() {
            if left != right {
                pairs.push((deck.clone(), other.clone()));
            }
        }
    }
    pairs
}

/// Everything that must be true after one call to [`engine::advance`].
///
/// # Errors
///
/// A sentence naming the invariant that broke and what it saw, which becomes the
/// body of a [`FuzzFailure`].
pub fn invariants(cards: &CardIndex, step: &Transition<'_>) -> Result<(), String> {
    conservation(step)?;
    zones_agree(step.after)?;
    nothing_tapped_off_the_battlefield(step.after)?;
    stack_sources_resolve(step.after)?;
    pools_empty_across_steps(step)?;
    frames_match_pending(step.after)?;
    version_moves_forward(step)?;
    nothing_hidden_is_visible(cards, step.after)?;
    a_round_trip_plays_the_same(cards, step)?;
    every_offered_payment_is_taken(cards, step.after)
}

/// 1. No card is created or destroyed; only tokens and abilities are new.
///
/// A delayed trigger is an ability too: it has no `ability` index to point at
/// because it *is* its program, so a stack object with a program counts.
fn conservation(step: &Transition<'_>) -> Result<(), String> {
    for (id, before) in step.before.objects.iter().enumerate() {
        let after = step.after.objects.get(id).ok_or_else(|| {
            format!("object {id} ({}) vanished from the object list", before.card)
        })?;
        if after.card != before.card || after.owner != before.owner || after.token != before.token {
            return Err(format!(
                "object {id} changed identity: `{}` owned by {} became `{}` owned by {}",
                before.card, before.owner.0, after.card, after.owner.0
            ));
        }
    }
    for new in step.after.objects.iter().skip(step.before.objects.len()) {
        if !new.token && new.ability.is_none() && new.program.is_none() {
            return Err(format!(
                "a card appeared out of nowhere: object {} is `{}`, neither a token, an ability nor a delayed trigger",
                new.id.0, new.card
            ));
        }
    }
    Ok(())
}

/// The six zones, and whether each one is a player's own rather than shared.
///
/// A list rather than a `match` over `Zone`, because the mapping from a zone to
/// the list that holds it already exists once, in
/// [`GameState::zone_list`](engine::state::GameState::zone_list) — all this adds
/// is which of them there is one of per seat.
const ZONES: [(Zone, bool); 6] = [
    (Zone::Library, true),
    (Zone::Hand, true),
    (Zone::Graveyard, true),
    (Zone::Battlefield, false),
    (Zone::Stack, false),
    (Zone::Exile, false),
];

/// 2. Every object is in one zone list, and its `zone` field says which.
///
/// Zero lists is allowed for exactly two things: a resolved ability and a token
/// that left the battlefield, both of which stop existing (CR 111.7, 608.2m).
fn zones_agree(state: &GameState) -> Result<(), String> {
    let mut seen: BTreeMap<ObjectId, Zone> = BTreeMap::new();
    let mut note = |id: ObjectId, zone: Zone| -> Result<(), String> {
        if let Some(first) = seen.insert(id, zone) {
            return Err(format!("object {} is in both {first:?} and {zone:?}", id.0));
        }
        Ok(())
    };
    for (zone, owned) in ZONES {
        // `GameState::zone_list` is the engine's own map from a zone to the list
        // that holds it, so this cannot drift from where the engine actually
        // puts things. It ignores the owner for the three shared zones, which is
        // why those are walked once rather than once per seat.
        for player in &state.players {
            for id in state.zone_list(player.id, zone) {
                note(*id, zone)?;
                if owned && state.object(*id).owner != player.id {
                    return Err(format!(
                        "object {} is in seat {}'s {zone:?} but is owned by seat {}",
                        id.0,
                        player.id.0,
                        state.object(*id).owner.0
                    ));
                }
            }
            if !owned {
                break;
            }
        }
    }

    for object in &state.objects {
        match seen.get(&object.id) {
            Some(zone) if *zone == object.zone => {}
            Some(zone) => {
                return Err(format!(
                    "object {} says it is in {:?} and is listed in {zone:?}",
                    object.id.0, object.zone
                ));
            }
            None if object.token || object.ability.is_some() => {}
            None => {
                return Err(format!(
                    "object {} (`{}`) is in no zone at all, and it is a card",
                    object.id.0, object.card
                ));
            }
        }
    }
    Ok(())
}

/// 3. Tapped is a state of a permanent, so nothing else may be in it.
fn nothing_tapped_off_the_battlefield(state: &GameState) -> Result<(), String> {
    for object in &state.objects {
        if object.tapped && !(object.zone == Zone::Battlefield && state.is_somewhere(object.id)) {
            return Err(format!(
                "object {} (`{}`) is tapped in {:?}",
                object.id.0, object.card, object.zone
            ));
        }
    }
    Ok(())
}

/// 4. An ability on the stack can still be asked what it came from.
///
/// It need not still *be* there — an ability outliving its permanent is the
/// normal case (CR 608.2f uses last known information) — but the reference must
/// name a slot in `objects`, or the LKI is gone and a resolution would panic.
fn stack_sources_resolve(state: &GameState) -> Result<(), String> {
    for id in &state.zones.stack {
        let object = state.object(*id);
        let Some(engine::frames::EnvValue::Object { object: source }) =
            object.memory.get(engine::cast::SOURCE_KEY)
        else {
            continue;
        };
        if state.objects.get(source.id.index()).is_none() {
            return Err(format!(
                "object {} on the stack points at object {}, which does not exist",
                object.id.0, source.id.0
            ));
        }
    }
    Ok(())
}

/// 5. CR 500.4: a step or phase ends, and every mana pool empties.
///
/// Checked across a boundary rather than at every call, because floating mana
/// *within* a step is legal — that is what the pool is for. A call that changed
/// the step cannot also have cast something, because casting takes a decision
/// and a decision ends the call.
fn pools_empty_across_steps(step: &Transition<'_>) -> Result<(), String> {
    let same_step = step.before.turn.number == step.after.turn.number
        && step.before.turn.step == step.after.turn.step;
    if same_step {
        return Ok(());
    }
    for player in &step.after.players {
        if !player.mana_pool.is_empty() {
            return Err(format!(
                "seat {} still has {} mana floating in {:?} of turn {}",
                player.id.0,
                player.mana_pool.total(),
                step.after.turn.step,
                step.after.turn.number
            ));
        }
    }
    Ok(())
}

/// 6. A parked continuation with nobody to resume it is a lost game.
fn frames_match_pending(state: &GameState) -> Result<(), String> {
    if state.pending.is_none() && !state.frames.is_empty() {
        return Err(format!(
            "{} frame(s) are parked and the game is not waiting for anybody",
            state.frames.len()
        ));
    }
    Ok(())
}

/// 7. `version` is the memo key of everything derived, so it must move.
fn version_moves_forward(step: &Transition<'_>) -> Result<(), String> {
    if step.after.version < step.before.version {
        return Err(format!(
            "version went backwards, from {} to {}",
            step.before.version, step.after.version
        ));
    }
    if !step.events.is_empty() && step.after.version == step.before.version {
        return Err(format!(
            "{} event(s) happened and version stayed at {}",
            step.events.len(),
            step.after.version
        ));
    }
    Ok(())
}

/// 8. A view never names a card in a zone its viewer cannot see.
///
/// Hidden is every library, including the viewer's own — a player does not know
/// the order of their own deck — and every hand but the viewer's. The one way
/// in is the viewer's own question: a scry, a surveil, a search or piles to
/// separate *is* the rules letting that player look at library cards (CR
/// 701.18, 701.44, 701.19), so the cards [`shown_by`] it reads are not a leak.
/// Anything else the same request names — a source, a target — still is. So
/// is a static that lets a player look at the top of their own library.
///
/// The public halves of a [`PlayerView`] are walked field by field rather than
/// through `serde_json`: this runs on every transition of every fuzz game, and
/// building a whole `Value` tree to look at a dozen integers cost more than the
/// game did. The pending request is the exception — fifteen variants of choice
/// lists, all of them small — so it *is* serialised, and its option ids are read
/// out of the strings.
fn nothing_hidden_is_visible(cards: &CardIndex, state: &GameState) -> Result<(), String> {
    for viewer in state.players.iter().map(|it| it.id) {
        let view = view_for(cards, state, viewer);
        let mut hidden = hidden_from(state, viewer);
        // The top of their own library, which the view shows only while a
        // static lets them see it — and never anybody else's, or any other card.
        let own_top = state.player(viewer).library.first();
        for player in view.players.iter().filter(|it| it.id == viewer) {
            if let Some(top) =
                player.library_top.as_ref().filter(|it| Some(&it.object.id) == own_top)
            {
                hidden.remove(&top.object.id);
            }
        }
        if let Some(request) = &view.pending {
            for shown in shown_by(request) {
                hidden.remove(&shown);
            }
        }
        if hidden.is_empty() {
            continue;
        }
        let mut named: Vec<ObjectId> = Vec::new();
        for zone in [&view.battlefield, &view.stack, &view.exile] {
            named.extend(zone.iter().map(|it| it.object.id));
        }
        for player in &view.players {
            named.extend(player.graveyard.iter().map(|it| it.object.id));
            if let HandView::Cards { cards } = &player.hand {
                named.extend(cards.iter().map(|it| it.object.id));
            }
        }
        if let Some(combat) = &view.combat {
            for attack in &combat.attackers {
                named.push(attack.attacker.id);
                named.extend(attack.blockers.iter().map(|it| it.id));
            }
        }
        if let Some(request) = &view.pending {
            let asked = serde_json::to_value(request)
                .map_err(|error| format!("a request would not serialise: {error}"))?;
            collect_objects(&asked, &mut named);
        }

        if let Some(leak) = named.into_iter().find(|it| hidden.contains(it)) {
            let object = state.object(leak);
            return Err(format!(
                "seat {}'s view names object {} (`{}`), which is in a {:?}",
                viewer.0, leak.0, object.card, object.zone
            ));
        }
    }
    Ok(())
}

/// 9. A game that has been through serde plays on exactly as it was.
fn a_round_trip_plays_the_same(cards: &CardIndex, step: &Transition<'_>) -> Result<(), String> {
    let json = serde_json::to_vec(step.before)
        .map_err(|error| format!("a state would not serialise: {error}"))?;
    let restored: GameState = serde_json::from_slice(&json)
        .map_err(|error| format!("a state would not deserialise: {error}"))?;
    if restored != *step.before {
        return Err("a state is not equal to itself after a serde round trip".to_owned());
    }
    let replayed = advance(cards, restored, step.input.cloned()).map_err(|error| {
        format!("the round-tripped state refused what the original took: {error}")
    })?;
    if replayed.state != *step.after {
        return Err("advancing a round-tripped state produced a different game".to_owned());
    }
    if replayed.events != step.events {
        return Err("advancing a round-tripped state produced different events".to_owned());
    }
    Ok(())
}

/// 12. Every plan a `payMana` request offers is a payment the engine takes.
///
/// The pilots answer with the first plan, so the others would never be played
/// at all; paying each of them here, on a copy, is what lets "a pilot cannot
/// produce a `payMana` answer the engine refuses" rest on a run rather than on
/// a reading of [`engine::mana::plans_for`].
fn every_offered_payment_is_taken(cards: &CardIndex, state: &GameState) -> Result<(), String> {
    let Some(DecisionRequest::PayMana(request)) = state.pending.as_ref().map(|it| &it.request)
    else {
        return Ok(());
    };
    if request.plans.is_empty() {
        return Err("a payMana request offered no plan to pay with".to_owned());
    }
    for plan in &request.plans {
        advance(cards, state.clone(), Some(engine::Decision::pay_mana(plan))).map_err(|error| {
            format!("the payMana plan {plan:?} for {} was refused: {error}", request.remaining)
        })?;
    }
    Ok(())
}

/// 10. The game is over, and the turn limit is why it might be a draw.
fn ended_in_time(result: &GameOutcome) -> Result<(), String> {
    if result.turns > TURN_LIMIT {
        return Err(format!(
            "the game reached turn {}, past the limit of {TURN_LIMIT}",
            result.turns
        ));
    }
    Ok(())
}

/// The objects in a zone this viewer may not see.
fn hidden_from(state: &GameState, viewer: PlayerId) -> BTreeSet<ObjectId> {
    let mut hidden = BTreeSet::new();
    for player in &state.players {
        hidden.extend(player.library.iter().copied());
        if player.id != viewer {
            hidden.extend(player.hand.iter().copied());
        }
    }
    hidden
}

/// The library cards a question shows the player it asks, by rule.
///
/// Only the asked player's view carries a pending request at all
/// (`view_for` filters it), so this never opens a library to the opponent.
fn shown_by(request: &DecisionRequest) -> Vec<ObjectId> {
    let choices = match request {
        DecisionRequest::ArrangeCards(it) => &it.cards,
        DecisionRequest::ChooseCards(it)
            if matches!(it.purpose, ChoosePurpose::Search | ChoosePurpose::Pile) =>
        {
            &it.choices
        }
        _ => return Vec::new(),
    };
    choices.iter().filter_map(|it| object_in_any_id(&it.id)).collect()
}

/// Every object a serialised view names, by reference or by option id.
fn collect_objects(value: &serde_json::Value, found: &mut Vec<ObjectId>) {
    match value {
        serde_json::Value::Object(fields) => {
            // An `ObjectRef` is the one shape that carries a bare numeric id.
            if fields.contains_key("zcc")
                && let Some(id) = fields.get("id").and_then(serde_json::Value::as_u64)
            {
                found.push(ObjectId(u32::try_from(id).unwrap_or(u32::MAX)));
            }
            for nested in fields.values() {
                collect_objects(nested, found);
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                collect_objects(item, found);
            }
        }
        // Option ids: `card:17`, `land:17`, `cast:17`, `cast:17:manual`.
        serde_json::Value::String(text) => {
            if let Some(id) = object_in_any_id(text) {
                found.push(id);
            }
        }
        _ => {}
    }
}

/// Read the object out of any of the option id forms.
///
/// `card:17` and `land:17` are [`engine::decision`]'s to parse; `cast:17`,
/// `cast:17:manual` and `activate:17:0` are [`engine::cast`]'s, which is also
/// why they are not hand-split here — a grammar read in two places is a grammar
/// that accepts `cast:17:garbage` in one of them.
fn object_in_any_id(id: &str) -> Option<ObjectId> {
    for prefix in [engine::decision::CARD, engine::decision::LAND] {
        if let Some(object) = engine::decision::object_in_id(id, prefix) {
            return Some(object);
        }
    }
    engine::cast::action_in_id(id).map(|it| it.object)
}

/// How a game ended, as one word for the report.
fn ending_of(result: &GameOutcome) -> String {
    match result.winner {
        Some(player) => format!("seat {} won ({:?})", player.0, result.reason),
        None => format!("draw ({:?})", result.reason),
    }
}

/// Whatever a panic payload had to say for itself.
fn panic_message(payload: &Box<dyn std::any::Any + Send>) -> String {
    if let Some(text) = payload.downcast_ref::<&str>() {
        return (*text).to_owned();
    }
    if let Some(text) = payload.downcast_ref::<String>() {
        return text.clone();
    }
    "a panic with no message".to_owned()
}

#[cfg(test)]
mod tests {
    use super::{TURN_LIMIT, deck_pairs, fuzz, fuzz_on, fuzz_seed};
    use crate::cards::fixtures;
    use crate::deck::fixture_decks;
    use engine::state::{CardIndex, GameState, Zone};
    use proptest::prelude::*;

    /// The cards and decks every property below is checked against.
    fn table() -> (CardIndex, Vec<engine::advance::DeckConfig>) {
        let cards = fixtures().expect("the fixtures load");
        let decks = fixture_decks(&cards);
        (cards, decks)
    }

    proptest! {
        // A dozen cases rather than the thousand `mtg-engine fuzz` runs. One
        // unoptimised game with every invariant on is most of a second — the
        // round trip alone serialises the whole state twice per decision — and
        // `cargo test` is a gate that has to stay quick. The long run is a
        // command anybody can type, and both go through `fuzz_seed`, so this is
        // a budget and not a weaker check.
        #![proptest_config(ProptestConfig { cases: 12, ..ProptestConfig::default() })]

        /// Any seed, any pairing: the game finishes and every invariant holds.
        #[test]
        fn a_random_game_holds_every_invariant(seed in 0_u32..100_000, pair in 0_usize..6) {
            let (cards, decks) = table();
            let pairs = deck_pairs(&decks);
            let (left, right) = &pairs[pair % pairs.len()];
            let seed = format!("prop-{seed}");

            let record = fuzz_seed(&cards, vec![left.clone(), right.clone()], &seed)
                .map_err(|failure| TestCaseError::fail(failure.to_string()))?;
            prop_assert!(record.result.turns <= TURN_LIMIT);
            prop_assert!(!record.decisions.is_empty());
        }

        /// Two seeds are two games, and one seed is always the same game.
        #[test]
        #[allow(clippy::redundant_closure_for_method_calls)]
        fn a_seed_is_the_whole_game(seed in 0_u32..4_096) {
            let (cards, decks) = table();
            let seed = format!("repeat-{seed}");
            let play = || {
                fuzz_seed(&cards, vec![decks[0].clone(), decks[1].clone()], &seed)
                    .expect("a random game finishes")
            };
            prop_assert_eq!(play(), play());
        }
    }

    #[test]
    fn a_fuzz_run_over_many_seeds_finds_nothing() {
        let (cards, decks) = table();
        let report = fuzz(&cards, &decks, "suite", 6);
        assert_eq!(report.failures, Vec::new());
        assert_eq!(report.games, 6);
        assert!(report.decisions > 6);
        assert!(!report.endings.is_empty());
    }

    #[test]
    fn dividing_a_run_across_threads_does_not_change_what_it_found() {
        // The one thing parallelism must not cost: a seed that fails on eight
        // threads has to fail on one, or nobody can reproduce it.
        let (cards, decks) = table();
        let alone = fuzz(&cards, &decks, "threads", 6);
        let together = fuzz_on(&cards, &decks, "threads", 6, 4, &crate::run::PilotKind::Random);
        assert_eq!(alone, together);
    }

    #[test]
    fn the_pairs_are_ordered_because_the_seats_are_not_alike() {
        let (_, decks) = table();
        let pairs = deck_pairs(&decks);
        assert_eq!(pairs.len(), decks.len() * (decks.len() - 1));
        assert!(pairs.iter().all(|(left, right)| left.name != right.name));
    }

    #[test]
    fn a_broken_invariant_is_caught_rather_than_shrugged_off() {
        // The invariants are only worth having if they fail on a broken state,
        // so one is broken here by hand: a card tapped in a graveyard.
        let cards = fixtures().expect("the fixtures load");
        let decks = fixture_decks(&cards);
        let record = fuzz_seed(&cards, vec![decks[0].clone(), decks[1].clone()], "canary")
            .expect("the canary game is fine");
        assert!(record.result.turns > 0);

        let mut state = broken_state();
        state.objects[0].tapped = true;
        assert!(super::nothing_tapped_off_the_battlefield(&state).is_err());
        state.objects[0].tapped = false;
        state.objects[0].zone = Zone::Exile;
        assert!(super::zones_agree(&state).is_err());
    }

    #[test]
    fn a_scry_may_show_its_player_the_library_and_a_target_may_not() {
        use engine::decision::{
            ArrangeCardsRequest, ArrangePurpose, Choice, ChooseTargetsRequest, DecisionRequest,
            card_id,
        };
        use engine::state::{Pending, PlayerId};

        let cards = fixtures().expect("the fixtures load");
        let mut state = broken_state();
        let top = state.player(PlayerId(0)).library[0];
        let choice = Choice { id: card_id(top), text: "Forest".to_owned() };
        let ask = |request| Some(Pending { request, resume_key: None });

        // MTG-52: the starter decks' scry cards tripped this on every seed they
        // resolved in, and the scry was the rules working, not a leak.
        state.pending = ask(DecisionRequest::ArrangeCards(ArrangeCardsRequest {
            player: PlayerId(0),
            purpose: ArrangePurpose::Scry,
            cards: vec![choice.clone()],
        }));
        assert_eq!(super::nothing_hidden_is_visible(&cards, &state), Ok(()));

        let source = state.object(top).reference();
        state.pending = ask(DecisionRequest::ChooseTargets(ChooseTargetsRequest {
            player: PlayerId(0),
            source,
            index: 0,
            legal: vec![choice],
            min: 1,
            max: 1,
        }));
        assert!(super::nothing_hidden_is_visible(&cards, &state).is_err());
    }

    /// A one-card game, as a canvas for breaking an invariant on purpose.
    fn broken_state() -> GameState {
        let cards = fixtures().expect("the fixtures load");
        engine::new_game(
            &cards,
            engine::advance::GameConfig {
                seed: "broken".to_owned(),
                decks: vec![engine::advance::DeckConfig {
                    name: "one".to_owned(),
                    cards: vec!["fixture:forest".to_owned()],
                }],
                starting_player: Some(engine::state::PlayerId(0)),
                rules: engine::state::GameRules::default(),
            },
        )
    }
}
