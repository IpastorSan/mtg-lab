import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { chatModel, DEFAULT_CHAT_MODEL, isChatId, keyVariable, providerKey } from './config';

describe('chatModel', () => {
  it('defaults to GPT-5 nano through OpenRouter', () => {
    expect(DEFAULT_CHAT_MODEL).toBe('openrouter/openai/gpt-5-nano');
    expect(chatModel({})).toEqual({ provider: 'openrouter', id: 'openai/gpt-5-nano' });
    expect(chatModel({ MTG_LAB_CHAT_MODEL: '  ' })).toEqual(chatModel({}));
  });

  it('splits at the first slash only', () => {
    expect(chatModel({ MTG_LAB_CHAT_MODEL: 'scripted/scripted' })).toEqual({
      provider: 'scripted',
      id: 'scripted',
    });
    expect(chatModel({ MTG_LAB_CHAT_MODEL: 'nope' })).toEqual({ provider: 'nope', id: '' });
  });
});

describe('providerKey', () => {
  let root: string;
  let nested: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'mtg-lab-chat-config-'));
    nested = join(root, 'apps', 'web');
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(root, '.env'), 'OPENROUTER_API_KEY=from-file\nOTHER=1\n');
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('names the variable after the provider', () => {
    expect(keyVariable('openrouter')).toBe('OPENROUTER_API_KEY');
    expect(keyVariable('google-vertex')).toBe('GOOGLE_VERTEX_API_KEY');
  });

  it('takes the environment first, then the nearest .env walking up', () => {
    expect(providerKey('openrouter', { OPENROUTER_API_KEY: 'from-env' }, nested)).toBe('from-env');
    expect(providerKey('openrouter', {}, nested)).toBe('from-file');
    expect(providerKey('anthropic', {}, nested)).toBeNull();
    expect(providerKey('openrouter', { OPENROUTER_API_KEY: '' }, nested)).toBeNull();
  });
});

describe('isChatId', () => {
  it('takes a pi session id and nothing a path could use', () => {
    expect(isChatId('01a27e22-dea1-74d9-a5b1-44ab165ffce6')).toBe(true);
    expect(isChatId(undefined)).toBe(false);
    expect(isChatId('../../etc/passwd')).toBe(false);
    expect(isChatId('01a27e22-dea1-74d9-a5b1-44ab165ffce6/x')).toBe(false);
  });
});
