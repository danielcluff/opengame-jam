// Main menu music: Empty Signal (2-minute v4), the selected menu track.
// Plays while the main menu is showing (not in game or on the pause screen), loops, follows the Options
// volume, and honours OpenGame's host mute/pause. Browsers refuse audio before a user gesture, so the first
// pointer/key press while the menu is up starts it; leaving the main menu stops it and the next visit starts from 0.

const MENU_TRACK = new URL('../../../../art/audio/music/loops/empty-signal-menu.mp3', import.meta.url).href;

/** Full-volume scale for the menu track, matching the Sfx master (`applySettings`: volume / 100 * FULL_VOLUME). */
const FULL_VOLUME = 0.5;

export class MenuMusic {
  private audio: HTMLAudioElement | null = null;
  /** Main menu (not pause) is showing. */
  private wanted = false;
  private hostPaused = false;
  private hostMuted = false;
  private volume = 0.25;
  private gesturesBound = false;

  /** Main menu opened/closed: play looping from the start while shown, pause otherwise. */
  setActive(active: boolean) {
    if (active === this.wanted) return;
    this.wanted = active;
    if (active) {
      const a = this.ensureAudio();
      try {
        a.currentTime = 0;
      } catch {
        /* not loaded yet */
      }
      this.bindGestures();
    }
    this.sync();
  }

  /** Options volume (0..100). */
  setVolume(settingsVolume: number) {
    this.volume = Math.min(1, Math.max(0, settingsVolume / 100)) * FULL_VOLUME;
    if (this.audio) this.audio.volume = this.volume;
  }

  /** OpenGame host paused the page. */
  setHostPaused(paused: boolean) {
    this.hostPaused = paused;
    this.sync();
  }

  /** OpenGame host mute button. */
  setHostMuted(muted: boolean) {
    this.hostMuted = muted;
    if (this.audio) this.audio.muted = muted;
  }

  state() {
    return {
      active: this.wanted,
      playing: !!this.audio && !this.audio.paused,
      hostPaused: this.hostPaused,
      hostMuted: this.hostMuted,
      volume: this.volume,
    };
  }

  private ensureAudio() {
    if (!this.audio) {
      const a = new Audio(MENU_TRACK);
      a.loop = true;
      a.preload = 'auto';
      a.volume = this.volume;
      a.muted = this.hostMuted;
      this.audio = a;
    }
    return this.audio;
  }

  private bindGestures() {
    if (this.gesturesBound) return;
    this.gesturesBound = true;
    // Capture phase so any menu click/key starts playback even if an element stops propagation.
    addEventListener('pointerdown', () => this.sync(), { capture: true });
    addEventListener('keydown', () => this.sync(), { capture: true });
  }

  private sync() {
    if (!this.wanted || this.hostPaused) {
      if (this.audio && !this.audio.paused) this.audio.pause();
      return;
    }
    const a = this.ensureAudio();
    if (a.paused) void a.play().catch(() => undefined); // no gesture yet: the next pointer/key retries
  }
}
