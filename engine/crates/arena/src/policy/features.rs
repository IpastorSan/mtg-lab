//! A `PlayerView` and a question, as numbers a network can read.
//!
//! The network never sees a request whole. A request is split into one or more
//! **questions** — "which priority option?", "does this creature attack?",
//! "which of these blocks this attacker?", "which target?" — and each question
//! is encoded as two things:
//!
//! - a **state** vector of [`STATE_DIM`] numbers, the same for every question
//!   asked off one view: both players' scalars, the turn, and every public zone
//!   as a *bag* of card features (the features of its cards, summed);
//! - one **option** row of [`OPTION_DIM`] numbers per legal answer: what kind of
//!   answer it is, the card it would play or point at, the card it is about
//!   (the attacker a blocker would block, the spell a target is for), and a few
//!   combat facts worked out from the board.
//!
//! The network scores each row against the state, and the answer is the row
//! with the best score. Only legal answers have rows, so the pilot is legal by
//! construction — a mask that cannot be forgotten, because there is nothing to
//! mask. `docs/engine-design.md` § Policy pilot lays the vectors out offset by
//! offset; this module is that table as code, and the test at the bottom pins
//! the two dimensions so a change to one is a change to the format version.
//!
//! # What the view does not carry
//!
//! The view is printed characteristics only, so a creature's counters, anthems
//! and granted keywords are invisible here, as they are to the greedy pilot.
//! Mana value, colours, keywords and whether a card has abilities come from the
//! card index by name — a [`CardTable`] built once per run — because a
//! [`CardView`] carries none of them and this crate does not change the engine.
//!
//! # Rust idiom this module leans on: one writer, many layouts
//!
//! Every vector is built by pushing onto a `Vec<f32>` in a fixed order, so the
//! layout *is* the order of the `push` calls. The dimensions are `const`s
//! checked by a test rather than computed, because the trained weights on disk
//! were made for one layout and a silent change of length is the bug to catch.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use carddsl::ability::Ability;
use carddsl::card::{CardType, Color};
use carddsl::keyword::Keyword;
use engine::decision::{
    ActionKind, ActionOption, AttackerOption, BlockerOption, CARD, CHOOSE_MANUALLY, Choice,
    ChooseTargetsRequest, MULLIGAN, object_in_id, player_in_id,
};
use engine::state::{CardIndex, ObjectId, Step};
use engine::view::{CardView, HandView, PlayerView};

use crate::greedy::{Body, is_creature, life_of, mana_value, number, own_hand};

/// The version of the layout below. Weights carry it, and refuse to load into
/// a pilot that encodes differently.
pub const FEATURE_VERSION: u32 = 1;

/// Numbers per card: see [`card_features`].
pub const CARD_DIM: usize = 38;

/// Numbers in the state vector: see [`encode_state`].
pub const STATE_DIM: usize = 2 * PLAYER_DIM + TURN_DIM + ZONES * CARD_DIM + QUESTION_KINDS;

/// Numbers in one option row: see the `*_row` functions.
pub const OPTION_DIM: usize = OPTION_KINDS + 2 * CARD_DIM + RELATION_DIM;

/// Numbers per player in the state vector.
const PLAYER_DIM: usize = 11;
/// Numbers for the turn in the state vector.
const TURN_DIM: usize = 18;
/// How many zones are pooled into the state vector.
const ZONES: usize = 7;
/// How many kinds of option a row can be.
const OPTION_KINDS: usize = 13;
/// The combat and ownership facts at the end of an option row.
const RELATION_DIM: usize = 9;

/// The kinds of question a request is split into, in the order the state
/// vector's one-hot and the dataset's `kind` byte number them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum QuestionKind {
    /// Which priority option to take, `pass` among them.
    Priority,
    /// Keep or mulligan.
    Mulligan,
    /// Whether one creature attacks.
    Attack,
    /// What, if anything, blocks one attacker.
    Block,
    /// Which target to choose.
    Target,
}

/// How many [`QuestionKind`]s there are.
const QUESTION_KINDS: usize = 5;

impl QuestionKind {
    /// Every kind, in index order.
    pub const ALL: [Self; QUESTION_KINDS] =
        [Self::Priority, Self::Mulligan, Self::Attack, Self::Block, Self::Target];

    /// Its number, as the dataset writes it: the declaration order.
    #[must_use]
    pub const fn index(self) -> u8 {
        self as u8
    }

    /// Its name, as `dataset.json` spells it.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Priority => "priority",
            Self::Mulligan => "mulligan",
            Self::Attack => "attack",
            Self::Block => "block",
            Self::Target => "target",
        }
    }
}

/// What kind of answer an option row is; the first [`OPTION_KINDS`] numbers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OptionKind {
    Pass,
    Land,
    Cast,
    CastManually,
    Activate,
    Keep,
    Mulligan,
    Hold,
    Attack,
    NoBlock,
    Block,
    TargetPlayer,
    TargetCard,
}

impl OptionKind {
    /// Its slot in the one-hot.
    const fn slot(self) -> usize {
        self as usize
    }
}

// --- what the card index knows that the view does not --------------------------

/// The printed facts of one card a [`CardView`] does not carry.
#[derive(Debug, Clone, Default, PartialEq)]
struct CardFacts {
    mana_value: f32,
    colors: [bool; 5],
    keywords: [bool; KEYWORDS],
    activated: bool,
    triggered: bool,
}

/// How many keyword slots a card's features have.
const KEYWORDS: usize = 13;

/// A keyword's slot, or `None` for the ones the features leave out.
fn keyword_slot(keyword: &Keyword) -> Option<usize> {
    Some(match keyword {
        Keyword::Flying => 0,
        Keyword::Reach => 1,
        Keyword::Trample => 2,
        Keyword::Deathtouch => 3,
        Keyword::Lifelink => 4,
        Keyword::FirstStrike | Keyword::DoubleStrike => 5,
        Keyword::Vigilance => 6,
        Keyword::Haste => 7,
        Keyword::Menace => 8,
        Keyword::Hexproof | Keyword::HexproofFrom(_) | Keyword::Ward(_) => 9,
        Keyword::Indestructible => 10,
        Keyword::Defender => 11,
        Keyword::Flash => 12,
        // Cast-time and spell keywords say nothing about a creature on the
        // table, and a new slot would change the weights' shape (MTG-49 can
        // add them with the next FEATURE_VERSION).
        Keyword::Enchant(_)
        | Keyword::Equip(_)
        | Keyword::Kicker(_)
        | Keyword::Flashback(_)
        | Keyword::Prowess
        | Keyword::Affinity(_) => return None,
    })
}

/// Every card the run knows, by name, with the facts the view leaves out.
///
/// Built once from the [`CardIndex`] and shared by every pilot of a run, the
/// way the index is: names because a [`CardView`] carries a name and not the
/// key it was looked up by.
#[derive(Debug, Clone, Default)]
pub struct CardTable {
    by_name: HashMap<String, CardFacts>,
}

impl CardTable {
    /// Read the facts of every card in the index.
    ///
    /// Several definitions can share a name (the token catalogue has more than
    /// one Beast, Cat and Goblin), and the index is a `HashMap` whose order
    /// changes from one process to the next. Walking it in key order and
    /// keeping the first of a name makes the choice the same every run — when
    /// it followed the hash order, a sampled run with the same seed could come
    /// out differently.
    #[must_use]
    pub fn new(cards: &CardIndex) -> Self {
        let mut keyed: Vec<_> = cards.iter().collect();
        // Descending, because `collect` keeps the last of a name it is given.
        keyed.sort_unstable_by(|left, right| right.0.cmp(left.0));
        let by_name = keyed
            .into_iter()
            .map(|(_, card)| {
                let mut facts = CardFacts {
                    mana_value: count(card.printed.mana_value as usize),
                    ..CardFacts::default()
                };
                for color in &card.printed.colors {
                    facts.colors[color_slot(*color)] = true;
                }
                for ability in &card.abilities {
                    match ability {
                        Ability::Keyword(it) => {
                            if let Some(slot) = keyword_slot(&it.keyword) {
                                facts.keywords[slot] = true;
                            }
                        }
                        Ability::Activated(it) => facts.activated |= !it.is_mana_ability,
                        Ability::Triggered(_) => facts.triggered = true,
                        _ => {}
                    }
                }
                (card.name.clone(), facts)
            })
            .collect();
        Self { by_name }
    }

    /// The facts of a card, or none for a name the index has never heard of.
    fn facts(&self, name: &str) -> Option<&CardFacts> {
        self.by_name.get(name)
    }
}

/// A colour's slot: W U B R G.
const fn color_slot(color: Color) -> usize {
    match color {
        Color::White => 0,
        Color::Blue => 1,
        Color::Black => 2,
        Color::Red => 3,
        Color::Green => 4,
    }
}

// --- one card -----------------------------------------------------------------

/// Push the [`CARD_DIM`] features of one card.
///
/// | Offset | Feature |
/// | --- | --- |
/// | 0 | mana value |
/// | 1–5 | colours W U B R G |
/// | 6 | colourless (no colour, not a land) |
/// | 7–14 | creature, land, instant, sorcery, artifact, enchantment, planeswalker, battle |
/// | 15–17 | printed power, printed toughness, damage marked |
/// | 18–20 | tapped, summoning sick, token |
/// | 21–22 | attacking, blocking |
/// | 23–35 | flying, reach, trample, deathtouch, lifelink, first/double strike, vigilance, haste, menace, hexproof/ward, indestructible, defender, flash |
/// | 36–37 | has a non-mana activated ability, has a triggered ability |
fn card_features(out: &mut Vec<f32>, card: &CardView, board: &Board<'_>) {
    let facts = board.table.facts(&card.name);
    let fact = |pick: fn(&CardFacts) -> f32| facts.map_or(0.0, pick);
    out.push(fact(|it| it.mana_value));
    for slot in 0..5 {
        out.push(flag(facts.is_some_and(|it| it.colors[slot])));
    }
    let land = card.types.contains(&CardType::Land);
    out.push(flag(!land && facts.is_none_or(|it| !it.colors.contains(&true))));
    for kind in [
        CardType::Creature,
        CardType::Land,
        CardType::Instant,
        CardType::Sorcery,
        CardType::Artifact,
        CardType::Enchantment,
        CardType::Planeswalker,
        CardType::Battle,
    ] {
        out.push(flag(card.types.contains(&kind)));
    }
    out.push(signed(number(card.power.as_deref())));
    out.push(signed(number(card.toughness.as_deref())));
    out.push(count(card.damage as usize));
    out.push(flag(card.tapped));
    out.push(flag(card.summoning_sick));
    out.push(flag(card.token));
    out.push(flag(board.attacking.contains(&card.object.id)));
    out.push(flag(board.blocking.contains(&card.object.id)));
    for slot in 0..KEYWORDS {
        out.push(flag(facts.is_some_and(|it| it.keywords[slot])));
    }
    out.push(flag(facts.is_some_and(|it| it.activated)));
    out.push(flag(facts.is_some_and(|it| it.triggered)));
}

/// Push [`CARD_DIM`] zeros: the card slot of a row that is about no card.
fn no_card(out: &mut Vec<f32>) {
    out.resize(out.len() + CARD_DIM, 0.0);
}

/// Push a card's features, or zeros when there is no such card in the view.
fn card_or_nothing(out: &mut Vec<f32>, card: Option<&CardView>, board: &Board<'_>) {
    match card {
        Some(card) => card_features(out, card, board),
        None => no_card(out),
    }
}

// --- the board, indexed once per view -----------------------------------------

/// One view, indexed for the lookups every question makes.
///
/// Built once per decision and shared by every question asked off it, so a
/// declare-attackers request with six candidates indexes the board once.
pub struct Board<'a> {
    table: &'a CardTable,
    view: &'a PlayerView,
    /// Every card the view shows, in any zone, by object id.
    cards: BTreeMap<ObjectId, &'a CardView>,
    attacking: BTreeSet<ObjectId>,
    blocking: BTreeSet<ObjectId>,
    /// The state vector, which every question off this view shares.
    state: Vec<f32>,
}

impl<'a> Board<'a> {
    /// Index a view and encode its state for a question of `kind`.
    ///
    /// The kind is in the state vector so one network can tell a blocking
    /// question from a priority one; [`Board::state_for`] swaps it when one
    /// request asks two kinds of question.
    #[must_use]
    pub fn new(table: &'a CardTable, view: &'a PlayerView) -> Self {
        let mut cards = BTreeMap::new();
        let zones = own_hand(view)
            .iter()
            .chain(view.players.iter().flat_map(|player| &player.graveyard))
            .chain(&view.battlefield)
            .chain(&view.stack)
            .chain(&view.exile);
        for card in zones {
            cards.insert(card.object.id, card);
        }
        let (mut attacking, mut blocking) = (BTreeSet::new(), BTreeSet::new());
        for attack in view.combat.iter().flat_map(|it| &it.attackers) {
            attacking.insert(attack.attacker.id);
            blocking.extend(attack.blockers.iter().map(|it| it.id));
        }
        let mut board = Self { table, view, cards, attacking, blocking, state: Vec::new() };
        board.state = encode_state(&board);
        board
    }

    /// The state vector, with the question kind's one-hot set.
    #[must_use]
    pub fn state_for(&self, kind: QuestionKind) -> Vec<f32> {
        let mut state = self.state.clone();
        let start = STATE_DIM - QUESTION_KINDS;
        state[start + usize::from(kind.index())] = 1.0;
        state
    }

    /// A card in the view by id.
    fn card(&self, id: ObjectId) -> Option<&'a CardView> {
        self.cards.get(&id).copied()
    }

    /// A card in the view, by a `"card:<id>"` choice id.
    fn card_in(&self, id: &str) -> Option<&'a CardView> {
        object_in_id(id, CARD).and_then(|it| self.card(it))
    }

    /// Whether a card is the viewer's.
    fn mine(&self, card: &CardView) -> bool {
        card.controller == self.view.viewer
    }

    /// The opponent's untapped creatures: who could block.
    fn their_blockers(&self) -> impl Iterator<Item = &'a CardView> + '_ {
        self.view
            .battlefield
            .iter()
            .filter(|card| !self.mine(card) && !card.tapped && is_creature(card))
    }
}

// --- the state vector ---------------------------------------------------------

/// Encode everything one question shares: [`STATE_DIM`] numbers.
///
/// | Block | Size | What |
/// | --- | --- | --- |
/// | me | 11 | life, poison, library, hand, graveyard, mulligans, lands, untapped lands, creatures, their power, their toughness |
/// | them | 11 | the same for the opponent |
/// | turn | 18 | turn number, mine?, on the play?, the step one-hot (13), land drops left, stack size |
/// | zones | 7 × 38 | the summed card features of my hand, my battlefield, their battlefield, my graveyard, their graveyard, the stack, exile |
/// | question | 5 | which [`QuestionKind`] is being asked; zero until [`Board::state_for`] sets it |
fn encode_state(board: &Board<'_>) -> Vec<f32> {
    let view = board.view;
    let mut out = Vec::with_capacity(STATE_DIM);
    let me = view.viewer;
    let mut seats: Vec<_> = view.players.iter().collect();
    // Me first, whatever seat I sit in, so the network never learns a seat.
    seats.sort_by_key(|it| it.id != me);
    for seat in 0..2 {
        match seats.get(seat) {
            Some(player) => player_scalars(&mut out, board, player),
            None => out.resize(out.len() + PLAYER_DIM, 0.0),
        }
    }

    let turn = &view.turn;
    out.push(count(turn.number as usize));
    out.push(flag(turn.active == me));
    // Turn 1 is the starting player's, so an odd turn that is mine means I
    // went first. Two players only, which is all this arena plays.
    out.push(flag((turn.number % 2 == 1) == (turn.active == me)));
    let step = step_slot(turn.step);
    for slot in 0..13 {
        out.push(flag(slot == step));
    }
    out.push(count(turn.land_drops_remaining as usize));
    out.push(count(view.stack.len()));

    let theirs = |card: &&CardView| card.controller != me;
    let mine = |card: &&CardView| card.controller == me;
    let graveyard = |want_mine: bool| {
        view.players
            .iter()
            .filter(move |it| (it.id == me) == want_mine)
            .flat_map(|it| &it.graveyard)
    };
    pool(&mut out, board, own_hand(view).iter());
    pool(&mut out, board, view.battlefield.iter().filter(mine));
    pool(&mut out, board, view.battlefield.iter().filter(theirs));
    pool(&mut out, board, graveyard(true));
    pool(&mut out, board, graveyard(false));
    pool(&mut out, board, view.stack.iter());
    pool(&mut out, board, view.exile.iter());

    out.resize(out.len() + QUESTION_KINDS, 0.0);
    out
}

/// One player's [`PLAYER_DIM`] scalars.
fn player_scalars(out: &mut Vec<f32>, board: &Board<'_>, player: &engine::view::PlayerSummary) {
    let hand = match &player.hand {
        HandView::Cards { cards } => cards.len(),
        HandView::Hidden { count } => *count,
    };
    let theirs: Vec<&CardView> =
        board.view.battlefield.iter().filter(|card| card.controller == player.id).collect();
    let lands = theirs.iter().filter(|card| card.types.contains(&CardType::Land));
    let creatures: Vec<&&CardView> = theirs.iter().filter(|card| is_creature(card)).collect();
    out.push(signed(player.life));
    out.push(count(player.poison as usize));
    out.push(count(player.library));
    out.push(count(hand));
    out.push(count(player.graveyard.len()));
    out.push(count(player.mulligans as usize));
    out.push(count(lands.clone().count()));
    out.push(count(lands.filter(|card| !card.tapped).count()));
    out.push(count(creatures.len()));
    out.push(signed(creatures.iter().map(|card| number(card.power.as_deref())).sum()));
    out.push(signed(creatures.iter().map(|card| number(card.toughness.as_deref())).sum()));
}

/// Sum the card features of a zone into [`CARD_DIM`] numbers.
///
/// A sum and not a mean, so a zone of six creatures reads bigger than a zone of
/// one; the counts are in it too (the creature slot sums to how many).
fn pool<'a>(out: &mut Vec<f32>, board: &Board<'_>, cards: impl Iterator<Item = &'a CardView>) {
    let start = out.len();
    out.resize(start + CARD_DIM, 0.0);
    let mut one = Vec::with_capacity(CARD_DIM);
    for card in cards {
        one.clear();
        card_features(&mut one, card, board);
        for (sum, value) in out[start..].iter_mut().zip(&one) {
            *sum += value;
        }
    }
}

/// A step's slot in the one-hot.
const fn step_slot(step: Step) -> usize {
    match step {
        Step::Untap => 0,
        Step::Upkeep => 1,
        Step::Draw => 2,
        Step::PrecombatMain => 3,
        Step::BeginningOfCombat => 4,
        Step::DeclareAttackers => 5,
        Step::DeclareBlockers => 6,
        Step::FirstStrikeDamage => 7,
        Step::CombatDamage => 8,
        Step::EndOfCombat => 9,
        Step::PostcombatMain => 10,
        Step::EndStep => 11,
        Step::Cleanup => 12,
    }
}

// --- option rows --------------------------------------------------------------

/// Start a row: the one-hot of its kind.
fn row(kind: OptionKind) -> Vec<f32> {
    let mut out = Vec::with_capacity(OPTION_DIM);
    out.resize(OPTION_KINDS, 0.0);
    out[kind.slot()] = 1.0;
    out
}

/// The [`RELATION_DIM`] facts that end every row.
///
/// | Offset | Fact |
/// | --- | --- |
/// | 0, 1 | the subject card is mine, is theirs |
/// | 2 | the option's mana value (a priority option's cost) |
/// | 3 | taking it asks for targets next |
/// | 4 | attack: how many of their untapped creatures kill it and live |
/// | 5 | attack: how many untapped creatures they have to block with |
/// | 6, 7 | block: the blocker kills the attacker, the blocker survives it |
/// | 8 | block: the attackers' total power is at least my life |
#[derive(Debug, Clone, Copy, Default)]
#[expect(clippy::struct_excessive_bools, reason = "each is one input to the network")]
struct Relations {
    mine: bool,
    theirs: bool,
    cost: f32,
    needs_targets: bool,
    beaten_by: usize,
    blockers: usize,
    kills: bool,
    survives: bool,
    lethal: bool,
}

impl Relations {
    fn push(self, out: &mut Vec<f32>) {
        out.extend([
            flag(self.mine),
            flag(self.theirs),
            self.cost,
            flag(self.needs_targets),
            count(self.beaten_by),
            count(self.blockers),
            flag(self.kills),
            flag(self.survives),
            flag(self.lethal),
        ]);
    }

    /// Who controls the card a row is about.
    fn of(board: &Board<'_>, card: Option<&CardView>) -> Self {
        Self {
            mine: card.is_some_and(|it| board.mine(it)),
            theirs: card.is_some_and(|it| !board.mine(it)),
            ..Self::default()
        }
    }
}

/// One row per option of a priority request.
#[must_use]
pub fn priority_rows(board: &Board<'_>, options: &[&ActionOption]) -> Vec<Vec<f32>> {
    options
        .iter()
        .map(|option| {
            let kind = match option.kind {
                ActionKind::Pass => OptionKind::Pass,
                ActionKind::Land => OptionKind::Land,
                ActionKind::Cast if option.id.ends_with(CHOOSE_MANUALLY) => {
                    OptionKind::CastManually
                }
                ActionKind::Cast => OptionKind::Cast,
                ActionKind::Activate => OptionKind::Activate,
            };
            let card = option.object.and_then(|it| board.card(it));
            let mut out = row(kind);
            card_or_nothing(&mut out, card, board);
            no_card(&mut out);
            Relations {
                cost: count(mana_value(option.cost.as_deref()) as usize),
                needs_targets: option.needs_targets,
                ..Relations::of(board, card)
            }
            .push(&mut out);
            out
        })
        .collect()
}

/// One row per option of a mulligan request: `keep` or `mulligan`.
#[must_use]
pub fn mulligan_rows(options: &[Choice]) -> Vec<Vec<f32>> {
    options
        .iter()
        .map(|option| {
            let kind = if option.id == MULLIGAN { OptionKind::Mulligan } else { OptionKind::Keep };
            let mut out = row(kind);
            no_card(&mut out);
            no_card(&mut out);
            Relations::default().push(&mut out);
            out
        })
        .collect()
}

/// The two rows of "does this creature attack?": hold it back, or send it.
#[must_use]
pub fn attack_rows(board: &Board<'_>, attacker: &str) -> Vec<Vec<f32>> {
    let card = board.card_in(attacker);
    let body = card.map(Body::of).unwrap_or_default();
    let relations = Relations {
        beaten_by: board.their_blockers().filter(|it| Body::of(it).beats(body)).count(),
        blockers: board.their_blockers().count(),
        ..Relations::of(board, card)
    };
    [OptionKind::Hold, OptionKind::Attack]
        .into_iter()
        .map(|kind| {
            let mut out = row(kind);
            card_or_nothing(&mut out, card, board);
            no_card(&mut out);
            relations.push(&mut out);
            out
        })
        .collect()
}

/// The rows of "what blocks this attacker?": nothing, then each free blocker.
///
/// `lethal` is whether the whole attack would kill me unblocked — the one fact
/// about the *other* attackers a block question needs.
#[must_use]
pub fn block_rows(
    board: &Board<'_>,
    attacker: &str,
    blockers: &[&str],
    lethal: bool,
) -> Vec<Vec<f32>> {
    let attacking = board.card_in(attacker);
    let body = attacking.map(Body::of).unwrap_or_default();
    let mut rows = Vec::with_capacity(blockers.len() + 1);

    let mut none = row(OptionKind::NoBlock);
    no_card(&mut none);
    card_or_nothing(&mut none, attacking, board);
    Relations { lethal, ..Relations::default() }.push(&mut none);
    rows.push(none);

    for blocker in blockers {
        let card = board.card_in(blocker);
        let own = card.map(Body::of).unwrap_or_default();
        let mut out = row(OptionKind::Block);
        card_or_nothing(&mut out, card, board);
        card_or_nothing(&mut out, attacking, board);
        Relations {
            kills: own.power >= body.toughness,
            survives: body.power < own.toughness,
            lethal,
            ..Relations::of(board, card)
        }
        .push(&mut out);
        rows.push(out);
    }
    rows
}

/// One row per legal target: a player or a card, with the spell it is for.
#[must_use]
pub fn target_rows(board: &Board<'_>, request: &ChooseTargetsRequest) -> Vec<Vec<f32>> {
    let source = board.card(request.source.id);
    request
        .legal
        .iter()
        .map(|choice| {
            if let Some(player) = player_in_id(&choice.id) {
                let mut out = row(OptionKind::TargetPlayer);
                no_card(&mut out);
                card_or_nothing(&mut out, source, board);
                let mine = player == board.view.viewer;
                Relations { mine, theirs: !mine, ..Relations::default() }.push(&mut out);
                return out;
            }
            let card = board.card_in(&choice.id);
            let mut out = row(OptionKind::TargetCard);
            card_or_nothing(&mut out, card, board);
            card_or_nothing(&mut out, source, board);
            Relations::of(board, card).push(&mut out);
            out
        })
        .collect()
}

/// Whether a candidate is asked about at all: one that must attack does
/// (CR 508.1d), so there is nothing to decide and nothing to learn.
#[must_use]
pub const fn asks_attack(candidate: &AttackerOption) -> bool {
    !candidate.must_attack
}

/// The blockers still free for one attacker, or `None` when there are too few
/// to block it at all — fewer than menace's `min_blockers`, or none.
///
/// The one rule for which block questions exist, shared by the pilot that asks
/// them and the recorder that writes them down, so the two cannot disagree.
#[must_use]
pub fn free_blockers<'a>(option: &'a BlockerOption, taken: &[&str]) -> Option<Vec<&'a str>> {
    let free: Vec<&str> =
        option.blockers.iter().map(|it| it.id.as_str()).filter(|it| !taken.contains(it)).collect();
    (free.len() >= option.min_blockers.max(1) as usize).then_some(free)
}

/// Whether the attackers' printed power adds up to the viewer's life or more.
#[must_use]
pub fn facing_lethal(board: &Board<'_>, attackers: &[&str]) -> bool {
    let incoming: i32 =
        attackers.iter().filter_map(|it| board.card_in(it)).map(|it| Body::of(it).power).sum();
    incoming >= life_of(board.view)
}

// --- small readers ------------------------------------------------------------

/// A yes as 1.0, a no as 0.0.
fn flag(value: bool) -> f32 {
    if value { 1.0 } else { 0.0 }
}

/// A count as a float; every count in a game of Magic is far below 2^24.
#[expect(clippy::cast_precision_loss, reason = "game counts are far below 2^24")]
fn count(value: usize) -> f32 {
    value as f32
}

/// A signed number (life, power) as a float.
#[expect(clippy::cast_precision_loss, reason = "life and power are far below 2^24")]
fn signed(value: i32) -> f32 {
    value as f32
}

#[cfg(test)]
mod tests {
    use super::{
        Board, CardTable, OPTION_DIM, QuestionKind, STATE_DIM, attack_rows, mulligan_rows,
    };
    use crate::cards::fixtures;
    use engine::decision::Choice;

    #[test]
    fn the_layout_is_the_one_the_weights_were_made_for() {
        // Changing either number is changing the format: bump FEATURE_VERSION,
        // update docs/engine-design.md § Policy pilot, and retrain.
        assert_eq!(STATE_DIM, 22 + 18 + 7 * 38 + 5);
        assert_eq!(OPTION_DIM, 13 + 2 * 38 + 9);
    }

    #[test]
    fn a_name_two_cards_share_reads_the_first_by_key_whatever_the_hash_order() {
        let cards = fixtures().expect("the fixtures load");
        let mut defs: Vec<_> = cards.values().cloned().collect();
        defs.sort_by_key(|it| it.printed.mana_value);
        let (cheap, mut dear) = (defs[0].clone(), defs[defs.len() - 1].clone());
        assert_ne!(cheap.printed.mana_value, dear.printed.mana_value);
        dear.name.clone_from(&cheap.name);
        let alone = engine::state::CardIndex::from([("token:a".to_owned(), cheap.clone())]);
        let expected = CardTable::new(&alone).facts(&cheap.name).cloned();
        assert!(expected.is_some());
        // Insert in both orders: the table must not depend on which came first.
        for order in [["a", "b"], ["b", "a"]] {
            let mut index = engine::state::CardIndex::default();
            for key in order {
                let def = if key == "a" { cheap.clone() } else { dear.clone() };
                index.insert(format!("token:{key}"), def);
            }
            assert_eq!(CardTable::new(&index).facts(&cheap.name).cloned(), expected);
        }
    }

    #[test]
    fn every_vector_has_the_length_it_says() {
        let cards = fixtures().expect("the fixtures load");
        let table = CardTable::new(&cards);
        let view = crate::policy::tests::opening_view(&cards);
        let board = Board::new(&table, &view);
        let state = board.state_for(QuestionKind::Attack);
        assert_eq!(state.len(), STATE_DIM);
        assert!((state[STATE_DIM - 3] - 1.0).abs() < f32::EPSILON, "the attack one-hot is set");
        for row in attack_rows(&board, "card:1") {
            assert_eq!(row.len(), OPTION_DIM);
        }
        let keep = Choice { id: "keep".to_owned(), text: "Keep".to_owned() };
        for row in mulligan_rows(&[keep]) {
            assert_eq!(row.len(), OPTION_DIM);
        }
    }
}
