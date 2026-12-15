"""Blender 5.2: blender -b <Midnight Lily quad remesh.blend> -P art/characters/export-clinic.py

Repose and resurface the original unrigged remesh. All measurements below are
metres in the upright source frame. The input .blend is never saved.
"""
from pathlib import Path
import math
import runpy

import bpy
import bmesh
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

obj = bpy.context.scene.objects['output']
mesh = obj.data
bpy.context.view_layer.objects.active = obj
bpy.ops.object.select_all(action='DESELECT')
obj.select_set(True)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
if mesh.has_custom_normals:
    bpy.ops.mesh.customdata_custom_splitnormals_clear()
obj.name = 'Lily'


def ramp(lo, hi, value):
    t = np.clip((value - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def bell(value, width):
    return np.exp(-(value / width) ** 2)


x, back, h = np.array([v.co[:] for v in mesh.vertices]).T
side = np.sign(x)
w = abs(x)
edges = np.array([e.vertices[:] for e in mesh.edges])
src, dst = np.vstack([edges, edges[:, ::-1]]).T
degree = np.maximum(1, np.bincount(src, minlength=len(x)))
neighbors = [[] for _ in x]
for i, j in zip(src, dst):
    neighbors[i].append(j)


def smooth(values, iterations):
    for _ in range(iterations):
        values = .36*values + .64*np.bincount(src, values[dst], minlength=len(x))/degree
    return values


def trace_limbs(start, limit):
    # The insides of the sleeves and hem almost touch the skin. Walk actual
    # mesh edges from fingers/toes to just inside each opening, before the
    # remesh welds the surfaces together. Each limb is a distinct island here.
    indices = list(np.flatnonzero(start))
    found = start.copy()
    for i in indices:
        for j in neighbors[i]:
            if not found[j] and h[j] < limit:
                found[j] = True
                indices.append(j)
    return found


arms = trace_limbs((h < -.03) & (w > .23), .35)
legs = trace_limbs(h < -.5, -.022)
assert 4500 < arms.sum() < 5100 and 17000 < legs.sum() < 18000, 'Unexpected remesh topology'
# Use the source painting to locate the hair, including the locks draped
# over each shoulder. Reject isolated flecks and white streaks on the curls.
atlas = bpy.data.images['texture_0.png']
width, height = atlas.size
pixels = np.empty(width*height*4, np.float32)
atlas.pixels.foreach_get(pixels)
uv = np.array([v.uv[:] for v in mesh.uv_layers.active.data])
loops = np.array([loop.vertex_index for loop in mesh.loops])
texels = pixels.reshape(height, width, 4)[tuple(((uv % 1)*[width, height]).astype(int)[:, ::-1].T)]
red = np.bincount(loops, texels[:, 0]) / np.maximum(1, np.bincount(loops))
# A conservative mask keeps the hair colour out of the cheeks and shoulders.
face = (h > .667) & (h < .81) & (back < -.039) & (w < .073)
neckline = .596 + .012*(w/.056)**2
neck = (h > neckline) & (h < .704) & (w < .056) & (back < .039) & (back > -.051)
locks = (h > .335) & ((h > .601) | (back > .074) | ((h > .42) & (back < -.042) & (w > .047)))
dark = smooth((red < .28).astype(float), 6)
hair = locks & ((dark > .32) | (h > .837) | ((h > .616) & ((back > .055) | (w >= .096))))
hair &= ~(face & (w < .048) & (h < .745)) & ~neck
head = (h > .616) | neck
# Extend the skin just inside the openings. Stop well before the outer
# sleeve so no flesh tone can jump onto the fabric.
inside = arms | legs
for _ in range(5):
    inside[dst[inside[src]]] = True
# Where the thighs merge, follow the inner surface a little farther than
# the sides. Bound the walk so it cannot double back over the hem.
lining = (w < .145) & (h < .044) & (back > -.134) & (back < .083)
for _ in range(7):
    inside[dst[inside[src] & lining[dst]]] = True
skin = inside | (head & ~hair)
shirt = ~(skin | hair)

# Compress the hair at the nape and fan the long locks out on the slab.
spread = ramp(.365, .55, h) * ramp(.02, .15, back)
xx = x * (1 + spread * (.16 + .68 * ramp(.85, .43, h)))
up = np.interp(h, [-1, -.83, -.68, -.49, -.36, -.07, .14, .3, .45, .64, .79],
               [.066, .069, .051, .091, .078, .122, .105, .09, .125, .139, .148]) - back
up += .025 * spread
# Lower the hem and the surfaces inside it together, preserving their gap.
up -= .046 * ramp(.117, -.065, h) * ramp(-.345, -.145, h)
# A small compression of the upper thighs keeps space for the lining.
up -= .009*inside*ramp(.044, .132, w)*ramp(-.105, -.041, h)*ramp(.077, .035, h)*ramp(.086, .145, up)

# Relax a single layer under gravity, retaining the original surface details.
fabric = smooth(shirt.astype(float), 3)
cloth = runpy.run_path(str(Path(__file__).with_name('clinic_cloth.py')))
shift_x, shift_h, shift_z = cloth['drape'](xx, h, up, fabric, smooth)
xx += shift_x
up += shift_z
front = fabric * ramp(.054, -.151, back) * ramp(.192, .138, w) * ramp(.50, .39, h)
drape = np.zeros_like(h)
for y, slope, rise, depth, width in [
    (.331, -.49, 1.7, .005, .020), (.213, .57, -.84, .006, .019),
    (.104, -.27, 1.2, .009, .016), (.041, .35, -2.1, .006, .012),
    (-.041, -.13, 2.1, .007, .017),
]:
    line = h - y - slope*x - rise*x*x
    drape += depth * (bell(line, width) - .56*bell(line+.023, width*1.4))
drape += .005*bell(w-.112+.016*np.sin(h*22), .014)
up += front*drape
# Rolled hem and stitched border around the angled sleeve openings.
sleeve = (h-.234-.45*w)
border = np.where(h < .15, h+.101, np.where(w > .145, sleeve, 1.0))
welt = fabric * (bell(border-.015, .0038) + .55*bell(border-.005, .004))
up += .0022 * welt * np.tanh(-back/.04)
xx += .0015 * welt * side * ramp(.08, .15, w)

# Rotate about each section's centre so the twist doesn't bend the arm.
# Keep a straight line from the elbow to the cuff, easing out the last
# 40 mm of the slope inside the tapered liner.
CUFF_MM = 233
arm = smooth(arms.astype(float), 15)
axis = np.interp(h, [-.08, -.035, .04, .09, .13, .19, .25, .30, .35],
                 [.266, .263, .257, .244, .231, .211, .194, .18, .17])
offset = np.interp(h, [-.08, -.035, .04, .09, .19, .26, .30, .35], [.036, .036, .023, .017, .007, -.002, 0, 0])
a = ramp(.255, -.035, h) * 1.32
dx = (w-axis)*np.cos(a) + (back+offset)*np.sin(a)
dy = (w-axis)*np.sin(a) - (back+offset)*np.cos(a)
# Round out the flattened cross section just below the elbow. Keep the
# wrist radius unchanged where the liner fits against the forearm.
dx *= 1 - .127*bell(h-.225, .047)
run = np.maximum(0, h-.096)
run = np.where(run < .04, run**2/.08, run-.02)
centre = CUFF_MM/1000 - .24*run + .002*ramp(.055, -.036, h) + .0016*bell(h-.225, .036)
xx += arm * (side*(centre + dx) - xx)
level = np.interp(h, [-.14, -.06, .05, .09, .2, .30, .35], [.025, .033, .037, .039, .044, .05, .067])
up += arm * (level + dy - up)
# Carry the upper arms down inside the sleeves, including the short
# sections where the original remesh joins the lining at the shoulder.
upper = smooth(inside.astype(float), 5)*ramp(.294, .355, h)*ramp(.407, .371, h)
up -= .018*upper*ramp(.045, .103, up)
# Relax the elbow and the wrist transition, keeping the forearm's volume.
relax = arm * ramp(.066, .149, h) * ramp(.35, .291, h)
for coord in (xx, up):
    coord += relax * (smooth(coord, 10) - coord)
# The palm rests on the rubber support. Curl the fingertips down over it.
hand = arm * ramp(.045, -.049, h)
up -= hand * (.004 - .001*ramp(-.04, -.08, h))
up += hand * np.maximum(.0128 - up, 0)
up = np.where(up < .014, .014 * np.exp((up-.014)/.014), up)
mesh.vertices.foreach_set('co', np.stack([xx, h+shift_h, up], axis=1).astype('f').ravel())
mesh.polygons.foreach_set('use_smooth', np.ones(len(mesh.polygons), dtype=bool))
mesh.update()
# Soften remesh chatter, without pinching the fingertips.
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.mesh.vertices_smooth(factor=.41, repeat=3)
bpy.ops.object.mode_set(mode='OBJECT')
mesh.update()

# Static shade cast by hardware and by the inside of the garment.
shade = np.ones(len(up))
shade *= 1 - .87 * ramp(.06, .032, abs(h-.79)) * ramp(.12, .22, up)
shade *= 1 - .92 * ramp(.061, .029, abs(h-.09)) * arm
shade *= 1 - .91 * ramp(.294, .36, h) * smooth(inside.astype(float), 8)
shade *= 1 - .75 * ramp(-.106, -.018, h) * ramp(.07, .012, h) * smooth((inside & ~arms).astype(float), 4)
shade *= .2 + .8 * ramp(.0, .055, up)

# Export dedicated glTF primitives. Keep the painted lips and eyes. Elsewhere
# use fresh albedo and baked contact shading without the faulty normal atlas.
def material(name, color, roughness, painted=False):
    m = bpy.data.materials.new(name)
    if not m.node_tree:
        m.use_nodes = True
    tree = m.node_tree
    shader = tree.nodes.get('Principled BSDF')
    shader.inputs['Base Color'].default_value = (*color, 1)
    shader.inputs['Roughness'].default_value = roughness
    if painted:
        image = tree.nodes.new('ShaderNodeTexImage')
        image.image = atlas
        tree.links.new(image.outputs['Color'], shader.inputs['Base Color'])
    mesh.materials.append(m)


mesh.materials.clear()
material('Cotton', (.68, .696, .74), .81)
material('Skin', (.966, .767, .754), .60)
material('Hair', (.009, .012, .022), .42)
material('Portrait', (1, 1, 1), .60, True)
portrait = face & (((h < .736) & (h > .699) & (w < .031) & (back < -.085)) |
                   ((h > .758) & (h < .811) & (w > .017) & (w < .061)))
# Use a majority across each face to avoid zigzags at the material boundaries.
starts = np.array([p.loop_start for p in mesh.polygons])
counts = np.array([p.loop_total for p in mesh.polygons])


def majority(mask):
    return np.add.reduceat(mask[loops].astype(int), starts) * 2 >= counts


indices = np.select([majority(hair), majority(portrait), majority(skin)], [2, 3, 1], default=0)
assert np.all(indices[majority(arms | legs)] == 1), 'Limb assigned a non-skin material'
assert not np.any((indices == 0) & majority(h > .622)), 'Clothing above the collar'
mesh.polygons.foreach_set('material_index', indices.astype('i'))
print('Cotton / skin / hair / face polygons:', np.bincount(indices))
# Feather the hair roots into the scalp and shade the contact points
# on the cotton where a lock is fused to the shoulder.
roots = smooth(hair.astype(float), 5)
shade *= 1 - .985 * ramp(.015, .46, roots) * ramp(1, .64, roots) * ramp(.335, .445, h)
# Skin warmth at joints and fingertips, low-contrast stitch lines in cotton.
warmth = arms*(.4*bell(h-.264, .04) + .57*bell(h+.078, .05)) + legs*(.55*bell(h+.35, .054) + .36*bell(h+.92, .04))
tint = np.ones((len(h), 4))
tint[:, 1] -= warmth*.14
tint[:, 2] -= warmth*.10
shade *= 1 - .13*welt
shade *= 1 - .13*hair*(1-smooth(np.clip(red/.19, 0, 1), 2))
tint[:, :3] *= shade[:, None]
colors = mesh.color_attributes.new(name='Contact', type='FLOAT_COLOR', domain='POINT')
colors.data.foreach_set('color', tint.astype('f').ravel())


# Follow the edges shared by shirt and skin. Relax their spacing along the
# curve of the collar to remove the stair-steps left by the quad remesh.
def finish_collar(bm):
    seam = {}
    for edge in bm.edges:
        v, u = edge.verts
        if not (.572 < v.co.y < .63 and v.co.z > .107 and abs(v.co.x) < .075):
            continue
        if {f.material_index for f in edge.link_faces} == {0, 1}:
            seam.setdefault(v, []).append(u)
            seam.setdefault(u, []).append(v)
    for _ in range(5):
        relaxed = {}
        for v, adjacent in seam.items():
            if len(adjacent) != 2:
                continue
            a, b = adjacent
            co = .42*v.co + .29*(a.co+b.co)
            co.y = min(.616, .596 + .012*(co.x/.056)**2)
            relaxed[v] = co
        for v, co in relaxed.items():
            v.co = co


def finish_sleeves(bm):
    # Smooth the transition to the lining inside each sleeve.
    seam = {v for e in bm.edges if .278 < e.verts[0].co.y < .42 and abs(e.verts[0].co.x) > .116
            and {f.material_index for f in e.link_faces} == {0, 1} for v in e.verts}
    for _ in range(5):
        bmesh.ops.smooth_vert(bm, verts=list(seam), factor=.52, use_axis_x=True, use_axis_y=True, use_axis_z=True)


# The quad remesh fuses three fingers on each hand. Keep the original
# thumbs and palms, replacing only the webbed ends with separate digits.
# Coordinates here are millimetres in the posed mesh.
def repair_fingers(bm):
    color = bm.verts.layers.float_color['Contact']
    for sign in (-1, 1):
        shift = CUFF_MM - 270
        palm = {v for v in bm.verts if sign*v.co.x > (.242 + shift/1000) and v.co.y < -.030}
        bmesh.ops.delete(bm, geom=[v for v in palm if v.co.y < -.05], context='VERTS')
        cut = {e for v in palm if v.is_valid for e in v.link_edges if e.is_boundary}
        cut_verts = {v for e in cut for v in e.verts}
        assert cut and all(v.co.y < -.037 for v in cut_verts), 'Unexpected palm topology'
        blend = set(cut_verts)
        def point(x, length, height):
            v = bm.verts.new((sign*(x+shift)/1000, -length/1000, height/1000))
            v[color] = (1, .932, .947, 1)
            return v
        def patch(vs):
            face = bm.faces.new(vs if sign == 1 else vs[::-1])
            face.material_index = 1
            face.smooth = True
        # Adjacent fingers share two edges at the webbing and diverge beyond.
        roots = {}
        def base(i, j):
            if (i, j) not in roots:
                x = np.interp(i, [0, 4, 8, 12, 16], [248, 266, 284, 301, 316])
                y = np.interp(i, [0, 4, 8, 12, 16], [43, 43, 40, 35, 30])
                roots[i, j] = point(x, 61, y+j*10)
            return roots[i, j]
        perimeter = [(4, 0), (4, 1), (3, 1), (2, 1), (1, 1), (0, 1),
                     (0, 0), (0, -1), (1, -1), (2, -1), (3, -1), (4, -1)]
        # Base x, tip x, knuckle height, length from wrist, radius.
        digits = [(257, 250, 43, 126, 8.4), (275, 273, 42, 132, 8.3),
                  (292, 294, 38, 123, 7.8), (309, 314, 33, 108, 6.8)]
        for n, (start, end, high, length, radius) in enumerate(digits):
            ring = [base(4*n+i, j) for i, j in perimeter]
            for t, scale in [(.09, 1.03), (.2, .98), (.35, .94), (.43, .97),
                             (.52, .92), (.68, .84), (.75, .86), (.83, .8),
                             (.9, .77), (.955, .65), (.99, .39)]:
                x = start + (end-start) * t
                z = high + (12.7 + radius*.81 - high) * ramp(.01, .96, t)
                r = radius * scale
                next_ring = [point(x + r*math.cos(a), 61+(length-61)*t, z + r*math.sin(a))
                             for a in (math.tau*j/12 for j in range(12))]
                for j in range(12):
                    patch([ring[j-1], ring[j], next_ring[j], next_ring[j-1]])
                if t <= .2:
                    blend.update(next_ring)
                ring = next_ring
            patch(ring)
        blend.update(roots.values())
        web = {e for v in roots.values() for e in v.link_edges if e.is_boundary}
        bridge = bmesh.ops.bridge_loops(bm, edges=list(cut | web))
        for f in bridge['faces']:
            f.material_index = 1
            f.smooth = True
        assert all(v.is_manifold for v in blend), 'Open palm seam'
        for _ in range(4):
            bmesh.ops.smooth_vert(bm, verts=list(blend), factor=.49, use_axis_x=True, use_axis_y=True, use_axis_z=True)


bm = bmesh.new()
bm.from_mesh(mesh)
finish_collar(bm)
finish_sleeves(bm)
repair_fingers(bm)
bm.to_mesh(mesh)
bm.free()
mesh.update()

# Bake short-range ambient occlusion into the export. Include the bed and
# the shade under the eye shield and wrist bands, which are separate in JS.
bvh = BVHTree.FromObject(obj, bpy.context.evaluated_depsgraph_get())
directions = []
for i in range(48):
    z = (i+.5)/24 - 1
    r = math.sqrt(1-z*z)
    directions.append(Vector((r * math.cos(2.399963*i), r * math.sin(2.399963*i), z)))
count = len(mesh.vertices)
edges = np.array([e.vertices[:] for e in mesh.edges])
src, dst = np.vstack([edges, edges[:, ::-1]]).T
degree = np.maximum(1, np.bincount(src, minlength=count))
occlusion = np.zeros(count)
for i, vert in enumerate(mesh.vertices):
    origin = vert.co + vert.normal * .0008
    for d in directions:
        weight = vert.normal.dot(d)
        if weight <= 0:
            continue
        dist = bvh.ray_cast(origin, d, .115)[3]
        if d.z < 0:
            dist = min(dist or .115, -origin.z / d.z)
        if dist is not None and dist < .115:
            occlusion[i] += weight * (1 - dist/.115) ** 2 / 12
for _ in range(3):
    occlusion = .5*(occlusion + np.bincount(src, occlusion[dst], minlength=count)/degree)
occlusion = np.clip(1-occlusion, .08, 1) ** 1.6

colors = mesh.color_attributes['Contact']
tint = np.empty((len(mesh.vertices), 4), np.float32)
colors.data.foreach_get('color', tint.ravel())
tint[:, :3] *= occlusion[:, None]
colors.data.foreach_set('color', tint.ravel())
mesh.color_attributes.active_color = colors

bpy.ops.export_scene.gltf(
    filepath=str(Path(__file__).with_name('clinic-lily.glb')), use_selection=True,
    export_format='GLB', export_image_format='JPEG', export_jpeg_quality=96,
    export_vertex_color='ACTIVE', export_active_vertex_color_when_no_material=True,
    export_yup=True, export_animations=False, export_extras=False)
