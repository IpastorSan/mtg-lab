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
| **Budget cap** | **$30.00** (`MAX_SPEND_USD`, raised for the build) |
| Ledger total before MTG-59 | $3.83 (MTG-38 art $1.10, concept frames $2.73) |
| **Spent by MTG-59** | **$0.00** |
| **Ledger total** | **$3.83** |

The fal account's balance ran out before the first MTG-59 call: the upload of the first reference
came back `403 User is locked. Reason: Exhausted balance`. Nothing was billed and nothing reached
the ledger (an upload is not a `call()`). The sets that need generation wait on a top-up; the
estimate for them is about $6 at one variant each, $10–12 with rerolls.

## What shipped, and how

| Set | Files | Source | Cost |
| --- | --- | --- | --- |
| Backdrops | `backdrop-<land>-{2560,1280}.{webp,avif}` × 5 | golden `codex-<land>-backdrop.png`, cropped | $0 |
| Sigils | `sigil-<w\|u\|b\|r\|g>.webp` | golden `codex-sigils.png`, cut out locally | $0 |
| Intent icons | `intent-<attack\|block\|cast\|pass\|mulligan\|activate>.svg` | hand-drawn, `design/art/codex-intent/` | $0 |
| Frames, portraits, emblems, crests, seal | — | Nano Banana Pro edit with golden references | waiting on the fal top-up |

The 1280 backdrops weigh 70–112 KB as WebP and 56–78 KB as AVIF, well inside the 250 KB route
budget; the script refuses to write a manifest with a 1280 backdrop over it.

## Rejects

| What | Why | Cost |
| --- | --- | --- |
| Backdrop crop `{left: 112, top: 57, width: 2528, height: 1422}` | The right edge stopped at x = 2640, past where the painted signatures start; their tails were still in the lower-right corner of four of the five at full size. Replaced by a crop that stops above them (y < 1404) and keeps the whole dome. | $0 |
| First mulligan icon | The two back cards were almost hidden behind the front one and the arrow touched them; refanned at ±24° with the arrow clear. | $0 |
| Recraft background removal for the sigils | Not needed: the sheet's ground is flat and every gem has a silver rim, so a flood fill cuts them cleanly. | $0 |

Every shipped image was reviewed against `brief.md` § 0: no circular coloured icon, none of the
five mana motifs, no logo or Wizards mark, no signature or watermark (the backdrops checked at full
size in the corner where the model signs), no lettering, no franchise character.

## Reproducing

```bash
ln -s /tmp/falgen/node_modules design/scripts/node_modules        # @fal-ai/client + sharp, gitignored
mise exec -- node design/scripts/codex-assets.mjs generate [id|set ...]   # spends, capped at $30
mise exec -- node design/scripts/codex-assets.mjs process                 # picks -> public/art/codex
mise exec -- node design/scripts/codex-assets.mjs sheets                  # screenshots/v2/art-*.jpg
```
