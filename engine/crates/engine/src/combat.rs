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
//! and [`read_attackers`], [`read_blockers`] and [`read_assignment`] check an
//! answer against the request alone, with no access to the game. Two things
//! follow, and both are worth the shape:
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

use crate::advance;
use crate::decision::{
    AssignCombatDamageDecision, AssignCombatDamageRequest, AttackerOption, BlockerOption, CARD,
    Choice, DamageOption, DecisionRequest, DeclareAttackersDecision, DeclareAttackersRequest,
    DeclareBlockersDecision, DeclareBlockersRequest, object_in_id, player_choice_id, player_in_id,
};
use crate::error::EngineError;
use crate::events::{self, GameEvent};
use crate::frames;
use crate::layers::{self, Restricted};
use crate::state::{
    AssignedDamage, Attack, Block, CardIndex, Combat, DamagePortion, GameState, ObjectId,
    ObjectRef, PlayerId, Step, Zone,
};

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
fn on_battlefield(state: &GameState, reference: ObjectRef) -> Option<ObjectId> {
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
                attacker: crate::cast::choice_for(cards, state, *id),
                defenders: vec![defender.clone()],
            });
        }
    }
    if candidates.is_empty() {
        return Ok(());
    }
    advance::ask(
        state,
        DecisionRequest::DeclareAttackers(DeclareAttackersRequest { player, candidates }),
    );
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
    if object.controller != player || object.zone != Zone::Battlefield || object.tapped {
        return Ok(false);
    }
    if !state.card_of(cards, id)?.printed.types.contains(&CardType::Creature) {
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

/// Read a declare-attackers answer against the question that was asked.
///
/// # Errors
///
/// [`EngineError::IllegalDecision`] for a creature that was not offered, a
/// defender it was not offered against, or a creature named twice.
pub(crate) fn read_attackers(
    request: &DeclareAttackersRequest,
    answer: &DeclareAttackersDecision,
) -> Result<Vec<(ObjectId, PlayerId)>, EngineError> {
    let mut attacks: Vec<(ObjectId, PlayerId)> = Vec::new();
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
pub(crate) fn declare_attackers(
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
            events::set_tapped(state, events, *attacker, true);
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
    events::emit(state, events, GameEvent::AttackersDeclared { player, attackers: declared });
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
    let Some(combat) = state.combat.clone() else { return Ok(()) };
    let player = state.opponent_of(state.turn.active);
    let mut attackers = Vec::new();
    let mut anybody_can_block = false;
    for attack in &combat.attackers {
        let Some(attacker) = on_battlefield(state, attack.attacker) else { continue };
        let mut blockers = Vec::new();
        for id in &state.zones.battlefield {
            if can_block(cards, state, *id, attacker, player)? {
                blockers.push(crate::cast::choice_for(cards, state, *id));
            }
        }
        // CR 702.110b: menace means "can't be blocked except by two or more".
        let min_blockers =
            u32::from(layers::characteristics(cards, state, attacker)?.has(&Keyword::Menace)) + 1;
        anybody_can_block |= u32::try_from(blockers.len()).unwrap_or(u32::MAX) >= min_blockers;
        attackers.push(BlockerOption {
            attacker: crate::cast::choice_for(cards, state, attacker),
            blockers,
            min_blockers,
        });
    }
    if !anybody_can_block {
        return Ok(());
    }
    advance::ask(
        state,
        DecisionRequest::DeclareBlockers(DeclareBlockersRequest { player, attackers }),
    );
    Ok(())
}

/// Whether one creature may be declared as a blocker of one attacker
/// (CR 509.1a–b).
///
/// Summoning sickness is deliberately absent: it stops a creature attacking and
/// tapping, never blocking (CR 302.6).
fn can_block(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
    attacker: ObjectId,
    player: PlayerId,
) -> Result<bool, EngineError> {
    let object = state.object(id);
    if object.controller != player || object.zone != Zone::Battlefield || object.tapped {
        return Ok(false);
    }
    if !state.card_of(cards, id)?.printed.types.contains(&CardType::Creature) {
        return Ok(false);
    }
    if layers::is_restricted(cards, state, id, Restricted::Blocking)? {
        return Ok(false);
    }
    // CR 702.9b: flying is blocked only by flying or reach (CR 702.17b).
    let blocker = layers::characteristics(cards, state, id)?;
    if layers::characteristics(cards, state, attacker)?.has(&Keyword::Flying)
        && !(blocker.has(&Keyword::Flying) || blocker.has(&Keyword::Reach))
    {
        return Ok(false);
    }
    Ok(true)
}

/// Read a declare-blockers answer against the question that was asked.
///
/// # Errors
///
/// [`EngineError::IllegalDecision`] for a block that was not offered, a creature
/// blocking twice, or a menacing attacker blocked by one creature alone.
pub(crate) fn read_blockers(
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
        let count = u32::try_from(blocks.iter().filter(|(_, it)| *it == attacker).count())
            .unwrap_or(u32::MAX);
        if count > 0 && count < option.min_blockers {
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
pub(crate) fn declare_blockers(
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
    events::emit(state, events, GameEvent::BlockersDeclared { player, blockers });
    for attacker in newly_blocked {
        events::emit(state, events, GameEvent::BecameBlocked { object: attacker });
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
        if already_divided(state, id) || !deals_damage_now(cards, state, id, first_strike)? {
            continue;
        }
        match division_of(cards, state, id)? {
            Division::Nothing => {}
            Division::Assigned(assigned) => record(state, assigned),
            Division::Ask(request) => {
                advance::ask(state, DecisionRequest::AssignCombatDamage(*request));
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
fn deals_damage_now(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
    first_strike: bool,
) -> Result<bool, EngineError> {
    let it = layers::characteristics(cards, state, id)?;
    let double = it.has(&Keyword::DoubleStrike);
    let first = it.has(&Keyword::FirstStrike);
    // Double strike is in both steps; first strike only in the first; everything
    // else only in the regular one.
    Ok(if first_strike { first || double } else { double || !first })
}

/// What one creature does with its combat damage this step.
enum Division {
    /// Nothing to assign: no power, or blocked by something that is gone.
    Nothing,
    /// The rules leave no choice, so it is already divided.
    Assigned(AssignedDamage),
    /// Its controller has to divide it.
    Ask(Box<AssignCombatDamageRequest>),
}

/// Work out how one creature's combat damage is divided (CR 510.1).
fn division_of(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
) -> Result<Division, EngineError> {
    let Some(combat) = state.combat.as_ref() else { return Ok(Division::Nothing) };
    let it = layers::characteristics(cards, state, id)?;
    let power = u32::try_from(it.power).unwrap_or(0);
    let source = state.object(id).reference();

    // A blocker assigns everything to the creature it is blocking, and to
    // nothing else (CR 510.1d).
    let Some(attack) = combat.attack_by(id) else {
        let blocked = combat.blocked_by(id).and_then(|it| on_battlefield(state, it));
        let Some(attacker) = blocked else { return Ok(Division::Nothing) };
        if power == 0 {
            return Ok(Division::Nothing);
        }
        let portion = DamagePortion { object: state.object(attacker).reference(), amount: power };
        return Ok(Division::Assigned(AssignedDamage {
            source,
            to_creatures: vec![portion],
            to_player: 0,
        }));
    };

    let blockers: Vec<ObjectId> =
        combat.blockers_of(id).into_iter().filter_map(|it| on_battlefield(state, it)).collect();
    let trample = it.has(&Keyword::Trample);
    if power == 0 {
        return Ok(Division::Nothing);
    }
    if blockers.is_empty() {
        // CR 510.1a: a creature that was blocked assigns no combat damage, even
        // if every creature blocking it has since left — unless it tramples,
        // which is exactly the case CR 702.19b keeps alive.
        if attack.blocked && !trample {
            return Ok(Division::Nothing);
        }
        return Ok(Division::Assigned(AssignedDamage {
            source,
            to_creatures: Vec::new(),
            to_player: power,
        }));
    }
    if blockers.len() == 1 && !trample {
        // CR 510.1c: one blocker takes all of it, and nobody is asked.
        let portion =
            DamagePortion { object: state.object(blockers[0]).reference(), amount: power };
        return Ok(Division::Assigned(AssignedDamage {
            source,
            to_creatures: vec![portion],
            to_player: 0,
        }));
    }

    let deathtouch = it.has(&Keyword::Deathtouch);
    let mut options = Vec::with_capacity(blockers.len());
    for blocker in blockers {
        options.push(DamageOption {
            object: crate::cast::choice_for(cards, state, blocker),
            lethal: lethal_on(cards, state, blocker, deathtouch)?,
        });
    }
    Ok(Division::Ask(Box::new(AssignCombatDamageRequest {
        player: state.object(id).controller,
        attacker: crate::cast::choice_for(cards, state, id),
        amount: power,
        blockers: options,
        trample_to: trample.then(|| player_choice(state, attack.defender)),
    })))
}

/// What counts as lethal damage on a creature right now (CR 510.1c).
///
/// Its toughness less the damage already marked on it — or 1, if the damage
/// being divided comes from a source with deathtouch (CR 702.2b).
fn lethal_on(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
    deathtouch: bool,
) -> Result<u32, EngineError> {
    if deathtouch {
        return Ok(1);
    }
    let toughness = layers::characteristics(cards, state, id)?.toughness;
    let marked = i64::from(state.object(id).damage);
    Ok(u32::try_from(i64::from(toughness) - marked).unwrap_or(0))
}

/// Read an assign-combat-damage answer against the question that was asked.
///
/// # Errors
///
/// [`EngineError::IllegalDecision`] if it names something that was not offered,
/// names it twice, does not use every point of damage, or tramples over a
/// blocker that was not assigned lethal damage.
pub(crate) fn read_assignment(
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
pub(crate) fn assign_damage(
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
    let mut lifelinked: Vec<(PlayerId, u32)> = Vec::new();
    for entry in &assigned {
        let Some(source) = state.resolve(entry.source).map(|it| it.id) else { continue };
        let it = layers::characteristics(cards, state, source)?;
        let deathtouch = it.has(&Keyword::Deathtouch);
        let controller = state.object(source).controller;
        let mut dealt = 0_u32;
        for portion in &entry.to_creatures {
            let Some(target) = on_battlefield(state, portion.object) else { continue };
            frames::damage_object(
                state,
                events,
                target,
                portion.amount,
                Some(entry.source),
                deathtouch,
            );
            dealt += portion.amount;
        }
        if entry.to_player > 0 {
            if let Some(defender) = defender_of(state, source) {
                frames::damage_player(state, events, defender, entry.to_player, Some(entry.source));
                dealt += entry.to_player;
            }
        }
        if dealt > 0 && it.has(&Keyword::Lifelink) {
            lifelinked.push((controller, dealt));
        }
    }
    for (player, amount) in lifelinked {
        frames::change_life(state, events, player, amount, true);
    }
    Ok(())
}

/// The player a creature is attacking, if it is attacking one.
fn defender_of(state: &GameState, attacker: ObjectId) -> Option<PlayerId> {
    state.combat.as_ref()?.attack_by(attacker).map(|it| it.defender)
}

// --- reading option ids -------------------------------------------------------

/// One player as a choice, named the way a renderer would show them.
fn player_choice(state: &GameState, player: PlayerId) -> Choice {
    Choice { id: player_choice_id(player), text: state.player(player).name.clone() }
}

/// The object a `"card:<id>"` option names.
fn object_of(id: &str) -> Result<ObjectId, EngineError> {
    object_in_id(id, CARD).ok_or_else(|| illegal(id, "not a card id"))
}

/// Refuse an answer, echoing the id back so a pilot can see which one it was.
fn illegal(id: &str, reason: &str) -> EngineError {
    EngineError::IllegalDecision { id: id.to_owned(), reason: reason.to_owned() }
}
