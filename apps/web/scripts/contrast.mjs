/**
 * Print the WCAG contrast table for the five themes in `docs/design/tokens.css`.
 *
 *   node scripts/contrast.mjs            # the Markdown table docs/design/codex.md carries
 *   node scripts/contrast.mjs --check    # exit 1 if any text pair is under 4.5:1
 *
 * It reads the hex values the stylesheet declares, per `[data-theme]` block, and
 * measures every text pair the app paints: each foreground on the surface it is
 * drawn on. The page panel is `--background` and cards and popovers are
 * `--card`, both opaque — the painted backdrop never sits under text — so a
 * solid-colour ratio is the real one. `e2e/contrast.spec.ts` measures the
 * rendered page with axe as well.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { argv, exit, stdout } from 'node:process';

const SOURCE = join(import.meta.dirname, '../../../docs/design/tokens.css');
const THEMES = ['plains', 'island', 'swamp', 'mountain', 'forest'];

/** Pairs as [foreground, background]; each one is a text colour on its ground. */
const PAIRS = [
  ['foreground', 'background'],
  ['muted-foreground', 'background'],
  ['primary', 'background'],
  ['destructive', 'background'],
  ['card-foreground', 'card'],
  ['muted-foreground', 'card'],
  ['primary', 'card'],
  ['muted-foreground', 'muted'],
  ['secondary-foreground', 'secondary'],
  ['primary-foreground', 'primary'],
  ['accent-foreground', 'accent'],
  ['destructive-foreground', 'destructive'],
  ['bar-foreground', 'bar'],
  ['plaque-foreground', 'plaque'],
  ['mtg-w-text', 'background'],
  ['mtg-u-text', 'background'],
  ['mtg-b-text', 'background'],
  ['mtg-r-text', 'background'],
  ['mtg-g-text', 'background'],
  ['mtg-c-text', 'background'],
  ['mtg-w-text', 'card'],
  ['mtg-u-text', 'card'],
  ['mtg-b-text', 'card'],
  ['mtg-r-text', 'card'],
  ['mtg-g-text', 'card'],
  ['mtg-c-text', 'card'],
];

const css = readFileSync(SOURCE, 'utf8');

/** The hex custom properties declared in the first block whose selector matches. */
function block(selector) {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`no ${selector} in tokens.css`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return Object.fromEntries(
    [...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map((m) => [m[1], m[2]]),
  );
}

function luminance(hex) {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const root = block(':root {');
const palettes = THEMES.map((theme) => ({
  ...root,
  ...block(theme === 'plains' ? ":root[data-theme='plains'] {" : `:root[data-theme='${theme}'] {`),
}));

let lowest = Infinity;
const rows = PAIRS.map(([fg, bg]) => {
  const cells = palettes.map((palette) => {
    const value = ratio(palette[fg], palette[bg]);
    lowest = Math.min(lowest, value);
    return value < 4.5 ? `**${value.toFixed(2)}**` : value.toFixed(2);
  });
  return `| \`${fg}\` on \`${bg}\` | ${cells.join(' | ')} |`;
});

if (argv.includes('--check')) {
  if (lowest < 4.5) {
    stdout.write(`lowest text contrast ${lowest.toFixed(2)} is under 4.5:1\n`);
    exit(1);
  }
  stdout.write(`lowest text contrast ${lowest.toFixed(2)}\n`);
} else {
  stdout.write(`| pair | ${THEMES.join(' | ')} |\n| --- |${' --- |'.repeat(THEMES.length)}\n`);
  stdout.write(`${rows.join('\n')}\n\nLowest: ${lowest.toFixed(2)}\n`);
}
