/**
 * The Planar Codex art set (MTG-59): every file of the asset contract under
 * apps/web/public/art/codex/, its manifest.json, and the contact sheets. docs/design/art-bible.md
 * is the prose behind the prompts below; keep the two in step.
 *
 *   node design/scripts/codex-assets.mjs generate [id|set ...]   # spends money, through fal-lib
 *   node design/scripts/codex-assets.mjs process                 # candidates -> public/art/codex
 *   node design/scripts/codex-assets.mjs sheets                  # contact sheets -> docs/design
 *
 * `generate` with no argument generates every asset that has no candidate yet; with ids
 * (`portrait-greedy`) or set names (`portraits`) it rolls one new variant of each, so a reroll is
 * `generate portrait-greedy`. Candidates land in design/candidates/codex/ (gitignored) as
 * `<id>-v<n>.png`, plus `<id>-v<n>-cut.png` where the background is removed. PICKS below records
 * which variant ships; `process` reads only the picks, so it is free and deterministic.
 *
 * Consistency comes from references, not a LoRA: every painted asset is a Nano Banana Pro edit
 * fed the approved golden frames (design/candidates/concepts/codex-*, gitignored; regenerate with
 * concepts-lands.mjs). The backdrops and the sigils ARE the golden frames, cleaned and cut.
 * Intent icons are Recraft vectors, recoloured to currentColor. Prompt rules: brief.md § 0.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fal } from '@fal-ai/client';
import sharp from 'sharp';
import { call, download, ensureKey, spentUsd } from './fal-lib.mjs';

const ROOT = new URL('../../', import.meta.url).pathname;
const GOLDEN = process.env.CODEX_GOLDEN ?? `${ROOT}design/candidates/concepts/`;
const CAND = `${ROOT}design/candidates/codex/`;
const OUT = `${ROOT}apps/web/public/art/codex/`;
const SHEETS = `${ROOT}docs/design/screenshots/v2/`;

const EDIT = 'fal-ai/nano-banana-pro/edit';
const VECTOR = 'fal-ai/recraft/v4.1/text-to-vector';
const CUTOUT = 'recraft/remove-background';
const PRICE = { [EDIT]: 0.15, [VECTOR]: 0.08, [CUTOUT]: 0.01 };

const LANDS = ['plains', 'island', 'swamp', 'mountain', 'forest'];

// ---------------------------------------------------------------- prompt vocabulary (art bible)

const STYLE =
  'Classic fantasy card-game illustration, oil and gouache on board, visible confident ' +
  'brushwork, thin glazed layers, soft lost-and-found edges, atmospheric depth, rich jewel tones ' +
  'against deep cool shadow, painted in the same hand, palette and finish as the reference images';

const LEGAL =
  'No logos, no trademarks, no circular coloured cost icons, no sun, water-drop, skull, flame or ' +
  'tree icons, no playing-card frames, no heraldic coats of arms, no watermark, no signature, no ' +
  'text, letters or numbers anywhere in the image.';

const REFS_ONLY =
  'Use the reference images only as a guide to painting style, palette, materials and finish; ' +
  'do not copy their content, layout or any interface from them.';

const DARK_GROUND =
  'set against a plain, flat, smooth dark charcoal-grey background with nothing else in it, ' +
  'no floor, no props, no vignette pattern';

/** What each land's panels are made of: the same words the golden Arena mocks were made with. */
const MATERIAL = {
  plains: { stuff: 'ivory white marble with fine gold filigree', gem: 'pearl-white hexagonal crystals' },
  island: { stuff: 'dark slate stone with fine silver filigree', gem: 'sapphire oval cabochons' },
  swamp: { stuff: 'polished black obsidian inlaid with carved bone', gem: 'onyx shield-cut stones' },
  mountain: { stuff: 'black basalt with hammered bronze fittings', gem: 'ruby trillion-cut stones' },
  forest: {
    stuff: 'mossy grey stone and dark carved wood wrapped in bronze vines',
    gem: 'emerald step-cut stones',
  },
};

/**
 * Frames are keyed out of a flat chroma colour. Green everywhere except the forest, whose moss
 * and emeralds would key out with it; magenta there.
 */
const CHROMA = { green: [0, 255, 0], magenta: [255, 0, 255] };
const chromaFor = (land) => (land === 'forest' ? 'magenta' : 'green');

const framePrompt = (land, weight) => {
  const m = MATERIAL[land];
  const key = chromaFor(land) === 'green' ? 'pure green (#00FF00)' : 'pure magenta (#FF00FF)';
  const body =
    weight === 'hero'
      ? `A heavy, richly ornamented frame: the border band is about one tenth of the image width, ` +
        `each corner carries an elaborate filigree ornament with one small ${m.gem.replace(/s$/, '')} ` +
        `set in it`
      : `A slim, refined frame: the border band is about one twenty-fifth of the image width, ` +
        `each corner carries a small restrained filigree flourish, no gems`;
  return (
    `${REFS_ONLY} Paint one empty rectangular ornamental frame for a game interface panel, made of ` +
    `${m.stuff}. ${body}. Front-on orthographic view, flat even lighting, no cast shadow, ` +
    `perfectly symmetrical left to right and top to bottom. The four straight sides between the ` +
    `corners are plain continuous mouldings of constant width with no ornament in their middle, ` +
    `so the frame can be stretched to any size. The frame touches the edges of the image. ` +
    `Everything inside the frame and everything outside it is one flat, perfectly uniform ${key} ` +
    `colour with no texture, gradient, glow or shadow. ${LEGAL}`
  );
};

const PERSONAS = {
  greedy: {
    title: 'Greedy the Quartermaster',
    desc:
      'Greedy the Quartermaster, a portly, grinning goblin quartermaster with sharp ears, a ' +
      'brass-buttoned bottle-green coat, a jeweller’s loupe on a chain, coin pouches on a ' +
      'bandolier and a heavy ledger clutched to his chest, warm gold coin-glint on his face',
  },
  random: {
    title: 'Random the Fool',
    desc:
      'Random the Fool, a mischievous halfling trickster in a patchwork motley hood of mismatched ' +
      'colours, one eyebrow raised in a lopsided grin, juggling three bone dice and a tiny brass ' +
      'top that hang in the air around their hands',
  },
  clef: {
    title: 'Clef the Oracle',
    desc:
      'Clef the Oracle, a serene elven seer with silver hair braided with fine chains, a silver ' +
      'circlet, a translucent blindfold of woven moonlight over her eyes, holding a slender silver ' +
      'tuning-fork staff that hums with faint pale light',
  },
  policy: {
    title: 'The Apprentice',
    desc:
      'the Apprentice, an eager young gnome scholar with round brass spectacles pushed up into ' +
      'wild copper hair, ink-stained fingers, a leather satchel strap, holding a small clockwork ' +
      'notebook with turning brass gears on its spine, an earnest determined look',
  },
  selfplay: {
    title: 'The Veteran',
    desc:
      'the Veteran, a battle-scarred dwarven duellist with a grey braided beard, a notched pauldron ' +
      'and a worn gambeson, a polished steel buckler that shows a dim reflection of his own face, ' +
      'calm, tired, unbeaten eyes',
  },
  llm: {
    title: 'The Scholar',
    desc:
      'the Scholar, an elderly human archivist with a lined dark-skinned face and a short white ' +
      'beard, deep blue robes with silver trim, a hooded lantern in which tiny pale motes of light ' +
      'swirl like thoughts, an old closed book under one arm',
  },
  advisor: {
    title: 'The Deckwright',
    desc:
      'the Deckwright, a warm, confident half-orc artisan woman with small tusks and tied-back ' +
      'auburn hair, a tooled leather apron with brass calipers and a quill in its pockets, fanning ' +
      'a hand of blank, unprinted parchment cards with no markings, a knowing smile',
  },
};

const portraitPrompt = (p) =>
  `${REFS_ONLY} Paint a single original character bust portrait: ${p.desc}. Head and shoulders, ` +
  `three-quarter view, the head in the upper third of the frame, shoulders cut by the bottom ` +
  `edge, cool moonlight from the upper left and a warm rim light, ${DARK_GROUND}. ${STYLE}. ` +
  `An original character, not any existing franchise character. ${LEGAL}`;

/** The ten decks of the Standard tier in data/decks/starters/README.md, by file slug. */
const STARTERS = {
  'graveyard-gifts': {
    name: 'Graveyard Gifts',
    desc:
      'a hooded spectral figure rising out of cold teal mist among moss-covered, unmarked ' +
      'gravestones, offering a small glowing lantern in both translucent hands, teal and violet light',
  },
  'morbid-machinations': {
    name: 'Morbid Machinations',
    desc:
      'a huge iridescent beetle with clockwork joints crawling over black loam, rotting leaves and ' +
      'pale fungus, small green and violet bioluminescent mushrooms glowing around it',
  },
  'reckless-raid': {
    name: 'Reckless Raid',
    desc:
      'a snarling raiding party of goblins and a horned warrior charging down a smoky black ridge ' +
      'with axes raised, burning torches, ash and embers swirling, a dark crimson sky',
  },
  'arcane-aerialists': {
    name: 'Arcane Aerialists',
    desc:
      'a robed sky-mage soaring with a flock of luminous winged spirits between towering white ' +
      'clouds above a moonlit sea, pale gold and silver-blue light',
  },
  'might-of-the-legion': {
    name: 'Might of the Legion',
    desc:
      'a disciplined phalanx of armoured soldiers with tall spears and plain unmarked tower ' +
      'shields marching shoulder to shoulder through golden dust at a fiery dawn',
  },
  'cat-attack': {
    name: 'Cat Attack',
    desc:
      'a pride of armoured warrior cats: a great lion-like leader in gilded barding leaping ' +
      'forward through tall golden grass, two lynx companions bounding behind it',
  },
  'path-of-power': {
    name: 'Path of Power',
    desc:
      'a colossal horned beast with mossy hide charging up a narrow red-rock mountain path ' +
      'through lush ferns, dust and embers kicked up around its feet',
  },
  'wondrous-wizardry': {
    name: 'Wondrous Wizardry',
    desc:
      'a young wizard in a star-flecked blue coat conjuring crackling arcs of blue and orange ' +
      'lightning between two floating open spellbooks with blank pages',
  },
  'vampiric-hunger': {
    name: 'Vampiric Hunger',
    desc:
      'an elegant pale vampire noble in a high-collared black coat with white lace, raising a ' +
      'crystal goblet of dark red wine, cold candlelight in a marble hall behind',
  },
  'learn-from-the-land': {
    name: 'Learn from the Land',
    desc:
      'a young druid scholar kneeling by a clear stream in a fern glade, tracing glowing ' +
      'blue-green ripples in the water, vines curling over a stack of blank leather-bound books',
  },
};

const emblemPrompt = (s) =>
  `${REFS_ONLY} Paint a single original emblem vignette for a game opponent: ${s.desc}. The ` +
  `subject is centred and fills about two thirds of a square image, painted with soft irregular ` +
  `edges that dissolve into a plain flat dark charcoal-grey background, with no border, frame, ` +
  `ring, medallion or banner around it. ${STYLE}. ${LEGAL}`;

const CRESTS = {
  bronze: 'aged bronze, with a smoky-quartz stone',
  silver: 'bright polished silver, with a clear white diamond',
  gold: 'burnished gold, with a pale citrine stone',
  mythic:
    'blackened silver edged in fine gold, with an iridescent opal glowing violet and teal, a faint ' +
    'violet aura around it',
};

const crestPrompt = (metal) =>
  `${REFS_ONLY} Paint a single rank crest badge for a game interface: an upright emblem built ` +
  `around one tall kite-shaped faceted gemstone in a mount of ${metal}, two swept metal wings ` +
  `rising from its sides and a small laurel sprig beneath it. Centred, front-on, evenly lit, ` +
  `crisp silhouette, ${DARK_GROUND}. Rendered as a painted fantasy game UI ornament. ${LEGAL}`;

const SEAL =
  `${REFS_ONLY} Paint a single victory seal for a game interface: a thick seal of dark bronze-gold ` +
  `wax with an irregular, dripped edge, impressed with two crossed swords inside a laurel wreath, ` +
  `two short silver-grey ribbon tails hanging beneath it. Centred, front-on, evenly lit, ` +
  `${DARK_GROUND}. Rendered as a painted fantasy game UI ornament. ${LEGAL}`;

const INTENTS = {
  attack: 'a single longsword with a crossguard, pointing diagonally up to the right',
  block: 'a tall plain kite shield seen front-on with a raised rim',
  cast: 'an open spellbook seen from the front with three small four-pointed sparkles rising from its pages',
  pass: 'an hourglass with sand in the lower bulb',
  mulligan:
    'three blank upright rectangular cards fanned out, with a short straight arrow pointing down ' +
    'beside them',
  activate: 'an ornate old key with a toothed bit, lying diagonally',
};

const intentPrompt = (what) =>
  `A minimal flat game interface icon: ${what}. One single solid dark silhouette on a plain white ` +
  `background, bold simple shapes with a little engraved detail, readable at 16 pixels, centred, ` +
  `no text, no border, no circle or badge behind it.`;

// ---------------------------------------------------------------- the contract

const LAND_ALT = {
  plains: 'a ruined white-marble observatory with a gold orrery on a golden grassland plateau',
  island: 'a ruined slate observatory with a brass orrery on a moonlit sea cliff',
  swamp: 'a half-drowned obsidian observatory with an orrery in a midnight swamp',
  mountain: 'a ruined basalt observatory with a bronze orrery among volcanic peaks and lava',
  forest: 'a moss-covered observatory with an orrery swallowed by an ancient forest',
};

/** The colour sigils, cut from the golden sheet: box in codex-sigils.png, then the cut-out. */
const SIGILS = {
  w: { colour: 'White', cut: 'pearl hexagon', box: { left: 190, top: 240, width: 380, height: 540 } },
  u: { colour: 'Blue', cut: 'sapphire oval', box: { left: 680, top: 245, width: 400, height: 520 } },
  b: { colour: 'Black', cut: 'onyx shield', box: { left: 1160, top: 245, width: 425, height: 520 } },
  r: { colour: 'Red', cut: 'ruby trillion', box: { left: 1635, top: 245, width: 475, height: 520 } },
  g: { colour: 'Green', cut: 'emerald step-cut', box: { left: 2185, top: 245, width: 380, height: 520 } },
};

/**
 * Every generated asset: id, set, how it is made, and the reference frames it is fed.
 * `refs` name golden files; an edit call is always given at least one.
 */
function assets() {
  const list = [];
  for (const land of LANDS) {
    for (const weight of ['hero', 'panel']) {
      list.push({
        id: `frame-${weight}-${land}`,
        set: 'frames',
        model: EDIT,
        prompt: framePrompt(land, weight),
        refs: [`codex-${land}-arena.png`, `codex-${land}-backdrop.png`],
        aspect: '1:1',
        cutout: false,
        alt: `${weight === 'hero' ? 'Ornate' : 'Slim'} ${MATERIAL[land].stuff} frame`,
      });
    }
  }
  for (const [key, p] of Object.entries(PERSONAS)) {
    list.push({
      id: `portrait-${key}`,
      set: 'portraits',
      model: EDIT,
      prompt: portraitPrompt(p),
      refs: ['codex-plains-arena.png', 'codex-island-arena.png', 'codex-island-backdrop.png'],
      aspect: '3:4',
      cutout: true,
      alt: `Portrait of ${p.title}`,
    });
  }
  for (const [slug, s] of Object.entries(STARTERS)) {
    list.push({
      id: `emblem-${slug}`,
      set: 'emblems',
      model: EDIT,
      prompt: emblemPrompt(s),
      refs: ['codex-island-backdrop.png', 'codex-mountain-backdrop.png', 'codex-plains-arena.png'],
      aspect: '1:1',
      cutout: false,
      alt: `Emblem of the ${s.name} starter deck: ${s.desc.split(',')[0]}`,
    });
  }
  for (const [rank, metal] of Object.entries(CRESTS)) {
    list.push({
      id: `crest-${rank}`,
      set: 'crests',
      model: EDIT,
      prompt: crestPrompt(metal),
      refs: ['codex-sigils.png', 'codex-island-arena.png'],
      aspect: '1:1',
      cutout: true,
      alt: `${rank[0].toUpperCase()}${rank.slice(1)} rank crest`,
    });
  }
  list.push({
    id: 'seal',
    set: 'crests',
    model: EDIT,
    prompt: SEAL,
    refs: ['codex-sigils.png', 'codex-island-arena.png'],
    aspect: '1:1',
    cutout: true,
    alt: 'Victory seal: crossed swords in a laurel wreath',
  });
  for (const [intent, what] of Object.entries(INTENTS)) {
    list.push({
      id: `intent-${intent}`,
      set: 'icons',
      model: VECTOR,
      prompt: intentPrompt(what),
      alt: `${intent[0].toUpperCase()}${intent.slice(1)}`,
    });
  }
  return list;
}

/**
 * Which candidate ships. Every rejected variant is in docs/design/assets.md with its reason.
 */
const PICKS = {};

// ---------------------------------------------------------------- generate

mkdirSync(CAND, { recursive: true });

function variants(id) {
  const re = new RegExp(`^${id}-v(\\d+)\\.(png|svg)$`);
  return readdirSync(CAND)
    .map((f) => re.exec(f))
    .filter(Boolean)
    .map((m) => Number(m[1]));
}

const uploaded = new Map();
async function referenceUrl(name) {
  if (!uploaded.has(name)) {
    ensureKey();
    // A 1600-wide JPEG carries the style as well as the 2K PNG, and uploads in a tenth the time.
    const jpg = await sharp(`${GOLDEN}${name}`).resize(1600).jpeg({ quality: 88 }).toBuffer();
    uploaded.set(name, fal.storage.upload(new Blob([jpg], { type: 'image/jpeg' })));
  }
  return uploaded.get(name);
}

async function cutout(label, imageUrl, path) {
  const data = await call(
    CUTOUT,
    { image_url: imageUrl, output_format: 'png' },
    { label, usd: PRICE[CUTOUT], prompt: 'remove background' },
  );
  await download(data.image.url, path);
}

async function generateOne(a) {
  const n = Math.max(0, ...variants(a.id)) + 1;
  const label = `codex-${a.id}-v${n}`;
  if (a.model === VECTOR) {
    const data = await call(
      VECTOR,
      {
        prompt: a.prompt,
        image_size: 'square_hd',
        colors: [{ r: 24, g: 24, b: 28 }],
        background_color: { r: 255, g: 255, b: 255 },
      },
      { label, usd: PRICE[VECTOR], prompt: a.prompt },
    );
    await download(data.images[0].url, `${CAND}${a.id}-v${n}.svg`);
    return label;
  }
  const image_urls = await Promise.all(a.refs.map(referenceUrl));
  const data = await call(
    EDIT,
    { prompt: a.prompt, image_urls, aspect_ratio: a.aspect, resolution: '1K', output_format: 'png' },
    { label, usd: PRICE[EDIT], prompt: a.prompt },
  );
  const url = data.images?.[0]?.url;
  if (!url) throw new Error(`${label}: no image in ${JSON.stringify(data).slice(0, 200)}`);
  await download(url, `${CAND}${a.id}-v${n}.png`);
  if (a.cutout) await cutout(`${label}-cut`, url, `${CAND}${a.id}-v${n}-cut.png`);
  return label;
}

async function pool(items, size, fn) {
  const results = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const item = items[next++];
        try {
          results.push({ ok: true, value: await fn(item) });
        } catch (error) {
          results.push({ ok: false, item, error });
        }
      }
    }),
  );
  return results;
}

async function generate(wanted) {
  const all = assets();
  const jobs =
    wanted.length === 0
      ? all.filter((a) => variants(a.id).length === 0)
      : all.filter((a) => wanted.includes(a.id) || wanted.includes(a.set));
  console.log(`generating ${jobs.length}: ${jobs.map((a) => a.id).join(', ')}`);
  for (const r of await pool(jobs, 4, generateOne)) {
    if (r.ok) console.log(`  ${r.value}`);
    else console.error(`  FAILED ${r.item.id}:`, r.error);
  }
  console.log(`ledger total: $${spentUsd().toFixed(2)}`);
}

// ---------------------------------------------------------------- process

/** Alpha from distance to the chroma colour, with the key's spill pulled out of the edge. */
async function chromaKey(path, chroma) {
  const [kr, kg, kb] = CHROMA[chroma];
  const { data, info } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = Buffer.alloc(info.width * info.height * 4);
  for (let i = 0, o = 0; i < data.length; i += 3, o += 4) {
    let r = data[i];
    let g = data[i + 1];
    let b = data[i + 2];
    const d = Math.hypot(r - kr, g - kg, b - kb);
    const a = Math.max(0, Math.min(1, (d - 90) / 110));
    if (a < 1) {
      // Despill: the key channel may not exceed the other two where the edge is mixed.
      if (chroma === 'green') g = Math.min(g, Math.max(r, b));
      else {
        const cap = g;
        r = Math.min(r, Math.max(cap, b * 0.6));
        b = Math.min(b, Math.max(cap, r * 0.6));
      }
    }
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
    out[o + 3] = Math.round(a * 255);
  }
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } });
}

/** Four-way mirror of the top-left quadrant: symmetry exact by construction, so nine-slice holds. */
async function mirror(img) {
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const out = Buffer.alloc(data.length);
  for (let y = 0; y < h; y += 1) {
    const sy = y < h / 2 ? y : h - 1 - y;
    for (let x = 0; x < w; x += 1) {
      const sx = x < w / 2 ? x : w - 1 - x;
      data.copy(out, (y * w + x) * 4, (sy * w + sx) * 4, (sy * w + sx) * 4 + 4);
    }
  }
  return { buffer: out, width: w, height: h };
}

/**
 * Nine-slice widths read off the alpha: the corner piece must hold the whole corner ornament,
 * i.e. reach the point where each edge's coverage profile settles to its mid-edge value.
 */
function sliceOf({ buffer, width: w, height: h }) {
  const alpha = (x, y) => buffer[(y * w + x) * 4 + 3] / 255;
  const colMass = (x) => {
    let s = 0;
    for (let y = 0; y < h / 2; y += 1) s += alpha(x, y);
    return s;
  };
  const rowMass = (y) => {
    let s = 0;
    for (let x = 0; x < w / 2; x += 1) s += alpha(x, y);
    return s;
  };
  const settle = (mass, n) => {
    const mid = mass(Math.floor(n / 2) - 1);
    let last = 0;
    for (let i = 0; i < n / 2; i += 1) if (Math.abs(mass(i) - mid) > 0.12 * mid + 1) last = i;
    return last + 2;
  };
  let band = 0;
  while (band < h / 2 && alpha(Math.floor(w / 2), band) > 0.5) band += 1;
  return { x: settle(colMass, w), y: settle(rowMass, h), band };
}

/**
 * Flood-fill the flat ground out of an image from its border: every pixel connected to the edge
 * within `tolerance` of the ground colour (the border's median) goes transparent, with a one-pixel
 * feather on the boundary.
 */
async function cutFlat(img, tolerance = 34) {
  const { data, info } = await img.removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const border = [];
  for (let x = 0; x < w; x += 1) border.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y += 1) border.push(y * w, y * w + w - 1);
  const median = [0, 1, 2].map((c) => {
    const v = border.map((i) => data[i * 3 + c]).sort((a, b) => a - b);
    return v[v.length >> 1];
  });
  const near = (i) =>
    Math.hypot(data[i * 3] - median[0], data[i * 3 + 1] - median[1], data[i * 3 + 2] - median[2]) <
    tolerance;
  const ground = new Uint8Array(w * h);
  const stack = border.filter(near);
  for (const i of stack) ground[i] = 1;
  while (stack.length > 0) {
    const i = stack.pop();
    const x = i % w;
    for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
      if (j >= 0 && j < w * h && !ground[j] && near(j)) {
        ground[j] = 1;
        stack.push(j);
      }
    }
  }
  const out = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    data.copy(out, i * 4, i * 3, i * 3 + 3);
    let a = ground[i] ? 0 : 255;
    if (!ground[i]) {
      // Feather: a kept pixel touching the ground gets half alpha.
      const x = i % w;
      const touches = [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1].some(
        (j) => j >= 0 && j < w * h && ground[j],
      );
      if (touches) a = 128;
    }
    out[i * 4 + 3] = a;
  }
  return sharp(out, { raw: { width: w, height: h, channels: 4 } }).png();
}

const webp = (img, quality = 82) => img.webp({ quality, alphaQuality: 90, effort: 6 });

function fileInfo(file) {
  return { file, bytes: readFileSync(`${OUT}${file}`).length };
}

async function processAll() {
  mkdirSync(OUT, { recursive: true });
  const manifest = {
    $comment:
      'Written by design/scripts/codex-assets.mjs process. Paths are relative to /art/codex/. ' +
      'Labels are the ledger labels in design/ledger.jsonl; prompts are in docs/design/art-bible.md.',
    version: 1,
    assets: [],
  };
  const add = (entry) => manifest.assets.push(entry);

  // Backdrops: the golden frames cropped to 16:9 above the painted signature (which starts at
  // y = 1426 in all five), centred on the orrery, keeping the whole dome.
  for (const land of LANDS) {
    const src = `${GOLDEN}codex-${land}-backdrop.png`;
    const crop = { left: 128, top: 0, width: 2496, height: 1404 };
    const files = [];
    for (const width of [2560, 1280]) {
      const base = sharp(src).extract(crop).resize(width, Math.round((width * 9) / 16));
      const file = `backdrop-${land}-${width}.webp`;
      await webp(base.clone(), width === 1280 ? 72 : 76).toFile(`${OUT}${file}`);
      const avif = `backdrop-${land}-${width}.avif`;
      await base.clone().avif({ quality: 50, effort: 4 }).toFile(`${OUT}${avif}`);
      files.push({ ...fileInfo(file), width, height: Math.round((width * 9) / 16), avif: fileInfo(avif) });
    }
    for (const f of files) {
      add({
        id: `backdrop-${land}`,
        kind: 'backdrop',
        land,
        ...f,
        label: `codex-${land}-backdrop`,
        source: `golden design/candidates/concepts/codex-${land}-backdrop.png, cropped`,
        alt: `Painted backdrop: ${LAND_ALT[land]}`,
      });
    }
  }

  const all = assets();
  const pending = [];
  const picked = (a) => {
    const v = PICKS[a.id];
    if (!v) pending.push(a.id);
    return v;
  };

  // Sigils: cut out of the golden sheet locally. The sheet's ground is flat slate and every gem
  // has a bright silver rim, so a flood fill from the crop's border takes the ground and stops at
  // the rim; nothing to pay a background-removal model for.
  for (const [key, sg] of Object.entries(SIGILS)) {
    const id = `sigil-${key}`;
    const file = `${id}.webp`;
    const cut = await cutFlat(sharp(`${GOLDEN}codex-sigils.png`).extract(sg.box));
    await webp(
      sharp(await cut.trim({ threshold: 1 }).toBuffer()).resize(128, 128, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      }),
      90,
    ).toFile(`${OUT}${file}`);
    add({
      id,
      kind: 'sigil',
      colour: sg.colour.toLowerCase(),
      ...fileInfo(file),
      width: 128,
      height: 128,
      transparent: true,
      label: 'codex-sigils',
      source: 'golden design/candidates/concepts/codex-sigils.png, cut out',
      alt: `${sg.colour} sigil, a ${sg.cut}`,
    });
  }

  for (const a of all.filter((x) => x.set === 'frames')) {
    const v = picked(a);
    if (!v) continue;
    const land = a.id.split('-')[2];
    const keyed = await chromaKey(`${CAND}${a.id}-${v}.png`, chromaFor(land));
    const trimmed = sharp(await keyed.png().trim({ threshold: 1 }).toBuffer())
      .resize(512, 512, { fit: 'fill' })
      .ensureAlpha();
    const sym = await mirror(trimmed);
    const slice = sliceOf(sym);
    const file = `${a.id}.webp`;
    await webp(sharp(sym.buffer, { raw: { width: 512, height: 512, channels: 4 } }), 88).toFile(
      `${OUT}${file}`,
    );
    add({
      id: a.id,
      kind: 'frame',
      weight: a.id.split('-')[1],
      land,
      ...fileInfo(file),
      width: 512,
      height: 512,
      slice: { top: slice.y, right: slice.x, bottom: slice.y, left: slice.x },
      band: slice.band,
      fill: false,
      label: `codex-${a.id}-${v}`,
      alt: a.alt,
    });
  }

  for (const a of all.filter((x) => x.set === 'portraits')) {
    const v = picked(a);
    if (!v) continue;
    const file = `${a.id}.webp`;
    await webp(
      sharp(`${CAND}${a.id}-${v}-cut.png`).resize(512, 683, { fit: 'cover', position: 'top' }),
      84,
    ).toFile(`${OUT}${file}`);
    add({
      id: a.id,
      kind: 'portrait',
      pilot: a.id.slice('portrait-'.length),
      title: PERSONAS[a.id.slice('portrait-'.length)].title,
      ...fileInfo(file),
      width: 512,
      height: 683,
      transparent: true,
      label: `codex-${a.id}-${v}`,
      alt: a.alt,
    });
  }

  for (const a of all.filter((x) => x.set === 'emblems')) {
    const v = picked(a);
    if (!v) continue;
    const file = `${a.id}.webp`;
    await webp(sharp(`${CAND}${a.id}-${v}.png`).resize(512, 512), 80).toFile(`${OUT}${file}`);
    add({
      id: a.id,
      kind: 'emblem',
      starter: a.id.slice('emblem-'.length),
      ...fileInfo(file),
      width: 512,
      height: 512,
      label: `codex-${a.id}-${v}`,
      alt: a.alt,
    });
  }

  for (const a of all.filter((x) => x.set === 'crests')) {
    const v = picked(a);
    if (!v) continue;
    const file = `${a.id}.webp`;
    const trimmed = await sharp(`${CAND}${a.id}-${v}-cut.png`).trim({ threshold: 1 }).toBuffer();
    await webp(
      sharp(trimmed).resize(256, 256, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }),
      88,
    ).toFile(`${OUT}${file}`);
    add({
      id: a.id,
      kind: a.id === 'seal' ? 'seal' : 'crest',
      ...(a.id === 'seal' ? {} : { rank: a.id.slice('crest-'.length) }),
      ...fileInfo(file),
      width: 256,
      height: 256,
      transparent: true,
      label: `codex-${a.id}-${v}`,
      alt: a.alt,
    });
  }

  for (const a of all.filter((x) => x.set === 'icons')) {
    const v = picked(a);
    if (!v) continue;
    const file = `${a.id}.svg`;
    writeFileSync(`${OUT}${file}`, cleanSvg(readFileSync(`${CAND}${a.id}-${v}.svg`, 'utf8')));
    add({
      id: a.id,
      kind: 'intent',
      intent: a.id.slice('intent-'.length),
      ...fileInfo(file),
      colour: 'currentColor',
      label: `codex-${a.id}-${v}`,
      alt: a.alt,
    });
  }

  writeFileSync(`${OUT}manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);
  const total = manifest.assets.reduce((s, x) => s + x.bytes + (x.avif?.bytes ?? 0), 0);
  console.log(`${manifest.assets.length} entries, ${Math.round(total / 1024)} KB`);
  if (pending.length > 0) console.log(`no pick yet (the UI falls back): ${pending.join(', ')}`);
  for (const x of manifest.assets) {
    if (x.kind === 'backdrop' && x.width === 1280 && x.bytes > 250 * 1024) {
      throw new Error(`${x.file} is ${Math.round(x.bytes / 1024)} KB, over the 250 KB budget`);
    }
  }
}

/**
 * Recraft draws the white background as shapes too. Drop every near-white fill and paint the rest
 * with currentColor, so the icon takes the theme's text colour.
 */
function cleanSvg(svg) {
  const white = /fill="(#(?:f[0-9a-f]){3}|#fff(?:fff)?|white|rgb\((?:2[3-5]\d),\s*(?:2[3-5]\d),\s*(?:2[3-5]\d)\))"/i;
  const out = svg
    .replace(/<(path|rect|circle|polygon|ellipse)\b[^>]*\/>/gi, (el) => (white.test(el) ? '' : el))
    .replace(/fill="(?!none)[^"]*"/gi, 'fill="currentColor"')
    .replace(/<svg\b([^>]*)>/i, (m, attrs) =>
      `<svg${attrs.replace(/\s(width|height)="[^"]*"/g, '')} fill="currentColor" aria-hidden="true">`,
    );
  return out.replace(/>\s+</g, '><').trim() + '\n';
}

// ---------------------------------------------------------------- contact sheets

const SLATE = { r: 22, g: 26, b: 34, alpha: 1 };

/** Nine-slice a frame to w×h with sharp, the way CSS border-image stretch would. */
async function nineSlice(path, s, w, h) {
  const src = sharp(path);
  const { width: W, height: H } = await src.metadata();
  const piece = (left, top, width, height, tw, th) =>
    sharp(path).extract({ left, top, width, height }).resize(tw, th, { fit: 'fill' }).toBuffer();
  const parts = [
    [0, 0, s.left, s.top, s.left, s.top, 0, 0],
    [s.left, 0, W - s.left - s.right, s.top, w - s.left - s.right, s.top, s.left, 0],
    [W - s.right, 0, s.right, s.top, s.right, s.top, w - s.right, 0],
    [0, s.top, s.left, H - s.top - s.bottom, s.left, h - s.top - s.bottom, 0, s.top],
    [W - s.right, s.top, s.right, H - s.top - s.bottom, s.right, h - s.top - s.bottom, w - s.right, s.top],
    [0, H - s.bottom, s.left, s.bottom, s.left, s.bottom, 0, h - s.bottom],
    [s.left, H - s.bottom, W - s.left - s.right, s.bottom, w - s.left - s.right, s.bottom, s.left, h - s.bottom],
    [W - s.right, H - s.bottom, s.right, s.bottom, s.right, s.bottom, w - s.right, h - s.bottom],
  ];
  const composite = await Promise.all(
    parts.map(async ([l, t, pw, ph, tw, th, x, y]) => ({ input: await piece(l, t, pw, ph, tw, th), left: x, top: y })),
  );
  return sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(composite)
    .png()
    .toBuffer();
}

async function sheet(name, tiles, cols, tw, th, background = SLATE) {
  if (tiles.length === 0) return;
  const pad = 16;
  const rows = Math.ceil(tiles.length / cols);
  const composite = [];
  for (const [i, t] of tiles.entries()) {
    const buf = await sharp(t.input ?? t)
      .resize(tw, th, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer();
    composite.push({ input: buf, left: pad + (i % cols) * (tw + pad), top: pad + Math.floor(i / cols) * (th + pad) });
  }
  mkdirSync(SHEETS, { recursive: true });
  await sharp({
    create: { width: pad + cols * (tw + pad), height: pad + rows * (th + pad), channels: 4, background },
  })
    .composite(composite)
    .flatten({ background })
    .jpeg({ quality: 82 })
    .toFile(`${SHEETS}art-${name}.jpg`);
  console.log(`docs/design/screenshots/v2/art-${name}.jpg`);
}

async function sheets() {
  const m = JSON.parse(readFileSync(`${OUT}manifest.json`, 'utf8')).assets;
  const of = (kind) => m.filter((x) => x.kind === kind);
  const p = (x) => `${OUT}${x.file}`;
  await sheet('backdrops', of('backdrop').filter((x) => x.width === 1280).map(p), 2, 640, 360);
  // Sigils twice: on the dark slate and on a light ground, to show the cut-out holds on both.
  const sig = of('sigil').map(p);
  const onLight = await Promise.all(
    sig.map(async (f) =>
      sharp({ create: { width: 128, height: 128, channels: 4, background: '#e9e4d8' } })
        .composite([{ input: f }])
        .png()
        .toBuffer(),
    ),
  );
  await sheet('sigils', [...sig, ...onLight], 5, 128, 128);
  const frames = [];
  for (const f of of('frame')) {
    frames.push(p(f));
    frames.push(await nineSlice(p(f), f.slice, 720, 300));
  }
  await sheet('frames', frames, 4, 360, 220, { r: 40, g: 46, b: 58, alpha: 1 });
  await sheet('portraits', of('portrait').map(p), 7, 240, 320);
  await sheet('emblems', of('emblem').map(p), 5, 256, 256);
  const icons = await Promise.all(
    of('intent').map(async (x) =>
      sharp(Buffer.from(readFileSync(p(x), 'utf8').replaceAll('currentColor', '#e8e2d0')), { density: 300 })
        .png()
        .toBuffer(),
    ),
  );
  await sheet('crests-icons', [...[...of('crest'), ...of('seal')].map(p), ...icons], 5, 200, 200);
}

// ---------------------------------------------------------------- main

const [command, ...rest] = process.argv.slice(2);
if (command === 'generate') await generate(rest);
else if (command === 'process') await processAll();
else if (command === 'sheets') await sheets();
else {
  console.error('usage: codex-assets.mjs generate [id|set ...] | process | sheets');
  process.exit(2);
}
