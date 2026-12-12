// Device cache for model downloads (Cache Storage, kept for a day).
//
// Builds name models by content (`assets/<name>-<hash>.glb`), so a model that didn't change keeps its file name
// across deploys even when the host serves each deploy from a new path, which the browser's HTTP cache treats as
// a new file. Here the key is that file name alone, so an unchanged model loads from the device on the next
// visit or after an update, for up to `MODEL_CACHE_MAX_AGE_MS`. Older entries are dropped (swept with the first load).
// Dev builds and unhashed URLs skip it: their content can change under one name.

const CACHE_NAME = 'ogj-models-v1';
export const MODEL_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const STORED_AT = 'x-ogj-stored-at';

/** Content-hashed file name (`name-AbC123_x.glb`), or null when the URL isn't hashed. */
function cacheKey(url: string) {
  if (import.meta.env.DEV) return null; // the dev server serves source files: no hash, content changes in place
  const file = new URL(url, location.href).pathname.split('/').pop() ?? '';
  return /-[A-Za-z0-9_-]{8}\.(glb|gltf|bin|ktx2|png|jpe?g|webp)$/.test(file) ? `/model-cache/${file}` : null;
}

function openCache() {
  if (typeof caches === 'undefined' || !isSecureContext) return null; // http on a LAN IP has no Cache Storage
  return caches.open(CACHE_NAME).catch(() => null);
}

const fresh = (r: Response) => Date.now() - Number(r.headers.get(STORED_AT) ?? 0) < MODEL_CACHE_MAX_AGE_MS;

/** Fetch a model's bytes: from the device when cached in the last day, else the network (then stored). */
export async function fetchModelBytes(url: string, onProgress?: (loaded: number, total: number) => void): Promise<ArrayBuffer> {
  swept ??= sweepModelCache().catch(() => undefined);
  const key = cacheKey(url);
  const cache = key ? await openCache() : null;
  if (cache && key) {
    const hit = await cache.match(key).catch(() => undefined);
    if (hit && fresh(hit)) {
      const buf = await hit.arrayBuffer().catch(() => null);
      if (buf) {
        onProgress?.(buf.byteLength, buf.byteLength);
        return buf;
      }
    }
    if (hit) void cache.delete(key);
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} (${url})`);
  const buf = await readWithProgress(res, onProgress);
  if (cache && key) {
    const headers = { 'content-type': res.headers.get('content-type') ?? 'model/gltf-binary', [STORED_AT]: String(Date.now()) };
    void cache.put(key, new Response(buf.slice(0), { headers })).catch((err) => console.warn('[model-cache] not stored', err));
  }
  return buf;
}

async function readWithProgress(res: Response, onProgress?: (loaded: number, total: number) => void) {
  const total = Number(res.headers.get('content-length') ?? 0);
  if (!onProgress || !res.body) return res.arrayBuffer();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress(loaded, total);
  }
  const out = new Uint8Array(loaded);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out.buffer;
}

let swept: Promise<unknown> | undefined;

/** Drop entries older than a day (runs once, with the first model load). */
export async function sweepModelCache() {
  const cache = await openCache();
  if (!cache) return;
  for (const req of await cache.keys()) {
    const r = await cache.match(req);
    if (!r || !fresh(r)) await cache.delete(req);
  }
}

/** What's cached (MCP / debugging). */
export async function modelCacheState() {
  const cache = await openCache();
  if (!cache) return { available: false, entries: [] as { file: string; mb: number; ageMin: number }[] };
  const entries = [];
  for (const req of await cache.keys()) {
    const r = await cache.match(req);
    if (!r) continue;
    const mb = (await r.clone().arrayBuffer()).byteLength / 1048576;
    entries.push({ file: new URL(req.url).pathname.split('/').pop()!, mb: Math.round(mb * 10) / 10, ageMin: Math.round((Date.now() - Number(r.headers.get(STORED_AT) ?? 0)) / 60000) });
  }
  return { available: true, entries };
}
