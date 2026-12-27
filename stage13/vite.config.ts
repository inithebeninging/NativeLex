import { defineConfig } from 'vite';

// Stage10/11/12 engine source is imported via relative paths (e.g. '../../stage11/src/...').
// Vite's esbuild-based resolver handles this with no special config -- already verified to work
// identically to tsx in Stage12. root stays at stage13/ so nothing outside it is ever written to.
export default defineConfig({
  root: '.',
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
  },
  server: {
    port: 5173,
  },
});
