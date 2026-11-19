// Tiny synthesized placeholder sounds (WebAudio). Real SFX come later (ElevenLabs / sound design).

export type SfxName = 'shoot' | 'heavy' | 'melee' | 'hit' | 'kill' | 'explode' | 'pickup' | 'hurt' | 'empty' | 'zap';

export class Sfx {
  private ctx?: AudioContext;
  private master?: GainNode;
  volume = 0.25;

  /** Browsers only allow audio after a user gesture; call from an input handler. */
  unlock() {
    if (!this.ctx) {
      try {
        this.ctx = new AudioContext();
        this.master = this.ctx.createGain();
        this.master.gain.value = this.volume;
        this.master.connect(this.ctx.destination);
      } catch {
        return;
      }
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  play(name: SfxName) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || !this.master) return;
    const t = ctx.currentTime;
    const tone = (type: OscillatorType, f0: number, f1: number, dur: number, gain: number) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(f1, 1), t + dur);
      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(this.master!);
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
      src.connect(f).connect(g).connect(this.master!);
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
    }
  }
}
