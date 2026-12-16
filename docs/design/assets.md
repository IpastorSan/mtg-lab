# Generated assets — log, prompts and spend

Every fal.ai call made for MTG-38. The machine-readable original is `design/ledger.jsonl`
(append-only, one `reserve` record written before each request and one `settle` after, so a
crash mid-flight still leaves the money accounted for).

## Spend

| | |
| --- | --- |
| **Budget cap** | **$8.00** (hard — `MAX_SPEND_USD` in `design/scripts/fal-lib.mjs` throws before exceeding it) |
| **Total spent** | **$1.10** |
| Calls | 22 (22 succeeded, 0 failed, 0 retried) |
| Model | `fal-ai/flux-pro/v1.1`, every call |
| Price | $0.04 per megapixel, rounded up to the next megapixel; every image here is ~1 MP, so **$0.04/image, logged at $0.05** so the ledger over-reports rather than under-reports |
| Kept | 9 of 22 (41%) |

### Why this model

Checked against the alternatives on fal at the time of the run:

| Model | Price | Verdict |
| --- | --- | --- |
| `fal-ai/flux-pro/v1.1` | $0.04/MP | **Chosen.** Strongest of the group on painterly composition and on holding a long materials-and-technique prompt without drifting to digital-airbrush. |
| `fal-ai/flux-pro/v1.1-ultra` | $0.06/image | Higher ceiling (4 MP) that nothing here needs — the largest asset ships at 1024px wide. |
| `fal-ai/flux/dev` | $0.025/MP | Cheaper, and the budget was never the binding constraint ($1.10 of $8). |
| `fal-ai/recraft-v3` | $0.04/image | `digital_illustration` is purpose-built for illustrative output, but the style presets pull toward clean vector-ish rendering, which is the opposite of granulating pigment. |

No model on fal advertises seamless tiling, so the parchment is made seamless mechanically
instead — see § Parchment below.

### Prompt rules

Every prompt describes **materials and technique only**. No artist names, no Wizards of the
Coast trademarks, no mana symbols, no card frames, no named characters or planes. See
`brief.md` § 0. Two fragments are shared by most prompts:

**`MEDIUM`** — "traditional watercolour and ink on cold-pressed cotton rag paper, loose
wet-in-wet washes, granulating pigment settling into the paper tooth, visible graphite
underdrawing, dry-brush edges, reserved white paper for highlights, muted earth palette with
one saturated jewel note, the look of a 1990s fantasy rulebook plate"

**`NEGATIVE`** — "no text, no letters, no numerals, no watermark, no signature, no logo, no
emblem, no heraldry, no game symbols, no card border, no frame, no people, no faces, no
creatures, no buildings, not digital painting, not airbrushed, not 3d render, not photographic"

## The calls

All at `image_size: square_hd` (1024×1024) or `landscape_16_9` (1024×576 as returned), `num_images: 1`,
`output_format: png`, `seed: 7800 + variant`.

| Label | Model | Result | Cost | Time (UTC) |
| ----- | ----- | ------ | ---- | ---------- |
| `parchment-v1` | fal-ai/flux-pro/v1.1 | ok | $0.05 | 16:43:38 |
| `parchment-v2` | fal-ai/flux-pro/v1.1 | ok · **kept** | $0.05 | 16:43:47 |
| `parchment-v3` | fal-ai/flux-pro/v1.1 | ok | $0.05 | 16:43:55 |
| `wash-plains-v1` | fal-ai/flux-pro/v1.1 | ok · **kept** | $0.05 | 16:44:07 |
| `wash-plains-v2` | fal-ai/flux-pro/v1.1 | ok | $0.05 | 16:44:15 |
| `wash-island-v1` | fal-ai/flux-pro/v1.1 | ok | $0.05 | 16:44:22 |
| `wash-island-v2` | fal-ai/flux-pro/v1.1 | ok · **kept** | $0.05 | 16:44:30 |
| `wash-swamp-v1` | fal-ai/flux-pro/v1.1 | ok · **kept** | $0.05 | 16:44:36 |
| `wash-swamp-v2` | fal-ai/flux-pro/v1.1 | ok | $0.05 | 16:44:46 |
| `wash-mountain-v1` | fal-ai/flux-pro/v1.1 | ok | $0.05 | 16:44:52 |
| `wash-mountain-v2` | fal-ai/flux-pro/v1.1 | ok · **kept** | $0.05 | 16:44:58 |
| `wash-forest-v1` | fal-ai/flux-pro/v1.1 | ok | $0.05 | 16:45:02 |
| `wash-forest-v2` | fal-ai/flux-pro/v1.1 | ok · **kept** | $0.05 | 16:45:10 |
| `empty-deck-v1` | fal-ai/flux-pro/v1.1 | ok | $0.05 | 16:45:16 |
| `empty-deck-v2` | fal-ai/flux-pro/v1.1 | ok | $0.05 | 16:45:23 |
| `empty-deck-v3` | fal-ai/flux-pro/v1.1 | ok · **kept** | $0.05 | 16:45:33 |
| `hero-v1` | fal-ai/flux-pro/v1.1 | ok | $0.05 | 16:45:43 |
| `hero-v2` | fal-ai/flux-pro/v1.1 | ok | $0.05 | 16:45:50 |
| `hero-v3` | fal-ai/flux-pro/v1.1 | ok · **kept** | $0.05 | 16:46:01 |
| `mark-v1` | fal-ai/flux-pro/v1.1 | ok | $0.05 | 16:46:08 |
| `mark-v2` | fal-ai/flux-pro/v1.1 | ok | $0.05 | 16:46:15 |
| `mark-v3` | fal-ai/flux-pro/v1.1 | ok · **kept** | $0.05 | 16:46:21 |
| | | | **$1.10** | |

Rejected variants are not committed (`design/candidates/` is gitignored, ~40 MB of PNG); the
full prompts below plus the seeds reproduce any of them.

## Prompts, and why each pick won

### Parchment — `parchment.webp` (from `parchment-v2`, seed 7802)

> A blank sheet of aged cold-pressed cotton rag paper shot flat from directly above under even
> diffuse light. Cool bone-grey stock with a faint olive cast, fine cold-press tooth, scattered
> foxing specks, one barely-there dilute raw umber wash drifting across it, a few soft fibre
> flecks. Absolutely flat and even edge to edge: no vignette, no shadow, no border, no deckle,
> no curl, no objects on the paper. A continuous all-over surface texture that could repeat.
> `NEGATIVE`

**Why v2.** v1 came back as a smooth gradient with no tooth at all; v3 had a heavy torn deckle
on all four edges. v2 is the only one with real cold-press tooth *and* the foxing specks that
make it read as stock rather than as noise.

**Decision: one texture, tinted — not five.** The brief allowed five tinted parchments. One
greyscale texture, tinted per theme by the `--background` underneath it, is better here and
not just cheaper: the whole direction is "one paper, five lights" (`brief.md` § 2), and five
separately-generated papers would be five *materials*, which contradicts it. It is also 158 KB
once instead of ~800 KB five times, and re-tinting is free when a palette moves.

**Post-processing** (`design/scripts/process.mjs`), because no text-to-image model produces a
seamless tile:

1. centre-crop 624×624 to get inside the generated sheet's vignette, resize to 512;
2. greyscale, then **high-pass**: subtract a 6px blur and amplify the residual ×3. This strips
   the low-frequency corner-to-corner gradient and leaves only the tooth and the specks —
   necessary, because mirroring a gradient produces visible diamond banding;
3. **4-way mirror** into a 1024×1024 tile, which makes the seam exact by construction.
   Mirroring is normally a giveaway, but at 5% opacity under `multiply` the symmetry is
   invisible;
4. WebP q55 — grain is high-frequency noise and is exactly what a codec spends bits on; at
   this opacity the quality can go low. 158 KB.

### Five land washes — `wash-*.webp`

All five share a shape: *"An abstract watercolour {landscape} with no subject in it: …"*, a
named pigment list, then `MEDIUM` + `NEGATIVE`. "With no subject in it" and the `NEGATIVE`
list are doing the legal work — they keep figures, structures and heraldry out.

| Asset | Pigments named in the prompt | Scene | Kept |
| ----- | ---------------------------- | ----- | ---- |
| `wash-plains` | yellow ochre, raw sienna, warm grey, a glint of burnished gold | open plateau of wheat-gold grass, chalk-white midday sky, one limestone ridge, heat haze | v1 — v2 was a flat field with no depth and no reserved sky |
| `wash-island` | Payne's grey, ultramarine, pale viridian, cool bone, a glint of lapis | cold overcast sea meeting low grey cliffs, spray, drifting mist, rain squall | v2 — v1 rendered photoreal; v2 kept the torn paper edge and the wet-in-wet sky |
| `wash-swamp` | raw umber, sepia, bitumen black, dead olive, one bone-white highlight | black still water, drowned bare trees as ink strokes, ochre murk, low mist, night | v1 — the ochre light on black water is the whole Swamp palette in one image |
| `wash-mountain` | burnt sienna, Indian red, warm ash grey, a glint of cinnabar | bare red rock and scree at dusk, ash haze, an ember glow low in the valley | v2 — v1 put a literal sun in the frame; v2 has the dry-brush scrape and a torn edge |
| `wash-forest` | sap green, raw umber, dead olive, a glint of amber resin | old forest floor in deep green shade, ferns and moss, one shaft of light | v2 — same reason: the visible paper edge |

Four of the five picks show a torn watercolour boundary at the frame edge, which is the same
gesture as the identity wash (`brief.md` § 6). That was not planned; it is why they were
picked once it showed up.

These are also the **source of the palettes**: each theme's hex values were read off its wash
and then adjusted until every pair cleared 4.5:1.

### Empty state — `empty-deck.webp` (from `empty-deck-v3`, seed 7803)

> A small empty wooden deck box on a bare table, lid tipped open, worn felt lining, nothing
> inside it, seen three-quarters from above. Drawn small and centred with a great deal of blank
> paper all around it. Raw umber and warm grey washes over a light ink line, one faded
> blue-green note on the felt. `MEDIUM`. `NEGATIVE`

**Why v3.** v1 and v2 both painted a heavy cast shadow that anchored the box to a surface;
v3 floats on bare paper, which is what an empty state should do. In the preview it gets a
radial mask so it dissolves into the page rather than reading as a pasted rectangle in the
dark themes.

### Catalogue hero — `hero-catalogue.webp` (from `hero-v3`, seed 7803)

> A scholar's worktable seen from directly above, sparsely arranged across a wide shallow band:
> a fan of **blank unprinted rag-paper cards**, a glass inkwell, a dip pen resting on its nib,
> a brass loupe, a folded contour map with its corner turned up, two pressed leaves. The right
> half of the table is bare. Raw umber, yellow ochre, Payne's grey and brass, over a confident
> ink line. `MEDIUM`. `NEGATIVE`

"Blank unprinted rag-paper cards" is deliberate: a hero showing *card faces* would be a card
frame reproduction. Blank cards say "a place where cards get made" without drawing one.

**Why v3.** All three worked; v3 has the largest uninterrupted light area, which is where the
headline goes, and it keeps its objects at the edges rather than under the type.

### Mark — `mark-512.webp`, `mark-64.png` (from `mark-v3`, seed 7803)

> A single dip pen nib, seen straight on, drawn as one bold dark sepia ink silhouette with one
> flat ochre watercolour wash bleeding out behind it and past its edge. Very simple, very high
> contrast, thick shapes, centred on blank paper with wide margins, still readable shrunk to a
> thumbnail. `MEDIUM`. `NEGATIVE`

A nib, because this is a place where decks get written down — and because a nib is nobody's
trademark. **Why v3**: v1 lost the nib inside the wash; v2 drew the whole pen at an angle, so
the recognisable shape got small. v3 is a bold vertical silhouette that survives to 64px.
Cropped to the nib and its wash, then 512 (WebP) and 64 (palette PNG, 4 KB — the favicon).

## Reproducing

```bash
mkdir -p /tmp/falgen && cd /tmp/falgen && npm i @fal-ai/client sharp
ln -s /tmp/falgen/node_modules design/scripts/node_modules   # gitignored
mise exec -- node design/scripts/generate.mjs [label ...]     # spends money, capped at $8
mise exec -- node design/scripts/process.mjs                  # candidates -> design/art/
```

`FAL_KEY` is read at runtime from `~/Work/moveseventyeight/prototypes/video-generation/.env`.
It is never copied into this repo, never written to the ledger, and never committed.

---

# MTG-59 — the Planar Codex art set (2026-12-16)

The game-UI art under `apps/web/public/art/codex/`, made by `design/scripts/codex-assets.mjs`
from the golden frames approved for the Planar Codex direction. `docs/design/art-bible.md` has the
prompts, the materials per land and the review checklist; `manifest.json` beside the assets lists
every shipped file with its size, slice widths, ledger label and alt text.

## Spend

| | |
| --- | --- |
| **Budget cap** | **$30.00** on the ledger (`MAX_SPEND_USD`); **$12** of measured OpenRouter spend for the first OpenRouter round, **$8** for the second |
| Ledger total before MTG-59 | $3.83 (MTG-38 art $1.10, concept frames $2.73) |
| **Spent by MTG-59** | **$5.39**, all on OpenRouter, 38 images at $0.14–0.15 each |
| Round 1 (frames, five portraits) | $2.69 measured: key `usage` $3.2504 → $5.9411 |
| Round 2 (two portraits, emblems, crests, seal) | $2.41 measured: key `usage` $5.9411 → $8.3548 (read again after the ~30 s lag; the first read said $7.93) |
| Round 3 (Wondrous Wizardry repainted) | $0.28 measured: key `usage` $8.3548 → $8.6394, cap $1 |
| **Ledger total** | **$9.22** |
| Measured vs ledger | the same to the cent in every round: the settle records carry each response's `usage.cost` |

**fal** was locked before the first call (`403 User is locked. Reason: Exhausted balance`):
nothing billed, nothing on the ledger. Generation moved to the same model on OpenRouter,
`google/gemini-3-pro-image`; `--provider fal` keeps the old route.

**OpenRouter** then ran out too: the account (not the key) is down to $0.74 of credit, and image
output needs at least $1 (`402 This request requires at least $1.00 in balance for image or video
output`). Every 402 settled at $0. After the top-up, round 2 generated the rest, every pick a
first variant.

## What shipped, and how

| Set | Files | Source | Cost |
| --- | --- | --- | --- |
| Backdrops | `backdrop-<land>-{2560,1280}.{webp,avif}` × 5 | golden `codex-<land>-backdrop.png`, cropped | $0 |
| Sigils | `sigil-<w\|u\|b\|r\|g>.webp` | golden `codex-sigils.png`, cut out locally | $0 |
| Intent icons | `intent-<attack\|block\|cast\|pass\|mulligan\|activate>.svg` | hand-drawn, `design/art/codex-intent/` | $0 |
| Frames | `frame-<hero\|panel>-<land>.webp` × 10 | Nano Banana Pro on OpenRouter, keyed, mirrored | $1.97 (14 images) |
| Portraits | `portrait-<random\|clef\|policy\|selfplay\|llm>.webp` | the same, keyed off green | $0.72 (5 images) |
| Portraits | `portrait-greedy`, `portrait-advisor` | the same | $0.29 (2 images) |
| Emblems | `emblem-<starter>.webp` × 10, 128 px | the same, dark ground cut out locally | $1.42 (10 images) + $0.28 (two repaints) |
| Crests and seal | `crest-<bronze\|silver\|gold\|mythic>.webp`, `seal.webp`, 96 px | the same, keyed off green | $0.71 (5 images) |

The 1280 backdrops weigh 70–112 KB as WebP and 56–78 KB as AVIF, well inside the 250 KB route
budget; the script refuses to write a manifest with a 1280 backdrop over it. Frames are 15–46 KB,
portraits 19–29 KB, emblems 6–12 KB (transparent), crests and the seal 4–6 KB.

Picks: every frame and portrait is the variant named in `PICKS` in the script — v1 except
`frame-panel-plains` (v2), `frame-panel-island` (v2) and `frame-panel-forest` (v2).

## Rejects

| What | Why | Cost |
| --- | --- | --- |
| Backdrop crop `{left: 112, top: 57, width: 2528, height: 1422}` | The right edge stopped at x = 2640, past where the painted signatures start; their tails were still in the lower-right corner of four of the five at full size. Replaced by a crop that stops above them (y < 1404) and keeps the whole dome. | $0 |
| First mulligan icon | The two back cards were almost hidden behind the front one and the arrow touched them; refanned at ±24° with the arrow clear. | $0 |
| `frame-panel-island-v1` | A first-prompt test: a thin plain frame floating in a white-to-green gradient, not touching the edges, almost no ornament. The prompt then asked for a bevelled band with metal inlay lines and corner ornament reaching along the sides. | $0.14 |
| `frame-panel-forest-v1` | Painted the observatory's orrery inside the frame (taken from the reference backdrop) instead of an empty centre. | $0.14 |
| `frame-panel-plains-v1`, `frame-hero-plains-v2` | Not rejected on § 0: duplicates from a rerun of the whole set after the first run's 402s. The other variant of each was the better one (v1's panel did not reach the canvas edge). | $0.28 |
| First portrait key | The gradient flood fill walked along soft painted edges into the faces and robes (dark holes in four of five busts). The fill may now only cross ground-coloured pixels; frames re-keyed identically but for one, hero-swamp, which lost a few stray pixels. | $0 |

Every shipped image was reviewed against `brief.md` § 0: no circular coloured icon, none of the
five mana motifs (the island hero frame's sapphires are small ovals set in filigree, the Oracle's
robe has crescent moons, neither a sign for a colour), no logo or Wizards mark, no signature or
watermark (the backdrops checked at full size in the corner where the model signs), no lettering
(the Scholar's and the Apprentice's books are blank), no franchise character.

Round 2's only reject came later, in review on main: `emblem-wondrous-wizardry-v1`, a young
dark-haired wizard in robes throwing lightning between flying books, read as a famous boy wizard,
and § 0 bars recognisable characters. Round 3 repainted it as an object scene: `-v2` was an
astrolabe among open books, but the astrolabe's rim carried letter-like glyphs and the pages
scribbled lines of pseudo-text, so it was rejected too; `-v3` (rings engraved with plain lines,
pages blank) ships. Round 2's other judgement calls: the Deckwright's fanned cards are blank parchment
with no frame or markings; Arcane Aerialists has a small moon in its night sky, a scene and not
a sign for a colour; Morbid Machinations has fungus and leaves where the Black–Green theme might
have drawn a skull; Vampiric Hunger's noble is the generic folkloric vampire, not a named
character; the seal is round, as seals are, but bronze and ribboned, not a coloured cost icon;
the mythic crest is violet and teal, not a mythic rarity symbol's orange.

## Reproducing

```bash
ln -s /tmp/falgen/node_modules design/scripts/node_modules        # @fal-ai/client + sharp, gitignored
mise exec -- node design/scripts/codex-assets.mjs generate [id|set ...]   # OpenRouter; --provider fal
mise exec -- node design/scripts/codex-assets.mjs usage                   # key spend vs the ledger
mise exec -- node design/scripts/codex-assets.mjs process                 # picks -> public/art/codex
mise exec -- node design/scripts/codex-assets.mjs sheets                  # screenshots/v2/art-*.jpg
```
