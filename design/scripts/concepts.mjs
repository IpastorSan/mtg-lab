/**
 * Concept key frames for the game-style UI redesign (2026-12-16): three art directions, each a
 * painted backdrop and two mock-ups of the pilot "Arena" screen. Throwaway comps for choosing a
 * direction, not shipped assets; they go to design/candidates/concepts/ (gitignored).
 *
 *   NODE_PATH=<scratch>/node_modules node design/scripts/concepts.mjs [direction ...]
 *
 * Spend runs through fal-lib.mjs (ledger + $8 cap). Prompt rules as in brief.md § 0: no Wizards
 * trademarks, no mana symbols, no card frames, no named characters or planes, no artist names.
 */
import { call, download, spentUsd } from './fal-lib.mjs';

const OUT = new URL('../candidates/concepts/', import.meta.url).pathname;

const LEGAL =
  'No logos, no trademarks, no game symbols, no circular coloured cost icons, no playing-card frames, ' +
  'no watermark, no signature.';

const MOCK = (look) =>
  `A polished, high-fidelity desktop web app screenshot, 16:9, of a fantasy card-game companion ` +
  `dashboard styled like a premium RPG interface. ${look} ` +
  `Top bar with the small wordmark "mtg-lab" and tabs "Catalogue", "Decks", "Chat", "Arena", "Replays". ` +
  `The screen is the "Arena": on the left, three AI opponents shown as RPG character sheets, each with a ` +
  `painted bust portrait in an ornate frame, a name ("Greedy", "Random", "Clef"), a level badge and ` +
  `stat bars labelled "Win rate", "Decisions", "Cost". In the centre a large clean win-rate grid ` +
  `(3 by 3 heatmap cells with percentages like 77.0%, 20.3%, 67.2%) inside an ornate panel titled ` +
  `"Pilot Duels". On the right a ladder ranking list with ranks 1 to 3 and small trophy icons. ` +
  `Data text is crisp, readable, laid on calm flat panel interiors; ornament lives only on panel ` +
  `borders and the backdrop. Colour identity is shown with small faceted gemstones in white, blue, ` +
  `black, red and green. ${LEGAL}`;

const DIRECTIONS = {
  wartable: {
    look:
      'Art direction "War Table": a candle-lit command tent at night, dark oiled oak, hammered brass ' +
      'corner fittings, worn oxblood leather panels with stitched edges, aged parchment insets, ' +
      'warm amber light, deep shadows.',
    backdrop:
      'A wide painted fantasy scene: a war table in a candle-lit command tent at night, campaign maps, ' +
      'brass instruments, carved wooden figures, a sword laid across the table, warm amber candlelight ' +
      'against deep blue shadow, oil paint on gessoed board, visible brushwork, glazed layers, ' +
      'chiaroscuro, classic 1990s fantasy illustration plate, no people.',
  },
  codex: {
    look:
      'Art direction "Planar Codex": an arcane observatory, dark slate stone, fine silver filigree ' +
      'borders, faint glowing runes, cool moonlit blues with one jewel accent colour, subtle starfield ' +
      'behind translucent dark glass panels.',
    backdrop:
      'A wide painted fantasy scene: the interior of a ruined arcane observatory open to a vast night ' +
      'sky, floating stone fragments, a great orrery of brass rings, five distant lights in white, blue, ' +
      'violet, red and green over a misty valley, gouache and oil, soft atmospheric perspective, ' +
      'luminous glazing, classic fantasy illustration plate, no people.',
  },
  journal: {
    look:
      'Art direction "Expedition Journal": a light, illuminated adventurer\'s journal, warm parchment ' +
      'pages, watercolour and ink, hand-inked borders with small gilded vine illuminations, wax seals ' +
      'for badges, a painted map vignette in the header.',
    backdrop:
      'A wide painted fantasy scene: an explorer\'s map of an unnamed land with mountains, forest, ' +
      'swamp, coastline and plains, drawn in sepia ink and watercolour on aged parchment, compass rose ' +
      'without letters, small painted vignettes at the corners, granulating pigment, gilded highlights, ' +
      'no text, no people.',
  },
};

const BACKDROP_MODEL = 'fal-ai/flux-2-pro';
const MOCK_MODEL = 'fal-ai/nano-banana-pro';

const wanted = process.argv.slice(2);
for (const [name, d] of Object.entries(DIRECTIONS)) {
  if (wanted.length > 0 && !wanted.includes(name)) continue;
  const jobs = [
    {
      label: `concept-${name}-backdrop`,
      model: BACKDROP_MODEL,
      usd: 0.06,
      prompt: d.backdrop,
      input: { prompt: d.backdrop, image_size: 'landscape_16_9', seed: 7801, output_format: 'png' },
    },
    ...[1, 2].map((v) => ({
      label: `concept-${name}-arena-v${v}`,
      model: MOCK_MODEL,
      usd: 0.15,
      prompt: MOCK(d.look),
      input: { prompt: MOCK(d.look), aspect_ratio: '16:9', resolution: '2K', num_images: 1, output_format: 'png' },
    })),
  ];
  await Promise.all(
    jobs.map(async (j) => {
      const data = await call(j.model, j.input, { label: j.label, usd: j.usd, prompt: j.prompt });
      const url = data.images?.[0]?.url;
      if (!url) throw new Error(`${j.label}: no image in ${JSON.stringify(data).slice(0, 200)}`);
      const bytes = await download(url, `${OUT}${j.label}.png`);
      console.log(`${j.label}: ${Math.round(bytes / 1024)} KB`);
    }),
  );
}
console.log(`ledger total: $${spentUsd().toFixed(2)}`);
