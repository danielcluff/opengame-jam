// Runs one player death: freeze the live pose, play a pain pose, derez the model and spawn its world-space debris,
// then report `done` so main.ts can respawn. Driven per rendered frame (dt = 0 while paused, like everything else).

import type { Player } from '../pmove';
import type { PlayerAvatar } from '../player-avatar';
import { DEATH_POSE_IDS, getDeathPose, type DeathPose, type DeathPoseId } from './poses';
import { DEATH_STYLE_IDS, getDeathStyle, type DeathStyle, type DeathStyleId } from './styles';
import type { DeathFx } from './death-fx';

export class PlayerDeath {
  active = false;
  done = false;
  pose: DeathPose = getDeathPose('backlash')!;
  style: DeathStyle = getDeathStyle('cube-collapse')!;
  /** Seconds since the death started (0 while inactive). */
  t = 0;
  /** True once the pain pose has played and the derez + debris are running. */
  dissolving = false;
  private stopDerezSound?: () => void;

  constructor(
    private readonly avatar: PlayerAvatar,
    readonly fx: DeathFx,
    private readonly playDerez?: () => (() => void) | undefined,
    private readonly playOnset?: () => void,
  ) {}

  start(poseId: DeathPoseId = pick(DEATH_POSE_IDS), styleId: DeathStyleId = 'cube-collapse') {
    this.pose = getDeathPose(poseId) ?? getDeathPose('backlash')!;
    this.style = getDeathStyle(styleId) ?? getDeathStyle('cube-collapse')!;
    this.active = true;
    this.done = false;
    this.dissolving = false;
    this.t = 0;
    this.fx.clear();
    this.avatar.beginDeath(this.pose.id, this.style);
    this.playOnset?.();
  }

  /**
   * Advance by one rendered frame. Returns true on the frame the whole sequence has finished.
   * Debris/layers are stepped separately by DeathFx.update (so leftovers keep falling after respawn).
   */
  update(dt: number, player: Player) {
    if (!this.active) return this.done;
    this.t += dt;
    this.avatar.updateDeath(this.t, dt, player);
    if (!this.dissolving && this.t >= this.pose.duration) {
      this.dissolving = true;
      this.stopDerezSound = this.playDerez?.();
      const { samples, frame } = this.avatar.deathSamples(player.state !== 'air');
      // Bounce on the real floor even when the pose lifts her off it (Void Pull); no floor in mid-air.
      frame.floorY = player.state === 'ground' || player.state === 'surf' ? player.position.y : null;
      this.fx.spawn(this.style.id as DeathStyleId, samples, frame);
    }
    if (this.t >= this.pose.duration + this.style.dissolve + this.style.tail) this.done = true;
    return this.done;
  }

  /** The beat is over: restore the avatar, but let remaining debris/layers finish on their own after respawn. */
  finish() {
    this.active = false;
    this.done = false;
    this.dissolving = false;
    this.t = 0;
    this.stopDerezSound = undefined;
    this.avatar.endDeath();
  }

  /** Stop and clean up immediately (manual respawn, zone travel, editor). */
  cancel() {
    this.stopDerezSound?.();
    this.finish();
    this.fx.clear();
  }

  /** 0..1 camera push-in for the death beat. */
  get zoom() {
    if (!this.active) return 0;
    const p = this.t / (this.pose.duration + this.style.dissolve);
    return Math.min(1, Math.max(0, p / 0.35)) * (1 - Math.max(0, Math.min(1, (p - 0.82) / 0.18)));
  }

  state() {
    return {
      active: this.active,
      done: this.done,
      pose: this.pose.id,
      style: this.style.id,
      t: +this.t.toFixed(3),
      dissolving: this.dissolving,
      fx: this.fx.state(),
    };
  }
}

function pick<T>(list: readonly T[]): T {
  return list[Math.floor(Math.random() * list.length)];
}
