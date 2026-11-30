// Things standing in a portal (the player, enemies, projectiles, orbs, bolts) have a part on each side of it. Each
// view (the main view, every portal view) shows only its own side of the portal, so the part in front of the far
// portal would be cut out of the view through it. Instead of keeping clones in sync, each body that straddles a
// portal is moved, just for the views of the far side, to where it appears there (the link's transform), and back.
// Works for any model: meshes, skinned rigs (their root moves), instances of an InstancedMesh (their matrix).
//
// A body with an `anchor` (the companion: anchored to the player) lives in the anchor's frame, as if portals weren't
// there. When a portal lies between the anchor and the body, the body is past it: views of the far side see it moved
// through the portal, views of this side don't see it at all (it's behind the portal's panel).

import * as THREE from 'three/webgpu';
import type { PortalIndex, PortalLink } from '@game/engine';

export interface PortalBody {
  /** World center and bounding radius (where it is this frame, as drawn). */
  center: THREE.Vector3;
  radius: number;
  /** Draw it moved by `m` (world → world), or back where it is (null). */
  shift(m: THREE.Matrix4 | null): void;
  /** What it's attached to (world point). A portal between the two = the body is drawn through that portal. */
  anchor?: THREE.Vector3;
  /** Hide it (true) or put its visibility back (false). Needed with `anchor`. */
  hide?(hidden: boolean): void;
}

const tmp = new THREE.Matrix4();

/** A body for a scene-level object (parent with an identity transform): moves the object itself. */
export function objectBody(o: THREE.Object3D, radius?: number): PortalBody {
  o.updateMatrix();
  let r = radius;
  if (r === undefined) {
    const g = (o as THREE.Mesh).geometry;
    if (g && !g.boundingSphere) g.computeBoundingSphere();
    r = (g?.boundingSphere?.radius ?? 0.5) * Math.max(o.scale.x, o.scale.y, o.scale.z);
  }
  const home = o.matrix.clone();
  let wasVisible = o.visible;
  return {
    center: o.position.clone(),
    radius: r,
    shift(m) {
      tmp.copy(m ?? IDENTITY).multiply(home);
      tmp.decompose(o.position, o.quaternion, o.scale);
      o.updateMatrix();
      o.matrixWorldNeedsUpdate = true;
    },
    hide(hidden) {
      if (hidden) {
        wasVisible = o.visible;
        o.visible = false;
      } else o.visible = wasVisible;
    },
  };
}
const IDENTITY = new THREE.Matrix4();

/** A body for instance `i` of an instanced mesh (in world space). */
export function instanceBody(mesh: THREE.InstancedMesh, i: number, center: THREE.Vector3, radius: number): PortalBody {
  const home = new THREE.Matrix4();
  mesh.getMatrixAt(i, home);
  return {
    center: center.clone(),
    radius,
    shift(m) {
      mesh.setMatrixAt(i, m ? tmp.multiplyMatrices(m, home) : home);
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

const local = new THREE.Vector3();

export class Doorways {
  private straddling: { body: PortalBody; link: PortalLink }[] = [];
  /** Anchored bodies with a portal between them and their anchor (wholly on its far side). */
  private beyond: { body: PortalBody; link: PortalLink }[] = [];
  private shifted = new Set<PortalBody>();
  private hidden = new Set<PortalBody>();

  /** Find the bodies standing in a portal this frame (call after everything is posed, before rendering). */
  collect(portals: PortalIndex, bodies: Iterable<PortalBody>) {
    this.restore();
    this.straddling.length = 0;
    this.beyond.length = 0;
    if (portals.links.length === 0) return;
    outer: for (const body of bodies) {
      for (const link of portals.links) {
        local.copy(body.center).applyMatrix4(link.inverse);
        const [w, h] = link.def.size;
        const r = body.radius;
        if (Math.abs(local.z) < r && Math.abs(local.x) < w / 2 + r && Math.abs(local.y) < h / 2 + r) {
          this.straddling.push({ body, link });
          continue outer;
        }
      }
      if (body.anchor && body.hide) {
        const crossing = portals.cross(body.anchor, body.center);
        if (crossing) this.beyond.push({ body, link: crossing.link });
      }
    }
  }

  /** Pose every straddling body for a view of `side` (a zone): moved through its portal if that's the far side. */
  show(side: string | undefined, sameSide: (a: string, b: string) => boolean) {
    for (const { body, link } of this.straddling) {
      const far = !!side && sameSide(side, link.exitZone) && !sameSide(side, link.zone);
      if (far === this.shifted.has(body)) continue;
      body.shift(far ? link.xf : null);
      if (far) this.shifted.add(body);
      else this.shifted.delete(body);
    }
    // Past a portal: only views of its far side see it (moved through), others not at all
    for (const { body, link } of this.beyond) {
      const far = !!side && sameSide(side, link.exitZone) && !sameSide(side, link.zone);
      if (far !== this.shifted.has(body)) {
        body.shift(far ? link.xf : null);
        if (far) this.shifted.add(body);
        else this.shifted.delete(body);
      }
      if (far === this.hidden.has(body)) {
        body.hide!(!far);
        if (far) this.hidden.delete(body);
        else this.hidden.add(body);
      }
    }
  }

  /** Put everything back where it is (after the frame's views). */
  restore() {
    for (const body of this.shifted) body.shift(null);
    this.shifted.clear();
    for (const body of this.hidden) body.hide!(false);
    this.hidden.clear();
  }

  /** Bodies standing in a portal (debugging). */
  get count() {
    return this.straddling.length;
  }

  /** Anchored bodies drawn through a portal (debugging). */
  get beyondCount() {
    return this.beyond.length;
  }
}
