import createBox3D from '../dist/box3d.mjs';
const m = await createBox3D();
const S = () => m._bx_scratch() >> 2;
m._bx_create_world(0, -10, 0);
const ground = m._bx_create_body(0, 0, -1, 0, 0, 0, 0, 1);
m._bx_add_box(ground, 50, 1, 50, 0, 0.6, 0, 1, 0xffffffff, 0);
const box = m._bx_create_body(2, 0, 4, 0, 0, 0, 0, 1);
m._bx_add_box(box, 0.5, 0.5, 0.5, 1, 0.6, 0, 1, 0xffffffff, 0);
const hp = m._malloc(4), out = m._malloc(28);
m.HEAP32[hp >> 2] = box;
for (let i = 0; i < 120; i++) m._bx_step(1 / 60, 4);
m._bx_get_transforms(hp, 1, out);
console.log('box rests at y =', m.HEAPF32[(out >> 2) + 1].toFixed(3), '(expect ~0.5)');
const hit = m._bx_raycast(0, 10, 0, 0, -20, 0, 0xffffffff);
console.log('ray hit', hit, 'y =', m.HEAPF32[S() + 1].toFixed(3), 'body', m.HEAP32[S() + 8], '(expect 1, 1.0, box=1)');
// Mover: capsule falling onto a 60° ramp should slide (surf), not stick.
const ramp = m._bx_create_body(0, 10, 0, 0, 0, 0, Math.sin(Math.PI/6), Math.cos(Math.PI/6)); // 60° about Z
m._bx_add_box(ramp, 5, 0.5, 5, 0, 0, 0, 1, 0xffffffff, 0);
let p = [11, 6, 0], v = [0, 0, 0];
for (let i = 0; i < 60; i++) {
  v[1] -= 10 / 60;
  m._bx_mover_move(p[0], p[1], p[2], 0, 0.35, 0, 0, 1.45, 0, 0.35, v[0], v[1], v[2], 1 / 60, 0xffffffff);
  const s = S(); p = [m.HEAPF32[s], m.HEAPF32[s+1], m.HEAPF32[s+2]]; v = [m.HEAPF32[s+3], m.HEAPF32[s+4], m.HEAPF32[s+5]];
  if (i % 15 === 14) console.log('mover t=' + ((i+1)/60).toFixed(2), 'pos', p.map(x=>x.toFixed(2)).join(','), 'vel', v.map(x=>x.toFixed(2)).join(','), 'planes', m.HEAP32[s+6]);
}

// Mesh mover planes: a capsule lowered into a flat mesh near a triangle edge used to get both the
// face plane and a tilted edge plane from the neighbouring triangle; the mover planes filter keeps
// only the deepest plane on a smooth patch, while real corners (floor + wall) keep both.
function addMesh(body, verts, idx) {
  const vp = m._malloc(verts.length * 4), ip = m._malloc(idx.length * 4);
  m.HEAPF32.set(verts, vp >> 2);
  m.HEAP32.set(idx, ip >> 2);
  const shape = m._bx_add_mesh(body, vp, verts.length / 3, ip, idx.length / 3, 0, 1, 0xffffffff);
  m._free(vp); m._free(ip);
  return shape;
}
function probePlanes(bodyX, x, y, z) {
  const n = m._bx_mover_planes(bodyX + x, y, z, 0, 0.4, 0, 0, 1.4, 0, 0.4, 0xffffffff);
  const out = [];
  const S0 = S();
  for (let i = 0; i < n; i++) {
    const o = S0 + 8 + 5 * i;
    out.push({ nx: m.HEAPF32[o], ny: m.HEAPF32[o+1], nz: m.HEAPF32[o+2], offset: m.HEAPF32[o+3] });
  }
  return out;
}
// Flat quad split into two triangles, probe near the shared diagonal.
const flatBody = m._bx_create_body(0, 500, 0, 0, 0, 0, 0, 1);
addMesh(flatBody, [
  -10, 0, -10,  -10, 0, 10,  10, 0, 10,  10, 0, -10,
], [0, 1, 2, 0, 2, 3]);
const flatPlanes = probePlanes(500, 0.04, -0.08, -0.04);
console.log('flat mesh probe planes =', flatPlanes.length, flatPlanes.map((p) => `(${p.nx.toFixed(2)},${p.ny.toFixed(2)},${p.nz.toFixed(2)})`).join(' '), '(expect 1, up)');
if (flatPlanes.length !== 1 || flatPlanes[0].ny < 0.99) throw new Error('mesh plane filter: flat patch should keep one face plane');
// Floor (y = 0, x > 0) + wall (x = 0, y > 0) sharing an edge; probe in the corner.
const cornerBody = m._bx_create_body(0, 600, 0, 0, 0, 0, 0, 1);
addMesh(cornerBody, [
  0, 0, -10,  10, 0, -10,  10, 0, 10,  0, 0, 10,
  0, 0, -10,  0, 10, -10,  0, 10, 10,  0, 0, 10,
], [3, 2, 1, 3, 1, 0, 4, 5, 6, 4, 6, 7]);
const cornerPlanes = probePlanes(600, 0.35, -0.08, 0);
const hasUp = cornerPlanes.some((p) => p.ny > 0.99), hasRight = cornerPlanes.some((p) => p.nx > 0.99);
console.log('corner mesh probe planes =', cornerPlanes.length, '(expect floor + wall)');
if (!hasUp || !hasRight) throw new Error('mesh plane filter: corner should keep both faces');

// Baked meshes: collision data built in another module instance (as a worker does) and copied in must behave
// exactly like addMesh's; damaged data is refused.
{
  const baker = await createBox3D();
  const verts = [0, 0, -10, 10, 0, -10, 10, 0, 10, 0, 0, 10, 0, 0, -10, 0, 10, -10, 0, 10, 10, 0, 0, 10];
  const idx = [3, 2, 1, 3, 1, 0, 4, 5, 6, 4, 6, 7];
  const vp = baker._malloc(verts.length * 4), ip = baker._malloc(idx.length * 4);
  baker.HEAPF32.set(verts, vp >> 2);
  baker.HEAP32.set(idx, ip >> 2);
  const mesh = baker._bx_bake_mesh(vp, verts.length / 3, ip, idx.length / 3);
  const blob = baker.HEAPU8.slice(mesh, mesh + baker._bx_mesh_bytes(mesh));
  baker._bx_free_mesh(mesh);
  const addBaked = (body, data) => {
    const p = m._bx_alloc_mesh(data.length);
    m.HEAPU8.set(data, p);
    return m._bx_add_mesh_data(body, p, data.length, 0, 1, 0xffffffff);
  };
  const bakedBody = m._bx_create_body(0, 700, 0, 0, 0, 0, 0, 1);
  if (addBaked(bakedBody, blob) < 0) throw new Error('baked mesh: refused valid data');
  const baked = probePlanes(700, 0.35, -0.08, 0);
  const same = JSON.stringify(baked) === JSON.stringify(probePlanes(600, 0.35, -0.08, 0).map((p) => p));
  const rayHit = m._bx_raycast(705, 5, 0, 0, -10, 0, 0xffffffff);
  console.log('baked mesh probe planes =', baked.length, 'same as addMesh:', same, 'ray hit', rayHit, 'y =', m.HEAPF32[S() + 1].toFixed(3));
  if (!same || !rayHit || Math.abs(m.HEAPF32[S() + 1]) > 1e-4) throw new Error('baked mesh: differs from addMesh');
  const bad = blob.slice();
  bad[0] ^= 0xff; // version
  if (addBaked(m._bx_create_body(0, 800, 0, 0, 0, 0, 0, 1), bad) !== -1) throw new Error('baked mesh: accepted a wrong version');
}
