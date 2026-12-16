import { describe, expect, it } from 'vitest';

import { themeForKey } from '../theme';
import { MAX_PARTICLES, opacity, spawn, step, type Random } from './embers';
import { meterPercent, rankBand, sigilVar } from './game';
import { artStyleSheet, parseManifest } from './manifest';

/** A deterministic stand-in for Math.random. */
function seeded(seed = 1): Random {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return (state - 1) / 2147483646;
  };
}

describe('parseManifest', () => {
  it('reads an array, a files list or a map keyed by file name', () => {
    const entry = { file: 'sigil-w.webp', bytes: 4000 };
    expect(parseManifest([entry])).toEqual([entry]);
    expect(parseManifest({ files: [{ path: 'apps/web/public/art/codex/sigil-w.webp' }] })).toEqual([
      { file: 'sigil-w.webp' },
    ]);
    expect(parseManifest({ 'sigil-u.webp': { size: 10 } })).toEqual([
      { file: 'sigil-u.webp', bytes: 10 },
    ]);
    expect(parseManifest({ assets: { 'seal.webp': { alt: 'A wax seal' } } })).toEqual([
      { file: 'seal.webp', alt: 'A wax seal' },
    ]);
  });

  it('reads slices as a number, a list or named sides', () => {
    const slices = parseManifest([
      { file: 'frame-panel-plains.webp', slice: 40 },
      { file: 'frame-hero-plains.webp', slice: [10, 20] },
      { file: 'frame-panel-island.webp', sliceWidths: { top: 1, right: 2, bottom: 3, left: 4 } },
    ]).map((entry) => entry.slice);
    expect(slices).toEqual([
      [40, 40, 40, 40],
      [10, 20, 10, 20],
      [1, 2, 3, 4],
    ]);
  });

  it('drops anything that is not a plain file name, so nothing odd reaches CSS', () => {
    expect(
      parseManifest([
        { file: 'x.webp");} body{display:none' },
        { file: 'Upper.webp' },
        { file: 'notes.txt' },
        { bytes: 3 },
        'nonsense',
      ]),
    ).toEqual([]);
    expect(parseManifest(null)).toEqual([]);
    expect(parseManifest('[]')).toEqual([]);
  });
});

describe('artStyleSheet', () => {
  it('is empty with no art, so every component draws its fallback', () => {
    expect(artStyleSheet([])).toBe('');
  });

  it('names a variable per image and prefers an image-set when AVIF sits beside WebP', () => {
    const css = artStyleSheet(
      parseManifest([{ file: 'sigil-w.webp' }, { file: 'seal.avif' }, { file: 'seal.webp' }]),
    );
    expect(css).toContain('--art-sigil-w:url("/art/codex/sigil-w.webp");');
    expect(css).toContain(
      '--art-seal:image-set(url("/art/codex/seal.avif") type("image/avif"), url("/art/codex/seal.webp") type("image/webp"));',
    );
  });

  it('scopes a sliced frame to its land, and skips a frame with no slice', () => {
    const css = artStyleSheet(
      parseManifest([
        { file: 'frame-panel-swamp.webp', slice: [30, 30, 30, 30] },
        { file: 'frame-hero-forest.webp' },
      ]),
    );
    expect(css).toContain(
      ':root[data-theme=\'swamp\']{--frame-panel-src:url("/art/codex/frame-panel-swamp.webp");--frame-panel-slice:30 30 30 30;--frame-panel-border:var(--frame-panel-width);--frame-panel-ornament:none;}',
    );
    expect(css).not.toContain("data-theme='forest'");
  });
});

describe('meterPercent', () => {
  it('maps into 0–100 and clamps', () => {
    expect(meterPercent(0.5)).toBe(50);
    expect(meterPercent(3, 4)).toBe(75);
    expect(meterPercent(15, 20, 10)).toBe(50);
    expect(meterPercent(2)).toBe(100);
    expect(meterPercent(-1)).toBe(0);
    expect(meterPercent(Number.NaN)).toBe(0);
    expect(meterPercent(1, 0)).toBe(0);
  });
});

describe('rankBand', () => {
  it('draws the bands around Elo 1500', () => {
    expect(rankBand(1200)).toBe('bronze');
    expect(rankBand(1399)).toBe('bronze');
    expect(rankBand(1400)).toBe('silver');
    expect(rankBand(1500)).toBe('silver');
    expect(rankBand(1600)).toBe('gold');
    expect(rankBand(1800)).toBe('mythic');
  });
});

describe('sigilVar', () => {
  it('names the manifest variable of a colour', () => {
    expect(sigilVar('U')).toBe('--art-sigil-u');
  });
});

describe('themeForKey', () => {
  it('moves with the arrows, wraps, and jumps with Home and End', () => {
    expect(themeForKey('plains', 'ArrowRight')).toBe('island');
    expect(themeForKey('plains', 'ArrowLeft')).toBe('forest');
    expect(themeForKey('forest', 'ArrowDown')).toBe('plains');
    expect(themeForKey('swamp', 'ArrowUp')).toBe('island');
    expect(themeForKey('mountain', 'Home')).toBe('plains');
    expect(themeForKey('island', 'End')).toBe('forest');
    expect(themeForKey('island', 'Enter')).toBeNull();
  });
});

describe('embers', () => {
  it('never holds more than the cap, however long it runs', () => {
    const random = seeded();
    let field = step([], 0.016, 1280, 800, random);
    expect(field).toHaveLength(MAX_PARTICLES);
    for (let frame = 0; frame < 2000; frame += 1) {
      field = step(field, 0.016, 1280, 800, random);
      expect(field.length).toBeLessThanOrEqual(MAX_PARTICLES);
    }
    expect(step(field, 0.016, 1280, 800, random, 500)).toHaveLength(MAX_PARTICLES);
  });

  it('retires a particle at the end of its life and clamps a long frame', () => {
    const random = seeded(7);
    const particle = { ...spawn(100, 100, random), life: 1, age: 0.95 };
    const [next] = step([particle], 10, 100, 100, random, 1);
    // The 10 s gap was clamped to 0.1 s, so the old particle died and one was born.
    expect(next?.age).toBe(0);
    expect(opacity({ ...particle, age: 0 })).toBe(0);
    expect(opacity({ ...particle, age: 0.5 })).toBeCloseTo(1);
  });
});
