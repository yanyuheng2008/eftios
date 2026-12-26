// doorbatch.js - 不在转的门合在一起画: 一扇门三到六个部件 (门板、把手、锁、合页), 每个部件单独一次绘制, 楼房多的地方光门就有一两百次 (储备站军营 178 次, 占整帧的一成半)。
//   同一种部件 (同一个几何) 用一个实例化网格, 装着附近全部不在转的门; 画面里看得见两个以上就用它一次画完, 只有一个就照旧自己画, 一个都没有就不画。
//   画面外 / 墙后的同类一起画了也看不见, 只多几个顶点; 换来的是转身时不用每帧重传实例矩阵 (2026-12-23 联想平板: 每帧按看得见的重排重传, 比不合还慢)。
//   画出来不到 3 个像素的部件 (远处的把手、锁) 不算看得见。玻璃的不合。
//   原来的网格不动: 不让它画靠 sdcSkip (lib/three.module.js projectObject 认), 影子 (shadows.js) 照旧直接画它们。开着倍镜画中画时不合 (镜内是另一个视锥)。
//   localStorage.sdc_doorbatch = '0' 关掉对照
import * as THREE from '../lib/three.module.js';
import { isDecal } from './meshbatch.js';

const TINY = 3, SELF = 0, ALL = 1, NONE = 2, _f = new THREE.Frustum(), _m = new THREE.Matrix4(), still = () => {};
const own = (m) => m?.sdcOf || m;   // 门用的是材质的影子 (meshbatch.plainOf), 实例化要原来那份
export class DoorBatch {
  constructor(doors) {
    this.doors = doors; this.bins = new Map(); this.kinds = []; this.sig = NaN; this.on = globalThis.localStorage?.getItem('sdc_doorbatch') !== '0'; this.stats = { parts: 0, draws: 0, tiny: 0, packs: 0 };
    // 转过 / 刚载到网格的门: 矩阵重算时顺便把记着的包围球作废
    const G = doors.group, u = G.updateMatrixWorld; G.updateMatrixWorld = (...a) => { if (doors.turned?.size) { for (const d of doors.turned) d.sdcParts = null; this.sig = NaN; } return u.apply(G, a); };
  }
  bin(mesh) {   // 不能合的返回 null
    let b = this.bins.get(mesh.geometry); if (b !== undefined) return b; const ms = [].concat(mesh.material).map(own);
    b = ms.some((m) => !m || m.transparent && !isDecal(m) || m.userData.water) ? null : { geo: mesh.geometry, mats: ms, im: null, cap: 0, list: [], state: SELF, seen: 0, tiny: 0 }; this.bins.set(mesh.geometry, b); if (b) this.kinds.push(b); return b;
  }
  grow(b, n) {
    const old = b.im, cap = b.cap = Math.max(4, Math.ceil(n * 1.5)), im = b.im = new THREE.InstancedMesh(b.geo, b.mats.length === 1 ? b.mats[0] : b.mats, cap); if (old) { this.doors.group.remove(old); old.dispose(); }
    im.name = 'doorbatch'; im.matrixAutoUpdate = false; im.updateMatrixWorld = still; im.sdcStill = true; im.castShadow = false; im.receiveShadow = true; im.visible = false; im.count = 0; im.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity); if (!b.mats.some((m) => !isDecal(m))) im.renderOrder = -1;
    this.doors.group.add(im); return im;
  }
  set(b, state) { if (b.state === state) return; b.state = state; if (b.im) b.im.visible = state === ALL; for (const m of b.list) m.sdcSkip = state !== SELF; }
  off() { for (const b of this.kinds) this.set(b, SELF); }   // 全部还给原来的网格自己画
  // 一扇门的部件和它们的包围球 (世界坐标), 转过以后重算
  parts(d) {
    const out = [], B = d.sdcBall ||= new THREE.Sphere(); let first = true;
    for (const m of d.pivot.children) { if (!m.isMesh) continue; const g = m.geometry; if (!g.boundingSphere) g.computeBoundingSphere(); const s = g.boundingSphere.clone().applyMatrix4(m.matrixWorld); if (first) B.copy(s); else B.union(s); first = false; out.push({ m, s, b: this.bin(m) }); }
    out.n = d.pivot.children.length; return d.sdcParts = out;
  }
  // 附近的门换了 / 有门开始转、停下: 重新装箱, 传一次矩阵
  pack() {
    for (const b of this.kinds) { this.set(b, SELF); b.list.length = 0; }
    for (const d of this.doors.list) if (d.pivot?.visible && d.k === d.target && d.sdcParts) for (const p of d.sdcParts) if (p.b && p.m.visible) p.b.list.push(p.m);
    for (const b of this.kinds) { const L = b.list; if (L.length < 2) { if (b.im) b.im.count = 0; continue; } const im = b.cap < L.length ? this.grow(b, L.length) : b.im, A = im.instanceMatrix; for (let q = 0; q < L.length; q++) A.array.set(L[q].matrixWorld.elements, q * 16); A.clearUpdateRanges(); A.addUpdateRange(0, L.length * 16); A.needsUpdate = true; im.count = L.length; }
    this.stats.packs++;
  }
  // 每帧开画前 (raid.renderFrame, hideWalled 之后): 被墙挡住的 (nV = 0) 不算看得见。pxPerM = 1 米外 1 米宽占多少像素
  update(camera, pxPerM, lens = false) {
    const D = this.doors, L = D.list; if (!this.on || lens) { this.off(); return; } D.group.updateMatrixWorld();   // 这一帧转过的门先算好矩阵 (场景更新矩阵时就不用再算)
    let h = L.length; for (let i = 0; i < L.length; i++) { const d = L[i], P = d.pivot; if (!P?.visible) continue; if (!d.sdcParts || d.sdcParts.n !== P.children.length) { this.parts(d); this.sig = NaN; } h = Math.imul(h ^ i << 1 ^ (d.k === d.target ? 1 : 0), 16777619) | 0; }
    if (h !== this.sig) { this.pack(); this.sig = h; }
    const S = this.stats, K = this.kinds; S.parts = S.draws = S.tiny = 0; for (let i = 0; i < K.length; i++) K[i].seen = K[i].tiny = 0;
    camera.updateMatrixWorld(); _f.setFromProjectionMatrix(_m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)); const cp = camera.matrixWorld.elements, x = cp[12], y = cp[13], z = cp[14], k = 2 * pxPerM;
    for (let i = 0; i < L.length; i++) {
      const d = L[i]; if (!d.pivot?.visible || d.k !== d.target || !_f.intersectsSphere(d.sdcBall)) continue; const Q = d.sdcParts;
      for (let q = 0; q < Q.length; q++) { const p = Q[q], b = p.b; if (!b || p.m.nV === 0) continue; const c = p.s.center, r = p.s.radius, dx = c.x - x, dy = c.y - y, dz = c.z - z, far = Math.sqrt(dx * dx + dy * dy + dz * dz) - r; if (far > 0 && r * k < TINY * far) b.tiny++; else if (b.seen > 1 || _f.intersectsSphere(p.s)) b.seen++; }
    }
    for (let i = 0; i < K.length; i++) { const b = K[i], s = b.list.length < 2 ? SELF : b.seen > 1 ? ALL : b.seen === 1 ? SELF : NONE; this.set(b, s); if (s === ALL) { S.draws++; S.parts += b.list.length; } S.tiny += b.tiny; }
  }
  dispose() { this.off(); for (const b of this.kinds) if (b.im) { this.doors.group.remove(b.im); b.im.dispose(); } this.bins.clear(); this.kinds.length = 0; this.sig = NaN; for (const d of this.doors.list) d.sdcParts = null; }
}
