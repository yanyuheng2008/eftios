// 同一具尸体只在死亡时建立一次；穿戴槽和各个可搜索容器分开保存。
import { cargoSlot } from './botCargo.js';
import { ITEMS, makeItem } from './items.js';
import { Grid, containerGrid, pocketGrid } from './inventory.js';
import { markRaid } from './itemTree.js';
import { LootSearch } from './lootsearch.js';
import { knifeLocked } from './melee.js';
import { areaOf, gunSlots } from './itemSize.js';
import { clash } from './gearBlocks.js';

// 角色资源只给 mesh 名和穿戴部位，没有物品模板 ID。按实际穿戴部位匹配本地物品库。
// 耳机 / 面罩 (2026-12-21 加槽): 角色网格 Equip_headset_0x / Equip_face_0x 也没有模板 ID, 先给最常见的 GSSh-01 和巴拉克拉瓦头套
const DEFAULT = { rig:'rig_scav', backpack:'bp_berkut', helmet:'kolpak', armor:'paca', headset:'5b432b965acfc47a8774094e', face:'572b7f1624597762ae139822' };
const BY_PART = {
  Equip_rig_00:'64a5366719bab53bd203bf33', Equip_rig_02:'rig_blackrock',
  Equip_backpack_03:'656ddcf0f02d7bcea90bf395',
  Equip_helmet_01:'untar', Equip_helmet_02:'fast', Equip_helmet_03:'5a7c4850e899ef00150be885',
  Equip_helmet_04:'5c06c6a80db834001b735491', Equip_helmet_05:'5e4bfc1586f774264f7582d3',
  Equip_helmet_06:'61c18db6dfd64163ea78fbb4', Equip_helmet_07:'5ac8d6885acfc400180ae7b0',
  Equip_armor_00:'armor6b13', Equip_armor_02:'5b44d22286f774172b0c9de8'
};
const SLOT_NAMES = ['primary','secondary','holster','helmet','armor','rig','backpack','headset','face','eyewear','scabbard'];
const slotFor = item => {
  const d=ITEMS[item.id];
  return d.cat==='weapon' ? gunSlots(item)[0] : d.cat==='knife' ? 'scabbard' : d.cat;
};

// 单件来源也参加 Loadout 的换装事务。分区与对应的装备在同一条记录中一起回滚。
class WornSlot extends Grid {
  constructor(slot) { super(1,1,slot); this.worn=slot; }
  get item() { return this.items[0]?.item; }
  get contents() { return this.items[0]?.contents; }
  // 刀鞘里的刀按模板 UnlootableFromSide 锁着: 看得见拿不走 (PMC 的都是, Scav 的只有大锤 / 镰刀 / 短剑)
  get locked() { return this.worn==='scabbard' && knifeLocked(this.item,this.side); }
  canMove(item) { return !this.locked && super.canMove(item); }
  remove(item) { return !this.locked && super.remove(item); }
  get packed() { return !!this.contents?.items.length; }
  // 这个槽穿得了这类装备（不管现在空不空，对调用）
  takes(item) {
    return slotFor(item)===this.worn || gunSlots(item).includes(this.worn);
  }
  // 对方身上也照同一条规矩：防弹胸挂和护甲不能同穿 (peers = 同一具尸体的全部栏)
  clash(item) { return this.peers ? clash(Object.fromEntries(Object.entries(this.peers).map(([slot,s])=>[slot,s.item])),this.worn,item) : null; }
  accepts(item) { return !this.item && this.takes(item) && !this.clash(item); }
  add(item,contents=null) {
    if (!this.accepts(item)) return false;
    const d=ITEMS[item.id];
    if (d.gw) contents=contents || containerGrid(item);
    this.items.push({item,contents,x:0,y:0,rot:false});
    return true;
  }
  settle(item) { return this.add(item); }
}

export class CorpseLoot {
  constructor(bot,items) {
    this.name=bot.name;
    this.worn=Object.fromEntries(SLOT_NAMES.map(slot=>[slot,new WornSlot(slot)]));
    for (const s of Object.values(this.worn)) s.peers=this.worn;
    this.worn.scabbard.side=bot.pmc?String(bot.side).toLowerCase():'savage';
    this.appearance={};
    this.pockets=pocketGrid('scav');
    const loose=[];
    for (const item of items) {
      const slot=slotFor(item);
      if (this.worn[slot]?.add(item)) continue;
      if (slot==='primary' && this.worn.secondary.add(item)) continue;
      loose.push(item);
    }
    // 显式掉落优先（包括首领）。穿着的耳机、面罩按 DEFAULT 生成对应物品；物品库里没有的部位只保留外观。
    for (const part of bot.char?.parts || []) {
      const slot=bot.char.lib.meta.meshes[part]?.slot;
      if (!slot) continue;
      this.appearance[slot]=part;
      if (!bot.gearSlots && this.worn[slot] && !this.worn[slot].item) {
        const id=bot.char.lib.meta.meshes[part]?.item || BY_PART[part] || DEFAULT[slot];   // 离线端穿戴网格自带物品 key (pc.json), 一一对应
        if (ITEMS[id]?.cat===slot && !this.worn[slot].add(makeItem(id)) && ITEMS[DEFAULT[slot]]) this.worn[slot].add(makeItem(DEFAULT[slot]));   // 穿不上 (防弹胸挂碰上护甲) 就换成普通的那件
      }
    }
    const {rig,backpack}=this.worn, extra=[];
    for (const item of loose) {
      const d=ITEMS[item.id];
      const source=cargoSlot(item);
      const from=source==='pockets' ? this.pockets : source ? this.worn[source]?.contents : null;
      if (from?.add(item)) continue;
      const choices=d.cat==='ammo' || d.cat==='magazine' ? [rig.contents,this.pockets,backpack.contents] :
        areaOf(item)>1 || d.cat==='barter' ? [backpack.contents,rig.contents,this.pockets] :
        [this.pockets,rig.contents,backpack.contents];
      if (!choices.some(g=>g?.add(item))) extra.push(item);
    }
    // 超尺寸掉落单列，不能扩充原胸挂分块或丢掉放不下的物品。
    if (extra.length) this.extra=Grid.loot(4,1,'随身物资',extra);
    for (const g of this.sources()) for (const {item} of g.items) markRaid(item);
    for (const g of this.grids()) g.search=new LootSearch(g,'looting_body_extended');
  }
  grids() { return [this.worn.rig.contents,this.pockets,this.worn.backpack.contents,this.extra].filter(Boolean); }
  sources() { return [...this.grids(),...Object.values(this.worn)]; }
  get empty() { return !this.sources().some(g=>g.items.length && !g.locked); }
  get searched() { return this.grids().every(g=>!g.search || g.search.done); }
  get columns() { return Math.max(6,...this.grids().map(g=>g.w+(g===this.pockets || g===this.extra?0:2))); }
  openGrids() { return this.grids().filter(g=>!g.shut); }
  freeSlot(item) {
    const s=this.worn[slotFor(item)];
    if (s?.accepts(item)) return s;
    if (ITEMS[item.id].cat==='weapon' && this.worn.secondary.accepts(item)) return this.worn.secondary;
    return null;
  }
  add(item) {
    if (this.sources().some(g=>g.entry(item))) return false;
    return this.freeSlot(item)?.add(item) || this.openGrids().some(g=>g.add(item));
  }
  // 存放穿戴中的背包/胸挂时连内容一起移动；不能塞进自己的格子。对方那一栏已有装备时用 Loadout.equip 对调。
  storeSlot(loadout,slot,target=null) {
    const item=loadout.slots[slot];
    if (!item) return false;
    const dest=target || this.freeSlot(item);
    if (!dest) return this.openGrids().some(g=>loadout.unequip(slot,g));
    const key=slot==='rig'?'rigGrid':slot==='backpack'?'bpGrid':null;
    if (!dest.add(item,key?loadout[key]:null)) return false;
    if (key) loadout[key]=null;
    loadout.slots[slot]=null;
    return true;
  }
  takeAll(loadout) {
    let taken=0, left=0;
    // 批量拿只拿已搜出的散件和空下来的胸挂 / 背包；装着东西的整包要单独拿（拖动、双击、菜单）。
    for (const g of this.sources()) for (const {item} of g.items.slice()) {
      if (g.hidden(item) || g.packed || g.locked) continue;
      if (g.transfer(item,loadout)) taken++;
      else left++;
    }
    return {taken,left};
  }
}
