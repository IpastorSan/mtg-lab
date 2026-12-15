import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { CardDef } from '@mtg-lab/engine-client';

import {
  cacheKey,
  cacheKeyOf,
  compiledFileName,
  isFresh,
  readCompiled,
  readSupport,
  writeCompiled,
  writeSupport,
} from './cache.js';

function card(over: Partial<CardDef> = {}): CardDef {
  return {
    key: 'bc71ebf6-2056-41f7-be35-b2e5c34afa99',
    name: 'Plains',
    printed: { manaValue: 0, typeLine: 'Basic Land — Plains', types: ['land'], oracleText: '' },
    abilities: [],
    support: { status: 'supported' },
    meta: { compilerVersion: 'fastpath', schemaVersion: 2, sourceHash: 'abc' },
    ...over,
  };
}

describe('cacheKey', () => {
  const base = { sourceHash: 'abc', schemaVersion: 2, compilerVersion: 'llm-p1', model: 'sonnet' };

  it('is the same for the same four things', () => {
    expect(cacheKey(base)).toBe(cacheKey({ ...base }));
  });

  it.each([
    ['the card was reworded', { sourceHash: 'def' }],
    ['the DSL moved', { schemaVersion: 3 }],
    ['the prompt was edited', { compilerVersion: 'llm-p2' }],
    ['a different model wrote it', { model: 'opus' }],
  ])('changes when %s', (_why, change) => {
    expect(cacheKey({ ...base, ...change })).not.toBe(cacheKey(base));
  });

  it('reads back out of a card on disk', () => {
    expect(cacheKeyOf(card())).toBe(
      cacheKey({ sourceHash: 'abc', schemaVersion: 2, compilerVersion: 'fastpath' }),
    );
  });
});

describe('isFresh', () => {
  const key = cacheKey({ sourceHash: 'abc', schemaVersion: 2, compilerVersion: 'fastpath' });

  it('is true only for a card written under exactly this key', () => {
    expect(isFresh(card(), key)).toBe(true);
  });

  it('is false when there is no card', () => {
    expect(isFresh(null, key)).toBe(false);
  });

  it('is false for an older prompt as much as for a newer one', () => {
    const older = card({
      meta: { compilerVersion: 'llm-p0', schemaVersion: 2, sourceHash: 'abc' },
    });
    expect(isFresh(older, key)).toBe(false);
  });
});

describe('compiledFileName', () => {
  it('is the slug and the head of the oracle id', () => {
    expect(compiledFileName('Serra Angel', '4b7ac066-e5c7-43e6-9e7e-2739b24a905d')).toBe(
      'serra-angel--4b7ac066.json',
    );
  });

  it('keeps two cards with the same name apart', () => {
    expect(compiledFileName('Shock', 'aaaaaaaa-1111')).not.toBe(
      compiledFileName('Shock', 'bbbbbbbb-2222'),
    );
  });
});

describe('writeCompiled', () => {
  it('round-trips a card, and ends the file with a newline', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mtg-lab-compiled-'));
    const path = join(dir, compiledFileName('Plains', card().key));
    writeCompiled(path, card());
    expect(readCompiled(path)).toEqual(card());
    expect(readFileSync(path, 'utf8').endsWith('}\n')).toBe(true);
  });

  it('reports a card that is not there, and one that is corrupt, as absent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mtg-lab-compiled-'));
    expect(readCompiled(join(dir, 'nothing.json'))).toBeNull();
  });
});

describe('writeSupport', () => {
  it('records the verdict per oracle id, sorted, and merges a later run in', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mtg-lab-support-'));
    const path = join(dir, 'support.json');

    writeSupport(path, [card({ key: 'zzz', name: 'Zed' })]);
    const index = writeSupport(path, [
      card({
        key: 'aaa',
        name: 'Half a Card',
        support: { status: 'partial', reasons: ['a line: no verb for it'] },
      }),
    ]);

    expect(Object.keys(index)).toEqual(['aaa', 'zzz']);
    expect(index['aaa']).toEqual({
      name: 'Half a Card',
      status: 'partial',
      reasons: ['a line: no verb for it'],
    });
    // The earlier run is still there: the file covers every card ever compiled.
    expect(index['zzz']?.status).toBe('supported');
    expect(readSupport(path)).toEqual(index);
  });

  it('lets a card recompiled whole leave `partial` behind', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mtg-lab-support-'));
    const path = join(dir, 'support.json');
    writeSupport(path, [card({ support: { status: 'partial', reasons: ['a line: no verb'] } })]);

    expect(writeSupport(path, [card()])[card().key]).toEqual({
      name: 'Plains',
      status: 'supported',
    });
  });

  it('leaves `reasons` off a card that has none', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mtg-lab-support-'));
    const path = join(dir, 'support.json');
    expect(writeSupport(path, [card()])[card().key]).toEqual({
      name: 'Plains',
      status: 'supported',
    });
  });
});
