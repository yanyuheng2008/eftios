import { cashTransaction } from './cashBalance.js';
// Shared operations for the local chapters. Imported templates may have a
// shorter inventory key, while the dedicated quest stash always uses tpl.
import {ITEMS,BY_ID,makeItem} from './items.js';
import {transaction,walkGrid,canDiscard} from './inventory.js';
export const templateOf=it=>ITEMS[it?.id]?.id||it?.id;
export const stored=(p,tpl)=>!!p.quests?.items?.some(a=>a.id===tpl&&Number.isSafeInteger(a.n)&&a.n>0);
export function takeStored(p,tpl){
  const row=p.quests?.items?.find(a=>a.id===tpl&&Number.isSafeInteger(a.n)&&a.n>0);
  if(!row)return false;
  p.quests.items=p.quests.items.flatMap(a=>a!==row?[a]:a.n===1?[]:[{...a,n:a.n-1}]);
  return true;
}
export function* stock(p,tpl){
  for(const g of [p.stash,p.stash?.table].filter(Boolean))for(const row of walkGrid(g)){
    if(templateOf(row.item)!==tpl||row.locked||!row.grid.canMove(row.item)||!canDiscard(row.item))continue;
    yield row;
  }
}
export const inStock=(p,tpl)=>!stock(p,tpl).next().done;
export function stockCount(p,tpl){
  let n=0;
  for(const {item} of stock(p,tpl)){
    const count=item.count??1;
    if(Number.isSafeInteger(count)&&count>0)n+=count;
  }
  return n;
}
export function spendStock(p,tpl,n=1){
  if(!Number.isSafeInteger(n)||n<1||stockCount(p,tpl)<n)return false;
  for(const {grid,item} of [...stock(p,tpl)]){
    const count=item.count??1;
    if(!Number.isSafeInteger(count)||count<1)continue;
    if(count>n){item.count=count-n;return true;}
    if(!grid.remove(item))return false;
    n-=count;
    if(!n)return true;
  }
  return false;
}
// A locked item, an equipped item, or a tool in an unfinished order is
// unavailable for payment, but still owned for replacement checks.
export function owns(p,tpl){
  if(stored(p,tpl)||onPerson(p.loadout,tpl))return true;
  const display=p.hideout?.display,match=it=>templateOf(it)===tpl;
  const gridHas=g=>{
    if(!g?.items)return false;
    for(const row of walkGrid(g,[],false,true))if(match(row.item))return true;
    return false;
  };
  if(gridHas(p.stash)||gridHas(p.stash?.table)||display?.racks?.some(gridHas)||
      display?.stands?.some(l=>onPerson(l,tpl))||Object.values(display?.fame||{}).some(match))return true;
  if(p.flea?.offers?.some(o=>gridHas(o.grid)))return true;
  for(const box of Object.values(p.mail?.box||{}))if(box.list?.some(m=>gridHas(m.grid)))return true;
  return Object.values(p.hideout?.prod||{}).some(list=>list?.some(job=>job.given?.some(match)));
}
export function removeStock(p,tpl){
  const row=stock(p,tpl).next().value;
  if(!row)return false;
  if(row.item.count>1){row.item.count--;return true;}
  return row.grid.remove(row.item);
}
export function createStock(p,tpl){
  const key=BY_ID[tpl]?.key||tpl;
  if(!ITEMS[key]||!p.stash)return false;
  const it=makeItem(key);
  return !!(p.stash.add(it)||p.stash.table?.add(it));
}
// A failed write, thrown exception or stale prompt restores the original
// references. The operation must use replacement values for story and items.
export function commitChapter(p,apply,save){
  if(typeof save!=='function'||!p.quests)return false;
  const q=p.quests,prior=q.story,items=q.items,money=p.money,grids=new Set();
  for(const g of [p.stash,p.stash?.table].filter(Boolean)){
    grids.add(g);
    for(const row of walkGrid(g))grids.add(row.grid);
  }
  let ok=false;
  try{
    ok=cashTransaction(p,[...grids],()=>!!apply()&&save()===true);
    return ok;
  }finally{
    if(!ok){q.story=prior;q.items=items;p.money=money;}
  }
}
export function area(c,a,b,h){
  const [x,y,z]=c;
  return {c,y0:y-h,y1:y+h,poly:[[1,1],[1,-1],[-1,-1],[-1,1]].map(([i,j])=>[x+i*a[0]+j*b[0],z+i*a[1]+j*b[1]])};
}
export const present=(q,player)=>!!player&&!q.scav&&!player.body?.dead&&!!q.raid?.loadout&&!q.raid.ended;
export const onPerson=(l,tpl)=>!!l?.allItems?.().some(it=>templateOf(it)===tpl&&(it.count??1)>0);
export function fieldAction(key,zone,verb,label){
  return {chapterKey:key,verb,label,z:zone,item:true,x:zone.c[0],y:zone.c[1],zz:zone.c[2]};
}
export function pickup(q,tpl,label){
  const r=q.raid;
  if(stored(q.p,tpl)||onPerson(r.loadout,tpl))return false;
  const key=BY_ID[tpl]?.key||tpl;
  if(!ITEMS[key]?.quest)return false;
  const item=makeItem(key);item.foundInRaid=true;
  if(!r.loadout.add(item)){r.hud?.message?.('背包空间不足',2);return false;}
  r.afterEquip?.();q.note('已拾取 · '+label+'，请带出');
  return true;
}
export function clearLost(loadout,ids){
  for(const it of loadout?.allItems?.()||[])if(ids.has(templateOf(it)))loadout.remove(it);
}
