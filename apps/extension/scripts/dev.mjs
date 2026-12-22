/**
 * Development watcher. Runs both Vite builds (pages + background, then the content script) so
 * that `dist/` is always a complete, loadable extension: the manifest references `content.js`,
 * and Chrome refuses to load the extension when it is missing.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Starts a watching build and resolves once its first run has finished (even with errors). */
async function watch(configFile) {
  const watcher = await build({
    root,
    configFile: resolve(root, configFile),
    mode: 'development',
    build: { watch: {} },
  });
  await new Promise((done) => {
    watcher.on('event', (event) => {
      if (event.code === 'END' || event.code === 'ERROR') done();
    });
  });
}

// Sequential on purpose: the main build empties dist/ on its first run.
await watch('vite.config.ts');
await watch('vite.content.config.ts');
