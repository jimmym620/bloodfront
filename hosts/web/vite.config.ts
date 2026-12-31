import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    port: 5173,
    strictPort: false,
    fs: {
      // Allow importing shared WGSL shaders from engine/render/shaders/
      allow: ['../..'],
    },
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
});
