//! A compiled card: printed facts, abilities, and how we came by them.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::ability::Ability;

/// The prefix that marks a [`CardDef`] key as a token definition.
pub const TOKEN_KEY_PREFIX: &str = "token:";

/// Everything the engine knows about one card.
///
/// Tokens use this same type — a Food token is a `CardDef` whose key is
/// `token:food` — because a token on the battlefield is an object with
/// characteristics and abilities like any other, and one type means one
/// interpreter rather than two that drift apart.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CardDef {
    /// The Scryfall `oracle_id`, or `token:<slug>` for a token definition.
    pub key: String,
    /// The card name, exactly as printed.
    pub name: String,
    /// The printed characteristics, copied from Scryfall and never invented.
    pub printed: Printed,
    /// What the card does, in printed order.
    pub abilities: Vec<Ability>,
    /// How much of the card the engine can actually play.
    pub support: Support,
    /// Where this file came from, for cache invalidation and review.
    pub meta: Meta,
}

impl CardDef {
    /// Whether this definition describes a token rather than a real card.
    #[must_use]
    pub fn is_token(&self) -> bool {
        self.key.starts_with(TOKEN_KEY_PREFIX)
    }

    /// Whether the card has the given subtype, e.g. `"Aura"`.
    #[must_use]
    pub fn has_subtype(&self, subtype: &str) -> bool {
        self.printed.subtypes.iter().any(|it| it == subtype)
    }
}

/// The printed characteristics of a card.
///
/// Every field here comes from the Scryfall cache. The LLM compiler reads this
/// half and writes the `abilities` half; nothing it produces is ever allowed to
/// land in here, because a hallucinated mana cost would silently change the
/// game rather than merely break a card.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Printed {
    /// The mana cost in Scryfall symbol notation; absent for lands and tokens.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mana_cost: Option<String>,
    /// The mana value (converted mana cost).
    pub mana_value: u32,
    /// The full type line as printed, e.g. `"Enchantment — Aura"`.
    pub type_line: String,
    /// Supertypes, e.g. legendary.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub supertypes: Vec<Supertype>,
    /// Card types.
    pub types: Vec<CardType>,
    /// Subtypes as Scryfall spells them, e.g. `"Aura"`, `"Angel"`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub subtypes: Vec<String>,
    /// Colors of the card.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub colors: Vec<Color>,
    /// Printed power, as printed: `"2"`, but also `"*"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power: Option<String>,
    /// Printed toughness, as printed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub toughness: Option<String>,
    /// Printed starting loyalty, for planeswalkers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loyalty: Option<String>,
    /// The oracle text, newlines and all. The abilities are a translation of it.
    pub oracle_text: String,
}

/// The card types.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum CardType {
    /// Artifact.
    Artifact,
    /// Battle.
    Battle,
    /// Creature.
    Creature,
    /// Enchantment.
    Enchantment,
    /// Instant.
    Instant,
    /// Kindred (formerly tribal).
    Kindred,
    /// Land.
    Land,
    /// Planeswalker.
    Planeswalker,
    /// Sorcery.
    Sorcery,
}

/// The supertypes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Supertype {
    /// Basic, as in basic lands.
    Basic,
    /// Legendary, which the legend rule reads.
    Legendary,
    /// Snow.
    Snow,
    /// World.
    World,
}

/// The five colors, spelled with their Scryfall letters.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub enum Color {
    /// White.
    #[serde(rename = "W")]
    White,
    /// Blue.
    #[serde(rename = "U")]
    Blue,
    /// Black.
    #[serde(rename = "B")]
    Black,
    /// Red.
    #[serde(rename = "R")]
    Red,
    /// Green.
    #[serde(rename = "G")]
    Green,
}

/// How much of a card the engine can actually play.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Support {
    /// The verdict.
    pub status: SupportStatus,
    /// Why, when it is not `supported`: one line per missing piece.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reasons: Vec<String>,
}

/// How well the engine can play a given card.
///
/// Recorded per card in `data/cards/support.json`, which the deck builder
/// filters on so a deck can never contain something the engine would choke on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "kebab-case")]
pub enum SupportStatus {
    /// Every ability compiles to DSL the interpreter implements.
    Supported,
    /// Some abilities compiled; at least one is `unsupported`.
    Partial,
    /// The card cannot be expressed in the DSL at all (layout or keyword).
    Unsupported,
    /// It compiled, but its generated tests fail; a human has to look.
    NeedsReview,
}

impl SupportStatus {
    /// Whether a card with this status may enter a deck the engine runs.
    #[must_use]
    pub const fn is_playable(self) -> bool {
        matches!(self, Self::Supported)
    }
}

/// Where a compiled card came from.
///
/// This is the cache key of the compiler: change the schema, the prompt or the
/// oracle text and the card is recompiled instead of quietly kept.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Meta {
    /// Version of the compiler that produced this file.
    pub compiler_version: String,
    /// The [`crate::SCHEMA_VERSION`] this file was written against.
    pub schema_version: u32,
    /// Hash of the Scryfall data it was compiled from.
    pub source_hash: String,
    /// The model that compiled it; absent when a human or the fast path did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}
