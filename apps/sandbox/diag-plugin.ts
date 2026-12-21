// Collects startup logs from other machines (src/boot-log.ts) on this one: logs/diag/<session>.jsonl plus thumbnails.
// Everything is under /__diag, served by `pnpm lan` and the dev server:
//   GET  /__diag                     sessions, newest first, one line each
//   GET  /__diag/session/<id>        readable summary (?raw = the JSON lines)
//   GET  /__diag/session/<id>/<jpg>  a thumbnail
//   GET  /__diag/guide, /run.ps1     docs/windows-debugging.md and the Windows launcher, with this server's address filled in
//   GET  /__diag/notes               notes; POST appends to them
//   POST /__diag/session/<id>/log    JSON lines;  .../shot/<name>.jpg  a thumbnail

import { appendFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Plugin } from 'vite';

const MAX_BODY = 2e6;
const MAX_LOG = 30e6;
const MAX_SHOTS = 60;

type Event = { t?: number; type: string } & Record<string, unknown>;

export function diagPlugin(root: string): Plugin {
  const dir = path.join(root, 'logs/diag');

  const body = async (req: IncomingMessage) => {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > MAX_BODY) throw new Error('too big');
      parts.push(c as Buffer);
    }
    return Buffer.concat(parts);
  };
  const sizeOf = async (file: string) => (await stat(file).catch(() => null))?.size ?? 0;
  const events = async (id: string): Promise<Event[]> =>
    (await readFile(path.join(dir, `${id}.jsonl`), 'utf8')).split('\n').flatMap((l) => {
      try {
        return l.trim() ? [JSON.parse(l) as Event] : [];
      } catch {
        return [];
      }
    });

  const handle = async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname !== '/__diag' && !url.pathname.startsWith('/__diag/')) return next();
    const send = (status: number, text: string | Buffer, type = 'text/plain; charset=utf-8') => {
      res.statusCode = status;
      res.setHeader('content-type', type);
      res.setHeader('cache-control', 'no-store');
      res.end(text);
    };
    const route = url.pathname.slice('/__diag'.length).replace(/^\/|\/$/g, '');
    try {
      const session = route.match(/^session\/([\w-]{1,80})(?:\/(.+))?$/);
      if (req.method === 'POST') {
        // Other websites open in a browser here must not write files
        if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return send(403, 'wrong origin');
        const data = await body(req);
        await mkdir(dir, { recursive: true });
        if (route === 'notes') {
          await appendFile(path.join(dir, 'notes.md'), `\n<!-- ${new Date().toISOString()} -->\n${data}\n`);
          return send(200, 'saved to logs/diag/notes.md\n');
        }
        if (session?.[2] === 'log') {
          const file = path.join(dir, `${session[1]}.jsonl`);
          if ((await sizeOf(file)) > MAX_LOG) return send(413, 'log full');
          await appendFile(file, data.toString('utf8').replace(/\n*$/, '\n'));
          return send(200, 'ok');
        }
        const shot = session?.[2]?.match(/^shot\/([\w-]{1,60}\.jpg)$/);
        if (shot) {
          const folder = path.join(dir, session![1]);
          await mkdir(folder, { recursive: true });
          if ((await readdir(folder)).length < MAX_SHOTS) await writeFile(path.join(folder, shot[1]), data);
          return send(200, 'ok');
        }
        return send(404, 'unknown');
      }
      if (req.method !== 'GET') return send(405, 'GET or POST');
      const here = `http://${req.headers.host}`;
      if (route === 'guide') return send(200, (await readFile(path.join(root, 'docs/windows-debugging.md'), 'utf8')).replaceAll('http://MAC:4180', here));
      if (route === 'run.ps1') return send(200, (await readFile(path.join(root, 'tools/windows/run.ps1'), 'utf8')).replaceAll('http://MAC:4180', here));
      if (route === 'notes') return send(200, await readFile(path.join(dir, 'notes.md'), 'utf8').catch(() => 'no notes yet\n'));
      if (session?.[2]) {
        if (!/^[\w-]+\.jpg$/.test(session[2])) return send(404, 'unknown');
        return send(200, await readFile(path.join(dir, session[1], session[2])), 'image/jpeg');
      }
      if (session) {
        if (url.searchParams.has('raw')) return send(200, await readFile(path.join(dir, `${session[1]}.jsonl`)));
        const shots = await readdir(path.join(dir, session[1])).catch(() => []);
        return send(200, summary(session[1], await events(session[1]), shots.sort(), here));
      }
      if (route) return send(404, 'unknown');
      const ids = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.jsonl')).map((f) => f.slice(0, -6)).sort().reverse();
      const lines = await Promise.all(ids.slice(0, 40).map(async (id) => `${id}  ${verdict(await events(id))}`));
      return send(200, `Startup logs, newest first. Details: ${here}/__diag/session/<id>\n\n${lines.join('\n') || '(none yet)'}\n`);
    } catch (err) {
      return send((err as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 400, String(err));
    }
  };

  const install = (server: { middlewares: { use(fn: typeof handle): unknown } }) => void server.middlewares.use(handle);
  return { name: 'startup-diagnostics', configureServer: install, configurePreviewServer: install };
}

const PROBLEMS = new Set(['error', 'rejection', 'asset-error', 'gpu-error', 'device-lost', 'pipeline-failed', 'picture-failed', 'no-webgpu', 'console-error', 'gpu-reset']);

/** One line: did it get to a picture, and what went wrong. */
function verdict(all: Event[]) {
  const find = (type: string) => all.find((e) => e.type === type);
  const pictures = all.filter((e) => e.type === 'picture');
  // Black under the loading screen or a fade is expected
  const open = pictures.filter((e) => !(e.covers as string[] | undefined)?.length);
  const good = open.find((e) => !e.black);
  const black = open.filter((e) => e.black);
  const stalls = all.filter((e) => e.type === 'stall-end').map((e) => e.ms as number);
  const lastEvent = all.at(-1);
  const stuck = lastEvent?.type === 'still-stalled' || lastEvent?.type === 'stall';
  const parts = [
    String(find('renderer')?.backend ?? 'no renderer'),
    good ? `picture at ${sec(good.t)}` : pictures.length ? 'NEVER SHOWED A PICTURE' : 'no frames',
    black.length && `BLACK in ${black.length}/${open.length} checks (${sec(black[0].t)}–${sec(black.at(-1)!.t)})`,
    find('device-lost') && 'GPU DEVICE LOST',
    stuck && `STILL FROZEN at "${lastEvent!.stage}"`,
    stalls.length && `${stalls.length} freezes, longest ${sec(Math.max(...stalls))}`,
    all.filter((e) => PROBLEMS.has(e.type)).length + ' problems',
  ];
  return parts.filter(Boolean).join(' · ');
}

const sec = (ms: number | undefined) => `${((ms ?? 0) / 1000).toFixed(1)}s`;

function summary(id: string, all: Event[], shots: string[], here: string) {
  const line = (e: Event) => {
    const { t, type, ...rest } = e;
    return `${t === undefined ? '       -' : sec(t).padStart(8)}  ${type.padEnd(14)} ${JSON.stringify(rest)}`;
  };
  const beats = all.filter((e) => e.type === 'beat');
  // The timeline without the noise: pictures only when they change, no beats
  let wasBlack: unknown;
  const timeline = all.filter((e) => {
    if (e.type === 'beat' || e.type === 'still-stalled') return false;
    if (e.type !== 'picture') return true;
    const key = `${e.black}${e.covers}`;
    const changed = key !== wasBlack;
    wasBlack = key;
    return changed;
  });
  return [
    `${id}\n${verdict(all)}\n`,
    'TIMELINE',
    ...timeline.map(line),
    '\nEVERY 2 SECONDS (frames drawn, worst frame, shaders pending)',
    ...beats.slice(0, 90).map((e) => {
      const p = (e.pipelines ?? {}) as Record<string, number>;
      return `${sec(e.t).padStart(8)}  ${String(e.frames).padStart(4)} frames  worst ${String(e.worstFrameMs).padStart(5)} ms  pending ${String(p.pending).padStart(4)}  made ${p.done} async / ${p.sync} blocking (slowest ${p.slowestAsyncMs} / ${p.slowestSyncMs} ms)  heap ${e.heapMB} MB  ${e.stage}  ${JSON.stringify({ zone: e.zone, menu: e.menu, traveling: e.traveling, covers: e.covers })}`;
    }),
    shots.length ? `\nTHUMBNAILS\n${shots.map((s) => `${here}/__diag/session/${id}/${s}`).join('\n')}` : '\nNo thumbnails.',
    `\nRaw: ${here}/__diag/session/${id}?raw\n`,
  ].join('\n');
}
