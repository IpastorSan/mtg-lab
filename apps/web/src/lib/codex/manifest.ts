/**
 * The Codex art manifest, read into CSS custom properties.
 *
 * The painted art (backdrops, sigils, frames, portraits, crests, seals) is made
 * by a separate pipeline and lands in `public/art/codex/` with a
 * `manifest.json` beside it (the asset contract in `docs/design/codex.md`). The
 * UI must work before, during and after that: a file the manifest does not list
 * is a file the page never asks for, so there is never a 404 or a broken-image
 * icon, only the CSS fallback underneath.
 *
 * So the manifest becomes one stylesheet, written into `<head>` by the root
 * layout: `--art-<stem>` for every image it lists, and the nine-slice
 * properties of each frame scoped to its land. Components read those variables
 * with a fallback (`var(--art-sigil-w, none)`), which works the same in a server
 * component, a client component and plain CSS, and needs no prop threading.
 *
 * The parser is deliberately lenient about shape — an array, `{ files: [...] }`
 * or an object keyed by file name; `file`, `path`, `name` or `src`; slices as a
 * number, a four-number list or `{ top, right, bottom, left }` — because the
 * pipeline that writes it is another issue's, and a field renamed there should
 * cost a frame, not the page. It is strict about what reaches CSS: only plain
 * lower-case file names and finite numbers get through.
 */

/** One image the manifest lists. */
export type ArtEntry = {
  /** The file name inside `art/codex/`, e.g. `sigil-w.webp`. */
  file: string;
  /** Bytes on disk, when the manifest says. */
  bytes?: number;
  /** Nine-slice insets in image pixels, top right bottom left — frames only. */
  slice?: readonly [number, number, number, number];
  alt?: string;
};

export const ART_BASE = '/art/codex/';

const FILE_NAME = /^[a-z0-9][a-z0-9-]*\.(webp|avif|png|jpg|svg)$/;
const FRAME = /^frame-(hero|panel)-(plains|island|swamp|mountain|forest)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function sliceOf(value: unknown): ArtEntry['slice'] {
  const one = finite(value);
  if (one !== undefined) return [one, one, one, one];
  if (Array.isArray(value)) {
    const sides = value.map(finite);
    if (sides.some((side) => side === undefined)) return undefined;
    const [t, r = t, b = t, l = r] = sides as number[];
    return t === undefined || r === undefined || b === undefined || l === undefined
      ? undefined
      : [t, r, b, l];
  }
  if (isRecord(value)) {
    const sides = [value['top'], value['right'], value['bottom'], value['left']].map(finite);
    const [t, r, b, l] = sides;
    return t === undefined || r === undefined || b === undefined || l === undefined
      ? undefined
      : [t, r, b, l];
  }
  return undefined;
}

function entryOf(raw: unknown, key?: string): ArtEntry | undefined {
  const fields = isRecord(raw) ? raw : {};
  const named = [fields['file'], fields['path'], fields['name'], fields['src'], key].find(
    (value): value is string => typeof value === 'string',
  );
  if (named === undefined) return undefined;
  const file = named.split('/').pop() ?? '';
  if (!FILE_NAME.test(file)) return undefined;

  const entry: ArtEntry = { file };
  const bytes = finite(fields['bytes'] ?? fields['size']);
  if (bytes !== undefined) entry.bytes = bytes;
  const slice = sliceOf(
    fields['slice'] ?? fields['slices'] ?? fields['sliceWidths'] ?? fields['nineSlice'],
  );
  if (slice !== undefined) entry.slice = slice;
  if (typeof fields['alt'] === 'string') entry.alt = fields['alt'];
  return entry;
}

/** Every usable entry in a parsed `manifest.json`, whatever its outer shape. */
export function parseManifest(value: unknown): ArtEntry[] {
  let list: [unknown, string | undefined][] = [];
  if (Array.isArray(value)) {
    list = value.map((raw) => [raw, undefined]);
  } else if (isRecord(value)) {
    const inner = value['files'] ?? value['assets'] ?? value['entries'];
    if (Array.isArray(inner)) list = inner.map((raw) => [raw, undefined]);
    else if (isRecord(inner)) list = Object.entries(inner).map(([key, raw]) => [raw, key]);
    else list = Object.entries(value).map(([key, raw]) => [raw, key]);
  }
  return list.flatMap(([raw, key]) => entryOf(raw, key) ?? []);
}

function stemOf(file: string): string {
  return file.slice(0, file.lastIndexOf('.'));
}

/**
 * The stylesheet the layout writes into `<head>`: an `--art-<stem>` per image
 * (an `image-set` when an AVIF sits beside the WebP) and, per land, the frames
 * that have a slice. An empty manifest is an empty string — every component
 * then draws its CSS fallback.
 */
export function artStyleSheet(entries: readonly ArtEntry[]): string {
  const byStem = new Map<string, ArtEntry[]>();
  for (const entry of entries) {
    const stem = stemOf(entry.file);
    byStem.set(stem, [...(byStem.get(stem) ?? []), entry]);
  }

  const vars: string[] = [];
  const frames = new Map<string, string[]>();
  for (const [stem, files] of [...byStem].sort(([a], [b]) => a.localeCompare(b))) {
    const avif = files.find((entry) => entry.file.endsWith('.avif'));
    const other = files.find((entry) => !entry.file.endsWith('.avif'));
    const primary = other ?? avif;
    if (primary === undefined) continue;
    const url = (entry: ArtEntry) => `url("${ART_BASE}${entry.file}")`;
    const value =
      avif !== undefined && other !== undefined
        ? `image-set(${url(avif)} type("image/avif"), ${url(other)} type("image/webp"))`
        : url(primary);
    vars.push(`--art-${stem}:${value};`);

    const frame = FRAME.exec(stem);
    const slice = files.find((entry) => entry.slice !== undefined)?.slice;
    if (frame !== null && slice !== undefined) {
      const [, weight = '', land = ''] = frame;
      const rules = frames.get(land) ?? [];
      rules.push(
        `--frame-${weight}-src:${value};`,
        `--frame-${weight}-slice:${slice.join(' ')};`,
        `--frame-${weight}-border:var(--frame-${weight}-width);`,
        `--frame-${weight}-ornament:none;`,
      );
      frames.set(land, rules);
    }
  }

  if (vars.length === 0) return '';
  const blocks = [`:root{${vars.join('')}}`];
  for (const [land, rules] of frames) {
    blocks.push(`:root[data-theme='${land}']{${rules.join('')}}`);
  }
  return blocks.join('\n');
}
