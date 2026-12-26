// weight.js - 负重：身上全部物品的重量 (kg)。离线端 EFT 规则，见 PLAN.md「玩家移动 / 体力 / 负重…」第一块
//   单件重量 = 物品库条目的 weight 字段 (物品库按离线端返工后会有) → 没有就查 assets/items/weights.json
//   (tools/export_health_data.py 从离线端客户端 TestItemTemplates 导出，模板 id → kg，护甲含默认插板)
//   计入：装备槽 (含武器、护甲、胸挂、背包) + 胸挂 / 背包里的东西 + 口袋 + 安全箱 (EFT 安全箱也计重) + 枪上配件 + 弹匣里的子弹；
//   可堆叠物品 (弹药、货币等) 按数量乘；精英力量：已装备的武器不计 (背包里的武器照算)
import { ITEMS } from './items.js';
import { chamberRound } from './itemTree.js';

export const WEIGHTS = { table: {}, ready: false };
export function setWeights(table) { WEIGHTS.table = table || {}; WEIGHTS.ready = true; }
export function loadWeights(url = './assets/items/weights.json') {
  if (WEIGHTS.ready || WEIGHTS.loading) return WEIGHTS.loading;
  return WEIGHTS.loading = fetch(url).then(r => r.ok ? r.json() : null).then(d => { if (d) setWeights(d.weights); }).catch(() => {});
}
// 单件 (不含配件 / 内容) 的单位重量
export function unitWeight(id) {
  const d = ITEMS[id] || null;
  const w = d && typeof d.weight === 'number' ? d.weight : WEIGHTS.table[d?.id ?? id];
  return Number.isFinite(w) ? w : 0;
}
// 一件物品连同枪上配件、弹匣里的子弹 (不含容器格子里的东西，容器内容由 carried() 逐件遍历)
export function itemWeight(item) {
  if (!item) return 0;
  let w = unitWeight(item.id) * (item.count > 1 ? item.count : 1);
  for (const child of Object.values(item.mods || {})) w += itemWeight(child);
  const chamber=chamberRound(item);
  if (chamber) w += unitWeight(chamber.id);
  for (const s of item.rounds || []) w += unitWeight(s.id) * (s.count || 1);
  return w;
}
// 整套装备 (Loadout) 的总重。opts.eliteStrength: 吊索和背上那两把不计, 枪套里的照算 (离线端文案 StrengthBuffElite)
export function carried(loadout, opts = {}) {
  if (!loadout?.walk) return 0;
  let w = 0;
  for (const e of loadout.walk(true, true)) {   // 没搜过的包里的东西也压在身上
    if (opts.eliteStrength && !e.grid && (e.slot === 'primary' || e.slot === 'secondary')) continue;
    w += itemWeight(e.item);
  }
  return Math.round(w * 1000) / 1000;
}
