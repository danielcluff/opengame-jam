# Export the generated held-gun models to art/weapons/<name>-game.glb.
# Run: Blender -b --factory-startup --python art/weapons/export-generated-guns.py [-- name ...]  (no names = all)
# Sources: art/weapons/generated/<name>-tripo.glb, generated with Tripo H3.5 (via fal) from a clean three-quarter
# view (generated/<name>-ref-front34.png) of the concept sheet art/weapons/concepts/<name>.png.
# Output frame: barrel along -X, up +Z (glTF +Y), approximate grip at the origin. Fine fit is per model in HeldGun.
# The neon accents are painted into the base color; the texels of the gun's accent hue become an emission map so
# bloom picks them up. Prints the barrel tip and length for GUN_MODELS in packages/game/src/combat/held-gun.ts.
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
TRIS = 14000  # target triangle count
TEX = 1024  # texture size (the sources are 4K)

# Accent hue (degrees), light strength, shadow lift and optional emission thresholds.
GUNS = {
    'brute-force': {'hues': [(15, 60)], 'glow': 1.2, 'lift': 0.65},  # amber
    'packet-burst': {'hues': [(340, 360), (0, 22)], 'glow': 1.4, 'lift': 0.65},  # red
    'kill-process': {'hues': [(80, 165)], 'glow': 1.4, 'lift': 1.65, 'sat': 0.34, 'bright': 0.35},  # green
    'buffer-overflow': {'hues': [(205, 290)], 'glow': 1.6, 'lift': 0.65, 'sat': 0.3, 'bright': 0.55},  # blue
    'memory-leak': {'hues': [(290, 345)], 'glow': 1.4, 'lift': 1.65},  # magenta
    'disintegrator': {'hues': [(90, 165)], 'glow': 1.5, 'lift': 1.3, 'sat': 0.18, 'bright': 0.5},  # mint source → amber
}


def separate_core(obj, name):
    # Work on the reduced mesh so the body and moving part share the original UVs and atlas.
    mesh = bmesh.new()
    mesh.from_mesh(obj.data)
    crystal = name == 'memory-leak'
    if crystal:
        # The rear point meets the frame. Cut through the narrow neck and close both ends.
        cut = -0.306
        neck = Vector((cut, 0, 0.117))
        faces = [f for f in mesh.faces if (f.calc_center_median() - neck).length < 0.043]
        edges = {e for f in faces for e in f.edges}
        bmesh.ops.bisect_plane(mesh, geom=faces + list(edges) + list({v for e in edges for v in e.verts}),
                               plane_co=neck, plane_no=(1, 0, 0), dist=1e-6)

    def inside(p):
        if crystal:
            radius = min(0.043, 0.02 + 0.6 * (p.x + 0.641))
            return -0.641 < p.x < cut and math.hypot(p.y, p.z - 0.114) < radius
        return (p - Vector((-0.629, 0.0038, 0.140))).length < 0.062

    for f in mesh.faces:
        f.tag = inside(f.calc_center_median())
    core = bpy.data.objects.new('FloatingCore', bpy.data.meshes.new('FloatingCore'))
    core.data.materials.append(obj.data.materials[0])
    bpy.context.collection.objects.link(core)
    for part, bm in [(core, mesh.copy()), (obj, mesh)]:
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.tag != (part == core)], context='FACES')
        # Discard loose vertices left by decimation before finding the rotation pivot.
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
        if crystal:
            bmesh.ops.remove_doubles(bm, verts=[v for v in bm.verts if abs(v.co.x - cut) < 1e-5], dist=0.00015)
            rim = [e for e in bm.edges if e.is_boundary and all(abs(v.co.x - cut) < 1e-5 for v in e.verts)]
            if part == core:
                bmesh.ops.pointmerge(bm, verts=list({v for e in rim for v in e.verts}),
                                     merge_co=(cut + 0.012, 0, 0.117))
            elif not bmesh.ops.holes_fill(bm, edges=rim)['faces']:
                raise ValueError(f'Could not close the crystal cut on {part.name}')
        if part == core:
            coords = np.array([v.co[:] for v in bm.verts])
            core.location = Vector((coords.min(0) + coords.max(0)) * 0.5)
            for v in bm.verts:
                v.co -= core.location
                if crystal:
                    v.co.x *= 0.87
            if crystal:
                core.location.x = (-0.642 + cut) / 2  # equal clearance at both ends
        bm.to_mesh(part.data)
        bm.free()
    return core


def restore_strips(rgb, strength, in_hue, core):
    # Recover muted magenta at the panel edges. Limit the lift on the crystal's UV islands so its
    # dark and bright facets remain distinct while it rolls through the light.
    red, green, blue = rgb.transpose(2, 0, 1)
    pink = in_hue * np.clip((np.minimum(red, blue * 1.6) - green - 0.045) / 0.15, 0, 1)
    size = len(rgb)
    uv = core.data.uv_layers.active.data
    for face in core.data.polygons:
        points = np.array([uv[i].uv[:] for i in face.loop_indices]) * size
        x, y = np.maximum(0, points.min(0).astype(int) - 2)
        right, top = points.max(0).astype(int) + 3
        patch = pink[y:top, x:right]
        np.minimum(patch, 0.36, out=patch)
    rgb[:] = np.maximum(rgb, pink[:, :, None] * [0.95, 0.045, 0.54])
    np.maximum(strength, 0.72 * pink, out=strength)


def amber_accents(rgb, strength):
    # R2-X has pale mint lights and green spill baked into the surrounding paint.
    # Feather the tint into the spill, retaining the value detail and cool steel highlights.
    red, green, blue = rgb.transpose(2, 0, 1)
    mint = np.clip((green - np.maximum(red, blue)) / 0.065, 0, 1)
    # Include near-white centers of the strips where saturation alone misses the light.
    size = len(rgb)
    padded = np.pad(mint, 1)
    nearby = sum(padded[y:y + size, x:x + size] for y in range(3) for x in range(3)) / 9
    tint = np.maximum(mint, np.clip(nearby * 2, 0, 1))
    value = rgb.max(2)
    # Remove the original hue before blending, so the feathered edges don't turn olive.
    rgb[mint > 0] = value[mint > 0, None]
    amber = np.array([255, 180, 40], dtype=np.float32) / 255  # #ffb428
    rgb += (value[:, :, None] * amber - rgb) * tint[:, :, None]
    light = np.clip((value - 0.42) / 0.45, 0, 1)
    np.maximum(strength, tint * light ** 1.5, out=strength)


def matte_finish(bsdf):
    # Tripo packs occlusion, roughness and metalness into RGB. Preserve panel variation, but
    # keep the darkest roughness texels out of the mirror range, even under the level's neon.
    separate = bsdf.inputs['Roughness'].links[0].from_node
    orm = separate.inputs[0].links[0].from_node.image
    rgba = np.empty((TEX, TEX, 4), dtype=np.float32)
    orm.pixels.foreach_get(rgba.ravel())
    rgba[:, :, 1] = 0.58 + 0.30 * rgba[:, :, 1]
    rgba[:, :, 2] *= 0.28
    orm.pixels.foreach_set(rgba.ravel())
    orm.pack()
    normal = bsdf.inputs['Normal'].links[0].from_node
    normal.inputs['Strength'].default_value = 0.6


def export(name, hues, glow, lift, sat=0.6, bright=0.5):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.join(HERE, 'generated', f'{name}-tripo.glb'))
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    bpy.ops.object.select_all(action='DESELECT')
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # Barrel along the longer horizontal axis; the grip (lowest part) marks the rear. Turn the muzzle to -X.
    co = np.array([v.co[:] for v in obj.data.vertices])
    axis = 0 if np.ptp(co[:, 0]) >= np.ptp(co[:, 1]) else 1
    low = co[co[:, 2] < np.percentile(co[:, 2], 3)]
    rear_sign = 1 if low[:, axis].mean() > co[:, axis].mean() else -1
    muzzle = [0.0, 0.0]
    muzzle[axis] = -rear_sign
    angle = np.pi - np.arctan2(muzzle[1], muzzle[0])  # about Z, takes the muzzle direction to -X
    obj.matrix_world = Matrix.Rotation(angle, 4, 'Z') @ obj.matrix_world
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    co = np.array([v.co[:] for v in obj.data.vertices])
    lo, hi = co.min(0), co.max(0)
    # Grip: the part hanging below the body. The hand sits at its top, centered across.
    body_bottom = np.percentile(co[co[:, 0] < lo[0] + 0.5 * (hi[0] - lo[0])][:, 2], 2)  # front half's underside
    grip = co[co[:, 2] < body_bottom - 0.03]
    hand = Vector((grip[:, 0].mean(), 0.5 * (lo[1] + hi[1]), body_bottom))
    # Muzzle: the front face's center
    front = co[co[:, 0] < lo[0] + 0.02]
    tip = Vector((lo[0], 0.5 * (lo[1] + hi[1]), 0.5 * (front[:, 2].min() + front[:, 2].max())))
    for v in obj.data.vertices:
        v.co -= hand
    tip -= hand

    dec = obj.modifiers.new('decimate', 'DECIMATE')
    budget = TRIS - 128 if name == 'memory-leak' else TRIS  # allow for the cut and caps
    dec.ratio = min(1.0, budget / sum(len(p.vertices) - 2 for p in obj.data.polygons))
    bpy.ops.object.modifier_apply(modifier=dec.name)
    if name in ('packet-burst', 'memory-leak'):
        core = separate_core(obj, name)

    mat = obj.data.materials[0]
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    base = bsdf.inputs['Base Color'].links[0].from_node.image
    size = 2 * TEX if name in ('memory-leak', 'disintegrator') else TEX  # retain thin painted lines
    for n in nt.nodes:
        if n.type == 'TEX_IMAGE':
            resolution = size if n.image == base else TEX
            n.image.scale(resolution, resolution)
            n.image.pack()
    matte_finish(bsdf)

    # Emission: the saturated, bright texels of the accent hue.
    rgba = np.empty((size, size, 4), dtype=np.float32)
    base.pixels.foreach_get(rgba.ravel())
    rgb = rgba[:, :, :3]
    mx, mn = rgb.max(2), rgb.min(2)
    saturation = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
    hue = np.degrees(np.arctan2(np.sqrt(3) * (rgb[:, :, 1] - rgb[:, :, 2]), 2 * rgb[:, :, 0] - rgb[:, :, 1] - rgb[:, :, 2])) % 360
    in_hue = np.zeros_like(hue, dtype=bool)
    for a, b in hues:
        in_hue |= (hue >= a) & (hue < b)
    # Reject isolated flecks in the generator's paint without blurring the thin neon lines.
    # Fade across the cutoffs so the edge of the glow doesn't sparkle in motion.
    mask = (saturation > sat - 0.1) & (mx > bright - 0.08) & in_hue
    padded = np.pad(mask, 1)
    neighbours = sum(padded[y:y + size, x:x + size].astype(np.uint8) for y in range(3) for x in range(3))
    mask &= neighbours >= 3
    strength = np.clip((mx - bright + 0.08) / (0.93 - bright), 0, 1) ** 1.5
    strength *= mask * np.clip((saturation - sat + 0.1) / 0.2, 0, 1)
    if name == 'memory-leak':
        restore_strips(rgb, strength, in_hue, core)
    elif name == 'disintegrator':
        amber_accents(rgb, strength)
    out = np.zeros_like(rgba)
    out[:, :, :3] = rgb * strength[:, :, None]
    out[:, :, 3] = 1
    # Lift dark panels independently of emitted light, preserving highlights and true black.
    rgb *= (1 + lift * (1 - rgb.max(2)) ** 2)[:, :, None]
    base.pixels.foreach_set(rgba.ravel())
    base.pack()
    emit = bpy.data.images.new(f'{name} glow', size, size, alpha=False)
    emit.pixels.foreach_set(out.ravel())
    emit.pack()
    if os.environ.get('GLOW_PNG'):
        emit.filepath_raw = os.path.join(os.environ['GLOW_PNG'], f'{name}-glow.png')
        emit.file_format = 'PNG'
        emit.save()
    node = nt.nodes.new('ShaderNodeTexImage')
    node.image = emit
    nt.links.new(node.outputs['Color'], bsdf.inputs['Emission Color'])
    bsdf.inputs['Emission Strength'].default_value = glow

    path = os.path.join(HERE, f'{name}-game.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_yup=True, export_materials='EXPORT',
                              export_image_format='JPEG', export_jpeg_quality=88, export_cameras=False,
                              export_lights=False)
    tris = sum(len(p.vertices) - 2 for o in bpy.context.scene.objects if o.type == 'MESH' for p in o.data.polygons)
    # glTF is +Y up: Blender (x, y, z) -> (x, z, -y)
    print(f'GUN {name}: tris {tris}, glow texels {(strength > 0).mean() * 100:.1f}%, size {[round(float(s), 3) for s in hi - lo]}, '
          f'tip {round(tip.x, 4)}, {round(tip.z, 4)}, {round(-tip.y, 4)}, length {round(float(hi[0] - lo[0]), 4)}, '
          f'{os.path.getsize(path)} bytes')


names = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else list(GUNS)
for name in names:
    export(name, **GUNS[name])
