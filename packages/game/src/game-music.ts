// In-game music: one looping track at a time, chosen by the current zone / hub sub-area.
//   wake-chamber                     Undercurrent (ambient loop)
//   hub bottom                        silence (from the wake-chamber portal until the topside portal)
//   hub topside (y > -2)              Memory of a City
//   synth-sun-hall (synth tunnel)     silent
//   synth-sun                         Sunspill (surf music)
//   garbage-collection-hall (tunnel)  silent
//   garbage-collection / arena        Rain Over the Sprawl
// All loop files live in art/audio/music/loops/ with leading/trailing silence trimmed (FFmpeg).
// Browser autoplay rules refuse audio before a gesture, so the first pointer/key retries playback.

export type GameMusicTrack = 'undercurrent' | 'memory-of-a-city' | 'sunspill' | 'rain-over-the-sprawl';

export const GAME_MUSIC_TRACKS: Record<GameMusicTrack, string> = {
  undercurrent: new URL('../../../art/audio/music/loops/undercurrent.mp3', import.meta.url).href,
  'memory-of-a-city': new URL('../../../art/audio/music/loops/memory-of-a-city.mp3', import.meta.url).href,
  sunspill: new URL('../../../art/audio/music/loops/sunspill.mp3', import.meta.url).href,
  'rain-over-the-sprawl': new URL('../../../art/audio/music/loops/rain-over-the-sprawl.mp3', import.meta.url).href,
};

/** Full-volume scale for music, matching the Sfx master (`applySettings`: volume / 100 * FULL_VOLUME). */
const FULL_VOLUME = 0.5;
/** Hub topside threshold: hub bottom is around y = -74; the top portal arrives at y ≈ 2. */
export const HUB_TOPSIDE_Y = -2;

/** Which track (if any) belongs in this zone / hub sub-area. */
export function musicTrackForArea(zoneId: string | null | undefined, y: number): GameMusicTrack | null {
  switch (zoneId) {
    case 'wake-chamber':
      return 'undercurrent';
    case 'hub':
      return y > HUB_TOPSIDE_Y ? 'memory-of-a-city' : null;
    case 'synth-sun-hall':
      return null;
    case 'synth-sun':
      return 'sunspill';
    case 'garbage-collection-hall':
      return null;
    case 'garbage-collection':
    case 'garbage-collector-arena':
      return 'rain-over-the-sprawl';
    default:
      return null;
  }
}

export class GameMusic {
  private audio: HTMLAudioElement | null = null;
  private track: GameMusicTrack | null = null;
  /** Game session is live and not frozen by a menu/pause/host pause. */
  private active = false;
  private hostPaused = false;
  private hostMuted = false;
  private volume = 0.25;
  private zoneId: string | null = null;
  private y = 0;

  constructor() {
    // First permitted input starts/restarts the current track when the game wants music.
    addEventListener('pointerdown', () => this.sync(), { capture: true });
    addEventListener('keydown', () => this.sync(), { capture: true });
  }

  /** Zone / player position changed: switch to the track this area wants (same track keeps playing). */
  update(zoneId: string | null | undefined, y: number) {
    this.zoneId = zoneId ?? null;
    this.y = y;
    this.setTrack(musicTrackForArea(zoneId, y));
  }

  /** Change the looping track, or null for silence. A new track starts from the top. */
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
    this.zoneId = null;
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
      zone: this.zoneId,
      y: Math.round(this.y * 100) / 100,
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
      a.loop = true;
      a.preload = 'auto';
      a.volume = this.volume;
      a.muted = this.hostMuted;
      this.audio = a;
    }
    return this.audio;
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
      a.loop = true;
      try {
        a.currentTime = 0;
      } catch {
        /* not loaded yet */
      }
    }
    if (a.paused) void a.play().catch(() => undefined); // no gesture yet: the next pointer/key retries
  }
}
