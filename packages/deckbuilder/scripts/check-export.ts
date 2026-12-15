/**
 * The e2e's verdict on an exported deck: reads the Arena text back against the
 * pool and holds it to what the request asked for — sixty cards, legal for
 * Standard, only red pips. Engine support is reported, not required, since a
 * real model may reach for a `partial` card when the skill allows it.
 *
 *   node packages/deckbuilder/scripts/check-export.ts <deck.txt>
 *
 * Runs on the package's build (`pnpm cards build` makes it). Exits 1 with the
 * reason on any failure.
 */
import { readFileSync } from 'node:fs';

import { colorPips, COLORS, DECK_SIZE, fromArenaText, totalCards } from '@mtg-lab/deckbuilder';
import { formatValidation, openToolContext, validationReport } from '@mtg-lab/deckbuilder/tools';

const [file] = process.argv.slice(2);
if (file === undefined) {
  console.error('usage: check-export.ts <deck.txt>');
  process.exit(2);
}

const tools = openToolContext(process.cwd());
try {
  const deck = fromArenaText(readFileSync(file, 'utf8'), tools.pool);
  const report = validationReport(deck, tools.pool, tools.support);
  const pips = colorPips(deck, tools.pool);
  const offColor = COLORS.filter((color) => color !== 'R' && pips[color] > 0);
  const main = totalCards(deck);
  console.log(formatValidation(report));

  const failures = [
    main === DECK_SIZE ? null : `${String(main)} main-deck cards, not ${String(DECK_SIZE)}`,
    report.legal ? null : 'not Standard-legal',
    pips.R > 0 && offColor.length === 0 ? null : `not mono-red (pips: ${JSON.stringify(pips)})`,
  ].filter((failure) => failure !== null);
  if (failures.length > 0) {
    console.error(`FAIL ${file}: ${failures.join('; ')}`);
    process.exitCode = 1;
  } else {
    console.log(`OK ${file}: ${String(DECK_SIZE)} cards, legal, mono-red`);
  }
} finally {
  tools.db.close();
}
