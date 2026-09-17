//! What an object *currently* is, as opposed to what is printed on it.
//!
//! A 2/2 Bear with an anthem out is a 3/3; with a `+1/+1` counter it is a 4/4;
//! kill the anthem and it is a 3/3 again. Nothing wrote "3" anywhere — the
//! number is **derived**, every time it is asked for, from the printed card plus
//! every continuous effect that applies to it, in the order CR 613 lays down.
//! That is why [`crate::state::GameObject`] stores damage and counters but never
//! a power: stored characteristics are the classic way a rules engine ends up
//! with a creature that stayed big after its anthem died.
//!
//! # The layers this milestone applies
//!
//! | Layer | What | v0 |
//! | --- | --- | --- |
//! | 6 | ability adding and removing | `grantKeywords` |
//! | 7b | setting power/toughness | nothing sets P/T in v0 |
//! | 7c | modifying power/toughness | `modifyPt`, static and floating |
//! | 7d | counters | `+1/+1` and `-1/-1` |
//!
//! Within a layer, effects apply in timestamp order (CR 613.7): a permanent's
//! timestamp is when it entered the battlefield, a floating effect's is when it
//! was created. CR 613.8's dependency rule is deliberately not implemented, as
//! `docs/engine-design.md` says.
//!
//! # No memo, on purpose
//!
//! `docs/engine-design.md` calls for this to be memoised on
//! [`GameState::version`], and the shape here is built for that — the answer
//! depends on nothing but the state and the card index. It is not cached yet:
//! the only place a cache could live without an `Rc<RefCell<..>>` in the state
//! is a thread-local, and a thread-local keyed on a version number cannot tell
//! two games apart, which is a silently wrong power rather than a slow one. A
//! two-player board is a dozen permanents and a handful of effects, so the
//! recompute is cheap; when a profile says otherwise, the cache belongs in a
//! caller-owned struct that holds one game.
//!
//! # Selectors inside layers read the printed card
//!
//! [`matches`] answers "is this object one of *those*?", and the honest answer
//! needs the layers — "creatures with flying" includes one that was granted
//! flying. But asking for characteristics while computing characteristics is a
//! loop, so a selector consulted *while* the layers run
//! ([`matches_printed`]) reads the printed card instead. That is exactly
//! CR 613.8's dependency case, which this engine does not implement.

use std::mem::discriminant;

use carddsl::ability::Ability;
use carddsl::amount::{CompareOp, Comparison, CounterKind};
use carddsl::card::{CardDef, CardType};
use carddsl::keyword::Keyword;
use carddsl::selector::{Affected, ObjectSelector, PlayerSelector, Ref, Zone};
use carddsl::static_effect::StaticEffect;

use crate::error::EngineError;
use crate::frames::{Env, Scope};
use crate::state::{CardIndex, GameState, ObjectId, PlayerId};

/// What an object is right now, after every continuous effect.
///
/// Only the characteristics v0 can change. Types, subtypes and colors are not
/// here because nothing in the v0 vocabulary alters them, so a caller that wants
/// them reads the printed card and is not being lied to.
#[derive(Debug, Clone, PartialEq)]
pub struct Characteristics {
    /// Power after layers. Signed: a `-3/-3` can take it below zero.
    pub power: i32,
    /// Toughness after layers; `<= 0` is what kills a creature (CR 704.5f).
    pub toughness: i32,
    /// Every keyword it has, printed and granted.
    pub keywords: Vec<Keyword>,
}

impl Characteristics {
    /// Whether it has this keyword, ignoring any parameter the keyword carries.
    ///
    /// Compared by variant, so `Enchant { creature }` and `Enchant { artifact }`
    /// both answer "yes, it has enchant" — which is the question every caller
    /// asks. A caller that needs the parameter reads [`Characteristics::keywords`].
    #[must_use]
    pub fn has(&self, keyword: &Keyword) -> bool {
        self.keywords.iter().any(|it| discriminant(it) == discriminant(keyword))
    }
}

/// What an object is right now, printed card plus every continuous effect.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] if the object's card is missing from the index,
/// and [`EngineError::NotImplemented`] for a selector or amount v0 cannot
/// evaluate.
pub fn characteristics(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
) -> Result<Characteristics, EngineError> {
    let card = state.card_of(cards, id)?;
    let mut result = Characteristics {
        power: printed_number(card.printed.power.as_deref()),
        toughness: printed_number(card.printed.toughness.as_deref()),
        keywords: printed_keywords(card),
    };

    let effects = continuous_effects(cards, state)?;

    // Layer 6: abilities are added. Nothing in v0 removes one.
    for applied in &effects {
        if let StaticEffect::GrantKeywords(grant) = applied.effect {
            if applies_to(cards, state, applied, id)? {
                result.keywords.extend(grant.keywords.iter().cloned());
            }
        }
    }

    // Layer 7b would set power and toughness outright; no v0 effect does.

    // Layer 7c: power and toughness are modified, in timestamp order.
    for applied in &effects {
        if let StaticEffect::ModifyPt(modify) = applied.effect {
            if applies_to(cards, state, applied, id)? {
                let scope = Scope { source: applied.source, controller: applied.controller };
                result.power +=
                    crate::frames::eval_amount(cards, state, scope, &Env::new(), &modify.power)?;
                result.toughness += crate::frames::eval_amount(
                    cards,
                    state,
                    scope,
                    &Env::new(),
                    &modify.toughness,
                )?;
            }
        }
    }

    // Layer 7d: counters.
    let object = state.object(id);
    let plus = object.counters(CounterKind::PlusOnePlusOne);
    let minus = object.counters(CounterKind::MinusOneMinusOne);
    result.power += plus - minus;
    result.toughness += plus - minus;
    Ok(result)
}

/// Whether a creature cannot tap or attack yet (CR 302.6).
///
/// # Errors
///
/// [`EngineError::UnknownCard`] if the object's card is missing from the index.
pub fn is_summoning_sick(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
) -> Result<bool, EngineError> {
    let card = state.card_of(cards, id)?;
    if !card.printed.types.contains(&CardType::Creature) {
        return Ok(false);
    }
    if state.object(id).entered_turn != Some(state.turn.number) {
        return Ok(false);
    }
    Ok(!characteristics(cards, state, id)?.has(&Keyword::Haste))
}

/// Something a rule-modifying static ability stops a creature doing.
///
/// These are not characteristics: a creature under Pacifism is still a 2/2 with
/// no keywords, it simply may not attack. They are therefore read by the
/// legality code ([`crate::combat`]) rather than folded into
/// [`Characteristics`] — CR 613.1 puts them outside the layer system entirely.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Restricted {
    /// It can't attack (CR 506.3c).
    Attacking,
    /// It can't block (CR 509.1a).
    Blocking,
}

/// Whether a static ability stops this creature attacking or blocking.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] for a card missing from the index, and
/// [`EngineError::NotImplemented`] for a selector v0 cannot evaluate.
pub fn is_restricted(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
    what: Restricted,
) -> Result<bool, EngineError> {
    for applied in &continuous_effects(cards, state)? {
        let stops = matches!(
            (applied.effect, what),
            (StaticEffect::CantAttack(_), Restricted::Attacking)
                | (StaticEffect::CantBlock(_), Restricted::Blocking)
        );
        if stops && applies_to(cards, state, applied, id)? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Printed power or toughness as a number; `*` and friends count as nothing.
fn printed_number(printed: Option<&str>) -> i32 {
    printed.and_then(|it| it.parse().ok()).unwrap_or(0)
}

/// The keywords printed on a card.
fn printed_keywords(card: &CardDef) -> Vec<Keyword> {
    card.abilities
        .iter()
        .filter_map(|ability| match ability {
            Ability::Keyword(it) => Some(it.keyword.clone()),
            _ => None,
        })
        .collect()
}

/// One continuous effect that is applying right now (CR 611).
///
/// The effect is **borrowed**: a static ability's lives in the card index and a
/// floating one's in the state, both of which outlive any single query, and
/// this list is rebuilt for every characteristic anybody asks about.
#[derive(Debug, Clone)]
struct Applied<'a> {
    /// What it does.
    effect: &'a StaticEffect,
    /// The object it comes from, when one is still identifiable.
    source: Option<ObjectId>,
    /// Whose effect it is, and therefore who "you" means in its selectors.
    controller: PlayerId,
    /// The objects it was locked onto when it was created (CR 611.2c);
    /// `None` for a static ability, which is re-checked every time.
    affected: Option<Vec<ObjectId>>,
    /// Its place in timestamp order (CR 613.7).
    timestamp: u64,
}

/// Every continuous effect in the game, in timestamp order.
fn continuous_effects<'a>(
    cards: &'a CardIndex,
    state: &'a GameState,
) -> Result<Vec<Applied<'a>>, EngineError> {
    let mut applied = Vec::new();
    for id in &state.zones.battlefield {
        let object = state.object(*id);
        let card = state.card_of(cards, *id)?;
        for ability in &card.abilities {
            let Ability::Static(it) = ability else { continue };
            let scope = Scope { source: Some(*id), controller: object.controller };
            let holds = match &it.condition {
                Some(condition) => {
                    crate::frames::eval_condition(cards, state, scope, &Env::new(), condition)?
                }
                None => true,
            };
            if holds {
                applied.push(Applied {
                    effect: &it.effect,
                    source: Some(*id),
                    controller: object.controller,
                    affected: None,
                    timestamp: object.timestamp,
                });
            }
        }
    }
    for floating in &state.effects {
        applied.push(Applied {
            effect: &floating.effect,
            source: floating.source.and_then(|it| state.resolve(it)).map(|it| it.id),
            controller: floating.controller,
            // A floating effect locks its set in when it is created, so an
            // object that has changed zones since simply drops out of it.
            affected: Some(
                floating
                    .affected
                    .iter()
                    .filter_map(|it| state.resolve(*it))
                    .map(|it| it.id)
                    .collect(),
            ),
            timestamp: floating.timestamp,
        });
    }
    applied.sort_by_key(|it| it.timestamp);
    Ok(applied)
}

/// Whether one continuous effect applies to one object.
fn applies_to(
    cards: &CardIndex,
    state: &GameState,
    applied: &Applied,
    id: ObjectId,
) -> Result<bool, EngineError> {
    if let Some(locked) = &applied.affected {
        return Ok(locked.contains(&id));
    }
    let scope = Scope { source: applied.source, controller: applied.controller };
    match affects_of(applied.effect) {
        Some(Affected::Object(it)) => Ok(object_of_ref(state, scope, &it.object) == Some(id)),
        Some(Affected::Matching(it)) => matches_printed(cards, state, scope, &it.selector, id),
        None => Ok(false),
    }
}

/// What a static effect says it applies to.
///
/// `None` for the rules that are about *players* or about *spells being cast*
/// rather than about objects on the battlefield — a maximum hand size applies to
/// nobody's power and toughness. They are read by the legality functions that
/// care, in MTG-21; here they simply match no object.
fn affects_of(effect: &StaticEffect) -> Option<&Affected> {
    match effect {
        StaticEffect::ModifyPt(it) => Some(&it.affects),
        StaticEffect::SetPt(it) => Some(&it.affects),
        StaticEffect::GrantKeywords(it) => Some(&it.affects),
        StaticEffect::GrantAbility(it) => Some(&it.affects),
        StaticEffect::AddTypes(it) => Some(&it.affects),
        StaticEffect::Cda(it) => Some(&it.affects),
        StaticEffect::CantBeBlockedBy(it) => Some(&it.affects),
        StaticEffect::CantBeTargeted(it) => Some(&it.affects),
        StaticEffect::EntersWithCounters(it) => Some(&it.affects),
        StaticEffect::CantAttack(it)
        | StaticEffect::CantBlock(it)
        | StaticEffect::MustAttack(it)
        | StaticEffect::EntersTapped(it)
        | StaticEffect::HasFlash(it) => Some(&it.affects),
        StaticEffect::CostModification(_)
        | StaticEffect::AdditionalLandDrop(_)
        | StaticEffect::MaxHandSize(_)
        | StaticEffect::CantGainLife(_) => None,
    }
}

/// The object a static ability's reference names.
///
/// Only the three references a static ability can carry; everything else is a
/// choice made during resolution and belongs to [`crate::frames`].
fn object_of_ref(state: &GameState, scope: Scope, reference: &Ref) -> Option<ObjectId> {
    match reference {
        Ref::This => scope.source,
        Ref::Enchanted | Ref::Equipped => {
            let attached = state.object(scope.source?).attached_to?;
            state.resolve(attached).map(|it| it.id)
        }
        _ => None,
    }
}

/// What the Enchant keyword on a card says it may be attached to (CR 702.5).
#[must_use]
pub fn enchant_selectors(card: &CardDef) -> Vec<&ObjectSelector> {
    card.abilities
        .iter()
        .filter_map(|ability| match ability {
            Ability::Keyword(it) => match &it.keyword {
                Keyword::Enchant(enchant) => Some(&enchant.selector),
                _ => None,
            },
            _ => None,
        })
        .collect()
}

/// Whether a permanent cannot be chosen as a target by this player.
///
/// Hexproof (CR 702.11) and ward (CR 702.21) both end up here: v0 has no way to
/// pay a ward cost on the way to the stack, so a warded permanent is simply not
/// offered to an opponent — the strictest reading, which can never let a spell
/// resolve that should have been countered.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] if the permanent's card is missing.
pub fn is_untargetable_by(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
    chooser: PlayerId,
) -> Result<bool, EngineError> {
    if state.object(id).controller == chooser {
        return Ok(false);
    }
    let keywords = characteristics(cards, state, id)?.keywords;
    Ok(keywords.iter().any(|it| matches!(it, Keyword::Hexproof | Keyword::Ward(_))))
}

/// Whether an object matches a selector, after layers.
///
/// This is the one targeting, counting and state-based actions use.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] for a card missing from the index, and
/// [`EngineError::NotImplemented`] for an amount v0 cannot evaluate.
pub fn matches(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    selector: &ObjectSelector,
    id: ObjectId,
) -> Result<bool, EngineError> {
    matches_with(cards, state, scope, selector, id, true)
}

/// Whether an object matches a selector, reading only the printed card.
///
/// Used while the layers are being computed; see the module docs.
///
/// # Errors
///
/// As [`matches`].
pub fn matches_printed(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    selector: &ObjectSelector,
    id: ObjectId,
) -> Result<bool, EngineError> {
    matches_with(cards, state, scope, selector, id, false)
}

/// The selector check, with or without the layers.
fn matches_with(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    selector: &ObjectSelector,
    id: ObjectId,
    resolved: bool,
) -> Result<bool, EngineError> {
    let object = state.object(id);
    let card = state.card_of(cards, id)?;
    // A selector with no zone means the battlefield, which is where all but a
    // handful of Magic's words look (CR 109.2).
    if object.zone != selector.zone.unwrap_or(Zone::Battlefield) {
        return Ok(false);
    }
    if let Some(who) = &selector.controller {
        if !is_player(state, scope, who, object.controller) {
            return Ok(false);
        }
    }
    let printed = &card.printed;
    if !selector.types.iter().all(|it| printed.types.contains(it))
        || !selector.subtypes.iter().all(|it| printed.subtypes.contains(it))
        || !selector.colors.iter().all(|it| printed.colors.contains(it))
    {
        return Ok(false);
    }
    if selector.tapped.is_some_and(|it| it != object.tapped)
        || selector.token.is_some_and(|it| it != object.token)
        || selector.named.as_ref().is_some_and(|it| *it != card.name)
        || selector.other.is_some_and(|other| other && scope.source == Some(id))
        || selector
            .entered_this_turn
            .is_some_and(|it| it != (object.entered_turn == Some(state.turn.number)))
    {
        return Ok(false);
    }
    if let Some(attacking) = selector.attacking {
        let is_attacking = state
            .combat
            .as_ref()
            .is_some_and(|combat| combat.attackers.iter().any(|it| it.attacker.id == id));
        if attacking != is_attacking {
            return Ok(false);
        }
    }
    if let Some(counter) = selector.with_counters {
        if object.counters(counter) <= 0 {
            return Ok(false);
        }
    }
    if let Some(attached) = &selector.attached_to {
        let to = object.attached_to.and_then(|it| state.resolve(it)).map(|it| it.id);
        if to.is_none() || to != object_of_ref(state, scope, attached) {
            return Ok(false);
        }
    }
    if !selector.keywords.is_empty() {
        let keywords = if resolved {
            characteristics(cards, state, id)?.keywords
        } else {
            printed_keywords(card)
        };
        let has =
            |wanted: &Keyword| keywords.iter().any(|it| discriminant(it) == discriminant(wanted));
        if !selector.keywords.iter().all(has) {
            return Ok(false);
        }
    }
    if selector.mana_value.is_some() || selector.power.is_some() || selector.toughness.is_some() {
        let (power, toughness) = if resolved {
            let it = characteristics(cards, state, id)?;
            (it.power, it.toughness)
        } else {
            (printed_number(printed.power.as_deref()), printed_number(printed.toughness.as_deref()))
        };
        let mana_value = i32::try_from(printed.mana_value).unwrap_or(i32::MAX);
        for (value, comparison) in [
            (power, &selector.power),
            (toughness, &selector.toughness),
            (mana_value, &selector.mana_value),
        ] {
            let Some(comparison) = comparison else { continue };
            if !compare_to(cards, state, scope, value, comparison)? {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

/// Whether a number satisfies a selector's comparison.
fn compare_to(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    value: i32,
    comparison: &Comparison,
) -> Result<bool, EngineError> {
    let against = crate::frames::eval_amount(cards, state, scope, &Env::new(), &comparison.value)?;
    Ok(compare(comparison.op, value, against))
}

/// Apply one of the DSL's comparison operators.
#[must_use]
pub const fn compare(op: CompareOp, left: i32, right: i32) -> bool {
    match op {
        CompareOp::Eq => left == right,
        CompareOp::Ne => left != right,
        CompareOp::Lt => left < right,
        CompareOp::Le => left <= right,
        CompareOp::Gt => left > right,
        CompareOp::Ge => left >= right,
    }
}

/// Whether a player is one of the players a selector names.
#[must_use]
pub fn is_player(
    _state: &GameState,
    scope: Scope,
    selector: &PlayerSelector,
    player: PlayerId,
) -> bool {
    match selector {
        PlayerSelector::You => player == scope.controller,
        PlayerSelector::Opponent | PlayerSelector::EachOpponent => player != scope.controller,
        // "Each player" narrows nothing; and a target is chosen rather than
        // described, so whoever asked already knows which player it is.
        PlayerSelector::EachPlayer | PlayerSelector::Target(_) => true,
    }
}

/// Every object on the battlefield matching a selector, in arrival order.
///
/// # Errors
///
/// As [`matches`].
pub fn matching(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    selector: &ObjectSelector,
) -> Result<Vec<ObjectId>, EngineError> {
    let zone = selector.zone.unwrap_or(Zone::Battlefield);
    let mut found = Vec::new();
    for id in all_in_zone(state, zone) {
        if matches(cards, state, scope, selector, id)? {
            found.push(id);
        }
    }
    Ok(found)
}

/// Every object in a zone, both players' copies of it when the zone is private.
///
/// Not [`GameState::zone_list`], which answers "one player's copy of this zone":
/// a selector says *what* it is looking for and not whose, so this walks every
/// seat and lets the selector's `controller` field do the narrowing.
fn all_in_zone(state: &GameState, zone: Zone) -> Vec<ObjectId> {
    let shared = match zone {
        Zone::Battlefield => Some(&state.zones.battlefield),
        Zone::Stack => Some(&state.zones.stack),
        Zone::Exile => Some(&state.zones.exile),
        Zone::Hand | Zone::Graveyard | Zone::Library => None,
    };
    match shared {
        Some(list) => list.clone(),
        None => state
            .players
            .iter()
            .flat_map(|player| state.zone_list(player.id, zone).to_vec())
            .collect(),
    }
}
