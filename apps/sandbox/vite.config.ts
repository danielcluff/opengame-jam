import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { editorPlugin } from '@game/editor/vite-plugin';
import { inkPlugin } from '@game/editor/ink-plugin';
import { diagPlugin } from './diag-plugin';

const content = path.resolve(__dirname, '../../content');

/**
 * App routes: / = the game (main menu), /editor (dev only) = the world editor, /gc = the temporary Garbage
 * Collection playtest start and /gc-arena = the GC Arena playtest start (also in builds). The SPA fallback serves
 * index.html for all of them; a trailing
 * slash redirects to the extensionless path because relative URLs (assets/…, zones/…, src/main.ts) resolve
 * from the parent directory of the page URL.
 */
function appRoutes(): Plugin {
  const redirect = (
    req: { url?: string },
    res: { statusCode: number; setHeader(name: string, value: string): unknown; end(): unknown },
    next: () => void,
  ) => {
    const m = req.url?.match(/^\/(editor|gc-arena|gc)\/+(\?.*)?$/);
    if (!m) return next();
    res.statusCode = 302;
    res.setHeader('Location', `/${m[1]}` + (m[2] ?? ''));
    res.end();
  };
  return {
    name: 'app-routes',
    configureServer(server) {
      server.middlewares.use(redirect);
    },
    configurePreviewServer(server) {
      server.middlewares.use(redirect);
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

// Mode "lan" (`pnpm lan`): the shipped build with startup logging, readable code, served to other machines.
export default defineConfig(({ mode }) => ({
  base: './', // jam rule: no absolute paths in the build
  publicDir: content, // zones and other runtime-loaded content, served at ./zones/...
  plugins: [editorPlugin({ contentDir: content }), inkPlugin(), appRoutes(), stableEditorHmr(), diagPlugin(path.resolve(__dirname, '../..'))],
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
  build: { target: 'es2022', ...(mode === 'lan' && { outDir: 'dist-lan', minify: false }) },
}));
