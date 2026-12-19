// In-game music: one track at a time, driven by the zone / hub arrival triggers.
//   wake-chamber (until teleporter-7 to the armory)   Undercurrent (loop)
//   wake-chamber armory / drone room                  silent
//   hub, on walking through the wake-chamber portal    Midnight Polaris once (non-looping); when it ends,
//                                                      Memory of a City loops for the rest of the hub
//   synth-sun-hall (synth tunnel)                      silent
//   synth-sun                                          Neon Coastline (loop)
//   garbage-collection-hall (tunnel)                   silent
//   garbage-collection / arena                         Afterimage (loop; vibe for the whole area into the boss fight)
//   arena after the Disintegrator switch fires        Broken Circuit (loop; overrides Afterimage from the laser start)
//   arena after the boss dies                          silent (the override ends the music)
// All track files live in art/audio/music/loops/ with leading/trailing silence trimmed (FFmpeg).
// Browser autoplay rules refuse audio before a gesture, so the first pointer/key retries playback.

export type BossMusicOverride = 'broken-circuit' | 'silent';

export type GameMusicTrack =
  | 'undercurrent'
  | 'midnight-polaris'
  | 'memory-of-a-city'
  | 'neon-coastline'
  | 'afterimage'
  | 'broken-circuit';

export const GAME_MUSIC_TRACKS: Record<GameMusicTrack, string> = {
  undercurrent: new URL('../../../art/audio/music/loops/undercurrent.mp3', import.meta.url).href,
  'midnight-polaris': new URL('../../../art/audio/music/loops/midnight-polaris.mp3', import.meta.url).href,
  'memory-of-a-city': new URL('../../../art/audio/music/loops/memory-of-a-city.mp3', import.meta.url).href,
  'neon-coastline': new URL('../../../art/audio/music/loops/neon-coastline.mp3', import.meta.url).href,
  afterimage: new URL('../../../art/audio/music/loops/afterimage.mp3', import.meta.url).href,
  'broken-circuit': new URL('../../../art/audio/music/loops/broken-circuit.mp3', import.meta.url).href,
};

const LOOP: Record<GameMusicTrack, boolean> = {
  undercurrent: true,
  'midnight-polaris': false,
  'memory-of-a-city': true,
  'neon-coastline': true,
  afterimage: true,
  'broken-circuit': true,
};

/** Full-volume scale for music, matching the Sfx master (`applySettings`: volume / 100 * FULL_VOLUME). */
const FULL_VOLUME = 0.5;

/** Wake-chamber armory chamber (after teleporter-7): the weapon-pickup room and the drone room, before the hub portal. */
export function inWakeArmory(x: number, z: number) {
  return x > 600 && z < 0 && z > -80;
}

export interface AreaTrackOptions {
  /** Teleporter to the armory has been taken: the wake-chamber music stays off. */
  wakeArmoryReached?: boolean;
  x?: number;
  z?: number;
}

/** Base looping track for a zone / position (before any one-shot arrival cue such as Midnight Polaris). */
export function musicTrackForArea(
  zoneId: string | null | undefined,
  y: number,
  opts: AreaTrackOptions = {},
): GameMusicTrack | null {
  switch (zoneId) {
    case 'wake-chamber':
      return opts.wakeArmoryReached || inWakeArmory(opts.x ?? 0, opts.z ?? 0) ? null : 'undercurrent';
    case 'hub':
      return 'memory-of-a-city';
    case 'synth-sun-hall':
      return null;
    case 'synth-sun':
      return 'neon-coastline';
    case 'garbage-collection-hall':
      return null;
    case 'garbage-collection':
    case 'garbage-collector-arena':
      return 'afterimage';
    default:
      return null;
  }
}

export class GameMusic {
  private audio: HTMLAudioElement | null = null;
  /** Track currently loaded on the element. */
  private track: GameMusicTrack | null = null;
  /** Base looping track wanted by the current area (applied whenever no one-shot is playing). */
  private areaTrack: GameMusicTrack | null = null;
  /** One-shot track playing on arrival (Midnight Polaris); when its `ended` fires the area track takes over. */
  private oneShot: GameMusicTrack | null = null;
  /** Waiting for the wake-chamber portal to finish moving us into the hub before starting the arrival one-shot. */
  private pendingHubArrival = false;
  /** Boss-fight override: Broken Circuit from the laser switch until the boss dies, then silence. */
  private bossFight: BossMusicOverride | null = null;
  private wakeArmoryReached = false;
  /** Game session is live and not frozen by a menu/pause/host pause. */
  private active = false;
  private hostPaused = false;
  private hostMuted = false;
  private volume = 0.25;
  private zoneId: string | null = null;
  private x = 0;
  private y = 0;
  private z = 0;

  constructor() {
    // First permitted input starts/restarts the current track when the game wants music.
    addEventListener('pointerdown', () => this.sync(), { capture: true });
    addEventListener('keydown', () => this.sync(), { capture: true });
  }

  /**
   * Zone / player position changed: switch to the track this area wants (same track keeps playing).
   * `bossFight` overrides the area track for the arena boss fight: 'broken-circuit' loops Broken Circuit from the
   * Disintegrator switch (laser start), 'silent' turns the music off once the boss dies.
   */
  update(zoneId: string | null | undefined, x: number, y: number, z: number, bossFight: BossMusicOverride | null = null) {
    this.zoneId = zoneId ?? null;
    this.x = x;
    this.y = y;
    this.z = z;
    this.bossFight = bossFight;
    if (this.pendingHubArrival && zoneId === 'hub') {
      this.pendingHubArrival = false;
      this.oneShot = 'midnight-polaris';
    }
    const area = musicTrackForArea(zoneId, y, { wakeArmoryReached: this.wakeArmoryReached, x, z });
    this.areaTrack = area;
    if (this.bossFight) {
      this.setTrack(this.bossFight === 'silent' ? null : 'broken-circuit');
      return;
    }
    if (this.oneShot) {
      if (zoneId === 'hub') {
        // Keep the arrival one-shot in charge across hub bottom/topside until it ends.
        if (this.track !== this.oneShot) this.setTrack(this.oneShot);
        return;
      }
      // Left the hub while the one-shot was playing: cancel it and follow the new area.
      this.oneShot = null;
    }
    if (this.pendingHubArrival && zoneId && zoneId !== 'hub' && zoneId !== 'wake-chamber') this.pendingHubArrival = false;
    this.setTrack(area);
  }

  /** Called from PadSystem.onTeleport with "<zone>/<id>" keys (portal crossings and teleporters). */
  noteTeleport(fromKey: string, toKey: string) {
    // Teleporter to the wake-chamber armory (weapon pickup): pause/silence the wake-chamber music from here on.
    if (fromKey === 'wake-chamber/teleporter-7' || toKey === 'wake-chamber/teleporter-7-exit') {
      this.wakeArmoryReached = true;
      if (this.zoneId) this.update(this.zoneId, this.x, this.y, this.z);
    }
    // Portal from the wake-chamber armory into the lower hub: play Midnight Polaris once on arrival.
    if (toKey === 'hub/armory-to-ramp-2') this.pendingHubArrival = true;
  }

  /** Change the current track, or null for silence. A new track starts from the top. */
  setTrack(track: GameMusicTrack | null) {
    if (track === this.track) return;
    this.track = track;
    if (this.audio) {
      this.audio.pause();
      try {
        this.audio.currentTime = 0;
      } catch {
        /* not loaded yet */
      }
    }
    if (this.active && track) this.sync();
  }

  /** Stop and clear for a new session / return to the main menu. */
  reset() {
    if (this.audio) {
      this.audio.pause();
      try {
        this.audio.currentTime = 0;
      } catch {
        /* not loaded yet */
      }
    }
    this.track = null;
    this.areaTrack = null;
    this.oneShot = null;
    this.pendingHubArrival = false;
    this.bossFight = null;
    this.wakeArmoryReached = false;
    this.zoneId = null;
    this.x = this.y = this.z = 0;
    this.active = false;
  }

  /** Enable/disable playback (playing a session, menu or pause screen, host pause, hidden tab). */
  setActive(active: boolean) {
    if (active === this.active) return;
    this.active = active;
    this.sync();
  }

  setHostPaused(paused: boolean) {
    this.hostPaused = paused;
    this.sync();
  }

  setHostMuted(muted: boolean) {
    this.hostMuted = muted;
    if (this.audio) this.audio.muted = muted;
  }

  /** Options volume (0..100). */
  setVolume(settingsVolume: number) {
    this.volume = Math.min(1, Math.max(0, settingsVolume / 100)) * FULL_VOLUME;
    if (this.audio) this.audio.volume = this.volume;
  }

  state() {
    return {
      track: this.track,
      loop: this.track ? LOOP[this.track] : null,
      areaTrack: this.areaTrack,
      oneShot: this.oneShot,
      pendingHubArrival: this.pendingHubArrival,
      bossFight: this.bossFight,
      wakeArmoryReached: this.wakeArmoryReached,
      zone: this.zoneId,
      x: Math.round(this.x * 100) / 100,
      y: Math.round(this.y * 100) / 100,
      z: Math.round(this.z * 100) / 100,
      active: this.active,
      desired: this.active && !!this.track && !this.hostPaused,
      playing: !!this.audio && !this.audio.paused,
      hostPaused: this.hostPaused,
      hostMuted: this.hostMuted,
      volume: this.volume,
    };
  }

  private ensureAudio() {
    if (!this.audio) {
      const a = new Audio();
      a.preload = 'auto';
      a.volume = this.volume;
      a.muted = this.hostMuted;
      a.addEventListener('ended', () => this.onEnded());
      this.audio = a;
    }
    return this.audio;
  }

  /** A non-looping track (Midnight Polaris) finished: hand over to the current area's looping track. */
  private onEnded() {
    if (this.track !== 'midnight-polaris' || this.oneShot !== 'midnight-polaris') return;
    this.oneShot = null;
    this.setTrack(this.areaTrack);
  }

  private sync() {
    if (!this.active || this.hostPaused || !this.track) {
      if (this.audio && !this.audio.paused) this.audio.pause();
      return;
    }
    const a = this.ensureAudio();
    const url = GAME_MUSIC_TRACKS[this.track];
    if (a.dataset.track !== this.track || a.src !== url) {
      a.dataset.track = this.track;
      a.src = url;
      try {
        a.currentTime = 0;
      } catch {
        /* not loaded yet */
      }
    }
    a.loop = LOOP[this.track];
    if (a.paused) void a.play().catch(() => undefined); // no gesture yet: the next pointer/key retries
  }
}
