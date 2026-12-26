// gearMods.js - 护甲 / 防弹胸挂的插板, 头盔的附件 (面罩、护颚、侧甲…)。照 PC 离线端: 软甲缝死在护甲里, 插板是装在槽里的单独一件, 各有各的重量、耐久、价钱。
//   存法和枪的配件一样: item.mods = {槽: 物品}。没有 mods 的是旧存档 (那时插板折在护甲里), restoreGear() 照原来的磨损配上默认插板。
//   item.dur = 软甲自己的耐久 (上限 = 各块软甲合计); 三件插板背心一类没有软甲的不带 dur。界面上写的是连插板一起的合计 (durability())。
// 数据 gearMountsData.js (tools/export_gear_mounts.py); 挨打的判定在 damage.js eftGear
import { ITEMS, makeItem } from './items.js';
import { LISTS, MOUNTS, PARTS, CLASH } from './gearMountsData.js';
import { HELMET_CONFLICTS, EARPIECE_BLOCKERS } from './headsetConflictsData.js';

const vest = d => d?.cat === 'armor' || d?.cat === 'rig', round = v => Math.round(v * 10) / 10, clamp01 = v => Math.min(1, Math.max(0, v));
// 载入物品库时跑一次 (items.js)
export function applyGearMounts(db) {
  for (const [key, m] of Object.entries(MOUNTS)) {
    const d = db[key]; if (!d || d.gear) continue;
    d.gear = true; d.weight = m.kg; if (m.at) d.at = m.at;
    d.mounts = Object.fromEntries(Object.entries(m.slots).map(([slot, [n, def, cols, plates, soft]]) => [slot, { allow: LISTS[n], def: def || null, cols: cols || null, plates: plates || null, soft: !!soft }]));
    if (m.soft) { d.oldDur = d.dur; d.ergoPenalty = m.ergo; d.softCls = m.soft[1]; if (m.soft[0]) { d.dur = m.soft[0]; d.repairCost = m.soft[2]; } else { delete d.dur; delete d.repairCost; } }   // d.cls 仍是出厂配齐时的等级 (货架、筛选用), 拿着实物用 armorClass()
  }
  for (const [key, ergo] of Object.entries(PARTS)) if (db[key]) { db[key].gearPart = true; db[key].ergoPenalty = ergo; if (CLASH[key] !== undefined) db[key].conflicts = LISTS[CLASH[key]]; }
}
export const isPlate = slot => /_plate$/i.test(slot);
const NAMES = { front_plate: '前插板', back_plate: '后插板', left_side_plate: '左插板', right_side_plate: '右插板', mod_equipment: '装备', mod_equipment_000: '侧轨', mod_equipment_001: '耳机', mod_equipment_002: '装备', mod_nvg: '支架' };   // 官方中文 (ch.json 同名键; 002 没有文案, 按 mod_equipment)
export const gearSlotName = slot => NAMES[slot.toLowerCase()] || null;
// 换插板先脱下来: 官方文案 Equipped locked slot。仓库里是不是也这样没反汇编核对, 文案没有限定战局
export const WORN_PLATE = '你不能改装正在穿戴的防弹护甲。请先脱掉它。';

const parts = function* (item) { for (const c of Object.values(item.mods || {})) { yield c; yield* parts(c); } };
// 配上默认插板。k = 几成新; was = 旧存档里各块的剩余耐久 {槽: 数}
export function outfit(item, k = 1, was = null) {
  const d = ITEMS[item.id]; item.mods = {};
  for (const [slot, m] of Object.entries(d.mounts)) if (m.def && ITEMS[m.def]) { const p = makeItem(m.def), max = ITEMS[m.def].dur; if (max) p.dur = round(Math.min(max, was?.[slot] ?? max * k)); if (item.foundInRaid) p.foundInRaid = true; item.mods[slot] = p; }
  return item;
}
// 读档: 旧护甲补上插板, 旧插板补上耐久
export function restoreGear(item) {
  const d = ITEMS[item.id]; if (d.gearPart && d.dur > 0 && item.dur === undefined) item.dur = d.dur; if (!d.gear) return item;
  if (item.mods) { for (const [slot, c] of Object.entries(item.mods)) if (!c || !ITEMS[c.id]) delete item.mods[slot]; return item; }
  if (!vest(d)) { item.mods = {}; return item; }
  const k = item.dur !== undefined && d.oldDur > 0 ? clamp01(item.dur / d.oldDur) : 1, live = item.armor && item.armorDur === item.dur ? item.armor : null;   // item.armor = 挨过打的各块耐久 (damage.js)
  outfit(item, k, live); delete item.armor; delete item.armorDur; if (!d.dur) { delete item.dur; return item; }
  const left = live && Object.entries(live).filter(([slot]) => !d.mounts[slot]); if (left?.length) item.armor = Object.fromEntries(left);
  item.dur = left?.length ? round(Math.min(d.dur, left.reduce((n, [, v]) => n + v, 0))) : round(d.dur * k); if (item.armor) item.armorDur = item.dur; return item;
}
// 崭新的 (k = 几成新): 本体和装着的每一件都是
export function renew(item, k = 1) { for (const it of [item, ...parts(item)]) { const max = ITEMS[it.id].dur; if (max) it.dur = k === 1 ? max : round(max * k); delete it.durMax; delete it.armor; delete it.armorDur; } return item; }
// 连插板一起的耐久 {cur, max}; 没有插板槽的返回 null。头盔的附件各算各的, 不并进来
export function durability(item) {
  const d = ITEMS[item.id]; if (!d?.gear || !vest(d) || !item.mods) return null; let cur = d.dur ? item.dur ?? d.dur : 0, max = d.dur || 0;
  for (const c of Object.values(item.mods)) { const m = ITEMS[c.id].dur || 0; max += m; cur += c.dur ?? m; } return { cur: round(cur), max };
}
// 现在的防弹等级: 软甲和装着的插板里最高的
export function armorClass(item) { const d = ITEMS[item.id]; return d?.gear && vest(d) && item.mods ? Math.max(d.softCls || 0, ...Object.values(item.mods).map(c => ITEMS[c.id].cls || 0)) : d?.cls || 0; }
// 物品库的价钱是配齐默认插板的一整件: 减掉插板 = 只剩软甲的 (最少留一成)
export function bare(d, price) { const p = price(d); if (!d.gear || !vest(d)) return p; let v = p; for (const m of Object.values(d.mounts)) if (m.def && ITEMS[m.def]) v -= price(ITEMS[m.def]); return Math.max(p * .1, v); }
// 裸盔按型号互斥，挂在盔上的耳机也会占用耳机栏。护耳、侧甲等沿用各自的附件表。
const conflicts = (x, y) => HELMET_CONFLICTS[x.id]?.has(y.id)
  || (EARPIECE_BLOCKERS.has(x.id) && ITEMS[y.id]?.cat === 'headset')
  || (ITEMS[x.id]?.gearPart && ITEMS[x.id].conflicts?.includes(y.id));
export function clashParts(a, b) {
  const A = [a, ...parts(a)], B = [b, ...parts(b)];
  for (const x of A) for (const y of B) if (conflicts(x, y) || conflicts(y, x)) return [x, y];
  return null;
}
const nick = it => (ITEMS[it.id].short || ITEMS[it.id].name).trim();
export const clashText = ([x, y]) => '无法同时安装 ' + nick(x) + ' 和 ' + nick(y);   // Inventory Errors/Conflicting Items
