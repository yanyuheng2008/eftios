// recoil.js - 后坐: PC 离线端 NewShotRecoil (2026-12-21 用 GameAssembly.dll 自己的函数重核, analysis/gunfeel/README.md; 对拍 tools/test_recoil_ga.mjs ← tools/gen_ga_recoil_fixture.py)
// 弹簧 / 回落路径 / 镜头转动跟随这几段和 Lite 的移植逐条相同, 所以仍按 Lite 的写法和 UE 单位存 (下面的 0x669… 地址是 libUnreal.so); 离线端另有的:
//   POSE_POWER 按姿势的三轴强度 (0x1375580)、开镜 ×0.75 (0xb9d900)、每枪一套每发曲线 (模板 WeaponRecoilSettings, 0x41089b0)、开火后镜头位移跟随变速 (0x186a6a0 / 0x39e4640 / 0x1d5f9d0)、
//   视野缩放修正 fovComp (0x3673770)、待机晃动 IdleSway (0x1253a30 / 0x2dba240)
// —— 以下是 Lite 部分的说明 ——
// 状态块 R = 武器组件 +0xe70, 参数按 Loadout.json (recoil / source_new_shot / recoil_view / groups / weapon_curves) 填, 偏移见 paramsFromLoadout。
//   shot()   = 0x6695480 每发: 冲量加到 手转 / 手移 / 镜头转 三个弹簧上
//   frame()  = 0x6695878 每帧: 1/60 s 固定步弹簧 (累计夹 0.15 s) + 两步之间插值 → out[9] = 手转 (俯仰, 偏航, 横滚 °) / 手移 (厘米) / 镜头转 (°)
//   curves() = 0x669525c 每发一次性曲线 (按距上一发的秒数) → cur[9] = 手移 / 手转 / 镜头转
//   follow() = 0x66960a4 开镜时镜头跟手: 四元数 q (平滑跟随 手转 × 开镜混合)、位移 cam (平滑跟随 瞄准点因后坐产生的位移 × 开镜混合)
//   camQuat()= 0x6787940 (非倍镜部分) 镜头后坐四元数 = q ⊗ Quat(镜头转, 俯仰按开镜混合换成调和组合)
//   pose()   = 武器 tick 0x67821d4 (0x6785050 起) 套到第一人称: 全部骨骼 X → Qr·(X − P) + P + 手移, Qr = Quat(手转 + 曲线手转), P = Weapon_root_anim ⊗ pivot_cm
// 镜头: 玩家镜头 0x64bcb98 取 0x678809c 的变换 {rot = camQuat, 位移 = cam} 乘在视角的局部空间里; 第一人称网格不跟着它转 (挂在未加后坐的镜头组件上)。
// 全部按 UE 单位 (厘米 / 度, X 前 Y 右 Z 上); 单精度的地方照原版用 Math.fround, 对拍 tools/test_recoil.mjs ← tools/gen_recoil_fixture.py (unicorn 跑原函数)。
const F = Math.fround;
const F60 = F(1 / 60), F15 = F(0.15), INV24 = F(16777215);
const DEG2RAD_F = F(0.0174533), D2R_HALF = Math.PI / 360, R2D = 180 / Math.PI;
const F95 = F(0.95), F02 = F(0.2), F7_9 = F(7.9), F0_1 = F(0.1), F1E5 = F(1e-5), F001 = F(0.01), FM001 = F(-0.01), F0001 = F(0.001), F07 = F(0.7);

// rand() & 0xffffff / 16777215 (单精度)
const rnd01 = (r) => F(F(r() & 0xffffff) / INV24);
export function lcg(seed) { let x = seed >>> 0; return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x >>> 1; }; }
export const mathRand = () => (Math.random() * 0x80000000) >>> 0;

// Aiming.RecoilX / Y / ZIntensityByPose (客户端 TestGlobals): 上抬 / 偏航 / 后顶 的力按姿势打折
export const POSE_POWER = { stand: [1, 1, 1], crouch: [0.7, 0.7, 0.7], prone: [0.6, 0.7, 0.7] };
// Aiming.ProceduralIntensityByPose: 腰射晃动按姿势打折
export const POSE_SWAY = { stand: 1, crouch: 0.7, prone: 0.6 };
// 枪整体沿前后方向压缩到 S 倍 (胸腔缩放), 不修正的话画面上的俯仰 / 偏航会放大 1/S: 角 ← atan(tan(角)·S) (0x3673770)
export const fovComp = (deg, S = 1) => S === 1 ? deg : Math.atan(Math.tan(deg * Math.PI / 180) * S) * 180 / Math.PI;

// Hermite 关键帧 {time, value, in, out} (单精度, 与 0x6695878 / 0x669525c 的运算顺序相同); 超出两端取端点值
function curveAt(keys, t) {
  const n = keys.length; if (!n) return 0;
  if (keys[0][0] >= t) return keys[0][1];
  for (let i = 1; i < n; i++) {
    const k1 = keys[i]; if (k1[0] < t) continue;
    const k0 = keys[i - 1], d = F(k1[0] - k0[0]), u = F(F(t - k0[0]) / d), u2 = F(u * u), u3 = F(u * u2);
    const h10 = F(u + F(u3 - F(u2 + u2))), h11 = F(u3 - u2), h01 = F(F(u2 * 3) - F(u3 + u3)), h00 = F(F(F(u3 + u3) - F(u2 * 3)) + 1);
    let s = F(F(k0[1] * h00) + F(k0[3] * F(d * h10))); s = F(F(k1[1] * h01) + s); return F(F(k1[2] * F(d * h11)) + s);
  }
  return keys[n - 1][1];
}

const xy = (o, d = [0, 0]) => (o && typeof o === 'object' ? [+o.x || 0, +o.y || 0] : d);
// Loadout 一项 → 参数 (装枪 0x65bf008 写进 R 的字段; 单精度字段在这里先 fround)
export function paramsFromLoadout(l) {
  const r = l.recoil, s = l.source_new_shot, v = l.recoil_view;
  const groups = (l.groups || []).map(g => ({ start: g.StartShotIndex | 0, end: g.EndShotIndex | 0, rr: xy(g.ShotRecoilRadianRange).map(F), rot: xy(g.ShotRecoilRotationStrength).map(F), pos: xy(g.ShotRecoilPositionStrength).map(F) }));
  const curves = [], wc = l.weapon_curves;
  if (wc?.Enable) for (const c of wc.Values || []) {
    const p = c.Process; if (!c.Enable || !p || !['HandsRotation', 'HandsPosition', 'CameraRotation'].includes(c.Target) || !'XYZ'.includes(p.ComponentType) || !p.ComponentType) continue;
    curves.push({ group: c.Target === 'HandsPosition' ? 1 : c.Target === 'CameraRotation' ? 2 : 0, comp: 'XYZ'.indexOf(p.ComponentType), lo: F(p.CurveValueMultiply), hi: F(p.CurveAimingValueMultiply), time: F(p.CurveTimeMultiply),
      keys: (p.TransformationCurve?.Keys || []).map(k => [F(k.time), F(k.value), F(k.inTangent), F(k.outTangent)]) });
  }
  const hp = s.HandPositionRecoil, cr = s.CameraRotationRecoil;
  return {
    stableIdx: r.RecoilStableIndexShot | 0, pps: s.ProgressPowerShot | 0, mod: [1, 1],                                          // R+0 / +4 / +8 (改装系数, 出厂 1)
    retSpeed: F(r.return_speed), damp: F(r.RecoilDampingHandRotation), cat: F(r.RecoilCategoryMultiplierHandRotation),     // +0x10..
    rotPow: F(r.rotation_power), posPow: F(r.position_power), cam: F(r.RecoilCamera), angle: F(r.RecoilAngle), disp: F(r.RecolDispersion),
    pathOff: F(r.RecoilReturnPathOffsetHandRotation), pathDamp: F(r.RecoilReturnPathDampingHandRotation), stableStep: F(r.RecoilStableAngleIncreaseStep),
    rotRange: xy(s.BasicRecoilRotationStrengthRange), posRange: xy(s.BasicRecoilPositionStrengthRange),                        // +0x40 / +0x50 (double)
    pras: xy(r.ProgressRecoilAngleOnStable), pv: xy(r.PostRecoilVerticalRangeHandRotation), ph: xy(r.PostRecoilHorizontalRangeHandRotation),
    posRet: F(hp.ReturnSpeed), posDamp: F(hp.Damping), camRet: F(cr.ReturnSpeed), camDamp: F(cr.Damping),                   // +0x90..
    pivot: (v.pivot_cm || [0, 0, 0]).slice(0, 3), center: (v.rotation_center_cm || [0, 0, -17]).slice(0, 3), cas: (v.camera_angle_speed || [0.1, 0.2]).slice(0, 2),
    camStep: F(v.camera_angle_step ?? 0.1), steady: F(v.camera_steady_rate ?? 8), shotRate: F(v.camera_shot_rate ?? 7), backMul: F(v.back_multiplier ?? 1),
    camHold: v.camera_hold ?? 0, camBlend: v.camera_blend ?? 0, hip: l.hip || null,   // 离线端: 开火后镜头跟随变速保持的秒数 / 之后回到平时值的速度 (每秒); 腰射晃动参数
    groups, retCurve: (s.HandRotationRecoil?.ReturnSpeedCurve?.m_Curve || []).map(k => [F(k.time), F(k.value), F(k.inSlope), F(k.outSlope)]), curves,
  };
}

// game/assets/weapons/recoil.json (tools/export_recoil.py): models = Lite 29 把 (Loadout 原值 + piv 转动中心, UE 厘米),
// items = 离线端整枪 (借用 motion 那把的块, 逐枪字段按 PC 离线端 EFT 模板换算, 不是原版数据)
export const RECOIL = { models: {}, items: {}, zero: {}, ready: false };
export function setRecoilData(j) { if (j) { Object.assign(RECOIL.models, j.models); Object.assign(RECOIL.items, j.items); Object.assign(RECOIL.zero, j.zero); RECOIL.ready = true; _spec.clear(); } return RECOIL; }
export function loadRecoil(url = './assets/weapons/recoil.json') {
  return RECOIL.promise || (RECOIL.promise = fetch(url).then(r => r.ok ? r.json() : null).then(setRecoilData).catch(() => RECOIL));
}
const _spec = new Map();
// 当前瞄具的归零距离 (米): 瞄具 = 模板 CalibrationDistances 第一档, 机瞄 = 枪的 IronSightRange (离线端 0xe043a0 按它算出固定的出弹方向)
export const zeroRange = (def, sight, i = 0) => { const z = RECOIL.zero[sight]; return z ? z[i] ?? z[0] : RECOIL.items[def?.id]?.zero ?? 50; };
// 物品定义 → {P (参数), piv (转动中心, UE 厘米), key}; rig = 第一人称用的动作 (raid.js 的 model), 转动中心跟动作走
export function recoilSpec(def, rig = null) {
  if (!def || !RECOIL.ready) return null;
  const k = def.id + '|' + rig; if (_spec.has(k)) return _spec.get(k);
  const lite = RECOIL.models[def.model], it = RECOIL.items[def.id];
  // PC 离线端 (tools/export_recoil.py offline_block): 数值全取 EFT 模板 / 预制体, 转动中心按本族动作的待机姿势; 有就用它 (Lite 原有的枪也用)
  if (it?.src === 'pc-offline') { const s = { P: paramsFromLoadout(it), piv: it.piv, pivRot: it.pivRot || it.piv, key: 'eft:' + def.id }; _spec.set(k, s); return s; }
  let base = lite || (it && RECOIL.models[it.m]) || RECOIL.models[def.motion] || RECOIL.models[rig], l = base;
  if (base && !lite && it) l = { ...base, recoil: { ...base.recoil, ...it.recoil }, groups: it.groups || base.groups };
  const s = base ? { P: paramsFromLoadout(l), piv: (RECOIL.models[rig] || base).piv, key: lite ? def.model : it ? 'offline:' + it.m : 'motion:' + (def.motion || rig) } : null;
  _spec.set(k, s); return s;
}

// ---------- UE 数学 (FRotator 是 俯仰 / 偏航 / 横滚, 度) ----------
export function rotQuat(p, y, r, o = [0, 0, 0, 1]) {   // FRotator::Quaternion (0x26bceb0)
  const sp = Math.sin(p * D2R_HALF), cp = Math.cos(p * D2R_HALF), sy = Math.sin(y * D2R_HALF), cy = Math.cos(y * D2R_HALF), sr = Math.sin(r * D2R_HALF), cr = Math.cos(r * D2R_HALF);
  o[0] = cr * sp * sy - sr * cp * cy; o[1] = -cr * sp * cy - sr * cp * sy; o[2] = cr * cp * sy - sr * sp * cy; o[3] = cr * cp * cy + sr * sp * sy; return o;
}
const fastAsin = (v) => {   // FMath::FastAsin (单精度 7 阶)
  const nn = v >= 0, x = F(Math.abs(v)), root = F(Math.sqrt(F(Math.max(0, F(1 - x)))));
  let r = F(F(F(F(F(F(F(F(F(F(F(F(F(F(-0.0012624911 * x) + F(0.0066700901)) * x) - F(0.0170881256)) * x) + F(0.0308918810)) * x) - F(0.0501743046)) * x) + F(0.0889789874)) * x) - F(0.2145988016)) * x) + F(1.5707963050));
  r = F(r * root); return nn ? F(F(1.5707963050) - r) : F(r - F(1.5707963050));
};
export function quatRot(q) {   // FQuat::Rotator (0x26bd388)
  const [X, Y, Z, W] = q, st = Z * X - W * Y, yy = 2 * (W * Z + X * Y), yx = 1 - 2 * (Y * Y + Z * Z);
  if (st < -0.4999995) { const yaw = Math.atan2(yy, yx) * R2D; return [-90, yaw, normAxis(-yaw - 2 * Math.atan2(X, W) * R2D)]; }
  if (st > 0.4999995) { const yaw = Math.atan2(yy, yx) * R2D; return [90, yaw, normAxis(yaw - 2 * Math.atan2(X, W) * R2D)]; }
  return [fastAsin(2 * st) * R2D, Math.atan2(yy, yx) * R2D, Math.atan2(-2 * (W * X + Y * Z), 1 - 2 * (X * X + Y * Y)) * R2D];
}
const normAxis = (a) => { a %= 360; if (a < 0) a += 360; return a > 180 ? a - 360 : a; };
export function slerpId(q, t, o = [0, 0, 0, 1]) {   // FQuat::Slerp(Identity, q, t) (0x26c59b4), 已归一化
  const raw = q[3], cosom = Math.abs(raw); let s0, s1;
  if (cosom < 0.9998999834060669) { const om = Math.acos(cosom), inv = 1 / Math.sin(om); s0 = Math.sin((1 - t) * om) * inv; s1 = Math.sin(t * om) * inv; } else { s0 = 1 - t; s1 = t; }
  if (raw < 0) s1 = -s1;
  o[0] = s1 * q[0]; o[1] = s1 * q[1]; o[2] = s1 * q[2]; o[3] = s0 + s1 * q[3]; return qnorm(o, o);
}
function qnorm(q, o, tol = 1.0000000116860974e-08) {
  const l2 = q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3];
  if (!(l2 >= tol)) { o[0] = o[1] = o[2] = 0; o[3] = 1; return o; }
  const k = 1 / Math.sqrt(l2); o[0] = q[0] * k; o[1] = q[1] * k; o[2] = q[2] * k; o[3] = q[3] * k; return o;
}
export function qmul(a, b, o = [0, 0, 0, 1]) {   // a ⊗ b (Hamilton, 0x6787940 的组合)
  const x = a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], y = a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0];
  const z = a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], w = a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2];
  o[0] = x; o[1] = y; o[2] = z; o[3] = w; return o;
}
export function qrot(q, v, o = [0, 0, 0]) {   // FQuat::RotateVector
  const tx = 2 * (q[1] * v[2] - q[2] * v[1]), ty = 2 * (q[2] * v[0] - q[0] * v[2]), tz = 2 * (q[0] * v[1] - q[1] * v[0]);
  o[0] = v[0] + q[3] * tx + (q[1] * tz - q[2] * ty); o[1] = v[1] + q[3] * ty + (q[2] * tx - q[0] * tz); o[2] = v[2] + q[3] * tz + (q[0] * ty - q[1] * tx); return o;
}

export class Recoil {
  constructor(P, rand = mathRand) {
    this.P = P; this.rand = rand;
    this.h = [0, 0, 0]; this.hv = [0, 0, 0]; this.ih = [0, 0, 0];      // 手转 弹簧 R+0x170 / 速度 +0x188 / 冲量 +0x1a0
    this.p = [0, 0, 0]; this.pv = [0, 0, 0]; this.ip = [0, 0, 0];      // 手移 +0x1b8 / +0x1d0 / +0x1e8
    this.c = [0, 0, 0]; this.cv = [0, 0, 0]; this.ic = [0, 0, 0];      // 镜头转 +0x200 / +0x218 / +0x230
    this.sp = [0, 0, 0]; this.tg = [0, 0, 0]; this.hp = [0, 0, 0];     // 稳定点 +0x248 / 稳定后随机目标 +0x260 / 上一步手转 +0x278
    this.prev = new Float64Array(9); this.out = new Float64Array(9);   // +0x290 / +0x128
    this.cam = [0, 0, 0]; this.q = [0, 0, 0, 1]; this.qh = [0, 0, 0, 1]; this.cas = 0;   // +0x2d8 / +0x2f0 / +0x310 / +0x330
    this.tx = 0; this.tz = 0; this.acc = 0; this.t = 0; this.rs = 0; this.angAdd = 0; this.off = 0; this.h0 = 0; this.dir = 0;   // +0x338 +0x340 +0x348 +0x34c +0x350 +0x354 +0x358 +0x35c +0x364
    this.n = 0; this.stable = false; this.need = false; this.ret = false;   // +0x360 +0x368 +0x369 +0x36a
  }
  reset() { const P = this.P, r = this.rand; Object.assign(this, new Recoil(P, r)); }
  // 0x6695480 (R, 蹲下 [0x12f9], 全自动 [0x12fa], -, ammo_recoil_force); 离线端 0x377ec50: pose 可以直接给三轴强度 POSE_POWER[…]
  shot(pose, auto, arf) {
    const P = this.P, old = auto ? this.n : 0, n = old + 1; this.n = n;
    if (n === P.stableIdx && !this.stable) { this.stable = true; this.sp[0] = this.h[0]; this.sp[1] = this.h[1]; this.sp[2] = this.h[2]; }
    let prog = 1;
    if (n >= P.pps) { let m = n < P.stableIdx ? n : P.stableIdx; if (!(m > 1)) m = 1; prog = F(F(m) / F(P.stableIdx)); }
    let lo = F(P.angle - P.disp), hi = F(P.angle + P.disp); const ra = [0, 0], pa = [0, 0];
    for (const g of P.groups) if (n >= g.start && old < g.end) { lo = F(lo + g.rr[0]); hi = F(hi + g.rr[1]); ra[0] += g.rot[0]; ra[1] += g.rot[1]; pa[0] += g.pos[0]; pa[1] += g.pos[1]; }
    if (this.stable) {
      let a = F(this.angAdd + P.stableStep); const mx = F(P.pras[1]), mn = F(P.pras[0]);
      a = a < mx ? a : mx; a = a > mn ? a : mn; lo = F(lo - a); hi = F(hi + a); this.angAdd = a;
    }
    const r1 = rnd01(this.rand), r2 = rnd01(this.rand), r3 = rnd01(this.rand);
    if (this.stable) this.hv[0] = this.hv[1] = this.hv[2] = 0;
    const K = Array.isArray(pose) ? pose : null, k = K ? F(K[0]) : pose ? F07 : 1, ky = K ? F(K[1]) : k, kz = K ? F(K[2]) : k, kb = kz < P.backMul ? kz : P.backMul, f = F(arf);
    const bmin = pa[0] + P.posRange[0] * P.posPow, bmax = pa[1] + P.posRange[1] * P.posPow;
    this.ip[1] += (bmin + (bmax - bmin) * r3) * f * kb * 0.0007;
    const ang = F(lo + F(F(hi - lo) * r1)), rad = F(ang * DEG2RAD_F), sn = F(Math.sin(rad)), cs = F(Math.cos(rad));
    const rmin = ra[0] + P.rotRange[0] * P.rotPow, rmax = ra[1] + P.rotRange[1] * P.rotPow, rf = F((rmin + (rmax - rmin) * r2) * f);
    const vx = F(F(F(-sn * rf) * P.mod[0]) * k), vy = F(F(F(cs * rf) * P.mod[1]) * ky);
    this.ic[0] += vx * P.cam; this.ic[1] -= vy * P.cam;
    this.ih[0] += 0.15 * vx * P.cat * prog; this.ih[2] += prog * (0.15 * vy * P.cat);
    this.need = true; this.ret = true;
  }
  // 0x6695878 (R, 按住连发, dt, 开镜混合)
  frame(hold, dt, ads) {
    const P = this.P, h = this.h, hv = this.hv, out = this.out, prev = this.prev; dt = F(dt); ads = F(ads);
    let acc = F(F(this.acc + dt)); acc = acc < F15 ? acc : F15; this.acc = acc;
    if (acc >= F60) {
      const kimp = F(F(ads * -0.25) + 1);
      do {
        prev[0] = -h[0]; prev[1] = h[2]; prev[2] = h[1]; prev[3] = -100 * this.p[1]; prev[4] = 100 * this.p[0]; prev[5] = this.p[2] * 100; prev[6] = -this.c[0]; prev[7] = this.c[1]; prev[8] = -this.c[2];
        this.acc = acc = F(acc - F60);
        if (!hold) { this.n = 0; this.stable = false; this.angAdd = 0; }
        if (this.need) {
          const l2 = F(h[0] * h[0] + h[1] * h[1] + h[2] * h[2]);
          hv[0] = this.ih[0] * kimp + hv[0]; hv[1] = this.ih[1] * kimp + hv[1]; hv[2] = this.ih[2] * kimp + hv[2]; this.ih[0] = this.ih[1] = this.ih[2] = 0;
          this.t = this.t > l2 ? l2 : this.t;
          if (this.stable) {
            const r = F(F(rnd01(this.rand) * F7_9) + F0_1), tg = this.tg;
            tg[0] = this.sp[0] + hv[0] * r; tg[1] = this.sp[1] + hv[1] * r; tg[2] = this.sp[2] + hv[2] * r;
            const dx = tg[0] - h[0], dy = tg[1] - h[1], dz = tg[2] - h[2];
            if (Math.sqrt(dx * dx + dy * dy + dz * dz) > 0.95) { tg[2] = h[2] + dz * 0.95; tg[0] = h[0] + dx * F95; tg[1] = h[1] + dy * F95; }
          }
        }
        if (!hold) this.rs = F(P.retSpeed * curveAt(P.retCurve, this.t));
        if (this.need && hold && !this.stable) {
          let prog = 1;
          if (this.n >= P.pps) { let m = this.n < P.stableIdx ? this.n : P.stableIdx; if (!(m > 1)) m = 1; prog = F(F(m) / F(P.stableIdx)); }
          this.rs = F(prog * this.rs);
        }
        this.t = F(this.t + F60);
        hv[0] *= P.damp; hv[1] *= P.damp; hv[2] *= P.damp;
        let d0, d1, d2;
        if (this.stable) { d0 = (this.tg[0] - h[0]) * F02; d1 = (this.tg[1] - h[1]) * F02; d2 = (this.tg[2] - h[2]) * 0.2; }
        else { const rs = this.rs; hv[0] -= h[0] * rs; hv[1] -= h[1] * rs; hv[2] -= h[2] * rs; d0 = hv[0]; d1 = hv[1]; d2 = hv[2]; }
        h[0] += d0; h[1] += d1; h[2] += d2;
        let toF24 = false;
        if (h[0] < this.hp[0] && this.ret) {   // 回落中 (俯仰在减小): 重新挑回位目标
          if (this.dir >= 1) this.tz = h[2] + (P.ph[1] - h[2]) * rnd01(this.rand);
          else if (this.dir < 0) this.tz = P.ph[0] + (h[2] - P.ph[0]) * rnd01(this.rand);
          this.tx = P.pv[0] + (P.pv[1] - P.pv[0]) * rnd01(this.rand);
          this.h0 = F(h[0]); this.off = F(Math.abs(h[0] * P.retSpeed) * P.pathOff);
          this.dir = h[2] > 0 ? 1 : h[2] < 0 ? -1 : (Math.trunc(F(rnd01(this.rand) * 2)) >= 1 ? 1 : -1);
          toF24 = !hold;
        } else if (!hold) {
          if (this.ret) {
            this.off = F(P.pathDamp * this.off);
            if (this.off < F0001) this.ret = false; else hv[2] += this.dir > 0 ? this.off : -this.off;
          }
          toF24 = true;
        }
        if (toF24 && Math.abs(this.h0) > F1E5) {
          let s2 = F(h[0]); s2 = s2 < FM001 ? s2 : FM001; s2 = this.h0 < s2 ? s2 : this.h0;
          let s = F(1 - Math.abs(F(s2 / this.h0))); s = s < 1 ? s : 1; s = s > F001 ? s : F001; s = F(s * F001);
          h[0] += (this.tx - h[0]) * s; h[2] += (this.tz - h[2]) * s;
        }
        // 手移 / 镜头弹簧: v = (冲量 + v − x·回位) × 阻尼; x += v
        const p = this.p, pv = this.pv, c = this.c, cv = this.cv;
        for (let i = 0; i < 3; i++) {
          pv[i] = (this.ip[i] + pv[i] - p[i] * P.posRet) * P.posDamp; p[i] += pv[i]; this.ip[i] = 0;
          cv[i] = (this.ic[i] + cv[i] - c[i] * P.camRet) * P.camDamp; c[i] += cv[i]; this.ic[i] = 0;
        }
        this.need = false; this.hp[0] = h[0]; this.hp[1] = h[1]; this.hp[2] = h[2];
      } while (acc >= F60);
    }
    const a = F(acc / F60), p = this.p, c = this.c;
    const cur0 = -h[0], cur1 = h[2], cur2 = h[1], cur3 = -100 * p[1], cur4 = 100 * p[0], cur5 = p[2] * 100, cur6 = -c[0], cur7 = c[1], cur8 = -c[2];
    out[0] = prev[0] + (cur0 - prev[0]) * a; out[1] = prev[1] + (cur1 - prev[1]) * a; out[2] = prev[2] + (cur2 - prev[2]) * a;
    out[3] = prev[3] + (cur3 - prev[3]) * a; out[4] = prev[4] + (cur4 - prev[4]) * a; out[5] = prev[5] + (cur5 - prev[5]) * a;
    out[6] = prev[6] + (cur6 - prev[6]) * a; out[7] = prev[7] + (cur7 - prev[7]) * a; out[8] = prev[8] + (cur8 - prev[8]) * a;
    return out;
  }
  // 0x669525c (R, 距上一发秒数, 开镜混合) → [手移 3 (厘米), 手转 3, 镜头转 3]; t < 0 全 0
  curves(t, ads, o = new Float64Array(9)) {
    t = F(t); ads = F(ads); o.fill(0); if (t < 0) return o; const A = [0, 0, 0], B = [0, 0, 0], C = [0, 0, 0];
    for (const c of this.P.curves) {
      const v = curveAt(c.keys, F(c.time * t)), k = F(c.lo + F(F(c.hi - c.lo) * ads)), acc = c.group === 0 ? A : c.group === 1 ? B : C;
      acc[c.comp] += F(v * k);
    }
    o[0] = -100 * B[1]; o[1] = 100 * B[0]; o[2] = B[2] * 100; o[3] = -A[0]; o[4] = A[2]; o[5] = A[1]; o[6] = -C[0]; o[7] = C[1]; o[8] = -C[2];
    return o;
  }
  // 0x66960a4 (R, 按住连发, &瞄准点位移 vec (厘米), dt, 开镜混合, 距上一发秒数, W[0x2f0] (改装系数, 出厂 1))
  follow(hold, vec, dt, ads, tss, k = 1) {
    const P = this.P, step = hold ? P.camStep : -P.camStep; dt = F(dt); ads = F(ads); tss = F(tss); k = F(k);
    let a = F(this.cas + F(step * dt)); const c1 = F(P.cas[1]), c0 = F(P.cas[0]); a = a < c1 ? a : c1; a = a > c0 ? a : c0; this.cas = a;
    if (!hold || !this.stable) rotQuat(this.out[0], this.out[1], this.out[2], this.qh);
    const q = slerpId(this.qh, ads, _q);
    let s = F(F(F(a - c1) * ads) + c1); s = s < 1 ? s : 1; s = s > 0 ? s : 0;
    const al = F(1 - F(Math.pow(F(1 - s), F(dt * 60)))), pq = this.q, dot = q[0] * pq[0] + q[1] * pq[1] + q[2] * pq[2] + q[3] * pq[3], w = dot >= 0 ? 1 - al : -(1 - al);
    qnorm([q[0] * al + pq[0] * w, q[1] * al + pq[1] * w, q[2] * al + pq[2] * w, q[3] * al + pq[3] * w], pq);
    let rate;
    if (P.camHold) {   // 离线端: 开火后 camHold 秒内用 CameraSnap × 2, 再按每秒 camBlend 走回平时值; k = 开镜速度 (0x1d5f9d0)
      const d = P.steady - P.shotRate, m = Math.max(0, tss - P.camHold) * P.camBlend; rate = -(m >= Math.abs(d) ? P.steady : P.shotRate + Math.sign(d) * m) * k;
    } else { let u = F(tss / F02); u = u < 1 ? u : 1; u = u > 0 ? u : 0; rate = -F(F(P.shotRate + F(u * F(P.steady - P.shotRate))) * k); }
    const e0 = F(1 - F(Math.exp(F(-8 * dt)))), e1 = F(1 - F(Math.exp(F(rate * dt))));
    const cam = this.cam; cam[0] += (vec[0] * ads - cam[0]) * e0; cam[1] += (vec[1] * ads - cam[1]) * e1; cam[2] += (vec[2] * ads - cam[2]) * e1;
  }
  // 0x6787940 (非倍镜): 镜头后坐四元数; camRot = 镜头转 (out[6..8] + cur[6..8])
  camQuat(camRot, ads, o = [0, 0, 0, 1]) {
    if (this.P.camHold) return qmul(this.q, rotQuat(camRot[0], camRot[1], camRot[2], _q2), o);   // 离线端 (0x1b713f0 末尾): 镜头弹簧 + 曲线直接加上去, 没有 Lite 的调和组合
    const ps = quatRot(this.q)[0], d0 = Math.max(this.out[0] - ps, 0) || 0, d1 = camRot[0] < 0 ? 0 : camRot[0], s = d0 + d1;
    const pitch = camRot[0] + (d1 * d0 / (s < 1e-8 ? 1e-8 : s) - camRot[0]) * ads;
    return qmul(this.q, rotQuat(pitch, camRot[1], camRot[2], _q2), o);
  }
}
const _q = [0, 0, 0, 1], _q2 = [0, 0, 0, 1];

// 站着不动时枪和手的动静 (离线端 BreathEffector, 每 1/60 秒 0x2dba240、每发 0x1253a30; 对拍 tools/test_recoil_ga.mjs ← gen_ga_sway_fixture.py), 三层叠在一起:
//   off  加在后坐手转上: 腰射随机游走 (约 ±1°, 连射往上跳且变大, 开镜 = 0); 手抖 / 手臂骨折时换成手抖
//   rot / z  呼吸推手转弹簧和手移弹簧: 上下约半度、枪上下约 1 厘米 (3.4 秒一个来回), 再加很小的随机横滚 / 偏航; 体力越低随机部分越大越快; 开镜约 × 0.42
//   cam  缺氧时镜头跟着喘
// 角度 = [俯仰 (向上为正), 偏航 (向右为正), 横滚], 度; z 厘米
const HR = (rows) => rows.map(r => ({ t: r[0], v: r[1], i: r[2], o: r[3] }));
const AMP_K = HR([[.05, .07, -.08593, -.00257], [1, .03, 0, 0]]), DELAY_K = HR([[-.09687, .2376, -.4, .01669], [.08282, .2406, .01669, 2.54534], [.2, .3831, .9433, .49686], [1, .50443, -.00397, -.4]]);
const HARD_K = HR([[.00915, .67875, .3196, .3196], [.08261, .6304, -.6583, -9.21488], [.15, .25, -.48555, -.48555], [1.00118, .1, -.03345, .11002]]), LACK_K = HR([[0, 0, 2.44629, 2.44629], [.9, 1, .09288, .09288]]);
const WAVE_K = HR([[0, 0, .00179, .00179], [1.45845, .1001, .00192, .00192], [1.62383, .10012, .00171, .00171], [3.19665, -.00046, 0, 0], [3.4273, -.00079, -.00533, -.00533]]);
function curve(K, t) {
  if (t <= K[0].t) return K[0].v; const n = K.length - 1; if (t >= K[n].t) return K[n].v; let k = 1; while (K[k].t < t) k++;
  const a = K[k - 1], b = K[k], d = b.t - a.t, x = (t - a.t) / d, x2 = x * x, x3 = x2 * x; return a.v * (2 * x3 - 3 * x2 + 1) + a.o * d * (x3 - 2 * x2 + x) + b.v * (3 * x2 - 2 * x3) + b.i * d * (x3 - x2);
}
class Wander {   // 0x1e3dbf0: 每 min–max 秒换一次目标 (±幅度), 速度朝目标改 hard 这么多
  constructor(amp, min, max, hard, rnd) { this.amp = amp; this.min = min; this.max = max; this.hard = hard; this.rnd = rnd; this.t = 0; this.v = 0; this.x = 0; }
  get(dt) {
    if ((this.t -= dt) < 0) { const d = this.t = this.min + (this.max - this.min) * this.rnd(); this.v += ((this.amp * (2 * this.rnd() - 1) - this.x) / d - this.v) * this.hard; }
    return this.x += this.v * dt;
  }
}
const clampTo = (v, a, b) => Math.min(b, Math.max(a, v)), FULL = { aiming: false, power: 1, energy: 1, oxygen: 1, hold: false, tremor: false, fracture: false };
export class IdleSway {
  constructor(hip = [0.16, 0.2, 7], rnd = Math.random) {
    this.hip = hip; this.rnd = rnd; const W = (...a) => new Wander(...a, rnd);
    this.by = W(.03, .25, .5, .1); this.bx = W(.05, .25, .5, .1); this.x = W(1.1, .2, .7, .1); this.z = W(1.2, .2, .7, .1); this.trem = [W(.1, .02, .1, .95), W(.5, .02, .1, .925), W(.05, .02, .3, .89)];
    this.g = 0; this.since = 9; this.acc = 0; this.o = [0, 0, 0]; this.wave = 0; this.rock = 0; this.pace = 0; this.gasp = 0;   // wave / rock: 呼吸相位 (秒)
    this.r = [0, 0, 0]; this.rv = [0, 0, 0]; this.p = 0; this.pv = 0; this.c = 0; this.cv = 0; this.amount = 1;   // amount: 总幅度系数 (以后接设置里的「待机晃动」)
    this.off = [0, 0, 0]; this.rot = [0, 0, 0]; this.lift = 0; this.cam = 0;
  }
  gain() { return Math.max(0, this.g - Math.max(0, this.since - this.hip[1]) * this.hip[2]); }
  // 每发: 幅度 += max(0, 增量 − (√幅度 − 1)·0.2); 随机游走快进 0.33–0.6 秒; 俯仰只往上
  shot(aiming, power = 1) {
    if (aiming) return; const g = this.gain(); this.g = g + Math.max(0, this.hip[0] - (Math.sqrt(g) - 1) * 0.2); this.since = 0;
    this.x.amp = this.z.amp = clampTo(this.g + 1, 0, 3); this.x.hard = this.z.hard = 0.15;
    const step = () => 0.33 + 0.27 * this.rnd(), x = this.x.get(step()), z = this.z.get(step());
    this.o[0] = Math.min(this.o[0], x) * power; this.o[1] = 0; this.o[2] = z * 0.5 * power; this.emit();
  }
  // S: aiming 开镜, power 姿势 (POSE_SWAY), energy 手臂 / 腿部体力里较低的 (0–1), oxygen 氧气 (0–1), hold 屏息, tremor 手抖, fracture 手臂骨折
  tick(dt, S = FULL) { this.acc = Math.min(0.15, this.acc + dt); while (this.acc >= 1 / 60) { this.acc -= 1 / 60; this.step(1 / 60, S); } this.emit(); }
  step(dt, S) {
    const aim = !!S.aiming, I = S.power * (aim ? .75 : 1), en = clampTo(S.energy ?? 1, .05, S.fracture ? .3 : 1), o = this.o; this.since += dt; let calm = 1, amp;
    if (S.hold) calm = amp = .15;   // 屏息: 全部压到 15%, 呼吸节奏停在屏住那一刻
    else { const L = clampTo(curve(LACK_K, S.oxygen ?? 1), 0, 1); amp = clampTo(4 + ((aim ? .75 : 1) - 4) * L, 1, 1.5) * I; this.pace = clampTo(4 - 3 * L, 1, 2.5) * dt; this.gasp = (2 - 2 * L) * I; }
    const by = this.by, bx = this.bx; by.amp = curve(AMP_K, en); by.max = bx.max = curve(DELAY_K, en); by.min = bx.min = by.max * .5; by.hard = curve(HARD_K, en);
    const y = by.get(dt), x = bx.get(dt), F = I * calm, f = [2 * (1 - en) * Math.max(0, -y) * F, y * F, x * F]; let tx = 0, ty = 0, tz = 0;
    if (S.tremor || S.fracture) {
      const d = dt * (S.tremor ? 1 : .5) * calm; tx = this.trem[0].get(d); ty = this.trem[1].get(d) * I; tz = this.trem[2].get(d) * I;
      if (S.fracture && !aim) tx += ((100 / .3 - 1) * en + 1) * Math.max(0, y); tx *= I;
    } else if (!aim) { this.x.amp = this.z.amp = clampTo(Math.sqrt(this.gain()) + 1, 0, 3); this.x.hard = this.z.hard = Math.max(.1, .15 - this.since * 2); tx = this.x.get(dt) * I; tz = this.z.get(dt) * I; }
    const dx = tx - o[0], dy = ty - o[1], dz = tz - o[2], k = dx * dx + dy * dy + dz * dz > 0.01 ? 0.1 : 1; o[0] += dx * k; o[1] += dy * k; o[2] += dz * k;   // 差 0.1° 以内直接取, 跳变大才每步靠近 10%
    const T = WAVE_K[4].t, w = curve(WAVE_K, (this.wave += this.pace) % T) * amp, q = curve(WAVE_K, (this.rock += this.pace) % T) * this.gasp * amp; f[0] += .33 * w;
    const inK = aim ? .5625 : 1, r = this.r, rv = this.rv; for (let i = 0; i < 3; i++) { rv[i] = (rv[i] + f[i] * inK - r[i] * .066) * .66; r[i] += rv[i]; }   // HandsRotation / HandsPosition / CameraRotation 弹簧 0x19dadb0
    this.pv = (this.pv + w * inK - this.p * .1) * .45; this.p += this.pv; this.cv = (this.cv + q - this.c * .05) * .5; this.c += this.cv;
  }
  emit() { const { o, r, amount: k } = this; this.off[0] = -o[0] * k; this.off[1] = o[2] * k; this.off[2] = o[1] * k; this.rot[0] = -r[0] * k; this.rot[1] = r[2] * k; this.rot[2] = r[1] * k; this.lift = this.p * k; this.cam = -this.c * k; }
}

// 武器 tick (0x6785050 起, 不含晃动 / 墙姿 / 移动惯性): 手转 Qr = Quat(out[0..2] + cur[3..5]), 手移 = out[3..5] + cur[0..2] (厘米),
// 全部骨骼 X → Qr·(X − piv) + piv + 手移 (piv = Weapon_root_anim 参考姿势 ⊗ pivot_cm)。返回 {q, t} (UE 厘米), 以及瞄准点位移 vec
// (= 该变换下 −aim 点减去不加后坐时的 −aim 点, aim = 开镜偏移 [0x1338], UE 厘米) 给 follow 用。
// S: 胸腔缩放 (俯仰 / 偏航先过 fovComp); idle: IdleSway (off 并进手转; rot 先绕 pivRot = RotationCenter 转、不过 fovComp, lift 抬高, 见 0x3673770 / 0x2aa2ff0)
export function poseRecoil(out, cur, piv, aim, R = { q: [0, 0, 0, 1], t: [0, 0, 0], vec: [0, 0, 0] }, S = 1, idle = null, pivRot = piv) {
  const I = idle ? idle.off : _zero3;
  rotQuat(fovComp(out[0] + cur[3] + I[0], S), fovComp(out[1] + cur[4] + I[1], S), out[2] + cur[5] + I[2], R.q);
  const pp = [out[3] + cur[0] + (idle?.fwd || 0), out[4] + cur[1] + (idle?.side || 0), out[5] + cur[2] + (idle ? idle.lift : 0)], r = qrot(R.q, piv, _v);
  R.t[0] = piv[0] - r[0] + pp[0]; R.t[1] = piv[1] - r[1] + pp[1]; R.t[2] = piv[2] - r[2] + pp[2];   // X → q·X + t
  if (idle) { const q = rotQuat(idle.rot[0], idle.rot[1], idle.rot[2], _q3), c = qrot(q, pivRot, _v), d = qrot(R.q, [pivRot[0] - c[0], pivRot[1] - c[1], pivRot[2] - c[2]], _v2); for (let i = 0; i < 3; i++) R.t[i] += d[i]; qmul([...R.q], q, R.q); }
  const m = qrot(R.q, [-aim[0], -aim[1], -aim[2]], _v2);
  R.vec[0] = m[0] + R.t[0] + aim[0]; R.vec[1] = m[1] + R.t[1] + aim[1]; R.vec[2] = m[2] + R.t[2] + aim[2];
  return R;
}
const _v = [0, 0, 0], _v2 = [0, 0, 0], _zero3 = [0, 0, 0], _q3 = [0, 0, 0, 1];
