// 仓库领域逻辑。只在仓库格子上保存 pinLock，不用会在重启时重复的物品 uid 当键。
import { Grid, bySize, sameStack, transaction, containerGrid, canDiscard, walkGrid, gridTree, sealContents } from './inventory.js';
import { ITEMS } from './items.js';
import { saleRestriction, saleValue } from './saleRules.js';
import { sizeOf } from './itemSize.js';
import { loadRounds } from './workshop.js';
import { capacity, mounted } from './itemTree.js';
import { STASH_MONEY, STASH_SIZE, SORTING_VIEW } from './stashBindings.js';
import { TRADER_SOURCE } from './traderSource.js';

const MONEY = { Roubles:['rouble','₽'], Euro:['euro','€'], Dollars:['dollar','$'] };

// 模板的 isSortingTable 容器没有固定行数；首屏用 442px 遮罩和 63px 格距推得的 7×7。
export class SortingTable extends Grid {
  constructor(w=SORTING_VIEW[0],h=SORTING_VIEW[1]) { super(w,h,'整理台'); }
  remove(item) {
    if (!super.remove(item)) return false;
    if (!this.items.length) this.h=SORTING_VIEW[1];
    return true;
  }
  // 没有固定行数: 往下变大就加行
  stays(item) { const e=this.entry(item); if (e) this.h=Math.max(this.h,e.y+this.dims(e)[1]); return super.stays(item); }
  add(item) {
    if (super.add(item)) return true;
    const d=ITEMS[item.id], n=item.count??1, size=d && sizeOf(item);
    if (!d || this.entry(item) || Math.min(...size)>this.w || !Number.isSafeInteger(n) || n<1) return false;
    const old=this.h;
    this.h+=Math.max(...size)*(d.stack?Math.ceil(n/d.stack):1);
    if (!super.add(item)) {this.h=old;return false;}
    this.h=Math.max(old,...this.items.map(e=>e.y+this.dims(e)[1]));
    return true;
  }
}

export class Stash extends Grid {
  constructor(w=STASH_SIZE[0],h=STASH_SIZE[1]) {
    super(w,h,'仓库');
    this.table = new SortingTable();
  }
  static from(data) {
    const g = new Stash(data.w,data.h);
    g.restore(data.items);
    if (data.table?.items?.length) {
      g.table = new SortingTable(data.table.w,data.table.h);
      g.table.restore(data.table.items);
    }
    return g;
  }
  toJSON() {
    const data = super.toJSON();
    // 非空整理台也随每次操作落盘，防止切后台/重载丢物。空台与旧存档同构。
    if (this.table.items.length) data.table = this.table;
    return data;
  }
  setPinLock(item, mode) {
    const e = this.entry(item);
    if (!e || !['pin','lock'].includes(mode) || (e.pinLock==='lock' && mode!=='lock')) return false;
    if (e.pinLock === mode) delete e.pinLock;
    else e.pinLock = mode;
    sealContents(item,e.pinLock==='lock');
    return true;
  }
  *walk(inside=true) {
    for (const root of [this,this.table]) {
      for (const found of walkGrid(root,[],true)) {
        if (inside || !found.path.length) yield {...found,root};
      }
    }
  }
  cash() {
    const totals={rouble:0,dollar:0,euro:0};
    for (const {item} of this.walk()) if (Object.hasOwn(totals,item.id)) totals[item.id]+=item.count;
    return STASH_MONEY.map(name=>{
      const [id,symbol]=MONEY[name];
      return {id,symbol,count:totals[id]};
    });
  }
  // 整理台回收为单笔事务，前面发生的合堆也要随失败回滚。手动转移不受此限制。
  returnTable() {
    const contents = this.table.items.map(e=>e.item).sort(bySize);
    const ok = transaction([this,this.table],()=>contents.every(it=>this.table.transfer(it,this)));
    if (ok) this.table.h = SORTING_VIEW[1];
    return ok;
  }
  // 溢出战利品进入可恢复的整理台，不扩大仓库容量。
  receiveScav(items) {
    let moved=0, pending=0;
    const known=new Set(Array.from(this.walk(),e=>e.item));
    // Also tolerate older callers providing a flat allItems() list.
    for (const it of items) if (it.contents) for (const e of walkGrid(it.contents)) known.add(e.item);
    for (const it of items) {
      if (known.has(it)) continue;
      known.add(it);
      if (this.add(it)) { moved++; continue; }
      if (!this.table.add(it)) throw Error('整理台无法容纳：'+it.id);
      pending++;
    }
    return {moved,pending};
  }
  loadWeapon(item, loadout) {
    const d = ITEMS[item.id];
    if (d?.cat!=='weapon' || (item.loaded||0)>=capacity(item)) return 0;
    const owner=Array.from(this.walk()).find(e=>e.item===item);
    if (owner ? !owner.grid.canMove(item) : !loadout?.allItems().includes(item)) return 0;
    return loadRounds(item,gridTree(this));
  }
}

// 锁定物品不会被商人收走。只有实际移除成功的物品才能记账。
// 整理台「全售」= 卖给中间人：按 PC 离线端 TestTradersSettings 的 Fence buy_price_coef (70 → 收 30%)，与 trading.js 的 Fence 报价一致
const FENCE_RATE=(100-(TRADER_SOURCE.traders.fence?.loyaltyLevels?.[0]?.buy_price_coef ?? 70))/100;
export function salePrice(item, cashOut=false) {
  if(saleRestriction('fence',item))return 0;
  return Math.round(saleValue(item)*(cashOut && ['rouble','dollar','euro'].includes(item.id) ? 1 : FENCE_RATE));
}
export function sellItems(grid, items, cashOut=false) {
  let credit=0;
  for (const it of items) {
    const price=salePrice(it,cashOut);
    if (Number.isSafeInteger(price) && price>0 && canDiscard(it) && grid.remove(it)) credit+=price;
  }
  return credit;
}

// 整箱取出与全入库一样要么全部成功，要么原样保留。
export function emptyInto(grid,target) {
  if (!grid || !target || grid===target || grid.sealed) return false;
  const items=grid.items.map(e=>e.item).sort(bySize);
  return transaction([grid,...(target.grids?.() || [target])],()=>items.every(it=>grid.transfer(it,target)));
}

// 拆 n 个并进另一堆同样的 (Ctrl 拖到没满的堆上)
export function pourStack(from, item, other, n) {
  if (item===other || !from?.canMove(item) || !sameStack(item,other) || !Number.isInteger(n) || n<=0 || n>=item.count || n>ITEMS[item.id].stack-other.count) return false;
  item.count-=n; other.count+=n; return true;
}

// 只用双方原落点，不能另找空位。先保留拖拽方向，再试单件或两件旋转。
// a、b 是候选条目；同一格网要把 a 的新占位也算进 b 的可用空间。
function fitSwap(from,src,to,dst,a,b) {
  const [aw,ah]=to.dims(a), [bw,bh]=from.dims(b);
  const back=from===to ? null : from.occupied(src);
  const turnsA=aw===ah ? [a.rot] : [a.rot,!a.rot];
  const turnsB=bw===bh ? [b.rot] : [b.rot,!b.rot];
  for (const rot of turnsA) {
    a.rot=rot;
    const occ=to.occupied(src,dst);
    if (!to.fits(occ,a.x,a.y,...to.dims(a))) continue;
    if (!back) to.mark(occ,a);
    for (const otherRot of turnsB) {
      b.rot=otherRot;
      if (from.fits(back || occ,b.x,b.y,...from.dims(b))) return true;
    }
  }
  return false;
}

// UI 预览和松手执行使用同一个判定。先验算两个格子的最终几何，再同时写入。
export function dropOnItem(from, item, to, other, rot, commit=false) {
  if (item===other || !from?.canMove(item) || !to?.canMove(other) || from.worn || to.worn) return null;
  const src=from.entry(item), dst=to.entry(other);
  // 投到箱面表示「装入」。不兼容或已满时，不意外交换整箱。
  if (ITEMS[other.id].gw) {
    const inside=containerGrid(other,false);
    if (inside===from || !inside.canAdd(item)) return null;
    if (commit) {
      if (!from.transfer(item,inside)) return null;
      other.contents=inside;
    }
    return 'insert';
  }
  if (sameStack(item,other)) {
    const n = Math.min(item.count,ITEMS[item.id].stack-other.count);
    if (n<=0) return null;
    if (commit) {
      if (item.count===n && !from.remove(item)) return null;
      item.count-=n; other.count+=n;
    }
    return 'merge';
  }
  const a={item, x:dst.x, y:dst.y, rot:!!rot}, b={item:other, x:src.x, y:src.y, rot:!!dst.rot};
  if (!to.allowsAt(item,a.x,a.y) || !from.allowsAt(other,b.x,b.y)) return null;
  if (!fitSwap(from,src,to,dst,a,b)) return null;
  if (commit) {
    if (from===to) {
      Object.assign(src,a); Object.assign(dst,b); // 手动换位保留各自的固定状态
    } else {
      from.items[from.items.indexOf(src)]=b;
      to.items[to.items.indexOf(dst)]=a;
    }
  }
  return 'swap';
}

// 支持 AK-74N / ak74n、5.45×39 / 545x39、物品短名、中文和多关键词。
const normalize = s => s.normalize('NFKC').toLowerCase().replace(/[×✕]/g,'x').replace(/[\s.\-_/·]/g,'');
// 按当前使用的整枪清单检索挂点和部件名，保留专用模型的枪只读它自身的材质、骨骼名。
const slotNames={magazine:'弹匣',stock:'枪托',muzzle:'枪口',sight_rear:'照门',sight_front:'准星',
  barrel:'枪管',pistol_grip:'握把',handguard:'护木',gas_block:'导气箍',mount:'导轨',scope:'瞄具',bipod:'两脚架'};
export function componentWords(d,packs) {
  if (!packs || d.cat!=='weapon') return '';
  const mesh=packs.weapons?.meta?.meshes?.[d.model];
  const parts=(!d.offlineModel || d.useOfflineMesh===false) && mesh ? [
    ...(mesh.parts?.bones||[]).filter(k=>k.startsWith('mod_')),
    ...mesh.mats.map(k=>packs.weapons.meta.materials[k]?.base||'')
  ] : (packs.offline?.meta?.items?.[d.offlineModel]?.components||[])
      .filter(c=>c.slot).flatMap(c=>[c.slot,c.bundle?.split('/').at(-1)||'']);
  const words=parts.join('|').toLowerCase();
  return [words,...Object.entries(slotNames).filter(([s])=>words.includes(s)).map(([,cn])=>cn)].join('|');
}
export function stashQuery(input,packs=null) {
  const words = input.trim().split(/\s+/).map(normalize).filter(Boolean);
  if (!words.length) return ()=>true;
  return it=>{
    const d=ITEMS[it.id];
    const parts=packs && it.mods ? Array.from(mounted(it),part=>{
      const p=ITEMS[part.id], slot=p.sub.replace(/^mod_/,'').replace(/_\d+$/,'');
      return [p.name,p.short,p.sub,slotNames[slot],p.cat==='magazine'?'弹匣':'配件'].join('|');
    }).join('|') : componentWords(d,packs);
    const target=normalize([d.name,d.short,it.id,d.type,d.ammo,d.sub,d.types?.join('|'),parts].filter(Boolean).join('|'));
    return words.every(w=>target.includes(w));
  };
}
