//! Mana: the symbols on a card, the pool a player holds, and which lands to tap.
//!
//! Three things live here, in the order a cast uses them:
//!
//! 1. [`ManaCost::parse`] turns the Scryfall string a card is printed with
//!    (`"{2}{W}{W}"`, `"{W/U}"`, `"{2/W}"`, `"{X}"`, `"{C}"`) into a list of
//!    [`ManaSymbol`]s. The DSL keeps costs as strings on purpose
//!    (`carddsl::cost::ManaCost`) so that the parser lives in exactly one place:
//!    this one.
//! 2. [`spend`] answers "can this pool pay this cost, and what is left?" It is
//!    the authority on payment; everything else only *proposes*.
//! 3. [`auto_tap`] proposes: it picks permanents to tap and returns a
//!    [`ManaPlan`], then checks its own work with [`spend`] before handing it
//!    back. A greedy solver that verifies itself can be simple without being
//!    wrong — the worst it can do is refuse a cast it could in principle pay.
//!
//! # Rust idiom this module leans on: propose, then verify
//!
//! The greedy in [`auto_tap`] is a heuristic ("colored pips first, keep colours
//! open, prefer basics"), and heuristics are where subtle bugs live. Rather than
//! make the heuristic airtight, the last thing it does is run the pool it would
//! end up with through [`spend`], the same function payment itself uses. A
//! `Option<ManaPlan>` therefore means "checked", and no caller has to trust the
//! greedy.
//!
//! # Where mana abilities come from
//!
//! [`mana_abilities`] recognises two shapes, and no others:
//!
//! - **Basic lands**, by their supertype and subtype. "`{T}`: Add `{G}`" is not
//!   printed on a Forest; CR 305.6 gives it to every basic land intrinsically,
//!   so the engine owns that rule the way it owns what flying means.
//! - **`Activated { is_mana_ability: true }`** abilities whose only cost is
//!   `{T}`, with the mana they make read out of the ability's oracle `text`
//!   ("`{T}`: Add `{B}{B}`.").
//!
//! A mana ability says what it makes with [`carddsl::effect::Effect::AddMana`],
//! which is what [`produced_options`] reads. The oracle line is still read as a
//! fallback for a card compiled before the verb existed — fenced in the same way
//! it always was, to an ability the compiler already flagged as a mana ability.
//!
//! # Mana that may only pay for some spells
//!
//! "Spend this mana only to cast an Angel spell" (CR 106.6) is decided by who
//! is asking for sources rather than by the pool: [`mana_sources`] leaves such
//! an ability out, and [`mana_sources_for`] puts it in for a spell it admits.
//! The engine only makes a mana ability's mana while paying, so it is spent on
//! the spell it was made for and the pool never has to carry a tag.
//!
//! # "One mana of any color" is several abilities
//!
//! A Treasure's `{W/U/B/R/G}` is one ability with five ways to use it, and the
//! solver's job is to pick the one the cost needs. Rather than teach the solver
//! about choice, [`mana_abilities`] hands it the same ability once per colour:
//! [`ability_for`] then finds the entry that makes what is wanted, and the plan
//! records the mana that entry makes. A player paying by hand names the colour
//! in the option id (`activate:12:0:U`), and so does every plan a `payMana`
//! request offers.
//!
//! # Paying by hand
//!
//! [`plans_for`] is the solver's other half: rather than one plan, the complete
//! payments a player could choose between, each checked with [`spend`] like
//! the auto-tapper's, so a `payMana` request can carry its answers whole.

use carddsl::ability::Ability;
use carddsl::card::{CardDef, Color, Supertype};
use carddsl::cost::Cost;
use serde::{Deserialize, Serialize};

use crate::error::EngineError;
use crate::state::{CardIndex, GameState, ManaPool, ObjectId, PlayerId};

/// One kind of mana: the five colors, plus colorless.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mana {
    /// White, `{W}`.
    White,
    /// Blue, `{U}`.
    Blue,
    /// Black, `{B}`.
    Black,
    /// Red, `{R}`.
    Red,
    /// Green, `{G}`.
    Green,
    /// Colorless, `{C}`.
    Colorless,
}

impl Mana {
    /// Every kind of mana, in Scryfall's order.
    pub const ALL: [Self; 6] =
        [Self::White, Self::Blue, Self::Black, Self::Red, Self::Green, Self::Colorless];

    /// The letter this mana is written with, as in `{W}`.
    #[must_use]
    pub const fn letter(self) -> char {
        match self {
            Self::White => 'W',
            Self::Blue => 'U',
            Self::Black => 'B',
            Self::Red => 'R',
            Self::Green => 'G',
            Self::Colorless => 'C',
        }
    }

    /// The mana one of the DSL's colors is spent as.
    #[must_use]
    pub const fn of_color(color: Color) -> Self {
        match color {
            Color::White => Self::White,
            Color::Blue => Self::Blue,
            Color::Black => Self::Black,
            Color::Red => Self::Red,
            Color::Green => Self::Green,
        }
    }

    /// The mana a letter names, or `None` for anything else.
    #[must_use]
    pub const fn from_letter(letter: char) -> Option<Self> {
        match letter {
            'W' => Some(Self::White),
            'U' => Some(Self::Blue),
            'B' => Some(Self::Black),
            'R' => Some(Self::Red),
            'G' => Some(Self::Green),
            'C' => Some(Self::Colorless),
            _ => None,
        }
    }
}

/// One symbol of a mana cost.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ManaSymbol {
    /// `{2}`: that many mana of any kind.
    Generic {
        /// How many.
        amount: u32,
    },
    /// `{W}` or `{C}`: one mana of exactly this kind.
    Colored {
        /// Which.
        mana: Mana,
    },
    /// `{W/U}`: one mana of either kind.
    Hybrid {
        /// One way to pay it.
        left: Mana,
        /// The other.
        right: Mana,
    },
    /// `{2/W}`: one mana of this color, or that much generic.
    MonoHybrid {
        /// The generic half.
        amount: u32,
        /// The colored half.
        mana: Mana,
    },
    /// `{X}`: as much as the caster chose.
    X,
}

impl ManaSymbol {
    /// What this symbol adds to a mana value, given the chosen `{X}` (CR 202.3).
    #[must_use]
    pub const fn mana_value(self, x: u32) -> u32 {
        match self {
            Self::Generic { amount } | Self::MonoHybrid { amount, .. } => amount,
            Self::Colored { .. } | Self::Hybrid { .. } => 1,
            Self::X => x,
        }
    }
}

/// A mana cost, parsed out of the string a card is printed with.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManaCost {
    /// The symbols, in printed order.
    pub symbols: Vec<ManaSymbol>,
}

impl ManaCost {
    /// The same cost for a player who may spend mana as though it were mana
    /// of any type (CR 609.4b): every pip that asks for a kind of mana asks for
    /// one mana of any kind instead, which is what a generic `{1}` is.
    #[must_use]
    pub fn of_any_type(&self) -> Self {
        let symbols = self
            .symbols
            .iter()
            .map(|symbol| match *symbol {
                ManaSymbol::Colored { .. }
                | ManaSymbol::Hybrid { .. }
                | ManaSymbol::MonoHybrid { .. } => ManaSymbol::Generic { amount: 1 },
                other => other,
            })
            .collect();
        Self { symbols }
    }

    /// Parse a cost in Scryfall notation: `"{2}{W}{W}"`, `"{W/U}"`, `"{2/W}"`.
    ///
    /// An empty string is a cost of nothing, which is what a land has.
    ///
    /// # Errors
    ///
    /// [`EngineError::InvalidCost`] for a string that is not a run of `{…}`
    /// groups, or for a symbol this engine does not know. A cost it guessed at
    /// would change what a card does, so it refuses instead.
    pub fn parse(source: &str) -> Result<Self, EngineError> {
        let bad = |reason: &str| EngineError::InvalidCost {
            cost: source.to_owned(),
            reason: reason.to_owned(),
        };
        let mut symbols = Vec::new();
        let mut rest = source.trim();
        while !rest.is_empty() {
            let body = rest
                .strip_prefix('{')
                .ok_or_else(|| bad("a mana cost is a run of `{…}` symbols"))?;
            let (token, tail) = body.split_once('}').ok_or_else(|| bad("unclosed `{`"))?;
            symbols
                .push(symbol(token).ok_or_else(|| bad(&format!("unknown symbol `{{{token}}}`")))?);
            rest = tail;
        }
        Ok(Self { symbols })
    }

    /// Whether this cost asks for nothing at all.
    #[must_use]
    pub fn is_free(&self) -> bool {
        self.symbols.is_empty()
    }

    /// Whether the cost contains an `{X}`, which the caster must choose first.
    #[must_use]
    pub fn has_x(&self) -> bool {
        self.symbols.contains(&ManaSymbol::X)
    }

    /// The mana value of this cost, given the chosen `{X}` (CR 202.3).
    #[must_use]
    pub fn mana_value(&self, x: u32) -> u32 {
        self.symbols.iter().map(|it| it.mana_value(x)).sum()
    }

    /// The cost written the way it was printed, for a request a player reads.
    #[must_use]
    pub fn to_symbols(&self) -> String {
        self.symbols.iter().copied().map(symbol_text).collect()
    }

    /// What is still owed once the mana in `pool` has paid what it can.
    ///
    /// Floating mana pays first and needs no answer (CR 601.2h), so this is
    /// what the mana abilities still have to cover — what a `payMana` request
    /// calls `remaining`. The pool is spent in [`spend`]'s order: colored pips,
    /// then hybrids from the half there is more of, then a mono-hybrid's color,
    /// then generic out of the mana least worth keeping. What the pool could
    /// not reach is kept, with the generic folded into one `{n}` in front and
    /// `{X}` already counted at the value chosen.
    #[must_use]
    pub fn unpaid(&self, mut pool: ManaPool, x: u32) -> Self {
        let mut generic = 0;
        let mut left = Vec::new();
        for symbol in &self.symbols {
            match *symbol {
                ManaSymbol::Generic { amount } => generic += amount,
                ManaSymbol::X => generic += x,
                ManaSymbol::Colored { mana } if pool.take(mana, 1) => {}
                ManaSymbol::Hybrid { .. } | ManaSymbol::MonoHybrid { .. } => {}
                other @ ManaSymbol::Colored { .. } => left.push(other),
            }
        }
        for symbol in &self.symbols {
            if let ManaSymbol::Hybrid { left: one, right: other } = *symbol {
                let (first, second) =
                    if pool.get(one) >= pool.get(other) { (one, other) } else { (other, one) };
                if !pool.take(first, 1) && !pool.take(second, 1) {
                    left.push(*symbol);
                }
            }
        }
        let mut mono_hybrids = Vec::new();
        for symbol in &self.symbols {
            if let ManaSymbol::MonoHybrid { mana, .. } = *symbol
                && !pool.take(mana, 1)
            {
                mono_hybrids.push(*symbol);
            }
        }
        while generic > 0 && pool.take_spare() {
            generic -= 1;
        }
        // A `{2/W}` the pool had no white for is still paid in full by two of
        // whatever is left over, as [`spend`] would pay it.
        for symbol in mono_hybrids {
            let ManaSymbol::MonoHybrid { amount, .. } = symbol else { continue };
            if pool.total() >= amount {
                for _ in 0..amount {
                    pool.take_spare();
                }
            } else {
                left.push(symbol);
            }
        }
        let mut symbols = Vec::with_capacity(left.len() + 1);
        if generic > 0 {
            symbols.push(ManaSymbol::Generic { amount: generic });
        }
        symbols.extend(left);
        Self { symbols }
    }
}

/// Parse one symbol out of the text between a pair of braces.
fn symbol(token: &str) -> Option<ManaSymbol> {
    if token == "X" {
        return Some(ManaSymbol::X);
    }
    if let Ok(amount) = token.parse::<u32>() {
        return Some(ManaSymbol::Generic { amount });
    }
    if let Some((left, right)) = token.split_once('/') {
        let right = one_letter(right).and_then(Mana::from_letter)?;
        return match one_letter(left).and_then(Mana::from_letter) {
            Some(left) => Some(ManaSymbol::Hybrid { left, right }),
            // `{2/W}`: the generic half is a number, not a letter.
            None => left
                .parse::<u32>()
                .ok()
                .map(|amount| ManaSymbol::MonoHybrid { amount, mana: right }),
        };
    }
    one_letter(token).and_then(Mana::from_letter).map(|mana| ManaSymbol::Colored { mana })
}

/// The single character of a one-character string, or `None`.
fn one_letter(token: &str) -> Option<char> {
    let mut letters = token.chars();
    let letter = letters.next()?;
    letters.next().is_none().then_some(letter)
}

/// One symbol, back in the notation it was parsed from.
fn symbol_text(symbol: ManaSymbol) -> String {
    match symbol {
        ManaSymbol::Generic { amount } => format!("{{{amount}}}"),
        ManaSymbol::Colored { mana } => format!("{{{}}}", mana.letter()),
        ManaSymbol::Hybrid { left, right } => {
            format!("{{{}/{}}}", left.letter(), right.letter())
        }
        ManaSymbol::MonoHybrid { amount, mana } => format!("{{{amount}/{}}}", mana.letter()),
        ManaSymbol::X => "{X}".to_owned(),
    }
}

/// A run of mana as bare letters, e.g. `"GG"`.
///
/// What [`symbols`] is for a reader, this is for an id: `"{G}{G}"` reads well in
/// a prompt and `"GG"` survives being the last segment of
/// [`crate::decision::mana_ability_id`], where a brace would be noise.
#[must_use]
pub fn letters(mana: &[Mana]) -> String {
    mana.iter().map(|it| it.letter()).collect()
}

/// A run of mana in Scryfall notation, e.g. `"{G}{G}"`.
#[must_use]
pub fn symbols(mana: &[Mana]) -> String {
    let mut text = String::with_capacity(mana.len() * 3);
    for it in mana {
        text.push('{');
        text.push(it.letter());
        text.push('}');
    }
    text
}

impl ManaPool {
    /// How much mana of one kind the pool holds.
    #[must_use]
    pub const fn get(self, mana: Mana) -> u32 {
        match mana {
            Mana::White => self.white,
            Mana::Blue => self.blue,
            Mana::Black => self.black,
            Mana::Red => self.red,
            Mana::Green => self.green,
            Mana::Colorless => self.colorless,
        }
    }

    /// The slot one kind of mana is counted in.
    const fn slot_mut(&mut self, mana: Mana) -> &mut u32 {
        match mana {
            Mana::White => &mut self.white,
            Mana::Blue => &mut self.blue,
            Mana::Black => &mut self.black,
            Mana::Red => &mut self.red,
            Mana::Green => &mut self.green,
            Mana::Colorless => &mut self.colorless,
        }
    }

    /// Put mana into the pool.
    pub const fn add(&mut self, mana: Mana, amount: u32) {
        *self.slot_mut(mana) += amount;
    }

    /// The pool in Scryfall notation, e.g. `"{G}{G}{C}"`.
    ///
    /// The other half of [`symbols`], for the pool rather than for a run of
    /// mana: what is floating is stated to a pilot in the notation it already
    /// reads costs in, so "you hold `{G}`, you owe `{1}{G}`" is one vocabulary
    /// and not two. The pool is spread back into a run and handed to [`symbols`]
    /// rather than written out again here — one place decides what a mana looks
    /// like on the wire.
    #[must_use]
    pub fn to_symbols(self) -> String {
        let run: Vec<Mana> = Mana::ALL
            .into_iter()
            .flat_map(|mana| std::iter::repeat_n(mana, self.get(mana) as usize))
            .collect();
        symbols(&run)
    }

    /// Take mana out of the pool; `false` and no change if it is not there.
    pub const fn take(&mut self, mana: Mana, amount: u32) -> bool {
        let slot = self.slot_mut(mana);
        if *slot < amount {
            return false;
        }
        *slot -= amount;
        true
    }

    /// Take one of the mana least worth keeping, as a generic pip would;
    /// `false` when the pool is empty.
    fn take_spare(&mut self) -> bool {
        spare(self).is_some_and(|mana| self.take(mana, 1))
    }
}

/// The mana in a pool that is least worth keeping: colorless, else the most
/// plentiful color.
fn spare(pool: &ManaPool) -> Option<Mana> {
    Mana::ALL
        .into_iter()
        .filter(|it| pool.get(*it) > 0)
        .max_by_key(|it| (*it == Mana::Colorless, pool.get(*it)))
}

/// Pay a cost out of a pool, and say what is left.
///
/// The authority on whether a cost is payable: `None` means it is not, and the
/// pool handed in is untouched because it was taken by value. Colored pips are
/// paid first, hybrids from whichever half the pool has more of, and generic
/// last out of the mana that is least useful — colorless before colors, and the
/// color there is most of before the one there is least of, so that what stays
/// floating is the flexible half.
#[must_use]
pub fn spend(mut pool: ManaPool, cost: &ManaCost, x: u32) -> Option<ManaPool> {
    let mut generic = 0;
    let mut hybrids = Vec::new();
    let mut mono_hybrids = Vec::new();
    for symbol in &cost.symbols {
        match *symbol {
            ManaSymbol::Generic { amount } => generic += amount,
            ManaSymbol::X => generic += x,
            ManaSymbol::Colored { mana } => {
                if !pool.take(mana, 1) {
                    return None;
                }
            }
            ManaSymbol::Hybrid { left, right } => hybrids.push((left, right)),
            ManaSymbol::MonoHybrid { amount, mana } => mono_hybrids.push((amount, mana)),
        }
    }
    for (left, right) in hybrids {
        // The half there is more of, so the scarcer color stays in the pool.
        let (first, second) =
            if pool.get(left) >= pool.get(right) { (left, right) } else { (right, left) };
        if !pool.take(first, 1) && !pool.take(second, 1) {
            return None;
        }
    }
    for (amount, mana) in mono_hybrids {
        // The colored half is one mana and the generic half is several, so pay
        // the color whenever the pool has it.
        if !pool.take(mana, 1) {
            generic += amount;
        }
    }
    for _ in 0..generic {
        // The same rule the solver uses to decide what to tap, so the proposer
        // and the payer can never disagree about which mana is worth keeping.
        pool.take(spare(&pool)?, 1);
    }
    Some(pool)
}

/// One mana ability of one object: what using it produces, and what it costs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManaAbility {
    /// Which of the card's abilities this is.
    ///
    /// A basic land's mana ability is intrinsic (CR 305.6) and is numbered `0`,
    /// which costs nothing because a basic land prints no abilities of its own.
    pub index: usize,
    /// The mana it adds, all of it, every time.
    pub produces: Vec<Mana>,
    /// Whether using it taps the permanent.
    #[serde(default = "yes")]
    pub taps: bool,
    /// Whether using it sacrifices the permanent, as a Treasure's does.
    #[serde(default)]
    pub sacrifices: bool,
    /// Whether its mana may only pay for some spells ("spend this mana only to
    /// cast an Angel spell"); the card's `addMana` says which.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub restricted: bool,
}

/// The default of [`ManaAbility::taps`]: every mana ability in the pool taps.
const fn yes() -> bool {
    true
}

/// The mana abilities of a card that this engine can tap for mana.
///
/// Only the `{T}`-only shape: an ability with any other cost is a decision the
/// auto-tapper has no business making on a player's behalf, so it is simply not
/// one of these.
///
/// # Errors
///
/// [`EngineError::NotImplemented`] for an ability the compiler *did* mark as a
/// `{T}`-only mana ability but whose line this engine cannot read. Refusing is
/// the point: a card that quietly makes no mana is a gap nothing counts, and
/// `docs/engine-design.md` says a missing verb has to be loud.
pub fn mana_abilities(card: &CardDef) -> Result<Vec<ManaAbility>, EngineError> {
    if let Some(mana) = basic_land_mana(card) {
        return Ok(vec![ManaAbility {
            index: 0,
            produces: vec![mana],
            taps: true,
            sacrifices: false,
            restricted: false,
        }]);
    }
    let mut abilities = Vec::new();
    for (index, ability) in card.abilities.iter().enumerate() {
        let Ability::Activated(activated) = ability else { continue };
        let Some((taps, sacrifices)) = payable_shape(&activated.costs) else { continue };
        if !activated.is_mana_ability {
            continue;
        }
        let mut options = produced_by_effects(&activated.effects);
        if options.is_empty() {
            // A card compiled before the `addMana` verb existed still says what
            // it makes in its oracle line; see the module docs.
            options = vec![produced_by(&activated.text)]
                .into_iter()
                .filter(|it: &Vec<Mana>| !it.is_empty())
                .collect();
        }
        if options.is_empty() {
            return Err(EngineError::NotImplemented {
                what: format!("mana ability `{}`", activated.text),
            });
        }
        let restricted = carddsl::effect::AddMana::restriction(&activated.effects).is_some();
        for produces in options {
            abilities.push(ManaAbility { index, produces, taps, sacrifices, restricted });
        }
    }
    Ok(abilities)
}

/// Whether the auto-tapper may pay this cost on a player's behalf, and how.
///
/// `{T}` and "sacrifice this" are the two the solver can pay without asking
/// anybody anything. An ability with any other cost — mana, life, a discard — is
/// a decision that is not the solver's to make, so it is simply not one of
/// these.
fn payable_shape(costs: &[Cost]) -> Option<(bool, bool)> {
    let mut taps = false;
    let mut sacrifices = false;
    for cost in costs {
        match cost {
            Cost::Tap => taps = true,
            Cost::Sacrifice(it) if it.is_self() => sacrifices = true,
            _ => return None,
        }
    }
    (taps || sacrifices).then_some((taps, sacrifices))
}

/// Every way an `addMana` effect can be used, one entry per combination.
///
/// A list of lists because `{W/U/B/R/G}` is one symbol with five answers; see
/// the module docs for what the solver does with them.
#[must_use]
pub fn produced_by_effects(effects: &[carddsl::effect::Effect]) -> Vec<Vec<Mana>> {
    let mut options: Vec<Vec<Mana>> = vec![Vec::new()];
    let mut found = false;
    for effect in effects {
        let carddsl::effect::Effect::AddMana(it) = effect else { continue };
        found = true;
        for group in produced_options(&it.mana) {
            options = options
                .into_iter()
                .flat_map(|so_far| {
                    group.iter().map(move |mana| {
                        let mut next = so_far.clone();
                        next.push(*mana);
                        next
                    })
                })
                .take(MOST_WAYS)
                .collect();
        }
    }
    if !found || options.iter().all(Vec::is_empty) {
        return Vec::new();
    }
    options
}

/// How many ways of using one mana ability the solver is offered.
///
/// Five, for the five colours; a second choosing symbol on one ability would
/// square that, and no card in the pool has one.
const MOST_WAYS: usize = 8;

/// Each symbol of an `addMana` string, as the list of mana it may produce.
///
/// More forgiving than [`ManaCost::parse`] on purpose: `{W/U/B/R/G}` is how the
/// symbol set spells "one mana of any color", and it is a legal thing to *add*
/// even though nothing is ever *paid* with it.
#[must_use]
pub fn produced_options(mana: &str) -> Vec<Vec<Mana>> {
    let mut groups = Vec::new();
    let mut rest = mana.trim();
    while let Some(body) = rest.strip_prefix('{') {
        let Some((token, tail)) = body.split_once('}') else { break };
        rest = tail;
        let choices: Vec<Mana> = token
            .split('/')
            .filter_map(|part| one_letter(part).and_then(Mana::from_letter))
            .collect();
        if !choices.is_empty() {
            groups.push(choices);
        }
    }
    groups
}

/// The mana a basic land taps for, or `None` if this is not a basic land.
fn basic_land_mana(card: &CardDef) -> Option<Mana> {
    if !card.printed.supertypes.contains(&Supertype::Basic) {
        return None;
    }
    card.printed.subtypes.iter().find_map(|subtype| match subtype.as_str() {
        "Plains" => Some(Mana::White),
        "Island" => Some(Mana::Blue),
        "Swamp" => Some(Mana::Black),
        "Mountain" => Some(Mana::Red),
        "Forest" => Some(Mana::Green),
        "Wastes" => Some(Mana::Colorless),
        _ => None,
    })
}

/// The mana an "`{T}`: Add `{G}{G}`." line produces.
///
/// The stopgap the module docs call out: v0 of the DSL has no `addMana` verb, so
/// the only structured thing a mana ability carries is `is_mana_ability`, and
/// the amount has to come from the oracle line. Everything after the word `Add`
/// is read as mana symbols, and anything that is not one ends the run — so a
/// line the engine does not understand produces nothing and the ability is
/// quietly not offered, rather than producing the wrong mana.
#[must_use]
pub fn produced_by(text: &str) -> Vec<Mana> {
    let Some(after) = text.split_once("Add ").map(|it| it.1) else { return Vec::new() };
    let mut produced = Vec::new();
    let mut rest = after;
    while let Some(body) = rest.strip_prefix('{') {
        let Some((token, tail)) = body.split_once('}') else { break };
        let Some(mana) = one_letter(token).and_then(Mana::from_letter) else { break };
        produced.push(mana);
        rest = tail;
    }
    produced
}

/// One permanent that could be tapped for mana, and what it would make.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManaSource {
    /// The permanent.
    pub object: ObjectId,
    /// Its mana abilities.
    pub abilities: Vec<ManaAbility>,
    /// Whether it is a basic land, which the solver taps first.
    pub basic: bool,
}

/// Tap this permanent's nth ability for mana.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManaTap {
    /// What to tap.
    pub source: ObjectId,
    /// Which of its abilities to activate.
    pub ability: usize,
    /// What that produces.
    pub produces: Vec<Mana>,
    /// Whether using it taps the permanent.
    #[serde(default = "yes")]
    pub taps: bool,
    /// Whether using it sacrifices the permanent.
    #[serde(default)]
    pub sacrifices: bool,
}

/// How a cost is going to be paid: what to tap, in what order.
///
/// Mana already floating in the pool is spent first and is not part of the plan,
/// because it needs no action from anybody.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManaPlan {
    /// The permanents to tap, in order.
    pub taps: Vec<ManaTap>,
}

/// Every untapped permanent this player could tap for mana right now, to pay
/// for anything at all.
///
/// A mana ability whose mana may only be spent on some spells is left out: it
/// is [`mana_sources_for`]'s, which knows what is being paid for.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] if a permanent on the battlefield is missing
/// from the card index.
pub fn mana_sources(
    cards: &CardIndex,
    state: &GameState,
    player: PlayerId,
) -> Result<Vec<ManaSource>, EngineError> {
    Ok(admitted(cards, state, every_mana_source(cards, state, player)?, None))
}

/// The same, to pay for one spell: a restricted mana ability is in when the
/// spell is one its mana may be spent on (CR 106.6).
///
/// # Errors
///
/// As [`mana_sources`].
pub fn mana_sources_for(
    cards: &CardIndex,
    state: &GameState,
    player: PlayerId,
    spell: ObjectId,
) -> Result<Vec<ManaSource>, EngineError> {
    Ok(admitted(cards, state, every_mana_source(cards, state, player)?, Some(spell)))
}

/// Keep the abilities whose mana may pay for this spell — or for anything,
/// when there is no spell — and the sources that still have one.
#[must_use]
pub fn admitted(
    cards: &CardIndex,
    state: &GameState,
    mut sources: Vec<ManaSource>,
    spell: Option<ObjectId>,
) -> Vec<ManaSource> {
    for source in &mut sources {
        let object = source.object;
        source.abilities.retain(|ability| {
            !ability.restricted
                || spell.is_some_and(|spell| may_pay_for(cards, state, object, ability, spell))
        });
    }
    sources.retain(|it| !it.abilities.is_empty());
    sources
}

/// Whether a restricted ability's mana may be spent on this spell: its
/// `spendOnly`, matched against the spell's printed card wherever it is.
fn may_pay_for(
    cards: &CardIndex,
    state: &GameState,
    source: ObjectId,
    ability: &ManaAbility,
    spell: ObjectId,
) -> bool {
    let Ok(card) = state.card_of(cards, source) else { return false };
    let Some(Ability::Activated(activated)) = card.abilities.get(ability.index) else {
        return false;
    };
    // Only a restricted ability is asked, and a restricted ability has one.
    let Some(only) = carddsl::effect::AddMana::restriction(&activated.effects) else {
        return false;
    };
    let scope = crate::frames::Scope::new(Some(source), state.object(source).controller);
    crate::layers::matches_fields(cards, state, scope, only, spell, false).unwrap_or(false)
}

/// Every untapped permanent this player could tap for mana, restricted
/// abilities and all.
///
/// # Errors
///
/// As [`mana_sources`].
pub fn every_mana_source(
    cards: &CardIndex,
    state: &GameState,
    player: PlayerId,
) -> Result<Vec<ManaSource>, EngineError> {
    let mut sources = Vec::new();
    for id in &state.zones.battlefield {
        let object = state.object(*id);
        if object.controller != player || object.tapped {
            continue;
        }
        // CR 302.6: a creature that has not been under its controller's control
        // since their turn began cannot pay a `{T}` cost. A land can.
        if crate::layers::is_summoning_sick(cards, state, *id)? {
            continue;
        }
        let card = state.card_of(cards, *id)?;
        let abilities = mana_abilities(card)?;
        if abilities.is_empty() {
            continue;
        }
        let basic = card.printed.supertypes.contains(&Supertype::Basic);
        sources.push(ManaSource { object: *id, abilities, basic });
    }
    Ok(sources)
}

/// Work out which permanents to tap to pay a cost, or `None` if it cannot be.
///
/// Colored pips first (so the sources that can only make one color are spent on
/// the pip that needs them), then generic out of whatever is left, preferring
/// basics and the color there is most of — which is what "keep colours open"
/// means in practice. The plan is verified with [`spend`] before it is returned.
///
/// # Errors
///
/// [`EngineError::UnknownCard`] if a permanent on the battlefield is missing
/// from the card index.
pub fn auto_tap(
    cards: &CardIndex,
    state: &GameState,
    player: PlayerId,
    cost: &ManaCost,
    x: u32,
) -> Result<Option<ManaPlan>, EngineError> {
    let sources = mana_sources(cards, state, player)?;
    Ok(plan_for(state.player(player).mana_pool, &sources, cost, x))
}

/// Work out which of these sources to tap, without going to the battlefield.
///
/// [`auto_tap`] is this with the sources looked up for you; a caller pricing a
/// whole hand of cards should walk the battlefield once and call this instead.
#[must_use]
pub fn plan_for(
    pool: ManaPool,
    sources: &[ManaSource],
    cost: &ManaCost,
    x: u32,
) -> Option<ManaPlan> {
    let mut available: Vec<&ManaSource> = sources.iter().collect();
    let mut plan = ManaPlan::default();
    let mut have = pool;
    let mut generic = 0;

    for symbol in &cost.symbols {
        let wanted: Vec<Mana> = match *symbol {
            ManaSymbol::Generic { amount } => {
                generic += amount;
                continue;
            }
            ManaSymbol::X => {
                generic += x;
                continue;
            }
            ManaSymbol::Colored { mana } | ManaSymbol::MonoHybrid { mana, .. } => vec![mana],
            ManaSymbol::Hybrid { left, right } => vec![left, right],
        };
        if wanted.iter().any(|it| have.take(*it, 1)) {
            continue;
        }
        if take_source(&mut available, &mut have, &mut plan, &wanted) {
            // The source was tapped for this pip, so spend what it made.
            let paid = wanted.iter().any(|it| have.take(*it, 1));
            debug_assert!(paid, "a source was tapped for mana it does not make");
        } else if let ManaSymbol::MonoHybrid { amount, .. } = *symbol {
            // `{2/W}` has a generic half to fall back on; a plain pip does not.
            generic += amount;
        } else {
            return None;
        }
    }

    for _ in 0..generic {
        if let Some(mana) = spare(&have) {
            have.take(mana, 1);
            continue;
        }
        if !take_source(&mut available, &mut have, &mut plan, ANY_MANA) {
            return None;
        }
        let mana = spare(&have)?;
        have.take(mana, 1);
    }

    // Propose, then verify: the greedy above never decides whether the cost is
    // paid, it only decides what to tap.
    let mut produced = pool;
    for tap in &plan.taps {
        for mana in &tap.produces {
            produced.add(*mana, 1);
        }
    }
    spend(produced, cost, x).map(|_| plan)
}

/// The `wanted` list that means "any mana will do", as a generic pip asks.
const ANY_MANA: &[Mana] = &[];

/// The first ability of a source that makes one of the wanted kinds of mana.
fn ability_for<'a>(source: &'a ManaSource, wanted: &[Mana]) -> Option<&'a ManaAbility> {
    source
        .abilities
        .iter()
        .find(|it| wanted.is_empty() || it.produces.iter().any(|made| wanted.contains(made)))
}

/// Tap the best source that can make one of `wanted`, adding what it makes.
///
/// "Best" is the least flexible one — a source that makes one color is spent
/// before a source that makes two, so the choices stay open — then basics, then
/// the lowest id, which is what makes the solver deterministic.
fn take_source(
    available: &mut Vec<&ManaSource>,
    have: &mut ManaPool,
    plan: &mut ManaPlan,
    wanted: &[Mana],
) -> bool {
    // The ability comes out of the search with the source, so nothing has to
    // look it up a second time and there is no "it was there a moment ago" arm.
    let Some((position, ability)) = available
        .iter()
        .enumerate()
        .filter_map(|(position, source)| {
            ability_for(source, wanted).map(|ability| (position, ability.clone()))
        })
        .min_by_key(|(position, _)| {
            let source = available[*position];
            (source.abilities.len(), !source.basic, source.object.0)
        })
    else {
        return false;
    };
    let source = available.remove(position);
    for mana in &ability.produces {
        have.add(*mana, 1);
    }
    plan.taps.push(ManaTap {
        source: source.object,
        ability: ability.index,
        produces: ability.produces,
        taps: ability.taps,
        sacrifices: ability.sacrifices,
    });
    true
}

/// The most alternative payments a `payMana` request lists.
///
/// Enough for every real choice a starter board offers — which dual to keep
/// up, whether to crack the Treasure — and few enough that a prompt can print
/// them all and a model's enum over them stays short.
pub const MAX_PLANS: usize = 8;

/// How many partial payments [`plans_for`] looks at before it settles for the
/// plans it has. A board of interchangeable lands never comes near it; it is
/// there for a pile of five-way Treasures, where the search would otherwise
/// grow with every one of them.
const PLAN_SEARCH_BUDGET: usize = 20_000;

/// The complete payments of a cost out of these sources, each one checked with
/// [`spend`], for a player paying by hand to choose between.
///
/// `first` is the solver's own plan ([`plan_for`]) and leads the list when
/// there is one, so a pilot that takes the first plan pays the way the
/// auto-tapper would have. The rest are the *minimal* payments — every tap in
/// them is needed, so nothing is tapped only to float away — one per set of
/// permanents (a Treasure paying a generic pip is one plan, not five), ordered
/// by fewest sacrifices, then fewest taps, then least mana left floating, then
/// by their ids. At most [`MAX_PLANS`].
///
/// Permanents with the same abilities are interchangeable, so the search
/// takes them lowest id first and never offers two plans that differ only in
/// which Forest was tapped. Within that it is exhaustive, up to
/// [`PLAN_SEARCH_BUDGET`]: an empty list means no set of these abilities pays
/// the cost.
#[must_use]
pub fn plans_for(
    pool: ManaPool,
    sources: &[ManaSource],
    cost: &ManaCost,
    x: u32,
    first: Option<&ManaPlan>,
) -> Vec<ManaPlan> {
    let mut search = PlanSearch::new(sources, cost, x);
    search.walk(0, 0, &mut Vec::new(), pool);
    let mut found = search.found;
    found.sort_by_cached_key(|(plan, floating)| {
        let sacrifices = plan.taps.iter().filter(|it| it.sacrifices).count();
        (sacrifices, plan.taps.len(), *floating, plan_ids(plan))
    });
    let mut plans: Vec<ManaPlan> = first.into_iter().cloned().collect();
    for (plan, _) in found {
        if plans.len() == MAX_PLANS {
            break;
        }
        if !plans.iter().any(|it| same_sources(it, &plan)) {
            plans.push(plan);
        }
    }
    plans
}

/// The option ids a plan's taps are named by, in the plan's order.
#[must_use]
pub fn plan_ids(plan: &ManaPlan) -> Vec<String> {
    plan.taps
        .iter()
        .map(|tap| {
            crate::decision::mana_ability_id(tap.source, tap.ability, &letters(&tap.produces))
        })
        .collect()
}

/// Whether two plans tap the same permanents, whatever each is tapped for.
fn same_sources(one: &ManaPlan, other: &ManaPlan) -> bool {
    let objects = |plan: &ManaPlan| {
        plan.taps.iter().map(|it| it.source).collect::<std::collections::BTreeSet<_>>()
    };
    objects(one) == objects(other)
}

/// The depth-first walk behind [`plans_for`].
///
/// The sources are laid out in runs of interchangeable ones ("kinds"), and each
/// is either tapped for one of its abilities or skipped — and skipping one
/// skips the rest of its run, while a tapped one may only be followed by a
/// sibling tapped for the same ability or a later one. That is what makes each
/// multiset of abilities come up exactly once.
struct PlanSearch<'a> {
    cost: &'a ManaCost,
    x: u32,
    /// The sources, kind by kind, each kind lowest id first.
    slots: Vec<&'a ManaSource>,
    /// For each slot, where the next kind starts.
    kind_end: Vec<usize>,
    /// No minimal plan taps more than the cost's mana value: every tap makes
    /// at least one mana, and a tap whose mana is all left over is not needed.
    max_taps: usize,
    budget: usize,
    /// Every minimal payment found, with how much mana it leaves floating.
    found: Vec<(ManaPlan, u32)>,
}

impl<'a> PlanSearch<'a> {
    fn new(sources: &'a [ManaSource], cost: &'a ManaCost, x: u32) -> Self {
        // What makes two sources interchangeable: the same abilities, and the
        // same standing with the solver.
        fn interchangeable(one: &ManaSource, other: &ManaSource) -> bool {
            let same = |a: &ManaAbility, b: &ManaAbility| {
                a.produces == b.produces && a.taps == b.taps && a.sacrifices == b.sacrifices
            };
            one.basic == other.basic
                && one.abilities.len() == other.abilities.len()
                && one.abilities.iter().zip(&other.abilities).all(|(a, b)| same(a, b))
        }
        // The solver's own preference — least flexible, basics, lowest id — so
        // that a budget cut keeps the plans it would have found first.
        let mut ordered: Vec<&ManaSource> = sources.iter().collect();
        ordered.sort_by_key(|it| (it.abilities.len(), !it.basic, it.object.0));
        let mut kinds: Vec<Vec<&ManaSource>> = Vec::new();
        for source in ordered {
            match kinds.iter_mut().find(|kind| interchangeable(kind[0], source)) {
                Some(kind) => kind.push(source),
                None => kinds.push(vec![source]),
            }
        }
        let mut slots = Vec::with_capacity(sources.len());
        let mut kind_end = Vec::with_capacity(sources.len());
        for kind in kinds {
            let end = slots.len() + kind.len();
            kind_end.extend(std::iter::repeat_n(end, kind.len()));
            slots.extend(kind);
        }
        Self {
            cost,
            x,
            slots,
            kind_end,
            max_taps: cost.mana_value(x) as usize,
            budget: PLAN_SEARCH_BUDGET,
            found: Vec::new(),
        }
    }

    /// Extend `taps` from slot `at` on; `floor` is the first ability that slot
    /// may be tapped for.
    fn walk(&mut self, at: usize, floor: usize, taps: &mut Vec<ManaTap>, have: ManaPool) {
        if self.budget == 0 {
            return;
        }
        self.budget -= 1;
        if let Some(left) = spend(have, self.cost, self.x) {
            // Anything added to a payment that already pays is a tap it does
            // not need, so this branch ends here either way.
            if self.minimal(taps, have) {
                self.found.push((ManaPlan { taps: taps.clone() }, left.total()));
            }
            return;
        }
        if taps.len() == self.max_taps || at == self.slots.len() {
            return;
        }
        let source = self.slots[at];
        let next_kind = self.kind_end[at];
        for (position, ability) in source.abilities.iter().enumerate().skip(floor) {
            let mut next = have;
            for mana in &ability.produces {
                next.add(*mana, 1);
            }
            taps.push(ManaTap {
                source: source.object,
                ability: ability.index,
                produces: ability.produces.clone(),
                taps: ability.taps,
                sacrifices: ability.sacrifices,
            });
            // A sibling may not be tapped for an earlier ability than this one,
            // or the same multiset would come up again in another order.
            let floor = if at + 1 < next_kind { position } else { 0 };
            self.walk(at + 1, floor, taps, next);
            taps.pop();
        }
        self.walk(next_kind, 0, taps, have);
    }

    /// Whether every tap is needed: without any one of them, the cost is not
    /// paid.
    fn minimal(&self, taps: &[ManaTap], have: ManaPool) -> bool {
        taps.iter().all(|tap| {
            let mut without = have;
            tap.produces.iter().all(|mana| without.take(*mana, 1))
                && spend(without, self.cost, self.x).is_none()
        })
    }
}

/// Tap the plan, add what it makes, and take the cost back out of the pool.
///
/// The one payment routine: casting uses it, and so does a cost paid in the
/// middle of a resolution (ward, "unless its controller pays"). Two of them
/// would be two places for a Treasure to be tapped and not sacrificed.
///
/// # Errors
///
/// [`EngineError::IllegalDecision`] if the plan does not in fact cover the cost,
/// which is the propose-then-verify check spelled out at the call site.
pub fn pay_with(
    cards: &CardIndex,
    state: &mut GameState,
    events: &mut Vec<crate::events::GameEvent>,
    player: PlayerId,
    cost: &ManaCost,
    plan: &ManaPlan,
    x: u32,
) -> Result<(), EngineError> {
    for tap in &plan.taps {
        if tap.taps {
            crate::events::set_tapped(cards, state, events, tap.source, true);
        }
        for produced in &tap.produces {
            state.player_mut(player).mana_pool.add(*produced, 1);
        }
        let mana = symbols(&tap.produces);
        crate::events::emit(
            cards,
            state,
            events,
            crate::events::GameEvent::ManaAdded { player, mana },
        );
        if tap.sacrifices {
            crate::interpreter::sacrifice(cards, state, events, tap.source);
        }
    }
    let pool = state.player(player).mana_pool;
    let left = spend(pool, cost, x).ok_or_else(|| EngineError::IllegalDecision {
        id: cost.to_symbols(),
        reason: "the mana did not cover the cost".to_owned(),
    })?;
    state.player_mut(player).mana_pool = left;
    let mana = cost.to_symbols();
    crate::events::emit(cards, state, events, crate::events::GameEvent::ManaSpent { player, mana });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Mana, ManaCost, ManaPlan, ManaPool, ManaSource, ManaSymbol, plan_for, spend};
    use crate::mana::{ManaAbility, produced_by};
    use crate::state::ObjectId;

    fn cost(source: &str) -> ManaCost {
        ManaCost::parse(source).expect("a cost the engine knows")
    }

    fn pool(counts: [u32; 6]) -> ManaPool {
        let mut pool = ManaPool::default();
        for (mana, count) in Mana::ALL.into_iter().zip(counts) {
            pool.add(mana, count);
        }
        pool
    }

    fn basic(id: u32, mana: Mana) -> ManaSource {
        ManaSource {
            object: ObjectId(id),
            abilities: vec![ManaAbility {
                restricted: false,
                index: 0,
                produces: vec![mana],
                taps: true,
                sacrifices: false,
            }],
            basic: true,
        }
    }

    fn tapped(plan: &ManaPlan) -> Vec<u32> {
        plan.taps.iter().map(|it| it.source.0).collect()
    }

    #[test]
    fn a_cost_parses_into_the_symbols_it_is_printed_with() {
        assert_eq!(
            cost("{2}{W}{W}").symbols,
            [
                ManaSymbol::Generic { amount: 2 },
                ManaSymbol::Colored { mana: Mana::White },
                ManaSymbol::Colored { mana: Mana::White },
            ]
        );
        assert_eq!(
            cost("{X}{W/U}{2/W}{C}").symbols,
            [
                ManaSymbol::X,
                ManaSymbol::Hybrid { left: Mana::White, right: Mana::Blue },
                ManaSymbol::MonoHybrid { amount: 2, mana: Mana::White },
                ManaSymbol::Colored { mana: Mana::Colorless },
            ]
        );
        assert_eq!(cost("").symbols, [], "a land costs nothing");
    }

    #[test]
    fn a_cost_round_trips_through_its_own_notation() {
        for source in ["{2}{W}{W}", "{X}{R}", "{W/U}{2/W}{C}", ""] {
            assert_eq!(cost(source).to_symbols(), source);
        }
    }

    #[test]
    fn a_symbol_the_engine_does_not_know_is_refused() {
        assert!(ManaCost::parse("{Q}").is_err(), "an untap symbol is not mana this engine pays");
        assert!(ManaCost::parse("2W").is_err(), "a cost is a run of braces");
        assert!(ManaCost::parse("{2").is_err());
    }

    #[test]
    fn a_mana_value_counts_the_generic_half_of_a_mono_hybrid() {
        assert_eq!(cost("{2}{W}{W}").mana_value(0), 4);
        assert_eq!(cost("{2/W}{W/U}").mana_value(0), 3);
        assert_eq!(cost("{X}{X}{R}").mana_value(3), 7);
    }

    #[test]
    fn spending_pays_colored_pips_before_generic() {
        // {1}{W}{W} from two white and a green leaves nothing.
        let left = spend(pool([2, 0, 0, 0, 1, 0]), &cost("{1}{W}{W}"), 0);
        assert_eq!(left, Some(ManaPool::default()));
        // The same pool cannot pay a third white pip.
        assert_eq!(spend(pool([2, 0, 0, 0, 1, 0]), &cost("{W}{W}{W}"), 0), None);
    }

    #[test]
    fn generic_is_paid_with_the_mana_that_is_least_useful() {
        // One colorless, two green: the generic pip takes the colorless.
        let left = spend(pool([0, 0, 0, 0, 2, 1]), &cost("{1}{G}"), 0).expect("payable");
        assert_eq!(left, pool([0, 0, 0, 0, 1, 0]));
    }

    #[test]
    fn a_hybrid_is_paid_from_whichever_half_there_is_more_of() {
        let left = spend(pool([2, 1, 0, 0, 0, 0]), &cost("{W/U}"), 0).expect("payable");
        assert_eq!(left, pool([1, 1, 0, 0, 0, 0]), "the scarce blue stays in the pool");
        assert_eq!(spend(pool([0, 0, 1, 0, 0, 0]), &cost("{W/U}"), 0), None);
    }

    #[test]
    fn auto_tap_pays_the_colored_pips_from_the_lands_that_can() {
        let lands = [basic(0, Mana::White), basic(1, Mana::White), basic(2, Mana::Green)];
        let plan = plan_for(ManaPool::default(), &lands, &cost("{1}{W}{W}"), 0)
            .expect("Plains, Plains and a Forest pay {1}{W}{W}");
        assert_eq!(
            tapped(&plan),
            [0, 1, 2],
            "both Plains for the pips, the Forest for the generic"
        );
    }

    #[test]
    fn auto_tap_refuses_when_the_colours_are_short() {
        let lands = [basic(0, Mana::White), basic(1, Mana::Green), basic(2, Mana::Green)];
        assert_eq!(plan_for(ManaPool::default(), &lands, &cost("{1}{W}{W}"), 0), None);
    }

    #[test]
    fn auto_tap_keeps_a_colour_open_when_it_can() {
        // One Plains and two Forests, paying {G}: a Forest goes, the Plains stays.
        let lands = [basic(0, Mana::White), basic(1, Mana::Green), basic(2, Mana::Green)];
        let plan = plan_for(ManaPool::default(), &lands, &cost("{G}"), 0).expect("payable");
        assert_eq!(tapped(&plan), [1]);
    }

    #[test]
    fn auto_tap_spends_what_is_already_floating_first() {
        let lands = [basic(0, Mana::White), basic(1, Mana::Green)];
        let plan = plan_for(pool([1, 0, 0, 0, 0, 0]), &lands, &cost("{W}"), 0).expect("payable");
        assert!(plan.taps.is_empty(), "floating mana costs nobody a land");
    }

    #[test]
    fn an_x_cost_taps_for_the_value_that_was_chosen() {
        let lands = [basic(0, Mana::Green), basic(1, Mana::Green), basic(2, Mana::Green)];
        let plan = plan_for(ManaPool::default(), &lands, &cost("{X}{G}"), 2).expect("payable");
        assert_eq!(plan.taps.len(), 3);
        assert_eq!(plan_for(ManaPool::default(), &lands, &cost("{X}{G}"), 3), None);
    }

    /// A Treasure: one source, a sacrificed ability per colour.
    fn treasure(id: u32) -> ManaSource {
        let abilities = [Mana::White, Mana::Blue, Mana::Black, Mana::Red, Mana::Green]
            .into_iter()
            .map(|mana| ManaAbility {
                restricted: false,
                index: 0,
                produces: vec![mana],
                taps: true,
                sacrifices: true,
            })
            .collect();
        ManaSource { object: ObjectId(id), abilities, basic: false }
    }

    /// Whether a plan pays a cost out of a pool, by the authority on paying.
    fn pays(plan: &ManaPlan, start: ManaPool, cost: &ManaCost) -> bool {
        let mut have = start;
        for tap in &plan.taps {
            for mana in &tap.produces {
                have.add(*mana, 1);
            }
        }
        spend(have, cost, 0).is_some()
    }

    #[test]
    fn what_is_unpaid_is_the_cost_less_the_pool() {
        assert_eq!(cost("{2}{W}{W}").unpaid(pool([1, 0, 0, 0, 0, 0]), 0).to_symbols(), "{2}{W}");
        assert_eq!(cost("{2}{W}{W}").unpaid(pool([0, 0, 0, 0, 1, 0]), 0).to_symbols(), "{1}{W}{W}");
        assert_eq!(cost("{1}{G}").unpaid(pool([0, 0, 0, 0, 2, 0]), 0).to_symbols(), "");
        assert_eq!(cost("{X}{R}").unpaid(ManaPool::default(), 3).to_symbols(), "{3}{R}");
        assert_eq!(cost("{W/U}{B}").unpaid(pool([0, 1, 0, 0, 0, 0]), 0).to_symbols(), "{B}");
        assert_eq!(cost("{2/W}").unpaid(pool([0, 0, 0, 0, 1, 0]), 0).to_symbols(), "{2/W}");
        assert_eq!(cost("{2/W}").unpaid(pool([0, 0, 0, 0, 2, 0]), 0).to_symbols(), "");
    }

    #[test]
    fn the_plans_start_with_the_solvers_and_every_one_pays_with_nothing_spare() {
        let lands = [
            basic(0, Mana::White),
            basic(1, Mana::White),
            basic(2, Mana::White),
            basic(3, Mana::Green),
            treasure(4),
        ];
        let cost = cost("{1}{W}{W}");
        let first = plan_for(ManaPool::default(), &lands, &cost, 0).expect("payable");
        let plans = super::plans_for(ManaPool::default(), &lands, &cost, 0, Some(&first));
        assert_eq!(plans[0], first);
        // Plains ×3; Plains ×2 + Forest; Plains ×2 + Treasure; Plains + Treasure
        // for white + Forest or Plains — and never a Forest beside three Plains.
        assert!(plans.len() >= 4, "{plans:?}");
        assert!(plans.len() <= super::MAX_PLANS);
        for plan in &plans {
            assert!(pays(plan, ManaPool::default(), &cost), "{plan:?}");
            assert_eq!(plan.taps.len(), 3, "{{1}}{{W}}{{W}} is three mana: {plan:?}");
        }
        let sacrificing = plans.iter().position(|it| it.taps.iter().any(|tap| tap.sacrifices));
        let keeping = plans.iter().rposition(|it| it.taps.iter().all(|tap| !tap.sacrifices));
        assert!(keeping < sacrificing, "a plan that keeps the Treasure comes first: {plans:?}");
    }

    #[test]
    fn interchangeable_lands_make_one_plan_not_one_per_land() {
        let lands: Vec<ManaSource> = (0..6).map(|id| basic(id, Mana::Green)).collect();
        let plans = super::plans_for(ManaPool::default(), &lands, &cost("{2}{G}"), 0, None);
        assert_eq!(plans.len(), 1, "{plans:?}");
        assert_eq!(tapped(&plans[0]), [0, 1, 2], "the lowest ids, as the solver would");
    }

    #[test]
    fn no_plan_means_no_set_of_these_abilities_pays() {
        let lands = [basic(0, Mana::White), basic(1, Mana::Green), basic(2, Mana::Green)];
        let plans = super::plans_for(ManaPool::default(), &lands, &cost("{1}{W}{W}"), 0, None);
        assert!(plans.is_empty(), "{plans:?}");
    }

    #[test]
    fn two_treasures_for_two_colours_are_one_plan() {
        // Two Treasures for {W}{U}: one is cracked for each colour, and which is
        // which is not a choice worth a second plan.
        let lands = [treasure(0), treasure(1)];
        let plans = super::plans_for(ManaPool::default(), &lands, &cost("{W}{U}"), 0, None);
        assert_eq!(plans.len(), 1, "{plans:?}");
        assert!(pays(&plans[0], ManaPool::default(), &cost("{W}{U}")));
    }

    #[test]
    fn a_floating_pool_pays_first_and_a_full_one_needs_no_tap() {
        let lands = [basic(0, Mana::Green), basic(1, Mana::Green)];
        let plans = super::plans_for(pool([0, 0, 0, 0, 1, 0]), &lands, &cost("{1}{G}"), 0, None);
        assert_eq!(plans.len(), 1);
        assert_eq!(tapped(&plans[0]), [0]);
        let plans = super::plans_for(pool([0, 0, 0, 0, 2, 0]), &lands, &cost("{1}{G}"), 0, None);
        assert_eq!(plans, [ManaPlan::default()], "the pool pays it all");
    }

    #[test]
    fn a_mana_ability_says_what_it_adds_in_its_oracle_line() {
        assert_eq!(produced_by("{T}: Add {B}{B}."), [Mana::Black, Mana::Black]);
        assert_eq!(produced_by("{T}: Add {C}."), [Mana::Colorless]);
        assert_eq!(produced_by("{T}: Add one mana of any color."), [], "not a shape v0 reads");
        assert_eq!(produced_by("Flying"), []);
    }
}
