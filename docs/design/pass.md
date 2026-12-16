# The brand pass — what `apps/web` looked like in v1, and why

> **Superseded by `codex.md`** (MTG-60, 2026-12-16): the Planar Codex direction replaced "one
> paper, five lights". This file stays as the record of the v1 pass; its contrast table, fonts
> and paper grain no longer describe the app. Its accessibility decisions — one focus rule,
> colour never alone, card images never tinted, the identity wash's inset — still hold.

MTG-39 applied `brief.md` to the catalogue. The brief is still the spec; this file is the
record of what the build decided when the spec met 3,479 real cards, and it is the place to
look before changing any of it back.

---

## Before / after

Same viewport (1440×980), same pool, same page. "Before" is MTG-37's scaffold: vanilla
shadcn `radix-nova`, Geist, neutral greys, identical in all five themes because the palettes
had not landed yet.

| Theme                | Before                             | After                             |
| -------------------- | ---------------------------------- | --------------------------------- |
| **Plains** (lightest) | `screenshots/before-plains.png`   | `screenshots/after-plains.png`   |
| **Mountain** (mid)    | `screenshots/before-mountain.png` | `screenshots/after-mountain.png` |
| **Swamp** (darkest)   | `screenshots/before-swamp.png`    | `screenshots/after-swamp.png`    |

Three more, after only, for the surfaces a grid shot cannot show:

| What | File |
| ---- | ---- |
| The drawer, Forest — a two-colour card, both pigments as chips, the Scryfall image untouched | `screenshots/after-drawer-forest.png` |
| An empty filter, Island — the chest plate dissolved into the paper | `screenshots/after-empty-island.png` |
| 414px, Plains — the land switcher wrapped, one column, no sideways scroll | `screenshots/after-mobile-plains.png` |
| The art view, Plains — five columns of uncropped card, identity as a stripe beside each (MTG-43) | `screenshots/after-art-plains.png` |
| The art view, Swamp — the same wall by the darkest light, images at full fidelity, undimmed | `screenshots/after-art-swamp.png` |
| The deck panel, Plains — § 5.2 at panel width beside the grid: name, `n/60`, curve, pips against sources, the list in three sections (MTG-41) | `screenshots/after-deck-panel-plains.png` |
| The deck panel, Swamp — the same deck by the darkest light; the identity bar is the wash at deck scale | `screenshots/after-deck-panel-swamp.png` |
| A hybrid search, Island — "kills anything it touches", the `hybrid` badge beside the count, and Ranks on: each tile's BM25 rank, vector rank and fused score under a dashed rule (MTG-40) | `screenshots/after-search-island.png` |

The five preview screenshots from MTG-38 (`screenshots/{plains,island,…}.png`) are the
design's own, not the app's, and are left alone.

---

## Where the tokens live

`docs/design/tokens.css` is the source of truth and stays outside the app, because
`preview.html` renders it with no bundler and a palette nobody can see without a Next build
is a palette nobody will judge.

The app keeps a **copy** at `apps/web/src/app/tokens.css`. Importing the original was tried
and rejected: Tailwind inlines an `@import` without rebasing the `url()`s inside it, and
`design/` is not served by Next in any case. `apps/web/scripts/sync-tokens.mjs` writes the
copy and changes exactly one thing — `../../design/art/` becomes `/art/`. `next build` runs
it with `--check` first, so a token that moved in the brief and not in the app fails a root
gate rather than shipping.

The three faces are self-hosted by `next/font` at **one weight each**. Every surface in this
app renders at 400 upright — the brief's § 4 puts the personality in the register, not the
weight — and `next/font` preloads whatever it is given, so the brief's other weights were
seven WOFF2 files competing with the CSS for the first paint and never rendering a glyph
(616 KB and 55 files, down to 192 KB and 18). Spectral Italic 300 comes back with flavour
text, and the rest with the surfaces that need them.

`globals.css` then re-points the three `--font-*` tokens at the `next/font` variables, and
maps the brief's scale into Tailwind with `@theme inline` — **replacing** Tailwind's own
sizes and radii rather than extending them, so `text-sm` means the brief's 13px even inside
a shadcn class string nobody rewrote.

---

## Contrast — re-measured against rendered colour

Every pair of § 3.3, read back out of `getComputedStyle` in a real Chromium after the theme
was applied, so this is what the browser resolved and not what the hex values predicted.
**AA body text needs 4.5:1. The lowest value anywhere is 4.56.**

| pair | plains | island | mountain | forest | swamp |
| --- | --- | --- | --- | --- | --- |
| `foreground` on `background` | 12.42 | 12.56 | 10.76 | 12.04 | 11.70 |
| `primary` on `background` | 4.77 | 5.73 | 5.22 | 6.88 | 7.09 |
| `primary-foreground` on `primary` | 5.62 | 6.43 | 6.69 | 7.83 | 7.00 |
| `card-foreground` on `card` | 13.74 | 14.09 | 9.17 | 10.23 | 10.82 |
| `secondary-foreground` on `secondary` | 7.93 | 7.78 | 7.90 | 8.74 | 9.61 |
| `muted-foreground` on `background` | 5.34 | 5.38 | 5.80 | 7.33 | 5.61 |
| `muted-foreground` on `muted` | **4.76** | 4.83 | **4.56** | 5.65 | 4.87 |
| `accent-foreground` on `accent` | 7.20 | 5.27 | 8.80 | 7.20 | 6.07 |
| `destructive` on `background` | 5.63 | 6.33 | 5.41 | 5.44 | 4.97 |
| `mtg-w-text` on `background` | **4.77** | 4.88 | 5.56 | 6.00 | 7.59 |
| `mtg-u-text` on `background` | 5.60 | 5.73 | 6.02 | 6.50 | 8.22 |
| `mtg-b-text` on `background` | 7.72 | 7.90 | 5.20 | 5.61 | 7.09 |
| `mtg-r-text` on `background` | 5.63 | 5.76 | 5.04 | 5.44 | 6.88 |
| `mtg-g-text` on `background` | 5.90 | 6.04 | 6.38 | 6.88 | 8.71 |
| `mtg-c-text` on `background` | 5.86 | 5.57 | 5.96 | 6.60 | 6.71 |
| `mtg-*-ink` on its pigment | 4.87–7.29, the same in all five themes |

The table matches the brief's to the second decimal, which is the useful result: nothing in
the app is quietly resolving a different colour than the brief wrote down.

Separately, `apps/web/e2e/contrast.spec.ts` runs axe's `color-contrast` rule over the
rendered catalogue **and** the open drawer, once per land — five tests, and they assert on
`passes` as well as `violations` so a rule that matched nothing cannot pass silently.

---

## What the build decided

### The card tile is text, not a card image

The largest change in the pass, and it was forced. Colour identity is said with a wash
bleeding in from the binding edge (§ 2.1), and § 0 forbids the wash — or any tint, filter or
blend — from touching a Scryfall image. A tile that *is* an image therefore has nowhere to
put the one gesture this design is built on.

Two more reasons agree. Rules text is what a deck builder reads, and at grid scale printed
rules text is unreadable while 13px Spectral is not. And forty-eight hotlinked images per
page is forty-eight requests to somebody else's CDN for something nobody asked to see yet.

The real card is one hover away (`HoverCard`, one image, on demand) and the whole card is in
the drawer. Both uncropped, unmodified, untinted, with the artist credited.

### … and then the art view was added beside it (MTG-43)

The text tile answered "how do we say colour identity without covering a card image". It did
not answer "let me look at the cards", which is what the pool is also for, so the catalogue
now has two grids and a toggle in the toolbar beside the sort, styled like the land switcher.
**Text stays the default**: nothing above changed its mind, and the reasons it gives are still
the reasons.

The art view keeps every rule § 0 sets. The image is Scryfall's `normal` at its own aspect
ratio, uncropped, with no overlay, tint, `filter` or blend on it and nothing printed over it —
so the copyright line and the artist credit it carries are intact, which is also why the view
needs no separate credit line. The signature moves rather than being dropped: the identity
wash becomes a thin stripe down the tile's binding edge, in a gutter *beside* the image, one
band per colour, torn with the same paper mask. It spreads on hover inside that gutter, so the
gesture is the tile's and the image never moves (§ 7).

Two things are worth knowing about how it is built. The chosen view rides in the URL
(`?view=text|art`, absent when text) and is also remembered in `localStorage` next to the
theme, resolved by the same blocking script in `<head>`: the URL wins, the memory answers when
the URL says nothing, and the switcher writes the memory back into the URL so every link on
the page keeps the view. And both grids ship in the same HTML, with `<html data-view>` and
unlayered CSS choosing between them — that is what makes the switch a repaint instead of a
render and the cold load flash-free. It costs no requests: a lazy image in a `display: none`
subtree is never in a viewport, so the hidden pane fetches nothing, and `pnpm web e2e` asserts
exactly that, because the text tile's third argument depends on it.

### The search shows its working (MTG-40)

The search box runs the hybrid search, and the toolbar says which one answered: an outline
`Badge` reading `hybrid` or `text` in the gap of the count's type-line rule — a fact about the
results, so a badge, and outline, so it is never mistaken for a filter. Its ranks are a
learning aid and stay out of the way until asked for: a `Ranks` toggle beside the view switcher
(in the URL as `?ranks=1`, like the view) adds one line of Plex Mono under each tile, behind a
dashed rule that starts at the text inset so it never crosses the wash. The drawer writes the
reciprocal-rank-fusion sum out in full whenever the open card is a hit, since opening a card is
already asking about it. A search that fails reuses the empty plate as an alert: what failed,
verbatim, and the command that fixes it.

### The wash is a bleed, not a fill

The preview drew the wash across 46% of the tile with `--muted-foreground` type over it.
Measured against rendered colour, `--muted-foreground` over even a 15% veil of `--mtg-b` is
3.8:1 on Plains — and both the type line and the tile footer are `--muted-foreground`. There
is no opacity at which a wash is both visible under text and AA-compliant.

So the pigment takes the binding gutter at full strength — 28px, spreading to 36px on hover
over 220ms — and the text keeps clean paper, inset 44px. A multicoloured card gets one band
per colour down that edge, each taller than its share so they overlap and blend, which means
you can still count the colours off a tile at arm's length. `src/lib/identity.ts` is the only
thing that builds it.

**The inset is a variable, and that is not decoration.** It was first written as
`.identity-wash > * { padding-inline-start }`, which sits in `@layer components` and therefore
loses to Card's own `px-4` utility — so the rule that the whole AA argument rests on was inert,
and the text really was sitting on the pigment. axe never saw it, because axe cannot measure a
gradient in a pseudo-element. It is now `--card-inset`, read by each Card slot as
`ps-[var(--card-inset,1rem)]` and set to 2.75rem by `.identity-wash`: a variable consumed at
the point of use cannot be overruled by a utility the way a competing padding can.

### The chat takes the grid's place (MTG-31)

`/chat` is the catalogue's skeleton (§ 5) with the conversation where the grid would be and
the same deck panel on the right, over the same cookie: there is no second deck view to
learn, and the panel's `+`/`−` still edit the deck the chat is building. Below `lg` the panel
folds above the chat as it folds above the grid.

The transcript is a document, set on one measure (`max-w-prose`): the speaker as an eyebrow
over each message in Spectral, a `/deck` answer as Plex Mono behind a hairline, an error as a
`--destructive` line with its icon, so it is never colour alone. A tool call is one line of
Plex Mono — its name in `--foreground`, what it was asked in `--muted-foreground` — on a
native `<details>`, which opens onto the full result without a primitive of our own. The input
is the brief's `Input` beside a default `Button`, held at the foot of the column on paper so
the grain does not stop under it. Nothing moves: no typing dots, no spinner — the button says
`Answering…` until the run is over (§ 7). Model text is shown as written, markdown and all;
rendering it is left for when a model's formatting is worth the parser.

`docs/design/screenshots/chat.png` is a GPT-5 nano build in Plains.

### Components

`components/ui/` is no longer prettier-ignored: the ignore existed so this pass could read a
clean diff against upstream, and the pass has happened. Every class string was rewritten and
**no Radix primitive or data attribute was**. Focus is one `:focus-visible` rule in
`@layer base` rather than a ring class per component, so it cannot be dropped by a rewrite —
which also means no component may carry `outline-none`.

`Card` carries `papered` like Sheet, Select and HoverCard do. It is opaque (`bg-card`, a
different colour from `--background`), so without it the grain stopped dead on all forty-eight
tiles — which is the largest painted area in the app, and exactly the bug § 8.1 of the brief
predicted. The class re-applies the grain on `::after`, because `::before` is the wash and a
surface has to be able to be both.

Three from the brief's list are **not** here, and deliberately:

- **Tabs** — the app's only tabbed thing is the three sections in the header, and those are
  navigation. They got the brief's Tabs *treatment* (hairline under the row, 2px `--primary`
  underline plus `--foreground` on the current one) as real links with `aria-current`.
- **Table** — nothing in the catalogue is tabular. It arrives with the benchmark (MTG-31).
- **Dropdown menu** — deleted. The theme switcher was its only caller, and the switcher is
  now the five land buttons the brief drew.

`card.tsx` was added, because the tile needs it: it is the only surface allowed
`--radius-card`, and it is what the wash clips to.

### Assets

`parchment.webp`, the five washes, `empty-deck.webp` and the mark are copied into
`apps/web/public/art/`; `design/art/` stays the archive at full size. `mark-64.png` became
`src/app/icon.png`, which is Next's favicon convention.

The copies are **resized to what they render at**, because `next.config.ts` sets
`images: { unoptimized: true }` (Scryfall's guidelines; `next.config.ts` says why) and CSS
`url()` never sees an optimiser either — so whatever is in `public/` is what every visitor
downloads. The grain is drawn at `background-size: 384px` and masked at 64px, so 1024² was a
158 KB file and a one-megapixel decode on the critical path for a 384px tile: it ships at 512²
and 30 KB. The mark renders at 22 and 28px and ships at 64px (1.3 KB, from 26 KB); the empty
plate renders at 208px and ships at 416 (27 KB, from 112 KB). `public/art/` is 592 KB, of
which 530 KB is the five unrequested washes.

`hero-catalogue.webp` is **not** shipped. § 5.1's catalogue has no hero, the page's single
job is dense reading, and the count on its type-line rule is already the page's header. The
plate lands with the home page, when `/` stops being a redirect.

The five washes *are* shipped even though § 10.1 decided against a wash behind the header:
`--wash` is a live token in the app's stylesheet, and a token that resolves to a 404 is worse
than five static files nothing has requested yet.

Two classes carry the generated art: `.plate` dissolves an illustration into the paper and,
on the three dark themes, shows it by less light (`luminosity`, 45%) rather than lighting it
from behind. `.mark` gets the dissolved edge and none of the dimming, because an identity
that went grey at dusk would be a different identity.

---

## Checks

- `pnpm web e2e` — 32 passed since MTG-31 added three on the chat (a scripted build shown
  in the panel and exported; `/deck` commands, a reload and a panel edit; an error drawn as a
  message), after the replay viewer and the dashboard brought it to 29. 19 passed since MTG-40 added three on the search box (a paraphrase reaches a
  deathtouch card in the top ten, skipped on a pool with no vectors; an exact name stays first
  under either mode; the Ranks toggle and the drawer's RRF sum). Before that, 16 passed since MTG-41 added three on the deck panel (a legal sixty built by
  clicking, saved, exported and re-read through `fromArenaText`; a starter read-only and its
  duplicate editable; the panel folded at 400px with no sideways scroll). Before that, 13 passed: the four MTG-37 smoke tests, unchanged and still green, one
  contrast test per land, and MTG-43's four on the art view (it draws Scryfall images, it
  round-trips through the URL, it is remembered before the first paint, and the text view
  still asks that CDN for nothing).
- No horizontal scroll at 400px in any of the five themes, on the grid and on the empty state.
- Root gates: `typecheck`, `lint`, `test`, `build`, `format:check`; `cargo build`, `test`,
  `clippy`, `fmt`.
