/**
 * Planar Codex, one theme per colour (2026-12-16): the observatory backdrop re-set in each land
 * (edited from the blue concept so the orrery and arches stay the same building), one Arena mock
 * per colour with the corner theme picker, and a sheet of our own colour sigils. Throwaway comps
 * for choosing; they go to design/candidates/concepts/ (gitignored).
 *
 *   node design/scripts/concepts-lands.mjs [plains island swamp mountain forest sigils]
 *
 * Spend runs through fal-lib.mjs (ledger + $8 cap). Prompt rules as in brief.md § 0. The sigils
 * are deliberately faceted gems with distinct cuts: not circles, and none of the five motifs the
 * mana symbols use (sun, drop, skull, flame, tree).
 */
import { readFileSync } from 'node:fs';
import { fal } from '@fal-ai/client';
import { call, download, spentUsd } from './fal-lib.mjs';

const OUT = new URL('../candidates/concepts/', import.meta.url).pathname;
const EDIT = 'fal-ai/nano-banana-pro/edit';
const T2I = 'fal-ai/nano-banana-pro';
const USD = 0.15;

const LEGAL =
  'No logos, no trademarks, no circular coloured cost icons, no sun, water-drop, skull, flame or ' +
  'tree icons, no playing-card frames, no watermark, no signature, no text in the painting.';

const SIGILS =
  'five faceted gemstones set in thin silver mounts, each a different cut: a pearl-white hexagonal ' +
  'crystal (White), a sapphire oval cabochon (Blue), an onyx shield-cut stone (Black), a ruby ' +
  'trillion triangle (Red), an emerald rectangular step-cut (Green)';

const LANDS = {
  plains: {
    name: 'White',
    scene:
      'set on a high plateau of endless golden grassland at bright morning, white marble and gold ' +
      'filigree instead of grey stone, a pale blue sky with towering sunlit clouds, warm white light, ' +
      'wind through the grass, a few white standing stones in the distance',
    ui: 'ivory marble panels with gold filigree, warm daylight, pearl-white accent glow',
  },
  island: {
    name: 'Blue',
    scene:
      'set on a sea cliff at night above a vast calm ocean, moonlight on the water, sea spray and mist, ' +
      'silver filigree on the stone, small rocky islets on the horizon, cool blue light',
    ui: 'dark slate and silver filigree, moonlit blue glass panels, sapphire accent glow',
  },
  swamp: {
    name: 'Black',
    scene:
      'half-drowned in a black swamp at midnight, still dark water reflecting the orrery, dead ' +
      'twisted trees hung with moss, bone-white roots, low green-violet mist, a sickly violet moon, ' +
      'obsidian stone',
    ui: 'obsidian and bone panels, violet-black glass, dim violet witchlight accent glow',
  },
  mountain: {
    name: 'Red',
    scene:
      'perched among jagged volcanic peaks at dusk, red rock and black basalt, rivers of lava far ' +
      'below, ash clouds lit orange from beneath, drifting embers, bronze instead of brass',
    ui: 'black basalt and bronze panels, ember-lit glass, ruby accent glow',
  },
  forest: {
    name: 'Green',
    scene:
      'swallowed by an ancient forest of colossal trees, roots and vines wrapped around the arches and ' +
      'the orrery, moss on every stone, ferns on the floor, shafts of emerald and gold light through a ' +
      'high canopy at twilight, fireflies',
    ui: 'mossy stone and dark wood panels with bronze vines, green-lit glass, emerald accent glow',
  },
};

const backdropPrompt = (l) =>
  `Repaint this exact scene so it belongs to a different land: keep the same ruined circular ` +
  `observatory, the same arches and the same great orrery at the centre, the same camera and ` +
  `composition, but ${l.scene}. Classic fantasy card-game illustration, oil and gouache on board, ` +
  `visible brushwork, glazed layers, atmospheric perspective, no people. ${LEGAL}`;

const mockPrompt = (l) =>
  `A polished, high-fidelity desktop web app screenshot, 16:9, of a fantasy card-game companion ` +
  `dashboard styled like a premium RPG interface, art direction "Planar Codex", ${l.name} theme: ` +
  `${l.ui}. Behind the panels, darkened and softly blurred, a painted observatory ${l.scene}. ` +
  `Top bar: small plain wordmark "mtg-lab" (no emblem) and tabs "Catalogue", "Decks", "Chat", ` +
  `"Arena", "Replays". The screen is the "Arena": on the left three AI opponents as RPG character ` +
  `sheets, each with a painted bust portrait in an ornate frame, a name ("Greedy", "Random", ` +
  `"Clef"), a rank crest and stat bars "Win rate", "Games", "Cost per game". In the centre a large ` +
  `clean 3 by 3 win-rate heatmap (77.0%, 20.3%, 67.2%, 22.8%, —, 28.1%, 21.7%, 67.2%, —) inside an ` +
  `ornate panel titled "Pilot Duels". On the right a ladder titled "Ladder" listing "Greedy", "Clef", ` +
  `"Random" with ratings. In the lower-right corner of the screen a small floating theme picker: ` +
  `${SIGILS}, the ${l.name} one raised and glowing as the active choice. Data text crisp on calm ` +
  `flat panel interiors; ornament only on borders and backdrop. ${LEGAL}`;

const SIGIL_SHEET =
  `A clean UI asset sheet on a plain dark slate background: ${SIGILS}, laid out in a row, large, ` +
  `front-on, evenly lit, each with its colour name written small beneath it in an elegant serif ` +
  `("White", "Blue", "Black", "Red", "Green"). Below the row, the same five as a compact floating ` +
  `pill-shaped picker widget in dark glass with silver edging, the Blue gem raised and glowing. ` +
  `Painterly fantasy game UI rendering. ${LEGAL}`;

fal.config({ credentials: process.env.FAL_KEY });
const reference = await fal.storage.upload(
  new Blob([readFileSync(`${OUT}concept-codex-backdrop.png`)], { type: 'image/png' }),
);

const wanted = process.argv.slice(2);
const jobs = [];
for (const [land, l] of Object.entries(LANDS)) {
  if (wanted.length > 0 && !wanted.includes(land)) continue;
  jobs.push({
    label: `codex-${land}-backdrop`,
    model: EDIT,
    prompt: backdropPrompt(l),
    input: {
      prompt: backdropPrompt(l),
      image_urls: [reference],
      aspect_ratio: '16:9',
      resolution: '2K',
      output_format: 'png',
    },
  });
  jobs.push({
    label: `codex-${land}-arena`,
    model: T2I,
    prompt: mockPrompt(l),
    input: { prompt: mockPrompt(l), aspect_ratio: '16:9', resolution: '2K', output_format: 'png' },
  });
}
if (wanted.length === 0 || wanted.includes('sigils')) {
  jobs.push({
    label: 'codex-sigils',
    model: T2I,
    prompt: SIGIL_SHEET,
    input: { prompt: SIGIL_SHEET, aspect_ratio: '16:9', resolution: '2K', output_format: 'png' },
  });
}

const results = await Promise.allSettled(
  jobs.map(async (j) => {
    const data = await call(j.model, j.input, { label: j.label, usd: USD, prompt: j.prompt });
    const url = data.images?.[0]?.url;
    if (!url) throw new Error(`${j.label}: no image in ${JSON.stringify(data).slice(0, 200)}`);
    const bytes = await download(url, `${OUT}${j.label}.png`);
    console.log(`${j.label}: ${Math.round(bytes / 1024)} KB`);
  }),
);
for (const r of results) if (r.status === 'rejected') console.error('failed:', r.reason?.message ?? r.reason);
console.log(`ledger total: $${spentUsd().toFixed(2)}`);
