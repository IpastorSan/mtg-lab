import { describe, expect, it } from 'vitest';

import { packageInfo } from './index.js';

describe('packageInfo', () => {
  it('identifies the package', () => {
    expect(packageInfo.name).toBe('@mtg-lab/engine-client');
  });
});
