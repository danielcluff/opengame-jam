import path from 'node:path';
import { defineConfig } from 'vite';
import { editorPlugin } from '@game/editor/vite-plugin';
import { inkPlugin } from '@game/editor/ink-plugin';

const content = path.resolve(__dirname, '../../content');

export default defineConfig({
  base: './', // jam rule: no absolute paths in the build
  publicDir: content, // zones and other runtime-loaded content, served at ./zones/...
  plugins: [editorPlugin({ contentDir: content }), inkPlugin()],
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
  optimizeDeps: { exclude: ['@game/box3d-wasm'] }, // keep the Emscripten module's wasm URL intact
  build: { target: 'es2022' },
});
