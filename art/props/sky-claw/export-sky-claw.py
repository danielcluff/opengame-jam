# Export the giant sky claw (concept 4 in Disintegrator colours) to art/props/sky-claw/sky-claw-game.glb.
# Run: Blender -b --factory-startup --python art/props/sky-claw/export-sky-claw.py
#      PREVIEW=<dir> also renders Eevee previews there.
# Source: generated/sky-claw-tripo.glb, Tripo H3.5 (via fal) from generated/sky-claw-ref.png, a gunmetal/amber
# restyle (nano-banana-3 edit) of concepts/concept-4.png using the Disintegrator platform as the style reference.
# Same finish as the platform: matte shell, amber accent texels become an emission map, muddy brown spill pulled
# back to gunmetal. The claw is shown powered down (the game zeroes its emission), so those texels' paint is
# turned into dark, unlit amber lenses. Tripo's short cable stub is replaced by a plain `Cable` cylinder running CABLE_TOP up, so the
# claw hangs from the sky and the cable fades out in the fog.
# Output frame: claw hanging down, up +Z (glTF +Y), cable axis through x = z = 0, origin at the claw's bounds
# center (cable excluded), claw ~0.8 m tall (scale it in the zone).
import os

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, 'generated', 'sky-claw-tripo.glb')
OUT = os.path.join(HERE, 'sky-claw-game.glb')
TEX = 2048
AMBER = np.array([255, 170, 50], dtype=np.float32) / 255
LENS = np.array([1.0, 0.68, 0.36], dtype=np.float32)  # unlit strip tint
LENS_GAIN = 0.2

STUB_Z = 0.345  # source frame: above this is only the cable stub
CABLE_FROM = 0.32  # cable starts inside the shackles
CABLE_TOP = 40.0  # model units above the claw (× scale in the zone: way past the fog)
CABLE_R = 0.016
CABLE_SIDES = 12


def matte_finish(bsdf):
    # Tripo packs occlusion, roughness and metalness into RGB, glossy and blotchy: keep variation, drop the mirror.
    separate = bsdf.inputs['Roughness'].links[0].from_node
    orm = separate.inputs[0].links[0].from_node.image
    rgba = np.empty((TEX, TEX, 4), dtype=np.float32)
    orm.pixels.foreach_get(rgba.ravel())
    rgba[:, :, 1] = 0.5 + 0.25 * rgba[:, :, 1]
    rgba[:, :, 2] *= 0.35
    orm.pixels.foreach_set(rgba.ravel())
    orm.pack()
    bsdf.inputs['Normal'].links[0].from_node.inputs['Strength'].default_value = 0.6


def glow_and_paint(base):
    # Emission from the bright amber paint; muddy brown spill on dark undersides pulled back to gunmetal.
    size = base.size[0]
    rgba = np.empty((size, size, 4), dtype=np.float32)
    base.pixels.foreach_get(rgba.ravel())
    rgb = rgba[:, :, :3]
    mx, mn = rgb.max(2), rgb.min(2)
    sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
    hue = np.degrees(np.arctan2(np.sqrt(3) * (rgb[:, :, 1] - rgb[:, :, 2]),
                                2 * rgb[:, :, 0] - rgb[:, :, 1] - rgb[:, :, 2])) % 360
    warm = (hue > 12) & (hue < 62)
    strength = warm * np.clip((mx - 0.5) / 0.35, 0, 1) ** 1.4 * np.clip((sat - 0.22) / 0.25, 0, 1)
    padded = np.pad(strength > 0.05, 1)
    neighbours = sum(padded[y:y + size, x:x + size].astype(np.uint8) for y in range(3) for x in range(3))
    strength *= neighbours >= 4
    emit = np.zeros_like(rgba)
    emit[:, :, :3] = (rgb * 0.5 + AMBER * 0.5 * mx[:, :, None]) * strength[:, :, None]
    emit[:, :, 3] = 1
    # Powered down for good: the light strips and palm lamp keep their emission map (the game scales it to 0)
    # but their paint becomes dark smoked-amber lenses, so they read as dead lights, not gold trim.
    lens = (mx * LENS_GAIN)[:, :, None] * LENS
    soft = np.clip(strength * 1.6, 0, 1)[:, :, None]
    rgb += (lens - rgb) * soft
    rust = (hue > 0) & (hue < 45) & (mx < 0.6) & (sat > 0.25) & (strength < 0.02)
    amount = (rust * np.clip((0.6 - mx) / 0.2, 0, 1) * 0.85)[:, :, None]
    steel = mx[:, :, None] * np.array([0.92, 0.95, 1.0], dtype=np.float32)
    rgb += (steel - rgb) * amount
    base.pixels.foreach_set(rgba.ravel())
    base.pack()
    image = bpy.data.images.new('sky-claw glow', size, size, alpha=False)
    image.pixels.foreach_set(emit.ravel())
    image.pack()
    return image, float((strength > 0).mean()), float(rust.mean())


def cut_stub(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    doomed = [f for f in bm.faces if f.calc_center_median().z > STUB_Z]
    stub = np.array([v.co[:] for f in doomed for v in f.verts])
    bmesh.ops.delete(bm, geom=doomed, context='FACES')
    loose = [v for v in bm.verts if not v.link_faces]
    bmesh.ops.delete(bm, geom=loose, context='VERTS')
    bm.to_mesh(obj.data)
    bm.free()
    axis = (stub.min(0) + stub.max(0)) / 2
    return len(doomed), Vector((axis[0], axis[1], 0))


def build_cable(axis):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=False, segments=CABLE_SIDES, radius1=CABLE_R, radius2=CABLE_R,
                          depth=CABLE_TOP - CABLE_FROM)
    bmesh.ops.translate(bm, verts=bm.verts, vec=Vector((axis.x, axis.y, (CABLE_TOP + CABLE_FROM) / 2)))
    mesh = bpy.data.meshes.new('Cable')
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = True
    obj = bpy.data.objects.new('Cable', mesh)
    bpy.context.collection.objects.link(obj)
    mat = bpy.data.materials.new('Cable')
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = (0.05, 0.055, 0.065, 1)
    bsdf.inputs['Metallic'].default_value = 0.6
    bsdf.inputs['Roughness'].default_value = 0.55
    mesh.materials.append(mat)
    return obj


def render_previews(folder, parts):
    sc = bpy.context.scene
    sc.render.engine = 'BLENDER_EEVEE'
    sc.render.resolution_x, sc.render.resolution_y = 900, 1200
    for transform in ('ACES 1.3', 'ACES 2.0', 'Filmic', 'AgX'):
        try:
            sc.view_settings.view_transform = transform
            break
        except TypeError:
            pass
    world = bpy.data.worlds.new('w')
    sc.world = world
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.03, 0.02, 0.06, 1)
    for name, rot, energy in (('key', (0.9, 0.2, 0.6), 3.0), ('rim', (-0.7, 0.0, 2.6), 4.0)):
        light = bpy.data.objects.new(name, bpy.data.lights.new(name, 'SUN'))
        light.data.energy = energy
        light.data.color = (0.75, 0.82, 1.0) if name == 'rim' else (1, 1, 1)
        light.rotation_euler = rot
        sc.collection.objects.link(light)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    sc.collection.objects.link(cam)
    sc.camera = cam
    cam.data.lens = 50
    cam.data.clip_end = 200
    shots = {'front': ((0, -1, 0.1), 1.6, (0, 0, 0)), 'side': ((1, -0.4, 0.25), 1.6, (0, 0, 0)),
             'below': ((0.3, -1, -0.9), 1.5, (0, 0, 0)), 'sky': ((0.2, -1, -0.35), 9, (0, 0, 3))}
    for key, (d, dist, aim) in shots.items():
        cam.location = Vector(aim) + Vector(d).normalized() * dist
        cam.rotation_euler = (Vector(aim) - cam.location).to_track_quat('-Z', 'Y').to_euler()
        sc.render.filepath = os.path.join(folder, f'claw-{key}.png')
        bpy.ops.render.render(write_still=True)


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=SRC)
    obj = next(o for o in bpy.context.scene.objects if o.type == 'MESH')
    obj.data.transform(obj.matrix_world)  # Tripo's align_image yaw
    obj.matrix_world = Matrix.Identity(4)
    obj.parent = None
    obj.name = obj.data.name = 'SkyClaw'
    mat = obj.data.materials[0]
    mat.name = 'SkyClaw'
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    base = bsdf.inputs['Base Color'].links[0].from_node.image
    for node in nt.nodes:
        if node.type == 'TEX_IMAGE':
            node.image.scale(TEX, TEX)
            node.image.pack()
    matte_finish(bsdf)
    glow, glow_share, rust_share = glow_and_paint(base)
    node = nt.nodes.new('ShaderNodeTexImage')
    node.image = glow
    nt.links.new(node.outputs['Color'], bsdf.inputs['Emission Color'])
    bsdf.inputs['Emission Strength'].default_value = 2.0
    removed, axis = cut_stub(obj)
    cable = build_cable(axis)

    co = np.array([v.co[:] for v in obj.data.vertices])
    center = Vector(((co.min(0) + co.max(0)) / 2))
    center = Vector((axis.x, axis.y, center.z))
    for o in (obj, cable):
        o.data.transform(Matrix.Translation(-center))
        o.data.update()
    for o in bpy.context.scene.objects:
        if o not in (obj, cable):
            bpy.data.objects.remove(o)

    bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_yup=True, export_materials='EXPORT',
                              export_image_format='JPEG', export_image_quality=90, export_cameras=False,
                              export_lights=False)
    co = np.array([v.co[:] for v in obj.data.vertices])
    tris = sum(len(p.vertices) - 2 for o in (obj, cable) for p in o.data.polygons)
    print(f'CLAW tris {tris} (stub faces removed {removed}), glow texels {glow_share * 100:.1f}%, '
          f'rust toned {rust_share * 100:.1f}%, claw min {co.min(0).round(3)} max {co.max(0).round(3)} (Blender xyz), '
          f'cable to z {CABLE_TOP - center.z:.2f}, {os.path.getsize(OUT)} bytes')
    if os.environ.get('PREVIEW'):
        render_previews(os.environ['PREVIEW'], (obj, cable))


main()
