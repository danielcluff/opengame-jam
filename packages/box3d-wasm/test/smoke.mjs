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
