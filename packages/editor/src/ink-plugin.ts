// Vite plugin: `import story from '.../main.ink'` gives the compiled Ink story JSON (build and dev).
// INCLUDEd files are watched; editing any .ink reloads the page. Compile errors fail the build / show in
// Vite's error overlay with Ink's line numbers.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { compileInk } from '@game/engine/ink-compile';

export function inkPlugin(): Plugin {
  return {
    name: 'game-ink',
    load(id) {
      const file = id.split('?')[0];
      if (!file.endsWith('.ink')) return null;
      const r = compileInk(file, (f) => readFileSync(f, 'utf8'), path.join);
      for (const f of r.files) if (f !== file) this.addWatchFile(f);
      for (const w of r.warnings) this.warn(w);
      if (!r.json) this.error(`Ink errors in ${path.basename(file)}:\n${r.errors.join('\n')}`);
      return { code: `export default ${r.json};`, map: null };
    },
  };
}
