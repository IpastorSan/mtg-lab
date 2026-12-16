//! What one player is allowed to see.
//!
//! A pilot — an LLM especially — must never be handed the full
//! [`GameState`]: it contains the opponent's hand and the order of both
//! libraries, and a benchmark where the players can read each other's cards
//! measures nothing. [`view_for`] is the redaction: hidden zones become counts.
//!
//! The view is **derived, never stored**. It is built from the state and the
//! card index on demand, so there is no second copy of the game to keep in sync,
//! and a renderer, a prompt and a replay viewer all read the same shape. Names
//! and type lines are resolved here rather than in the state for the same reason
//! the state holds a [`crate::state::CardKey`]: the definitions are
//! shared, immutable and large.
//!
//! What is public in Magic is public here: the battlefield, both graveyards,
//! exile, life totals, hand *sizes*, library *sizes*. What is hidden is hidden
//! from everyone, including its owner — a player does not know the order of
//! their own library either, save the top card while a static ability lets
//! them look at it.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use carddsl::card::CardType;

use crate::decision::DecisionRequest;
use crate::state::{
    CardIndex, CardKey, Combat, GameObject, GameResult, GameState, ObjectRef, PlayerId, Step, Zone,
};

/// The game as one player may see it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PlayerView {
    /// Whose view this is.
    pub viewer: PlayerId,
    /// The state version it was taken at; also its cache key.
    pub version: u64,
    /// Where in the turn the game is.
    pub turn: TurnView,
    /// Every player, in seat order.
    pub players: Vec<PlayerSummary>,
    /// The battlefield, in the order permanents arrived.
    pub battlefield: Vec<CardView>,
    /// The stack, bottom first.
    pub stack: Vec<CardView>,
    /// Exile.
    pub exile: Vec<CardView>,
    /// Who is attacking whom, while there is a combat.
    pub combat: Option<CombatView>,
    /// What the game is waiting for, when it is waiting on *this* player.
    pub pending: Option<DecisionRequest>,
    /// How the game ended, once it has.
    pub result: Option<GameResult>,
}

/// A combat in progress, as everyone sees it.
///
/// A projection and not [`crate::state::Combat`] itself: what is public about a
/// combat is who is attacking whom and what is blocking what, all of it
/// announced as it was declared. How an attacker has divided its damage while
/// the engine is still collecting the answers is combat's own bookkeeping, and
/// putting it on the wire would make every future field combat needs for itself
/// a breaking change to the client.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CombatView {
    /// One entry per attacking creature.
    pub attackers: Vec<AttackView>,
}

/// One attacking creature, and what is in its way.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AttackView {
    /// The attacking creature.
    pub attacker: ObjectRef,
    /// The player it is attacking.
    pub defender: PlayerId,
    /// What is blocking it, in the order the blocks were declared.
    pub blockers: Vec<ObjectRef>,
    /// Whether it was blocked at all — which is not the same as having blockers
    /// left, once one has died (CR 510.1a).
    pub blocked: bool,
}

/// Where in the turn the game is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TurnView {
    /// Turn number.
    pub number: u32,
    /// Whose turn.
    pub active: PlayerId,
    /// Which step.
    pub step: Step,
    /// Who has priority.
    pub priority: Option<PlayerId>,
    /// How many lands the active player has played this turn.
    pub lands_played: u32,
    /// How many they may still play, so a renderer never has to do the
    /// subtraction and get the house rules wrong.
    pub land_drops_remaining: u32,
}

/// One player, as seen from a seat.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PlayerSummary {
    /// Their seat.
    pub id: PlayerId,
    /// Their name.
    pub name: String,
    /// Life total.
    pub life: i32,
    /// Poison counters.
    pub poison: u32,
    /// How many cards are in their library. The order is nobody's business.
    pub library: usize,
    /// The top card of their library, in your own summary only, while a
    /// static ability lets you look at it or cast from it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub library_top: Option<CardView>,
    /// Their hand: the cards if it is yours, the count if it is not.
    pub hand: HandView,
    /// Their graveyard, oldest first; public information.
    pub graveyard: Vec<CardView>,
    /// The mana floating in their pool, in Scryfall symbol notation
    /// (`"{G}{G}{C}"`); left out while the pool is empty, which is almost
    /// always. Shown for every player, and on the view rather than
    /// on one request so that any prompt — a priority as much as a `payMana` —
    /// can say what is floating.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub pool: String,
    /// How many mulligans they took.
    pub mulligans: u32,
    /// Whether they have lost.
    pub has_lost: bool,
}

/// A hand, redacted or not.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HandView {
    /// Your own hand.
    Cards {
        /// What is in it.
        cards: Vec<CardView>,
    },
    /// Somebody else's.
    Hidden {
        /// How many cards.
        count: usize,
    },
}

/// One object, as a player sees it.
///
/// Printed characteristics only: what a card *currently* is, after counters and
/// continuous effects, is [`crate::layers::characteristics`]'s answer, and a
/// caller that wants it has the state and the index to ask with. What is here is
/// what a renderer can draw without a rules engine.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CardView {
    /// A reference a decision can name.
    pub object: ObjectRef,
    /// The card's name, or its key if the index has never heard of it.
    pub name: String,
    /// The type line as printed.
    pub type_line: String,
    /// Its card types, so a reader never has to read the type line for them.
    pub types: Vec<CardType>,
    /// Printed power, for creatures.
    pub power: Option<String>,
    /// Printed toughness, for creatures.
    pub toughness: Option<String>,
    /// Who controls it.
    pub controller: PlayerId,
    /// Whether it is tapped.
    pub tapped: bool,
    /// Damage marked on it.
    pub damage: u32,
    /// Whether it came under its controller's control this turn.
    pub summoning_sick: bool,
    /// Whether it is a token.
    pub token: bool,
}

/// The game as one player may see it.
#[must_use]
pub fn view_for(cards: &CardIndex, state: &GameState, viewer: PlayerId) -> PlayerView {
    let players = state
        .players
        .iter()
        .map(|player| PlayerSummary {
            id: player.id,
            name: player.name.clone(),
            life: player.life,
            poison: player.poison,
            library: player.library.len(),
            library_top: library_top(cards, state, player.id, viewer),
            hand: if player.id == viewer {
                HandView::Cards { cards: views(cards, state, &player.hand) }
            } else {
                HandView::Hidden { count: player.hand.len() }
            },
            graveyard: views(cards, state, &player.graveyard),
            pool: player.mana_pool.to_symbols(),
            mulligans: player.mulligans,
            has_lost: player.has_lost,
        })
        .collect();
    PlayerView {
        viewer,
        version: state.version,
        turn: TurnView {
            number: state.turn.number,
            active: state.turn.active,
            step: state.turn.step,
            priority: state.turn.priority,
            lands_played: state.turn.lands_played,
            land_drops_remaining: state
                .rules
                .land_drops_per_turn
                .saturating_sub(state.turn.lands_played),
        },
        players,
        battlefield: views(cards, state, &state.zones.battlefield),
        stack: views(cards, state, &state.zones.stack),
        exile: views(cards, state, &state.zones.exile),
        combat: state.combat.as_ref().map(|it| combat_view(state, it)),
        pending: state
            .pending
            .as_ref()
            .filter(|it| it.request.player() == viewer)
            .map(|it| it.request.clone()),
        result: state.result.clone(),
    }
}

/// The top card of a library, if the viewer is its owner and may see it.
fn library_top(
    cards: &CardIndex,
    state: &GameState,
    owner: PlayerId,
    viewer: PlayerId,
) -> Option<CardView> {
    if owner != viewer || !crate::layers::sees_library_top(cards, state, owner).unwrap_or(false) {
        return None;
    }
    let top = state.player(owner).library.first()?;
    Some(view_of(cards, state, state.object(*top)))
}

/// Project a combat onto what everybody may see.
///
/// Only the creatures still in it: one that has left the battlefield is out of
/// combat (CR 506.4), and the reference [`Combat`] keeps to it names an object
/// that no longer exists (CR 400.7). Shown anyway, it pointed at whatever the
/// card became — an Immortal Phoenix that died blocking and went back to its
/// owner's hand was named in the opponent's view by its hand card's id.
/// `blocked` stays as it was, because an attacker whose blocker died is still
/// blocked (CR 509.1h).
fn combat_view(state: &GameState, combat: &Combat) -> CombatView {
    let in_combat = |it: &ObjectRef| crate::combat::on_battlefield(state, *it).is_some();
    CombatView {
        attackers: combat
            .attackers
            .iter()
            .filter(|attack| in_combat(&attack.attacker))
            .map(|attack| AttackView {
                attacker: attack.attacker,
                defender: attack.defender,
                blockers: combat
                    .blockers_of(attack.attacker.id)
                    .into_iter()
                    .filter(|it| in_combat(it))
                    .collect(),
                blocked: attack.blocked,
            })
            .collect(),
    }
}

/// Render a zone list.
fn views(cards: &CardIndex, state: &GameState, ids: &[crate::state::ObjectId]) -> Vec<CardView> {
    ids.iter().map(|id| view_of(cards, state, state.object(*id))).collect()
}

/// Render one object.
fn view_of(cards: &CardIndex, state: &GameState, object: &GameObject) -> CardView {
    let definition = cards.get(&object.card);
    CardView {
        object: object.reference(),
        name: definition.map_or_else(|| unknown(&object.card), |it| it.name.clone()),
        type_line: definition.map(|it| it.printed.type_line.clone()).unwrap_or_default(),
        types: definition.map(|it| it.printed.types.clone()).unwrap_or_default(),
        power: definition.and_then(|it| it.printed.power.clone()),
        toughness: definition.and_then(|it| it.printed.toughness.clone()),
        controller: object.controller,
        tapped: object.tapped,
        damage: object.damage,
        summoning_sick: object.zone == Zone::Battlefield
            && object.entered_turn == Some(state.turn.number),
        token: object.token,
    }
}

/// What to call a card the index has never heard of.
///
/// A view is built for a renderer and for a prompt, so it cannot fail; an
/// unknown key shows up as itself, which is both honest and greppable. The call
/// that actually needs the definition — playing the card — is the one that
/// raises [`EngineError::UnknownCard`].
fn unknown(key: &CardKey) -> String {
    format!("<unknown card {key}>")
}
