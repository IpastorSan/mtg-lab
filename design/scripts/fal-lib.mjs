/**
 * The only module here that spends money. Every fal call goes through `call()`, every
 * OpenRouter image call through `callOpenRouterImage()`; both write the same ledger.
 *
 * Pattern borrowed from prototypes/video-generation/scripts/fal.mjs: an append-only
 * fsynced JSONL ledger, `reserve` written before the request and `settle` after, so a
 * crash mid-flight still leaves the money accounted for. 4xx settles at $0 (fal does not
 * bill a rejected request) and is never retried. Prices are estimates rounded UP, so the
 * ledger over-reports rather than under-reports.
 *
 * FAL_KEY is read at runtime from the video-generation prototype's .env. It is never
 * copied into this repo and never written to the ledger.
 */
import { fal } from '@fal-ai/client';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { homedir } from 'node:os';

export const LEDGER = new URL('../ledger.jsonl', import.meta.url).pathname;
export const MAX_SPEND_USD = 30;

/** The key lives with the prototype that owns the fal account. Read, never copied. */
const KEY_ENV = `${homedir()}/Work/moveseventyeight/prototypes/video-generation/.env`;

let configured = false;
/** Exported so a script can upload reference images before its first `call()`. */
export function ensureKey() {
  if (configured) return;
  let key = process.env.FAL_KEY?.trim();
  if (!key && existsSync(KEY_ENV)) {
    const line = readFileSync(KEY_ENV, 'utf8')
      .split('\n')
      .find((l) => l.startsWith('FAL_KEY='));
    key = line?.slice('FAL_KEY='.length).trim().replace(/^["']|["']$/g, '');
  }
  if (!key) throw new Error(`FAL_KEY is not set and not found in ${KEY_ENV}`);
  fal.config({ credentials: key });
  configured = true;
}

export function append(record) {
  mkdirSync(dirname(LEDGER), { recursive: true });
  const fd = openSync(LEDGER, 'a');
  try {
    writeSync(fd, JSON.stringify({ ts: new Date().toISOString(), ...record }) + '\n');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function spentUsd() {
  if (!existsSync(LEDGER)) return 0;
  const byAttempt = new Map();
  for (const line of readFileSync(LEDGER, 'utf8').split('\n').filter(Boolean)) {
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (r.phase === 'settle' || !byAttempt.has(r.attempt)) byAttempt.set(r.attempt, r.usd ?? 0);
  }
  let total = 0;
  for (const usd of byAttempt.values()) total += usd;
  return Math.round(total * 1000) / 1000;
}

/** Run one fal model call under the ledger. Returns result.data. */
export async function call(model, input, { label, usd, prompt }) {
  ensureKey();
  const spent = spentUsd();
  if (spent + usd > MAX_SPEND_USD) {
    throw new Error(
      `Budget halt: $${spent.toFixed(2)} spent, "${label}" ~$${usd.toFixed(2)}, ceiling $${MAX_SPEND_USD.toFixed(2)}.`,
    );
  }
  const attempt = crypto.randomUUID();
  append({ attempt, phase: 'reserve', label, model, usd, prompt });
  try {
    const result = await fal.subscribe(model, { input, logs: false });
    append({ attempt, phase: 'settle', label, ok: true, usd, requestId: result.requestId ?? null });
    return result.data;
  } catch (error) {
    const status = error?.status ?? error?.statusCode ?? null;
    const clientError = typeof status === 'number' && status >= 400 && status < 500;
    append({ attempt, phase: 'settle', label, ok: false, status, usd: clientError ? 0 : usd });
    console.error(
      `  [${label}] fal error:`,
      JSON.stringify(error?.body?.detail ?? error?.message ?? error).slice(0, 800),
    );
    throw error;
  }
}

export async function download(url, path) {
  mkdirSync(dirname(path), { recursive: true });
  const bytes = Buffer.from(await (await fetch(url)).arrayBuffer());
  await writeFile(path, bytes);
  return bytes.length;
}

// ---------------------------------------------------------------- OpenRouter

/**
 * The same ledger and cap for image models on OpenRouter (MTG-59, when the fal balance ran out).
 * OpenRouter bills per token, not per image: `usd` is reserved as an estimate and the settle
 * record carries the response's own `usage.cost` when it reports one. The key is the repo's
 * OPENROUTER_API_KEY (environment, else the nearest .env walking up), never written anywhere.
 */
let openRouterKey;
function readOpenRouterKey() {
  if (openRouterKey) return openRouterKey;
  openRouterKey = process.env.OPENROUTER_API_KEY?.trim();
  let dir = new URL('../../', import.meta.url).pathname.replace(/\/$/, '');
  while (!openRouterKey && dir !== '/' && dir !== '') {
    const env = `${dir}/.env`;
    if (existsSync(env)) {
      const line = readFileSync(env, 'utf8')
        .split('\n')
        .find((l) => l.startsWith('OPENROUTER_API_KEY='));
      openRouterKey = line?.slice('OPENROUTER_API_KEY='.length).trim().replace(/^["']|["']$/g, '');
    }
    dir = dirname(dir);
  }
  if (!openRouterKey) throw new Error('OPENROUTER_API_KEY is not set and no .env has it');
  return openRouterKey;
}

/** One chat-completions call with images out. Returns the bytes of the first image. */
export async function callOpenRouterImage(model, body, { label, usd, prompt }) {
  const key = readOpenRouterKey();
  const spent = spentUsd();
  if (spent + usd > MAX_SPEND_USD) {
    throw new Error(
      `Budget halt: $${spent.toFixed(2)} spent, "${label}" ~$${usd.toFixed(2)}, ceiling $${MAX_SPEND_USD.toFixed(2)}.`,
    );
  }
  const attempt = crypto.randomUUID();
  const record = { attempt, provider: 'openrouter', label };
  append({ ...record, phase: 'reserve', model, usd, prompt });
  let response;
  let json = {};
  try {
    response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, modalities: ['image', 'text'], usage: { include: true }, ...body }),
    });
    json = await response.json().catch(() => ({}));
  } catch (error) {
    append({ ...record, phase: 'settle', ok: false, status: null, usd });
    throw error;
  }
  const url = json.choices?.[0]?.message?.images?.[0]?.image_url?.url;
  const cost = typeof json.usage?.cost === 'number' ? json.usage.cost : null;
  if (!response.ok || !url) {
    // A 4xx is not billed; a 200 with no image may still have spent tokens.
    const billed = response.ok ? (cost ?? usd) : response.status >= 500 ? usd : 0;
    append({ ...record, phase: 'settle', ok: false, status: response.status, usd: billed });
    throw new Error(
      `[${label}] openrouter ${response.status}: ${JSON.stringify(json.error ?? json.choices?.[0]?.message?.content ?? json).slice(0, 400)}`,
    );
  }
  append({
    ...record,
    phase: 'settle',
    ok: true,
    usd: cost ?? usd,
    measured: cost !== null,
    generationId: json.id ?? null,
  });
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}

/** What the key has spent in total, as OpenRouter reports it (lags ~30 s). */
export async function openRouterUsage() {
  const r = await fetch('https://openrouter.ai/api/v1/auth/key', {
    headers: { Authorization: `Bearer ${readOpenRouterKey()}` },
  });
  return (await r.json()).data.usage;
}
