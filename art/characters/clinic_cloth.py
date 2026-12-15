"""Settle the shirt on the supine character with Blender's built-in Cloth solver.

The remesh welds the inside of the sleeves and hem to the skin. Simulate
single-layer proxy panels on the exposed side and transfer their motion to
both sides of the fabric. Nothing in this file runs during gameplay.
"""
import bpy
import numpy as np


def ramp(a, b, x):
    t = np.clip((x-a)/(b-a), 0, 1)
    return t*t*(3-2*t)


def panel(name, xyz):
    m, n = xyz.shape[:2]
    faces = [(i, i+1, i+n+1, i+n) for j in range(m-1) for i in range(j*n, j*n+n-1)]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(xyz.reshape(-1, 3).tolist(), [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def support(x, h):
    # Continuous contact surface under the cloth. Dimensions from transverse
    # sections of the posed remesh. Complete the body where it has no skin.
    w = abs(x)
    def arc(offset, width, top, bottom):
        return bottom+(top-bottom)*np.sqrt(np.maximum(0, 1-(offset/width)**2))
    thigh = arc(w-.09, np.interp(h, [-.12, -.05, .02], [.087, .093, .099]),
                np.interp(h, [-.12, -.057, .018, .052], [.182, .191, .199, .205]), .094)
    waist = arc(w, np.interp(h, [.035, .11, .22, .33, .44], [.183, .16, .127, .131, .14]),
                np.interp(h, [.032, .085, .19, .25, .32, .42], [.205, .218, .19, .185, .211, .276]), .087)
    torso = thigh + (waist-thigh)*ramp(-.055, .07, h)
    torso *= ramp(np.interp(h, [0, .08, .21, .39], [.196, .179, .148, .142]),
                  np.interp(h, [0, .08, .21, .39], [.177, .156, .12, .124]), w)
    centre = .233 - .24*(h-.116)
    arm = arc(w-centre, .039, np.interp(h, [.26, .3, .34, .4, .5], [.082, .089, .121, .141, .177]), .051)
    arm *= ramp(.057, .034, abs(w-centre))*ramp(.17, .25, h)
    return np.maximum(torso, arm)


def torso_section(h):
    knots = [-.102, 0, .082, .18, .28, .36, .42]
    return (np.interp(h, knots, [.196, .187, .177, .156, .136, .132, .14]),
            np.interp(h, knots, [.1, .114, .124, .114, .126, .132, .142]),
            np.interp(h, knots, [.234, .245, .265, .248, .242, .265, .289]))


def sleeve_section(s):
    return (.195-.24*s, .099+.153*s, .075-.138*s, .069-.074*s)


def simulate():
    scene = bpy.context.scene
    scene.gravity = (0, 0, -9.81)
    scene.use_gravity = True
    scene.render.fps = 30
    scene.frame_set(1)
    # Colliders and cloth have separate meshes, with no modifiers on Lily.
    x, h = np.meshgrid(np.linspace(-.38, .38, 101), np.linspace(-.2, .6, 101))
    body = panel('Body and table', np.stack([x, h, support(x, h)], -1))
    body.modifiers.new('Body contact', 'COLLISION')
    body.collision.thickness_outer = .003
    body.collision.thickness_inner = .002
    body.collision.cloth_friction = 8
    panels = []

    def cloth(name, x, h, z, pins):
        z = np.maximum(z, support(x, h)+.012)
        xyz = np.stack([x, h, z], -1)
        obj = panel(name, xyz)
        group = obj.vertex_groups.new(name='Seams')
        group.add(np.flatnonzero(pins.ravel()).tolist(), 1, 'REPLACE')
        mod = obj.modifiers.new('Cotton', 'CLOTH')
        cfg = mod.settings
        cfg.quality = 8
        cfg.vertex_group_mass = group.name
        cfg.mass = .18
        cfg.air_damping = 4
        cfg.tension_stiffness = 32
        cfg.compression_stiffness = 24
        cfg.shear_stiffness = 9
        cfg.bending_stiffness = .16
        cfg.bending_damping = 1
        mod.collision_settings.distance_min = .005
        mod.collision_settings.collision_quality = 5
        panels.append((obj, xyz))

    angle, h = np.meshgrid(np.linspace(-1.63, 1.63, 59), np.linspace(-.101, .414, 51))
    width, mid, top = torso_section(h)
    x = width*np.sin(angle)
    z = mid + (top-mid)*np.cos(angle)
    z += .0025*np.sin(46*h+angle*4) + .002*np.sin(67*h-angle*3)
    cloth('Shirt front', x, h, z, (h > .401) | ((abs(angle) > 1.57) & (h > .295)))
    for side in (-1, 1):
        angle, s = np.meshgrid(np.linspace(-.91, 1.77, 25), np.linspace(0, .22, 27))
        centre, mid, width, depth = sleeve_section(s)
        w = centre + width*np.sin(angle)
        z = mid+depth*np.cos(angle) + .0015*np.cos(angle*4+side*s*37)
        cloth('Sleeve', side*w, .234+s+.45*w, z, (s > .207) | (angle < -.85))

    # Run sequential frames so the dependency graph advances the cloth cache.
    graph = bpy.context.evaluated_depsgraph_get()
    for f in range(1, 27):
        scene.frame_set(f)
        graph.update()
    result = []
    for obj, rest in panels:
        final = np.array([v.co[:] for v in obj.evaluated_get(graph).data.vertices]).reshape(rest.shape)
        motion = final-rest
        assert np.isfinite(motion).all() and np.abs(motion).max() < .15, 'Unstable cloth simulation'
        result.append(motion)
    for obj in [body]+[obj for obj, _ in panels]:
        mesh = obj.data
        bpy.data.objects.remove(obj, do_unlink=True)
        bpy.data.meshes.remove(mesh)
    scene.frame_set(1)
    return result


def sample(grid, u, v):
    rows, cols = grid.shape[:2]
    a = np.clip(u*(cols-1), 0, cols-1.0001)
    b = np.clip(v*(rows-1), 0, rows-1.0001)
    i, j = a.astype(int), b.astype(int)
    s, t = (a-i)[:, None], (b-j)[:, None]
    return (1-t)*((1-s)*grid[j, i]+s*grid[j, i+1]) + t*((1-s)*grid[j+1, i]+s*grid[j+1, i+1])


def drape(x, h, z, fabric, smooth):
    front, left, right = simulate()
    w = abs(x)
    width, mid, top = torso_section(h)
    angle = np.arctan2(x/width, (z-mid)/(top-mid))
    torso = sample(front, .5+angle/3.26, (h+.101)/.515)
    torso *= (ramp(2.65, 1.6, abs(angle))*ramp(.414, .365, h))[:, None]
    # The sides are continuous with the back trapped against the slab.
    # Limit shear along the body, keeping the original hem length.
    torso[:, 0] *= .64
    torso[:, 1] *= .21
    # Allow for the thickness of the remesh where the outer panel doubles
    # back into the legs on the inside of the hem.
    hip = ramp(.05, .135, w)*ramp(-.087, -.029, h)*ramp(.106, .043, h)
    torso[:, 2] *= 1-.30*hip
    torso[:, 0] *= 1-.92*hip
    # At the free edge the source flares beyond the proxy. Bring its
    # extra material down around the outside of each thigh.
    hem = ramp(-.012, -.096, h)*ramp(.056, .159, z)
    torso[:, 2] -= hem*(.009+.019*ramp(.098, .162, w)+.006*ramp(.045, 0, w))
    torso[:, 0] -= hem*ramp(.148, .188, w)*.004*np.sign(x)

    s = h-.234-.45*w
    centre, mid, width, depth = sleeve_section(np.clip(s, 0, .22))
    angle = np.arctan2((w-centre)/width, (z-mid)/depth)
    u = (angle+.91)/2.68
    shoulder = np.where((x < 0)[:, None], sample(left, u, s/.22), sample(right, u, s/.22))
    shoulder *= np.array([.52, .36, .98])
    # Carry the loose underside of the sleeve down to the table as well.
    under = ramp(mid+.008, mid-.028, z)
    shoulder[:, 2] = (1-under)*shoulder[:, 2] - under*.058*ramp(.186, .043, s)
    shoulder[:, 2] -= .018*ramp(.038, .002, s)*ramp(.24, .178, w)
    sleeve = ramp(.123, .166, w+.23*(h-.34))*ramp(.277, .307, h)
    delta = torso*(1-sleeve[:, None]) + shoulder*sleeve[:, None]
    # The shoulder panel above the pinned seam follows the reclining chest.
    delta[:, 2] -= .026*ramp(.312, .43, h)*ramp(.545, .464, h)*ramp(.125, .227, z)
    free = fabric*ramp(.56, .494, h)
    for i in range(3):
        delta[:, i] = smooth(delta[:, i]*free, 4)
    return delta.T
