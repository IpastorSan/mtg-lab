//! Combat: CR 506–510, and the keywords that only exist inside it.
//!
//! Combat is three turn-based actions in a row — declare attackers, declare
//! blockers, deal damage — and each of them can stop and ask a player something.
//! The questions are [`DecisionRequest::DeclareAttackers`],
//! [`DecisionRequest::DeclareBlockers`] and
//! [`DecisionRequest::AssignCombatDamage`]; what has been answered so far lives
//! in [`GameState::combat`], so a game can be serialised halfway through a
//! damage step and picked up again.
//!
//! # The request *is* the rulebook
//!
//! Every legality rule in here — summoning sickness, defender, flying, menace,
//! an aura that says "can't attack" — is applied while the question is being
//! built, and never again. The request then carries exactly the legal answers,
//! and [`read`] checks an answer against the request alone, with no access to
//! the game. Two things follow, and both are worth the shape:
//!
//! - a pilot (an LLM especially) needs to know no rules to answer legally; and
//! - [`crate::advance::legality_of`] can answer "would this be accepted?"
//!   through a shared reference, because checking needs nothing but the pending
//!   question.
//!
//! # Dividing damage (CR 510.1c, 2024 rules)
//!
//! There is no damage assignment order any more. An attacker blocked by several
//! creatures divides its damage among them however its controller likes, so the
//! engine only asks when the division is a real choice:
//!
//! | Blockers | Trample | What happens |
//! | --- | --- | --- |
//! | 0 | — | all of it to the defending player |
//! | 1 | no | all of it to that blocker, without asking |
//! | 1 | yes | asked: lethal to the blocker, the rest may trample over |
//! | 2+ | either | asked |
//!
//! The only constraint left is trample's (CR 702.19b): damage may reach the
//! player only once every blocker has been assigned lethal damage, where
//! "lethal" is 1 if the attacker has deathtouch (CR 702.2b). Without trample the
//! division is completely free, including assigning a blocker nothing at all.
//!
//! # Which keywords live here
//!
//! Flying, reach, menace, defender, vigilance, haste, trample, first strike,
//! double strike, deathtouch and lifelink are read as flags off
//! [`crate::layers::characteristics`], so a creature that was *granted* one has
//! it. Two of them leave a mark elsewhere rather than being handled here:
//! deathtouch raises [`crate::state::GameObject::deathtouch_damaged`] for
//! [`crate::sba`] to act on, and indestructible is [`crate::sba`]'s business
//! too — combat damage is destruction like any other.

use carddsl::card::CardType;
use carddsl::keyword::Keyword;

use crate::decision::{
    AssignCombatDamageDecision, AssignCombatDamageRequest, AttackerOption, BlockerOption, CARD,
    DamageOption, Decision, DecisionRequest, DeclareAttackersDecision, DeclareAttackersRequest,
    DeclareBlockersDecision, DeclareBlockersRequest, choice_for, object_in_id, player_choice,
    player_in_id,
};
use crate::error::EngineError;
use crate::events::{self, GameEvent};
use crate::interpreter::{self, DamageSource};
use crate::layers::{self, Characteristics, Restricted};
use crate::state::{
    AssignedDamage, Attack, Block, CardIndex, Combat, DamagePortion, GameState, ObjectId,
    ObjectRef, PlayerId, Step, Zone,
};

// --- the one door in from the turn loop ---------------------------------------

/// A combat answer that has been checked against the question that was asked.
///
/// One type for all three, so [`crate::advance`] carries a single combat variant
/// and none of combat's shapes — the same bargain `cast::CastAction` makes.
pub(crate) enum CombatAction {
    /// Attack with these creatures, each against the defender it names.
    Attack(Vec<(ObjectId, PlayerId)>),
    /// Block like this: each blocker against the attacker it blocks.
    Block(Vec<(ObjectId, ObjectId)>),
    /// Divide one attacker's combat damage like this.
    AssignDamage(Assignment),
}

/// Check a combat answer against the question, without touching the game.
///
/// # Errors
///
/// [`EngineError::UnexpectedDecision`] if the answer is not of the kind that was
/// asked for, and [`EngineError::IllegalDecision`] for anything the request did
/// not offer.
pub(crate) fn read(
    request: &DecisionRequest,
    decision: &Decision,
) -> Result<CombatAction, EngineError> {
    match (request, decision) {
        (DecisionRequest::DeclareAttackers(request), Decision::DeclareAttackers(answer)) => {
            read_attackers(request, answer).map(CombatAction::Attack)
        }
        (DecisionRequest::DeclareBlockers(request), Decision::DeclareBlockers(answer)) => {
            read_blockers(request, answer).map(CombatAction::Block)
        }
        (DecisionRequest::AssignCombatDamage(request), Decision::AssignCombatDamage(answer)) => {
            read_assignment(request, answer).map(CombatAction::AssignDamage)
        }
        _ => Err(EngineError::UnexpectedDecision { got: decision.kind().to_owned() }),
    }
}

/// Do what a checked combat answer says.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] if a creature in combat has no definition.
pub(crate) fn apply(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
    action: &CombatAction,
) -> Result<(), EngineError> {
    match action {
        CombatAction::Attack(attacks) => declare_attackers(cards, state, events, player, attacks),
        CombatAction::Block(blocks) => {
            declare_blockers(cards, state, events, player, blocks);
            Ok(())
        }
        CombatAction::AssignDamage(assignment) => assign_damage(cards, state, events, assignment),
    }
}

// --- the shape of the phase (CR 506, 511) ------------------------------------

/// CR 506.1: the combat phase begins, with nothing in combat yet.
pub(crate) fn begin(state: &mut GameState) {
    state.combat = Some(Combat::default());
}

/// CR 511.3: as the end of combat step ends, everything leaves combat.
pub(crate) fn end(state: &mut GameState) {
    state.combat = None;
}

/// CR 506.5: nothing was declared as an attacker, so blockers and damage are
/// skipped altogether.
pub(crate) fn nobody_attacked(state: &GameState) -> bool {
    state.combat.as_ref().is_none_or(|it| it.attackers.is_empty())
}

/// CR 510.4: a first-strike damage step exists only if something in combat has
/// first or double strike when the declare blockers step ends.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] if a creature in combat has no definition.
pub(crate) fn needs_first_strike_step(
    cards: &CardIndex,
    state: &GameState,
) -> Result<bool, EngineError> {
    for id in creatures_in_combat(state) {
        let it = layers::characteristics(cards, state, id)?;
        if it.has(&Keyword::FirstStrike) || it.has(&Keyword::DoubleStrike) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Everything still in combat and still on the battlefield: attackers first, in
/// the order they were declared, then blockers.
fn creatures_in_combat(state: &GameState) -> Vec<ObjectId> {
    let Some(combat) = state.combat.as_ref() else { return Vec::new() };
    combat
        .attackers
        .iter()
        .map(|it| it.attacker)
        .chain(combat.blocks.iter().map(|it| it.blocker))
        .filter_map(|reference| on_battlefield(state, reference))
        .collect()
}

/// The object a combat reference points at, if it is still a permanent.
///
/// A creature that died or was exiled is out of combat by CR 506.4, and every
/// loop in here goes through this rather than remembering to check twice.
pub(crate) fn on_battlefield(state: &GameState, reference: ObjectRef) -> Option<ObjectId> {
    state.resolve(reference).filter(|it| it.zone == Zone::Battlefield).map(|it| it.id)
}

// --- declaring attackers (CR 508) ---------------------------------------------

/// CR 508.1: the active player declares attackers.
///
/// Asks nothing when nothing may attack — declaring no attackers is what the
/// rules say happens then, and a question with one legal answer is noise on the
/// wire.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] if a permanent has no definition.
pub(crate) fn declare_attackers_step(
    cards: &CardIndex,
    state: &mut GameState,
) -> Result<(), EngineError> {
    let player = state.turn.active;
    let defender = player_choice(state, state.opponent_of(player));
    let mut candidates = Vec::new();
    for id in &state.zones.battlefield {
        if can_attack(cards, state, *id, player)? {
            candidates.push(AttackerOption {
                attacker: choice_for(cards, state, *id),
                defenders: vec![defender.clone()],
                must_attack: must_attack(cards, state, *id)?,
            });
        }
    }
    if candidates.is_empty() {
        return Ok(());
    }
    state.ask(DecisionRequest::DeclareAttackers(DeclareAttackersRequest { player, candidates }));
    Ok(())
}

/// Whether one creature may be declared as an attacker (CR 508.1a).
fn can_attack(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
    player: PlayerId,
) -> Result<bool, EngineError> {
    let object = state.object(id);
    if layers::controller_of(state, id) != player
        || object.zone != Zone::Battlefield
        || object.tapped
    {
        return Ok(false);
    }
    if !layers::characteristics(cards, state, id)?.is(CardType::Creature) {
        return Ok(false);
    }
    // CR 302.6: it has to have been here since this turn began — unless it has
    // haste, which is the whole of what haste does here.
    if layers::is_summoning_sick(cards, state, id)? {
        return Ok(false);
    }
    // CR 702.3b: defender.
    if layers::characteristics(cards, state, id)?.has(&Keyword::Defender) {
        return Ok(false);
    }
    // CR 506.3c: a static ability can simply forbid it — Pacifism, say.
    Ok(!layers::is_restricted(cards, state, id, Restricted::Attacking)?)
}

/// Whether a creature attacks this combat if it is able to (CR 508.1d).
fn must_attack(cards: &CardIndex, state: &GameState, id: ObjectId) -> Result<bool, EngineError> {
    layers::is_restricted(cards, state, id, Restricted::MustAttack)
}

/// Read a declare-attackers answer against the question that was asked.
///
/// # Errors
///
/// [`EngineError::IllegalDecision`] for a creature that was not offered, a
/// defender it was not offered against, or a creature named twice.
fn read_attackers(
    request: &DeclareAttackersRequest,
    answer: &DeclareAttackersDecision,
) -> Result<Vec<(ObjectId, PlayerId)>, EngineError> {
    let mut attacks: Vec<(ObjectId, PlayerId)> = Vec::new();
    for candidate in request.candidates.iter().filter(|it| it.must_attack) {
        if !answer.attackers.iter().any(|it| it.attacker == candidate.attacker.id) {
            // CR 508.1d: a creature that attacks if able is not a suggestion.
            return Err(illegal(&candidate.attacker.id, "that creature attacks if it is able"));
        }
    }
    for choice in &answer.attackers {
        let candidate =
            request.candidates.iter().find(|it| it.attacker.id == choice.attacker).ok_or_else(
                || illegal(&choice.attacker, "that creature was not offered as an attacker"),
            )?;
        if !candidate.defenders.iter().any(|it| it.id == choice.defender) {
            return Err(illegal(&choice.defender, "that creature cannot attack that defender"));
        }
        let attacker = object_of(&choice.attacker)?;
        let defender = player_in_id(&choice.defender)
            .ok_or_else(|| illegal(&choice.defender, "not a player id"))?;
        if attacks.iter().any(|(it, _)| *it == attacker) {
            return Err(illegal(&choice.attacker, "that creature was declared twice"));
        }
        attacks.push((attacker, defender));
    }
    Ok(attacks)
}

/// CR 508.1f: the attack is on, and attackers tap unless they have vigilance.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] if an attacker has no definition.
fn declare_attackers(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
    attacks: &[(ObjectId, PlayerId)],
) -> Result<(), EngineError> {
    if attacks.is_empty() {
        return Ok(());
    }
    for (attacker, _) in attacks {
        // CR 702.20b: vigilance is exactly "attacking doesn't cause it to tap".
        if !layers::characteristics(cards, state, *attacker)?.has(&Keyword::Vigilance) {
            events::set_tapped(cards, state, events, *attacker, true);
        }
    }
    let declared: Vec<ObjectRef> =
        attacks.iter().map(|(attacker, _)| state.object(*attacker).reference()).collect();
    if let Some(combat) = state.combat.as_mut() {
        for ((_, defender), attacker) in attacks.iter().zip(&declared) {
            combat.attackers.push(Attack {
                attacker: *attacker,
                defender: *defender,
                blocked: false,
            });
        }
    }
    events::emit(
        cards,
        state,
        events,
        GameEvent::AttackersDeclared { player, attackers: declared },
    );
    Ok(())
}

// --- declaring blockers (CR 509) ----------------------------------------------

/// CR 509.1: the defending player declares blockers.
///
/// Asks nothing when nothing may block anything, for the same reason
/// [`declare_attackers_step`] does not.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] if a permanent has no definition.
pub(crate) fn declare_blockers_step(
    cards: &CardIndex,
    state: &mut GameState,
) -> Result<(), EngineError> {
    // `Attack` is `Copy`, so the list comes out without cloning the rest of the
    // combat, and `state` stays free to be borrowed mutably at the end.
    let attacks: Vec<Attack> = match state.combat.as_ref() {
        Some(combat) => combat.attackers.clone(),
        None => return Ok(()),
    };
    let player = state.opponent_of(state.turn.active);
    let mut attackers = Vec::new();
    for attack in &attacks {
        let Some(attacker) = on_battlefield(state, attack.attacker) else { continue };
        // Read once, here: what the attacker is decides every candidate's
        // answer, and `characteristics` rebuilds the whole effect list per call.
        let it = layers::characteristics(cards, state, attacker)?;
        let evasive = it.has(&Keyword::Flying);
        // CR 509.1b: a "can't be blocked by" static is about the *pair*, so it
        // is asked once per candidate rather than folded into `can_block`.
        let unblockable = layers::is_restricted(cards, state, attacker, Restricted::Blockable)?;
        let mut blockers = Vec::new();
        for id in &state.zones.battlefield {
            if unblockable || layers::cannot_block(cards, state, attacker, *id)? {
                continue;
            }
            if can_block(cards, state, *id, evasive, player)? {
                blockers.push(choice_for(cards, state, *id));
            }
        }
        // CR 702.110b: menace means "can't be blocked except by two or more".
        attackers.push(BlockerOption {
            attacker: choice_for(cards, state, attacker),
            blockers,
            min_blockers: u32::from(it.has(&Keyword::Menace)) + 1,
        });
    }
    // Asking is only worth a round trip if some attacker can actually be
    // blocked: with nothing legal, the only answer is the one the engine takes.
    if !attackers.iter().any(|it| it.blockers.len() >= it.min_blockers as usize) {
        return Ok(());
    }
    state.ask(DecisionRequest::DeclareBlockers(DeclareBlockersRequest { player, attackers }));
    Ok(())
}

/// Whether one creature may be declared as a blocker (CR 509.1a-b).
///
/// `evasive` is whether the attacker has flying; the caller reads that once for
/// all of its candidates rather than once per candidate.
///
/// Summoning sickness is deliberately absent: it stops a creature attacking and
/// tapping, never blocking (CR 302.6).
fn can_block(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
    evasive: bool,
    player: PlayerId,
) -> Result<bool, EngineError> {
    let object = state.object(id);
    if layers::controller_of(state, id) != player
        || object.zone != Zone::Battlefield
        || object.tapped
    {
        return Ok(false);
    }
    if !layers::characteristics(cards, state, id)?.is(CardType::Creature) {
        return Ok(false);
    }
    if layers::is_restricted(cards, state, id, Restricted::Blocking)? {
        return Ok(false);
    }
    // CR 702.9b: flying is blocked only by flying or reach (CR 702.17b).
    let blocker = layers::characteristics(cards, state, id)?;
    Ok(!evasive || blocker.has(&Keyword::Flying) || blocker.has(&Keyword::Reach))
}

/// Read a declare-blockers answer against the question that was asked.
///
/// # Errors
///
/// [`EngineError::IllegalDecision`] for a block that was not offered, a creature
/// blocking twice, or a menacing attacker blocked by one creature alone.
fn read_blockers(
    request: &DeclareBlockersRequest,
    answer: &DeclareBlockersDecision,
) -> Result<Vec<(ObjectId, ObjectId)>, EngineError> {
    let mut blocks: Vec<(ObjectId, ObjectId)> = Vec::new();
    for choice in &answer.blocks {
        let option = request
            .attackers
            .iter()
            .find(|it| it.attacker.id == choice.attacker)
            .ok_or_else(|| illegal(&choice.attacker, "that creature is not attacking"))?;
        if !option.blockers.iter().any(|it| it.id == choice.blocker) {
            return Err(illegal(&choice.blocker, "that creature cannot block that attacker"));
        }
        let blocker = object_of(&choice.blocker)?;
        if blocks.iter().any(|(it, _)| *it == blocker) {
            // CR 509.1a: one creature blocks one attacker, absent an ability
            // saying otherwise, and v0 has no such ability.
            return Err(illegal(&choice.blocker, "that creature is already blocking"));
        }
        blocks.push((blocker, object_of(&option.attacker.id)?));
    }
    for option in &request.attackers {
        let attacker = object_of(&option.attacker.id)?;
        let count = blocks.iter().filter(|(_, it)| *it == attacker).count();
        if count > 0 && count < option.min_blockers as usize {
            return Err(illegal(
                &option.attacker.id,
                &format!(
                    "that attacker must be blocked by {} creatures at once",
                    option.min_blockers
                ),
            ));
        }
    }
    Ok(blocks)
}

/// CR 509.1h: the blocks are on, and every attacker that was blocked stays
/// blocked for the rest of combat.
fn declare_blockers(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
    blocks: &[(ObjectId, ObjectId)],
) {
    if blocks.is_empty() {
        return;
    }
    let references: Vec<(ObjectRef, ObjectRef)> = blocks
        .iter()
        .map(|(blocker, attacker)| {
            (state.object(*blocker).reference(), state.object(*attacker).reference())
        })
        .collect();
    let mut newly_blocked: Vec<ObjectRef> = Vec::new();
    if let Some(combat) = state.combat.as_mut() {
        for (blocker, attacker) in &references {
            combat.blocks.push(Block { blocker: *blocker, attacker: *attacker });
            if let Some(attack) = combat.attack_by_mut(attacker.id) {
                if !attack.blocked {
                    attack.blocked = true;
                    newly_blocked.push(*attacker);
                }
            }
        }
    }
    let blockers = references.iter().map(|(blocker, _)| *blocker).collect();
    events::emit(cards, state, events, GameEvent::BlockersDeclared { player, blockers });
    for attacker in newly_blocked {
        events::emit(cards, state, events, GameEvent::BecameBlocked { object: attacker });
    }
}

// --- dealing damage (CR 510) --------------------------------------------------

/// CR 510.1–510.2: assign combat damage, ask about it where it is a choice, and
/// deal it all at once.
///
/// Called when a damage step begins, and again after every answer, until
/// everything that fights in this step has a division; then the whole lot is
/// dealt in one go, which is what "simultaneously" (CR 510.2) means here.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] if a creature in combat has no definition.
pub(crate) fn damage_step(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
) -> Result<(), EngineError> {
    if state.combat.is_none() {
        return Ok(());
    }
    let first_strike = state.turn.step == Step::FirstStrikeDamage;
    for id in creatures_in_combat(state) {
        if already_divided(state, id) {
            continue;
        }
        // Read once and hand it on: `characteristics` rebuilds every continuous
        // effect in the game per call, and this loop runs again after every
        // answer.
        let it = layers::characteristics(cards, state, id)?;
        if !strikes_now(&it, first_strike) {
            continue;
        }
        match division_of(cards, state, id, &it)? {
            Division::Assigned(assigned) => record(state, assigned),
            Division::Ask(request) => {
                state.ask(DecisionRequest::AssignCombatDamage(*request));
                return Ok(());
            }
        }
    }
    deal(cards, state, events)
}

/// Whether this creature's damage for this step has already been divided up.
fn already_divided(state: &GameState, id: ObjectId) -> bool {
    state
        .combat
        .as_ref()
        .is_some_and(|combat| combat.damage_assigned.iter().any(|it| it.source.id == id))
}

/// Whether a creature deals its combat damage in the step the game is in
/// (CR 510.4, 702.7b, 702.4b).
fn strikes_now(it: &Characteristics, first_strike: bool) -> bool {
    let double = it.has(&Keyword::DoubleStrike);
    let first = it.has(&Keyword::FirstStrike);
    // Double strike is in both steps; first strike only in the first; everything
    // else only in the regular one.
    if first_strike { first || double } else { double || !first }
}

/// What one creature does with its combat damage this step.
enum Division {
    /// It is divided: the rules left no choice, which includes the common case
    /// of dividing nothing at all.
    Assigned(AssignedDamage),
    /// Its controller has to divide it.
    Ask(Box<AssignCombatDamageRequest>),
}

/// Work out how one creature's combat damage is divided (CR 510.1).
///
/// `it` is what the creature currently is; the caller has read it already.
fn division_of(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
    it: &Characteristics,
) -> Result<Division, EngineError> {
    let source = state.object(id).reference();
    let nothing = || Division::Assigned(assigns_nothing(source));
    let Some(combat) = state.combat.as_ref() else { return Ok(nothing()) };
    let power = u32::try_from(it.power).unwrap_or(0);
    if power == 0 {
        return Ok(nothing());
    }

    // A blocker assigns everything to the creature it is blocking, and to
    // nothing else (CR 510.1d).
    let Some(attack) = combat.attack_by(id) else {
        let blocked = combat.blocked_by(id).and_then(|it| on_battlefield(state, it));
        // CR 510.1e: the creature it was blocking has left combat.
        let Some(attacker) = blocked else { return Ok(nothing()) };
        return Ok(Division::Assigned(all_onto(state, source, attacker, power)));
    };

    let blockers: Vec<ObjectId> =
        combat.blockers_of(id).into_iter().filter_map(|it| on_battlefield(state, it)).collect();
    let trample = it.has(&Keyword::Trample);
    if blockers.is_empty() {
        // CR 510.1a: a creature that was blocked assigns no combat damage, even
        // if every creature blocking it has since left — unless it tramples,
        // which is exactly the case CR 702.19b keeps alive.
        if attack.blocked && !trample {
            return Ok(nothing());
        }
        return Ok(Division::Assigned(AssignedDamage {
            source,
            to_creatures: Vec::new(),
            to_player: power,
        }));
    }
    if blockers.len() == 1 && !trample {
        // CR 510.1c: one blocker takes all of it, and nobody is asked.
        return Ok(Division::Assigned(all_onto(state, source, blockers[0], power)));
    }

    let deathtouch = it.has(&Keyword::Deathtouch);
    let mut options = Vec::with_capacity(blockers.len());
    for blocker in blockers {
        options.push(DamageOption {
            object: choice_for(cards, state, blocker),
            lethal: if deathtouch { 1 } else { lethal_on(cards, state, blocker)? },
        });
    }
    Ok(Division::Ask(Box::new(AssignCombatDamageRequest {
        player: state.object(id).controller,
        attacker: choice_for(cards, state, id),
        amount: power,
        blockers: options,
        trample_to: trample.then(|| player_choice(state, attack.defender)),
    })))
}

/// All of one creature's damage onto one other creature.
fn all_onto(state: &GameState, source: ObjectRef, target: ObjectId, amount: u32) -> AssignedDamage {
    let portion = DamagePortion { object: state.object(target).reference(), amount };
    AssignedDamage { source, to_creatures: vec![portion], to_player: 0 }
}

/// A creature that assigns nothing this step.
///
/// Recorded like any other division rather than skipped, so that the damage step
/// does not work it out again every time another controller answers.
const fn assigns_nothing(source: ObjectRef) -> AssignedDamage {
    AssignedDamage { source, to_creatures: Vec::new(), to_player: 0 }
}

/// What counts as lethal damage on a creature right now (CR 510.1c).
///
/// Its toughness less the damage already marked on it. Deathtouch never gets
/// here: one point from such a source is lethal whatever this would say
/// (CR 702.2b), and the caller knows that before it asks.
fn lethal_on(cards: &CardIndex, state: &GameState, id: ObjectId) -> Result<u32, EngineError> {
    let toughness = i64::from(layers::characteristics(cards, state, id)?.toughness);
    Ok(u32::try_from(toughness - i64::from(state.object(id).damage)).unwrap_or(0))
}

/// Read an assign-combat-damage answer against the question that was asked.
///
/// # Errors
///
/// [`EngineError::IllegalDecision`] if it names something that was not offered,
/// names it twice, does not use every point of damage, or tramples over a
/// blocker that was not assigned lethal damage.
fn read_assignment(
    request: &AssignCombatDamageRequest,
    answer: &AssignCombatDamageDecision,
) -> Result<Assignment, EngineError> {
    let mut to_creatures: Vec<(ObjectId, u32)> = Vec::new();
    let mut to_player = 0_u32;
    let mut total = 0_u32;
    for assignment in &answer.assignments {
        total = total.saturating_add(assignment.amount);
        if request.trample_to.as_ref().is_some_and(|it| it.id == assignment.object) {
            if to_player > 0 {
                return Err(illegal(&assignment.object, "that defender was named twice"));
            }
            to_player = assignment.amount;
            continue;
        }
        let option =
            request.blockers.iter().find(|it| it.object.id == assignment.object).ok_or_else(
                || illegal(&assignment.object, "that creature is not blocking this attacker"),
            )?;
        let blocker = object_of(&option.object.id)?;
        if to_creatures.iter().any(|(it, _)| *it == blocker) {
            return Err(illegal(&assignment.object, "that creature was named twice"));
        }
        to_creatures.push((blocker, assignment.amount));
    }
    if total != request.amount {
        return Err(illegal(
            &request.attacker.id,
            &format!("all {} points have to be assigned, not {total}", request.amount),
        ));
    }
    if to_player > 0 {
        // CR 702.19b: trample only reaches the player once every blocker has
        // been assigned lethal damage.
        for option in &request.blockers {
            let blocker = object_of(&option.object.id)?;
            let assigned = to_creatures.iter().find(|(it, _)| *it == blocker).map_or(0, |it| it.1);
            if assigned < option.lethal {
                return Err(illegal(
                    &option.object.id,
                    &format!("trample needs {} damage assigned here first", option.lethal),
                ));
            }
        }
    }
    let attacker = object_of(&request.attacker.id)?;
    Ok(Assignment { attacker, to_creatures, to_player })
}

/// A division of combat damage that has been checked against the request.
pub(crate) struct Assignment {
    /// The creature dealing it.
    attacker: ObjectId,
    /// How much each blocker is assigned.
    to_creatures: Vec<(ObjectId, u32)>,
    /// How much tramples over to the defending player.
    to_player: u32,
}

/// Record a division a player just chose, and carry on with the damage step.
///
/// # Errors
///
/// As [`damage_step`].
fn assign_damage(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    assignment: &Assignment,
) -> Result<(), EngineError> {
    let source = state.object(assignment.attacker).reference();
    let to_creatures = assignment
        .to_creatures
        .iter()
        .map(|(id, amount)| DamagePortion {
            object: state.object(*id).reference(),
            amount: *amount,
        })
        .collect();
    record(state, AssignedDamage { source, to_creatures, to_player: assignment.to_player });
    damage_step(cards, state, events)
}

/// Park one creature's division until the whole step has one.
fn record(state: &mut GameState, assigned: AssignedDamage) {
    if let Some(combat) = state.combat.as_mut() {
        combat.damage_assigned.push(assigned);
    }
}

/// CR 510.2: deal every point that was assigned, all at once.
///
/// Lifelink (CR 702.15b) is part of the same event rather than a trigger, so the
/// life is gained here and not by anything that has to resolve.
fn deal(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
) -> Result<(), EngineError> {
    let assigned = match state.combat.as_mut() {
        Some(combat) => std::mem::take(&mut combat.damage_assigned),
        None => return Ok(()),
    };
    // Every point first, then the life every lifelinker is owed — one pass each,
    // with no state-based action in between, which is what CR 510.2's
    // "simultaneously" amounts to for a game that has to do them in some order.
    let mut lifelinked: Vec<(DamageSource, u32)> = Vec::new();
    for entry in &assigned {
        let Some(id) = on_battlefield(state, entry.source) else { continue };
        let source = DamageSource::new(
            entry.source,
            state.object(id).controller,
            &layers::characteristics(cards, state, id)?,
        );
        let mut dealt = 0;
        for portion in &entry.to_creatures {
            let Some(target) = on_battlefield(state, portion.object) else { continue };
            dealt +=
                interpreter::damage_object(cards, state, events, target, portion.amount, &source);
        }
        if let Some(defender) = defender_of(state, id) {
            dealt += interpreter::damage_player(
                cards,
                state,
                events,
                defender,
                entry.to_player,
                &source,
            );
        }
        lifelinked.push((source, dealt));
    }
    for (source, dealt) in lifelinked {
        interpreter::gain_lifelink(cards, state, events, &source, dealt);
    }
    Ok(())
}

/// The player a creature is attacking, if it is attacking one.
fn defender_of(state: &GameState, attacker: ObjectId) -> Option<PlayerId> {
    state.combat.as_ref()?.attack_by(attacker).map(|it| it.defender)
}

// --- reading option ids -------------------------------------------------------

/// The object a `"card:<id>"` option names.
fn object_of(id: &str) -> Result<ObjectId, EngineError> {
    object_in_id(id, CARD).ok_or_else(|| illegal(id, "not a card id"))
}

/// Refuse an answer, echoing the id back so a pilot can see which one it was.
fn illegal(id: &str, reason: &str) -> EngineError {
    EngineError::IllegalDecision { id: id.to_owned(), reason: reason.to_owned() }
}
