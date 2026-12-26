// inertia.js - 移动惯性：照 PC 离线端 GameAssembly.dll 的移动状态机逐式移植 (纯计算, 不碰地图和画面)。
// 地址、对拍办法和没核实的地方见 analysis/inertia/REPORT.md；tools/test_inertia_ga.mjs 拿原函数的执行结果逐步对拍。
// 离线端的位移 = 动画根运动: 脚本算出速度参数 S 和方向, 动画状态机 (站 / 走 / 冲刺 / 急停 / 落地) 按交叉淡化混出速度, 再按状态保留一部分上一帧速度。
// 坐标: 本地 x 右 z 前; 世界同 player.js (forward = (-sin yaw, -cos yaw), right = (cos yaw, -sin yaw))。

// config.Inertia (analysis/items/offline_client/TestGlobals.json); 带 * 的两项 JSON 里没有, 取类的构造默认值 (0x1f88d30)
export const INERTIA = {
  InertiaLimits: { x: 0, y: 73, z: .5 }, InertiaLimitsStep: .025,
  WalkInertia: { x: .0025, y: .167 }, MoveTimeRange: { x: .035, y: .125 }, MaxTimeWithoutInput: { x: .1, y: .3 }, ExitMovementStateSpeedThreshold: { x: .01, y: .01 },
  SideTime: { x: 2, y: 1 }, DiagonalTime: { x: 1.4, y: 1 }, MinDirectionBlendTime: .15,
  MinMovementAccelerationRangeRight: { x: .8, y: 1 }, MaxMovementAccelerationRangeRight: { x: .3, y: 1 }, CrouchSpeedAccelerationRange: { x: .475, y: .75 },
  ProneDirectionAccelerationRange: { x: 2.5, y: 2 }, ProneSpeedAccelerationRange: { x: 1, y: 1.6 },
  PreSprintAccelerationLimits: { x: 3, y: 1.7 }, SprintAccelerationLimits: { x: 1, y: 0 }, SprintBrakeInertia: { x: 0, y: 55 }, SprintTransitionMotionPreservation: { x: .7, y: .9 },
  SprintSpeedInertiaCurveMin: { x: .3, y: 1 }, SprintSpeedInertiaCurveMax: { x: 1.5, y: .3 }, AverageRotationFrameSpan: 60,
  BaseJumpPenalty: .3, BaseJumpPenaltyDuration: .4, PenaltyPower: 1.23, DurationPower: 1.07, SpeedInertiaAfterJump: { x: 1, y: 1.55 },
  FallThreshold: .15, SpeedLimitAfterFallMin: { x: .3, y: 1 }, SpeedLimitAfterFallMax: { x: 4, y: 0 }, SpeedLimitDurationMin: { x: .3, y: .5 }, SpeedLimitDurationMax: { x: 2, y: 1.2 },
  InertiaTiltCurveMin: { x: 0, y: .22 }, InertiaTiltCurveMax: { x: 1, y: .06 }, TiltInertiaMaxSpeed: { x: .6, y: .5 }, InertiaBackwardCoef: { x: .6, y: .4 },
  WeaponFlipSpeed: { x: 1, y: .5 },
  SpeedSmoothing: 3,                     // * +0x10c: 速度参数每帧朝目标走 dt × 3
  DiscreteDirectionTime: { x: .1, y: .2 },   // * +0x128
};
// EFTHardSettings (resources.assets #45760): +0x48 / 4c / 50 / 60 / 380 / 394, 曲线 +0x38 (蹲姿系数) / +0x40 (起步下限, 第二个键随惯性移动)
export const HARD = { idleKeep: .8, maxAccel: 100, brake: 1.2, sprintStart: .5, sprintTurn: 5, bodyTurn: 5, landSpeed: .35 };
export const SPRINT_BONUS = { x: .5, y: 1 };   // config.SprintSpeed: 冲刺参数上限 = 1 + 它 (力量 0 级 / 60 级), 0x192ccb0
const FADE = { idleRun: .15, idleSprint: .1334, runIdle: .15, runSprint: .2011, sprintRun: .33, sprintStop: .05, stopRun: .4172, landRun: .15, landIdle: .15 };   // PlayerAnimController 的过渡时长 (秒; sprintStop / stopRun / landRun 是本状态时长的倍数)

const clamp = (v, a, b) => v < a ? a : v > b ? b : v, clamp01 = v => clamp(v, 0, 1), lerp = (a, b, t) => a + (b - a) * t;
const at = (v, t) => v.x + (v.y - v.x) * clamp01(t);                                    // Vector2.Evaluate 0x1a15fe0
const inv = (v, w) => v.x === v.y ? 0 : clamp01((w - v.x) / (v.y - v.x));                // Vector2.InverseLerp 0x4066030
function hermite(a, b, t, m0 = 0, m1 = 0) {   // AnimationCurve 两个键之间; a / b = {x 时间, y 值}
  if (t <= a.x) return a.y; if (t >= b.x) return b.y;
  const d = b.x - a.x, k = (t - a.x) / d, k2 = k * k, k3 = k2 * k;
  return (2 * k3 - 3 * k2 + 1) * a.y + (k3 - 2 * k2 + k) * d * m0 + (3 * k2 - 2 * k3) * b.y + (k3 - k2) * d * m1;
}
const wrap = a => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;

// 负重 (千克) → 惯性 0–1: t = InverseLerp(上下限 + 步长 × 力量等级), I = lerp(t³, t, .5)。0x1a5dd90 / 0x3d9ab60
export function inertiaOf(kg, strength = 0, carry = 1) {
  const L = INERTIA.InertiaLimits, s = INERTIA.InertiaLimitsStep * strength, t = inv({ x: (L.x + s) * carry, y: (L.y + s) * carry }, kg), c = t * t * t;
  return (t - c) * clamp01(L.z) + c;
}
// 惯性变了才算一次的参数。0x3d9ab60 / 0x22aa4a0 / 0x301a170
export function inertiaParams(I) {
  const P = INERTIA, walk = at(P.WalkInertia, I);
  const key = { x: at({ x: P.MinMovementAccelerationRangeRight.x, y: P.MaxMovementAccelerationRangeRight.x }, I), y: at({ x: P.MinMovementAccelerationRangeRight.y, y: P.MaxMovementAccelerationRangeRight.y }, I) };
  return {
    I, walk, side: at(P.SideTime, I), diagonal: at(P.DiagonalTime, I), pause: at(P.MoveTimeRange, I), noInput: at(P.MaxTimeWithoutInput, I), exit: at(P.ExitMovementStateSpeedThreshold, I),
    accelMin: hermite({ x: 0, y: 0 }, key, walk, 3.3333), preSprint: at(P.PreSprintAccelerationLimits, I), sprintAccel: inv(P.SprintAccelerationLimits, I), brakeClip: at(P.SprintBrakeInertia, I), brakeKeep: at(P.SprintTransitionMotionPreservation, I),
    turnFloor: (2 - I) * P.SprintSpeedInertiaCurveMax.y, jump: at(P.SpeedInertiaAfterJump, I), proneSpeed: at(P.ProneSpeedAccelerationRange, I), proneTurn: at(P.ProneDirectionAccelerationRange, I), discrete: at(P.DiscreteDirectionTime, I),
    tilt: { step: hermite(P.InertiaTiltCurveMin, P.InertiaTiltCurveMax, I), max: at(P.TiltInertiaMaxSpeed, I), back: at(P.InertiaBackwardCoef, I) }, flip: at(P.WeaponFlipSpeed, I),
  };
}
// 起跳落地后的限速: 上限是速度参数的绝对值 (不是乘数)。0x868170
export function jumpPenalty(p, maxSpeed = .625) {
  const P = INERTIA; return { limit: Math.max(0, (1 - (Math.pow(p.jump, P.PenaltyPower) + P.BaseJumpPenalty - 1)) * maxSpeed), time: Math.pow(p.jump, P.DurationPower) + P.BaseJumpPenaltyDuration - 1 };
}
// 从 h 米掉下来的限速 (同样是绝对值; ≥ 1 = 不限)。0x4029d80
export function fallPenalty(h) {
  const P = INERTIA; if (h < P.FallThreshold) return null;
  const time = hermite(P.SpeedLimitDurationMin, P.SpeedLimitDurationMax, h), limit = hermite(P.SpeedLimitAfterFallMin, P.SpeedLimitAfterFallMax, h);
  return time > 0 && limit < 1 ? { limit, time } : null;
}
// Vector2.SmoothDamp (带最大速度和防越过)。0x3f66e90
export function smoothDamp2(s, tx, ty, T, max, dt) {
  T = Math.max(1e-4, T); const w = 2 / T, x = w * dt, e = 1 / (1 + x + .48 * x * x + .235 * x * x * x), M = max * T;
  let cx = s.x - tx, cy = s.y - ty; const d2 = cx * cx + cy * cy; if (d2 > M * M) { const d = Math.sqrt(d2); cx = cx / d * M; cy = cy / d * M; }
  const gx = s.x - cx, gy = s.y - cy, ox = (s.vx + w * cx) * dt, oy = (s.vy + w * cy) * dt;
  s.vx = (s.vx - w * ox) * e; s.vy = (s.vy - w * oy) * e; let nx = gx + (cx + ox) * e, ny = gy + (cy + oy) * e;
  if ((tx - s.x) * (nx - tx) + (ty - s.y) * (ny - ty) > 0) { nx = tx; ny = ty; s.vx = s.vy = 0; }
  s.x = nx; s.y = ny;
}
// 冲刺参数 (Sprint 树的 SprintSpeed) 每帧。turn = 最近 60 帧平均每帧转过的角度 (度), over = 冲刺超重 0–1, bonus = 力量加成, limit = 落地限速。0x21a8410
export function sprintStep(cur, p, dt, { turn = 0, over = 0, bonus = SPRINT_BONUS.x, limit = 1, lower = .1 } = {}) {
  const full = (lerp(1, lower, clamp01(over)) * bonus + 1) * limit, k = Math.max(hermite(INERTIA.SprintSpeedInertiaCurveMin, INERTIA.SprintSpeedInertiaCurveMax, Math.abs(turn)), p.turnFloor);
  const t = clamp(k * full, .1, Math.max(.1, full)); return clamp(cur + (t - cur >= 0 ? 1 : -1) * dt * p.sprintAccel, .01, t);
}
const crouchCurve = [[0, 0, 0, 0], [.2, 0, -0, 7.2043], [1, 1, 1.1883, 0]];   // EFTHardSettings +0x38: 1 − 姿势 → 蹲姿系数用多少
function crouchK(level, speed) {
  const t = clamp01(1 - level), [a, b] = t < .2 ? [crouchCurve[0], crouchCurve[1]] : [crouchCurve[1], crouchCurve[2]];
  return 1 + (at(INERTIA.CrouchSpeedAccelerationRange, speed) - 1) * clamp01(hermite({ x: a[0], y: a[1] }, { x: b[0], y: b[1] }, t, a[3], b[2]));
}

// ---- 走路状态的脚本部分 (RunState: 进入 0x3d0ecb0, 每帧 0x3f574a0 + 0x33c9200 + 0x3356bb0), 和原函数逐步对拍的就是它 ----
// 输入 inp = {x, z} 本地方向 (原版是 ±1, 斜向 (1, 1)); toWorld / toLocal 用身体偏航 (不是镜头)
export class RunScript {
  constructor() {
    this.S = 0;                             // 动画 Speed 参数 (MovementContext +0xa0), 停下以后保留
    this.dir = { x: 0, z: 0 };              // MovementContext +0xb8: 平滑后的本地方向 (Direct_X / Direct_Y)
    this.d = { x: 0, y: 0, vx: 0, vy: 0 };  // 平滑后的方向 (世界)
    this.v = { x: 0, y: 0, vx: 0, vy: 0 };  // 平滑后的速度向量 (世界, 长度 = 目标 S)
    this.had = this.lastIn = null; this.reset();
  }
  reset() { this.pause = 0; this.pend = { x: 0, z: 0 }; this.lastIn = { x: 0, z: 0 }; this.prev ??= { x: 0, z: 0 }; this.ever = false; this.quiet = 0; this.lastSpeed = 0; this.delta = 0; this.min = 0; }
  enter(p, yaw, speed, fromSprint = false, prone = false) {
    const s = Math.sin(yaw), c = Math.cos(yaw); this.reset(); this.yaw = yaw;
    this.d.x = this.dir.x * c - this.dir.z * s; this.d.y = -this.dir.x * s - this.dir.z * c;
    // 从冲刺进来速度向量从 (0, 1) 开始: 原版写死世界 +Z, 这里取身体前方, 免得朝不同方向手感不同
    this.v.x = fromSprint ? -s : 0; this.v.y = fromSprint ? -c : 0; this.lastSpeed = speed; this.min = Math.max(0, speed - p.accelMin);
    this.kSpeed = prone ? p.proneSpeed : 1; this.kTurn = prone ? p.proneTurn : 1;
  }
  // 返回 'stop' = 该停了 (Inert 置假)。speed = 角色速度 (0–1), level = 姿势, hold = 正在蓄冲刺 (S 归 PreSprint 管)
  step(dt, p, inp, { yaw, speed, level = 1, hold = false }) {
    let x = inp.x, z = inp.z; const zero = !x && !z, ax = Math.abs(x), az = Math.abs(z);
    const coef = !az ? (ax ? p.side : 1) : ax ? p.diagonal : 1;
    if ((this.lastIn.x || this.lastIn.z) && !zero && this.pause <= 0 && this.lastIn.x * x + this.lastIn.z * z < 0) { this.pend = { x, z }; this.pause = p.pause; }
    if (this.pause > 0) { x = z = 0; this.pause -= dt; if (this.pause < 0) { this.pause = 0; this.dirRaw = { ...this.pend }; return 'stop'; } }
    const still = !x && !z; if (!still) this.lastIn = { x, z };
    const s = Math.sin(yaw), c = Math.cos(yaw), wx = x * c - z * s, wz = -x * s - z * c, l = Math.hypot(wx, wz);
    const fc = clamp(speed, .01, 1), k = l > 1e-5 ? fc * this.kSpeed * crouchK(level, speed) / l : 0, tx = wx * k, tz = wz * k;
    if ((this.prev.x || this.prev.z) && still) this.delta = this.S;
    else if (still || this.ever) { if (this.lastSpeed !== fc) { this.min = Math.max(0, speed - p.accelMin); this.delta = Math.abs(fc - Math.hypot(this.v.x, this.v.y)); } }
    else this.delta = fc;
    this.lastSpeed = fc;
    let T = p.walk * this.delta * coef; if (this.S > fc || still) T /= HARD.brake;
    smoothDamp2(this.v, tx, tz, T, HARD.maxAccel, dt);
    let m = Math.hypot(this.v.x, this.v.y); if (this.min > m) { m = this.min; this.v.x = tx / fc * m; this.v.y = tz / fc * m; }
    if (!hold) this.S = Math.abs(m - this.S) < .001 ? m : lerp(this.S, m, clamp01(dt * INERTIA.SpeedSmoothing));
    this.prev = { x: wx, z: wz }; if (!still) this.ever = true;
    smoothDamp2(this.d, wx, wz, Math.max(INERTIA.MinDirectionBlendTime, T) / this.kTurn, HARD.maxAccel, dt);
    this.dir.x = this.d.x * c - this.d.y * s; this.dir.z = -this.d.x * s - this.d.y * c;
    this.quiet = still ? this.quiet + dt : 0;
    return this.quiet > p.noInput - 1e-6 && this.v.x ** 2 + this.v.y ** 2 < p.exit ** 2 ? 'stop' : '';
  }
}

// ---- 根运动 ----
// 急停片段 Transition_Sprint_To_Idle / _Fast 的根速度 (米/秒, 每 1/30 秒一段, 之后都是 0)
const STOP = { slow: [10.98, 8.25, 5.92, 3.97, 2.41, 1.24, .46, .07], fast: [2.41, 1.24, .46, .07], slowT: .7666667, fastT: .6333333 };
const LAND = { idle: .5, move: .4, v: [1.0675, 2.5025, 3.945] };   // idle_jump_land 不动; walk_jump_land_*: Speed 0 / .5 / 1
const DIRS = [[0, 1], [1, 1], [1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0], [-1, 1], [0, 0]], UNIT = DIRS.map(([x, z]) => { const l = Math.hypot(x, z) || 1; return [x / l, z / l]; });
// MOVE 树的方向混合 (自由笛卡尔): 9 个点, 中心那格放 Direct 指的正方向。返回单位速度下的本地方向向量
function blendDir(x, z, cx, cz) {
  let W = 0, vx = 0, vz = 0;
  for (let i = 0; i < 9; i++) {
    let m = 1; const px = x - DIRS[i][0], pz = z - DIRS[i][1];
    for (let j = 0; j < 9; j++) { if (j === i) continue; const dx = DIRS[j][0] - DIRS[i][0], dz = DIRS[j][1] - DIRS[i][1]; m = Math.min(m, 1 - (px * dx + pz * dz) / (dx * dx + dz * dz)); }
    if (m <= 0) continue; W += m; vx += m * (i < 8 ? UNIT[i][0] : cx); vz += m * (i < 8 ? UNIT[i][1] : cz);
  }
  return W ? { x: vx / W, z: vz / W } : { x: cx, z: cz };
}
export function moveDirection(dir, discrete) {
  const m = Math.max(Math.abs(dir.x), Math.abs(dir.z)); if (m < 1e-6) return { ...discrete };
  const k = m > 1 ? 1 / m : 1, v = blendDir(dir.x * k, dir.z * k, discrete.x, discrete.z), e = blendDir(dir.x / m, dir.z / m, 0, 0), l = Math.hypot(e.x, e.z) || 1;
  return { x: v.x / l, z: v.z / l };   // 摇杆指在两个 45° 之间时原版 (键盘) 不会出现, 混合后会变慢几个百分点, 这里补回来
}

// ---- 整个移动: 状态机 + 交叉淡化 + 保留速度 ----
export class Inertia {
  // moveV(S, level) / sprintV(参数) / proneV(本地方向) → 米/秒 (player.js 的混合树)
  constructor({ moveV, sprintV, sprintT = () => 1.15 }) { this.moveV = moveV; this.sprintV = sprintV; this.sprintT = sprintT; this.run = new RunScript(); this.params = inertiaParams(0); this.vx = this.vz = 0; this.limits = []; this.clear(); }
  // 站定 (传送 / 翻越 / 趴下 / 搜刮后)
  clear(yaw = 0) {
    this.state = 'idle'; this.fade = null; this.nt = 0; this.inert = this.sprintOn = this.sprintAnim = false; this.sprintP = HARD.sprintStart; this.body = yaw; this.vx = this.vz = 0; this.quiet = 0; this.amp = 1; this.stopT = 0;
    this.run.S ||= .625; this.run.dir = { x: 0, z: 1 }; this.run.prev = { x: 0, z: 0 }; this.run.reset(); this.discrete = { x: 0, z: 1 }; this.turns = new Float32Array(INERTIA.AverageRotationFrameSpan); this.turnAt = 0; this.turnSum = this.turnD = this.turnT = 0; this.lastYaw = null; this.acc = 0; this.limit = 1;
  }
  setLoad(I) { if (this.params.I !== I) this.params = inertiaParams(I); }
  get S() { return this.run.S; }
  get moving() { return this.state !== 'idle' || Math.hypot(this.vx, this.vz) > .05; }
  addLimit(l) { if (l && l.time > 0) { const a = this.limits[0]; this.limits = [a ? { limit: Math.min(a.limit, l.limit), left: Math.max(a.left, l.time) } : { limit: l.limit, left: l.time }]; } }   // 同一个原因只留一条: 上限取小、时限取晚 (0x3a9b320)
  // 换状态 = 动画开始过渡的那一刻
  go(next, dur) {
    const p = this.params, prev = this.state; this.fade = { from: prev, nt: this.nt, stopT: this.stopT, t: 0, dur }; if (prev === 'sprint') this.sprintP0 = this.sprintP;
    this.state = next; this.nt = 0;
    if (prev === 'sprint' || prev === 'air') this.sprintP = next === 'sprint' && prev === 'air' ? this.sprintP : HARD.sprintStart;
    if (next === 'run' || next === 'sprint') this.run.enter(p, this.body, this.speed, prev === 'sprint', this.prone);
    if (next === 'land') this.quiet = 0;
    if (dur <= 0) this.fade = null;
  }
  // 从别处交还控制时已经带着速度 (翻越结束 / 走下矮台阶): 接着走, 不经过落地动作
  resume(vx, vz, yaw) {
    if (Math.hypot(vx, vz) < .05) { const S = this.run.S; this.clear(yaw); this.run.S = S; return; }
    this.vx = vx; this.vz = vz; this.body = yaw; this.lastYaw = null; this.fade = null; this.nt = 0; this.state = 'air'; this.inert = true; this.level ??= 1; this.speed ??= .625; this.go(this.sprintAnim ? 'sprint' : 'run', .0671); this.fade.v = { x: vx, z: vz };
    const s = Math.sin(yaw), c = Math.cos(yaw), x = vx * c - vz * s, z = -vx * s - vz * c, l = Math.hypot(x, z); this.run.dir = { x: x / l, z: z / l }; this.run.d = { x: vx / l, y: vz / l, vx: 0, vy: 0 }; this.face(x, z, true);
  }
  // 落地: from = 起跳时的状态 ('idle' / 'run' / 'sprint'), v = 落地瞬间的世界速度
  land(from, vx, vz, yaw) {
    this.vx = vx; this.vz = vz; this.body = yaw; this.lastYaw = null; this.fade = null; this.nt = 0; this.state = 'air'; this.level ??= 1; this.speed ??= .625;
    if (from === 'sprint') { this.go(this.sprintAnim ? 'sprint' : 'run', this.sprintAnim ? .0994 : .0671); this.fade.v = { x: vx, z: vz }; return; }
    this.landT = from === 'run' ? LAND.move : LAND.idle; this.landMove = from === 'run'; this.go('land', 0); this.inert = from === 'run';
  }
  // 一个动画状态的根速度 (世界)
  root(state, nt, stopT, sprintP) {
    const s = Math.sin(this.body), c = Math.cos(this.body); let x = 0, z = 0;
    if (state === 'run' || (state === 'land' && this.landMove && this.inert)) {   // 落地时没推摇杆 = InertFloat 0 = 原地落地动作, 没有根运动
      const u = moveDirection(this.run.dir, this.discrete), S = clamp01(this.run.S), v = (state === 'land' ? lerp(LAND.v[S < .5 ? 0 : 1], LAND.v[S < .5 ? 1 : 2], S < .5 ? S * 2 : S * 2 - 1) : this.prone ? this.proneV : this.moveV(S, this.level)) * this.amp; x = u.x * v; z = u.z * v;
    } else if (state === 'sprint') { const a = clamp(this.run.dir.x, -1, 1) * 20 * Math.PI / 180, v = this.sprintV(sprintP); x = Math.sin(a) * v; z = Math.cos(a) * v; }
    else if (state === 'stop') { const w = clamp01((this.params.brakeClip + 30) / 60), i = nt * stopT * 30, q = (a, T) => a[Math.floor(i * T / stopT + 1e-6)] || 0; z = lerp(q(STOP.fast, STOP.fastT), q(STOP.slow, STOP.slowT), w); }
    return { x: x * c - z * s, z: -x * s - z * c };
  }
  // 每帧。i = { x, z 摇杆 (长度 ≤ 1), sprint 想冲刺而且条件都满足, yaw 镜头偏航, level 姿势 0–1, prone, proneV 爬行速度, speed 速度参数 (已含开镜 / 负重), max 速度上限, over 冲刺超重, bonus, blocked 不许动 }
  step(dt, i) {
    if (this.instant) {   // 不带惯性 (只给导航工具和它的测试用: 那里查的是地形, 要按得准)
      const m = Math.min(1, Math.hypot(i.x, i.z)), go = m > .03 && !i.blocked, s = Math.sin(i.yaw), c = Math.cos(i.yaw), run = !!i.sprint && go; this.level = i.level ?? 1; this.run.S = i.speed; this.sprintP = 1; this.state = !go ? 'idle' : run ? 'sprint' : 'run';
      const v = go ? run ? this.sprintV(1) : i.prone ? i.proneV : this.moveV(i.speed, this.level) : 0, x = i.x * v, z = i.z * v; if (go) this.run.dir = { x: i.x / m, z: i.z / m }; this.vx = x * c - z * s; this.vz = -x * s - z * c; return { x: this.vx, z: this.vz };
    }
    this.acc += dt; let n = 0, x = 0, z = 0; const h = 1 / 60;
    while (this.acc > 1e-9 && n < 8) { const q = Math.min(h, this.acc); this.tick(q, i); x += this.vx * q; z += this.vz * q; this.acc -= q; n++; }
    this.acc = 0; return dt > 0 ? { x: x / dt, z: z / dt } : { x: 0, z: 0 };
  }
  tick(dt, i) {
    const p = this.params, run = this.run, mag = Math.min(1, Math.hypot(i.x, i.z)), has = mag > .03 && !i.blocked; let x = 0, z = 0;
    if (has) { const m = Math.max(Math.abs(i.x), Math.abs(i.z)); x = i.x / m; z = i.z / m; if (Math.abs(x) < .05) x = 0; if (Math.abs(z) < .05) z = 0; this.amp += clamp((this.state === 'idle' ? 1 : 0) + dt * 12, 0, 1) * (mag - this.amp); }   // 摇杆推多少 = 速度打几折 (触屏适配, 原版是滚轮调速)
    this.level = i.level ?? 1; this.prone = !!i.prone; this.proneV = i.proneV || 0;
    // 限速 (落地) 和平均转角
    for (const l of this.limits) l.left -= dt; this.limits = this.limits.filter(l => l.left > 0); this.limit = this.limits.length ? this.limits[0].limit : 1;
    if (this.lastYaw !== null) {   // 平均转角按 1/60 秒一格存, 120 帧的屏幕上窗口也是 1 秒
      this.turnD += wrap(i.yaw - this.lastYaw) * 180 / Math.PI; this.turnT += dt; if (this.turnT >= 1 / 60 - 1e-6) { const d = this.turnD / (60 * this.turnT); this.turnSum += d - this.turns[this.turnAt]; this.turns[this.turnAt] = d; this.turnAt = (this.turnAt + 1) % this.turns.length; this.turnD = this.turnT = 0; }
    }
    this.lastYaw = i.yaw;
    // 身体跟着镜头转 (0x1716860): 站着不动时原版要偏到 45° 才转身, 本作第一人称的身体不滞后, 直接跟上; 趴着转身已经被碰撞限住, 也不再滞后
    const a = wrap(i.yaw - this.body); this.body = this.prone || (this.state === 'idle' && !this.fade) ? i.yaw : this.body + a * clamp01(dt * HARD.bodyTurn * (1 + clamp01((Math.abs(a) * 180 / Math.PI - 10) / 35)));
    // 物理冲刺标志 → 蓄到 S = 1 才切冲刺动画
    const want = !!i.sprint && has && z > 0 && this.limit > 0; this.sprintOn = want;
    const base = Math.min(i.speed, this.limit); if (want && (this.state === 'run' || this.state === 'sprint')) run.S = Math.min(1, run.S + dt * p.preSprint); else if (run.S > base) run.S = base;
    this.speed = want ? Math.max(run.S, base) : base;
    if (has && !this.runLatch(x, z)) this.inert = true;
    if (!want) this.sprintAnim = false; else if (run.S >= 1 && this.level > .7) this.sprintAnim = true;
    if (!has && this.state === 'sprint') this.inert = false;
    // 脚本
    if (this.state === 'run') {
      if (run.step(dt, p, { x, z }, { yaw: this.body, speed: this.speed, level: this.prone ? 1 : this.level, hold: want }) === 'stop') { this.inert = false; this.turnBack = has; }
      else if (run.pause <= 0) this.face(x, z, has);
    } else if (this.state === 'sprint') {
      const k = clamp01(dt * HARD.sprintTurn); run.dir.x += (x - run.dir.x) * k; run.dir.z += (z - run.dir.z) * k; if (has) this.face(x, z, true);
      this.sprintP = sprintStep(this.sprintP, p, dt, { turn: this.turnSum / this.turns.length, over: i.over, bonus: i.bonus, limit: this.limit });
    } else if (has && this.state !== 'land') run.dir = { x: Math.sign(x) * .01, z: Math.sign(z) * .01 };   // Direct (中心那格) 要到走路状态里才换, 所以反向时先把旧方向淡完 (0x173f790)
    else if (this.state === 'land') { if (has) { this.quiet = 0; if (!this.landMove) run.dir = { x: Math.sign(x) * .01, z: Math.sign(z) * .01 }; } else { this.quiet += dt; if (run.S > HARD.landSpeed) run.S = lerp(run.S, HARD.landSpeed, clamp01(dt * INERTIA.SpeedSmoothing)); this.inert = false; } }
    // 动画
    this.nt += dt / (this.state === 'stop' ? this.stopT : this.state === 'land' ? this.landT : 1); if (this.fade) { this.fade.t += dt; this.fade.nt += dt / (this.fade.from === 'stop' ? this.fade.stopT : 1); if (this.fade.t >= this.fade.dur) this.fade = null; }
    if (!this.fade || (this.fade.from === 'sprint' && this.state === 'run')) this.transition();
    // 根运动 + 保留速度
    const S = this.state; let v = this.root(S, this.nt, this.stopT, this.sprintP);
    if (this.fade) { const w = clamp01(this.fade.t / this.fade.dur), o = this.fade.v || this.root(this.fade.from, this.fade.nt, this.fade.stopT, this.sprintP0); v = { x: lerp(o.x, v.x, w), z: lerp(o.z, v.z, w) }; }
    const keep = S === 'idle' || (S === 'land' && !this.inert) ? HARD.idleKeep : S === 'stop' ? clamp01(p.brakeKeep) : 0;
    if (keep) { const k = Math.pow(keep, dt * 60); v.x = lerp(v.x, this.vx, k); v.z = lerp(v.z, this.vz, k); }
    if (S === 'land' && this.quiet > p.noInput * .5) v.x = v.z = 0;   // 落地后没有输入: 过一小会儿就不再套根运动 (0x24c90a0)
    if (S === 'idle' && !this.fade && v.x * v.x + v.z * v.z < 2.5e-3) v.x = v.z = 0;
    this.vx = v.x; this.vz = v.z;
  }
  runLatch() { return this.state === 'run' && this.turnBack; }   // 反向停顿结束后 Inert 保持假, 直到切回待机
  face(x, z, has) { if (!has) return; const ax = Math.abs(x), az = Math.abs(z); this.discrete = az >= ax ? { x: 0, z: Math.sign(z) } : { x: Math.sign(x), z: 0 }; }
  transition() {
    const p = this.params;
    switch (this.state) {
      case 'idle': if (this.inert) this.go(this.sprintAnim ? 'sprint' : 'run', this.sprintAnim ? FADE.idleSprint : FADE.idleRun); break;
      case 'run': if (!this.inert) { this.turnBack = false; this.go('idle', FADE.runIdle); } else if (this.sprintAnim && !this.fade) this.go('sprint', FADE.runSprint); break;
      case 'sprint': if (!this.sprintAnim) { if (this.inert) this.go('run', FADE.sprintRun); else { const w = clamp01((p.brakeClip + 30) / 60), T = lerp(STOP.fastT, STOP.slowT, w), d = FADE.sprintStop * this.sprintT(this.sprintP); this.stopT = T; this.go('stop', d); } } break;
      case 'stop': if (this.inert) this.go('run', FADE.stopRun * this.stopT); else if (this.nt >= 1) this.go('idle', 0); break;
      case 'land': if (this.landMove) { if (this.nt >= .85 && this.inert) this.go('run', FADE.landRun * this.landT); else if (this.nt >= .95) this.go('idle', FADE.landIdle); } else if (this.nt >= .5 && this.inert) this.go(this.sprintAnim ? 'sprint' : 'run', .25 * this.landT); else if (this.nt >= .85) this.go('idle', FADE.landIdle); break;
    }
  }
}
