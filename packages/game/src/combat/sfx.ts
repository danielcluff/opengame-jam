// Web Audio playback for sampled movement and weapons, and synthesized effects.


const samples = {
  hover: new URL('../../../../art/audio/first-pass/surf.hover.v3.wav', import.meta.url).href,
  breeze: new URL('../../../../art/audio/first-pass/speed.wind.v5.wav', import.meta.url).href,
  footstep: new URL('../../../../art/audio/second-pass/step.deck.v3.wav', import.meta.url).href,
  waterWalk: new URL('../../../../art/audio/current-batch/water.walk-A.wav', import.meta.url).href,
  waterRun: new URL('../../../../art/audio/current-batch/water.run-B-mix.wav', import.meta.url).href,
  landing: new URL('../../../../art/audio/current-batch/land.soft-C.wav', import.meta.url).href,
  surfImpact: new URL('../../../../art/audio/tone-batch/player.low-B.wav', import.meta.url).href,
  amberFire: new URL('../../../../art/audio/crisp-batch/amber.fire-B.wav', import.meta.url).href,
  railFire: new URL('../../../../art/audio/melt-batch/rail.fire-B.wav', import.meta.url).href,
  railImpact: new URL('../../../../art/audio/sear-batch/rail.impact-A.wav', import.meta.url).href,
  moverRun: new URL('../../../../art/audio/melt-batch/mover.run-C.wav', import.meta.url).href,
  emberBeam: new URL('../../../../art/audio/melt-batch/ember.fire-C.wav', import.meta.url).href,
  emberMelt: new URL('../../../../art/audio/sear-batch/ember.impact-B.wav', import.meta.url).href,
  emberWake: new URL('../../../../art/audio/melt-batch/ember.wake-A.wav', import.meta.url).href,
  emberDefeat: new URL('../../../../art/audio/roar-batch/ember.defeat-A.wav', import.meta.url).href,
  mechanicalFallB: new URL('../../../../art/audio/sear-batch/enemy.fall.mechanical-B.wav', import.meta.url).href,
  mechanicalFallC: new URL('../../../../art/audio/sear-batch/enemy.fall.mechanical-C.wav', import.meta.url).href,
  amberImpact: new URL('../../../../art/audio/clink-batch/amber.impact-B.wav', import.meta.url).href,
  leakSplat: new URL('../../../../art/audio/acid-batch/leak.splat-A.wav', import.meta.url).href,
  leakStream: new URL('../../../../art/audio/gator-batch/leak.idea2-B.wav', import.meta.url).href,
  waterEnter: new URL('../../../../art/audio/gator-batch/water.enter-A.wav', import.meta.url).href,
  hubShieldHit: new URL('../../../../art/audio/shape-batch/player.low-B.wav', import.meta.url).href,
  spiderTrack: new URL('../../../../art/audio/tone-batch/player.low-A.wav', import.meta.url).href,
  bowlShatter: new URL('../../../../art/audio/rumble-batch/bowl.shatter-A.wav', import.meta.url).href,
  bowlDrain: new URL('../../../../art/audio/rumble-batch/bowl.drain-B.wav', import.meta.url).href,
  leakPatch: new URL('../../../../art/audio/slate-batch/leak.patch-B.wav', import.meta.url).href,
  emberFlight: new URL('../../../../art/audio/slate-batch/ember.flight-A.wav', import.meta.url).href,
  emberArmor: new URL('../../../../art/audio/slate-batch/ember.armor1-A.wav', import.meta.url).href,
  pressDistant: new URL('../../../../art/audio/slate-batch/press.distant-C.wav', import.meta.url).href,
  catwalkDrop: new URL('../../../../art/audio/shale-batch/catwalk.drop-B.wav', import.meta.url).href,
  enemyDebris: new URL('../../../../art/audio/shale-batch/enemy.debris-A.wav', import.meta.url).href,
  padLaunch: new URL('../../../../art/audio/hush-batch/boost.enter-C.wav', import.meta.url).href,
  boostEnter: new URL('../../../../art/audio/velvet-batch/boost.enter-A.wav', import.meta.url).href,
  droneHover: new URL('../../../../art/audio/bounce-batch/drone.hover-C-octave.wav', import.meta.url).href,
  armorHit: new URL('../../../../art/audio/blast-batch/armor.hit-A.wav', import.meta.url).href,
  shardFire: new URL('../../../../art/audio/vial-batch/shard.fire-B.wav', import.meta.url).href,
  shardSkip: new URL('../../../../art/audio/clink-batch/shard.skip-A.wav', import.meta.url).href,
  organicFallA: new URL('../../../../art/audio/clink-batch/enemy.fall.organic-A.wav', import.meta.url).href,
  organicFallB: new URL('../../../../art/audio/clink-batch/enemy.fall.organic-B.wav', import.meta.url).href,
  organicFallC: new URL('../../../../art/audio/clink-batch/enemy.fall.organic-C.wav', import.meta.url).href,
  shardImpact: new URL('../../../../art/audio/blast-batch/shard.impact-C.wav', import.meta.url).href,
  doorClose: new URL('../../../../art/audio/transit-batch/door.close-C-contact.wav', import.meta.url).href,
  doorOpen: new URL('../../../../art/audio/motion-batch/door.open-C.wav', import.meta.url).href,
  switchPress: new URL('../../../../art/audio/transit-batch/switch.press-A.wav', import.meta.url).href,
  teleport: new URL('../../../../art/audio/feedback-batch/teleport.pass-C.wav', import.meta.url).href,
  terminal: new URL('../../../../art/audio/transit-batch/checkpoint.set-C.wav', import.meta.url).href,
  enemyAlert: new URL('../../../../art/audio/feedback-batch/enemy.alert-A.wav', import.meta.url).href,
  machineWarning: new URL('../../../../art/audio/pulse-batch/enemy.warning-B.wav', import.meta.url).href,
  weaponPickup: new URL('../../../../art/audio/material-batch/pickup.weapon-B.wav', import.meta.url).href,
  weaponDraw: new URL('../../../../art/audio/roar-batch/weapon.draw-A.wav', import.meta.url).href,
  weaponEmpty: new URL('../../../../art/audio/tone-batch/weapon.empty-B.wav', import.meta.url).href,
  armorPickup: new URL('../../../../art/audio/field-batch/pickup.armor-C.wav', import.meta.url).href,
  ammoPickup: new URL('../../../../art/audio/field-batch/pickup.ammo-C.wav', import.meta.url).href,
  healthPickup: new URL('../../../../art/audio/clink-batch/pickup.health-A.wav', import.meta.url).href,
  playerImpact: new URL('../../../../art/audio/material-batch/player.hurt.impact-C.wav', import.meta.url).href,
  hitConfirm: new URL('../../../../art/audio/material-batch/confirm.hit-A.wav', import.meta.url).href,
  creatureDownA: new URL('../../../../art/audio/organic-batch/enemy.burst.biological-A.wav', import.meta.url).href,
  creatureDownB: new URL('../../../../art/audio/organic-batch/enemy.burst.biological-B.wav', import.meta.url).href,
  creatureDownC: new URL('../../../../art/audio/organic-batch/enemy.burst.biological-C.wav', import.meta.url).href,
  crawlerWarning: new URL('../../../../art/audio/energy-batch/crawler.fuse-B.wav', import.meta.url).href,
  crawlerBurst: new URL('../../../../art/audio/energy-batch/crawler.blast-B.wav', import.meta.url).href,
  walkerStep: new URL('../../../../art/audio/energy-batch/walker.step-A.wav', import.meta.url).href,
  crawlerStepB: new URL('../../../../art/audio/signal-batch/crawler.step-B.wav', import.meta.url).href,
  spiderStep: new URL('../../../../art/audio/synth-batch/spider.step-B.wav', import.meta.url).href,
  crawlerStepC: new URL('../../../../art/audio/signal-batch/crawler.step-C.wav', import.meta.url).href,
  deathOnset: new URL('../../../../art/audio/signal-batch/death.snap-A.wav', import.meta.url).href,
  respawn: new URL('../../../../art/audio/shape-batch/respawn.form-C.wav', import.meta.url).href,
  playerDerez: new URL('../../../../art/audio/energy-batch/death.derez-A.wav', import.meta.url).href,
  packetFire: new URL('../../../../art/audio/first-pass/packet.fire.wav', import.meta.url).href,
  packetFlight: new URL('../../../../art/audio/first-pass/packet.flight.v5.wav', import.meta.url).href,
  packetImpact: new URL('../../../../art/audio/first-pass/packet.impact.wav', import.meta.url).href,
  bufferFire: new URL('../../../../art/audio/first-pass/buffer.fire.v2.wav', import.meta.url).href,
  bufferFlight: new URL('../../../../art/audio/first-pass/buffer.flight.v8.wav', import.meta.url).href,
  bufferImpact: new URL('../../../../art/audio/first-pass/buffer.impact.v2.wav', import.meta.url).href,
};

type Sample = keyof typeof samples;
const creatureDownSamples = ['creatureDownA', 'creatureDownB', 'creatureDownC'] as const;
const organicFallSamples = ['organicFallA', 'organicFallB', 'organicFallC'] as const;
export type ProjectileSound = 'packet' | 'buffer';
export type FlightSound = ProjectileSound | 'ember';
export type HoverKind = 'drone' | 'crimson';
type Loop = { source: AudioBufferSourceNode; gain: GainNode; level: number };
type Spatial = { gain: GainNode; filter: BiquadFilterNode; pan: StereoPannerNode; darkHz?: number };
type Flight = { kind: FlightSound; at: Vec3Like; loop?: Loop; spatial?: Spatial };
type Hover = { kind: HoverKind; at: Vec3Like; loop?: Loop; spatial?: Spatial };

export type SfxName = 'shoot' | 'heavy' | 'melee' | 'explode' | 'pickup' | 'zap' | 'ricochet';

type Vec3Like = { x: number; y: number; z: number };

/** Distance falloff for positional sounds (`play(name, at)`). Live: MCP `tuning_set { sfx }`. */
export const sfxTuning = {
  /** Full volume within this distance (m). */
  refDistance: 6,
  /** Inverse-distance rolloff past refDistance: gain = ref / (ref + rolloff * (d - ref)). */
  rolloff: 1.2,
  /** Silent beyond this (m); fades out from fadeStart × maxDistance to maxDistance. */
  maxDistance: 80,
  fadeStart: 0.6,
  /** Low-pass cutoff at maxDistance (Hz); far sounds get muffled, near ones are unfiltered. */
  farCutoff: 900,
  /** Stereo pan strength (0 = mono, 1 = hard left/right for sounds directly to the side). */
  pan: 0.7,
};

export class Sfx {
  private ctx?: AudioContext;
  private master?: GainNode;
  private _volume = 0.25;
  private _muted = false;
  private readonly buffers = new Map<Sample, AudioBuffer>();
  private readonly loading = new Set<Sample>();
  private readonly beds = new Map<'hover' | 'breeze' | 'moverRun' | 'catwalkDrop' | 'leakStream', Loop>();
  private readonly flights = new Map<object, Flight>();
  private readonly hovers = new Map<string, Hover>();
  private leakPatchLoop?: { loop: Loop; spatial: Spatial };
  private nextCreatureDownSample = 0;
  private crawlerStepFlip = false;
  private lastCrawlerStep = -1;
  private mechanicalFallC = true; // start the mechanical-fall alternation on C

  /** Master volume (settings). */
  get volume() {
    return this._volume;
  }
  set volume(v: number) {
    this._volume = v;
    this.muted = this._muted; // re-apply the gain
  }

  /** Muted by the host page (OpenGame's mute button). */
  get muted() {
    return this._muted;
  }
  set muted(m: boolean) {
    this._muted = m;
    if (this.master) this.master.gain.value = m ? 0 : this.volume;
  }
  /** Listener (player head) and facing, set each frame by `setListener`. */
  private readonly ear = { x: 0, y: 0, z: 0 };
  private readonly right = { x: 1, y: 0, z: 0 };

  /** Where positional sounds are heard from: `pos` (the player's head) facing `forward` (the camera). */
  setListener(pos: Vec3Like, forward: Vec3Like) {
    this.ear.x = pos.x;
    this.ear.y = pos.y;
    this.ear.z = pos.z;
    // right = forward × up, flattened so looking up/down doesn't swap channels
    const len = Math.hypot(forward.x, forward.z);
    if (len > 1e-4) {
      this.right.x = -forward.z / len;
      this.right.z = forward.x / len;
    }
  }

  private distance(at: Vec3Like) {
    return Math.hypot(at.x - this.ear.x, at.y - this.ear.y, at.z - this.ear.z);
  }

  private makeSpatial(ctx: AudioContext, at: Vec3Like, darkHz = 0): Spatial {
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    const pan = ctx.createStereoPanner();
    gain.connect(filter).connect(pan).connect(this.master!);
    const spatial: Spatial = { gain, filter, pan, darkHz };
    this.positionSpatial(spatial, at);
    return spatial;
  }

  private disconnectSpatial({ gain, filter, pan }: Spatial) {
    gain.disconnect();
    filter.disconnect();
    pan.disconnect();
  }

  private positionSpatial(spatial: Spatial, at: Vec3Like, smooth = false) {
    const t = sfxTuning;
    const dx = at.x - this.ear.x, dz = at.z - this.ear.z;
    const d = this.distance(at);
    let gain = d <= t.refDistance ? 1 : t.refDistance / (t.refDistance + t.rolloff * (d - t.refDistance));
    const fade0 = t.maxDistance * t.fadeStart;
    if (d >= t.maxDistance) gain = 0;
    else if (d > fade0) {
      const k = (d - fade0) / (t.maxDistance - fade0);
      gain *= 1 - k * k * (3 - 2 * k);
    }
    const ctx = this.ctx!;
    const near = Math.min(20000, ctx.sampleRate / 2);
    let cutoff = near * Math.pow(t.farCutoff / near, Math.min(1, d / t.maxDistance));
    if (spatial.darkHz) cutoff = Math.min(cutoff, spatial.darkHz);
    const pan = d > 0.5 ? ((dx * this.right.x + dz * this.right.z) / d) * t.pan : 0;
    if (smooth) {
      spatial.gain.gain.setTargetAtTime(gain, ctx.currentTime, .02);
      spatial.filter.frequency.setTargetAtTime(cutoff, ctx.currentTime, .02);
      spatial.pan.pan.setTargetAtTime(pan, ctx.currentTime, .02);
    } else {
      spatial.gain.gain.value = gain;
      spatial.filter.frequency.value = cutoff;
      spatial.pan.pan.value = pan;
    }
  }

  private output(ctx: AudioContext, at?: Vec3Like): AudioNode | null {
    if (!at) return this.master!;
    if (this.distance(at) >= sfxTuning.maxDistance) return null;
    return this.makeSpatial(ctx, at).gain;
  }

  /** Browsers only allow audio after a user gesture; call from an input handler. */
  unlock() {
    if (!this.ctx) {
      try {
        this.ctx = new AudioContext();
        this.master = this.ctx.createGain();
        this.master.gain.value = this._muted ? 0 : this.volume;
        this.master.connect(this.ctx.destination);
      } catch {
        return;
      }
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    for (const key of Object.keys(samples) as Sample[]) {
      if (!this.buffers.has(key) && !this.loading.has(key)) void this.loadSample(this.ctx, key);
    }
  }

  private async loadSample(ctx: AudioContext, key: Sample) {
    this.loading.add(key);
    try {
      const response = await fetch(samples[key]);
      if (!response.ok) throw new Error('HTTP ' + response.status);
      this.buffers.set(key, await ctx.decodeAudioData(await response.arrayBuffer()));
    } catch (error) {
      console.warn('[audio] Could not load ' + key, error);
    } finally {
      this.loading.delete(key);
    }
  }

  private startSample(key: Sample, output: AudioNode, level: number, repeat: boolean, rate = 1): Loop | undefined {
    const ctx = this.ctx;
    const buffer = this.buffers.get(key);
    if (!ctx || ctx.state !== 'running' || !buffer) return;
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = buffer;
    source.loop = repeat;
    source.playbackRate.value = rate;
    gain.gain.value = repeat ? 0 : level;
    source.connect(gain).connect(output);
    source.addEventListener('ended', () => {
      source.disconnect();
      gain.disconnect();
    }, { once: true });
    source.start();
    const loop = { source, gain, level: repeat ? 0 : level };
    if (repeat) this.setLoopGain(loop, level);
    return loop;
  }

  private setLoopGain(loop: Loop, level: number) {
    if (level !== 0 && Math.abs(level - loop.level) < .01) return;
    loop.level = level;
    loop.gain.gain.setTargetAtTime(level, this.ctx!.currentTime, .025);
  }

  private stopLoop(loop: Loop) {
    this.setLoopGain(loop, 0);
    loop.source.stop(this.ctx!.currentTime + .12);
  }

  /** Player-local beds, controlled by ramp contact and horizontal speed. */
  setMovement(hover: number, breeze: number) {
    this.setBed('hover', hover * 0.5);
    this.setBed('breeze', breeze);
  }

  /** Gentle moving-mover drive loop (silent while movers dwell at stops). */
  setMoverMoving(active: boolean) {
    this.setBed('moverRun', active ? .42 : 0);
  }

  /** Garbage Collection catwalk-drop motor loop: approved shale-batch take B. */
  setCatwalkDrop(active: boolean) {
    this.setBed('catwalkDrop', active ? .5 : 0);
  }

  /** Memory Leak firing loop: approved gator-batch wobble bass growl take B. */
  setLeakStream(active: boolean) {
    this.setBed('leakStream', active ? .55 : 0);
  }

  /** Memory Leak ground-patch corrosion loop: approved slate-batch take B, nearest active patch only. */
  setLeakPatch(target: { at: Vec3Like; level: number } | null) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || !this.master) return;
    if (!target || target.level <= .005 || this.distance(target.at) >= sfxTuning.maxDistance) {
      this.stopLeakPatch();
      return;
    }
    if (!this.buffers.has('leakPatch')) return;
    const level = target.level * .9;
    if (this.leakPatchLoop) {
      this.positionSpatial(this.leakPatchLoop.spatial, target.at, true);
      this.setLoopGain(this.leakPatchLoop.loop, level);
      return;
    }
    const spatial = this.makeSpatial(ctx, target.at);
    const loop = this.startSample('leakPatch', spatial.gain, level, true);
    if (!loop) {
      this.disconnectSpatial(spatial);
      return;
    }
    loop.source.addEventListener('ended', () => this.disconnectSpatial(spatial), { once: true });
    this.leakPatchLoop = { loop, spatial };
  }

  private stopLeakPatch() {
    const entry = this.leakPatchLoop;
    if (!entry) return;
    this.leakPatchLoop = undefined;
    this.stopLoop(entry.loop);
  }

  private setBed(key: 'hover' | 'breeze' | 'moverRun' | 'catwalkDrop' | 'leakStream', level: number) {
    if (!this.master) return;
    const loop = this.beds.get(key);
    if (level <= .005) {
      if (loop) this.stopLoop(loop);
      this.beds.delete(key);
    } else if (loop) {
      this.setLoopGain(loop, level);
    } else {
      const started = this.startSample(key, this.master, level, true);
      if (started) this.beds.set(key, started);
    }
  }

  playFootstep(speed: number, crouched: boolean, inWater: boolean) {
    if (!this.master) return;
    // Sit under weapons and movement beds (~5 dB below the first pass): a tactile
    // underfoot tap, not a beat. Slight pitch/level jitter keeps repeats from ticking.
    const level = (crouched ? 0.20 : 0.28 + 0.14 * Math.min(speed / 10, 1)) * (0.94 + Math.random() * 0.12);
    const rate = 0.975 + Math.random() * 0.05;
    const sound = !inWater ? 'footstep' : crouched || speed < 6 ? 'waterWalk' : 'waterRun';
    this.startSample(sound, this.master, level, false, rate);
  }

  playJump() {
    if (this.master) this.startSample('footstep', this.master, .61, false);
  }

  playLanding(descent: number) {
    if (!this.master) return;
    // A normal ground jump (~8.4 m/s fall) lands on a firm, slightly heavier boot step;
    // real drops keep the heavier soft-landing impact.
    if (descent < 11) {
      const weight = Math.min(descent / 8.4, 1);
      this.startSample('footstep', this.master, 0.36 + 0.28 * weight, false, 1 - 0.08 * weight);
      return;
    }
    this.startSample('landing', this.master, .48 + .28 * Math.min(descent / 8, 1), false);
  }

  playSwitch() {
    if (this.master) this.startSample('switchPress', this.master, .68, false);
  }

  /** Fast hard landing onto a surf ramp: the saved Low Health Warning B pulse. */
  playSurfImpact() {
    if (this.master) this.startSample('surfImpact', this.master, .78, false);
  }

  /** Jump pad launch: hush-batch Surf Ramp Speed Boost C repurposed as the jump pad sound. */
  playPadLaunch() {
    if (this.master) this.startSample('padLaunch', this.master, .78, false);
  }

  /** Surf ramp boost / accel zone: approved velvet-batch Surf Ramp Speed Boost take A. */
  playBoostEnter() {
    if (this.master) this.startSample('boostEnter', this.master, .8, false);
  }

  /** Armor absorbed a hit: approved blast-batch take A. */
  playArmorHit() {
    if (this.master) this.startSample('armorHit', this.master, .74, false);
  }

  /** Brute Force 15-shard volley fire: approved vial-batch take B. */
  playShardFire() {
    if (this.master) this.startSample('shardFire', this.master, .78, false);
  }

  /** Brute Force crystal shards shatter on contact: approved blast-batch take C. */
  playShardImpact(at: Vec3Like) {
    this.playWorldSample('shardImpact', at, .85);
  }

  /** Brute Force shard skips off a surface: approved clink-batch take A. */
  playShardSkip(at: Vec3Like) {
    this.playWorldSample('shardSkip', at, .8, .95 + Math.random() * .1);
  }

  /** Organic enemy piece lands on the floor: approved clink-batch takes A/B/C, randomized with slight pitch variation. */
  playOrganicFall(at: Vec3Like) {
    const index = Math.floor(Math.random() * organicFallSamples.length);
    this.playWorldSample(organicFallSamples[index], at, .82, .93 + Math.random() * .14);
  }

  /** Disintegrator bolt launch: approved crisp-batch take B. */
  playAmberFire() {
    if (this.master) this.startSample('amberFire', this.master, .72, false);
  }

  /** Disintegrator bolt hit: approved clink-batch take B. */
  playAmberImpact(at: Vec3Like) {
    this.playWorldSample('amberImpact', at, .85);
  }

  /** Memory Leak new ground patch: approved acid-batch splat take A. */
  playLeakSplat(at: Vec3Like) {
    this.playWorldSample('leakSplat', at, .85);
  }

  /** Water entry splash: approved gator-batch water.enter take A, louder with faster entry. */
  playWaterEnter(intensity = 1) {
    if (this.master) this.startSample('waterEnter', this.master, .55 + .3 * Math.min(1, Math.max(0, intensity)), false);
  }

  /** Hard airborne collision with the hub's force field: saved Low Health Warning shape-batch take B. */
  playHubShieldHit() {
    if (this.master) this.startSample('hubShieldHit', this.master, .82, false);
  }

  /** Spider aiming/tracking sequence: Low Health Warning tone-batch take A. */
  playSpiderTrack(at: Vec3Like) {
    this.playWorldSample('spiderTrack', at, .9);
  }

  /** Garbage Collection bowl shatters: approved rumble-batch bowl.shatter take A. */
  playBowlShatter() {
    if (this.master) this.startSample('bowlShatter', this.master, 1.5, false);
  }

  /** Garbage Collection bowl drains: approved rumble-batch bowl.drain take B, layered under the shatter. */
  playBowlDrain() {
    if (this.master) this.startSample('bowlDrain', this.master, 1.05, false);
  }

  /** Distant industrial press stroke in the Garbage Collection backdrop: approved slate-batch take C. */
  playPressDistant() {
    if (this.master) this.startSample('pressDistant', this.master, .58, false);
  }

  /** Kill Process / spider rail fire: approved melt-batch take B. */
  playRailFire(at?: Vec3Like) {
    if (at) this.playWorldSample('railFire', at, .9);
    else if (this.master) this.startSample('railFire', this.master, .82, false);
  }

  /** Kill Process / spider rail impact: approved sear-batch take A (hit + lingering sizzle). */
  playRailImpact(at: Vec3Like) {
    this.playWorldSample('railImpact', at, .85);
  }

  /** Emberclaw beam fire: approved melt-batch take C, a spatial loop. Returns a stop function. */
  playEmberBeam(at: Vec3Like) {
    const sample = this.playWorldSample('emberBeam', at, .9, 1, true);
    return sample ? () => this.stopLoop(sample) : undefined;
  }

  /** Emberclaw beam melt: approved sear-batch take B, a subtle spatial loop. Returns a stop function. */
  playEmberMelt(at: Vec3Like) {
    const sample = this.playWorldSample('emberMelt', at, .85, 1, true);
    return sample ? () => this.stopLoop(sample) : undefined;
  }

  /** Emberclaw wake: approved melt-batch take A. */
  playEmberWake(at: Vec3Like) {
    this.playWorldSample('emberWake', at, .95);
  }

  /** Emberclaw defeat: approved roar-batch take A. */
  playEmberDefeat(at: Vec3Like) {
    this.playWorldSample('emberDefeat', at, .95);
  }

  /** Emberclaw shell plate breaks: approved slate-batch ember.armor idea 1 take A. */
  playEmberArmor(at: Vec3Like) {
    this.playWorldSample('emberArmor', at, .95);
  }

  /** Mechanical enemy piece landing: approved sear takes B and C alternate at half volume, slight pitch variation. */
  playMechanicalFall(at: Vec3Like) {
    const key = this.mechanicalFallC ? 'mechanicalFallC' : 'mechanicalFallB';
    this.mechanicalFallC = !this.mechanicalFallC;
    this.playWorldSample(key, at, .42, .94 + Math.random() * .12);
  }

  /** Enemy breakup scatter/fizzle: approved shale-batch take A, once per breakup (no per-piece playback). */
  playEnemyDebris(at: Vec3Like) {
    this.playWorldSample('enemyDebris', at, .78, .97 + Math.random() * .06);
  }

  playTeleport() {
    // The pass take is very quiet (peak ~0.20); lift it to sit level with pickups and doors.
    if (this.master) this.startSample('teleport', this.master, 2.2, false);
  }

  playTerminal() {
    if (this.master) this.startSample('terminal', this.master, .72, false);
  }

  playWeaponPickup() {
    if (this.master) this.startSample('weaponPickup', this.master, .72, false);
  }

  /** Equip, swap, draw or holster: approved roar-batch Weapon Equip A. */
  playWeaponDraw() {
    if (this.master) this.startSample('weaponDraw', this.master, .8, false);
  }

  playArmorPickup() {
    if (this.master) this.startSample('armorPickup', this.master, .78, false);
  }

  playAmmoPickup() {
    if (this.master) this.startSample('ammoPickup', this.master, .74, false);
  }

  /** Health vial pickup: clink-batch take A was adopted as the final health pickup sound. */
  playHealthPickup() {
    if (this.master) this.startSample('healthPickup', this.master, .76, false);
  }

  /** Trigger pulled with no ammo left, right before the automatic switch. */
  playEmpty() {
    if (this.master) this.startSample('weaponEmpty', this.master, .72, false);
  }

  playPlayerImpact(self: boolean) {
    if (this.master) this.startSample('playerImpact', this.master, self ? .34 : .67, false);
  }

  playHitConfirm() {
    if (this.master) this.startSample('hitConfirm', this.master, .72, false);
  }

  playEnemyAlert(at: Vec3Like) {
    this.playWorldSample('enemyAlert', at, .82);
  }

  playMachineWarning(at: Vec3Like) {
    this.playWorldSample('machineWarning', at, .85);
  }

  playCreatureDown(at: Vec3Like) {
    for (let i = 0; i < creatureDownSamples.length; i++) {
      const index = (this.nextCreatureDownSample + i) % creatureDownSamples.length;
      if (this.playWorldSample(creatureDownSamples[index], at, .9)) {
        this.nextCreatureDownSample = (index + 1) % creatureDownSamples.length;
        return;
      }
    }
  }

  playCrawlerWarning(at: Vec3Like) {
    const sample = this.playWorldSample('crawlerWarning', at, .9, 1.26);
    return sample ? () => this.stopLoop(sample) : undefined;
  }

  playCrawlerBurst(at: Vec3Like) {
    this.playWorldSample('crawlerBurst', at, 1);
  }

  playWalkerStep(at: Vec3Like) {
    this.playWorldSample('walkerStep', at, .55);
  }

  /** Spider footfall: approved cleaned synth-batch take B, light and dainty with slight pitch variation. */
  playSpiderStep(at: Vec3Like) {
    this.playWorldSample('spiderStep', at, .8, .95 + Math.random() * .1);
  }

  /** Bit Crawler footfall: alternates the two approved takes, slightly detuned, at most one per 40 ms for a swarm. */
  playCrawlerStep(at: Vec3Like) {
    const now = this.ctx?.currentTime ?? 0;
    if (now - this.lastCrawlerStep < .04) return;
    this.crawlerStepFlip = !this.crawlerStepFlip;
    const rate = .94 + Math.random() * .12;
    if (this.playWorldSample(this.crawlerStepFlip ? 'crawlerStepB' : 'crawlerStepC', at, .5, rate)) this.lastCrawlerStep = now;
  }

  /** The instant the death pose begins, before the dissolve. */
  playDeathOnset() {
    if (this.master) this.startSample('deathOnset', this.master, .8, false);
  }

  /** Player rematerializes at a checkpoint or spawn (not on initial load). */
  playRespawn() {
    if (this.master) this.startSample('respawn', this.master, .78, false);
  }

  playPlayerDerez() {
    if (!this.master) return;
    const sample = this.startSample('playerDerez', this.master, .76, false);
    return sample ? () => this.stopLoop(sample) : undefined;
  }

  playDoorClose(at: Vec3Like) {
    this.playWorldSample('doorClose', at, .85);
  }

  playDoorOpen(at: Vec3Like) {
    const sample = this.playWorldSample('doorOpen', at, .75);
    return sample ? () => this.stopLoop(sample) : undefined;
  }

  private playWorldSample(key: Sample, at: Vec3Like, gain: number, rate = 1, repeat = false) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || !this.buffers.has(key) || this.distance(at) >= sfxTuning.maxDistance) return;
    const spatial = this.makeSpatial(ctx, at);
    const sample = this.startSample(key, spatial.gain, gain, repeat, rate);
    if (sample) sample.source.addEventListener('ended', () => this.disconnectSpatial(spatial), { once: true });
    else this.disconnectSpatial(spatial);
    return sample;
  }

  playProjectile(kind: ProjectileSound, phase: 'Fire' | 'Impact', at?: Vec3Like) {
    const ctx = this.ctx;
    if (!ctx || !this.master || ctx.state !== 'running') return;
    const key = kind + phase as Sample;
    if (!this.buffers.has(key)) {
      this.play(phase === 'Impact' ? 'explode' : kind === 'packet' ? 'heavy' : 'shoot', at);
      return;
    }
    if (at && this.distance(at) >= sfxTuning.maxDistance) return;
    const spatial = at ? this.makeSpatial(ctx, at) : undefined;
    const level = phase === 'Impact' ? .85 : at ? .72 : 1.2;
    const sample = this.startSample(key, spatial?.gain ?? this.master, level, false);
    if (sample && spatial) sample.source.addEventListener('ended', () => this.disconnectSpatial(spatial), { once: true });
  }

  /** Positions are owned and updated by the corresponding projectiles. */
  trackProjectile(id: object, kind: FlightSound, at: Vec3Like) {
    this.flights.set(id, { kind, at });
  }

  forgetProjectile(id: object) {
    const flight = this.flights.get(id);
    if (!flight) return;
    this.stopFlight(flight);
    this.flights.delete(id);
  }

  private stopFlight(flight: Flight) {
    if (flight.loop) this.stopLoop(flight.loop);
    flight.loop = undefined;
    flight.spatial = undefined;
  }

  /** Limit overlapping flight loops to the closest threats in each family. */
  updateFlights(active: boolean) {
    const ctx = this.ctx;
    if (!active || !ctx || ctx.state !== 'running') {
      for (const flight of this.flights.values()) this.stopFlight(flight);
      return;
    }
    if (!this.flights.size) return;
    const closest = [...this.flights.values()]
      .map(flight => ({ flight, distance: this.distance(flight.at) }))
      .filter(entry => entry.distance < Math.min(sfxTuning.maxDistance, 40))
      .sort((a, b) => a.distance - b.distance);
    const audible = new Set<Flight>();
    let packets = 0;
    let orbs = 0;
    let embers = 0;
    for (const { flight, distance } of closest) {
      if (flight.kind === 'packet') {
        if (packets >= 2) continue;
        packets++;
      } else if (flight.kind === 'buffer') {
        if (orbs >= 3) continue;
        orbs++;
      } else {
        if (embers >= 2) continue;
        embers++;
      }
      audible.add(flight);
      if (flight.spatial) {
        this.positionSpatial(flight.spatial, flight.at, true);
        this.setLoopGain(flight.loop!, this.flightGain(flight.kind, distance));
        continue;
      }
      const key = flight.kind === 'packet' ? 'packetFlight' : flight.kind === 'buffer' ? 'bufferFlight' : 'emberFlight';
      if (!this.buffers.has(key)) continue;
      const spatial = this.makeSpatial(ctx, flight.at);
      const loop = this.startSample(key, spatial.gain, this.flightGain(flight.kind, distance), true);
      if (!loop) {
        this.disconnectSpatial(spatial);
        continue;
      }
      loop.source.addEventListener('ended', () => this.disconnectSpatial(spatial), { once: true });
      flight.spatial = spatial;
      flight.loop = loop;
    }
    for (const flight of this.flights.values()) {
      if (!audible.has(flight)) this.stopFlight(flight);
    }
  }

  private flightGain(kind: FlightSound, distance: number) {
    if (kind === 'ember') return .85 * (1 - Math.max(0, (distance - 30) / 10));
    // The approved Buffer flight WAV already includes its 25% gain.
    return (kind === 'packet' ? .65 : 1) * (1 - Math.max(0, (distance - 28) / 12));
  }

  /** Live flying drone sources (EnemySystem reports them each tick); positions are read by reference. */
  setHoverSources(sources: Iterable<{ id: string; kind: HoverKind; at: Vec3Like }>) {
    const seen = new Set<string>();
    for (const s of sources) {
      seen.add(s.id);
      const cur = this.hovers.get(s.id);
      if (cur) {
        cur.kind = s.kind;
        cur.at = s.at;
      } else this.hovers.set(s.id, { kind: s.kind, at: s.at });
    }
    for (const [id, h] of [...this.hovers]) {
      if (seen.has(id)) continue;
      this.stopHover(h);
      this.hovers.delete(id);
    }
  }

  private stopHover(h: Hover) {
    if (h.loop) this.stopLoop(h.loop);
    h.loop = undefined;
    h.spatial = undefined;
  }

  private hoverGain(kind: HoverKind, distance: number) {
    return (kind === 'drone' ? .65 : .55) * (1 - Math.max(0, (distance - 22) / 8));
  }

  /** Drone hover loops: closest flying drones only; crimson uses a darker, lower layer. */
  updateHoverLoops(active: boolean) {
    const ctx = this.ctx;
    if (!active || !ctx || ctx.state !== 'running') {
      for (const h of this.hovers.values()) this.stopHover(h);
      return;
    }
    if (!this.hovers.size) return;
    const closest = [...this.hovers.values()]
      .map(h => ({ h, distance: this.distance(h.at) }))
      .filter(entry => entry.distance < Math.min(sfxTuning.maxDistance, 30))
      .sort((a, b) => a.distance - b.distance);
    const audible = new Set<Hover>();
    let drones = 0;
    let crimsons = 0;
    for (const { h, distance } of closest) {
      if (h.kind === 'drone') {
        if (drones >= 2) continue;
        drones++;
      } else {
        if (crimsons >= 1) continue;
        crimsons++;
      }
      audible.add(h);
      if (h.spatial) {
        this.positionSpatial(h.spatial, h.at, true);
        this.setLoopGain(h.loop!, this.hoverGain(h.kind, distance));
        continue;
      }
      if (!this.buffers.has('droneHover')) continue;
      const crimson = h.kind === 'crimson';
      const spatial = this.makeSpatial(ctx, h.at, crimson ? 600 : 0);
      const loop = this.startSample('droneHover', spatial.gain, this.hoverGain(h.kind, distance), true, crimson ? .8 : 1);
      if (!loop) {
        this.disconnectSpatial(spatial);
        continue;
      }
      loop.source.addEventListener('ended', () => this.disconnectSpatial(spatial), { once: true });
      h.spatial = spatial;
      h.loop = loop;
    }
    for (const h of this.hovers.values()) {
      if (!audible.has(h)) this.stopHover(h);
    }
  }

  stopMovement() {
    this.setMovement(0, 0);
    this.updateFlights(false);
    this.updateHoverLoops(false);
    this.stopLeakPatch();
  }

  /** Play a sound. With `at` (world position) it falls off with distance from the listener; without, it's heard as-is (player sounds). */
  play(name: SfxName, at?: Vec3Like) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || !this.master) return;
    const out = this.output(ctx, at);
    if (!out) return;
    const t = ctx.currentTime;
    const tone = (type: OscillatorType, f0: number, f1: number, dur: number, gain: number) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(f1, 1), t + dur);
      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(out);
      o.start(t);
      o.stop(t + dur);
    };
    const noise = (dur: number, gain: number, cutoff: number) => {
      const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * dur), ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = cutoff;
      const g = ctx.createGain();
      g.gain.value = gain;
      src.connect(f).connect(g).connect(out);
      src.start(t);
    };
    switch (name) {
      case 'shoot': tone('square', 900, 300, 0.05, 0.15); break;
      case 'heavy': noise(0.25, 0.6, 1200); tone('sawtooth', 220, 60, 0.2, 0.2); break;
      case 'melee': noise(0.12, 0.5, 3000); break;
      case 'explode': noise(0.5, 0.9, 600); tone('sine', 120, 40, 0.4, 0.5); break;
      case 'pickup': tone('triangle', 600, 1200, 0.12, 0.25); break;
      case 'zap': tone('sawtooth', 2000, 800, 0.06, 0.08); break;
      // A shard skipping off a wall: a short bright tick that falls away
      case 'ricochet': tone('triangle', 2600, 1300, 0.07, 0.1); noise(0.03, 0.08, 6000); break;
    }
  }
}
