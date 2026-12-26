// One item instance per worn slot: appearance -> combat -> corpse. No death-time reroll.
import { ITEMS, makeItem } from './items.js';
import { renew } from './gearMods.js';
const DEFAULT = { rig:'rig_scav', backpack:'bp_berkut', helmet:'kolpak', armor:'paca', headset:'5b432b965acfc47a8774094e', face:'572b7f1624597762ae139822' };
const BY_PART = {
  Equip_rig_00:'64a5366719bab53bd203bf33', Equip_rig_02:'rig_blackrock',
  Equip_backpack_03:'656ddcf0f02d7bcea90bf395',
  Equip_helmet_01:'untar', Equip_helmet_02:'fast', Equip_helmet_03:'5a7c4850e899ef00150be885',
  Equip_helmet_04:'5c06c6a80db834001b735491', Equip_helmet_05:'5e4bfc1586f774264f7582d3',
  Equip_helmet_06:'61c18db6dfd64163ea78fbb4', Equip_helmet_07:'5ac8d6885acfc400180ae7b0',
  Equip_armor_00:'armor6b13', Equip_armor_02:'5b44d22286f774172b0c9de8'
};

const SLOTS = new Set(['helmet','armor','rig','backpack','headset','face','eyewear']);
export function botGear(supplied, character, full = false) {
  const slots = {}, extra = [];
  const put = (slot, value) => {
    const id = typeof value === 'string' ? value : value?.id;
    if (!SLOTS.has(slot) || ITEMS[id]?.cat !== slot) return;
    const item = value?.uid ? value : makeItem(id);
    slots[slot] = !value?.uid && full ? renew(item) : item;
  };
  if (Array.isArray(supplied)) {
    const seen = new Set();
    for (const item of supplied.filter(Boolean)) {
      // 同一实例只能进一次尸体。两件同款装备仍分别保留。
      if (item.uid && seen.has(item.uid)) continue;
      if (item.uid) seen.add(item.uid);
      const slot = ITEMS[item.id]?.cat;
      if (SLOTS.has(slot) && !slots[slot]) put(slot,item); else extra.push(item);
    }
  } else if (supplied) {
    for (const [slot,item] of Object.entries(supplied)) put(slot,item);
  } else for (const part of character?.parts || []) {
    const meta = character.lib.meta.meshes[part], slot = meta?.slot;
    if (slot && !slots[slot]) put(slot,meta.item || BY_PART[part] || DEFAULT[slot]);
  }
  // 常规生成由 pcLook 排除双穿。直接传入的旧配装也遵守玩家装备栏互斥，
  // 保留装着物资的胸挂，身体护甲仅作为战利品留存。
  if (slots.armor && ITEMS[slots.rig?.id]?.blocks?.includes('armor')) {
    extra.push(slots.armor);
    delete slots.armor;
  }
  return { slots, items: [...Object.values(slots),...extra] };
}
