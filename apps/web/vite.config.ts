import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Modes:
//   default   — the real app (server); VITE_DEMO=1 adds the demo accounts on the login screen (GitHub Pages' preview)
//   artifact  — the preview published in Claude: demo only, relative paths, files next to the page
// The in-browser demo (PostgreSQL in the browser, the shared core with its made-up data) is built only into those two:
// the live site (pilotix.online, VITE_DEMO=0) gets an empty file in their place, so none of the demo's files ship
// there (25 Nov 2026: the demo lives only in the Pilotix artifact). Nothing reaches that file on the live site: every use
// of the demo sits behind DEMO_BUILD / DEMO_ONLY (lib/backend.ts).
export default defineConfig(({ mode }) => {
  const demoBuild = mode === 'artifact' || loadEnv(mode, src('.'), 'VITE_').VITE_DEMO === '1';
  const noDemo = demoBuild ? [] : [{ find: /^(@electric-sql\/pglite|@pilotix\/core)$/, replacement: src('./src/lib/noDemo.ts') }];
  // The files' names carry 10 characters of their content's fingerprint on the website (8 before 30 Nov 2026). Cloudflare
  // and the browsers that opened Dépôt kept, « for a year », the app's page under two 8-character names (index-b1ZlSFhK.js,
  // Users-D1WoJQ03.css: asked for before they were on the server, deploy/Caddyfile now answers that with a 404). Longer
  // names are new names: nobody holds a wrong copy of them. Never go back to 8 characters: those copies would come back.
  // The Pilotix artifact (hosted by Claude, not by Cloudflare) keeps its names.
  const hash = mode === 'artifact' ? '[hash]' : '[hash:10]';
  const names = {
    entryFileNames: `assets/[name]-${hash}.js`,
    chunkFileNames: `assets/[name]-${hash}.js`,
    // The artifact host serves a fixed list of file types: PostgreSQL's data bundle ships as ".wasm" (bytes unchanged).
    assetFileNames: (a: { name?: string }) => (a.name?.endsWith('.data') ? `assets/[name]-${hash}.pgdata.wasm` : `assets/[name]-${hash}[extname]`),
  };
  return {
    base: mode === 'artifact' ? './' : process.env.VITE_BASE || './',
    define: mode === 'artifact' ? { 'import.meta.env.VITE_DEMO_ONLY': JSON.stringify('1'), 'import.meta.env.VITE_DEMO': JSON.stringify('1') } : {},
    // JSX drawn by lib/jsx: React's, with the app's « #/… » links turned into real addresses (lib/route.ts)
    plugins: [react({ jsxImportSource: '@pilotix/jsx' })],
    resolve: {
      alias: [
        ...noDemo,
        { find: /^@pilotix\/shared$/, replacement: src('../../packages/shared/src/index.ts') },
        { find: /^@pilotix\/core$/, replacement: src('../../packages/core/src/index.ts') },
        { find: /^@pilotix\/jsx\/(jsx-runtime|jsx-dev-runtime)$/, replacement: src('./src/lib/jsx/$1.ts') },
      ],
    },
    optimizeDeps: { exclude: ['@electric-sql/pglite'] },
    worker: { format: 'es', rollupOptions: { output: names } },
    build: {
      target: 'es2022',
      // S-15e2: the site never sends its source maps (no map file in what is served, no « sourceMappingURL » line in the
      // code). Only the server's build (deploy/web.Dockerfile, WEB_PRIVATE_MAPS=1) writes them « hidden », then moves them
      // out of the site's folder to the web box's /maps, read by the Pilotix server alone (apps/server/src/sourcemaps.ts).
      // The demo builds (artifact, GitHub Pages) never make them.
      sourcemap: mode !== 'artifact' && process.env.WEB_PRIVATE_MAPS === '1' ? 'hidden' : false,
      chunkSizeWarningLimit: 1500,
      outDir: mode === 'artifact' ? 'dist-artifact' : 'dist',
      rollupOptions: { output: names },
    },
  };
});
