// Startup diagnostics for machines we can't sit at (the Windows PC): what the browser and GPU are, how far loading got,
// every error, how long the main thread was stuck, how many shaders are still compiling, and whether the picture is
// actually black. On in the network build (`pnpm lan`, vite mode "lan") and with `?log`; otherwise only the
// device-lost message is active. The network build and dev send it to the server that served the page
// (diag-plugin.ts writes logs/diag/<session>.jsonl); a shipped build never sends anything.
//
// A worker does the sending: when the main thread hangs (or never comes back) the last stage and the stall still arrive.

import type * as THREE from 'three/webgpu';

const params = new URLSearchParams(location.search);
const LAN = import.meta.env.MODE === 'lan';
const ON = LAN || params.has('log');
const SEND = ON && (LAN || import.meta.env.DEV);

/** Seconds between picture checks, by how long the page has been up. */
const pictureEvery = (up: number) => (up < 20 ? 1 : up < 120 ? 5 : 30);
const BEAT_MS = 500;

type Data = Record<string, unknown>;
export interface BootEvent extends Data {
  /** ms since the page started loading. */
  t: number;
  type: string;
}

const newSession = () => `${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${Math.random().toString(36).slice(2, 6)}`;

const WORKER = `
let url = '', queue = [], last = 0, small = null, wasBlack = null, shots = 0, stage = '', stalled = 0, origin = 0, busy = false;
const now = () => performance.timeOrigin + performance.now();
onmessage = (e) => {
  const m = e.data;
  if (m.url) { url = m.url; origin = m.origin; last = now(); return; }
  last = now();
  if (stalled) { queue.push({ t: Math.round(last - origin), type: 'stall-end', ms: Math.round(last - stalled), stage }); stalled = 0; }
  if (m.picture) {
    picture(m.picture).catch((err) => queue.push({ t: m.picture.t, type: 'picture-failed', message: String(err) })).finally(() => m.picture.frame.close());
    return;
  }
  if (m.event) { if (m.event.stage) stage = m.event.stage; queue.push(m.event); }
};
// Is there anything on the canvas? Averages a tiny copy; keeps a thumbnail whenever black turns to picture or back.
const picture = async ({ frame, t, covers }) => {
  small ??= new OffscreenCanvas(64, 36).getContext('2d', { willReadFrequently: true });
  small.drawImage(frame, 0, 0, 64, 36);
  const px = small.getImageData(0, 0, 64, 36).data;
  let sum = 0, max = 0;
  for (let i = 0; i < px.length; i += 4) {
    const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
    sum += l;
    max = Math.max(max, l);
  }
  const black = max < 8;
  // readMs: from the frame to its pixels, so mostly how far behind the GPU was
  const event = { t, type: 'picture', black, mean: +(sum / (64 * 36)).toFixed(1), max: Math.round(max), covers, readMs: Math.round(now() - origin - t) };
  queue.push(event);
  postMessage(event);
  const turned = black !== wasBlack;
  wasBlack = black;
  if (shots < 40 && (turned || shots < 3 || t > shots * 30000)) {
    shots++;
    const thumb = new OffscreenCanvas(480, 270);
    thumb.getContext('2d').drawImage(frame, 0, 0, 480, 270);
    const body = await thumb.convertToBlob({ type: 'image/jpeg', quality: 0.7 });
    await fetch(url + '/shot/' + String(t).padStart(7, '0') + (black ? '-black' : '') + '.jpg', { method: 'POST', body });
  }
};
setInterval(async () => {
  if (!url) return;
  const quiet = now() - last;
  if (!stalled && quiet > 2000) { stalled = last; queue.push({ t: Math.round(now() - origin), type: 'stall', stage, quietMs: Math.round(quiet) }); }
  else if (stalled) queue.push({ t: Math.round(now() - origin), type: 'still-stalled', stage, quietMs: Math.round(quiet) });
  if (busy || !queue.length) return;
  busy = true;
  const batch = queue.splice(0, 200);
  try { const r = await fetch(url + '/log', { method: 'POST', body: batch.map((x) => JSON.stringify(x)).join('\\n') + '\\n' }); if (!r.ok) throw 0; }
  catch { queue = batch.concat(queue).slice(0, 2000); }
  busy = false;
}, 1000);
`;

class BootLog {
  readonly on = ON;
  readonly session = (params.get('session') ?? '').replace(/[^\w-]/g, '').slice(0, 60) || newSession();
  /** Everything logged (`__bootLog.events` in the console). */
  readonly events: BootEvent[] = [];
  /** Extra state for each beat (menu, zone, …), set by main.ts. */
  status: (() => Data) | null = null;

  private worker: Worker | null = null;
  private stageName = 'page scripts';
  private frames = 0;
  private framesBeat = 0;
  private worstFrame = 0;
  private lastFrame = 0;
  private nextPicture = 0;
  private pipelines = { sync: 0, syncMs: 0, slowestSyncMs: 0, async: 0, done: 0, failed: 0, slowestAsyncMs: 0, shaders: 0 };
  private repeats = new Map<string, number>();

  constructor() {
    if (!ON) return;
    (globalThis as unknown as { __bootLog: BootLog }).__bootLog = this;
    if (SEND) {
      try {
        this.worker = new Worker(URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' })));
        this.worker.onmessage = (e: MessageEvent<BootEvent>) => this.events.push(e.data);
        this.worker.postMessage({ url: new URL(`/__diag/session/${this.session}`, location.href).href, origin: performance.timeOrigin });
      } catch (err) {
        console.warn('[boot-log] no worker, logging to the page only', err);
      }
    }
    this.log('page', {
      url: location.href,
      agent: navigator.userAgent,
      secureContext: isSecureContext,
      webgpu: 'gpu' in navigator,
      cores: navigator.hardwareConcurrency,
      memoryGB: (navigator as { deviceMemory?: number }).deviceMemory,
      window: [innerWidth, innerHeight],
      screen: [screen.width, screen.height],
      dpr: devicePixelRatio,
      hidden: document.hidden,
    });
    this.hookErrors();
    this.hookGpu();
    if (!('gpu' in navigator)) {
      this.log('no-webgpu', { why: isSecureContext ? 'this browser has no WebGPU' : 'plain http to another machine: browsers only allow WebGPU on https or localhost' });
      if (LAN) banner(isSecureContext ? 'No WebGPU in this browser: running on WebGL2.' : 'No WebGPU over plain http: running on WebGL2, not what players get. Start the game with the launcher (docs/windows-debugging.md).');
    }
    document.addEventListener('visibilitychange', () => this.log('visibility', { hidden: document.hidden }));
    addEventListener('pagehide', () => this.log('pagehide'));
    setInterval(() => this.beat(), BEAT_MS * 4);
    setInterval(() => this.worker?.postMessage({ beat: 1 }), BEAT_MS);
  }

  log(type: string, data: Data = {}) {
    if (!ON) return;
    const event: BootEvent = { t: Math.round(performance.now()), type, ...data };
    this.events.push(event);
    if (this.events.length > 3000) this.events.splice(0, 1000);
    this.worker?.postMessage({ event });
  }

  /** Loading reached a new step. */
  stage(name: string) {
    this.stageName = name;
    this.log('stage', { stage: name });
  }

  /** Log every new entry of the load timings as it's set. */
  track(times: Record<string, number>) {
    if (!ON) return times;
    for (const [name, ms] of Object.entries(times)) this.log('time', { name, ms: Math.round(ms) });
    return new Proxy(times, {
      set: (o, k, v) => {
        o[k as string] = v;
        this.log('time', { name: String(k), ms: Math.round(v) });
        return true;
      },
    });
  }

  /** The renderer is up: which backend it got. A lost device is reported on screen in every build (else: silent black). */
  renderer(renderer: THREE.WebGPURenderer) {
    const r = renderer as unknown as { onDeviceLost: (info: Data) => void; backend: { isWebGPUBackend?: boolean } };
    this.log('renderer', { backend: r.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL2', canvas: [renderer.domElement.width, renderer.domElement.height] });
    const before = r.onDeviceLost.bind(renderer);
    r.onDeviceLost = (info) => {
      before(info);
      this.log('device-lost', { reason: info.reason, message: info.message, stage: this.stageName });
      banner('The graphics driver stopped or reset. Reload the page to keep playing.');
    };
  }

  /** End of each frame, in the same task as its draws (the canvas can only be read then). */
  frame(canvas: HTMLCanvasElement) {
    if (!ON) return;
    const now = performance.now();
    if (this.lastFrame) this.worstFrame = Math.max(this.worstFrame, now - this.lastFrame);
    this.lastFrame = now;
    this.framesBeat++;
    if (this.frames++ === 0) this.log('first-frame');
    if (now < this.nextPicture) return;
    this.nextPicture = now + pictureEvery(now / 1000) * 1000;
    this.picture(canvas);
  }

  /**
   * Hand this frame to the worker, which reads its pixels. Never read them here: a readback waits for the GPU process,
   * and on Windows that froze the page for over a second while it was still compiling (the log caused its own hitch).
   */
  private picture(canvas: HTMLCanvasElement) {
    if (!this.worker) return;
    const t = Math.round(performance.now());
    const failed = (err: unknown) => this.log('picture-failed', { message: String(err) });
    try {
      const at = covers();
      createImageBitmap(canvas).then((frame) => this.worker!.postMessage({ picture: { frame, t, covers: at } }, [frame]), failed);
    } catch (err) {
      failed(err);
    }
  }

  private beat() {
    const mem = (performance as { memory?: { usedJSHeapSize: number } }).memory;
    const { async: started, done, failed } = this.pipelines;
    let extra: Data = {};
    try {
      extra = this.status?.() ?? {};
    } catch {
      /* still starting */
    }
    this.log('beat', {
      stage: this.stageName,
      frames: this.framesBeat,
      worstFrameMs: Math.round(this.worstFrame),
      covers: covers(),
      pipelines: { ...round(this.pipelines), pending: started - done - failed },
      heapMB: mem && Math.round(mem.usedJSHeapSize / 1e6),
      ...extra,
    });
    this.framesBeat = 0;
    this.worstFrame = 0;
  }

  private hookErrors() {
    addEventListener('error', (e) => {
      const el = e.target as (HTMLElement & { src?: string; href?: string }) | null;
      if (el instanceof HTMLElement) this.log('asset-error', { tag: el.tagName, src: el.src ?? el.href });
      else this.log('error', { message: e.message, stack: clip(e.error?.stack), at: `${e.filename}:${e.lineno}` });
    }, true);
    addEventListener('unhandledrejection', (e) => this.log('rejection', { message: clip(String(e.reason?.stack ?? e.reason)) }));
    for (const level of ['error', 'warn'] as const) {
      const original = console[level].bind(console);
      console[level] = (...args: unknown[]) => {
        original(...args);
        const message = clip(args.map((a) => (a instanceof Error ? (a.stack ?? a.message) : typeof a === 'object' ? safeJson(a) : String(a))).join(' '))!;
        // The same message every frame would bury everything else
        const n = (this.repeats.get(message) ?? 0) + 1;
        this.repeats.set(message, n);
        if (n <= 3 || n % 500 === 0) this.log(`console-${level}`, { message, ...(n > 1 && { count: n }) });
      };
    }
  }

  private hookGpu() {
    const gpu = (navigator as { gpu?: GPU }).gpu;
    if (!gpu) return;
    const requestAdapter = gpu.requestAdapter.bind(gpu);
    gpu.requestAdapter = async (options) => {
      const t = performance.now();
      const adapter = await requestAdapter(options);
      const i = adapter?.info;
      this.log('adapter', {
        ms: Math.round(performance.now() - t),
        found: !!adapter,
        options,
        ...(i && { vendor: i.vendor, architecture: i.architecture, device: i.device, description: i.description, fallback: (i as { isFallbackAdapter?: boolean }).isFallbackAdapter }),
        features: adapter && [...adapter.features],
        limits: adapter && { texture: adapter.limits.maxTextureDimension2D, buffer: adapter.limits.maxBufferSize, storage: adapter.limits.maxStorageBufferBindingSize },
      });
      return adapter;
    };
    const adapterProto = (globalThis as { GPUAdapter?: { prototype: GPUAdapter } }).GPUAdapter?.prototype;
    if (adapterProto) {
      const requestDevice = adapterProto.requestDevice;
      const log = this;
      adapterProto.requestDevice = async function (this: GPUAdapter, d) {
        try {
          const device = await requestDevice.call(this, d);
          device.addEventListener('uncapturederror', (e) => log.log('gpu-error', { kind: e.error.constructor.name, message: clip(e.error.message) }));
          log.log('device', { ok: true });
          return device;
        } catch (err) {
          log.log('device', { ok: false, message: String(err) });
          throw err;
        }
      };
    }
    const proto = (globalThis as { GPUDevice?: { prototype: GPUDevice } }).GPUDevice?.prototype;
    if (!proto) return;
    const p = this.pipelines;
    const { createRenderPipeline, createRenderPipelineAsync, createShaderModule } = proto;
    proto.createShaderModule = function (this: GPUDevice, d) {
      p.shaders++;
      return createShaderModule.call(this, d);
    };
    proto.createRenderPipeline = function (this: GPUDevice, d) {
      const t = performance.now();
      const out = createRenderPipeline.call(this, d);
      const ms = performance.now() - t;
      p.sync++;
      p.syncMs += ms;
      p.slowestSyncMs = Math.max(p.slowestSyncMs, ms);
      return out;
    };
    proto.createRenderPipelineAsync = function (this: GPUDevice, d) {
      const t = performance.now();
      p.async++;
      const out = createRenderPipelineAsync.call(this, d);
      out.then(
        () => {
          p.done++;
          p.slowestAsyncMs = Math.max(p.slowestAsyncMs, performance.now() - t);
        },
        (err) => {
          p.failed++;
          bootLog.log('pipeline-failed', { label: d.label, message: clip(String(err)) });
        },
      );
      return out;
    };
  }
}

/** Opaque page elements over the canvas: black here means "covered", not "nothing drawn". */
function covers() {
  const out: string[] = [];
  for (const id of ['loading', 'session-fade', 'cutscene-fade']) {
    const el = document.getElementById(id);
    if (!el) continue;
    const s = getComputedStyle(el);
    if (s.display !== 'none' && +s.opacity > 0.5) out.push(id);
  }
  return out;
}

function banner(text: string) {
  const el = document.createElement('div');
  el.textContent = text;
  el.style.cssText = 'position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:99;max-width:80vw;padding:10px 18px;background:#1a0610;border:1px solid #f37;color:#fbd;font:14px/1.4 ui-monospace,monospace';
  document.body.append(el);
}

const round = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v)]));
const clip = (s: string | undefined) => (s && s.length > 2000 ? s.slice(0, 2000) + '…' : s);
function safeJson(v: unknown) {
  try {
    return JSON.stringify(v)?.slice(0, 500) ?? String(v);
  } catch {
    return String(v);
  }
}

export const bootLog = new BootLog();
