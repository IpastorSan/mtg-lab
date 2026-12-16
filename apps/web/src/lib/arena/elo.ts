/**
 * Ratings on the Elo scale from every pilot-against-pilot result on disk.
 *
 * **Why fitted, not streamed.** Classic Elo walks games in order and moves both
 * ratings by `K × (score − expected)` after each. The benchmark files hold
 * aggregates — 693-183-22 over 900 games — with no order inside them, and a
 * stream would have to invent one: whichever run it read last would dominate,
 * because a K-factor is a memory of roughly the last 400/K games. So there is
 * no K here. The ratings are the maximum-likelihood fit of the model Elo
 * itself assumes,
 *
 *     P(a beats b) = 1 / (1 + 10^((R_b − R_a) / 400)),
 *
 * to every game at once (the Bradley–Terry model on the Elo scale, the method
 * of Ordo and BayesElo). Each game counts the same whichever run it came from,
 * and the answer does not depend on the order the runs are read in.
 *
 * - A draw is half a win to each side; a failed game is not a game.
 * - Each pilot also plays one virtual drawn game against a fixed 1500 anchor.
 *   That prior keeps a pilot with only wins (or only losses) finite, and pulls a
 *   pilot with a handful of games gently toward the middle; against hundreds of
 *   games it moves a rating by well under a point.
 * - The fit is Hunter's MM iteration (2004) in name order, run to convergence;
 *   the result is then shifted so the pilots' mean is exactly 1500, the
 *   rating every Elo ladder starts a newcomer at, which is what `rankBand`'s
 *   crests are drawn around.
 *
 * Pure: unit-tested in `arena.test.ts`.
 */

/** One pilot pair's games, from `a`'s side. */
export interface Result {
  readonly a: string;
  readonly b: string;
  readonly wins: number;
  readonly losses: number;
  readonly draws: number;
}

/** The mean rating, and what the virtual anchor game is played against. */
export const MEAN_RATING = 1500;

const MAX_ITERATIONS = 10_000;
const TOLERANCE = 1e-12;

/** Every pilot named in `results`, rated; empty for no results. */
export function fitRatings(results: readonly Result[]): Map<string, number> {
  const names = [...new Set(results.flatMap((it) => [it.a, it.b]))].sort();
  const index = new Map(names.map((name, i) => [name, i]));
  const n = names.length;
  // games[i][j]: games i and j finished; score[i]: points i took, draws as halves.
  const games = names.map(() => new Array<number>(n).fill(0));
  const score = new Array<number>(n).fill(0);
  for (const result of results) {
    const i = index.get(result.a);
    const j = index.get(result.b);
    if (i === undefined || j === undefined || i === j) continue;
    const played = result.wins + result.losses + result.draws;
    const rowI = games[i];
    const rowJ = games[j];
    if (rowI === undefined || rowJ === undefined) continue;
    rowI[j] = (rowI[j] ?? 0) + played;
    rowJ[i] = (rowJ[i] ?? 0) + played;
    score[i] = (score[i] ?? 0) + result.wins + result.draws / 2;
    score[j] = (score[j] ?? 0) + result.losses + result.draws / 2;
  }

  // Strengths γ = 10^(R/400); the anchor is γ = 1 and takes one drawn game.
  const strength = new Array<number>(n).fill(1);
  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration += 1) {
    let change = 0;
    for (let i = 0; i < n; i += 1) {
      const own = strength[i] ?? 1;
      let denominator = 1 / (own + 1);
      const row = games[i] ?? [];
      for (let j = 0; j < n; j += 1) {
        const played = row[j] ?? 0;
        if (played > 0) denominator += played / (own + (strength[j] ?? 1));
      }
      const next = ((score[i] ?? 0) + 0.5) / denominator;
      change = Math.max(change, Math.abs(Math.log(next / own)));
      strength[i] = next;
    }
    if (change < TOLERANCE) break;
  }

  const raw = strength.map((it) => 400 * Math.log10(it));
  const shift = n === 0 ? 0 : MEAN_RATING - raw.reduce((sum, it) => sum + it, 0) / n;
  return new Map(names.map((name, i) => [name, (raw[i] ?? 0) + shift]));
}

/** The expected score of `a` against `b` under the same model. */
export function expectedScore(ratingA: number, ratingB: number): number {
  return 1 / (1 + 10 ** ((ratingB - ratingA) / 400));
}
