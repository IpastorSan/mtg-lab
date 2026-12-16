# Planar Codex — art bible

The house style of the game UI (direction approved 2026-12-16, `game-ui-plan.md`), and the rules
that make a new asset look like it belongs. `design/scripts/codex-assets.mjs` is this document as
code: every prompt fragment below is a constant there, and the two are kept in step.

## The world

One building, five lands. Every theme is the same **ruined circular observatory** with a great
brass orrery at its centre, open arches and a broken glass dome, set in the land of its colour:

| Land | Colour | Setting | Panel materials | Light | Sigil |
| --- | --- | --- | --- | --- | --- |
| plains | White | a high plateau of golden grass, towering sunlit clouds, white standing stones | ivory marble, gold filigree | bright warm morning | pearl hexagon |
| island | Blue | a sea cliff at night above a calm ocean, sea spray, small rocky islets | dark slate, silver filigree | moonlight, cool blue | sapphire oval |
| swamp | Black | half-drowned in a midnight swamp, dead twisted trees, bone-white roots | obsidian, carved bone | a sickly violet moon, green-violet mist | onyx shield |
| mountain | Red | among volcanic peaks at dusk, lava rivers below, ash lit from beneath | black basalt, hammered bronze | ember orange from below | ruby trillion |
| forest | Green | swallowed by colossal trees, roots and vines over the arches, ferns | mossy stone, dark wood, bronze vines | emerald and gold shafts at twilight | emerald step-cut |

## The golden references

Approved by Ignacio on 2026-12-16 ("Spectacular, let's go with this"). They are gitignored
(`design/candidates/` is ~40 MB of PNG) and are regenerated with
`node design/scripts/concepts-lands.mjs` ($0.15 each, Nano Banana Pro):

- `design/candidates/concepts/codex-<land>-backdrop.png` — the observatory per land. These **are**
  the shipped backdrops, cropped.
- `design/candidates/concepts/codex-<land>-arena.png` — the Arena mock per land: the panel
  materials, the portrait style, the corner theme picker. Their names, levels and numbers are
  invented; never read anything off them but materials and finish.
- `design/candidates/concepts/codex-sigils.png` — the five sigils. These **are** the shipped
  sigils, cut out.

Every other painted asset is a Nano Banana Pro call (on OpenRouter as
`google/gemini-3-pro-image`, or on fal as `fal-ai/nano-banana-pro/edit`) fed two or three of these
as references, with the instruction to take only style, palette, materials and finish from them
(`REFS_ONLY`). Which references each set gets is in `assets()` in the script: frames get their
land's Arena mock and backdrop; portraits get two Arena mocks (they hold painted busts) and the
island backdrop; emblems get two backdrops and a mock; crests and the seal get the sigil sheet and
a mock.

## The prompt

Every painted prompt is built from the same pieces, in this order: `REFS_ONLY`, the subject, the
composition, `STYLE`, `LEGAL`.

**`STYLE`** — "Classic fantasy card-game illustration, oil and gouache on board, visible confident
brushwork, thin glazed layers, soft lost-and-found edges, atmospheric depth, rich jewel tones
against deep cool shadow, painted in the same hand, palette and finish as the reference images".

Materials and technique only: no artist, no franchise, no set, plane or character name. "Card-game
illustration" names a genre, not a product.

**`LEGAL`** — "No logos, no trademarks, no circular coloured cost icons, no sun, water-drop,
skull, flame or tree icons, no playing-card frames, no heraldic coats of arms, no watermark, no
signature, no text, letters or numbers anywhere in the image."

Prompts are not enough on their own: the models paint signatures and invent lettering anyway
(every golden backdrop has a fake signature in its lower-right corner). **Every image is looked
at before it ships**, against `brief.md` § 0, and the reviewer checks for:

1. anything that could read as a mana symbol: a circular coloured icon, or a sun, water drop,
   skull, flame or tree standing alone as a sign for a colour;
2. a logo, a Wizards mark (the planeswalker symbol in particular), a set symbol;
3. a signature, monogram or watermark, in the corners above all;
4. any lettering;
5. a named or recognisable franchise character, or a card frame.

A failure is rerolled (`generate <id>` makes the next variant) and logged in `assets.md` with
its reason.

## Per set

**Backdrops** — the golden backdrops, cropped to 16:9 from 2752×1536 at `{left: 128, top: 0,
width: 2496, height: 1404}`. The crop keeps the whole dome, stays centred on the orrery and stops
above every painted signature (they start at y ≈ 1426 in all five, in the lower-right corner), so
the signature goes with no repainting and the approved image is otherwise untouched. A first crop
that stopped the right edge at x = 2640 left the signature's tail in four of the five; checked at
full size since. Shipped at 2560 and 1280 wide, WebP and
AVIF; the 1280 WebP must stay under 250 KB (the script fails if it does not). Darkening and the
vignette are CSS, not baked in, so one file serves the shell and the screens.

**Sigils** — cut from the golden sheet: a fixed box per gem (`SIGILS`), then a flood fill from the
box border takes the flat slate ground and stops at each gem's silver rim. 128 px, transparent.
The cuts are deliberately the five shapes no mana symbol has: hexagon, oval, shield, trillion,
step-cut rectangle. Never a circle.

**Cut-outs** — frames, portraits, crests and the seal are painted on a chroma ground (green;
magenta for the forest, whose moss would key out with green) and keyed out locally by `process`.
The model never paints a truly flat screen: the ground drifts from green into white in a soft
gradient. So the key is not a colour distance but two tests taken together: a flood fill from the
image border (and from the centre, for frames) that walks any smooth gradient but only across
ground-coloured pixels (the chroma at any lightness, or the near-white it fades into; without that
it follows a painterly soft edge into a face), plus every pixel whose hue is plainly the chroma, which catches pockets the fill cannot reach.
The boundary is feathered and green spill is pulled out. Subjects keyed on green are prompted with
no green on them (Greedy's coat is oxblood for that reason).

**Frames** — symmetric, flat-lit, empty-centred, for CSS `border-image`. Keyed inside and outside
in one pass, then trimmed, resized to 512×512 and
**mirrored four ways from the top-left quadrant**, so the symmetry nine-slicing needs is exact by
construction rather than hoped for. The prompt asks for ornament only in the corners and plain
mouldings of constant width between them; the slice widths in the manifest are measured, not
guessed: the corner piece reaches the point where the edge's coverage profile settles to its
mid-edge value, capped at 30% of the side (the forest's vines run the whole edge, so it never
settles). `hero` is the heavy weight with a land gem in each corner; `panel` is slim, no gems. The
manifest's `band` is the visible border thickness down the middle of an edge, a hint for
`border-image-width`.

**Portraits** — 3:4 busts, the head in the upper third so an arched or circular mask works, cool
moonlight from the upper left and a warm rim light, keyed off green. 288×384 transparent WebP: twice the pilot page's 144 px, the largest draw
(512×683 took the Arena over its 400 KB of art). Mixed ancestries on purpose, all original:

| Pilot | Title | Who |
| --- | --- | --- |
| greedy | Greedy the Quartermaster | a portly grinning goblin with a ledger and coin pouches |
| random | Random the Fool | a halfling trickster in a motley hood, juggling dice |
| clef | Clef the Oracle | an elven seer in a moonlight blindfold with a tuning-fork staff |
| policy | the Apprentice (`greedy-v1`) | a young gnome scholar with brass spectacles and a clockwork notebook |
| selfplay | the Veteran (`selfplay-v1`) | a scarred dwarven duellist whose buckler reflects his own face |
| llm | the Scholar | an elderly archivist with a lantern of swirling motes |
| advisor | the Deckwright | a half-orc artisan with calipers, fanning blank parchment cards |

**Emblems** — one per Standard-tier starter (`data/decks/starters/README.md`), the deck's theme as
a painted vignette that dissolves into flat dark charcoal: no border, ring, medallion, banner or
coat of arms, and no Wizards card art or character. `process` cuts the charcoal ground out
(`cutGround`: a flood fill from the border over near-ground pixels, alpha ramping with the distance
from the ground and the ground un-mixed from the fade, so the dissolve stays soft and dark parts of
the subject the fill cannot reach stay opaque), and the vignette sits in the Arena's octagonal
medallion rather than as a dark square inside it. 128×128 transparent, twice the 4rem boss emblem;
the campaign draws all ten on one route, so they stay small (about 54 KB together, alpha at quality
50). Subjects are in `STARTERS`. The traps: Black and Green themes must not fall back on a skull or
a lone tree, and a theme with an obvious famous figure (a young wizard with lightning) gets an
object scene instead, which is why Wondrous Wizardry is an astrolabe among blank spellbooks.

**Crests and seal** — rank crests built around a tall kite-cut gem (a cut no sigil uses) with
swept wings and a laurel: bronze with smoky quartz, silver with a diamond, gold with citrine,
mythic in blackened silver with a violet-teal opal. Mythic is deliberately **not** orange-red, the
colour of a mythic rarity symbol. The seal is a dripped bronze-gold wax seal with crossed swords in
a laurel, and ribbon tails. All keyed off green, trimmed, 96 px transparent: twice the 2.25rem
crest and 2.5rem seal the Arena draws.

**Intent icons** — drawn by hand as 24×24 SVG in `design/art/codex-intent/`, one solid
silhouette each in `currentColor`, so an icon takes the theme's text colour: attack, a longsword;
block, a kite shield; cast, an open spellbook with sparkles; pass, an hourglass; mulligan, three
blank cards fanned beside a straight arrow; activate, an old key. They are checked at 16, 24 and
96 px. The plan had Recraft vectors here; six glyphs read better at 16 px from hand-placed paths,
and drawing them is how a curved arrow stays out (a curved arrow is the tap symbol's look). Painted
ornament belongs on frames, not on 16 px glyphs.

## Models, and why

| Model | Used for | Why |
| --- | --- | --- |
| `google/gemini-3-pro-image` on OpenRouter (~$0.14 measured, per token) | frames, portraits, emblems, crests, seal | Nano Banana Pro: takes up to 14 reference images and follows a long materials prompt; the golden set came from it, so it matches without a LoRA. The default since the fal balance ran out (2026-12-16). |
| `fal-ai/nano-banana-pro/edit` ($0.15) | the same, with `--provider fal` | The same model; kept so the script reproduces either way. |
| none (sharp) | backdrops, sigils, every cut-out | The backdrops and sigils are the approved images; keying locally costs nothing and needs no background-removal model on either provider. |
| none (hand-drawn SVG) | intent icons | See above. |

**No LoRA.** The plan budgeted a FLUX style LoRA (~$2) in case references did not hold the style.
References are tried first; a LoRA is trained only if a set drifts and rerolls do not fix it.

## Reproducing

```bash
ln -s <scratch install with @fal-ai/client and sharp>/node_modules design/scripts/node_modules
mise exec -- node design/scripts/codex-assets.mjs generate          # every asset with no candidate
mise exec -- node design/scripts/codex-assets.mjs generate portraits  # one new variant of a set
mise exec -- node design/scripts/codex-assets.mjs --provider fal generate seal  # the fal route
mise exec -- node design/scripts/codex-assets.mjs usage             # OpenRouter key spend vs ledger
mise exec -- node design/scripts/codex-assets.mjs process           # picks -> apps/web/public/art/codex
mise exec -- node design/scripts/codex-assets.mjs sheets            # docs/design/screenshots/v2/art-*.jpg
```

`generate` spends money through `fal-lib.mjs` (the ledger, the $30 cap). On OpenRouter it needs
`OPENROUTER_API_KEY` (environment, else the repo's `.env`); each call reserves $0.15 and settles
with the response's measured `usage.cost`, and `usage` compares the ledger with the key's own
total (`/api/v1/auth/key`, which lags ~30 s). OpenRouter answers 402 `in_flight_budget_exhausted`
when too many image calls run at once; the script runs two at a time and retries that answer. `process` and `sheets`
are free and deterministic: they read only the variants named in `PICKS`. An asset with no pick
yet is left out of the manifest, and the UI falls back to the concept image or a pure-CSS frame.
