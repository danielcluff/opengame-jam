# Export the Amber Prism (Disintegrator) model to art/weapons/amber-prism-game.glb.
# Run: Blender -b "Amber Prism/Amber Prism - Faceted.blend" --python art/weapons/export-amber-prism.py
# Keeps the gun meshes (not the studio lights/cameras or the hidden Meshy original) and swaps the procedural
# node materials for plain Principled ones glTF can carry: porcelain/carbon stay lit, Light/Prism glow (emissive).
import bpy, os

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'amber-prism-game.glb')
keep = {'01   Shell and prism', '02   Obsidian wrap', '03   Lower ribbon', '04   Crescent'}
for o in list(bpy.data.objects):
    if o.name not in keep:
        bpy.data.objects.remove(o, do_unlink=True)

# Glow colors (linear) and strengths for the emissive groups; the game's bloom picks them up.
GLOW = {
    'Light  /  Amber channel': ((1.0, 0.42, 0.02), 6.0),
    'Light  /  Solar': ((1.0, 0.50, 0.03), 5.0),
    'Light  /  Tangerine': ((1.0, 0.20, 0.0), 4.0),
    'Prism  /  Amber crystal': ((1.0, 0.32, 0.01), 3.0),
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
    if m.name in GLOW:
        col, strength = GLOW[m.name]
        b.inputs['Base Color'].default_value = (*col, 1)
        b.inputs['Emission Color'].default_value = (*col, 1)
        b.inputs['Emission Strength'].default_value = strength

xs = [(o.matrix_world @ v.co) for o in bpy.data.objects for v in o.data.vertices]
print('X range', min(p.x for p in xs), max(p.x for p in xs), 'Z range', min(p.z for p in xs), max(p.z for p in xs))
bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', use_selection=False, export_apply=True,
                          export_yup=True, export_materials='EXPORT', export_cameras=False, export_lights=False)
print('wrote', out, os.path.getsize(out))
