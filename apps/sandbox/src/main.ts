// Box3D spike sandbox: three.js WebGPURenderer + Box3D WASM.
// Checks: static triangle meshes, dynamic bodies, ray/shape casts, explosions, and Quake-style
// movement with surfing on the capsule mover.

import * as THREE from 'three/webgpu';
import { BodyType, Physics, type Vec3 } from '@game/box3d-wasm';
import { Player, capsule, tuning, type Input } from './pmove';

const TICK = 1 / 120;

const hud = document.getElementById('hud')!;

async function main() {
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

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });

  // ---------- physics ----------
  const t0 = performance.now();
  const physics = await Physics.create({ x: 0, y: -tuning.gravity, z: 0 });
  const wasmMs = performance.now() - t0;

  const world = physics.createBody(BodyType.Static, { x: 0, y: 0, z: 0 });

  const neon = (color: number) =>
    new THREE.MeshStandardMaterial({ color: 0x101018, emissive: color, emissiveIntensity: 0.25, roughness: 0.6 });
  const edges = (mesh: THREE.Mesh, color: number) => {
    const line = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 20), new THREE.LineBasicMaterial({ color }));
    mesh.add(line);
  };

  /** Add a mesh to the scene and its world-space triangles to the static collision body. */
  function addStatic(geometry: THREE.BufferGeometry, material: THREE.Material, matrix: THREE.Matrix4, color: number) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.applyMatrix4(matrix);
    mesh.updateMatrixWorld();
    scene.add(mesh);
    edges(mesh, color);
    const g = geometry.index ? geometry : geometry; // indexed or not, handled below
    const pos = g.getAttribute('position');
    const verts = new Float32Array(pos.count * 3);
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      verts.set([v.x, v.y, v.z], i * 3);
    }
    const idx = g.index ? new Int32Array(g.index.array) : Int32Array.from({ length: pos.count }, (_, i) => i);
    physics.addMesh(world, verts, idx, { friction: 0 });
    return mesh;
  }

  // Ground
  const ground = new THREE.PlaneGeometry(400, 400, 1, 1).rotateX(-Math.PI / 2);
  addStatic(ground, new THREE.MeshStandardMaterial({ color: 0x07070c, roughness: 0.9 }), new THREE.Matrix4(), 0x000000);
  const grid = new THREE.GridHelper(400, 200, 0x00ffff, 0x103040);
  grid.position.y = 0.01;
  scene.add(grid);

  // Surf ramps: triangular prisms. Side angle ~60° (normal.y = 0.5 < 0.7 → surfable).
  function surfRamp(length: number, halfWidth: number, angleDeg: number, at: THREE.Vector3, yaw: number, color: number) {
    const h = halfWidth * Math.tan(THREE.MathUtils.degToRad(angleDeg));
    const L = length / 2;
    // cross-section in XY: left (-w,0), apex (0,h), right (w,0); extruded along Z
    const p = [
      [-halfWidth, 0, -L], [0, h, -L], [halfWidth, 0, -L],
      [-halfWidth, 0, L], [0, h, L], [halfWidth, 0, L],
    ];
    // CCW from outside
    const tris = [
      [0, 3, 4], [0, 4, 1], // left slope
      [2, 1, 4], [2, 4, 5], // right slope
      [0, 1, 2], [3, 5, 4], // end caps
      [0, 2, 5], [0, 5, 3], // bottom
    ];
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(p.flat(), 3));
    geo.setIndex(tris.flat());
    const flat = geo.toNonIndexed();
    flat.computeVertexNormals();
    const m = new THREE.Matrix4().compose(at, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(1, 1, 1));
    addStatic(flat, neon(color), m, color);
  }
  surfRamp(80, 6, 60, new THREE.Vector3(0, 0, -60), 0, 0xff00ff);
  surfRamp(80, 6, 60, new THREE.Vector3(30, 8, -60), 0, 0x00ffff); // raised ramp, drop onto it from the platform
  surfRamp(60, 4, 50, new THREE.Vector3(-30, 0, -40), Math.PI / 6, 0xffaa00);

  // A walkable 30° slope and a platform to launch onto the raised ramp
  const box = (size: Vec3, at: Vec3, rotX = 0, color = 0x4060ff) => {
    const geo = new THREE.BoxGeometry(size.x, size.y, size.z);
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(at.x, at.y, at.z),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), rotX),
      new THREE.Vector3(1, 1, 1),
    );
    addStatic(geo, neon(color), m, color);
  };
  box({ x: 10, y: 1, z: 20 }, { x: 20, y: 4.5, z: 0 }, THREE.MathUtils.degToRad(-30));
  box({ x: 12, y: 1, z: 12 }, { x: 30, y: 24, z: -10 }, 0, 0x00ff88);

  // Jump pad (handled in TS as a box trigger for the spike)
  const pad = { center: new THREE.Vector3(-10, 0.1, 0), half: new THREE.Vector3(1.5, 1, 1.5), launch: new THREE.Vector3(14, 22, -6) };
  const padMesh = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 0.2, 24), new THREE.MeshBasicMaterial({ color: 0xffff00 }));
  padMesh.position.copy(pad.center);
  scene.add(padMesh);

  // Dynamic boxes
  const dynamics: { body: number; mesh: THREE.Mesh }[] = [];
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const boxMat = neon(0xff3366);
  function spawnBox(p: Vec3, v?: Vec3) {
    const body = physics.createBody(BodyType.Dynamic, p);
    physics.addBox(body, { x: 0.5, y: 0.5, z: 0.5 }, { density: 1, friction: 0.6 });
    if (v) physics.setLinearVelocity(body, v);
    const mesh = new THREE.Mesh(boxGeo, boxMat);
    edges(mesh, 0xff3366);
    scene.add(mesh);
    dynamics.push({ body, mesh });
    reader?.dispose();
    reader = physics.createTransformReader(dynamics.map((d) => d.body));
  }
  let reader: ReturnType<Physics['createTransformReader']> | undefined;
  for (let y = 0; y < 6; y++) for (let x = 0; x < 4; x++) spawnBox({ x: 8 + x * 1.05, y: 0.5 + y * 1.0, z: 10 });

  // ---------- player ----------
  const player = new Player(physics);
  const spawn = { x: 0, y: 1, z: 15 };
  player.teleport(spawn);
  const playerMesh = new THREE.Mesh(
    new THREE.CapsuleGeometry(capsule.radius, capsule.c2.y - capsule.c1.y, 6, 12),
    new THREE.MeshStandardMaterial({ color: 0x222233, emissive: 0x00ffff, emissiveIntensity: 0.6 }),
  );
  scene.add(playerMesh);

  // ---------- input ----------
  const keys = new Set<string>();
  let yaw = 0,
    pitch = -0.15;
  // Scripted input overrides keyboard when set (automation / movement tests).
  let scripted: Partial<Input> | null = null;
  addEventListener('keydown', (e) => {
    keys.add(e.code);
    if (e.code === 'KeyR') player.teleport(spawn);
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  const canvas = renderer.domElement;
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('mousedown', (e) => {
    if (document.pointerLockElement !== canvas) {
      canvas.requestPointerLock();
      return;
    }
    if (e.button === 0) fireRocket();
    if (e.button === 2) {
      const dir = camera.getWorldDirection(new THREE.Vector3());
      const p = camera.position.clone().addScaledVector(dir, 3);
      spawnBox(p, { x: dir.x * 15, y: dir.y * 15, z: dir.z * 15 });
    }
  });
  addEventListener('mousemove', (e) => {
    if (document.pointerLockElement !== canvas) return;
    yaw -= e.movementX * 0.0022;
    pitch = THREE.MathUtils.clamp(pitch - e.movementY * 0.0022, -1.5, 1.5);
  });

  function readInput(): Input {
    if (scripted) return { forward: 0, right: 0, jump: false, yaw, ...scripted };
    return {
      forward: (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0),
      right: (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0),
      jump: keys.has('Space'),
      yaw,
    };
  }

  // ---------- rockets (instant for the spike: ray → explosion) ----------
  const blasts: { mesh: THREE.Mesh; life: number }[] = [];
  function fireRocket() {
    const origin = camera.position.clone();
    const dir = camera.getWorldDirection(new THREE.Vector3());
    const hit = physics.raycast(origin, { x: dir.x * 300, y: dir.y * 300, z: dir.z * 300 });
    if (!hit) return;
    const p = new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z);
    physics.explode(p, 4, 1, 20);
    // Self knockback (rocket jump): push away from the blast, scaled by distance.
    const center = new THREE.Vector3(player.position.x, player.position.y + 0.9, player.position.z);
    const away = center.clone().sub(p);
    const d = away.length();
    const radius = 4;
    if (d < radius) {
      const k = 1 - d / radius;
      away.normalize().multiplyScalar(14 * k);
      player.velocity.x += away.x;
      player.velocity.y += away.y + 4 * k;
      player.velocity.z += away.z;
    }
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff8800, transparent: true }));
    m.position.copy(p);
    scene.add(m);
    blasts.push({ mesh: m, life: 0.3 });
  }

  // ---------- loop ----------
  let acc = 0;
  let last = performance.now();
  let fps = 0,
    frames = 0,
    fpsT = 0,
    physMs = 0,
    peakSpeed = 0;
  const camPos = new THREE.Vector3();

  function tick() {
    player.tick(readInput(), TICK);
    // jump pad
    const pp = player.position;
    if (Math.abs(pp.x - pad.center.x) < pad.half.x && Math.abs(pp.z - pad.center.z) < pad.half.z && pp.y - pad.center.y < pad.half.y) {
      player.velocity = { x: pad.launch.x, y: pad.launch.y, z: pad.launch.z };
    }
    physics.step(TICK, 4);
    peakSpeed = Math.max(peakSpeed, player.horizontalSpeed);
  }

  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const frameDt = Math.min((now - last) / 1000, 0.1);
    last = now;
    acc += frameDt;
    const ps = performance.now();
    while (acc >= TICK) {
      tick();
      acc -= TICK;
    }
    physMs = physMs * 0.9 + (performance.now() - ps) * 0.1;

    // Dynamic bodies
    if (reader) {
      const xf = reader.read();
      dynamics.forEach((d, i) => {
        d.mesh.position.set(xf[i * 7], xf[i * 7 + 1], xf[i * 7 + 2]);
        d.mesh.quaternion.set(xf[i * 7 + 3], xf[i * 7 + 4], xf[i * 7 + 5], xf[i * 7 + 6]);
      });
    }

    // Player (interpolated)
    const a = acc / TICK;
    const ip = {
      x: player.prevPosition.x + (player.position.x - player.prevPosition.x) * a,
      y: player.prevPosition.y + (player.position.y - player.prevPosition.y) * a,
      z: player.prevPosition.z + (player.position.z - player.prevPosition.z) * a,
    };
    playerMesh.position.set(ip.x, ip.y + (capsule.c1.y + capsule.c2.y) / 2, ip.z);

    // Third-person spring arm with collision
    const head = new THREE.Vector3(ip.x, ip.y + 1.6, ip.z);
    const back = new THREE.Vector3(0, 0, 1).applyEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
    const right = new THREE.Vector3(1, 0, 0).applyEuler(new THREE.Euler(0, yaw, 0));
    const armLen = 5;
    // Frame the character on the right third line (NDC x = +1/3): shift the camera left by the
    // matching fraction of the frustum half-width at arm distance. Recomputed every frame because
    // FOV (speed kick) and aspect change. A shortened arm scales both terms, so framing holds.
    const fov = 75 + Math.min(player.horizontalSpeed, 40) * 0.35;
    const halfWidth = armLen * Math.tan(THREE.MathUtils.degToRad(fov / 2)) * camera.aspect;
    const arm = back.clone().multiplyScalar(armLen).addScaledVector(right, -halfWidth / 3);
    const camHit = physics.shapeCast(head, { c1: { x: 0, y: 0, z: 0 }, c2: { x: 0, y: 0, z: 0 }, radius: 0.25 }, arm);
    const f = camHit ? Math.max(camHit.fraction - 0.02, 0) : 1;
    camPos.copy(head).addScaledVector(arm, f);
    camera.position.copy(camPos);
    camera.rotation.set(pitch, yaw, 0, 'YXZ');
    // Speed FOV kick
    camera.fov = fov;
    camera.updateProjectionMatrix();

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

    renderer.render(scene, camera);

    frames++;
    fpsT += frameDt;
    if (fpsT >= 0.5) {
      fps = frames / fpsT;
      frames = 0;
      fpsT = 0;
    }
    hud.textContent =
      `${backend} · ${fps.toFixed(0)} fps · physics+move ${physMs.toFixed(2)} ms/frame · wasm init ${wasmMs.toFixed(0)} ms\n` +
      `state ${player.state.padEnd(6)} speed ${player.horizontalSpeed.toFixed(1)} m/s (${(player.horizontalSpeed * 32).toFixed(0)} u/s) · peak ${peakSpeed.toFixed(1)}\n` +
      `bodies ${dynamics.length} · awake ${physics.awakeBodyCount}`;
  });

  // Automation hook for agents / tests (dev only)
  Object.assign(window, {
    __sandbox: {
      physics,
      player,
      camera,
      tuning,
      spawnBox,
      setScripted: (i: Partial<Input> | null) => (scripted = i),
      setView: (y: number, p: number) => ((yaw = y), (pitch = p)),
      stats: () => ({ fps, physMs, backend, wasmMs, peakSpeed, state: player.state, speed: player.horizontalSpeed, pos: { ...player.position } }),
      resetPeak: () => (peakSpeed = 0),
    },
  });
}

main().catch((e) => {
  hud.textContent = 'error: ' + (e?.stack ?? e);
  console.error(e);
});
