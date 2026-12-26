// itemSize.js - 一件东西占几格、枪能进哪个槽。照离线端 (反汇编和出处见 analysis/weapon_size/RULES.md):
//   枪 = 裸枪身 + 装着的全部配件往四边撑大的格子: 普通的四个方向各取最大, 标了 ForceAdd 的 (消音器、部分枪管 / 枪托) 累加。换一件配件大小就可能变。
// ITEMS[id].w / h = 出厂装配的大小 (只有编号没有实物时用, 比如图标占位); 拿着实物一律用 sizeOf(item)。
import { ITEMS } from './items.js';
import { isFolded, foldedSize } from './foldstock.js';
import { GUN_SIZE, PART_SIZE, FIXED_SIZE, HOLSTER } from './sizeData.js';

const spread = (s = '0000') => [...s.slice(0, 4)].map(Number);
// 载入物品库时跑一次 (items.js)
export function applySizes(db) {
  const sidearm = new Set(HOLSTER);
  for (const d of Object.values(db)) {
    const p = PART_SIZE[d.id];
    if (d.cat === 'weapon') { d.bare = GUN_SIZE[d.id] || [d.w, d.h]; d.holster = GUN_SIZE[d.id] ? sidearm.has(d.id) : /pistol/i.test(d.sub || ''); if (FIXED_SIZE[d.id] && !d.aa12Rig) d.grow = spread(FIXED_SIZE[d.id]); }
    else if (p) { if (+p[0].slice(0, 4)) { d.grow = spread(p[0]); d.growAdd = p[0].endsWith('F'); } if (p[1]) [d.w, d.h] = p.slice(1); }
  }
  for (const d of Object.values(db)) if (d.cat === 'weapon' && GUN_SIZE[d.id]) [d.w, d.h] = total(d, acc => stock(db, d.build, acc));
}
function add(d, acc) {
  const g = d?.grow; if (!g) return;
  if (d.growAdd) { acc.w += g[0] + g[1]; acc.h += g[2] + g[3]; } else for (let i = 0; i < 4; i++) if (g[i] > acc.max[i]) acc.max[i] = g[i];
}
function total(d, walk) {
  const acc = { w: 0, h: 0, max: [0, 0, 0, 0] }, [w, h] = d.bare || [d.w, d.h]; if (d.bare) add(d, acc); walk(acc);   // 这件自己撑大别人的格子不算进自己 (枪身的 grow = 焊死在模型里的必装件, 要算)
  return [w + acc.w + acc.max[0] + acc.max[1], h + acc.h + acc.max[2] + acc.max[3]];
}
const stock = (db, tree, acc) => { for (const [id, , sub] of Object.values(tree || {})) { add(db[id], acc); stock(db, sub, acc); } };
const worn = (mods, acc) => { for (const k in mods) { const c = mods[k]; add(ITEMS[c.id], acc); if (c.mods) worn(c.mods, acc); } };
// [宽, 高], 没转过的朝向
const flat = item => { const d = ITEMS[item.id]; return item.mods ? total(d, acc => worn(item.mods, acc)) : [d.w, d.h]; };
export function sizeOf(item) {
  const d = ITEMS[item.id]; if (d.cat === 'weapon' && isFolded(item)) return foldedSize(item, flat);   // 枪托折着
  return item.mods ? total(d, acc => worn(item.mods, acc)) : [d.w, d.h];
}
export const areaOf = item => { const [w, h] = sizeOf(item); return w * h; };
// 枪能进的槽: 手枪类只能进枪套, 长枪只能进主武器两个槽 (离线端默认背包模板 Holster / FirstPrimaryWeapon / SecondPrimaryWeapon 的过滤表)。
// primary = 主武器 (吊索), secondary = 主武器 (背部), holster = 枪套
export const GUN_SLOTS = ['primary', 'secondary', 'holster'], GUN_SLOT_NAMES = ['主武器（吊索）', '主武器（背部）', '枪套'];
export const gunSlots = item => ITEMS[item?.id]?.cat !== 'weapon' ? [] : ITEMS[item.id].holster ? ['holster'] : ['primary', 'secondary'];
export const isSidearm = item => !!ITEMS[item?.id]?.holster;
