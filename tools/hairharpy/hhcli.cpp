// hhcli — HairHarpy without the window, for scripts and agents.
//
//   hhcli run <script.json>          run a list of operations (see README.md); prints a JSON report
//   hhcli info <project.hairmesh>    the project's items as JSON (ids, types, names, parents)
//   hhcli convert <project.hairmesh> <out.obj|.fbx|.gltf|.ply> [--save <project>]
//                                    Convert to geometry (every cocoon and crown), then export the meshes
//
// Units are HairHarpy's (Y up). The Blender add-on converts from Blender meters (Z up) to centimeters, Y up.
#include "io/Export.h"
#include "io/MeshImport.h"
#include "io/ProjectIO.h"
#include "scene/Collision.h"
#include "scene/Convert.h"
#include "scene/Crown.h"
#include "scene/Edit.h"
#include "scene/HairState.h"
#include "scene/Topo.h"
#include "scene/Walls.h"
#include <QCoreApplication>
#include <QFile>
#include <QDir>
#include <QFileInfo>
#include <QGuiApplication>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <cstdio>
#include <memory>

using namespace hm;

namespace {

QJsonArray report;
void note(const QString& op, const QJsonObject& extra) { QJsonObject o = extra; o.insert("op", op); report.append(o); }
[[noreturn]] void fail(const QString& msg) {
  QJsonObject o{{"ok", false}, {"error", msg}, {"steps", report}};
  std::printf("%s\n", QJsonDocument(o).toJson().constData());
  std::exit(1);
}
Vec3 v3(const QJsonValue& v) { QJsonArray a = v.toArray(); return {a.at(0).toDouble(), a.at(1).toDouble(), a.at(2).toDouble()}; }
QJsonArray js(const Vec3& p) { return {p.x, p.y, p.z}; }

QString resolve(const QString& base, const QString& p) { return QFileInfo(p).isAbsolute() ? p : QFileInfo(base).absoluteDir().filePath(p); }

// A head hit test over the Head Collision meshes (the GUI's Viewport::headHitFn without the viewport)
crown::HeadHit headHit(const Scene& sc) {
  auto bvhs = std::make_shared<std::vector<std::shared_ptr<topo::Bvh>>>();
  Box3 all;
  for (auto& [id, it] : sc.items) if (it.headTag && it.poly) {
    auto b = std::make_shared<topo::Bvh>(); std::vector<uint32_t> tris; const PolyMesh& m = *it.poly;
    for (int f = 0; f < m.faceCount(); f++) { int s = m.faceStart[f], e = m.faceStart[f + 1]; for (int q = s + 1; q < e - 1; q++) { tris.push_back(m.faceVerts[s]); tris.push_back(m.faceVerts[q]); tris.push_back(m.faceVerts[q + 1]); } }
    b->build(m.pos, tris); bvhs->push_back(b); all.unite(m.bounds());
  }
  const double far = std::max(all.size().length(), 1.0) * 20;
  auto cast = [bvhs](const Vec3& o, const Vec3& n) -> std::optional<Vec3> {
    double bt = 1e300; for (const auto& b : *bvhs) if (auto h = b->ray(o, n, bt)) bt = h->first;
    if (bt >= 1e300) return std::nullopt; return o + n * bt;
  };
  return [bvhs, far, cast](const Vec3& o, const Vec3& d, bool outermost) -> std::optional<Vec3> {
    if (bvhs->empty()) return std::nullopt;
    Vec3 n = d.normalized();
    if (outermost) return cast(o + n * far, -n);
    return cast(o, n);
  };
}

Box3 headBox(const Scene& sc) { Box3 b; for (auto& [id, it] : sc.items) if (it.headTag && it.poly) b.unite(it.poly->bounds()); return b; }

QJsonObject groupRaw(const Scene& sc) {
  QJsonObject cv{{"step", projectStep(sc)}};
  return QJsonObject{{"sym", QJsonValue()}, {"guides", "auto"}, {"conv", cv}, {"guidesGroup", false}, {"meshesGroup", false}, {"importGroup", false},
                     {"labels", QJsonValue()}, {"guidesOff", false}, {"logic", 2}, {"view", QJsonValue()}, {"side", QJsonValue()}, {"spos", QJsonValue()}};
}

int findGroup(Scene& sc, const QString& name, int parent) {
  for (auto& [id, it] : sc.items) if (it.type == ItemType::Group && it.name == name && it.parent == parent) return id;
  Item& g = sc.addItem(ItemType::Group, parent, name); g.expanded = true; g.raw = groupRaw(sc);
  return g.id;
}

struct Ctx {
  // (a new project as the program's ＋ New makes it: its header, then the Meshes group)
  Ctx() { sc.fileRaw = QJsonObject{{"app", "anime-hair-modeler"}, {"settings", QJsonObject{{"rootLogic", 2}}}}; meshesGroup(sc); sc.reindex(); }
  Scene sc;
  QString base;            // the script's path (relative paths are read from its folder)
  std::vector<int> made;   // the meshes the last convert made
};

// ---- operations ----

void opHead(Ctx& c, const QJsonObject& o) {
  QString path = resolve(c.base, o.value("path").toString());
  QFile f(path); if (!f.open(QIODevice::ReadOnly)) fail("head: can't read " + path);
  QString err; auto m = importMesh(QFileInfo(path).suffix().toLower(), f.readAll(), &err);
  if (!m) fail("head: " + err);
  int id = coll::addObject(c.sc, o.value("name").toString("Head"), coll::plain(*m), {});
  c.sc.reindex();
  Box3 b = headBox(c.sc);
  note("head", {{"id", id}, {"verts", int(m->pos.size())}, {"min", js(b.min)}, {"max", js(b.max)}, {"step", projectStep(c.sc)}});
}

void opSettings(Ctx& c, const QJsonObject& o) {
  QJsonObject S = c.sc.fileRaw.value("settings").toObject();
  for (auto k = o.begin(); k != o.end(); ++k) if (k.key() != "op") {
    if (k.key() == "weld" || k.key() == "lockWeld") c.sc.fileRaw.insert(k.key(), k.value());
    else S.insert(k.key(), k.value());
  }
  c.sc.fileRaw.insert("settings", S);
  note("settings", {{"settings", S}, {"step", projectStep(c.sc)}});
}

void opCrown(Ctx& c, const QJsonObject& o) {
  Box3 b = headBox(c.sc); if (b.empty()) fail("crown: add a head first");
  std::optional<Vec3> target, normal;
  if (o.value("target").isArray()) target = v3(o.value("target"));
  if (o.value("normal").isArray()) normal = v3(o.value("normal")).normalized();
  Selection sel; QString msg;
  int k = crown::createCrown(c.sc, target, normal, headHit(c.sc), b.center(), std::max(b.size().length(), 1e-9), o.value("sym").toBool(true), sel, &msg, nullptr, o.value("bangs").toBool(false));
  c.sc.reindex();
  if (k < 0) fail("crown: " + msg);
  if (o.contains("cont")) {
    HairState hs; hs.load(c.sc); Selection s2;
    QString m2 = crown::addContinuation(c.sc, hs.curves, k, o.value("cont").toDouble(2.0), headHit(c.sc), s2);
    c.sc.reindex(); msg += " | " + m2;
  }
  note("crown", {{"id", k}, {"message", msg}});
}

// A lock: strands (each a list of points root → tip) side by side round the lock; walls between neighbours (closed: the
// last back to the first); tip: one point every strand ends at (a pointed lock); then a live cocoon over it.
void opLock(Ctx& c, const QJsonObject& o) {
  Scene& sc = c.sc;
  const QString name = o.value("name").toString(QString("Lock %1").arg(sc.items.size()));
  int parent = -1;
  if (o.value("group").isString()) parent = findGroup(sc, o.value("group").toString(), -1);
  Item& g = sc.addItem(ItemType::Group, parent, name); g.expanded = false; g.raw = groupRaw(sc);
  if (o.value("step").isDouble()) { QJsonObject cv = g.raw.value("conv").toObject(); cv.insert("step", o.value("step").toDouble()); g.raw.insert("conv", cv); }
  if (o.value("dev").isDouble()) { QJsonObject cv = g.raw.value("conv").toObject(); cv.insert("dev", o.value("dev").toDouble()); g.raw.insert("conv", cv); }
  const int gid = g.id;
  const QJsonArray strands = o.value("strands").toArray();
  if (strands.size() < 2) fail("lock " + name + ": needs at least 2 strands");
  std::optional<int> tip;
  if (o.value("tip").isArray()) tip = sc.addAnchor(v3(o.value("tip"))).id;
  const double round = o.value("round").toDouble(0.6), fair = o.value("fair").toDouble(0.5);
  std::vector<int> curves;
  for (const QJsonValue& sv : strands) {
    const QJsonArray pts = sv.toArray();
    if (pts.size() + (tip ? 1 : 0) < 2) fail("lock " + name + ": a strand needs 2+ points");
    Item& cv = edit::makeUserCurve(sc, gid); cv.round = round; cv.fair = fair;
    for (const QJsonValue& p : pts) cv.anchors.push_back(sc.addAnchor(v3(p)).id);
    if (tip) cv.anchors.push_back(*tip);
    curves.push_back(cv.id);
  }
  const QJsonObject wp{{"segs", o.value("segs").toInt(1)}, {"bulge", o.value("bulge").toDouble(0.15)}, {"flip", o.value("flip").toBool(false)}};
  const bool closed = o.value("closed").toBool(true) && curves.size() > 2;
  std::vector<int> walls;
  for (size_t i = 0; i + 1 < curves.size() + (closed ? 1 : 0); i++) {
    int s = edit::makeSurface(sc, curves[i], curves[(i + 1) % curves.size()]);
    if (s >= 0) { sc.item(s)->raw.insert("p", wp); walls.push_back(s); }
  }
  sc.reindex();
  int k = -1; QString msg;
  if (o.value("cocoon").toBool(true)) {
    HairState hs; hs.load(sc);
    Selection sel; sel.items = {gid};
    if (o.value("parent").isString()) for (auto& [id, it] : sc.items) if (it.type == ItemType::Cocoon && it.name == o.value("parent").toString()) sel.items.push_back(id);
    k = edit::makeLiveCocoon(sc, hs.curves, hs.cocoonSystem(), sel, &msg);
    sc.reindex();
  }
  QJsonArray cj; for (int id : curves) cj.append(id);
  note("lock", {{"name", name}, {"group", gid}, {"curves", cj}, {"walls", int(walls.size())}, {"cocoon", k}, {"message", msg}});
  if (k < 0 && o.value("cocoon").toBool(true) && o.value("strict").toBool(true)) fail("lock " + name + ": " + msg);
}

void opConvert(Ctx& c, const QJsonObject& o) {
  Scene& sc = c.sc;
  HairState hs; hs.load(sc);
  std::vector<int> sel;
  std::vector<const Item*> ks; for (auto& [id, it] : sc.items) if (it.type == ItemType::Cocoon) ks.push_back(&it);
  std::sort(ks.begin(), ks.end(), [](auto* a, auto* b) { return a->order < b->order; });
  for (auto* k : ks) sel.push_back(k->id);
  for (int kid : crown::crowns(sc)) sel.push_back(kid);
  if (o.contains("lockWeld")) sc.fileRaw.insert("lockWeld", o.value("lockWeld").toBool());
  ConvertResult cr = convertCocoons(sc, hs, sel);
  sc.reindex();
  c.made = cr.meshes;
  QJsonArray ms; long long faces = 0;
  for (int id : cr.meshes) if (const Item* it = sc.item(id); it && it->poly) { faces += it->poly->faceCount(); ms.append(QJsonObject{{"id", id}, {"name", it->name}, {"faces", it->poly->faceCount()}, {"verts", int(it->poly->pos.size())}}); }
  QJsonArray bad; for (auto& b : cr.bad) bad.append(b);
  QJsonArray folded; for (auto& b : cr.folded) folded.append(b);
  note("convert", {{"message", cr.message}, {"meshes", ms}, {"faces", faces}, {"bad", bad}, {"folded", folded}, {"flips", cr.flips}});
}

void opExport(Ctx& c, const QJsonObject& o) {
  QString path = resolve(c.base, o.value("path").toString());
  QString fmt = o.value("format").toString(QFileInfo(path).suffix().toLower());
  // the converted hair meshes (not the head or other imported meshes): the last convert's, else every mesh item
  std::vector<ExportMesh> list;
  std::vector<int> ids = c.made;
  if (ids.empty()) for (auto& [id, it] : c.sc.items) if (it.type == ItemType::Mesh) ids.push_back(id);
  for (int id : ids) if (const Item* it = c.sc.item(id); it && it->poly && it->poly->faceCount() > 0) list.push_back({it->name, it->poly.get()});
  if (list.empty()) fail("export: no converted meshes (run convert first)");
  double scale = o.value("scale").toDouble(1);
  QByteArray data = fmt == "fbx" ? exportFbx(list, scale, false) : exportText(fmt, list, scale, false);
  QFile f(path); if (!f.open(QIODevice::WriteOnly)) fail("export: can't write " + path);
  f.write(data);
  note("export", {{"path", path}, {"meshes", int(list.size())}, {"bytes", int(data.size())}});
}

void opSave(Ctx& c, const QJsonObject& o) {
  QString path = resolve(c.base, o.value("path").toString());
  HairState hs; hs.load(c.sc);
  SaveExtras x; x.cocoons = hs.cocoonSystem(); QString err;
  if (!saveProject(path, c.sc, x, &err)) fail("save: " + err);
  note("save", {{"path", path}});
}

void opOpen(Ctx& c, const QJsonObject& o) {
  QString path = resolve(c.base, o.value("path").toString());
  LoadResult r = loadProject(path, c.sc);
  if (!r.ok) fail("open: " + r.error);
  c.sc.reindex();
  note("open", {{"path", path}, {"items", int(c.sc.items.size())}});
}

// delete every converted mesh (before converting again)
void opClearMeshes(Ctx& c, const QJsonObject&) {
  std::vector<int> ids; for (auto& [id, it] : c.sc.items) if (it.type == ItemType::Mesh) ids.push_back(id);
  for (int id : ids) { c.sc.removeFromParent(id); c.sc.items.erase(id); }
  c.sc.reindex();
  note("clearMeshes", {{"removed", int(ids.size())}});
}

QJsonObject info(const Scene& sc) {
  QJsonArray items;
  std::vector<const Item*> all; for (auto& [id, it] : sc.items) all.push_back(&it);
  std::sort(all.begin(), all.end(), [](auto* a, auto* b) { return a->order < b->order; });
  for (const Item* it : all) {
    QJsonObject o{{"id", it->id}, {"type", itemTypeKey(it->type)}, {"name", it->name}, {"parent", it->parent}, {"visible", it->visible}};
    if (it->type == ItemType::Curve) o.insert("anchors", int(it->anchors.size()));
    if (it->type == ItemType::Surface) { o.insert("a", it->a); o.insert("b", it->b); }
    if (it->poly) { o.insert("faces", it->poly->faceCount()); o.insert("verts", int(it->poly->pos.size())); }
    items.append(o);
  }
  Box3 b = headBox(sc);
  return {{"items", items}, {"anchors", int(sc.anchors.size())}, {"step", projectStep(sc)}, {"head", b.empty() ? QJsonValue() : QJsonValue(QJsonArray{js(b.min), js(b.max)})}};
}

void run(Ctx& c, const QJsonArray& ops) {
  for (const QJsonValue& v : ops) {
    const QJsonObject o = v.toObject(); const QString op = o.value("op").toString();
    if (op == "open") opOpen(c, o);
    else if (op == "head") opHead(c, o);
    else if (op == "settings") opSettings(c, o);
    else if (op == "crown") opCrown(c, o);
    else if (op == "lock") opLock(c, o);
    else if (op == "convert") opConvert(c, o);
    else if (op == "clearMeshes") opClearMeshes(c, o);
    else if (op == "export") opExport(c, o);
    else if (op == "save") opSave(c, o);
    else if (op == "info") note("info", info(c.sc));
    else fail("unknown op '" + op + "'");
  }
}

int usage() {
  std::fprintf(stderr, "usage:\n  hhcli run <script.json>\n  hhcli info <project.hairmesh>\n  hhcli convert <project.hairmesh> <out.obj|fbx|gltf|ply> [--save <project.hairmesh>]\n");
  return 2;
}

}  // namespace

int main(int argc, char** argv) {
  qputenv("QT_QPA_PLATFORM", "offscreen");
  QGuiApplication app(argc, argv);   // (QImage / fonts in the paint code)
  QStringList a = app.arguments(); a.removeFirst();
  if (a.size() < 2) return usage();
  Ctx c;
  if (a[0] == "run") {
    QFile f(a[1]); if (!f.open(QIODevice::ReadOnly)) fail("can't read " + a[1]);
    QJsonParseError pe; QJsonDocument d = QJsonDocument::fromJson(f.readAll(), &pe);
    if (d.isNull()) fail("script: " + pe.errorString());
    c.base = QFileInfo(a[1]).absoluteFilePath();
    run(c, d.isArray() ? d.array() : d.object().value("ops").toArray());
  } else if (a[0] == "info") {
    c.base = QFileInfo(a[1]).absoluteFilePath();
    run(c, QJsonArray{QJsonObject{{"op", "open"}, {"path", a[1]}}, QJsonObject{{"op", "info"}}});
  } else if (a[0] == "convert" && a.size() >= 3) {
    c.base = QDir::currentPath() + "/x";
    QJsonArray ops{QJsonObject{{"op", "open"}, {"path", QFileInfo(a[1]).absoluteFilePath()}}, QJsonObject{{"op", "clearMeshes"}}, QJsonObject{{"op", "convert"}},
                   QJsonObject{{"op", "export"}, {"path", QFileInfo(a[2]).absoluteFilePath()}}};
    if (int i = int(a.indexOf("--save")); i >= 0 && i + 1 < a.size()) ops.append(QJsonObject{{"op", "save"}, {"path", QFileInfo(a[i + 1]).absoluteFilePath()}});
    run(c, ops);
  } else return usage();
  std::printf("%s\n", QJsonDocument(QJsonObject{{"ok", true}, {"steps", report}}).toJson().constData());
  return 0;
}
