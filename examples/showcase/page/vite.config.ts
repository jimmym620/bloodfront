import { fileURLToPath } from 'node:url';
import bloodfront from '../../../hosts/web/vite.js';

// Run from `hosts/web`, where Vite and the engine's dependencies are installed (see ../README.md).
const here = fileURLToPath(new URL('.', import.meta.url));

export default {
  root: here,
  // Relative, so that the built page works from any folder of a web server.
  base: './',
  plugins: [bloodfront()],
  build: { outDir: `${here}/dist`, emptyOutDir: true },
};
