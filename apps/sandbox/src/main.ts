// Movement sandbox: three.js WebGPURenderer + Box3D WASM + a zone loaded from content/zones.
// In dev builds it connects to the MCP server (packages/mcp-server) so agents can inspect and edit it live.

import * as THREE from 'three/webgpu';
import { BodyType, Physics, type Vec3 } from '@game/box3d-wasm';
import { DevBridge, ZoneRuntime, parseZone } from '@game/engine';
import { PadSystem, Player, ThirdPersonCamera, cameraTuning, capsule, tuning, type Input } from '@game/game';
import type { Editor } from '@game/editor';

const TICK = 1 / 120;
const hud = document.getElementById('hud')!;
const params = new URLSearchParams(location.search);
const zoneId = params.get('zone') ?? 'movement-test';

async function fetchZone(id: string) {
  const res = await fetch(`zones/${id}/zone.json`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`zone "${id}" not found (${res.status})`);
  return parseZone(await res.json());
}

async function main() {
  // Dev tooling, created at the end of main(); declared first because the render loop reads them.
  let editor: Editor | undefined;
  let bridge: DevBridge | undefined;

  // ---------- renderer / scene ----------
  const renderer = new THREE.WebGPURenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  document.body.prepend(renderer.domElement);
  await renderer.init();
  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x05060a);
  scene.fog = new THREE.Fog(0x05060a, 60, 220);
  const camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.05, 500);
  scene.add(new THREE.HemisphereLight(0x6688ff, 0x110022, 1.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.5);
  sun.position.set(30, 60, 20);
  scene.add(sun);
  const grid = new THREE.GridHelper(400, 200, 0x00ffff, 0x103040);
  grid.position.y = 0.01;
  scene.add(grid);

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });

  // ---------- physics + zone ----------
  const t0 = performance.now();
  const physics = await Physics.create({ x: 0, y: -tuning.gravity, z: 0 });
  const wasmMs = performance.now() - t0;

  let zone = new ZoneRuntime(scene, physics, await fetchZone(zoneId), tuning.gravity);

  // ---------- player ----------
  const player = new Player(physics, (shape) => (zone.surfaceOf(shape)?.surface === 'skate' ? 0 : 1));
  const pads = new PadSystem(() => zone, () => tuning.gravity);
  const rig = new ThirdPersonCamera(camera, physics);
  let deaths = 0;
  const flash = document.getElementById('flash')!;
  /** Player died (kill plane): respawn with a short flash. */
  const die = () => {
    deaths++;
    respawn();
    flash.textContent = 'you fell';
    flash.classList.remove('show');
    void flash.offsetWidth; // restart the CSS animation
    flash.classList.add('show');
  };
  const respawn = () => {
    const s = zone.spawnPoint();
    player.teleport(s.position);
    rig.yaw = s.yaw;
  };
  respawn();
  const playerMesh = new THREE.Mesh(
    new THREE.CapsuleGeometry(capsule.radius, capsule.c2.y - capsule.c1.y, 6, 12),
    new THREE.MeshStandardMaterial({ color: 0x222233, emissive: 0x00ffff, emissiveIntensity: 0.6 }),
  );
  scene.add(playerMesh);

  // Runtime-only boxes (RMB), not part of the zone file
  const thrown: { body: number; mesh: THREE.Mesh }[] = [];
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const boxMat = new THREE.MeshStandardMaterial({ color: 0x101018, emissive: 0xff8800, emissiveIntensity: 0.4 });
  function throwBox(p: Vec3, v: Vec3) {
    const body = physics.createBody(BodyType.Dynamic, p);
    physics.addBox(body, { x: 0.5, y: 0.5, z: 0.5 });
    physics.setLinearVelocity(body, v);
    const mesh = new THREE.Mesh(boxGeo, boxMat);
    scene.add(mesh);
    thrown.push({ body, mesh });
    thrownReader?.dispose();
    thrownReader = physics.createTransformReader(thrown.map((t) => t.body));
  }
  let thrownReader: ReturnType<Physics['createTransformReader']> | undefined;

  // ---------- input ----------
  const keys = new Set<string>();
  let scripted: Partial<Input> | null = null;
  addEventListener('keydown', (e) => {
    if (editor?.active) return;
    keys.add(e.code);
    if (e.code === 'KeyR') respawn();
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  const canvas = renderer.domElement;
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('mousedown', (e) => {
    if (editor?.active) return;
    if (document.pointerLockElement !== canvas) return void canvas.requestPointerLock();
    if (e.button === 0) fireRocket();
    if (e.button === 2) {
      const dir = camera.getWorldDirection(new THREE.Vector3());
      const p = camera.position.clone().addScaledVector(dir, 3);
      throwBox(p, { x: dir.x * 15, y: dir.y * 15, z: dir.z * 15 });
    }
  });
  addEventListener('mousemove', (e) => {
    if (document.pointerLockElement === canvas && !editor?.active) rig.look(e.movementX, e.movementY);
  });

  function readInput(): Input {
    if (scripted) return { forward: 0, right: 0, jump: false, yaw: rig.yaw, ...scripted };
    return {
      forward: (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0),
      right: (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0),
      jump: keys.has('Space'),
      yaw: rig.yaw,
    };
  }

  // ---------- rockets (instant for now: ray → explosion + self knockback) ----------
  const blasts: { mesh: THREE.Mesh; life: number }[] = [];
  const rocketTuning = {
    /** Looking further down than this (degrees) fires straight down from the character: clean rocket jumps. */
    downAimPitch: -60,
    muzzleHeight: 1.3,
    range: 300,
    radius: 4,
    knockback: 14,
    lift: 4,
  };

  /** Returns the explosion point, or null if nothing was hit. */
  function fireRocket(): THREE.Vector3 | null {
    const t = rocketTuning;
    const muzzle = new THREE.Vector3(player.position.x, player.position.y + t.muzzleHeight, player.position.z);
    const camDir = camera.getWorldDirection(new THREE.Vector3());
    let dir: THREE.Vector3;
    if (rig.pitch <= THREE.MathUtils.degToRad(t.downAimPitch)) {
      // Looking down: straight down from the character, not toward the (offset) crosshair
      dir = new THREE.Vector3(0, -1, 0);
    } else {
      // Aim at what's under the crosshair, fire from the muzzle. Start the aim ray level with the
      // character so things between the over-the-shoulder camera and the player are ignored.
      const skip = Math.max(0, muzzle.clone().sub(camera.position).dot(camDir));
      const aimFrom = camera.position.clone().addScaledVector(camDir, skip);
      const aim = physics.raycast(aimFrom, { x: camDir.x * t.range, y: camDir.y * t.range, z: camDir.z * t.range });
      const target = aim ? new THREE.Vector3(aim.point.x, aim.point.y, aim.point.z) : aimFrom.clone().addScaledVector(camDir, t.range);
      dir = target.sub(muzzle).normalize();
    }
    const hit = physics.raycast(muzzle, { x: dir.x * t.range, y: dir.y * t.range, z: dir.z * t.range });
    if (!hit) return null;
    const p = new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z);
    physics.explode(p, t.radius, 1, 20);
    const center = new THREE.Vector3(player.position.x, player.position.y + 0.9, player.position.z);
    const away = center.sub(p);
    const d = away.length();
    if (d < t.radius) {
      const k = 1 - d / t.radius;
      away.normalize().multiplyScalar(t.knockback * k);
      player.velocity.x += away.x;
      player.velocity.y += away.y + t.lift * k;
      player.velocity.z += away.z;
    }
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff8800, transparent: true }));
    m.position.copy(p);
    scene.add(m);
    blasts.push({ mesh: m, life: 0.3 });
    return p;
  }

  // ---------- simulation ----------
  let peakSpeed = 0;
  function tick(input: Input) {
    player.tick(input, TICK);
    if (pads.tick(player) === 'killed') die();
    physics.step(TICK, 4);
    peakSpeed = Math.max(peakSpeed, player.horizontalSpeed);
  }

  // ---------- render loop ----------
  let acc = 0,
    last = performance.now(),
    fps = 0,
    frames = 0,
    fpsT = 0,
    physMs = 0;

  function render() {
    if (editor?.active) {
      renderer.render(scene, editor.camera);
      return;
    }
    zone.syncDynamics();
    if (thrownReader) {
      const xf = thrownReader.read();
      thrown.forEach((t, i) => {
        t.mesh.position.set(xf[i * 7], xf[i * 7 + 1], xf[i * 7 + 2]);
        t.mesh.quaternion.set(xf[i * 7 + 3], xf[i * 7 + 4], xf[i * 7 + 5], xf[i * 7 + 6]);
      });
    }
    const a = acc / TICK;
    const ip = {
      x: player.prevPosition.x + (player.position.x - player.prevPosition.x) * a,
      y: player.prevPosition.y + (player.position.y - player.prevPosition.y) * a,
      z: player.prevPosition.z + (player.position.z - player.prevPosition.z) * a,
    };
    playerMesh.position.set(ip.x, ip.y + (capsule.c1.y + capsule.c2.y) / 2, ip.z);
    rig.update(ip, player.horizontalSpeed);
    renderer.render(scene, camera);
  }

  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const frameDt = Math.min((now - last) / 1000, 0.1);
    last = now;
    acc += frameDt;
    const ps = performance.now();
    if (editor?.active) {
      acc = 0; // simulation paused while editing
      editor.update(frameDt);
    }
    while (acc >= TICK) {
      tick(readInput());
      acc -= TICK;
    }
    physMs = physMs * 0.9 + (performance.now() - ps) * 0.1;

    for (let i = blasts.length - 1; i >= 0; i--) {
      const b = blasts[i];
      b.life -= frameDt;
      b.mesh.scale.setScalar(1 + (0.3 - b.life) * 10);
      (b.mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(b.life / 0.3, 0);
      if (b.life <= 0) {
        scene.remove(b.mesh);
        blasts.splice(i, 1);
      }
    }
    render();

    frames++;
    fpsT += frameDt;
    if (fpsT >= 0.5) {
      fps = frames / fpsT;
      frames = fpsT = 0;
    }
    hud.textContent =
      `${backend} · ${fps.toFixed(0)} fps · physics+move ${physMs.toFixed(2)} ms/frame · wasm init ${wasmMs.toFixed(0)} ms\n` +
      `zone ${zone.id} · state ${player.state.padEnd(6)} speed ${player.horizontalSpeed.toFixed(1)} m/s (${(player.horizontalSpeed * 32).toFixed(0)} u/s) · peak ${peakSpeed.toFixed(1)}\n` +
      `entities ${zone.entities.size} · awake bodies ${physics.awakeBodyCount} · deaths ${deaths}` +
      (bridge ? ` · mcp ${bridge.connected ? 'connected' : 'offline'}` : '') +
      (editor ? ' · ` editor' : '');
  });

  // ---------- dev tooling ----------
  const playerState = () => ({
    position: { ...player.position },
    velocity: { ...player.velocity },
    state: player.state,
    horizontalSpeed: player.horizontalSpeed,
    yaw: rig.yaw,
    pitch: rig.pitch,
  });

  /** Deterministic scripted run: ticks synchronously, independent of frame rate. */
  function runScript(p: {
    from?: { position?: Vec3; velocity?: Vec3; yaw?: number };
    steps: { input?: Partial<Input>; seconds: number }[];
    sampleEvery?: number;
  }) {
    if (p.from?.position) player.teleport(p.from.position, p.from.velocity);
    else if (p.from?.velocity) player.velocity = { ...p.from.velocity };
    if (p.from?.yaw !== undefined) rig.yaw = p.from.yaw;
    peakSpeed = 0;
    const every = Math.max(1, Math.round((p.sampleEvery ?? 0.25) / TICK));
    const samples: unknown[] = [];
    let n = 0;
    for (const step of p.steps) {
      const ticks = Math.round(step.seconds / TICK);
      for (let i = 0; i < ticks; i++) {
        tick({ forward: 0, right: 0, jump: false, yaw: rig.yaw, ...step.input });
        if (++n % every === 0) {
          const s = playerState();
          samples.push({
            t: +(n * TICK).toFixed(3),
            state: s.state,
            pos: [s.position.x, s.position.y, s.position.z].map((v) => +v.toFixed(2)),
            speed: +s.horizontalSpeed.toFixed(2),
            vy: +s.velocity.y.toFixed(2),
          });
        }
      }
    }
    return { samples, final: playerState(), peakSpeed };
  }

  function screenshot(maxWidth = 1280, quality = 0.8) {
    render(); // render and read back in the same task so the WebGPU canvas texture is still valid
    const scale = Math.min(1, maxWidth / canvas.width);
    const out = document.createElement('canvas');
    out.width = Math.round(canvas.width * scale);
    out.height = Math.round(canvas.height * scale);
    out.getContext('2d')!.drawImage(canvas, 0, 0, out.width, out.height);
    return { dataUrl: out.toDataURL('image/jpeg', quality), width: out.width, height: out.height };
  }

  if (import.meta.env.DEV) {
    const { Editor } = await import('@game/editor');
    editor = new Editor({
      renderer,
      scene,
      physics,
      zone: () => zone,
      gameCamera: camera,
      play: (position, yaw) => {
        player.teleport(position);
        rig.yaw = yaw;
        rig.pitch = 0;
        keys.clear();
      },
      onOpenChange: (open) => document.body.classList.toggle('editing', open),
    });
    if (editor.restoreOpen) editor.open();
  }

  if (import.meta.env.DEV) {
    bridge = new DevBridge({ app: 'sandbox', zone: zone.id, backend })
      .on('status', () => ({ zone: zone.id, entities: zone.entities.size, backend, fps, physMs, player: playerState(), editor: editor?.state() }))
      .on('zone.get', () => zone.toJSON())
      .on('zone.list_entities', () =>
        [...zone.entities.values()].map(({ def }) => ({ id: def.id, type: def.type, name: def.name, position: def.position })),
      )
      .on('zone.get_entity', ({ id }) => {
        const e = zone.entities.get(id);
        if (!e) throw new Error(`No entity "${id}"`);
        return e.def;
      })
      .on('zone.spawn', ({ entity }) => zone.spawn(entity).def)
      .on('zone.update', ({ id, patch }) => zone.update(id, patch))
      .on('zone.delete', ({ id }) => (zone.remove(id), { deleted: id }))
      .on('zone.load', ({ zone: data }) => {
        const next = parseZone(data);
        zone.dispose();
        zone = new ZoneRuntime(scene, physics, next, tuning.gravity);
        editor?.attachZone(zone);
        respawn();
        return { zone: zone.id, entities: zone.entities.size };
      })
      .on('player.state', playerState)
      .on('player.teleport', ({ position, velocity, yaw, pitch }) => {
        if (position) player.teleport(position, velocity);
        else if (velocity) player.velocity = { ...velocity };
        if (yaw !== undefined) rig.yaw = yaw;
        if (pitch !== undefined) rig.pitch = pitch;
        return playerState();
      })
      .on('player.respawn', () => (respawn(), playerState()))
      .on('player.deaths', () => ({ deaths }))
      .on('play.run_script', runScript)
      .on('tuning.get', () => ({ movement: { ...tuning }, camera: { ...cameraTuning } }))
      .on('tuning.set', ({ movement, camera: cam }) => {
        for (const [k, v] of Object.entries(movement ?? {})) {
          if (!(k in tuning)) throw new Error(`Unknown movement tuning "${k}"`);
          (tuning as Record<string, number>)[k] = Number(v);
        }
        for (const [k, v] of Object.entries(cam ?? {})) {
          if (!(k in cameraTuning)) throw new Error(`Unknown camera tuning "${k}"`);
          (cameraTuning as Record<string, number>)[k] = Number(v);
        }
        if (movement?.gravity !== undefined) physics.setGravity({ x: 0, y: -tuning.gravity, z: 0 });
        return { movement: { ...tuning }, camera: { ...cameraTuning } };
      })
      .on('screenshot', ({ maxWidth, quality }) => screenshot(maxWidth, quality))
      .on('editor.state', () => editor!.state())
      .on('editor.view', ({ open, position, lookAt, select }) => {
        if (open === true) editor!.open();
        if (open === false) editor!.close();
        if (position || lookAt) editor!.setView(position, lookAt);
        if (select !== undefined) editor!.select(select);
        return editor!.state();
      })
      .start();
  }

  Object.assign(window, {
    __sandbox: {
      physics,
      player,
      camera,
      rig,
      tuning,
      get zone() {
        return zone;
      },
      get editor() {
        return editor;
      },
      setScripted: (i: Partial<Input> | null) => (scripted = i),
      runScript,
      screenshot,
      fireRocket,
      rocketTuning,
      stats: () => ({ fps, physMs, backend, wasmMs, peakSpeed, ...playerState() }),
    },
  });
}

main().catch((e) => {
  hud.textContent = 'error: ' + (e?.stack ?? e);
  console.error(e);
});
