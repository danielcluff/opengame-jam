"""The concept's hairstyle for character-assembly-20, built with HairHarpy (via tools/hairharpy/hhcli).

Long straight auburn hair to mid-back, side-swept pointed bangs, face-framing locks to the chest.

    blender -b art/characters/character-assembly-20.blend --python art/characters/hair/character-20-hair.py -- [--render DIR] [--save]

Writes next to this script: character-20-hair.json (the hhcli script), .hairmesh (open it in HairHarpy to keep
editing), .obj (the converted hair). --save puts the hair into the .blend (collection "HairHarpy").
"""
import math
import os
import sys

import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "..", "tools", "hairharpy", "blender"))
import hh_grow as G  # noqa: E402

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
RENDER = argv[argv.index("--render") + 1] if "--render" in argv else None
SAVE = "--save" in argv
ONLY = argv[argv.index("--only") + 1].split(",") if "--only" in argv else None   # (groups to build, e.g. Bangs)
OUT = os.path.join(HERE, "character-20-hair")

HEAD = bpy.data.objects["Azure Gaze • fitted head"]
BODY = bpy.data.objects["Character body • dressed torso and legs"]
coll_head = G.Collider([HEAD])
coll_all = G.Collider([HEAD, BODY])

C = Vector((0.0, 0.004, 1.752))    # the skull's middle (rays out from it find the scalp)
AXIS = Vector((0.0, 0.01, 0.0))    # the body's vertical axis (x, y)


def dir_of(az, el):
    """az: 0 = front (-Y), 90 = her left (+X), 180 = back; el: degrees up from the horizontal."""
    a, e = math.radians(az), math.radians(el)
    return Vector((math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e)))


def S(az, el, out=0.0):
    """The scalp in that direction from C, `out` meters off it."""
    d = dir_of(az, el)
    hit = coll_head.bvh.ray_cast(C + d * 0.4, -d, 0.5)
    p = hit[0] if hit[0] is not None else C + d * 0.11
    return p + d * out


# ---- the crown: HairHarpy fits it on the top of the head; the locks start on its lower connector ----
os.makedirs(os.path.dirname(OUT), exist_ok=True)
G.export_obj([HEAD], OUT + "-head.obj")
pre = G.run_hhcli([{"op": "head", "path": OUT + "-head.obj"}, {"op": "crown", "sym": True}, {"op": "save", "path": OUT + "-crown.hairmesh"}],
                  OUT + "-crown.json")
import json  # noqa: E402
proj = json.load(open(OUT + "-crown.hairmesh"))
A = {a["id"]: a["p"] for a in proj["anchors"]}
low = next(i for i in proj["items"] if i.get("conn") == "low")
part = next(i for i in proj["items"] if i.get("conn") == "part")
conn = [G.from_hh(A[a]) for a in low["anchors"]]
part_front = max((G.from_hh(A[a]) for a in part["anchors"]), key=lambda p: -p.y)
CC = sum(conn, Vector()) / len(conn)


def root(az, inset=0.004):
    """A point on the crown's lower connector at that azimuth (the front gap: across to the parting's front end)."""
    ring = conn + [part_front]   # (the horseshoe closed through the parting's front)
    best = None
    for i in range(len(ring)):
        a, b = ring[i], ring[(i + 1) % len(ring)]
        for k in range(21):
            p = a.lerp(b, k / 20)
            d = p - CC
            pa = math.degrees(math.atan2(d.x, -d.y)) % 360
            diff = abs((pa - az % 360 + 180) % 360 - 180)
            if best is None or diff < best[0]:
                best = (diff, p)
    p = best[1].lerp(CC, 0.25)            # (a little inside the connector: the crown's edge overlaps the lock's root)
    n = (p - C).normalized()
    return p - n * inset


locks = []


def lock(name, guides, **kw):
    locks.append(G.Lock(name, guides, **kw))


# ---- back: two layers, outer over inner, from the crown over the back of the skull, then straight down to mid-back ----
BACK_TIP_Z = 1.315


def back_guides(az, k, out, inset, tip_z, spread=1.0):
    return [root(az, inset), S(az, 45, out), S(az, 12, out),
            Vector((0.088 * k * spread, 0.1 + out, 1.64)),        # (hanging straight off the occiput: not tucked into the nape)
            Vector((0.1 * k * spread, 0.112 + out, 1.52)),
            Vector((0.115 * k * spread, 0.12 + out, tip_z))]


for i, az in enumerate(range(112, 249, 17)):
    k = (180 - az) / 68.0                      # -1 … 1 across the back
    z_tip = BACK_TIP_Z + 0.03 * abs(k) ** 1.5 + (0.014 if i % 2 else 0)
    st = 0.005 * (i % 2)                       # (neighbours alternate in height: their edges don't cut through each other)
    lock("Back %d" % (i + 1), back_guides(az, k, 0.011 + st, 0.004, z_tip), group="Back", width=0.055, root_width=0.036, thick=0.01,
         offset=0.007 + st, peak_at=0.3, tip_pow=0.75, anchors=12, step=0.016)
for i, az in enumerate(range(120, 241, 20)):
    k = (180 - az) / 60.0
    lock("Back inner %d" % (i + 1), back_guides(az, k * 0.9, 0.004, 0.008, BACK_TIP_Z + 0.035), group="Back", width=0.055,
         root_width=0.036, thick=0.008, offset=0.002, peak_at=0.3, tip_pow=0.7, anchors=12, step=0.016)

# ---- sides: from the crown over the ears (hidden), down past the jaw; front ones in front of the shoulders to the chest ----
for side in (1, -1):
    sname = "L" if side > 0 else "R"
    for j, (az, kind) in enumerate([(104, "back"), (90, "front"), (76, "front"), (62, "top")]):
        a = az * side
        if kind == "back":
            g = [root(a), S(a, 40, 0.012), S(a, 8, 0.014), Vector((side * 0.105, 0.05, 1.64)), Vector((side * 0.115, 0.08, 1.52)),
                 Vector((side * 0.125, 0.1, 1.37))]
        elif kind == "front":
            g = [root(a), S(a, 40, 0.012), S(a, 8, 0.016), Vector((side * 0.103, 0.0 - 0.012 * j, 1.66)),
                 Vector((side * 0.112, -0.03 - 0.012 * j, 1.55)), Vector((side * (0.112 + 0.008 * j), -0.065 - 0.008 * j, 1.44 - 0.015 * j))]
        else:   # (the crown's front corner down to the temple: no scalp shows between the bangs and the sides)
            g = [root(a, 0.002), S(a, 42, 0.017), S(a + side * 4, 12, 0.016), Vector((side * 0.098, -0.035, 1.66)),
                 Vector((side * 0.104, -0.05, 1.57))]
        lock("Side %s%d" % (sname, j + 1), g, group="Sides", width=0.06 if kind != "top" else 0.05, root_width=0.03, thick=0.01,
             offset=0.01 + 0.005 * (j % 2), peak_at=0.35, tip_pow=0.8, anchors=12, step=0.014)

# ---- face-framing locks from the temples down past the cheeks to the chest ----
for side in (1, -1):
    sname = "L" if side > 0 else "R"
    a = 50 * side
    lock("Frame %s" % sname, [root(a), S(a, 38, 0.016), S(56 * side, 14, 0.012), Vector((side * 0.083, -0.055, 1.68)),
                              Vector((side * 0.088, -0.07, 1.58)), Vector((side * 0.095, -0.085, 1.47)), Vector((side * 0.1, -0.088, 1.41))],
         group="Frame", width=0.034, root_width=0.022, thick=0.009, offset=0.008, peak_at=0.3, tip_pow=0.9, anchors=12, step=0.012)

# ---- bangs: shaped by the earlier hair's volume (fused into "Dressed • silhouette comparison", 1.28 m to +X) ----
# That hair stands well off the head: ~40 mm on top, 25-30 mm in front of the forehead, and the fringe hangs nearly
# straight down from there to the brows. Each bang follows its outer surface (raycast, the outermost of a few rays so
# gaps between its clumps don't pull a lock in), a lock's half thickness inside it.
from mathutils.bvhtree import BVHTree  # noqa: E402
_dg = bpy.context.evaluated_depsgraph_get()
_O = bpy.data.objects["Dressed • silhouette comparison"]
_me = _O.evaluated_get(_dg).to_mesh()
_M = _O.matrix_world.copy()
_M.translation.x -= 1.28
SHELL = BVHTree.FromPolygons([_M @ v.co for v in _me.vertices], [list(f.vertices) for f in _me.polygons])
_O.evaluated_get(_dg).to_mesh_clear()


def shell(c, d, inset):
    """The earlier hair's outer surface along d from c (outermost of 5 nearby rays), `inset` m inside it."""
    d = d.normalized()
    u = d.cross(Vector((0, 0, 1)) if abs(d.z) < 0.9 else Vector((1, 0, 0))).normalized()
    v = d.cross(u)
    best = None
    for j in (Vector(), u * 0.004, -u * 0.004, v * 0.004, -v * 0.004):
        h = SHELL.ray_cast(c + j + d * 0.4, -d, 0.4)
        if h[0] is not None and (best is None or (h[0] - c).dot(d) > (best - c).dot(d)):
            best = h[0]
    if best is None:
        best = c + d * 0.13
    return best - d * inset


CC_SHELL = Vector((0.0, 0.005, 1.75))   # (bang strands are placed along rays from here)


def _ray_r(tree, d):
    h = tree.ray_cast(CC_SHELL + d * 0.4, -d, 0.4)
    return (h[0] - CC_SHELL).length if h[0] is not None else None


def place(p, inset, stand=0.006):
    """p moved along the ray from CC_SHELL to `inset` inside the earlier hair's surface, but at least `stand` off the head."""
    d = (p - CC_SHELL).normalized()
    rs = (shell(CC_SHELL, d, 0) - CC_SHELL).length
    rh = _ray_r(coll_head.bvh, d) or rs
    return CC_SHELL + d * max(rs - inset, rh + stand)


def scalp(p, out):
    d = (p - CC_SHELL).normalized()
    return CC_SHELL + d * ((_ray_r(coll_head.bvh, d) or 0.11) + out)


def center_path(xr, xt, tip, angles, n):
    """A bang's middle line: up on top at x = xr, forward and down the front (on the shell), to `tip`; n points."""
    g = []
    for k, t in enumerate(angles):
        f = k / len(angles)
        tr = math.radians(t)
        g.append(shell(Vector((xr + (xt - xr) * f * f, 0.0, 1.75)), Vector((0, -math.cos(tr), math.sin(tr))), 0.0))
    g.append(tip)
    dense, _ = G.resample(G.catmull(g, per=10), 80)
    return G.resample(dense, n)[0]


LAYER = 0.0095        # (one layer of bangs: its thickness and a gap)
LAYERS = 3            # outer clumps, inner clumps, the sheet


def spacing(z):
    """The distance between layers: closer down the front, where the locks thin toward their tips."""
    k = min(1.0, max(0.0, (z - 1.70) / 0.08))
    return LAYER * (0.45 + 0.55 * k * k * (3 - 2 * k))


def surface_r(d):
    """The bangs' outer surface along d from CC_SHELL: the earlier hair's surface (averaged over a small cone, so its gaps and
    clumps don't show) 3 mm in; at least 5 mm plus every layer off the head, at most 42 mm. One field for every layer: the
    layers never cross. → (r, the head's r, the layer spacing there)"""
    u = d.cross(Vector((0, 0, 1)) if abs(d.z) < 0.9 else Vector((1, 0, 0))).normalized()
    v = d.cross(u)
    rs = []
    for a in range(8):
        t = a * math.pi / 4
        dd = (d + (u * math.cos(t) + v * math.sin(t)) * 0.06).normalized()
        rs.append((shell(CC_SHELL, dd, 0) - CC_SHELL).length)
    rs.append((shell(CC_SHELL, d, 0) - CC_SHELL).length)
    rs.sort()
    r = sum(rs[2:]) / len(rs[2:]) - 0.003          # (the deepest two left out: gaps between the clumps)
    rh = _ray_r(coll_head.bvh, d) or r
    sp = spacing((CC_SHELL + d * rh).z)
    return min(max(r, rh + 0.005 + LAYERS * sp), rh + 0.042), rh, sp


def shell_lock(name, xr, xt, tip_z, w, layer, th=0.0065, angles=(88, 70, 52, 34, 18), cols=4, root_w=None, peak_at=0.55,
               tip_pow=1.7, n=16, rise=0.2, group="Bangs", end_th=0.002):
    """A lock in the bangs' volume: `cols` strands across its outer face (`layer` layers under the surface) and as many across
    its inner face (th further in); root on the scalp (outer layers' roots above inner ones), rising into the volume over the
    first `rise` of its length; a pointed tip at (xt, tip_z) in front of the face."""
    q = CC_SHELL + (Vector((xt, -0.2, tip_z)) - CC_SHELL).normalized() * 0.1
    d = (q - CC_SHELL).normalized()
    R, rh, sp = surface_r(d)
    tip = CC_SHELL + d * (R - layer * sp - th * 0.3)
    P = center_path(xr, xt, tip, angles, n)
    root_w = w * 0.75 if root_w is None else root_w
    outer, inner = [[] for _ in range(cols)], [[] for _ in range(cols)]
    for i in range(n - 1):
        u = i / (n - 1)
        ww = G.width_profile(u, root_w, w, peak_at, tip_pow)
        tt = min(th * (1 - u) ** 0.5 + end_th, spacing(P[i].z) - 0.0012)
        t = (P[i + 1] - P[max(i - 1, 0)]).normalized()
        radial = (P[i] - CC_SHELL).normalized()
        across = t.cross(radial).normalized()
        k = min(1.0, u / rise)
        k = k * k * (3 - 2 * k)
        for j in range(cols):
            d = (P[i] + across * ((-0.5 + j / (cols - 1)) * ww) - CC_SHELL).normalized()
            R, rh, sp = surface_r(d)
            ro = R - layer * sp
            base = rh + 0.003 + (LAYERS - 1 - layer) * sp
            outer[j].append(CC_SHELL + d * (base + tt + (ro - base - tt) * k))
            inner[j].append(CC_SHELL + d * (base + (ro - tt - base) * k))
    for j in range(cols):   # (light smoothing along each strand, both faces by the same amount)
        for _ in range(3):
            for face in (outer[j], inner[j]):
                face[1:-1] = [face[i] * 0.5 + (face[i - 1] + face[i + 1]) * 0.25 for i in range(1, len(face) - 1)]
    strands = outer + inner[::-1]
    raw_ops.append({"op": "lock", "name": name, "group": group, "strands": [[G.to_hh(p) for p in s] for s in strands], "bulge": 0.06,
                    "closed": True, "step": 0.008 * G.M2HH, "tip": G.to_hh(P[-1])})


raw_ops = []
# outer clumps and, under the gaps between them, inner ones a layer deeper; same-layer neighbours never overlap
# (x at the root, x at the tip, tip height, width): swept to her right (-X); longest over her right eye
OUTER = [(-0.08, -0.094, 1.705, 0.036), (-0.04, -0.062, 1.694, 0.038), (0.0, -0.022, 1.712, 0.038), (0.04, 0.02, 1.724, 0.038),
         (0.08, 0.066, 1.738, 0.036)]
INNER = [(-0.06, -0.08, 1.712, 0.037), (-0.02, -0.042, 1.704, 0.038), (0.02, -0.002, 1.716, 0.038), (0.06, 0.042, 1.73, 0.037)]
for i, (xr, xt, tz, w) in enumerate(OUTER):
    shell_lock("Bang %d" % (i + 1), xr, xt, tz, w, 0)
for i, (xr, xt, tz, w) in enumerate(INNER):
    shell_lock("Bang inner %d" % (i + 1), xr, xt, tz, w, 1)
# (one sheet under them all: no gaps to the forehead)
shell_lock("Fringe sheet", 0.0, -0.01, 1.75, 0.17, 2, th=0.006, cols=9, root_w=0.12, peak_at=0.5, tip_pow=0.45)
for side in (1, -1):   # (the temples: down past the eyes to the cheekbones, her right one longer)
    shell_lock("Temple %s" % ("L" if side > 0 else "R"), side * 0.1, side * 0.1, 1.69 if side > 0 else 1.665, 0.03, 1,
               angles=(84, 72, 60, 48, 36, 24))

# ---- build ----
ops = [{"op": "head", "path": OUT + "-head.obj"}, {"op": "crown", "sym": True}]
for L in locks:
    if ONLY is None or L.group in ONLY:
        ops.append(L.build(coll_all, AXIS))
ops += [o for o in raw_ops if ONLY is None or o["group"] in ONLY]
ops += [{"op": "convert"}, {"op": "export", "path": OUT + ".obj"}, {"op": "save", "path": OUT + ".hairmesh"}]
if os.environ.get("HH_DEBUG"):
    for L in locks:
        if L.name.startswith("Back"):
            print("PATH", L.name, [tuple(round(c, 3) for c in p) for p in L.path])
rep = G.run_hhcli(ops, OUT + ".json")
conv = next(s for s in rep["steps"] if s["op"] == "convert")
print("HAIR", conv["message"], "faces", conv["faces"], "bad", conv["bad"])
for s in rep["steps"]:
    if s["op"] == "lock" and s["cocoon"] < 0:
        print("NO COCOON", s["name"], s["message"])

mat = bpy.data.materials.get("Hair • auburn") or bpy.data.materials.new("Hair • auburn")
mat.diffuse_color = (0.62, 0.17, 0.04, 1)
hair = G.import_obj(OUT + ".obj", name="Hair • HairHarpy", material=mat)

if RENDER:
    os.makedirs(RENDER, exist_ok=True)
    sc = bpy.context.scene
    sc.render.engine = "BLENDER_WORKBENCH"
    sc.display.shading.light = "STUDIO"
    sc.display.shading.color_type = "MATERIAL"
    sc.render.resolution_x, sc.render.resolution_y = 700, 900
    for o in bpy.data.objects:
        if o.name.startswith("Dressed • silhouette"):
            o.hide_render = True
    cam = bpy.data.objects.new("hh-cam", bpy.data.cameras.new("hh-cam"))
    cam.data.type = "ORTHO"
    sc.collection.objects.link(cam)
    sc.camera = cam
    views = [("front", (0, -1, 0), 1.55, 0.75), ("side", (1, 0, 0), 1.55, 0.75), ("back", (0, 1, 0), 1.55, 0.75),
             ("q", (0.7, -0.7, 0.2), 1.6, 0.6), ("face", (0, -1, 0.05), 1.72, 0.32)]
    if "--close" in argv:   # (head close-ups, and the same shots of the earlier hair: <view>-orig.png)
        views = [("front", (0, -1, 0.05), 1.75, 0.36), ("q", (0.6, -0.8, 0.25), 1.76, 0.36), ("side", (1, -0.05, 0.05), 1.75, 0.36),
                 ("qr", (-0.6, -0.8, 0.25), 1.76, 0.36), ("top", (0, -0.35, 1), 1.78, 0.34)]
    orig = bpy.data.objects["Dressed • silhouette comparison"]
    for pas in (["", "-orig"] if "--close" in argv else [""]):
        for o in hair:
            o.hide_render = pas == "-orig"
        orig.hide_render = pas != "-orig"
        orig.location.x += -1.28 if pas == "-orig" else 0
        for name, d, cz, sz in views:
            d = Vector(d).normalized()
            cam.data.ortho_scale = sz
            cam.location = Vector((0, 0, cz)) + d * 3
            cam.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
            sc.render.filepath = os.path.join(RENDER, name + pas + ".png")
            bpy.ops.render.render(write_still=True)
        orig.location.x -= -1.28 if pas == "-orig" else 0
    orig.hide_render = True
    bpy.data.objects.remove(cam)

if SAVE:
    bpy.ops.wm.save_mainfile()
