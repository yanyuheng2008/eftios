// magcheck.js - 战局里哪些弹匣「知道还剩几发」(离线端 StrictCheckMagazine / CheckedMagazines, 见 analysis/hud_offline/NOTES.md)。
// 进局时身上的都算检查过; 捡来的、打过枪的、换下来的都不知道, 要在手上或背包里检查一遍。战局外没有这回事, 一律写准数。
import { ITEMS } from './items.js';
import { capacity, feed } from './itemTree.js';
import { MD, magLevel, gridText } from './malfunction.js';

export class MagCheck {
  constructor({ skill = () => 0, speed = () => 1, owned = () => false } = {}) { this.known = new Map(); this.skill = skill; this.speed = speed; this.owned = owned; }   // known: 弹匣物品 → 检查时的档位
  level(mag) { return magLevel(this.skill(), mag); }
  mark(mag) { if (mag) this.known.set(mag, this.level(mag)); }
  forget(mag) { if (mag) this.known.delete(mag); }
  start(loadout) { for (const it of loadout.allItems()) if (capacity(it)) this.mark(feed(it)); }
  checked(it) { return this.known.has(feed(it)) || !!this.owned(it); }   // owned: 弹匣训练精英, 放进自己包里就看清了
  text(it) { const m = feed(it), n = it.loaded || 0; return gridText(n, capacity(it), Math.max(this.level(m), this.known.get(m) || 0), this.checked(it), m !== it); }
  // 背包里检查一个弹匣要几秒: BaseCheckTime 3 × (1 + 弹匣系数) × 弹匣训练
  seconds(it) { return MD.checkTime * (1 + (MD.mags[ITEMS[feed(it)?.id]?.id]?.[2] || 0) / 100) * this.speed(); }
}
let current = null;
export const setMagCheck = v => { current = v; };
export const magCheck = () => current;
// 界面上写弹匣 / 枪的余量统一用这个
export const magAmount = it => current ? current.text(it) : (it.loaded || 0) + '/' + capacity(it);
