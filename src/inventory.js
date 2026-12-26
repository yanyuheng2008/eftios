// 格子背包。转移以完整物品为单位；自动合并跨多个容器，但不会部分成交。
import { ITEMS, makeItem, SUDAK_TUDAK } from './items.js';
import { restoreItem } from './itemTree.js';
import { GRID_RULES, GRID_ZONES } from './storageData.js';
import { LEAD, typeRank } from './itemOrder.js';
import { sizeOf, areaOf as area, gunSlots, GUN_SLOTS } from './itemSize.js';
import { clash } from './gearBlocks.js';

const lockedContainers=new WeakSet();
// Grid.refit 在本格放不下的旧档条目 [{grid, entry}]；读档方用 drainRefit 挪走 (main.js 的 load)
export const REFIT_OVERFLOW=[];
// 配件在读档以后又换过 (starterKit.js 的旧枪换握把 / 弹匣): 把变大了的再摆一遍
export function resettle(stash,loadout) {
  for (const g of [...gridTree(stash),...gridTree(stash.table),...loadout.deepGrids()]) g.refit();
  return drainRefit(roomy(stash));
}
// 先找仓库的空位, 仓库满了才进整理台 (会自己加行)
export const roomy = stash => ({add:it=>stash.add(it) || stash.table.add(it)});
export function drainRefit(target) {
  let n=0;
  for (const {grid,entry} of REFIT_OVERFLOW.splice(0)) {
    const i=grid.items.indexOf(entry);
    if (i<0 || !target) continue;
    grid.items.splice(i,1);
    if (target.add(entry.item)) n++; else grid.items.splice(i,0,entry);
  }
  return n;
}
// 一个容器实例只持有一份内部网格。预览不创建存档字段，穿戴栏直接引用这份网格。
export function containerGrid(item, attach=true) {
  const d=ITEMS[item?.id];
  if (!d?.gw) return null;
  if (item.contents instanceof Grid) return item.contents;
  const label=d.cat==='rig'?'胸挂':d.cat==='backpack'?'背包':d.name;
  const old=!!item.contents, grid=old ? Grid.from(item.contents) : new Grid(d.gw,d.gh,label,d.parts);
  grid.ownerId=item.id;
  if (old) grid.evict();
  if (lockedContainers.has(item)) grid.sealed=true;
  if (attach) item.contents=grid;
  return grid;
}

// 路径只含容器实例，不依赖重启后可能重复的 uid，也不往 JSON 写父指针。
// 默认跳过没搜出来的物品；all = 连它们一起走（负重、撤离结算用，界面和取用不能用）。
export function* walkGrid(grid,path=[],ordered=false,all=false) {
  const entries=ordered ? grid.items.slice().sort((a,b)=>a.y-b.y || a.x-b.x) : grid.items;
  for (const entry of entries) {
    const {item}=entry;
    if (!all && grid.hidden(item)) continue;
    yield {item,grid,entry,path,locked:!!grid.sealed || entry.pinLock==='lock'};
    if (item.contents) yield* walkGrid(item.contents,[...path,item],ordered,all);
  }
}
export function* gridTree(grid) {
  yield grid;
  for (const {item} of grid.items) if (item.contents && !grid.hidden(item)) yield* gridTree(item.contents);
}
export function encloses(item,grid) {
  if (!item?.contents) return false;
  for (const g of gridTree(item.contents)) if (g===grid) return true;
  return false;
}
export function sealContents(item,locked) {
  if (!ITEMS[item?.id]?.gw) return;
  // 尚未打开过的空箱也必须继承外层锁；解锁后不改变任何坐标。
  if (locked) lockedContainers.add(item); else lockedContainers.delete(item);
  if (!item.contents) return;
  item.contents.sealed=locked;
  for (const row of item.contents.items) sealContents(row.item,locked || row.pinLock==='lock');
}
export function canDiscard(item) { return !item?.contents?.items.length; }
// 没搜完的容器。搜索进度跟着这份网格走：连同内容换到身上、放进别的容器或丢在地上，都仍是没搜过的。
export const unsearched = grid => !!grid?.search && !grid.search.done;

// 按分块选允许/排除表；没有匹配模板的旧装备仍用自身分格。
export function fitsRule(ownerId,item,z=0) {
  if(ownerId==='@special' && ITEMS[item.id]?.id===SUDAK_TUDAK)return true;
  const zones=GRID_ZONES[ownerId];
  if (!zones) return true;
  const rule=GRID_RULES[zones.length===1?zones[0]:zones[z]];
  if (!rule) return false;
  const keys=rule.allow || rule.deny, matches=keys.includes(item.id) || keys.includes(ITEMS[item.id]?.cat);
  return rule.allow ? matches : !matches;
}

// 不同来源的弹药/货币不能在自动整理时悄悄变更「战局中找到」标记。
export const sameStack = (a,b) => a.id === b.id && !!ITEMS[a.id].stack && !!a.foundInRaid === !!b.foundInRaid;
function partOf(item, n) {
  const part = makeItem(item.id, n);
  if (item.foundInRaid) part.foundInRaid = true;
  return part;
}

function store(grids, item, preview=false) {
  const d = ITEMS[item.id];
  if (!d || lockedContainers.has(item) || grids.some(g => g.entry(item))) return null;
  grids=grids.filter(g=>!g.shut && !encloses(item,g));
  const merges = [], placements = [];
  let left = item.count ?? 1;
  if (!Number.isSafeInteger(left) || left < 1) return null;
  // 先考虑所有现有堆叠，再找新格。规划期间不修改任何一边的数量或坐标。
  if (d.stack) for (const g of grids) {
    for (const e of g.items) {
      if (!sameStack(item,e.item) || e.pinLock==='lock' || g.hidden(e.item) || !g.permits(item,g.zone(e.x,e.y))) continue;
      const n = Math.min(left, d.stack - e.item.count);
      if (n > 0) { merges.push({g, target:e.item, n}); left -= n; }
      if (!left) break;
    }
    if (!left) break;
  }
  for (const g of grids) {
    if (!left) break;
    const occ = g.occupied();
    while (left) {
      const pos = g.findSpace(item, occ);
      if (!pos) break;
      const n = Math.min(left, d.stack || left);
      placements.push({g, pos, n}); left -= n;
      if (left) g.mark(occ, {item, ...pos});
    }
  }
  if (left) return null;
  if (preview) return placements[0]?.g || merges[0].g;
  for (const m of merges) m.target.count += m.n;
  for (const [i, {g, pos, n}] of placements.entries()) {
    const part = i ? partOf(item, n) : item;
    if (d.stack) part.count = n;
    g.items.push({item:part, ...pos});
  }
  if (!placements.length) item.count = 0;
  return placements[0]?.g || merges[0].g;
}

// 多件换装/整理可能在最后一件才失败。快照保留原对象引用（枪械状态、选中项依赖它）。
// rehearsal：只看成不成，不管结果都退回原样（拖动时的落点提示用）。
export function transaction(grids, operation, rehearsal=false) {
  const snapshots = [...new Set(grids)].map(g => [g, g.items.slice(), g.h]);
  const counts = new Map();
  for (const [, entries] of snapshots) for (const {item} of entries) {
    if (ITEMS[item.id].stack) counts.set(item, item.count);
  }
  let ok=false;
  try { ok=!!operation(); return ok; }
  finally {
    if (!ok || rehearsal) {
      for (const [g, entries, h] of snapshots) {g.items = entries; g.h = h;}
      for (const [item, count] of counts) item.count = count;
    }
  }
}

// 分格容器里不属于任何分块的空隙。
const WALL = Object.freeze({wall:true});

export class Grid {
  // parts: 原版分格 (胸挂弹匣袋等) [[x,y,w,h],...]；物品不能跨分块摆放。
  constructor(w, h, name, parts = null) {
    this.w = w; this.h = h; this.name = name; this.items = [];
    // TV-110、Strandhogg 的居中袋以半格为起点。向上对齐到原来首个可用整数格，
    // 保留旧物品的坐标和分区，同时让最后一列也能摆放。新建和读档共用。
    if (parts?.length > 1) this.parts = parts.map(([x,y,w,h])=>[Math.ceil(x),Math.ceil(y),w,h]);
  }
  zone(x, y) { return this.parts ? this.parts.findIndex(([px,py,pw,ph]) => x >= px && x < px+pw && y >= py && y < py+ph) : 0; }
  // 只在首次生成时扩展箱体，避免大件或最后一件掉落物在生成时被静默吞掉。
  static loot(w,h,name,items) {
    const grid = new Grid(w,h,name);
    for (const it of items) {
      if (grid.add(it)) continue;
      const d = ITEMS[it.id], size = sizeOf(it);
      grid.w = Math.max(grid.w, Math.min(...size));
      grid.h += Math.max(...size)*(d.stack ? Math.ceil(it.count/d.stack) : 1);
      if (!grid.add(it)) throw Error('掉落物无效：'+it.id);
      grid.h = Math.max(h,...grid.items.map(e=>e.y+grid.dims(e)[1]));
    }
    return grid;
  }
  entry(item) { return this.items.find(e => e.item === item); }
  hidden(item) { return this.search?.hidden(item) ?? false; }
  // 离线端「Cannot change the contents of an unsearched container」：一件都没搜出来的容器不能往里放东西。上锁的同样。
  get shut() { return !!this.sealed || (unsearched(this) && !this.search.index); }
  // 必须在向目标写入之前判断；例如自动合堆可能消耗整个源物品。
  canMove(item) {
    const e = this.entry(item);
    return !!e && !this.sealed && e.pinLock !== 'lock' && !this.hidden(item);
  }
  permits(item,z) { return !this.shut && z>=0 && fitsRule(this.ownerId,item,z); }
  allowsAt(item,x,y) { return !encloses(item,this) && this.permits(item,this.zone(x,y)); }
  canAdd(item) { return !!store([this], item, true); }
  get used() { return this.items.reduce((n, {item}) => n + area(item), 0); }
  get capacity() { return this.parts ? this.parts.reduce((n, p) => n + p[2]*p[3], 0) : this.w * this.h; }
  dims(e) { const [w, h] = sizeOf(e.item); return e.rot ? [h,w] : [w,h]; }
  // 换了配件变大以后还放不放得下: 坐标和朝向都不变, 新占的格子越界或有别的东西就不行 (离线端 Grid.Resize 0x319a260)
  stays(item) { const e = this.entry(item); return !e || this.fits(this.occupied(e), e.x, e.y, ...this.dims(e)); }
  mark(occ, e) {
    const [w,h] = this.dims(e);
    for (let j = e.y; j < Math.min(e.y + h, this.h); j++) occ[j].fill(e, e.x, e.x + w);
  }
  occupied(skip, skipAlso) {
    const occ = Array.from({length:this.h}, () => Array(this.w).fill(null));
    if (this.parts) for (let j = 0; j < this.h; j++) for (let i = 0; i < this.w; i++) if (this.zone(i,j) < 0) occ[j][i] = WALL;
    for (const e of this.items) if (e !== skip && e !== skipAlso) this.mark(occ, e);
    return occ;
  }
  fits(occ, x, y, w, h) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x+w > this.w || y+h > this.h) return false;
    if (this.parts) {
      const z = this.zone(x,y); if (z < 0) return false;
      const [px,py,pw,ph] = this.parts[z]; if (x+w > px+pw || y+h > py+ph) return false;
    }
    for (let j=y; j<y+h; j++) for (let i=x; i<x+w; i++) if (occ[j][i]) return false;
    return true;
  }
  findSpace(item, occ, rotations = [false, true]) {
    if (this.shut || encloses(item,this)) return null;
    for (const rot of rotations) {
      const [w,h] = this.dims({item,rot});
      for (let y=0; y<=this.h-h; y++) for (let x=0; x<=this.w-w; x++) {
        if (this.fits(occ,x,y,w,h) && this.permits(item,this.zone(x,y))) return {x,y,rot};
      }
      if (w === h) break;
    }
    return null;
  }
  add(item) { return !!store([this], item); }
  // 对调时换下来的装备先放回对方腾出的位置 (spot = 原条目的 x / y / rot)，放不下再另找空位。
  settle(item, spot=null) {
    if (spot && !this.entry(item) && this.allowsAt(item,spot.x,spot.y)) {
      const occ=this.occupied();
      for (const rot of [!!spot.rot,!spot.rot]) {
        if (!this.fits(occ,spot.x,spot.y,...this.dims({item,rot}))) continue;
        this.items.push({item,x:spot.x,y:spot.y,rot}); return true;
      }
    }
    return this.add(item);
  }
  transfer(item, target) {
    if (target === this || !this.canMove(item) || !target.add(item)) return false;
    return this.remove(item);
  }
  split(item, n, target = this) {
    if (!this.canMove(item) || !ITEMS[item.id].stack || !Number.isInteger(n) || n<=0 || n>=item.count || n>ITEMS[item.id].stack) return false;
    if (target === this) {
      // 同容器内要创建独立堆，而非立即合并回原堆。
      const pos = this.findSpace(item, this.occupied());
      if (!pos) return false;
      this.items.push({item:partOf(item,n), ...pos});
    } else {
      if (target.grids?.().includes(this) || !target.add(partOf(item,n))) return false;
    }
    item.count -= n;
    return true;
  }
  // 拆出 n 个放到指定的格子 (Ctrl 拖)。全部拆走 = 整堆搬过去, 由 place() 管
  splitTo(item, n, target, x, y, rot = false) {
    if (!this.canMove(item) || !ITEMS[item.id].stack || !Number.isInteger(n) || n<=0 || n>=item.count || target.shut) return false;
    const part = {item:partOf(item,n), x, y, rot:!!rot};
    if (!target.allowsAt(item,x,y) || !target.fits(target.occupied(),x,y,...target.dims(part))) return false;
    target.items.push(part); item.count -= n; return true;
  }
  // 触屏点空格：从所点位置左上角放入；靠边（或分块边）时向内贴齐，不覆盖已有物品。
  place(item, from, x, y, rots = null) {
    const e = from.entry(item);
    if (!from.canMove(item) || (from !== this && this.entry(item)) || x < 0 || y < 0 || x >= this.w || y >= this.h) return false;
    if (!this.allowsAt(item,x,y)) return false;
    const z = this.zone(x,y);
    const [bx,by,bw,bh] = this.parts ? this.parts[z] : [0,0,this.w,this.h];
    const occ = this.occupied(e);
    for (const rot of rots || [e.rot, !e.rot]) {
      const [w,h] = this.dims({item,rot}), left = Math.max(bx, Math.min(x, bx+bw-w)), top = Math.max(by, Math.min(y, by+bh-h));
      if (!this.fits(occ, left, top, w, h)) continue;
      if (from === this) Object.assign(e,{x:left, y:top, rot});
      else {
        if (!from.remove(item)) return false;
        this.items.push({item, x:left, y:top, rot});
      }
      return true;
    }
    return false;
  }
  rotate(item) {
    const e = this.entry(item);
    if (!this.canMove(item) || sizeOf(item)[0] === sizeOf(item)[1]) return false;
    const rot = !e.rot, [w,h] = this.dims({item,rot}), occ = this.occupied(e);
    const x = Math.min(e.x, this.w-w), y = Math.min(e.y, this.h-h);
    const pos = this.fits(occ,x,y,w,h) && this.allowsAt(item,x,y) ? {x,y,rot} : this.findSpace(item,occ,[rot]);
    if (!pos) return false;
    Object.assign(e,pos); return true;
  }
  // 自动整理, 照离线端 0x40b36f0: 没固定的全拿起来, 按 sortOrder() 的先后从左上角起一件件放 (先横后竖, 不合堆);
  // 放不下就退回上一件、先放这一件, 一共让五次; 还放不完就整个不动。
  sort() {
    if (this.sealed || (this.search && !this.search.done)) return false;
    const list = sortOrder(this.items.filter(e => !e.pinLock).map(e => e.item));
    return transaction([this], () => {
      this.items = this.items.filter(e => e.pinLock); const placed = []; let tries = 5;
      const put = item => { const at = this.findSpace(item, this.occupied()); if (at) { const e = {item, ...at}; this.items.push(e); placed.push(e); } return !!at; };
      while (list.length && tries > 0) {
        const item = list.shift();
        while (!put(item)) { tries--; const last = placed.pop(); if (!last) { list.unshift(item); return false; } this.items.splice(this.items.indexOf(last), 1); list.unshift(last.item); }
      }
      return !list.length;
    });
  }
  remove(item) {
    if (!this.canMove(item)) return false;
    this.items.splice(this.items.findIndex(e => e.item === item), 1);
    return true;
  }
  countOf(id) { let n = 0; for (const e of this.items) if (!this.hidden(e.item) && e.item.id === id) n += e.item.count || 1; return n; }
  takeAmmo(type, n, rounds) { // 从容器拿 n 发某口径子弹
    if (this.sealed || !Number.isSafeInteger(n) || n<1) return 0;
    let got=0;
    for (const e of this.items.slice()) {
      const d=ITEMS[e.item.id];
      if (d.cat!=='ammo' || d.type!==type || e.pinLock==='lock' || this.hidden(e.item)) continue;
      const mv=Math.min(n-got,e.item.count);
      if (rounds) rounds.push(partOf(e.item,mv));
      e.item.count-=mv;got+=mv;
      if (!e.item.count) this.remove(e.item);
      if (got>=n) break;
    }
    return got;
  }
  toJSON() { const o = { w: this.w, h: this.h, name: this.name, items: this.items }; if (this.parts) o.parts = this.parts; return o; }
  restore(entries) {
    this.items=entries || [];
    for (const {item,pinLock} of this.items) {
      restoreItem(item);
      if (item.contents) containerGrid(item);
      if (pinLock==='lock') sealContents(item,true);
    }
    return this.refit();
  }
  // 物品库尺寸 / 堆叠按 PC 离线端改过 (tools/apply_offline_items.py)：旧档里出界、压到别的物品或超出堆叠上限的条目
  // 在本格重新摆放 (超堆的拆成几堆)；本格放不下的留在原坐标并记进 REFIT_OVERFLOW，由读档方 (main.js) 挪到整理台。
  refit() {
    const occ=Array.from({length:this.h}, () => Array(this.w).fill(null)), bad=[];
    if (this.parts) for (let j=0; j<this.h; j++) for (let i=0; i<this.w; i++) if (this.zone(i,j)<0) occ[j][i]=WALL;
    // 固定 / 锁定的先占住原位, 别的让它
    for (const e of [...this.items].sort((a,b)=>!!b.pinLock-!!a.pinLock)) {
      const d=ITEMS[e.item.id], [w,h]=d ? this.dims(e) : [1,1];
      if (!d || (d.stack && e.item.count>d.stack) || !this.fits(occ,e.x,e.y,w,h)) bad.push(e); else this.mark(occ,e);
    }
    if (!bad.length) return this;
    this.items=this.items.filter(e=>!bad.includes(e));
    const big=e=>ITEMS[e.item.id] ? area(e.item) : 0;bad.sort((a,b)=>!!b.pinLock-!!a.pinLock || big(b)-big(a));   // 固定过的、大件先找地方 (2026-12-22 枪的格数照离线端以后, 旧档的枪大多要挪)
    for (const e of bad) {
      if (ITEMS[e.item.id] && this.add(e.item)) {
        const moved=this.entry(e.item); if (moved && e.pinLock) moved.pinLock=e.pinLock;
        continue;
      }
      this.items.push(e); REFIT_OVERFLOW.push({grid:this,entry:e});
    }
    return this;
  }
  // 旧档里放进了不该放的地方的东西 (准入表后来才照离线端核对过)：先留在原位，读档方用 drainRefit 挪到整理台
  evict() {
    for (const e of this.items) if (!fitsRule(this.ownerId,e.item,this.zone(e.x,e.y)) && !REFIT_OVERFLOW.some(r=>r.entry===e)) REFIT_OVERFLOW.push({grid:this,entry:e});
    return this;
  }
  // 换一种格子 (口袋、安全箱改大小)：原坐标放得下就不动，放不下另找空位，再不行记进 REFIT_OVERFLOW
  reseat(entries) {
    for (const e of entries) {
      const mine=this.allowsAt(e.item,e.x,e.y) && this.fits(this.occupied(),e.x,e.y,...this.dims(e));
      if (mine) this.items.push(e);
      else if (this.add(e.item)) { const moved=this.entry(e.item); if (moved && e.pinLock) moved.pinLock=e.pinLock; }
      else REFIT_OVERFLOW.push({grid:this,entry:e});
    }
    for (const r of REFIT_OVERFLOW) if (r.grid===this && !this.items.includes(r.entry)) this.items.push(r.entry);
    return this;
  }
  static from(o) { return new Grid(o.w,o.h,o.name,o.parts).restore(o.items); }
}

// 特殊装备槽：一槽一件，不管这件有多大 (离线端是 Slot 不是 Grid，1×3 的 Surv12 也只占一个槽)
export class SlotGrid extends Grid {
  constructor(n,name) { super(n,1,name,Array.from({length:n},(_,i)=>[i,0,1,1])); this.single=true; }
  dims() { return [1,1]; }
  stays() { return true; }
  get used() { return this.items.length; }
  rotate() { return false; }
}

// 身上固定的格子，照离线端模板：口袋 PMC = Unheard 版 65e080be269cbd5c5005e529，Scav / 人机 = 557ffd194bdc2d28148b457f；安全箱 = Gamma 665ee77ccf2d642e98220bca
export const POCKETS={pmc:[[0,0,1,1],[1,0,1,2],[2,0,1,2],[3,0,1,1]], scav:[[0,0,1,1],[1,0,1,1],[2,0,1,1],[3,0,1,1]]};
export const SECURE=[3,3];
const owned=(g,id)=>{ g.ownerId=id; return g; };
export const pocketGrid=(kind='pmc')=>owned(new Grid(4,kind==='pmc'?2:1,'口袋',POCKETS[kind]),'@pockets');
const secureGrid=(w=0,h=0)=>owned(new Grid(Math.max(w,SECURE[0]),Math.max(h,SECURE[1]),'安全箱'),'@secure');
const specialGrid=()=>owned(new SlotGrid(3,'特殊装备栏'),'@special');
const entriesOf=o=>{ if (!o) return []; const g=Grid.from(o); for (let i=REFIT_OVERFLOW.length;i--;) if (REFIT_OVERFLOW[i].grid===g) REFIT_OVERFLOW.splice(i,1); return g.items; };   // 临时格子记下的「放不下」不算，由新格子重新判

// 两格里的两件对调：各去对方腾出的位置，放不下就在那一格里另找空位；有一边不行就都不动。
export function exchange(from, item, to, other, rehearsal=false) {
  if (item===other || !from?.canMove(item) || !to?.canMove(other)) return false;
  const a={...from.entry(item)}, b={...to.entry(other)};
  return transaction([from,to],()=>from.remove(item) && to.remove(other) &&
    to.settle(item,b) && !encloses(other,from) && from.settle(other,a),rehearsal);
}

// 整理的先后, 离线端 0x40bbce0: 弹药箱 / 弹药 / 手雷 / 弹匣 / 医疗 / 配件 / 枪 按固定次序排前面; 其余按类别分组, 平均占格少的组在前; 同一类里按模板编号, 狗牌再按等级
export function sortOrder(items) {
  const rows = items.map((item, i) => ({ item, i, r: typeRank(ITEMS[item.id]), t: String(ITEMS[item.id].id ?? item.id) }));
  rows.sort((a, b) => a.r-b.r || (a.t < b.t ? -1 : a.t > b.t ? 1 : 0) || (a.item.dogtag?.level||0)-(b.item.dogtag?.level||0) || a.i-b.i);
  const groups = new Map(); for (const row of rows) if (row.r >= LEAD) (groups.get(row.r) || groups.set(row.r, []).get(row.r)).push(row);
  const mean = g => g.reduce((n, r) => n+area(r.item), 0)/g.length;
  return [...rows.filter(r => r.r < LEAD), ...[...groups.values()].sort((a, b) => mean(a)-mean(b)).flat()].map(r => r.item);
}
export const bySize = (a,b) => area(b)-area(a) || ITEMS[a.id].cat.localeCompare(ITEMS[b.id].cat) || a.id.localeCompare(b.id);
const containers = {backpack:'bpGrid', rig:'rigGrid'};

export class Loadout {
  // kind 'scav'：Scav 只有普通口袋，没有安全箱和特殊装备槽 (离线端)
  constructor(kind='pmc') {
    // headset / face / eyewear: 原版的耳机、面部、眼部装备槽 (2026-12-21 加); 旧存档没有这三个键, from() 里保持 null
    this.slots = {primary:null, secondary:null, holster:null, armor:null, helmet:null, backpack:null, rig:null, headset:null, face:null, eyewear:null, scabbard:null};   // primary / secondary / holster: 三个枪槽 (itemSize.js), scabbard: 刀鞘 (melee.js)
    this.pockets = pocketGrid(kind); this.secure = kind==='scav' ? null : secureGrid(); this.special = kind==='scav' ? null : specialGrid();
    this.rigGrid = null; this.bpGrid = null; this.quick = [null,null,null];
  }
  grids() { return [this.pockets, this.rigGrid, this.bpGrid, this.secure, this.special].filter(Boolean); }
  // 不随装备走的格子 (口袋、安全箱、特殊装备槽)
  body() { return [this.pockets, this.secure, this.special].filter(Boolean); }
  // all：连没搜出来的一起走 (负重)
  *walk(inside=true, all=false) {
    for (const [slot,item] of Object.entries(this.slots)) {
      if (!item) continue;
      yield {item,slot,grid:null,path:[],locked:false};
      if (inside && item.contents) yield* walkGrid(item.contents,[item],true,all);
    }
    if (inside) for (const g of this.body()) yield* walkGrid(g,[],true,all);
  }
  // 战局结束：带出来的包不管搜没搜完，里面的东西都算带出来了 (仓库里没有搜索，留着标记会看不见也拿不出)。
  reveal() {
    for (const {item} of this.walk(true,true)) if (item.contents) delete item.contents.search;
    for (const g of this.grids()) delete g.search;
  }
  *deepGrids() { for (const g of this.grids()) yield* gridTree(g); }
  // 战局结算只转交根物品；装备内的网格已由其所有者携带，不应再次发放。
  rootItems() {
    return [...Object.values(this.slots).filter(Boolean),
      ...this.body().flatMap(g=>g.items.map(e=>e.item))];
  }
  add(item) { return Object.values(this.slots).includes(item) ? null : store(this.grids(),item); }
  remove(item) {
    for (const g of this.deepGrids()) if (g.remove(item)) return true;
    const slot = Object.keys(this.slots).find(k => this.slots[k] === item);
    if (!slot || !item || this[containers[slot]]?.items.length) return false;
    if (containers[slot]) this[containers[slot]] = null;
    this.slots[slot] = null; return true;
  }
  // 身上的枪, 按 吊索 / 背部 / 枪套 的次序
  get guns() { return GUN_SLOTS.map(slot=>this.slots[slot]).filter(Boolean); }
  slotFor(item) {
    const d = ITEMS[item.id];
    if (d.cat === 'weapon') return d.holster ? 'holster' : this.slots.primary && !this.slots.secondary ? 'secondary' : 'primary';
    if (d.cat === 'knife') return 'scabbard';
    return ['armor','helmet','backpack','rig','headset','face','eyewear'].includes(d.cat) ? d.cat : null;
  }
  // want: 拖到指定槽时优先用它 (长枪可选吊索 / 背部)，否则按物品类别自动选
  // rehearsal：只试不改，给拖动时的落点提示用
  equip(item, source = null, want = null, rehearsal = false) {
    const auto = this.slotFor(item), d = ITEMS[item.id];
    const slot = want && (want === auto || gunSlots(item).includes(want)) ? want : auto;
    if (want && slot !== want && d.cat === 'weapon') return false;   // 手枪只进枪套, 长枪不进枪套 (离线端)
    if (!slot || Object.values(this.slots).includes(item)) return false;
    const grids = this.grids(), from = source || [...this.deepGrids()].find(g => g.entry(item));
    const outside = from && !grids.includes(from) ? from : null;
    if (outside && grids.some(g => g.entry(item))) return false;
    // 明确从对方穿戴栏拖到指定栏是原位交换。菜单/双击没指定目标栏，
    // 仍按普通换装处理，允许把换下的装备收回背包。
    const wornSwap=!!(want && from?.worn);
    if (wornSwap && slot!==want) return false;
    return this.changeGear(slot, item, from, outside, rehearsal, wornSwap);
  }
  unequip(slot, destination = null) {
    const item = this.slots[slot];
    if (!item || (destination && (encloses(item,destination) || this.grids().includes(destination)))) return null;
    return this.changeGear(slot, null, null, destination) ? item : null;
  }
  // 整件脱下，胸挂 / 背包连同里面的东西 (丢在地上用)。remove 仍只取空的，别的地方靠它不丢东西。
  detach(slot) {
    const item=this.slots[slot], key=containers[slot];
    if (!item) return null;
    if (key) { item.contents=this[key]; this[key]=null; }
    this.slots[slot]=null; return item;
  }
  // 新旧两件都是连同内容整个走 (离线端没有「先清空」的限制)；没搜过的内容不会因此变成搜过的。
  changeGear(slot, next, from, outside, rehearsal = false, wornSwap = false) {
    const old=this.slots[slot], key=containers[slot], previous=key && this[key];
    if (clash(this.slots,slot,next)) return false;   // 防弹胸挂和护甲不能同穿 (gearBlocks.js)
    if (from && !from.canMove(next)) return false;
    const spot=from && {...from.entry(next)};
    const replacement=key && next ? containerGrid(next,false) : null;
    const carry=this.grids().filter(g=>g!==previous);
    if (replacement) carry.unshift(replacement);
    const ok=transaction([from,outside,...carry].filter(Boolean),()=>{
      if (from && !from.remove(next)) return false;
      if (!old) return true;
      // 新旧背包各自保留原坐标、分区和内容；先取新包，旧包优先放进它腾出的位置。
      if (outside && !encloses(old,outside) && outside.settle(old,spot)) return true;
      if (wornSwap || (outside && !next)) return false;
      if (from && carry.includes(from) && from.settle(old,spot)) return true;
      return !!store(carry,old);
    },rehearsal);
    if (!ok || rehearsal) return ok;
    this.slots[slot]=next;
    if (key) {
      this[key]=replacement;
      if (next) next.contents=replacement;
    }
    return true;
  }
  allItems() { return Array.from(this.walk(),e=>e.item); }
  ammoCount(type) {
    let n=0;
    for (const g of this.deepGrids()) for (const {item} of g.items) {
      const d=ITEMS[item.id];
      if (d.cat==='ammo' && d.type===type && g.canMove(item)) n+=item.count;
    }
    return n;
  }
  takeAmmo(type,n,rounds) {
    let got=0;
    for (const g of this.deepGrids()) { got+=g.takeAmmo(type,n-got,rounds); if (got>=n) break; }
    return got;
  }
  toJSON() {
    // v1 仍只在 bpGrid/rigGrid 落盘一次；未穿戴时网格随物品保存在 contents。
    const slots={...this.slots};
    for (const slot of Object.keys(containers)) if (slots[slot]) {
      const {contents,...item}=slots[slot]; slots[slot]=item;
    }
    return {slots,pockets:this.pockets,secure:this.secure,special:this.special,rigGrid:this.rigGrid,bpGrid:this.bpGrid,quick:this.quick};
  }
  static from(o) {
    const l=new Loadout(); if (!o) return l;
    Object.assign(l.slots,o.slots);
    for (const item of Object.values(l.slots)) if (item) restoreItem(item);
    // 旧档的口袋是一整条 4×1、安全箱是 2×2，换成现在的格子，里面的东西一件不丢
    l.pockets.reseat(entriesOf(o.pockets)); l.secure=secureGrid(o.secure?.w,o.secure?.h).reseat(entriesOf(o.secure)); l.special.reseat(entriesOf(o.special)); l.quick=o.quick || l.quick;
    for (const [slot,key] of Object.entries(containers)) {
      const item=l.slots[slot]; if (!item) continue;
      if (o[key]) item.contents=o[key];
      l[key]=containerGrid(item);
    }
    l.reshape(); l.rack(); l.unclash(); return l;
  }
  // 旧档里防弹胸挂和护甲一起穿着: 护甲退回仓库 (REFIT_OVERFLOW)，胸挂连同里面的东西不动。evicted 只给 main.js 提示用, 不进存档
  unclash() {
    for (const [slot,item] of Object.entries(this.slots)) {
      const hit=clash(this.slots,slot,item); if (!hit || !ITEMS[hit.by.id].blocks?.includes(slot)) continue;
      this.slots[slot]=null; (this.evicted||=[]).push(item);
      const g=new Grid(1,1,'护甲'), entry={item,x:0,y:0,rot:false}; g.items.push(entry); REFIT_OVERFLOW.push({grid:g,entry});
    }
  }
  // 旧档没有枪套槽, 手枪放在 secondary (更早的还有放在 primary 的): 挪进枪套; 枪套里已经有一把就进随身 / 仓库 (REFIT_OVERFLOW)。长枪不动
  rack() {
    const s=this.slots;
    for (const slot of ['secondary','primary']) {
      const gun=s[slot]; if (!gun || !ITEMS[gun.id]?.holster) continue;
      s[slot]=null; if (!s.holster) { s.holster=gun; continue; }
      if (store(this.grids(),gun)) continue;
      const g=new Grid(1,1,'枪套'), entry={item:gun,x:0,y:0,rot:false}; g.items.push(entry); REFIT_OVERFLOW.push({grid:g,entry});
    }
  }
  // 旧存档的胸挂是压扁的一列 (如 1×16)。物品库改成原版分格后按新形状重排；放不下就保留旧格子。
  reshape() {
    for (const [slot, key] of Object.entries(containers)) {
      const d = ITEMS[this.slots[slot]?.id], old = this[key];
      if (!d || !old) continue;
      const g = new Grid(d.gw, d.gh, old.name, d.parts); g.ownerId=this.slots[slot].id;
      if (old.w === g.w && old.h === g.h && JSON.stringify(old.parts) === JSON.stringify(g.parts)) continue;
      // 只扩容的旧档保留每个坐标和拆分的堆；重排失败则连已合并的数量也回滚。
      if (!g.parts && !old.parts && g.w>=old.w && g.h>=old.h) g.items=old.items;
      else if (!transaction([old,g],()=>old.items.map(e=>e.item).sort(bySize).every(it=>store([g],it)))) continue;
      this.slots[slot].contents=this[key]=g;
    }
  }
}
