// itemMarks.js - 物品格左下 / 右下的小图标, 照离线端 grid_layout 的 BottomLeftLayoutGroup / BottomRightLayoutGroup:
// 左下 = 护甲等级 (罗马数字) 或配件类别 (底色分基础 / 功能 / 装备, 上面是槽位种类), 右下数字上方 = 战局中找到的勾 (带出来以后在仓库里才显示)。
import { el } from './ui.js';
import { armorClass } from './gearMods.js';
const ART = './assets/frontend/iteminfo/', url = n => 'url(' + ART + n + '.png)';
const CLASS = { 1: 0, 2: 1, 3: 3, 4: 4, 5: 2, 6: 6 };   // 原图编号 armor_classes_<n>: 0 = I, 1 = II, 2 = V, 3 = III, 4 = IV, 6 = VI
const TYPE = { vital: 'vital', func: 'generic', gear: 'gear' };
const KIND = { magazine: 'magazine', muzzle: 'muzzle', barrel: 'barrel', bipod: 'bipod', charge: 'charge', gas_block: 'gasblock', handguard: 'handguard', sight_rear: 'ironsight', sight_front: 'ironsight', scope: 'sight', launcher: 'launcher', mount: 'mount',
  pistol_grip: 'pistolgrip', pistolgrip: 'pistolgrip', reciever: 'reciever', stock: 'stock', tactical: 'tactical', flashlight: 'flashlight', foregrip: 'aux' };
export function cornerMarks(it, d, value, home) {
  const out = [];
  const cls = typeof d.cls === 'number' ? armorClass(it) : 0;   // 拆掉插板就只剩软甲的等级
  if (cls > 0) { const i = el('i', 'kit-mark class'); i.style.backgroundImage = url('armor_classes_' + (CLASS[cls] ?? 0)); out.push(i); }
  else if (d.cat === 'mod' || d.cat === 'magazine') {
    const kind = KIND[(d.sub || '').replace(/^mod_/, '').replace(/_\d+$/, '')] || 'aux', i = el('i', 'kit-mark part'); i.style.backgroundImage = url('icon_mod_' + kind) + ',' + url('icon_type_mod_' + (TYPE[d.cls] || 'generic')); out.push(i);
  }
  if (home && it.foundInRaid) out.push(el('i', 'kit-mark found' + (value ? ' up' : '')));
  return out;
}
