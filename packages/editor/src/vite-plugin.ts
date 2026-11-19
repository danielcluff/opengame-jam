// Dev-server endpoint the editor saves through: POST __editor/zone/<id> with the zone JSON.
// Validates against the zone schema and writes content/zones/<id>/zone.json in canonical form.
//
// The schema is loaded through Vite's SSR loader rather than imported here: a plain import would be
// cached by Node for the life of the dev server, so schema changes would need a server restart.

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Plugin } from 'vite';

type SchemaModule = typeof import('@game/engine/zone-schema');

export function editorPlugin(opts: { contentDir: string }): Plugin {
  return {
    name: 'game-editor',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const m = req.url?.match(/\/__editor\/zone\/([a-z0-9-]+)$/);
        if (!m || req.method !== 'POST') return next();
        const send = (status: number, body: unknown) => {
          res.statusCode = status;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(body));
        };
        try {
          const { parseZone, serializeZone } = (await server.ssrLoadModule('@game/engine/zone-schema')) as SchemaModule;
          let raw = '';
          for await (const chunk of req) raw += chunk;
          const zone = parseZone(JSON.parse(raw));
          if (zone.id !== m[1]) throw new Error(`zone id "${zone.id}" does not match URL "${m[1]}"`);
          const file = path.join(opts.contentDir, 'zones', zone.id, 'zone.json');
          await mkdir(path.dirname(file), { recursive: true });
          await writeFile(file, serializeZone(zone));
          send(200, { ok: true, path: path.relative(path.dirname(opts.contentDir), file), entities: zone.entities.length });
        } catch (e) {
          send(400, { error: e instanceof Error ? e.message : String(e) });
        }
      });
    },
  };
}
