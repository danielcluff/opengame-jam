# Usage: Blender -b --factory-startup -P art/characters/pose-clinic-lily.py -- art/characters/clinic-lily-source.glb art/characters/clinic-lily.glb
# Prints the wrist centres: keep CUFF_MM / CUFF_Z_MM in clinic.ts on them.
# Lay the Rodin girl on the clinic table. Scene (glTF) metres: x, y up from the table top, z toward the feet, head at -z.
import bpy, bmesh, sys, math, numpy as np
from mathutils import Matrix
a = sys.argv[sys.argv.index("--")+1:]      # in.glb out.glb
CUFF_Y = 0.039                                # cuff liner centre above the table
HEAD_LIFT = 0.030                             # back of the head rests on the 31 mm pad
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=a[0])
o = [o for o in bpy.context.scene.objects if o.type == 'MESH'][0]
o.rotation_mode = 'XYZ'; o.rotation_euler = (math.radians(-90), 0, 0)
bpy.context.view_layer.objects.active = o; o.select_set(True)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
me = o.data
# weld the seam copies the glTF import split apart, and drop the imported normals so shading follows the new pose
bm = bmesh.new(); bm.from_mesh(me); bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-6); bm.to_mesh(me); bm.free()
bpy.ops.mesh.customdata_custom_splitnormals_clear()
for p in me.polygons: p.use_smooth = True
n = len(me.vertices); co = np.empty(n * 3); me.vertices.foreach_get('co', co); B = co.reshape(-1, 3)
G = np.c_[B[:, 0], B[:, 2], -B[:, 1]]                       # Blender -> scene
# hair mask from the diffuse texture (black hair; the shirt is white, the skin pale)
img = [n_.image for n_ in me.materials[0].node_tree.nodes if n_.type == 'TEX_IMAGE' and 'diffuse' in n_.image.name][0]
W, H = img.size; px = np.array(img.pixels[:]).reshape(H, W, 4)
uv = np.empty(len(me.loops) * 2); me.uv_layers.active.data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
li = np.empty(len(me.loops), int); me.loops.foreach_get('vertex_index', li)
lum = np.zeros(n); lum[li] = px[np.clip((uv[:, 1] * H).astype(int), 0, H - 1), np.clip((uv[:, 0] * W).astype(int), 0, W - 1), :3].mean(1)
hair = lum < 0.22
x, y, z = G.T
top = z.min()
def low(sel, q=1): return np.percentile(G[sel, 1], q)
# pitch about x through the hips so the head sits HEAD_LIFT above the hips' contact
hips = (z > top + 0.78) & (z < top + 0.95) & (abs(x) < 0.14) & ~hair
head = (z > top) & (z < top + 0.2) & (abs(x) < 0.06)
zp = z[hips].mean()
def pitched(th):
    c, s = math.cos(th), math.sin(th); dz = G[:, 2] - zp
    return np.c_[G[:, 0], G[:, 1] * c - dz * s, zp + G[:, 1] * s + dz * c]
lo, hi = 0.0, math.radians(12)
for _ in range(40):
    th = (lo + hi) / 2; P = pitched(th)
    d = np.percentile(P[head, 1], 1) - np.percentile(P[hips, 1], 1)
    lo, hi = (th, hi) if d < HEAD_LIFT else (lo, th)
import os
th = math.radians(float(os.environ.get('PITCH', '0')))   # no tilt: the bend below seats the head
G = pitched(th); G[:, 1] -= np.percentile(G[hips, 1], 1) - 0.001
x, y, z = G.T
print("PITCH deg", round(math.degrees(th), 2))
# Bend along the body: the head rests up on its pad, the back settles flat, the hips stay.
def ss(e0, e1, v): t = np.clip((v - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t)
HEAD_UP, BACK_DOWN = 0.035, 0.030
dy = HEAD_UP * (1 - ss(top + 0.20, top + 0.38, z)) - BACK_DOWN * ss(top + 0.20, top + 0.38, z) * (1 - ss(top + 0.66, top + 0.84, z))
G[:, 1] += dy
y = G[:, 1]

for k in range(0, 190, 5):
    sl = (z > top + k / 100) & (z < top + k / 100 + 0.05) & (abs(x) < 0.12)
    if sl.sum(): print("PROFILE z+%.2f" % (k / 100), "all %.3f" % low(sl), "nohair %.3f" % (low(sl & ~hair) if (sl & ~hair).sum() > 10 else -1))
print("UPPER BACK skin low", round(low((z > top + 0.3) & (z < top + 0.5) & (abs(x) < 0.12) & ~hair), 4), "HEAD low", round(low(head), 4))
# wrist: thinnest slice of the forearm (y-extent) between the elbow and the hand
def wrist(s, only=None):
    best = None
    for z0 in np.arange(top + 0.70, top + 0.86, 0.005):
        sl = (s * x > 0.19) & (abs(z - z0) < 0.004) & ~hair
        if only is not None: sl &= only
        if sl.sum() < 15: continue
        w = np.ptp(y[sl])
        if best is None or w < best[0]: best = (w, z0, x[sl].mean(), (y[sl].max() + y[sl].min()) / 2)
    return best
wz = {}
for s in (-1, 1): wz[s] = wrist(s)[1]; print("WRIST before", s, np.round(wrist(s), 4))
# lower each arm toward the table: a rotation about the shoulder, faded in from the armpit
ZS = top + 0.29
arms = np.zeros(n, bool)
for s in (-1, 1):
    w0, zw, xw, yw = wrist(s)
    drop = yw - CUFF_Y
    t = np.clip((z - ZS) / (zw - ZS), 0, 1)                 # 0 at the shoulder, 1 at the wrist and along the hand
    # Split the arm from the torso and thigh by the widest empty gap in x in each 1 cm slice.
    zs = np.arange(ZS, zw + 0.30, 0.01); split = []
    for z0 in zs:
        xs = np.sort(s * x[(abs(z - z0) < 0.006) & (s * x > 0.10) & (s * x < 0.34) & ~hair])
        if len(xs) < 2: split.append(np.nan); continue
        xs = np.r_[0.10, xs]; g = np.diff(xs); i = np.argmax(g)
        split.append((xs[i] + xs[i + 1]) / 2 if g[i] > 0.006 else np.nan)
    split = np.array(split); ok = ~np.isnan(split)
    split = np.interp(zs, zs[ok], split[ok])
    print("SPLIT", s, np.round(split[::5], 3))
    arm = (s * x > np.interp(z, zs, split)) & (z > ZS) & (z < zs[-1])
    G[:, 1] -= drop * t * arm
    arms |= arm
x, y, z = G.T
# Legs: standing, the shirt hangs below the thighs, so they float once the shirt is down. Settle them per slice.
zs = np.arange(top + 0.80, z.max() + 0.011, 0.01); D = []
legs = ~hair & ~arms
for z0 in zs:
    sl = legs & (abs(z - z0) < 0.006) & (z > top + 1.08)
    D.append(np.percentile(y[sl], 1) - 0.002 if sl.sum() > 10 else 0.0)
D = np.array(D); first = np.argmax(D > 0); D[:first] = D[first]                       # carry the thigh value up under the hem
D = np.convolve(np.pad(D, 4, mode='edge'), np.ones(9) / 9, 'valid')
legw = ~arms * ss(top + 0.86, top + 1.02, z)
G[:, 1] -= np.interp(z, zs, D) * legw
y = G[:, 1]
# What still hangs below the steel (the shirt hem under the thighs) is pressed flat onto it.
under = y < 0.001
G[under, 1] = 0.001 + (y[under] - 0.001) * 0.1
x, y, z = G.T
for s in (-1, 1): print("WRIST after", s, np.round(wrist(s, arms & (abs(z - wz[s]) < 0.02)), 4))
print("NOSE", np.round(G[np.argmax(np.where((abs(x) < 0.01) & (z < top + 0.25), y, -9))], 4))
print("BOUNDS", G.min(0).round(3), G.max(0).round(3))
B = np.c_[G[:, 0], -G[:, 2], G[:, 1]]
me.vertices.foreach_set('co', B.ravel()); me.update()
o.name = 'Lily'; me.name = 'Lily'; me.materials[0].name = 'Lily'
bpy.ops.export_scene.gltf(filepath=a[1], export_format='GLB', use_selection=True, export_image_format='JPEG', export_jpeg_quality=90)
