/**
 * Turn the chosen fal candidates into the shipped assets under design/art/.
 *
 * Run it the same way as generate.mjs (needs `sharp` from the scratch install):
 *   node design/scripts/process.mjs
 *
 * The parchment is the interesting one. No text-to-image model here produces a seamless
 * tile, so the texture is made seamless mechanically: centre-crop away the generated
 * sheet's edges and vignette, desaturate to a pure luminance map, then 4-way mirror it.
 * Mirroring is normally a giveaway, but at this amplitude (a paper tooth used at low
 * opacity under `multiply`) the symmetry is invisible and the seam is exact by
 * construction. Desaturating is what lets one texture serve all five themes: the hue
 * comes from the theme's `--background` underneath it.
 */
import sharp from 'sharp';
import { mkdir } from 'node:fs/promises';

const IN = new URL('../candidates/', import.meta.url).pathname;
const OUT = new URL('../art/', import.meta.url).pathname;
await mkdir(OUT, { recursive: true });

/** Seamless 1024 grain tile from one 512 quadrant, mirrored four ways. */
async function parchment() {
  const q = 512;
  const base = await sharp(`${IN}parchment-v2.png`)
    .extract({ left: 200, top: 200, width: 624, height: 624 }) // inside the vignette
    .resize(q, q)
    .greyscale()
    .raw()
    .toBuffer();
  // High-pass: subtract a heavy blur so only the paper tooth and the foxing specks
  // survive. The generated sheet has a soft corner-to-corner gradient, and mirroring a
  // gradient turns into visible diamond banding — this removes it before the mirror.
  const blur = await sharp(base, { raw: { width: q, height: q, channels: 1 } })
    .blur(6)
    .raw()
    .toBuffer();
  const flat = Buffer.alloc(base.length);
  for (let i = 0; i < base.length; i += 1) {
    flat[i] = Math.max(0, Math.min(255, 128 + (base[i] - blur[i]) * 3));
  }
  const quad = await sharp(flat, { raw: { width: q, height: q, channels: 1 } })
    .png()
    .toBuffer();
  const flop = await sharp(quad).flop().toBuffer();
  const flip = await sharp(quad).flip().toBuffer();
  const both = await sharp(quad).flip().flop().toBuffer();
  await sharp({ create: { width: q * 2, height: q * 2, channels: 3, background: '#808080' } })
    .composite([
      { input: quad, left: 0, top: 0 },
      { input: flop, left: q, top: 0 },
      { input: flip, left: 0, top: q },
      { input: both, left: q, top: q },
    ])
    // Grain is high-frequency noise, which is exactly what WebP spends bits on. The tile
    // is only ever drawn at ~5% opacity under `multiply`, so quality can go low.
    .webp({ quality: 55 })
    .toFile(`${OUT}parchment.webp`);
}

const WASHES = {
  plains: 'wash-plains-v1.png',
  island: 'wash-island-v2.png',
  swamp: 'wash-swamp-v1.png',
  mountain: 'wash-mountain-v2.png',
  forest: 'wash-forest-v2.png',
};

async function main() {
  await parchment();

  for (const [name, file] of Object.entries(WASHES)) {
    await sharp(`${IN}${file}`)
      .resize(1600, null, { withoutEnlargement: true })
      .webp({ quality: 80 })
      .toFile(`${OUT}wash-${name}.webp`);
  }

  await sharp(`${IN}hero-v3.png`)
    .resize(1920, null, { withoutEnlargement: true })
    .webp({ quality: 80 })
    .toFile(`${OUT}hero-catalogue.webp`);

  await sharp(`${IN}empty-deck-v3.png`)
    .resize(800, 800, { fit: 'inside' })
    .webp({ quality: 82 })
    .toFile(`${OUT}empty-deck.webp`);

  // The mark is drawn small and centred; crop to the nib and its wash before scaling.
  const mark = sharp(`${IN}mark-v3.png`).extract({
    left: 190,
    top: 150,
    width: 660,
    height: 724,
  });
  await mark
    .clone()
    .resize(512, 512, { fit: 'contain', background: '#f2ece0' })
    .webp({ quality: 88 })
    .toFile(`${OUT}mark-512.webp`);
  // The favicon stays PNG: browsers want a raster icon, and at 64px it is 7 KB anyway.
  await mark
    .clone()
    .resize(64, 64, { fit: 'contain', background: '#f2ece0' })
    .png({ palette: true })
    .toFile(`${OUT}mark-64.png`);
}

await main();
console.log('wrote design/art/');
