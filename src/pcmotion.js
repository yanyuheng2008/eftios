// pcmotion.js - 第三人称基础移动按 PC 离线端原版 Bot 动画控制器 (BaseBotAnimController Base Layer) 播放。
// 数据: assets/characters/pcmotion.{json,bin} (tools/export_pcmotion.py): 101 个片段 (int16)、14 个状态的原版混合树和状态转换。
//   Idle_Aim (Level 1D) / MOVE (Direct_X·Direct_Y 自由笛卡尔 2D → 每个方向 Speed·Level 自由笛卡尔 2D: crouch_slow / crouch / crouch_run /
//   walk_slow / walk / run) / Sprint / Transition_Sprint_to_Stand / Turn_Left|Right_90_Aim / Jump_* / Land_* / Fall / Fall_End。
// 参数 (本项目从速度 / 朝向算出来, 原版由角色控制器给):
//   Inert = 在移动; Direct_X / Direct_Y = 本地移动方向 (按方形归一, 和键盘输入一样斜向是 (±1, ±1)); Level = 1 − 蹲;
//   Speed = 让混合出的根运动速度等于实际速度 (原版 BaseBotRootMotionTable 就是按混合树采样根运动生成的, 这里用片段自己的根位移重算);
//   DeltaRotation = 身体偏航 − 瞄准偏航 (度): 站着不动时身体不跟着转, 超过 ±45° 播 90° 转身 (根运动转过身体), 上身靠 Additive_Aiming 的左右列扭过去;
//   IsJumping / Landing = 离地 / 着地; FootStep (片段里的浮点曲线, 正 / 负 = 哪只脚在前) 从正在播的片段取, 决定 MOVE <-> Sprint 从哪个相位接。
// 过渡照 Unity: 两个状态同时继续播, 线性交叉淡化, 目标状态从 offset 相位开始, 淡化途中不再转换。叠加层 (botmotion.js) 和握枪在这之后算,
// 所以淡化只混「基础姿势」; 原来冻住上一帧画完的姿势去混, 叠加层等于算了两遍, 每次换状态手和头一帧跳 6–24 厘米 (analysis/motion_audit/REPORT.md)。
import * as THREE from '../lib/three.module.js';
import { BodyMotion } from './bodymotion.js';
const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const wrap = a => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;

export async function loadPCMotion(base, stem = 'pcmotion') {
  const [m, b] = await Promise.all([fetch(base + '/' + stem + '.json'), fetch(base + '/' + stem + '.bin')]);
  if (!m.ok || !b.ok) throw Error('PC motion data missing');
  const meta = await m.json(), raw = new Int16Array(await b.arrayBuffer()), f = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i += 7) {
    f[i] = raw[i] * meta.pScale; f[i + 1] = raw[i + 1] * meta.pScale; f[i + 2] = raw[i + 2] * meta.pScale;
    const x = raw[i + 3] * meta.qScale, y = raw[i + 4] * meta.qScale, z = raw[i + 5] * meta.qScale, w = raw[i + 6] * meta.qScale, l = 1 / (Math.hypot(x, y, z, w) || 1);
    f[i + 3] = x * l; f[i + 4] = y * l; f[i + 5] = z * l; f[i + 6] = w * l;
  }
  return new BodyMotion(meta, f.buffer);
}

// ---------- Unity 混合树求权重 (BlendTreeType 0 Simple1D, 1 SimpleDirectional2D, 2 FreeformDirectional2D, 3 FreeformCartesian2D, 4 Direct) ----------
function gradientBand(pts, x, y, h) {   // Johansen 梯度带插值 (Unity 自由笛卡尔); 方向型 (2) 这里也按笛卡尔算 (本项目用到的树里没有 2)。结果写进 h
  const n = pts.length; let s = 0;
  for (let i = 0; i < n; i++) {
    let m = 1; const xi = pts[i][0], yi = pts[i][1], px = x - xi, py = y - yi;
    for (let j = 0; j < n; j++) { if (j === i) continue; const dx = pts[j][0] - xi, dy = pts[j][1] - yi, d2 = dx * dx + dy * dy; if (d2 < 1e-12) continue; m = Math.min(m, 1 - (px * dx + py * dy) / d2); }
    s += h[i] = Math.max(0, m);
  }
  s ||= 1; for (let i = 0; i < n; i++) h[i] /= s; return h;
}
function simpleDirectional(pts, p) {
  const n = pts.length, w = new Array(n).fill(0), mag = Math.hypot(p[0], p[1]), c = pts.findIndex(q => Math.abs(q[0]) + Math.abs(q[1]) < 1e-6);
  if (mag < 1e-6) { if (c >= 0) w[c] = 1; else w.fill(1 / n); return w; }
  const ang = Math.atan2(p[1], p[0]), dirs = pts.map((q, i) => [Math.atan2(q[1], q[0]), i]).filter(([, i]) => i !== c).sort((a, b) => a[0] - b[0]);
  let k = dirs.findIndex(([a]) => a > ang); if (k < 0) k = 0; const A = dirs[(k - 1 + dirs.length) % dirs.length][1], B = dirs[k][1];
  const [ax, ay] = pts[A], [bx, by] = pts[B], det = ax * by - ay * bx;
  let a = det ? (p[0] * by - p[1] * bx) / det : 0.5, b = det ? (ax * p[1] - ay * p[0]) / det : 0.5;
  a = Math.max(0, a); b = Math.max(0, b);
  if (c < 0 || a + b >= 1) { const s = a + b || 1; w[A] += a / s; w[B] += b / s; } else { w[A] += a; w[B] += b; w[c] += 1 - a - b; }
  return w;
}
// 每个结点的权重写在它自己的数组里 (结点上的 ws, 一棵树里同一结点不会嵌套求值); out 传进来就接着填, 不新建
export function evalTree(nodes, P, out = new Map(), i = 0, w = 1) {
  const n = nodes[i]; if (w <= 1e-6 || !n) return out;
  if (n.clip) { out.set(n.clip, (out.get(n.clip) || 0) + w); return out; }
  const ch = n.children; let ws = n.ws ||= new Float64Array(ch.length);
  if (n.type === 0) {
    const v = P[n.param] ?? 0, t = n.thresholds; ws.fill(0);
    if (v <= t[0]) ws[0] = 1; else if (v >= t[t.length - 1]) ws[t.length - 1] = 1;
    else for (let k = 1; k < t.length; k++) if (v <= t[k]) { const a = (v - t[k - 1]) / (t[k] - t[k - 1] || 1); ws[k - 1] = 1 - a; ws[k] = a; break; }
  } else if (n.type === 4) { const D = n.directParams; for (let k = 0; k < ch.length; k++) ws[k] = D && k < D.length ? P[D[k]] ?? 0 : 0; }
  else if (n.type === 1) ws = simpleDirectional(n.positions, [P[n.param] ?? 0, P[n.paramY] ?? 0]);
  else gradientBand(n.positions, P[n.param] ?? 0, P[n.paramY] ?? 0, ws);
  for (let k = 0; k < ch.length; k++) evalTree(nodes, P, out, ch[k], w * (ws[k] || 0));
  return out;
}

// 每帧一个数的曲线在 x (0..1) 处的值
const curve = (c, x) => { const g = clamp(x, 0, 1) * (c.length - 1), i = Math.floor(g), a = g - i; return c[i] * (1 - a) + c[Math.min(c.length - 1, i + 1)] * a; };

// ---------- 状态机 ----------
const STILL = /^(Idle_Aim|Turn_|Land_Idle)/;
export const PC_CFG = { inertSpeed: 0.15, paramRate: 10, bodyFollow: 12, rateMin: 0.25, rateMax: 1.6 };
export class PCBodyAnimator {
  // bank: loadPCMotion 的结果; legacy: Lite BodyAnimator (只用来播趴姿 / 起卧, 那几段本来就是离线端片段); opts.lagYaw: 站立时身体偏航滞后 (Bot 用, 低头下半身不用)
  constructor(bank, legacy, opts = {}) {
    this.bank = bank; this.meta = bank.meta; this.legacy = legacy; this.lagYaw = opts.lagYaw !== false;
    this.state = 'Idle_Aim'; this.nt = 0; this.time = 0; this.P = { Direct_X: 0, Direct_Y: 0, Level: 1, Speed: 0, Direct: 1, SprintSpeed: 1, FootStep: 1, InertFloat: 0, SprintInertia: 0 };
    this.fresh = true; this.sprint = 0; this.bodyYaw = null; this.deltaRotation = 0; this.prevYaw = 0; this.fade = null; this.rate = 1;
    this.W = new Map(); this.W0 = new Map(); this.snap = { P: [], Q: [] }; this.used = []; this.pool = [];   // 每帧反复用的: 片段权重表、交叉淡化的起始姿势、给测试看的层
    const v = k => Math.hypot(...(this.meta.clips[k]?.velocity || [0, 0, 0]));
    this.vStand = [v('walk_aim_slow_0'), v('walk_aim_0'), v('run_aim_0')]; this.vCrouch = [v('crouch_slow_aim_0'), v('crouch_aim_0'), v('crouch_run_aim_0')];
  }
  speedAt(S, L) { const f = a => S <= 0.5 ? a[0] + (a[1] - a[0]) * S * 2 : a[1] + (a[2] - a[1]) * (S - 0.5) * 2; return f(this.vCrouch) * (1 - L) + f(this.vStand) * L; }
  solveSpeed(v, L) {   // 实际速度 → Speed 参数 (+ 超出原版范围时的播放倍率)
    const lo = this.speedAt(0, L), mid = this.speedAt(0.5, L), hi = this.speedAt(1, L);
    if (v <= lo) return [0, clamp(v / (lo || 1), PC_CFG.rateMin, 1)];
    if (v >= hi) return [1, clamp(v / (hi || 1), 1, PC_CFG.rateMax)];
    return [v <= mid ? 0.5 * (v - lo) / (mid - lo) : 0.5 + 0.5 * (v - mid) / (hi - mid), 1];
  }
  stateDuration(weights) { let d = 0, s = 0; for (const [k, w] of weights) { d += (this.meta.clips[k]?.duration || 0) * w; s += w; } return s ? d / s : 1; }
  cond(c) {
    const v = this.P[c.param];
    switch (c.mode) { case 1: return !!v; case 2: return !v; case 3: return (v ?? 0) > c.threshold; case 4: return (v ?? 0) < c.threshold; case 6: return v === c.threshold; case 7: return v !== c.threshold; default: return true; }
  }
  enter(name, dur, offset = 0) {
    this.fade = dur > 1e-4 ? { from: this.state, nt: this.nt, t: 0, d: dur } : null;
    this.state = name; this.nt = offset; this.time = 0;
  }
  // 趴姿那几段不在这台状态机里: 记下现在的基础姿势 (还没叠加、没握枪), 从它淡过来
  keep(ch) { const { P, Q } = this.snap; for (let i = 0; i < ch.L.length; i++) { (P[i] ||= new THREE.Vector3()).copy(ch.bones[i].position); (Q[i] ||= new THREE.Quaternion()).copy(ch.L[i]); } }
  still(name, dur) { this.fade = { snap: true, t: 0, d: dur }; this.state = name; this.nt = 0; this.time = 0; }
  // 播一个状态: 往前走 dt, 按 k 的份量混进姿势; total = 前面已经混进去的份量
  play(ch, name, nt, dt, k, W, total) {
    const S = this.meta.states[name], layers = this.used, pool = this.pool; W.clear(); evalTree(S.tree, this.P, W); const D = this.stateDuration(W) / (S.speed || 1), at = nt + dt * (name === 'MOVE' ? this.rate : 1) / Math.max(1e-3, D);
    for (const [clip, w0] of W) {
      const w = w0 * k; if (w <= 1e-5) continue;
      this.bank.apply(ch, clip, S.loop ? at : Math.min(1, at), w / (total + w), S.loop); total += w; const e = pool[layers.length] ||= ['', 0]; e[0] = clip; e[1] = w; layers.push(e);
    }
    // 转身: 根运动偏航 (片段 rootYaw) 推进身体偏航
    if (name.startsWith('Turn_')) for (const [clip, w] of W) { const ry = this.meta.clips[clip]?.rootYaw; if (ry) this.bodyYaw += (curve(ry, at) - curve(ry, nt)) * w * k; }
    this.total = total; return at;
  }
  // 正在播的片段里 FootStep 曲线的值 (−1..1)
  footStep() { let v = 0; for (const [clip, w] of this.W) { const f = this.meta.clips[clip]?.foot; if (f) v += curve(f, this.nt - Math.floor(this.nt)) * w; } return v; }
  update(ch, dt, s) {
    const prone = s.prone || s.poseTransition;
    if (prone) {   // 趴姿 / 起卧: 离线端片段 (pronemotion), 原有播放逻辑
      if (this.fresh) { this.state = 'prone'; this.fade = null; }   // 一出来就趴着: 没有上一刻的姿势
      else if (this.state !== 'prone') { this.used.length = 0; this.play(ch, this.state, this.nt, 0, 1, this.W, 0); this.keep(ch); this.still('prone', .15); }   // 走着 / 蹲着趴下: 从那一刻的姿势淡进去
      else if (this.proneKey !== (s.poseTransition?.clip || '')) this.still('prone', .15);   // 趴着 <-> 起卧片段: 两段首尾姿势差着 10–25 厘米, 也淡一下
      this.proneKey = s.poseTransition?.clip || ''; this.fresh = false;
      this.legacy.update(ch, dt, s); this.blendFade(ch, dt); this.keep(ch); this.sprint = 0; this.bodyYaw = s.yaw || 0; this.deltaRotation = 0; ch.bodyYawOffset = 0; return;
    }
    this.fresh = false; if (this.state === 'prone') this.still('Idle_Aim', 0.15);
    const P = this.P, yaw = s.yaw || 0, sy = Math.sin(yaw), cy = Math.cos(yaw);
    const vx = s.vx || 0, vz = s.vz || 0, speed = Math.hypot(vx, vz), f = -vx * sy - vz * cy, r = vx * cy - vz * sy;
    const grounded = s.grounded !== false && !(s.jumpT >= 0), k = -Math.expm1(-PC_CFG.paramRate * dt);
    const inert = speed > PC_CFG.inertSpeed;
    // 参数
    P.Inert = inert; P.InertFloat = inert ? 1 : 0; P.Sprint = s.sprint === true && inert; P.IsJumping = !grounded; P.Landing = grounded;
    P.Level = Number.isFinite(s.stance) ? clamp(s.stance, 0, 1) : P.Level + ((s.crouch ? 0 : 1) - P.Level) * -Math.expm1(-6 * dt);
    if (inert) {
      const m = Math.max(Math.abs(f), Math.abs(r)) || 1, tx = r / m, ty = f / m;
      const kd = !STILL.test(this.state) ? k : this.fade?.from ? 0 : 1;   // 刚起步 (MOVE 还没有份量): 方向和速度直接到位, 不从 0 慢慢转过来; 上一段还在淡出就先不动它的方向
      P.Direct_X += (tx - P.Direct_X) * kd; P.Direct_Y += (ty - P.Direct_Y) * kd;
      P.Direct = Math.abs(ty) >= Math.abs(tx) ? (ty > 0 ? 1 : 3) : (tx > 0 ? 2 : 0);
      const [S, rate] = this.solveSpeed(speed, P.Level); P.Speed += (S - P.Speed) * kd; this.rate = rate;
    }   // 停下来时方向和步速留着: MOVE 还在淡出
    this.inert = inert; P.FootStep = this.footStep();
    // 身体偏航: 移动 / 冲刺 / 跳跃时跟着瞄准方向, 站着不动时保持, 转身状态里按片段根运动转
    if (this.bodyYaw === null || !this.lagYaw) this.bodyYaw = yaw;
    const turning = this.state.startsWith('Turn_');
    if (!turning && this.state !== 'Idle_Aim' && this.state !== 'Land_Idle') this.bodyYaw += wrap(yaw - this.bodyYaw) * -Math.expm1(-PC_CFG.bodyFollow * dt);
    P.DeltaRotation = wrap(this.bodyYaw - yaw) * 180 / Math.PI;
    // 状态转换 (原版顺序, 第一个满足的生效)
    const st = this.meta.states[this.state];
    if (!this.fade) for (const t of this.meta.transitions[this.state] || []) {
      if (t.dst === this.state) continue;
      if (t.hasExitTime && this.nt < t.exitTime) continue;
      if (!t.conditions.every(c => this.cond(c))) continue;
      this.W.clear(); const w0 = evalTree(st.tree, P, this.W); const dur = t.fixed ? t.duration : t.duration * this.stateDuration(w0) / (st.speed || 1);
      this.enter(t.dst, dur, t.offset || 0); break;
    }
    // 求权重、推进时间、播放
    const F = this.fade; let k1 = 1, total = 0; this.used.length = 0;
    if (F?.from) { k1 = clamp((F.t += dt) / F.d, 0, 1); if (k1 < 1) { F.nt = this.play(ch, F.from, F.nt, dt, 1 - k1, this.W0, 0); total = this.total; } else this.fade = null; }
    this.nt = this.play(ch, this.state, this.nt, dt, k1, this.W, total); this.time += dt;
    P.DeltaRotation = wrap(this.bodyYaw - yaw) * 180 / Math.PI;
    if (F?.snap) this.blendFade(ch, dt);
    this.sprint += ((this.state === 'Sprint' ? 1 : 0) - this.sprint) * -Math.expm1(-5.832 * dt);
    this.deltaRotation = P.DeltaRotation;
    ch.motionState = this.state; ch.motionLayers = this.used; ch.crouchK = 1 - P.Level; ch.bodyYawOffset = this.lagYaw ? wrap(this.bodyYaw - yaw) : 0;
  }
  blendFade(ch, dt) {
    const F = this.fade; if (!F?.snap) return; F.t += dt; const x = clamp(F.t / F.d, 0, 1), w = x * x * (3 - 2 * x), { P, Q } = this.from ||= { P: [], Q: [] };
    if (!F.held) { F.held = true; for (let i = 0; i < ch.L.length; i++) { (P[i] ||= new THREE.Vector3()).copy(this.snap.P[i]); (Q[i] ||= new THREE.Quaternion()).copy(this.snap.Q[i]); } }
    if (x < 1) for (let i = 0; i < ch.L.length; i++) { ch.L[i].slerp(Q[i], 1 - w); ch.bones[i].position.lerp(P[i], 1 - w); }
    if (x >= 1) this.fade = null;
  }
}
