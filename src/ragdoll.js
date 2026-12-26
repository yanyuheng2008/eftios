// ragdoll.js - 死亡倒地: 原版 EFT 布娃娃 (PC 离线端 commonprefabs/player.bundle 的 Rigidbody / CharacterJoint / 碰撞体)。
// Lite 和离线端都没有人物死亡动画片段 (清单见 analysis/body_anim/INVENTORY.md): 离线端是 Unity 物理布娃娃,
// Lite 是 UE 物理 (属性 DeathImpulse / SetSimulatePhysics)。这里用 XPBD 刚体 (Müller 2020 "Detailed Rigid Body Simulation
// with Extended Position Based Dynamics") 复刻那 12 个刚体、11 个关节:
//   刚体 = 质量 + 碰撞体形状 (胶囊 / 盒 / 球, 骨骼局部), 惯量按形状算; 关节 = 子骨原点处的位置约束 + 扭转 / 摆动限制
//   (Unity CharacterJoint: axis = 扭转轴, swingAxis = swing1 轴, swing2 = axis × swingAxis; 参考姿势 = 绑定姿势的相对旋转)。
//   地面 = 静态几何 (ShotWorld) 向下射线 / 地形高度 / 导航网格高度取最高; 墙 = 每帧沿水平速度打射线得到的竖直面, 子步里当接触解。
// 不是原版的部分 (本项目参数): 子步数、摩擦、睡眠阈值、死亡冲量大小 (原版 DeathImpulse 数值未逆向)、刚体之间不互相碰撞、
// 摆动限制按椭圆投影近似 PhysX 的 swing cone。
import * as THREE from '../lib/three.module.js';
const D2R = Math.PI / 180;
// 本项目参数: 子步、睡眠、摩擦、着地阻尼 (接触地面的刚体速度按 groundDamp/s 衰减, 代替 PhysX 的静止休眠)、
// 角度限制柔度 (XPBD α, 锁死的 swing = 0 轴与地面接触对抗时不抖)、死亡冲量 (N·s)
// settle*: 倒地 settleStart 秒后在 settleRamp 秒内把全身阻尼加到 settleDamp/s (代替 PhysX 的休眠, 不在 maxTime 时突然定住)
// gainA / gainW: 一帧里约束修正 (关节 / 限制 / 接触) 最多能让刚体比这一帧开始时全身最快的再快多少 (重力之外, m/s², rad/s²)——
// 保险: 位置修正除以 1/1200 s 的子步会变成几百 m/s, 尸体被弹飞。wallDepen / groundDepen: 墙面 / 地面推出速度上限 (m/s, 同 PhysX maxDepenetrationVelocity 的作用;
// 地面接触总能抵消这一子步往下的速度, 只有「从重叠里推出来」那部分受限, 薄板内部一下子被顶出来时不会把全身带飞)
export const RAGDOLL_CFG = { substeps: 20, maxTime: 5, sleepTime: 0.4, sleepV: 0.1, sleepW: 0.6, muS: 0.9, muK: 0.6, impulse: 12, contactR: 0.012, groundDamp: 10, limitCompliance: 6e-4, settleStart: 2, settleRamp: 1.5, settleDamp: 10, gainA: 30, gainW: 300, wallDepen: 1, groundDepen: 1 };
const V = () => new THREE.Vector3(), Q = () => new THREE.Quaternion();
const _a = V(), _b = V(), _c = V(), _d = V(), _e = V(), _q = Q(), _q2 = Q(), _q3 = Q(), UP = new THREE.Vector3(0, 1, 0), DOWN = new THREE.Vector3(0, -1, 0);

// XPBD 每帧 20 个同步子步，按约束串行执行。Body.winv/push/iIw 会改写 _a…_d、_q，
// 因此接触臂、方向和旋转向量专用；绝不把这些暂存引用放入刚体或骨骼。
const _arm = V(), _dir = V(), _rot = V(), _tensor = V();
const _delta = Q(), _twist = Q(), _swing = Q(), _correction = Q();

class Body {
  constructor(def, bone) {
    this.def = def; this.bone = bone; this.x = V(); this.q = Q(); this.v = V(); this.w = V(); this.px = V(); this.pq = Q(); this.fx = V(); this.wn = V(); this.wd = 0; this.wall = false;
    const m = def.mass || 1, s = def.shape; this.m = m; this.im = 1 / m; this.c = new THREE.Vector3(...(s?.center || [0, 0, 0])); this.pts = []; this.r = 0.05;
    let I;
    if (s?.type === 'capsule') {
      const r = s.radius, h = s.height, ax = s.axis.map(Math.abs), k = ax.indexOf(Math.max(...ax)), a = 0.5 * m * r * r, p = m * (3 * r * r + h * h) / 12;
      I = [p, p, p]; I[k] = a; const half = Math.max(0, h / 2 - r), e = new THREE.Vector3(...s.axis).normalize().multiplyScalar(half);
      this.pts.push([e.clone(), r], [e.clone().negate(), r], [V(), r]); this.r = r; this.half = half; this.axis = new THREE.Vector3(...s.axis).normalize();
    } else if (s?.type === 'box') {
      const [x, y, z] = s.size; I = [m * (y * y + z * z) / 12, m * (x * x + z * z) / 12, m * (x * x + y * y) / 12];
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) this.pts.push([new THREE.Vector3(sx * x / 2, sy * y / 2, sz * z / 2), RAGDOLL_CFG.contactR]);
      this.r = Math.min(x, y, z) / 2;
    } else { const r = s?.radius || 0.1; I = [0.4 * m * r * r, 0.4 * m * r * r, 0.4 * m * r * r]; this.pts.push([V(), r]); this.r = r; }
    this.iI = new THREE.Vector3(1 / I[0], 1 / I[1], 1 / I[2]);
  }
  iIw(v, out) { _q.copy(this.q).invert(); out.copy(v).applyQuaternion(_q); out.x *= this.iI.x; out.y *= this.iI.y; out.z *= this.iI.z; return out.applyQuaternion(this.q); }
  rotate(dv, s = 1) {
    const q = this.q, x = dv.x * s, y = dv.y * s, z = dv.z * s, qx = q.x, qy = q.y, qz = q.z, qw = q.w;
    q.x += 0.5 * (x * qw + y * qz - z * qy); q.y += 0.5 * (y * qw + z * qx - x * qz); q.z += 0.5 * (z * qw + x * qy - y * qx); q.w += 0.5 * (-x * qx - y * qy - z * qz); q.normalize();
  }
  winv(r, n) { _a.crossVectors(r, n); this.iIw(_a, _b); return this.im + _a.dot(_b); }   // 1/m + (r×n)·I⁻¹(r×n)
  push(p, r, s) { this.x.addScaledVector(p, s * this.im); _c.crossVectors(r, p); this.iIw(_c, _d); this.rotate(_d, s); }
  worldPt(o, out) { return out.copy(o).applyQuaternion(this.q).add(this.x); }
}

const quatBasis = (X, Y, Z) => Q().setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z));
function toRotVec(q, out) {   // 单位四元数 → 旋转向量 (轴 × 角)
  let { x, y, z, w } = q; if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  const s = Math.hypot(x, y, z); if (s < 1e-9) return out.set(0, 0, 0);
  const a = 2 * Math.atan2(s, w); return out.set(x / s * a, y / s * a, z / s * a);
}

export class Ragdoll {
  // ch: Character (P/W 是死亡这一帧的模型空间姿势); def: ragdoll.json; opts: {map, y (落脚高度), velocity: Vector3 世界, impulse: {dir: Vector3, bone}}
  constructor(ch, def, opts = {}) {
    this.ch = ch; this.lib = ch.lib; this.opts = opts; this.map = opts.map || null; this.floorY = opts.y ?? ch.root.position.y; this.t = 0; this.still = 0; this.done = false;
    const lib = this.lib, I = lib.index; ch.root.updateMatrixWorld(true);
    const Mw = ch.inner.matrixWorld, qMw = Q().setFromRotationMatrix(Mw); this.Minv = Mw.clone().invert(); this.qMinv = qMw.clone().invert();
    this.bodies = []; this.byBone = new Map();
    for (const bd of def.bodies) {
      const i = I[bd.bone]; if (i === undefined) continue; const b = new Body(bd, i);
      b.q.copy(qMw).multiply(ch.W[i]); b.x.copy(ch.P[i]).applyMatrix4(Mw).add(_a.copy(b.c).applyQuaternion(b.q)); b.fx.copy(b.x);
      this.bodies.push(b); this.byBone.set(bd.bone, b);
    }
    this.joints = [];
    for (const jd of def.joints) {
      const c = this.byBone.get(jd.bone), p = this.byBone.get(jd.parent); if (!c || !p) continue;
      const anchor = new THREE.Vector3(...jd.anchor), rc = anchor.clone().sub(c.c), A = c.worldPt(rc, V()), rp = A.clone().sub(p.x).applyQuaternion(_q.copy(p.q).invert());
      const X = new THREE.Vector3(...jd.axis).normalize(), Y0 = new THREE.Vector3(...jd.swingAxis), Y = Y0.addScaledVector(X, -Y0.dot(X)).normalize(), Z = X.clone().cross(Y).normalize();
      const jc = quatBasis(X, Y, Z), ref = lib.Wb[p.bone].clone().invert().multiply(lib.Wb[c.bone]), jp = ref.clone().multiply(jc);
      this.joints.push({ c, p, rc, rp, jc, jp, jcInv: jc.clone().invert(), lo: jd.twist[0] * D2R, hi: jd.twist[1] * D2R, s1: jd.swing1 * D2R, s2: jd.swing2 * D2R });
    }
    // 初速度: 身体整体速度 + 命中部位冲量
    const v0 = opts.velocity || V(); for (const b of this.bodies) b.v.copy(v0);
    const hit = opts.impulse && this.byBone.get(opts.impulse.bone);
    if (hit && opts.impulse.dir) hit.v.addScaledVector(opts.impulse.dir, (opts.impulse.mag ?? RAGDOLL_CFG.impulse) * hit.im);
    // 不参与模拟的骨骼保持死亡这一帧的局部变换; 模拟骨骼的父链按骨骼顺序重算
    this.sim = new Map(this.bodies.map(b => [b.bone, b]));
    this.ground = new Map();
  }
  // 每帧每个刚体: 静态几何 (楼板 / 箱子等) 向下射线给一个平面, 没有就用导航高度; 地形在每个接触点上单独查 (坡地上不再按刚体中心当成台阶)
  // 射线从刚体中心出发 (这一帧与上一帧起点取高的那个, 一帧内掉穿薄楼板也接得住): 比中心还高的面说明刚体已经钻到那块东西
  // 底下 (挂车板、车架、桌面), 不能当地面; 三角形是双面的, 起点再往上抬就会把板子的底面当地面——以前从 +0.6 m 出发,
  // 会把板面当地面一下子顶上去, 尸体飞到几十米高
  groundAt(x, y, z) {
    const m = this.map; let g = -Infinity;
    // 渲染离线端场景时用离线端碰撞包 (map.shotCover, 跳过 Water: EFT 尸体层不碰水), 否则 Lite 的 map.cover
    const cov = m?.shotCover ?? m?.cover;
    if (cov) { const d = cov.distance(_e.set(x, y, z), DOWN, 2.6, null, cov.bodySkip); if (Number.isFinite(d)) g = y - d; }
    if (!Number.isFinite(g) && !(m?.terrain || m?.pcTerrain) && m?.locate) { const l = m.locate(x, z, y, 1.5); if (l) g = l.y; }
    return g;
  }
  groundPt(b, x, y, z) {
    const m = this.map; let g = b.gy;
    if (m?.terrain || m?.pcTerrain) { const h = m.terrainHeight(x, z); if (h > -999 && h <= y + 0.6 && h > g) g = h; }
    return Number.isFinite(g) ? g : this.floorY;
  }
  step(dt) {
    if (this.done) return false; if (!(dt > 0)) return true;   // 恢复暂停的第一帧 dt = 0: 子步长做除数会算出 NaN, 尸体 / 死亡镜头就没了
    dt = Math.min(dt, 1 / 20); this.t += dt;
    const cov = this.map?.shotCover ?? this.map?.cover, C = RAGDOLL_CFG; let vs = 0, ws = 0;
    for (const b of this.bodies) { vs = Math.max(vs, b.v.length()); ws = Math.max(ws, b.w.length()); }
    this.vcap = vs + (9.81 + C.gainA) * dt; this.wcap = ws + C.gainW * dt;
    for (const b of this.bodies) {
      b.gy = this.groundAt(b.x.x, Math.max(b.x.y, b.fx.y), b.x.z); b.fx.copy(b.x);
      // 墙: 沿这一帧预计的水平位移打一条射线, 挡住就给这一帧一个竖直墙面, 子步里和地面一样当接触解。
      // 以前是子步之后把刚体中心瞬移回挡点前: 关节一下子拉开 1–2 cm, 下一个子步合上就是几十 m/s, 尸体炸开
      b.wall = false; const vh = Math.hypot(b.v.x, b.v.z);
      if (cov && vh > 1e-3) { _b.set(b.v.x / vh, 0, b.v.z / vh); const L = vh * dt + b.r + 0.02, d = Math.min(cov.distance(_c.copy(b.x), _b, L, null, cov.bodySkip), this.map.doors?.panelDistance?.(_c, _b, L) ?? Infinity);   // 门板不在碰撞包里, 按 doors.js 的实际开合位置挡
        if (Number.isFinite(d)) { b.wall = true; b.wn.set(-_b.x, 0, -_b.z); b.wd = b.wn.dot(_c.copy(b.x).addScaledVector(_b, d)); } }
    }
    const n = RAGDOLL_CFG.substeps, h = dt / n; this.h = h;
    for (let k = 0; k < n; k++) this.substep(h);
    this.writeBones();
    let vmax = 0, wmax = 0; for (const b of this.bodies) { vmax = Math.max(vmax, b.v.length()); wmax = Math.max(wmax, b.w.length()); }
    this.still = vmax < RAGDOLL_CFG.sleepV && wmax < RAGDOLL_CFG.sleepW ? this.still + dt : 0;
    if (this.still > RAGDOLL_CFG.sleepTime || this.t > RAGDOLL_CFG.maxTime) this.done = true;
    return !this.done;
  }
  substep(h) {
    const g = -9.81, C = RAGDOLL_CFG, vcap = this.vcap, wcap = this.wcap;
    for (const b of this.bodies) {
      b.px.copy(b.x); b.pq.copy(b.q); b.vy0 = Math.max(0, b.v.y); b.vn0 = b.wall ? Math.max(0, b.v.dot(b.wn)) : 0;
      b.v.y += g * h; b.vin = b.v.y; b.x.addScaledVector(b.v, h);
      const ad = Math.max(0, 1 - (b.def.angularDrag ?? 0.05) * h); b.w.multiplyScalar(ad); b.rotate(b.w, h);
    }
    for (const j of this.joints) { this.solveJoint(j); this.solveLimit(j, h); }
    for (const b of this.bodies) b.touch = this.solveContacts(b);
    const damp = Math.max(0, 1 - C.groundDamp * h);
    const settle = Math.max(0, 1 - C.settleDamp * Math.min(1, Math.max(0, (this.t - C.settleStart) / C.settleRamp)) * h);
    for (const b of this.bodies) {
      b.v.subVectors(b.x, b.px).divideScalar(h);
      _q.copy(b.q).multiply(_q2.copy(b.pq).invert()); const s = _q.w < 0 ? -2 / h : 2 / h; b.w.set(_q.x * s, _q.y * s, _q.z * s);
      // 接触 = 恢复系数 0: 推出穿入只改位置, 不能变成向上的速度 (位置差 / 子步 1/1200 s, 推 0.3 m 就是几百 m/s)
      if (b.pushed && b.v.y > b.vy0) b.v.y = b.vy0;
      if (b.pushedW) { const vn = b.v.dot(b.wn); if (vn > b.vn0) b.v.addScaledVector(b.wn, b.vn0 - vn); }
      const vl = b.v.length(), wl = b.w.length(); if (vl > vcap) b.v.multiplyScalar(vcap / vl); if (wl > wcap) b.w.multiplyScalar(wcap / wl);
      if (b.touch) { b.v.multiplyScalar(damp); b.w.multiplyScalar(damp); }
      if (settle < 1) { b.v.multiplyScalar(settle); b.w.multiplyScalar(settle); }
    }
  }
  solveJoint(j) {
    const { c, p } = j, ac = c.worldPt(j.rc, _arm), ap = p.worldPt(j.rp, _dir), d = ap.sub(ac), L = d.length(); if (L < 1e-7) return;
    const nrm = d.divideScalar(L), rc = ac.sub(c.x), rpw = _e.copy(j.rp).applyQuaternion(p.q), wsum = c.winv(rc, nrm) + p.winv(rpw, nrm);
    const lam = L / wsum, imp = nrm.multiplyScalar(lam); c.push(imp, rc, 1); p.push(imp, rpw, -1);
  }
  solveLimit(j, h) {
    const { c, p } = j, alpha = RAGDOLL_CFG.limitCompliance / (h * h);
    const qa = _q.copy(p.q).multiply(j.jp), qb = _q2.copy(c.q).multiply(j.jc), d = _delta.copy(qa).invert().multiply(qb);
    if (d.w < 0) { d.x = -d.x; d.y = -d.y; d.z = -d.z; d.w = -d.w; }
    const tl = Math.hypot(d.x, d.w), tw = tl > 1e-9 ? _twist.set(d.x / tl, 0, 0, d.w / tl) : _twist.identity();
    const sw = _swing.copy(d).multiply(_correction.copy(tw).invert()); let th = 2 * Math.atan2(tw.x, tw.w); if (th > Math.PI) th -= 2 * Math.PI; if (th < -Math.PI) th += 2 * Math.PI;
    const rv = toRotVec(sw, _rot); let fy = rv.y, fz = rv.z;
    const thc = Math.max(j.lo, Math.min(j.hi, th));
    if (j.s1 > 0 && j.s2 > 0) { const e = (fy / j.s1) ** 2 + (fz / j.s2) ** 2; if (e > 1) { const k = 1 / Math.sqrt(e); fy *= k; fz *= k; } }
    else { fy = j.s1 > 0 ? Math.max(-j.s1, Math.min(j.s1, fy)) : 0; fz = j.s2 > 0 ? Math.max(-j.s2, Math.min(j.s2, fz)) : 0; }
    if (Math.abs(thc - th) < 1e-6 && Math.abs(fy - rv.y) < 1e-6 && Math.abs(fz - rv.z) < 1e-6 && Math.abs(rv.x) < 1e-6) return;
    const sa = Math.hypot(fy, fz), swc = sa > 1e-9 ? _swing.setFromAxisAngle(_a.set(0, fy / sa, fz / sa), sa) : _swing.identity();
    const dc = swc.multiply(_twist.setFromAxisAngle(_b.set(1, 0, 0), thc));
    const target = _correction.copy(qa).multiply(dc).multiply(j.jcInv), dq = target.multiply(_q3.copy(c.q).invert()), rot = toRotVec(dq, _rot);
    const ang = rot.length(); if (ang < 1e-7) return; const nrm = rot.divideScalar(ang);
    const wc = c.iIw(nrm, _tensor).dot(nrm), wp = p.iIw(nrm, _tensor).dot(nrm), imp = nrm.multiplyScalar(ang / (wc + wp + alpha));
    c.rotate(c.iIw(imp, _tensor), 1); p.rotate(p.iIw(imp, _tensor), -1);
  }
  solveContacts(b) {
    let touch = false; b.pushed = false; b.pushedW = false;
    // 墙面只管刚体中心 (射线只量了中心那一高度; 墙面是无限大的竖直面, 盒子的角可能在墙的上下方), 只推出、不加摩擦, 推出速度有上限
    if (b.wall) { const pen = b.wd + b.r - b.x.dot(b.wn); if (pen > 0) { b.x.addScaledVector(b.wn, Math.min(pen, RAGDOLL_CFG.wallDepen * this.h)); b.pushedW = true; } }
    for (let i = 0; i < b.pts.length; i++) {
      const pt = b.pts[i], o = pt[0], r = pt[1];
      const w = b.worldPt(o, _arm), gy = this.groundPt(b, w.x, w.y, w.z), pen = gy + r - w.y; if (pen <= -0.003) continue; touch = true; if (pen <= 0) continue;
      w.y -= r; const arm = w.sub(b.x), wn = b.winv(arm, UP), ln = Math.min(pen, (Math.max(0, -b.vin) + RAGDOLL_CFG.groundDepen) * this.h) / wn;
      b.push(_e.set(0, ln, 0), arm, 1); b.pushed = true;
      // 静 / 动摩擦: 接触点这一子步的切向位移
      const prev = _a.copy(o).applyQuaternion(b.pq).add(b.px); prev.y -= r;
      const now = b.worldPt(o, _dir); now.y -= r; const dp = now.sub(prev); dp.y = 0; const dl = dp.length(); if (dl < 1e-9) continue;
      const tdir = dp.divideScalar(-dl), arm2 = b.worldPt(o, _arm).sub(b.x); arm2.y -= r;
      const wt = b.winv(arm2, tdir), lt = dl / wt, lim = ln * RAGDOLL_CFG.muS;
      b.push(tdir.multiplyScalar(lt < lim ? lt : ln * RAGDOLL_CFG.muK), arm2, 1);
    }
    return touch;
  }
  // 刚体 → 骨骼: 模拟骨骼按世界姿势, 其余骨骼保留死亡帧的局部变换 (Unity 布娃娃里非刚体骨骼跟着父骨走)
  writeBones() {
    const ch = this.ch, lib = this.lib, par = lib.parent, n = lib.names.length;
    for (let i = 0; i < n; i++) {
      const p = par[i], b = this.sim.get(i);
      if (b) {
        ch.W[i].copy(this.qMinv).multiply(b.q);
        ch.P[i].copy(_a.copy(b.c).applyQuaternion(b.q).negate().add(b.x)).applyMatrix4(this.Minv);
        if (p >= 0) {
          _q.copy(ch.W[p]).invert(); ch.L[i].copy(_q).multiply(ch.W[i]);
          ch.bones[i].position.copy(ch.P[i]).sub(ch.P[p]).applyQuaternion(_q);
        } else { ch.L[i].copy(ch.W[i]); ch.bones[i].position.copy(ch.P[i]); }
      } else if (p >= 0) { ch.W[i].copy(ch.W[p]).multiply(ch.L[i]); ch.P[i].copy(ch.bones[i].position).applyQuaternion(ch.W[p]).add(ch.P[p]); }
      ch.bones[i].quaternion.copy(ch.L[i]);
    }
  }
}
