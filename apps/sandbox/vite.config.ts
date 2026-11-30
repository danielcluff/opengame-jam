import path from 'node:path';
import { defineConfig } from 'vite';
import { editorPlugin } from '@game/editor/vite-plugin';
import { inkPlugin } from '@game/editor/ink-plugin';

const content = path.resolve(__dirname, '../../content');

export default defineConfig({
  base: './', // jam rule: no absolute paths in the build
  publicDir: content, // zones and other runtime-loaded content, served at ./zones/...
  plugins: [
    editorPlugin({ contentDir: content }),
    inkPlugin(),
    {
      // OpenGame's check fails any plain-http URL in the build. zod's JSON Schema converter (on every zod type, so
      // it can't be tree-shaken) names its draft-07/04 `$schema` ids with http://. They're labels, never fetched,
      // and the game never converts a schema; https keeps the check passing.
      name: 'https-json-schema-ids',
      apply: 'build',
      renderChunk: (code) => (code.includes('http://json-schema.org/') ? code.replaceAll('http://json-schema.org/', 'https://json-schema.org/') : null),
    },
  ],
  resolve: {
    // three addons import 'three'; point them at the WebGPU build so there is one copy of the core
    alias: [{ find: /^three$/, replacement: 'three/webgpu' }],
  },
  server: {
    port: 5173,
    strictPort: true,
    // Saving a zone shouldn't reload the page (the editor already has the state)
    watch: { ignored: ['**/content/zones/**', '**/content/enemies.json'] },
  },
  optimizeDeps: { exclude: ['@game/box3d-wasm'] }, // keep the Emscripten module's wasm URL intact
  build: { target: 'es2022' },
});
