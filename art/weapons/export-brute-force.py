# Export the Brute Force model to art/weapons/brute-force-game.glb.
# Run: Blender -b --factory-startup --python art/weapons/export-brute-force.py
# Source: art/weapons/generated/brute-force-tripo.glb, generated with Tripo H3.5 (via fal) from the concept sheet
# art/weapons/concepts/brute-force.png. In the source the barrel runs along -Y with the grip hanging toward -Z.
# Output frame (same as the Amber Prism): barrel along -X, up +Z (glTF +Y), hand on the grip at the origin.
# The amber seams and core are painted into the base color; they become an emission map so bloom picks them up.
import os

import bpy
import numpy as np
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, 'generated', 'brute-force-tripo.glb')
OUT = os.path.join(HERE, 'brute-force-game.glb')
TRIS = 14000  # target triangle count
TEX = 1024  # texture size (the source is 4K)
GLOW = 1.2  # emission strength of the amber parts

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
obj = next(o for o in bpy.context.scene.objects if o.type == 'MESH')
bpy.context.view_layer.objects.active = obj
obj.select_set(True)

# Barrel -Y -> -X
obj.matrix_world = Matrix.Rotation(-np.pi / 2, 4, 'Z') @ obj.matrix_world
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


def resized(image):
    image.scale(TEX, TEX)
    image.pack()
    return image


mat = obj.data.materials[0]
nt = mat.node_tree
bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
for n in nt.nodes:
    if n.type == 'TEX_IMAGE':
        resized(n.image)
base = bsdf.inputs['Base Color'].links[0].from_node.image

# Emission: the saturated amber texels (hue ~20-55 degrees), scaled by how bright they are.
rgba = np.empty(TEX * TEX * 4, dtype=np.float32)
base.pixels.foreach_get(rgba)
rgba = rgba.reshape(TEX, TEX, 4)
rgb = rgba[:, :, :3]
mx, mn = rgb.max(2), rgb.min(2)
sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
hue = np.degrees(np.arctan2(np.sqrt(3) * (rgb[:, :, 1] - rgb[:, :, 2]), 2 * rgb[:, :, 0] - rgb[:, :, 1] - rgb[:, :, 2])) % 360
mask = (sat > 0.6) & (mx > 0.5) & (hue > 15) & (hue < 60)
strength = np.where(mask, np.clip((mx - 0.5) / 0.35, 0, 1) ** 1.5, 0)
glow = np.zeros_like(rgba)
glow[:, :, :3] = rgb * strength[:, :, None]
glow[:, :, 3] = 1
emit = bpy.data.images.new('Brute Force glow', TEX, TEX, alpha=False)
emit.pixels.foreach_set(glow.ravel())
emit.pack()
node = nt.nodes.new('ShaderNodeTexImage')
node.image = emit
nt.links.new(node.outputs['Color'], bsdf.inputs['Emission Color'])
bsdf.inputs['Emission Strength'].default_value = GLOW
print('glow texels', round(float(mask.mean()) * 100, 1), '%')

tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
size = co.max(0) - co.min(0)
print('tris', tris, 'size', [round(float(s), 3) for s in size])
# glTF is +Y up: Blender (x, y, z) -> (x, z, -y)
print('TIP (glTF)', round(tip.x, 4), round(tip.z, 4), round(-tip.y, 4), 'LENGTH', round(float(size[0]), 4))
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_yup=True, export_materials='EXPORT',
                          export_image_format='JPEG', export_jpeg_quality=88, export_cameras=False, export_lights=False)
print('wrote', OUT, os.path.getsize(OUT))
