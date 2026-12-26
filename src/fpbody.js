// fpbody.js - 低头看到的自己 (raid.updateBodyView)。
// 离线端第一人称 (GameAssembly 0x305a030, PlayerBody 按视角开关渲染器): 裤子照画, 手换成第一人称手部模型, 上衣和头只投影子 (ShadowsOnly)。
// 腰口不露是因为低头时上身跟着「瞄准俯仰」叠加层 (Additive_Aiming, botmotion.js) 往前弯: 俯到底眼睛在胯前 47 cm, 腰口在画面下边以外。
// 这里身体照样弯腰, 再把眼骨对到镜头的水平位置; 镜头高度不跟着降 (离线端会降 31 cm), 以及跳 / 翻越 / 踹门这些姿势, 靠 waistShift 兜底:
//   真的蒙皮算出腰口一圈点, 只要有一个进了画面就把身体往后挪到刚好出去。
import * as THREE from '../lib/three.module.js';
const _v = new THREE.Vector3(), _p = new THREE.Vector3(), _f = new THREE.Vector3(), _u = new THREE.Vector3(), _b = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
const RING = 20;

// 裤子网格最上面一圈: 按方位分 20 份取最外、最高的点 (绑定姿态坐标 + 骨骼权重)
export function waistRing(geo) {
  const P = geo.attributes.position, I = geo.attributes.skinIndex, W = geo.attributes.skinWeight; let hi = -Infinity; for (let i = 0; i < P.count; i++) hi = Math.max(hi, P.getY(i));
  const best = Array(RING).fill(null);
  for (let i = 0; i < P.count; i++) {
    const x = P.getX(i), y = P.getY(i), z = P.getZ(i); if (y < hi - .07) continue;
    const k = Math.floor((Math.atan2(z, x) / (2 * Math.PI) + 1) * RING) % RING, r = Math.hypot(x, z) + (y - hi) * .5; if (best[k] && best[k].r >= r) continue;
    best[k] = { r, p: new THREE.Vector3(x, y, z), b: [0, 1, 2, 3].map(j => [I.getComponent(i, j), W.getComponent(i, j)]).filter(e => e[1] > 0) };
  }
  return best.filter(Boolean);
}
// 腰口点现在在角色模型空间 (前 +X) 的位置
export function skinPoint(ch, pt, out) {
  const lib = ch.lib; out.set(0, 0, 0); let sum = 0;
  for (const [j, w] of pt.b) { out.addScaledVector(_p.copy(pt.p).sub(lib.Pb[j]).applyQuaternion(_q.copy(ch.W[j]).multiply(lib.WbInv[j])).add(ch.P[j]), w); sum += w; }
  return out.multiplyScalar(1 / sum);
}
// 要把身体往后挪多少 (米) 腰口才整圈在画面下边以外。
// view {x, y, z} 镜头, root {x, y, z, yaw} 身体, pitch / roll 镜头俯仰 / 侧倾 (弧度), fov 竖直视角 (度), slack 留的余量 (度)
export function waistShift(ch, ring, view, root, pitch, roll, fov, slack = 4) {
  const cy = Math.cos(root.yaw), sy = Math.sin(root.yaw), t = Math.tan(Math.min(80, fov / 2 + slack + Math.abs(roll) * 57.3) * Math.PI / 180);
  _q.setFromEuler(_e.set(pitch, root.camYaw ?? root.yaw, 0)); _f.set(0, 0, -1).applyQuaternion(_q); _u.set(0, 1, 0).applyQuaternion(_q);
  const k = (_u.x + t * _f.x) * -sy + (_u.z + t * _f.z) * -cy; if (k < .05) return 0;
  _b.copy(_u).addScaledVector(_f, t); const bx = _b.x, by = _b.y, bz = _b.z; let s = 0;
  for (const pt of ring) {
    const m = skinPoint(ch, pt, _v), x = root.x - sy * m.x + cy * m.z - view.x, y = root.y + m.y - view.y, z = root.z - cy * m.x - sy * m.z - view.z;
    s = Math.max(s, (x * bx + y * by + z * bz + .02) / k);
  }
  return Math.min(s, 1.4);
}
// 一次性全身动作 (doorActions.motion / vault.js Traversal: {clip, t 0..1, dur, exit}) → characters.js 的 s.action, 头尾各淡一下
export function bodyAction(T) {
  if (!T?.clip) return null; const s = T.t * T.dur, e = (T.exit ?? 1) * T.dur, k = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x), w = k(s / .12) * k((e - s) / .18);
  return w > 1e-3 ? { clip: T.clip, t: T.t, w } : null;
}
