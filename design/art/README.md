# design/art — provenance and licence

Nine assets, all generated for mtg-lab and all post-processed here. Nothing in this directory
was taken from a Magic card, a Wizards of the Coast product, Scryfall, or any third party.

## Files

| File | Source candidate | Size | Role |
| ---- | ---------------- | ---- | ---- |
| `parchment.webp` | `parchment-v2` | 1024×1024, 158 KB | The one paper grain. Greyscale and seamless; the hue comes from the theme's `--background` underneath. Drawn as a fixed `body::before` at `opacity: var(--paper-opacity)` (0.05–0.08) with `mix-blend-mode: multiply`. Also used as the `mask-image` that gives the identity wash and the identity chips their ragged edge. |
| `wash-plains.webp` | `wash-plains-v1` | 1024×576, 69 KB | Plains theme banner — wheat-gold plateau, midday. |
| `wash-island.webp` | `wash-island-v2` | 1024×576, 80 KB | Island theme banner — cold sea and cliffs, overcast morning. |
| `wash-swamp.webp` | `wash-swamp-v1` | 1024×576, 98 KB | Swamp theme banner — black water and drowned trees, night. |
| `wash-mountain.webp` | `wash-mountain-v2` | 1024×576, 119 KB | Mountain theme banner — red rock and scree, dusk. |
| `wash-forest.webp` | `wash-forest-v2` | 1024×576, 152 KB | Forest theme banner — forest floor in deep shade. |
| `hero-catalogue.webp` | `hero-v3` | 1024×576, 102 KB | Catalogue hero plate. A scholar's table with **blank, unprinted** cards. |
| `empty-deck.webp` | `empty-deck-v3` | 800×800, 112 KB | Empty-deck state. |
| `mark-512.webp` | `mark-v3` | 512×512, 26 KB | The mark: a dip pen nib on an ochre wash. |
| `mark-64.png` | `mark-v3` | 64×64, 4 KB | The same mark as the favicon (palette PNG). |

Total 920 KB.

## Provenance

- **Generator**: fal.ai, model `fal-ai/flux-pro/v1.1` (FLUX.1 [pro] 1.1, Black Forest Labs,
  served by fal), 22 generations, $1.10 total against an $8 cap.
- **Prompts**: every prompt, seed, cost and pick rationale is in `docs/design/assets.md`. The
  append-only spend ledger is `design/ledger.jsonl`.
- **Post-processing**: `design/scripts/process.mjs` (sharp) — centre-cropping, the parchment
  high-pass and 4-way mirror that makes it tile, resizing, and WebP encoding.
- **Rejected variants** are not committed (`design/candidates/`, gitignored). The prompts plus
  the recorded seeds reproduce them.

## Licence

**Generated images.** Under fal.ai's terms of service the account that generates an image owns
the output and may use it commercially; FLUX.1 [pro] is served under a commercial licence that
covers generated outputs. These files are therefore part of this repository and carry the
repository's licence. They may be re-generated from the prompts in `assets.md` at any time.

**Third-party content.** There is none. Specifically:

- No Wizards of the Coast trademarks, logos, mana symbols, card frames, set symbols, rarity
  gems, named characters, planes or set names appear in any prompt or any image here.
- No living artist's name appears in any prompt. Prompts describe materials and technique
  only — wet-in-wet washes, granulating pigment, graphite underdrawing, named historical
  pigment families (raw umber, Payne's grey, sap green, cinnabar).
- No Scryfall image, and no Magic card image, was used as a source, a reference or an
  init-image. Card images in the app are hotlinked from Scryfall's CDN, uncropped and
  unmodified, with artist credit — see `docs/design/brief.md` § 0. **They are never tinted,
  filtered or blended by the theme.**

## Using them

They are referenced from `docs/design/tokens.css` and `docs/design/preview.html` by relative
path. When `apps/web` exists, copy or symlink what it needs into its `public/` — do not point
a Next.js app at `design/`, which is not served.
