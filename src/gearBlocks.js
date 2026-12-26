// 互相挡的装备栏，照离线端 (analysis/armor_rig/REPORT.md)：带防弹的胸挂 (模板 BlocksArmorVest) 挡住身体护甲栏，两件不能同时穿，先穿哪件都一样。
// 物品库的 blocks 由 tools/apply_offline_items.py 从模板写进来。
import { ITEMS } from './items.js';
import { clashParts, clashText } from './gearMods.js';

const TITLES={armor:'身体护甲',eyewear:'眼部装备'};
const blocks=item=>ITEMS[item?.id]?.blocks || [];
// worn = {栏: 身上那件}。item 穿进 slot 会不会冲突：不会返回 null，会就返回 {by: 冲突的那件, at: 它在哪一栏, why: 官方提示}
export function clash(worn,slot,item) {
  if (!item) return null;
  for (const [at,by] of Object.entries(worn)) if (by && at!==slot && by!==item && blocks(by).includes(slot)) return {by,at,why:ITEMS[by.id].name+' 挡住了这个栏位'};   // Inventory Errors/Slot is blocked
  for (const at of blocks(item)) if (at!==slot && worn[at] && worn[at]!==item) return {by:worn[at],at,why:'栏位冲突 '+(TITLES[at] || at)};   // Inventory Errors/Conflicting slot
  for (const [at,by] of Object.entries(worn)) { const hit=by && at!==slot && by!==item && clashParts(item,by); if (hit) return {by,at,why:clashText(hit)}; }   // 头盔上的附件和耳机、面罩 (模板 ConflictingItems)
  return null;
}
