import type { Page } from '@playwright/test';

/**
 * Wait until React has hydrated, so a click lands on a handler rather than on
 * server HTML. The ember canvas is the tell: its effect sizes it to the window
 * on mount (reduced motion or not), and until then it is a default 300 px wide.
 */
export function hydrated(page: Page) {
  return page.waitForFunction(
    () => document.querySelector<HTMLCanvasElement>('canvas.embers')?.width !== 300,
  );
}
