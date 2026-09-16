# Bridge fixtures

Cards that exist so the bridge can be exercised without the card pipeline, read
both by `src/server.rs`'s tests and by `packages/engine-client`'s integration
test — one fixture, so a protocol change cannot pass on one side of the wire and
fail on the other.

`forest.json` is a basic land with **no abilities**, and that is correct rather
than a shortcut: a basic land's mana ability is intrinsic (CR 305.6), granted by
the `Forest` subtype, not printed on the card. Its key is `fixture:forest`
instead of a Scryfall `oracle_id` so nothing mistakes it for a real compiled
card in `data/cards/compiled/`.

A deck of sixty of these is a whole game the current engine can play end to end:
shuffle, mulligan, play a land, pass, and lose to an empty library.
