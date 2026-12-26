// 藏身处收纳：共享普通物品网格/装备栏和原本的物品实例。规则由 tools/build_hideout_actions.py 从项目快照生成。
import { AREA, areaLevel, hideoutState } from './hideout.js';
import { Grid, Loadout, canDiscard } from './inventory.js';
import { ITEMS } from './items.js';

let rules, pending;
export function setStationRules(r) {
  rules = { ...r, rack: { ...r.rack, filter: new Set(r.rack.filter) },
    ritual: { ...r.ritual, filter: new Set(r.ritual.filter) } };
  return rules;
}
export async function loadStationRules() {
  if (rules) return rules;
  return pending ??= fetch(new URL('../assets/hideout/actions.json', import.meta.url))
    .then(r => { if (!r.ok) throw Error('藏身处功能配置 ' + r.status); return r.json(); })
    .then(setStationRules).catch(e => { pending = null; throw e; });
}
export const stationRules = () => rules;
export const failed = error => ({ ok: false, error });
const ok = { ok: true };
const noSpace = () => failed('仓库空间不足，物品仍在原位');
export const movable = e => !e.locked && e.grid.canMove(e.item);
export const ownerOf = (p, it) => {
  for (const e of p.stash.walk()) if (e.item === it) return movable(e) ? e : null;
  return null;
};
export const FAME_LABEL = { dogtag: '狗牌', smallTrophies: '小型收藏品', bigTrophies: '大型收藏品' };
export const STAND_LABEL = {primary:'主武器',secondary:'副武器',holster:'枪套',armor:'防弹衣',helmet:'头盔',backpack:'背包',
  rig:'胸挂',headset:'耳机',face:'面罩',eyewear:'眼镜',scabbard:'刀鞘'};
export function pagesFor(p, ty) {
  const n = areaLevel(p, ty);
  if (!n || !rules) return 0;
  if (ty === AREA.WEAPON_RACK) return rules.rack.sides;
  if (ty === AREA.GEAR_RACK) return rules.stands[n - 1];
  return ty === AREA.FAME || ty === AREA.CULTIST ? 1 : 0;
}
function pageOK(p, ty, index) { return Number.isInteger(index) && index >= 0 && index < pagesFor(p, ty); }
export function fameSlots(p) {
  const i = areaLevel(p, AREA.FAME) - 1, list = [];
  if (!rules || i < 0) return list;
  const { limits, filters, special } = rules.fame;
  for (const [group, n] of Object.entries(limits[i])) for (let j = 1; j <= n; j++) {
    const id = group + j;
    list.push({ id, group, filter: special[i][id] || filters[group], item: p.hideout.display.fame[id] });
  }
  return list;
}
export function stationGrid(p, ty, index = 0) {
  if (!pageOK(p, ty, index)) return null;
  const h = hideoutState(p);
  if (ty === AREA.CULTIST) return h.ritual.grid ??= new Grid(...rules.ritual.size, '仪式圈');
  if (ty !== AREA.WEAPON_RACK) return null;
  const [w, height] = rules.rack.sizes[areaLevel(p, ty) - 1];
  const grid = h.display.racks[index] ??= new Grid(w, height, '武器架');
  // 升级保留原摆放和改装，扩容不需要把枪取下后再存一遍。
  grid.w = Math.max(w, grid.w); grid.h = Math.max(height, grid.h);
  return grid;
}
export function mannequin(p, index = 0) {
  if (!pageOK(p, AREA.GEAR_RACK, index)) return null;
  return p.hideout.display.stands[index] ??= new Loadout();
}
// 仅这两组有明确的定向消耗规则；不移除物品本身的 noPool。
const directOnly = new Set([
  '5c093ca986f7740a1867ab12',
  '679b9d4b3374fb14f40efe6d', '679b9d6390622daf9708da76', '679b9cce4e4ed4b3b40ae5c5',
  '679b9d43597ba2ed120c3d44', '679b9d55708cfcb2060b9ae3'
]);
// 放入时可逐件凑齐，确认时重新验证整组（包括读档带来的旧供品）。
export function validOfferingGroup(ritual, items, partial = false) {
  const ids = items.map(it => ITEMS[it.id]?.id);
  if (!ids.some(id => directOnly.has(id))) return true;
  if (new Set(ids).size !== ids.length || !ids.every(id => directOnly.has(id))) return false;
  return rules.ritual.directRewards.some(r => {
    const required = r.requiredItems;
    return (partial || ids.length === required.length) && ids.every(id => required.includes(id)) &&
      (r.repeatable || !ritual.used.includes(required.slice().sort().join('/')));
  });
}
export function canOffer(it) {
  const d = ITEMS[it?.id];
  return !!(rules && d && !d.quest &&
    (!d.noPool || (directOnly.has(d.id) && !d.hidden && !d.internal)) && d.cat !== 'money' && d.price > 0 &&
    rules.ritual.filter.has(d.id) && (it.count ?? 1) === 1 && canDiscard(it));
}
function destination(p, ty, index, it, slots) {
  const d = ITEMS[it?.id];
  if (!d || !pageOK(p, ty, index)) return null;
  if (ty === AREA.FAME) {
    if (!canDiscard(it) || (it.count || 1) !== 1) return null;
    const slot = (slots || fameSlots(p)).find(s => !s.item && s.filter.includes(d.id));
    return slot && { id: slot.id, label: FAME_LABEL[slot.group] };
  }
  if (ty === AREA.GEAR_RACK) {
    const stand = mannequin(p, index), slot = stand.slotFor(it);
    return slot && !stand.slots[slot] && stand.equip(it, null, slot, true) ? { id: slot, label: STAND_LABEL[slot] } : null;
  }
  const grid = stationGrid(p, ty, index);
  if (ty === AREA.WEAPON_RACK && (!rules.rack.filter.has(d.id) || d.cat !== 'weapon')) return null;
  if (ty === AREA.CULTIST && (p.hideout.ritual.job || grid.items.length >= 5 || !canOffer(it) ||
      !validOfferingGroup(p.hideout.ritual, [...grid.items.map(e => e.item), it], true))) return null;
  return grid?.canAdd(it) ? { grid, label: grid.name } : null;
}
export function candidates(p, ty, index = 0) {
  if (!pageOK(p, ty, index)) return [];
  const slots = ty === AREA.FAME ? fameSlots(p) : null, rows = [];
  for (const e of p.stash.walk()) {
    if (!movable(e)) continue;
    const dest = destination(p, ty, index, e.item, slots);
    if (dest) rows.push({ item: e.item, where: dest.label, path: e.path });
  }
  return rows;
}
export function putOnDisplay(p, ty, index, it) {
  const src = ownerOf(p, it);
  if (!src) return failed('仓库物品已移动或锁定');
  const target = destination(p, ty, index, it);
  if (!target) return failed('没有可用的位置，或物品类型不符');
  if (ty === AREA.FAME) {
    if (!src.grid.remove(it)) return failed('物品已移动');
    p.hideout.display.fame[target.id] = it;
  } else if (ty === AREA.GEAR_RACK) {
    if (!mannequin(p, index).equip(it, src.grid, target.id)) return failed('装备冲突');
  } else if (!src.grid.transfer(it, target.grid)) return failed('格子空间不足');
  return ok;
}
export function takeFromDisplay(p, ty, index, it) {
  if (!it || !pageOK(p, ty, index)) return failed('区域未开放');
  if (ty === AREA.FAME) {
    const slot = fameSlots(p).find(s => s.item === it);
    if (!slot) return failed('物品已移动');
    if (!p.stash.add(it)) return noSpace();
    delete p.hideout.display.fame[slot.id];
  } else if (ty === AREA.GEAR_RACK) {
    const stand = mannequin(p, index), slot = Object.keys(stand.slots).find(k => stand.slots[k] === it);
    if (!slot) return failed('装备已移动');
    if (!stand.unequip(slot, p.stash)) return noSpace();
  } else {
    if (ty === AREA.CULTIST && p.hideout.ritual.job) return failed('仪式已开始');
    const grid = stationGrid(p, ty, index);
    if (!grid?.canMove(it)) return failed('物品已移动');
    if (!grid.transfer(it, p.stash)) return noSpace();
  }
  return ok;
}
// 两套本来就合法的装备按整组交换；口袋、安全箱和特殊槽留在角色身上。
export function swapMannequin(p, index) {
  const stand = mannequin(p, index), player = p.loadout;
  if (!stand || !player?.slots || player === stand) return failed('装备架不可用');
  for (const field of ['slots', 'rigGrid', 'bpGrid']) [stand[field], player[field]] = [player[field], stand[field]];
  return ok;
}
