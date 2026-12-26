// 地上的胸挂 / 背包。离线端丢下再捡起来都是连同内容整个走；身上那一栏空着就直接穿上，
// 已经穿着一件时打开搜刮界面，右栏是「地面」这一小块：可以翻看、整个对调，或把东西倒来倒去。关窗时才落回场景。
import { ITEMS } from './items.js';
import { SortingTable } from './stash.js';

const BAGS = ['rig','backpack'];
// 会连同内容搬动的穿戴容器，返回它的装备栏；别的物品返回 null
export const bagSlot = item => { const cat=ITEMS[item?.id]?.cat; return BAGS.includes(cat) ? cat : null; };

// 地面没有大小：7 列起，放不下就往下长（与整理台同一套）
export class GroundSpot extends SortingTable {
  constructor(item) { super(); this.name='地面'; this.origin=item; this.add(item); }
  get taken() { return !this.entry(this.origin); }
  // 换下来或倒出来、要留在地上的东西
  get left() { return this.items.map(e=>e.item).filter(it=>it!==this.origin); }
}
