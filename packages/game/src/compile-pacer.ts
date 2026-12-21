// Frame budget for background shader compiles. three's compileAsync yields with scheduler.yield() after every object
// and build stage, but those continuations run before the browser gets to render: a zone chunk's ~130 short slices
// ran back to back as one 30-50 ms block. three looks the function up on every call, so replacing it paces all of
// them (zones, models, warm-up) together: once a frame's budget is spent, the next slice waits for the next frame.

export const compilePacerTuning = {
  /** Main-thread ms per frame for compile slices during play. */
  budgetMs: 4,
};

/** Longest wait for a frame (a hidden tab renders none). */
const FRAME_TIMEOUT = 100;

/** Install once, before the first compile. `paced()` false = no budget (loading screens, the startup warm-up). */
export function installCompilePacer(paced: () => boolean) {
  const g = globalThis as unknown as { scheduler?: { yield?: () => Promise<void> } };
  const native = g.scheduler?.yield?.bind(g.scheduler);
  // Without scheduler.yield three waits a whole frame per object; a message task is just as polite
  const channel = native ? null : new MessageChannel();
  const waiting: (() => void)[] = [];
  if (channel) channel.port1.onmessage = () => waiting.shift()?.();
  const soon = native ?? (() => new Promise<void>((r) => {
    waiting.push(r);
    channel!.port2.postMessage(0);
  }));

  let spent = 0;
  /** When the running slice started (0 = none). */
  let started = 0;
  let frame: Promise<void> | null = null;
  const nextFrame = () => (frame ??= new Promise<void>((r) => {
    const go = () => {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      frame = null;
      spent = 0;
      r();
    };
    const timer = setTimeout(go, FRAME_TIMEOUT);
    const raf = requestAnimationFrame(go);
  }));

  const paceYield = async () => {
    if (!paced()) {
      started = 0;
      return soon();
    }
    if (started) spent += performance.now() - started;
    started = 0;
    if (frame) await frame;
    else if (spent >= compilePacerTuning.budgetMs) await nextFrame();
    else {
      nextFrameReset();
      await soon();
    }
    started = performance.now();
  };
  // Slices under budget still belong to this frame only
  let resetQueued = false;
  const nextFrameReset = () => {
    if (resetQueued) return;
    resetQueued = true;
    requestAnimationFrame(() => {
      resetQueued = false;
      spent = 0;
    });
  };

  if (g.scheduler) g.scheduler.yield = paceYield;
  else g.scheduler = { yield: paceYield };
}
