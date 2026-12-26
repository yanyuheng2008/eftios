// 商人售出专用：禁收检查及随物品出售的弹药估价。不改变市场、战利品或换物估价。
import { ITEMS } from './items.js';
import { CHAMBER, hasChamber } from './itemTree.js';
import { TRADER_SOURCE } from './traderSource.js';
import { bare } from './gearMods.js';
import { SALE_SOURCE, BUYOUT } from './saleSource.js';

// 保留项目已有的 Fence 现金兑余额入口；仅三种根货币是例外，不放开其他禁收物。
const CASH = new Set(['5449016a4bdc2d6f028b456f','5696686a4bdc2da3298b456a','569668774bdc2da2298b4568']);
function parts(item) {
  const out=[],seen=new Set(),todo=[{item,round:false}];
  while(todo.length){
    const node=todo.pop(),it=node.item;
    if(!it || typeof it!=='object' || seen.has(it) || !ITEMS[it.id])return null;
    if(it.rounds!=null && !Array.isArray(it.rounds))return null;
    if(it.mods!=null && (typeof it.mods!=='object' || Array.isArray(it.mods)))return null;
    seen.add(it);out.push(node);
    if(node.round && (ITEMS[it.id].cat!=='ammo' || !Number.isSafeInteger(it.count) || it.count<1))return null;
    for(const child of Object.values(it.mods||{}))todo.push({item:child,round:false});
    for(const child of it.rounds||[])todo.push({item:child,round:true});
    if(it[CHAMBER]!=null){
      const r=it[CHAMBER];
      if(!hasChamber(it) || r.count!==1 || ITEMS[r.id]?.type!==ITEMS[it.id].ammo)return null;
      todo.push({item:r,round:true});
    }
  }
  return out;
}
export function saleRestriction(trader,item) {
  const source=TRADER_SOURCE.traders[trader],nodes=parts(item);
  if(!source || !nodes)return '物品状态无效';
  const banned=source.itemsBuyProhibited?.id_list||[];
  for(const {item:it} of nodes){
    const d=ITEMS[it.id];
    if(d.missionOnly || d.quest || d.cat==='quest')return '任务物品不能出售';
    if(it.contents?.items?.length)return '请先清空容器';
    const cash=it===item && trader==='fence' && d.cat==='money' && CASH.has(d.id);
    if(!cash && banned.includes(d.id))return '该商人禁止收购：'+(d.short||d.name||it.id);
    const state=condition(it);if(!state)return '物品状态无效';
    if(trader!=='fence'){
      // Offline 0x2dbaea0: original/max AND max/current durability checks.
      if(state.max!==undefined && (state.max<Math.fround(Math.fround(d.dur)*Math.fround(BUYOUT.MinDurability)) || state.cur<Math.fround(state.max*Math.fround(BUYOUT.MinDurability))))return '耐久低于 60%，请先维修';
      if(state.kind==='med' && Math.fround(state.res/state.limit)<Math.fround(BUYOUT.MinMedsResource))return '医疗剩余用量过低';
      // Food compares absolute resource, not a percentage (0x2dbb04f–58).
      if(state.kind==='food' && state.res<Math.fround(BUYOUT.MinFoodDrinkResource))return '食品剩余用量过低';
    }
  }
  return '';
}
export function saleValue(item) {
  const nodes=parts(item);if(!nodes)return NaN;
  let total=0;
  for(const {item:it} of nodes){
    const d=ITEMS[it.id],s=condition(it);if(!s)return NaN;
    let value=bare(d,x=>x.basePrice??x.price);
    if(s.max!==undefined){
      // 0x138dc31–0x138dd1e: ceil(max), ceil(current), float division.
      const cap=Math.ceil(s.max),cur=Math.ceil(s.cur),rc=d.gear?(d.repairCost||0):(SALE_SOURCE[d.id]?.[0]||0);
      value=value*(Math.fround(cap/Math.fround(d.dur))+(s.max===0?.01:0))-Math.fround((cap-cur)*Math.fround(rc));
    }
    // T11934 (med HP) / T11899 (food), 0x138e024–0x138e0bc: linear ratio.
    // The preceding 0.9/0.1 branches belong to other component types.
    if(s.kind)value=value/s.limit*s.res;
    total+=value*(it.count??1);
  }
  return total;
}

function condition(it){
  const d=ITEMS[it.id],r=SALE_SOURCE[d.id],s={};
  if(!Number.isSafeInteger(it.count??1)||(it.count??1)<1)return null;
  if(d.dur>0 && (it.dur!==undefined||it.durMax!==undefined)){
    s.max=Math.fround(it.durMax??d.dur);s.cur=Math.fround(it.dur??s.max);
    if(!Number.isFinite(s.max)||!Number.isFinite(s.cur)||s.max<0||s.max>Math.fround(d.dur)||s.cur<0||s.cur>s.max)return null;
  }
  const limit=d.cat==='med'?r?.[1]:d.cat==='food'?r?.[2]:0;
  if(limit>0){s.kind=d.cat;s.limit=limit;s.res=Math.fround(it.res??limit);if(!Number.isFinite(s.res)||s.res<0||s.res>limit)return null;}
  return s;
}
