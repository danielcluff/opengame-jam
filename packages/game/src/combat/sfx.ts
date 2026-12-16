// Tiny synthesized placeholder sounds (WebAudio). Real SFX come later (ElevenLabs / sound design).

export type SfxName = 'shoot' | 'heavy' | 'melee' | 'hit' | 'kill' | 'explode' | 'pickup' | 'hurt' | 'empty' | 'zap' | 'ricochet';

type Vec3Like = { x: number; y: number; z: number };

/** Distance falloff for positional sounds (`play(name, at)`). Live: MCP `tuning_set { sfx }`. */
export const sfxTuning = {
  /** Full volume within this distance (m). */
  refDistance: 6,
  /** Inverse-distance rolloff past refDistance: gain = ref / (ref + rolloff * (d - ref)). */
  rolloff: 1.2,
  /** Silent beyond this (m); fades out from fadeStart × maxDistance to maxDistance. */
  maxDistance: 80,
  fadeStart: 0.6,
  /** Low-pass cutoff at maxDistance (Hz); far sounds get muffled, near ones are unfiltered. */
  farCutoff: 900,
  /** Stereo pan strength (0 = mono, 1 = hard left/right for sounds directly to the side). */
  pan: 0.7,
};

export class Sfx {
  private ctx?: AudioContext;
  private master?: GainNode;
  private _volume = 0.25;
  private _muted = false;

  /** Master volume (settings). */
  get volume() {
    return this._volume;
  }
  set volume(v: number) {
    this._volume = v;
    this.muted = this._muted; // re-apply the gain
  }

  /** Muted by the host page (OpenGame's mute button). */
  get muted() {
    return this._muted;
  }
  set muted(m: boolean) {
    this._muted = m;
    if (this.master) this.master.gain.value = m ? 0 : this.volume;
  }
  /** Listener (player head) and facing, set each frame by `setListener`. */
  private readonly ear = { x: 0, y: 0, z: 0 };
  private readonly right = { x: 1, y: 0, z: 0 };

  /** Where positional sounds are heard from: `pos` (the player's head) facing `forward` (the camera). */
  setListener(pos: Vec3Like, forward: Vec3Like) {
    this.ear.x = pos.x;
    this.ear.y = pos.y;
    this.ear.z = pos.z;
    // right = forward × up, flattened so looking up/down doesn't swap channels
    const len = Math.hypot(forward.x, forward.z);
    if (len > 1e-4) {
      this.right.x = -forward.z / len;
      this.right.z = forward.x / len;
    }
  }

  /** Output node for one sound: the master bus, or (with `at`) a gain + low-pass + panner by distance. Null = too far to hear. */
  private output(ctx: AudioContext, at?: Vec3Like): AudioNode | null {
    if (!at) return this.master!;
    const t = sfxTuning;
    const dx = at.x - this.ear.x, dy = at.y - this.ear.y, dz = at.z - this.ear.z;
    const d = Math.hypot(dx, dy, dz);
    if (d >= t.maxDistance) return null;
    let gain = d <= t.refDistance ? 1 : t.refDistance / (t.refDistance + t.rolloff * (d - t.refDistance));
    const fade0 = t.maxDistance * t.fadeStart;
    if (d > fade0) {
      const k = (d - fade0) / (t.maxDistance - fade0);
      gain *= 1 - k * k * (3 - 2 * k);
    }
    const g = ctx.createGain();
    g.gain.value = gain;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    // exponential from ~20 kHz (near) down to farCutoff (at max range)
    const near = Math.min(20000, ctx.sampleRate / 2);
    f.frequency.value = near * Math.pow(t.farCutoff / near, Math.min(1, d / t.maxDistance));
    const p = ctx.createStereoPanner();
    p.pan.value = d > 0.5 ? ((dx * this.right.x + dz * this.right.z) / d) * t.pan : 0;
    g.connect(f).connect(p).connect(this.master!);
    return g;
  }

  /** Browsers only allow audio after a user gesture; call from an input handler. */
  unlock() {
    if (!this.ctx) {
      try {
        this.ctx = new AudioContext();
        this.master = this.ctx.createGain();
        this.master.gain.value = this._muted ? 0 : this.volume;
        this.master.connect(this.ctx.destination);
      } catch {
        return;
      }
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  /** Play a sound. With `at` (world position) it falls off with distance from the listener; without, it's heard as-is (player sounds). */
  play(name: SfxName, at?: Vec3Like) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || !this.master) return;
    const out = this.output(ctx, at);
    if (!out) return;
    const t = ctx.currentTime;
    const tone = (type: OscillatorType, f0: number, f1: number, dur: number, gain: number) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(f1, 1), t + dur);
      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(out);
      o.start(t);
      o.stop(t + dur);
    };
    const noise = (dur: number, gain: number, cutoff: number) => {
      const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * dur), ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = cutoff;
      const g = ctx.createGain();
      g.gain.value = gain;
      src.connect(f).connect(g).connect(out);
      src.start(t);
    };
    switch (name) {
      case 'shoot': tone('square', 900, 300, 0.05, 0.15); break;
      case 'heavy': noise(0.25, 0.6, 1200); tone('sawtooth', 220, 60, 0.2, 0.2); break;
      case 'melee': noise(0.12, 0.5, 3000); break;
      case 'hit': tone('sine', 1400, 1400, 0.04, 0.25); break;
      case 'kill': tone('sine', 900, 1800, 0.15, 0.3); break;
      case 'explode': noise(0.5, 0.9, 600); tone('sine', 120, 40, 0.4, 0.5); break;
      case 'pickup': tone('triangle', 600, 1200, 0.12, 0.25); break;
      case 'hurt': tone('sawtooth', 300, 120, 0.15, 0.2); break;
      case 'empty': tone('square', 200, 200, 0.04, 0.1); break;
      case 'zap': tone('sawtooth', 2000, 800, 0.06, 0.08); break;
      // A shard skipping off a wall: a short bright tick that falls away
      case 'ricochet': tone('triangle', 2600, 1300, 0.07, 0.1); noise(0.03, 0.08, 6000); break;
    }
  }
}
