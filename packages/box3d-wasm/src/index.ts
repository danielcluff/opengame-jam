// TypeScript wrapper over the Box3D WASM shim (src/shim.c).
// Handles are plain ints. Query results are read from a shared scratch buffer, so they are only
// valid until the next query: copy what you need.

// @ts-expect-error: Emscripten ES module, no types
import createBox3D from '../dist/box3d.mjs';

export enum BodyType {
  Static = 0,
  Kinematic = 1,
  Dynamic = 2,
}

export type Vec3 = { x: number; y: number; z: number };
export type Quat = { x: number; y: number; z: number; w: number };

export interface ShapeOptions {
  density?: number;
  friction?: number;
  restitution?: number;
  /** Collision category bits (what this shape is). */
  category?: number;
  /** Collision mask bits (what this shape collides with). */
  mask?: number;
  sensor?: boolean;
}

export interface Hit {
  point: Vec3;
  normal: Vec3;
  fraction: number;
  shape: number;
  body: number;
}

export interface MoverPlane {
  normal: Vec3;
  offset: number;
  shape: number;
}

export interface MoverResult {
  position: Vec3;
  velocity: Vec3;
  planes: MoverPlane[];
}

/** Capsule given by two sphere centers relative to the mover position, plus a radius. */
export interface Capsule {
  c1: Vec3;
  c2: Vec3;
  radius: number;
}

const ALL = 0xffffffff;

interface Module {
  HEAPF32: Float32Array;
  HEAP32: Int32Array;
  HEAPU8: Uint8Array;
  _malloc(n: number): number;
  _free(p: number): void;
  [fn: `_bx_${string}`]: (...args: number[]) => number;
}

export class Physics {
  private constructor(
    private readonly m: Module,
    private readonly scratch: number,
  ) {}

  static async create(gravity: Vec3 = { x: 0, y: -9.8, z: 0 }, wasmUrl?: string): Promise<Physics> {
    const m: Module = await createBox3D(wasmUrl ? { locateFile: () => wasmUrl } : undefined);
    m._bx_create_world(gravity.x, gravity.y, gravity.z);
    return new Physics(m, m._bx_scratch() >> 2);
  }

  // Views are re-read on every access: memory growth replaces the underlying buffer.
  private get f32() {
    return this.m.HEAPF32;
  }
  private get i32() {
    return this.m.HEAP32;
  }

  destroy() {
    this.m._bx_destroy_world();
  }

  step(dt: number, subSteps = 4) {
    this.m._bx_step(dt, subSteps);
  }

  setGravity(g: Vec3) {
    this.m._bx_set_gravity(g.x, g.y, g.z);
  }

  get awakeBodyCount() {
    return this.m._bx_awake_body_count();
  }

  get lastStepMs() {
    return this.m._bx_profile_step_ms();
  }

  // ---- bodies ----

  createBody(type: BodyType, p: Vec3, q: Quat = { x: 0, y: 0, z: 0, w: 1 }): number {
    return this.m._bx_create_body(type, p.x, p.y, p.z, q.x, q.y, q.z, q.w);
  }

  destroyBody(body: number) {
    this.m._bx_destroy_body(body);
  }

  setTransform(body: number, p: Vec3, q: Quat) {
    this.m._bx_body_set_transform(body, p.x, p.y, p.z, q.x, q.y, q.z, q.w);
  }

  /** Kinematic bodies: reach this transform by the end of the next step. */
  setTarget(body: number, p: Vec3, q: Quat, dt: number) {
    this.m._bx_body_set_target(body, p.x, p.y, p.z, q.x, q.y, q.z, q.w, dt);
  }

  setLinearVelocity(body: number, v: Vec3) {
    this.m._bx_body_set_linear_velocity(body, v.x, v.y, v.z);
  }

  setAngularVelocity(body: number, v: Vec3) {
    this.m._bx_body_set_angular_velocity(body, v.x, v.y, v.z);
  }

  getLinearVelocity(body: number): Vec3 {
    this.m._bx_body_get_linear_velocity(body);
    const f = this.f32,
      s = this.scratch;
    return { x: f[s], y: f[s + 1], z: f[s + 2] };
  }

  applyImpulse(body: number, impulse: Vec3) {
    this.m._bx_body_apply_impulse(body, impulse.x, impulse.y, impulse.z);
  }

  getAngularVelocity(body: number): Vec3 {
    this.m._bx_body_get_angular_velocity(body);
    const f = this.f32,
      s = this.scratch;
    return { x: f[s], y: f[s + 1], z: f[s + 2] };
  }

  /** Force (N) at a world point for the next step; off-center points add torque. Wakes the body. */
  applyForceAt(body: number, force: Vec3, point: Vec3) {
    this.m._bx_body_apply_force_at(body, force.x, force.y, force.z, point.x, point.y, point.z);
  }

  /** Mass in kg (shape density × volume). */
  getMass(body: number) {
    return this.m._bx_body_get_mass(body);
  }

  setDamping(body: number, linear: number, angular: number) {
    this.m._bx_body_set_damping(body, linear, angular);
  }

  getBodyType(body: number): BodyType {
    return this.m._bx_body_get_type(body);
  }

  isAwake(body: number) {
    return this.m._bx_body_is_awake(body) !== 0;
  }

  explode(p: Vec3, radius: number, falloff: number, impulsePerArea: number) {
    this.m._bx_explode(p.x, p.y, p.z, radius, falloff, impulsePerArea);
  }

  // ---- shapes ----

  addBox(body: number, half: Vec3, o: ShapeOptions = {}, local?: { p: Vec3; q: Quat }): number {
    const [d, f, r, cat, mask, sensor] = opts(o);
    if (!local) return this.m._bx_add_box(body, half.x, half.y, half.z, d, f, r, cat, mask, sensor);
    const { p, q } = local;
    return this.m._bx_add_box_local(body, half.x, half.y, half.z, p.x, p.y, p.z, q.x, q.y, q.z, q.w, d, f, r, cat, mask, sensor);
  }

  addSphere(body: number, radius: number, o: ShapeOptions = {}, center: Vec3 = { x: 0, y: 0, z: 0 }): number {
    const [d, f, r, cat, mask, sensor] = opts(o);
    return this.m._bx_add_sphere(body, center.x, center.y, center.z, radius, d, f, r, cat, mask, sensor);
  }

  addCapsule(body: number, c: Capsule, o: ShapeOptions = {}): number {
    const [d, f, r, cat, mask, sensor] = opts(o);
    return this.m._bx_add_capsule(body, c.c1.x, c.c1.y, c.c1.z, c.c2.x, c.c2.y, c.c2.z, c.radius, d, f, r, cat, mask, sensor);
  }

  /** Convex hull from xyz points. Returns -1 if degenerate. */
  addHull(body: number, points: Float32Array, o: ShapeOptions = {}): number {
    const [d, f, r, cat, mask, sensor] = opts(o);
    const p = this.copyIn(points);
    try {
      return this.m._bx_add_hull(body, p, points.length / 3, d, f, r, cat, mask, sensor);
    } finally {
      this.m._free(p);
    }
  }

  /** Static triangle mesh. Indices: 3 per triangle, CCW winding. */
  addMesh(body: number, vertices: Float32Array, indices: Uint32Array | Int32Array, o: ShapeOptions = {}): number {
    const [, f, , cat, mask] = opts(o);
    const vp = this.copyIn(vertices);
    const ip = this.copyIn(indices instanceof Int32Array ? indices : new Int32Array(indices.buffer, indices.byteOffset, indices.length));
    try {
      return this.m._bx_add_mesh(body, vp, vertices.length / 3, ip, indices.length / 3, f, cat, mask);
    } finally {
      this.m._free(vp);
      this.m._free(ip);
    }
  }

  /**
   * Static triangle mesh from collision data baked by a MeshBaker (in a worker): the same shape addMesh makes, without
   * building it here. Returns -1 if the data doesn't fit this module (another Box3D version).
   */
  addMeshData(body: number, data: Uint8Array, o: ShapeOptions = {}): number {
    const [, f, , cat, mask] = opts(o);
    const p = this.m._bx_alloc_mesh(data.byteLength);
    this.m.HEAPU8.set(data, p);
    return this.m._bx_add_mesh_data(body, p, data.byteLength, f, cat, mask); // owns p from here
  }

  destroyShape(shape: number) {
    this.m._bx_destroy_shape(shape);
  }

  shapeBody(shape: number) {
    return this.m._bx_shape_body(shape);
  }

  // ---- bulk transforms ----

  /**
   * Batch read of body transforms. Allocates a reusable WASM buffer for `handles` once.
   * Returns a Float32Array view (7 floats per body: px py pz qx qy qz qw) valid until the next call.
   */
  createTransformReader(handles: number[]) {
    const n = handles.length;
    const hp = this.m._malloc(4 * Math.max(1, n));
    const op = this.m._malloc(28 * Math.max(1, n));
    this.i32.set(handles, hp >> 2);
    return {
      read: () => {
        this.m._bx_get_transforms(hp, n, op);
        return this.f32.subarray(op >> 2, (op >> 2) + 7 * n);
      },
      dispose: () => {
        this.m._free(hp);
        this.m._free(op);
      },
    };
  }

  // ---- queries ----

  raycast(origin: Vec3, translation: Vec3, mask = ALL): Hit | null {
    const hit = this.m._bx_raycast(origin.x, origin.y, origin.z, translation.x, translation.y, translation.z, mask);
    return hit ? this.readHit() : null;
  }

  /** Sweep a sphere (c1 === c2) or capsule. c1/c2 are relative to origin. */
  shapeCast(origin: Vec3, c: Capsule, translation: Vec3, mask = ALL): Hit | null {
    const hit = this.m._bx_shape_cast(
      origin.x, origin.y, origin.z,
      c.c1.x, c.c1.y, c.c1.z, c.c2.x, c.c2.y, c.c2.z, c.radius,
      translation.x, translation.y, translation.z, mask,
    );
    return hit ? this.readHit() : null;
  }

  /** Shape handles overlapping a sphere/capsule. */
  overlap(origin: Vec3, c: Capsule, mask = ALL): number[] {
    const n = this.m._bx_overlap(origin.x, origin.y, origin.z, c.c1.x, c.c1.y, c.c1.z, c.c2.x, c.c2.y, c.c2.z, c.radius, mask);
    return Array.from(this.i32.subarray(this.scratch, this.scratch + n));
  }

  /** Collide-and-slide a capsule by velocity*dt. Velocity comes back clipped against contact planes. */
  moveCapsule(position: Vec3, c: Capsule, velocity: Vec3, dt: number, mask = ALL): MoverResult {
    this.m._bx_mover_move(
      position.x, position.y, position.z,
      c.c1.x, c.c1.y, c.c1.z, c.c2.x, c.c2.y, c.c2.z, c.radius,
      velocity.x, velocity.y, velocity.z, dt, mask,
    );
    const f = this.f32,
      i = this.i32,
      s = this.scratch;
    const n = i[s + 6];
    const planes: MoverPlane[] = [];
    for (let k = 0; k < n; k++) {
      const o = s + 8 + 5 * k;
      planes.push({ normal: { x: f[o], y: f[o + 1], z: f[o + 2] }, offset: f[o + 3], shape: i[o + 4] });
    }
    return {
      position: { x: f[s], y: f[s + 1], z: f[s + 2] },
      velocity: { x: f[s + 3], y: f[s + 4], z: f[s + 5] },
      planes,
    };
  }

  /** Contact planes touching a capsule at `position` (no movement). Used for ground/surf checks. */
  capsulePlanes(position: Vec3, c: Capsule, mask = ALL): MoverPlane[] {
    const n = this.m._bx_mover_planes(position.x, position.y, position.z, c.c1.x, c.c1.y, c.c1.z, c.c2.x, c.c2.y, c.c2.z, c.radius, mask);
    const f = this.f32,
      i = this.i32,
      s = this.scratch;
    const planes: MoverPlane[] = [];
    for (let k = 0; k < n; k++) {
      const o = s + 8 + 5 * k;
      planes.push({ normal: { x: f[o], y: f[o + 1], z: f[o + 2] }, offset: f[o + 3], shape: i[o + 4] });
    }
    return planes;
  }

  /** Sensor begin (or end) events since the last step, as [sensorShape, visitorShape] pairs. */
  sensorEvents(begin = true): Array<[number, number]> {
    const n = this.m._bx_sensor_events(begin ? 1 : 0);
    const i = this.i32,
      s = this.scratch;
    const out: Array<[number, number]> = [];
    for (let k = 0; k < n; k++) out.push([i[s + 2 * k], i[s + 2 * k + 1]]);
    return out;
  }

  private readHit(): Hit {
    const f = this.f32,
      i = this.i32,
      s = this.scratch;
    return {
      point: { x: f[s], y: f[s + 1], z: f[s + 2] },
      normal: { x: f[s + 3], y: f[s + 4], z: f[s + 5] },
      fraction: f[s + 6],
      shape: i[s + 7],
      body: i[s + 8],
    };
  }

  private copyIn(a: Float32Array | Int32Array): number {
    const p = this.m._malloc(a.byteLength);
    this.m.HEAPU8.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), p);
    return p;
  }
}

function opts(o: ShapeOptions): [number, number, number, number, number, number] {
  return [o.density ?? 1, o.friction ?? 0.6, o.restitution ?? 0, (o.category ?? 1) >>> 0, (o.mask ?? ALL) >>> 0, o.sensor ? 1 : 0];
}

/**
 * Builds Box3D's collision data for static triangle meshes without a world (welded vertices, BVH, edge flags: most of
 * addMesh's cost, ~0.3 µs per triangle), so a worker can build it and the main thread add it with
 * Physics.addMeshData.
 */
export class MeshBaker {
  private constructor(private readonly m: Module) {}

  static async create(wasmUrl?: string): Promise<MeshBaker> {
    return new MeshBaker(await createBox3D(wasmUrl ? { locateFile: () => wasmUrl } : undefined));
  }

  /** The baked block (a copy), or null if the mesh is degenerate. */
  bake(vertices: Float32Array, indices: Uint32Array | Int32Array): Uint8Array | null {
    const m = this.m;
    const vp = m._malloc(vertices.byteLength);
    m.HEAPU8.set(new Uint8Array(vertices.buffer, vertices.byteOffset, vertices.byteLength), vp);
    const ip = m._malloc(indices.byteLength);
    m.HEAPU8.set(new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength), ip);
    try {
      const mesh = m._bx_bake_mesh(vp, vertices.length / 3, ip, indices.length / 3);
      if (!mesh) return null;
      const out = m.HEAPU8.slice(mesh, mesh + m._bx_mesh_bytes(mesh));
      m._bx_free_mesh(mesh);
      return out;
    } finally {
      m._free(vp);
      m._free(ip);
    }
  }
}
