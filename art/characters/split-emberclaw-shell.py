"""Split the Emberclaw Leviathan's carapace into five breakable armor plates and add the flesh beneath.

Run:  /Applications/Blender.app/Contents/MacOS/Blender -b --python art/characters/split-emberclaw-shell.py
Writes art/characters/emberclaw-leviathan-boss-game.glb from emberclaw-leviathan-game.glb.

Result (same armature, skins, textures and Idle/Attack clips as the source):
  Body          legs, claws, head and underbody (the mesh minus the carapace)
  Shell1..5     five fan-shaped carapace plates, split radially around the front of the shell; the seam faces
                between neighbours stay part of the plates (dark ShellSeam material) so the intact shell is
                continuous and nothing shows through it
  Flesh         glowing meat layer hugging the underside of the carapace, skinned to the Body bone: it sits
                inside the shell's outline, tucked up under the rim at its edge (never hanging below or outside
                the shell), so it is only visible from above once a plate is gone

The crab's own glowing eye (part of Body, around raw (0, -0.315, 0.042)) is the weak point and beam origin;
its hitbox lives in packages/game/src/bosses/emberclaw.ts (emberclawTuning.eyeRaw).
"""

import bpy
import bmesh
import math
import os
import sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, 'emberclaw-leviathan-game.glb')
OUT = os.path.join(HERE, 'emberclaw-leviathan-boss-game.glb')

PLATES = 5
# Fan pivot in Blender model space (X right, Y back, Z up; front of the crab is -Y). The quadrant boundaries
# are the area quantiles around this point, so all five plates carry a similar amount of shell.
PIVOT = (0.0, -0.10)
SEAM_HALF = 0.006  # half-width of the dark seam band painted on the plates (raw model units)
CLEARANCE = 0.028  # depth of the flesh layer under the shell surface (raw units)
EDGE_CLEAR = 0.004  # at the layer's edge it tucks up under the shell so it never hangs below the rim
EDGE_CELLS = 5  # boundary cells over which the layer rises to the shell
ERODE = 12  # inset of the flesh layer from the shell outline (grid cells)
GRID = 201  # top-down ray grid over [-SPAN, SPAN]^2
SPAN = 0.95


def log(*a):
    print('[emberclaw]', *a, flush=True)


# ------------------------------------------------------------------------------------------------
# Import

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
for o in list(bpy.data.objects):
    if o.name.startswith('Icosphere'):
        bpy.data.objects.remove(o)
rig = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
body_obj = bpy.data.objects['output']
me = body_obj.data
assert body_obj.matrix_world.is_identity or np.allclose(np.array(body_obj.matrix_world), np.eye(4)), 'unexpected mesh transform'
log('source', len(me.vertices), 'verts', len(me.polygons), 'faces')

# ------------------------------------------------------------------------------------------------
# Islands (the sculpt is a pile of separate shell plates and limbs), Body weight per island

n = len(me.vertices)
parent = list(range(n))


def find(a):
    while parent[a] != a:
        parent[a] = parent[parent[a]]
        a = parent[a]
    return a


for e in me.edges:
    a, b = e.vertices
    ra, rb = find(a), find(b)
    if ra != rb:
        parent[ra] = rb
island_of = [find(i) for i in range(n)]
body_group = body_obj.vertex_groups['Body'].index
body_w = np.zeros(n)
for v in me.vertices:
    for g in v.groups:
        if g.group == body_group:
            body_w[v.index] = g.weight
isl_area, isl_wsum, isl_n = {}, {}, {}
for p in me.polygons:
    r = island_of[p.vertices[0]]
    isl_area[r] = isl_area.get(r, 0.0) + p.area
    isl_wsum[r] = isl_wsum.get(r, 0.0) + p.area * float(np.mean([body_w[v] for v in p.vertices]))
    isl_n[r] = isl_n.get(r, 0) + 1
isl_body = {r: isl_wsum[r] / max(isl_area[r], 1e-12) for r in isl_area}
poly_island = [island_of[p.vertices[0]] for p in me.polygons]
big = set(sorted(isl_area, key=lambda r: -isl_area[r])[:2])
log('islands', len(isl_area), 'big', sorted((round(isl_area[r], 3) for r in big), reverse=True))

# ------------------------------------------------------------------------------------------------
# Top-down rays: what is visible from above is the carapace (plus limbs sticking out past its rim)

deps = bpy.context.evaluated_depsgraph_get()
obj_eval = body_obj.evaluated_get(deps)
cell = 2 * SPAN / (GRID - 1)
DOWN = (0.0, 0.0, -1.0)
hit_isl = np.full((GRID, GRID), -1, dtype=np.int64)
hit_z = np.full((GRID, GRID), -1e9, dtype=np.float64)
hit_face = -1
for iy in range(GRID):
    y = -SPAN + iy * cell
    for ix in range(GRID):
        x = -SPAN + ix * cell
        ok, loc, _nrm, fi = obj_eval.ray_cast((x, y, 2.0), DOWN)
        if ok:
            hit_isl[iy, ix] = poly_island[fi]
            hit_z[iy, ix] = loc.z

# The carapace is every 100%-Body-weighted island that hugs the roof: its top vertices sit at (or just under)
# the top-down height field. Limbs and the underbody are the islands whose tops lie well below that roof.
isl_verts = {}
for i in range(n):
    isl_verts.setdefault(island_of[i], []).append(i)


def roof_at(x, y):
    ix = int(round((x + SPAN) / cell))
    iy = int(round((y + SPAN) / cell))
    if ix < 0 or iy < 0 or ix >= GRID or iy >= GRID or hit_isl[iy, ix] < 0:
        return None
    return float(hit_z[iy, ix])


shell_islands = set(big)
stats = []
for r, vs in isl_verts.items():
    if r in big or isl_body.get(r, 0.0) < 0.9 or isl_area.get(r, 0.0) < 0.0002:
        continue
    stride = max(1, len(vs) // 240)
    diffs = []
    for vi in vs[::stride]:
        co = me.vertices[vi].co
        rz = roof_at(co.x, co.y)
        if rz is not None:
            diffs.append(co.z - rz)
    if len(diffs) < 3:
        continue
    d = np.array(diffs)
    p90, med = float(np.percentile(d, 90)), float(np.median(d))
    stats.append((isl_area[r], r, p90, med, len(vs), float(np.min(d))))
    if p90 > -0.075:
        shell_islands.add(r)
stats.sort(reverse=True)
log('island roof stats (area, p90, median, nv, min): rerun with DEBUG for full list')
for a, r, p90, med, nv, dmin in stats[:24]:
    log('  ', 'SHELL' if r in shell_islands else '     ', f'area={a:.3f} p90={p90:+.3f} med={med:+.3f} nv={nv} min={dmin:+.3f}')
log('shell islands', len(shell_islands), 'besides the two halves')

shell_faces = [i for i, r in enumerate(poly_island) if r in shell_islands]
shell_set = set(shell_faces)
log('shell faces', len(shell_faces), 'of', len(me.polygons))

# ------------------------------------------------------------------------------------------------
# Five radial plates: equal-area angle quantiles around the pivot. The seam band between neighbours stays
# part of the plates (painted dark), so the intact shell has no gaps and nothing shows through it.

seam_mat = bpy.data.materials.new('ShellSeam')
seam_mat.use_nodes = True
seam_bsdf = seam_mat.node_tree.nodes.get('Principled BSDF')
seam_bsdf.inputs['Base Color'].default_value = (0.03, 0.014, 0.026, 1.0)
seam_bsdf.inputs['Roughness'].default_value = 0.55
seam_bsdf.inputs['Metallic'].default_value = 0.2
me.materials.append(seam_mat)
SEAM_MAT = len(me.materials) - 1

faces_ang = {}
faces_r = {}
ang_area = []
for i in shell_faces:
    c = me.polygons[i].center
    dx, dy = c.x - PIVOT[0], c.y - PIVOT[1]
    a = math.atan2(dx, dy)
    faces_ang[i] = a
    faces_r[i] = math.hypot(dx, dy)
    ang_area.append((a, me.polygons[i].area))
ang_area.sort()
total = sum(a for _, a in ang_area)
bounds = []
acc = 0.0
k = 1
for a, ar in ang_area:
    acc += ar
    while k < PLATES and acc >= total * k / PLATES:
        bounds.append(a)
        k += 1
log('seam angles (deg from +Y)', [round(math.degrees(b), 1) for b in bounds])

# -2 = stays on Body, 0..4 = plate. Seam-band faces get the dark ShellSeam material.
face_region = [-2] * len(me.polygons)
plate_area = [0.0] * PLATES
seam_faces = 0
for i in shell_faces:
    a, r = faces_ang[i], faces_r[i]
    sector = sum(1 for b in bounds if a > b)
    face_region[i] = sector
    plate_area[sector] += me.polygons[i].area
    if any(abs(a - b) * max(r, 0.15) < SEAM_HALF for b in bounds):
        me.polygons[i].material_index = SEAM_MAT
        seam_faces += 1
log('plate areas', [round(a, 3) for a in plate_area], 'seam faces', seam_faces)

# ------------------------------------------------------------------------------------------------
# Carve objects out of copies of the source mesh


def copy_carved(name, keep_region):
    o = body_obj.copy()
    o.data = body_obj.data.copy()
    o.name = name
    o.data.name = name
    bpy.context.scene.collection.objects.link(o)
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bm.faces.ensure_lookup_table()
    if keep_region is None:  # Body: everything that is not carapace
        kill = [f for f in bm.faces if face_region[f.index] != -2]
    else:
        kill = [f for f in bm.faces if face_region[f.index] != keep_region]
    bmesh.ops.delete(bm, geom=kill, context='FACES')
    loose = [v for v in bm.verts if not v.link_faces]
    if loose:
        bmesh.ops.delete(bm, geom=loose, context='VERTS')
    bm.to_mesh(o.data)
    bm.free()
    o.data.update()
    return o


shell_objs = [copy_carved(f'Shell{s + 1}', s) for s in range(PLATES)]
# Reuse the original object as Body so the armature keeps one unchanged child
bm = bmesh.new()
bm.from_mesh(me)
bm.faces.ensure_lookup_table()
bmesh.ops.delete(bm, geom=[f for f in bm.faces if face_region[f.index] != -2], context='FACES')
bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
bm.to_mesh(me)
bm.free()
me.update()
body_obj.name = 'Body'
body_obj.data.name = 'Body'
log('carved; verts', {o.name: len(o.data.vertices) for o in [body_obj, *shell_objs]})

# ------------------------------------------------------------------------------------------------
# Flesh layer: hugs the underside of the carapace. Inside the shell outline it sits CLEARANCE below the roof;
# over the last EDGE_CELLS cells of its edge it rises to EDGE_CLEAR, tucked up under the rim. It is inset
# from the shell outline and never hangs below the rim, so the intact crab hides it completely: it is only
# seen from above once a plate is gone.


def shift_or(m):
    out = m.copy()
    out[1:, :] |= m[:-1, :]
    out[:-1, :] |= m[1:, :]
    out[:, 1:] |= m[:, :-1]
    out[:, :-1] |= m[:, 1:]
    return out


def shift_and(m):
    out = m.copy()
    out[1:, :] &= m[:-1, :]
    out[:-1, :] &= m[1:, :]
    out[:, 1:] &= m[:, :-1]
    out[:, :-1] &= m[:, 1:]
    out[0, :] = out[-1, :] = False
    out[:, 0] = out[:, -1] = False
    return out


shell_hit = np.isin(hit_isl, list(shell_islands))
mask = shell_hit.copy()
for _ in range(4):  # bridge narrow gaps between shell pieces
    mask = shift_or(mask)
# fill every interior hole (flood the background from the border)
outside = np.zeros_like(mask)
outside[0, :] = outside[-1, :] = True
outside[:, 0] = outside[:, -1] = True
for _ in range(GRID):
    grown = shift_or(outside) & ~mask
    if (grown == outside).all():
        break
    outside = grown
mask = ~outside
for _ in range(ERODE):  # keep the layer well inside the shell rim
    mask = shift_and(mask)
# how deeply each cell sits inside the mask (0 at the edge .. EDGE_CELLS in the interior)
layers = np.zeros(mask.shape, dtype=np.int64)
cur = mask.copy()
for _ in range(EDGE_CELLS):
    cur = shift_and(cur)
    layers += cur.astype(np.int64)
log('heightfield cells: shell hits', int(shell_hit.sum()), 'flesh mask', int(mask.sum()), 'min z', float(hit_z[shell_hit].min()), 'max z', float(hit_z[shell_hit].max()))
top = np.where(shell_hit, hit_z, 0.0)
valid = shell_hit.copy()
# fill holes in the height field with the surrounding average
for _ in range(12):
    if valid.all():
        break
    vn = np.zeros_like(top)
    wn = np.zeros_like(top)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dx == 0 and dy == 0:
                continue
            vn += np.roll(np.roll(top, dy, 0), dx, 1) * np.roll(np.roll(valid, dy, 0), dx, 1)
            wn += np.roll(np.roll(valid, dy, 0), dx, 1)
    fresh = (~valid) & (wn > 0)
    top = np.where(fresh, vn / np.maximum(wn, 1e-9), top)
    valid |= fresh
# Lower envelope of the roof: the lowest shell surface within ENV_RADIUS cells. The flesh layer follows this
# (not the peaks), so it stays below the crevices between the shell's sculpted peaks and can't peek through
# the gaps of an intact crab. Then two blur passes smooth it.
ENV_RADIUS = 10
env = top.copy()
for dy in range(-ENV_RADIUS, ENV_RADIUS + 1):
    for dx in range(-ENV_RADIUS, ENV_RADIUS + 1):
        if dx * dx + dy * dy > ENV_RADIUS * ENV_RADIUS:
            continue
        env = np.minimum(env, np.roll(np.roll(top, dy, 0), dx, 1))
smooth = env
for _ in range(2):
    acc = np.zeros_like(smooth)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            acc += np.roll(np.roll(smooth, dy, 0), dx, 1)
    smooth = acc / 9.0

# Downsample by 2 for the mesh
step = 2
xs = (-SPAN + np.arange(GRID) * cell)[::step]
ys = xs
grid_idx = np.arange(0, GRID, step)
f_mask = mask[np.ix_(grid_idx, grid_idx)]
f_top = smooth[np.ix_(grid_idx, grid_idx)]
f_raw = top[np.ix_(grid_idx, grid_idx)]
f_layers = layers[np.ix_(grid_idx, grid_idx)]
ny, nx = f_mask.shape
X, Y = np.meshgrid(xs, ys)
t = np.clip(f_layers / float(EDGE_CELLS), 0.0, 1.0)
clear = EDGE_CLEAR + (CLEARANCE - EDGE_CLEAR) * t
bumps = t * (0.014 * np.sin(X * 23.0 + Y * 11.0) * np.sin(Y * 19.0 - X * 7.0) + 0.006 * np.sin(X * 47.0 - Y * 33.0 + 1.7))
Z = f_top - clear + bumps
# never poke through the real shell surface (where we know it)
known = shell_hit[np.ix_(grid_idx, grid_idx)]
Z = np.where(known, np.minimum(Z, f_raw - 0.012), Z)

vert_index = {}
verts = []
for iy in range(ny):
    for ix in range(nx):
        if f_mask[iy, ix]:
            vert_index[(ix, iy)] = len(verts)
            verts.append((float(X[iy, ix]), float(Y[iy, ix]), float(Z[iy, ix])))
top_count = len(verts)

faces = []
for iy in range(ny - 1):
    for ix in range(nx - 1):
        ks = [(ix, iy), (ix + 1, iy), (ix + 1, iy + 1), (ix, iy + 1)]
        if not all(k in vert_index for k in ks):
            continue
        faces.append([vert_index[k] for k in ks])  # CCW from above

fmesh = bpy.data.meshes.new('Flesh')
fmesh.from_pydata(verts, [], faces)
fmesh.update()
for p in fmesh.polygons:
    p.use_smooth = True
uv = fmesh.uv_layers.new(name='UVMap')
for loop in fmesh.loops:
    co = fmesh.vertices[loop.vertex_index].co
    uv.data[loop.index].uv = ((co.x + 0.86) / 1.72, (co.y + 0.40) / 1.36)

# ------------------------------------------------------------------------------------------------
# Flesh texture: dark crimson meat with glowing orange sinew veins (seamless: used once)


def make_flesh_image(size=512):
    rng = np.random.default_rng(7)
    yy, xx = np.meshgrid(np.linspace(0, 1, size), np.linspace(0, 1, size), indexing='ij')
    # wobble the lookup so the cells look grown rather than gridded
    wx = xx + 0.035 * np.sin(yy * 23.0 + 0.7) + 0.018 * np.sin(yy * 57.0 + xx * 19.0)
    wy = yy + 0.035 * np.sin(xx * 19.0 + 2.1) + 0.018 * np.sin(xx * 49.0 - yy * 23.0)
    # Voronoi cell edges = veins (single-use UV, no wrapping needed)
    seeds = rng.random((46, 2)) * 0.9 + 0.05
    d1 = np.full((size, size), 9.0)
    d2 = np.full((size, size), 9.0)
    for sx, sy in seeds:
        d = np.hypot(wx - sx, (wy - sy) * 1.15)
        d2 = np.minimum(d2, np.maximum(d1, d))
        d1 = np.minimum(d1, d)
    width = 0.008 + 0.010 * (0.5 + 0.5 * np.sin(xx * 37.0 + yy * 29.0))
    vein = np.clip(1.0 - (d2 - d1) / width, 0.0, 1.0) ** 2.0
    # fine sinew fibres
    fib = np.abs(np.sin(xx * 61.0 + np.sin(yy * 17.0) * 2.1) * np.sin(yy * 53.0 - np.sin(xx * 11.0) * 1.6))
    fib = np.clip(1.0 - fib * 5.5, 0.0, 1.0) ** 2.0
    mott = 0.5 + 0.5 * np.sin(xx * 19.0 + np.sin(yy * 9.0) * 2.3) * np.sin(yy * 15.0 + np.sin(xx * 7.0) * 1.9)
    mott = mott ** 1.5
    base = np.stack([
        0.17 + 0.16 * mott,
        0.012 + 0.030 * mott,
        0.022 + 0.022 * mott,
    ], axis=-1)
    glow = np.clip(vein * 0.95 + fib * 0.30 * (0.3 + 0.7 * mott), 0.0, 1.4)
    hot = vein ** 2.6
    rgb = base + glow[..., None] * np.array([1.05, 0.36, 0.07]) + hot[..., None] * np.array([0.45, 0.34, 0.14])
    # sparse wet-rounded globules
    seed2 = rng.random((160, 3)) * 0.9 + 0.05
    bub = np.zeros((size, size))
    for bx, by, br in seed2:
        bub = np.maximum(bub, np.clip(1.0 - np.hypot(xx - bx, yy - by) / (0.006 + 0.008 * br), 0.0, 1.0) ** 2)
    rgb += bub[..., None] * np.array([0.55, 0.28, 0.12])
    rgb = np.clip(rgb, 0.0, 1.0)
    img = bpy.data.images.new('emberclaw-flesh', size, size, alpha=False)
    rgba = np.concatenate([rgb, np.ones((size, size, 1))], axis=-1).astype(np.float32)
    img.pixels.foreach_set(rgba.ravel())
    img.pack()
    return img


flesh_img = make_flesh_image()
fmat = bpy.data.materials.new('Flesh')
fmat.use_backface_culling = False  # double-sided: no see-through from below when a plate is missing
fmat.use_nodes = True
nt = fmat.node_tree
bsdf = nt.nodes.get('Principled BSDF')
tex = nt.nodes.new('ShaderNodeTexImage')
tex.image = flesh_img
tex.location = (-400, 200)
nt.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
nt.links.new(tex.outputs['Color'], bsdf.inputs['Emission Color'])
bsdf.inputs['Emission Strength'].default_value = 1.5
bsdf.inputs['Roughness'].default_value = 0.3
bsdf.inputs['Metallic'].default_value = 0.0
fmesh.materials.append(fmat)

flesh_obj = bpy.data.objects.new('Flesh', fmesh)
bpy.context.scene.collection.objects.link(flesh_obj)
vg = flesh_obj.vertex_groups.new(name='Body')
vg.add(list(range(len(verts))), 1.0, 'REPLACE')
mod = flesh_obj.modifiers.new('Armature', 'ARMATURE')
mod.object = rig
flesh_obj.parent = rig
log('flesh verts', len(verts), 'faces', len(faces), 'top', top_count)

# ------------------------------------------------------------------------------------------------
# Export


def export(path):
    bpy.ops.object.select_all(action='DESELECT')
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format='GLB',
        use_selection=False,
        export_animations=True,
        export_animation_mode='ACTIONS',
        export_skins=True,
        export_yup=True,
        export_apply=False,
    )
    log('exported', path, round(os.path.getsize(path) / 1e6, 2), 'MB')


if __name__ == '__main__':
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    out_path = OUT
    if '--out' in argv:
        out_path = argv[argv.index('--out') + 1]
    export(out_path)
