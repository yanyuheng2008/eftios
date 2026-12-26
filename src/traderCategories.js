// traderCategories.js - 商人货架右边那条分类和货物排列顺序 (离线端 HandbookFilterPanel)。图标用离线端同一套分类图标。
export const CATEGORIES = [
  ['weapon', '武器', 'resources.assets_5620'], ['mod', '武器配件', 'resources.assets_5020'], ['magazine', '弹匣', 'resources.assets_4917'], ['ammo', '弹药', 'resources.assets_5428'],
  ['gear', '装备', 'resources.assets_5728'], ['med', '医疗', 'resources.assets_4774'], ['food', '食物饮料', 'resources.assets_5597'], ['barter', '交换物品', 'resources.assets_5795'],
  ['case', '收纳箱', 'resources.assets_4483'], ['knife', '近战武器', 'resources.assets_5439'], ['grenade', '投掷物', 'resources.assets_4364'], ['key', '钥匙', 'resources.assets_5586'], ['money', '货币', 'resources.assets_4793']];
const GEAR = new Set(['armor', 'helmet', 'rig', 'backpack', 'headset', 'face', 'eyewear']);
export const categoryOf = d => GEAR.has(d.cat) ? 'gear' : d.cat === 'ammobox' ? 'ammo' : d.cat;   // 弹药包和弹药一类
// 离线端的排法 (0x40bbce0): 先排 弹药 → 手雷 → 弹匣 → 医疗 → 配件 → 整枪 (各按子类名、模板编号), 其余按子类分组, 平均占格少的组在前; 价格和名字不参与
const FIRST = ['ammo', 'grenade', 'magazine', 'med', 'mod', 'weapon'];
export function shelfOrder(rows, items) {
  const area = new Map(), group = d => d.cat + '/' + (d.sub || '');
  for (const q of rows) { const d = items[q.key], g = group(d), a = area.get(g) || [0, 0]; a[0] += d.w * d.h; a[1]++; area.set(g, a); }
  const key = q => { const d = items[q.key], i = FIRST.indexOf(d.cat), g = group(d), a = area.get(g); return { q, i: i < 0 ? 9 : i, a: i < 0 ? a[0] / a[1] : 0, g, id: d.id }; };
  return rows.map(key).sort((a, b) => a.i - b.i || a.a - b.a || (a.g < b.g ? -1 : a.g > b.g ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map(k => k.q);
}
