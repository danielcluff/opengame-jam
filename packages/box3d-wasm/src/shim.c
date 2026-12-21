// Flat C API over Box3D for the browser.
//
// Design:
// - One world at a time (the game only needs one).
// - Bodies and shapes are addressed by small int handles (no 64-bit ids cross into JS).
// - Outputs go to a static scratch buffer that JS reads through a typed-array view, so
//   queries don't allocate.
// - Shape user data stores (shapeHandle + 1) so query results can be mapped back to JS objects.

#include "box3d/box3d.h"
#include "box3d/collision.h"
#include "box3d/math_functions.h"

#include <emscripten/emscripten.h>
#include <float.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define EXPORT EMSCRIPTEN_KEEPALIVE

#define MAX_BODIES 32768
#define MAX_SHAPES 65536
#define SCRATCH_FLOATS 4096
#define MAX_MOVER_PLANES 32

static b3WorldId g_world;
static bool g_hasWorld = false;

static b3BodyId g_bodies[MAX_BODIES];
static int g_bodyFree[MAX_BODIES];
static int g_bodyFreeCount = 0;
static int g_bodyHigh = 0;

static b3ShapeId g_shapes[MAX_SHAPES];
static b3MeshData* g_shapeMesh[MAX_SHAPES]; // owned mesh data, freed with the shape
static int g_shapeBody[MAX_SHAPES];
static int g_shapeFree[MAX_SHAPES];
static int g_shapeFreeCount = 0;
static int g_shapeHigh = 0;

// Float and int views of the same memory: JS reads floats or ints per field.
static union {
	float f[SCRATCH_FLOATS];
	int32_t i[SCRATCH_FLOATS];
} g_scratch;

// ---------------------------------------------------------------------------------------------
// Handle tables

static int AllocBodyHandle( void )
{
	if ( g_bodyFreeCount > 0 )
		return g_bodyFree[--g_bodyFreeCount];
	if ( g_bodyHigh >= MAX_BODIES )
		return -1;
	return g_bodyHigh++;
}

static int AllocShapeHandle( void )
{
	if ( g_shapeFreeCount > 0 )
		return g_shapeFree[--g_shapeFreeCount];
	if ( g_shapeHigh >= MAX_SHAPES )
		return -1;
	return g_shapeHigh++;
}

static int RegisterShape( int bodyHandle, b3ShapeId id, b3MeshData* mesh )
{
	int h = AllocShapeHandle();
	if ( h < 0 )
		return -1;
	g_shapes[h] = id;
	g_shapeMesh[h] = mesh;
	g_shapeBody[h] = bodyHandle;
	b3Shape_SetUserData( id, (void*)(intptr_t)( h + 1 ) );
	return h;
}

static int ShapeHandleOf( b3ShapeId id )
{
	if ( b3Shape_IsValid( id ) == false )
		return -1;
	return (int)(intptr_t)b3Shape_GetUserData( id ) - 1;
}

static void ReleaseShapeHandle( int h )
{
	if ( g_shapeMesh[h] != NULL )
	{
		b3DestroyMesh( g_shapeMesh[h] );
		g_shapeMesh[h] = NULL;
	}
	g_shapeBody[h] = -1;
	g_shapeFree[g_shapeFreeCount++] = h;
}

static b3ShapeDef MakeShapeDef( float density, float friction, float restitution, uint32_t category,
								uint32_t mask, int isSensor )
{
	b3ShapeDef def = b3DefaultShapeDef();
	def.density = density;
	def.baseMaterial.friction = friction;
	def.baseMaterial.restitution = restitution;
	def.filter.categoryBits = category;
	def.filter.maskBits = mask;
	def.isSensor = isSensor != 0;
	def.enableSensorEvents = true;
	return def;
}

static b3QueryFilter MakeQueryFilter( uint32_t mask )
{
	b3QueryFilter f = b3DefaultQueryFilter();
	f.maskBits = mask;
	return f;
}

// ---------------------------------------------------------------------------------------------
// World

EXPORT float* bx_scratch( void )
{
	return g_scratch.f;
}

EXPORT int bx_scratch_capacity( void )
{
	return SCRATCH_FLOATS;
}

EXPORT void bx_create_world( float gx, float gy, float gz )
{
	if ( g_hasWorld )
		return;
	b3WorldDef def = b3DefaultWorldDef();
	def.gravity = (b3Vec3){ gx, gy, gz };
	g_world = b3CreateWorld( &def );
	g_hasWorld = true;
	g_bodyFreeCount = 0;
	g_bodyHigh = 0;
	g_shapeFreeCount = 0;
	g_shapeHigh = 0;
}

EXPORT void bx_destroy_world( void )
{
	if ( g_hasWorld == false )
		return;
	b3DestroyWorld( g_world );
	for ( int i = 0; i < g_shapeHigh; ++i )
	{
		if ( g_shapeMesh[i] != NULL )
		{
			b3DestroyMesh( g_shapeMesh[i] );
			g_shapeMesh[i] = NULL;
		}
	}
	g_hasWorld = false;
}

EXPORT void bx_step( float dt, int subSteps )
{
	b3World_Step( g_world, dt, subSteps );
}

EXPORT void bx_set_gravity( float gx, float gy, float gz )
{
	b3World_SetGravity( g_world, (b3Vec3){ gx, gy, gz } );
}

EXPORT int bx_awake_body_count( void )
{
	return b3World_GetAwakeBodyCount( g_world );
}

EXPORT float bx_profile_step_ms( void )
{
	return b3World_GetProfile( g_world ).step;
}

// ---------------------------------------------------------------------------------------------
// Bodies

// type: 0 static, 1 kinematic, 2 dynamic
EXPORT int bx_create_body( int type, float px, float py, float pz, float qx, float qy, float qz, float qw )
{
	int h = AllocBodyHandle();
	if ( h < 0 )
		return -1;
	b3BodyDef def = b3DefaultBodyDef();
	def.type = (b3BodyType)type;
	def.position = (b3Pos){ px, py, pz };
	def.rotation = (b3Quat){ { qx, qy, qz }, qw };
	def.userData = (void*)(intptr_t)( h + 1 );
	g_bodies[h] = b3CreateBody( g_world, &def );
	return h;
}

EXPORT void bx_destroy_body( int h )
{
	b3BodyId id = g_bodies[h];
	if ( b3Body_IsValid( id ) == false )
		return;
	// Shapes are destroyed with the body. Release their handles and owned meshes.
	b3DestroyBody( id );
	for ( int s = 0; s < g_shapeHigh; ++s )
	{
		if ( g_shapeBody[s] == h )
			ReleaseShapeHandle( s );
	}
	g_bodyFree[g_bodyFreeCount++] = h;
}

// Writes 7 floats per body (px py pz qx qy qz qw) into out.
EXPORT void bx_get_transforms( const int32_t* handles, int count, float* out )
{
	for ( int i = 0; i < count; ++i )
	{
		b3BodyId id = g_bodies[handles[i]];
		b3WorldTransform t = b3Body_GetTransform( id );
		float* o = out + 7 * i;
		o[0] = (float)t.p.x;
		o[1] = (float)t.p.y;
		o[2] = (float)t.p.z;
		o[3] = t.q.v.x;
		o[4] = t.q.v.y;
		o[5] = t.q.v.z;
		o[6] = t.q.s;
	}
}

EXPORT void bx_body_set_transform( int h, float px, float py, float pz, float qx, float qy, float qz, float qw )
{
	b3Body_SetTransform( g_bodies[h], (b3Pos){ px, py, pz }, (b3Quat){ { qx, qy, qz }, qw } );
}

// Kinematic: move to the target over one step (gives correct contact velocities, e.g. boss hitboxes).
EXPORT void bx_body_set_target( int h, float px, float py, float pz, float qx, float qy, float qz, float qw,
								float dt )
{
	b3WorldTransform t = { (b3Pos){ px, py, pz }, (b3Quat){ { qx, qy, qz }, qw } };
	b3Body_SetTargetTransform( g_bodies[h], t, dt, true );
}

EXPORT void bx_body_set_linear_velocity( int h, float x, float y, float z )
{
	b3Body_SetLinearVelocity( g_bodies[h], (b3Vec3){ x, y, z } );
}

EXPORT void bx_body_set_angular_velocity( int h, float x, float y, float z )
{
	b3Body_SetAngularVelocity( g_bodies[h], (b3Vec3){ x, y, z } );
}

// scratch[0..2]
EXPORT void bx_body_get_linear_velocity( int h )
{
	b3Vec3 v = b3Body_GetLinearVelocity( g_bodies[h] );
	g_scratch.f[0] = v.x;
	g_scratch.f[1] = v.y;
	g_scratch.f[2] = v.z;
}

EXPORT void bx_body_apply_impulse( int h, float x, float y, float z )
{
	b3Body_ApplyLinearImpulseToCenter( g_bodies[h], (b3Vec3){ x, y, z }, true );
}

// scratch[0..2]
EXPORT void bx_body_get_angular_velocity( int h )
{
	b3Vec3 v = b3Body_GetAngularVelocity( g_bodies[h] );
	g_scratch.f[0] = v.x;
	g_scratch.f[1] = v.y;
	g_scratch.f[2] = v.z;
}

// Force (N) at a world point, applied over the next step. Off-center points add torque (buoyancy uprighting).
EXPORT void bx_body_apply_force_at( int h, float fx, float fy, float fz, float px, float py, float pz )
{
	b3Body_ApplyForce( g_bodies[h], (b3Vec3){ fx, fy, fz }, (b3Pos){ px, py, pz }, true );
}

EXPORT float bx_body_get_mass( int h )
{
	return b3Body_GetMass( g_bodies[h] );
}

EXPORT void bx_body_set_damping( int h, float linear, float angular )
{
	b3Body_SetLinearDamping( g_bodies[h], linear );
	b3Body_SetAngularDamping( g_bodies[h], angular );
}

EXPORT int bx_body_get_type( int h )
{
	return (int)b3Body_GetType( g_bodies[h] );
}

EXPORT int bx_body_is_awake( int h )
{
	return b3Body_IsAwake( g_bodies[h] ) ? 1 : 0;
}

EXPORT void bx_explode( float px, float py, float pz, float radius, float falloff, float impulsePerArea )
{
	b3ExplosionDef def = b3DefaultExplosionDef();
	def.position = (b3Pos){ px, py, pz };
	def.radius = radius;
	def.falloff = falloff;
	def.impulsePerArea = impulsePerArea;
	b3World_Explode( g_world, &def );
}

// ---------------------------------------------------------------------------------------------
// Shapes. All return a shape handle or -1.

EXPORT int bx_add_box( int body, float hx, float hy, float hz, float density, float friction, float restitution,
					   uint32_t category, uint32_t mask, int isSensor )
{
	b3BoxHull box = b3MakeBoxHull( hx, hy, hz );
	b3ShapeDef def = MakeShapeDef( density, friction, restitution, category, mask, isSensor );
	b3ShapeId id = b3CreateHullShape( g_bodies[body], &def, &box.base );
	return RegisterShape( body, id, NULL );
}

// Box with a local offset/rotation on the body (compound bodies, boss parts).
EXPORT int bx_add_box_local( int body, float hx, float hy, float hz, float px, float py, float pz, float qx,
							 float qy, float qz, float qw, float density, float friction, float restitution,
							 uint32_t category, uint32_t mask, int isSensor )
{
	b3BoxHull box = b3MakeBoxHull( hx, hy, hz );
	b3ShapeDef def = MakeShapeDef( density, friction, restitution, category, mask, isSensor );
	b3Transform xf = { (b3Vec3){ px, py, pz }, (b3Quat){ { qx, qy, qz }, qw } };
	b3ShapeId id = b3CreateTransformedHullShape( g_bodies[body], &def, &box.base, xf, (b3Vec3){ 1.0f, 1.0f, 1.0f } );
	return RegisterShape( body, id, NULL );
}

EXPORT int bx_add_sphere( int body, float cx, float cy, float cz, float radius, float density, float friction,
						  float restitution, uint32_t category, uint32_t mask, int isSensor )
{
	b3Sphere sphere = { (b3Vec3){ cx, cy, cz }, radius };
	b3ShapeDef def = MakeShapeDef( density, friction, restitution, category, mask, isSensor );
	b3ShapeId id = b3CreateSphereShape( g_bodies[body], &def, &sphere );
	return RegisterShape( body, id, NULL );
}

EXPORT int bx_add_capsule( int body, float x1, float y1, float z1, float x2, float y2, float z2, float radius,
						   float density, float friction, float restitution, uint32_t category, uint32_t mask,
						   int isSensor )
{
	b3Capsule capsule = { (b3Vec3){ x1, y1, z1 }, (b3Vec3){ x2, y2, z2 }, radius };
	b3ShapeDef def = MakeShapeDef( density, friction, restitution, category, mask, isSensor );
	b3ShapeId id = b3CreateCapsuleShape( g_bodies[body], &def, &capsule );
	return RegisterShape( body, id, NULL );
}

// Convex hull from a point cloud (xyz floats). Returns -1 if the hull is degenerate.
EXPORT int bx_add_hull( int body, const float* points, int pointCount, float density, float friction,
						float restitution, uint32_t category, uint32_t mask, int isSensor )
{
	b3HullData* hull = b3CreateHull( (const b3Vec3*)points, pointCount, 64 );
	if ( hull == NULL )
		return -1;
	b3ShapeDef def = MakeShapeDef( density, friction, restitution, category, mask, isSensor );
	b3ShapeId id = b3CreateHullShape( g_bodies[body], &def, hull );
	b3DestroyHull( hull ); // hull data is copied into the shape database
	return RegisterShape( body, id, NULL );
}

static b3MeshData* BuildMesh( const float* vertices, int vertexCount, const int32_t* indices, int triangleCount )
{
	b3MeshDef md = { 0 };
	md.vertices = (b3Vec3*)vertices;
	md.stride = 0;
	md.indices = (int32_t*)indices;
	md.vertexCount = vertexCount;
	md.triangleCount = triangleCount;
	md.weldVertices = true;
	md.weldTolerance = 0.001f;
	md.identifyEdges = true;
	return b3CreateMesh( &md, NULL, 0 );
}

// Takes ownership of mesh (freed with the shape).
static int AddMeshShape( int body, b3MeshData* mesh, float friction, uint32_t category, uint32_t mask )
{
	b3ShapeDef def = MakeShapeDef( 0.0f, friction, 0.0f, category, mask, 0 );
	b3ShapeId id = b3CreateMeshShape( g_bodies[body], &def, mesh, (b3Vec3){ 1.0f, 1.0f, 1.0f } );
	return RegisterShape( body, id, mesh );
}

// Triangle mesh (static bodies only). vertices: xyz floats, indices: 3 per triangle, CCW.
EXPORT int bx_add_mesh( int body, const float* vertices, int vertexCount, const int32_t* indices,
						int triangleCount, float friction, uint32_t category, uint32_t mask )
{
	b3MeshData* mesh = BuildMesh( vertices, vertexCount, indices, triangleCount );
	if ( mesh == NULL )
		return -1;
	return AddMeshShape( body, mesh, friction, category, mask );
}

// Box3D's internal allocator (core.c), so baked blocks are freed the way they were allocated
void* b3Alloc( size_t size );
void b3Free( void* mem, size_t size );

// Baked meshes: the collision data bx_add_mesh builds (welded vertices, BVH, edge flags) is one relocatable block
// (offsets, no pointers), so it can be built without a world, in a worker's own module, and copied in later. Building
// is most of the cost of a big mesh (~0.3 us per triangle); adding a baked block is a copy.
EXPORT b3MeshData* bx_bake_mesh( const float* vertices, int vertexCount, const int32_t* indices, int triangleCount )
{
	return BuildMesh( vertices, vertexCount, indices, triangleCount );
}

EXPORT int bx_mesh_bytes( const b3MeshData* mesh )
{
	return mesh->byteCount;
}

EXPORT void bx_free_mesh( b3MeshData* mesh )
{
	b3DestroyMesh( mesh );
}

// Memory for a baked block to be copied into (allocated the way b3DestroyMesh frees it).
EXPORT void* bx_alloc_mesh( int byteCount )
{
	return b3Alloc( byteCount );
}

// Adds a baked block copied into bx_alloc_mesh memory. Takes ownership; rejects (and frees) a block from another
// Box3D version or a damaged one.
EXPORT int bx_add_mesh_data( int body, b3MeshData* mesh, int byteCount, float friction, uint32_t category, uint32_t mask )
{
	if ( byteCount < (int)sizeof( b3MeshData ) || mesh->version != B3_MESH_VERSION || mesh->byteCount != byteCount || mesh->hash == 0 )
	{
		b3Free( mesh, byteCount );
		return -1;
	}
	return AddMeshShape( body, mesh, friction, category, mask );
}

EXPORT void bx_destroy_shape( int h )
{
	b3ShapeId id = g_shapes[h];
	if ( b3Shape_IsValid( id ) == false )
		return;
	b3DestroyShape( id, true );
	ReleaseShapeHandle( h );
}

EXPORT int bx_shape_body( int h )
{
	return g_shapeBody[h];
}

// ---------------------------------------------------------------------------------------------
// Queries

// Closest ray hit. Returns 1 on hit.
// scratch: f[0..2] point, f[3..5] normal, f[6] fraction, i[7] shape handle, i[8] body handle
EXPORT int bx_raycast( float ox, float oy, float oz, float tx, float ty, float tz, uint32_t mask )
{
	b3RayResult r = b3World_CastRayClosest( g_world, (b3Pos){ ox, oy, oz }, (b3Vec3){ tx, ty, tz },
											MakeQueryFilter( mask ) );
	if ( r.hit == false )
		return 0;
	int sh = ShapeHandleOf( r.shapeId );
	g_scratch.f[0] = (float)r.point.x;
	g_scratch.f[1] = (float)r.point.y;
	g_scratch.f[2] = (float)r.point.z;
	g_scratch.f[3] = r.normal.x;
	g_scratch.f[4] = r.normal.y;
	g_scratch.f[5] = r.normal.z;
	g_scratch.f[6] = r.fraction;
	g_scratch.i[7] = sh;
	g_scratch.i[8] = sh >= 0 ? g_shapeBody[sh] : -1;
	return 1;
}

typedef struct CastContext
{
	float fraction;
	b3ShapeId shapeId;
	b3Pos point;
	b3Vec3 normal;
	bool hit;
} CastContext;

static float ClosestCastFcn( b3ShapeId shapeId, b3Pos point, b3Vec3 normal, float fraction,
							 uint64_t userMaterialId, int triangleIndex, int childIndex, void* context )
{
	(void)userMaterialId;
	(void)triangleIndex;
	(void)childIndex;
	CastContext* c = (CastContext*)context;
	if ( fraction < c->fraction )
	{
		c->fraction = fraction;
		c->shapeId = shapeId;
		c->point = point;
		c->normal = normal;
		c->hit = true;
	}
	// clip the cast to the closest hit so far
	return fraction;
}

// Sweep a sphere (radius 0 segment = sphere, or capsule if p1 != p2) from origin along translation.
// Points are relative to origin. Returns 1 on hit; scratch layout matches bx_raycast.
EXPORT int bx_shape_cast( float ox, float oy, float oz, float x1, float y1, float z1, float x2, float y2, float z2,
						  float radius, float tx, float ty, float tz, uint32_t mask )
{
	b3Vec3 points[2] = { { x1, y1, z1 }, { x2, y2, z2 } };
	b3ShapeProxy proxy = { points, 2, radius };
	CastContext c = { 1.0f, b3_nullShapeId, { 0 }, { 0 }, false };
	b3World_CastShape( g_world, (b3Pos){ ox, oy, oz }, &proxy, (b3Vec3){ tx, ty, tz }, MakeQueryFilter( mask ),
					   ClosestCastFcn, &c );
	if ( c.hit == false )
		return 0;
	int sh = ShapeHandleOf( c.shapeId );
	g_scratch.f[0] = (float)c.point.x;
	g_scratch.f[1] = (float)c.point.y;
	g_scratch.f[2] = (float)c.point.z;
	g_scratch.f[3] = c.normal.x;
	g_scratch.f[4] = c.normal.y;
	g_scratch.f[5] = c.normal.z;
	g_scratch.f[6] = c.fraction;
	g_scratch.i[7] = sh;
	g_scratch.i[8] = sh >= 0 ? g_shapeBody[sh] : -1;
	return 1;
}

typedef struct OverlapContext
{
	int count;
	int capacity;
} OverlapContext;

static bool OverlapFcn( b3ShapeId shapeId, void* context )
{
	OverlapContext* c = (OverlapContext*)context;
	if ( c->count >= c->capacity )
		return false;
	g_scratch.i[c->count++] = ShapeHandleOf( shapeId );
	return true;
}

// Sphere/capsule overlap. Writes shape handles to scratch.i[0..n). Returns n.
EXPORT int bx_overlap( float ox, float oy, float oz, float x1, float y1, float z1, float x2, float y2, float z2,
					   float radius, uint32_t mask )
{
	b3Vec3 points[2] = { { x1, y1, z1 }, { x2, y2, z2 } };
	b3ShapeProxy proxy = { points, 2, radius };
	OverlapContext c = { 0, SCRATCH_FLOATS };
	b3World_OverlapShape( g_world, (b3Pos){ ox, oy, oz }, &proxy, MakeQueryFilter( mask ), OverlapFcn, &c );
	return c.count;
}

// ---------------------------------------------------------------------------------------------
// Character mover (collide-and-slide). Mirrors samples/geometric_mover.cpp.

typedef struct MoverContext
{
	b3CollisionPlane planes[MAX_MOVER_PLANES];
	int shapes[MAX_MOVER_PLANES];
	int count;
} MoverContext;

// Capsule vs triangle mesh returns a plane for every triangle within the capsule radius, each from its own
// closest point. On a curved mesh (a swept ramp, terrain, a prism side) neighbouring triangles at slightly
// different angles each report a contact; the ones whose closest point is a shared edge also report tilted
// normals (up to ~37 degrees even on a flat floor when the ground probe lowers the capsule 8 cm into it).
// Feeding all of them to the plane solver over-constrains the move: the capsule gets pushed sideways off the
// surface and clipped into kicks at every triangle seam. Keep the deepest plane, and only planes that differ
// from it by a real corner (more than ~45 degrees away, e.g. floor + wall). Shallower near-coplanar triangle
// planes add nothing but jitter.
static bool MoverPlaneFcn( b3ShapeId shapeId, const b3PlaneResult* results, int count, void* context )
{
	MoverContext* m = (MoverContext*)context;
	int sh = ShapeHandleOf( shapeId );
	int primary = -1;
	if ( b3Shape_GetType( shapeId ) == b3_meshShape )
	{
		float deepest = -FLT_MAX;
		for ( int i = 0; i < count; ++i )
		{
			if ( results[i].plane.offset > deepest )
			{
				deepest = results[i].plane.offset;
				primary = i;
			}
		}
	}
	const b3Vec3 primaryNormal = primary >= 0 ? results[primary].plane.normal : (b3Vec3){ 0, 1, 0 };
	for ( int i = 0; i < count && m->count < MAX_MOVER_PLANES; ++i )
	{
		if ( primary >= 0 && i != primary )
		{
			const b3Vec3 n = results[i].plane.normal;
			const float dot = n.x * primaryNormal.x + n.y * primaryNormal.y + n.z * primaryNormal.z;
			if ( dot > 0.7071068f ) // cos(45°): same smooth patch as the deepest contact
				continue;
		}
		m->planes[m->count] = (b3CollisionPlane){
			.plane = results[i].plane,
			.pushLimit = FLT_MAX,
			.push = 0.0f,
			.clipVelocity = true,
		};
		m->shapes[m->count] = sh;
		m->count += 1;
	}
	return true;
}

static bool MoverSensorFilter( b3ShapeId shapeId, void* context )
{
	(void)context;
	return b3Shape_IsSensor( shapeId ) == false;
}

// Move a capsule (center1/center2 relative to position) by velocity * dt with collide-and-slide.
// Velocity is clipped against the contact planes (Quake ClipVelocity with overbounce 1).
//
// scratch output:
//   f[0..2] new position, f[3..5] new velocity, i[6] plane count N,
//   then N planes of 5 floats from f[8]: nx ny nz offset shapeHandle(int)
EXPORT void bx_mover_move( float px, float py, float pz, float x1, float y1, float z1, float x2, float y2,
						   float z2, float radius, float vx, float vy, float vz, float dt, uint32_t mask )
{
	b3Capsule capsule = { (b3Vec3){ x1, y1, z1 }, (b3Vec3){ x2, y2, z2 }, radius };
	b3Pos position = { px, py, pz };
	b3Vec3 velocity = { vx, vy, vz };
	b3Pos target = { px + dt * vx, py + dt * vy, pz + dt * vz };
	b3QueryFilter filter = MakeQueryFilter( mask );

	MoverContext m;
	m.count = 0;
	const float tolerance = 0.01f;

	for ( int iteration = 0; iteration < 5; ++iteration )
	{
		m.count = 0;
		b3World_CollideMover( g_world, position, &capsule, filter, MoverPlaneFcn, &m );

		// Drop sensor planes (triggers don't block)
		int w = 0;
		for ( int i = 0; i < m.count; ++i )
		{
			int sh = m.shapes[i];
			if ( sh >= 0 && b3Shape_IsSensor( g_shapes[sh] ) )
				continue;
			m.planes[w] = m.planes[i];
			m.shapes[w] = m.shapes[i];
			w += 1;
		}
		m.count = w;

		b3Vec3 targetDelta = b3SubPos( target, position );
		b3PlaneSolverResult result = b3SolvePlanes( targetDelta, m.planes, m.count );
		float fraction = b3World_CastMover( g_world, position, &capsule, result.delta, filter, MoverSensorFilter, NULL );
		b3Vec3 delta = b3MulSV( fraction, result.delta );
		position = b3OffsetPos( position, delta );

		if ( b3LengthSquared( delta ) < tolerance * tolerance )
			break;
	}

	velocity = b3ClipVector( velocity, m.planes, m.count );

	g_scratch.f[0] = (float)position.x;
	g_scratch.f[1] = (float)position.y;
	g_scratch.f[2] = (float)position.z;
	g_scratch.f[3] = velocity.x;
	g_scratch.f[4] = velocity.y;
	g_scratch.f[5] = velocity.z;
	g_scratch.i[6] = m.count;
	for ( int i = 0; i < m.count; ++i )
	{
		float* o = g_scratch.f + 8 + 5 * i;
		o[0] = m.planes[i].plane.normal.x;
		o[1] = m.planes[i].plane.normal.y;
		o[2] = m.planes[i].plane.normal.z;
		o[3] = m.planes[i].plane.offset;
		g_scratch.i[8 + 5 * i + 4] = m.shapes[i];
	}
}

// Contact planes for a capsule at a position, without moving it (ground/surf categorization).
// Sensors are skipped. scratch: i[0] = N, then N planes of 5 floats from f[8] (same layout as bx_mover_move).
EXPORT int bx_mover_planes( float px, float py, float pz, float x1, float y1, float z1, float x2, float y2,
							float z2, float radius, uint32_t mask )
{
	b3Capsule capsule = { (b3Vec3){ x1, y1, z1 }, (b3Vec3){ x2, y2, z2 }, radius };
	MoverContext m;
	m.count = 0;
	b3World_CollideMover( g_world, (b3Pos){ px, py, pz }, &capsule, MakeQueryFilter( mask ), MoverPlaneFcn, &m );
	int n = 0;
	for ( int i = 0; i < m.count; ++i )
	{
		int sh = m.shapes[i];
		if ( sh >= 0 && b3Shape_IsSensor( g_shapes[sh] ) )
			continue;
		float* o = g_scratch.f + 8 + 5 * n;
		o[0] = m.planes[i].plane.normal.x;
		o[1] = m.planes[i].plane.normal.y;
		o[2] = m.planes[i].plane.normal.z;
		o[3] = m.planes[i].plane.offset;
		g_scratch.i[8 + 5 * n + 4] = sh;
		n += 1;
	}
	g_scratch.i[0] = n;
	return n;
}

// ---------------------------------------------------------------------------------------------
// Sensor events. Writes pairs (sensorShape, visitorShape) to scratch.i. Returns pair count.
// begin != 0 for begin-touch events, 0 for end-touch.
EXPORT int bx_sensor_events( int begin )
{
	b3SensorEvents ev = b3World_GetSensorEvents( g_world );
	int n = 0;
	int cap = SCRATCH_FLOATS / 2;
	if ( begin )
	{
		for ( int i = 0; i < ev.beginCount && n < cap; ++i, ++n )
		{
			g_scratch.i[2 * n] = ShapeHandleOf( ev.beginEvents[i].sensorShapeId );
			g_scratch.i[2 * n + 1] = ShapeHandleOf( ev.beginEvents[i].visitorShapeId );
		}
	}
	else
	{
		for ( int i = 0; i < ev.endCount && n < cap; ++i, ++n )
		{
			g_scratch.i[2 * n] = ShapeHandleOf( ev.endEvents[i].sensorShapeId );
			g_scratch.i[2 * n + 1] = ShapeHandleOf( ev.endEvents[i].visitorShapeId );
		}
	}
	return n;
}
