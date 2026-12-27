import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const fromHere = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Stage10/11/12 engine source is imported via relative paths (e.g. '../../stage11/src/...').
// Vite's esbuild-based resolver handles this with no special config -- already verified to work
// identically to tsx in Stage12. root stays at stage13/ so nothing outside it is ever written to.
export default defineConfig({
  root: '.',
  // Vercel installs packages only in stage13/. Files under ../stage11, ../stage12, ../stage14
  // would otherwise look for their packages in their own (absent) node_modules, so resolve the
  // shared runtime packages from stage13/node_modules. tsconfig.json "paths" does the same for tsc.
  resolve: {
    alias: {
      'ts-fsrs': fromHere('./node_modules/ts-fsrs'),
      '@supabase/supabase-js': fromHere('./node_modules/@supabase/supabase-js'),
    },
  },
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
