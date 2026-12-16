/**
 * The particle field behind the page: embers over Mountain, dust motes in the
 * Plains light, spray, witchlight, fireflies — one simulation, tinted by the
 * theme's `--ember` colour.
 *
 * Research § 2 and the plan put limits on it, and they live here so they are
 * testable rather than promised: one canvas, at most `MAX_PARTICLES`, each one
 * rising slowly, drifting, fading in and out over a bounded life. The canvas
 * itself (`components/codex/embers.tsx`) stops when the tab is hidden and never
 * starts under `prefers-reduced-motion`.
 */

/** The media query every moving thing obeys: when it matches, nothing moves. */
export const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

export const MAX_PARTICLES = 28;

export type Particle = {
  x: number;
  y: number;
  /** Velocity in px per second. */
  vx: number;
  vy: number;
  /** Seconds lived, and the seconds it will live. */
  age: number;
  life: number;
  radius: number;
};

/** A source of numbers in [0, 1); `Math.random` in the page, a seeded one in tests. */
export type Random = () => number;

export function spawn(width: number, height: number, random: Random): Particle {
  return {
    x: random() * width,
    // Born in the lower half, so the field reads as rising from the land.
    y: height * (0.55 + random() * 0.45),
    vx: (random() - 0.5) * 14,
    vy: -(8 + random() * 22),
    age: 0,
    life: 5 + random() * 7,
    radius: 0.8 + random() * 1.8,
  };
}

/** 0 → 1 → 0 over a particle's life, so none pops in or out. */
export function opacity(particle: Particle): number {
  const t = particle.age / particle.life;
  if (t <= 0 || t >= 1) return 0;
  return Math.sin(Math.PI * t);
}

/**
 * Advance the field by `dt` seconds: move, age, drop the dead and the ones that
 * left the top, and top it back up to the cap. `dt` is clamped so a tab coming
 * back from the background does not fling every particle off screen at once.
 */
export function step(
  particles: readonly Particle[],
  dt: number,
  width: number,
  height: number,
  random: Random,
  cap = MAX_PARTICLES,
): Particle[] {
  const seconds = Math.min(Math.max(dt, 0), 0.1);
  const next: Particle[] = [];
  for (const particle of particles) {
    const moved = {
      ...particle,
      x: particle.x + particle.vx * seconds,
      y: particle.y + particle.vy * seconds,
      age: particle.age + seconds,
    };
    if (moved.age < moved.life && moved.y > -10) next.push(moved);
  }
  const limit = Math.min(cap, MAX_PARTICLES);
  while (next.length < limit) next.push(spawn(width, height, random));
  return next.slice(0, limit);
}

/** The milestone's burst: at most this many motes, once. */
export const BURST_PARTICLES = 48;

/**
 * The milestone's ember burst: `count` motes (capped at {@link BURST_PARTICLES})
 * flung out from (`x`, `y`) in every direction, faster and shorter-lived than
 * the field's, and drawn with the same sprite.
 */
export function burst(x: number, y: number, random: Random, count = BURST_PARTICLES): Particle[] {
  const total = Math.min(Math.max(count, 0), BURST_PARTICLES);
  return Array.from({ length: total }, (_, index) => {
    const angle = (index / total) * Math.PI * 2 + random() * 0.3;
    const speed = 90 + random() * 220;
    return {
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 40,
      age: 0,
      life: 0.8 + random() * 0.9,
      radius: 1 + random() * 2,
    };
  });
}

/**
 * Advance a burst by `dt` seconds: it slows, sinks a little, ages, and the dead
 * go. Nothing respawns, so a burst always ends.
 */
export function stepBurst(particles: readonly Particle[], dt: number): Particle[] {
  const seconds = Math.min(Math.max(dt, 0), 0.1);
  const drag = Math.pow(0.12, seconds);
  return particles
    .map((particle) => ({
      ...particle,
      x: particle.x + particle.vx * seconds,
      y: particle.y + particle.vy * seconds,
      vx: particle.vx * drag,
      vy: particle.vy * drag + 60 * seconds,
      age: particle.age + seconds,
    }))
    .filter((particle) => particle.age < particle.life);
}
