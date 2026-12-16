# Planar Codex — design system v2

The approved direction (`game-ui-plan.md`, 2026-12-16) built into `apps/web`: five land themes,
each the same ruined observatory set in its land, with its own materials, and a gem picker in
the lower-right corner. This file records what the build decided. `brief.md` § 0 (legal) still
binds everything here, and so do its accessibility rules: 4.5:1 for all text, one focus ring
that is never removed, colour never the only signal, and Scryfall images never tinted, filtered
or covered. The rest of `brief.md` and `pass.md` describe the v1 "one paper, five lights"
direction this replaces; `preview.html` is that direction's standalone preview and is kept as a
record.

## The five lands

| Theme      | Materials                      | Light               | Panels                 |
| ---------- | ------------------------------ | ------------------- | ---------------------- |
| `plains`   | ivory marble, gold             | daylight            | ivory, dark ink        |
| `island`   | slate, silver                  | moonlit glass       | deep slate, pale text  |
| `swamp`    | obsidian, bone                 | violet witchlight   | obsidian, bone text    |
| `mountain` | basalt, bronze                 | ember glow          | basalt, warm text      |
| `forest`   | mossy stone, bronze vines      | emerald light       | moss-dark, pale text   |

The names are the v1 names, so a stored choice (`mtg-lab.theme` in `localStorage`), the head
script and every test keep working. Plains is the default and a visitor whose OS says dark lands
on Swamp, as before.

Each theme in `tokens.css` defines the shadcn colour set plus the materials: `--metal`,
`--metal-highlight` and `--metal-shadow` (frames, plaques, the picker), `--glow` (the accent's
light on the current tab and gem), `--bar` and `--plaque` (the opaque surfaces of the top bar and
tabs), the backdrop's `--backdrop-base`, `--backdrop-veil`, `--backdrop-fallback` and
`--vignette`, and `--ember` (the particle colour, an RGB triplet).

## The one rule: ornament on frames, never inside data

Text only ever sits on a flat, opaque surface: `--background` for the page panel, `--card` for
cards and popovers, `--bar` and `--plaque` for the chrome. The painted backdrop is behind
everything, under a veil and a vignette, and nothing reads on it. That is what makes a
solid-colour contrast ratio the real one, and why every route sits inside one hero `Frame`
(`layout.tsx`) until its own redesign (MTG-61..64) arranges panels over the land.

## Contrast — measured from the tokens

`node apps/web/scripts/contrast.mjs` reads the hex values per theme out of `tokens.css` and
prints this table (`--check` exits 1 under 4.5:1). Every pair is a text colour on the surface it
is drawn on. **The lowest value anywhere is 5.49** (`primary` on `background`, Plains).
`e2e/contrast.spec.ts` and the comparison's contrast tests run axe's `color-contrast` over the
rendered catalogue, drawer and matrix in all five lands, and still pass.

| pair | plains | island | swamp | mountain | forest |
| --- | --- | --- | --- | --- | --- |
| `foreground` on `background` | 14.13 | 13.86 | 14.24 | 14.73 | 14.67 |
| `muted-foreground` on `background` | 6.27 | 7.81 | 7.45 | 8.19 | 8.53 |
| `primary` on `background` | 5.49 | 8.73 | 8.46 | 7.96 | 9.95 |
| `destructive` on `background` | 6.35 | 6.91 | 6.51 | 8.32 | 7.27 |
| `card-foreground` on `card` | 15.43 | 12.48 | 13.29 | 13.72 | 13.38 |
| `muted-foreground` on `card` | 6.84 | 7.03 | 6.95 | 7.63 | 7.78 |
| `primary` on `card` | 6.00 | 7.86 | 7.90 | 7.42 | 9.08 |
| `muted-foreground` on `muted` | 5.57 | 6.50 | 6.60 | 7.18 | 7.17 |
| `secondary-foreground` on `secondary` | 9.37 | 10.75 | 12.01 | 12.26 | 11.45 |
| `primary-foreground` on `primary` | 6.00 | 9.52 | 8.49 | 8.07 | 10.50 |
| `accent-foreground` on `accent` | 7.53 | 10.65 | 11.78 | 9.40 | 8.56 |
| `destructive-foreground` on `destructive` | 6.93 | 7.54 | 6.54 | 8.44 | 7.67 |
| `bar-foreground` on `bar` | 14.65 | 14.29 | 14.47 | 15.12 | 15.18 |
| `plaque-foreground` on `plaque` | 11.93 | 12.09 | 13.24 | 13.23 | 13.29 |
| `mtg-w-text` on `background` | 5.49 | 8.12 | 9.02 | 8.90 | 8.57 |
| `mtg-u-text` on `background` | 6.32 | 8.73 | 8.90 | 8.78 | 8.46 |
| `mtg-b-text` on `background` | 8.71 | 7.62 | 8.46 | 8.26 | 7.96 |
| `mtg-r-text` on `background` | 6.35 | 7.09 | 7.87 | 8.17 | 7.48 |
| `mtg-g-text` on `background` | 6.66 | 8.75 | 9.72 | 9.59 | 9.88 |
| `mtg-c-text` on `background` | 6.61 | 8.42 | 7.94 | 8.83 | 8.72 |
| `mtg-w-text` on `card` | 6.00 | 7.31 | 8.42 | 8.29 | 7.82 |
| `mtg-u-text` on `card` | 6.90 | 7.86 | 8.30 | 8.18 | 7.72 |
| `mtg-b-text` on `card` | 9.50 | 6.85 | 7.90 | 7.70 | 7.26 |
| `mtg-r-text` on `card` | 6.93 | 6.38 | 7.34 | 7.61 | 6.82 |
| `mtg-g-text` on `card` | 7.26 | 7.88 | 9.07 | 8.94 | 9.02 |
| `mtg-c-text` on `card` | 7.21 | 7.58 | 7.41 | 8.22 | 7.95 |

## Fonts

Self-hosted by `next/font`: **Cinzel** (Roman inscription capitals) for headings, tab plaques and
the small-caps labels; **Alegreya** for prose, rules text and the chat; **IBM Plex Mono** for
numbers, tabular. Cinzel and Alegreya are variable fonts, one WOFF2 each. Cinzel over Marcellus SC
because the concept frames' carved, high-waisted capitals are Cinzel's, and it is capitals only,
so it can never end up setting a paragraph. Beleren and MPlantin stay out (§ 0).

## The art and its fallbacks

The art is MTG-59's, under `apps/web/public/art/codex/` with a `manifest.json` (the asset
contract in the MTG-59/60 issues: backdrops per land at 2560 and 1280, five sigils, a hero and a
panel nine-slice frame per land, portraits, emblems, crests, a seal, intent icons). The two
issues land in either order, so the UI never assumes a file exists:

- `src/lib/codex/manifest.ts` parses the manifest leniently (an array, `{ files: [...] }` or a
  map keyed by file name; `file|path|name|src`; slices as a number, a four-number list or
  `{ top, right, bottom, left }`) and strictly (only plain lower-case file names and finite
  numbers reach CSS). It writes one stylesheet: `--art-<stem>` per image, an `image-set` when an
  AVIF sits beside the WebP, and per land the frame variables `--frame-<weight>-src|slice|border`
  plus `--frame-<weight>-shadow: none` and `--frame-<weight>-studs: none`, which retire the CSS
  fallback's rings and corner studs.
- `src/lib/codex/art.ts` reads `public/art/codex/manifest.json` through `readCached`, caching
  the finished stylesheet until the file changes, and `layout.tsx` puts it in `<head>`.
- Every component reads its art as `var(--art-…, none)` over a CSS fallback. A file the manifest
  does not list is never requested — no 404, no broken-image icon.

| Component | With art | Without |
| --- | --- | --- |
| `Backdrop` | the land's backdrop (1280; 2560 above 1920 px wide), veil, vignette | a gradient painting of the land |
| `Frame` (`hero`, `panel`, `hairline`) | nine-slice `border-image` from the manifest's slice, drawn at `--frame-hero-width` / `--frame-panel-width`, never `fill` | a metal hairline, an engraved inner rule (hero) and four corner studs |
| `Gem` | the sigil | the gem's cut (hexagon, oval, shield, trillion, step-cut) as a gradient |
| `Portrait` | the bust, arched, metal rim | the name's initial on the land's light |
| `RankCrest` | the band's crest | a shield in the band's metal; band name and rating always printed |
| `Seal` | the wax seal | a CSS wax disc; the label always printed |
| `Plaque`, `StatBar` | — (pure CSS) | — |
| `Embers` | — (one canvas) | — |

**Budget.** At most 400 KB of art per route: the backdrop is the only large file (≤ 250 KB at
1280 by contract) and the 2560 copy is only used on screens wider than 1920 px. The e2e suite
sums every `/art/` resource on `/catalogue` and `/benchmarks` in each land and fails above
400 KB. With the dev placeholders (the concept backdrops resized, 74–117 KB at 1280) a route
loads about 120–140 KB of art.

## The shell

- **Top bar** (`site-header.tsx`): opaque bar in the land's metal, the name (a link to Camp), tab
  plaques (Camp, Catalogue, Decks, Chat, Arena, Replays — Arena is `/benchmarks`, renamed in the
  tab only), and the card search. The current tab glows and carries a set stone under it: two signals.
- **Backdrop and embers** behind everything (`layout.tsx`).
- **One hero frame** around each route's content.
- **Footer** (`site-footer.tsx`): the Fan Content disclaimer and "UI art is AI-generated and is
  not Magic art."
- **Land picker** (`land-picker.tsx`), modelled on the portfolio's `AccentPicker`: a fixed pill
  in the lower-right corner, "Land <name>" in small caps, one `aria-pressed` button per land
  showing its gem, labelled with the land's name. It is a roving-focus group (one Tab stop,
  arrows move and choose, Home and End jump; `themeForKey` in `lib/theme.ts`). `setTheme` writes
  `data-theme` and the storage key; anything else that follows the land subscribes through
  `subscribeToTheme`, as the ember canvas does. The head script
  (`THEME_BOOTSTRAP`) sets `data-theme` before the first paint, so a returning visitor never sees
  the wrong land; the e2e suite checks that with every bundle blocked. The footer leaves room for
  the pill below `md`.

shadcn primitives keep their v1 class strings, which already read only tokens, so they take each
land's colours without being forked.

## Motion

`Embers` is one fixed canvas of at most 28 motes (`lib/codex/embers.ts`, unit-tested), drawn at
30 fps from a pre-rendered glow sprite, tinted by `--ember` and re-tinted when `data-theme`
changes. It never starts under `prefers-reduced-motion` and stops if the preference turns on
(CSS also hides it), and it pauses while the tab is hidden. Everything else is 160–240 ms colour
and border transitions, cut to nothing by the reduced-motion rule in `tokens.css`, except the one
big effect, the milestone (§ Camp).

## Replays: the battle chronicle (MTG-62)

`/replays/<path>` steps out of the shell's hero frame, as every redesigned screen does: its
`<main>` carries `data-shell="open"`, and the one rule in `codex.css`
(`.frame-hero:has(> [data-shell='open'])`) turns the hero frame's fill, border and studs off. The replay then lays its own `Frame`s over the land — the
heading, the turn pad, each seat, the turn bar, and three panels in the aside (controls and
decision, the chronicle log, the stack) — and every word on the page is inside one of them. Its
own CSS is `components/replay/chronicle.css`, which only the viewer imports.
`e2e/replay-chronicle.spec.ts` runs axe's `color-contrast` over it in all five lands.

- **Seats** are `panel` frames; the active one glows in `--glow` and carries an "Active" plaque.
  **Life** is a cut octagon in the land's metal around a flat `--card` face (never a circle).
- **The turn pad** (`life-pad.tsx`) is the timeline: a column per turn, the totals that changed,
  and in a reviewed game the worst blunder of the turn under them.
- **The chronicle log** lists the open turn's decisions, each with its intent token, the seat and
  the answer; the open one is lit with a bar on its edge, and a click opens another.
- **Intent tokens** (`lib/replay/intent.ts` has the full table): `priority` cast or land → cast,
  activate → activate, pass → pass; `declareAttackers` with attackers and `assignCombatDamage` →
  attack; `declareBlockers` with blocks → block; an empty attack or block → pass; the questions a
  spell asks while it is cast (`chooseTargets`, `chooseMode`, `chooseX`, `payMana`,
  `payAdditional`) → cast; the ones an ability asks while it resolves (`chooseCards`,
  `arrangeCards`, `yesNo`, `orderTriggers`) → activate; `mulligan`, `bottomCards` → mulligan. The
  painted icon is `intent-<intent>.svg` from the manifest; CSS cannot ask whether a variable is
  set, so the server tells the viewer which ones are listed (`lib/replay/intent-art.ts`) and the
  rest draw their CSS fallback, a cut per intent (diamond, shield, hexagon, octagon, rounded
  square, triangle) with a letter. The intent's name is the token's label either way.
- **Blunder marks** come from `game-<i>.annotations.json` beside the game (`arena annotate`),
  joined on the server by `lib/replay/annotations.ts`, which drops any review whose seat or kind
  does not match the decision at its index. Severity is chess's mark — `?!` minor, `?` major,
  `??` game-losing (filled) — with its name as the label, on the turn pad, the log line, a
  "Blunders" list that opens each one, and the decision panel, which prints the description, what
  was taken and the better line. Without a review none of this is drawn. An uploaded game
  (`/replays/open`) has no review.
- **The badge screen** opens on the last decision: the result, the final totals, and the badges
  (`lib/replay/badges.ts`) as `Seal`s with the reason under each — Flawless (the winner never lost
  life), Comeback (the winner was 10 or more life behind at some point), Turn-limit draw, Swift
  (won by turn 6), Long war (20 turns or more) — then each seat's blunders by severity when the
  game was reviewed.

## The Codex, the Loadout and the Advisor

Catalogue, Decks and Chat (MTG-63) lay out panels of their own instead of sitting in the hero
frame. Their root is `CodexScreen`, which carries `data-shell="open"`, so the same `codex.css` rule
drops the hero frame's fill, border and studs, so the land shows in the gaps between the route's
panels and nothing reads on it. Each panel is a `CodexPanel` (`components/codex/codex-panel.tsx`):
a `panel`-weight frame with its title on a plaque hung across the top edge (`PanelTitle`).

- **Codex** (`/catalogue`): three panels — Index (the filter rail), Codex (the grid), Loadout.
  Each filter section is headed by a bookmark tab sticking out of the rail's edge (on `lg` and
  up); a section with filters on carries their count and a set stone. The colour filter shows the
  gem sigils (colourless, which has no gem, keeps its chip). A text tile is an inventory slot:
  its rarity as a small rhombus in the rarity's metal beside the words (`RarityGem`; never the
  set symbol, never a coloured tile) and the owned count as a stack plate. The art view puts both
  under the caption, off the image. The drawer is a hero frame floating clear of the edges. The
  same filters, URL parameters and views as before.
- **Loadout** (the deck panel, beside the Codex and the Advisor, and whole on `/decks` as
  `DeckPanel wide`): the cards shelved by mana value (`loadoutRows`, 0 to 6+, then lands), each
  shelf a socket with the mana value and count beside its slots; the counts by kind on one line;
  the curve as a spell-slot bar; the colours as gems; the last simulation as a stat bar plus a
  line (games, starters, pilot, this list or an earlier one, a link to the run in the Arena),
  read from what `simulate_deck` left under `data/decks/simulations/<slug>/` through the
  benchmarks reader; the Arena export as a sealed scroll. On `/decks` the rack of decks is the
  second panel.
- **Advisor** (`/chat`): the deck builder as the Deckwright — `Portrait id="advisor"` (the
  initial until MTG-59's bust lands), its lines as dialogue boxes under its name, the visitor's
  set in from the other side, each tool call a chip saying what it is doing ("Consulting the
  codex", "Playing it against the starters") that opens onto the result as before, and two
  openers as dialogue choices that fill the box.

Mana costs stay text everywhere (`ManaCost`). `e2e/codex.spec.ts` holds these pieces in Plains and
Swamp, with axe's contrast rule over the Loadout and the Advisor; `e2e/chat.spec.ts` checks the
chips and the simulation line after a scripted build.

## Screenshots

`docs/design/screenshots/v2/<route>-<land>.png`, 1440×900, reduced motion, against
`pnpm web dev` with the repository's data, written by `node apps/web/scripts/screenshots.mjs
<base-url> [routes…]`. The current set was taken with the dev placeholders in place of MTG-59's
art: the concept backdrops resized and the sigils cut from `codex-sigils.png` (neither is
committed), and no frame art, so the frames are the CSS fallback.

`replay-<land>.png` is the e2e fixture game (`apps/web/e2e/fixtures/replay-game.json`) with the
fixture review beside it, at decision 151 (the game-losing block), served from a scratch
`MTG_LAB_DECKS_ROOT` and renamed from the script's output. It was taken with no art at all, so
the backdrop is the gradient and the intent tokens are the CSS fallback.

`camp-<land>.png` (MTG-64) were taken with the repository's runs, as a first visit (the
welcome), from a storage state whose open deck is a duplicate of the Reckless Raid starter made
through the Decks page in a scratch `MTG_LAB_DECKS_ROOT`, so it has no simulation yet.

`codex-`, `loadout-` and `advisor-<land>.png` (MTG-63) were taken with no art at all (every
component on its CSS fallback), named with the script's `name=/route` form and started from a
storage state (`SCREENSHOT_STATE`) whose deck and chat were made with the scripted stand-in
model against a scratch `MTG_LAB_DECKS_ROOT`.

## The Arena (MTG-61)

`/benchmarks` is the Arena; its URLs did not change. Roster on the left, Pilot Duels in the hero
frame in the middle, the Ladder and Quests on the right, the Campaign under them, and the old
run index last as "All runs". Each pilot has a page at `/benchmarks/pilots/<pilot>`, and a duel
cell opens the row pilot's page at the column pilot (`#vs-<pilot>`), where each line of the record
names the file it came from.

**Panels on the land.** Its `<main data-shell="open">` steps the shell's hero frame aside (the
`codex.css` rule above), and the page draws its own framed
panels (`ArenaPanel`: a `Frame` with its title on a plaque across the top edge). No shell code
changed. Text still sits only on panel surfaces; `e2e/arena.spec.ts` runs axe over it in all five
lands.

**Where the numbers come from** (`src/lib/arena/`). Every pilot named in a run, with:

| Stat | Source |
| --- | --- |
| record, win rate, rating | every pilot-vs-pilot result: a comparison's `pairs`, a deck run between two different pilots, a self-play run's `final.json` (`final`, the held-out seed) |
| decisions and cost per game | each comparison's `pilotResults`, weighted by games |
| blunders per 100 decisions | each annotated comparison's `blunders` index, all severities |

A stat with no source is not drawn. A pilot against itself (the starters run, greedy on both
seats) is a deck test, not a duel. `final.json` names neither policy, so the self-play run's
champion is `selfplay-v1` and its start `greedy-v1` — the `--promote` and `--init` defaults of
`selfplay.py`, which the one run on disk used.

**Rating.** Elo scale, fitted rather than streamed: the maximum-likelihood fit of Elo's own model,
P(a beats b) = 1 / (1 + 10^((R_b − R_a)/400)), to every game at once (Bradley–Terry; Hunter's MM
iteration in name order, to convergence). There is **no K**: the files hold aggregates with no
game order, and a K-factor stream would let whichever run was read last dominate. A draw is half a
win each, a failed game is not a game, each pilot plays one virtual draw against a 1500 anchor (so
a pilot with only wins stays finite), and the ratings are shifted to a mean of exactly 1500. Crests
are `rankBand`'s: bronze under 1400, silver 1400–1599, gold 1600–1799, mythic from 1800. On the
data of 2026-12-16 nobody is mythic.

**Quests** are runs that stopped short: a comparison with `skippedMatches` (planned = every
ordered deck pair × the pair's `gamesPerDeckPair`), or a deck run with games that did not
finish. **Campaigns** are deck runs, each opponent a boss with its emblem
(`emblem-<starter-slug>`, an octagonal medallion with the initials until MTG-59's art lands), the
record against it and a seal when the deck won more than it lost. By default the campaign is the
newest deck that is not one of its own bosses. Run directories may be grouped one level down
(`2026-12-16-starters/<deck>/`, `2026-12-16-blunders/<run>/`); such a run's URL is
`/benchmarks/<group>/<run>`.

## Camp and the milestones (MTG-64)

`/camp` is the home page: `/` redirects there (a 307 in `next.config.ts`), its tab comes first
and the name in the top bar links to it. Every other URL is unchanged. Like the Arena it is a
`<main data-shell="open">` of `ArenaPanel`s on the land; `lib/camp/read.ts` reads it through the
same doors the other screens use (`lib/benchmarks.ts`, `lib/decks.ts`, `lib/replays.ts`), and
`lib/camp/camp.ts` says the runs in sentences. Nothing on it is estimated.

| Panel | What it shows | Source |
| --- | --- | --- |
| Last deck | the open deck (the `mtg-lab.deck` cookie), else the built deck with the latest `updatedAt`: name, count/60, colour gems, the curve, the last simulation line, and Continue (the Decks page's `openDeck` action, which opens it in the catalogue) | `openDeckView`, `deckView` |
| Last run | the newest run (latest start day, then the summary written last): kind, day, headline, games, cost, links to its page and to its first game on disk | `summary.json`, the game files |
| Top pilot | the ladder's rank 1 as the Arena's character sheet, linking to the Arena | `pilotSheets` |
| Quests | the Arena's own Quests panel, the same detection (`questsOf`) | `summary.json` |
| New since last visit | runs, built decks and reviewed games written after the visit's cutoff | file times, below |

Each panel has an empty state. The sound switch sits under the title.

**New since last visit** (`lib/camp/news.ts`). A run's time is its newest `summary.json`'s mtime,
a built deck's its own `updatedAt`, a reviewed game's its `game-<i>.annotations.json`'s mtime. The
browser keeps `{ since, last }` in `localStorage` (`mtg-lab.camp.visit`): `last` is when Camp was
last drawn, `since` the cutoff of the visit in progress. A Camp view more than 30 minutes after
`last` starts a new visit whose cutoff is that `last`; within 30 minutes the cutoff stays, so a
reload does not empty the list. The first visit has no cutoff: Camp says welcome and lists the
five newest things on disk. Times are the server's clock, the one that wrote the files. The server
sends the 40 newest items; the panel shows eight and counts the rest.

**The milestone** (`components/codex/milestone.tsx`, one `MilestoneStage` in the shell). Three
events, detected by the pure rules in `lib/camp/milestones.ts`:

- **A run finished**: a run with no shortfall that this browser has not seen finished. Several
  at once are one milestone ("3 runs finished"). Watched on Camp and on the Arena.
- **A new top pilot**: the ladder's leader differs from the one this browser saw lead last.
- **A deck reached sixty**: the open deck's saved count moved to exactly sixty from anything
  else, watched in the deck provider (catalogue, Decks, Chat). Once per deck: 59 and back to 60
  is tuning.

A browser with no record (`mtg-lab.milestones`) only writes one on its first look, since what
was on disk before it ever looked is not news; the sixty list is kept apart
(`mtg-lab.milestones.sixty`). The record is written before anything is celebrated, so a milestone
fires once and a reload never replays it. The stage shows one at a time for 3.2 s: a banner on a
flat panel, the seal stamped onto its top edge, a burst of at most 48 of the land's embers from
behind it (`burst`, `stepBurst` in `lib/codex/embers.ts`), and a fade. It never takes a pointer.
Under `prefers-reduced-motion` nothing is drawn or played, though the milestone is still
announced through the stage's `aria-live` region, which announces every milestone.

**Sound** is off by default. The "Milestone sound" switch on Camp (`aria-pressed`, kept in
`mtg-lab.sound`) turns it on and plays the chime once. The chime is synthesised with WebAudio
(`lib/codex/chime.ts`: a rising four-note bell arpeggio, two partials a note, exponential decay),
so there is no audio file. A browser holds the `AudioContext` until the page has had a click,
so a milestone on a cold load may be silent.

`e2e/camp.spec.ts` covers `/` landing on Camp, the panels in Plains and Swamp with axe's
contrast rule, the visit rule's three states, a run milestone firing once and not on the reload,
the same under reduced motion (announced, never drawn), the sound switch, and a deck reaching
sixty once. `/camp` is in the 400 KB art budget check.

## Left for later

- MTG-59's art is partial: the Greedy and Deckwright portraits, the starter emblems, the rank
  crests and the seal are still to be painted, so those draw their CSS fallback.
- `codex-`, `arena-`, `pilot-` and `replay-<land>.png` were retaken on 2026-12-16 with the art
  as it stands (backdrops, sigils, frames, five portraits); `loadout-`, `advisor-`, `catalogue-`
  and `benchmarks-<land>.png` predate it. Retake all of them with `scripts/screenshots.mjs` once
  the art set is whole.
