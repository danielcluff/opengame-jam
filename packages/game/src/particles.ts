// Particle effects (elate-particles, git submodule at vendor/elate-particles). One ParticleWorld for the game:
// effects are JSON documents in content/effects/<slug>.fx.json (the file name is the slug spawn() takes),
// bundled at build time and registered at startup. Fire and forget:
//
//   particles.spawn('explosion', { position, scale: 1.5 });
//
// or keep the handle (`autoRelease: false`), move it with setTransform() each frame and release() it when done.
// Every instance of an emitter shares one instanced draw call; `sim: "gpu"` emitters run as TSL compute.
// Colors are linear HDR: intensity > 1 drives bloom in PostFx.
//
// Shader warm-up: registering builds the materials, but WebGPU compiles render and compute pipelines on first
// use, so warmupParticles() plays every effect once during the loading screen (see warmup.ts).

import * as THREE from 'three/webgpu';
import { uniform, viewportDepthTexture } from 'three/tsl';
import { normalizeEffect, type EffectDoc } from 'elate-particles';
import { ParticleWorld, type ParticleEffect } from 'elate-particles/three';
import { RAIL_BASE_COLOR, RAIL_FIZZLE, RAIL_FX_COLORS, RAIL_IMPACT, railFizzleTexture, railFxIds, retintColor } from './combat/rail';
import { bufferOverflowArcsTexture } from './combat/lightning';
import { crawlerIchorTexture } from './combat/blood';

const files = import.meta.glob<unknown>('../../../content/effects/*.fx.json', { eager: true, import: 'default' });

const baseDocs: EffectDoc[] = Object.entries(files).map(([file, json]) =>
  normalizeEffect(json, { id: file.slice(file.lastIndexOf('/') + 1).replace(/\.fx\.json$/, '') }),
);

/** Walk a normalized effect doc, replacing every `#rrggbb` color stop with its re-tinted counterpart. */
function recolorValue(value: unknown, color: number): unknown {
  if (typeof value === 'string') return /^#[0-9a-f]{6}$/i.test(value) ? retintColor(value, color) : value;
  if (Array.isArray(value)) return value.map((v) => recolorValue(v, color));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = recolorValue(v, color);
    return out;
  }
  return value;
}

/** A copy of a rail particle effect, re-tinted to `color` (the fizzle's stepped texture gets a matching copy too). */
function recolorRailDoc(base: EffectDoc, color: number, id: string, texture: string): EffectDoc {
  const doc = recolorValue(base, color) as EffectDoc;
  doc.id = id;
  doc.name = `${base.name} (${color.toString(16).padStart(6, '0')})`;
  for (const e of doc.emitters)
    for (const r of e.renderers)
      if (r.type === 'sprite' && r.texture === RAIL_FIZZLE) r.texture = texture;
  return doc;
}

/**
 * Every effect in content/effects, keyed by slug (file name without .fx.json), plus the color variants of the
 * Kill Process fizzle/impact particles for every other rail color (the spider's crimson rail, combat/rail.ts).
 */
export const EFFECT_DOCS: EffectDoc[] = [...baseDocs];
for (const color of RAIL_FX_COLORS) {
  if (color === RAIL_BASE_COLOR) continue;
  const ids = railFxIds(color);
  for (const [baseId, variantId] of [[RAIL_FIZZLE, ids.fizzle], [RAIL_IMPACT, ids.impact]] as const) {
    const base = baseDocs.find((d) => d.id === baseId);
    if (base) EFFECT_DOCS.push(recolorRailDoc(base, color, variantId, ids.fizzle));
  }
}

/**
 * Textures an effect can name instead of a URL. The rail's fizzle quads are drawn from a stepped square made in
 * code (combat/rail.ts), so its effect file says `"texture": "kill-process-fizzle"`; each rail color variant has
 * its own key (`"kill-process-fizzle-<rrggbb>"`). Buffer Overflow's arcs use a jagged bolt atlas made in code
 * (combat/lightning.ts, `"buffer-overflow-arcs"`).
 */
const proceduralTextures: Record<string, () => THREE.Texture> = {
  [RAIL_FIZZLE]: () => railFizzleTexture(RAIL_BASE_COLOR),
  'buffer-overflow-arcs': bufferOverflowArcsTexture,
  'crawler-ichor': crawlerIchorTexture,
};
for (const color of RAIL_FX_COLORS) {
  if (color === RAIL_BASE_COLOR) continue;
  proceduralTextures[railFxIds(color).fizzle] = () => railFizzleTexture(color);
}
const madeTextures = new Map<string, THREE.Texture>();
const loader = new THREE.TextureLoader();

export const particleTuning = {
  /** Soft limit on simulated particles (non-essential effects spawn less to fit). */
  maxParticles: 30_000,
};

/** Hard-landing flash shared by the foot-stream ribbons (surf-pose.ts sets it from the landing pulse). */
export const surfFootBoost = uniform(1);

/**
 * Hide sort groups with nothing alive (after `update`). The library leaves their meshes visible with 0 instances:
 * nothing is drawn, but the draw still copies the whole depth buffer for soft particles, in every view.
 */
export function hideIdleParticleGroups(world: ParticleWorld) {
  for (const o of world.object.children) {
    if (!o.name.startsWith('particles:group:')) continue;
    const geometry = (o as THREE.Mesh).geometry as THREE.InstancedBufferGeometry | undefined;
    if (geometry?.isInstancedBufferGeometry) o.visible = geometry.instanceCount > 0;
  }
}

export function createParticles(renderer: THREE.WebGPURenderer): ParticleWorld {
  // Soft particles read scene depth from three's shared viewport depth texture, which defaults to 24-bit depth. Our
  // reversed depth buffer is depth32float, and the per-frame copy into it fails unless the formats match.
  if (renderer.reversedDepthBuffer) (viewportDepthTexture().value as THREE.DepthTexture).type = THREE.FloatType;
  // No per-particle light pool: every scene light costs every lit material, and changing the count recompiles them.
  const world = new ParticleWorld({
    renderer,
    budget: { maxParticles: particleTuning.maxParticles },
    // Particles are close-range; the scene's fog is not for them. Its distance comes from the mesh origin instead of
    // the billboarded particle, so in a black-sky zone (the hub) sprites turned black whenever the camera looked
    // toward the world origin (and additive ones vanished). Every material the world creates gets fog off.
    materialHook: (ctx) => {
      ctx.material.fog = false;
      // The player's surf foot streams brighten together on a hard landing (same boost as the foot aura).
      if (ctx.renderer === 'ribbon' && ctx.emitter.doc.id.startsWith('surf-foot-')) {
        const opacity = ctx.material.opacityNode as THREE.Node<'float'> | null;
        if (opacity) ctx.material.opacityNode = opacity.mul(surfFootBoost);
      }
      // Mechanical death arcs are an electric flash across the corpse hull: draw them over it instead of
      // clipping the billboard where it passes through the body.
      if (ctx.renderer === 'sprite' && ctx.emitter.doc.id === 'mech-death-arcs') ctx.material.depthTest = false;
    },
    loadTexture: (ref) => {
      const made = proceduralTextures[ref];
      if (!made) {
        const tex = loader.load(ref);
        tex.colorSpace = THREE.SRGBColorSpace;
        return tex;
      }
      let tex = madeTextures.get(ref);
      if (!tex) madeTextures.set(ref, (tex = made()));
      return tex;
    },
  });
  world.object.name = 'particles';
  for (const doc of EFFECT_DOCS) world.register(doc);
  // The sort-group materials don't pass through materialHook: catch them (and anything else already built) here
  world.object.traverse((o) => {
    const m = (o as THREE.Mesh).material as (THREE.Material & { fog?: boolean }) | undefined;
    if (m && 'fog' in m) m.fog = false;
  });
  return world;
}

/**
 * Play every registered effect once at `at` (stepped a few frames so every emitter has live particles and its
 * draws and compute kernels run). Returns a cleanup that stops and releases them.
 */
export function warmupParticles(world: ParticleWorld, at: THREE.Vector3, camera: THREE.Camera): () => void {
  const live: ParticleEffect[] = EFFECT_DOCS.map((doc) => world.spawn(doc.id, { position: at, autoRelease: false, seed: 1 }));
  // Move them while they run: trails spawn by distance travelled (spawn.distance), and an emitter that never
  // spawns is never drawn, so its pipelines would compile on the first real shot.
  const p = new THREE.Vector3();
  for (let i = 0; i < 6; i++) {
    p.set(at.x + i, at.y, at.z);
    for (const fx of live) fx.setTransform(p);
    world.update(1 / 30, camera);
  }
  return () => {
    for (const fx of live) fx.release();
    world.update(1e-3, camera); // drop the released instances from the batches
  };
}
