// pick.js - 准星对着的可交互物: 门 / 柜门 / 容器 / 尸体 / 地上物品 / 电闸 / 读卡器。照 PC 离线端 (analysis/pick/README.md, 地址是 GameAssembly.dll 的 RVA)
//   GameWorld.FindInteractable 0x413fb30: 从镜头沿视线打一条射线 (没有粗细), 只撞 Interactive / Loot / Deadbody / Player 层; 撞到以后从镜头到命中点再查一遍 HighPolyCollider / TransparentCollider, 有东西挡着就不算
//   Player.InteractionRaycast 0x14fc650: 命中点离射线起点 ≤ 1.3 + 0.15 m, 门 ≤ 1.0 + 0.15 m; 有 InteractionDirection 的容器还要从那一面看
// 碰撞盒: maps/<图>/pick.json (tools/export_pick_boxes.py), 地上物品用模型的包围盒, 尸体用身体的命中体积
import * as THREE from '../lib/three.module.js';
import { sightDir } from './freelook.js';

export const REACH = { loot: 1.3, door: 1, behind: .15 };   // EFTHardSettings (eftsettings #45760): LOOT_RAYCAST_DISTANCE / DOOR_RAYCAST_DISTANCE / BEHIND_CAST
export const TOUCH_CONE = 8 * Math.PI / 180;                // 移动端适配: 手指对不准, 射线没撞到时取准星周围 8° (844×390 上约 50 像素) 内最近的一个; 照样查墙, 照样要在前面
const LOOSE_PAD = .02;                                      // 移动端 / 鼠标都有: 地上物品的包围盒每边加 2 厘米 (香烟、子弹这类只有几厘米)
const NEAR = 3.4, HIT = 12, GLASS = 30, SLACK = .02;        // NEAR 只是粗筛; SLACK: 目标自己的外壳会比交互盒凸出 1 厘米左右 (收银机)

// 离线端的射线起点挂在脊柱上, 低头时往前往下走 (站着平视 1.52 m 高、前 0.13; 低头 85° 时 1.20 m 高、前 0.46)。本作镜头站着固定 1.62 m,
// 所以视线用本作的镜头 (准星), 伸手的距离从离线端的起点量。数字是离线端持枪动作在 Camera_animated_3rd 上量的 (test_pick.mjs 重新量一遍对照), 按角度近似直线。
export function reachOrigin(p) {
  const d = Math.max(-60, Math.min(85, -p.pitch * 180 / Math.PI)), k = p.eyeK ?? 1, pk = p.proneK || 0, c = p.camPos(); if (pk >= 1) return c;
  const f = (.31 + (d < 0 ? .0058 : .0019) * d) * (1 - k) + (.13 + .0039 * d) * k, h = (.92 - (d < 0 ? -.0003 : .003) * d) * (1 - k) + (1.52 - (d < 0 ? -.0012 : .0038) * d) * k, L = p.leanOffset || { x: 0, y: 0, z: 0 };
  const o = { x: p.x - Math.sin(p.yaw) * f + L.x, y: p.y + (p.jumpY || 0) + h + L.y, z: p.z - Math.cos(p.yaw) * f + L.z };
  return { x: o.x + (c.x - o.x) * pk, y: o.y + (c.y - o.y) * pk, z: o.z + (c.z - o.z) * pk };
}

// 盒子 = [中心 3, 三个半轴向量 9]。射线打到的距离 (起点在盒子里 = 0), 没打到 = Infinity
export function rayBox(o, f, b, pad = 0) {
  const x = b[0] - o.x, y = b[1] - o.y, z = b[2] - o.z; let t0 = 0, t1 = Infinity;
  for (let i = 3; i < 12; i += 3) {
    const L = Math.hypot(b[i], b[i + 1], b[i + 2]); if (L < 1e-6) continue;
    const e = (x * b[i] + y * b[i + 1] + z * b[i + 2]) / L, g = (f.x * b[i] + f.y * b[i + 1] + f.z * b[i + 2]) / L, h = L + pad;
    if (Math.abs(g) < 1e-9) { if (Math.abs(e) > h) return Infinity; continue; }
    const a = (e - h) / g, c = (e + h) / g; t0 = Math.max(t0, Math.min(a, c)); t1 = Math.min(t1, Math.max(a, c)); if (t0 > t1) return Infinity;
  }
  return t0;
}
// 盒子上离射线最近的点 (交替投影几次, 凸的, 收敛很快)
export function nearBox(o, f, b) {
  let t = Math.max(.05, (b[0] - o.x) * f.x + (b[1] - o.y) * f.y + (b[2] - o.z) * f.z), q = null;
  for (let n = 0; n < 6; n++) {
    const x = o.x + f.x * t - b[0], y = o.y + f.y * t - b[1], z = o.z + f.z * t - b[2]; q = { x: b[0], y: b[1], z: b[2] };
    for (let i = 3; i < 12; i += 3) { const l2 = b[i] ** 2 + b[i + 1] ** 2 + b[i + 2] ** 2; if (l2 < 1e-12) continue; const u = Math.max(-1, Math.min(1, (x * b[i] + y * b[i + 1] + z * b[i + 2]) / l2)); q.x += u * b[i]; q.y += u * b[i + 1]; q.z += u * b[i + 2]; }
    t = Math.max(.05, (q.x - o.x) * f.x + (q.y - o.y) * f.y + (q.z - o.z) * f.z);
  }
  return q;
}
const cube = (x, y, z, a, b = a, c = a) => [x, y, z, a, 0, 0, 0, b, 0, 0, 0, c];

const _m = new THREE.Matrix4(), _v = new THREE.Vector3(), _a = new THREE.Vector3(), _q = new THREE.Quaternion();
const turn = (b, d) => { _q.setFromAxisAngle(d.axis, d.open * d.k); const o = []; for (let i = 0; i < 12; i += 3) { _v.set(b[i], b[i + 1], b[i + 2]).applyQuaternion(_q); if (!i) _v.add(d.o); o.push(_v.x, _v.y, _v.z); } return o; };

// 胶囊 → 盒子
function capsule({ a, b, r }) {
  const x = b.x - a.x, y = b.y - a.y, z = b.z - a.z, l = Math.hypot(x, y, z); if (l < .01) return cube(a.x, a.y, a.z, r);
  _a.set(x / l, y / l, z / l); _v.set(0, 1, 0); if (Math.abs(_a.y) > .9) _v.set(1, 0, 0); _v.cross(_a).normalize(); const u = [_v.x * r, _v.y * r, _v.z * r]; _v.cross(_a).multiplyScalar(r); const h = l / 2 + r;
  return [(a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2, _a.x * h, _a.y * h, _a.z * h, ...u, _v.x, _v.y, _v.z];
}

// 每种东西的碰撞盒 (世界坐标)
export function boxesOf(map, kind, ref) {
  const P = map.pick;
  if (kind === 'container') {
    if (ref.boxes) return ref.boxes; const r = P?.byId?.get(map.loot?.containers?.[ref.idx]?.id); ref.side = r?.[2] || null;
    return ref.boxes = r?.[1] || [cube(ref.x, ref.y, ref.z, .3)];
  }
  if (kind === 'loose') {
    if (ref.boxes) return ref.boxes; const g = ref.mesh, mesh = g?.children?.find(m => m.isMesh); if (!mesh || !g.visible) return [cube(ref.x, ref.y, ref.z, .1)];   // 模型还没载入
    mesh.geometry.boundingBox || mesh.geometry.computeBoundingBox(); mesh.updateMatrix(); g.updateMatrix(); _m.multiplyMatrices(g.matrix, mesh.matrix);
    const bb = mesh.geometry.boundingBox, e = _m.elements; bb.getCenter(_v).applyMatrix4(_m); bb.getSize(_a).multiplyScalar(.5); const h = [_a.x, _a.y, _a.z], o = [_v.x, _v.y, _v.z];
    for (let i = 0; i < 3; i++) o.push(e[i * 4] * h[i], e[i * 4 + 1] * h[i], e[i * 4 + 2] * h[i]); return ref.boxes = [o];
  }
  if (kind === 'corpse') {
    if (ref.boxes) return ref.boxes; const ch = ref.bot?.char, B = ch?.hitVolumes ? ch.hitVolumes().map(capsule) : [cube(ref.x, ref.y + .15, ref.z, .4, .2, .4)];
    if (!ch || ch.settled) ref.boxes = B; return B;
  }
  if (kind === 'door') {
    if (ref.pickK === ref.k && ref.boxes) return ref.boxes; let L = P?.d?.[ref.id];
    if (!L) { const l = ref.leaf, y = (ref.ymin + ref.ymax) / 2, n = Math.hypot(l.x, l.z) || 1; L = [[l.x / 2, y, l.z / 2, l.x / 2, 0, l.z / 2, 0, (ref.ymax - ref.ymin) / 2, 0, -l.z / n * .06, 0, l.x / n * .06]]; }
    ref.pickK = ref.k; return ref.boxes = L.map(b => turn(b, ref));
  }
  if (kind === 'switch') return ref.boxes ||= P?.s?.find(s => Math.hypot(s[0][0] - ref.x, s[0][1] - ref.y, s[0][2] - ref.z) < .4)?.[1] || [cube(ref.x, ref.y, ref.z, .12)];
  return [];
}

// pick.json → {byId, d, s, l 柜门在子弹碰撞包里的碰撞体 (doors.js attachLids)}
export const pickData = j => j ? { byId: new Map(j.c.map(c => [c[0], c])), d: j.d, s: j.s, l: j.l } : null;

// 从镜头到 t 之间有没有东西挡着: 离线端只查实体建模和透明碰撞 (玻璃、铁丝网也挡手), 地形不查; 自己的门板 / 盖子不算 (柜门、后备箱盖的碰撞跟着门转, doors.js attachLids)
export function blocked(map, doors, eye, f, t, own = null) {
  if (t <= 0) return false; const S = map.shotCover, W = S || map.cover, lim = t - SLACK;
  const skip = S?.physicsLayers ? i => { const l = S.layerOf(i); if (l !== HIT && l !== GLASS) return true; return !!own?.lid && doors.lidOf.get(i) === own; } : null;
  // 外壳余量只用于实体模型；即便玻璃贴着目标，仍要挡手。仅在余量内有命中时复查。
  const hit = W?.distance(eye, f, t, null, skip);
  if (hit < lim || (hit < t && skip && S.distance(eye, f, t, null, i => S.layerOf(i) !== GLASS || skip(i)) < t)) return true;
  if (!doors) return false; const parts = own?.shotParts && new Set(own.shotParts);
  return doors.shotDistance(eye, f, t, parts ? i => parts.has(i) : null) < t;
}

// list: 可迭代的 [kind, ref]。返回 {kind, ref} 或 null
export function pickTarget(map, doors, p, list, touch = false) {
  const eye = p.camPos(), f = sightDir(p), from = reachOrigin(p), hits = [];   // 按着小眼睛时跟着眼睛走: 离线端的射线挂在镜头节点上 (LootRaycastOrigin = CameraContainer/Cam)
  const limit = (kind, ref) => (kind === 'door' && ref.cls !== 'Trunk' || kind === 'switch' && ref.door ? REACH.door : REACH.loot) + REACH.behind;
  const faces = ref => { const s = ref.side; return !s || -(s[1] * f.x + s[2] * f.y + s[3] * f.z) > s[0]; };
  for (const [kind, ref] of list) {
    const x = (kind === 'door' ? ref.o.x : ref.x) - eye.x, z = (kind === 'door' ? ref.o.z : ref.z) - eye.z, y = (kind === 'door' ? ref.o.y : ref.y) - eye.y; if (x * x + z * z > NEAR * NEAR || y > 3 || y < -4) continue;
    const pad = kind === 'loose' ? LOOSE_PAD : 0, max = limit(kind, ref); for (const b of boxesOf(map, kind, ref)) hits.push({ t: rayBox(eye, f, b, pad), kind, ref, b, max });
  }
  const far = (q, max) => Math.hypot(q.x - from.x, q.y - from.y, q.z - from.z) > max;
  hits.sort((a, b) => a.t - b.t);
  for (const h of hits) {
    if (h.t === Infinity) break; const q = { x: eye.x + f.x * h.t, y: eye.y + f.y * h.t, z: eye.z + f.z * h.t };
    if (h.t < .02 && (h.b[0] - eye.x) * f.x + (h.b[1] - eye.y) * f.y + (h.b[2] - eye.z) * f.z < 0) continue;   // 镜头伸进盒子里了: 看着它的中心那一侧才算
    if (far(q, h.max) || !faces(h.ref) || blocked(map, doors, eye, f, h.t, h.kind === 'door' ? h.ref : null)) continue; return { kind: h.kind, ref: h.ref };
  }
  if (!touch) return null; const near = [];
  for (const h of hits) {
    const q = nearBox(eye, f, h.b), d = Math.hypot(q.x - eye.x, q.y - eye.y, q.z - eye.z) || 1e-6, u = { x: (q.x - eye.x) / d, y: (q.y - eye.y) / d, z: (q.z - eye.z) / d }, a = Math.acos(Math.min(1, u.x * f.x + u.y * f.y + u.z * f.z));
    if (a <= TOUCH_CONE && !far(q, h.max) && faces(h.ref)) near.push({ a, d, u, h });
  }
  near.sort((a, b) => a.a - b.a);
  for (const n of near) if (!blocked(map, doors, eye, n.u, n.d, n.h.kind === 'door' ? n.h.ref : null)) return { kind: n.h.kind, ref: n.h.ref };
  return null;
}
