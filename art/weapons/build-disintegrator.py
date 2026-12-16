# Build the Disintegrator (concept art revision R2-X, art/weapons/concepts/disintegrator.png) and export it to
# art/weapons/disintegrator-game.glb.
# Run: /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python art/weapons/build-disintegrator.py
#       (add `-- --render` to also write previews to art/weapons/disintegrator-previews/)
#
# Output frame (same as the other held guns): barrel along -X, up +Z (glTF +Y), hand on the grip at the origin.
# The concept's green lights use the game's amber accent (#ffb428).
import math
import os
import sys

import bpy
import bmesh
from mathutils import Matrix, Vector

bpy.ops.wm.read_factory_settings(use_empty=True)

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'disintegrator-game.glb')
PREVIEWS = os.path.join(HERE, 'disintegrator-previews')

L = 1.62  # total length of the gun in the file (m): muzzle at x = 0, back of the loop at x = L
HAND = Vector((1.100, 0.0, -0.190))  # where the right hand holds it (file coordinates, before centering)


def X(t):
    """Length fractions (0 = muzzle, 1 = back of the loop) to metres."""
    return t * L


def srgb(hex_color):
    """sRGB hex to linear RGB (Blender's material colors are linear)."""
    out = []
    for i in (16, 8, 0):
        c = ((hex_color >> i) & 255) / 255
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return tuple(out)


def material(name, base, metallic, rough, emit=None, strength=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Base Color'].default_value = (*base, 1)
    bsdf.inputs['Metallic'].default_value = metallic
    bsdf.inputs['Roughness'].default_value = rough
    if emit is not None:
        bsdf.inputs['Emission Color'].default_value = (*emit, 1)
        bsdf.inputs['Emission Strength'].default_value = strength
    m.diffuse_color = (*base, 1)
    return m


GOLD = srgb(0xFFB428)
BODY = material('Body  /  Gunmetal', srgb(0x525F70), 0.24, 0.69)
SHELL = material('Shell  /  Steel', srgb(0x9FAFC4), 0.38, 0.59)
PANEL = material('Panel  /  Graphite', srgb(0x6A7A8F), 0.20, 0.72)
GRIP = material('Grip  /  Polymer', srgb(0x2D3440), 0.04, 0.84)
DARK = material('Recess  /  Void', srgb(0x07090C), 0.1, 0.78)
TRIM = material('Trim  /  Satin', srgb(0xADB7C4), 0.38, 0.56)
# The neon: seams and edge lines, the window core, the emitter and hairlines.
GLOW = material('Light  /  Amber seam', GOLD, 0.0, 0.68, GOLD, 1.05)
CORE = material('Light  /  Amber core', srgb(0xFFD06A), 0.0, 0.62, GOLD, 1.8)


def new_object(name, verts, faces, mat):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    me.validate()
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    ob.data.materials.append(mat)
    return ob


def finish(ob, bevel=0.0035):
    """Outward normals, then a chamfer on every hard edge (flat shading keeps the facets crisp)."""
    me = ob.data
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    if bevel:
        bpy.context.view_layer.objects.active = ob
        mod = ob.modifiers.new('chamfer', 'BEVEL')
        mod.width = bevel
        mod.segments = 1
        mod.limit_method = 'ANGLE'
        mod.angle_limit = math.radians(25)
        mod.use_clamp_overlap = True
        bpy.ops.object.modifier_apply(modifier=mod.name)
    return ob


def shell(name, rings, mat, cap_start=True, cap_end=True, bevel=0.0035):
    """Solid between consecutive rings of the same length (each ring a list of points)."""
    n = len(rings[0])
    verts = [p for ring in rings for p in ring]
    faces = []
    for i in range(len(rings) - 1):
        a, b = i * n, (i + 1) * n
        for k in range(n):
            k2 = (k + 1) % n
            faces.append((a + k, a + k2, b + k2, b + k))
    if cap_start:
        faces.append(tuple(range(n - 1, -1, -1)))
    if cap_end:
        faces.append(tuple(range(len(verts) - n, len(verts))))
    return finish(new_object(name, verts, faces, mat), bevel)


def ring_frame(name, outer, inner, half_y, mat, bevel=0.003):
    """A flat frame: an outer and an inner loop in the XZ plane, extruded across Y."""
    n = len(outer)
    verts = []
    for y in (-half_y, half_y):
        for x, z in outer:
            verts.append((x, y, z))
        for x, z in inner:
            verts.append((x, y, z))
    o0, i0, o1, i1 = 0, n, 2 * n, 3 * n
    faces = []
    for k in range(n):
        k2 = (k + 1) % n
        faces.append((o0 + k, o0 + k2, i0 + k2, i0 + k))  # front face
        faces.append((o1 + k2, o1 + k, i1 + k, i1 + k2))  # back face
        faces.append((o0 + k2, o0 + k, o1 + k, o1 + k2))  # outer wall
        faces.append((i0 + k, i0 + k2, i1 + k2, i1 + k))  # inner wall
    return finish(new_object(name, verts, faces, mat), bevel)


def bar(name, a, b, width_y, thickness, mat, bevel=0.0015, center_y=0.0):
    """A chamfered bar from a to b (XZ points) with a rectangular cross-section."""
    a, b = (Vector((x, center_y, z)) for x, z in (a, b))
    d = (b - a)
    if d.length == 0:
        raise ValueError('zero-length bar')
    n = Vector((-d.z, 0, d.x)).normalized()
    ha, hb = a + n * thickness * 0.5, a - n * thickness * 0.5
    ta, tb = b + n * thickness * 0.5, b - n * thickness * 0.5
    verts = []
    for y in (center_y - width_y / 2, center_y + width_y / 2):
        for p in (ha, hb, tb, ta):
            verts.append((p.x, y, p.z))
    faces = [(0, 1, 2, 3), (7, 6, 5, 4), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)]
    return finish(new_object(name, verts, faces, mat), bevel)


def disc(name, x0, x1, r, mat, seg=28, bevel=0.0):
    """A short cylinder along X (closed, so its normals are unambiguous)."""
    rings = []
    for x in (x0, x1):
        rings.append([(x, r * math.cos(2 * math.pi * i / seg), r * math.sin(2 * math.pi * i / seg)) for i in range(seg)])
    return shell(name, rings, mat, bevel=bevel)


def octagon(w, h, c):
    """Rectangle half-width w, half-height h with the four corners cut by c."""
    return [(-w + c, h), (w - c, h), (w, h - c), (w, -h + c), (w - c, -h), (-w + c, -h), (-w, -h + c), (-w, h - c)]


def profile(w, top, bottom, c):
    """An 8-sided upright section from `bottom` to `top`, corner cut c."""
    return [(-w + c, top), (w - c, top), (w, top - c), (w, bottom + c), (w - c, bottom), (-w + c, bottom), (-w, bottom + c), (-w, top - c)]


def ring_at(x, points):
    return [(x, y, z) for y, z in points]


def hexagon(cx, cz, rx, rz):
    return [(cx + rx * math.cos(math.pi / 6 + i * math.pi / 3), cz + rz * math.sin(math.pi / 6 + i * math.pi / 3)) for i in range(6)]


# --- the model ---------------------------------------------------------------------------------------------------

# Barrel: an octagonal tube with a flared muzzle collar and the long light seam.
shell('barrel', [
    ring_at(X(0.000), octagon(0.052, 0.054, 0.016)),
    ring_at(X(0.004), octagon(0.059, 0.061, 0.019)),
    ring_at(X(0.044), octagon(0.059, 0.061, 0.019)),
    ring_at(X(0.054), octagon(0.050, 0.052, 0.016)),
    ring_at(X(0.550), octagon(0.050, 0.052, 0.016)),
], BODY)

# The lighter rail along the top of the barrel.
rail = [(-0.023, 0.048), (0.023, 0.048), (0.017, 0.058), (-0.017, 0.058)]
shell('barrel rail', [ring_at(X(t), rail) for t in (0.055, 0.062, 0.535, 0.545)], SHELL)

# Layer the emitter faces from back to front, clear of the barrel cap.
disc('muzzle lip', -0.002, 0.002, 0.047, SHELL)
disc('muzzle ring', -0.003, 0.0, 0.040, GLOW)
disc('muzzle bore', -0.004, 0.0, 0.032, DARK)
disc('muzzle glow', -0.005, 0.0, 0.020, CORE)

for side in (1, -1):
    y0, y1 = sorted((side * 0.0495, side * 0.0528))
    # the seam runs the length of the barrel
    verts = [
        (X(0.020), y0, 0.012), (X(0.020), y1, 0.012), (X(0.545), y1, 0.012), (X(0.545), y0, 0.012),
        (X(0.020), y0, 0.020), (X(0.020), y1, 0.020), (X(0.545), y1, 0.020), (X(0.545), y0, 0.020),
    ]
    finish(new_object(f'seam {side}', verts, [(0, 1, 2, 3), (7, 6, 5, 4), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)], GLOW), 0.0008)
    # the dark groove below it
    verts = [
        (X(0.030), y0, -0.010), (X(0.030), y1, -0.010), (X(0.545), y1, -0.010), (X(0.545), y0, -0.010),
        (X(0.030), y0, -0.004), (X(0.030), y1, -0.004), (X(0.545), y1, -0.004), (X(0.545), y0, -0.004),
    ]
    finish(new_object(f'groove {side}', verts, [(0, 1, 2, 3), (7, 6, 5, 4), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)], DARK), 0.0008)
    # vent dashes near the muzzle and the receiver: a thin slanted plate a hair proud of the side face
    for group, z in ((0.090, -0.030), (0.470, -0.030)):
        for i in range(3):
            t = group + i * 0.022
            verts = [
                (X(t), y0, z), (X(t), y1, z), (X(t + 0.013), y1, z + 0.012), (X(t + 0.013), y0, z + 0.012),
                (X(t), y0, z + 0.003), (X(t), y1, z + 0.003), (X(t + 0.013), y1, z + 0.015), (X(t + 0.013), y0, z + 0.015),
            ]
            finish(new_object(f'vent {side} {group} {i}', verts, [(0, 1, 2, 3), (7, 6, 5, 4), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)], GLOW), 0.0006)

# Receiver: the tall faceted block behind the barrel.
shell('receiver', [
    ring_at(X(0.500), profile(0.053, 0.052, -0.062, 0.016)),
    ring_at(X(0.545), profile(0.060, 0.070, -0.094, 0.020)),
    ring_at(X(0.585), profile(0.062, 0.070, -0.135, 0.022)),
    ring_at(X(0.620), profile(0.064, 0.072, -0.152, 0.024)),
    ring_at(X(0.680), profile(0.064, 0.072, -0.152, 0.024)),
    ring_at(X(0.720), profile(0.060, 0.070, -0.150, 0.022)),
    ring_at(X(0.745), profile(0.054, 0.062, -0.140, 0.020)),
], BODY)

# Faceted underside above the support palm, closing the gap to the hand in the carry pose.
shell('lower panel', [
    ring_at(X(0.444), profile(0.033, -0.041, -0.057, 0.006)),
    ring_at(X(0.501), profile(0.044, -0.040, -0.119, 0.012)),
    ring_at(X(0.545), profile(0.045, -0.060, -0.126, 0.013)),
    ring_at(X(0.586), profile(0.040, -0.096, -0.153, 0.012)),
    ring_at(X(0.630), profile(0.038, -0.105, -0.152, 0.010)),
], PANEL)

# The steel spine over the receiver: it climbs to the raised housing behind the sight.
spine = [(t, profile(w, top, bottom, c)) for t, w, top, bottom, c in (
    (0.535, 0.020, 0.052, 0.044, 0.006),
    (0.545, 0.026, 0.072, 0.060, 0.008),
    (0.640, 0.027, 0.080, 0.066, 0.009),
    (0.665, 0.030, 0.092, 0.066, 0.010),
    (0.720, 0.029, 0.090, 0.066, 0.010),
    (0.745, 0.024, 0.074, 0.060, 0.008),
)]
shell('spine', [ring_at(X(t), p) for t, p in spine], SHELL)

# The flush sight lens on the spine, and the pilot light in the housing.
bar('sight', (X(0.560), 0.074), (X(0.605), 0.078), 0.024, 0.004, CORE, bevel=0.0012)
bar('housing light', (X(0.664), 0.092), (X(0.700), 0.091), 0.030, 0.0042, GLOW, bevel=0.0012)

# Side plate on the receiver and its screws.
for side in (1, -1):
    y = side * 0.0648
    verts = []
    for yy in (side * 0.0625, y):
        for x, z in ((X(0.600), -0.118), (X(0.600), -0.060), (X(0.700), -0.052), (X(0.712), -0.124)):
            verts.append((x, yy, z))
    faces = [(0, 1, 2, 3), (7, 6, 5, 4), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)]
    finish(new_object(f'side plate {side}', verts, faces, PANEL), 0.0018)
    for i, (t, z) in enumerate(((0.613, -0.100), (0.700, -0.096))):
        stud = disc(f'screw {side} {i}', 0.0640, 0.0672, 0.0075, TRIM, seg=12)
        stud.data.transform(Matrix.Translation((X(t), 0, z)) @ Matrix.Rotation(side * math.pi / 2, 4, 'Z'))

# Set the amber window inside a dark gasket so its rim survives bloom.
for side in (1, -1):
    crystal = hexagon(X(0.655), -0.005, 0.069, 0.024)
    shell(f'core {side}', [
        [(x, side * 0.0560, z) for x, z in crystal],
        [(x, side * 0.0680, z) for x, z in crystal],
    ], CORE, bevel=0.0018)
    frame_mid = hexagon(X(0.655), -0.005, 0.080, 0.034)
    frame_out = hexagon(X(0.655), -0.005, 0.094, 0.046)
    for label, outer, inner, mat in [('gasket', frame_mid, crystal, DARK), ('frame', frame_out, frame_mid, SHELL)]:
        ob = ring_frame(f'window {label} {side}', outer, inner, 0.006, mat, bevel=0.0015)
        ob.data.transform(Matrix.Translation((0, side * 0.065, 0)))
    bar(f'window brace {side}', (X(0.660), -0.032), (X(0.646), 0.020), 0.006, 0.010, PANEL,
        center_y=side * 0.070)
    bar(f'panel edge {side}', (X(0.540), 0.035), (X(0.617), 0.035), 0.007, 0.008, SHELL,
        center_y=side * 0.061)

# Trigger guard: an angular ring in front of the grip.
ring_frame('trigger guard',
           [(X(0.583), -0.150), (X(0.655), -0.150), (X(0.663), -0.252), (X(0.605), -0.252)],
           [(X(0.594), -0.164), (X(0.642), -0.164), (X(0.648), -0.238), (X(0.611), -0.238)],
           0.024, BODY, bevel=0.0025)
bar('trigger', (X(0.633), -0.158), (X(0.622), -0.216), 0.020, 0.011, BODY, bevel=0.0018)
bar('trigger pin', (X(0.638), -0.150), (X(0.638), -0.146), 0.030, 0.010, TRIM, bevel=0.001)

# Grip.
def grip_ring(z, cx, sx, sy, c):
    pts = [(-sx + c, -sy), (sx - c, -sy), (sx, -sy + c), (sx, sy - c), (sx - c, sy), (-sx + c, sy), (-sx, sy - c), (-sx, -sy + c)]
    return [(cx + u, v, z) for u, v in pts]


shell('grip', [
    grip_ring(-0.150, X(0.674), 0.038, 0.026, 0.010),
    grip_ring(-0.230, X(0.684), 0.037, 0.025, 0.010),
    grip_ring(-0.330, X(0.699), 0.035, 0.024, 0.009),
    grip_ring(-0.378, X(0.710), 0.032, 0.022, 0.008),
], GRIP)
# Gold line down the back of the grip.
bar('grip light', (X(0.699), -0.158), (X(0.729), -0.366), 0.014, 0.004, GLOW, bevel=0.001)
bar('grip toe', (X(0.686), -0.372), (X(0.733), -0.372), 0.048, 0.020, PANEL, bevel=0.004)

# The open loop behind the grip: one angular frame with the light running round it.
loop_out = [
    (X(0.720), 0.074), (X(0.870), 0.070), (X(0.946), 0.048), (X(1.000), -0.110),
    (X(0.996), -0.190), (X(0.880), -0.283), (X(0.789), -0.339), (X(0.718), -0.342),
]
loop_in = [
    (X(0.765), -0.004), (X(0.845), -0.010), (X(0.912), -0.030), (X(0.945), -0.119),
    (X(0.941), -0.157), (X(0.867), -0.223), (X(0.789), -0.270), (X(0.763), -0.231),
]
ring_frame('loop', loop_out, loop_in, 0.030, BODY, bevel=0.0035)
# Follow the facets so the lights stay flush from the gameplay camera behind the player.
for i in (1, 2, 3, 6):
    bar(f'loop light {i}', loop_out[i], loop_out[i + 1], 0.044, 0.006, GLOW, bevel=0.001)
for side in (-1, 1):
    bar(f'loop seam {side}', (X(0.802), 0.032), (X(0.915), 0.014), 0.004, 0.008, GLOW,
        bevel=0.0008, center_y=side * 0.030)

# Rear housing cap (the chunk above the loop's front) with a light strip.
shell('rear housing', [
    ring_at(X(0.735), profile(0.050, 0.076, -0.120, 0.012)),
    ring_at(X(0.745), profile(0.056, 0.086, -0.130, 0.014)),
    ring_at(X(0.800), profile(0.056, 0.082, -0.140, 0.014)),
    ring_at(X(0.812), profile(0.048, 0.070, -0.132, 0.012)),
], BODY)

# --- export ------------------------------------------------------------------------------------------------------

meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
bpy.ops.object.select_all(action='DESELECT')
for o in meshes:
    o.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
bpy.ops.object.join()
gun = bpy.context.view_layer.objects.active
gun.name = 'disintegrator'
gun.data.transform(Matrix.Translation(-HAND))
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

co = [v.co for v in gun.data.vertices]
tip = Vector((min(c.x for c in co), 0.0, 0.19))
print('LENGTH', round(max(c.x for c in co) - min(c.x for c in co), 4))
print('TIP (glTF)', tuple(round(c, 4) for c in (tip.x, tip.z, -tip.y)))
print('VERTS', len(co), 'TRIS', sum(len(p.vertices) - 2 for p in gun.data.polygons))

bpy.ops.export_scene.gltf(
    filepath=OUT, export_format='GLB', use_selection=False, export_apply=True, export_yup=True,
    export_materials='EXPORT', export_cameras=False, export_lights=False,
)
print('wrote', OUT, os.path.getsize(OUT))

# --- previews (optional) -----------------------------------------------------------------------------------------

if '--render' in sys.argv:
    os.makedirs(PREVIEWS, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_EEVEE_NEXT' if 'BLENDER_EEVEE_NEXT' in {i.identifier for i in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items} else 'BLENDER_EEVEE'
    scene.render.resolution_x, scene.render.resolution_y = 1400, 700
    scene.render.film_transparent = False
    scene.eevee.taa_render_samples = 48
    world = bpy.data.worlds.new('preview')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.004, 0.008, 0.016, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 1.0
    scene.world = world

    light_target = bpy.data.objects.new('target', None)
    scene.collection.objects.link(light_target)

    def area(name, loc, power, color, size):
        data = bpy.data.lights.new(name, 'AREA')
        data.energy = power
        data.color = color
        data.size = size
        ob = bpy.data.objects.new(name, data)
        scene.collection.objects.link(ob)
        ob.location = loc
        c = ob.constraints.new('TRACK_TO')
        c.target = light_target
        c.track_axis = 'TRACK_NEGATIVE_Z'
        c.up_axis = 'UP_Y'
        return ob

    area('key', (0.2, -1.6, 1.9), 260, (1.0, 0.93, 0.85), 2.2)
    area('fill', (2.2, -1.2, 0.4), 90, (0.75, 0.85, 1.0), 2.6)
    area('rim', (1.0, 1.8, 1.2), 160, (0.85, 0.9, 1.0), 1.8)

    cam_data = bpy.data.cameras.new('cam')
    cam = bpy.data.objects.new('cam', cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    track = cam.constraints.new('TRACK_TO')
    track.target = light_target
    track.track_axis = 'TRACK_NEGATIVE_Z'
    track.up_axis = 'UP_Y'
    center = (gun.bound_box[0][0] + gun.bound_box[6][0]) / 2
    light_target.location = (center, 0, -0.045)

    views = {
        'profile': ((center, -4.2, -0.045), True, 1.85),
        'three-quarter': ((0.55, -3.1, 1.25), True, 1.95),
        'front-quarter': ((-2.6, -2.0, 0.85), True, 1.8),
        'top': ((center, 0.001, 4.0), True, 1.9),
    }
    for name, (loc, ortho, scale) in views.items():
        cam.location = loc
        cam_data.type = 'ORTHO' if ortho else 'PERSP'
        cam_data.ortho_scale = scale
        cam_data.lens = 60
        scene.render.filepath = os.path.join(PREVIEWS, f'{name}.png')
        bpy.ops.render.render(write_still=True)
        print('rendered', scene.render.filepath)
