/**
 * The Planar Codex art set (MTG-59): every file of the asset contract under
 * apps/web/public/art/codex/, its manifest.json, and the contact sheets. docs/design/art-bible.md
 * is the prose behind the prompts below; keep the two in step.
 *
 *   node design/scripts/codex-assets.mjs [--provider openrouter|fal] generate [id|set ...]
 *   node design/scripts/codex-assets.mjs usage                   # OpenRouter spend vs the ledger
 *   node design/scripts/codex-assets.mjs process                 # candidates -> public/art/codex
 *   node design/scripts/codex-assets.mjs sheets                  # contact sheets -> docs/design
 *
 * `generate` with no argument generates every asset that has no candidate yet; with ids
 * (`portrait-greedy`) or set names (`portraits`) it rolls one new variant of each, so a reroll is
 * `generate portrait-greedy`. Candidates land in design/candidates/codex/ (gitignored) as
 * `<id>-v<n>.png`; cut-outs are painted on a flat chroma ground that `process` keys out. PICKS
 * below records which variant ships; `process` reads only the picks, so it is free and deterministic.
 *
 * Consistency comes from references, not a LoRA: every painted asset is a Nano Banana Pro edit
 * fed the approved golden frames (design/candidates/concepts/codex-*, gitignored; regenerate with
 * concepts-lands.mjs). The backdrops and the sigils ARE the golden frames, cleaned and cut.
 * Intent icons are hand-drawn SVG (design/art/codex-intent/). Prompt rules: brief.md § 0.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fal } from '@fal-ai/client';
import sharp from 'sharp';
import {
  call,
  callOpenRouterImage,
  download,
  ensureKey,
  LEDGER,
  openRouterUsage,
  spentUsd,
} from './fal-lib.mjs';

const ROOT = new URL('../../', import.meta.url).pathname;
const GOLDEN = process.env.CODEX_GOLDEN ?? `${ROOT}design/candidates/concepts/`;
const CAND = `${ROOT}design/candidates/codex/`;
const OUT = `${ROOT}apps/web/public/art/codex/`;
const SHEETS = `${ROOT}docs/design/screenshots/v2/`;

/**
 * Nano Banana Pro either way. fal ran out of balance during MTG-59, so OpenRouter is the default;
 * `--provider fal` gives the same model through fal's edit endpoint.
 */
const MODELS = { fal: 'fal-ai/nano-banana-pro/edit', openrouter: 'google/gemini-3-pro-image' };
const USD_PER_IMAGE = 0.15; // reserved per call; OpenRouter settles with the measured token cost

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

/**
 * Cut-outs (frames, portraits, crests, the seal) are painted on a flat chroma ground and keyed out
 * locally by `process`: no background-removal model, so either provider gives the same pipeline.
 */
const CHROMA_GROUND = (chroma) =>
  `set against one flat, perfectly uniform ${chroma === 'green' ? 'pure green (#00FF00)' : 'pure magenta (#FF00FF)'} ` +
  'background with no texture, gradient, glow, shadow or floor, like a studio chroma-key screen; ' +
  `no ${chroma} anywhere on the subject itself`;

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
const chromaFor = (land) => (land === 'forest' ? 'magenta' : 'green');

const framePrompt = (land, weight) => {
  const m = MATERIAL[land];
  const key = chromaFor(land) === 'green' ? 'pure green (#00FF00)' : 'pure magenta (#FF00FF)';
  const body =
    weight === 'hero'
      ? `A heavy, richly ornamented frame: the border band is about one twelfth of the image ` +
        `width, each corner carries a large, elaborate, highly detailed sculpted filigree ornament ` +
        `that reaches about one fifth of the way along each side, with one small ` +
        `${m.gem.replace(/s$/, '')} set in it`
      : `A slim, refined frame: the border band is about one twenty-fifth of the image width, ` +
        `each corner carries a crisp filigree flourish reaching about one eighth of the way along ` +
        `each side, no gems`;
  return (
    `${REFS_ONLY} Paint one empty rectangular ornamental frame for a game interface panel, made of ` +
    `${m.stuff}. ${body}. The band is a bevelled moulding with a bright polished metal inlay ` +
    `line along its inner and outer edges, so it reads clearly against a dark interface. ` +
    `Front-on orthographic view, flat even lighting, no cast shadow, ` +
    `perfectly symmetrical left to right and top to bottom. The four straight sides between the ` +
    `corners are plain continuous mouldings of constant width with no ornament in their middle, ` +
    `so the frame can be stretched to any size. The frame fills the whole square canvas, its ` +
    `outer edge touching all four edges of the image. ` +
    `Everything inside the frame and everything outside it is one flat, perfectly uniform ${key} ` +
    `colour with no texture, gradient, glow or shadow. ${LEGAL}`
  );
};

const PERSONAS = {
  greedy: {
    title: 'Greedy the Quartermaster',
    desc:
      'Greedy the Quartermaster, a portly, grinning goblin quartermaster with sharp ears, a ' +
      'brass-buttoned oxblood coat, a jeweller’s loupe on a chain, coin pouches on a ' +
      'bandolier and a heavy ledger clutched to his chest, warm gold coin-glint on his face',
  },
  random: {
    title: 'Random the Fool',
    desc:
      'Random the Fool, a mischievous halfling trickster in a patchwork motley hood of ochre, crimson and ' +
      'blue, one eyebrow raised in a lopsided grin, juggling three bone dice and a tiny brass ' +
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
  `edge, cool moonlight from the upper left and a warm rim light, ${CHROMA_GROUND('green')}. ` +
  `${STYLE}. ` +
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
      'no figure at all: an ornate brass and silver astrolabe seen at an angle, its rings plain ' +
      'and engraved only with fine lines, no glyphs or numerals on it, three open spellbooks with ' +
      'perfectly blank empty pages floating around it, ribbons of swirling arcane light in blue ' +
      'and silver looping between them, motes of light',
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
  `crisp silhouette, ${CHROMA_GROUND('green')}. Rendered as a painted fantasy game UI ornament. ` +
  LEGAL;

const SEAL =
  `${REFS_ONLY} Paint a single victory seal for a game interface: a thick seal of dark bronze-gold ` +
  `wax with an irregular, dripped edge, impressed with two crossed swords inside a laurel wreath, ` +
  `two short silver-grey ribbon tails hanging beneath it. Centred, front-on, evenly lit, ` +
  `${CHROMA_GROUND('green')}. Rendered as a painted fantasy game UI ornament. ${LEGAL}`;

/**
 * Intent icons are drawn by hand as 24×24 SVG in design/art/codex-intent/, one solid
 * currentColor silhouette each: six glyphs read better at 16 px from a hand-placed path than from
 * any generated vector, and drawing them is how a curved arrow (the tap symbol's look) is kept out.
 */
const INTENTS = {
  attack: 'a longsword',
  block: 'a kite shield',
  cast: 'an open spellbook with sparkles',
  pass: 'an hourglass',
  mulligan: 'three blank cards fanned, with a straight arrow down',
  activate: 'an old key',
};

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
        prompt: framePrompt(land, weight),
        refs: [`codex-${land}-arena.png`, `codex-${land}-backdrop.png`],
        aspect: '1:1',
        chroma: chromaFor(land),
        alt: `${weight === 'hero' ? 'Ornate' : 'Slim'} ${MATERIAL[land].stuff} frame`,
      });
    }
  }
  for (const [key, p] of Object.entries(PERSONAS)) {
    list.push({
      id: `portrait-${key}`,
      set: 'portraits',
      prompt: portraitPrompt(p),
      refs: ['codex-plains-arena.png', 'codex-island-arena.png', 'codex-island-backdrop.png'],
      aspect: '3:4',
      chroma: 'green',
      alt: `Portrait of ${p.title}`,
    });
  }
  for (const [slug, s] of Object.entries(STARTERS)) {
    list.push({
      id: `emblem-${slug}`,
      set: 'emblems',
      prompt: emblemPrompt(s),
      refs: ['codex-island-backdrop.png', 'codex-mountain-backdrop.png', 'codex-plains-arena.png'],
      aspect: '1:1',
      alt: `Emblem of the ${s.name} starter deck: ${s.desc.split(',')[0]}`,
    });
  }
  for (const [rank, metal] of Object.entries(CRESTS)) {
    list.push({
      id: `crest-${rank}`,
      set: 'crests',
      prompt: crestPrompt(metal),
      refs: ['codex-sigils.png', 'codex-island-arena.png'],
      aspect: '1:1',
      chroma: 'green',
      alt: `${rank[0].toUpperCase()}${rank.slice(1)} rank crest`,
    });
  }
  list.push({
    id: 'seal',
    set: 'crests',
    prompt: SEAL,
    refs: ['codex-sigils.png', 'codex-island-arena.png'],
    aspect: '1:1',
    chroma: 'green',
    alt: 'Victory seal: crossed swords in a laurel wreath',
  });
  return list;
}

/**
 * Which candidate ships. Every rejected variant is in docs/design/assets.md with its reason.
 */
const PICKS = {
  'frame-panel-island': 'v2',
  'frame-hero-plains': 'v1',
  'frame-panel-plains': 'v2',
  'frame-hero-island': 'v1',
  'frame-hero-swamp': 'v1',
  'frame-panel-swamp': 'v1',
  'frame-hero-mountain': 'v1',
  'frame-panel-mountain': 'v1',
  'frame-hero-forest': 'v1',
  'frame-panel-forest': 'v2',
  'portrait-random': 'v1',
  'portrait-clef': 'v1',
  'portrait-policy': 'v1',
  'portrait-selfplay': 'v1',
  'portrait-llm': 'v1',
  'portrait-greedy': 'v1',
  'portrait-advisor': 'v1',
  'emblem-graveyard-gifts': 'v1',
  'emblem-morbid-machinations': 'v1',
  'emblem-reckless-raid': 'v1',
  'emblem-arcane-aerialists': 'v1',
  'emblem-might-of-the-legion': 'v1',
  'emblem-cat-attack': 'v1',
  'emblem-path-of-power': 'v1',
  'emblem-wondrous-wizardry': 'v3',
  'emblem-vampiric-hunger': 'v1',
  'emblem-learn-from-the-land': 'v1',
  'crest-bronze': 'v1',
  'crest-silver': 'v1',
  'crest-gold': 'v1',
  'crest-mythic': 'v1',
  'seal': 'v1',
};

// ---------------------------------------------------------------- generate

mkdirSync(CAND, { recursive: true });

function variants(id) {
  const re = new RegExp(`^${id}-v(\\d+)\\.(png|svg)$`);
  return readdirSync(CAND)
    .map((f) => re.exec(f))
    .filter(Boolean)
    .map((m) => Number(m[1]));
}

let provider = 'openrouter';
let fresh = false;

const references = new Map();
/** A golden frame as a 1600-wide JPEG: carries the style as well as the 2K PNG, at a tenth the size. */
function referenceJpeg(name) {
  if (!references.has(name)) {
    references.set(name, sharp(`${GOLDEN}${name}`).resize(1600).jpeg({ quality: 88 }).toBuffer());
  }
  return references.get(name);
}

const uploaded = new Map();
function falReference(name) {
  if (!uploaded.has(name)) {
    ensureKey();
    uploaded.set(
      name,
      referenceJpeg(name).then((jpg) => fal.storage.upload(new Blob([jpg], { type: 'image/jpeg' }))),
    );
  }
  return uploaded.get(name);
}

const claimed = new Map();
async function generateOne(a) {
  // The variant number is taken before the slow call, so two rerolls of one id in a run differ.
  const n = Math.max(0, ...variants(a.id), ...(claimed.get(a.id) ?? [])) + 1;
  claimed.set(a.id, [...(claimed.get(a.id) ?? []), n]);
  const label = `codex-${a.id}-v${n}`;
  const path = `${CAND}${a.id}-v${n}.png`;
  if (provider === 'fal') {
    const image_urls = await Promise.all(a.refs.map(falReference));
    const data = await call(
      MODELS.fal,
      { prompt: a.prompt, image_urls, aspect_ratio: a.aspect, resolution: '1K', output_format: 'png' },
      { label, usd: USD_PER_IMAGE, prompt: a.prompt },
    );
    const url = data.images?.[0]?.url;
    if (!url) throw new Error(`${label}: no image in ${JSON.stringify(data).slice(0, 200)}`);
    await download(url, path);
  } else {
    const images = await Promise.all(a.refs.map(referenceJpeg));
    const request = () =>
      callOpenRouterImage(
      MODELS.openrouter,
      {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: a.prompt },
              ...images.map((jpg) => ({
                type: 'image_url',
                image_url: { url: `data:image/jpeg;base64,${jpg.toString('base64')}` },
              })),
            ],
          },
        ],
        image_config: { aspect_ratio: a.aspect },
      },
      { label, usd: USD_PER_IMAGE, prompt: a.prompt },
    );
    // OpenRouter holds back an in-flight budget per request and answers 402 `in_flight_budget_
    // exhausted` while it is used up; that is not billed, so wait for the others and go again.
    let bytes;
    for (let tries = 0; !bytes; tries += 1) {
      try {
        bytes = await request();
      } catch (error) {
        if (tries >= 6 || !String(error.message).includes('in_flight_budget')) throw error;
        await new Promise((resolve) => setTimeout(resolve, 20_000));
      }
    }
    // Normalise whatever comes back (PNG, JPEG or WebP) to PNG, so `process` reads one format.
    await sharp(bytes).png().toFile(path);
  }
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
  console.log(`generating ${jobs.length} on ${provider}: ${jobs.map((a) => a.id).join(', ')}`);
  for (const r of await pool(jobs, provider === 'openrouter' ? 2 : 4, generateOne)) {
    if (r.ok) console.log(`  ${r.value}`);
    else console.error(`  FAILED ${r.item.id}:`, r.error);
  }
  console.log(`ledger total: $${spentUsd().toFixed(2)}`);
}

/** Reconcile: the key's own spend against what the ledger settled for OpenRouter calls. */
async function usage() {
  let ledger = 0;
  const settled = new Map();
  for (const line of readFileSync(LEDGER, 'utf8').split('\n').filter(Boolean)) {
    const r = JSON.parse(line);
    if (r.provider === 'openrouter' && r.phase === 'settle') settled.set(r.attempt, r.usd);
  }
  for (const usd of settled.values()) ledger += usd;
  console.log(`openrouter key usage: $${(await openRouterUsage()).toFixed(4)}`);
  console.log(`ledger, openrouter calls: $${ledger.toFixed(4)} over ${settled.size} calls`);
}

// ---------------------------------------------------------------- process

/**
 * Key the painted ground out. The model never paints a flat chroma screen: the ground drifts from
 * the asked-for green into white in a soft gradient. So the ground is found two ways and both are
 * taken: (1) a flood fill from the image border (and the centre, for frames) that walks any smooth
 * gradient but stops at a painted edge, and (2) every pixel whose hue is plainly the chroma colour,
 * which catches pockets the fill cannot reach (between filigree, under an arm). The subject's
 * boundary is feathered and the chroma's spill pulled out of it.
 */
async function chromaKey(path, chroma, { centre = false } = {}) {
  const { data, info } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const n = w * h;
  const hue = (i) => {
    const r = data[i * 3];
    const g = data[i * 3 + 1];
    const b = data[i * 3 + 2];
    return chroma === 'green'
      ? g > 90 && g > 1.35 * Math.max(r, b)
      : Math.min(r, b) > 90 && Math.min(r, b) > 1.35 * g;
  };
  // The fill may only walk ground-coloured pixels: the chroma at any lightness, or the near-white
  // it fades into. Without this it walks a painterly soft edge straight into a face.
  const groundish = (i) => {
    const r = data[i * 3];
    const g = data[i * 3 + 1];
    const b = data[i * 3 + 2];
    if (Math.min(r, g, b) > 225) return true;
    return chroma === 'green' ? g > 1.15 * Math.max(r, b) : Math.min(r, b) > 1.15 * g;
  };
  const step = (i, j) =>
    groundish(j) &&
    Math.abs(data[i * 3] - data[j * 3]) +
      Math.abs(data[i * 3 + 1] - data[j * 3 + 1]) +
      Math.abs(data[i * 3 + 2] - data[j * 3 + 2]) <
    18;
  const ground = new Uint8Array(n);
  const stack = [];
  const seed = (i) => {
    if (!ground[i]) {
      ground[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < w; x += 1) seed(x), seed((h - 1) * w + x);
  for (let y = 0; y < h; y += 1) seed(y * w), seed(y * w + w - 1);
  if (centre) seed((h >> 1) * w + (w >> 1));
  while (stack.length > 0) {
    const i = stack.pop();
    const x = i % w;
    for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
      if (j >= 0 && j < n && !ground[j] && step(i, j)) {
        ground[j] = 1;
        stack.push(j);
      }
    }
  }
  for (let i = 0; i < n; i += 1) if (hue(i)) ground[i] = 1;
  const out = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i += 1) {
    let r = data[i * 3];
    let g = data[i * 3 + 1];
    let b = data[i * 3 + 2];
    let a = ground[i] ? 0 : 255;
    if (!ground[i]) {
      const x = i % w;
      const edge = [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1].some(
        (j) => j >= 0 && j < n && ground[j],
      );
      if (edge) a = 140;
      // Despill: green may not exceed the other two channels on a subject painted on green; on
      // magenta only the boundary's pink fringe is pulled, since bronze and red are legitimately r-high.
      if (chroma === 'green') g = Math.min(g, Math.max(r, b) + 12);
      else if (edge && Math.min(r, b) > g + 20) b = Math.min(b, g + 12);
    }
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = a;
  }
  return sharp(out, { raw: { width: w, height: h, channels: 4 } });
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
    for (let i = 0; i < n / 2; i += 1) if (Math.abs(mass(i) - mid) > 0.03 * mid + 0.5) last = i;
    return last + 2;
  };
  // The band: the first opaque run down the middle column, past any feathered outer edge.
  let top = 0;
  while (top < h / 2 && alpha(Math.floor(w / 2), top) <= 0.5) top += 1;
  let band = 0;
  while (top + band < h / 2 && alpha(Math.floor(w / 2), top + band) > 0.5) band += 1;
  // Vines and the like can run the whole edge, so no point settles; a corner is capped at 30%
  // of the side, which leaves the middle 40% to stretch.
  const cap = (v, n) => Math.min(v, Math.floor(n * 0.3));
  return { x: cap(settle(colMass, w), w), y: cap(settle(rowMass, h), h), band: top + band };
}

/**
 * Flood-fill the flat ground out of an image from its border: every pixel connected to the edge
 * within `tolerance` of the ground colour (the border's median) goes transparent, with a one-pixel
 * feather on the boundary.
 */
/**
 * Cut a soft painted vignette out of the flat dark ground it dissolves into. The ground is the
 * border's median colour; a flood fill from the border takes every connected pixel near it, and
 * inside that region alpha ramps with the distance from the ground, so the dissolving edge stays a
 * soft fade. Dark parts of the subject that the fill does not reach stay opaque.
 */
async function cutGround(path, { reach = 50, soft = [18, 50] } = {}) {
  const { data, info } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const n = w * h;
  const border = [];
  for (let x = 0; x < w; x += 1) border.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y += 1) border.push(y * w, y * w + w - 1);
  const ground = [0, 1, 2].map((c) => {
    const v = border.map((i) => data[i * 3 + c]).sort((a, b) => a - b);
    return v[v.length >> 1];
  });
  const dist = (i) =>
    Math.hypot(data[i * 3] - ground[0], data[i * 3 + 1] - ground[1], data[i * 3 + 2] - ground[2]);
  const region = new Uint8Array(n);
  const stack = border.filter((i) => dist(i) < reach);
  for (const i of stack) region[i] = 1;
  while (stack.length > 0) {
    const i = stack.pop();
    const x = i % w;
    for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
      if (j >= 0 && j < n && !region[j] && dist(j) < reach) {
        region[j] = 1;
        stack.push(j);
      }
    }
  }
  const out = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i += 1) {
    data.copy(out, i * 4, i * 3, i * 3 + 3);
    const a = region[i] ? Math.max(0, Math.min(1, (dist(i) - soft[0]) / (soft[1] - soft[0]))) : 1;
    // Un-mix the ground from a half-faded pixel, so the fade has no charcoal halo.
    if (a > 0 && a < 1) {
      for (let c = 0; c < 3; c += 1) {
        const v = (data[i * 3 + c] - ground[c] * (1 - a)) / a;
        out[i * 4 + c] = Math.max(0, Math.min(255, Math.round(v)));
      }
    }
    out[i * 4 + 3] = Math.round(a * 255);
  }
  return sharp(out, { raw: { width: w, height: h, channels: 4 } });
}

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
      const avif = `backdrop-${land}-${width}.avif`;
      // The AVIF encode is most of process's minute; the source never changes, so `--fresh` redoes it.
      if (fresh || !existsSync(`${OUT}${avif}`)) {
        await webp(base.clone(), width === 1280 ? 72 : 76).toFile(`${OUT}${file}`);
        await base.clone().avif({ quality: 50, effort: 4 }).toFile(`${OUT}${avif}`);
      }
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
    const keyed = await chromaKey(`${CAND}${a.id}-${v}.png`, chromaFor(land), { centre: true });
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
      sharp(await (await chromaKey(`${CAND}${a.id}-${v}.png`, a.chroma)).png().toBuffer()).resize(
        288,
        384,
        { fit: 'cover', position: 'top' },
      ),
      84,
    ).toFile(`${OUT}${file}`);
    add({
      id: a.id,
      kind: 'portrait',
      pilot: a.id.slice('portrait-'.length),
      title: PERSONAS[a.id.slice('portrait-'.length)].title,
      ...fileInfo(file),
      width: 288,
      height: 384,
      transparent: true,
      label: `codex-${a.id}-${v}`,
      alt: a.alt,
    });
  }

  for (const a of all.filter((x) => x.set === 'emblems')) {
    const v = picked(a);
    if (!v) continue;
    const file = `${a.id}.webp`;
    // The Arena's campaign draws all ten on one route, inside its 400 KB of art: 128 px is 2x the
    // 4rem boss emblem (`.emblem` in components/arena/arena.css).
    // The painted charcoal ground is cut out so the vignette sits in the medallion, not as a
    // dark square inside it.
    const cut = await (await cutGround(`${CAND}${a.id}-${v}.png`)).png().toBuffer();
    // Alpha is most of the weight at this size; a soft painted fade needs little alpha precision.
    await sharp(cut).resize(128, 128).webp({ quality: 76, alphaQuality: 50, effort: 6 }).toFile(`${OUT}${file}`);
    add({
      id: a.id,
      kind: 'emblem',
      starter: a.id.slice('emblem-'.length),
      ...fileInfo(file),
      width: 128,
      height: 128,
      transparent: true,
      label: `codex-${a.id}-${v}`,
      alt: a.alt,
    });
  }

  for (const a of all.filter((x) => x.set === 'crests')) {
    const v = picked(a);
    if (!v) continue;
    const file = `${a.id}.webp`;
    const keyed = await (await chromaKey(`${CAND}${a.id}-${v}.png`, a.chroma)).png().toBuffer();
    const trimmed = await sharp(keyed).trim({ threshold: 1 }).toBuffer();
    await webp(
      // RankCrest and Seal draw at 2.25rem and 2.5rem: 96 px covers 2x with room to spare.
      sharp(trimmed).resize(96, 96, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }),
      86,
    ).toFile(`${OUT}${file}`);
    add({
      id: a.id,
      kind: a.id === 'seal' ? 'seal' : 'crest',
      ...(a.id === 'seal' ? {} : { rank: a.id.slice('crest-'.length) }),
      ...fileInfo(file),
      width: 96,
      height: 96,
      transparent: true,
      label: `codex-${a.id}-${v}`,
      alt: a.alt,
    });
  }

  for (const [intent, what] of Object.entries(INTENTS)) {
    const file = `intent-${intent}.svg`;
    copyFileSync(`${ROOT}design/art/codex-intent/${intent}.svg`, `${OUT}${file}`);
    add({
      id: `intent-${intent}`,
      kind: 'intent',
      intent,
      ...fileInfo(file),
      width: 24,
      height: 24,
      colour: 'currentColor',
      label: 'hand-drawn',
      source: `design/art/codex-intent/${intent}.svg`,
      alt: `${intent[0].toUpperCase()}${intent.slice(1)}: ${what}`,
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
    frames.push(await nineSlice(p(f), f.slice, 720, Math.max(300, f.slice.top * 2 + 60)));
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

const argv = process.argv.slice(2);
const at = argv.indexOf('--provider');
if (at >= 0) {
  provider = argv[at + 1];
  argv.splice(at, 2);
  if (!(provider in MODELS)) throw new Error(`--provider must be one of ${Object.keys(MODELS)}`);
}
if (argv.includes('--fresh')) {
  fresh = true;
  argv.splice(argv.indexOf('--fresh'), 1);
}
const [command, ...rest] = argv;
if (command === 'generate') await generate(rest);
else if (command === 'usage') await usage();
else if (command === 'process') await processAll();
else if (command === 'sheets') await sheets();
else {
  console.error(
    'usage: codex-assets.mjs [--provider openrouter|fal] generate [id|set ...] | usage | process | sheets',
  );
  process.exit(2);
}
