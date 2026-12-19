# Export the generic ammo pickup (charge canister) to art/props/ammo-drop/ammo-canister-game.glb.
# Run: /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python art/props/ammo-drop/export-ammo-canister.py
# Source: ammo-canister-seed3d.glb, generated with Seed3D 3.0 (via fal) from concepts/4-canister.png.
# Same finish as the held guns (export-generated-guns.py): decimated, 1K textures, matte, shadows lifted, and the
# texels of the pale-cyan core and seams become an emission map so bloom picks them up. Centered, upright (+Y up).
import os

import bpy
import numpy as np
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
TRIS = 6000
TEX = 1024
HUES = [(160, 225)]  # pale cyan
SAT, BRIGHT, GLOW, LIFT = 0.14, 0.55, 1.6, 0.8

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=os.path.join(HERE, 'ammo-canister-seed3d.glb'))
meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
bpy.ops.object.select_all(action='DESELECT')
for o in meshes:
    o.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
if len(meshes) > 1:
    bpy.ops.object.join()
obj = bpy.context.view_layer.objects.active
obj.name = 'AmmoCanister'
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
for o in list(bpy.context.scene.objects):
    if o != obj:
        bpy.data.objects.remove(o)

co = np.array([v.co[:] for v in obj.data.vertices])
center = Vector(((co.min(0) + co.max(0)) * 0.5).tolist())
for v in obj.data.vertices:
    v.co -= center

dec = obj.modifiers.new('decimate', 'DECIMATE')
dec.ratio = min(1.0, TRIS / sum(len(p.vertices) - 2 for p in obj.data.polygons))
bpy.ops.object.modifier_apply(modifier=dec.name)

mat = obj.data.materials[0]
nt = mat.node_tree
bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
base = bsdf.inputs['Base Color'].links[0].from_node.image
for n in nt.nodes:
    if n.type == 'TEX_IMAGE':
        n.image.scale(TEX, TEX)
        n.image.pack()
# Matte: no metal sheen, fairly rough (whatever the source wired in)
for name, value in (('Metallic', 0.15), ('Roughness', 0.7)):
    sock = bsdf.inputs[name]
    for link in list(sock.links):
        nt.links.remove(link)
    sock.default_value = value
if bsdf.inputs['Normal'].links:
    normal = bsdf.inputs['Normal'].links[0].from_node
    if 'Strength' in normal.inputs:
        normal.inputs['Strength'].default_value = 0.6

rgba = np.empty((TEX, TEX, 4), dtype=np.float32)
base.pixels.foreach_get(rgba.ravel())
rgb = rgba[:, :, :3]
mx, mn = rgb.max(2), rgb.min(2)
saturation = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
hue = np.degrees(np.arctan2(np.sqrt(3) * (rgb[:, :, 1] - rgb[:, :, 2]), 2 * rgb[:, :, 0] - rgb[:, :, 1] - rgb[:, :, 2])) % 360
in_hue = np.zeros_like(hue, dtype=bool)
for a, b in HUES:
    in_hue |= (hue >= a) & (hue < b)
# The core reads nearly white: very bright texels glow too, whatever their hue
mask = ((saturation > SAT - 0.06) & (mx > BRIGHT - 0.08) & in_hue) | (mx > 0.86)
padded = np.pad(mask, 1)
mask &= sum(padded[y:y + TEX, x:x + TEX].astype(np.uint8) for y in range(3) for x in range(3)) >= 3
strength = np.clip((mx - BRIGHT + 0.08) / (0.93 - BRIGHT), 0, 1) ** 1.5 * mask
out = np.zeros_like(rgba)
out[:, :, :3] = rgb * strength[:, :, None]
out[:, :, 3] = 1
rgb *= (1 + LIFT * (1 - rgb.max(2)) ** 2)[:, :, None]
base.pixels.foreach_set(rgba.ravel())
base.pack()
emit = bpy.data.images.new('ammo canister glow', TEX, TEX, alpha=False)
emit.pixels.foreach_set(out.ravel())
emit.pack()
node = nt.nodes.new('ShaderNodeTexImage')
node.image = emit
nt.links.new(node.outputs['Color'], bsdf.inputs['Emission Color'])
bsdf.inputs['Emission Strength'].default_value = GLOW

path = os.path.join(HERE, 'ammo-canister-game.glb')
bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_yup=True, export_materials='EXPORT',
                          export_image_format='JPEG', export_jpeg_quality=88, export_cameras=False, export_lights=False)
co = np.array([v.co[:] for v in obj.data.vertices])
tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
print(f'AMMO canister: tris {tris}, glow texels {(strength > 0).mean() * 100:.1f}%, size {[round(float(s), 3) for s in np.ptp(co, 0)]}, '
      f'{os.path.getsize(path)} bytes')
