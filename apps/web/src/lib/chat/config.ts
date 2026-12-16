/**
 * Which model the chat talks to, and the key it does so with.
 *
 * Pure apart from reading a `.env`, and the directory to start from is passed
 * in, so the unit tests run it against a scratch tree. No `server-only`
 * marker for that reason; only the route imports it.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseEnv } from 'node:util';

/** GPT-5 nano through OpenRouter: what CLAUDE.md names for real deck-builder runs. */
export const DEFAULT_CHAT_MODEL = 'openrouter/openai/gpt-5-nano';

/** The variables read here; `process.env` is one, and the tests pass their own. */
type Env = Readonly<Record<string, string | undefined>>;

export interface ModelSpec {
  /** pi's provider id: `openrouter`, `scripted`. */
  readonly provider: string;
  /** The model id within it, which may itself hold slashes: `openai/gpt-5-nano`. */
  readonly id: string;
}

/** `MTG_LAB_CHAT_MODEL` as provider and id, split at the first slash; the default when unset. */
export function chatModel(env: Env = process.env): ModelSpec {
  const value = env['MTG_LAB_CHAT_MODEL']?.trim() || DEFAULT_CHAT_MODEL;
  const slash = value.indexOf('/');
  if (slash <= 0 || slash === value.length - 1) {
    return { provider: value, id: '' };
  }
  return { provider: value.slice(0, slash), id: value.slice(slash + 1) };
}

export function formatModel(spec: ModelSpec): string {
  return `${spec.provider}/${spec.id}`;
}

/** The variable pi's providers read their key from: `openrouter` → `OPENROUTER_API_KEY`. */
export function keyVariable(provider: string): string {
  return `${provider.toUpperCase().replaceAll(/[^A-Z0-9]/g, '_')}_API_KEY`;
}

/**
 * A provider's key from the environment, or else from the nearest `.env` at or
 * above `cwd` — the order `clefFromEnv` reads Clef's credentials in. `null`
 * when neither has it. The value is only ever handed to pi, never logged.
 */
export function providerKey(
  provider: string,
  env: Env = process.env,
  cwd: string = process.cwd(),
): string | null {
  const name = keyVariable(provider);
  const value = env[name] ?? readDotEnv(cwd)[name];
  return value === undefined || value === '' ? null : value;
}

/** The nearest `.env` at or above `dir`, parsed; empty when there is none. */
function readDotEnv(dir: string): Record<string, string | undefined> {
  for (let at = dir; ; at = dirname(at)) {
    const path = join(at, '.env');
    if (existsSync(path)) return parseEnv(readFileSync(path, 'utf8'));
    if (dirname(at) === at) return {};
  }
}

/** A pi session id, which is what the chat cookie holds: a UUID and nothing a path could use. */
export function isChatId(value: string | undefined): value is string {
  return value !== undefined && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
}
