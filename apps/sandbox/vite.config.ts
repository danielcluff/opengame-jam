import { defineConfig } from 'vite';

export default defineConfig({
  base: './', // jam rule: no absolute paths in the build
  server: { port: 5173 },
  optimizeDeps: { exclude: ['@game/box3d-wasm'] }, // keep the Emscripten module's wasm URL intact
  build: { target: 'es2022' },
});
