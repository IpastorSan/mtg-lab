//! The verbs: one arm per thing a card can say it does.
//!
//! [`crate::frames`] owns the machine that runs a resolution; this module owns
//! what each step of it *means*. [`run_effect`] is the whole vocabulary of the
//! DSL in one `match`, and because `carddsl::Effect` is a closed enum, Rust will
//! not let that `match` miss a verb: adding one to the DSL breaks this build
//! until somebody decides what it does, which is the point of a closed schema.
//!
//! # Asking a player something, halfway through
//!
//! Six verbs cannot be carried out without a decision — `choose`, `may`, `scry`,
//! `surveil`, `discard` and `searchLibrary`, plus `unlessPays` and the
//! `counter … unless its controller pays` that ward is built out of. None of
//! them can call a player, so they **park**: [`Run::ask`] looks for the answer
//! in the frame's environment under a key derived from the effect's own position
//! ([`crate::frames::ask_key`]), and if it is not there, puts the question in
//! [`crate::state::Pending`] and returns [`Flow::Parked`]. The effect runs again
//! when the answer arrives and this time finds it. There is no "resume" branch
//! anywhere in this file, which is the property that makes the parking protocol
//! worth its ceremony.
//!
//! # Subframes, and why they do not inherit answers
//!
//! `if`, `forEach`, `let`, `choose`, `may`, `repeat` and `unlessPays` all run
//! *other* effects, and they do it by pushing a [`crate::frames::Frame`] rather
//! than by recursing — a recursion could not be paused. The child inherits the
//! parent's bindings (its targets, its `let`s, what the trigger remembered) but
//! never its **answers**: both frames number their effects from zero, so an
//! inherited `ask:0` would be the parent's answer handed to the child's first
//! question. [`child_env`] is the one line that stops it.
//!
//! # What is still refused
//!
//! Nothing: every verb in v1 has an arm. Two of them do less than the rules
//! allow and say so where they are implemented — `addMana` picks the first half
//! of a hybrid symbol rather than asking, and `repeat` is capped. Both are
//! recorded in `docs/engine-design.md`.

use carddsl::amount::{Amount, CounterKind, Rounding};
use carddsl::card::CardType;
use carddsl::condition::Condition;
use carddsl::cost::Cost;
use carddsl::duration::Duration;
use carddsl::effect::Effect;
use carddsl::keyword::Keyword;
use carddsl::selector::{Affected, AffectedMatching, ObjectSelector, Ref, Zone};
use carddsl::static_effect::{
    AddTypes, CantBeBlockedBy, GrantAbility, GrantKeywords, ModifyPt, Restriction, SetPt,
    StaticEffect,
};

use crate::costs;
use crate::decision::{
    ArrangeCardsRequest, ArrangePurpose, CARD, Choice, ChooseCardsRequest, ChoosePurpose, Decision,
    DecisionRequest, YesNoRequest, choice_for, object_in_id,
};
use crate::error::EngineError;
use crate::events::{self, GameEvent};
use crate::frames::{Env, EnvValue, Flow, Frame, KICKED_KEY, Scope, X_KEY, ask_key, target_key};
use crate::layers::{self, characteristics, controller_of};
use crate::state::{
    CardIndex, Continuous, DelayedTrigger, FloatingEffect, GameState, ObjectId, ObjectRef, Pending,
    PlayerId,
};

/// The most times a `repeat` will go round.
///
/// Nothing in the Standard pool repeats a hundred times, and a card that
/// computed its count from a life total could otherwise turn one resolution into
/// a hang. A cap is a wrong card; no cap is a wrong engine.
const REPEAT_CAP: u32 = 100;

/// Run one effect on behalf of the player whose frame it is.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] for a card missing from the index, and
/// [`EngineError::IllegalDecision`] for an answer that was not on offer.
pub(crate) fn run_effect(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    scope: Scope,
    env: &Env,
    pc: usize,
    effect: &Effect,
) -> Result<Flow, EngineError> {
    Run { cards, state, events, scope, env, pc }.effect(effect)
}

/// One effect, running: everything it is allowed to touch, in one borrow.
///
/// A struct rather than eight parameters threaded through thirty helpers. It is
/// built per effect and dropped at the end of it, so nothing here outlives the
/// resolution step it belongs to.
struct Run<'a> {
    cards: &'a CardIndex,
    state: &'a mut GameState,
    events: &'a mut Vec<GameEvent>,
    scope: Scope,
    env: &'a Env,
    pc: usize,
}

impl Run<'_> {
    /// Dispatch one verb, in the six groups `carddsl::effect` declares them in.
    fn effect(&mut self, effect: &Effect) -> Result<Flow, EngineError> {
        match effect {
            // --- what happens to a permanent ---
            Effect::DealDamage(it) => self.deal_damage(it),
            Effect::Destroy(it) => self.destroy(&it.target),
            Effect::Tap(it) => self.set_tapped(&it.target, true),
            Effect::Untap(it) => self.set_tapped(&it.target, false),
            Effect::Fight(it) => self.fight(&it.first, &it.second),
            Effect::PreventDamage(it) => self.prevent_damage(it),
            Effect::Counter(it) => self.counter(it),

            // --- zones ---
            Effect::Exile(it) => self.exile(it),
            Effect::ReturnToHand(it) => self.move_each(&it.target, Zone::Hand),
            Effect::PutOntoBattlefield(it) => self.put_onto_battlefield(it),
            Effect::Sacrifice(it) => self.sacrifice(&it.target),
            Effect::Attach(it) => self.attach(it),
            Effect::SearchLibrary(it) => self.search_library(it),
            Effect::RevealUntil(it) => self.reveal_until(it),
            Effect::ExileTopMayPlay(it) => self.exile_top_may_play(it),
            Effect::LookAtTop(it) => self.look_at_top_take(it),
            Effect::SeparatePiles(it) => self.separate_piles(it),
            Effect::CreateToken(it) => self.create_tokens(it),
            Effect::CreateTokenCopy(it) => self.create_token_copy(it),

            // --- cards, life and mana ---
            Effect::Draw(it) => self.draw(it),
            Effect::Discard(it) => self.discard(it),
            Effect::Mill(it) => self.mill(it),
            Effect::GainLife(it) => self.change_life(it, true),
            Effect::LoseLife(it) => self.change_life(it, false),
            Effect::Scry(it) => self.look_at_top(it, ArrangePurpose::Scry),
            Effect::Surveil(it) => self.look_at_top(it, ArrangePurpose::Surveil),
            Effect::AddMana(it) => self.add_mana(it),

            // --- characteristics ---
            Effect::PumpPt(it) => self.pump(it),
            Effect::SetPt(it) => self.set_pt(it),
            Effect::GainKeyword(it) => self.gain_keywords(it),
            Effect::GrantAbility(it) => self.grant_ability(it),
            Effect::LoseAllAbilities(it) => {
                self.floating(&it.target, Continuous::LoseAllAbilities, it.duration)
            }
            Effect::AddType(it) => self.add_type(it),
            Effect::CantAttack(it) => self.restrict(it, restriction(StaticEffect::CantAttack)),
            Effect::CantBlock(it) => self.restrict(it, restriction(StaticEffect::CantBlock)),
            Effect::CantBeBlocked(it) => self.restrict(it, |affects| {
                StaticEffect::CantBeBlockedBy(CantBeBlockedBy {
                    affects,
                    // Nothing at all may block it, which the empty selector says.
                    blockers: ObjectSelector::default(),
                })
            }),

            // --- counters and control ---
            Effect::AddCounters(it) => self.counters(&it.target, it.counter, &it.amount, true),
            Effect::RemoveCounters(it) => self.counters(&it.target, it.counter, &it.amount, false),
            Effect::GainControl(it) => self.gain_control(it),

            // --- control flow ---
            Effect::If(it) => self.branch(it),
            Effect::ForEach(it) => self.for_each(it),
            Effect::Let(it) => self.bind_let(it),
            Effect::Choose(it) => self.choose(it),
            Effect::May(it) => self.may(it),
            Effect::Repeat(it) => self.repeat(it),
            Effect::DelayedTrigger(it) => Ok(self.delayed_trigger(it)),
            Effect::UnlessPays(it) => self.unless_pays(it),
            Effect::MayPay(it) => self.may_pay(it),
            Effect::ReflexiveTrigger(it) => Ok(self.reflexive_trigger(it)),
            Effect::CreateReplacement(it) => {
                let objects = self.objects(&it.target)?;
                let affected =
                    objects.iter().map(|id| self.state.object(*id).reference()).collect();
                let effect = Continuous::Replacement {
                    event: Box::new(it.event.clone()),
                    replace_with: Box::new(it.replace_with.clone()),
                };
                self.push_floating(affected, Vec::new(), effect, it.duration);
                Ok(Flow::Next)
            }

            // --- the turn ---
            Effect::AdditionalCombatPhase(_) => {
                self.state.turn.extra_combats += 1;
                Ok(Flow::Next)
            }
        }
    }

    // --- what happens to a permanent -----------------------------------------

    /// CR 119: deal damage from the source of this ability.
    fn deal_damage(&mut self, it: &carddsl::effect::DealDamage) -> Result<Flow, EngineError> {
        let amount = self.count(&it.amount)?;
        let source = match &it.source {
            None => {
                DamageSource::of(self.cards, self.state, self.scope.source, self.scope.controller)?
            }
            // CR 120.3: another object deals it, with its own abilities and its
            // own controller; one that has left deals nothing.
            Some(dealer) => match self.objects(dealer)?.first() {
                Some(&id) => DamageSource::of(
                    self.cards,
                    self.state,
                    Some(id),
                    controller_of(self.state, id),
                )?,
                None => return Ok(Flow::Next),
            },
        };
        let mut dealt = 0;
        for hit in hits_of(self.state, self.scope, self.env, &it.target)? {
            dealt += match hit {
                Hit::Object(id) => {
                    damage_object(self.cards, self.state, self.events, id, amount, &source)
                }
                Hit::Player(player) => {
                    damage_player(self.cards, self.state, self.events, player, amount, &source)
                }
            };
        }
        gain_lifelink(self.cards, self.state, self.events, &source, dealt);
        Ok(Flow::Next)
    }

    /// CR 701.7: destroy each permanent the reference names.
    fn destroy(&mut self, target: &Ref) -> Result<Flow, EngineError> {
        for id in self.objects(target)? {
            crate::sba::destroy(self.cards, self.state, self.events, id)?;
        }
        Ok(Flow::Next)
    }

    /// Tap or untap each permanent the reference names.
    fn set_tapped(&mut self, target: &Ref, tapped: bool) -> Result<Flow, EngineError> {
        for id in self.objects(target)? {
            if self.state.object(id).zone == Zone::Battlefield {
                events::set_tapped(self.cards, self.state, self.events, id, tapped);
            }
        }
        Ok(Flow::Next)
    }

    /// CR 701.13: two creatures deal damage equal to their power to each other.
    fn fight(&mut self, first: &Ref, second: &Ref) -> Result<Flow, EngineError> {
        let (Some(left), Some(right)) =
            (self.objects(first)?.first().copied(), self.objects(second)?.first().copied())
        else {
            return Ok(Flow::Next);
        };
        // Both sides are read before either is hurt: a creature that dies to the
        // first half still deals its damage (CR 701.13a).
        let punches = [(left, right), (right, left)];
        let mut blows = Vec::with_capacity(2);
        for (hitter, victim) in punches {
            let it = characteristics(self.cards, self.state, hitter)?;
            let source = DamageSource::new(
                self.state.object(hitter).reference(),
                controller_of(self.state, hitter),
                &it,
            );
            blows.push((source, victim, u32::try_from(it.power.max(0)).unwrap_or(0)));
        }
        for (source, victim, amount) in blows {
            let dealt = damage_object(self.cards, self.state, self.events, victim, amount, &source);
            gain_lifelink(self.cards, self.state, self.events, &source, dealt);
        }
        Ok(Flow::Next)
    }

    /// CR 615: put a shield on something, to be spent by the next damage.
    fn prevent_damage(&mut self, it: &carddsl::effect::PreventDamage) -> Result<Flow, EngineError> {
        let remaining = match &it.amount {
            Some(amount) => Some(self.count(amount)?),
            None => None,
        };
        let mut objects = Vec::new();
        let mut players = Vec::new();
        for hit in hits_of(self.state, self.scope, self.env, &it.target)? {
            match hit {
                Hit::Object(id) => objects.push(self.state.object(id).reference()),
                Hit::Player(player) => players.push(player),
            }
        }
        if objects.is_empty() && players.is_empty() {
            return Ok(Flow::Next);
        }
        self.push_floating(objects, players, Continuous::PreventDamage { remaining }, it.duration);
        Ok(Flow::Next)
    }

    /// CR 701.5: counter a spell or ability, unless somebody pays for it.
    fn counter(&mut self, it: &carddsl::effect::CounterSpell) -> Result<Flow, EngineError> {
        for id in self.objects(&it.target)? {
            if self.state.object(id).zone != Zone::Stack {
                continue;
            }
            if !it.unless_pays.is_empty() {
                // CR 701.5b: "unless its controller pays" asks the controller of
                // the *countered* spell, not whoever is countering it.
                let payer = controller_of(self.state, id);
                match self.offer_to_pay(&id.0.to_string(), payer, &it.unless_pays)? {
                    None => return Ok(Flow::Parked),
                    Some(true) => continue,
                    Some(false) => {}
                }
            }
            counter_spell(self.cards, self.state, self.events, id);
        }
        Ok(Flow::Next)
    }

    // --- zones ----------------------------------------------------------------

    /// CR 406: exile, for good or until a moment the card names.
    fn exile(&mut self, it: &carddsl::effect::Exile) -> Result<Flow, EngineError> {
        for id in self.objects(&it.target)? {
            let object = events::move_zone(self.cards, self.state, self.events, id, Zone::Exile);
            events::emit(self.cards, self.state, self.events, GameEvent::Exiled { object });
            let Some(when) = it.until else { continue };
            // What comes back is *this* object, so the delayed trigger carries a
            // reference to it rather than a selector that would find whatever is
            // in exile when the moment arrives.
            let mut env = Env::new();
            env.insert(EXILED.to_owned(), EnvValue::Object { object });
            self.state.delayed_triggers.push(DelayedTrigger {
                source: self.scope.source.map(|id| self.state.object(id).reference()),
                controller: self.scope.controller,
                when,
                program: vec![Effect::PutOntoBattlefield(carddsl::effect::PutOntoBattlefield {
                    target: Ref::Var(carddsl::selector::VarRef { name: EXILED.to_owned() }),
                    controller: None,
                    tapped: false,
                    counters: None,
                })],
                env,
            });
        }
        Ok(Flow::Next)
    }

    /// Move everything a reference names into one zone.
    fn move_each(&mut self, target: &Ref, to: Zone) -> Result<Flow, EngineError> {
        for id in self.objects(target)? {
            events::move_zone(self.cards, self.state, self.events, id, to);
        }
        Ok(Flow::Next)
    }

    /// CR 614.12: put something onto the battlefield from wherever it is.
    fn put_onto_battlefield(
        &mut self,
        it: &carddsl::effect::PutOntoBattlefield,
    ) -> Result<Flow, EngineError> {
        let controller = match &it.controller {
            Some(reference) => self.players(reference)?.first().copied(),
            None => None,
        };
        for id in self.objects(&it.target)? {
            if let Some(player) = controller {
                self.state.object_mut(id).controller = player;
            }
            events::move_zone(self.cards, self.state, self.events, id, Zone::Battlefield);
            if self.state.object(id).zone != Zone::Battlefield {
                continue;
            }
            if it.tapped {
                self.state.object_mut(id).tapped = true;
            }
            if let Some(counters) = &it.counters {
                let amount = self.count(&counters.amount)?;
                add_counters(self.cards, self.state, self.events, id, counters.counter, amount);
            }
        }
        Ok(Flow::Next)
    }

    /// CR 701.17: its controller sacrifices it.
    fn sacrifice(&mut self, target: &Ref) -> Result<Flow, EngineError> {
        for id in self.objects(target)? {
            sacrifice(self.cards, self.state, self.events, id);
        }
        Ok(Flow::Next)
    }

    /// CR 701.3: move an Aura or an Equipment onto something.
    fn attach(&mut self, it: &carddsl::effect::Attach) -> Result<Flow, EngineError> {
        let attachment = match &it.attachment {
            Some(reference) => self.objects(reference)?.first().copied(),
            // "Attach this" is the equip template's shape, and the source is it.
            None => self.scope.source,
        };
        let (Some(attachment), Some(host)) = (attachment, self.objects(&it.to)?.first().copied())
        else {
            return Ok(Flow::Next);
        };
        crate::attach::attach(self.cards, self.state, self.events, attachment, host);
        Ok(Flow::Next)
    }

    /// CR 701.19: search a library, take what was found, and shuffle.
    fn search_library(&mut self, it: &carddsl::effect::SearchLibrary) -> Result<Flow, EngineError> {
        let count = self.count(&it.count)?;
        let selector = ObjectSelector { zone: Some(Zone::Library), ..it.selector.clone() };
        for player in self.players(&it.player)? {
            let found: Vec<ObjectId> = self
                .state
                .player(player)
                .library
                .clone()
                .into_iter()
                .filter(|id| {
                    layers::matches(self.cards, self.state, self.scope, &selector, *id)
                        .unwrap_or(false)
                })
                .collect();
            let choices: Vec<Choice> =
                found.iter().map(|id| choice_for(self.cards, self.state, *id)).collect();
            let request = DecisionRequest::ChooseCards(ChooseCardsRequest {
                player,
                purpose: ChoosePurpose::Search,
                choices: choices.clone(),
                // CR 701.19a: a search may always find nothing.
                min: 0,
                max: count.min(u32::try_from(choices.len()).unwrap_or(u32::MAX)),
            });
            let Some(answer) = self.ask(&suffix_for(player), request) else {
                return Ok(Flow::Parked);
            };
            for id in chosen_objects(&answer, &choices, 0, count)? {
                events::move_zone(self.cards, self.state, self.events, id, it.to);
                if it.to == Zone::Battlefield && it.tapped {
                    self.state.object_mut(id).tapped = true;
                }
            }
            shuffle(self.cards, self.state, self.events, player);
        }
        Ok(Flow::Next)
    }

    /// Exile the top cards and let the player play the chosen ones for a while.
    ///
    /// The cards are exiled before the question, so nobody is ever asked about
    /// a library card. A parked question resumes with its answer and does not
    /// exile again: the answer names the cards, which are in exile by then.
    fn exile_top_may_play(
        &mut self,
        it: &carddsl::effect::ExileTopMayPlay,
    ) -> Result<Flow, EngineError> {
        let count = self.count(&it.count)? as usize;
        for player in self.players(&it.player)? {
            let suffix = suffix_for(player);
            let answered = self.env.get(&ask_key(self.pc, &suffix)).is_some();
            let exiled: Vec<ObjectId> = if answered {
                // Every card of theirs in exile; the answer was checked against
                // the ones actually offered before it got here.
                let exile = &self.state.zones.exile;
                exile.iter().copied().filter(|id| self.state.object(*id).owner == player).collect()
            } else {
                let top: Vec<ObjectId> =
                    self.state.player(player).library.iter().take(count).copied().collect();
                for id in &top {
                    events::move_zone(self.cards, self.state, self.events, *id, Zone::Exile);
                }
                top
            };
            let most = match &it.choose {
                Some(choose) => self.count(choose)?,
                None => u32::try_from(count).unwrap_or(u32::MAX),
            }
            .min(u32::try_from(exiled.len().min(count)).unwrap_or(u32::MAX));
            let chosen = if !answered && most as usize == exiled.len() {
                exiled
            } else {
                let choices: Vec<Choice> =
                    exiled.iter().map(|id| choice_for(self.cards, self.state, *id)).collect();
                let request = DecisionRequest::ChooseCards(ChooseCardsRequest {
                    player,
                    purpose: ChoosePurpose::Exile,
                    choices: choices.clone(),
                    min: most,
                    max: most,
                });
                let Some(answer) = self.ask(&suffix, request) else {
                    return Ok(Flow::Parked);
                };
                chosen_objects(&answer, &choices, most, most)?
            };
            let affected = chosen.iter().map(|id| self.state.object(*id).reference()).collect();
            self.push_floating(affected, Vec::new(), Continuous::MayPlay, it.duration);
            // The permission is the player's, whoever's effect made it.
            if let Some(floating) = self.state.effects.last_mut() {
                floating.controller = player;
            }
        }
        Ok(Flow::Next)
    }

    /// Reveal from the top until a card matches: it goes where the effect
    /// says, and the rest go to the bottom in a random order.
    fn reveal_until(&mut self, it: &carddsl::effect::RevealUntil) -> Result<Flow, EngineError> {
        let selector = ObjectSelector { zone: Some(Zone::Library), ..it.selector.clone() };
        for player in self.players(&it.player)? {
            let library = self.state.player(player).library.clone();
            let hit = library.iter().position(|id| {
                layers::matches(self.cards, self.state, self.scope, &selector, *id).unwrap_or(false)
            });
            // With nothing to stop at, the whole library is revealed and goes
            // back in a random order.
            let revealed = hit.unwrap_or(library.len());
            if let Some(at) = hit {
                events::move_zone(self.cards, self.state, self.events, library[at], it.to);
            }
            self.bottom_at_random(player, &library[..revealed]);
        }
        Ok(Flow::Next)
    }

    /// Look at the top cards, take up to some that match, and put the rest
    /// on the bottom in a random order.
    fn look_at_top_take(&mut self, it: &carddsl::effect::LookAtTop) -> Result<Flow, EngineError> {
        let count = self.count(&it.count)? as usize;
        let most = self.count(&it.up_to)?;
        let selector = ObjectSelector { zone: Some(Zone::Library), ..it.selector.clone() };
        for player in self.players(&it.player)? {
            let library = &self.state.player(player).library;
            let top: Vec<ObjectId> = library.iter().take(count).copied().collect();
            let choices: Vec<Choice> = top
                .iter()
                .filter(|id| {
                    layers::matches(self.cards, self.state, self.scope, &selector, **id)
                        .unwrap_or(false)
                })
                .map(|id| choice_for(self.cards, self.state, *id))
                .collect();
            let most = most.min(u32::try_from(choices.len()).unwrap_or(u32::MAX));
            let taken = if most == 0 {
                Vec::new()
            } else {
                // Looking at library cards is a private look, as a search is: only
                // this player is shown them.
                let request = DecisionRequest::ChooseCards(ChooseCardsRequest {
                    player,
                    purpose: ChoosePurpose::Search,
                    choices: choices.clone(),
                    min: 0,
                    max: most,
                });
                let Some(answer) = self.ask(&suffix_for(player), request) else {
                    return Ok(Flow::Parked);
                };
                chosen_objects(&answer, &choices, 0, most)?
            };
            for id in &taken {
                events::move_zone(self.cards, self.state, self.events, *id, it.to);
            }
            let rest: Vec<ObjectId> = top.into_iter().filter(|id| !taken.contains(id)).collect();
            self.bottom_at_random(player, &rest);
        }
        Ok(Flow::Next)
    }

    /// Split the top of a library into two piles and let a player pick one.
    ///
    /// Two questions under the same effect: the separator's, a private look
    /// like a search, and the chooser's, which names the face-up cards and only
    /// counts the face-down ones. The piles are options of a `chooseMode`
    /// request: picking one of two labelled options is that question's shape,
    /// and every pilot already answers it.
    fn separate_piles(&mut self, it: &carddsl::effect::SeparatePiles) -> Result<Flow, EngineError> {
        use crate::cast::mode_id;
        let count = self.count(&it.count)? as usize;
        let Some(separator) = self.players(&it.player)?.first().copied() else {
            return Ok(Flow::Next);
        };
        let Some(chooser) = self.players(&it.chooser)?.first().copied() else {
            return Ok(Flow::Next);
        };
        let looked: Vec<ObjectId> =
            self.state.player(separator).library.iter().take(count).copied().collect();
        if looked.is_empty() {
            return Ok(Flow::Next);
        }
        let Some(source) = self.scope.source.map(|id| self.state.object(id).reference()) else {
            return Err(EngineError::NotImplemented {
                what: "separatePiles with no source".into(),
            });
        };
        let choices: Vec<Choice> =
            looked.iter().map(|id| choice_for(self.cards, self.state, *id)).collect();
        let most = u32::try_from(choices.len()).unwrap_or(u32::MAX);
        let request = DecisionRequest::ChooseCards(ChooseCardsRequest {
            player: separator,
            purpose: ChoosePurpose::Pile,
            choices: choices.clone(),
            min: 0,
            max: most,
        });
        let Some(answer) = self.ask("piles", request) else { return Ok(Flow::Parked) };
        let first = chosen_objects(&answer, &choices, 0, most)?;
        let second: Vec<ObjectId> =
            looked.iter().copied().filter(|id| !first.contains(id)).collect();

        let describe = |pile: &[ObjectId], hidden: bool, label: &str| -> String {
            if hidden {
                return format!("The {label} pile ({} card(s))", pile.len());
            }
            let names: Vec<String> = pile
                .iter()
                .map(|id| {
                    let key = &self.state.object(*id).card;
                    self.cards.get(key).map_or_else(|| key.clone(), |card| card.name.clone())
                })
                .collect();
            if names.is_empty() {
                format!("The {label} pile (empty)")
            } else {
                format!("The {label} pile: {}", names.join(", "))
            }
        };
        let (first_label, second_label) =
            if it.face_down { ("face-down", "face-up") } else { ("first", "second") };
        // Mode ids, as every `chooseMode` has: `mode:0` is the first pile.
        let options = vec![
            Choice { id: mode_id(0), text: describe(&first, it.face_down, first_label) },
            Choice { id: mode_id(1), text: describe(&second, false, second_label) },
        ];
        let request = DecisionRequest::ChooseMode(crate::decision::ChooseModeRequest {
            player: chooser,
            source,
            options,
            min: 1,
            max: 1,
        });
        let Some(answer) = self.ask("choice", request) else { return Ok(Flow::Parked) };
        let (chosen, other) = match &answer {
            Decision::ChooseMode(it) if it.ids == [mode_id(0)] => (first, second),
            Decision::ChooseMode(it) if it.ids == [mode_id(1)] => (second, first),
            Decision::ChooseMode(it) => {
                return Err(EngineError::IllegalDecision {
                    id: it.ids.join(","),
                    reason: "choose one of the two piles".to_owned(),
                });
            }
            other => return Err(EngineError::UnexpectedDecision { got: other.kind().to_owned() }),
        };
        for id in chosen {
            events::move_zone(self.cards, self.state, self.events, id, it.chosen_to);
        }
        for id in other {
            events::move_zone(self.cards, self.state, self.events, id, it.other_to);
        }
        Ok(Flow::Next)
    }

    /// Move cards still in a library to its bottom, in a random order.
    fn bottom_at_random(&mut self, player: PlayerId, cards: &[ObjectId]) {
        let mut moving: Vec<ObjectId> = cards
            .iter()
            .copied()
            .filter(|id| self.state.object(*id).zone == Zone::Library)
            .collect();
        self.state.rng.shuffle(&mut moving);
        let library = &mut self.state.player_mut(player).library;
        library.retain(|id| !moving.contains(id));
        library.extend(moving);
    }

    /// CR 111: put tokens onto the battlefield under somebody's control.
    fn create_tokens(&mut self, it: &carddsl::effect::CreateToken) -> Result<Flow, EngineError> {
        let count = self.count(&it.count)?;
        if !self.cards.contains_key(&it.token) {
            return Err(EngineError::UnknownCard { key: it.token.clone() });
        }
        let mut made = Vec::new();
        for player in self.players(&it.controller)? {
            for _ in 0..count {
                let id = self.state.add_object(it.token.clone(), player, Zone::Battlefield, true);
                made.push(self.state.object(id).reference());
                if it.tapped {
                    self.state.object_mut(id).tapped = true;
                }
                crate::replacements::entering(self.cards, self.state, id)?;
                let object = self.state.object(id).reference();
                events::emit(
                    self.cards,
                    self.state,
                    self.events,
                    GameEvent::TokenCreated { object, controller: player },
                );
            }
        }
        if !it.effects.is_empty() {
            let mut env = child_env(self.env);
            if let Some(bind) = &it.bind {
                env.insert(bind.clone(), EnvValue::Objects { objects: made });
            }
            self.push_frame(it.effects.clone(), env);
        }
        Ok(Flow::Next)
    }

    /// CR 707.2: create a token that is a copy of an object.
    ///
    /// The token is the original's card with the token flag set, which is
    /// what its copiable values are. The added subtypes are a floating effect
    /// on it for good rather than a layer-1 exception: nothing in the pool sets
    /// a token's subtypes afterwards, where the two would differ.
    fn create_token_copy(
        &mut self,
        it: &carddsl::effect::CreateTokenCopy,
    ) -> Result<Flow, EngineError> {
        let Some(original) = self.objects(&it.of)?.first().copied() else {
            return Ok(Flow::Next);
        };
        let card = self.state.object(original).card.clone();
        for player in self.players(&it.controller)? {
            let id = self.state.add_object(card.clone(), player, Zone::Battlefield, true);
            if !it.add_subtypes.is_empty() {
                let effect = StaticEffect::AddTypes(AddTypes {
                    affects: everything(),
                    types: Vec::new(),
                    subtypes: it.add_subtypes.clone(),
                });
                let token = vec![self.state.object(id).reference()];
                let effect = Continuous::Static { effect: Box::new(effect) };
                self.push_floating(token, Vec::new(), effect, Duration::Permanent);
            }
            crate::replacements::entering(self.cards, self.state, id)?;
            let object = self.state.object(id).reference();
            events::emit(
                self.cards,
                self.state,
                self.events,
                GameEvent::TokenCreated { object, controller: player },
            );
        }
        Ok(Flow::Next)
    }

    // --- cards, life and mana --------------------------------------------------

    /// CR 121: draw cards.
    fn draw(&mut self, it: &carddsl::effect::PlayerAmount) -> Result<Flow, EngineError> {
        let amount = self.count(&it.amount)?;
        for player in self.players(&it.player)? {
            for _ in 0..amount {
                draw_card(self.cards, self.state, self.events, player);
            }
        }
        Ok(Flow::Next)
    }

    /// CR 701.8: discard, chosen by the player unless the card says at random.
    fn discard(&mut self, it: &carddsl::effect::Discard) -> Result<Flow, EngineError> {
        let amount = self.count(&it.amount)?;
        for player in self.players(&it.player)? {
            let hand = self.state.player(player).hand.clone();
            let how_many = amount.min(u32::try_from(hand.len()).unwrap_or(u32::MAX));
            if how_many == 0 {
                continue;
            }
            let chosen = if it.at_random {
                let mut shuffled = hand;
                self.state.rng.shuffle(&mut shuffled);
                shuffled.truncate(how_many as usize);
                shuffled
            } else {
                let choices: Vec<Choice> =
                    hand.iter().map(|id| choice_for(self.cards, self.state, *id)).collect();
                let request = DecisionRequest::ChooseCards(ChooseCardsRequest {
                    player,
                    purpose: ChoosePurpose::Discard,
                    choices: choices.clone(),
                    min: how_many,
                    max: how_many,
                });
                let Some(answer) = self.ask(&suffix_for(player), request) else {
                    return Ok(Flow::Parked);
                };
                chosen_objects(&answer, &choices, how_many, how_many)?
            };
            for id in chosen {
                discard_card(self.cards, self.state, self.events, player, id);
            }
        }
        Ok(Flow::Next)
    }

    /// CR 701.13: put cards from the top of a library into its graveyard.
    fn mill(&mut self, it: &carddsl::effect::PlayerAmount) -> Result<Flow, EngineError> {
        let amount = self.count(&it.amount)?;
        for player in self.players(&it.player)? {
            for _ in 0..amount {
                let Some(&card) = self.state.player(player).library.first() else { break };
                let object =
                    events::move_zone(self.cards, self.state, self.events, card, Zone::Graveyard);
                events::emit(
                    self.cards,
                    self.state,
                    self.events,
                    GameEvent::CardMilled { player, object },
                );
            }
        }
        Ok(Flow::Next)
    }

    /// Gain or lose life, which differ only in the sign and in the event.
    fn change_life(
        &mut self,
        it: &carddsl::effect::PlayerAmount,
        gained: bool,
    ) -> Result<Flow, EngineError> {
        let amount = self.count(&it.amount)?;
        for player in self.players(&it.player)? {
            change_life(self.cards, self.state, self.events, player, amount, gained);
        }
        Ok(Flow::Next)
    }

    /// CR 701.18 and 701.44: look at the top cards and sort them.
    ///
    /// One implementation for both, because the only difference is where the
    /// cards that are not kept on top go.
    fn look_at_top(
        &mut self,
        it: &carddsl::effect::PlayerAmount,
        purpose: ArrangePurpose,
    ) -> Result<Flow, EngineError> {
        let amount = self.count(&it.amount)? as usize;
        for player in self.players(&it.player)? {
            let looked: Vec<ObjectId> =
                self.state.player(player).library.iter().copied().take(amount).collect();
            if looked.is_empty() {
                continue;
            }
            let cards: Vec<Choice> =
                looked.iter().map(|id| choice_for(self.cards, self.state, *id)).collect();
            let request = DecisionRequest::ArrangeCards(ArrangeCardsRequest {
                player,
                purpose,
                cards: cards.clone(),
            });
            let Some(answer) = self.ask(&suffix_for(player), request) else {
                return Ok(Flow::Parked);
            };
            let (top, rest) = arrangement(&answer, &looked)?;
            // Off the top first, so the two halves cannot fight over an index.
            self.state.player_mut(player).library.retain(|id| !looked.contains(id));
            for (place, id) in top.iter().enumerate() {
                self.state.player_mut(player).library.insert(place, *id);
            }
            for id in rest {
                match purpose {
                    ArrangePurpose::Surveil => {
                        events::move_zone(self.cards, self.state, self.events, id, Zone::Graveyard);
                    }
                    // Scry puts them on the bottom, which is the end of the list.
                    ArrangePurpose::Scry | ArrangePurpose::Order => {
                        self.state.player_mut(player).library.push(id);
                    }
                }
            }
        }
        Ok(Flow::Next)
    }

    /// CR 106.1: add mana to a pool.
    ///
    /// A hybrid symbol is a choice the DSL has no decision for, so this takes its
    /// first half; the auto-tapper, which is what actually spends a Treasure,
    /// picks the colour the cost needs (see [`crate::mana::mana_abilities`]).
    fn add_mana(&mut self, it: &carddsl::effect::AddMana) -> Result<Flow, EngineError> {
        // Restricted mana is only ever made while paying for a spell it may be
        // spent on (see `crate::mana::mana_sources_for`), so the pool never
        // has to remember what it was for. A resolution that makes some would
        // need that memory, and does not get it silently.
        if it.spend_only.is_some() {
            return Err(EngineError::NotImplemented {
                what: "addMana with spendOnly outside a mana ability".to_owned(),
            });
        }
        let produced: Vec<crate::mana::Mana> = crate::mana::produced_options(&it.mana)
            .into_iter()
            .filter_map(|group| group.first().copied())
            .collect();
        for player in self.players(&it.player)? {
            for mana in &produced {
                self.state.player_mut(player).mana_pool.add(*mana, 1);
            }
            let mana = it.mana.clone();
            events::emit(
                self.cards,
                self.state,
                self.events,
                GameEvent::ManaAdded { player, mana },
            );
        }
        Ok(Flow::Next)
    }

    // --- characteristics --------------------------------------------------------

    /// Layer 7c, for a while: `+N/+N` and its negative.
    fn pump(&mut self, it: &carddsl::effect::PumpPt) -> Result<Flow, EngineError> {
        let power = self.amount(&it.power)?;
        let toughness = self.amount(&it.toughness)?;
        let effect = StaticEffect::ModifyPt(ModifyPt {
            affects: everything(),
            power: literal(power),
            toughness: literal(toughness),
        });
        self.floating(&it.target, Continuous::Static { effect: Box::new(effect) }, it.duration)
    }

    /// Layer 7b, for a while.
    fn set_pt(&mut self, it: &carddsl::effect::SetPt) -> Result<Flow, EngineError> {
        let power = self.amount(&it.power)?;
        let toughness = self.amount(&it.toughness)?;
        let effect = StaticEffect::SetPt(SetPt {
            affects: everything(),
            power: literal(power),
            toughness: literal(toughness),
        });
        self.floating(&it.target, Continuous::Static { effect: Box::new(effect) }, it.duration)
    }

    /// Layer 6: hand out keywords.
    fn gain_keywords(&mut self, it: &carddsl::effect::GainKeyword) -> Result<Flow, EngineError> {
        let effect = StaticEffect::GrantKeywords(GrantKeywords {
            affects: everything(),
            keywords: it.keywords.clone(),
        });
        self.floating(&it.target, Continuous::Static { effect: Box::new(effect) }, it.duration)
    }

    /// Layer 6: hand out a whole ability.
    fn grant_ability(&mut self, it: &carddsl::effect::GrantAbility) -> Result<Flow, EngineError> {
        let effect = StaticEffect::GrantAbility(GrantAbility {
            affects: everything(),
            ability: it.ability.clone(),
        });
        self.floating(&it.target, Continuous::Static { effect: Box::new(effect) }, it.duration)
    }

    /// Layer 4: add card types and subtypes.
    fn add_type(&mut self, it: &carddsl::effect::AddType) -> Result<Flow, EngineError> {
        let effect = StaticEffect::AddTypes(AddTypes {
            affects: everything(),
            types: it.types.clone(),
            subtypes: it.subtypes.clone(),
        });
        self.floating(&it.target, Continuous::Static { effect: Box::new(effect) }, it.duration)
    }

    /// One of the three "can't" effects, which differ only in which rule they
    /// name.
    fn restrict(
        &mut self,
        it: &carddsl::effect::RestrictionEffect,
        build: impl FnOnce(Affected) -> StaticEffect,
    ) -> Result<Flow, EngineError> {
        let effect = build(everything());
        self.floating(&it.target, Continuous::Static { effect: Box::new(effect) }, it.duration)
    }

    // --- counters and control ----------------------------------------------------

    /// Put counters on something, or take them off.
    fn counters(
        &mut self,
        target: &Ref,
        kind: CounterKind,
        amount: &Amount,
        adding: bool,
    ) -> Result<Flow, EngineError> {
        let count = self.count(amount)?;
        if count == 0 {
            return Ok(Flow::Next);
        }
        for id in self.objects(target)? {
            if adding {
                add_counters(self.cards, self.state, self.events, id, kind, count);
            } else {
                remove_counters(self.cards, self.state, self.events, id, kind, count);
            }
        }
        Ok(Flow::Next)
    }

    /// Layer 2: somebody else controls it now (CR 613.1c).
    fn gain_control(&mut self, it: &carddsl::effect::GainControl) -> Result<Flow, EngineError> {
        let Some(controller) = self.players(&it.controller)?.first().copied() else {
            return Ok(Flow::Next);
        };
        self.floating(&it.target, Continuous::Control { controller }, it.duration)
    }

    // --- control flow ------------------------------------------------------------

    /// Take one branch of an `if`.
    fn branch(&mut self, it: &carddsl::effect::IfEffect) -> Result<Flow, EngineError> {
        let taken = if self.holds(&it.condition)? { &it.then } else { &it.otherwise };
        if !taken.is_empty() {
            let program = taken.clone();
            self.push_frame(program, child_env(self.env));
        }
        Ok(Flow::Next)
    }

    /// Run a program once per matching object, with the object bound.
    fn for_each(&mut self, it: &carddsl::effect::ForEach) -> Result<Flow, EngineError> {
        let found = layers::matching(self.cards, self.state, self.scope, &it.selector)?;
        // The stack runs the last frame pushed first, so they go on backwards to
        // come off in the order the board is in.
        for id in found.into_iter().rev() {
            let mut env = child_env(self.env);
            let object = self.state.object(id).reference();
            env.insert(it.bind.clone(), EnvValue::Object { object });
            self.push_frame(it.effects.clone(), env);
        }
        Ok(Flow::Next)
    }

    /// Bind a number and run a program with it in scope.
    fn bind_let(&mut self, it: &carddsl::effect::LetEffect) -> Result<Flow, EngineError> {
        let value = self.amount(&it.amount)?;
        let mut env = child_env(self.env);
        env.insert(it.name.clone(), EnvValue::Number { value });
        self.push_frame(it.effects.clone(), env);
        Ok(Flow::Next)
    }

    /// Ask a player to pick objects, then run a program with them bound.
    fn choose(&mut self, it: &carddsl::effect::Choose) -> Result<Flow, EngineError> {
        let count = self.count(&it.count)?;
        let Some(player) = self.players(&it.player)?.first().copied() else {
            return Ok(Flow::Next);
        };
        let found = layers::matching(self.cards, self.state, self.scope, &it.selector)?;
        let choices: Vec<Choice> =
            found.iter().map(|id| choice_for(self.cards, self.state, *id)).collect();
        let most = count.min(u32::try_from(choices.len()).unwrap_or(u32::MAX));
        let request = DecisionRequest::ChooseCards(ChooseCardsRequest {
            player,
            purpose: ChoosePurpose::Reveal,
            choices: choices.clone(),
            min: most,
            max: most,
        });
        let Some(answer) = self.ask("", request) else { return Ok(Flow::Parked) };
        let chosen = chosen_objects(&answer, &choices, most, most)?;
        let objects =
            chosen.into_iter().map(|id| self.state.object(id).reference()).collect::<Vec<_>>();
        let mut env = child_env(self.env);
        env.insert(it.bind.clone(), EnvValue::Objects { objects });
        self.push_frame(it.effects.clone(), env);
        Ok(Flow::Next)
    }

    /// "You may …": ask, and run the program only on a yes.
    fn may(&mut self, it: &carddsl::effect::May) -> Result<Flow, EngineError> {
        let player = match &it.player {
            Some(reference) => self.players(reference)?.first().copied(),
            None => Some(self.scope.controller),
        };
        let Some(player) = player else { return Ok(Flow::Next) };
        let request = DecisionRequest::YesNo(YesNoRequest {
            player,
            source: self.scope.source.map(|id| self.state.object(id).reference()),
            question: it.prompt.clone(),
        });
        let Some(answer) = self.ask("", request) else { return Ok(Flow::Parked) };
        if said_yes(&answer)? {
            self.push_frame(it.effects.clone(), child_env(self.env));
        }
        Ok(Flow::Next)
    }

    /// Run a program a number of times.
    fn repeat(&mut self, it: &carddsl::effect::Repeat) -> Result<Flow, EngineError> {
        let times = self.count(&it.times)?.min(REPEAT_CAP);
        for _ in 0..times {
            self.push_frame(it.effects.clone(), child_env(self.env));
        }
        Ok(Flow::Next)
    }

    /// Park a program for a moment later in the game.
    fn delayed_trigger(&mut self, it: &carddsl::effect::DelayedTrigger) -> Flow {
        let source = self.scope.source.map(|id| self.state.object(id).reference());
        self.state.delayed_triggers.push(DelayedTrigger {
            source,
            controller: self.scope.controller,
            when: it.when,
            program: it.effects.clone(),
            env: child_env(self.env),
        });
        Flow::Next
    }

    /// "Unless a player pays …": offer the cost, and run the program if they do
    /// not take it.
    fn unless_pays(&mut self, it: &carddsl::effect::UnlessPays) -> Result<Flow, EngineError> {
        let Some(player) = self.players(&it.player)?.first().copied() else {
            return Ok(Flow::Next);
        };
        match self.offer_to_pay("", player, &it.cost)? {
            None => Ok(Flow::Parked),
            Some(true) => Ok(Flow::Next),
            Some(false) => {
                self.push_frame(it.effects.clone(), child_env(self.env));
                Ok(Flow::Next)
            }
        }
    }

    /// "You may pay …. If you do, …": offer the cost, and run the program if
    /// they take it.
    fn may_pay(&mut self, it: &carddsl::effect::UnlessPays) -> Result<Flow, EngineError> {
        let Some(player) = self.players(&it.player)?.first().copied() else {
            return Ok(Flow::Next);
        };
        match self.offer_to_pay("", player, &it.cost)? {
            None => Ok(Flow::Parked),
            Some(false) => Ok(Flow::Next),
            Some(true) => {
                self.push_frame(it.effects.clone(), child_env(self.env));
                Ok(Flow::Next)
            }
        }
    }

    /// "When you do, …" (CR 603.12): a trigger with its own targets, queued to
    /// go on the stack the next time a player would receive priority.
    fn reflexive_trigger(&mut self, it: &carddsl::effect::ReflexiveTrigger) -> Flow {
        let source =
            self.scope.source.map_or(ObjectRef { id: ObjectId(u32::MAX), zcc: u32::MAX }, |id| {
                self.state.object(id).reference()
            });
        self.state.trigger_queue.push(crate::state::QueuedTrigger {
            source,
            controller: self.scope.controller,
            ability_index: 0,
            program: Some(it.effects.clone()),
            targets: it.targets.clone(),
            env: child_env(self.env),
            ordered: false,
        });
        Flow::Next
    }

    // --- the shared machinery -----------------------------------------------------

    /// Ask a question, or find the answer this effect already asked for.
    ///
    /// `None` means the question has just been parked and the caller must return
    /// [`Flow::Parked`]; there is no third case, which is what keeps every one of
    /// these verbs to two lines of protocol.
    fn ask(&mut self, suffix: &str, request: DecisionRequest) -> Option<Decision> {
        let key = ask_key(self.pc, suffix);
        if let Some(EnvValue::Answer { decision }) = self.env.get(&key) {
            return Some(decision.clone());
        }
        self.state.pending = Some(Pending { request, resume_key: Some(key) });
        None
    }

    /// Offer a player a cost, and say whether they paid it.
    ///
    /// `None` is "parked, ask me again". A cost the player cannot pay is not
    /// offered at all — a question with one answer is a round trip and a chance
    /// to time out, which is the same rule combat follows.
    fn offer_to_pay(
        &mut self,
        suffix: &str,
        player: PlayerId,
        costs: &[Cost],
    ) -> Result<Option<bool>, EngineError> {
        // The same walk a cast pays with, so "could you pay?" and "here is how"
        // cannot disagree; its questions are asked under this effect's key.
        let sources = crate::mana::mana_sources(self.cards, self.state, player)?;
        let budget = costs::Budget {
            base: crate::mana::ManaCost::default(),
            x: 0,
            pool: self.state.player(player).mana_pool,
            sources: &sources,
        };
        if !costs::feasible(&self.payer(player, &budget), costs)? {
            return Ok(Some(false));
        }
        let question = format!("Pay {}?", costs::describe(costs));
        let request = DecisionRequest::YesNo(YesNoRequest {
            player,
            source: self.scope.source.map(|id| self.state.object(id).reference()),
            question,
        });
        let Some(answer) = self.ask(suffix, request) else { return Ok(None) };
        if !said_yes(&answer)? {
            return Ok(Some(false));
        }
        let answer = |key: &str| match self.env.get(&ask_key(self.pc, &format!("{suffix}.{key}"))) {
            Some(EnvValue::Answer { decision }) => Some(decision.clone()),
            _ => None,
        };
        let step = costs::next(&self.payer(player, &budget), costs, &answer)?;
        let leaves = match step {
            costs::Step::Ready(leaves) => leaves,
            costs::Step::Unpayable => return Ok(Some(false)),
            costs::Step::Ask { key, request } => {
                let suffix = format!("{suffix}.{key}");
                return Ok(self.ask(&suffix, request).map(|_| false));
            }
        };
        let mana = costs::with_mana(&crate::mana::ManaCost::default(), &leaves);
        let Some(plan) = crate::mana::auto_tap(self.cards, self.state, player, &mana, 0)? else {
            return Ok(Some(false));
        };
        crate::mana::pay_with(self.cards, self.state, self.events, player, &mana, &plan, 0)?;
        let source = self.scope.source;
        costs::pay(self.cards, self.state, self.events, player, source, &leaves);
        Ok(Some(true))
    }

    /// The payer of a cost asked for in the middle of this resolution.
    fn payer<'a>(&'a self, player: PlayerId, budget: &'a costs::Budget<'a>) -> costs::Payer<'a> {
        costs::Payer {
            cards: self.cards,
            state: self.state,
            player,
            source: self.scope.source,
            spell: None,
            budget,
        }
    }

    /// Create the floating continuous effect an effect with a duration leaves
    /// behind (CR 611).
    fn floating(
        &mut self,
        target: &Ref,
        effect: Continuous,
        duration: Duration,
    ) -> Result<Flow, EngineError> {
        let affected: Vec<ObjectRef> =
            self.objects(target)?.into_iter().map(|id| self.state.object(id).reference()).collect();
        if affected.is_empty() {
            return Ok(Flow::Next);
        }
        self.push_floating(affected, Vec::new(), effect, duration);
        Ok(Flow::Next)
    }

    /// The same, for a caller that has already worked out who is affected.
    fn push_floating(
        &mut self,
        affected: Vec<ObjectRef>,
        affected_players: Vec<PlayerId>,
        effect: Continuous,
        duration: Duration,
    ) {
        let timestamp = self.state.take_timestamp();
        let source = self.scope.source.map(|id| self.state.object(id).reference());
        self.state.effects.push(FloatingEffect {
            source,
            controller: self.scope.controller,
            // CR 611.2c: the set of affected objects is fixed now, so the layer
            // code reads this list and not a selector.
            affected,
            affected_players,
            effect,
            duration,
            timestamp,
            since_turn: (duration == Duration::YourNextTurn).then_some(self.state.turn.number),
        });
    }

    /// Push a subframe that carries on where this effect's source left off.
    fn push_frame(&mut self, program: Vec<Effect>, env: Env) {
        let source = self.scope.source.map(|id| self.state.object(id).reference());
        self.state.frames.push(Frame::for_source(program, self.scope.controller, source, env));
    }

    /// The objects a reference names, in this scope.
    fn objects(&self, reference: &Ref) -> Result<Vec<ObjectId>, EngineError> {
        objects_of(self.state, self.scope, self.env, reference)
    }

    /// The players a reference names, in this scope.
    fn players(&self, reference: &Ref) -> Result<Vec<PlayerId>, EngineError> {
        players_of(self.state, self.scope, self.env, reference)
    }

    /// What an amount works out to, as a signed number.
    fn amount(&self, amount: &Amount) -> Result<i32, EngineError> {
        eval_amount(self.cards, self.state, self.scope, self.env, amount)
    }

    /// The same, clamped to a count.
    fn count(&self, amount: &Amount) -> Result<u32, EngineError> {
        eval_count(self.cards, self.state, self.scope, self.env, amount)
    }

    /// Whether a condition holds right now.
    fn holds(&self, condition: &Condition) -> Result<bool, EngineError> {
        eval_condition(self.cards, self.state, self.scope, self.env, condition)
    }
}

/// The binding an `exile … until` gives the card it exiled.
const EXILED: &str = "exiled";

/// An `Affected` that matches whatever the floating effect was locked onto.
///
/// A floating effect fixes its objects when it is created (CR 611.2c), so the
/// selector in it is never read — but the type needs one, and an empty one is
/// the honest way to write "this is not how you find out who it applies to".
fn everything() -> Affected {
    Affected::Matching(AffectedMatching { selector: ObjectSelector::default() })
}

/// A literal `Amount`, for an effect the engine builds rather than reads.
fn literal(value: i32) -> Amount {
    Amount::Const(carddsl::amount::ConstAmount { value })
}

/// Build one of the restriction static effects from its `affects`.
fn restriction(build: fn(Restriction) -> StaticEffect) -> impl FnOnce(Affected) -> StaticEffect {
    move |affects| build(Restriction { affects })
}

/// The bindings a subframe inherits: everything but the answers.
///
/// See the module docs: both frames number their effects from zero, so an
/// inherited `ask:` key is the parent's answer waiting to be mistaken for the
/// child's.
fn child_env(env: &Env) -> Env {
    env.iter()
        .filter(|(key, _)| !key.starts_with("ask:"))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect()
}

/// The suffix that separates one player's answer from another's.
fn suffix_for(player: PlayerId) -> String {
    format!("p{}", player.0)
}

/// Read a yes/no answer.
fn said_yes(decision: &Decision) -> Result<bool, EngineError> {
    match decision {
        Decision::YesNo(it) => Ok(it.yes),
        other => Err(EngineError::UnexpectedDecision { got: other.kind().to_owned() }),
    }
}

/// Read a list of chosen cards, checked against what was offered.
fn chosen_objects(
    decision: &Decision,
    choices: &[Choice],
    min: u32,
    max: u32,
) -> Result<Vec<ObjectId>, EngineError> {
    let Decision::ChooseCards(answer) = decision else {
        return Err(EngineError::UnexpectedDecision { got: decision.kind().to_owned() });
    };
    let count = u32::try_from(answer.ids.len()).unwrap_or(u32::MAX);
    if count < min || count > max {
        return Err(EngineError::IllegalDecision {
            id: answer.ids.join(","),
            reason: format!("choose between {min} and {max} card(s)"),
        });
    }
    let mut chosen = Vec::with_capacity(answer.ids.len());
    for id in &answer.ids {
        if !choices.iter().any(|it| it.id == *id) {
            return Err(EngineError::IllegalDecision {
                id: id.clone(),
                reason: "that card was not among the choices".to_owned(),
            });
        }
        let object = object_in_id(id, CARD).ok_or_else(|| EngineError::IllegalDecision {
            id: id.clone(),
            reason: "not a card id".to_owned(),
        })?;
        if chosen.contains(&object) {
            return Err(EngineError::IllegalDecision {
                id: id.clone(),
                reason: "that card was named twice".to_owned(),
            });
        }
        chosen.push(object);
    }
    Ok(chosen)
}

/// Read a scry or surveil answer: what stays on top, and what goes elsewhere.
///
/// A card that was looked at and named in neither half stays on top, behind the
/// ones that were — a lenient reading, because the alternative is an engine
/// error in the middle of a resolution over a card nobody made a decision about.
fn arrangement(
    decision: &Decision,
    looked: &[ObjectId],
) -> Result<(Vec<ObjectId>, Vec<ObjectId>), EngineError> {
    let Decision::ArrangeCards(answer) = decision else {
        return Err(EngineError::UnexpectedDecision { got: decision.kind().to_owned() });
    };
    let mut top = Vec::new();
    let mut rest = Vec::new();
    for (ids, into) in [(&answer.top, &mut top), (&answer.rest, &mut rest)] {
        for id in ids {
            let object =
                object_in_id(id, CARD).filter(|it| looked.contains(it)).ok_or_else(|| {
                    EngineError::IllegalDecision {
                        id: id.clone(),
                        reason: "that card is not one of the ones being looked at".to_owned(),
                    }
                })?;
            into.push(object);
        }
    }
    let mut placed: Vec<ObjectId> = top.clone();
    placed.extend(rest.iter().copied());
    for id in looked {
        if !placed.contains(id) {
            top.push(*id);
        }
    }
    Ok((top, rest))
}

// --- costs paid in the middle of a resolution ----------------------------------

// --- the mutations every verb shares ---------------------------------------------

/// What a source's damage does besides taking a number off something.
///
/// Deathtouch and lifelink are both properties of the **source**, not of the
/// amount or of what is hit, and both apply to *any* damage it deals — combat,
/// a burn spell, an activated ability. Reading them once into this and passing
/// it along is what keeps them from being re-derived (and forgotten) at every
/// place damage is dealt; a third such keyword is a field here and nothing else.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct DamageSource {
    /// What is dealing it, for the event; `None` for a source that has gone.
    pub object: Option<ObjectRef>,
    /// Whose life lifelink gains.
    pub controller: PlayerId,
    /// Any damage it deals to a creature is lethal (CR 702.2b).
    pub deathtouch: bool,
    /// Damage it deals gains its controller that much life (CR 702.15b).
    pub lifelink: bool,
}

impl DamageSource {
    /// Read what one object's damage does, right now.
    ///
    /// # Errors
    ///
    /// [`EngineError::UnknownCard`] if the source's card is missing.
    pub(crate) fn of(
        cards: &CardIndex,
        state: &GameState,
        source: Option<ObjectId>,
        controller: PlayerId,
    ) -> Result<Self, EngineError> {
        let Some(id) = source else {
            return Ok(Self { object: None, controller, deathtouch: false, lifelink: false });
        };
        Ok(Self::new(state.object(id).reference(), controller, &characteristics(cards, state, id)?))
    }

    /// The same, for a caller that has the characteristics already.
    pub(crate) fn new(
        object: ObjectRef,
        controller: PlayerId,
        it: &crate::layers::Characteristics,
    ) -> Self {
        Self {
            object: Some(object),
            controller,
            deathtouch: it.has(&Keyword::Deathtouch),
            lifelink: it.has(&Keyword::Lifelink),
        }
    }
}

/// CR 702.15b: lifelink gains the life as part of the damage event itself.
///
/// Not a trigger and nothing to respond to — which is why every caller that
/// deals damage from one source ends with this rather than putting something on
/// the stack.
pub(crate) fn gain_lifelink(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    source: &DamageSource,
    dealt: u32,
) {
    if source.lifelink && dealt > 0 {
        change_life(cards, state, events, source.controller, dealt, true);
    }
}

/// A gain or a loss of life, which differ only in the sign and the event.
///
/// The gain half is a replacement pass first (CR 614): "you can't gain life" and
/// "if you would gain life, instead …" are both answered before the total moves.
pub(crate) fn change_life(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
    amount: u32,
    gained: bool,
) {
    let amount = if gained {
        crate::replacements::would_gain_life(cards, state, player, amount)
    } else {
        amount
    };
    if amount == 0 && gained {
        return;
    }
    let change = i32::try_from(amount).unwrap_or(i32::MAX);
    let life = &mut state.player_mut(player).life;
    *life += if gained { change } else { -change };
    let event = if gained {
        GameEvent::LifeGained { player, amount }
    } else {
        GameEvent::LifeLost { player, amount }
    };
    events::emit(cards, state, events, event);
}

/// Mark damage on a permanent (CR 120.3); lethal damage is an SBA's business.
///
/// Returns how much was actually dealt, which is what lifelink is owed.
pub(crate) fn damage_object(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
    amount: u32,
    source: &DamageSource,
) -> u32 {
    let amount = crate::replacements::would_be_dealt_damage(
        cards,
        state,
        Hit::Object(id),
        source.object.and_then(|it| state.resolve(it)).map(|it| it.id),
        amount,
    );
    if amount == 0 {
        return 0;
    }
    let object = state.object_mut(id);
    object.damage += amount;
    object.deathtouch_damaged |= source.deathtouch;
    let object = state.object(id).reference();
    events::emit(
        cards,
        state,
        events,
        GameEvent::ObjectDamaged { object, amount, source: source.object },
    );
    amount
}

/// Damage a player: it is life loss, and the SBA that reads it comes later.
///
/// Returns how much was actually dealt, as [`damage_object`] does.
pub(crate) fn damage_player(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
    amount: u32,
    source: &DamageSource,
) -> u32 {
    let amount = crate::replacements::would_be_dealt_damage(
        cards,
        state,
        Hit::Player(player),
        source.object.and_then(|it| state.resolve(it)).map(|it| it.id),
        amount,
    );
    if amount == 0 {
        return 0;
    }
    state.player_mut(player).life -= i32::try_from(amount).unwrap_or(i32::MAX);
    events::emit(
        cards,
        state,
        events,
        GameEvent::PlayerDamaged { player, amount, source: source.object },
    );
    amount
}

/// Put counters on something, and announce it.
pub(crate) fn add_counters(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
    kind: CounterKind,
    count: u32,
) {
    if count == 0 {
        return;
    }
    put_counters(state, id, kind, i32::try_from(count).unwrap_or(i32::MAX));
    let object = state.object(id).reference();
    events::emit(cards, state, events, GameEvent::CountersAdded { object, counter: kind, count });
}

/// Take counters off something, never past zero, and announce what came off.
pub(crate) fn remove_counters(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
    kind: CounterKind,
    count: u32,
) {
    let have = state.object(id).counters(kind).max(0);
    let taken = i32::try_from(count).unwrap_or(i32::MAX).min(have);
    if taken <= 0 {
        return;
    }
    put_counters(state, id, kind, -taken);
    let object = state.object(id).reference();
    let count = u32::try_from(taken).unwrap_or(0);
    events::emit(cards, state, events, GameEvent::CountersRemoved { object, counter: kind, count });
}

/// Change a counter total, adding the stack if it is the first of its kind.
pub(crate) fn put_counters(state: &mut GameState, id: ObjectId, kind: CounterKind, by: i32) {
    let counters = &mut state.object_mut(id).counters;
    match counters.iter_mut().find(|it| it.kind == kind) {
        Some(stack) => stack.count += by,
        None => counters.push(crate::state::CounterStack { kind, count: by }),
    }
    counters.retain(|it| it.count != 0);
}

/// CR 701.17: its controller sacrifices it.
pub(crate) fn sacrifice(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
) {
    if state.object(id).zone != Zone::Battlefield {
        return;
    }
    let object = state.object(id).reference();
    events::emit(cards, state, events, GameEvent::Sacrificed { object });
    crate::sba::die(cards, state, events, id);
}

/// CR 701.5: take a spell or ability off the stack without resolving it.
pub(crate) fn counter_spell(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    id: ObjectId,
) {
    if state.object(id).zone != Zone::Stack || cant_be_countered(cards, state, id) {
        return;
    }
    let object = state.object(id).reference();
    events::emit(cards, state, events, GameEvent::Countered { object });
    if state.object(id).ability.is_some() {
        // CR 608.2m: an ability that leaves the stack ceases to exist.
        events::cease_to_exist(cards, state, events, id);
    } else {
        events::move_zone(cards, state, events, id, Zone::Graveyard);
    }
}

/// "This spell can't be countered" (CR 101.2), printed on the spell itself.
///
/// A spell's statics do not apply from the stack the way a permanent's do
/// from the battlefield, so this one is read off the card directly.
fn cant_be_countered(cards: &CardIndex, state: &GameState, id: ObjectId) -> bool {
    if state.object(id).ability.is_some() {
        return false;
    }
    state.card_of(cards, id).is_ok_and(|card| {
        card.abilities.iter().any(|ability| {
            matches!(ability, carddsl::ability::Ability::Static(it) if matches!(it.effect, StaticEffect::CantBeCountered(_)))
        })
    })
}

/// CR 701.8: put a card from a hand into its owner's graveyard.
pub(crate) fn discard_card(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
    id: ObjectId,
) {
    let object = events::move_zone(cards, state, events, id, Zone::Graveyard);
    events::emit(cards, state, events, GameEvent::CardDiscarded { player, object });
}

/// Shuffle a library and say so.
pub(crate) fn shuffle(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
) {
    let mut library = std::mem::take(&mut state.player_mut(player).library);
    state.rng.shuffle(&mut library);
    state.player_mut(player).library = library;
    events::emit(cards, state, events, GameEvent::LibraryShuffled { player });
}

/// Draw one card, or notice that there was none to draw.
///
/// Every draw in the game comes through here — the draw step, an opening hand, a
/// card that says "draw a card" — so that the replacement effects that care
/// ("if you would draw a card, instead…") have one place to hook.
///
/// Drawing from an empty library does **not** end the game here. CR 704.5b says
/// the player loses the next time state-based actions are checked, so this only
/// raises the flag; [`crate::sba`] is what reads it.
pub(crate) fn draw_card(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<GameEvent>,
    player: PlayerId,
) {
    if !crate::replacements::would_draw(cards, state, player) {
        return;
    }
    let Some(&card) = state.player(player).library.first() else {
        state.player_mut(player).drew_from_empty_library = true;
        events::emit(cards, state, events, GameEvent::DrewFromEmptyLibrary { player });
        return;
    };
    let object = events::move_zone(cards, state, events, card, Zone::Hand);
    events::emit(cards, state, events, GameEvent::CardDrawn { player, object });
}

// --- reading the DSL ---------------------------------------------------------------

/// Which players a `Ref` names, from the point of view of the scope.
///
/// # Errors
///
/// Never today: every reference resolves, and one that names no player resolves
/// to an empty list. The `Result` is here because its object-side twin has one
/// and the two are called in the same breath.
pub fn players_of(
    state: &GameState,
    scope: Scope,
    env: &Env,
    reference: &Ref,
) -> Result<Vec<PlayerId>, EngineError> {
    Ok(match reference {
        Ref::Controller => vec![scope.controller],
        // Two-player Magic: "each opponent" and "the opponent" are one player.
        Ref::Opponent | Ref::EachOpponent => vec![state.opponent_of(scope.controller)],
        Ref::EachPlayer => state.turn_order(),
        Ref::Target(it) => player_in_env(env, &target_key(it.index)),
        Ref::Triggered(it) => player_in_env(env, &crate::frames::triggered_key(&it.var)),
        Ref::Var(it) => player_in_env(env, &it.name),
        Ref::TargetController(it) => match env.get(&target_key(it.index)) {
            Some(EnvValue::Player { player }) => vec![*player],
            Some(EnvValue::Object { object }) => {
                state.resolve(*object).map(|it| controller_of(state, it.id)).into_iter().collect()
            }
            _ => Vec::new(),
        },
        // CR 506.3: whom that creature is attacking, while it is.
        Ref::DefenderOf(it) => objects_of(state, scope, env, &it.object)?
            .into_iter()
            .filter_map(|id| state.combat.as_ref()?.attack_by(id).map(|attack| attack.defender))
            .collect(),
        // These name objects; a caller that accepts either asks through `hits_of`.
        Ref::This | Ref::FollowSource | Ref::Enchanted | Ref::Equipped => Vec::new(),
    })
}

/// The player bound in an environment under one key, if it is a player.
fn player_in_env(env: &Env, key: &str) -> Vec<PlayerId> {
    match env.get(key) {
        Some(EnvValue::Player { player }) => vec![*player],
        _ => Vec::new(),
    }
}

/// Which objects a `Ref` names, skipping any that have since changed zones.
///
/// # Errors
///
/// Never today, for the reason [`players_of`] gives.
pub fn objects_of(
    state: &GameState,
    scope: Scope,
    env: &Env,
    reference: &Ref,
) -> Result<Vec<ObjectId>, EngineError> {
    let refs = refs_of(state, scope, env, reference);
    // CR 400.7: a reference to an object that has changed zones resolves to
    // nothing, which is how a spell finds out its target is gone.
    Ok(refs.into_iter().filter_map(|it| state.resolve(it)).map(|it| it.id).collect())
}

/// The object a `Ref` names first, for reading a number off it — even after it
/// has left (CR 608.2h: "that creature's toughness" of a creature just
/// sacrificed). An object that left the battlefield carries its last known
/// power and toughness until it moves again, and that is what the number is
/// read from; `Ref::This` for a source that has left names that object.
fn last_known(state: &GameState, scope: Scope, env: &Env, reference: &Ref) -> Option<ObjectId> {
    if *reference == Ref::This && scope.source.is_none() {
        return scope.gone;
    }
    refs_of(state, scope, env, reference).first().map(|it| it.id)
}

/// The mana value of an object: its card's, with the X chosen for it while it
/// is a spell on the stack (CR 202.3e), and zero for X everywhere else.
fn mana_value_of(cards: &CardIndex, state: &GameState, id: ObjectId) -> Result<i32, EngineError> {
    let object = state.object(id);
    let printed = &state.card_of(cards, id)?.printed;
    let x = match object.memory.get(X_KEY) {
        Some(EnvValue::Number { value }) if object.zone == Zone::Stack => {
            u32::try_from(*value).unwrap_or(0)
        }
        _ => 0,
    };
    let value = match &printed.mana_cost {
        Some(cost) if x > 0 => crate::mana::ManaCost::parse(cost)?.mana_value(x),
        _ => printed.mana_value,
    };
    Ok(i32::try_from(value).unwrap_or(i32::MAX))
}

/// The references a `Ref` holds, whether or not they still resolve.
fn refs_of(state: &GameState, scope: Scope, env: &Env, reference: &Ref) -> Vec<ObjectRef> {
    match reference {
        Ref::This => scope.source.into_iter().map(|id| state.object(id).reference()).collect(),
        // The card a source became when it left the battlefield, as long as it
        // has not moved since: `gone` is only set while its last known
        // information is, which the next move clears.
        Ref::FollowSource => {
            scope.gone.into_iter().map(|id| state.object(id).reference()).collect()
        }
        Ref::Enchanted | Ref::Equipped => {
            scope.source.and_then(|id| state.object(id).attached_to).into_iter().collect()
        }
        Ref::Target(it) => objects_in_env(env, &target_key(it.index)),
        Ref::Var(it) => objects_in_env(env, &it.name),
        Ref::Triggered(it) => objects_in_env(env, &crate::frames::triggered_key(&it.var)),
        // A player reference names no object.
        Ref::Controller
        | Ref::Opponent
        | Ref::EachPlayer
        | Ref::EachOpponent
        | Ref::TargetController(_)
        // Planeswalkers and battles are not defenders yet, so a defender is a player.
        | Ref::DefenderOf(_) => Vec::new(),
    }
}

/// The objects bound in an environment under one key.
fn objects_in_env(env: &Env, key: &str) -> Vec<ObjectRef> {
    match env.get(key) {
        Some(EnvValue::Object { object }) => vec![*object],
        Some(EnvValue::Objects { objects }) => objects.clone(),
        _ => Vec::new(),
    }
}

/// Something an effect can point at: "any target" is either of these.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hit {
    /// A permanent, or anything else that is an object.
    Object(ObjectId),
    /// A player.
    Player(PlayerId),
}

/// What a reference names, whether that is objects or players.
///
/// `dealDamage` is the reason this exists: "any target" is one `Ref` that may
/// have been answered with either, and an effect should not have to guess which
/// resolver to call.
///
/// # Errors
///
/// As [`objects_of`].
pub fn hits_of(
    state: &GameState,
    scope: Scope,
    env: &Env,
    reference: &Ref,
) -> Result<Vec<Hit>, EngineError> {
    let players = players_of(state, scope, env, reference)?;
    if !players.is_empty() {
        return Ok(players.into_iter().map(Hit::Player).collect());
    }
    Ok(objects_of(state, scope, env, reference)?.into_iter().map(Hit::Object).collect())
}

/// What a DSL `Amount` works out to, as a count: never negative.
///
/// "Deal -1 damage" and "draw -1 cards" are not things, so every verb that takes
/// a number of times to do something clamps the same way, in one place.
///
/// # Errors
///
/// As [`eval_amount`].
pub fn eval_count(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    env: &Env,
    amount: &Amount,
) -> Result<u32, EngineError> {
    let value = eval_amount(cards, state, scope, env, amount)?;
    Ok(u32::try_from(value.max(0)).unwrap_or(0))
}

/// What a DSL `Amount` works out to.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] for a card missing from the index.
pub fn eval_amount(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    env: &Env,
    amount: &Amount,
) -> Result<i32, EngineError> {
    let binary = |it: &carddsl::amount::BinaryAmount| -> Result<(i32, i32), EngineError> {
        Ok((
            eval_amount(cards, state, scope, env, &it.left)?,
            eval_amount(cards, state, scope, env, &it.right)?,
        ))
    };
    match amount {
        Amount::Const(it) => Ok(it.value),
        Amount::X => Ok(number_in_env(env, X_KEY)),
        Amount::Var(it) => Ok(number_in_env(env, &it.name)),
        Amount::Triggered(it) => Ok(number_in_env(env, &crate::frames::triggered_key(&it.var))),
        Amount::Count(it) => {
            let found = layers::matching(cards, state, scope, &it.of)?;
            Ok(i32::try_from(found.len()).unwrap_or(i32::MAX))
        }
        Amount::CountersOn(it) => Ok(objects_of(state, scope, env, &it.object)?
            .first()
            .map_or(0, |id| state.object(*id).counters(it.counter))),
        Amount::PowerOf(it) => match last_known(state, scope, env, &it.object) {
            Some(id) => Ok(power_toughness(cards, state, id)?.0),
            None => Ok(0),
        },
        Amount::ToughnessOf(it) => match last_known(state, scope, env, &it.object) {
            Some(id) => Ok(power_toughness(cards, state, id)?.1),
            None => Ok(0),
        },
        Amount::ManaValueOf(it) => match last_known(state, scope, env, &it.object) {
            Some(id) => mana_value_of(cards, state, id),
            None => Ok(0),
        },
        Amount::Life(it) => Ok(players_of(state, scope, env, &it.player)?
            .first()
            .map_or(0, |player| state.player(*player).life)),
        Amount::HandSize(it) => {
            Ok(players_of(state, scope, env, &it.player)?.first().map_or(0, |player| {
                i32::try_from(state.player(*player).hand.len()).unwrap_or(i32::MAX)
            }))
        }
        Amount::Add(it) => binary(it).map(|(left, right)| left.saturating_add(right)),
        Amount::Sub(it) => binary(it).map(|(left, right)| left.saturating_sub(right)),
        Amount::Mul(it) => binary(it).map(|(left, right)| left.saturating_mul(right)),
        Amount::Max(it) => binary(it).map(|(left, right)| left.max(right)),
        Amount::Min(it) => binary(it).map(|(left, right)| left.min(right)),
        Amount::Half(it) => {
            let value = eval_amount(cards, state, scope, env, &it.of)?;
            Ok(match it.round {
                Rounding::Up => value.div_euclid(2) + value.rem_euclid(2),
                Rounding::Down => value.div_euclid(2),
            })
        }
    }
}

/// The number bound in an environment under one key; nothing bound is zero.
/// An object's power and toughness: as it last was on the battlefield when it
/// has left (only an object that left carries `last_known`), as it is now
/// otherwise.
fn power_toughness(
    cards: &CardIndex,
    state: &GameState,
    id: ObjectId,
) -> Result<(i32, i32), EngineError> {
    if let Some(it) = state.object(id).last_known {
        return Ok((it.power, it.toughness));
    }
    let it = characteristics(cards, state, id)?;
    Ok((it.power, it.toughness))
}

pub(crate) fn number_in_env(env: &Env, key: &str) -> i32 {
    match env.get(key) {
        Some(EnvValue::Number { value }) => *value,
        _ => 0,
    }
}

/// Whether a DSL `Condition` holds right now.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] for a card missing from the index.
pub fn eval_condition(
    cards: &CardIndex,
    state: &GameState,
    scope: Scope,
    env: &Env,
    condition: &Condition,
) -> Result<bool, EngineError> {
    match condition {
        Condition::Compare(it) => {
            let left = eval_amount(cards, state, scope, env, &it.left)?;
            let right = eval_amount(cards, state, scope, env, &it.right)?;
            Ok(layers::compare(it.op, left, right))
        }
        Condition::Exists(it) => {
            Ok(!layers::matching(cards, state, scope, &it.selector)?.is_empty())
        }
        Condition::Matches(it) => {
            for id in objects_of(state, scope, env, &it.object)? {
                if layers::matches(cards, state, scope, &it.selector, id)? {
                    return Ok(true);
                }
            }
            Ok(false)
        }
        // Whether the spell being resolved was kicked is written into its memory
        // as it was cast, and the frame inherited it (CR 601.2b).
        // A kicked spell keeps the answer in its own memory, and so does the
        // permanent it becomes; its enters trigger reads it from there.
        Condition::WasKicked => Ok(number_in_env(env, KICKED_KEY) != 0
            || scope
                .source
                .is_some_and(|id| number_in_env(&state.object(id).memory, KICKED_KEY) != 0)),
        Condition::IsYourTurn => Ok(state.turn.active == scope.controller),
        Condition::Phase(it) => Ok(crate::triggers::step_matches(state, it.step)
            && layers::is_player(state, scope, &it.whose, state.turn.active)),
        Condition::SelfIsAttacking => Ok(scope
            .source
            .is_some_and(|id| state.combat.as_ref().is_some_and(|it| it.attack_by(id).is_some()))),
        Condition::SelfIsBlocking => Ok(scope
            .source
            .is_some_and(|id| state.combat.as_ref().is_some_and(|it| it.blocked_by(id).is_some()))),
        Condition::ThisTurn(it) => {
            let happened = crate::triggers::count_this_turn(cards, state, scope, &it.event)?;
            let wanted = match &it.at_least {
                Some(amount) => eval_count(cards, state, scope, env, amount)?,
                None => 1,
            };
            Ok(happened >= wanted)
        }
        Condition::Not(it) => Ok(!eval_condition(cards, state, scope, env, &it.condition)?),
        Condition::And(it) => {
            for inner in &it.conditions {
                if !eval_condition(cards, state, scope, env, inner)? {
                    return Ok(false);
                }
            }
            Ok(true)
        }
        Condition::Or(it) => {
            for inner in &it.conditions {
                if eval_condition(cards, state, scope, env, inner)? {
                    return Ok(true);
                }
            }
            Ok(false)
        }
    }
}

/// Whether a card is a permanent: it stays on the battlefield when it resolves.
#[must_use]
pub fn is_permanent(card: &carddsl::card::CardDef) -> bool {
    card.printed.types.iter().any(|it| {
        matches!(
            it,
            CardType::Artifact
                | CardType::Battle
                | CardType::Creature
                | CardType::Enchantment
                | CardType::Land
                | CardType::Planeswalker
        )
    })
}
