//! Static abilities read by one rule each: CR 502.3 ("doesn't untap during
//! your untap step") and CR 101.2 ("this spell can't be countered").

use carddsl::card::CardType;
use carddsl::effect::{CounterSpell, Effect, PlayerAmount};
use carddsl::selector::{
    Affected, AffectedObject, ObjectSelector, ObjectTarget, Ref, TargetSpec, Zone,
};
use carddsl::static_effect::{Restriction, StaticEffect};
use engine::state::Zone as EngineZone;

use crate::support::{Table, YOU, amount, statically, target, test_creature, test_instant};

/// The ability's own object, which is what both statics are about.
fn this() -> Affected {
    Affected::Object(AffectedObject { object: Ref::This })
}

#[test]
fn a_permanent_that_doesnt_untap_stays_tapped() {
    let mut table = Table::new();
    let cerberus = test_creature(
        "test:cerberus",
        4,
        4,
        vec![statically(StaticEffect::DoesntUntap(Restriction { affects: this() }))],
    );
    let cerberus = table.define(cerberus);
    let sleeper = table.board(YOU, &cerberus);
    let bears = table.board(YOU, "fixture:grizzly-bears");
    table.with_state(|state| {
        state.object_mut(sleeper).tapped = true;
        state.object_mut(bears).tapped = true;
    });

    table.next_turn().next_turn();
    assert!(table.state.object(sleeper).tapped, "CR 502.3");
    assert!(!table.state.object(bears).tapped, "everything else untaps");
}

#[test]
fn a_spell_that_cant_be_countered_resolves_anyway() {
    let mut table = Table::new();
    let mut gift = test_instant(
        "test:gift",
        Vec::new(),
        vec![Effect::GainLife(PlayerAmount { player: Ref::Controller, amount: amount(3) })],
    );
    gift.abilities.push(statically(StaticEffect::CantBeCountered(Restriction { affects: this() })));
    let gift = table.define(gift);
    let gift = table.hand(YOU, &gift);
    let negate = test_instant(
        "test:negate",
        vec![TargetSpec::Object(ObjectTarget {
            up_to: None,
            selector: ObjectSelector {
                zone: Some(Zone::Stack),
                types: vec![CardType::Instant],
                ..ObjectSelector::default()
            },
        })],
        vec![Effect::Counter(CounterSpell { target: target(0), unless_pays: Vec::new() })],
    );
    let negate = table.define(negate);
    let negate = table.hand(YOU, &negate);

    table.cast(gift).cast(negate).target(gift).resolve();
    assert_eq!(table.state.player(YOU).life, 23);
    assert_eq!(table.zone(gift), Some(EngineZone::Graveyard), "resolved, then to the graveyard");
}
