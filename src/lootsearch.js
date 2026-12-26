// 战局内按物品对象（同类的两叠也独立）计时。只在面板可见时推进，不写入存档。
import { ITEMS, CONTAINER_LOOT } from './items.js';

// 本地平衡值，单位秒。物品表的 searchSeconds 可逐项覆盖；药品的 time 是使用时长。
const SECONDS = { money:.72, ammo:.88, key:1.18, food:1.05, med:1.16, barter:1.24,
  weapon:1.55, helmet:1.35, armor:1.55, rig:1.45, backpack:1.4 };

export function searchSeconds(def, type) {
  if (Number.isFinite(def.searchSeconds) && def.searchSeconds > 0) return def.searchSeconds;
  const size = Math.sqrt(Math.max(1, def.w * def.h)) - 1;
  const access = CONTAINER_LOOT[type]?.time ?? 4;
  return Math.round(((SECONDS[def.cat] ?? 1.2) + .28 * size) * (.8 + .05 * access) * 100) / 100;
}

export class LootSearch {
  constructor(grid, type) {
    this.type = type;   // = 离线端模板的 SearchSound, 搜的时候放哪条声音 (searchsound.js)
    this.queue = grid.items.slice().sort((a,b) => a.y-b.y || a.x-b.x)
      .map(({item}) => ({item, seconds:searchSeconds(ITEMS[item.id], type)}));
    this.pending = new Set(this.queue.map(e => e.item));
    this.index = 0;
    this.elapsed = 0;
    this.activeSeconds = 0; // 容器打开、未暂停的实际时间；受伤只影响搜出速度。
  }
  get current() { return this.queue[this.index]; }
  get total() { return this.current?.seconds ?? 0; }
  get t() { return this.elapsed; }
  get done() { return this.index === this.queue.length; }
  get progress() { return this.done ? 1 : this.elapsed / this.current.seconds; }
  hidden(item) { return this.pending.has(item); }
  advance(seconds, delay = 1) {
    if (!Number.isFinite(seconds) || seconds <= 0 || !Number.isFinite(delay) || delay <= 0 || this.done) return;
    this.activeSeconds += seconds;
    this.elapsed += seconds / delay;
    while (!this.done && this.elapsed + 1e-9 >= this.current.seconds) {
      this.elapsed = Math.max(0, this.elapsed - this.current.seconds);
      this.pending.delete(this.current.item);
      this.index++;
    }
    if (this.done) {
      this.activeSeconds -= this.elapsed * delay;
      this.elapsed = 0;
    }
  }
}
