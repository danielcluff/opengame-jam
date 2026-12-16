"""Locks for HairHarpy from a few guide points, in Blender (meters, Z up).

A lock is described by guide points (root → tip). The path through them is smoothed and pushed out of the collision
meshes (head, body) to the lock's `offset`, so it hugs the skull and drapes over the shoulders. Its strands (the
curves HairHarpy builds the lock's walls between) are laid round the path: `width` across (along the surface), `thick`
off the surface, tapering to one shared tip. The result is an `hhcli` script (HairHarpy units: cm, Y up).

Used by the add-on (hairharpy_tools.py) and by style scripts run with `blender -b file.blend --python style.py`.
"""
import json
import math
import os
import subprocess

import bpy
import mathutils
from mathutils import Vector
from mathutils.bvhtree import BVHTree

M2HH = 100.0  # Blender meters → HairHarpy centimeters


def to_hh(p):
    return [round(p.x * M2HH, 4), round(p.z * M2HH, 4), round(-p.y * M2HH, 4)]


def from_hh(a):
    return Vector((a[0] / M2HH, -a[2] / M2HH, a[1] / M2HH))


# ---- collision ----

class Collider:
    """BVH over the evaluated meshes of some objects (world space)."""

    def __init__(self, objects):
        dg = bpy.context.evaluated_depsgraph_get()
        verts, polys = [], []
        for ob in objects:
            ev = ob.evaluated_get(dg)
            me = ev.to_mesh()
            base = len(verts)
            M = ob.matrix_world
            verts.extend(M @ v.co for v in me.vertices)
            polys.extend([base + i for i in p.vertices] for p in me.polygons)
            ev.to_mesh_clear()
        self.bvh = BVHTree.FromPolygons(verts, polys)

    def nearest(self, p):
        loc, n, i, d = self.bvh.find_nearest(p)
        return loc, n, d

    def inside(self, p, loc, n):
        return (p - loc).dot(n) < 0

    def push_out(self, p, offset):
        """p moved out to `offset` from the surface (if closer or inside); → (point, outward normal or None)."""
        loc, n, d = self.nearest(p)
        if loc is None:
            return p, None
        ins = self.inside(p, loc, n)
        if ins or d < offset:
            return loc + n * offset, n
        return p, (p - loc).normalized()


# ---- curves ----

def catmull(points, per=8):
    """Centripetal-ish Catmull-Rom through points → dense polyline."""
    P = [points[0] * 2 - points[1]] + list(points) + [points[-1] * 2 - points[-2]]
    out = []
    for i in range(1, len(P) - 2):
        p0, p1, p2, p3 = P[i - 1], P[i], P[i + 1], P[i + 2]
        for k in range(per):
            t = k / per
            t2, t3 = t * t, t * t * t
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3))
    out.append(points[-1].copy())
    return out


def resample(pts, n):
    L = [0.0]
    for i in range(1, len(pts)):
        L.append(L[-1] + (pts[i] - pts[i - 1]).length)
    tot = L[-1]
    out, j = [], 0
    for i in range(n):
        d = tot * i / (n - 1)
        while j + 2 < len(pts) and L[j + 1] < d:
            j += 1
        s = L[j + 1] - L[j]
        f = (d - L[j]) / s if s > 0 else 0
        out.append(pts[j].lerp(pts[j + 1], min(max(f, 0), 1)))
    return out, tot


def relax_path(pts, coll, offset, iters=12, keep_root=True, smooth=0.25):
    """Push the path out of the collision and smooth it, alternately. The smoothing pulls toward the guide path itself
    (not the path's own neighbours over and over), so a lock over the skull doesn't cut in at the nape."""
    guide = [p.copy() for p in pts]
    pts = [p.copy() for p in pts]
    for _ in range(iters):
        for i in range(1 if keep_root else 0, len(pts)):
            pts[i], _n = coll.push_out(pts[i], offset)
        new = [p.copy() for p in pts]
        for i in range(1, len(pts) - 1):
            avg = (pts[i - 1] + pts[i + 1]) * 0.5
            new[i] = pts[i].lerp(avg, smooth).lerp(guide[i], 0.15)
        pts = new
    for i in range(1 if keep_root else 0, len(pts)):
        pts[i], _n = coll.push_out(pts[i], offset)
    return pts


def frames(pts, coll, axis_point, twist=0.0):
    """Per point: tangent, 'out' (away from the surface / the body's axis), 'side' (across the lock)."""
    T, O = [], []
    for i, p in enumerate(pts):
        a = pts[max(i - 1, 0)]
        b = pts[min(i + 1, len(pts) - 1)]
        t = (b - a).normalized()
        loc, n, d = coll.nearest(p)
        radial = p - Vector((axis_point.x, axis_point.y, p.z))
        if radial.length < 1e-6:
            radial = Vector((0, 1, 0))
        o = radial.normalized()
        if loc is not None:
            w = max(0.0, 1.0 - d / 0.06)          # near a surface: its normal; far: away from the body's axis
            o = (n * w + o * (1 - w)).normalized()
        o = (o - t * o.dot(t)).normalized()
        T.append(t)
        O.append(o)
    # smooth the out vectors (no flips between head and body)
    for _ in range(6):
        O2 = [o.copy() for o in O]
        for i in range(1, len(O) - 1):
            O2[i] = (O[i - 1] + O[i] * 2 + O[i + 1]).normalized()
        O = [(o - T[i] * o.dot(T[i])).normalized() for i, o in enumerate(O2)]
    S = []
    for i in range(len(pts)):
        s = T[i].cross(O[i]).normalized()
        if twist:
            q = mathutils.Quaternion(T[i], twist * i / max(len(pts) - 1, 1))
            s = q @ s
            O[i] = q @ O[i]
        S.append(s)
    return T, O, S


def width_profile(u, root, peak, peak_at, tip_pow):
    if u < peak_at:
        k = u / peak_at
        return root + (peak - root) * (1 - (1 - k) ** 2)
    k = (u - peak_at) / (1 - peak_at)
    return peak * max(0.0, 1 - k) ** tip_pow


class Lock:
    """A lock from guide points. Sizes in meters."""

    def __init__(self, name, guides, width=0.03, root_width=None, thick=0.008, offset=0.006, peak_at=0.3, tip_pow=0.8,
                 anchors=10, group=None, bulge=0.2, curl=0.0, twist=0.0, step=None, side_bias=0.0, strands=4, pin=1):
        self.name, self.group = name, group
        self.guides = [Vector(g) for g in guides]
        self.width, self.root_width = width, root_width if root_width is not None else width * 0.8
        self.thick, self.offset = thick, offset
        self.peak_at, self.tip_pow = peak_at, tip_pow
        self.anchors, self.bulge, self.twist, self.step = anchors, bulge, twist, step
        self.side_bias = side_bias
        self.nstrands = strands
        self.pin = pin       # guide points kept where given (the root and the next pin-1)

    def build(self, coll, axis_point):
        dense = catmull(self.guides, per=10)
        dense, length = resample(dense, max(24, int(sum((self.guides[i + 1] - self.guides[i]).length for i in range(len(self.guides) - 1)) / 0.005)))
        path = relax_path(dense, coll, self.offset + self.thick * 0.5)
        path, length = resample(path, self.anchors + 1)
        T, O, S = frames(path, coll, axis_point, self.twist)
        n = len(path)
        # (the root's cross-section turned like the next ones: strands that cross at the root tear the walls)
        for i in (1, 0):
            O[i], S[i] = O[2].copy(), S[2].copy()
        tip = path[-1]
        if self.nstrands == 3:
            corners = [(-0.5, 0.5), (0.5, 0.5), (0.0, -0.5)]
        elif self.nstrands == 2:
            corners = [(-0.5, 0.0), (0.5, 0.0)]
        else:
            corners = [(-0.5, 0.5), (0.5, 0.5), (0.5, -0.5), (-0.5, -0.5)]
        strands = []
        for (cs, co) in corners:
            pts = []
            for i in range(n - 1):              # (the last point is the shared tip)
                u = i / (n - 1)
                w = width_profile(u, self.root_width, self.width, self.peak_at, self.tip_pow)
                th = self.thick * (1 - u) ** 0.6 if u > self.peak_at else self.thick
                p = path[i] + S[i] * (cs * w + self.side_bias * w) + O[i] * (co * th)
                # (the inner strands kept off the surface too)
                p, _n = coll.push_out(p, self.offset * 0.5) if i > 1 else (p, None)
                pts.append(p)
            strands.append(pts)
        self.path, self.T, self.O, self.S = path, T, O, S
        op = {"op": "lock", "name": self.name, "strands": [[to_hh(p) for p in s] for s in strands], "tip": to_hh(tip),
              "bulge": self.bulge, "closed": self.nstrands > 2}
        if self.group:
            op["group"] = self.group
        if self.step:
            op["step"] = self.step * M2HH
        return op


# ---- running hhcli ----

def hhcli_path():
    env = os.environ.get("HHCLI")
    if env:
        return env
    here = os.path.dirname(os.path.abspath(__file__))
    return os.path.join(os.path.dirname(here), "build", "hhcli")


def export_obj(objects, path):
    """Objects → OBJ in HairHarpy units (cm, Y up), world space, modifiers applied."""
    dg = bpy.context.evaluated_depsgraph_get()
    with open(path, "w") as f:
        base = 1
        for ob in objects:
            ev = ob.evaluated_get(dg)
            me = ev.to_mesh()
            M = ob.matrix_world
            f.write("o %s\n" % ob.name.replace(" ", "_"))
            for v in me.vertices:
                p = M @ v.co
                f.write("v %.5f %.5f %.5f\n" % tuple(to_hh(p)))
            for poly in me.polygons:
                f.write("f " + " ".join(str(base + i) for i in poly.vertices) + "\n")
            base += len(me.vertices)
            ev.to_mesh_clear()


def run_hhcli(ops, script_path):
    with open(script_path, "w") as f:
        json.dump(ops, f, indent=1)
    r = subprocess.run([hhcli_path(), "run", script_path], capture_output=True, text=True)
    try:
        rep = json.loads(r.stdout)
    except ValueError:
        raise RuntimeError("hhcli failed: %s %s" % (r.stdout[-2000:], r.stderr[-2000:]))
    if not rep.get("ok"):
        raise RuntimeError("hhcli: %s" % rep.get("error"))
    return rep


def import_obj(path, name="Hair", collection="HairHarpy", material=None, replace=True, split=False):
    """A HairHarpy OBJ (cm, Y up) → Blender objects (one per `o`, or one object), in their own collection."""
    coll = bpy.data.collections.get(collection) or bpy.data.collections.new(collection)
    if coll.name not in bpy.context.scene.collection.children and not any(coll == c for c in bpy.context.scene.collection.children_recursive):
        bpy.context.scene.collection.children.link(coll)
    objs, cur, verts, faces, vbase = [], None, [], [], 0
    groups = []  # (name, start face)

    def flush(nm, V, F):
        if not F:
            return
        me = bpy.data.meshes.new(nm)
        me.from_pydata(V, [], F)
        me.update()
        for p in me.polygons:
            p.use_smooth = True
        ob = bpy.data.objects.get(nm) if replace else None
        if ob and ob.type == "MESH":
            old = ob.data
            ob.data = me
            if material and not me.materials:
                me.materials.append(material)
            elif old.materials:
                for m in old.materials:
                    me.materials.append(m)
            if old.users == 0:
                bpy.data.meshes.remove(old)
        else:
            ob = bpy.data.objects.new(nm, me)
            coll.objects.link(ob)
            if material:
                me.materials.append(material)
        objs.append(ob)

    allV, allF, cname = [], [], name
    V, F, base = [], [], 0
    for line in open(path):
        p = line.split()
        if not p:
            continue
        if p[0] == "o" and split:
            flush(cname, V, F)
            base += len(V)
            V, F, cname = [], [], p[1]
        elif p[0] == "v":
            V.append(from_hh([float(x) for x in p[1:4]]))
        elif p[0] == "f":
            F.append([int(t.split("/")[0]) - 1 - base for t in p[1:]])
    flush(cname, V, F)
    return objs
