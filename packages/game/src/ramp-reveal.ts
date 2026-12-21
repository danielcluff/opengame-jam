// Flag-triggered cloak reveal for surf ramps (`surfRamp.revealFlag`): the ramp is stripped by Flags.shown until its
// flag is set; when the flag flips on in play, a reveal front sweeps along the curve over `revealTime` seconds,
// hiding the part ahead of it and lighting a shimmering Fresnel band at the front (render/reveal.ts). The stream
// cubes and ramp boosts built on the ramp reveal with it. A ramp whose flag is already set when its zone loads is
// shown fully (no rewind animation). The editor ignores the flag and shows the whole ramp while editing.

import * as THREE from 'three/webgpu';
import { RampPath, type EntityInstance, type World } from '@game/engine';
import type { Flags } from './flags';

export const rampRevealTuning = {
  /** Fallback seconds if a ramp has no `revealTime` (zones fill the schema default, so normally unused). */
  defaultSeconds: 6,
};

interface State {
  /** Progress 0..1 along the ramp. */
  t: number;
  seconds: number;
  length: number;
}

export class RampReveal {
  private states = new Map<string, State>();
  /** Flags set live since the last tick (set by flags.onSet before world.setShown rebuilds the ramp). */
  private pending = new Set<string>();

  constructor(
    private world: World,
    private flags: Flags,
  ) {}

  /** A custom flag just turned on: existing reveal ramps under that flag start their blaze from the beginning. */
  flagSet(flag: string) {
    this.pending.add(flag);
  }

  /** New game / reset: forget everything (ramps under already-set saved flags still start fully revealed). */
  reset() {
    this.states.clear();
    this.pending.clear();
  }

  /** Per fixed tick (drives live reveals). */
  tick(dt: number) {
    const pending = this.pending;
    this.pending = new Set();
    const states = this.states;
    const seen = new Set<string>();
    for (const inst of this.world.entitiesOf('surfRamp')) {
      const def = inst.def;
      if (def.type !== 'surfRamp' || !def.revealFlag) continue;
      // Flag off but visible means the editor is previewing/editing the zone: leave the ramp fully visible.
      if (!this.flags.has(def.revealFlag)) continue;
      const key = inst.key;
      seen.add(key);
      const triggered = pending.has(def.revealFlag);
      let st = states.get(key);
      if (!st || triggered) {
        // Compute the curve length once per reveal (only needed here, never per frame).
        const length = new RampPath(def).length;
        const seconds = Math.max(0.01, def.revealTime ?? rampRevealTuning.defaultSeconds);
        // A fresh ramp whose flag was already set when the zone loaded starts fully shown; a live flag set replays.
        st = { t: triggered ? 0 : 1, seconds, length };
        states.set(key, st);
      }
      if (st.t < 1) st.t = Math.min(1, st.t + dt / st.seconds);
      this.apply(inst, st.t, st.length);
    }
    for (const key of [...states.keys()]) if (!seen.has(key)) states.delete(key);
  }

  private apply(inst: EntityInstance, t: number, length: number) {
    const def = inst.def;
    if (def.type !== 'surfRamp') return;
    const mark = (o: THREE.Object3D) => {
      o.userData.revealOn = true;
      o.userData.revealLength = length;
      o.userData.reveal = t;
    };
    mark(inst.object);
    // Stream cubes: a group with one instanced mesh per style (the uniforms read the drawn mesh)
    inst.object.getObjectByName('stream-cubes')?.traverse(mark);
    // Boosts on this ramp reveal as the front reaches their span of the curve.
    for (const b of this.world.entitiesOf('rampBoost')) {
      if (b.def.type !== 'rampBoost' || b.def.ramp !== def.id) continue;
      const from = Math.min(b.def.from, b.def.to);
      const to = Math.max(b.def.from, b.def.to);
      const s0 = Math.min(length, Math.max(0, from));
      const s1 = Math.min(length, Math.max(0, to));
      const dir = b.def.to >= b.def.from ? 1 : -1;
      b.object.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        mark(o);
        o.userData.revealArcStart = dir > 0 ? s0 : s1;
        o.userData.revealArcDir = dir;
      });
    }
  }

  /** Dev readout. */
  state() {
    return [...this.states].map(([key, s]) => ({ key, progress: Math.round(s.t * 1000) / 1000, seconds: s.seconds, length: Math.round(s.length * 10) / 10 }));
  }
}
