// hiteffects.js - 受伤时的画面效果，照 PC 离线端 (EFT) 的 EffectsController / BloodOnScreen / FastBlur / CC_* 相机组件
// 逆向结论、每个数的来源地址、取舍: analysis/hit_screen/REPORT.md。贴图 tools/export_hit_screen.py → assets/hitfx/
//
// 不多一趟全屏: 所有效果合成一个 sdcFx(uv)，接在 upscale.js 最后写画布的那一趟里 (screen.fx)；没有效果时 active = false，用原来不带效果的着色器。
// 溅血照原版先画进一张小贴图 (512 宽，每帧最多一个小方块 + 一次减法淡出)，合成时按它折射、模糊、染红。
// 下半部分 (HitScreen) 才碰 WebGL；上半部分是纯逻辑，tools/test_hiteffects.mjs 对照离线端数值。
import * as THREE from '../lib/three.module.js';

export const HITFX = {
  // EffectsController 中弹 0x2027350: 力度 = min(1, √(伤害 + 护甲吸收) / 11.5)；[手, 镜头] 系数按部位
  shakeDiv: 11.5,
  shake: { head: [.1, 1.3], thorax: [.05, .4], stomach: [.05, .4], larm: [.15, .5], rarm: [.15, .5], lleg: [.05, .3], rleg: [.05, .3] },
  // ForceReact (playersuperior.bundle): 随机方向范围 xy ±2.5 / z ±5，长度再随机 (1 − .3) – 1，Intensity 1
  force: { xy: 2.5, z: 5, delta: .3 },
  // PlayerSpring.CameraRotation: 每 1/60 s: v = (v + 冲量 − 当前角 × 回弹) × 阻尼 (0x19dadb0)，角度制
  spring: { returnSpeed: .05, damping: .5, max: 100, step: 1 / 60 },
  // FastBlur: 力度 = (伤害 + 吸收) × (没吃止痛药 ? 头 6 / 其它 3 : 1)，.65 s 内按曲线，封顶 1；还在播时新的一下不算 (0xa43350 / 0x2b39d50)
  blur: { time: .65, head: 6, other: 3, curve: [[0, -.00234175, 0, 0], [.25, .33, 0, 0], [1, -.00234175, -.0277947, -.0277947]],
    // 死亡 (0x304e6a0 → 0x3942980): 换成第二条曲线，1.5 s 从 0 到 1，之后一直糊着
    deathTime: 1.5, deathCurve: [[0, 0, 0, 0], [1, 1, 0, 0]] },
  // BloodOnScreen: 中弹掉血 ≥ .1 且不是摔伤，1/3 概率出一滴 (0x3003030)；出血扣血时在部位的固定位置甩一串 (0xc7df00 → 0x1d9e400)
  blood: {
    chance: 3, minDamage: .1, life: 8, quantum: 1 / 256, fps: 60, refraction: .046, color: [.4, 0, 0], inMin: 48 / 255, outMax: 254 / 255,
    // 半径: 原式 max(.15, rand(0, 1.356) × .05 × 1.8) 恒等于 .15；起点在屏幕边上 (.5 / 较大的分量)；每滴寿命 rand(.247, 1) × 2 (大于 1 的部分让滴心饱和 → 更大更久)
    size: .15, edge: .5, count: [3.18182, 7.29186], step: [.452632, .895514], j0: [0, .075], j1: [.05, .3], drop: [.247368, 1], dropScale: 2,
    // 新滴合并之前先横竖各做一趟高斯 (0x261cac0 → 0x2a3f850, 着色器 Hidden/Blur): 每步 34 / 2048 屏，取 0 / ±1 / ±2 / ±3 步。少了它，左暗右亮的折射贴图会在滴中间露出一条竖直硬边
    blurStep: 34 / 2048, blurK: [.04, .1, .22, .28, .22, .1, .04],
    // 重出血扣血后 6 s 内 (0x2318970): 暗角，锐度 10、黑度 (sin t + 1) × 15
    heavyTime: 6, heavyDark: 15,
    // EFTHardSettings (resources.assets #45760) 各部位出血的屏幕方向 [x, z]，再加 ±1/3 的随机；头部中弹额外一滴用 ±1/1.5
    dirs: { head: [0, -1], thorax: [0, -1], stomach: [0, -1], larm: [-1, -.5], rarm: [1, -.5], lleg: [-1, -1], rleg: [1, -1] },
  },
  // CC_RadialBlur (EffectsPrefab .035, 质量 1 = 8 次采样): 疼痛 (1 + .2(sin3t + cos7t))；止痛药把目标压到 0；其余每帧混 15%
  radial: { amount: .035, pulse: .2, mix: .15 },
  // CC_FastVignette: 力竭 / 视野收窄，黑度 74.9 × 呼吸曲线 (循环 5.636 s)
  vignette: { sharp: 10, dark: 74.9, period: 5.6363, curve: [[0, 1, 0, 0], [1.0353, .55803, -.047386, -.047386], [3.439, .56121, -.0056624, -.0056624], [5.6363, 1.0021, 0, 0]] },
  // CC_Sharpen 的去色段: 止痛药 = 外圈 75% 灰 (遮罩 .5/s、半径 1 → .325 每秒 .2、过渡 .425)；整屏去色 = 疼痛 .3 + 力竭 .15 − 兴奋剂 .15，每秒 .1
  desat: { mask: .5, radius: .2, inner: .325, outer: 1, falloff: .425, gray: .75, rate: .1, pain: .3, exhaustion: .15, stim: -.15 },
  // 低血量 (LowEdgeHealth, 总血量 < 130): 正片叠底 screen_neardeath_MULT，10 s 渐入 / 渐出，√ 强度；同时 CC_Wiggle
  low: { fade: .1 },
  // 脑震荡 / 低血量 → CC_Wiggle [速度, 密度]；脑震荡 → 重影 (像素位移 1.88, .22 的 8 / 16 / 24 倍)、运动残影 .8
  wiggle: { contusion: [.8, 8], low: [.4, 5] }, double: [1.88, .22], motion: .8,
};
const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v, lerp = (a, b, t) => a + (b - a) * t;
const move = (v, to, d) => Math.abs(to - v) <= d ? to : v + Math.sign(to - v) * d;
// Unity AnimationCurve: 键 [时刻, 值, 入斜率, 出斜率]，三次 Hermite，两端夹住
export function curveAt(keys, t) {
  if (t <= keys[0][0]) return keys[0][1]; const n = keys.length; if (t >= keys[n - 1][0]) return keys[n - 1][1];
  let i = 0; while (t >= keys[i + 1][0]) i++;
  const [t0, v0, , m0] = keys[i], [t1, v1, m1] = keys[i + 1], d = t1 - t0, s = (t - t0) / d, s2 = s * s, s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * v0 + (s3 - 2 * s2 + s) * d * m0 + (3 * s2 - 2 * s3) * v1 + (s3 - s2) * d * m1;
}

// PlayerSpring 的一根弹簧 (只有角度三轴)
export class ShakeSpring {
  constructor(p = HITFX.spring) { this.p = p; this.v = [0, 0, 0]; this.x = [0, 0, 0]; this.f = [0, 0, 0]; this.acc = 0; }
  kick(f) { for (let i = 0; i < 3; i++) this.f[i] += f[i]; }
  step() {
    const { returnSpeed, damping, max } = this.p, l = Math.hypot(...this.f), k = l > max ? max / l : 1;
    for (let i = 0; i < 3; i++) { this.v[i] = (this.v[i] + this.f[i] * k - this.x[i] * returnSpeed) * damping; this.x[i] += this.v[i]; this.f[i] = 0; }
  }
  update(dt) { this.acc = Math.min(.25, this.acc + dt); while (this.acc >= this.p.step - 1e-9) { this.acc -= this.p.step; this.step(); } return this.x; }
  get still() { return Math.hypot(...this.x) < 1e-3 && Math.hypot(...this.v) < 1e-3; }
}

// 溅血一串的落点 (0x749e10 单滴 / 0x1d9e400 一串)。dir = [x, z] 屏幕方向 (z 向上)；返回屏幕 0–1 坐标 (y 向上) 和半径 (半屏宽 = 1)
export function bloodDrops(dir, n = 1, rnd = Math.random, B = HITFX.blood) {
  let [dx, dz] = dir; if (Math.hypot(dx, dz) < 1e-5) { dx = 0; dz = -1; }
  const r = ([a, b]) => a + (b - a) * rnd(), sign = () => rnd() * 2 - 1 >= 0 ? 1 : -1;
  const k = B.edge / Math.max(Math.abs(dx), Math.abs(dz)), sx = .5 + dx * k, sz = .5 + dz * k, step = r(B.step) * k / n, out = [];
  for (let i = 0; i < n; i++) {
    const t = (i + 1) / n, span = [lerp(B.j0[0], B.j1[0], t), lerp(B.j0[1], B.j1[1], t)];
    const x = clamp01(sx - dx * (i + 1) * step + sign() * r(span)), y = clamp01(sz - dz * (i + 1) * step + sign() * r(span));
    out.push({ x, y, s: B.size, life: r(B.drop) * B.dropScale });
  }
  return out;
}
const insideSphere = (rnd) => { const z = rnd() * 2 - 1, a = rnd() * Math.PI * 2, r = Math.cbrt(rnd()), q = Math.sqrt(1 - z * z) * r; return [q * Math.cos(a), q * Math.sin(a), z * r]; };   // Random.insideUnitSphere

// 全部效果的状态。update() 之后读 v (着色器数值) 和 shake.x (镜头角度, 度)
export class HitState {
  constructor(rnd = Math.random) {
    this.rnd = rnd; this.shake = new ShakeSpring(); this.t = 0; this.dead = false; this.heavy = 0; this.blurT = -1; this.blurPower = 0; this.queue = []; this.bloodLeft = 0; this.busy = false; this.tick = new WeakMap();
    this.low = 0; this.mask = 0; this.radius = HITFX.desat.outer; this.gray = 0; this.radial = 0; this.wiggleT = 0; this.wiggleK = 0; this.contusion = 0;
    this.v = { blur: 0, radial: 0, vignette: 0, heavy: 0, low: 0, mask: 0, radius: 1, gray: 0, wiggle: 0, wiggleT: 0, wiggleScale: 0, double: 0, motion: 0 };
  }
  // 中弹 / 摔伤。dmg = 实际掉血，absorbed = 护甲吃掉的伤害 (挡住的子弹照样震、照样糊，只是不溅血)
  hit({ part = 'thorax', dmg = 0, absorbed = 0, fall = false, painkiller = false } = {}) {
    const H = HITFX, total = Math.max(0, dmg) + Math.max(0, absorbed); if (this.dead || !(total > 0)) return;
    const power = Math.min(1, Math.sqrt(total) / H.shakeDiv), cam = (H.shake[part] || H.shake.thorax)[1], R = H.force, rnd = this.rnd, a = [(rnd() * 2 - 1) * R.xy, (rnd() * 2 - 1) * R.xy, (rnd() * 2 - 1) * R.z];
    const k = (1 - R.delta * rnd()) / Math.max(1e-6, Math.hypot(...a)) * cam * power; this.shake.kick(a.map(v => v * k));
    if (this.blurT < 0) { this.blurT = 0; this.blurPower = total * (painkiller ? 1 : part === 'head' ? H.blur.head : H.blur.other); }
    if (fall || dmg < H.blood.minDamage) return;
    const s = insideSphere(rnd); this.splash([s[0], s[2]], 1, H.blood.chance);   // 方向是随机的, 离线端不按子弹来向
    if (part === 'head') { const j = insideSphere(rnd), d = H.blood.dirs.head; this.splash([d[0] + j[0] / 1.5, d[1] + j[2] / 1.5], 1, H.blood.chance); }
  }
  // 出血扣了一次血
  bleed(part, heavy = false) {
    const B = HITFX.blood; if (heavy && !this.busy) this.heavy = B.heavyTime;
    const d = B.dirs[part] || B.dirs.thorax, j = insideSphere(this.rnd), m = heavy ? 2 : 1, lo = Math.floor(B.count[0] * m), hi = Math.ceil(B.count[1] * m);
    this.splash([d[0] + j[0] / 3, d[1] + j[2] / 3], Math.min(hi - 1, lo + Math.floor(this.rnd() * (hi - lo))));
  }
  splash(dir, n, chance = 1) {
    if (this.busy || (chance > 1 && Math.floor(this.rnd() * chance) !== 0)) return; this.busy = true;   // 每帧最多一次
    this.queue.push(...bloodDrops(dir, n, this.rnd)); if (this.queue.length > 64) this.queue.splice(0, this.queue.length - 64);
  }
  // 出血按跳扣血 (player.js Body.tick)，这里看每条效果的计时器绕回去就是刚扣了一跳
  watchBleeds(body) {
    for (const e of body?.effects || []) { const heavy = e.type === 'HeavyBleeding'; if (!heavy && e.type !== 'LightBleeding') continue; const last = this.tick.get(e); this.tick.set(e, e.tH); if (last !== undefined && e.tH < last - 1e-9) this.bleed(e.part, heavy); }
  }
  // p: { body, energy, hydration, vitals, buffs } = 玩家
  update(dt, p) {
    const H = HITFX, b = p.body, v = this.v, frames = dt * 60, mix = a => 1 - Math.pow(1 - a, frames); this.t += dt; this.busy = false;
    this.shake.update(dt);
    // 死后 (画面归 deathcam.js): 健康效果全部撤掉 (0x3117650)，各自按平时的速度淡掉；溅血照样自己淡掉；模糊换死亡曲线
    if (b.dead && !this.dead) this.blurT = 0; this.dead = !!b.dead;
    if (this.blurT >= 0) { this.blurT += dt / (this.dead ? H.blur.deathTime : H.blur.time); if (this.blurT >= 1) this.blurT = this.dead ? 1 : -1; }
    v.blur = this.blurT < 0 ? 0 : clamp01(curveAt(this.dead ? H.blur.deathCurve : H.blur.curve, this.blurT) * (this.dead ? Math.max(1, this.blurPower) : this.blurPower));
    if (!b.dead) this.watchBleeds(b);
    const alive = !b.dead, on = type => alive && (p.buffs || []).some(x => x.type === type && x.delay <= 0 && x.left > 0);
    const pills = alive && b.analgesia > 0, pain = alive && b.inPain(), dehyd = alive && p.hydration <= 0 && (p.vitals?.dehyd || 0) >= 50, exh = alive && p.energy <= 0 && (p.vitals?.exh || 0) >= 30;
    // 径向模糊: 疼痛 + 脱水；止痛药 → 0
    const R = H.radial, s = Math.sin(3 * this.t) + Math.cos(7 * this.t); const goal = pills ? 0 : pain ? 1 + s * R.pulse : dehyd ? 1 : 0;
    this.radial += (goal - this.radial) * mix(R.mix); if (!goal && this.radial < .01) this.radial = 0; v.radial = this.radial * R.amount;
    // 暗角
    const V = H.vignette; v.vignette = exh || on('QuantumTunnelling') ? curveAt(V.curve, this.t % V.period) * V.dark : 0;
    this.heavy = Math.max(0, this.heavy - dt); v.heavy = this.heavy > 0 ? (Math.sin(this.t) + 1) * H.blood.heavyDark : 0;
    // 去色
    const D = H.desat;
    if (pills) { this.mask = move(this.mask, 1, D.mask * dt); this.radius = move(this.radius, D.inner, D.radius * dt); }
    else if (this.mask > 0) { this.radius = move(this.radius, D.outer, D.radius * dt); if (this.radius >= D.outer) this.mask = move(this.mask, 0, D.mask * dt); }
    const stim = alive && (p.buffs || []).some(x => x.delay <= 0 && x.left > 0);
    this.gray = move(this.gray, clamp01((pain ? D.pain : 0) + (exh ? D.exhaustion : 0) + (stim ? D.stim : 0)), D.rate * dt);
    v.mask = this.mask; v.radius = this.radius; v.gray = this.gray;
    // 低血量
    const total = b.total(), lowMax = 130, weak = alive && b.lowHealth() ? clamp01((lowMax - total) / lowMax) : 0; this.lowK = weak || this.lowK || 0;
    this.low = move(this.low, weak > 0 ? 1 : 0, H.low.fade * dt); if (!this.low) this.lowK = 0; v.low = Math.sqrt(this.lowK) * this.low;
    // 脑震荡 (药品副作用；离线端还有爆炸，本作没有手雷)
    const con = on('Contusion') ? 1 : 0; this.contusion = con ? 1 : move(this.contusion, 0, dt);
    v.double = this.contusion; v.motion = this.contusion * H.motion;
    const [ws, wd] = [Math.max(con * H.wiggle.contusion[0], this.lowK * this.low * H.wiggle.low[0]), Math.max(con * H.wiggle.contusion[1], this.lowK * this.low * H.wiggle.low[1])];
    this.wiggleT += ws * dt; if (con || v.low > 0) { this.wiggleK = Math.min(1, this.wiggleK + dt); this.wiggleD = wd; } else this.wiggleK += (0 - this.wiggleK) * clamp01(dt); if (this.wiggleK < .01) this.wiggleK = 0;
    v.wiggle = this.wiggleK; v.wiggleT = this.wiggleT; v.wiggleScale = this.wiggleD || 0;
    this.bloodLeft = Math.max(0, this.bloodLeft - dt);
    return v;
  }
  get lasting() { const v = this.v; return v.blur > 0 || v.radial > 0 || v.vignette > 0 || v.heavy > 0 || v.low > 0 || v.mask > 0 || v.gray > .002 || v.wiggle > 0 || v.double > 0; }
  get active() { return this.queue.length > 0 || this.bloodLeft > 0 || this.lasting; }
}

// ---------------------------------------------------------------- 画面 ----------------------------------------------------------------
// 全部在显示用的 (gamma) 颜色上做，和离线端的 Gamma 色彩空间一致。sdcFetch / sdcTap 由 upscale.js 提供
export const FX_GLSL = `
uniform sampler2D uFxBlood, uFxNear, uFxPrev; uniform vec4 uFxA, uFxB, uFxC, uFxW;
// uFxA = 径向模糊量, 中弹模糊, 重影, 残影  uFxB = 暗角黑度 × .02, 低血量, 外圈去色遮罩, 外圈半径  uFxC = 整屏去色, 有没有血, 宽高比, 重出血暗角黑度 × .02  uFxW = 摆动时间, 密度, 强度, 0
const vec2 FXK[8] = vec2[8](vec2(.35, .15), vec2(-.15, .4), vec2(-.45, -.2), vec2(.2, -.5), vec2(.8, .35), vec2(-.4, .85), vec2(-.85, -.45), vec2(.45, -.85));
float fxVig(vec2 uv, float dark){ return smoothstep(0., 1., (length(uv - .5) * (dark + ${(HITFX.vignette.sharp * .01).toFixed(3)}) - .8) / ${(HITFX.vignette.sharp * .01 * .799 - .8).toFixed(5)}); }   // CC_FastVignette
vec3 fxView(vec2 p, vec2 at){
  // 中弹模糊 = FastBlur (1024² ↔ 512² 来回 3 次 ≈ 高斯 σ .0017)；径向模糊 = 向中心 8 次采样。两样合在一组 8 次采样里
  vec3 c;
  if (uFxA.x > 0. || uFxA.y > 0.) {
    vec3 s = vec3(0.); for (int i = 0; i < 8; i++) s += sdcTap((p - .5) * (1. - uFxA.x * float(i) / 7.) + .5 + FXK[i] * .0034 * uFxA.y); s *= .125;
    float k = clamp(max(uFxA.y, uFxA.x * 200.), 0., 1.); c = k < .999 ? mix(sdcFetch(p), s, k) : s;
  } else c = sdcFetch(p);
  if (uFxA.z > 0.) { vec2 d = vec2(${HITFX.double[0].toFixed(2)}, ${HITFX.double[1].toFixed(2)}) / uScreen * (uScreen.x / 1920.); vec3 w = c + .5 * sdcTap(p + d * 8.) + .3 * sdcTap(p + d * 16.) + .2 * sdcTap(p + d * 24.); c = mix(c, w * .5, uFxA.z); }
  return c;
}
vec3 sdcFx(vec2 uv){
  vec2 p = uv;
  if (uFxW.z > 0.) { p = (uv - .5) * mix(1., .98, uFxW.z) + .5; p += vec2(sin(p.x * uFxW.y + uFxW.x), cos(p.y * uFxW.y + uFxW.x)) * .01 * uFxW.z; }
  vec3 c = fxView(p, uv);
  if (uFxC.y > 0.) {   // BloodOnScreen: 血滴处折射 + 模糊 + 压暗部，再按厚度染红
    vec4 d = texture(uFxBlood, uv); float k = min(1., d.z * 2.);
    if (k > 0.) {
      vec2 r = d.xy * ${HITFX.blood.refraction} * k, q = p + r; float l = min(1., length(r) * 50.);
      // _Blured: 512² ↔ 256² 来回 3 次 ≈ 高斯 σ .0032 屏。只在有血的像素上取 16 次，次数少了滴里会出现几重影子
      vec3 b = vec3(0.); for (int i = 0; i < 8; i++) { vec2 e = FXK[i] * .0061; b += sdcTap(q + e) + sdcTap(q + vec2(e.x - e.y, e.x + e.y) * .7071); } b *= .0625;
      b = clamp((b - ${HITFX.blood.inMin.toFixed(5)}) / ${(1 - HITFX.blood.inMin).toFixed(5)}, 0., 1.) * ${HITFX.blood.outMax.toFixed(5)};
      c = mix(mix(c, b, l), vec3(${HITFX.blood.color.map(v => v.toFixed(2)).join(', ')}), k * min(d.w, d.x));
    }
  }
  if (uFxC.w > 0.) c *= fxVig(uv, uFxC.w);
  if (uFxB.y > 0.) c = mix(c, c * texture(uFxNear, uv).rgb, uFxB.y);
  if (uFxC.x > 0. || uFxB.z > 0.) {
    float g = dot(c, vec3(.22, .707, .071)); vec2 e = (uv - .5) * vec2(uFxC.z, 1.); float o = smoothstep(0., 1., (length(e) - uFxB.w) / ${HITFX.desat.falloff});
    c = mix(c, vec3(g), max(uFxC.x, 0.)); c = mix(c, vec3(g), o * uFxB.z * ${HITFX.desat.gray});
  }
  if (uFxA.w > 0.) c = mix(c, texture(uFxPrev, uv).rgb, uFxA.w);
  if (uFxB.x > 0.) c *= fxVig(uv, uFxB.x);
  return c;
}`;

// uniform 全程只有一份: upscale.js 按着色器文本缓存材质，下一局会直接用上一局编好的那份
const V4 = () => ({ value: new THREE.Vector4() });
export const FX_UNIFORMS = { uFxBlood: { value: null }, uFxNear: { value: null }, uFxPrev: { value: null }, uFxA: V4(), uFxB: V4(), uFxC: V4(), uFxW: V4() };
const QUAD_VERT = `in vec3 position; uniform vec4 uAt; out vec2 vUv; void main(){ vUv = position.xy * .5 + .5; gl_Position = vec4(position.xy * uAt.zw + uAt.xy, 0., 1.); }`;
export class HitScreen {
  constructor(renderer, pipe, base = './assets/hitfx') {
    this.r = renderer; this.pipe = pipe; this.state = new HitState(); this._e = new THREE.Euler(0, 0, 0, 'YXZ'); this._q = new THREE.Quaternion(); this._v = new THREE.Vector4(); this.fadeAcc = 0; this.painted = false; this.bloodWidth = 512;
    const load = f => { const t = new THREE.TextureLoader().load(base + '/' + f, () => { t.userData.ready = true; }); t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = false; t.minFilter = t.magFilter = THREE.LinearFilter; return t; };
    this.drop = load('drop.png'); this.near = load('neardeath.jpg');
    // 溅血贴图: 离线端 2048²，这里 512 × 屏幕比例。RG = 折射、B = 剩余寿命、A = 刚落下时的寿命 (限制染红量)
    const rt = this.blood = new THREE.WebGLRenderTarget(512, 288, { depthBuffer: false, generateMipmaps: false, internalFormat: 'RGBA8' }); rt.texture.colorSpace = THREE.NoColorSpace;
    const mat = (frag, uniforms, blend) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, toneMapped: false, transparent: true, blending: THREE.CustomBlending, vertexShader: QUAD_VERT,
      fragmentShader: 'precision highp float; in vec2 vUv; out vec4 o; ' + frag, uniforms: { uAt: { value: new THREE.Vector4(0, 0, 1, 1) }, ...uniforms }, ...blend });
    // BloodDrop + Blur + BloodBlit: 旧 + z·((xy·z, z, w·z) − 旧)，z = 模糊后的 min(1, a × 寿命)。固定混合做不到四个通道都乘 z，拆成两个小方块: 先 旧 × (1 − z)，再加上去；每帧最多一滴 (离线端每帧也只发一滴)
    const B = HITFX.blood, tex = { value: this.drop }, life = { value: 1 }, grow = { value: new THREE.Vector4(1, 1, 0, 0) };
    // 原版是「画滴 → 横模糊 → 竖模糊 → 合并」四趟；一次只有一滴，这里直接在滴的方块里把 7 × 7 次取样做完 (方块放大到装得下模糊边)，不用多备两张贴图。d = 模糊后的 (x, y, z)；
    // 厚度 w 不用算: 原版画滴前把贴图清成 (0, 0, 0, 1) (0x15a64e7)，再叠加就一直是 1
    const head = `uniform sampler2D uTex; uniform float uLife; uniform vec4 uGrow; const float K[7] = float[7](${B.blurK.map(v => v.toFixed(2)).join(', ')});
      void main(){ vec2 q = (vUv - .5) * uGrow.xy + .5; vec3 d = vec3(0.);
      for (int j = 0; j < 7; j++) for (int i = 0; i < 7; i++) { vec2 p = q + vec2(i - 3, j - 3) * uGrow.zw; if (all(greaterThanEqual(p, vec2(0.))) && all(lessThanEqual(p, vec2(1.)))) {
        vec3 t = textureLod(uTex, vec2(p.x, 1. - p.y), 0.).rgb; d += K[i] * K[j] * vec3(t.b > .01 ? t.rg : vec2(0.), min(1., t.b * uLife)); } }
      float z = d.z; `;
    this.holeMat = mat(head + 'o = vec4(z); }', { uTex: tex, uLife: life, uGrow: grow }, { blendSrc: THREE.ZeroFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendEquation: THREE.AddEquation });
    this.dropMat = mat(head + 'o = vec4(d.xy * z, z, z) * z; }', { uTex: tex, uLife: life, uGrow: grow }, { blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation });
    this.dropMat.uniforms.uAt = this.holeMat.uniforms.uAt;
    // BloodCountdown: 寿命每次减一点 (减法混合，自动停在 0)
    this.fadeMat = mat('uniform float uFade; void main(){ o = vec4(0., 0., uFade, 0.); }', { uFade: { value: 0 } }, { blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.ReverseSubtractEquation });
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.quad = new THREE.Mesh(g, this.dropMat); this.quad.frustumCulled = false; this.scene = new THREE.Scene(); this.scene.matrixWorldAutoUpdate = false; this.scene.add(this.quad); this.cam = new THREE.Camera();
    const U = this.uniforms = FX_UNIFORMS; U.uFxBlood.value = rt.texture; U.uFxNear.value = this.near; U.uFxPrev.value = null; for (const k of ['uFxA', 'uFxB', 'uFxC', 'uFxW']) U[k].value.set(0, 0, 0, 0);
    pipe.fx = { active: false, uniforms: this.uniforms, glsl: FX_GLSL };
  }
  // 溅血贴图的三个材质真画一遍 (方块缩成零, 一个像素也不动): 光编译的话第一次中弹那帧还要查参数、建管线
  warm() {
    this.pipe.warm(this.r); const r = this.r, was = r.getRenderTarget(), ac = r.autoClear, v = this._v.set(0, 0, 0, 0); r.autoClear = false;
    try { r.setRenderTarget(this.blood); for (const m of [this.holeMat, this.dropMat, this.fadeMat]) { const at = m.uniforms.uAt, keep = at.value; at.value = v; this.quad.material = m; try { r.render(this.scene, this.cam); } finally { at.value = keep; } } } finally { r.setRenderTarget(was); r.autoClear = ac; }
  }
  hit(o) { this.state.hit(o); }
  // 自动曝光要量没加效果的画面 (离线端曝光在这些效果之前)：有效果时给它离屏的那张，没有就照旧量画布
  source() { const P = this.pipe, t = P.fx.active && P.targets?.scene, fb = t && this.r.properties.get(t).__webglFramebuffer; return fb ? { fb, w: P.w, h: P.h } : null; }
  // 每帧 (模拟之后)。recoil: raid.recoilView，受击晃动乘在镜头后坐后面，第一人称的逆变换一起处理
  update(dt, player, recoil) {
    const S = this.state; S.update(dt, player); this.dt = dt;
    if (recoil && !S.shake.still) { const d = Math.PI / 180, x = S.shake.x; recoil.q.multiply(this._q.setFromEuler(this._e.set(x[0] * d, x[1] * d, x[2] * d))); }
  }
  // 画面之前: 更新溅血贴图、写 uniform。dt 为 0 (暂停) 时不淡出
  render(dt = this.dt || 0) {
    this.dt = 0; const S = this.state, v = S.v, U = this.uniforms, r = this.r, W = r.domElement.width, H = r.domElement.height, asp = W / Math.max(1, H);
    this.paint(dt, asp);
    const on = S.active && (this.painted || S.lasting);
    U.uFxA.value.set(v.radial, v.blur, v.double, this.prevOK ? v.motion : 0); U.uFxB.value.set(v.vignette * .02, this.near.userData.ready ? v.low : 0, v.mask, v.radius);
    U.uFxC.value.set(v.gray, this.painted ? 1 : 0, asp, v.heavy * .02); U.uFxW.value.set(v.wiggleT, v.wiggleScale, v.wiggle, 0);
    return this.pipe.fx.active = on;
  }
  paint(dt, asp) {
    const S = this.state, B = HITFX.blood, q = S.queue; if (!q.length && !this.painted) return; if (!this.drop.userData.ready) return;
    const r = this.r, ac = r.autoClear, prev = r.getRenderTarget(), w = this.bloodWidth, h = Math.max(64, Math.round(w / asp)); r.autoClear = false;
    if (this.blood.height !== h || this.blood.width !== w) { this.blood.setSize(w, h); this.painted = false; }
    try {
      r.setRenderTarget(this.blood);
      if (!this.painted) { const c = r.getClearColor(new THREE.Color()), a = r.getClearAlpha(); r.setClearColor(0, 0); r.clear(true, false, false); r.setClearColor(c, a); }
      // 淡出: 8 秒的设计值被 8 位贴图的最小步长顶成每帧 1/256 (60 帧 → 4.3 秒)。这里按时间折算，攒够 1/255 才减
      this.fadeAcc += dt * Math.max(1 / B.life, B.quantum * B.fps); const n = Math.floor(this.fadeAcc * 255);
      if (this.painted && n > 0) { this.fadeAcc -= n / 255; this.fadeMat.uniforms.uFade.value = n / 255; this.quad.material = this.fadeMat; r.render(this.scene, this.cam); }
      const d = q.shift();
      if (d) { const U = this.dropMat.uniforms; const m = B.blurStep * 6, hx = d.s, hy = d.s * asp;   // 模糊边 3 步 = 屏幕的 3 × 34 / 2048，换成 −1–1 坐标 × 2
        U.uAt.value.set(d.x * 2 - 1, (d.y * 2 - 1) * asp, hx + m, hy + m); U.uGrow.value.set((hx + m) / hx, (hy + m) / hy, B.blurStep / hx, B.blurStep / hy); U.uLife.value = d.life; for (const m of [this.holeMat, this.dropMat]) { this.quad.material = m; r.render(this.scene, this.cam); } this.painted = true; S.bloodLeft = 1 / Math.max(1 / B.life, B.quantum * B.fps) + .1; }
      if (this.painted && !q.length && S.bloodLeft <= 0) this.painted = false;
    } finally { r.setRenderTarget(prev); r.autoClear = ac; }
  }
  // 画完之后: 有残影时存一份画布 (只有脑震荡用)
  after() {
    if (!(this.state.v.motion > 0)) { this.prevOK = false; return; }
    const r = this.r, c = r.domElement;
    let t = this.prev;
    if (!t || t.image.width !== c.width || t.image.height !== c.height) {
      t?.dispose();
      t = this.prev = new THREE.FramebufferTexture(c.width, c.height);
      // screen.end 之后读的是画布。没有 alpha 的默认缓冲不能拷进 RGBA，
      // WebGL2 的 texStorage2D 还要求明确的有尺寸内部格式。
      if (r.getContextAttributes()?.alpha === false) {
        t.format = THREE.RGBFormat;
        t.internalFormat = 'RGB8';
      }
      t.minFilter = t.magFilter = THREE.LinearFilter;
      t.colorSpace = THREE.NoColorSpace;
      this.uniforms.uFxPrev.value = t;
    }
    r.copyFramebufferToTexture(t); this.prevOK = true;
  }
  dispose() { if (this.disposed) return; this.disposed = true; this.pipe.fx = { active: false, uniforms: {}, glsl: '' }; this.blood.dispose(); this.prev?.dispose(); this.drop.dispose(); this.near.dispose(); this.dropMat.dispose(); this.holeMat.dispose(); this.fadeMat.dispose(); this.quad.geometry.dispose(); }
}
