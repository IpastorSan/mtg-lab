/**
 * Where a game's seed comes from.
 *
 * A match is one seed and a number: `runMatch` is handed `--seed bench` and
 * twenty games, and game `i` of it is played on {@link gameSeed}`('bench', i)`.
 * That is the whole reason a benchmark is reproducible — the same seed and the
 * same game count replay every game, and a game that broke can be handed to
 * somebody as one string.
 *
 * # The same two functions the Rust arena uses, with one difference
 *
 * `engine::rng::hash_seed` folds a seed string into 64 bits, and
 * `arena::game_seed` spreads a match seed and an index with the splitmix64
 * finaliser, so that adjacent indices do not produce adjacent shuffles. Both are
 * here in the same shape, because `docs/plan.md` wants the two arenas to be
 * readable side by side.
 *
 * They do **not** produce the same string, and it is worth saying why rather
 * than discovering it later: the engine's `hash_seed` multiplies by
 * `0x1000_0000_01b3`, which is one zero more than FNV-1a's `0x100_0000_01b3`
 * (the offset basis and the xor-first loop are textbook). This module uses the
 * standard prime, so `hashSeed` here is reproducible by any FNV-1a
 * implementation. Nothing breaks: a seed is opaque, the engine hashes whatever
 * string it is handed, and each side derives its own games consistently. A Rust
 * run and a TypeScript run of the same match are two different sets of shuffles
 * either way — they are only *readable* side by side, not interchangeable.
 *
 * `BigInt` because 64-bit multiply wraps, and JavaScript's numbers stop being
 * exact at 53 bits — a 32-bit hash would be a different derivation.
 */

/** Everything above 64 bits is dropped, which is what `wrapping_*` does in Rust. */
const MASK = 0xffff_ffff_ffff_ffffn;

/** FNV-1a's offset basis, 64-bit. */
const FNV_OFFSET_BASIS = 0xcbf2_9ce4_8422_2325n;

/** FNV-1a's prime, 64-bit. */
const FNV_PRIME = 0x100_0000_01b3n;

/** The golden ratio in 64 bits: splitmix64's increment. */
const GOLDEN = 0x9e37_79b9_7f4a_7c15n;

/** Fold a seed string into the 64 bits the engine wants. `engine::rng::hash_seed`. */
export function hashSeed(seed: string): bigint {
  let hash = FNV_OFFSET_BASIS;
  for (const byte of new TextEncoder().encode(seed)) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & MASK;
  }
  return hash;
}

/** Splitmix64's finaliser. `arena::game_seed` is this with a multiply in front. */
export function mix(value: bigint): bigint {
  let z = (value ^ (value >> 30n)) & MASK;
  z = (z * 0xbf58_476d_1ce4_e5b9n) & MASK;
  z = (z ^ (z >> 27n)) & MASK;
  z = (z * 0x94d0_49bb_1331_11ebn) & MASK;
  return (z ^ (z >> 31n)) & MASK;
}

/** The seed of game `index` in a match seeded with `matchSeed`. */
export function gameSeed(matchSeed: string, index: number): string {
  const mixed = mix((hashSeed(matchSeed) + BigInt(index) * GOLDEN) & MASK);
  return mixed.toString(16).padStart(16, '0');
}
