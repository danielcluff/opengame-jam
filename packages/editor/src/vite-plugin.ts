// Dev-server endpoint the editor saves through: POST __editor/zone/<id> with the zone JSON.
// Validates against the zone schema and writes content/zones/<id>/zone.json in canonical form.
// Also serves GET zones/<id>/zone.json straight from disk: Vite only knows the public files that
// existed when it started, so zones created later (editor, MCP) would otherwise 404 until a restart.
// GET __editor/zones lists every zone file's JSON (the editor shows the whole world, loaded or not).
//
// The schema is loaded through Vite's SSR loader rather than imported here: a plain import would be
// cached by Node for the life of the dev server, so schema changes would need a server restart.

import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Plugin } from 'vite';

type SchemaModule = typeof import('@game/engine/zone-schema');

export function editorPlugin(opts: { contentDir: string }): Plugin {
  return {
    name: 'game-editor',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.method === 'GET' && /\/__editor\/zones(?:\?.*)?$/.test(req.url ?? '')) {
          const dir = path.join(opts.contentDir, 'zones');
          const out: unknown[] = [];
          for (const ent of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
            if (!ent.isDirectory()) continue;
            try {
              out.push(JSON.parse(await readFile(path.join(dir, ent.name, 'zone.json'), 'utf8')));
            } catch {
              /* no zone.json, or broken JSON: skip */
            }
          }
          res.setHeader('content-type', 'application/json');
          res.setHeader('cache-control', 'no-store');
          res.end(JSON.stringify(out));
          return;
        }
        const get = req.method === 'GET' && req.url?.match(/\/zones\/([a-z0-9-]+)\/zone\.json(?:\?.*)?$/);
        if (get) {
          try {
            const body = await readFile(path.join(opts.contentDir, 'zones', get[1], 'zone.json'));
            res.setHeader('content-type', 'application/json');
            res.setHeader('cache-control', 'no-store');
            res.end(body);
          } catch {
            res.statusCode = 404;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ error: `no zone "${get[1]}"` }));
          }
          return;
        }
        const m = req.url?.match(/\/__editor\/zone\/([a-z0-9-]+)$/);
        const profiles = req.url === '/__editor/enemies';
        if ((!m && !profiles) || req.method !== 'POST') return next();
        const send = (status: number, body: unknown) => {
          res.statusCode = status;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(body));
        };
        try {
          const { parseZone, serializeZone, parseEnemyDefaults } = (await server.ssrLoadModule('@game/engine/zone-schema')) as SchemaModule;
          let raw = '';
          for await (const chunk of req) raw += chunk;
          if (profiles) {
            const data = parseEnemyDefaults(JSON.parse(raw));
            const file = path.join(opts.contentDir, 'enemies.json');
            const temp = file + '.' + randomUUID() + '.tmp';
            await writeFile(temp, JSON.stringify(data, null, 2) + '\n');
            await rename(temp, file);
            send(200, { path: 'content/enemies.json' });
            return;
          }
          const zone = parseZone(JSON.parse(raw));
          if (zone.id !== m![1]) throw new Error(`zone id "${zone.id}" does not match URL "${m![1]}"`);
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
