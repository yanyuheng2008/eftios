import { rollKit } from './botkit.js';
import { Loadout } from './inventory.js';
import { makeItem, pickWeighted } from './items.js';
import { capacity, markRaid, nextRound } from './itemTree.js';
import { rollKnife } from './melee.js';
import { fenceRules } from './progression.js';
import { fullMags } from './starterKit.js';

// 只有配装表下载失败时才用旧版出厂枪，照样装满并配同种弹匣。
function fallback(rng) {
  const id = pickWeighted([['ak74n', 3], ['akm', 3], ['mp5', 3], ['mp153', 3], ['pm', 4], ['mosin', 2]], rng);
  const gun = makeItem(id);
  gun.loaded = capacity(gun);
  return { gun, spares: fullMags(id, nextRound(gun).id, 2) };
}

// 大弹匣可能占 1×3 或 2×2，普通 Scav 胸挂也放不下。先试已有空间，再按需补收纳。
function pack(loadout, item) {
  if (loadout.add(item)) return;
  if (!loadout.slots.rig && loadout.equip(makeItem('rig_scav')) && loadout.add(item)) return;
  if (!loadout.slots.backpack && loadout.equip(makeItem('bp_berkut'))) loadout.add(item);
}

export function scavLoadout(career, rng = Math.random) {
  // 与普通 Scav 共用 assault 的枪种、装配、弹种和备弹权重，单独掷骰，不消耗地图 Bot 预载队列。
  const kit = rollKit('assault', rng) || fallback(rng);
  const l = new Loadout('scav');
  l.equip(kit.gun);
  if (kit.holster) l.equip(kit.holster);
  const chance = fenceRules(career).ScavEquipmentSpawnChanceModifier / 100;
  if (rng() < .6 + chance) l.equip(makeItem('rig_scav'));
  if (rng() < .5 + chance) l.equip(makeItem('bp_berkut'));
  if (rng() < .3 + chance) l.equip(makeItem('paca'));

  // 用抽到的实际弹匣和子弹，不按出厂装配重造。内置弹仓已给的散弹计入原有 40 发。
  const ammo = nextRound(kit.gun).id;
  let loose = 40;
  for (const spare of kit.spares) {
    if (spare.id === ammo) loose -= spare.count;
    pack(l, spare);
  }
  if (loose > 0) pack(l, makeItem(ammo, loose));
  pack(l, makeItem('bandage'));
  if (rng() < .5) l.add(makeItem('ai2'));
  if (rng() < .5) l.add(makeItem('water'));
  const knife = rollKnife({}, rng);
  if (knife) l.slots.scabbard = makeItem(knife);
  for (const item of l.allItems()) markRaid(item);
  return l;
}
