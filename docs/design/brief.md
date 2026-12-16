# mtg-lab — design brief

> **v1.** The direction below ("one paper, five lights") was replaced by the Planar Codex on
> 2026-12-16 (`game-ui-plan.md`, built as `codex.md`). § 0 (legal) still binds every change, and
> so do the accessibility rules: 4.5:1 for text, a focus ring that is never removed, colour never
> the only signal, Scryfall images never tinted, filtered or covered.

> **One paper, five lights.**
> Deliverables: `tokens.css` (the five themes), `preview.html` + `screenshots/`, `assets.md`
> (what was generated and what it cost), `design/art/` (the art), `design/art/README.md`
> (provenance and licence).

---

## 0. Legal guardrails — read before you draw, prompt or ship anything

These are constraints on the design, not footnotes. Two of them generated the best ideas in
this brief.

**Never in this project's own assets or CSS**

- No Wizards of the Coast trademarks or logos: the Magic wordmark, the planeswalker symbol,
  set symbols, the "Deckmaster" mark, `Magic: The Gathering` as a title anywhere in chrome.
- **No mana symbols.** Not drawn, not traced, not "inspired by", not as a font. The pips are
  trademarked iconography. This is the single hardest constraint here, because pips are how
  Magic says "this card is blue", and it is the constraint the signature element answers.
- No card-frame reproduction: no recreation of the beige text box, the type-line divider as a
  literal graphic, the rarity gem, the black border, the collector line, the holo stamp.
- No named characters, planes, factions or set names in generated art prompts, and no
  character likenesses.
- **No living artists' names in image prompts.** Prompts describe *materials and technique*
  — "wet-in-wet wash", "granulating pigment", "visible graphite underdrawing" — never a
  person. Every prompt used is in `assets.md`; they hold to this.
- No Universes Beyond art or naming (already a project rule for the card pool).

**Card images belong to Wizards and their artists; we only point at them**

- Card images come from Scryfall's image CDN, **hotlinked, uncropped and unmodified**.
  Scryfall's image guidelines forbid covering or cropping off the copyright line and the
  artist name, and forbid distorting, stretching, blurring, sharpening, desaturating or
  colour-shifting a card image, or stamping anything onto it.
- Consequence for this design: **no theme tint, no blend mode, no `filter`, no hover
  desaturation ever touches a card image.** The parchment grain is a `body::before` layer
  underneath the page; card images sit above it, untouched. If a card image needs to sit on a
  dark theme, it sits on a card surface, at full fidelity, with a border — it does not get
  dimmed to fit.
- Where the UI shows an `art_crop` (which by definition cuts off the printed credit line),
  the artist's name and the copyright line must appear in the same view. Practically: the
  card tile's footer carries `Illus. <artist>` in `--muted-foreground`, always.
- API traffic goes through `ScryfallClient` at the repo's existing 500 ms cadence. The image
  CDN itself is not rate-limited, so hotlinking is fine.

**Fan content**

- Wizards' Fan Content Policy permits fan projects that use Wizards artwork, forbids using
  their trademarks and logos, and forbids selling the content. So: free to use, ads or
  donations at most, and a visible disclaimer.
- Every page carries, in the footer: *"Unofficial fan project. Not produced or endorsed by
  Wizards of the Coast. Card images and card text are © Wizards of the Coast; card data via
  Scryfall."*

**Fonts** — Beleren (the card-name face) and MPlantin (the rules-text face) are proprietary
to Wizards and are not licensed for redistribution. They are not used, not subsetted, and not
named in a `font-family`. Open substitutes are chosen by letterform construction in §4.

---

## 1. Subject, audience, job

**Subject.** mtg-lab: a lab bench for Standard. You argue a deck into existence with an agent
that has the whole legal pool in front of it, and then a from-scratch rules engine plays that
deck 1,200 times against the fifteen Arena starter decks with LLM pilots making the
decisions, and tells you whether the deck is any good and where its pilots blundered.

**Audience.** One person, at a desk, at night: a Standard player who also writes code, who
already has Scryfall and Arena open, and who is here because this tool answers a question
those two cannot — *does this thing actually win, and why not*.

**The single job of the interface.** Make a large body of card text and a large body of match
statistics *readable* — quickly, side by side, for a long sitting. Everything below is
subordinate to that. This is a reading and comparison tool that happens to be beautiful, not
a beautiful thing that happens to hold data.

**Voice.** Plain, declarative, present tense. Buttons say what happens (`Build the deck`,
`Export to Arena`). An empty screen says what to do next, never "Oops!". An error says what
failed and what to do — the engine's error codes are data a person can act on, so surface
them as such.

---

## 2. The direction — one paper, five lights

The user asked for two things: "the classical MTG fantasy watercolour vibe", and "instead of
dark mode / light mode, one mode per land".

Those two resolve into one idea. The five themes are **not five hues of the same interface**.
They are **the same sheet of paper, read under five different lights** — the light of the
land you chose:

| Theme        | Light               | Read from                                               |
| ------------ | ------------------- | ------------------------------------------------------- |
| **Plains**   | midday              | wheat-gold grass, chalk sky, limestone, heat haze        |
| **Island**   | overcast morning    | cold sea, grey cliffs, spray, flat horizon               |
| **Mountain** | dusk                | red rock and scree, ash haze, an ember in the valley     |
| **Forest**   | deep shade          | old wood, ferns, wet bark, one shaft of light            |
| **Swamp**    | night               | black still water, ochre murk, drowned trees             |

Light is a continuum, so the five themes are ordered by it rather than split into two camps:
Plains (lightest) → Island → Mountain → Forest → Swamp (darkest). Default is **Plains**. A
visitor whose OS says dark and who has never chosen gets **Swamp**; an explicit choice always
wins and is persisted.

One consequence, and it is the reason the direction holds together: **there is exactly one
paper texture asset**, greyscale, and the hue comes from the theme's `--background`
underneath it. Five parchment tints would have been five materials. One tint-through texture
is one material under five lights, which is the actual idea, and it also happens to be 158 KB
instead of five times that.

### 2.1 The aesthetic risk, named

**The risk: colour identity is said with a pigment wash instead of a symbol.**

Mana pips are the most legible convention in Magic — a player reads five small circles faster
than they read a card name — and §0 says we may not draw them. The easy escape is a coloured
dot, or a letter in a circle, which is a pip with the serial numbers filed off and looks
exactly as cheap as that sounds.

Instead, every card tile carries an **identity wash**: the colour's pigment bleeding in from
the binding edge of the tile, its boundary ragged because it is masked by the same paper grain
that runs under the page. A two-colour card gets two washes bleeding into each other the way
two pigments do on wet paper. On hover the wash spreads a little further, because that is what
a wet wash does.

This is a real bet. It trades an instantly-parsed icon for a material gesture, and it asks a
player to learn a new convention on a tool whose whole job is fast reading. It is worth taking
because (a) the legal constraint removes the safe option anyway, (b) the wash reads as *this
project's* handwriting in a way a coloured dot never would, and (c) it is the one place the
watercolour direction gets to do actual work instead of being wallpaper.

**It is not allowed to be the only signal.** Colour alone never carries meaning here: the
wash is always accompanied by the card's type line and, in tables and filters, by the colour's
name in text, tinted with the theme-safe `--mtg-*-text` token. Turn the washes off and every
screen still works.

### 2.2 The generic default this avoids

Current AI-generated design clusters on three looks. This brief sits one keystroke away from
the first of them: **warm cream ≈ `#F4F1EA`, a high-contrast serif display, a terracotta
accent.** "Parchment + fantasy serif" arrives there by itself. What was changed, and why:

- **The paper is not warm cream.** `#E7E1CE` carries a deliberate olive-grey cast, taken from
  1993 offset card stock — cheap paper with a green-grey print cast, not a wedding invitation.
  And it is one theme of five: two of the others are cold, three are dark. The page is cream
  20% of the time.
- **The display face is not a big high-contrast serif.** It is Alegreya **Small Caps** used
  *small* — 12–24px, tracked at 0.09em. The personality lives in the register (rulebook
  header, type line, column head), not in the point size. Cormorant Garamond was the obvious
  pick here and was rejected on purpose: its hairlines disintegrate at the 13px this UI
  actually needs.
- **The accent is never terracotta-by-default.** Each theme's `--primary` comes out of its own
  land: burnished gold, lapis, moss, bruised plum — and Mountain's `#EE8440`, the one that is
  near-terracotta, is there because Mountain land art is red rock, not because orange is the
  house accent.
- **Radius is not zeroed for a broadsheet look** (default 3). It carries meaning instead:
  `--radius: 3px` is a printed form field, `--radius-card: 11px` is the die-cut corner of a
  physical card, and only things that *are* cards get it.

---

## 3. Colour

### 3.1 Shared identity tokens

Constant across all five themes, because a Boros card must look like a Boros card whatever
light you are reading under. These are **pigments**, not the pale printed pip tints (`#f0f2c0`
white, `#b5cde3` blue): a `#f0f2c0` "white" is invisible on parchment, and copying the printed
tints would be walking toward §0's line anyway.

| Token     | Hex       | Pigment            | Ink on it (`--mtg-*-ink`) |
| --------- | --------- | ------------------ | ------------------------- |
| `--mtg-w` | `#C6A04B` | wheat gold         | `#23201A` — 6.60:1        |
| `--mtg-u` | `#2E6F9E` | lapis              | `#F7F3E6` — 4.87:1        |
| `--mtg-b` | `#5A4A63` | bruised plum       | `#F7F3E6` — 7.29:1        |
| `--mtg-r` | `#B4462B` | cinnabar           | `#F7F3E6` — 4.91:1        |
| `--mtg-g` | `#4F6E35` | sap green          | `#F7F3E6` — 5.23:1        |
| `--mtg-c` | `#8C8578` | warm press grey    | `#17140F` — 5.02:1        |

A pigment fill is a **non-text UI component**, so it needs 3:1 against its surroundings
(WCAG 1.4.11) — and `--mtg-b` against Mountain's background is 1.69:1. Rather than warp the
palette, every identity chip and every pressed identity toggle carries a `1px solid
var(--border)` outline. The outline is the contrast; the pigment is the meaning.

`--mtg-*-text` is re-declared per theme so the colour *name* always clears 4.5:1 as text.
Lowest measured value across all ten combinations: **4.77:1** (`--mtg-w-text` on Plains).

### 3.2 The five palettes

Shared neutrals: press black `#17140F`, paper white `#F7F3E6`. Both come from what black ink
and unprinted stock actually look like — neither is `#000` or `#fff`.

**Plains — midday**

```
background #E7E1CE   foreground #23201A   card #F1ECDC   primary #7A5C0E (burnished gold)
secondary  #D6CFB8   muted #DCD5BE        accent #3F5550 (slate pine)   destructive #9B3120
border/input #C2B896                      ring #7A5C0E
```

**Island — overcast morning**

```
background #DEE5E4   foreground #16232A   card #EDF1EF   primary #1F5B80 (lapis)
secondary  #CBD5D5   muted #D2DAD9        accent #3F6B63 (viridian grey)  destructive #8E2F2F
border/input #AEBFBF                      ring #1F5B80
```

**Mountain — dusk**

```
background #3A2A22   foreground #F3E1D2   card #48342A   primary #EE8440 (ember)
secondary  #543D31   muted #4E392E        accent #D9B08C (ash rose)      destructive #F08573
border/input #5E4638                      ring #EE8440
```

**Forest — deep shade**

```
background #1F2B1D   foreground #E7EAD4   card #2A3726   primary #9CBC62 (moss)
secondary  #33422E   muted #2F3E2A        accent #D3A23C (amber resin)   destructive #E8806B
border/input #3F5238                      ring #9CBC62
```

**Swamp — night**

```
background #141210   foreground #D6CCB3   card #1E1A16   primary #B294C9 (bruised violet)
secondary  #2A241D   muted #24201A        accent #8D9A5C (dead olive)    destructive #D4604F
border/input #3A3128                      ring #B294C9
```

Note the two darks are warm blacks, not neutral ones: `#141210` and `#1F2B1D` are ink on paper
at night, not an OLED void.

### 3.3 Contrast — measured, WCAG AA

Computed with the WCAG 2.x relative-luminance formula. **AA body text needs 4.5:1**; every
pair below clears it, so nothing here depends on the 3:1 large-text allowance.

| Pair                              | Plains    | Island    | Mountain  | Forest    | Swamp     |
| --------------------------------- | --------- | --------- | --------- | --------- | --------- |
| `foreground` on `background`      | **12.42** | **12.56** | **10.76** | **12.04** | **11.70** |
| `primary` on `background` (links) | **4.77**  | **5.73**  | **5.22**  | **6.88**  | **7.09**  |
| `primary-foreground` on `primary` | **5.62**  | **6.43**  | **6.69**  | **7.83**  | **7.00**  |
| `card-foreground` on `card`       | **13.74** | **14.09** | **9.17**  | **10.23** | **10.82** |
| `secondary-foreground` on `secondary` | **7.93** | **7.78** | **7.90** | **8.74** | **9.61** |
| `muted-foreground` on `background`| **5.34**  | **5.38**  | **5.80**  | **7.33**  | **5.61**  |
| `muted-foreground` on `muted`     | **4.76**  | **4.83**  | **4.56**  | **5.65**  | **4.87**  |
| `accent-foreground` on `accent`   | **7.20**  | **5.27**  | **8.80**  | **7.20**  | **6.07**  |
| `destructive` on `background`     | **5.63**  | **6.33**  | **5.41**  | **5.44**  | **4.97**  |

`--border` on `--background` is deliberately 1.5–1.7:1. A hairline rule is decoration that
separates, not a control boundary, and AA does not require contrast for it; every actual
control boundary is a `--ring` focus outline or a `--foreground` rule (table headers).

**Charts.** `--chart-1..5` map to the five identities, because that is what the benchmark
plots. On the two light themes they take the `-text` (darkened) values; on the three dark
themes the lightened ones. Series are also distinguished by dash pattern and direct labels —
never colour alone.

---

## 4. Type

Three faces, three jobs. Beleren and MPlantin are unusable (§0), so the substitutes are picked
by **construction**, not by vibe.

| Role         | Face               | Why this one                                                                                                                                                                                                                                 |
| ------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Display**  | **Alegreya SC**    | Beleren is a humanist display serif with deliberately *asymmetric*, slightly hand-cut serifs and an idiosyncratic beak on the `O`. Alegreya is the open face closest to that ductus — calligraphic origin, irregular, rugged — and its Small Caps sibling gives exactly the rulebook-header register this UI wants. Rejected: Cormorant Garamond (a display face whose hairlines die at 13px), Playfair (a Didone, i.e. the generic default). |
| **Body**     | **Spectral**       | MPlantin is a Plantin — a 16th-century Dutch old-style chosen because it survives at 7.5pt rules text. Spectral is the open face built on those proportions (big x-height, low stroke contrast, sturdy serifs) and drawn specifically for screens, so it holds at 13–15px in a dense table. Rejected: EB Garamond — the more faithful Garamond revival, and too delicate at 13px, which is where this app lives. |
| **Data**     | **IBM Plex Mono**  | Match statistics, mana values, power/toughness, win rates. Its register is "lab notebook / printed ledger", which is what the benchmark half of the app *is*, and it contrasts with the serifs rather than blending into them. Tabular figures. Rejected: JetBrains Mono (reads as an IDE, not a record). |

A fourth family — a UI sans — was considered and **cut**. Its job (small labels, column heads,
buttons) goes to Alegreya SC tracked at 0.09em, which is the display register doing double
duty. Three families is the accessory removed before leaving the house.

### 4.1 Scale

Tightened at the top on purpose: this is a data tool, so the display sizes stop where they
would start to crowd a table.

| Token         | px  | Face          | Used for                                     |
| ------------- | --- | ------------- | -------------------------------------------- |
| `--text-3xl`  | 44  | Alegreya SC   | hero line — once per screen, at most         |
| `--text-2xl`  | 32  | Alegreya SC   | page title                                   |
| `--text-xl`   | 24  | Alegreya SC   | section head (always with the type-line rule)|
| `--text-lg`   | 18  | Alegreya SC   | card name, panel title                       |
| `--text-base` | 15  | Spectral      | body, card rules text                        |
| `--text-sm`   | 13  | Spectral      | table cells, flavour text (italic 300)       |
| `--text-xs`   | 12  | Alegreya SC / Plex Mono | eyebrows, column heads, set codes, counts |

`--leading-body: 1.55`, `--leading-tight: 1.15`, `--tracking-caps: 0.09em`.

Flavour text is Spectral Italic 300 in `--muted-foreground` — the one place the type goes
light, and it earns it, because flavour text is the one thing on a card you are allowed to
skip.

---

## 5. Layout

Three surfaces. All three are the same skeleton: a fixed left rail, a scrolling middle, and a
right panel that is a Sheet on mobile.

### 5.1 Catalogue — reading the pool

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ mtg-lab          Catalogue   Deck   Benchmark        [W][U][B][R][G] ← lands │  app shell
├──────────┬───────────────────────────────────────────────┬───────────────────┤
│ FILTERS  │  Standard · 1,438 cards ─────────────────────  │  SELECTED         │
│          │                                                │                   │
│ Identity │  ┌───────────┐ ┌───────────┐ ┌───────────┐     │  ┌─────────────┐  │
│ (W)(U)(B)│  │▟ Rootwarden│ │▟ Tidewatch│ │▟ Ashfall  │     │  │             │  │
│ (R)(G)(C)│  │  Creature  │ │  Creature │ │  Creature │     │  │  Scryfall   │  │
│          │  │  — Elf ... │ │  — Merfolk│ │  — Human  │     │  │  card image │  │
│ Mana ────│  │  ▔▔▔▔▔▔▔▔▔ │ │  ▔▔▔▔▔▔▔▔ │ │  ▔▔▔▔▔▔▔▔ │     │  │  uncropped, │  │
│ [0]—[7+] │  │  rules     │ │  rules    │ │  rules    │     │  │  untinted   │  │
│          │  │  flavour   │ │  flavour  │ │  flavour  │     │  │             │  │
│ Type ────│  │  unc   2/2 │ │  com  1/3 │ │  rare 3/2 │     │  └─────────────┘  │
│ ☐ Creature│ └───────────┘ └───────────┘ └───────────┘     │  Illus. <artist>  │
│ ☐ Instant│                                                │  ───────────────  │
│ ☐ Land   │  ┌───────────┐ ┌───────────┐ ┌───────────┐     │  4 in deck  [+][−]│
│          │  │ ...       │ │ ...       │ │ ...       │     │                   │
│ Set ─────│  └───────────┘ └───────────┘ └───────────┘     │  Add to deck      │
└──────────┴───────────────────────────────────────────────┴───────────────────┘
             ▟ = the identity wash bleeding from the binding edge
```

The grid is `minmax(268px, 1fr)` — wide enough for four lines of rules text at 13px, which is
the real constraint. Tiles are **text-first**: the Scryfall image loads only in the right
panel, once, uncropped and untouched, with its artist credit under it.

### 5.2 Deck panel — reading a deck

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ ‹ Catalogue   Rakdos Ember  ▟▟  60 + 15        Legal ✓     Export to Arena    │
├────────────────────────────────────────────┬─────────────────────────────────┤
│ CREATURES ─────────────────────────── 22   │  CURVE                          │
│  4  Ashfall Marshal          1RW      3/2  │   0 ▏                           │
│  4  Cinder Adept             R        2/1  │   1 ▇▇▇▇▇▇▇▇ 8                  │
│  3  Rootwarden Scribe        1G       2/2  │   2 ▇▇▇▇▇▇▇▇▇▇▇▇ 12             │
│                                            │   3 ▇▇▇▇▇▇▇▇ 8                  │
│ SPELLS ────────────────────────────── 14   │   4 ▇▇▇▇ 4                      │
│  4  Ember Lance              1R            │   5+ ▇▇ 2                       │
│                                            │  ─────────────────────────────  │
│ LANDS ─────────────────────────────── 24   │  IDENTITY                       │
│ 10  Mountain                               │  ▟▟▟▟▟▟▟▟░░  R 62%  W 38%       │
│  8  Plains                                 │  ─────────────────────────────  │
│                                            │  Last run  58.4%  ▸ Benchmark   │
└────────────────────────────────────────────┴─────────────────────────────────┘
```

The deck list is Spectral at 15px with Plex Mono for the count and the cost, set on a single
tight measure — a decklist is a document, so it is typeset like one, not put in a data grid.
The identity bar at the right is the wash again, at deck scale: the whole deck's colour
balance as pigment.

### 5.3 Benchmark — reading results

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ Run 41   Rakdos Ember vs 15 starters   1,200 games   claude-opus-5 pilot     │
├──────────────────────────────────────────────────────────────────────────────┤
│  OVERALL  ────────────────────────────────────────────────────────────────   │
│                                                                              │
│      52.5%            ▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▏░░░░░░░░░░░░░░░░░░░░             │
│      win rate         630 W                       570 L                      │
│                                                                              │
│  BY OPPONENT ─────────────────────────────────────────────  sort: win rate   │
│  Starter deck            Identity   Games   Win rate   Avg turns   Blunders  │
│  ───────────────────────────────────────────────────────────────────────────│
│  Sunbreak Formation      White         80      61.3%        9.4         1.2  │
│  Thornhollow Growth      Green         80      55.0%       11.0         2.0  │
│  Gravelight Pact         Black         80      52.5%       10.8         1.7  │
│  Deepwater Study         Blue          80      47.5%       12.1         3.1  │
│  Cinderpeak Rush         Red           80      38.8%        7.2         0.9  │
│                                                                              │
│  ▸ 14 blunders flagged in run 41                          Open replay ▸      │
└──────────────────────────────────────────────────────────────────────────────┘
```

Tables here get **no zebra striping** — it is a second visual system fighting the paper. Rows
are separated by a `--border` hairline, the header by a `--foreground` hairline (the one place
a rule goes full strength, because a column head is structural). Numbers are Plex Mono,
right-aligned, `font-variant-numeric: tabular-nums`, so the decimal points form a line the eye
can run down.

### 5.4 Responsive

One breakpoint that matters, 900px. Below it the left rail becomes a Sheet from the left, the
right panel becomes a Sheet from the bottom, the catalogue grid drops to one column, and the
benchmark table scrolls horizontally inside its own `overflow-x: auto` container — the page
body never scrolls sideways.

---

## 6. Signature element

**The identity wash** (§2.1) — pigment bleeding in from the binding edge of a card tile, its
boundary ragged because it is masked with the paper grain, spreading on hover the way a wet
wash spreads. It appears at three scales and means the same thing at each:

- **card tile** — this card's colour identity;
- **identity chip / toggle** — 18px, the same gesture shrunk, in filters and the land switcher;
- **deck identity bar** — the whole deck's colour balance as proportions of pigment.

Everything else stays quiet. The secondary structural device — the **type-line rule**, a
hairline that stops short with the section's metadata sitting in the gap — is borrowed from
the divider under a card's type line, and it is allowed to exist only because it *carries*
something (the count, the run id, the sort order) rather than decorating.

---

## 7. Motion

Sparse, and every rule below is a hard limit.

- **Durations**: 120ms for state (hover, press), 180ms for a theme change, 220ms for the wash
  spread. Nothing longer, nothing looping, no ambient motion, no parallax, no scroll-triggered
  reveals.
- **Easing**: `cubic-bezier(0.2, 0.7, 0.3, 1)` for the wash (it decelerates like liquid),
  `ease` for everything else.
- **What is allowed to move**: the wash on a card tile; a Sheet sliding in (Radix's own
  animation, unchanged); the background/colour crossfade on a theme change; focus rings
  appearing. That is the whole list.
- **What never moves**: card images, tables, numbers, charts on load, the hero.
- `prefers-reduced-motion: reduce` collapses every duration to 0.01ms. It is in `tokens.css`,
  not per-component, so it cannot be forgotten.

---

## 8. Component pass — shadcn, given a pass

Ground rules for all of them: **start from the generated shadcn component, change the class
strings, never the Radix primitive or its data attributes.** Every `data-[state=...]` variant
keeps working, every keyboard interaction keeps working, and focus is always
`focus-visible:ring-2 ring-[--ring] ring-offset-2`. Nothing below removes a focus style, and
nothing below encodes meaning in colour alone.

| Component | What changes | What must not break |
| --------- | ------------ | ------------------- |
| **Button** | `rounded-[--radius]` (3px, a printed form field). Label in Alegreya SC, 13px, `tracking-[0.09em]`, sentence case. `default`: `--primary` fill with `inset 0 -2px 0 rgb(0 0 0 /.18)` — one hairline of ink sitting proud of the paper, in place of a gradient or a glow. `outline`: transparent on a `--border` hairline, `--secondary` on hover. `ghost`: `--muted-foreground`, no fill until hover. `destructive` uses `--destructive`. | `disabled:opacity-50` stays and stays *visible* on dark themes (check Swamp). No `:hover` that only changes colour — hover always also changes fill or border. |
| **Card** | `rounded-[--radius-card]` (11px — the die-cut corner; **only** Card gets it), `--card` fill, `--border` hairline, no drop shadow at rest. Hover on an interactive card: `translateY(-2px)` + `0 2px 0 --border, 0 8px 20px rgb(0 0 0/.14)`. `CardHeader` title in Alegreya SC 18px; a `--border` hairline under the type line inside the body. The identity wash is a `::before` on the root, `pointer-events: none`, with all real content in a `position: relative` stacking context above it. | The wash must never sit over a Scryfall image (§0). Keep `overflow-hidden` on the root so the wash clips to the radius. |
| **Sheet** | Surface is `--popover` with the paper grain *continuing* through it (the grain is a fixed `body::before`, so a translucent-free opaque sheet needs its own `::before` copy at the same opacity, or the paper visibly stops at the sheet edge). Overlay is `rgb(20 18 16 / 0.55)` — warm, not neutral black. Left edge (or top, on mobile) gets a 1px `--border`; no shadow. Title in Alegreya SC with the type-line rule. | Radix's focus trap, `onEscapeKeyDown`, and the mount/unmount animations stay as generated. Do not swap the portal. |
| **Tabs** | No pill, no filled track. A `--border` hairline under the whole list; the active tab gets a 2px `--primary` underline and `--foreground` text, inactive is `--muted-foreground`. Labels Alegreya SC 13px tracked. This is a rulebook's running head, not a segmented control. | `data-[state=active]` is the only hook — do not add a parallel React state. The underline must not be the only signal: active also goes to `--foreground` weight. |
| **Badge** | Plex Mono 12px, `rounded-[--radius]`, **outline by default** — a `--border` hairline and `--muted-foreground` text, no fill. Filled variants are reserved for identity (`--mtg-*` fill + `--mtg-*-ink` text, plus the 1px `--border` outline from §3.1). Rarity badges stay outline and say the word. | Badges must stay non-interactive (no hover, no cursor change) so they are never mistaken for filters — the filters are Toggles. |
| **Slider** | The track is a 1px `--border` rule, not a 4px bar — a ruled line on paper. The range is 3px in `--primary`. The thumb is a 14px square rotated 45° (a printer's lozenge) in `--primary` with a `--background` hairline; `rounded-[1px]`, not a circle. | Hit target stays ≥ 24×24 via an invisible padded wrapper — the *visual* thumb shrinks, the *touch* thumb does not. Keyboard stepping and `aria-valuetext` unchanged. |
| **Input** | No filled field. A `--border` hairline on all four sides, `rounded-[--radius]`, `--background` fill, Spectral 15px. Focus swaps the border to `--ring` **and** shows the 2px ring — two signals. Placeholder `--muted-foreground` at full opacity (never a faded `--foreground`). | Never use `border-b` only: a bottom-rule-only field is where broadsheet-style designs lose the boundary entirely on dark themes. |
| **Toggle / ToggleGroup** | This is the identity filter, so it is the wash at chip scale: `rounded-full`, a `--border` hairline, an 18px grain-masked pigment chip, the colour's **name** in Alegreya SC, and its count in Plex Mono. `aria-pressed=true` fills with `--mtg-*` and switches the label to `--mtg-*-ink`, keeping a 1px `--border` outline. | `aria-pressed` must be on the real button, and the pressed state must be legible with colour removed — which the fill-inversion of the label gives us. |
| **Table** | No zebra. `--border` hairline between rows, `--foreground` hairline under the header. Header cells Alegreya SC 12px tracked, `--muted-foreground`, left-aligned; numeric cells Plex Mono, right-aligned, `tabular-nums`. Row hover is `--secondary`. Identity is a word tinted `--mtg-*-text`, not a swatch. | Sortable headers stay real `<button>`s inside `<th>` with `aria-sort`. Sticky header keeps a solid `--background` fill or the paper shows through the scrolled rows. |
| **Theme switcher** (new) | Five buttons in the app shell, land order W-U-B-R-G, each an 18px grain-masked pigment chip plus the land's name in Alegreya SC. `aria-pressed` marks the active one with a `--foreground` border and a `--secondary` fill. Writes `data-theme` on `<html>` and persists to `localStorage`. | It is a group of `aria-pressed` buttons with an `aria-label="Land"` on the `<nav>` — a radio group semantically, so arrow-key roving focus. It must render correctly before hydration: read the stored theme in a blocking inline script in `<head>` to avoid a flash of Plains. |

### 8.1 Two things worth writing down once

- **The paper grain is one fixed layer, not a per-component background.** `body::before`,
  `position: fixed`, `mix-blend-mode: multiply`, `opacity: var(--paper-opacity)`. Any opaque
  surface that sits above it (Sheet, sticky table header, popover) must re-apply it or the
  paper visibly stops. This is the single most likely implementation bug in the whole system.
- **Never tint a card image.** Worth repeating because every instinct in a themed UI says to.

---

## 9. Assets

Nine pieces, all generated for this project, all listed with prompt, model and cost in
`assets.md`, all licensed in `design/art/README.md`.

| Asset | Role |
| ----- | ---- |
| `parchment.webp` | the one paper grain, greyscale, seamless, tinted by `--background` |
| `wash-{plains,island,swamp,mountain,forest}.webp` | the five land moods; theme banners, and the source of each palette |
| `hero-catalogue.webp` | the catalogue hero plate |
| `empty-deck.webp` | the empty-deck state |
| `mark-512.webp` / `mark-64.png` | the mark: a dip pen nib on an ochre wash. A scribe's tool, because this app is a place where decks get written down — and, not incidentally, a shape that is nobody's trademark |

---

## 10. Open questions for the build

Answered by MTG-39, against the real pool. The reasoning is in `pass.md`; the answers live
here because this file is the spec.

1. ~~Whether a wash should also sit at 6–8% behind the app shell header.~~ **No.** It was
   built and looked at in all five themes. The bar is 56px tall, so a 1024×576 plate at 7%
   is a smudge you cannot name, and it costs a 70–155 KB image per theme that nothing else
   downloads. The bar is also sticky, so the plate would slide over the grid's text. The
   five land buttons in the corner already say which light you are in, **in words**. The
   washes stay theme banners, for a surface that has room for one.
2. ~~`--radius-card: 11px`, re-checked against the real Scryfall image aspect.~~ **Keep 11px.**
   The check changed shape with the tile: catalogue tiles are text, not art (see below), so
   the die-cut corner is now on a text panel and the Scryfall image keeps its own
   proportional `4.75%` — the printed card's physical corner. The two agree at the size the
   catalogue shows a card: 4.75% of the 244px hover-card image is 11.6px. 11px next to a
   real card image reads as the same corner, which is what it was for.
3. The blunder-annotation view has no layout here; it lands with its own issue.

### 10.1 Two things the build changed in this brief

Both are measurements, not preferences, and both are recorded so § 5.1 and § 8 are not read
as still saying otherwise.

- **Catalogue tiles are text-first, and the Scryfall image is one hover away.** § 5.1 already
  said this; it is restated because it is load-bearing. A tile that *is* a card image has
  nowhere to put the identity wash, since § 0 forbids the wash from touching the image.
- **The wash is a bleed at the binding edge, not a fill across 46% of the tile.** The preview
  put `--muted-foreground` type over pigment. Measured against rendered colour that is 3.8:1
  at only a 15% veil of `--mtg-b` on Plains, and both the type line and the tile footer are
  `--muted-foreground`. So the wash keeps the 28px gutter (36px on hover) at full strength
  and the text keeps clean paper. Two colours are two bands meeting down that edge.
