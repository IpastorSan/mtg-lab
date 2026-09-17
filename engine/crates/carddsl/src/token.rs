//! The token catalogue: the objects a card makes but nobody ever drew.
//!
//! A token is a [`CardDef`] like any other — same fields, same abilities, same
//! interpreter — with a key of `token:<slug>` instead of a Scryfall `oracle_id`.
//! That is a deliberate choice: a Food token on the battlefield is an object
//! with characteristics and an activated ability, and giving it its own type
//! would mean a second interpreter to keep in step with the first.
//!
//! # Why they are hand-written
//!
//! The definitions live in `data/tokens/*.json` and are written by a human, not
//! by the compiler. CR 111.4 says the *creating effect* defines a token
//! completely, so "create a 1/1 white Soldier creature token" is a sentence a
//! model would have to turn into power, toughness, colour, types and subtypes
//! every time it met one — and would eventually turn into a 1/1 *green* Soldier.
//! Naming one catalogue entry instead means "a Soldier token" is the same object
//! on every card that makes one, and a wrong token is one file to fix rather
//! than a dozen cards to recompile.
//!
//! [`crate::effect::CreateToken`] therefore carries a key, and
//! [`crate::validate`] cannot check it: whether `token:soldier` exists is a
//! question about the catalogue that was loaded, which the engine answers when
//! it goes looking for the definition.

use std::fmt;

use crate::card::{CardDef, TOKEN_KEY_PREFIX};

/// A [`CardDef`] that has been checked as a token definition.
///
/// A newtype rather than a set of loose functions: once you are holding one of
/// these, the checks in [`TokenDef::new`] have passed, and nothing downstream
/// has to wonder whether this card is really a token. The wrapped definition is
/// reachable with [`TokenDef::def`] and by `Deref`, because everything else in
/// the engine wants the `CardDef` inside.
#[derive(Debug, Clone, PartialEq)]
pub struct TokenDef(CardDef);

impl TokenDef {
    /// Check a definition as a token, or say what is wrong with it.
    ///
    /// # Errors
    ///
    /// [`NotAToken`] when the key is not `token:<slug>`, the slug is empty, or
    /// the definition carries something a token cannot have: a mana cost, a
    /// mana value, or a support status short of `supported` — a token nobody can
    /// cast and the engine cannot play has no way to be reported as a gap, so it
    /// must not be in the catalogue at all.
    pub fn new(def: CardDef) -> Result<Self, NotAToken> {
        let Some(slug) = def.key.strip_prefix(TOKEN_KEY_PREFIX) else {
            return Err(NotAToken {
                key: def.key,
                reason: format!("its key is not a {TOKEN_KEY_PREFIX}<slug>"),
            });
        };
        if slug.is_empty() {
            return Err(NotAToken { key: def.key, reason: "its slug is empty".to_owned() });
        }
        if def.printed.mana_cost.is_some() || def.printed.mana_value != 0 {
            return Err(NotAToken {
                key: def.key,
                reason: "a token has no mana cost: it is created, never cast".to_owned(),
            });
        }
        if !def.support.status.is_playable() {
            return Err(NotAToken {
                key: def.key,
                reason: "a token the engine cannot play cannot be created either".to_owned(),
            });
        }
        Ok(Self(def))
    }

    /// The definition inside.
    #[must_use]
    pub const fn def(&self) -> &CardDef {
        &self.0
    }

    /// The part of the key after `token:`, e.g. `"food"`.
    #[must_use]
    pub fn slug(&self) -> &str {
        self.0.key.strip_prefix(TOKEN_KEY_PREFIX).unwrap_or(&self.0.key)
    }

    /// Give the definition back.
    #[must_use]
    pub fn into_def(self) -> CardDef {
        self.0
    }
}

impl std::ops::Deref for TokenDef {
    type Target = CardDef;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

/// The key a token definition with this slug has.
///
/// The one place the prefix is spelled next to a slug, so a card that says
/// `token:food` and a catalogue file called `food.json` cannot drift apart.
#[must_use]
pub fn key_for(slug: &str) -> String {
    format!("{TOKEN_KEY_PREFIX}{slug}")
}

/// A definition that is not a usable token, and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotAToken {
    /// The key of the definition that was refused.
    pub key: String,
    /// What is wrong with it, in one line.
    pub reason: String,
}

impl fmt::Display for NotAToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "`{}` is not a token definition: {}", self.key, self.reason)
    }
}

impl std::error::Error for NotAToken {}

#[cfg(test)]
mod tests {
    use super::{TokenDef, key_for};
    use crate::SCHEMA_VERSION;
    use crate::card::{CardDef, CardType, Meta, Printed, Support, SupportStatus};

    /// The Food token, minus the ability, which this module has no opinion on.
    fn food() -> CardDef {
        CardDef {
            key: key_for("food"),
            name: "Food".to_owned(),
            printed: Printed {
                mana_cost: None,
                mana_value: 0,
                type_line: "Token Artifact — Food".to_owned(),
                supertypes: Vec::new(),
                types: vec![CardType::Artifact],
                subtypes: vec!["Food".to_owned()],
                colors: Vec::new(),
                power: None,
                toughness: None,
                loyalty: None,
                oracle_text: String::new(),
            },
            abilities: Vec::new(),
            support: Support { status: SupportStatus::Supported, reasons: Vec::new() },
            meta: Meta {
                compiler_version: "handwritten".to_owned(),
                schema_version: SCHEMA_VERSION,
                source_hash: String::new(),
                model: None,
            },
        }
    }

    #[test]
    fn a_catalogue_entry_knows_its_own_slug() {
        let token = TokenDef::new(food()).expect("the Food token is a token");
        assert_eq!(token.slug(), "food");
        assert_eq!(token.name, "Food", "and reads as the card it wraps");
    }

    #[test]
    fn a_real_card_is_not_a_token() {
        let mut def = food();
        def.key = "5f5e0b10-c8cf-450c-bfd3-bcb0528ec330".to_owned();
        let error = TokenDef::new(def).expect_err("an oracle id is not a token key");
        assert!(error.reason.contains("token:"), "{error}");
    }

    #[test]
    fn a_token_with_a_mana_cost_is_refused() {
        let mut def = food();
        def.printed.mana_cost = Some("{1}".to_owned());
        let error = TokenDef::new(def).expect_err("a token is created, never cast");
        assert!(error.to_string().contains("mana cost"), "{error}");
    }
}
