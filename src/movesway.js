// movesway.js - 枪和镜头跟着移动、转镜头甩动: 照 PC 离线端 ProceduralWeaponAnimation 的 MotionReact / WalkEffector 移植 (纯计算)。
// 公式地址见 analysis/inertia/REPORT.md「枪的滞后和甩动」; 参数 = playersuperior.bundle 的 MouseParameters / MoveParameters / NewWalk、EFTHardSettings。tools/test_inertia_ga.mjs 对拍。
// 三样东西: 转镜头 → SwaySpring (只在腰射时把枪带偏); 走停 / 侧移 / 起落 → HandsRotation 和 CameraRotation 弹簧; 走路步频 → HandsPosition / HandsRotation / CameraRotation 弹簧。
// 和待机晃动 (recoil.js IdleSway)、后坐不重复: 那两个用的是别的输入, 弹簧是线性的, 各算各的再相加 = 原版加在同一根弹簧上。
const clamp = (v, a, b) => v < a ? a : v > b ? b : v, lerp = (a, b, t) => a + (b - a) * t, DEG = 180 / Math.PI;
const K = a => { const n = a.length, t = a.map(k => k[0]); return x => {   // Unity AnimationCurve [时间, 值, 入切线, 出切线]
  if (x <= t[0]) return a[0][1]; if (x >= t[n - 1]) return a[n - 1][1]; let i = 1; while (t[i] < x) i++; const p = a[i - 1], q = a[i], d = q[0] - p[0], k = (x - p[0]) / d, k2 = k * k, k3 = k2 * k;
  return (2 * k3 - 3 * k2 + 1) * p[1] + (k3 - 2 * k2 + k) * d * p[3] + (3 * k2 - 2 * k3) * q[1] + (k3 - k2) * d * q[2]; }; };
export const swayStrength = K([[0.0, 0.25, 0.0, 0.0], [2.96476, 0.66998, 0.09855, 0.09855], [5.53839, 0.81268, 0.0127, 0.0127], [9.94692, 0.95504, 0.0396, 0.0396], [15.0, 1.24159, 0.00771, 0.00771]]);   // EFTHardSettings +0x338 (枪重 → 转镜头带动多少)
export const swayDisplace = K([[1.00534, 5.61956, -3.10589, -3.10589], [5.99384, 1.16127, -0.0615, -0.0615]]);   // +0x340 (→ 位移放大)
const MOUSE = K([[-240, -100, 0, 0], [-25, -3, .38147, .38147], [0, 0, 0, 0], [25, 3, .41723, .41723], [240, 100, 0, 0]]);
// NewWalk 的五条曲线 (一圈 = 两步): [曲线, 时间偏移, [[弹簧, 分量, 系数]…]]; 弹簧 cam / pos / rot, 分量 rot: 0 俯仰 1 横滚 2 偏航, pos: 0 右 1 前 2 上, cam: 0 俯仰 1 偏航 2 横滚
const SWING = [[0, -.000239, -1.98074, -1.98074], [.249829, -.401437, 0, 0], [.8, .24, -.040837, -.040837], [1.0, -.000239, -2.110416, -2.110416]], STEP = [[0, .050533, -.003883, -.003883], [.250744, -.093727, 0, 0], [.597728, .052243, -.040837, -.040837], [.79481, -.050519, -.03003, -.03003], [1.0, .050533, .003588, -2.110416]];
export const WALK = [
  [K(SWING), 0, [['pos', 0, .001], ['rot', 1, -.4], ['rot', 2, -.1]]], [K(STEP), -.03, [['pos', 1, -.01]]], [K(STEP), .5, [['cam', 0, .66]]],
  [K([[0, .050533, -.003883, -.327367], [.25, -.031309, -.327367, .327819], [.5, .050646, .327819, -.331562], [.75, -.032245, -.331562, .33111], [1.0, .050533, .33111, -2.110416]]), 0, [['pos', 2, .02]]],
  [K([[0, -.000239, -1.98074, -1.98074], [.249829, -.3, 0, 0], [.8, .3, -.040837, -.040837], [1.0, -.000239, -2.110416, -2.110416]]), 0, [['cam', 2, -.1]]],
];
// 弹簧每 1/60 秒: v = (v + 力·输入系数 − x·回位)·阻尼 (0x19dadb0)
class Spring { constructor(back, damp, max) { this.back = back; this.damp = damp; this.max = max; this.f = [0, 0, 0]; this.x = [0, 0, 0]; this.v = [0, 0, 0]; }
  step(input) { const { f, x, v } = this, l = Math.hypot(...f), c = l > this.max ? this.max / l : 1; for (let i = 0; i < 3; i++) { v[i] = (v[i] + f[i] * c * input - x[i] * this.back) * this.damp; x[i] = clamp(x[i] + v[i], -180, 180); f[i] = 0; } } }
function damp(s, k, target, T, dt) {   // Vector3.SmoothDamp 的一个分量 (没有最大速度)
  const w = 2 / Math.max(1e-4, T), x = w * dt, e = 1 / (1 + x + .48 * x * x + .235 * x * x * x), c = s.x[k] - target, o = (s.v[k] + w * c) * dt; s.v[k] = (s.v[k] - w * o) * e; return target + (c + o) * e;
}

export class MoveSway {
  constructor() {
    this.rot = new Spring(.066, .66, 10); this.pos = new Spring(.1, .45, 10); this.cam = new Spring(.05, .5, 100); this.sw = { x: [0, 0, 0], v: [0, 0, 0] };
    this.amount = 1; this.acc = 0; this.setWeapon(3); this.reset(); this.out = { off: [0, 0, 0], rot: [0, 0, 0], pos: [0, 0, 0], cam: [0, 0, 0] };
  }
  reset() { for (const s of [this.rot, this.pos, this.cam, this.sw]) { s.x.fill(0); s.v.fill(0); s.f?.fill(0); } this.pv = { x: [0, 0, 0], v: [0, 0, 0] }; this.pa = { x: [0, 0, 0], v: [0, 0, 0] }; this.last = [0, 0, 0]; this.fwd = null; this.raw = [0, 0]; this.w = [0, 0]; this.wl = [0, 0]; this.wa = [0, 0]; this.t = WALK.map(w => w[1]); this.walk = 0; this.prev = null; }
  // 枪重 (千克, 含配件)、超重 0–1。0x2c75510 / 0x2848ca0
  setWeapon(kg, over = 0) { const m = Math.max(0, kg) * (1 + over); this.kg = kg; this.over = over; this.sway = swayStrength(m); this.disp = swayDisplace(m); const k = clamp(over, 0, 1); this.freq = lerp(8, 6, k); this.zeta = lerp(.8, .5, k); }
  // i = { yaw, pitch (弧度, 本作约定: 左正 / 上正), vx, vy, vz 命令速度 (世界, 米/秒; 站在地上 vy = 0), aiming, S 速度参数, stepT 每步间隔 (秒), walking 在走 (0–1), crouch }
  tick(dt, i) {
    this.acc = Math.min(.1, this.acc + dt); while (this.acc >= 1 / 60 - 1e-9) { this.prev = this.snap(); this.step(1 / 60, i); this.acc -= 1 / 60; }
    const a = this.prev, b = this.snap(), k = a ? clamp(this.acc * 60, 0, 1) : 1, g = this.amount, O = this.out, q = n => (a ? lerp(a[n], b[n], k) : b[n]) * g;   // 高刷新率下在两步之间补间
    const d = i.aiming ? 0 : this.disp; O.off[0] = -q(0) * d; O.off[1] = q(2) * d; O.off[2] = 0;   // 横滚那一项原版乘的是 0 (0x3673852)
    O.rot[0] = -q(3); O.rot[1] = q(5); O.rot[2] = q(4); for (let n = 0; n < 3; n++) { O.pos[n] = q(6 + n); O.cam[n] = q(9 + n); } return O;
  }
  snap() { return [...this.sw.x, ...this.rot.x, ...this.pos.x, ...this.cam.x]; }
  step(dt, i) {
    const cy = Math.cos(i.yaw), sy = Math.sin(i.yaw), cp = Math.cos(i.pitch), sp = Math.sin(i.pitch), F = [-sy * cp, sp, -cy * cp], U = [sy * sp, cp, cy * sp], R = [cy, 0, -sy], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    // 本地速度 / 每步速度差, 各平滑 .05 秒 (0x1752460)
    const M = [i.vx, i.vy, i.vz], L = [dot(M, R), dot(M, U), dot(M, F)]; for (let k = 0; k < 3; k++) { this.pv.x[k] = damp(this.pv, k, L[k], .05, dt); this.pa.x[k] = damp(this.pa, k, this.pv.x[k] - this.last[k], .05, dt); this.last[k] = this.pv.x[k]; }
    // 视角角速度 (度 / 秒, 右正 / 上正): 上一帧的前方在这一帧镜头里偏了多少
    const P = this.fwd || F, px = dot(P, R), pu = dot(P, U), pf = dot(P, F); this.fwd = F;
    const w = this.w, old = this.wl, up = [-Math.atan2(px, pf) * DEG / dt, (Math.atan2(pf, pu) * DEG - 90) / dt];
    for (let k = 0; k < 2; k++) { w[k] = clamp(w[k], -300, 300); this.wa[k] += (w[k] - old[k] - this.wa[k]) / 3; old[k] = w[k]; this.raw[k] += (up[k] - this.raw[k]) * .2; w[k] = this.raw[k]; }
    // 走动 → 手 / 镜头 (系数 × .45 × dt, 0x3de8b10); 转镜头 → SwaySpring 的速度 (0xa72680)
    const g = .45 * dt, r = this.rot.f, c = this.cam.f, v = this.pv.x; r[1] += v[0] * -5 * g; r[2] += v[0] * -7 * g; r[0] += (v[2] * 2 + this.pa.x[1] * 133) * g; c[2] += v[0] * (2 - 1) * g;
    const fx = (i.aiming ? .75 : 1) * this.sway * dt, s = this.sw.v, yv = MOUSE(w[0]); s[2] += fx * (yv * -1 + MOUSE(this.wa[0]) * -22); s[0] += fx * (MOUSE(w[1]) + MOUSE(this.wa[1]) * 22); s[1] += fx * (i.aiming ? .3 : 1) * yv * 7;
    // 走路步频 (0x3eefe80 / 0x261f0f0 / 0x34b3820)
    this.walk += ((i.walking || 0) - this.walk) * -Math.expm1(-10 * dt); const freq = .5 / clamp(i.stepT || .5, .7 - .5 * i.S, 1.2), amp = lerp(.5, i.crouch ? .7 : 1.4, clamp(i.S, 0, 1)) * this.walk;
    if (this.walk > .002) WALK.forEach(([curve, , to], n) => { const t = this.t[n] = (this.t[n] + dt * freq) % 1, val = curve(t < 0 ? t + 1 : t) * amp; for (const [sp, k, I] of to) this[sp].f[k] += val * I; });
    this.spring(dt); const input = i.aiming ? .5625 : 1; this.rot.step(input); this.pos.step(input); this.cam.step(1);
  }
  // 标准阻尼弹簧 (0x1c1fb60, 欠阻尼那支)
  spring(dt) { const o = this.freq, z = this.zeta, a = o * z, b = o * Math.sqrt(1 - z * z), e = Math.exp(-a * dt), c = Math.cos(b * dt), s = Math.sin(b * dt), { x, v } = this.sw; for (let k = 0; k < 3; k++) { const p = x[k], q = (v[k] + a * p) / b; x[k] = e * (p * c + q * s); v[k] = -e * ((p * a - q * b) * c + (p * b + q * a) * s); } }
}
