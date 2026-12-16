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
//! # The layers, and what fills each one
//!
//! | Layer | What | The vocabulary that reaches it |
//! | --- | --- | --- |
//! | 2 | control | `gainControl` |
//! | 4 | type and subtype | `addTypes`, `addType` |
//! | 5 | colour | nothing in v1 changes a colour; the printed one stands |
//! | 6 | abilities added and removed | `grantKeywords`, `grantAbility`, `loseAllAbilities` |
//! | 7a | characteristic-defining P/T | `cda` |
//! | 7b | setting P/T | `setPt`, static and floating |
//! | 7c | modifying P/T | `modifyPt`, static and floating |
//! | 7d | counters | `+1/+1` and `-1/-1` |
//!
//! Layer 1 (copy effects) and layer 3 (text-changing) have no vocabulary at all
//! — `docs/engine-design.md` defers copy effects — and CR 613.4e's
//! power/toughness *switch* has no verb either, so there is nothing for the
//! slot after 7d to do. Within a layer, effects apply in timestamp order
//! (CR 613.7): a permanent's timestamp is when it entered the battlefield, a
//! floating effect's is when it was created. CR 613.8's dependency rule is
//! deliberately not implemented, as `docs/engine-design.md` says.
//!
//! # Control is answered without the card index
//!
//! [`controller_of`] is layer 2 on its own, and it deliberately reads nothing
//! but the state: a control-changing effect locks the objects it applies to when
//! it is created (CR 611.2c), so answering "who controls this?" never needs a
//! selector, and therefore never needs the characteristics it would have to
//! recompute to evaluate one. Everything that asks who controls a permanent —
//! combat, targeting, the untap step — goes through it, and the field on
//! [`crate::state::GameObject`] is only ever the *starting* controller.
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
//! loop, so a selector consulted *while* the layers run reads the printed card
//! instead. That is what [`Scope::printed`] carries: the layer code builds its
//! scopes with [`Scope::as_printed`], and every selector and amount evaluated
//! under one of those stops before it can recurse. That restriction is exactly
//! CR 613.8's dependency case, which this engine does not implement.

use std::mem::discriminant;

use carddsl::ability::Ability;
use carddsl::amount::{CompareOp, Comparison, CounterKind};
use carddsl::card::{CardDef, CardType, Color};
use carddsl::keyword::Keyword;
use carddsl::selector::{Affected, ObjectSelector, PlayerSelector, Ref, Zone};
use carddsl::static_effect::StaticEffect;

use crate::error::EngineError;
use crate::frames::{Env, Scope};
use crate::state::{CardIndex, Continuous, GameState, ObjectId, PlayerId};

/// What an object is right now, after every continuous effect.
#[derive(Debug, Clone, PartialEq)]
pub struct Characteristics {
    /// Power after layers. Signed: a `-3/-3` can take it below zero.
    pub power: i32,
    /// Toughness after layers; `<= 0` is what kills a creature (CR 704.5f).
    pub toughness: i32,
    /// Card types, printed and added (layer 4).
    pub types: Vec<CardType>,
    /// Subtypes, printed and added (layer 4).
    pub subtypes: Vec<String>,
    /// Colours (layer 5). Nothing in v1 changes one, so these are the printed
    /// colours — the layer is here so that the day something does, there is one
    /// obvious place for it.
    pub colors: Vec<Color>,
    /// Every ability it has, printed, engine-owned and granted (layer 6).
    pub abilities: Vec<Ability>,
}

impl Characteristics {
    /// Every keyword it has, printed and granted.
    #[must_use]
    pub fn keywords(&self) -> Vec<Keyword> {
        self.abilities
            .iter()
            .filter_map(|ability| match ability {
                Ability::Keyword(it) => Some(it.keyword.clone()),
                _ => None,
            })
            .collect()
    }

    /// Whether it has this keyword, ignoring any parameter the keyword carries.
    ///
    /// Compared by variant, so `Enchant { creature }` and `Enchant { artifact }`
    /// both answer "yes, it has enchant" — which is the question every caller
    /// asks. A caller that needs the parameter reads [`Characteristics::keywords`].
    #[must_use]
    pub fn has(&self, keyword: &Keyword) -> bool {
        self.abilities.iter().any(|ability| match ability {
            Ability::Keyword(it) => discriminant(&it.keyword) == discriminant(keyword),
            _ => false,
        })
    }

    /// The parameter of the first copy of one keyword it has.
    #[must_use]
    pub fn keyword(&self, keyword: &Keyword) -> Option<Keyword> {
        self.abilities.iter().find_map(|ability| match ability {
            Ability::Keyword(it) if discriminant(&it.keyword) == discriminant(keyword) => {
                Some(it.keyword.clone())
            }
            _ => None,
        })
    }

    /// Whether it has this card type right now.
    #[must_use]
    pub fn is(&self, card_type: CardType) -> bool {
        self.types.contains(&card_type)
    }
}

/// Who controls an object right now: layer 2, and nothing else (CR 613.1c).
///
/// Reads the state alone; see the module docs for why that matters.
#[must_use]
pub fn controller_of(state: &GameState, id: ObjectId) -> PlayerId {
    let mut controller = state.object(id).controller;
    let mut changes: Vec<(u64, PlayerId)> = state
        .effects
        .iter()
        .filter_map(|floating| match floating.effect {
            Continuous::Control { controller } => Some((floating, controller)),
            _ => None,
        })
        .filter(|(floating, _)| {
            floating.affected.iter().any(|it| state.resolve(*it).is_some_and(|it| it.id == id))
        })
        .map(|(floating, to)| (floating.timestamp, to))
        .collect();
    changes.sort_by_key(|(timestamp, _)| *timestamp);
    if let Some((_, last)) = changes.last() {
        controller = *last;
    }
    controller
}

/// What an object is right now, printed card plus every continuous effect.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] if the object's card is missing from the index,
/// and [`EngineError::NotImplemented`] for a selector or amount the engine
/// cannot evaluate.
pub fn characteristics(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
) -> Result<Characteristics, EngineError> {
    let card = state.card_of(cards, id)?;
    let mut result = Characteristics {
        power: printed_number(card.printed.power.as_deref()),
        toughness: printed_number(card.printed.toughness.as_deref()),
        types: card.printed.types.clone(),
        subtypes: card.printed.subtypes.clone(),
        colors: card.printed.colors.clone(),
        abilities: crate::keywords::abilities_of(card),
    };

    let effects = continuous_effects(cards, state, id)?;
    let applying = |applied: &Applied| applies_to(cards, state, applied, id);

    // Layer 4: types and subtypes are added.
    for applied in &effects {
        if let AppliedKind::Static(StaticEffect::AddTypes(add)) = applied.effect {
            if applying(applied)? {
                result.types.extend(add.types.iter().copied());
                result.subtypes.extend(add.subtypes.iter().cloned());
            }
        }
    }

    // Layer 5 would change colours; no v1 effect does.

    // Layer 6: abilities are removed, then added, in timestamp order.
    for applied in &effects {
        match applied.effect {
            AppliedKind::LoseAllAbilities if applying(applied)? => result.abilities.clear(),
            AppliedKind::Static(StaticEffect::GrantKeywords(grant)) if applying(applied)? => {
                result.abilities.extend(grant.keywords.iter().map(|keyword| {
                    Ability::Keyword(carddsl::ability::KeywordAbility {
                        text: String::new(),
                        keyword: keyword.clone(),
                    })
                }));
            }
            AppliedKind::Static(StaticEffect::GrantAbility(grant)) if applying(applied)? => {
                result.abilities.push((*grant.ability).clone());
            }
            _ => {}
        }
    }

    // Layer 7a: a characteristic-defining ability says what the numbers are
    // before anything else touches them (CR 604.3).
    for applied in &effects {
        if let AppliedKind::Static(StaticEffect::Cda(cda)) = applied.effect {
            if applying(applied)? {
                let scope = applied.scope();
                if let Some(power) = &cda.power {
                    result.power = amount(cards, state, scope, power)?;
                }
                if let Some(toughness) = &cda.toughness {
                    result.toughness = amount(cards, state, scope, toughness)?;
                }
            }
        }
    }

    // Layer 7b: power and toughness are set outright.
    for applied in &effects {
        if let AppliedKind::Static(StaticEffect::SetPt(set)) = applied.effect {
            if applying(applied)? {
                let scope = applied.scope();
                result.power = amount(cards, state, scope, &set.power)?;
                result.toughness = amount(cards, state, scope, &set.toughness)?;
            }
        }
    }

    // Layer 7c: power and toughness are modified.
    for applied in &effects {
        if let AppliedKind::Static(StaticEffect::ModifyPt(modify)) = applied.effect {
            if applying(applied)? {
                let scope = applied.scope();
                result.power += amount(cards, state, scope, &modify.power)?;
                result.toughness += amount(cards, state, scope, &modify.toughness)?;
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

/// Evaluate an amount a continuous effect carries, without recursing.
///
/// The scope is already [`Scope::as_printed`], so a selector inside this reads
/// the printed card — see the module docs.
fn amount(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    value: &carddsl::amount::Amount,
) -> Result<i32, EngineError> {
    crate::interpreter::eval_amount(cards, state, scope, &Env::new(), value)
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
    let it = characteristics(cards, state, id)?;
    if !it.is(CardType::Creature) {
        return Ok(false);
    }
    if state.object(id).entered_turn != Some(state.turn.number) {
        return Ok(false);
    }
    Ok(!it.has(&Keyword::Haste))
}

/// Something a rule-modifying static ability stops a creature doing.
///
/// These are not characteristics: a creature under Pacifism is still a 2/2 with
/// no keywords, it simply may not attack. They are therefore read by the
/// legality code ([`crate::combat`]) rather than folded into
/// [`Characteristics`] — CR 613.1 puts them outside the layer system entirely.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Restricted {
    /// It doesn't untap in its controller's untap step (CR 502.3).
    Untapping,
    /// It can't attack (CR 506.3c).
    Attacking,
    /// It can't block (CR 509.1a).
    Blocking,
    /// It attacks each combat if able (CR 508.1d).
    MustAttack,
    /// It can't be blocked at all — the degenerate `cantBeBlockedBy {}`.
    Blockable,
}

/// Whether a static ability stops this creature attacking or blocking.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] for a card missing from the index, and
/// [`EngineError::NotImplemented`] for a selector the engine cannot evaluate.
pub fn is_restricted(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
    what: Restricted,
) -> Result<bool, EngineError> {
    for applied in &continuous_effects(cards, state, id)? {
        let AppliedKind::Static(effect) = applied.effect else { continue };
        let stops = match (effect, what) {
            (StaticEffect::CantAttack(_), Restricted::Attacking)
            | (StaticEffect::CantBlock(_), Restricted::Blocking)
            | (StaticEffect::MustAttack(_), Restricted::MustAttack)
            | (StaticEffect::DoesntUntap(_), Restricted::Untapping) => true,
            // "Can't be blocked by anything at all" is the empty selector, which
            // is the only shape of it a legality check can answer on its own.
            (StaticEffect::CantBeBlockedBy(it), Restricted::Blockable) => {
                it.blockers == ObjectSelector::default()
            }
            _ => false,
        };
        if stops && applies_to(cards, state, applied, id)? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Whether a static ability stops this creature blocking that attacker
/// (CR 509.1b).
///
/// # Errors
///
/// As [`is_restricted`].
pub fn cannot_block(
    cards: &CardIndex,
    state: &GameState,
    attacker: ObjectId,
    blocker: ObjectId,
) -> Result<bool, EngineError> {
    for applied in &continuous_effects(cards, state, attacker)? {
        let AppliedKind::Static(StaticEffect::CantBeBlockedBy(it)) = applied.effect else {
            continue;
        };
        if !applies_to(cards, state, applied, attacker)? {
            continue;
        }
        // An empty selector names every creature, which is "can't be blocked".
        if it.blockers == ObjectSelector::default()
            || matches(cards, state, applied.scope_resolved(), &it.blockers, blocker)?
        {
            return Ok(true);
        }
    }
    Ok(false)
}

/// How much more, in generic mana, a spell costs its caster (CR 601.2f).
///
/// Negative is a reduction; the caller is what refuses to take a cost below its
/// coloured pips.
///
/// # Errors
///
/// As [`is_restricted`].
pub fn cost_modification(
    cards: &CardIndex,
    state: &GameState,
    caster: PlayerId,
    spell: ObjectId,
) -> Result<i32, EngineError> {
    let mut total = 0;
    for applied in &continuous_effects(cards, state, spell)? {
        let AppliedKind::Static(StaticEffect::CostModification(it)) = applied.effect else {
            continue;
        };
        let scope = applied.scope();
        if let Some(who) = &it.caster {
            if !is_player(state, scope, who, caster) {
                continue;
            }
        }
        if matches_printed(cards, state, scope, &it.affects, spell)? {
            total += amount(cards, state, scope, &it.generic)?;
        }
    }
    total += own_cost_modification(cards, state, caster, spell)?;
    Ok(total)
}

/// "This spell costs {1} less to cast …": the card's own cost statics, which
/// work from wherever it is being cast from (CR 601.2f) rather than from the
/// battlefield, read with "you" as its caster.
///
/// One is told apart by its `affects` being `self: true`; a condition on it
/// ("if you control a Wizard") is asked at the moment the cost is worked out.
fn own_cost_modification(
    cards: &CardIndex,
    state: &GameState,
    caster: PlayerId,
    spell: ObjectId,
) -> Result<i32, EngineError> {
    let scope = Scope::new(Some(spell), caster);
    let mut total = 0;
    for ability in &state.card_of(cards, spell)?.abilities {
        // CR 702.41a: affinity is {1} less for each matching permanent.
        if let Ability::Keyword(it) = ability
            && let Keyword::Affinity(affinity) = &it.keyword
        {
            let counted = ObjectSelector {
                zone: Some(Zone::Battlefield),
                controller: Some(PlayerSelector::You),
                ..affinity.selector.clone()
            };
            let count = matching(cards, state, scope, &counted)?.len();
            total -= i32::try_from(count).unwrap_or(i32::MAX);
            continue;
        }
        let Ability::Static(it) = ability else { continue };
        let StaticEffect::CostModification(cost) = &it.effect else { continue };
        if cost.affects.this != Some(true) {
            continue;
        }
        if let Some(condition) = &it.condition
            && !crate::interpreter::eval_condition(cards, state, scope, &Env::new(), condition)?
        {
            continue;
        }
        total += amount(cards, state, scope, &cost.generic)?;
    }
    Ok(total)
}

/// A rule a static ability imposes on a player rather than on an object.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlayerRule {
    /// They may play one more land each turn (CR 305.2).
    AdditionalLandDrop,
    /// They can't gain life.
    CantGainLife,
    /// They may look at the top card of their library any time.
    LookAtTopOfLibrary,
}

/// How many static abilities impose this rule on a player.
///
/// A count rather than a flag because `additionalLandDrop` stacks — two of them
/// are two extra lands — while `cantGainLife` only needs to know whether the
/// count is zero.
///
/// # Errors
///
/// As [`is_restricted`].
pub fn player_rule(
    cards: &CardIndex,
    state: &GameState,
    player: PlayerId,
    rule: PlayerRule,
) -> Result<u32, EngineError> {
    let mut count = 0;
    for applied in &battlefield_effects(cards, state)? {
        let AppliedKind::Static(effect) = applied.effect else { continue };
        let players = match (effect, rule) {
            (StaticEffect::AdditionalLandDrop(it), PlayerRule::AdditionalLandDrop)
            | (StaticEffect::CantGainLife(it), PlayerRule::CantGainLife)
            | (StaticEffect::LookAtTopOfLibrary(it), PlayerRule::LookAtTopOfLibrary) => &it.players,
            _ => continue,
        };
        if is_player(state, applied.scope(), players, player) {
            count += 1;
        }
    }
    Ok(count)
}

/// A permission a static ability gives a player for some spells.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpellPermission {
    /// They may cast it from the top of their library.
    CastFromLibraryTop,
    /// They may spend mana as though it were mana of any type on it.
    SpendManaAsAnyType,
}

/// Whether a static ability gives this player this permission, for this spell
/// when one is named, or for some spell at all when none is.
///
/// The spell is matched as a card wherever it is, the way a cost modification
/// matches the card being cast.
///
/// # Errors
///
/// As [`is_restricted`].
pub fn spell_permission(
    cards: &CardIndex,
    state: &GameState,
    player: PlayerId,
    permission: SpellPermission,
    spell: Option<ObjectId>,
) -> Result<bool, EngineError> {
    for applied in &battlefield_effects(cards, state)? {
        let AppliedKind::Static(effect) = applied.effect else { continue };
        let ((StaticEffect::CastFromLibraryTop(it), SpellPermission::CastFromLibraryTop)
        | (StaticEffect::SpendManaAsAnyType(it), SpellPermission::SpendManaAsAnyType)) =
            (effect, permission)
        else {
            continue;
        };
        let scope = applied.scope();
        if !is_player(state, scope, &it.players, player) {
            continue;
        }
        match spell {
            None => return Ok(true),
            Some(spell) if matches_fields(cards, state, scope, &it.spells, spell, false)? => {
                return Ok(true);
            }
            Some(_) => {}
        }
    }
    Ok(false)
}

/// Whether a player may see the top card of their own library: they may look
/// at it, or they may cast from it, which they could not choose to do blind.
///
/// # Errors
///
/// As [`is_restricted`].
pub fn sees_library_top(
    cards: &CardIndex,
    state: &GameState,
    player: PlayerId,
) -> Result<bool, EngineError> {
    // One walk for both statics: this is asked for every view that is built.
    for applied in &battlefield_effects(cards, state)? {
        let AppliedKind::Static(effect) = applied.effect else { continue };
        let players = match effect {
            StaticEffect::LookAtTopOfLibrary(it) => &it.players,
            StaticEffect::CastFromLibraryTop(it) => &it.players,
            _ => continue,
        };
        if is_player(state, applied.scope(), players, player) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The maximum hand size a player has at cleanup (CR 402.2).
///
/// `None` is "no maximum", which is what an effect that says so means; the
/// game's own default is the caller's, because it is a rule of the format and
/// not of the board.
///
/// # Errors
///
/// As [`is_restricted`].
pub fn max_hand_size(
    cards: &CardIndex,
    state: &GameState,
    player: PlayerId,
) -> Result<Option<Option<u32>>, EngineError> {
    let mut found = None;
    for applied in &battlefield_effects(cards, state)? {
        let AppliedKind::Static(StaticEffect::MaxHandSize(it)) = applied.effect else { continue };
        if !is_player(state, applied.scope(), &it.players, player) {
            continue;
        }
        found = Some(match &it.size {
            Some(size) => Some(
                u32::try_from(amount(cards, state, applied.scope(), size)?.max(0)).unwrap_or(0),
            ),
            None => None,
        });
    }
    Ok(found)
}

/// Whether a card may be cast at instant speed because something says so.
///
/// The keyword on the card itself is [`Characteristics::has`]'s business; this
/// is the static ability that hands flash to something else.
///
/// # Errors
///
/// As [`is_restricted`].
pub fn has_granted_flash(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
) -> Result<bool, EngineError> {
    for applied in &battlefield_effects(cards, state)? {
        let AppliedKind::Static(StaticEffect::HasFlash(_)) = applied.effect else { continue };
        if applies_to(cards, state, applied, id)? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The counters and the tapped state a permanent enters the battlefield with.
///
/// Read by [`crate::replacements`] the moment the permanent arrives, which is
/// the only moment CR 614.1c gives it.
///
/// # Errors
///
/// As [`is_restricted`].
pub fn entry_modifiers(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
) -> Result<(bool, Vec<(CounterKind, i32)>), EngineError> {
    let mut tapped = false;
    let mut counters = Vec::new();
    for applied in &continuous_effects(cards, state, id)? {
        let AppliedKind::Static(effect) = applied.effect else { continue };
        match effect {
            StaticEffect::EntersTapped(_) if applies_to(cards, state, applied, id)? => {
                tapped = true;
            }
            StaticEffect::EntersWithCounters(it) if applies_to(cards, state, applied, id)? => {
                counters.push((it.counter, amount(cards, state, applied.scope(), &it.amount)?));
            }
            _ => {}
        }
    }
    Ok((tapped, counters))
}

/// Printed power or toughness as a number; `*` and friends count as nothing.
fn printed_number(printed: Option<&str>) -> i32 {
    printed.and_then(|it| it.parse().ok()).unwrap_or(0)
}

/// One continuous effect that is applying right now (CR 611).
///
/// The effect is **borrowed**: a static ability's lives in the card index and a
/// floating one's in the state, both of which outlive any single query, and
/// this list is rebuilt for every characteristic anybody asks about.
#[derive(Debug, Clone)]
struct Applied<'a> {
    /// What it does.
    effect: AppliedKind<'a>,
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

/// What a continuous effect does, once layer 2 has been taken out of the list.
///
/// A card's static ability and a floating effect say the same things, but one is
/// a `StaticEffect` in the index and the other a [`Continuous`] on the state, so
/// this is the shape both of them are read through. Control changes are absent
/// on purpose: they are [`controller_of`]'s, and folding them in here would mean
/// asking for characteristics to find out who controls something.
#[derive(Debug, Clone, Copy)]
enum AppliedKind<'a> {
    /// A rule a card's own vocabulary can say.
    Static(&'a StaticEffect),
    /// Every ability gone (CR 613.1f), which no card says on its own.
    LoseAllAbilities,
}

impl<'a> AppliedKind<'a> {
    /// The floating effect as one of these, or `None` for a control change.
    const fn of(effect: &'a Continuous) -> Option<Self> {
        match effect {
            Continuous::Static { effect } => Some(Self::Static(effect)),
            Continuous::LoseAllAbilities => Some(Self::LoseAllAbilities),
            // Layer 2 is `controller_of`, and a damage shield is not a layer at
            // all — [`crate::replacements`] spends those.
            Continuous::Control { .. }
            | Continuous::PreventDamage { .. }
            | Continuous::Replacement { .. }
            | Continuous::MayPlay => None,
        }
    }
}

impl Applied<'_> {
    /// The scope its selectors and amounts are read in, which never recurses.
    const fn scope(&self) -> Scope {
        Scope::new(self.source, self.controller).as_printed()
    }

    /// The same, allowed to consult the layers.
    ///
    /// Only for a question asked from *outside* the layer computation — whether
    /// one creature may block another, say — where recursing is exactly right.
    const fn scope_resolved(&self) -> Scope {
        Scope::new(self.source, self.controller)
    }
}

/// Every continuous effect in the game, in timestamp order.
///
/// `about` is the object being asked about, and it is here for one case:
/// CR 604.3 says a characteristic-defining ability applies in every zone, so an
/// object off the battlefield still reads its own. Everything else applies from
/// the battlefield only.
fn continuous_effects<'a>(
    cards: &'a CardIndex,
    state: &'a GameState,
    about: ObjectId,
) -> Result<Vec<Applied<'a>>, EngineError> {
    let mut applied = battlefield_effects(cards, state)?;
    if state.object(about).zone != Zone::Battlefield {
        applied.extend(self_effects(cards, state, about)?);
        applied.sort_by_key(|it| it.timestamp);
    }
    Ok(applied)
}

/// Every continuous effect the battlefield and the floating list carry.
fn battlefield_effects<'a>(
    cards: &'a CardIndex,
    state: &'a GameState,
) -> Result<Vec<Applied<'a>>, EngineError> {
    let mut applied = Vec::new();
    for id in &state.zones.battlefield {
        let object = state.object(*id);
        let card = state.card_of(cards, *id)?;
        for ability in &card.abilities {
            let Ability::Static(it) = ability else { continue };
            let scope = Scope::new(Some(*id), controller_of(state, *id)).as_printed();
            let holds = match &it.condition {
                Some(condition) => {
                    crate::interpreter::eval_condition(cards, state, scope, &Env::new(), condition)?
                }
                None => true,
            };
            if holds {
                applied.push(Applied {
                    effect: AppliedKind::Static(&it.effect),
                    source: Some(*id),
                    controller: scope.controller,
                    affected: None,
                    timestamp: object.timestamp,
                });
            }
        }
    }
    for floating in &state.effects {
        let Some(effect) = AppliedKind::of(&floating.effect) else { continue };
        applied.push(Applied {
            effect,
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

/// The characteristic-defining abilities an off-battlefield object reads off
/// its own card (CR 604.3).
fn self_effects<'a>(
    cards: &'a CardIndex,
    state: &GameState,
    id: ObjectId,
) -> Result<Vec<Applied<'a>>, EngineError> {
    let card = state.card_of(cards, id)?;
    let controller = controller_of(state, id);
    let timestamp = state.object(id).timestamp;
    Ok(card
        .abilities
        .iter()
        .filter_map(|ability| match ability {
            Ability::Static(it) if matches!(it.effect, StaticEffect::Cda(_)) => Some(Applied {
                effect: AppliedKind::Static(&it.effect),
                source: Some(id),
                controller,
                affected: None,
                timestamp,
            }),
            _ => None,
        })
        .collect())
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
    let scope = applied.scope();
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
/// nobody's power and toughness. Those are read by [`player_rule`],
/// [`max_hand_size`] and [`cost_modification`], which know which player or which
/// spell they are asking about.
fn affects_of(effect: AppliedKind<'_>) -> Option<&Affected> {
    let AppliedKind::Static(effect) = effect else { return None };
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
        | StaticEffect::DoesntUntap(it)
        | StaticEffect::CantBeCountered(it)
        | StaticEffect::HasFlash(it) => Some(&it.affects),
        StaticEffect::CostModification(_)
        | StaticEffect::AdditionalLandDrop(_)
        | StaticEffect::MaxHandSize(_)
        | StaticEffect::CantGainLife(_)
        | StaticEffect::CastFromGraveyard(_)
        | StaticEffect::LookAtTopOfLibrary(_)
        | StaticEffect::CastFromLibraryTop(_)
        | StaticEffect::SpendManaAsAnyType(_) => None,
    }
}

/// The object a static ability's reference names.
///
/// Only the three references a static ability can carry; everything else is a
/// choice made during resolution and belongs to [`crate::interpreter`].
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
/// Hexproof (CR 702.11) and the long-hand `cantBeTargeted` static both end up
/// here. **Ward does not**: it is a trigger now (CR 702.21 and
/// [`crate::keywords`]), so a warded permanent is a legal target whose
/// controller gets paid for it.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] if the permanent's card is missing.
pub fn is_untargetable_by(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
    chooser: PlayerId,
    source: Option<ObjectId>,
) -> Result<bool, EngineError> {
    if controller_of(state, id) != chooser {
        let it = characteristics(cards, state, id)?;
        if it.has(&Keyword::Hexproof) {
            return Ok(true);
        }
        // CR 702.11d: hexproof from a quality is read off the source, as the
        // card it is wherever it is: a spell on the stack, or the permanent an
        // ability comes from.
        if let Some(source) = source {
            for keyword in &it.keywords() {
                let Keyword::HexproofFrom(from) = keyword else { continue };
                let selector = ObjectSelector {
                    zone: Some(state.object(source).zone),
                    ..from.selector.clone()
                };
                if matches(cards, state, Scope::new(Some(id), chooser), &selector, source)? {
                    return Ok(true);
                }
            }
        }
    }
    for applied in &continuous_effects(cards, state, id)? {
        let AppliedKind::Static(StaticEffect::CantBeTargeted(it)) = applied.effect else {
            continue;
        };
        if is_player(state, applied.scope(), &it.by, chooser)
            && applies_to(cards, state, applied, id)?
        {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Whether an object matches a selector, after layers.
///
/// This is the one targeting, counting and state-based actions use — unless the
/// scope says otherwise, which is what stops the layer code recursing into
/// itself.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] for a card missing from the index, and
/// [`EngineError::NotImplemented`] for an amount the engine cannot evaluate.
pub fn matches(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    selector: &ObjectSelector,
    id: ObjectId,
) -> Result<bool, EngineError> {
    matches_with(cards, state, scope, selector, id, !scope.printed)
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
    // A selector with no zone means the battlefield, which is where all but a
    // handful of Magic's words look (CR 109.2).
    if state.object(id).zone != selector.zone.unwrap_or(Zone::Battlefield) {
        return Ok(false);
    }
    matches_fields(cards, state, scope, selector, id, resolved)
}

/// Every selector field but `zone`, which an `anyOf` alternative inherits from
/// the selector around it rather than saying again, and which a damage
/// trigger's source does without (it is matched wherever it is).
///
/// The selector's own fields go first, so an object they already rule out
/// never pays for working out each alternative.
pub(crate) fn matches_fields(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    selector: &ObjectSelector,
    id: ObjectId,
    resolved: bool,
) -> Result<bool, EngineError> {
    if !matches_own_fields(cards, state, scope, selector, id, resolved)? {
        return Ok(false);
    }
    if selector.any_of.is_empty() {
        return Ok(true);
    }
    for alternative in &selector.any_of {
        if matches_fields(cards, state, scope, alternative, id, resolved)? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Every field [`matches_fields`] reads but `anyOf`.
fn matches_own_fields(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    selector: &ObjectSelector,
    id: ObjectId,
    resolved: bool,
) -> Result<bool, EngineError> {
    let object = state.object(id);
    let card = state.card_of(cards, id)?;
    // `is`: "equipped creature" is exactly the one object the source is attached to.
    if !selector.supertypes.iter().all(|want| card.printed.supertypes.contains(want))
        || selector.is.as_ref().is_some_and(|is| object_of_ref(state, scope, is) != Some(id))
    {
        return Ok(false);
    }
    if let Some(who) = &selector.controller {
        if !is_player(state, scope, who, controller_of(state, id)) {
            return Ok(false);
        }
    }
    if selector.tapped.is_some_and(|it| it != object.tapped)
        || selector.token.is_some_and(|it| it != object.token)
        || selector.named.as_ref().is_some_and(|it| *it != card.name)
        || selector.other.is_some_and(|other| other && scope.source == Some(id))
        || selector.this.is_some_and(|this| this != (scope.source == Some(id)))
        || selector
            .entered_this_turn
            .is_some_and(|it| it != (object.entered_turn == Some(state.turn.number)))
        || selector
            .put_into_graveyard_this_turn
            .is_some_and(|it| it != (object.graveyard_turn == Some(state.turn.number)))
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

    // Everything left is a characteristic, so it is read once: from the layers
    // when we are allowed to, and off the printed card when we are not.
    let printed = &card.printed;
    let it = if resolved { Some(characteristics(cards, state, id)?) } else { None };
    let (types, subtypes, colors) = match &it {
        Some(it) => (&it.types, &it.subtypes, &it.colors),
        None => (&printed.types, &printed.subtypes, &printed.colors),
    };
    if !selector.types.iter().all(|want| types.contains(want))
        || !selector.subtypes.iter().all(|want| subtypes.contains(want))
        || !selector.colors.iter().all(|want| colors.contains(want))
        || selector.excluding_types.iter().any(|not| types.contains(not))
        || selector.excluding_subtypes.iter().any(|not| subtypes.contains(not))
    {
        return Ok(false);
    }
    if !selector.keywords.is_empty() || !selector.excluding_keywords.is_empty() {
        let has = |wanted: &Keyword| match &it {
            Some(it) => it.has(wanted),
            None => card.abilities.iter().any(|ability| match ability {
                Ability::Keyword(printed) => discriminant(&printed.keyword) == discriminant(wanted),
                _ => false,
            }),
        };
        if !selector.keywords.iter().all(has) || selector.excluding_keywords.iter().any(has) {
            return Ok(false);
        }
    }
    if selector.mana_value.is_some() || selector.power.is_some() || selector.toughness.is_some() {
        let (power, toughness) = match &it {
            Some(it) => (it.power, it.toughness),
            None => (
                printed_number(printed.power.as_deref()),
                printed_number(printed.toughness.as_deref()),
            ),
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
    let against =
        crate::interpreter::eval_amount(cards, state, scope, &Env::new(), &comparison.value)?;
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

/// Every object matching a selector, in arrival order.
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

/// The cards outside their owner's hand this player may play now, because a
/// resolution said so ("until the end of your next turn, you may play that
/// card"): each `mayPlay` effect of theirs, on the cards it still names.
#[must_use]
pub fn may_play(state: &GameState, player: PlayerId) -> Vec<ObjectId> {
    state
        .effects
        .iter()
        .filter(|it| it.controller == player && matches!(it.effect, Continuous::MayPlay))
        .flat_map(|it| it.affected.iter().filter_map(|object| state.resolve(*object)))
        .map(|it| it.id)
        .collect()
}
