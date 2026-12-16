# Export the Amber Prism (Disintegrator) model to art/weapons/amber-prism-game.glb.
# Run: Blender -b "Amber Prism/Amber Prism - Compact.blend" --python art/weapons/export-amber-prism.py
# Compact keeps the editable threshold and peak intensity controls from Selective Glow.
# Preserve the crystal's bright ridges and shaded edges in two embedded maps.
# The other materials retain their original solid colors and emission strengths.
import os

import bmesh
import bpy
import numpy as np

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'amber-prism-game.glb')
keep = {'01   Shell and prism', '02   Obsidian wrap', '03   Lower ribbon', '04   Crescent'}
for o in list(bpy.data.objects):
    if o.name not in keep:
        bpy.data.objects.remove(o, do_unlink=True)


CRYSTAL = 'Prism  /  Amber crystal'
SIZE = (1024, 512)


def bake_crystal(shell, material):
    """Bake the procedural cut from the profile view. Both sides share the same three facets."""
    mesh = shell.data
    slot = mesh.materials.find(material.name)
    facets = [p for p in mesh.polygons if p.material_index == slot]
    if not facets or 'Facet weights' not in mesh.attributes:
        raise ValueError('Expected the faceted crystal with Facet weights')

    # Project only the crystal UVs, leaving a border for mipmaps. The source file is never saved.
    uv = mesh.uv_layers.active.data
    loops = [i for p in facets for i in p.loop_indices]
    coords = np.array([mesh.vertices[mesh.loops[i].vertex_index].co.xz for i in loops])
    for i, point in zip(loops, 0.04 + 0.92 * (coords - coords.min(0)) / np.ptp(coords, axis=0)):
        uv[i].uv = point

    # Isolate one side so neither the mirrored facets nor unrelated UV islands overlap in the bake.
    part_mesh = mesh.copy()
    part = bpy.data.objects.new('Crystal bake', part_mesh)
    bpy.context.collection.objects.link(part)
    bm = bmesh.new()
    bm.from_mesh(part.data)
    discard = [f for f in bm.faces if f.material_index != slot or f.normal.y <= 0]
    bmesh.ops.delete(bm, geom=discard, context='FACES')
    bm.to_mesh(part.data)
    bm.free()
    part.data.materials.clear()
    part.data.materials.append(material)
    bpy.ops.object.select_all(action='DESELECT')
    part.select_set(True)
    bpy.context.view_layer.objects.active = part

    # Capture the amber and ridge highlights before the old all-over emission multiplier.
    tree = material.node_tree
    view = next(n for n in tree.nodes if n.label == 'View')
    tree.links.remove(view.inputs[0].links[0])
    view.inputs[0].default_value = (0, 1, 0)
    bsdf = next(n for n in tree.nodes if n.type == 'BSDF_PRINCIPLED')
    output = next(n for n in tree.nodes if n.type == 'OUTPUT_MATERIAL')
    emit = tree.nodes.new('ShaderNodeEmission')
    tree.links.new(bsdf.inputs['Emission Color'].links[0].from_socket, emit.inputs['Color'])
    tree.links.new(emit.outputs[0], output.inputs['Surface'])
    color = bpy.data.images.new('Amber facets', *SIZE, alpha=False)
    target = tree.nodes.new('ShaderNodeTexImage')
    target.image = color
    tree.nodes.active = target
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 1
    scene.cycles.device = 'CPU'
    bpy.ops.object.bake(type='EMIT', margin=16, margin_type='EXTEND')
    bpy.data.objects.remove(part, do_unlink=True)
    bpy.data.meshes.remove(part_mesh)
    color.pack()
    return color


def emission_map(color, cutoff):
    # Threshold linear luminance from the same quantized sRGB albedo the game loads.
    if not 0 <= cutoff < 1:
        raise ValueError('Glow threshold must be in [0, 1)')
    rgba = np.empty((SIZE[1], SIZE[0], 4), dtype=np.float32)
    color.pixels.foreach_get(rgba.ravel())
    rgb = rgba[:, :, :3]
    linear = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    luminance = linear @ [0.2126, 0.7152, 0.0722]
    strength = np.clip((luminance - cutoff) / (1.0 - cutoff), 0, 1)
    if not np.any(luminance > 0) or np.ptp(luminance[luminance > 0]) < 0.01:
        raise ValueError('Expected varying amber tones in the crystal bake')
    # Even the faintest active texels must survive 8-bit PNG quantization.
    np.maximum(strength, 1 / 255, out=strength, where=strength > 0)
    glow = linear * strength[:, :, None]
    rgb[:] = np.where(glow <= 0.0031308, 12.92 * glow, 1.055 * glow ** (1 / 2.4) - 0.055)
    image = bpy.data.images.new('Amber highlights', *SIZE, alpha=False)
    image.pixels.foreach_set(rgba.ravel())
    image.pack()
    return image


crystal = bpy.data.materials[CRYSTAL]
controls = {n.label: n.outputs[0].default_value for n in crystal.node_tree.nodes if n.type == 'VALUE'}
# The earlier Faceted source only had a studio intensity. Keep its original game peak.
cutoff = controls.get('Glow threshold', 0.40)
peak = controls['Crystal intensity'] if 'Glow threshold' in controls else 3.0
albedo = bake_crystal(bpy.data.objects['01   Shell and prism'], crystal)
highlights = emission_map(albedo, cutoff)

# Glow colors (linear) and strengths for the emissive groups; the game's bloom picks them up.
GLOW = {
    'Light  /  Amber channel': ((1.0, 0.42, 0.02), 6.0),
    'Light  /  Solar': ((1.0, 0.50, 0.03), 5.0),
    'Light  /  Tangerine': ((1.0, 0.20, 0.0), 4.0),
    'Prism  /  Honey': ((1.0, 0.45, 0.05), 2.2),
    'Prism  /  Citrine': ((1.0, 0.60, 0.10), 2.6),
    'Prism  /  Burnt sienna': ((0.75, 0.16, 0.01), 1.4),
}
for m in bpy.data.materials:
    if not m.node_tree:
        continue
    src = next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    base = tuple(src.inputs['Base Color'].default_value) if src else (0.8, 0.8, 0.8, 1)
    metal = src.inputs['Metallic'].default_value if src else 0
    rough = src.inputs['Roughness'].default_value if src else 0.5
    nt = m.node_tree
    nt.nodes.clear()
    out_node = nt.nodes.new('ShaderNodeOutputMaterial')
    b = nt.nodes.new('ShaderNodeBsdfPrincipled')
    nt.links.new(b.outputs['BSDF'], out_node.inputs['Surface'])
    b.inputs['Base Color'].default_value = base
    b.inputs['Metallic'].default_value = metal
    b.inputs['Roughness'].default_value = rough
    if m == crystal:
        for socket, image in [('Base Color', albedo), ('Emission Color', highlights)]:
            texture = nt.nodes.new('ShaderNodeTexImage')
            texture.image = image
            nt.links.new(texture.outputs['Color'], b.inputs[socket])
        b.inputs['Emission Strength'].default_value = peak
    elif m.name in GLOW:
        col, strength = GLOW[m.name]
        b.inputs['Base Color'].default_value = (*col, 1)
        b.inputs['Emission Color'].default_value = (*col, 1)
        b.inputs['Emission Strength'].default_value = strength

xs = [(o.matrix_world @ v.co) for o in bpy.data.objects for v in o.data.vertices]
print('X range', min(p.x for p in xs), max(p.x for p in xs), 'Z range', min(p.z for p in xs), max(p.z for p in xs))
bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', use_selection=False, export_apply=True,
                          export_yup=True, export_materials='EXPORT', export_cameras=False, export_lights=False)
print('wrote', out, os.path.getsize(out))
