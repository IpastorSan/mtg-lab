# mtg-lab as a game — redesign plan

Status: **approved 2026-12-16 — Planar Codex, one theme per colour.** The build follows § Build plan;
phase 2 (design system v2 and the shell) is built and recorded in `docs/design/codex.md`.
Research behind it: `docs/design/research-game-ui.md`. Concept frames: `design/candidates/concepts/`
(gitignored; regenerate with `design/scripts/concepts.mjs`, $1.08 on the ledger).

## The goal

Today the app is a calm parchment "rulebook": five land themes, text-first card tiles, a few
watercolour washes. It reads well and feels like a document. The goal is for it to feel like a
**game**: an RPG dashboard where the pilots are characters, the benchmark is an arena, the deck is
a loadout and the chat is an advisor, dressed in painted fantasy art we generate ourselves.

## What the research says (short)

- **Ornament goes on frames, never inside data.** Hearthstone, Runeterra and every praised game UI
  build the feel from a few physical materials (wood, brass, leather, parchment, stone) on panel
  borders and backdrops; Darkest Dungeon, Diablo IV and Baldur's Gate 3 were criticised for clutter
  and saturated rarity colours inside the content. Tables stay as plain as 17lands or poe.ninja.
- **Map our screens to game screens**: pilots → character sheets; benchmark matrix → the Arena,
  with a ladder; deck → loadout; replay → battle chronicle with intent icons and end-of-game badges;
  chat → advisor dialogue with a portrait; runs in progress → quests with progress bars.
- **Juice only at milestones**, the Balatro lesson without its data hiding: a run finishing, a new
  top pilot, a deck reaching sixty. Particles in one capped canvas; sound off by default; everything
  off under `prefers-reduced-motion`.
- **Fonts** (all open licence): Cinzel or Marcellus SC for headings and labels, Alegreya for prose
  and chat, a tabular-figure face for stats. Cormorant, IM Fell and Uncial are display-only.
- **Art pipeline**: one style bible prefix, 3–6 approved "golden" images reused as references, then
  a FLUX style LoRA trained on our own approved output (about $2) to lock the house style. Frames
  generated symmetric and flat-lit for nine-slicing; transparency by background removal. The whole
  asset set is estimated under $30.
- **Legal**: unchanged guardrails (no Wizards marks, no mana symbols or look-alikes, no card frames,
  Scryfall images untouched and credited). New: say on the site that the UI art is AI-generated and
  is not Magic art, and never train on or prompt with card art.

## Three art directions

All three share the same layout, components and data. They differ in materials and light.

| | War Table | Planar Codex | Expedition Journal |
| --- | --- | --- | --- |
| Materials | dark oak, brass, oxblood leather, parchment insets | slate, silver filigree, dark glass, faint runes | parchment pages, ink, watercolour, wax seals, gilt vines |
| Light | candlelight at night, warm amber | moonlight, cool blue, one jewel accent | daylight |
| Feels like | Hearthstone's tavern, a commander's tent | an arcane observatory, Runeterra / Arena | an adventurer's book, Slay the Spire's map |
| Readability | dark ground, cream data panels | dark ground, light text on glass | light ground, like today |
| Distance from today | far | farthest | closest |
| Risk | brass-and-gold can look stock | glow and runes date fast; drifts toward Arena's look | can stay too "document", less game |

**Chosen: Planar Codex, one theme per colour** (Ignacio, 2026-12-16). The five land themes stay,
each one the same ruined observatory set in its land: White on a golden plateau in white marble and
gold, Blue on a moonlit sea cliff, Black half-drowned in a midnight swamp, Red among lava and volcanic
peaks, Green swallowed by an ancient forest. Each theme restyles the panels (marble and gold,
slate and silver, obsidian and bone, basalt and bronze, mossy stone and bronze vines) and its accent
glow. The concept frames `codex-<land>-backdrop` and `codex-<land>-arena` are the golden references.

**Theme picker**: a floating pill in the lower-right corner, built like the portfolio's
`AccentPicker` (`portfolio-site-v2/components/AccentPicker.tsx`: a label with the current name, one
`aria-pressed` button per choice, `data-*` on `<html>`, a head script so a returning visitor never
sees the wrong theme). Each button is the colour's **sigil**, a faceted gem with its own cut: pearl
hexagon (White), sapphire oval (Blue), onyx shield (Black), ruby trillion (Red), emerald step-cut
(Green). The real colour symbols are mana symbols, which the Fan Content Policy forbids, so the
sigils are deliberately not circles and use none of the five mana motifs.

What the comps got wrong, and the build must not repeat: one Codex comp drew a logo close to a
Wizards mark; a Journal comp invented a ladder entry named after a Warcraft character; the
backdrops painted fake signatures in a corner; every comp invented levels and numbers. In the build,
every number is real data and every generated image is reviewed against brief § 0 before it ships.

## The screens

**Shell.** Painted top bar with tab plaques (Catalogue, Decks, Chat, Arena, Replays), a land banner
picker instead of the five buttons, one darkened painted backdrop per screen behind the content, the
footer disclaimer plus "UI art is AI-generated".

**Arena** (today's Benchmarks) — the showcase, and the first screen to build.
- **Roster**: each pilot is a character sheet: generated portrait, a title (Greedy the Quartermaster,
  Random the Fool, Clef the Oracle, the policy pilots as the Apprentice and the Veteran, the LLM pilot
  as the Scholar), and stat bars from real data: win rate, games played, decisions and cost per game,
  blunders per 100 decisions (MTG-29).
- **Rank, not fake levels**: an Elo rating computed from every compare run, shown as a rank crest
  (bronze, silver, gold, mythic by rating band). Levels come from games played, if wanted.
- **Pilot Duels**: the existing win-rate matrix, unchanged inside, framed as the arena.
- **Ladder** beside it, and each matrix cell opens a duel record (the matchup page).
- **Quests**: runs in progress or interrupted (MTG-47's resume) with progress bars and cost so far.
- **Campaign**: a deck's run against the starters, each starter as a boss card with a generated
  emblem (no Wizards art), the record against it and a "defeated" seal.

**Replays** — battle chronicle. The board stays the same data, inside framed zones; life as a large
gem per player; the turn timeline as a scroll; each decision as a log line with an intent icon
(attack, block, cast, pass, mulligan); blunder flags from `arena annotate` as marks on the timeline;
an end-of-game badge screen (Flawless, Comeback, Turn-limit draw, Most decisions).

**Catalogue** — the codex. Filters as bookmark tabs on a book edge, the grid as an inventory of card
tiles with a rarity gem and an owned-count, the art view (Scryfall images, untouched, credited) as
the default. No tint on any card image.

**Decks** — the loadout. Sixty slots grouped by mana value like an inventory row, the curve as a
spell-slot bar, colours as faceted gems (never circles), a "power" line from the last simulation, the
Arena export as a sealed scroll.

**Chat** — the advisor. The deck builder becomes a named advisor (the Deckwright) with a portrait;
tool calls render as "consulting the codex…" chips; the deck loadout stays beside it.

**Camp** (new home page). Last deck, last run, top pilot, quests in progress, a "new since last
visit" list. Optional; can wait.

## Design system changes

- Tokens v2: materials (oak, brass, leather, parchment) and the five banner accents; contrast
  re-measured, 4.5:1 for all text on panels.
- Components: `Frame` (nine-slice `border-image`, three weights: hero, panel, hairline), `Plaque`
  (tabs and headings), `StatBar`, `Gem` (five colours, faceted), `Portrait` (arched mask),
  `RankCrest`, `Seal` (badges), `Backdrop` (one painted layer, darkened, vignette), `Embers` (one
  capped particle canvas, off under reduced motion), `Milestone` (the one big effect).
- Fonts: Cinzel or Marcellus SC (headings, labels), Alegreya (prose, chat), Plex Mono stays for
  numbers. Beleren and MPlantin stay out.
- shadcn primitives are restyled, never forked, as today.
- Performance budget: at most 400 KB of art per route, AVIF/WebP, only the backdrop gets
  `fetchpriority=high`; Lighthouse performance ≥ 90 on Catalogue.

## Assets

| Set | Count | Model | Estimate |
| --- | --- | --- | --- |
| Style bible + golden set (exploration) | ~20 | Flux 2 Pro, Nano Banana Pro | $3 |
| Style LoRA training | 1 | FLUX LoRA trainer | $2 |
| Screen backdrops (shell × 5 lands, Arena, Replays, Codex, Armoury, Study) | 10 | LoRA | $1 |
| Pilot portraits | 6–8 | LoRA, references | $2 |
| Starter "boss" emblems | 10 | LoRA | $1 |
| Frames and plaques (nine-slice) | 6 | Nano Banana edit + background removal | $3 |
| Gems, crests, seals, intent icons | ~40 | Recraft style (vector) | $3 |
| Rerolls (×3) | | | $10 |
| **Total** | | | **≈ $25** |

The ledger's cap in `design/scripts/fal-lib.mjs` is raised to $30 for the build ($3.83 spent on
concepts).

## Build plan

Each phase is a tracker issue for an Opus agent in a worktree, verified and merged as usual.

1. **Style bible and golden set** — pick the direction's prompt prefix, generate ~20, you approve
   3–6 golden images, train the LoRA, write `docs/design/art-bible.md`. *Needs your review of the
   golden set.*
2. **Design system v2** — tokens, fonts, the components above, the shell, the backdrop layer,
   reduced-motion and contrast checks, Playwright screenshot per land.
3. **Arena** — roster, Elo, duels, ladder, quests, campaign. Needs the portraits and emblems.
4. **Replays** — chronicle, intent icons, blunder marks, end badges. Parallel with 5.
5. **Catalogue, Decks, Chat** — codex, loadout, advisor. Parallel with 4.
6. **Camp and milestones** — home page, the milestone effect, opt-in sound.

Phases 1–2 are sequential; 3–5 can run as parallel agents once 2 lands; 6 is last. The existing
Playwright suite (32 tests) must stay green throughout; screenshots per land go to
`docs/design/screenshots/v2/`.

## Decisions taken

1. Direction: Planar Codex, one theme per colour, observatory per land (Ignacio).
2. Theme picker: lower-right pill like the portfolio's, with our own gem sigils (Ignacio; sigils
   instead of mana symbols for the Fan Content Policy).
3. Pilot personas with titles, as in § Arena — a default, easy to drop.
4. Art budget cap $30.
