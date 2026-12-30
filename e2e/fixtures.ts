import { test as base } from '@playwright/test';

export { expect, type Page } from '@playwright/test';

export const test = base.extend({
  context: async ({ browserName, context, playwright }, use) => {
    if (process.platform !== 'win32' || browserName !== 'webkit') {
      await use(context);
      return;
    }

    // A new context alone can inherit a lost GPU process from the previous scene.
    // Keep the normal project settings but give each test its own browser lifetime.
    const browser = await playwright.webkit.launch();
    try {
      const isolated = await browser.newContext();
      await use(isolated);
      await isolated.close();
    } finally {
      await browser.close();
    }
  },
});
