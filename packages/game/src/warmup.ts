// Shader warm-up (loading). WebGPU builds a render pipeline the first time a material/geometry combination is
// drawn, which costs a frame hitch the first time a weapon fires or an enemy appears. During loading we put one
// of everything the game can draw in front of the camera, made by the same code the game uses (so materials and
// geometry layouts match exactly), render it through the real post pipeline behind the loading screen, then
// remove it.
//
// Material colors are uniforms (see render/materials.ts), so one instance per material type covers every color.
// When adding a new kind of visual (new effect, enemy, material), add it here too.

import * as THREE from 'three/webgpu';
import {
  GLASS_TEXTURES,
  Crusher,
  PROP_SURFACE,
  buildSurfRamp,
  buildRampBoost,
  parseEntity,
  sharedBoostSurface,
  cylinderGeometry,
  edgeLines,
  outlineMesh,
  pickupVisual,
  buildPedestalSwitchVisual,
  buildServiceBayVisual,
  buildTerminalVisual,
  buildWeaponMountVisual,
  setGlow,
  setTint,
  sharedBeamShellSurface,
  sharedGlassSurface,
  sharedStreamDepth,
  sharedStreamSurface,
  buildStreamCubes,
  sharedHoloCubeSurface,
  sharedHoloCubeSurfaceInstanced,
  sharedPanelCubeSurface,
  sharedPanelCubeSurfaceInstanced,
  sharedDynamicEdgeMaterial,
  sharedOccluderDepthMaterial,
  sharedEdgeMaterial,
  sharedGlowSurface,
  sharedFractureCore,
  hazeSurface,
  setSun,
  sunMaterial,
  sharedHologramSurface,
  hologramDepthCopy,
  buildJumpPadVisual,
  buildTeleporterVisual,
  sharedNeonSurface,
  sharedWaterMaterial,
  sharedFogVolumeMaterial,
  setFogVolume,
  toonMaterial,
  terrainLines,
} from '@game/engine';
import type { BossSystem } from './bosses/bosses';
import type { Combat } from './combat/combat';
import { ALL_KINDS, type EnemySystem } from './enemies/enemies';
import type { PropSystem } from './props';
import { warmupTeleportSwirl } from './teleport-fx';
import { warmupHoverRing } from './surf-pose';

export interface WarmupSystems {
  scene: THREE.Scene;
  camera: THREE.Camera;
  combat: Combat;
  enemies: EnemySystem;
  bosses: BossSystem;
  props: PropSystem;
}

const PICKUP_KINDS = ['health', 'healthSmall', 'megaHealth', 'armorShard', 'armor', 'heavyArmor', 'weapon', 'ammo'];

/** Build the warm-up set in front of the camera. Returns a cleanup function that removes all of it. */
export function buildWarmup(s: WarmupSystems): () => void {
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(s.camera.quaternion);
  const at = s.camera.position.clone().addScaledVector(fwd, 12);
  const group = new THREE.Group();
  group.name = 'warmup';
  const own: THREE.BufferGeometry[] = [];
  const add = (o: THREE.Object3D) => {
    o.position.copy(at);
    group.add(o);
    return o;
  };
  const geo = <T extends THREE.BufferGeometry>(g: T) => (own.push(g), g);

  // Combat effects (each kind: different blend/depth/topology state)
  const vfx = s.combat.vfx;
  vfx.line(at.clone().addScaledVector(fwd, -1), at, 0xffffff, 1);
  vfx.burst(at, 1, 0xffffff, 1);
  vfx.shard(at, new THREE.Vector3(), 1, 0xffffff);
  vfx.blast(at, 1, 0xffffff); // Packet Burst blast layers (core flash, shock dome, pressure ring)
  const transient = [
    vfx.projectile(0.3, 0xffffff), vfx.packet(0.3, 0xffffff), vfx.cube(0.3, 0xffffff), vfx.bolt(0.3, 0xffffff, fwd),
    vfx.crystal(0.3, 0xffffff, fwd), vfx.leak(0.5, 0xffffff),
  ];
  for (const m of transient) m.position.copy(at);
  // Kill Process rail: a beam (crossed quads with stepped bands) and a burn mark with its cooling glow underneath
  const rail = s.combat.rail;
  rail.fire([[at.clone().addScaledVector(fwd, -1), at.clone().addScaledVector(fwd, 6)]], 0xffffff);
  rail.impact(0xffffff, { at: at.clone(), normal: new THREE.Vector3(0, 0, 1), quiet: true });
  // Memory Leak corrupted-ground decal (mark + glow instanced layers)
  s.combat.leak.add(at.clone(), new THREE.Vector3(0, 1, 0), 1.5, 5);
  // Purple ichor: flying droplets (instanced globs) and a floor splat (instanced textured plane)
  s.combat.blood.splash(at.clone().addScaledVector(fwd, 1));
  s.combat.blood.death(at.clone().addScaledVector(fwd, 2.5), 1.2, { rain: true });

  // Pickups and drops
  for (const kind of PICKUP_KINDS) add(pickupVisual(kind));

  // Service bay visuals: console screen atlas material, toon bay metal, glow strips (one of each sample)
  const warmTerminal = parseEntity({ id: 'w-terminal', type: 'terminal', service: 'armory', position: [0, 0, 0] });
  const warmBay = parseEntity({ id: 'w-bay', type: 'serviceBay', service: 'armory', position: [0, 0, 0] });
  const warmDisplay = parseEntity({ id: 'w-display', type: 'weaponDisplay', weapon: 'memoryLeak', position: [0, 0, 0] });
  const warmPedestal = parseEntity({ id: 'w-pedestal', type: 'switch', style: 'pedestal', position: [0, 0, 0] });
  if (warmTerminal.type === 'terminal') add(buildTerminalVisual(warmTerminal));
  if (warmBay.type === 'serviceBay') add(buildServiceBayVisual(warmBay));
  if (warmDisplay.type === 'weaponDisplay') add(buildWeaponMountVisual(warmDisplay));
  if (warmPedestal.type === 'switch') add(buildPedestalSwitchVisual(warmPedestal));

  // Enemies (instanced meshes are only drawn with at least one instance) and the boss
  // (rigged ground kinds draw through their own skinned pipeline). Models stream with zones and compile themselves
  // when they arrive (warmModel), so this never fetches one: it draws what's loaded, or the placeholder.
  for (const kind of ALL_KINDS) s.enemies.spawn(kind, at, 1, 0, null, { loadModel: false });
  s.enemies.render(0); // pose the instances and rigs so they are drawn
  s.enemies.warmTelegraph(at); // spider rail laser and charge orbs
  const removeBoss = s.bosses.warmup(at.clone().addScaledVector(fwd, 30));

  // Props (prop surface + edges) via the real spawner
  s.props.spawnBox(at, { x: 0, y: 0, z: 0 });

  // Level surfaces: world grid, skate (needs the `flow` attribute), edges, dashed pad arcs, water
  const box = geo(new THREE.BoxGeometry(1, 1, 1));
  add(new Crusher(1, 0));
  const flowBox = geo(new THREE.BoxGeometry(1, 1, 1));
  flowBox.setAttribute('flow', new THREE.BufferAttribute(new Float32Array(flowBox.getAttribute('position').count), 1));
  const world = add(new THREE.Mesh(box, sharedNeonSurface()));
  world.add(edgeLines(box, 0xffffff));
  add(new THREE.Mesh(box, sharedNeonSurface({ local: true, grid: [8, 32] }))); // arena grinder drums
  add(new THREE.Line(geo(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(1, 0, 0)])), new THREE.LineBasicMaterial({ color: 0xffffff }))); // plain lines (pad chevrons, boss)
  add(new THREE.Mesh(flowBox, sharedNeonSurface({ skate: true })));
  add(new THREE.Mesh(box, sharedNeonSurface(PROP_SURFACE)));
  const dashed = new THREE.Line(geo(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 1, 0)])), new THREE.LineDashedMaterial({ color: 0xffffff }));
  dashed.computeLineDistances();
  add(dashed);
  add(new THREE.Mesh(geo(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2)), sharedWaterMaterial()));
  // Vertex layouts of the level's custom geometry (a pipeline depends on the attributes too): surf ramps
  // (position, normal, flow, uv), terrain (non-indexed position, normal), water (non-indexed position)
  const curve = buildSurfRamp({
    points: [{ p: [0, 0, 0], in: [0, 0, 0], out: [0, 0, 0], roll: 0 }, { p: [0, 0, -2], in: [0, 0, 0], out: [0, 0, 0], roll: 0 }],
    profile: 'flat', side: 'left', halfWidth: 1, angle: 45, thickness: 0.2, resolution: 1,
  });
  geo(curve.render);
  add(new THREE.Mesh(curve.render, sharedNeonSurface()));
  add(new THREE.Mesh(curve.render, sharedNeonSurface({ skate: true })));
  for (const skate of [false, true]) add(setTint(new THREE.Mesh(curve.render, sharedNeonSurface({ skate, edgeGlow: true })), 0xffffff));
  // Surf ramps: glass (transparent, samples a copy of the frame drawn so far) and their glowing rails
  geo(curve.rails);
  for (const texture of GLASS_TEXTURES) {
    for (const skate of [false, true]) add(setTint(new THREE.Mesh(curve.render, sharedGlassSurface({ skate, texture })), 0xffffff));
  }
  add(setGlow(new THREE.Mesh(curve.rails, sharedGlowSurface()), 0xffffff, 2));
  for (const skate of [false, true]) add(setTint(new THREE.Mesh(curve.render, sharedStreamSurface({ skate })), 0xffffff));
  add(new THREE.Mesh(curve.render, sharedStreamDepth())); // written after the stream bodies
  // Data cubes inside streams (instanced, additive, own per-instance cubeGlow attribute)
  const streamCubes = buildStreamCubes(curve.samples, [[-1, -1], [1, -1], [1, 1], [-1, 1]], 300, 'warmup', 0xffffff);
  if (streamCubes) {
    add(streamCubes);
    streamCubes.traverse((o) => {
      if (o instanceof THREE.InstancedMesh) geo(o.geometry);
    });
  }
  add(new THREE.Mesh(box, sharedFractureCore())); // cut faces of fractured pieces (enemy deaths, the GC bowl)
  // Ramp boost strips (additive, own vertex layout: position + boostEdge)
  const fogDef = parseEntity({ id: 'wf', type: 'fogVolume', position: [0, 0, 0] });
  if (fogDef.type !== 'fogVolume') throw new Error('fogVolume');
  const boostRamp = parseEntity({ id: 'w', type: 'surfRamp', position: [0, 0, 0], points: [{ p: [0, 0, 0] }, { p: [0, 0, -4] }] });
  const boostDef = parseEntity({ id: 'wb', type: 'rampBoost', ramp: 'w', from: 0, to: 4 });
  if (boostRamp.type === 'surfRamp' && boostDef.type === 'rampBoost') {
    const b = buildRampBoost(boostRamp, boostDef, new THREE.Matrix4());
    b.outline.dispose();
    add(setGlow(new THREE.Mesh(geo(b.strip), sharedBoostSurface()), 0xffffff, 2));
  }
  const triGeo = geo(new THREE.BufferGeometry());
  triGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 1, 1, 0, 0], 3));
  triGeo.computeVertexNormals();
  // Terrain: non-indexed position + normal on the plain surface (its lines use the shared edge material)
  add(new THREE.Mesh(triGeo, sharedNeonSurface({ plain: true, matte: true })));
  add(terrainLines(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(1, 0, 0)]), 1.5, 0xffffff));
  // Cylinders (position, normal, indexed), including the UV layout for refractive glass.
  const cyl = geo(cylinderGeometry(1, 0.5, 1, 270, 16).render);
  add(new THREE.Mesh(cyl, sharedNeonSurface()));
  const glassCyl = geo(cylinderGeometry(1, 0, 0.25, 360, 16, true).render);
  add(setTint(new THREE.Mesh(glassCyl, sharedGlassSurface({ texture: 'clear' })), 0xffffff));
  // Zones with grid: false (plain surfaces, plain skate)
  add(new THREE.Mesh(box, sharedNeonSurface({ plain: true })));
  add(new THREE.Mesh(flowBox, sharedNeonSurface({ skate: true, plain: true })));
  add(setGlow(new THREE.Mesh(cyl, sharedGlowSurface()), 0xffffff, 2));
  add(setGlow(new THREE.Mesh(cyl, sharedBeamShellSurface()), 0xffffff, 2));
  add(setTint(new THREE.Mesh(box, sharedPanelCubeSurface()), 0x8c00ff));
  add(setTint(new THREE.Mesh(box, sharedPanelCubeSurface(true)), 0x8c00ff));
  add(setTint(new THREE.LineSegments(new THREE.EdgesGeometry(box), sharedEdgeMaterial(true)), 0x8c00ff));
  const holoCube = add(setGlow(new THREE.Mesh(box, sharedHoloCubeSurface()), 0x8c00ff, 1.4)) as THREE.Mesh;
  holoCube.renderOrder = 1;
  holoCube.add(hologramDepthCopy());
  // Falling-cube rain: instanced cube variants reading aCubeFade, and the packed edge-line buffer (aColor/aFade)
  const instCube = geo(new THREE.BoxGeometry(1, 1, 1));
  instCube.setAttribute('aCubeFade', new THREE.InstancedBufferAttribute(new Float32Array([1]), 1));
  const instPanel = new THREE.InstancedMesh(instCube, sharedPanelCubeSurfaceInstanced(), 1);
  instPanel.setMatrixAt(0, new THREE.Matrix4());
  instPanel.instanceMatrix.needsUpdate = true;
  add(setTint(instPanel, 0x8c00ff));
  const instHolo = new THREE.InstancedMesh(instCube, sharedHoloCubeSurfaceInstanced(), 1);
  instHolo.setMatrixAt(0, new THREE.Matrix4());
  instHolo.instanceMatrix.needsUpdate = true;
  add(setGlow(instHolo, 0x8c00ff, 1.4));
  instHolo.renderOrder = 1;
  instHolo.add(hologramDepthCopy());
  const rainEdgeGeo = geo(new THREE.BufferGeometry());
  rainEdgeGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, 0, 0, 0.5, 0, 0]), 3));
  rainEdgeGeo.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array([1, 1, 1, 1, 1, 1]), 3));
  rainEdgeGeo.setAttribute('aFade', new THREE.BufferAttribute(new Float32Array([1, 1]), 1));
  add(new THREE.LineSegments(rainEdgeGeo, sharedDynamicEdgeMaterial()));
  add(new THREE.Mesh(box, sharedOccluderDepthMaterial())); // depth-only occluder proxy for occlude-only fog
  add(setGlow(new THREE.Mesh(box, sharedGlowSurface()), 0xffffff, 2));
  add(new THREE.Mesh(box, hazeSurface())); // terrain lake: the closed ravine below it
  add(setSun(new THREE.Mesh(box, sunMaterial()), { top: 0xffffff, bottom: 0xffffff, glow: 1, stripes: 4 })); // zone `sun` discs
  add(setGlow(new THREE.Mesh(box, sharedHologramSurface()), 0xffffff, 1)).add(hologramDepthCopy());
  const waterGeo = geo(new THREE.BufferGeometry()); // zone water has positions only (waterGeometry)
  waterGeo.setAttribute('position', triGeo.getAttribute('position').clone());
  add(new THREE.Mesh(waterGeo, sharedWaterMaterial()));
  add(setFogVolume(new THREE.Mesh(box, sharedFogVolumeMaterial()), fogDef)); // fog volumes
  const fogDefOcclude = parseEntity({ id: 'wfo', type: 'fogVolume', position: [0, 0, 0], occludeOnly: true });
  if (fogDefOcclude.type !== 'fogVolume') throw new Error('fogVolume');
  add(setFogVolume(new THREE.Mesh(box, sharedFogVolumeMaterial(true)), fogDefOcclude)); // occlude-only fog variant
  // Jump pads: vertical and ramp bodies, plus the holographic arrow stack (shared arrow material)
  const padVertical = add(buildJumpPadVisual({ mode: 'vertical', radius: 1.5, color: 0xffffff, launch: new THREE.Vector3(0, 25, 0), rotation: new THREE.Quaternion(), editorView: false }));
  padVertical.position.x -= 2;
  const padRamp = add(buildJumpPadVisual({ mode: 'angled', radius: 1.5, color: 0xffffff, launch: new THREE.Vector3(0, 20, -20), rotation: new THREE.Quaternion(), editorView: false }));
  padRamp.position.x += 2;
  // Teleporter field: white ring + holographic voxel tower and drifting pixels
  const teleporter = add(buildTeleporterVisual({ size: 3, color: 0xffffff, oneWay: false, editorView: false }));
  teleporter.position.x += 4;
  add(warmupHoverRing()); // under her feet
  // Teleporter exit swirl burst (instanced cubes, attributes + shared time uniform)
  const swirl = add(warmupTeleportSwirl());
  swirl.position.x -= 4;

  // Translucent double-sided volumes (accel zones) with plain edge lines
  const vol = add(new THREE.Mesh(box, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })));
  vol.add(new THREE.LineSegments(geo(new THREE.EdgesGeometry(box)), new THREE.LineBasicMaterial({ toneMapped: false })));

  // Characters: toon + inverted-hull outline; hp bar planes
  const capsule = geo(new THREE.CapsuleGeometry(0.4, 1, 6, 12));
  const toon = add(new THREE.Mesh(capsule, toonMaterial({ color: 0xffffff })));
  toon.add(outlineMesh(capsule));
  add(new THREE.Mesh(geo(new THREE.PlaneGeometry(1, 0.08)), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false })));

  group.traverse((o) => (o.frustumCulled = false));
  s.scene.add(group);

  return () => {
    // Remove, never dispose: disposing the last user of a pipeline releases it (that would undo the warm-up).
    // Keeping the objects referenced keeps their render objects, and so the pipelines, alive.
    group.removeFromParent();
    retained.push(group, ...own);
    vfx.update(1e3); // the line and burst end and go back to their pools
    for (const m of transient) vfx.remove(m); // back to their pools
    rail.clear(); // the warm-up beam ends and the mark is dropped
    s.combat.leak.clear();
    s.combat.blood.clear();
    s.enemies.reset();
    removeBoss();
    s.props.reset();
  };
}

/** Warm-up objects kept alive for the session (a few KB). */
const retained: unknown[] = [];
