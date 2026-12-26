// interactions.js - 走近门 / 容器 / 尸体 / 地上物品 / 任务点 / 开关时菜单里有哪些选项 (离线端的交互菜单, 画法在 actionMenu.js)
// 文案照离线端中文 (analysis/spt/ch.json): OPENDOOR 打开门, CloseDoor 关上, Unlock 开锁, Breach 破门, LOCKEDDOOR 门已上锁, Search 搜索, Take 拿, EQUIP 装备, OPEN 打开
import { ITEMS } from './items.js';
import { bagSlot } from './groundloot.js';
import { clash } from './gearBlocks.js';
import { NO_POWER } from './switches.js';
import { doorOptions, doorName } from './doorActions.js';

export const NO_ROOM = '没有空间存放此物品';   // No free room for that item
const nameOf = id => ITEMS[id]?.name || '';
const cardOf = id => Object.values(ITEMS).find(v => v.id === id)?.name || '门禁卡';

// t = {kind, ref}; R = 战局 (raid.js) → {options: [{id, label, off 灰的, tip 点了灰的报什么}], name 准星下面那条字}
export function describe(R, t) {
  const o = t.ref, one = (id, label, name, off, tip) => ({ options: [{ id, label, ...(off ? { off, tip } : {}) }], name });
  if (t.kind === 'door') { const key = R.doorKey(o); return { options: doorOptions(o, key), name: doorName(o, key) }; }
  if (t.kind === 'container') {
    const menu=one('search','搜索',o.label),l=R.map?.lids;
    if(l?.hinged?.(o.idx)&&l.isOpen(o.idx)){
      if(o.searched && !o.items?.items?.length)menu.options.length=0;
      menu.options.push({id:'closeLid',label:'合上盖子'});
    }
    return menu;
  }
  if (t.kind === 'corpse') return one('search', '搜索', o.name);
  if (t.kind === 'loose') return { options: looseOptions(R.loadout, o.item), name: nameOf(o.item.id) };
  if (t.kind === 'quest') return one('quest', o.verb || (o.o.type === 'mark' ? '标记' : '放置'), o.label.replace(/^(标记|放置) ?/, '').replace(/^· /, ''));
  if (t.kind === 'gun') return one('man', o.tip, `${o.left} 发`);   // 固定武器 (stationary.js)
  if (t.kind === 'transit') return one('transit', '互动', o.text);   // 转移点 (transit.js): 按住 2 秒
  if (t.kind === 'exit') return one('pay', o.tip, '');   // 付费撤离点 (exitreq.js)
  if (t.kind === 'switch') {
    if (o.pass && !R.keyItem(o.pass)) {
      const tip = '需要' + cardOf(o.pass);
      return one('use', o.tip, tip, true, tip);
    }
    if (!o.door) return one('use', o.tip, '');
    const off = o.door.noPower ? NO_POWER : R.keyItem(o.door.key) ? '' : `需要${cardOf(o.door.key)}`;
    return one('swipe', '刷卡', off || cardOf(o.door.key), !!off, off);
  }
  return { options: [], name: '' };
}

// 地上的一件: 胸挂 / 背包连同内容整个穿上, 或者打开翻; 别的能穿戴的多一项「装备」
export function looseOptions(loadout, item) {
  const slot = bagSlot(item), equip = { id: 'equip', label: '装备' }, s = slot || loadout.slotFor?.(item), hit = s && clash(loadout.slots, s, item);
  if (slot) return loadout.slots[slot] ? [{ id: 'open', label: '打开' }, { ...equip, off: true, tip: '已经穿着一件，打开后可以对调' }] : hit ? [{ id: 'open', label: '打开' }, { ...equip, off: true, tip: hit.why }] : [equip, { id: 'open', label: '打开' }];
  return [{ id: 'take', label: '拿' }, ...(s && !loadout.slots[s] ? [hit ? { ...equip, off: true, tip: hit.why } : equip] : [])];
}

// 滚轮换选项: 头尾相接, 往上滚 = 上一项
export const nextPick = (i, n, up) => n > 1 ? (i + (up ? n - 1 : 1)) % n : 0;
