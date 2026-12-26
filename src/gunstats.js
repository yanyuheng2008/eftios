// gunstats.js - 从枪上实际装的配件算全部属性。改装界面、战局手感、负重、改枪任务都用这一份。
// 公式全部来自 PC 离线端 GameAssembly.dll (地址和推导见 analysis/workbench/eft/RULES.md), 数值来自客户端自带的 TestItemTemplates
// (tools/build_workbench.py 写进 workbench.json 的 stats 字段) 和 TestGlobals 的 config.Aiming。
import { foldedOut } from './foldstock.js';
import { ITEMS } from './items.js';
import { mounted, sockets, capacity, nextRound, ammoFor, ammoType } from './itemTree.js';
import { itemWeight } from './weight.js';
import { BALLISTICS } from './ballistics.js';

// config.Aiming (TestGlobals)
export const AIMING = { LightWeight: 0.6, HeavyWeight: 9, MinTimeLight: 0.35, MaxTimeLight: 2, MinTimeHeavy: 0.95, MaxTimeHeavy: 2.4,
  RecoilVertBonus: 20, RecoilBackBonus: 20 };
export const ROTATION_STRENGTH = 0.1399;   // NewShotRecoil.IncomingRotationStrengthMultiplier
const MOA = 100 / 2.9089;                  // 100 米处的散布 (米) -> 角分 (0x409c9a0)
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), clamp01 = v => clamp(v, 0, 1), lerp = (a, b, t) => a + (b - a) * t;

// 武器构造函数 0x409d1a0 里各属性条的范围 [空, 满]; less = 数值越小越好
export const RANGES = { ergo: [0, 100], moa: [0.1 * MOA, 0.001 * MOA], sight: [0, 5000], up: [0, 1000], back: [0, 1000], velocity: [0, 1500] };

// 开镜速度 0x3a01cd0: 枪越重、人机工效越低越慢。返回 1 / 秒
export function aimingSpeed(weight, ergo) {
  const A = AIMING, t = clamp01((weight - A.LightWeight) / (A.HeavyWeight - A.LightWeight)), e = clamp01(ergo / 100);
  const slow = lerp(A.MaxTimeLight, A.MaxTimeHeavy, t), fast = lerp(A.MinTimeLight, A.MinTimeHeavy, t);
  return 1 / lerp(slow, fast, clamp01(e < 0.25 ? 0.25 + 3 * e * e : 2 * e - e * e));
}
// 耐久系数 0x40995f0: 以 DeviationMax / DeviationCurve 为控制点的二次贝塞尔, 100% 耐久 = 1
export function durabilitySpread(percent, max = 100, curve = 0) {
  const b = curve || 0, m = max || 100, d = 100 - 2 * b;
  const t = d ? (Math.sqrt(b * b + d * percent) - b) / d : percent / (2 * b);
  return m * (1 - t) * (1 - t) + 2 * t * (1 - t) * b + t * t;
}
const roundOf = item => ITEMS[nextRound(item)?.id] || ammoFor(ITEMS[item.id].ammo) || (ammoType(item) && ammoFor(ammoType(item)));

// opts: ammo 指定弹药定义 (默认弹匣里最上面那发, 没有就用同口径默认弹); penalty 护甲惩罚 (%, 负数); skill 技能加成比例; weight 已知总重
export function gunStats(item, { ammo, penalty = 0, skill = 0, weight } = {}) {
  const def = ITEMS[item?.id], g = def?.stats;
  if (!g) return null;
  let ergo = 0, recoil = g.fixedRecoil || 0, acc = 0, vel = g.vel || 0, sight = g.sight || 0, barrel = null, n = 0;
  const off = foldedOut(item);   // 枪托折着: 那几件不算后坐 (0x40a09b0)
  for (const part of mounted(item)) {
    const s = ITEMS[part.id].stats || {};
    ergo += s.ergo || 0; if (!off.has(part)) recoil += s.recoil || 0; acc += s.acc || 0; vel += s.vel || 0; sight = Math.max(sight, s.sight || 0); n++;
    if (s.coi && !barrel) barrel = s;
  }
  const base = g.ergo || 0, total = base * (1 + ergo / Math.max(1, base));   // 0x409fbe0 / 0x409fd80
  const f = 1 + recoil / 100, c = barrel || g, coi = (c.coi || 0) * (1 - acc / 100);
  const bullet = ammo || roundOf(item), A = BALLISTICS.ammo[bullet?.id];
  const kg = weight ?? itemWeight(item), held = Math.max(0, total * (1 + skill + penalty / 100));   // 0x2042ce0
  const spread = item.dur === undefined ? 1 : durabilitySpread(item.dur, c.devMax, c.devCurve);
  const muzzle = 1 + vel / 100;
  return { ergo: clamp(total, 0, 100), ergoTotal: total, ergoHeld: held, recoil, up: (g.up || 0) * f, back: (g.back || 0) * f, recoilSum: ((g.up || 0) + (g.back || 0)) * f,
    coi: coi * spread, moa: coi * spread * (A?.acc ?? 1) * MOA, moaBase: (c.coi || 0) * spread * (A?.acc ?? 1) * MOA, muzzle, velocity: A ? A.speed * muzzle : 0, sight, weight: kg, eff: g.eff || 0,
    rounds: capacity(item), parts: n, ammo: bullet, aimSpeed: aimingSpeed(kg, held),
    // 0x1ef9cd0: (倍率 × 模板力 + 固定加成) × 强度系数; 技能减后坐在开火那一步乘
    rotPow: (Math.max(0, f) * (g.up || 0) + AIMING.RecoilVertBonus) * ROTATION_STRENGTH,
    posPow: (Math.max(0, f) * (g.back || 0) + AIMING.RecoilBackBonus) * ROTATION_STRENGTH };
}
// 身上护甲类物品对持枪人机工效的惩罚合计 (%)
export function gearPenalty(loadout) {
  let v = 0;
  for (const it of Object.values(loadout?.slots || {})) if (it) { v += ITEMS[it.id]?.ergoPenalty || 0; if (ITEMS[it.id]?.gear) for (const c of mounted(it)) v += ITEMS[c.id].ergoPenalty || 0; }   // 插板和头盔附件各有各的人机惩罚
  return v;
}

// 战局内的拆装限制 (0x40ac520 / 0x155ebd0): 必需槽不能动, 配件 RaidModdable 为假不能动。多功能工具在这个客户端版本里没有判定。
// 弹匣走换弹规则: 模板 RaidModdable 为真, 走到这里自然放行。返回 null = 可以, 否则返回官方文案
export const RAID_TEXT = { part: '在战局中无法安装', vital: '在战局中不能改装基础部件' };
export function raidBlock(socket, part = null) {
  if (socket?.slot?.required) return RAID_TEXT.vital;
  for (const it of [socket?.child, part]) if (it && ITEMS[it.id].raid === false) return RAID_TEXT.part;
  return null;
}
// 冲突的两件 (离线端 ConflictingItems, 双向) -> [已装的, 要装的]; 没有冲突返回 null
export function conflictOf(root, socket, part) {
  const skip = new Set(socket?.child ? [socket.child, ...mounted(socket.child)] : []);
  for (const kept of [root, ...mounted(root)]) {
    if (skip.has(kept)) continue;
    for (const it of [part, ...mounted(part)]) if (ITEMS[it.id].conflicts?.includes(kept.id) || ITEMS[kept.id].conflicts?.includes(it.id)) return [kept, it];
  }
  return null;
}

// 改枪任务 (0x27abd70): 全部条件都满足才算。cond = {ergonomics:{op,value}, ...}, op 是 tarkov.dev 的 >= / <= 等
const CMP = { '>=': (a, b) => a >= b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '<': (a, b) => a < b, '=': (a, b) => a === b, '==': (a, b) => a === b, '!=': (a, b) => a !== b };
export const emptyTactical = item => { let n = 0; for (const s of sockets(item)) if (/^mod_tactical/.test(s.name) && !s.child) n++; return n; };
export function meetsBuild(item, cond) {
  const s = gunStats(item); if (!s) return false;
  const v = { ergonomics: s.ergoTotal, recoil: s.recoilSum, accuracy: s.coi, muzzleVelocity: s.velocity, weight: s.weight, magazineCapacity: s.rounds,
    effectiveDistance: s.sight, durability: item.dur ?? 100, emptyTacticalSlot: emptyTactical(item) };
  for (const [name, c] of Object.entries(cond.attributes || {})) if (v[name] !== undefined && !(CMP[c.op] || CMP['>='])(v[name], c.value)) return false;
  const ids = new Set([item, ...mounted(item)].map(it => ITEMS[it.id].id));
  return (cond.all || []).every(id => ids.has(id)) && (cond.groups || []).every(g => g.some(id => ids.has(id)));
}
