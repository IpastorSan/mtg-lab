import { afterEach, describe, expect, it, vi } from 'vitest';

describe('the default view', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('is the card art', async () => {
    vi.stubEnv('NEXT_PUBLIC_MTG_LAB_DEFAULT_VIEW', '');
    const { DEFAULT_VIEW } = await import('./view');
    expect(DEFAULT_VIEW).toBe('art');
  });

  it('is text only where the e2e server asks for it', async () => {
    vi.stubEnv('NEXT_PUBLIC_MTG_LAB_DEFAULT_VIEW', 'text');
    const { DEFAULT_VIEW, VIEW_BOOTSTRAP } = await import('./view');
    expect(DEFAULT_VIEW).toBe('text');
    expect(VIEW_BOOTSTRAP).toContain('"text":v');
  });
});
