# HairHarpy on macOS: GUI, headless CLI, Blender round trip

[HairHarpy 2](https://github.com/Rackta/HairHarpy) (Windows/Linux, source-available) built for macOS, plus tools so
people and agents can make stylized anime hair with it. The HairHarpy source is cloned (pinned to 2.0.2) into
`.upstream/` and never committed: its license allows building and using it, not redistributing it. Meshes made with it are ours.

```bash
brew install qt molten-vk vulkan-headers vulkan-loader glslang cmake ninja
tools/hairharpy/setup.sh          # hhcli + the HairHarpy program (about 10 min the first time)
tools/hairharpy/hairharpy art/characters/hair/character-20-hair.hairmesh
```

| Piece | What |
|---|---|
| `hairharpy` | starts the GUI (Vulkan through MoltenVK). Its `--shot` check mode stalls on macOS while the window is covered (Metal gives no frames to a hidden window); normal use is fine |
| `build/hhcli` (`hhcli.cpp`) | HairHarpy's own geometry core without a window: JSON ops in, JSON report out |
| `blender/hairharpy_tools.py` | Blender add-on (Sidebar › HairHarpy): Start project from a head, Open in HairHarpy, Convert & import, **Live** (reimport on every save), Run style script |
| `blender/hh_grow.py` | locks from a few guide points: path pushed out of head/body collision, 4 strands round it, one pointed tip → `lock` ops |
| `patches/macos.patch` | the one macOS fix to upstream (`std::from_chars` for double) |

## Units
HairHarpy: centimeters, Y up, face toward +Z. Blender: meters, Z up, face toward −Y. `hh_grow.to_hh` / `from_hh` convert
(`(x, y, z)` → `(100x, 100z, −100y)`). HairHarpy's own Blender bridge (Send) leaves centimeters: the add-on's "Bridge
meshes to meters" fixes those objects.

## hhcli
```bash
hhcli run script.json            # ops, in order; relative paths from the script's folder
hhcli info project.hairmesh      # items (ids, types, names, parents), the head's box, the loop step
hhcli convert project.hairmesh out.obj [--save project.hairmesh]   # convert every cocoon + crown, export
```
Ops (a JSON array):
- `{"op":"open","path"}`: open a project. `{"op":"save","path"}` saves one (opens in the GUI).
- `{"op":"head","path":"head.obj|fbx|glb"}`: a mesh into Head Collision (what crowns fit on and the scale goes by).
- `{"op":"settings", ...}`: project settings (`step` = loop spacing in cm; `weld`, `lockWeld`).
- `{"op":"crown","sym":true,"bangs":false,"target":[x,y,z]?,"cont":2.0?}`: HairHarpy's crown fitted on the head
  (parting line + lower connector + crown curves); `cont` adds its continuation skirt.
- `{"op":"lock","name","group"?,"strands":[[[x,y,z],…],…],"tip":[x,y,z]?,"closed":true,"bulge":0.15,"segs":1,"step"?,"round":0.6,"fair":0.5}`:
  strands root → tip side by side round the lock, walls between neighbours, a shared pointed tip, and a live cocoon.
  Fails (`strict`, default true) if HairHarpy can't make the cocoon.
- `{"op":"convert"}`: Convert to geometry (every cocoon and crown); the report lists meshes, faces, rings left out.
- `{"op":"clearMeshes"}`: remove converted meshes (before converting again).
- `{"op":"export","path":"hair.obj|fbx|gltf|ply"}`: the converted hair (quads in OBJ/PLY/FBX).
- `{"op":"info"}`.

The report's convert message is the check: `bad` locks (no mesh), "rings left out" (fewer is cleaner; locks cutting
through each other raise it: stagger neighbours' offsets).

## Workflows
- **Agent / script:** write a style script like `art/characters/hair/character-20-hair.py` (guide points per lock),
  run `blender -b <file.blend> --python <style.py> -- --render <dir>`, look at the renders, adjust, repeat.
- **Person:** in Blender pick the head → Start project → it opens in HairHarpy → edit curves/walls/cocoons → Ctrl+S;
  with **Live** on, Blender reimports the converted hair on every save. Or open a style script's `.hairmesh` and keep editing it.
