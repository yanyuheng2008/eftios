// postRaidHeal.js - 战局后治疗 (结算最后一页，Therapist 服务) 的规则，照 PC 离线端
//   价格: TestGlobals config.Health.HealPrice (每点生命 30，能量 / 水分 0) 和 Effects.*.RemovePrice (部位损毁 1000)，
//   再乘 Therapist 的 heal_price_coef (TestTradersSettings，四个等级都是 350%)
//   免费期: TrialLevels 10 级 / TrialRaids 30 局以前免费 (ch.json UI/HealthTreatmentScreen_TrialDescription)
// 本作战局之间只保留部位生命 / 能量 / 水分 (hideout.js 的体征)，流血和骨折出局就没了，所以列表里没有这两项。
import { vitals, vitalsMax, bonusSum, HIDEOUT } from './hideout.js';
import { levelInfo } from './progression.js';
import { TRADER_SOURCE } from './traderSource.js';

export const HEAL = { hp: 30, energy: 0, hydration: 0, broken: 1000, trialLevel: 10, trialRaids: 30 };
export const MAX = { head: 35, thorax: 85, stomach: 70, larm: 60, rarm: 60, lleg: 65, rleg: 65 };
const REGEN = { Head: 'head', Chest: 'thorax', Stomach: 'stomach', LeftArm: 'larm', RightArm: 'rarm', LeftLeg: 'lleg', RightLeg: 'rleg' };

export function healCoef(p) {
  if (levelInfo(p.career?.xp || 0).level < HEAL.trialLevel && (p.stats?.raids || 0) < HEAL.trialRaids) return 0;
  const c = +TRADER_SOURCE.traders.therapist?.loyaltyLevels?.[0]?.heal_price_coef; return Number.isFinite(c) ? c / 100 : 1;
}
// 可治的项目。chosen: 已勾选的 id (「一般健康状况」的价钱包不包含损毁部位，看「骨折(部位损毁)」勾没勾)
export function healRows(p, chosen = null) {
  const v = vitals(p), m = vitalsMax(p), k = healCoef(p), parts = Object.keys(MAX), hp = x => Math.max(0, Math.min(MAX[x], v.hp[x] ?? MAX[x]));
  const broken = parts.filter(x => hp(x) < 1), fixed = !chosen || chosen.has('broken');
  const missing = parts.reduce((s, x) => s + (broken.includes(x) && !fixed ? 0 : MAX[x] - hp(x)), 0), rows = [];
  if (parts.some(x => MAX[x] - hp(x) >= .5)) rows.push({ id: 'health', key: 'Health', cur: Math.round(parts.reduce((s, x) => s + hp(x), 0)), max: Object.values(MAX).reduce((a, b) => a + b, 0), cost: Math.round(missing * HEAL.hp * k) });
  for (const [id, key] of [['energy', 'Energy'], ['hydration', 'Hydration']]) if (m[id] - v[id] >= .5) rows.push({ id, key, cur: Math.round(v[id]), max: Math.round(m[id]), cost: Math.round((m[id] - v[id]) * HEAL[id] * k) });
  if (broken.length) rows.push({ id: 'broken', key: 'BreakPart', parts: broken, cost: Math.round(broken.length * HEAL.broken * k) });
  return rows;
}
export const healCost = (p, chosen) => healRows(p, chosen).reduce((s, r) => s + (chosen.has(r.id) ? r.cost : 0), 0);
// 付钱治疗。返回 { ok, cost } 或 { ok: false, reason }
export function applyHeal(p, chosen) {
  const rows = healRows(p, chosen).filter(r => chosen.has(r.id)); if (!rows.length) return { ok: false, reason: 'none' };
  const cost = rows.reduce((s, r) => s + r.cost, 0); if (cost > p.money) return { ok: false, reason: 'money', cost };
  const v = vitals(p), m = vitalsMax(p), broken = rows.find(r => r.id === 'broken');
  p.money -= cost;
  if (broken) for (const x of broken.parts) v.hp[x] = 1;   // 移除「部位损毁」只恢复到 1 点，剩下的靠「一般健康状况」
  if (chosen.has('health')) for (const x of Object.keys(MAX)) if ((v.hp[x] ?? MAX[x]) >= 1) v.hp[x] = MAX[x];
  if (chosen.has('energy')) v.energy = m.energy; if (chosen.has('hydration')) v.hydration = m.hydration;
  return { ok: true, cost };
}
// 自然恢复到满血要多少秒 (藏身处的恢复速度，每分钟点数)；chosen 里的项目按已经治好算
export function regenSeconds(p, chosen = new Set()) {
  const R = HIDEOUT?.regen?.body, v = vitals(p); if (!R) return 0;
  const k = 1 + bonusSum(p, 'HealthRegeneration'); let t = 0;
  for (const [name, rate] of Object.entries(R)) {
    const x = REGEN[name], cur = v.hp[x] ?? MAX[x]; if (!x || !(rate > 0)) continue;
    const healed = chosen.has('health') && (cur >= 1 || chosen.has('broken')) ? MAX[x] : cur;
    t = Math.max(t, (MAX[x] - healed) / (rate * k) * 60);
  }
  return t;
}
