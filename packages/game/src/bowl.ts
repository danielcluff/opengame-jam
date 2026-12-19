import * as THREE from 'three/webgpu';
import { bowlShellGeometry, colorNumber, type Entity, type ZoneSet } from '@game/engine';
import type { AssetProvider } from './assets';
import type { Combat } from './combat/combat';
import { prefractureReady, readySet, type FractureSet, type FractureSystem } from './fracture/fracture';

type Bowl = Extract<Entity, { type: 'bowlShell' }>;

/**
 * The glass bowl's shatter (fracture/fracture.ts): the Disintegrator's blast throws the shards out from the beam's
 * impact point (the liquid surface) in every direction; they land and lie around the arena, then fizzle out.
 */
export const bowlShatterTuning = {
  /** 240 shards: half the size of the original 120. */
  pieces: 240,
  /** Outward speed (m/s) away from the impact point, extra upward speed, random spin (rad/s). */
  speed: 12,
  up: 7,
  spin: 1.6,
  /** Pull into the abyss (m/s², 0 = off): toward a point `outward` m further out than the piece, `depth` below the bowl. */
  pull: 0,
  outward: 60,
  depth: -220,
  /** Pieces below this height (relative to the bowl) are dropped; ones still around after `life` s fizzle out. */
  killBelow: -90,
  life: 60,
};

const keyOf = (zone: string, def: Bowl) =>
  `bowl:${zone}/${def.id}:${bowlShatterTuning.pieces}:${def.thickness}:${def.profile.flat().join(',')}`;

/** Voronoi jobs still running (so a break before the prefracture finishes still gets the giant shards). */
const pending = new Map<string, Promise<FractureSet>>();

/** Voronoi seeds spread evenly over the shell (by area): even shards, none spanning half the bowl. */
function shellSeeds(def: Bowl, count: number) {
  const { profile, thickness } = def;
  const lengths = profile.slice(1).map(([r, y], i) => {
    const [r0, y0] = profile[i];
    return Math.hypot(r - r0, y - y0) * (r + r0) / 2; // ring area / π
  });
  const total = lengths.reduce((a, b) => a + b, 0);
  let seed = 20261218;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const seeds: THREE.Vector3[] = [];
  for (let k = 0; k < count; k++) {
    let t = ((k + 0.25 + rnd() * 0.5) / count) * total;
    let row = 0;
    while (row < lengths.length - 1 && t > lengths[row]) t -= lengths[row++];
    const f = Math.min(1, t / lengths[row]);
    const [r0, y0] = profile[row];
    const [r1, y1] = profile[row + 1];
    const r = r0 + (r1 - r0) * f - thickness / 2;
    const a = k * 2.39996 + rnd() * 0.3; // golden angle: no two neighbours in the same direction
    seeds.push(new THREE.Vector3(r * Math.cos(a), y0 + (y1 - y0) * f, r * Math.sin(a)));
  }
  return seeds;
}

/** Fracture every shatterable bowl when its zone loads (ZoneAssets provider), so the break is instant. */
export const bowlFractureProvider: AssetProvider = {
  urls: () => [],
  prepare: (def, zone) => {
    if (def.type !== 'bowlShell' || !def.shatterOn) return;
    const { geometry } = bowlShellGeometry(def);
    const key = keyOf(zone, def);
    const p = prefractureReady(key, geometry, {
      count: bowlShatterTuning.pieces, seedPoints: shellSeeds(def, bowlShatterTuning.pieces), approximate: true,
    });
    pending.set(key, p);
    p.finally(() => {
      if (pending.get(key) === p) pending.delete(key);
    }).catch(() => {});
    geometry.dispose();
    return p.then(() => {}, () => {});
  },
};

/** The flat-shard fallback used only when no fracture set exists at all (no fracture system / failed job). */
function fallbackShards(inst: { object: THREE.Object3D }, def: Bowl, combat: Combat, tint: number) {
  for (let i = 0; i < 40; i++) {
    const angle = i * 2.39996;
    const [radius, y] = def.profile[Math.floor(i / 40 * (def.profile.length - 1)) + 1];
    const outward = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
    const at = inst.object.localToWorld(outward.clone().multiplyScalar(radius).setY(y));
    combat.vfx.shard(at, outward.multiplyScalar(7 + i % 5).setY(4 + i % 7), 0.9 + i % 4 * 0.55, tint);
  }
}

/** Play the breakup while the intact shell is still present, before the flag rebuilds the arena. */
export function shatterBowls(world: ZoneSet, combat: Combat, flag: string, fracture?: FractureSystem) {
  for (const inst of world.entities()) {
    const def = inst.def;
    if (def.type !== 'bowlShell' || def.shatterOn?.flag !== flag) continue;
    const liquid = inst.object.getObjectByName('bowl-liquid');
    if (liquid && def.shatterOn.drainTo) {
      combat.vfx.drain(liquid, inst.object.localToWorld(new THREE.Vector3(...def.shatterOn.drainTo)));
      combat.sfx.playBowlDrain();
    }
    const tint = colorNumber(def.color);
    const key = keyOf(inst.key.slice(0, inst.key.indexOf('/')), def);
    const glass = inst.object.children.find((o) => (o as THREE.Mesh).isMesh) as THREE.Mesh | undefined;
    if (fracture && glass) {
      inst.object.updateWorldMatrix(true, false);
      const base = inst.object.getWorldPosition(new THREE.Vector3());
      const matrix = inst.object.matrixWorld.clone();
      const material = glass.material as THREE.Material;
      const t = bowlShatterTuning;
      const spawn = (set: FractureSet) => fracture.shatter(set, matrix, material, tint, {
        origin: base.clone().setY(base.y + (def.liquidLevel ?? def.profile[0][1])), // the beam's impact point
        speed: t.speed, up: t.up, spin: t.spin, life: t.life, killY: base.y + t.killBelow,
        pull: t.pull > 0 ? { center: base, outward: t.outward, depth: base.y + t.depth, accel: t.pull } : undefined,
        tint, selfCollide: false, spark: false, density: 0.3,
      });
      const set = readySet(key);
      if (set) spawn(set);
      else {
        const job = pending.get(key);
        if (job) job.then(spawn, () => fallbackShards(inst, def, combat, tint));
        else fallbackShards(inst, def, combat, tint);
      }
      inst.object.visible = false; // the flag rebuilds the arena without it right after
    } else {
      // No fracture system: the old flat shards
      fallbackShards(inst, def, combat, tint);
    }
    combat.sfx.playBowlShatter();
    combat.hud.message('Bowl shattered. Take a blue pad into the basin.');
  }
}
