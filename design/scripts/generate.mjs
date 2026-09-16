/**
 * Generate the MTG-38 art set on fal.ai. One-off; kept for provenance and reruns.
 *
 * Run it from a scratch directory that has `@fal-ai/client` installed — this repo does
 * not depend on fal, and a design one-off is not worth a workspace package or a lockfile
 * entry:
 *
 *   mkdir -p /tmp/falgen && cd /tmp/falgen && npm i @fal-ai/client sharp
 *   NODE_PATH=/tmp/falgen/node_modules node design/scripts/generate.mjs [label ...]
 *
 * With no arguments it runs every piece. Spend is capped at $8 by design/scripts/fal-lib.mjs
 * and every call lands in design/ledger.jsonl.
 *
 * Prompt rules (see docs/design/brief.md § Legal): no Wizards of the Coast trademarks,
 * no mana symbols, no card frames, no named characters or planes, no living artists'
 * names. Prompts describe materials and technique only.
 */
import { call, download, spentUsd, MAX_SPEND_USD } from './fal-lib.mjs';

const MODEL = 'fal-ai/flux-pro/v1.1';
/** fal bills flux-pro v1.1 per megapixel; every size below is ~1 MP. Rounded up. */
const USD_PER_IMAGE = 0.05;

/** Shared tail: the material, not a style-by-artist reference. */
const MEDIUM =
  'traditional watercolour and ink on cold-pressed cotton rag paper, loose wet-in-wet washes, ' +
  'granulating pigment settling into the paper tooth, visible graphite underdrawing, dry-brush ' +
  'edges, reserved white paper for highlights, muted earth palette with one saturated jewel note, ' +
  'the look of a 1990s fantasy rulebook plate';
const NEGATIVE =
  'no text, no letters, no numerals, no watermark, no signature, no logo, no emblem, no heraldry, ' +
  'no game symbols, no card border, no frame, no people, no faces, no creatures, no buildings, ' +
  'not digital painting, not airbrushed, not 3d render, not photographic';

/** label -> { prompt, size, variants } */
const PIECES = {
  parchment: {
    variants: 3,
    size: 'square_hd',
    prompt:
      'A blank sheet of aged cold-pressed cotton rag paper shot flat from directly above under ' +
      'even diffuse light. Cool bone-grey stock with a faint olive cast, fine cold-press tooth, ' +
      'scattered foxing specks, one barely-there dilute raw umber wash drifting across it, a few ' +
      'soft fibre flecks. Absolutely flat and even edge to edge: no vignette, no shadow, no ' +
      'border, no deckle, no curl, no objects on the paper. A continuous all-over surface texture ' +
      'that could repeat. ' +
      NEGATIVE,
  },

  'wash-plains': {
    variants: 2,
    size: 'landscape_16_9',
    prompt:
      'An abstract watercolour landscape with no subject in it: a wide open plateau of wheat-gold ' +
      'grass running to a flat horizon under a chalk-white midday sky, one pale limestone ridge ' +
      'far off, heat haze. Yellow ochre, raw sienna, warm grey, a single glint of burnished gold. ' +
      'Huge amounts of reserved white paper in the sky. ' +
      MEDIUM +
      '. ' +
      NEGATIVE,
  },
  'wash-island': {
    variants: 2,
    size: 'landscape_16_9',
    prompt:
      'An abstract watercolour seascape with no subject in it: a cold overcast sea meeting low ' +
      'grey sea-cliffs, spray and drifting mist, a hard flat horizon, rain squall on the left. ' +
      "Payne's grey, ultramarine, pale viridian, cool bone, a single glint of lapis blue. Wet-in-" +
      'wet sky bleeding into the water. ' +
      MEDIUM +
      '. ' +
      NEGATIVE,
  },
  'wash-swamp': {
    variants: 2,
    size: 'landscape_16_9',
    prompt:
      'An abstract watercolour wetland at night with no subject in it: black still water holding a ' +
      'dull reflection, drowned bare trees reduced to ink strokes, ochre murk and floating scum, ' +
      'low mist. Raw umber, sepia, bitumen black, dead olive, one cold bone-white highlight on the ' +
      'water. Very dark overall, ink-heavy. ' +
      MEDIUM +
      '. ' +
      NEGATIVE,
  },
  'wash-mountain': {
    variants: 2,
    size: 'landscape_16_9',
    prompt:
      'An abstract watercolour mountainside at dusk with no subject in it: bare red rock and loose ' +
      'scree falling away, ash haze in the air, a distant ember glow low in the valley, hard ' +
      'shadowed ridges. Burnt sienna, Indian red, warm ash grey, a single glint of cinnabar ' +
      'orange. Dry-brush scrape on the rock faces. ' +
      MEDIUM +
      '. ' +
      NEGATIVE,
  },
  'wash-forest': {
    variants: 2,
    size: 'landscape_16_9',
    prompt:
      'An abstract watercolour forest interior with no subject in it: the floor of an old wood in ' +
      'deep green shade, ferns and moss, wet bark, one narrow shaft of light coming down through ' +
      'the canopy. Sap green, raw umber, dead olive, a single glint of amber resin. Layered ' +
      'glazes, dark and cool. ' +
      MEDIUM +
      '. ' +
      NEGATIVE,
  },

  'empty-deck': {
    variants: 3,
    size: 'square_hd',
    prompt:
      'A small empty wooden deck box on a bare table, lid tipped open, worn felt lining, nothing ' +
      'inside it, seen three-quarters from above. Drawn small and centred with a great deal of ' +
      'blank paper all around it. Raw umber and warm grey washes over a light ink line, one ' +
      'faded blue-green note on the felt. ' +
      MEDIUM +
      '. ' +
      NEGATIVE,
  },
  hero: {
    variants: 3,
    size: 'landscape_16_9',
    prompt:
      "A scholar's worktable seen from directly above, sparsely arranged across a wide shallow " +
      'band: a fan of blank unprinted rag-paper cards, a glass inkwell, a dip pen resting on its ' +
      'nib, a brass loupe, a folded contour map with its corner turned up, two pressed leaves. ' +
      'The right half of the table is bare. Raw umber, yellow ochre, Payne\'s grey and brass, ' +
      'over a confident ink line. ' +
      MEDIUM +
      '. ' +
      NEGATIVE,
  },
  mark: {
    variants: 3,
    size: 'square_hd',
    prompt:
      'A single dip pen nib, seen straight on, drawn as one bold dark sepia ink silhouette with ' +
      'one flat ochre watercolour wash bleeding out behind it and past its edge. Very simple, very ' +
      'high contrast, thick shapes, centred on blank paper with wide margins, still readable ' +
      'shrunk to a thumbnail. ' +
      MEDIUM +
      '. ' +
      NEGATIVE,
  },
};

const wanted = process.argv.slice(2);
const labels = wanted.length ? wanted : Object.keys(PIECES);

for (const label of labels) {
  const piece = PIECES[label];
  if (!piece) throw new Error(`unknown piece: ${label}`);
  for (let i = 1; i <= piece.variants; i += 1) {
    const tag = `${label}-v${i}`;
    console.log(`→ ${tag}  ($${spentUsd().toFixed(2)} / $${MAX_SPEND_USD} spent)`);
    const data = await call(
      MODEL,
      {
        prompt: piece.prompt,
        image_size: piece.size,
        num_images: 1,
        output_format: 'png',
        enable_safety_checker: false,
        seed: 7800 + i,
      },
      { label: tag, usd: USD_PER_IMAGE, prompt: piece.prompt },
    );
    const url = data.images?.[0]?.url;
    if (!url) throw new Error(`${tag}: no image in response`);
    const out = new URL(`../candidates/${tag}.png`, import.meta.url).pathname;
    const bytes = await download(url, out);
    console.log(`  saved ${out} (${Math.round(bytes / 1024)} KB)`);
  }
}

console.log(`\nDone. Total logged spend: $${spentUsd().toFixed(2)} of $${MAX_SPEND_USD}.`);
