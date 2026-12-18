// Player surf-enjoyment vocals: random short laughs/giggles while riding ramps, capped per surf session.
// A session follows Player.surfEffect (real ramp-surf mode, including air and bhops between ramps).
// Two triggers: a dice roll every `rollInterval` s while surfing, and a "big air" cue on a long airborne stretch.
// At most `maxPerSession` vocalizations per session, with a `minGap` between them.

import type { Player } from './pmove';
import type { Sfx } from './combat/sfx';

export const surfVocalsTuning = {
  /** Seconds between dice rolls while in a ramp-surf session. */
  rollInterval: 5,
  /** Chance a roll plays a laugh/giggle. */
  rollChance: 0.35,
  /** Continuous seconds of air in a surf session before it counts as big air. */
  bigAirTime: 0.85,
  /** Chance the big-air cue plays a laugh/giggle. */
  bigAirChance: 0.6,
  /** At most this many vocalizations per surf session (one or two). */
  maxPerSession: 2,
  /** Minimum seconds between vocalizations in one session. */
  minGap: 2.5,
};

export class SurfVocals {
  private surfing = false;
  private rollT = 0;
  private airT = 0;
  private bigAirRolled = false;
  private played = 0;
  private gapT = 0;

  reset() {
    this.surfing = false;
    this.rollT = 0;
    this.airT = 0;
    this.bigAirRolled = false;
    this.played = 0;
    this.gapT = 0;
  }

  /** Fixed live-play tick: drive with the player state and `Sfx.playSurfVocal`. */
  tick(dt: number, player: Pick<Player, 'surfEffect' | 'state'>, sfx: Pick<Sfx, 'playSurfVocal'>) {
    const t = surfVocalsTuning;
    const surf = player.surfEffect;
    if (!surf) {
      if (this.surfing) this.reset();
      return;
    }
    if (!this.surfing) {
      this.surfing = true;
      this.rollT = 0; // first roll after rollInterval, never on the session's first instant
      this.airT = 0;
      this.bigAirRolled = false;
      this.played = 0;
      this.gapT = 0;
    }
    this.gapT = Math.max(0, this.gapT - dt);

    // Big air: one roll per continuous airborne stretch, once it has lasted bigAirTime.
    if (player.state === 'air') {
      this.airT += dt;
      if (!this.bigAirRolled && this.airT >= t.bigAirTime) {
        this.bigAirRolled = true;
        if (this.tryPlay(sfx)) return;
      }
    } else {
      this.airT = 0;
      this.bigAirRolled = false;
    }

    // Dice roll every 5 seconds of surfing (not on the first instant of the session).
    this.rollT += dt;
    if (this.rollT >= t.rollInterval) {
      this.rollT -= t.rollInterval;
      if (Math.random() < t.rollChance) this.tryPlay(sfx);
    }
  }

  private tryPlay(sfx: Pick<Sfx, 'playSurfVocal'>) {
    const t = surfVocalsTuning;
    if (this.played >= t.maxPerSession || this.gapT > 0) return false;
    this.played++;
    this.gapT = t.minGap;
    sfx.playSurfVocal();
    return true;
  }

  state() {
    return {
      surfing: this.surfing,
      played: this.played,
      rollT: this.rollT,
      airT: this.airT,
      gapT: this.gapT,
    };
  }
}
