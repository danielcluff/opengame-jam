// In-game music: one current track, driven by the zone / hub arrival triggers. When the track changes, the old
// track fades out over its own timer while the new one starts at once (rapid zone changes overlap their fades).
//   wake-chamber (until teleporter-7 to the armory)   Undercurrent (loop)
//   wake-chamber armory / drone room                  silent
//   hub, on walking through the wake-chamber portal    Midnight Polaris once (non-looping); when it ends,
//                                                      Memory of a City loops for the rest of the hub
//   synth-sun-hall (synth tunnel)                      silent
//   synth-sun                                          Neon Coastline (loop)
//   garbage-collection-hall (tunnel)                   silent
//   garbage-collection / arena                         Afterimage (loop; vibe for the whole area into the boss fight)
//   arena on the central Disintegrator deck            silent (Afterimage fades out; stays off through the charge)
//   arena once the Disintegrator beam fires            Broken Circuit (loop; overrides Afterimage from beam start)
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

/** Seconds an outgoing track takes to fade out after a music change. */
export const gameMusicTuning = {
  fadeOutSeconds: 2,
  /**
   * Seconds a looping track stopped for a silent area (shepherding hall, death respawn to a checkpoint outside the
   * music zone) remembers where it was: coming back to it within this window resumes instead of restarting at 0.
   */
  resumeWindowSeconds: 30,
};

/** How often each fade-out timer updates its outgoing track's volume (ms). */
const FADE_TICK_MS = 16;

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

/** An outgoing track still fading out on its own timer while newer music plays. */
interface FadingTrack {
  audio: HTMLAudioElement;
  /** `performance.now()` when the fade began. */
  startedAt: number;
  durationMs: number;
  /** Remaining relative gain (1 → 0), multiplied by the current options volume. */
  gain: number;
  timer: ReturnType<typeof setInterval>;
}

/** A looping track that stopped for a silent area; returning to it soon resumes its position instead of 0. */
interface ResumableTrack {
  track: GameMusicTrack;
  /** Playback position (s) when the track stopped. */
  position: number;
  /** `performance.now()` when it stopped. */
  stoppedAt: number;
  /** Track duration (s) if the element knew it, to advance the looping timeline across the silent gap. */
  duration: number;
}

export class GameMusic {
  /** Element for the current track (`this.track`); outgoing ones live in `fading` until their fade ends. */
  private audio: HTMLAudioElement | null = null;
  /** Track currently loaded on `this.audio`. */
  private track: GameMusicTrack | null = null;
  /** Outgoing tracks fading out independently; never cut short by a later track change. */
  private fading = new Set<FadingTrack>();
  /**
   * Looping track that last stopped for silence, kept only until another non-silent track starts or reset. A
   * return to the same track within `resumeWindowSeconds` resumes from here (e.g. dying in synth-sun and respawning
   * at the silent synth-sun-hall checkpoint, then walking back through the portal) rather than starting at 0.
   */
  private resumable: ResumableTrack | null = null;
  /** Position (s) for the current track's new element to start at (0 = from the top); consumed when it is created. */
  private startPosition = 0;
  /** Base looping track wanted by the current area (applied whenever no one-shot is playing). */
  private areaTrack: GameMusicTrack | null = null;
  /** One-shot track playing on arrival (Midnight Polaris); when its `ended` fires the area track takes over. */
  private oneShot: GameMusicTrack | null = null;
  /** Waiting for the wake-chamber portal to finish moving us into the hub before starting the arrival one-shot. */
  private pendingHubArrival = false;
  /** Boss-fight override: silence on the arena deck / during the charge, Broken Circuit from beam start, then silence after the boss dies. */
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
   * Disintegrator beam start, 'silent' fades the area track out on the deck / during the charge and turns the music
   * off once the boss dies.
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

  /**
   * Change the current track, or null for silence. A new track starts from the top (unless it is the same looping
   * track returning from a brief silent area, which resumes where it was); the old one fades out.
   */
  setTrack(track: GameMusicTrack | null) {
    if (track === this.track) return;
    const previous = this.track;
    const outgoing = this.audio;
    this.audio = null;
    this.track = track;
    if (track === null) {
      this.startPosition = 0;
      // Silence: remember where a looping track was so returning to it (death respawn/turnaround through a silent
      // hall) continues the song. A non-looping one-shot (Midnight Polaris) always starts from the top.
      if (outgoing && previous && LOOP[previous] && !outgoing.paused && !outgoing.ended) {
        const duration = Number.isFinite(outgoing.duration) && outgoing.duration > 0 ? outgoing.duration : 0;
        this.resumable = {
          track: previous,
          position: this.currentTimeOf(outgoing),
          stoppedAt: performance.now(),
          duration,
        };
      }
      if (outgoing) this.retireAudio(outgoing);
      return;
    }
    let startAt = 0;
    const resume = this.resumable;
    this.resumable = null; // any non-silent track starts fresh unless it is the one that just stopped for silence
    if (resume && resume.track === track && LOOP[track]) {
      const now = performance.now();
      if (now - resume.stoppedAt <= gameMusicTuning.resumeWindowSeconds * 1000) startAt = this.resumePosition(resume, now);
    }
    this.startPosition = startAt;
    if (outgoing) this.retireAudio(outgoing);
    if (this.active && track) this.sync();
  }

  /** Stop and clear for a new session / return to the main menu. */
  reset() {
    if (this.audio) {
      this.disposeAudio(this.audio);
      this.audio = null;
    }
    this.stopAllFading();
    this.resumable = null;
    this.startPosition = 0;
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
    for (const fade of this.fading) fade.audio.muted = muted;
  }

  /** Options volume (0..100). */
  setVolume(settingsVolume: number) {
    this.volume = Math.min(1, Math.max(0, settingsVolume / 100)) * FULL_VOLUME;
    if (this.audio) this.audio.volume = this.volume;
    for (const fade of this.fading) fade.audio.volume = this.clampVolume(this.volume * fade.gain);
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
      fading: [...this.fading].map((fade) => ({
        remaining: Math.round(Math.max(0, 1 - (performance.now() - fade.startedAt) / fade.durationMs) * 1000) / 1000,
        volume: Math.round(fade.audio.volume * 1000) / 1000,
        paused: fade.audio.paused,
      })),
      resumable: this.resumable
        ? {
            track: this.resumable.track,
            position: Math.round(this.resumable.position * 100) / 100,
            remaining: Math.max(
              0,
              Math.round((gameMusicTuning.resumeWindowSeconds - (performance.now() - this.resumable.stoppedAt) / 1000) * 100) / 100,
            ),
          }
        : null,
      hostPaused: this.hostPaused,
      hostMuted: this.hostMuted,
      volume: this.volume,
    };
  }

  private ensureAudio(track: GameMusicTrack) {
    if (!this.audio) {
      const a = new Audio();
      a.preload = 'auto';
      a.volume = this.volume;
      a.muted = this.hostMuted;
      a.loop = LOOP[track];
      a.src = GAME_MUSIC_TRACKS[track];
      const startAt = this.startPosition;
      this.startPosition = 0;
      if (startAt > 0) {
        try {
          a.currentTime = startAt;
        } catch {
          /* not loaded yet */
        }
      }
      a.addEventListener('ended', () => {
        if (this.audio === a) this.onEnded();
      });
      this.audio = a;
    }
    return this.audio;
  }

  private currentTimeOf(audio: HTMLAudioElement) {
    const t = audio.currentTime;
    return Number.isFinite(t) && t > 0 ? t : 0;
  }

  /** Where to restart a resumed looping track: its saved position advanced across the silent gap, wrapped at the end. */
  private resumePosition(resume: ResumableTrack, now: number) {
    const elapsed = Math.max(0, (now - resume.stoppedAt) / 1000);
    if (resume.duration <= 0) return resume.position;
    return (resume.position + elapsed) % resume.duration;
  }

  /** A non-looping track (Midnight Polaris) finished: hand over to the current area's looping track. */
  private onEnded() {
    if (this.track !== 'midnight-polaris' || this.oneShot !== 'midnight-polaris') return;
    this.oneShot = null;
    this.setTrack(this.areaTrack);
  }

  private sync() {
    if (!this.active || this.hostPaused) {
      if (this.audio && !this.audio.paused) this.audio.pause();
      this.stopAllFading();
      return;
    }
    if (!this.track) {
      if (this.audio && !this.audio.paused) this.audio.pause();
      return;
    }
    const a = this.ensureAudio(this.track);
    if (a.paused) void a.play().catch(() => undefined); // no gesture yet: the next pointer/key retries
  }

  /** The current track is no longer wanted: fade it out on its own timer, or drop it if it isn't playing. */
  private retireAudio(audio: HTMLAudioElement) {
    if (audio.paused || audio.ended || !this.active || this.hostPaused) {
      this.disposeAudio(audio);
      return;
    }
    const durationMs = Math.max(0, gameMusicTuning.fadeOutSeconds * 1000);
    if (durationMs <= 0) {
      this.disposeAudio(audio);
      return;
    }
    const fade: FadingTrack = {
      audio,
      startedAt: performance.now(),
      durationMs,
      gain: 1,
      timer: setInterval(() => this.tickFade(fade), FADE_TICK_MS),
    };
    this.fading.add(fade);
  }

  private tickFade(fade: FadingTrack) {
    if (!this.fading.has(fade)) return;
    const elapsed = Math.max(0, performance.now() - fade.startedAt);
    fade.gain = Math.max(0, 1 - elapsed / fade.durationMs);
    if (fade.gain <= 0) {
      fade.audio.volume = 0;
      this.finishFade(fade);
      return;
    }
    fade.audio.volume = this.clampVolume(this.volume * fade.gain);
  }

  private finishFade(fade: FadingTrack) {
    clearInterval(fade.timer);
    if (!this.fading.delete(fade)) return;
    this.disposeAudio(fade.audio);
  }

  /** Stop every outgoing fade now (reset, pause/menu/host pause, hidden tab). */
  private stopAllFading() {
    for (const fade of this.fading) {
      clearInterval(fade.timer);
      this.disposeAudio(fade.audio);
    }
    this.fading.clear();
  }

  private disposeAudio(audio: HTMLAudioElement) {
    audio.pause();
    try {
      audio.currentTime = 0;
    } catch {
      /* not loaded yet */
    }
  }

  private clampVolume(volume: number) {
    return Math.min(1, Math.max(0, volume));
  }
}
