import { test as base, chromium, type BrowserContext } from '@playwright/test';
import { E2E_DIST } from './constants';

/** Optional override: a full Chromium/Chrome for Testing binary (not chrome-headless-shell). */
const executablePath = process.env.CHROMIUM_PATH || undefined;

export const test = base.extend<{ context: BrowserContext; extensionId: string }>({
  // eslint-disable-next-line no-empty-pattern
  context: async ({}, provide) => {
    const context = await chromium.launchPersistentContext('', {
      headless: true,
      // By default Playwright runs headless tests in chrome-headless-shell, which cannot load
      // extensions. The `chromium` channel selects the full browser in new headless mode.
      ...(executablePath ? { executablePath } : { channel: 'chromium' }),
      args: [`--disable-extensions-except=${E2E_DIST}`, `--load-extension=${E2E_DIST}`],
    });
    await provide(context);
    await context.close();
  },
  extensionId: async ({ context }, provide) => {
    let [worker] = context.serviceWorkers();
    // Fail fast with a clear cause instead of running into the test timeout.
    if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 20_000 });
    const id = new URL(worker.url()).host;
    await provide(id);
  },
});

export const expect = test.expect;
