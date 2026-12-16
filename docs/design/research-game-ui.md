# mtg-lab redesign research: game-like UI with painterly AI art

Researched 2026-12-16. Sources are inline. Where a claim comes from my own knowledge of a game or site rather than a page fetched in this session, it is marked *(unverified this session)*. Two primary reference sites, gameuidatabase.com and scryfall.com/docs/api/images, returned HTTP 403 to the fetcher. Their content is cited through search snippets and secondary coverage.

---

## 1. Game UI patterns mapped to mtg-lab screens

**Where to look for references.** [Game UI Database](https://www.gameuidatabase.com/), Edd Coates' project, is the largest library: over 55,000 screenshots and more than 1,700 videos from 1,341 titles at its 2.0 relaunch ([Game Developer](https://gamedeveloper.com/design/game-ui-database-relaunches-with-new-features-video-support-and-over-55-000-screenshots), [80.lv](https://80.lv/articles/game-ui-database-2-0-has-been-released)). You can filter it by screen type (inventory, character sheet, deck builder, end-of-match stats and so on). [Interface In Game](https://interfaceingame.com/about/) is smaller (300+ titles at launch) and includes video clips of transitions ([Gigazine](https://gigazine.net/gsc_news/en/20210511-interface-in-game)).

**Design principle worth stealing.** Hearthstone's GDC 2015 talk ("How to Create an Immersive User Interface", Derek Sakamoto) is summed up as "our game is UI": the client is a physical box on a tavern table, and an interface that gets too complicated is read as a sign that the design is too complicated ([GDC Vault](https://gdcvault.com/play/1022036/Hearthstone-How-to-Create-an); recap via [Game Developer](https://gamedeveloper.com/design/video-designing-an-immersive-user-interface-for-i-hearthstone-i-)). Legends of Runeterra deliberately took a *skeuomorphic, materials-based* approach. Each UI element is a physical material (metal, stone, cloth) chosen to fit the world ([Riot, Spirit Blossom visual design](https://riotgames.com/en/news/complementary-visual-design-in-spirit-blossom), [Riot "Materials of Runeterra" on Dribbble](https://dribbble.com/shots/11295658-Materials-of-Runeterra)). This is the most useful idea for mtg-lab: **a small set of materials (vellum, oak, iron, brass, wax) rather than a "theme"**.

| Pattern | What it is | Who does it well | mtg-lab screen |
|---|---|---|---|
| **Character sheet / stat panel** | Portrait, name and class, then a block of primary stats with derived stats below | BG3 character sheet; Diablo IV paperdoll *(unverified)* | **Pilots** become characters: a portrait (AI art), an archetype as their "class", stat rows for win rate, games, cost per game, blunder rate and average decision time |
| **Arena ladder / tournament bracket** | Ranked list with tier badges; head-to-head grid; bracket tree | MTG Arena / Hearthstone rank ladders *(unverified)* | **Benchmark matrix**: keep the heatmap grid (it is the truthful view) and frame it as "the Arena". Add a ladder sidebar with rank, crest and record. Head-to-head cell opens a "duel record" |
| **Loadout / inventory grid** | Fixed slots with item tiles, rarity-tinted borders, hover tooltips | Diablo series inventory; rarity colour-coding was popularised by Diablo I/II ([Medium fan redesign](https://medium.com/@superscott597/diablo-inventory-ui-fan-redesign-figma-ue4-part-i-ae967d6c4917)) | **Deck panel**: 60 slots grouped by curve "row"; the curve as a bar chart styled like a spell-slot bar; colour pips drawn as *own* coloured gems, not mana symbols |
| **Rarity tiers** | Colour and frame weight scale with rarity | Diablo; Hearthstone gems | Catalogue cards: a small rarity gem *beside* the Scryfall image, never on it. Beware the Diablo IV lesson: players complained that saturated rarity backgrounds were "too much in your face" compared with the subtle highlights of the BlizzCon build ([Blizzard forums](https://us.forums.blizzard.com/en/d3/t/diablo-iv-ui-ux-feedback-from-a-graphic-designer/9549), [visual-clarity thread](https://us.forums.blizzard.com/en/d4/t/inventory-item-visual-clarity-is-a-growing-issue/177655)) |
| **Collection / codex** | Browsable grid with filters on a "book" or shelf | Hearthstone collection book; Marvel Snap collection *(unverified)* | **Catalogue**: a codex with tabbed filter "bookmarks" along the edge. Keep search dense and fast |
| **Battle log / combat board** | Turn-indexed log beside a board; intent icons telegraph what happens next | Slay the Spire telegraphs enemy intent, which gives "near-perfect information" ([PC Gamer review](https://pcgamer.com/slay-the-spire-review)); StS2 now shows multiple intents side by side instead of stacked ([Untapped StS2 guide](https://sts2.untapped.gg/guides/how-to-read-enemy-intent)) | **Replay viewer**: the board in the centre, a turn timeline as a "chronicle" scroll, and each AI decision as a log entry with an intent-style icon (attack, block, cast, pass). Life as a large numeric gem per player |
| **End-of-run summary / badges** | A recap screen with highlights | StS2 end-of-run badges, planned for run history too ([PC Gamer](https://www.pcgamer.com/games/card-games/slay-the-spire-2-adds-end-of-run-badges-to-let-you-know-what-was-unique-about-each-adventure-in-latest-beta-patch)) | **Replay end screen** and **benchmark run summary**: badges such as "Flawless", "Comeback" or "Most expensive game" |
| **Quest log** | List of objectives with status and progress bars | Generic RPG pattern | **Benchmark jobs / runs in progress**: each run is a "quest" with an XP-style progress bar (games done / planned) and its cost so far |
| **XP / progress bars** | Segmented, filling bars with a value and a cap | Marvel Snap collection level (criticised for being scattered across the screen ([Twinfinite](https://twinfinite.net/marvel-snap/5-things-marvel-snap-needs-to-be-even-better-than-it-already-is/))) | Win-rate bars, budget used, run progress. Lesson: put all progress in **one** place |
| **NPC / advisor dialogue** | Portrait plus dialogue box; choices as buttons | BG3 and Inscryption's narrator *(unverified)* | **Chat deck builder**: the agent is a named "Deckwright" advisor with a portrait; tool calls render as "consulting the codex…" chips; suggested actions as dialogue choices |
| **Juice / feedback** | Numbers that pop, shake and burn on big events | Balatro: the score UI "catching fire" ([Kotaku](https://kotaku.com/best-video-game-moment-2024-astro-bot-marvel-dragon-age-1851733392/15)); feedback treated as core, not polish ([Blake Crosley](https://blakecrosley.com/guides/design/balatro)). But Balatro also *hides* data on purpose so it doesn't become a spreadsheet ([GMTK](https://gmtk.substack.com/p/balatros-cursed-design-problem)) | Use juice only at moments: a benchmark finishing, a new top pilot, the deck reaching 60. Never hide the data, because mtg-lab *is* the spreadsheet |
| **Ornate frames / nine-slice panels** | Painted panel art stretched with fixed corners | Darkest Dungeon, Hearthstone, Diablo | All panels. See section 2 |
| **Diegetic UI** | The UI exists in the world (box on a table, book, map) | Hearthstone's tavern box; Inscryption's table *(unverified)* | Light touch only: the app shell as a war-table or desk seen from above, the deck as a box. Don't make navigation diegetic |

**Cautionary examples.** Darkest Dungeon's gothic art is praised, but reviewers found its interface "needlessly complex and unintuitive", with "obscure little icons" ([GameSpot](https://www.gamespot.com:443/articles/the-gothic-sensibilities-of-darkest-dungeon/1100-6424880/)). Larian's design lead said BG3's UI team cut ideas to fit the complexity, and the game's most downloaded mod (about 8M downloads) is a UI improvement ([GamesRadar](https://www.gamesradar.com/games/rpg/divinity-lead-says-were-taking-notes-on-all-of-the-ui-mods-for-baldurs-gate-3-we-had-more-improvements-in-mind-that-we-just-couldnt-cram-into-our-releases)). Even AAA ornate UIs lose on clarity, so **ornament goes on the frame, never inside the data**.

---

## 2. Feeling like a game without wrecking readability or performance

**Nine-slice frames with CSS `border-image`.** One painted PNG or WebP becomes four fixed corners, four stretched or repeated edges and an optional centre (`border-image-slice: N fill`) ([MDN](https://developer.mozilla.org/docs/Web/CSS/border-image-slice), [MDN interop 2023](https://developer.mozilla.org/en-US/blog/border-images-interop-2023)). Browser support is broad and interoperable since Interop 2023. Edges stretch badly when slices differ in size, so design frames with uniform edge widths and use `border-image-repeat: round` for ornament ([Smashing, 2024](https://www.smashingmagazine.com/2024/01/css-border-image-property)). Practical rules:
- Use 2–3 frame weights only: a heavy "hero" frame for page headers and the pilot portrait, a medium frame for cards and panels, and a hairline frame (pure CSS) for table cells and dense lists.
- Keep frame art small (one 256–512 px WebP each). The centre should be a flat or low-contrast parchment or leather fill so text sits on a calm surface.
- `mask-border` lets you cut ragged edges, but support is limited ([MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/mask-border-slice)). Avoid it, or use it only as an enhancement.

**Layered painted backgrounds.** Put one large painted vista per screen (catalogue = library, deck = armoury, chat = advisor's study, replay = battlefield, benchmark = arena) *behind* the content. Darken and blur it under a vignette so panels stay readable. Use AVIF/WebP with `fetchpriority` only on the hero. Parallax: 1–2 layers, transform-only and GPU-friendly, disabled under reduced motion.

**Motion and particles.** Ember or dust particles belong in one canvas layer, capped at a low count, paused when the tab is hidden and off under `prefers-reduced-motion`. web.dev names parallax, surprising reveals and autoplay as the usual offenders, and notes that JS animations must listen for the preference changing themselves ([web.dev](https://web.dev/articles/prefers-reduced-motion), [web.dev Learn: motion](https://web.dev/learn/accessibility/motion)). Sound is off by default, with a toggle in the header. (I did not verify Chrome's autoplay policy in this session. Browsers generally block audio before a user gesture, which also argues for opt-in.)

**Fonts (all OFL on Google Fonts).** Judged for headings vs. 13–16px UI text:

| Font | Verdict |
|---|---|
| **Cinzel** | Roman-inscription capitals ([Google Fonts](https://fonts.google.com/specimen/Cinzel/about)). It reads strongly as "fantasy game" and is fine for H1–H3, nav labels and stat labels in caps with letter-spacing. Never use it for body text (it is capitals and small caps only, from my knowledge). Risk: very common in fantasy UIs, so it can look templated |
| **Cormorant (Garamond)** | Display face with high contrast; the hairlines thin out at 14–16px on low-DPI screens ([Cormorant on Behance](https://behance.net/gallery/28579883/Cormorant-an-open-source-display-font-family), [madegooddesigns](https://madegooddesigns.com/cormorant-alternatives/)). Headings only, at 24px and up |
| **IM Fell (DW Pica, English…)** | A digitisation of 17th-century Fell types with an intentionally rough texture ([Figma fonts](https://www.figma.com/fonts/im-fell-dw-pica/)). Lovely for flavour quotes and chronicle headings, poor for numbers and small UI |
| **Alegreya / Alegreya SC** | Designed for literature, with a "dynamic, varied rhythm" for long reading ([Google Fonts](https://fonts.google.com/specimen/Alegreya/about), [CTAN](https://www.ctan.org/tex-archive/fonts/alegreya)). It has calligraphic warmth, and the SC cut is a great label face. **Good body candidate** at 15–16px. Alegreya Sans pairs with it for dense tables |
| **Spectral** | Commissioned by Google as a "screen-first" serif for text-rich environments, with seven weights and small caps ([Google Design](https://design.google/library/spectral-new-screen-first-typeface), [Production Type](https://productiontype.com/article/spectral-a-new-screen-first-typeface)). **Safest body serif** at 13–16px, though less "fantasy" than Alegreya |
| **Marcellus / Marcellus SC** | Flared Roman capitals with lowercase. Good for buttons and tab labels; thin for body *(judgement, not sourced)* |
| **Uncial Antiqua** | A strong medieval-Celtic flavour that is hard to read beyond a few words. Logo or decorative initials only *(judgement)* |

Recommended stack: **Cinzel** (or Marcellus SC, for a less common look) for headings and labels, **Alegreya** for prose and chat, **Alegreya Sans** or a tabular-figure sans for tables and stats, and tabular numerals everywhere in the benchmark. Avoid IM Fell and Uncial in the UI chrome.

**Web fan tools: what works, what looks cheap** *(observations from my knowledge, not re-checked visually this session)*:
- **17lands, Untapped.gg, poe.ninja**: flat, dark and dense; no fantasy chrome. They work because the numbers are the product. This is the floor for the benchmark tables: whatever chrome you add, the table inside must read like these.
- **Moxfield / Archidekt**: a card-art crop as a deck banner behind the title is a cheap, effective "game" feel. Note the Scryfall art-crop credit issue below.
- **Maxroll planners (D4Planner, PoE2 planner)**: in-depth game-styled builders with item tooltips that mimic in-game tooltips ([Maxroll](https://maxroll.gg/d4/news/d4planner-is-live), [GamesRadar](https://www.gamesradar.com/diablo-4s-first-build-planner-is-live-and-its-incredibly-in-depth)). Tooltips are the cheapest place to borrow game styling.
- **What looks cheap**: stock "gold gradient + drop shadow" text, Papyrus-style fonts, low-res stretched frames, ornaments inside table cells, every panel the same heavy frame, and particles everywhere. An itch.io commenter praises gothic UIs that *avoid* "the overuse of fancy fonts" ([itch.io](https://itch.io/post/12113103)).

---

## 3. AI image generation for painterly UI assets (December 2026)

**Prices (verified on provider pages this session; they change often):**

| Use | Model / route | Price |
|---|---|---|
| Hero paintings, portraits (best prompt adherence, multi-reference) | Nano Banana Pro (Gemini 3 Pro Image) on fal | $0.15/image ([fal pricing](https://fal.ai/pricing)); Google direct was about $0.134 at 1K/2K and $0.24 at 4K at launch ([Neowin](https://www.neowin.net/amp/google-announces-gemini-3-pro-image-nano-banana-pro-image-generation-and-editing-model/)). Accepts up to **14 reference images** per prompt ([Vertex docs](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/models/gemini/3-pro-image)) |
| Cheaper variants with style references | Nano Banana 2 on fal $0.08; original Nano Banana $0.0398 ([fal](https://fal.ai/pricing)). OpenRouter also lists Nano Banana 3 and 2.1, priced per token ([OpenRouter](https://openrouter.ai/models?output_modalities=image)) |
| Bulk / iterating | FLUX 2 on fal $0.012/MP; FLUX 2 Flash $0.005/MP; FLUX.2 Pro $0.03/MP on OpenRouter; FLUX 3.1 from $0.0075/image on OpenRouter ([fal](https://fal.ai/pricing), [OpenRouter](https://openrouter.ai/models?output_modalities=image)) |
| **Locked house style** | FLUX.1 [dev] style LoRA: training about $2 per 1,000 steps (`flux-lora-fast-training`, `is_style: true`, trigger word), inference $0.035/MP ([fal guide](https://fal.ai/learn/devs/how-to-fine-tune-flux-with-the-api), [fal style LoRA blog](https://blog.fal.ai/training-flux-style-lora-on-fal-ai)). A FLUX 2 trainer also exists ([fal](https://fal.ai/models/fal-ai/flux-2-trainer/llms.txt)) |
| **Transparent PNG** (frames, icons, gems) | gpt-image-2.5 family, `background="transparent"`, `output_format="png"` ([OpenAI cookbook](https://developers.openai.com/cookbook/examples/multimodal/transparent-image-assets-for-campaigns-and-presentations)). Support for gpt-image-2 transparency is reported as dropped in favour of 2.5 ([community thread](https://community.openai.com/t/transparent-backgrounds-are-now-available-in-preview-for-gpt-image-2-in-the-api/1391541)), so confirm before building on it. On OpenRouter: $8/M input and $30/M output image tokens. Fallback: generate on a flat background, then remove it with BRIA RMBG 2.0 ($0.018) or BiRefNet on fal |
| Icons / vectors with style reference | Recraft V4 Styles: a style from 1–10 reference images; $0.035 raster / $0.05 vector per image, style creation $0.005, background removal $0.01, crisp upscale $0.004 ([Recraft API pricing](https://www.recraft.ai/docs/api-reference/pricing)). Recraft V4.1 Flash costs $0.007 on OpenRouter |
| **Seamless tiles** (parchment, leather, stone) | Ideogram V4 Tiling and Z-Image Turbo Tiling (about $0.02/MP) endpoints on fal ([fal Ideogram tiling](https://fal.ai/models/ideogram/v4/tiling/llms.txt), [fal Z-Image tiling](https://fal.ai/models/fal-ai/z-image/turbo/tiling/llms.txt)) |
| Upscale | SeedVR2 $0.001/MP, with a seamless-preserving variant ([fal](https://fal.ai/pricing), [fal SeedVR seamless](https://fal.ai/models/fal-ai/seedvr/upscale/image/seamless/llms.txt)); Recraft crisp upscale $0.004 |
| Ideogram 3.0 (text in images) | $0.03 / $0.06 / $0.09 per image by tier ([Ideogram docs](https://docs.ideogram.ai/plans-and-pricing)); not needed unless you want lettering |

**Budget estimate:** 5 backgrounds, 10 pilot portraits, 6 frames, about 40 icons and 3 tiles, generated with roughly 4× rerolls, costs well under $30 even on Nano Banana Pro.

**Style consistency, in order of strength:**
1. **Style bible + fixed prompt prefix + negative constraints.** Keep one shared text block for every asset (medium, palette, lighting, brushwork), plus per-asset subject text.
2. **Reference images.** Pick 3–6 "golden" generations and pass them as style references to every later call (Nano Banana Pro takes up to 14; Recraft V4 Styles builds a reusable style from 1–10).
3. **Style LoRA on FLUX dev**, trained on about 15–30 of your own approved generations, never on scraped card art. This is the strongest lock and cheap (about $2).
4. **Seeds** help with rerolls of the *same* prompt but don't carry style across subjects. Treat them as reproducibility, not consistency.
5. **Post-pass.** One shared colour grade (a LUT or CSS-independent batch grade in Sharp or ImageMagick) and one shared grain overlay unify assets from different models.

**Prompt vocabulary (technique and material words, no names).** Base prefix, for example:
> *"Traditional fantasy illustration, oil and acrylic on illustration board, visible confident brushstrokes, thin glazing layers, warm umber underpainting showing through, chiaroscuro lighting from a single warm source, rich saturated jewel tones against earthy shadows, atmospheric perspective, soft lost-and-found edges, slightly varnished surface sheen, painted circa late 1990s for a collectible card game, no text, no border, no logo, no symbols."*

Useful modifiers: *gouache on toned paper* (icons), *alla prima* (looser), *sfumato*, *impasto highlights*, *scumbled sky*, *canvas tooth*, *craquelure* (aged frames), *gilt gesso*, *repoussé brass*, *tooled leather*, *illuminated-manuscript marginalia* (frames), *heraldic enamel* (gems). For frames: *"ornamental border only, empty centre, symmetrical, front-on orthographic view, flat even lighting"*. Symmetry and flat lighting make nine-slicing work. Negative constraints: *"no mana symbols, no card frame, no text box, no circular coloured cost icons"*.

**Practical tips.** Generate frames at 1024 px and cut the slices yourself. Use gems or icons for the five colours that are deliberately *not* circular cost pips (e.g. faceted gem shapes or banners) so they never read as mana symbols. Portraits: 3:4 with the head in the upper third so a circular or arched mask works.

---

## 4. Legal notes

**Wizards Fan Content Policy** ([text](https://company.wizards.com/en/legal/fancontentpolicy)):
- You may not use Wizards' logos or trademarks. The FAQ-style list of forbidden marks explicitly includes **mana symbols, guild symbols and the planeswalker symbol**. This confirms the existing rule, and it extends to AI-generated look-alikes of those symbols.
- Fan content must be free: no selling or licensing; sponsorship, ads and donations are allowed.
- It must be clearly unofficial. Required disclaimer: *"[Title] is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC."*
- The policy text **does not address art-style imitation or AI-generated content** (checked in this session). A generic painterly style is not something the policy restricts; reproducing the card frame or symbols would fall under trademark and trade dress.

**Wizards and AI.** Wizards bans generative AI in *its own* final Magic products and vendor work ([Wizards announcement](https://magic.wizards.com/en/news/announcements/an-update-on-generative-ai-tools-and-magic), [mtg.wiki summary](https://mtg.wiki/page/Generative_AI)). I found **no rule on AI art in fan content**. The reputational risk is real: the community reacted strongly when Wizards used AI in marketing ([PC Gamer](https://www.pcgamer.com/wizards-of-the-coast-reverses-course-admits-to-using-ai-in-promotional-image-well-we-made-a-mistake-earlier)). Recommendations: say in the footer or about page that UI art is AI-generated and is not Magic art; never place generated art where it could be mistaken for a card; never prompt with or train on Wizards card art. The mtg.wiki page notes a lawsuit alleging Midjourney trained on Magic art.

**Scryfall image guidelines** ([scryfall.com/docs/api/images](https://scryfall.com/docs/api/images), quoted via search because the page returned 403):
- Do not cover, crop or clip the copyright or artist name on card images.
- Do not distort, skew or stretch; do not blur, sharpen, desaturate or colour-shift.
- Do not add your own watermarks, stamps or logos to card images.
- Do not imply that someone other than Wizards made the card or that it comes from another game.
- Data and images are provided under the Fan Content Policy; repeated misuse can get API access restricted.
- Consequences for the redesign: **no frame overlaid on a card image** (put the frame *around* it, with padding); **no hover tint, glow or filter on the image itself** (apply effects to the container); the rarity gem sits outside the image. If you use `art_crop` as a banner (the Moxfield pattern), it has no artist line, so show the artist credit next to it. I could not verify Scryfall's exact wording on art_crop attribution.

---

## Unverified or open
- gameuidatabase.com and Scryfall's images page returned 403; their content comes from secondary sources and search snippets.
- No primary design write-ups were found for BG3's character sheet, the Marvel Snap UI or Inscryption; mappings for those rely on general knowledge.
- Model versions are moving fast (OpenRouter lists Nano Banana 3, GPT Image 2.5/2.6 and FLUX 3.x). The prices in section 3 were read on 2026-12-16 and token-priced models have no fixed per-image figure.
