// A camera-parented weapon must cant around its existing sight line, not apply
// the stance table's body-frame pitch/yaw swing after FPRig has aligned ADS.
// This is a port-space correction: camera displacement remains source driven.
import * as THREE from '../lib/three.module.js';

const axis = new THREE.Vector3(), pivot = new THREE.Vector3(), turned = new THREE.Vector3();
const twist = new THREE.Quaternion(), counterRoll = new THREE.Quaternion();
const z = new THREE.Vector3(0, 0, 1);

export function sightLineCant(sample, sightAxis, cameraRoll, out = new THREE.Quaternion()) {
  axis.copy(sightAxis).normalize();
  // UE (forward,right,up) -> Three camera (right,up,back), including reflection.
  const x = -sample[11], y = -sample[12], zz = sample[10], w = sample[13];
  const projection = x * axis.x + y * axis.y + zz * axis.z;
  twist.set(axis.x * projection, axis.y * projection, axis.z * projection, w);
  if (twist.lengthSq() < 1e-12) twist.identity(); else twist.normalize();
  // The world camera already has -cameraRoll. Cancel it here exactly once.
  return out.copy(twist).premultiply(counterRoll.setFromAxisAngle(z, cameraRoll));
}

export function cantAroundSight(root, inner, rig, sample, cameraRoll) {
  inner.updateMatrix();
  const tilt = rig.tiltNow || 0;
  axis.set(Math.cos(tilt), Math.sin(tilt), 0).applyQuaternion(rig.wRel).transformDirection(inner.matrix);
  sightLineCant(sample, axis, cameraRoll, root.quaternion);
  // Rotate the mesh, its muzzle and the sight together around the actual aim
  // point. Do not rotate a distant gun about the camera's arbitrary origin.
  pivot.copy(rig.aimP).applyMatrix4(inner.matrix);
  turned.copy(pivot).applyQuaternion(root.quaternion);
  root.position.add(pivot).sub(turned);
}
