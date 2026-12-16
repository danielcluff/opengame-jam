# Export the generated held-gun models to art/weapons/<name>-game.glb.
# Run: Blender -b --factory-startup --python art/weapons/export-generated-guns.py [-- name ...]  (no names = all)
# Sources: art/weapons/generated/<name>-tripo.glb, generated with Tripo H3.5 (via fal) from a clean three-quarter
# view (generated/<name>-ref-front34.png) of the concept sheet art/weapons/concepts/<name>.png.
# Output frame (same as the Amber Prism): barrel along -X, up +Z (glTF +Y), hand on the grip at the origin.
# The neon accents are painted into the base color; the texels of the gun's accent hue become an emission map so
# bloom picks them up. Prints the barrel tip and length for GUN_MODELS in packages/game/src/combat/held-gun.ts.
import os
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
TRIS = 14000  # target triangle count
TEX = 1024  # texture size (the sources are 4K)

# name: accent hue ranges (degrees), emission strength, and the saturation and brightness (max channel) a texel
# needs to glow
GUNS = {
    'brute-force': {'hues': [(15, 60)], 'glow': 1.2},  # amber
    'packet-burst': {'hues': [(340, 360), (0, 22)], 'glow': 1.4},  # red
    'kill-process': {'hues': [(80, 165)], 'glow': 1.4, 'sat': 0.4, 'bright': 0.45},  # green
    'buffer-overflow': {'hues': [(205, 290)], 'glow': 1.6, 'sat': 0.3, 'bright': 0.55},  # electric blue / violet
    'memory-leak': {'hues': [(290, 345)], 'glow': 1.4},  # magenta
}


def export(name, hues, glow, sat=0.6, bright=0.5):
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
    dec.ratio = min(1.0, TRIS / sum(len(p.vertices) - 2 for p in obj.data.polygons))
    bpy.ops.object.modifier_apply(modifier=dec.name)

    mat = obj.data.materials[0]
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    for n in nt.nodes:
        if n.type == 'TEX_IMAGE':
            n.image.scale(TEX, TEX)
            n.image.pack()
    base = bsdf.inputs['Base Color'].links[0].from_node.image

    # Emission: the saturated, bright texels of the accent hue.
    rgba = np.empty(TEX * TEX * 4, dtype=np.float32)
    base.pixels.foreach_get(rgba)
    rgba = rgba.reshape(TEX, TEX, 4)
    rgb = rgba[:, :, :3]
    mx, mn = rgb.max(2), rgb.min(2)
    saturation = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
    hue = np.degrees(np.arctan2(np.sqrt(3) * (rgb[:, :, 1] - rgb[:, :, 2]), 2 * rgb[:, :, 0] - rgb[:, :, 1] - rgb[:, :, 2])) % 360
    in_hue = np.zeros_like(hue, dtype=bool)
    for a, b in hues:
        in_hue |= (hue >= a) & (hue < b)
    mask = (saturation > sat) & (mx > bright) & in_hue
    strength = np.where(mask, np.clip((mx - bright) / (0.85 - bright), 0, 1) ** 1.5, 0)
    out = np.zeros_like(rgba)
    out[:, :, :3] = rgb * strength[:, :, None]
    out[:, :, 3] = 1
    emit = bpy.data.images.new(f'{name} glow', TEX, TEX, alpha=False)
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
    tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
    # glTF is +Y up: Blender (x, y, z) -> (x, z, -y)
    print(f'GUN {name}: tris {tris}, glow texels {mask.mean() * 100:.1f}%, size {[round(float(s), 3) for s in hi - lo]}, '
          f'tip {round(tip.x, 4)}, {round(tip.z, 4)}, {round(-tip.y, 4)}, length {round(float(hi[0] - lo[0]), 4)}, '
          f'{os.path.getsize(path)} bytes')


names = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else list(GUNS)
for name in names:
    export(name, **GUNS[name])
