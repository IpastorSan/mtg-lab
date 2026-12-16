# Self-play from greedy-v1 — 2026-12-16

The first self-play run of the policy pilot (MTG-49): 46 generations of PPO starting from the
imitation policy `data/policies/greedy-v1.json`, which ties greedy by construction. Generation 46
is `data/policies/selfplay-v1.json`.

```bash
mise exec -- cargo build --release --bin mtg-engine
uv run --project training selfplay --init data/policies/greedy-v1.json \
  --bench data/benchmarks/2026-12-16-selfplay --generations 46
```

The defaults of `selfplay` are this run's recipe: per generation 4,000 games against itself,
3,000 against greedy and 3,000 against a league opponent (greedy-v1 or any earlier generation),
sampled at temperature 1 after dividing the init's scores by 5; PPO with clip 0.2, four epochs of
4,096-record batches, Adam at 3e-4, 0.02 × KL to the generation that played, a 0.003 entropy
bonus; the return is the outcome plus 0.1 × the life margin over 20, advantages GAE(0.95). It ran
in two sittings — generations 1–18, then `--resume` from 19 — on the machine's 16 cores and an
RTX 2070 SUPER: 460,000 training games, 73 minutes of wall clock including every evaluation, about
80 s a generation (≈ 40 s of it recording at ~250 games/s).

## Result

Generation 46, temperature zero, on the seed `heldout-final` (no game on it was trained on or used
to pick the generation), 40 games per ordered pair of the ten Standard starters, draws counted as
games not won:

| Opponent  | W-L-D          | Win rate | `greedy-v1` against the same |
| --------- | -------------- | -------- | ---------------------------- |
| greedy    | 2660-1152-188  | 66.5%    | 49.5% (1978-1901-121)        |
| greedy-v1 | 2631-1194-175  | 65.8%    | —                            |
| random    | 1757-155-88    | 87.8%    | 70.5% (MTG-48, 50 per pair)  |

Against greedy it is ahead with every starter as its own deck, from 51.5% (Wondrous Wizardry) to
78.8% (Arcane Aerialists); greedy-v1 ranged 29.2%–67.2% on the same seeds. `final.json` has the
numbers the run printed when it promoted the generation (66.3% and 65.6%: the run's binary still
chose a token's facts by hash order, which `c3b850c` fixed; the table above is the fixed binary).

One thing it learned that greedy cannot: greedy never activates an ability, and generation 46
taps Krenko, Mob Boss (Might of the Legion) every turn. Some of those games end with over a
thousand Goblin tokens on the table, which makes them slow — one game takes ~100 s on a thread —
so `evaluate` against greedy now takes minutes rather than seconds.

## Learning curve

`curve.jsonl` is one line per generation as the run wrote it: held-out results (seed
`heldout-eval`, 20 games per ordered pair, 2,000 games per opponent), the win rates of the sampled
games it trained on, and the update's statistics. Win rates below are against greedy and against
greedy-v1 at temperature zero; "sampled" is the training games against greedy, at temperature 1.

What did not move it: temperature 1 with lr 1e-4, KL 0.1 and two epochs (run A), and temperature
1.5 with lr 3e-4, KL 0.02, four epochs and entropy 0.01 (run B) both stayed within a point of
49% for four and three generations. Imitation leaves the scores so far apart that sampling
barely leaves the argmax — attacks and mulligans have almost no entropy even at temperature 3 —
so there was nothing to learn from. Dividing the init's last layer by 5 (`--soften 5`) keeps
every argmax and doubles the entropy (0.18 → 0.37 nats per question); from there it gained about
a point a generation, then flattened near 64–65% after generation 40.

| Gen | Training games | Wall (min) | vs greedy | vs greedy-v1 | Sampled vs greedy | KL | Entropy |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 0 | 0 | 0 | 48.9% | 47.3% |  |  |  |
| 1 | 10,000 | 2 | 49.6% | 48.0% | 46.9% | 0.00112 | 0.36938 |
| 2 | 20,000 | 3 | 50.5% | 48.6% | 48.8% | 0.00123 | 0.36986 |
| 3 | 30,000 | 5 | 51.1% | 49.3% | 48.6% | 0.00124 | 0.37834 |
| 4 | 40,000 | 6 | 51.9% | 50.2% | 49.1% | 0.00126 | 0.3713 |
| 5 | 50,000 | 8 | 53.2% | 51.2% | 48.8% | 0.00139 | 0.36643 |
| 6 | 60,000 | 9 | 54.0% | 51.6% | 49.9% | 0.00147 | 0.36909 |
| 7 | 70,000 | 10 | 54.4% | 52.0% | 51.0% | 0.00136 | 0.36158 |
| 8 | 80,000 | 12 | 55.2% | 53.0% | 50.3% | 0.00153 | 0.36094 |
| 9 | 90,000 | 13 | 55.2% | 53.6% | 50.9% | 0.00162 | 0.3553 |
| 10 | 100,000 | 15 | 55.3% | 53.7% | 50.6% | 0.00167 | 0.34687 |
| 11 | 110,000 | 17 | 56.1% | 54.6% | 51.6% | 0.00161 | 0.35205 |
| 12 | 120,000 | 18 | 56.9% | 55.2% | 52.2% | 0.00155 | 0.3522 |
| 13 | 130,000 | 19 | 57.0% | 55.8% | 54.0% | 0.00172 | 0.35098 |
| 14 | 140,000 | 20 | 57.1% | 55.7% | 51.5% | 0.00193 | 0.35191 |
| 15 | 150,000 | 21 | 57.6% | 55.7% | 52.0% | 0.00195 | 0.35587 |
| 16 | 160,000 | 22 | 57.7% | 56.4% | 54.1% | 0.00196 | 0.35372 |
| 17 | 170,000 | 24 | 59.0% | 57.5% | 53.6% | 0.00211 | 0.35775 |
| 18 | 180,000 | 25 | 59.2% | 57.5% | 55.1% | 0.00224 | 0.35467 |
| 19 | 190,000 | 26 | 59.2% | 58.2% | 53.3% | 0.00191 | 0.35353 |
| 20 | 200,000 | 28 | 59.2% | 58.6% | 53.1% | 0.00228 | 0.35387 |
| 21 | 210,000 | 29 | 60.1% | 58.9% | 54.6% | 0.00227 | 0.35699 |
| 22 | 220,000 | 30 | 60.2% | 59.4% | 55.1% | 0.00232 | 0.35679 |
| 23 | 230,000 | 32 | 60.5% | 59.3% | 55.5% | 0.00233 | 0.34805 |
| 24 | 240,000 | 33 | 61.1% | 59.9% | 55.1% | 0.00232 | 0.33964 |
| 25 | 250,000 | 34 | 61.8% | 60.2% | 54.9% | 0.00246 | 0.341 |
| 26 | 260,000 | 35 | 61.6% | 59.8% | 54.8% | 0.00252 | 0.34531 |
| 27 | 270,000 | 37 | 61.2% | 59.8% | 54.4% | 0.00264 | 0.34732 |
| 28 | 280,000 | 38 | 62.4% | 60.9% | 56.6% | 0.00279 | 0.34853 |
| 29 | 290,000 | 39 | 61.7% | 60.6% | 55.5% | 0.00282 | 0.34726 |
| 30 | 300,000 | 40 | 62.2% | 61.6% | 56.2% | 0.00289 | 0.34495 |
| 31 | 310,000 | 42 | 62.5% | 60.9% | 55.6% | 0.00274 | 0.34763 |
| 32 | 320,000 | 43 | 63.1% | 61.3% | 56.7% | 0.00287 | 0.34971 |
| 33 | 330,000 | 45 | 63.3% | 61.9% | 56.5% | 0.00313 | 0.34752 |
| 34 | 340,000 | 46 | 63.6% | 62.3% | 57.7% | 0.00312 | 0.34964 |
| 35 | 350,000 | 48 | 63.6% | 62.5% | 54.7% | 0.00298 | 0.35496 |
| 36 | 360,000 | 49 | 63.6% | 61.9% | 55.9% | 0.00315 | 0.35573 |
| 37 | 370,000 | 50 | 63.6% | 62.6% | 55.8% | 0.00316 | 0.36091 |
| 38 | 380,000 | 51 | 64.4% | 62.7% | 56.7% | 0.00337 | 0.36124 |
| 39 | 390,000 | 53 | 64.3% | 62.7% | 56.7% | 0.00324 | 0.35985 |
| 40 | 400,000 | 54 | 63.9% | 62.7% | 56.4% | 0.00353 | 0.3658 |
| 41 | 410,000 | 55 | 64.0% | 62.6% | 56.2% | 0.00369 | 0.36856 |
| 42 | 420,000 | 56 | 64.5% | 63.2% | 57.0% | 0.00335 | 0.36341 |
| 43 | 430,000 | 57 | 64.4% | 63.3% | 57.3% | 0.00361 | 0.35943 |
| 44 | 440,000 | 59 | 64.5% | 63.1% | 56.9% | 0.00354 | 0.35755 |
| 45 | 450,000 | 60 | 64.5% | 62.9% | 56.5% | 0.00354 | 0.35518 |
| 46 | 460,000 | 62 | 65.1% | 63.5% | 57.6% | 0.00369 | 0.35365 |
