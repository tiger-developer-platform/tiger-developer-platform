
import { defaultClientConditions, defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync } from 'node:fs';

// The app version comes from the root package.json (same as the version in package names).
const { version } = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string };

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  resolve: {
    // Workspace packages are used from their TypeScript sources.
    conditions: ['source', ...defaultClientConditions],
  },
  // They load their WebAssembly from beside them, which a bundled copy of the dev server cannot.
  optimizeDeps: { exclude: ['prettier-plugin-java', 'web-tree-sitter'] },
  plugins: [
    react(),
    tailwindcss(),
  ],
});
