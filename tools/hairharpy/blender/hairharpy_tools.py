"""HairHarpy Tools — Blender add-on (3D View › Sidebar › HairHarpy).

Works with HairHarpy 2.x (https://github.com/Rackta/HairHarpy) built by tools/hairharpy/setup.sh:
  hhcli      headless core (crown, locks, Convert to geometry, export, .hairmesh projects)
  HairHarpy  the program itself (macOS build of the same source)

Round trip:
  1. Start project   → the head (and optional collision objects) exported in HairHarpy units (cm, Y up), a .hairmesh with
                       the head in Head Collision and a crown fitted on it; opens it in HairHarpy.
  2. Edit in HairHarpy (curves, walls, cocoons…), save (Ctrl+S).
  3. Convert & import → hhcli converts every cocoon and crown of the saved project and the hair comes into the
                       "HairHarpy" collection (objects of the same name are updated in place, materials kept).
     Live: re-imports every time the project is saved.
  Style scripts (art/characters/hair/*.py) build locks from guide points with hh_grow; Run style script runs one here.

Install: Edit › Preferences › Add-ons › Install from Disk… › this file (keep hh_grow.py next to it), tick it, and set
the paths to hhcli / HairHarpy in its preferences if they aren't found next to it.
"""
bl_info = {
    "name": "HairHarpy Tools",
    "author": "opengame-jam",
    "version": (1, 0, 0),
    "blender": (4, 0, 0),
    "location": "3D View › Sidebar › HairHarpy",
    "description": "Round trip with HairHarpy 2: start a project from a head, convert, import, live reload",
    "category": "Import-Export",
}

import os
import subprocess
import sys

import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)


def _grow():
    import importlib
    import hh_grow
    return importlib.reload(hh_grow) if "hh_grow" in sys.modules else hh_grow


def _prefs():
    return bpy.context.preferences.addons[__name__].preferences


def _default_build(name):
    return os.path.normpath(os.path.join(HERE, "..", name))


def _hhcli():
    p = _prefs().hhcli or _default_build(os.path.join("build", "hhcli"))
    os.environ["HHCLI"] = p
    return p


def _app():
    return _prefs().app or _default_build("hairharpy")


class HHPrefs(bpy.types.AddonPreferences):
    bl_idname = __name__
    hhcli: bpy.props.StringProperty(name="hhcli", subtype="FILE_PATH", description="The hhcli executable (empty: tools/hairharpy/build/hhcli)")
    app: bpy.props.StringProperty(name="HairHarpy", subtype="FILE_PATH", description="HairHarpy.app or its executable (empty: tools/hairharpy/build-gui)")

    def draw(self, context):
        self.layout.prop(self, "hhcli")
        self.layout.prop(self, "app")


class HHSettings(bpy.types.PropertyGroup):
    head: bpy.props.PointerProperty(name="Head", type=bpy.types.Object, poll=lambda s, o: o.type == "MESH")
    project: bpy.props.StringProperty(name="Project", subtype="FILE_PATH", description="The .hairmesh project")
    crown: bpy.props.BoolProperty(name="Fit a crown", default=True, description="Start with HairHarpy's crown fitted on the head")
    material: bpy.props.PointerProperty(name="Material", type=bpy.types.Material)
    live: bpy.props.BoolProperty(name="Live", default=False, description="Convert and import every time the project is saved",
                                 update=lambda s, c: _live_toggle(s.live))
    script: bpy.props.StringProperty(name="Style script", subtype="FILE_PATH")
    status: bpy.props.StringProperty()


def _project_paths(st):
    proj = bpy.path.abspath(st.project)
    base = os.path.splitext(proj)[0]
    return proj, base


def _open_app(path):
    app = _app()
    if app.endswith(".app"):
        subprocess.Popen(["open", "-a", app, path])
    else:
        subprocess.Popen([app, path])


class HH_OT_start(bpy.types.Operator):
    """Export the head, make a HairHarpy project with it (and a crown) and open it in HairHarpy"""
    bl_idname = "hairharpy.start"
    bl_label = "Start project"

    def execute(self, context):
        st = context.scene.hairharpy
        if not st.head or not st.project:
            self.report({"ERROR"}, "Pick the head and a project path")
            return {"CANCELLED"}
        G = _grow()
        _hhcli()
        proj, base = _project_paths(st)
        os.makedirs(os.path.dirname(proj), exist_ok=True)
        G.export_obj([st.head], base + "-head.obj")
        ops = [{"op": "head", "path": base + "-head.obj"}]
        if st.crown:
            ops.append({"op": "crown", "sym": True})
        ops.append({"op": "save", "path": proj})
        try:
            G.run_hhcli(ops, base + "-start.json")
        except RuntimeError as e:
            self.report({"ERROR"}, str(e))
            return {"CANCELLED"}
        _open_app(proj)
        st.status = "Project made: edit it in HairHarpy, save, then Convert & import"
        return {"FINISHED"}


def _convert_import(st):
    G = _grow()
    _hhcli()
    proj, base = _project_paths(st)
    rep = G.run_hhcli([{"op": "open", "path": proj}, {"op": "clearMeshes"}, {"op": "convert"},
                       {"op": "export", "path": base + ".obj"}], base + "-convert.json")
    conv = next(s for s in rep["steps"] if s["op"] == "convert")
    mat = st.material
    if mat is None:
        mat = bpy.data.materials.get("Hair") or bpy.data.materials.new("Hair")
        mat.diffuse_color = (0.6, 0.18, 0.05, 1)
        st.material = mat
    objs = G.import_obj(base + ".obj", name=os.path.basename(base), material=mat)
    st.status = "%s · %d faces" % (conv["message"], conv["faces"])
    return objs


class HH_OT_convert(bpy.types.Operator):
    """Convert every cocoon and crown of the saved project and import the hair"""
    bl_idname = "hairharpy.convert"
    bl_label = "Convert & import"

    def execute(self, context):
        st = context.scene.hairharpy
        try:
            _convert_import(st)
        except (RuntimeError, OSError, StopIteration) as e:
            self.report({"ERROR"}, str(e))
            return {"CANCELLED"}
        self.report({"INFO"}, st.status)
        return {"FINISHED"}


class HH_OT_open(bpy.types.Operator):
    """Open the project in HairHarpy"""
    bl_idname = "hairharpy.open"
    bl_label = "Open in HairHarpy"

    def execute(self, context):
        _open_app(bpy.path.abspath(context.scene.hairharpy.project))
        return {"FINISHED"}


class HH_OT_run_script(bpy.types.Operator):
    """Run a style script (guide points → locks → hhcli) in this Blender"""
    bl_idname = "hairharpy.run_script"
    bl_label = "Run style script"

    def execute(self, context):
        path = bpy.path.abspath(context.scene.hairharpy.script)
        _hhcli()
        old = sys.argv
        sys.argv = [old[0], "--"]
        try:
            exec(compile(open(path).read(), path, "exec"), {"__name__": "__main__", "__file__": path})
        except Exception as e:  # noqa: BLE001 (shown to the user)
            self.report({"ERROR"}, "%s: %s" % (type(e).__name__, e))
            return {"CANCELLED"}
        finally:
            sys.argv = old
        return {"FINISHED"}


class HH_OT_bridge_scale(bpy.types.Operator):
    """Objects sent by HairHarpy's own Blender bridge (collection HairMesh) come in centimeters: scale them to meters"""
    bl_idname = "hairharpy.bridge_scale"
    bl_label = "Bridge meshes to meters"

    def execute(self, context):
        c = bpy.data.collections.get("HairMesh")
        n = 0
        for o in (c.objects if c else []):
            o.scale = (0.01, 0.01, 0.01)
            n += 1
        self.report({"INFO"}, "%d objects scaled" % n)
        return {"FINISHED"}


_mtime = {"t": None}


def _live_tick():
    sc = bpy.context.scene
    st = getattr(sc, "hairharpy", None)
    if not st or not st.live:
        return None
    proj = bpy.path.abspath(st.project)
    try:
        t = os.path.getmtime(proj)
    except OSError:
        return 1.0
    if _mtime["t"] is None:
        _mtime["t"] = t
    elif t != _mtime["t"]:
        _mtime["t"] = t
        try:
            _convert_import(st)
        except Exception as e:  # noqa: BLE001
            st.status = "Live: %s" % e
    return 1.0


def _live_toggle(on):
    _mtime["t"] = None
    if on and not bpy.app.timers.is_registered(_live_tick):
        bpy.app.timers.register(_live_tick, first_interval=1.0)


class HH_PT_panel(bpy.types.Panel):
    bl_label = "HairHarpy"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "HairHarpy"

    def draw(self, context):
        st = context.scene.hairharpy
        L = self.layout
        col = L.column(align=True)
        col.prop(st, "head")
        col.prop(st, "project")
        col.prop(st, "crown")
        col.operator("hairharpy.start", icon="ADD")
        col.operator("hairharpy.open", icon="WINDOW")
        L.separator()
        col = L.column(align=True)
        col.prop(st, "material")
        row = col.row(align=True)
        row.operator("hairharpy.convert", icon="IMPORT")
        row.prop(st, "live", toggle=True, icon="FILE_REFRESH")
        L.separator()
        col = L.column(align=True)
        col.prop(st, "script")
        col.operator("hairharpy.run_script", icon="SCRIPT")
        col.operator("hairharpy.bridge_scale", icon="EMPTY_ARROWS")
        if st.status:
            L.label(text=st.status[:80])


CLASSES = (HHPrefs, HHSettings, HH_OT_start, HH_OT_convert, HH_OT_open, HH_OT_run_script, HH_OT_bridge_scale, HH_PT_panel)


def register():
    for c in CLASSES:
        bpy.utils.register_class(c)
    bpy.types.Scene.hairharpy = bpy.props.PointerProperty(type=HHSettings)


def unregister():
    if bpy.app.timers.is_registered(_live_tick):
        bpy.app.timers.unregister(_live_tick)
    del bpy.types.Scene.hairharpy
    for c in reversed(CLASSES):
        bpy.utils.unregister_class(c)
