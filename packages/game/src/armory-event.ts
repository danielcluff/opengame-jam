// Scripted armory sequence: collecting the Disintegrator opens the sealed door and the malfunctioning Glitch
// Drone (placed idle in the drone room) flies through the corridor and doorway into the armory. It arrives
// hovering, with crackling sparks on its eye and never shoots (it stays a normal target: "we should still take
// him out"); the companion comments via the `armory_broken_drone` Ink bark as it crosses the door.
//
// State is driven by saved flags so death / reload / returning to the zone stay coherent:
//   `wake-armed`           pickup collected: the `armory-door` entity exists and this script holds it open
//   `armory-broken-drone`  flight finished: respawns / reloads place the broken drone straight in the armory
//                          instead of replaying the fly-through.

import * as THREE from 'three/webgpu';
import { colorNumber, setGlow, type ZoneSet } from '@game/engine';
import type { ParticleEffect, ParticleWorld } from 'elate-particles/three';
import type { DoorSystem } from './doors';
import type { EnemySystem } from './enemies/enemies';
import type { Dialogue } from './dialogue/dialogue';
import type { Flags } from './flags';

const ZONE = 'wake-chamber';
export const ARMORY_PICKUP_FLAG = 'wake-armed';
export const ARMORY_SEQUENCE_FLAG = 'armory-broken-drone';
const DOOR_KEY = `${ZONE}/armory-door`;
const BROKEN_KEY = `${ZONE}/drone-malfunctioning`;
const BEAM_KEY = `${ZONE}/armory-beam-core`;
const BEAM_GLOW_KEY = `${ZONE}/armory-beam-glow`;
/** How long the center pillar fades out after the weapon pickup. */
const PILLAR_FADE_SECONDS = 0.75;
/** Door plane in the armory's east wall: crossing it into the armory triggers the companion's line. */
const DOOR_X = 658.7;
const BARK_KNOT = 'armory_broken_drone';
const SPARK_EFFECT = 'drone-eye-sparks';
/**
 * From its idle spot in the drone room, out the west opening, high along the corridor ceiling, through the door,
 * then rising into the armory to a high hover near the ceiling halfway between the old spot and the door frame.
 */
const FLIGHT: [number, number, number][] = [
  [668.2, -550.2, -42.6],
  [666.2, -549.9, -43.0],
  [660.0, -549.9, -43.0],
  [658.0, -549.9, -43.0],
  [655.4, -548.3, -43.0],
];
const FLIGHT_SPEED = 5.5;
const HOLD = new THREE.Vector3(655.4, -548.3, -43.0);
/** Drone eye offset from its body center (front is local -Z). */
const EYE_AHEAD = 0.62;
const EYE_UP = 0.12;

export interface ArmoryEventSystems {
  world: ZoneSet;
  enemies: EnemySystem;
  doors: DoorSystem;
  dialogue: Dialogue;
  flags: Pick<Flags, 'has' | 'set'>;
  particles: ParticleWorld;
}

export class ArmoryEvent {
  /** Id of the placed drone while it is running the fly-through. */
  private flyingId: string | null = null;
  /** Id of the placed drone once it is in its broken hover inside the armory. */
  private brokenId: string | null = null;
  private barked = false;
  /** Spark emitter currently attached to the broken drone's eye. */
  private sparkId: string | null = null;
  private sparks: ParticleEffect | null = null;
  /** Center pillar light opacity (1 = full, 0 = gone) and armed-transition tracking. */
  private pillarFade = 1;
  private pillarInit = false;
  private pillarArmed = false;

  constructor(private s: ArmoryEventSystems) {}

  /** Fixed tick: hold the armory door open once armed, and run the scripted fly-through. */
  tick(dt = 1 / 120) {
    const { enemies, doors, dialogue, flags } = this.s;
    const armed = flags.has(ARMORY_PICKUP_FLAG);
    if (!this.pillarInit) {
      // First tick after load: if the weapon was already taken (save), the pillar starts gone.
      this.pillarInit = true;
      this.pillarArmed = armed;
      this.pillarFade = armed ? 0 : 1;
    } else if (armed !== this.pillarArmed) {
      this.pillarArmed = armed;
      // Picking up the weapon fades the pillar out; resetting the flag (new game) restores it.
      this.pillarFade = 1;
    }
    if (!armed) {
      this.applyPillar(1);
      this.flyingId = null;
      this.brokenId = null;
      this.barked = false;
      return;
    }
    if (this.pillarFade > 0) this.pillarFade = Math.max(0, this.pillarFade - dt / PILLAR_FADE_SECONDS);
    this.applyPillar(this.pillarFade);
    // Opens as soon as the weapon is picked up and stays open (armory-door has stayOpen: 0).
    doors.open(DOOR_KEY);
    const placedId = enemies.placedEnemyId(BROKEN_KEY);

    if (flags.has(ARMORY_SEQUENCE_FLAG)) {
      this.flyingId = null;
      if (!placedId) {
        this.brokenId = null;
        return;
      }
      if (placedId !== this.brokenId) {
        enemies.placeBrokenDrone(placedId, HOLD);
        this.brokenId = placedId;
      }
      return;
    }

    if (!placedId) {
      this.flyingId = null; // killed mid-flight / despawned: start over if it spawns again
      return;
    }
    if (placedId !== this.flyingId) {
      if (enemies.scriptFlight(placedId, FLIGHT.map((p) => new THREE.Vector3(...p)), FLIGHT_SPEED)) {
        this.flyingId = placedId;
        this.barked = false;
      }
    }
    const state = enemies.enemyState(placedId);
    if (!state) {
      this.flyingId = null;
      return;
    }
    if (!this.barked && state.pos.x <= DOOR_X) {
      this.barked = true;
      dialogue.barkKnot(BARK_KNOT, BARK_KNOT, true);
    }
    if (state.scriptedDone) {
      flags.set(ARMORY_SEQUENCE_FLAG, true);
      this.brokenId = placedId;
      this.flyingId = null;
    }
  }

  /** Per rendered frame: keep the eye sparks on the broken drone while it is alive. */
  render() {
    const { enemies, particles } = this.s;
    const id = this.brokenId ?? this.flyingId;
    const state = id ? enemies.enemyState(id) : null;
    if (!id || !state) {
      this.releaseSparks();
      return;
    }
    const eye = state.pos.clone();
    eye.x -= Math.sin(state.yaw) * EYE_AHEAD;
    eye.z -= Math.cos(state.yaw) * EYE_AHEAD;
    eye.y += EYE_UP;
    if (this.sparkId !== id || !this.sparks) {
      this.releaseSparks();
      this.sparks = particles.spawn(SPARK_EFFECT, { position: eye, autoRelease: false });
      this.sparkId = id;
    } else {
      this.sparks.setTransform(eye);
    }
  }

  releaseSparks() {
    if (this.sparks) {
      this.sparks.release();
      this.sparks = null;
    }
    this.sparkId = null;
  }

  /** Fade the armory's center beam ring and its haze together (0 hides them, 1 restores their authored look). */
  private applyPillar(fade: number) {
    const beam = this.s.world.get(BEAM_KEY);
    if (beam?.def.type === 'cylinder') {
      beam.object.visible = fade > 0.001;
      if (fade > 0.001) setGlow(beam.object, colorNumber(beam.def.color), (beam.def.glow || 1) * fade);
    }
    const glow = this.s.world.get(BEAM_GLOW_KEY);
    if (glow?.def.type === 'fogVolume') {
      const root = glow.object;
      const fog = root.userData.fogVolume ? root : root.children.find((o) => o.userData.fogVolume);
      root.visible = fade > 0.001;
      if (fog?.userData.fogVolume) fog.userData.fogVolume.density = glow.def.density * fade;
    }
  }
}
