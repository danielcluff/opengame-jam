# Export the giant Disintegrator emplacement (concept C) to art/weapons/disintegrator-platform-game.glb.
# Run: Blender -b --factory-startup --python art/weapons/export-disintegrator-platform.py
#      PREVIEW=<dir> also renders Eevee previews of the energy core and glow there.
# Source: art/weapons/generated/disintegrator-platform-tripo.glb, Tripo H3.5 (via fal) from a clean three-quarter view
# (generated/disintegrator-platform-ref-front34.png) of concept sheet generated/disintegrator-platform-concept-c.png.
# Tripo fills the barrel with a solid painted rod (the faces facing away from the axis inside the shroud's inner
# metal strips). In the barrel it becomes the `Containment` sleeve: its raised stepped frames keep the shell
# material, the recessed band between them is `ContainmentGlass` (same texture, 30% opaque); in the mid-section
# it is cut out. A thin smooth `EnergyCore` mesh (own material, UV u = around, v = 0 muzzle .. 1 rear), sized like
# the concept's thin mid-chamber core, runs from the muzzle to the rear chamber, inside the sleeve, for an animated
# energy shader in the game. Amber texels of the painted accents become an emission map.
# Output frame: barrel along -X, up +Z (glTF +Y), origin at the bounds center, 1 m long (scale it in the zone).
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, 'generated', 'disintegrator-platform-tripo.glb')
OUT = os.path.join(HERE, 'disintegrator-platform-game.glb')
TEX = 2048
AMBER = np.array([255, 170, 50], dtype=np.float32) / 255

# Source frame (Tripo import): barrel axis is the Y axis through x = z = 0, muzzle at -Y.
MUZZLE_Y, CHAMBER_Y = -0.478, 0.17
SLEEVE_END_Y = 0.03  # the barrel rod, through the barrel/body joint, up to the thin mid rod
GLASS_R = 0.031  # sleeve faces inside this are the recessed band (glass); outside, the stepped metal frames
CORE_R = 0.014  # the thin core seen between the barrel and the rear chamber


def core_radius(y):
    # Largest radius of the painted rod's faces per section: barrel, barrel/body joint, thin rod into the chamber.
    if y < -0.08:
        return 0.038
    if y < 0.03:
        return 0.026
    return 0.022


def split_rod(obj):
    # Only the rod itself: the stepped metal strips between it and the outer shroud stay in the shell, whole.
    mesh = obj.data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    doomed = []
    for f in bm.faces:
        c = f.calc_center_median()
        radius = math.hypot(c.x, c.z)
        if not (MUZZLE_Y - 0.02 < c.y < CHAMBER_Y):
            continue
        if radius < 1e-4:
            doomed.append(f)
            continue
        # The rod's surface faces away from the axis; the shell's inner walls face it.
        outward = f.normal.dot(Vector((c.x / radius, 0, c.z / radius)))
        if c.y < MUZZLE_Y + 0.05:
            rod = radius < 0.04  # the rod's sculpted end cap, recessed in the muzzle: take all of it
        elif abs(f.normal.y) > 0.9:
            rod = radius < core_radius(c.y) and radius < 0.02
        else:
            rod = radius < core_radius(c.y) and outward > 0.3
        if rod:
            doomed.append(f)
    # Barrel part -> the containment sleeve; joint and mid-section -> removed (the energy core replaces them).
    sleeve_faces = {f for f in doomed if f.calc_center_median().y < SLEEVE_END_Y}
    sleeve = bpy.data.objects.new('Containment', bpy.data.meshes.new('Containment'))
    bpy.context.collection.objects.link(sleeve)
    copy = bm.copy()
    keep = [i for i, f in enumerate(bm.faces) if f in sleeve_faces]
    keep_set = set(keep)
    copy.faces.ensure_lookup_table()
    bmesh.ops.delete(copy, geom=[f for i, f in enumerate(copy.faces) if i not in keep_set], context='FACES')
    bmesh.ops.delete(copy, geom=[v for v in copy.verts if not v.link_faces], context='VERTS')
    copy.to_mesh(sleeve.data)
    copy.free()
    bmesh.ops.delete(bm, geom=doomed, context='FACES')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    bm.to_mesh(mesh)
    bm.free()
    for p in sleeve.data.polygons:
        p.use_smooth = True
    return sleeve, len(sleeve_faces), len(doomed) - len(sleeve_faces)


def beam_radius(y):
    # Thin through the sleeve and the joint, widening into the rear chamber.
    t = min(1, max(0, (y - 0.13) / (CHAMBER_Y - 0.13)))
    return CORE_R + (0.026 - CORE_R) * t * t * (3 - 2 * t)


def build_beam():
    segments, rings = 32, 96
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new('UVMap')
    grid = []
    for j in range(rings + 1):
        t = j / rings
        y = MUZZLE_Y + 0.012 + (CHAMBER_Y - MUZZLE_Y - 0.012) * t
        r = beam_radius(y)
        # Round the muzzle end so it reads as a contained charge, not a cut pipe.
        if t < 0.03:
            r *= math.sqrt(max(0.0, 1 - ((0.03 - t) / 0.03) ** 2)) * 0.85 + 0.15
        grid.append([bm.verts.new((r * math.cos(2 * math.pi * k / segments), y, r * math.sin(2 * math.pi * k / segments)))
                     for k in range(segments)])
    for j in range(rings):
        for k in range(segments):
            k1 = (k + 1) % segments
            face = bm.faces.new((grid[j][k], grid[j][k1], grid[j + 1][k1], grid[j + 1][k]))
            for loop, (a, b) in zip(face.loops, ((k, j), (k + 1, j), (k + 1, j + 1), (k, j + 1))):
                loop[uv].uv = (a / segments, b / rings)
    for ring, v in ((grid[0], 0.0), (grid[-1], 1.0)):
        center = bm.verts.new(Vector((0, ring[0].co.y, 0)))
        for k in range(segments):
            face = bm.faces.new((center, ring[(k + 1) % segments], ring[k]) if v == 0 else (center, ring[k], ring[(k + 1) % segments]))
            for loop in face.loops:
                loop[uv].uv = (0.5, v)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new('EnergyCore')
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = True
    obj = bpy.data.objects.new('EnergyCore', mesh)
    bpy.context.collection.objects.link(obj)
    # Export material: the game swaps in its animated shader by this name. Amber, emissive, see-through.
    mat = bpy.data.materials.new('EnergyCore')
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = (*AMBER, 1)
    bsdf.inputs['Emission Color'].default_value = (*AMBER, 1)
    bsdf.inputs['Emission Strength'].default_value = 3.0
    bsdf.inputs['Alpha'].default_value = 0.55
    mat.surface_render_method = 'BLENDED'
    mesh.materials.append(mat)
    return obj


def matte_finish(bsdf):
    # Tripo packs occlusion, roughness and metalness into RGB and leaves the shell mirror-glossy with blotchy
    # roughness. Keep panel variation but out of the mirror range; soften the normal map's noise.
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
    # Emission from the bright amber paint, and the muddy brown spill on dark undersides pulled back to gunmetal.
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
    # Drop isolated specks so the glow doesn't sparkle.
    padded = np.pad(strength > 0.05, 1)
    neighbours = sum(padded[y:y + size, x:x + size].astype(np.uint8) for y in range(3) for x in range(3))
    strength *= neighbours >= 4
    emit = np.zeros_like(rgba)
    emit[:, :, :3] = (rgb * 0.5 + AMBER * 0.5 * mx[:, :, None]) * strength[:, :, None]
    emit[:, :, 3] = 1
    rust = (hue > 0) & (hue < 45) & (mx < 0.5) & (sat > 0.3) & (strength < 0.02)
    amount = (rust * np.clip((0.5 - mx) / 0.2, 0, 1) * 0.8)[:, :, None]
    steel = mx[:, :, None] * np.array([0.92, 0.95, 1.0], dtype=np.float32)
    rgb += (steel - rgb) * amount
    base.pixels.foreach_set(rgba.ravel())
    base.pack()
    image = bpy.data.images.new('disintegrator-platform glow', size, size, alpha=False)
    image.pixels.foreach_set(emit.ravel())
    image.pack()
    return image, float((strength > 0).mean()), float(rust.mean())


def sleeve_material(sleeve, mat):
    # Split by shape, not paint: the raised stepped frames keep the opaque shell material; the recessed band
    # between them (radius < GLASS_R) is the same texture as tinted glass, so the core shows through it.
    glass = mat.copy()
    glass.name = 'ContainmentGlass'
    bsdf = next(n for n in glass.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Alpha'].default_value = 0.3
    bsdf.inputs['Emission Strength'].default_value = 0.5
    glass.surface_render_method = 'BLENDED'
    glass.use_backface_culling = False
    sleeve.data.materials.clear()
    sleeve.data.materials.append(mat)
    sleeve.data.materials.append(glass)
    for p in sleeve.data.polygons:
        p.material_index = int(math.hypot(p.center.x, p.center.z) < GLASS_R)
    return sum(p.material_index for p in sleeve.data.polygons)


def preview_energy_material(mat):
    # Eevee stand-in for the game's shader: inverse-fresnel glow plus ridged-noise lightning, driven by node 'time'.
    nt = mat.node_tree
    nt.nodes.clear()
    n = nt.nodes.new
    out = n('ShaderNodeOutputMaterial')
    coord = n('ShaderNodeTexCoord')
    time = n('ShaderNodeValue')
    time.name = 'time'

    def ridge(scale, width, seed):
        noise = n('ShaderNodeTexNoise')
        noise.noise_dimensions = '4D'
        noise.inputs['Scale'].default_value = scale
        noise.inputs['Detail'].default_value = 3
        noise.inputs['Roughness'].default_value = 0.55
        add = n('ShaderNodeMath')
        add.operation = 'ADD'
        add.inputs[1].default_value = seed
        nt.links.new(time.outputs[0], add.inputs[0])
        nt.links.new(add.outputs[0], noise.inputs['W'])
        stretch = n('ShaderNodeMapping')
        stretch.inputs['Scale'].default_value = (0.22, 1, 1)  # arcs run along the beam (output X)
        nt.links.new(coord.outputs['Object'], stretch.inputs['Vector'])
        nt.links.new(stretch.outputs['Vector'], noise.inputs['Vector'])
        dist = n('ShaderNodeMath')
        dist.operation = 'SUBTRACT'
        dist.inputs[1].default_value = 0.5
        nt.links.new(noise.outputs['Fac'], dist.inputs[0])
        absn = n('ShaderNodeMath')
        absn.operation = 'ABSOLUTE'
        nt.links.new(dist.outputs[0], absn.inputs[0])
        line = n('ShaderNodeMapRange')
        line.inputs['From Min'].default_value = 0
        line.inputs['From Max'].default_value = width
        line.inputs['To Min'].default_value = 1
        line.inputs['To Max'].default_value = 0
        nt.links.new(absn.outputs[0], line.inputs['Value'])
        return line.outputs['Result']

    bolts = n('ShaderNodeMath')
    bolts.operation = 'MAXIMUM'
    nt.links.new(ridge(34, 0.018, 0), bolts.inputs[0])
    faint = n('ShaderNodeMath')
    faint.operation = 'MULTIPLY'
    faint.inputs[1].default_value = 0.45
    nt.links.new(ridge(70, 0.012, 7.3), faint.inputs[0])
    nt.links.new(faint.outputs[0], bolts.inputs[1])
    facing = n('ShaderNodeLayerWeight')
    facing.inputs['Blend'].default_value = 0.35
    center = n('ShaderNodeMath')
    center.operation = 'SUBTRACT'
    center.inputs[0].default_value = 1
    nt.links.new(facing.outputs['Facing'], center.inputs[1])
    glow = n('ShaderNodeMath')
    glow.operation = 'POWER'
    glow.inputs[1].default_value = 2.5
    nt.links.new(center.outputs[0], glow.inputs[0])
    # Color: amber body, white-hot bolts.
    body = n('ShaderNodeMix')
    body.data_type = 'RGBA'
    body.inputs['A'].default_value = (0.9, 0.3, 0.03, 1)
    body.inputs['B'].default_value = (1.0, 0.55, 0.12, 1)
    nt.links.new(glow.outputs[0], body.inputs['Factor'])
    hot = n('ShaderNodeMix')
    hot.data_type = 'RGBA'
    hot.inputs['B'].default_value = (1.0, 0.82, 0.5, 1)
    nt.links.new(body.outputs['Result'], hot.inputs['A'])
    nt.links.new(bolts.outputs[0], hot.inputs['Factor'])
    strength = n('ShaderNodeMath')
    strength.operation = 'MULTIPLY_ADD'
    strength.inputs[1].default_value = 7
    strength.inputs[2].default_value = 0.9
    nt.links.new(bolts.outputs[0], strength.inputs[0])
    emission = n('ShaderNodeEmission')
    nt.links.new(hot.outputs['Result'], emission.inputs['Color'])
    nt.links.new(strength.outputs[0], emission.inputs['Strength'])
    alpha = n('ShaderNodeMath')
    alpha.operation = 'MULTIPLY_ADD'
    alpha.use_clamp = True
    alpha.inputs[1].default_value = 0.45
    alpha.inputs[2].default_value = 0.1
    nt.links.new(glow.outputs[0], alpha.inputs[0])
    alpha2 = n('ShaderNodeMath')
    alpha2.operation = 'ADD'
    alpha2.use_clamp = True
    nt.links.new(alpha.outputs[0], alpha2.inputs[0])
    nt.links.new(bolts.outputs[0], alpha2.inputs[1])
    mix = n('ShaderNodeMixShader')
    nt.links.new(alpha2.outputs[0], mix.inputs['Fac'])
    nt.links.new(n('ShaderNodeBsdfTransparent').outputs[0], mix.inputs[1])
    nt.links.new(emission.outputs[0], mix.inputs[2])
    nt.links.new(mix.outputs[0], out.inputs['Surface'])
    mat.surface_render_method = 'BLENDED'
    mat.use_backface_culling = False
    return time


def render_previews(folder, energy_mat, glow_strength):
    sc = bpy.context.scene
    sc.render.engine = 'BLENDER_EEVEE'
    sc.render.resolution_x, sc.render.resolution_y = 1600, 900
    for transform in ('ACES 1.3', 'ACES 2.0', 'Filmic', 'AgX'):  # the game tone-maps with ACES
        try:
            sc.view_settings.view_transform = transform
            break
        except TypeError:
            pass
    world = bpy.data.worlds.new('w')
    sc.world = world
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.012, 0.014, 0.03, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 1
    for name, rot, energy in (('key', (0.9, 0.2, 0.6), 3.0), ('rim', (-0.7, 0.0, 2.6), 4.0)):
        light = bpy.data.objects.new(name, bpy.data.lights.new(name, 'SUN'))
        light.data.energy = energy
        light.data.color = (0.75, 0.82, 1.0) if name == 'rim' else (1, 1, 1)
        light.rotation_euler = rot
        sc.collection.objects.link(light)
    time = preview_energy_material(energy_mat)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    sc.collection.objects.link(cam)
    sc.camera = cam
    cam.data.lens = 50
    # Output frame: muzzle -X, up +Z.
    shots = {'34': ((-0.85, -1.0, 0.45), 1.35, (0.0, 0, 0)), 'side': ((0, -1, 0.08), 1.2, (0, 0, 0)),
             'muzzle': ((-1, -0.55, 0.25), 0.75, (-0.3, 0, 0)), 'barrel': ((-0.2, -1, 0.3), 0.55, (-0.2, 0, 0))}
    for key, (d, dist, aim) in shots.items():
        cam.location = Vector(aim) + Vector(d).normalized() * dist
        cam.rotation_euler = (Vector(aim) - cam.location).to_track_quat('-Z', 'Y').to_euler()
        frames = range(4) if key == '34' else range(1)
        for f in frames:
            time.outputs[0].default_value = f * 0.37
            sc.render.filepath = os.path.join(folder, f'platform-{key}-{f}.png')
            bpy.ops.render.render(write_still=True)


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=SRC)
    obj = next(o for o in bpy.context.scene.objects if o.type == 'MESH')
    obj.name = obj.data.name = 'DisintegratorPlatform'
    mat = obj.data.materials[0]
    mat.name = 'DisintegratorPlatform'
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    base = bsdf.inputs['Base Color'].links[0].from_node.image
    sleeve, sleeve_faces, removed = split_rod(obj)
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
    glass_faces = sleeve_material(sleeve, mat)
    beam = build_beam()
    parts = (obj, sleeve, beam)

    # Source frame -> output frame: muzzle (-Y) to -X, centered.
    turn = Matrix.Rotation(-math.pi / 2, 4, 'Z')
    for o in parts:
        o.data.transform(turn)
    co = np.array([v.co[:] for v in obj.data.vertices])
    center = Vector((co.min(0) + co.max(0)) / 2)
    for o in parts:
        o.data.transform(Matrix.Translation(-center))
        o.data.update()

    bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_yup=True, export_materials='EXPORT',
                              export_image_format='JPEG', export_image_quality=90, export_cameras=False,
                              export_lights=False)
    tris = sum(len(p.vertices) - 2 for o in parts for p in o.data.polygons)
    size = co.max(0) - co.min(0)
    muzzle = Vector((0, MUZZLE_Y, 0))
    muzzle = turn @ muzzle - center
    print(f'PLATFORM tris {tris} (sleeve faces {sleeve_faces}, glass {glass_faces}, rod faces removed {removed}), glow texels {glow_share * 100:.1f}%, '
          f'rust texels toned {rust_share * 100:.1f}%, size {[round(float(s), 3) for s in size]}, '
          f'muzzle (glTF) {round(muzzle.x, 4)}, {round(muzzle.z, 4)}, {round(-muzzle.y, 4)}, {os.path.getsize(OUT)} bytes')
    if os.environ.get('PREVIEW'):
        render_previews(os.environ['PREVIEW'], beam.data.materials[0], 2.0)


main()
