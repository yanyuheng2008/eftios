// player.js - 第一人称角色: 导航网格约束移动、体力、分部位生命
import { walkSegment, walkGap, jumpGap, dropGap, walkHeight, restoreNavEdge } from './navwalk.js';
import { ccGround, CC } from './ccground.js';
import { proneGait, motionEvents, clamp, leanClearance } from './posture.js';
import { PlayerLean } from './pcLeanRuntime.js';
import { applyPartDamage, woundRoll } from './damage.js';
import { Inertia, INERTIA, inertiaOf, jumpPenalty, fallPenalty } from './inertia.js';
import { detect, cost, Traversal, freeStep, leaveNav, toNav, settle, rescue, watch, tooSteep } from './vault.js';

export const POSE_EYE_BLEND_SECONDS = .25;

// 窄于控制器半径、坡度超过 2:1 的导航三角形偶尔跨过地形格的接缝。
// 正常一步仅几厘米，插值却能突然升降 2 m：30Hz 跨过去，60Hz 正好踩进面内。
// 只校正已走到的这一点的脚高，不改 XZ、连接关系、碰撞或门。需要前后都在
// 同一片缓坡上、竖直间隙没有楼板、全身扫掠通过；任一条件不满足仍用导航原高。
function terrainSeam(map, tail, poly, x, y, z, px, pz, floor) {
  const M = map.moveCover;
  if (!map.pcTerrain || !M?.distance || !M.clearWalk || !Number.isFinite(floor)) return floor;
  // 从缝进入相邻的缓面时，上一面的脚高已纠正，但误差还未完全收敛。仍逐步核对净空。
  // 海岸线长缝会延续到相邻宽面。导航突然沉入地表时也逐步复核脚下高度和全身净空。
  if (!tail && floor >= y - 1.2 && !thinStep(map.nav,poly)) return floor;
  const dx = px-x, dz = pz-z, len = Math.hypot(dx,dz);
  if (!(len > 1e-7 && len <= .12001)) return floor;
  const start = map.terrainHeight(x,z), end = map.terrainHeight(px,pz), rise = Math.abs(floor-end);
  if (!(Math.abs(start-y) < .42 && Math.abs(end-start) <= len*1.19+.01 && rise > .24 && rise < 3)) return floor;
  if (M.distance({ x:px, y:Math.max(end,floor)+.15, z:pz },{ x:0,y:-1,z:0 },rise+.3) !== Infinity) return floor;
  if (map.doors?.blocks?.(x,z,px,pz,y)) return floor;
  return M.clearWalk(x,start,z,dx/len,dz/len,len,end,(a,b)=>map.terrainHeight(a,b)) ? end : floor;
}
function thinStep(nav,poly) {
  const { verts: v, vStart } = nav, a = vStart[poly] * 3;
  if (vStart[poly + 1] * 3 !== a + 9) return false;
  const ux = v[a+3]-v[a], uy = v[a+4]-v[a+1], uz = v[a+5]-v[a+2];
  const vx = v[a+6]-v[a], vy = v[a+7]-v[a+1], vz = v[a+8]-v[a+2];
  const area2 = (ux*vz-uz*vx)**2, edge2 = Math.max(ux*ux+uz*uz, vx*vx+vz*vz, (ux-vx)**2+(uz-vz)**2);
  return area2 < CC.radius**2 * edge2 && (uy*vz-uz*vy)**2 + (ux*vy-uy*vx)**2 > 4*area2;
}

const CORNER_DIRECTIONS = [15,30,45,60,75].map(a=>[Math.cos(a*Math.PI/180),Math.sin(a*Math.PI/180)]);
export const PARTS = ['head', 'thorax', 'stomach', 'larm', 'rarm', 'lleg', 'rleg'];
export const PART_NAMES = { head: '头部', thorax: '胸部', stomach: '腹部', larm: '左臂', rarm: '右臂', lleg: '左腿', rleg: '右腿' };
export const PART_MAX = { head: 35, thorax: 85, stomach: 70, larm: 60, rarm: 60, lleg: 65, rleg: 65 };   // = 离线端 ProfileHealthSettings.BodyPartsSettings.*.Maximum
// 生命系统参数：PC 离线端客户端自带的 TestGlobals.json config.Health (tools/test_health.mjs 逐项对照)，见 PLAN.md 第二块
export const HEALTH = {
  LightBleeding: { DamageHealth: 1.36, HealthLoopTime: 6, DamageEnergy: 0.5, EnergyLoopTime: 6, DamageHealthDehydrated: 0.4, HealthLoopTimeDehydrated: 6, DefaultDelay: 0.4, EliteVitalityDuration: 22 },
  HeavyBleeding: { DamageHealth: 1.53, HealthLoopTime: 4, DamageEnergy: 0.5, EnergyLoopTime: 5, DamageHealthDehydrated: 0.4, HealthLoopTimeDehydrated: 6, DefaultDelay: 0.4, EliteVitalityDuration: 33 },
  Existence: { EnergyDamage: 3.8, EnergyLoopTime: 60, HydrationDamage: 3.2, HydrationLoopTime: 60, DestroyedStomachEnergyTimeFactor: 5, DestroyedStomachHydrationTimeFactor: 5 },
  Dehydration: { DefaultDelay: 50, DamageOnStrongDehydration: 1, StrongDehydrationLoopTime: 15 },
  Exhaustion: { DefaultDelay: 30, Damage: 1, DamageLoopTime: 5 },
  Pain: { TremorDelay: 30 }, Tremor: { DefaultResidueTime: 0.2 }, LowEdgeHealth: { StartCommonHealth: 130 },
  // ProfileHealthSettings.BodyPartsSettings.*.EnvironmentDamageMultiplier：脱水 / 力竭这类全身伤害按部位乘
  EnvironmentDamageMultiplier: { head: 0.125, thorax: 0.25, stomach: 0.17, larm: 0.5, rarm: 0.5, lleg: 0.5, rleg: 0.5 },
};
const BLEEDS = ['LightBleeding', 'HeavyBleeding'];
const LIMBS = ['stomach', 'larm', 'rarm', 'lleg', 'rleg'];

export class Body {
  get dead() { return !!this._dead; }
  set dead(value) {
    const first = value && !this._dead;
    this._dead = value;
    if (first) this.onFatal?.();
  }
  // maxTable: Bot 的部位血量表 (原版 BotProfiles.json health); 不给就用玩家默认 PART_MAX
  // 效果表 effects: [{type 'LightBleeding'|'HeavyBleeding', part, age 已存在秒数, tH / tE 扣血 / 扣能量计时}]；bleed[part] (1 轻 / 2 重，取较重) 是兼容视图
  constructor(maxMul = 1, maxTable = null) { this.hp = {}; this.max = {}; for (const p of PARTS) { this.max[p] = Math.round((maxTable?.[p] ?? PART_MAX[p]) * maxMul); this.hp[p] = this.max[p]; } this.effects = []; this.bleed = {}; this.fracture = {}; this.pain = 0; this.analgesia = 0; this.painT = 0; this.tremor = false; this.tremorT = 0; this.dead = false; }
  // 弹丸命中: final = 护甲后伤害, raw = 护甲前；扣血与溢出、伤口概率在 damage.js (归武器开火线)。
  // wounds: 那边按离线端规则算好的伤口位 (1 轻出血 / 2 重出血 / 4 骨折)，不传就照旧调 woundRoll；技能 (bleedChance / fractureChance) 在上面再乘一次
  shot(part, final, raw = final, rnd = Math.random, wounds) {
    if (this.dead || !(final > 0)) return { dmg: 0, wounds: 0 };
    const i = PARTS.indexOf(part);
    this.damage(part, final);
    const w = typeof wounds === 'number' ? wounds : woundRoll(i, raw, final, rnd);
    this.applyWounds(part, w, rnd);
    this.pain = Math.min(1, this.pain + final / 120 * (this.painChance ?? 1));   // 中弹的短暂疼痛：本项目设定 (离线端没有时长字段)
    return { dmg: final, wounds: w };
  }
  // 按部位扣血 (损毁部位再受伤按 damage.js 的溢出规则分摊)；头 / 胸归零即死亡
  damage(part, dmg) {
    if (this.dead || !(dmg > 0)) return;
    const hp = PARTS.map(p => this.hp[p]), max = PARTS.map(p => this.max[p]);
    applyPartDamage(hp, max, PARTS.indexOf(part), dmg);
    PARTS.forEach((p, k) => { this.hp[p] = hp[k]; });
    if (this.hp.head <= 0 || this.hp.thorax <= 0) this.dead = true;
  }
  applyWounds(part, w, rnd = Math.random) {
    if (w & 1 && rnd() < (this.bleedChance ?? 1)) this.addEffect('LightBleeding', part);
    if (w & 2 && rnd() < (this.bleedChance ?? 1)) this.addEffect('HeavyBleeding', part);
    if (w & 4 && rnd() < (this.fractureChance ?? 1)) this.fracture[part] = true;
  }
  addEffect(type, part) {
    if (this.effects.some(e => e.type === type && e.part === part)) return false;
    this.effects.push({ type, part, age: 0, tH: 0, tE: 0 }); this.syncBleed(); return true;
  }
  removeEffect(type, part = null) {
    const n = this.effects.length; this.effects = this.effects.filter(e => !(e.type === type && (part == null || e.part === part)));
    this.syncBleed(); return n - this.effects.length;
  }
  hasEffect(type, part = null) { return this.effects.some(e => e.type === type && (part == null || e.part === part)); }
  syncBleed() { const v = {}; for (const e of this.effects) { const k = BLEEDS.indexOf(e.type) + 1; if (k) v[e.part] = Math.max(v[e.part] || 0, k); } this.bleed = v; }
  // 坠落 (离线端 Health.Falling + FractureCausedByFalling：线性 K 1、B 0.38、阈值 0.2；x = 这条腿受到的伤害 / 腿上限，按字段推断)：两条腿各扣 dmg
  fall(dmg, rnd = Math.random) {
    if (this.dead || !(dmg > 0)) return 0;
    this.damage('lleg', dmg); this.damage('rleg', dmg);
    for (const p of ['lleg', 'rleg']) { const x = dmg / this.max[p]; if (x >= 0.2 && rnd() < Math.min(1, x + 0.38) * (this.fractureChance ?? 1)) this.fracture[p] = true; }
    this.pain = Math.min(1, this.pain + dmg / 60 * (this.painChance ?? 1));
    return dmg * 2;
  }
  // 全身伤害 (脱水 / 力竭)：每个部位扣 dmg × EnvironmentDamageMultiplier (按字段推断)
  envDamage(dmg) { for (const p of PARTS) this.damage(p, dmg * HEALTH.EnvironmentDamageMultiplier[p]); }
  destroyed(part) { return this.hp[part] <= 0; }
  // 疼痛来源：骨折、损毁的四肢 / 腹部 (离线端，持续)；中弹后的短暂疼痛 pain (本项目设定)。止痛药 (analgesia > 0) 压住
  painSources() {
    let n = this.pain > 0.05 ? 1 : 0;
    for (let i = 0; i < LIMBS.length; i++) {
      const p = LIMBS[i]; if (this.fracture[p] || this.hp[p] <= 0) n++;
    }
    return n;
  }
  inPain() { return this.painSources() > 0 && !(this.analgesia > 0); }
  lowHealth() { return this.total() < HEALTH.LowEdgeHealth.StartCommonHealth; }
  total() { let s = 0; for (const p of PARTS) s += this.hp[p]; return s; }
  totalMax() { let s = 0; for (const p of PARTS) s += this.max[p]; return s; }
  // 命中: 返回实际伤害
  hit(part, dmg, pen, armorCls = 0) {
    if (this.dead) return 0;
    if (armorCls > 0) { const k = pen / (armorCls * 10 + 1e-6); if (k < 1) dmg *= Math.max(0.15, k * k); else dmg *= 0.85; }
    dmg = Math.round(dmg);
    if (this.hp[part] <= 0) { // 已损毁部位: 伤害分摊到其它部位
      const alive = PARTS.filter(p => this.hp[p] > 0); const share = Math.round(dmg * (part === 'head' || part === 'thorax' ? 1 : 0.7) / Math.max(1, alive.length));
      for (const p of alive) this.hp[p] = Math.max(0, this.hp[p] - share);
    } else {
      this.hp[part] = Math.max(0, this.hp[part] - dmg);
      if (Math.random() < Math.min(0.9, dmg / 40) * (this.bleedChance ?? 1)) this.addEffect(dmg > 45 ? 'HeavyBleeding' : 'LightBleeding', part);
      if ((part === 'lleg' || part === 'rleg' || part === 'larm' || part === 'rarm') && this.hp[part] === 0 && Math.random() < 0.5 * (this.fractureChance ?? 1)) this.fracture[part] = true;
    }
    this.pain = Math.min(1, this.pain + dmg / 120 * (this.painChance ?? 1));   // 技能：活力 / 健康 / 抗压降低出血、骨折、疼痛概率
    if (this.hp.head <= 0 || this.hp.thorax <= 0) this.dead = true;
    return dmg;
  }
  // 每帧：出血按离线端每 HealthLoopTime 秒扣一跳 DamageHealth (缺水时改用 *Dehydrated)、每 EnergyLoopTime 秒扣能量 DamageEnergy，
  // 起效延迟 DefaultDelay 0.4 s；精英活力 EliteVitalityDuration 秒后自停。疼痛持续 TremorDelay 30 s 后手抖 (tremor)。
  // ctx: {dehydrated}；返回 {energy 本帧出血扣掉的能量}
  tick(dt, ctx = null, out = {}) {
    out.energy = 0;
    if (this.dead) return out;
    // removeEffect 换整张列表，addEffect 只在末尾追加。固定开头的表和长度，
    // 本帧的出血次序不变，没受伤的人机也不用每帧复制一张空表。
    const effects = this.effects, n = effects.length;
    for (let i = 0; i < n; i++) {
      const e = effects[i];
      const H = HEALTH[e.type]; if (!H) continue;
      e.age += dt; if (e.age < H.DefaultDelay) continue;
      if (this.eliteVitality && e.age >= H.EliteVitalityDuration) { this.removeEffect(e.type, e.part); continue; }
      const loop = ctx?.dehydrated ? H.HealthLoopTimeDehydrated : H.HealthLoopTime, dmg = (ctx?.dehydrated ? H.DamageHealthDehydrated : H.DamageHealth) * (this.bleedRate ?? 1);
      e.tH += dt; while (e.tH >= loop) { e.tH -= loop; this.damage(e.part, dmg); }
      e.tE += dt; while (e.tE >= H.EnergyLoopTime) { e.tE -= H.EnergyLoopTime; out.energy += H.DamageEnergy; }
      if (this.dead) return out;
    }
    this.pain = Math.max(0, this.pain - dt * 0.02); this.analgesia = Math.max(0, this.analgesia - dt);
    if (this.inPain()) { this.painT += dt; if (this.painT >= HEALTH.Pain.TremorDelay) { this.tremor = true; this.tremorT = HEALTH.Tremor.DefaultResidueTime; } }
    else { this.painT = 0; if (this.tremor && (this.tremorT -= dt) <= 0) this.tremor = false; }
    if (this.hp.head <= 0 || this.hp.thorax <= 0) this.dead = true;
    return out;
  }
  // 止血：level 1 只止轻出血，2 轻重都止；part 不给就全身
  stopBleed(level = 1, part = null) { let n = this.removeEffect('LightBleeding', part); if (level >= 2) n += this.removeEffect('HeavyBleeding', part); return n; }
  heal(part, amount) { const can = Math.max(0, this.max[part] - this.hp[part]); const h = Math.min(can, amount); this.hp[part] += h; return h; }
  // 选择要治疗的部位: 最低比例
  worstPart() { let b = null, bv = 2; for (const p of PARTS) { const v = this.hp[p] / this.max[p]; if (v < bv) { bv = v; b = p; } } return b; }
  // 原版 (AFactoryExplorer 0x663e4a4)：任一条腿 HP≤0 或骨折、且没有止痛药效 → 移动 ×0.64、不能冲刺
  legHurt() { return (this.hp.lleg <= 0 || this.hp.rleg <= 0 || !!this.fracture.lleg || !!this.fracture.rleg) && !(this.analgesia > 0); }
  mobility() { return this.legHurt() ? 0.64 : 1; }
}

// ---- 移动 / 体力 / 负重参数：PC 离线端 (EFT) 为准，见 PLAN.md「玩家移动 / 体力 / 负重、生命系统、药效照离线端」第一块 ----
// 数值取自离线端客户端自带的 TestGlobals.json config (tools/test_movement.mjs 逐项对照)；公式在加密的 IL2CPP 里拿不到,
// 标「按字段推断」的是按字段名 + 已知 EFT 行为定的。Lite (libUnreal.so, analysis/REPORT.md §6) 的值只在离线端没有对应字段时保留。
export const EFT = {
  WalkSpeed: 0.625,                 // config.WalkSpeed: 走路速度上限 (Speed 参数), 力量 0 级; 60 级 0.717 (0x192ccb0)
  WalkSpeedMax: 0.717,
  AimingSpeedMultiplier: 0.4,       // Stamina.AimingSpeedMultiplier: 开镜时速度档 ×0.4
  SprintSpeed: { x: 0.5, y: 1 },    // config.SprintSpeed: 冲刺参数上限 = 1 + 它 (力量 0 级 / 60 级, 0x192ccb0); 起点是 EFTHardSettings 的 0.5
  Stamina: {
    Capacity: 115, BaseRestorationRate: 4.5, RestorationMultiplierByPose: { x: 1.45, y: 1.25, z: 1 },   // 姿态 x 趴 / y 蹲 / z 站
    SprintDrainRate: 4, JumpConsumption: 14, SitToStandConsumption: 1, StandupConsumption: { x: 10, y: 20 }, ProneConsumption: 1,
    WalkConsumption: { x: 0.2, y: 0.5 }, CrouchConsumption: { x: 0.17, y: 0.7 },
    BaseOverweightLimits: { x: 26, y: 77 }, WalkOverweightLimits: { x: 45, y: 86 }, WalkSpeedOverweightLimits: { x: 35, y: 80 }, SprintOverweightLimits: { x: 26, y: 72 },
    SprintAccelerationLowerLimit: 0.8, SprintSpeedLowerLimit: 0.1,
    PoseLevelDecreaseSpeed: { x: 0.85, y: 0.6 }, PoseLevelIncreaseSpeed: { x: 0.65, y: 0.4 },
    FallDamageMultiplier: 3.9, SafeHeightOverweight: 1.75,
    HandsCapacity: 80, AimDrainRate: 1.1, AimConsumptionByPose: { x: 0.15, y: 0.75, z: 1 }, HandsRestoration: 2.1,
  },
  Inertia: (({ SpeedSmoothing, DiscreteDirectionTime, ...json }) => json)(INERTIA),   // inertia.js; 去掉的两项不在 config 里, 是类的构造默认值
  Falling: { SafeHeight: 3, DamagePerMeter: 9 },   // config.Health.Falling
  // 水分 → 消耗系数 (StaminaDrain)、能量 → 恢复系数 (StaminaRestoration)：0 → ZeroValue，0⁺ → LowerLeftPoint，平台 = 1，RightLimit → LowerRightPoint
  StaminaDrain: { LeftPlatoPoint: 0.9, LowerLeftPoint: 1.2, LowerRightPoint: 1.5, RightLimit: 1.5, RightPlatoPoint: 1, ZeroValue: 2 },
  StaminaRestoration: { LeftPlatoPoint: 0.1, LowerLeftPoint: 0.9, LowerRightPoint: 0.5, RightLimit: 1.5, RightPlatoPoint: 0.9, ZeroValue: 0.07 },
};
const lerp = (a, b, t) => a + (b - a) * t;
const lerpV = (v, t) => v.x + (v.y - v.x) * t;
export const invLerp = (v, w) => v.y > v.x ? Math.min(1, Math.max(0, (w - v.x) / (v.y - v.x))) : (w >= v.x ? 1 : 0);
// 离线端 PlayerAnimController 的 MOVE 混合树 (Speed × Level)，0° 一行：Speed 0 / 0.5 / 1 三档的速度 (根骨速度 ÷ m_Duration) 和周期 (片长 × m_Duration)；
// 8 个方向速度大小相同。tools/test_movement.mjs 里写了各片段的原始值。Lite RootMotion.bin = 这棵树在 Speed 0.625 / 开镜 ×0.4 处的值 (逐位一致)
export const MOVE_TREE = {
  stand: { v: [1.6 / 2, 2.50196, 3.36 / 0.8333333], T: [1.6 * 2, 1.6, 1.6 * 0.8333333] },
  crouch: { v: [0.46875, 1.6875 / 1.2195122, 2.50196 / 1.2195122], T: [3.7333335, 1.8666668 * 1.2195122, 1.6 * 1.2195122] },
};
// Sprint 树 SprintSpeed 0 / 1 / 2：sprint_slow_0 (5 m/s、1.2 s) ÷ m_Duration 1.25 / 1 / 0.909
export const SPRINT_TREE = { v: [5 / 1.25, 5, 5 / 0.90909087], T: [1.2 * 1.25, 1.2, 1.2 * 0.90909087] };
function row(r, s) { s = Math.min(1, Math.max(0, s)); const i = s < 0.5 ? 0 : 1, k = (s - 0.5 * i) / 0.5; return { v: lerp(r.v[i], r.v[i + 1], k), T: lerp(r.T[i], r.T[i + 1], k) }; }
// MOVE 树取值：speed = Speed 参数 0–1，level = 站姿 (0 蹲 1 站)
export function moveGait(speed, level = 1) { const s = row(MOVE_TREE.stand, speed), c = row(MOVE_TREE.crouch, speed); return { v: lerp(c.v, s.v, level), T: lerp(c.T, s.T, level) }; }
// 触屏的 amp 在混合树之后才缩速度。反查同速的玩家 MOVE 档，只给脚步和视觉用，不回写惯性。
function walkDial(v, level) {
  const a = MOVE_TREE.crouch.v, b = MOVE_TREE.stand.v, mid = lerp(a[1], b[1], level);
  if (v < mid) { const lo = lerp(a[0], b[0], level); return .5 * Math.max(0, (v - lo) / (mid - lo)); }
  return .5 + .5 * Math.min(1, (v - mid) / (lerp(a[2], b[2], level) - mid));
}
// 冲刺：p = SprintSpeed 参数 (0.5 起步、涨到 1；Strength 技能可超过 1，树到 2 为止)
export function sprintGait(p) { p = Math.min(2, Math.max(0, p)); const i = p < 1 ? 0 : 1, k = p - i; return { v: lerp(SPRINT_TREE.v[i], SPRINT_TREE.v[i + 1], k), T: lerp(SPRINT_TREE.T[i], SPRINT_TREE.T[i + 1], k) }; }
// 默认档 (Speed 0.625，开镜 ×0.4) 的四种步态，供 Bot / 藏身处等直接用
export const GAIT = {
  stand: moveGait(EFT.WalkSpeed, 1), crouch: moveGait(EFT.WalkSpeed, 0),
  standAim: moveGait(EFT.WalkSpeed * EFT.AimingSpeedMultiplier, 1), crouchAim: moveGait(EFT.WalkSpeed * EFT.AimingSpeedMultiplier, 0),
};
// 起跳竖直速度随水平速度变化 (Lite 0x670d750，分段三次 Hermite；离线端没有对应字段，保留)：原地 2.7 → 1.9 m/s 起 4.0 → 4 m/s 后降到 6 m/s 的 3.5
function hermite(p0, p1, m0, t) { const t2 = t * t, t3 = t2 * t; return (2 * t3 - 3 * t2 + 1) * p0 + (t3 - 2 * t2 + t) * m0 + (3 * t2 - 2 * t3) * p1; }
export function jumpSpeedFor(s) { return s <= 0 ? 2.7 : s < 1.9 ? hermite(2.7, 4.0, 1.36564, s / 1.9) : s < 4 ? 4.0 : s < 6 ? hermite(4.0, 3.5, -0.890637, (s - 4) / 2) : 3.5; }
const GRAVITY = 9.81;
// 体力：上限 / 恢复 / 冲刺 / 起跳 / 起立按离线端；恢复延迟 (冲刺 / 起跳后 0.8 s、起立后 0.5 s) 与力竭解除门槛 14 离线端没有字段，保留 Lite
const S = EFT.Stamina;
const STAM = { max: S.Capacity, sprint: S.SprintDrainRate, regen: S.BaseRestorationRate, sprintDelay: 0.8, recover: 14, jump: S.JumpConsumption, jumpDelay: 0.8, standUp: S.SitToStandConsumption, standUpDelay: 0.5 };
// 地面上的速度全部由 inertia.js 算 (离线端移动状态机)。空中：锁定起跳方向 (推前 → max(起跳速度×1.2, 2 m/s)、拉后 ×0.6、其它 ×0.9，速率 5/s)，
// 1.2 / 0.6 / 0.9 / 5 和起跳速度曲线在 EFTHardSettings +0x158…0x160 / 0x3b4 / 0x3a0 核对过，与 Lite 相同 (2 m/s 下限是 Lite 的)。speed = 地面总速度系数：1 = 离线端；嫌慢就调大，步频跟着变，起步 / 滑行的时间不变
const MOVE = { speed: 1, airRate: 5, airFwd: 1.2, airFwdMin: 2.0, airBack: 0.6, airIdle: 0.9 };
// 负重 (kg) → 各项超重比例 (按字段推断)。carry = 力量技能「负重能力」倍率，放大所有上限
export function loadState(kg = 0, carry = 1, strength = 0) {
  const L = v => ({ x: v.x * carry, y: v.y * carry });
  return {
    kg, inertia: inertiaOf(kg, strength),                  // 力量每级只加 0.025 千克，负重倍率不影响惯性 (0x1a5dd90)
    over: invLerp(L(S.BaseOverweightLimits), kg),          // ≥1 = 临界超重：不能冲刺
    walkOver: invLerp(L(S.WalkOverweightLimits), kg),      // >0：走动也耗体力
    speedLimit: 1 - invLerp(L(S.WalkSpeedOverweightLimits), kg),   // 速度档上限 (Speed 参数)
    sprintOver: invLerp(L(S.SprintOverweightLimits), kg),  // 冲刺速度 / 加速降低
  };
}
// StaminaDrain / StaminaRestoration 曲线 (x = 水分或能量 / 100)。Lite 的 waterK / energyK 与它逐点相同
export function factorCurve(c, x) {
  if (!(x > 0)) return c.ZeroValue;
  if (x < c.LeftPlatoPoint) return lerp(c.LowerLeftPoint, 1, x / c.LeftPlatoPoint);
  if (x <= c.RightPlatoPoint) return 1;
  return lerp(1, c.LowerRightPoint, Math.min(1, (x - c.RightPlatoPoint) / (c.RightLimit - c.RightPlatoPoint)));
}
const waterK = h => factorCurve(EFT.StaminaDrain, h / 100);          // 水分 ≥90 → 1，越渴消耗越大、恢复越慢 (0 → ×2)
const energyK = e => factorCurve(EFT.StaminaRestoration, e / 100);   // 能量 10–90 → 1，0 → ×0.07，满 100 → 0.917

// 同版本 Stamina / Health.Effects.ChronicStaminaFatigue。腿部耐力，不是手部体力或能量。
export const FATIGUE = Object.freeze({
  FatigueAmountToCreateEffect: 15, FatigueRestorationRate: .42,
  WorkingTime: 180, TicksEvery: 10, EnergyRate: .0001, EnergyRatePerStack: .0063,
});
function updateFatigue(p, dt) {
  if (!(dt > 0) || !Number.isFinite(dt) || !Number.isFinite(p.stamina)) return 0;
  const b = p.body, type = 'ChronicStaminaFatigue', part = 'thorax', c = FATIGUE;
  let e = b.effects.find(x => x.type === type && x.part === part), burn = 0;
  if (e) {
    // 仅累计同一个实际效果的存续时间，带入下一张图时由原有身体状态一起恢复。
    if (e.left > 0 && e.stacks > 0) {
      e.age += dt; e.left -= dt; e.tE += dt;
      if (e.tE > c.TicksEvery && e.left > 0) {
        e.tE = 0; burn = (c.EnergyRate + c.EnergyRatePerStack * e.stacks) * c.TicksEvery;
      }
    }
    if (!(e.left > 0 && e.stacks > 0)) { b.removeEffect(type, part); e = null; }
  }
  // 0x14848b0：严格低于 15 时增加，回到 15 以上只回落尚未转成效果的积累量。
  if (p.stamina < 15) {
    p.lowStaminaTime = (p.lowStaminaTime || 0) + dt;
    if (p.lowStaminaTime > c.FatigueAmountToCreateEffect) {
      p.lowStaminaTime = 0;
      if (e) { e.stacks++; e.left += c.WorkingTime; }
      else {
        b.addEffect(type, part);
        const active = b.effects.find(x => x.type === type && x.part === part);
        active.stacks = 1; active.left = c.WorkingTime;
      }
    }
  } else if (p.lowStaminaTime > 0) p.lowStaminaTime -= dt * c.FatigueRestorationRate;
  return burn;
}

export class Player {
  constructor(map) {
    this.map = map; this.x = 0; this.y = 0; this.z = 0; this.poly = -1; this.yaw = 0; this.pitch = 0; this.headYaw = this.headPitch = 0;   // head*: 自由查看 (freelook.js) 头比身体多转了多少
    this.crouch = false; this.sprint = false; this.stamina = STAM.max; this.maxStamina = STAM.max; this.body = new Body(); this.hydration = 100; this.energy = 100; this.vy = 0; this.moving = 0; this.aim = false; this.armor = null; this.helmet = null;
    // 世界水平速度、步态相位 (每单位两步)、跳跃离地高度、落地下沉 (相位 landK、幅度 landA)、力竭
    this.vx = 0; this.vz = 0; this.speedNow = 0; this.gait = 0; this.jumpY = 0; this.landK = 0; this.landA = 0; this.exhausted = false;
    // 平滑后的本地输入 (x 右、z 前) 与 SmoothDamp 速度、上次输入 (判反向)、反向停顿；站姿混合 (1 站 0 蹲)；冲刺计时；体力恢复延迟；原地起跳预备
    this.inp = { x: 0, z: 0, vx: 0, vz: 0, lx: 0, lz: 0, pause: 0 }; this.stance = 1; this.sprintP = 0.5; this.wantSprint = false; this.airFrom = null; this.regenDelay = 0; this.jumpT = -1; this.jumpFrom = 0; this.air = null;
    this.walkSpeed = GAIT.stand.v; this.target = GAIT.stand;
    // 负重 (kg，由 raid 用 weight.js 算好填进来)、力量技能负重倍率、各项超重比例；手臂体力；落地后的限速 {k 倍率, t 剩余秒}
    this.kg = 0; this.carry = 1; this.load = loadState(0); this.handStamina = this.maxHandStamina = S.HandsCapacity; this.jumped = false;
    this.eyeK=1;this.prone=false;this.proneK=0;this.poseTransition=null;this.leanState=new PlayerLean();this.lean=0;this.leanRoll=0;this.leanOffset={x:0,y:0,z:0};
    this.move = { ...MOVE };   // 运行时可调: sdc.raid.player.move
    // 翻越 (vault.js): vault = 正在播的一次翻越, free = 站在导航主块以外的台面上 (按碰撞走), vaultClips = assets/fpanim/vault.json (raid 填)
    this.vault = null; this.free = false; this.floorY = 0; this.vaultClips = null; this.bumpT = 0; this.vaults = 0;
    this.seam = this.lastNav = this.noLedge = this.stood = null; this.settle = false; this.stuckT = this.rescues = 0;
    this.safe = this.pen = this.stray = null;   // 困住的保险 (vault.watch): 上一次站在主块上的位置、这一小块里推了多久
  }
  // 惯性状态 (inertia.js)。vault.js 的试走副本是 Object.assign 出来的, 各用各的
  get glide() { if (this._glide?.owner !== this) { const N = this._glide = new Inertia({ moveV: (s, l) => moveGait(s, l).v, sprintV: p => sprintGait(p).v, sprintT: p => sprintGait(p).T }); N.owner = this; N.clear(this.yaw); N.setLoad(this.load.inertia); } return this._glide; }
  spawnAt(x, y, z, yaw) {
    this.ccX = NaN;
    this._glide = this.seam = this.safe = this.pen = this.stray = this.lastNav = null;
    this.stuckT = this.rescues = this.freed = this.bumpT = this.jumpY = this.vx = this.vy = this.vz = 0;
    this.gap = this.blockedGap = this.vault = this.slideFrom = this.noLedge = this.air = this.stood = null;
    this.jumpT = -1; this.free = this.settle = false;
    const l = this.map.nearestNav(x, y, z, 10);
    this.x = l?.x ?? x; this.y = this.floorY = l?.y ?? y; this.z = l?.z ?? z;
    this.poly = l?.poly ?? -1; this.yaw = yaw ?? 0;
  }
  // poseEye = 趴着 / 起卧时身体动作带着的眼睛, k = 用它的份量 (raid.updateBodyView 里 0.25 秒进出; 原来一帧换过去, 镜头跳 14–17 厘米)
  eyeHeight() { const h=(1.05 + .57*this.eyeK)*(1-this.proneK)+.45*this.proneK,e=this.poseEye;return e?h+(e.y-h)*(e.k??1):h; }
  get grounded() { return this.jumpY <= 0 && this.vy <= 0; }
  // 力量等级 (离线端按 等级 / 60 插值走路上限和冲刺加成)，由「移动及冲刺速度」每级 0.4% 反推
  get strengthK() { return Math.min(1, Math.max(0, ((this.skills?.speed ?? 1) - 1) / .004 / 60)); }
  // 速度上限 (Speed 参数)：走路上限、负重上限 (上限 × 1 − 超重，0x22aa4a0)、开镜 ×0.4，各项取最低 (0x3e25c70)；落地限速在 inertia.js 里取
  speedParam() { const max = lerp(EFT.WalkSpeed, EFT.WalkSpeedMax, this.strengthK); return Math.min(max * this.load.speedLimit, this.aim ? max * EFT.AimingSpeedMultiplier : max, this.barbedSpeedLimit ?? Infinity, this.obstacleSpeedLimit ?? Infinity); }
  // 当前步态 {v 表速度, T 周期}：冲刺查 Sprint 树；否则查 MOVE 树 (Speed 参数 × 站姿)。腿伤倍率另乘
  gaitTarget() { const g = this.gaitBase(), k = this.move?.speed ?? 1; return k === 1 ? g : { v: g.v * k, T: g.T / k }; }
  gaitBase() {
    if(this.prone||this.poseTransition)return proneGait(this.inp.x,this.inp.z);
    if (this.sprint) return sprintGait(this.sprintP);
    return moveGait(this.glide.S, this.stance);
  }
  speed() { return this.gaitTarget().v * (this.sprint ? 1 : this.body.mobility()); }
  // 负重变化 (raid 每 0.5 s 重算)：kg = 身上全部物品重量，carry = 力量技能负重倍率
  setLoad(kg, carry = this.carry) { this.kg = kg; this.carry = carry; this.load = loadState(kg, carry * (1 + (this.buffFx?.WeightLimit || 0)), this.strengthK * 60); this.glide.setLoad(this.load.inertia); this.leanState.setLoad(this.load.inertia); }   // 兴奋剂 WeightLimit 放大负重上限
  // 药品 / 饮食的增益表 (离线端 Health.Effects.Stimulator.Buffs 的一张表)：每条按 Chance 掷一次，Delay 秒后生效、持续 Duration 秒
  addBuffs(list, rnd = Math.random) {
    for (const b of list || []) if (rnd() < (b.Chance ?? 1)) (this.buffs ??= []).push({ type: b.BuffType, value: b.Value, abs: b.AbsoluteValue, skill: b.SkillName, delay: b.Delay || 0, left: b.Duration || 0 });
  }
  // 每帧：HealthRate (每个未损毁部位每秒 ±Value，按字段推断) / EnergyRate / HydrationRate (每秒) / StaminaRate (每秒加体力) / MaxStamina / WeightLimit / HandsTremor / RemoveAllBloodLosses；
  // SkillRate 等本项目没有对应系统的类型只计时不生效
  tickBuffs(dt) {
    const fx = { HealthRate: 0, EnergyRate: 0, HydrationRate: 0, StaminaRate: 0, MaxStamina: 0, WeightLimit: 0, HandsTremor: false, RemoveAllBloodLosses: false };
    const b = this.body;
    if (this.buffs?.length) {
      for (const x of this.buffs) {
        if (x.delay > 0) { x.delay -= dt; continue; }
        x.left -= dt; if (x.left < 0) continue;
        if (typeof fx[x.type] === 'number') fx[x.type] += x.value; else if (x.type in fx) fx[x.type] = true;
      }
      this.buffs = this.buffs.filter(x => x.left >= 0 || x.delay > 0);
    }
    this.buffFx = fx;
    if (fx.HealthRate > 0) for (const p of PARTS) { if (b.hp[p] > 0) b.heal(p, fx.HealthRate * dt); }
    else if (fx.HealthRate < 0) for (const p of PARTS) { if (b.hp[p] > 0) b.damage(p, -fx.HealthRate * dt); }
    const eat = v => this.noHunger ? Math.max(0, v) : v;   // 游戏设置「不再消耗水分与能量」: 只涨不掉
    this.energy = Math.max(0, Math.min(this.maxEnergy ?? 100, this.energy + eat(fx.EnergyRate) * dt)); this.hydration = Math.max(0, Math.min(100, this.hydration + eat(fx.HydrationRate) * dt));
    this.maxStamina = Math.max(1, (this.baseMaxStamina ?? STAM.max) + fx.MaxStamina);
    this.stamina = Math.max(0, Math.min(this.maxStamina, this.stamina + fx.StaminaRate * dt));
    b.tremorBuff = fx.HandsTremor;
    if (fx.RemoveAllBloodLosses) b.stopBleed(2);
  }
  applySkills(effects) {
    this.skills=effects;
    this.maxStamina=this.stamina=this.baseMaxStamina=STAM.max*effects.endurance;
    this.body.bleedRate=effects.vitality;
    this.body.bleedChance=effects.bleedChance??1; this.body.fractureChance=effects.fractureChance??1; this.body.painChance=effects.painChance??1;
  }
  jumpCost() { return STAM.jump * waterK(this.hydration)*(this.skills?.strength??1); }
  canJump() { return !this.body.dead && this.stamina >= this.jumpCost(); }
  // 姿势要多矮: 0 站 / 1 蹲 / 2 趴。导航面的 low (map.loadNav) 高过它就进不去; 在矮空间里也不许换成更高的姿势
  get level() { return this.prone||this.poseTransition?2:this.crouch?1:0; }
  tooLow(level) { return !this.free && this.poly>=0 && this.map.nav?.low?.[this.poly]>level; }
  // 蹲下 / 站起：站起耗 1 点体力 (不够就不扣)，恢复延迟设为 0.5 s (原版 OnEndCrouch)
  setCrouch(v) {
    if(this.poseTransition)return false;
    if(this.prone)return this.setProne(false,!!v);
    if(v===this.crouch)return true;
    if(!v&&(this.tooLow(0)||!this.postureClear(false,false)))return false;
    this.crouch = v;
    if (!v) { if (this.stamina >= STAM.standUp) this.stamina -= STAM.standUp; this.regenDelay = STAM.standUpDelay; }
  }
  // 高度照离线端胶囊: 站 1.70 / 蹲 1.30 (analysis/air_walls/low/CAPSULE.md); 半宽 0.2 (对角 0.28 < 导航收缩的 0.3), 站在导航面上换姿势不会因为朝向不同被卡。
  // 趴着: 离线端只有一个半径 0.366 的球, 长身体是本作加的 (镜头和枪不伸进墙里、腿不扫过墙); 0.3 m 以下的铁轨、碎石爬得过去, 不算挡。
  // legs = false: 爬的时候不查腿 (钻车底时腿蹭到轮子不该卡住), 趴下和转身才查
  postureClear(prone,crouch,x=this.x,z=this.z,yaw=this.yaw,legs=true){
    if((this.map.moveCover??this.map.cover)?.overlapsBody?.(x,this.y+(prone?.23:0),z,yaw,prone?{back:legs?1.05:.3,front:.72,width:.25,height:.29}:{back:.2,front:.2,width:.2,height:crouch?1.3:1.7}))return false;
    if(prone&&this.map.doors){const sy=Math.sin(yaw),cy=Math.cos(yaw);if(this.map.doors.blocks?.(x+sy,z+cy,x-sy*.72,z-cy*.72,this.y))return false;}
    return true;
  }
  turn(delta){
    // Sample the swept body: checking only the endpoint lets the feet rotate through walls.
    if(!(this.prone||this.poseTransition)){this.yaw+=delta;return;}
    const steps=Math.max(1,Math.ceil(Math.abs(delta)/.035)),d=delta/steps;
    // 腿已经蹭着东西 (爬进来的): 只要头和身体转得过去就让转, 不然会在车底下动不了
    const free=this.postureClear(true,false);
    for(let i=0;i<steps;i++){if(!this.postureClear(true,false,this.x,this.z,this.yaw+d,free))break;this.yaw+=d;}
  }
  setProne(want,crouch=false){
    if(!this.grounded||this.jumpT>=0||this.body.dead||this.poseTransition||want===this.prone)return false;
    // 从趴着起身: 头顶站不起来就改成蹲着; 蹲也蹲不下就继续趴着
    if(!want&&!crouch&&(this.tooLow(0)||!this.postureClear(false,false)))crouch=true;
    if(!want&&this.tooLow(crouch?1:0)||!this.postureClear(want,crouch))return false;
    const sprintOver=want&&this.sprint?this.load.sprintOver:0;
    const wasCrouch=this.crouch;this.prone=want;this.crouch=want?false:crouch;this.sprint=false;
    // 超重时从趴姿起身耗体力 lerp(StandupConsumption 10, 20, 超重) (按字段推断；不超重不耗)
    if(!want&&this.load.over>0){this.stamina=Math.max(0,this.stamina-lerpV(S.StandupConsumption,this.load.over));this.regenDelay=STAM.standUpDelay;}
    const clip=(want?'prone_enter':'prone_exit')+((want?wasCrouch:crouch)?'_crouch':'');
    const duration=this.proneClips?.[clip]?.duration??(clip.endsWith('crouch')?2/3:1);
    this.poseTransition={clip,phase:0,duration,from:this.proneK,to:Number(want)};
    // Keep only the visible remainder while the authored prone eye fades in.
    // A held key must not drive the tilt controller during the transition.
    if(want&&(this.lean||this.leanRoll||this.leanState.handsRoll)){
      this.poseTransition.leanExit={...this.leanOffset,yaw:this.yaw,cam:this.viewLeanRoll,
        hand:this.viewHandsRoll,k:1,limit:1};
    }
    if(sprintOver>0)this.poseTransition.sprintOver=sprintOver; // 只给走冲重叠时收腿，不延长操作锁定
    this.resetLean();this.inp.x=this.inp.z=0;this.vx=this.vz=0;this.glide.clear(this.yaw);
    return true;
  }
  get viewLeanRoll() {
    const e=this.poseTransition?.leanExit;
    // 镜头和枪一同随受碰撞约束的身体侧倾（满幅 6°），保留各自的弹簧尾动。
    return e?e.cam*e.k:this.leanRoll+this.lean*1.2;
  }
  get viewHandsRoll() {
    const e=this.poseTransition?.leanExit;
    return e?e.hand*e.k:this.leanState.handsRoll+this.lean*1.2;
  }
  resetLean() {
    this.leanState.reset();
    this.lean = this.leanRoll = 0;
    this.leanOffset.x = this.leanOffset.y = this.leanOffset.z = 0;
  }
  updatePosture(dt,input,audio){
    const transition=this.poseTransition;
    if(transition){
      const before=transition.phase, next=before+dt/transition.duration;
      // 起卧片段的 20/30 秒存成 float32 可多出 0.08 微秒。到达末帧即解锁，避免多等一整帧。
      transition.phase=next>=1-1e-6?1:next;
      if(transition.leanExit){
        const t=Math.min(1,transition.phase*transition.duration/POSE_EYE_BLEND_SECONDS);
        if(t===1)transition.leanExit=null;
        else transition.leanExit.k=1-t*t*(3-2*t);
      }
      for(const e of motionEvents(this.proneClips?.[transition.clip],before,transition.phase,false))if(e.function==='PlaySoundBank')audio?.step(false,this,e.data.toLowerCase());
      const k=transition.phase*transition.phase*(3-2*transition.phase);
      this.proneK=transition.from+(transition.to-transition.from)*k;
      if(transition.phase===1)this.poseTransition=null;
    }
    const active = this.grounded && !this.sprint && !this.prone && !this.body.dead && !this.poseTransition && !this.vault;
    // Touch dragging and key steps select a continuous target. Both use
    // the same load-dependent local-player integration as full lean.
    this.leanState.tick(this, active ? input.lean || 0 : 0, dt);
    this.height=this.eyeHeight()+.13;
  }
  // 起跳 (原版 Jump 0x670d118)：蹲着先站起；体力不到 14×水分系数跳不动；原地 (<0.3 m/s) 有 0.3 s 预备，移动中立即起跳
  jump(audio, noVault = false) {   // noVault: 用药时不能翻 (离线端 0x387bbd0)
    if (!this.grounded || this.body.dead || this.jumpT >= 0) return false;
    if(this.poseTransition||this.vault)return false;
    if(this.prone){this.setProne(false,true);return false;}
    if (!noVault && this.tryVault(audio)) return true;   // 面前有能翻的: 跳跃键 = 翻越 / 攀爬 (离线端)
    if (this.crouch) { this.setCrouch(false); return false; }
    if (!this.canJump()) return false;
    this.jumpFrom = this.speedNow;
    // 持续向前抵着矮障碍时，实际位移为零，但仍是向前起跳而非原地跳。
    const edge=this.blockedGap;
    if(edge && Math.hypot(edge.x-this.x,edge.z-this.z)<.07){
      this.jumpFrom=Math.max(this.jumpFrom,Math.min(GAIT.stand.v,this.vx*edge.ux+this.vz*edge.uz));
    }
    if (this.jumpFrom < 0.3) { this.jumpT = 0.3; return true; }
    this.launch(audio); return true;
  }
  // 起跳速度按按下时的水平速度查曲线；扣体力 14×水分系数，恢复延迟 0.8 s (原版 OnJumped)
  launch(audio) {
    // 离线端 0x3aaa570 / 0xa468e0: 曲线(水平速度) × (腿伤没吃止痛 0.66，否则 1 − 0.34 × 超重) × (1 + 力量加成)，直接乘在速度上
    this.vy = jumpSpeedFor(this.jumpFrom) * (this.skills?.jump ?? 1) * (this.body.legHurt() ? .66 : 1 - .34 * Math.min(1, this.load.over)); this.jumpY = 1e-4; this.jumpT = -1;
    this.airFrom = this.sprint ? 'sprint' : this.jumpFrom < 0.3 ? 'idle' : 'run';
    this.stamina = Math.max(0, this.stamina - this.jumpCost()); this.regenDelay = STAM.jumpDelay; this.jumped = true;
    this.jumps=(this.jumps||0)+1;audio?.step(true, this, 'jump');
  }
  // ---- 翻越 / 攀爬 (vault.js) ----
  vaultTarget(auto = false) { return this.vault || this.jumpT >= 0 ? null : detect(this.map, this, auto); }
  canVault(v) { const c = cost(v, this.load.over), k = waterK(this.hydration) * (this.skills?.strength ?? 1); return this.stamina >= c.legs * k && this.handStamina >= c.hands * k; }
  tryVault(audio, auto = false) {
    const v = this.vaultTarget(auto); if (!v || !this.canVault(v)) return false;
    const c = cost(v, this.load.over), k = waterK(this.hydration) * (this.skills?.strength ?? 1);
    this.stamina = Math.max(0, this.stamina - c.legs * k); this.handStamina = Math.max(0, this.handStamina - c.hands * k); this.regenDelay = STAM.jumpDelay;
    if (!this.free) this.lastNav = { x: this.x, y: this.y, z: this.z, poly: this.poly, climb: v.kind === 'climb' };
    this.vault = new Traversal(this, v, this.vaultClips); this.vaults++; this.blockedGap = this.slideFrom = null; this.resetLean(); this.bumpT = 0; return true;
  }
  updateVault(dt, audio) {
    const T = this.vault, v = T.v; this.ccX = NaN;   // 贴地高度从落点重新算; 原来还记着翻之前的高度, 爬上去以后镜头掉回去再慢慢升 (最多 1 米)
    this.updateVitals(dt); this.sprint = false; this.moving = 0; if (v.crouch) this.crouch = true;
    const done = T.step(this, dt, audio); this.updatePosture(dt, {}, audio);
    this.stance += ((this.crouch ? 0 : 1) - this.stance) * -Math.expm1(-dt * 3); this.eyeK = Math.min(1, Math.max(0, this.eyeK + dt * (this.crouch ? -5 : 4.5)));
    this.handStamina = Math.max(0, Math.min(this.maxHandStamina, this.handStamina));
    if (!done && !this.body.dead) return;
    // 交还控制: 先算在台面上 (按碰撞走), 踩着主块就回到导航; 翻过去后面更低的按下落接着算 (落差伤害见 land)
    this.vault = null; this.free = true; this.walked = false; this.poly = -1; const drop = Math.max(0, this.y - v.y); this.y = this.floorY = v.y; this.settle = true; this.stood = { x: this.x, z: this.z };
    const w = Math.max(.6, T.sprint ? T.speed0 : Math.min(T.speed0, GAIT.stand.v)); this.vx = v.ux * w; this.vz = v.uz * w; if (this.pushing) this.glide.resume(this.vx, this.vz, this.yaw); else this.glide.clear(this.yaw);   // 没推摇杆就停在落点, 不滑下窄台
    if (v.kind === 'vault' && drop > .02) { this.jumpY = drop; this.vy = 0; this.air = { dx: v.ux, dz: v.uz, v0: w, v: w }; }
    toNav(this.map, this);
  }
  // 分小步检查落脚点。沿实际边界切向滑动，避免斜着走时整步退回或穿过窄缝。
  tryMove(dx, dz) {
    if(this.poseTransition)return false;
    const steps=Math.max(1,Math.ceil(Math.hypot(dx,dz)/.12));
    let moved=false;
    for (let i=0;i<steps;i++) {
      if(this.prone&&!this.postureClear(true,false,this.x+dx/steps,this.z+dz/steps,this.yaw,false)&&this.postureClear(true,false,this.x,this.z,this.yaw,false))break;   // 头已经顶着东西 (在里面转过身): 身体还按导航走, 不锁死
      if (this.air?.plumb || !this.moveStep(dx/steps,dz/steps)) break;
      moved=true;
    }
    return moved;
  }
  // 缺口内仍然按实际步长运动；停止、掉头、重新瞄准另一可达落脚点都不跳位置。
  moveGap(dx,dz) {
    let g=this.gap;
    const {map,x,y,z}=this, len=Math.hypot(dx,dz);
    if (len<1e-8) return false;
    let along=g.ux*dx+g.uz*dz;
    if (Math.abs(along)<len*.985 && !g.free && !(g.drop && g.at>g.fallAt)) {
      const turn=walkGap(map,g.poly,x,y,z,dx/len,dz/len,this.level);
      if (turn) {
        // 新通道的起点在缺口中，保留回退路线。
        turn.back=g;
        g=turn; along=len;
      }
    }
    const at=Math.max(0,Math.min(g.length,g.at+along));
    if (Math.abs(at-g.at)<1e-8) return false;
    const px=g.x+at*g.ux,pz=g.z+at*g.uz;
    if (map.doors?.blocks(x,z,px,pz,y+this.jumpY)) return false;
    // 台沿到下层之间没有斜坡。用通过净空检查的落点作高度基准，
    // 世界脚高仍连续；松手、斜走也沿已扫过的方向和速度飞完这一段。
    const over = g.drop && (at>g.fallAt || at===g.length);
    const floor=g.drop ? (over ? g.end.y : g.y) : g.y+(g.end.y-g.y)*at/g.length;
    if(over && this.grounded && g.at<=g.fallAt){
      const v=g.speed ?? Math.max(.6,Math.hypot(this.vx,this.vz));
      this.air={dx:g.ux,dz:g.uz,v0:v,v};
      this.vy=0;
    }
    // 路面升降不应重复加到起跳抛物线上。落地时再转回行走高度。
    if(this.air || !this.grounded)this.jumpY+=this.y-floor;
    // 从箱顶 / 台沿走进缺口: 脚底半球还挂在边上, 比中心点的地面高 10–40 厘米, 和平时一样按坡度限速下去, 不一帧掉下去
    const slow=Math.max(.025,1.6*Math.abs(at-g.at));
    this.x=px; this.z=pz; this.y=this.air||!this.grounded?floor:Math.max(this.y-slow,Math.min(this.y+slow,floor));
    const unused=Math.abs(along)-Math.abs(at-g.at);
    g.at=at;
    // 后面没有验证过的落点：包括本帧剩下的小步在内，先在这一列落稳。
    if(at>=g.length && over && this.jumpY>0 && this.air)this.air.plumb=true;
    if (at>=g.length) { this.poly=g.end.poly; this.gap=null; if(g.free){this.floorY=g.end.y;this.settle=true;toNav(map,this);} }
    else if (at===0) { this.poly=g.poly; this.gap=g.back??null; }
    else this.gap=g;
    // 落网后继续用完这一帧的剩余位移，防止过缝速度随帧率变化。
    // 贴边直落时，落点已检查过净空，不能在锁住水平速度前又偏出落点半步。
    if (!this.gap && !this.air?.plumb && unused>1e-7) this.moveStep(dx*unused/len,dz*unused/len);
    return true;
  }
  moveStep(dx,dz) {
    if (this.gap) return this.moveGap(dx,dz);
    if (this.free && this.poly >= 0) this.free = false;   // 外面直接把人放到了导航面上 (传送、测试工具)
    if (this.free && !toNav(this.map,this)) {
      if (!this.sliding) return freeStep(this.map,this,dx,dz);
      // 松手后的滑行: 走到边上要往下跳 (vault.ledge 生成缺口) 就退回来, 停在边上
      const o=[this.x,this.y,this.z,this.poly,this.floorY,this.free,this.settle],moved=freeStep(this.map,this,dx,dz);
      if(!this.gap&&!tooSteep(this,this.x,this.floorY,this.z))return moved;
      this.gap=null;[this.x,this.y,this.z,this.poly,this.floorY,this.free,this.settle]=o;return false;
    }
    const {map,y}=this;
    let {x,z}=this;
    // 有些调试场景只有 locate，没有多边形连接信息。
    const hasMesh=!!map.nav?.lStart, level=this.level;
    let poly=this.poly;
    if (hasMesh && (poly<0 || !map.pointInPoly(poly,x,z))) {
      poly=map.locate(x,z,y,.5,level)?.poly??-1;
      if (poly<0) {
        const foot=restoreNavEdge(map,this.poly,x,y,z,level);
        if(!foot)return false;
        poly=this.poly;
        this.x=x=foot.x; this.z=z=foot.z;
      }
    }
    // 用完整线段找墙。门单独做碰撞，关门时能沿门板移动，也能从门边退出来。
    const trace=(p,ox,oz,u,v)=>{
      const panel=map.doors?.blockingLeaf?.(ox,oz,ox+u,oz+v,y);
      if (panel) return {poly:p,hi:0,tx:panel.dx,tz:panel.dz,door:true};
      if (hasMesh) return walkSegment(map,p,ox,oz,u,v,level);
      const l=map.locate(ox+u,oz+v,y,1.6);
      if (l) return {poly:l.poly,hi:1,y:l.y};
      const edge=map.contactEdge?.(p,ox,oz,u,v);
      return edge && {poly:p,hi:0,tx:edge.dx,tz:edge.dz};
    };
    const first=trace(poly,x,z,dx,dz);
    if (!first) return false;
    let hit=first, px=x+dx*hit.hi, pz=z+dz*hit.hi;
    if (first.hi<1) {
      // 走到接触点，只投影剩余的距离。接缝和墙角可能同时命中两条边，
      // 选仍在可行走面上、且最接近摇杆方向的那一条，禁止侧向传送。
      const rx=dx*(1-first.hi), rz=dz*(1-first.hi);
      const budget=rx*rx+rz*rz;
      if (hasMesh && !first.door && (map.moveCover??map.cover)?.clearWalk && budget>1e-10) {
        const len=Math.sqrt(budget),ux=rx/len,uz=rz/len,miss=this.blockedGap;
        // 步行的失败缓存不能挡住后续起跳。空中净空随高度变化，需要重验。
        const airborne=!this.grounded && this.air;
        const retry=!miss || miss.moves!==map.moveCover?.moves || miss.level!==level || miss.poly!==first.poly || Math.hypot(miss.x-px,miss.z-pz)>.06 || ux*miss.ux+uz*miss.uz<.999;
        if(retry || airborne){
          const floor=walkHeight(map,first.poly,px,pz);
          let gap=retry ? walkGap(map,first.poly,px,floor,pz,ux,uz,level) : null;
          if(!gap && airborne){
            gap=jumpGap(map,first.poly,px,floor,pz,ux,uz,{
              lift:this.y+this.jumpY-floor,vy:this.vy,speed:this.air.v,gravity:GRAVITY
            });
          }
          // 站在地上走到落差边: 原版直接走下去 (navwalk.dropGap), 这里转成从边沿开始的下落
          if(!gap && retry && this.grounded && !this.prone && !this.sliding){   // 松手后的滑行不把人带下高处
            gap=dropGap(map,first.poly,px,floor,pz,ux,uz,Math.hypot(this.vx,this.vz),GRAVITY,level);
          }
          if(gap){
            this.blockedGap=null;
            this.x=px;this.z=pz;this.poly=first.poly;this.gap=gap;
            if(this.moveGap(rx,rz))return true;
            this.gap=null;
            return first.hi>0;
          }
          // 前面按离线端的胶囊放得下: 离开导航按碰撞走 (vault.leaveNav)
          if((retry || airborne) && !this.sliding && leaveNav(map,this,px,pz,floor,ux,uz)){
            this.lastNav={x:px,y:floor,z:pz,poly:first.poly};
            this.x=px;this.z=pz;if(this.grounded)this.y=floor;this.free=true;this.walked=this.grounded;this.poly=-1;this.blockedGap=null;this.stood={x:px,z:pz};
            // Include the nav approach in the same step budget as the collision floor.
            return freeStep(map,this,rx,rz,y) || first.hi>0;
          }
          this.blockedGap={poly:first.poly,x:px,z:pz,ux,uz,level,moves:map.moveCover?.moves};   // level: 站着过不去的, 蹲下 / 趴下要重新试 (迷宫三号区的墙洞只能趴着钻)
        }
      }
      let best=0, sx=0, sz=0;
      // viaX/viaZ 是到当前凸面顶点的第一段位移（通常是 0）。
      const slide=(u,v,viaX=0,viaZ=0)=>{
        const bias=rx*viaX+rz*viaZ, score=rx*u+rz*v;
        if (score+bias<=best+1e-12) return;
        const test=trace(first.poly,px+viaX,pz+viaZ,u,v);
        if (!test) return;
        const gain=bias+score*test.hi;
        if (gain<=best+1e-12 || (bias!==0 && gain<budget*.12)) return;
        best=gain; sx=viaX+u*test.hi; sz=viaZ+v*test.hi; hit=test;
      };
      const fan=(scale,viaX,viaZ)=>{
        for (const [c,s] of CORNER_DIRECTIONS) {
          if (best>=budget*c*c) break;
          slide(scale*c*(rx*c-rz*s),scale*c*(rz*c+rx*s),viaX,viaZ);
          slide(scale*c*(rx*c+rz*s),scale*c*(rz*c-rx*s),viaX,viaZ);
        }
      };
      const k=(first.tx*rx+first.tz*rz)/(first.tx**2+first.tz**2||1);
      slide(k*first.tx,k*first.tz);
      if (hasMesh && !first.door && best<budget*.3) fan(1,0,0);
      // 与凸角仅差几毫米时，先走到共顶点，扣掉这段路程再向前试探。
      if (hasMesh && !first.door && best<budget*.05 && budget>1e-8) {
        const {verts:v,vStart}=map.nav, len=Math.sqrt(budget);
        for (let i=vStart[first.poly];i<vStart[first.poly+1];i++) {
          const u=v[3*i]-px, w=v[3*i+2]-pz, dist=Math.hypot(u,w);
          if (dist<1e-7 || dist>Math.min(.035,len*.48)) continue;
          if (map.doors?.blocks(px,pz,px+u,pz+w,y)) continue;
          const scale=1-dist/len;
          slide(rx*scale,rz*scale,u,w);
          fan(scale,u,w);
        }
      }
      px+=sx; pz+=sz;
    }
    if (Math.hypot(px-x,pz-z)<1e-7) return false;
    let floor=hasMesh?walkHeight(map,hit.poly,px,pz):hit.y;
    const prev = this.seam; this.seam = null;
    if (hasMesh && this.grounded && !this.air && !level && Math.abs(floor-y)>.32) {
      const tail = prev && prev.poly===poly && prev.x===x && prev.z===z && prev.left>0;
      const support = terrainSeam(map,tail,hit.poly,x,y,z,px,pz,floor);
      if (support!==floor && Number.isFinite(support)) {
        // 仅同一路径连续几步可沿用，最远 2m。中途传送、离地、遇台阶立即失效。
        this.seam = { poly:hit.poly, x:px, z:pz, y:support, left:(tail?prev.left:2)-Math.hypot(px-x,pz-z) };
        floor = support;
      }
    }
    if (!Number.isFinite(floor) || Math.abs(floor-y)>1.6) return false;
    this.x=px; this.z=pz; this.poly=hit.poly;
    // 空中: 脚的世界高度只归抛物线管 (离线端 0xa468e0 是世界坐标的速度), 脚下的地面升降只改「离地多高」。原来直接把坡高加在抛物线上, 冲着 30° 坡跳能到 2–3 m
    if(this.air){const feet=this.y+this.jumpY,g=Math.min((this.ccGround!==false&&hasMesh?ccGround(map,px,pz,floor,feet):null)??floor,feet+Math.max(.025,1.6*Math.hypot(px-x,pz-z)));this.jumpY=feet-g;this.y=g;}   // 台沿比脚高: 和地面上一样分几帧抬上去
    else this.y+=(floor-y)*.5;
    return true;
  }
  update(dt, input, audio) {
    this.pushing = Math.hypot(input.mx || 0, input.mz || 0) > .03;
    if (this.vault) { this.walkClock = null; return this.updateVault(dt, audio); }
    const frameY = this.y;
    if (this.free) { toNav(this.map, this); if (this.free && !this.gap && this.grounded) { settle(this.map, this, dt); this.y += (this.floorY - this.y) * -Math.expm1(-dt * 14); } }
    // 站着落进了只能蹲的地方 (从高处下来、姿势被别处改掉): 自动蹲下
    if (!this.prone && !this.crouch && !this.poseTransition && this.tooLow(0) && this.grounded) this.crouch = true;
    const b = this.body; this.updateVitals(dt);
    let mx = input.mx || 0, mz = input.mz || 0; const len = Math.hypot(mx, mz); if (len > 1) { mx /= len; mz /= len; }
    this.moving = Math.min(1,len);
    const M = this.move, I = this.inp, N = this.glide; this.sliding = !(len > .03);
    if (!this.sliding || !this.grounded) this.slideFrom = null; else this.slideFrom ??= { x: this.x, z: this.z, y: this.free ? this.floorY : this.y };
    // 原地起跳的 0.3 s 预备到点才离地 (用按下时记下的速度)
    if (this.jumpT >= 0) { this.jumpT -= dt; if (this.jumpT < 0) { if (this.grounded && !b.dead) this.launch(audio); else this.jumpT = -1; } }
    const g0 = this.grounded;
    // 冲刺条件：在地面、前推 >0.1、没蹲、没开镜、腿没伤、没力竭且有体力 (Lite)；临界超重 (BaseOverweightLimits 上限) 不能冲刺 (离线端)；空中保持起跳时的状态
    const L = this.load;
    if (g0) this.wantSprint = !!input.sprint && this.barbedSpeedLimit == null && this.obstacleSpeedLimit == null && mz > 0.1 && !this.crouch && !this.prone && !this.poseTransition && !this.aim && !b.legHurt() && !this.exhausted && this.stamina > 0 && L.over < 1;
    this.updatePosture(dt,input,audio);
    if(this.poseTransition)mx=mz=0;
    // 站姿混合：蹲下 3×lerp(PoseLevelDecreaseSpeed 0.85→0.6)/s、站起 3×lerp(PoseLevelIncreaseSpeed 0.65→0.4)/s 按超重插值 (×3 是 Lite 的)
    const poseRate = this.crouch ? lerpV(S.PoseLevelDecreaseSpeed, L.over) : lerpV(S.PoseLevelIncreaseSpeed, L.over);
    this.stance += ((this.crouch ? 0 : 1) - this.stance) * -Math.expm1(-dt * 3 * poseRate);
    // 视点和碰撞体独立，起蹲过程中相机、瞄准和弹道共用同一高度。
    // Entering prone clears crouch. Do not start a stand-up underneath the clip.
    if(!this.prone)this.eyeK=Math.min(1,Math.max(0,this.eyeK+dt*(this.crouch?-5:4.5)));
    // 前向 (0,0,-1) 旋转 yaw: forward = (-sin yaw, -cos yaw); right = (cos yaw, -sin yaw)
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw), fx = -sy, fz = -cy, rx = cy, rz = -sy;
    if (g0) {
      // 地面速度 = 离线端移动状态机 (inertia.js)：起步 / 滑行 / 反向 / 冲刺起停 / 落地限速都在里面；腿伤倍率另乘
      if (this.poseTransition) N.clear(this.yaw);
      const v = N.step(dt, { x: mx, z: mz, sprint: this.wantSprint, yaw: this.yaw, level: this.stance, prone: this.prone, proneV: this.prone ? proneGait(N.run.dir.x, N.run.dir.z).v : 0, speed: this.speedParam(), over: L.sprintOver, bonus: lerpV(EFT.SprintSpeed, this.strengthK), blocked: !!this.poseTransition });
      this.sprint = N.state === 'sprint'; this.sprintP = N.sprintP; I.x = N.run.dir.x; I.z = N.run.dir.z;
      const k = (this.sprint ? 1 : b.mobility()) * M.speed; this.vx = v.x * k; this.vz = v.z * k; this.air = null;
    } else {
      // 空中：起跳那一帧锁定水平方向；推前 → max(起跳速度×1.2, 2 m/s)、拉后 ×0.6、其它 ×0.9，速率 5/s
      if (!this.air) { const v = Math.hypot(this.vx, this.vz); this.air = v > 1e-4 ? { dx: this.vx / v, dz: this.vz / v, v0: v, v } : { dx: fx, dz: fz, v0: 0, v: 0 }; }
      const A = this.air; let wx = fx * mz + rx * mx, wz = fz * mz + rz * mx; const wl = Math.hypot(wx, wz); if (wl > 1e-6) { wx /= wl; wz /= wl; }
      const d = wx * A.dx + wz * A.dz, tgt = d < -0.966 ? A.v0 * M.airBack : d > 0.966 ? Math.max(A.v0 * M.airFwd, M.airFwdMin) : A.v0 * M.airIdle;
      // 跨越已经扫过的短段时保持用于净空计算的水平速度，防止中途刹停在墙内。
      if(!this.gap?.air)A.v += (tgt - A.v) * -Math.expm1(-M.airRate * dt);
      if (A.plumb) A.v = 0; this.vx = A.dx * A.v; this.vz = A.dz * A.v;
    }
    const g = this.gaitTarget(); this.target = g;
    const ox = this.x, oz = this.z;
    if (this.vx || this.vz) this.tryMove(this.vx * dt, this.vz * dt);
    // 从自由行走进入台沿时，前面的贴地和 moveGap 的每个小步共享本帧的
    // 升降额度。只在还踩着地面时做，绝不限制空中重力或更改落地伤害。
    if(this.gap && g0 && this.grounded && !this.air){
      const limit=Math.max(.025,Math.min(5.4*dt,1.6*Math.hypot(this.x-ox,this.z-oz)));
      this.y=frameY+clamp(this.y-frameY,-limit,limit);
    }
    this.followGround(dt, g0 ? frameY : this.y);
    this.speedNow = dt > 0 ? Math.hypot(this.x - ox, this.z - oz) / dt : 0;   // 实际走出的速度 (撞墙时变小)
    this.stuckT = this.free && g0 && !this.gap && len > .3 && this.speedNow < .03 ? (this.stuckT || 0) + dt : 0;
    // 转向后身体盒有时会蹭进台沿。先按落地逻辑逐步离开，避免直接触发应急挪位。
    if (this.stuckT > .1 && this.stuckT - dt <= .1) this.settle = true;
    if (this.stuckT > 1) { this.stuckT = 0; rescue(this.map, this); }
    watch(this.map, this, dt, len > .3);
    // 往前走顶住 0.25–0.41 m 的矮障碍: 自动翻过去 / 踩上去 (离线端 AutoMoveRestrictions)
    this.bumpT = g0 && mz > .3 && !this.gap && !this.prone && this.speedNow < .3 * Math.hypot(this.vx, this.vz) ? this.bumpT + dt : 0;
    if (this.bumpT > .08) { this.bumpT = -.25; if (this.tryVault(audio, true)) return; }
    // 体力：在地面冲刺且实际速度 >0.25 m/s 消耗 SprintDrainRate 4 × 水分系数；超重时走动也消耗 (站 lerp(WalkConsumption) / 蹲 lerp(CrouchConsumption)
    // 按走路超重插值，临界超重趴着爬 ProneConsumption 1，按字段推断)；否则延迟过后恢复 BaseRestorationRate 4.5 × 姿态系数 (站 1 / 蹲 1.25 / 趴 1.45) × 能量系数 / 水分系数
    const wk = waterK(this.hydration), moving = g0 && this.speedNow > (this.prone ? .01 : .1);
    const walkDrain = !moving || this.sprint ? 0 : this.prone ? (L.over >= 1 ? S.ProneConsumption : 0) : L.walkOver > 0 ? lerpV(this.crouch ? S.CrouchConsumption : S.WalkConsumption, L.walkOver) : 0;
    if (this.sprint && g0 && this.speedNow > 0.25) { this.stamina -= STAM.sprint * wk * dt; this.regenDelay = STAM.sprintDelay; }
    else if (walkDrain > 0) { this.stamina -= walkDrain * wk * dt; }
    else {
      this.regenDelay = Math.max(0, this.regenDelay - dt);
      const pose = S.RestorationMultiplierByPose, poseK = this.prone ? pose.x : this.crouch ? pose.y : pose.z;
      if (this.regenDelay <= 0 && g0) this.stamina += STAM.regen * poseK * energyK(this.energy) / wk * dt * (this.skills?.health??1);
    }
    this.stamina = Math.max(0, Math.min(this.maxStamina, this.stamina));
    if (this.stamina <= 0) this.exhausted = true; else if (this.stamina >= STAM.recover) this.exhausted = false;
    // 手臂体力：开镜时 −AimDrainRate 1.1 × 姿态系数 (趴 0.15 / 蹲 0.75 / 站 1) × 水分系数；否则 +HandsRestoration 2.1 × 能量系数 / 水分系数 (效果归开火 / 后坐线)
    const aimPose = S.AimConsumptionByPose, aimK = this.prone ? aimPose.x : this.crouch ? aimPose.y : aimPose.z;
    this.handStamina = Math.max(0, Math.min(this.maxHandStamina, this.handStamina + (this.aim ? -S.AimDrainRate * aimK * wk : S.HandsRestoration * energyK(this.energy) / wk) * dt));
    // 步态相位 (原版 0x64bfdb8)：每帧 +dt/周期 × min(1, 实际速度/表速度)，冲刺 ×0.9。原版一个周期 4 步，这里 gait 每单位 2 步
    const stepping = g0 && this.speedNow > (this.prone ? .01 : .1) && !this.sliding;
    const walk = stepping && !this.sprint && !this.prone && !this.poseTransition && !this.vault;
    if (!walk) this.walkClock = null;
    if (stepping) {   // 松手后的滑行不迈步、不出脚步声
      let v = g.v, T = g.T, dial = N.S, pace = 1;
      if (walk && N.state === 'run' && N.amp < 1 - 1e-6 && M.speed > 0) {
        dial = walkDial(v * N.amp / M.speed, this.stance);
        const visual = moveGait(dial, this.stance);
        v = visual.v * M.speed; T = visual.T / M.speed;
        pace = Math.min(1, g.v * N.amp / v);
      }
      const ratio = Math.min(1, this.speedNow / Math.max(.01, v));
      const phaseBefore=this.gait/2,before = Math.floor(this.gait * 2); this.gait += 2 * dt / T * ratio * (this.sprint ? 0.9 : 1);
      if (walk) {
        // 两次落脚的实际间隔；在跨过脚步边界的帧内插值，避免 30 帧下交替快慢。
        const c = this.walkClock ||= { elapsed: 0, last: null, period: 0 };
        c.S = dial; c.ratio = ratio; c.elapsed += dt;
        const edge = Math.floor(this.gait * 2);
        if (edge !== before) {
          const time = c.elapsed - dt * (this.gait * 2 - edge) / (this.gait * 2 - phaseBefore * 4);
          if (c.last !== null) c.period = time - c.last;
          c.last = time;
        }
        // 尚未收齐两次落脚时用当前档预测，不把起步淡入时的瞬时低速当成整步速度。
        c.stepT = c.period || T / 4 / Math.max(.01, pace);
      }
      if(this.prone){
        const angle=(Math.atan2(I.x,I.z)*180/Math.PI+360)%360,name='prone_move_'+(Math.round(angle/45)%8*45);
        for(const e of motionEvents(this.proneClips?.[name],phaseBefore,this.gait/2))if(e.function==='PlaySoundBank')audio?.step(false,this,e.data.toLowerCase());
      }else if (Math.floor(this.gait * 2) !== before) audio?.step(this.sprint, this);
    }
    // Stop/turn contacts are source recordings; trigger thresholds belong to the port controller.
    if(g0&&this.grounded&&!this.prone&&!this.poseTransition){
      if(this.soundMoving&&this.speedNow<.1){audio?.step(false,this,'stop');this.soundMoving=false;}
      if(this.speedNow>.5)this.soundMoving=true;
      if(this.speedNow<.1){
        const last=this.soundYaw??this.yaw;
        const angle=Math.atan2(Math.sin(this.yaw-last),Math.cos(this.yaw-last));
        if(Math.abs(angle)>.7){audio?.step(false,this,'turn');this.soundYaw=this.yaw;}
        else this.soundYaw=last;
      }else this.soundYaw=this.yaw;
    }else {this.soundMoving=false;this.soundYaw=this.yaw;}
    // 跳跃 / 落地。落地幅度按下落高度 h = v²/2g：h ≥ 0.3 m 才有，(h-0.1)/0.65 夹在 0.2–1 (原版 Landed)
    if (!g0 || !this.grounded) {
      const gap=this.gap, beforeGravity=this.jumpY;
      // 越过边沿的第一帧只积分离开支撑后的时间，低帧率也不会提前着地。
      const flight=g0 && gap?.drop && gap.at>gap.fallAt && gap.speed ? Math.min(dt,(gap.at-gap.fallAt)/gap.speed) : dt;
      this.jumpY += (this.vy - .5*GRAVITY*flight)*flight; this.vy -= GRAVITY*flight;
      if (this.jumpY > 0) this.headroom((this.vy + .5*GRAVITY*flight)*flight); else if (this.vy > 0) this.jumpY = 1e-6;   // 还在上升就被坡面追上: 顺着坡面走, 不算落地 (离线端往下落了才判落地)
      if (this.jumpY <= 0) {
        // 只有水平移动遇到高台才需要跟随抬脚。重力积分越过地面的部分
        // 只用于精算落差，绝不再写回脚高（30 Hz 高处落下可穿地近半米）。
        const sunk = beforeGravity;
        const h = Math.max(0, this.vy * this.vy / (2 * GRAVITY) + this.jumpY);   // 落差 = 末速度² / 2g − 这一帧穿到地面以下的部分 (匀加速积分是精确的)
        this.landA = h >= 0.3 ? Math.min(1, Math.max(0.2, (h - 0.1) / 0.65)) : 0; this.landK = this.landA > 0 ? 1 : 0;
        this.jumpY = 0; this.vy = 0; this.air = null; audio?.step(true, this, 'landing');
        if (sunk < -.03 && sunk > -.6 && !this.free && !this.gap && this.poly >= 0 && !(this.map.nav?.low?.[this.poly] > 0) && this.map.moveCover && this.ccGround !== false) { this.y += sunk; this.ccX = this.x; this.ccZ = this.z; this.ccY = this.y; this.ccT = NaN; }
        const jumped = this.jumped, from = jumped ? this.airFrom : h >= .3 ? 'run' : null; this.land(h);
        if (!from || from === 'run' && this.sliding && !jumped) this.sliding ? N.clear(this.yaw) : N.resume(this.vx, this.vz, this.yaw); else N.land(from, this.vx, this.vz, this.yaw);
      }
    }
    this.landK = Math.max(0, this.landK - dt * 4);
    this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch));
  }
  // 体征 (离线端 config.Health)：出血 / 疼痛见 Body.tick；能量每 60 s −3.8、水分每 60 s −3.2 (Existence，胃损毁时 ×5，健康技能降低消耗)；
  // 水分 0 → 50 s 后每 15 s 全身伤害 1 (Dehydration)；能量 0 → 30 s 后每 5 s 全身伤害 1 (Exhaustion)；代谢精英不受这两项伤害
  updateVitals(dt) {
    const b = this.body, E = HEALTH.Existence, V = this.vitals ??= { e: 0, h: 0, dehyd: 0, dehydN: 0, exh: 0, exhN: 0 };
    const out = b.tick(dt, { dehydrated: this.hydration <= 0 });
    if (b.dead) return;
    this.tickBuffs(dt);
    if (b.tremorBuff) { b.tremor = true; b.tremorT = HEALTH.Tremor.DefaultResidueTime; }
    const gutE = b.hp.stomach <= 0 ? E.DestroyedStomachEnergyTimeFactor : 1, gutH = b.hp.stomach <= 0 ? E.DestroyedStomachHydrationTimeFactor : 1;
    let de = out.energy + updateFatigue(this, dt), dh = 0;
    V.e += dt * gutE; while (V.e >= E.EnergyLoopTime) { V.e -= E.EnergyLoopTime; de += E.EnergyDamage * (this.skills?.metabolism ?? 1); }
    V.h += dt * gutH; while (V.h >= E.HydrationLoopTime) { V.h -= E.HydrationLoopTime; dh += E.HydrationDamage * (this.skills?.hydrationDrain ?? 1); }
    this.energy = Math.max(0, this.energy - de); this.hydration = Math.max(0, this.hydration - dh);
    const immune = !!this.skills?.noDehydrationDamage;
    const hurt = (key, n, on, D, loop, dmg) => {
      if (!on) { V[key] = 0; V[n] = 0; return; }
      V[key] += dt; const due = V[key] >= D ? Math.floor((V[key] - D) / loop) : 0;
      for (; V[n] < due; V[n]++) if (!immune) b.envDamage(dmg);
    };
    hurt('dehyd', 'dehydN', this.hydration <= 0, HEALTH.Dehydration.DefaultDelay, HEALTH.Dehydration.StrongDehydrationLoopTime, HEALTH.Dehydration.DamageOnStrongDehydration);
    hurt('exh', 'exhN', this.energy <= 0, HEALTH.Exhaustion.DefaultDelay, HEALTH.Exhaustion.DamageLoopTime, HEALTH.Exhaustion.Damage);
  }
  // 落地：起跳惩罚 (0x868170) 和落差限速 (0x4029d80) 见 inertia.js，都是 Speed 参数的绝对上限；超过安全高度 lerp(3 → 1.75 m, 超重) 两条腿各扣
  // (h − 安全高度) × 9 × lerp(1, FallDamageMultiplier 3.9, 超重) (按字段推断)，骨折概率见 Body.fall
  land(h) {
    const L = this.load, N = this.glide;
    if (this.jumped) N.addLimit(jumpPenalty(N.params, lerp(EFT.WalkSpeed, EFT.WalkSpeedMax, this.strengthK)));
    N.addLimit(fallPenalty(h)); this.jumped = false; this.lastFall = h;
    const safe = lerp(EFT.Falling.SafeHeight, S.SafeHeightOverweight, L.over);
    if (h > safe && !this.body.dead) this.lastFallDamage = this.body.fall((h - safe) * EFT.Falling.DamagePerMeter * lerp(1, S.FallDamageMultiplier, L.over));
  }
  // 在导航上走: 高度照离线端角色控制器贴挡人碰撞面 (ccground.js; 楼梯是斜坡碰撞体, 导航细节高度和它差 ±0.2 m)。
  // 跨缝 / 离开导航 / 翻越 / 空中各有各的高度, 不管; 位置没变不重算。ccGround = false 时退回导航高度 (对比测试用)
  // 趴着、在只能蹲 / 趴的矮面上也不管: 矮面的净空是按导航高度生成的, 碎石上抬几厘米就会顶到头 (tools/test_low_spaces.mjs)
  followGround(dt = 1, startY = this.y) {
    // 离开导航按碰撞走时 (free) 也用同一个高度: 原来那边是中心点高度 + 平滑, 两边一换镜头就突然掉一截
    const low = !this.free && this.map.nav?.low?.[this.poly] > 0;
    if (this.ccGround === false || this.air || !this.grounded || this.gap || this.vault || this.prone || this.poseTransition || !this.free && this.poly < 0 || low || !this.map.moveCover) { this.ccX = NaN; return; }
    const at = this.free ? this.floorY : this.poly;
    const was = Number.isFinite(this.ccX) && Math.hypot(this.x - this.ccX, this.z - this.ccZ) < 1 ? this.ccY : startY;   // 刚出缺口时 ccX 失效，仍从本帧移动前的脚高算，避免叠加两次迈步
    if (this.x === this.ccX && this.z === this.ccZ && at === this.ccP && this.ccT === this.ccY) { this.y = this.ccY; return; }
    const seam = this.seam;
    const nav = this.free ? this.floorY : seam && seam.poly===this.poly && seam.x===this.x && seam.z===this.z ? seam.y : walkHeight(this.map, this.poly, this.x, this.z);
    // 脚底短暂量不到支撑时也按同一个速度回到导航面，不把 moveStep
    // 半步回拉的结果直接当成脚高。否则在碎石边缘能一帧弹起三十多厘米。
    const y = ccGround(this.map, this.x, this.z, nav, was) ?? nav;
    // 坡 (≤ 50°) 和半球滚过边沿都追得上; 只有高度突然断开时 (刚够得着的台阶、导航接缝) 分几帧走完, 不一帧跳过去。差 1 米以上 = 传送
    const most = Math.max(1.5, Math.hypot(this.vx || 0, this.vz || 0) * 1.6) * dt, d = y - was;
    // 冲刺贴下台沿也不在一帧内沉过一级台阶。真下落由上面的重力积分管理。
    const down = Math.min(most, CC.step, 6 * dt);
    this.ccT = y; this.y = this.ccY = Math.abs(d) > 1 ? y : was + Math.max(-down, Math.min(most, d)); this.ccX = this.x; this.ccZ = this.z; this.ccP = at;
  }
  // 跳起来头顶碰到天花板就停在那里 (离线端胶囊高 1.7 m), 重力照算; 原来没有查, 矮房间里镜头会穿进楼板
  headroom(rise) {   // rise = 这一帧升了多少: 只收回这么多, 下落时不管 (贴着横梁往下掉不能被它再压一截)
    const M = this.map.moveCover; if (!M?.distance || this.jumpY < .02 || !(rise > 0)) return; const feet = this.y + this.jumpY, from = 1.1, tall = 1.72, r = M.distance({ x: this.x, y: feet + from, z: this.z }, { x: 0, y: 1, z: 0 }, tall - from);
    if (r < tall - from) this.jumpY = Math.max(1e-6, this.jumpY - Math.min(rise, tall - from - r));
  }
  // 落地时眼睛先下沉再弹回 (0.25s)，幅度随下落高度
  landDip() { return this.landK > 0 ? Math.sin(this.landK * Math.PI) * 0.07 * this.landA : 0; }
  camPos() { const eye=this.poseEye,ek=eye?eye.k??1:0,sy=Math.sin(this.yaw),cy=Math.cos(this.yaw),T=this.vault,c=T?.cam||this.kickCam,u=T?.v||{ux:-sy,uz:-cy};const pos={
    x:this.x+this.leanOffset.x+(eye?(-sy*eye.x+cy*eye.z)*ek:0)+(c?u.ux*c.f-u.uz*c.r:0),
    y:this.y+this.eyeHeight()+this.jumpY-this.landDip()+this.leanOffset.y+(c?c.u:0),
    z:this.z+this.leanOffset.z+(eye?(-cy*eye.x-sy*eye.z)*ek:0)+(c?u.uz*c.f+u.ux*c.r:0) };
    const e=this.poseTransition?.leanExit;
    if(e?.limit){
      // Sweep from the current animated eye, including turns during the clip.
      // A part clipped by cover may not reappear as the character drops.
      const d=this.yaw-e.yaw,s=Math.sin(d),co=Math.cos(d);
      const v={x:co*e.x+s*e.z,y:e.y,z:co*e.z-s*e.x};
      e.limit=Math.min(e.limit,e.k,leanClearance(this.map,pos,v,this.yaw));
      pos.x+=v.x*e.limit;pos.y+=v.y*e.limit;pos.z+=v.z*e.limit;
    }
    return pos;
  }
  forward() { const cp = Math.cos(this.pitch); return { x: -Math.sin(this.yaw) * cp, y: Math.sin(this.pitch), z: -Math.cos(this.yaw) * cp }; }
}
