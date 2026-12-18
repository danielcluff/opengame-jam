import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { editorPlugin } from '@game/editor/vite-plugin';
import { inkPlugin } from '@game/editor/ink-plugin';

const content = path.resolve(__dirname, '../../content');

/**
 * Dev routes: / = the game (main menu), /editor = the world editor (the SPA fallback serves index.html for both).
 * /editor/ redirects to /editor: the page's relative URLs (zones/…, src/main.ts) must resolve from the root.
 */
function editorRoute(): Plugin {
  return {
    name: 'editor-route',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = req.url?.match(/^\/editor\/+(\?.*)?$/);
        if (!m) return next();
        res.statusCode = 302;
        res.setHeader('Location', '/editor' + (m[1] ?? ''));
        res.end();
      });
    },
  };
}

/**
 * Keep the world editor from reloading under you while other processes save files: Vite's HMR client reloads the
 * page whenever an imported module changes or the dev server restarts, which interrupts level design. /editor serves
 * without the client so the page runs the code it loaded until you press the editor's Reload button (or reload the
 * browser tab); the game route `/` keeps live reload. Add `?live=1` (or `?hmr=1`) to /editor to opt back in.
 */
function stableEditorHmr(): Plugin {
  const VITE_CLIENT = /<script\b[^>]*\bsrc="[^"]*@vite\/client"[^>]*><\/script>\s*/;
  return {
    name: 'stable-editor-hmr',
    apply: 'serve',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        // SPA fallback rewrites /editor to /index.html before transform, so check the original URL.
        let url: URL;
        try {
          url = new URL(ctx.originalUrl ?? ctx.path, 'http://localhost');
        } catch {
          return html;
        }
        if (!/^\/editor\/?$/.test(url.pathname)) return html;
        const live = url.searchParams.get('live') ?? url.searchParams.get('hmr');
        if (live !== null && live !== '0' && live !== 'off') return html;
        return html.replace(VITE_CLIENT, '');
      },
    },
  };
}

export default defineConfig({
  base: './', // jam rule: no absolute paths in the build
  publicDir: content, // zones and other runtime-loaded content, served at ./zones/...
  plugins: [editorPlugin({ contentDir: content }), inkPlugin(), editorRoute(), stableEditorHmr()],
  resolve: {
    // three addons import 'three'; point them at the WebGPU build so there is one copy of the core
    alias: [{ find: /^three$/, replacement: 'three/webgpu' }],
    // One copy of three: vendor/elate-particles has its own node_modules, and a second copy breaks TSL in
    // builds (its compute shaders read the other copy's node stack: "Cannot read properties of null (reading 'If')").
    dedupe: ['three'],
  },
  server: {
    port: 5173,
    strictPort: true,
    // Saving a zone shouldn't reload the page (the editor already has the state)
    watch: { ignored: ['**/content/zones/**', '**/content/enemies.json'] },
  },
  optimizeDeps: {
    // @game/box3d-wasm: keep the Emscripten module's wasm URL intact. The Draco/KTX2 loaders: pre-bundled, they
    // pulled a second copy of three's core into the dev deps (TSL broke); served as source they import the one
    // three/webgpu through the alias above.
    exclude: ['@game/box3d-wasm', 'three/addons/loaders/DRACOLoader.js', 'three/addons/loaders/KTX2Loader.js'],
  },
  build: { target: 'es2022' },
});
