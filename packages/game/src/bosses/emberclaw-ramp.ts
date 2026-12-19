// Emberclaw arena-slam launch: every time the crab's smash hits the arena center, the player is thrown high on a
// guided arc to the nearest of the three lower-level surf ramps circling the arena, facing the center.
//
// The arena has six surf ramps in three pairs (a lower and an upper ramp each). The lower trio is selected by
// elevation so the destination is always one of the lower ramps even if the zone is edited; "nearest" is measured
// horizontally from the player to each lower ramp's ride surface. The landing spot is in the middle of the slab a
// third of the way along the curve, and the aim yaw looks from there back at the arena center.

import * as THREE from 'three/webgpu';
import {
  eulerQuat,
  jumpPadVelocity,
  RampPath,
  rideSurface,
  type Entity,
  type ZoneSet,
} from '@game/engine';

type SurfRampDef = Extract<Entity, { type: 'surfRamp' }>;

export const emberRampLaunchTuning = {
  /** Fraction along the chosen lower ramp's curve where the arc lands (0 = first anchor, 1 = last). */
  along: 0.35,
  /** Across the ride face, from the lower edge (0) to the high edge (1). */
  across: 0.5,
  /** Arc apex above the higher of the launch and landing heights (m). */
  apex: 20,
  /** Number of lowest-elevation ramps to choose the nearest from (the arena's three lower-level ramps). */
  lowerCount: 3,
  /** Metres above the computed surface to aim the landing so the capsule makes clean contact. */
  lift: 0.08,
};

export interface EmberRampLaunchPlan {
  rampKey: string;
  rampId: string;
  from: THREE.Vector3;
  target: THREE.Vector3;
  velocity: THREE.Vector3;
  /** Camera/body yaw looking from the landing spot toward the arena center (radians). */
  aimYaw: number;
  center: THREE.Vector3;
}

interface RampInfo {
  key: string;
  id: string;
  path: RampPath;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  /** Ride-face cross-section midpoint in (right, up) coordinates. */
  face: [number, number];
  /** Mean world height of the ramp (lowest three are the lower-level trio). */
  meanY: number;
  /** Horizontal distance from the player to this ramp's ride surface. */
  distance: number;
}

function worldPoint(info: RampInfo, local: THREE.Vector3) {
  return local.clone().applyQuaternion(info.quaternion).add(info.position);
}

/** World position on the ride face at curve distance `s` and across-face fraction `across`. */
function surfacePoint(info: RampInfo, s: number, across: number) {
  const frame = info.path.frameAt(s);
  const [fx, fy] = info.face;
  const k = frame.scale ?? 1;
  const local = frame.pos
    .clone()
    .addScaledVector(frame.right, fx * k)
    .addScaledVector(frame.up, fy * k);
  return worldPoint(info, local);
}

function rampInfo(key: string, def: SurfRampDef, player: THREE.Vector3): RampInfo {
  const path = new RampPath({
    points: def.points,
    resolution: def.resolution ?? 1,
    closed: def.closed ?? false,
    twist: def.twist,
    twistOffset: def.twistOffset,
    orbit: def.orbit,
    profile: def.profile,
    halfWidth: def.halfWidth,
    halfWidthEnd: def.halfWidthEnd,
  });
  const position = new THREE.Vector3(...(def.position ?? [0, 0, 0]));
  const quaternion = eulerQuat((def.rotation ?? [0, 0, 0]) as [number, number, number]);

  // Ride face in (right, up) coordinates: midpoint between its highest and lowest profile points, which sits
  // safely inside the slab for one-sided ramps regardless of which side it slopes to.
  const pts = rideSurface({
    profile: def.profile ?? 'surf',
    side: def.side ?? 'left',
    halfWidth: def.halfWidth ?? 5,
    angle: def.angle ?? 60,
    thickness: def.thickness ?? 1,
    tips: def.tips ?? 5,
    pinch: def.pinch ?? 0.2,
  });
  let low = pts[0];
  let high = pts[0];
  for (const p of pts) {
    if (p[1] < low[1]) low = p;
    if (p[1] > high[1]) high = p;
  }
  const face: [number, number] = [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2];

  // Mean ride-surface height and horizontal distance to the player (sample along the whole curve).
  let ySum = 0;
  let theMin = Infinity;
  for (const frame of path.samples) {
    const k = frame.scale ?? 1;
    const local = frame.pos
      .clone()
      .addScaledVector(frame.right, face[0] * k)
      .addScaledVector(frame.up, face[1] * k);
    const w = local.applyQuaternion(quaternion).add(position);
    ySum += w.y;
    theMin = Math.min(theMin, Math.hypot(w.x - player.x, w.z - player.z));
  }
  const meanY = path.samples.length ? ySum / path.samples.length : position.y;
  return { key, id: def.id, path, position, quaternion, face, meanY, distance: theMin };
}

/**
 * Choose the nearest lower-level arena ramp and plan a guided arc onto it, aimed at the arena center.
 * Returns null if no lower ramps are loaded (the caller falls back to the normal shockwave).
 */
export function planEmberRampLaunch(
  world: ZoneSet,
  zoneId: string,
  playerPos: { x: number; y: number; z: number },
  center: { x: number; z: number },
  gravity: number,
): EmberRampLaunchPlan | null {
  const player = new THREE.Vector3(playerPos.x, playerPos.y, playerPos.z);
  const prefix = `${zoneId}/`;
  const ramps: RampInfo[] = [];
  for (const { key, def } of world.entities()) {
    if (!key.startsWith(prefix) || def.type !== 'surfRamp') continue;
    ramps.push(rampInfo(key, def, player));
  }
  if (!ramps.length) return null;

  // Lower-level trio: the lowest ramps by mean ride-surface height.
  const lower = [...ramps].sort((a, b) => a.meanY - b.meanY).slice(0, Math.max(1, emberRampLaunchTuning.lowerCount));
  let chosen = lower[0];
  for (const r of lower) {
    if (r.distance < chosen.distance - 1e-6) chosen = r;
  }

  const T = emberRampLaunchTuning;
  const s = THREE.MathUtils.clamp(T.along, 0, 1) * chosen.path.length;
  const target = surfacePoint(chosen, s, THREE.MathUtils.clamp(T.across, 0, 1));
  target.y += T.lift;
  const from = player.clone();
  const velocity = jumpPadVelocity(from, target, T.apex, gravity);

  // Camera/body yaw that looks from the landing spot back at the arena center (forward = -sin yaw, -cos yaw).
  const dx = center.x - target.x;
  const dz = center.z - target.z;
  const aimYaw = Math.hypot(dx, dz) > 1e-3 ? Math.atan2(-dx, -dz) : Math.atan2(-(center.x - from.x), -(center.z - from.z));

  return {
    rampKey: chosen.key,
    rampId: chosen.id,
    from,
    target,
    velocity,
    aimYaw,
    center: new THREE.Vector3(center.x, 0, center.z),
  };
}
