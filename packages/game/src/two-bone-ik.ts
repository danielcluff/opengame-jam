import * as THREE from 'three/webgpu';

const V = THREE.Vector3;
const Q = THREE.Quaternion;

// Work in the visual model's frame (Y up, +Z forward). Convert a joint's target
// orientation to parent space only after its ancestors are in their final pose.
function orient(bone: THREE.Object3D, target: THREE.Quaternion, weight: number) {
  const local = bone.parent!.getWorldQuaternion(new Q()).invert().multiply(target);
  bone.quaternion.slerp(local, weight);
}

function aim(bone: THREE.Object3D, child: THREE.Object3D, to: THREE.Vector3, weight: number) {
  const start = bone.getWorldPosition(new V());
  const axis = child.getWorldPosition(new V()).sub(start).normalize();
  const delta = new Q().setFromUnitVectors(axis, to.clone().sub(start).normalize());
  orient(bone, delta.multiply(bone.getWorldQuaternion(new Q())), weight);
}

export class TwoBoneIK {
  private readonly a: number;
  private readonly b: number;

  constructor(private upper: THREE.Object3D, private lower: THREE.Object3D, readonly end: THREE.Object3D) {
    const joint = lower.getWorldPosition(new V());
    this.a = joint.distanceTo(upper.getWorldPosition(new V()));
    this.b = joint.distanceTo(end.getWorldPosition(new V()));
  }

  // Goal and bend direction in figure space. Clamp the reach to preserve both bone lengths.
  place(figure: THREE.Group, goal: THREE.Vector3, hint: THREE.Vector3, worldRotation: THREE.Quaternion, weight: number) {
    const start = figure.worldToLocal(this.upper.getWorldPosition(new V()));
    const axis = goal.clone().sub(start);
    const reach = THREE.MathUtils.clamp(axis.length(), Math.abs(this.a - this.b) + 0.001, this.a + this.b - 0.001);
    axis.normalize();
    const along = (this.a ** 2 - this.b ** 2 + reach ** 2) / (2 * reach);
    const bend = Math.sqrt(Math.max(0, this.a ** 2 - along ** 2));
    const pole = hint.addScaledVector(axis, -axis.dot(hint)).normalize();
    const joint = start.addScaledVector(axis, along).addScaledVector(pole, bend);
    aim(this.upper, this.lower, figure.localToWorld(joint), weight);
    aim(this.lower, this.end, figure.localToWorld(goal.clone()), weight);
    orient(this.end, worldRotation, weight);
  }
}
