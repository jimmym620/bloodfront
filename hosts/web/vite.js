// Vite settings a game needs to use the engine from `node_modules`. Plain JavaScript: Node loads a
// Vite config's packages itself and does not strip types inside `node_modules`.

import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';

const engineRoot = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));

export default function bloodfront() {
  return {
    name: 'bloodfront',
    config(config) {
      return {
        // Pre-bundling would lose the sim worker and the WGSL `?raw` imports beside the sources.
        optimizeDeps: { exclude: ['bloodfront'] },
        // A linked engine lies outside the game, which the dev server otherwise refuses to read.
        server: { fs: { allow: [config.root ?? process.cwd(), engineRoot] } },
        build: { target: 'es2022' },
      };
    },
  };
}
