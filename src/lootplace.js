// lootplace.js - 地上的物品怎么摆：PC 离线端刷新点的位置 / 朝向 / 受不受重力 (loot.json 的 r / g / rr, tools/install_unity_loot.py)
// 离线端的朝向是给「预制体根」的，我们的网格坐标系不同，差一个变换 u (items_assets.json 每条 meshes 的 u；枪和配件是固定的 GUN_FRAME / MOD_FRAME)：
//   预制体根坐标 (Unity x 取反) = u·v_网格，世界 = R'·(u·v) + T'。
// 受重力 (原版刚体掉到停住)：从给定朝向按「重心翻过支撑边」一步步翻到能站稳的面，再贴着碰撞面放下去；
// 不受重力 (挂墙上、插着、靠着的)：照原位原朝向放。随机朝向 rr = 绕竖直轴随机转 (推断：快照里标随机的 4231 条, 4229 条的基准朝向都只绕竖直轴)。
import * as THREE from '../lib/three.module.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z), UP = V(0, 1, 0), DOWN = { x: 0, y: -1, z: 0 };
const START = 0.1, BUMP = 0.05, REACH = 8, MAX_SLOPE = Math.cos(50 * Math.PI / 180), STEADY = Math.tan(3 * Math.PI / 180);
// 枪和配件的网格都是枪模系 (tools/export_offline_weapons.py 的 C: +X 枪口, +Y 上, +Z 右) → 预制体根坐标 (x 取反)：
// 配件 = 直接换轴 diag(−1,1,1)·Cᵀ；整枪的容器预制体里根到 weapon 骨骼还有一层 −90° 旋转 → 零朝向时枪口朝 +Z、枪身端正。
// 那一层另有约 14 cm 平移, 不算：立交桥 KIBA 墙上 19 把枪不加平移时离墙 0–3 cm, 加了离墙 13 cm (2026-12-21 按碰撞面核对)。
const frame = (...m) => { const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().set(...m)); return [q.x, q.y, q.z, q.w, 0, 0, 0]; };
export const GUN_FRAME = frame(0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1);
export const MOD_FRAME = frame(0, 0, -1, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1);

// Unity 欧拉角 (度, Z→X→Y) → 本项目 (x 取反) 的四元数；yaw = 再绕竖直轴转多少
export function unityQuat(r, yaw = 0) {
  const k = Math.PI / 180, q = new THREE.Quaternion();
  if (r) q.setFromEuler(new THREE.Euler(r[0] * k, -r[1] * k, -r[2] * k, 'YXZ'));
  return yaw ? q.premultiply(new THREE.Quaternion().setFromAxisAngle(UP, yaw)) : q;
}

// 网格的外形：96 个方向的极点 (= 凸包的近似) + 面积重心。index 只取要画的那级 LOD 的顶点。
const DIRS = (() => { const n = 96, out = []; for (let i = 0; i < n; i++) { const y = 1 - 2 * (i + .5) / n, r = Math.sqrt(1 - y * y), a = i * Math.PI * (3 - Math.sqrt(5)); out.push([Math.cos(a) * r, y, Math.sin(a) * r]); }
  for (const s of [1, -1]) out.push([s, 0, 0], [0, s, 0], [0, 0, s]); return out; })();
export function shapeOf(geo) {
  if (geo.userData.lootShape) return geo.userData.lootShape;
  const p = geo.attributes.position.array, ix = geo.index?.array, n = ix ? ix.length : p.length / 3, at = ix ? k => ix[k] * 3 : k => k * 3;
  const used = new Set(); for (let k = 0; k < n; k++) used.add(at(k));
  const best = DIRS.map(() => -Infinity), arg = DIRS.map(() => 0);
  for (const o of used) { const x = p[o], y = p[o + 1], z = p[o + 2]; for (let d = 0; d < DIRS.length; d++) { const D = DIRS[d], v = D[0] * x + D[1] * y + D[2] * z; if (v > best[d]) { best[d] = v; arg[d] = o; } } }
  const pts = [...new Set(arg)].map(o => V(p[o], p[o + 1], p[o + 2])), com = V(); let area = 0; const a = V(), b = V(), c = V();
  for (let k = 0; k + 2 < n; k += 3) { a.fromArray(p, at(k)); b.fromArray(p, at(k + 1)); c.fromArray(p, at(k + 2)); const s = V().copy(b).sub(a).cross(V().copy(c).sub(a)).length(); com.addScaledVector(a, s).addScaledVector(b, s).addScaledVector(c, s); area += 3 * s; }
  if (area > 0) com.multiplyScalar(1 / area); else if (pts.length) { for (const q of pts) com.add(q); com.multiplyScalar(1 / pts.length); }
  const size = Math.max(1e-3, ...pts.map(q => q.distanceTo(com)));
  return geo.userData.lootShape = { pts, com, size };
}

// 站稳以后贴近底面的顶点 (整个网格里分小格各取最低的一个, 最多 160 个)：往下放时逐个量离地多高
function lowPoints(geo, q) {
  const p = geo.attributes.position.array, ix = geo.index?.array, n = ix ? ix.length : p.length / 3, e = new THREE.Matrix4().makeRotationFromQuaternion(q).elements, seen = new Uint8Array(p.length / 3), P = []; let low = Infinity;
  for (let k = 0; k < n; k++) { const i = ix ? ix[k] : k; if (seen[i]) continue; seen[i] = 1; const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2], h = e[1] * x + e[5] * y + e[9] * z; if (h < low) low = h; P.push(e[0] * x + e[4] * y + e[8] * z, h, e[2] * x + e[6] * y + e[10] * z); }
  for (let size = .004; ; size *= 1.4) {
    const cells = new Map(); for (let k = 0; k < P.length; k += 3) if (P[k + 1] < low + .1) { const c = Math.floor(P[k] / size) * 4096 + Math.floor(P[k + 2] / size), o = cells.get(c); if (o === undefined || P[k + 1] < P[o + 1]) cells.set(c, k); }
    if (cells.size <= 160) return { low, pts: [...cells.values()].map(k => [P[k], P[k + 1] - low, P[k + 2]]) };
  }
}

// 支撑多边形 (二维凸包, 逆时针)
function hull2(pts) {
  const s = pts.slice().sort((a, b) => a.x - b.x || a.z - b.z); if (s.length < 3) return s;
  const cr = (o, a, b) => (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x), half = list => { const h = []; for (const q of list) { while (h.length > 1 && cr(h[h.length - 2], h[h.length - 1], q) <= 1e-9) h.pop(); h.push(q); } h.pop(); return h; };
  return [...half(s), ...half(s.reverse())];
}
// 从朝向 q 开始翻到站稳：重心投影落在支撑面里 (留 3° 余量) 就停，否则绕最近的边 / 点翻到下一个点着地
export function settle(shape, q0) {
  const q = q0.clone(), eps = Math.max(1e-3, shape.size * .004), turn = new THREE.Quaternion();
  for (let it = 0; it < 24; it++) {
    const P = shape.pts.map(p => p.clone().applyQuaternion(q)), c = shape.com.clone().applyQuaternion(q), min = Math.min(...P.map(p => p.y)), h = Math.max(1e-4, c.y - min);
    const H = hull2(P.filter(p => p.y < min + eps)); if (!H.length) return q;
    let near = null, gap = Infinity, inside = H.length > 2;
    for (let i = 0; i < H.length; i++) {
      const a = H[i], b = H[(i + 1) % H.length], ex = b.x - a.x, ez = b.z - a.z, L = ex * ex + ez * ez, t = L ? Math.max(0, Math.min(1, ((c.x - a.x) * ex + (c.z - a.z) * ez) / L)) : 0;
      const nx = a.x + ex * t, nz = a.z + ez * t, d = Math.hypot(c.x - nx, c.z - nz);
      if (inside && ex * (c.z - a.z) - ez * (c.x - a.x) < 0) inside = false;
      if (d < gap) { gap = d; near = { x: nx, z: nz, ox: ez, oz: -ex }; }   // (ox, oz) = 边的外法线
    }
    if (inside && gap >= h * STEADY) return q;
    let dx = inside ? near.ox : c.x - near.x, dz = inside ? near.oz : c.z - near.z, L = Math.hypot(dx, dz);
    if (L < 1e-6) { dx = near.ox || 1; dz = near.oz; L = Math.hypot(dx, dz); }
    dx /= L; dz /= L; let ang = Infinity;
    for (const p of P) { const s = (p.x - near.x) * dx + (p.z - near.z) * dz, y = Math.max(0, p.y - min); if (Math.hypot(s, y) < eps || (s <= eps && y < eps)) continue; const t = Math.atan2(y, s); if (t > 1e-3 && t < ang) ang = t; }
    if (!(ang < Math.PI)) return q;
    q.premultiply(turn.setFromAxisAngle(V(dz, 0, -dx), ang)).normalize();   // 轴 = 竖直 × 翻倒方向
  }
  return q;
}

// 散落物碰什么：原版物理设置 (globalgamemanagers 的 PhysicsManager.m_LayerCollisionMatrix) 里 Loot 15 只碰
// Default 0 / Terrain 11 / HighPoly 12 / TransparentCollider 30, 不碰水 (4) 和低模的挡人碰撞 (LowPoly 18)。
// 子弹碰撞包 shotCover = 4 / 11 / 12 / 30, 挡人包 moveCover 里只取 0；地形另算。都没有面时 (不该有) 才拿挡人碰撞兜底。
const shotSkip = w => w.physicsLayers ? (w.lootSkip ??= i => w.layerOf(i) === 4) : undefined;
const moveSkip = w => w.lootSkip ??= i => (w.ids[i * 38 + 1] & 255) !== 0;
// (x, z) 处、yTop 以下 reach 米内最高的面
export function surfaceBelow(map, x, z, yTop, reach = REACH, detail = null) {
  const hit = (world, skip, out) => { const d = world ? world.distance({ x, y: yTop, z }, DOWN, reach, out, skip) : Infinity; return d <= reach ? yTop - d : -Infinity; };
  const o = {}; const S = map.shotCover ?? map.cover; let y = hit(S, S && shotSkip(S), o), n = o.normal || null;
  if (map.shotCover && map.moveCover) { const m = {}, v = hit(map.moveCover, moveSkip(map.moveCover), m); if (v > y) { y = v; n = m.normal || null; } }
  const t = map.terrain || map.pcTerrain ? map.terrainHeight(x, z) : -Infinity;
  if (t > -999 && t <= yTop + .15 && t > y && t >= yTop - reach) {   // 地形: 点位可能略微埋在地面下
    y = t; const e = .15, nx = map.terrainHeight(x - e, z) - map.terrainHeight(x + e, z), nz = map.terrainHeight(x, z - e) - map.terrainHeight(x, z + e); n = Math.abs(nx) + Math.abs(nz) < 2 ? V(nx, 2 * e, nz).normalize() : null;
  }
  if (y === -Infinity && map.shotCover) { const m = {}; y = hit(map.moveCover, undefined, m); n = m.normal || null; }
  if (detail) detail.normal = n;
  return y;
}

// 摆一件：spot = {x, y, z, r Unity 欧拉角, g 受重力 (0 = 不受), yaw}；u = 网格 → 预制体根 (没有就当网格坐标系正立)
// → {q, p 网格的旋转和位置, x, y, z 物品真正所在的位置 (重心, 底面), grounded}
export function placeOn(map, geo, u, spot) {
  const shape = shapeOf(geo), root = unityQuat(spot.r, spot.yaw || 0), T = V(spot.x, spot.y, spot.z);
  let q = root.clone(), p = T.clone();
  if (u) { q.multiply(new THREE.Quaternion(u[0], u[1], u[2], u[3])); p.add(V(u[4], u[5], u[6]).applyQuaternion(root)); }
  const c0 = shape.com.clone().applyQuaternion(q).add(p), done = grounded => {
    const c = shape.com.clone().applyQuaternion(q).add(p); let y = Infinity; for (const a of shape.pts) y = Math.min(y, a.clone().applyQuaternion(q).y + p.y);
    return { q, p, x: c.x, y, z: c.z, grounded };
  };
  if (spot.g === 0) return done(false);
  q = settle(shape, q);
  const at = {}, top = spot.y + START, floor = surfaceBelow(map, c0.x, c0.z, top, REACH, at);
  const n = at.normal; if (floor > -Infinity && n && n.y > MAX_SLOPE && n.y < .9999) q.premultiply(new THREE.Quaternion().setFromUnitVectors(UP, V(n.x, n.y, n.z)));   // 斜面上跟着斜
  const c = shape.com.clone().applyQuaternion(q); p.set(c0.x - c.x, 0, c0.z - c.z);
  // 竖直往下放, 直到底部某个点先碰到面；比中心的面高出 5 cm 以上的不算 (贴着的墙、相邻的货架板)
  const { low, pts } = lowPoints(geo, q); let y = -Infinity;
  const base = floor > -Infinity ? floor : top - START;
  // 垫高以后可能又碰到旁边稍高的棱 (地沿、垫板), 再量一轮；碎石堆 / 杂物堆要好几轮，总共最多 30 cm
  for (let i = 0, from = base, first; i < 10; i++) {
    let top = -Infinity; for (const [x, rel, z] of pts) { const s = surfaceBelow(map, x + p.x, z + p.z, from + BUMP, REACH); if (s > -Infinity) top = Math.max(top, s - rel); }
    if (i && top > base + .3) { y = first; break; }   // 陡的碎石堆: 一直垫会浮起来, 退回第一次碰到的高度 (埋进去一点)
    if (i && top <= y + .005) break; y = top; first ??= top; if (y === -Infinity) break; from = y;
  }
  if (y === -Infinity) { if (floor === -Infinity) { p.y = spot.y - low; return done(false); } y = floor; }
  p.y = y - low; return done(true);
}
