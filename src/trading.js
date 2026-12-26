import { cashTransaction, usesCash } from './cashBalance.js';
// 本地交易规则。库存引用有身份的物品对象，成交时重新校验权限、金额和空间。
import { tradeSound } from './tradeQuestSounds.js';
import { gunSpec } from './malfunction.js';
import { ITEMS, BY_ID, makeItem, itemValue } from './items.js';
import { canDiscard, transaction, walkGrid } from './inventory.js';
import { fromTree, mounted } from './itemTree.js';
import { renew } from './gearMods.js';
import { salePrice } from './stash.js';
import { CONTACTS, TRAINING } from './progressionData.js';
import { levelInfo, train, skillEffects, fenceRules } from './progression.js';
import { beforeQuestChange, onSell, bindLoyalty, QUEST_DATA, sideTask } from './quests.js';
import { TRADER_SOURCE } from './traderSource.js';
import { availability, commitPurchase } from './traderStock.js';
import { ASSORT } from './traderAssort.js';
import { saleRestriction, saleValue } from './saleRules.js';

export const CATEGORIES={weapon:'武器',knife:'近战武器',ammo:'弹药',ammobox:'弹药包',med:'医疗',food:'食物饮料',armor:'护甲',helmet:'头盔',backpack:'背包',rig:'胸挂',headset:'耳机',face:'面罩',eyewear:'眼镜',case:'收纳箱',mod:'配件',magazine:'弹匣',barter:'物资',key:'钥匙',money:'货币'};
// 收购比例 (%) = 100 − 原版 buy_price_coef：PC 离线端 resources.assets 的 TestTradersSettings (traderSource.js)，
// Prapor 50 / Therapist 63 / Fence 30 / Skier 49 / Peacekeeper 45 / Mechanic 56 / Ragman 62 / Jaeger 60。各等级系数相同，取 1 级。
const buyRate=id=>{const c=TRADER_SOURCE.traders[id]?.loyaltyLevels?.[0]?.buy_price_coef;return Number.isFinite(c)?100-c:50;};
const services={
  ref:['竞技场裁判','GP 币 · 传奇奖章换购',''],
  fence:['中间人','综合回收 · 收纳箱','*'],
  prapor:['军需官','制式装备 · 弹药','weapon knife ammo magazine armor helmet'],
  therapist:['医生','医疗 · 饮食补给','med food barter key'],
  skier:['滑雪者','轻武器 · 交易物资','weapon mod barter key'],
  peacekeeper:['维和员','进口装备 · 战术用品','weapon ammo magazine mod helmet'],
  mechanic:['机械师','枪械 · 弹匣和配件','weapon ammo ammobox magazine mod barter'],
  ragman:['服装商','护甲 · 胸挂和背包','backpack rig helmet armor'],
  jaeger:['猎人','狩猎装备 · 野外补给','weapon ammo food rig backpack']
};
export const DEALERS=Object.fromEntries(Object.entries(services).map(([id,[title,desc,cats]])=>[id,{
  id,name:CONTACTS[id][0],place:CONTACTS[id][1],title,desc,accept:cats.split(' '),rate:buyRate(id)
}]));
// 好感度存为百分之一，金额使用整数卢布。三项条件同时满足后升级。
export const REQUIREMENTS=[{level:1,rep:0,turnover:0},{level:2,rep:10,turnover:25000},
  {level:5,rep:25,turnover:125000},{level:9,rep:45,turnover:350000}];

// The 46221 client marks Ref locked. The same check covers a saved task completion
// and older profiles whose quest engine kept the original trader ID as the unlock.
const refLevels=[{"level":1,"rep":0,"turnover":0},{"level":15,"rep":25,"turnover":0},{"level":25,"rep":50,"turnover":0},{"level":35,"rep":120,"turnover":0}];
export function refUnlocked(p){
  return p?.quests?.traders?.['6617beeaa9cfa777ca915b7c']===true ||
    p?.quests?.tasks?.['6834145ebc1f443d7603c8a7']?.s==='success';
}
export function loyalty(p,id) {
  if(id==='ref'){
    const s=p?.career?.dealers?.ref||{turnover:0,rep:0,done:0};
    const lv=levelInfo(p?.career?.xp||0).level;
    let level=1;
    for(const r of refLevels.slice(1)){
      if(lv<r.level||s.rep<r.rep||s.turnover<r.turnover)break;
      level++;
    }
    return {...s,level,next:refLevels[level]};
  }
  const s=p.career.dealers[id],lv=levelInfo(p.career.xp).level;
  let level=1;
  for(const r of REQUIREMENTS.slice(1))if(lv>=r.level && s.rep>=r.rep && s.turnover>=r.turnover)level++;else break;
  return {level,next:REQUIREMENTS[level],...s};
}
bindLoyalty(loyalty);
// ---------- 货单 ----------
// 固定货单 = traderAssort.js（tools/build_trader_assort.mjs）。一行一条报价，同一件货现金买和拿东西换是两条，货架上也是两格，和原版一样。
// 报价对象: {id, trader, key, need 好感等级, price 卢布单价 (以物易物为 0), cash [币种, 原价], barter [[物品, 件数, 狗牌等级]…] | null, task 解锁任务, tree 装配树 (null = 原装), count 一次给几件}
let shelves=null, builtFor=null, withTags=false;
function offers(id) {
  const mark=ITEMS.ak74n;if(builtFor!==mark || withTags!==!!QUEST_DATA.ready){shelves={};builtFor=mark;withTags=!!QUEST_DATA.ready;}   // 物品库重新载入、任务数据里的狗牌登记之后重建
  // Assign the source index before filtering: loading a missing template or
  // registering dogtags must not shift a saved merchant quota to another offer.
  return shelves[id] ??= (ASSORT[id]||[]).map(([key,need,cost,task,tree,cash,count=1],i)=>({
    id:id+'#'+i,index:i,trader:id,key,need,price:Array.isArray(cost)?0:cost,cash:cash||null,barter:Array.isArray(cost)?cost:null,task:task||null,tree:tree||null,count}))
    .filter(o=>ITEMS[o.key] && (!o.barter || o.barter.every(([k])=>k.split('|').every(x=>ITEMS[x]))));
}
const keyed={};   // 改枪界面一次要问几百个零件的价, 按物品建索引
function byKey(id,key) {const rows=offers(id);if(keyed[id]?.rows!==rows){const map=new Map();for(const o of rows)map.has(o.key)?map.get(o.key).push(o):map.set(o.key,[o]);keyed[id]={rows,map};}return keyed[id].map.get(key)||[];}
// Fence 的货在原版是服务器随机进的（客户端和公开数据里都没有货单）：每打完一局换一批，120 件；价格 = 物品价 × 好感档位倍率
const FENCE_MIX=[['weapon',10],['mod',36],['magazine',10],['ammo',12],['barter',20],['med',6],['food',6],['armor',4],['rig',5],['backpack',4],['helmet',4],['headset',1],['face',1],['eyewear',1]];
let fenceShelf={mark:null,rows:[]};
export function fenceStock(p) {
  const round=p.stats?.raids||0;
  offers('prapor');
  if(fenceShelf.mark===round && fenceShelf.for===builtFor)return fenceShelf.rows;
  let seed=(round+1)*2654435761>>>0;const rnd=()=>{seed=seed+0x6d2b79f5|0;let t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return ((t^t>>>14)>>>0)/4294967296;};
  const all=Object.values(ITEMS), rows=[];
  for(const [cat,n] of FENCE_MIX){
    const pool=all.filter(d=>d.cat===cat && d.sub!=='Dogtags' && !d.quest && !d.missionOnly &&
      !d.hidden && !d.noPool && !d.noRandomSupply && d.price>1 &&
      d.id!=='6656560053eaaa7a23349c86');   // noPool = 迷宫专属物品 (add_labyrinth_items.py), 只在迷宫里和任务 / 以物易物给，不进随机货
    for(let i=0;i<n && pool.length;i++){const d=pool.splice(Math.floor(rnd()*pool.length),1)[0];rows.push({id:'fence#'+d.key,trader:'fence',key:d.key,need:1,price:0,cash:null,barter:null,task:null,tree:null,count:1});}
  }
  fenceShelf={mark:round,for:builtFor,rows};return rows;
}
// 解锁任务: 做完了就有。本作没收录、或标明完成不了的任务当作已满足 (和任务前置的规矩一致, quests.traderUnlocked)
// 货单一件货只写一个解锁任务, 写的是另一个阵营专属的就看本阵营对应的那条 (sideTask)
const taskOpen=(p,o)=>{if(o.trader==='ref')return refUnlocked(p);const id=o.task && sideTask(p,o.task),t=QUEST_DATA.byId[id];if(o.key==='676bf44c5539167c3603e869' && o.trader==='prapor')
    return !!t && !t.block && [id,o.task].some(x=>p.quests?.tasks?.[x]?.s==='success');
  return !o.task || !t || !!t.block || [id,o.task].some(x=>p.quests?.tasks?.[x]?.s==='success') || questOffer(p,o.trader,ITEMS[o.key])!=null;};
// 任务奖励「解锁商品」里有、货单里却没有的: 按奖励写的等级卖
// 奖励写的是整枪预设、固定货单里又没有挂这条任务的同款: 卖同一把枪的原装版 (不然做完任务什么都没解锁)。{任务: [[商人, 等级, 底枪编号]]}
let presetSales=null, presetFor=null;
function presetOffers() {
  offers('prapor');if(presetSales && presetFor===shelves)return presetSales;
  presetSales={};presetFor=shelves;
  for(const t of QUEST_DATA.tasks||[])for(const [tr,lv,tpl,base] of [...t.start?.offers||[],...t.finish?.offers||[]]){
    if(!base || BY_ID[tpl] || !BY_ID[base] || !ASSORT[tr])continue;
    const same=id=>id && (id===t.id || QUEST_DATA.byId[id]?.twin===t.id);
    if(!byKey(tr,BY_ID[base].key).some(o=>same(o.task) || !o.task))(presetSales[t.id]??=[]).push([tr,lv,base]);
  }
  return presetSales;
}
export const soldPlain=(task,tr,base)=>!!presetOffers()[task]?.some(x=>x[0]===tr && x[2]===base);
const plainOffers=(p,id)=>{const out={},all=presetOffers();for(const t in all)if(p?.quests?.tasks?.[t]?.s==='success')for(const [tr,lv,base] of all[t])if(tr===id)out[base]=lv;return out;};
export const questOffer=(p,id,d)=>p?.quests?.offers?.[id]?.[d?.id] ?? plainOffers(p,id)[d?.id];
function rewards(p,id,rows) {
  const have=new Set(rows.map(o=>ITEMS[o.key].id));
  return Object.entries({...plainOffers(p,id),...p?.quests?.offers?.[id]}).filter(([tpl])=>BY_ID[tpl] && BY_ID[tpl].cat!=='quest' && !have.has(tpl)).map(([tpl,lv])=>{
    const d=BY_ID[tpl];return {id:id+'#q'+tpl,trader:id,key:d.key,need:Math.max(1,Math.min(4,lv||1)),price:Math.round(d.price*1.25),cash:null,barter:null,task:null,tree:null,count:1};});
}
const listed=(p,id)=>{if(id==='ref')return refUnlocked(p)?offers(id):[];if(id==='fence'){const rows=fenceStock(p);return rows.concat(rewards(p,id,rows));}const rows=offers(id);return rows.concat(rewards(p,id,rows));};
const priceOf=(p,o)=>o.trader==='fence'?Math.max(1,Math.round(ITEMS[o.key].price*fenceRules(p.career).PriceModifier)):o.price;
const STACKED=new Set(['ammo','money']);
// 报价 + 现在能不能买。price 是一发 / 一件的卢布价；def 是选中时默认的数量（弹药一叠）；max 是一次最多
function quoted(p,o,level=loyalty(p,o.trader).level,now=Date.now()) {
  const d=ITEMS[o.key], many=STACKED.has(d.cat), stack=many?d.stack||1:1;
  const stock=availability(p,o,d,now),byTask=!taskOpen(p,o);
  const max=Math.min(stock.left,o.barter || !many?99:d.cat==='ammo'?stack*10:stack);
  const def=Math.min(max,o.barter?1:d.cat==='ammo'?stack:d.cat==='money'?100:1);
  return {...o,...stock,price:o.barter?0:priceOf(p,o),locked:o.trader!=='fence' && level<o.need || byTask,byTask,def,max};
}
// 现在能买的 (用户 2026-12-21: 等级没到、任务没解锁的一律不列)。原版也是这样: 服务器只下发玩家能买的
export function shelf(p,id) {const level=loyalty(p,id).level,now=Date.now();return listed(p,id).map(o=>quoted(p,o,level,now)).filter(q=>!q.locked);}
export const findOffer=(p,ref)=>{const id=String(ref).split('#')[0];if(!Object.hasOwn(DEALERS,id))return null;const o=listed(p,id).find(x=>x.id===ref);return o?quoted(p,o):null;};
export const stocksFor=(p,id,d)=>{const q=d && offer(p,id,d);return !!q && !q.locked && !q.soldOut;};
// 这个商人的固定货单里有没有这件 (不看等级和任务)
export const stocks=(id,d)=>!!d && byKey(id,d.key).length>0;
// 按物品找报价: 先能买的现金价、再便宜的; 都买不了就给等级最低的那条 (locked)。只认原装 / 单件, 成套预设枪要用报价编号
export function offer(p,id,d) {
  if(!d || !Object.hasOwn(DEALERS,id))return null;
  const extra=p?.quests?.offers?.[id]?.[d.id]!=null, rows=(id==='fence' || extra?listed(p,id):byKey(id,d.key)).filter(o=>o.key===d.key && !o.tree && !o.barter).map(o=>quoted(p,o));
  return rows.sort((a,b)=>a.locked-b.locked || a.soldOut-b.soldOut || (a.locked?a.need-b.need:0) || a.price-b.price)[0] || null;
}
// 改枪界面买零件: 哪个商人有、哪家便宜就找哪家
export function bestOffer(p,key) {
  const rows=Object.keys(DEALERS).filter(id=>id!=='fence').map(id=>offer(p,id,ITEMS[key])).filter(Boolean).sort((a,b)=>a.locked-b.locked || a.soldOut-b.soldOut || (a.locked?a.need-b.need:0) || a.price-b.price);
  return rows[0]?{...rows[0],dealer:DEALERS[rows[0].trader].name}:null;
}
// 货架上画的那件 / 买到手的那件。tree = {} 是裸枪身 (机械师卖的就是没装配件的)
export function offerItem(o,count=1) {
  const d=ITEMS[o.key], it=o.tree?fromTree(o.key,o.tree):makeItem(o.key,STACKED.has(d.cat)?count:undefined);
  if(d.cat==='weapon')it.loaded=0;   // 弹药单独买, 避免免费退弹循环
  renew(it);
  return it;
}
// 以物易物: 仓库和整理台 (含容器里) 能动的、没装东西的; 先交便宜的, 免得把满改枪换掉
function pay(p,[key,,level]) {
  const rows=[],keys=key.split('|');   // 「任意一方的狗牌」= 两个编号用 | 连着
  const acceptsTag=it=>{
    const d=ITEMS[it.id];
    if(d?.sub!=='Dogtags'||!d.dogtagSide||it.dogtag?.side!==d.dogtagSide||!(it.dogtag.level>0))return false;
    return keys.includes(d.dogtagSide==='BEAR'?'59f32bb586f774757e1e8442':'59f32c3b86f77472a31742f0');
  };
  for(const g of [p.stash,p.stash.table].filter(Boolean))for(const e of walkGrid(g))if((keys.includes(e.item.id)||acceptsTag(e.item)) && !e.locked && e.grid.canMove(e.item) && canDiscard(e.item) && (e.item.dogtag?.level||0)>=(level||0))rows.push(e);
  return rows.sort((a,b)=>itemValue(a.item)/(a.item.count||1)-itemValue(b.item)/(b.item.count||1));
}
export const needs=(p,o,n=1)=>(o.barter||[]).map(r=>({key:r[0].split('|')[0],level:r[2]||0,need:r[1]*n,have:pay(p,r).reduce((s,e)=>s+(e.item.count||1),0)}));
function record(p,id,amount){
  if(!amount)return;
  beforeQuestChange(p);
  const s=p.career.dealers[id],prior=s.turnover;
  s.turnover+=amount;
  s.rep=Math.min(600,s.rep+Math.floor(s.turnover/25000)-Math.floor(prior/25000));

}
const failed=error=>({ok:false,error});
const validMoney=n=>Number.isSafeInteger(n) && n>=0;
// ref = 报价编号 ('mechanic#12') 或物品 key (按 offer 找)。n = 份数; 弹药和货币是发数 / 张数
export function buy(p,id,ref,n=1){
  if(id==='ref'&&(!refUnlocked(p)||!p.career?.dealers?.ref))return failed('请先完成「赚点快钱 - 1（PVE）」');
  const o=String(ref).startsWith(id+'#')?findOffer(p,ref):offer(p,id,ITEMS[ref]);
  if(!o || !Number.isSafeInteger(n) || n<1)return failed('商品或数量无效');
  if(o.byTask)return failed('需要先完成任务：'+(QUEST_DATA.byId[sideTask(p,o.task)]?.name||''));
  if(o.locked)return failed('需要商人等级 '+o.need);
  if(o.soldOut)return failed(id==='fence'?'物品已断货，战局后补货':'已达限购数量，请等待补货');
  if(n>o.left)return failed('本次补货前还可购买 '+o.left+' 份');
  if(n>o.max)return failed('商品或数量无效');
  const d=ITEMS[o.key],stack=STACKED.has(d.cat)?d.stack||1:1,total=o.price*n,paid=o.barter?o.barter.map(r=>({row:r,left:r[1]*n,from:pay(p,r)})):[];
  if(paid.some(x=>x.from.reduce((s,e)=>s+(e.item.count||1),0)<x.left))return failed('仓库里没有足够的交换物品');
  if(!validMoney(total) || !validMoney(p.money-total))return failed('余额不足');
  const grids=[...new Set([p.stash,...paid.flatMap(x=>x.from.map(e=>e.grid))])];
  const placed=cashTransaction(p,grids,()=>{
    if(total)p.money-=total;
    for(const x of paid)for(const e of x.from){
      if(!x.left)break;const c=e.item.count||1;
      if(c>x.left){e.item.count=c-x.left;x.left=0;}else{if(!e.grid.remove(e.item))return false;x.left-=c;}
    }
    for(let left=n*o.count;left>0;){
      const c=Math.min(stack,left);if(!p.stash.add(offerItem(o,c)))return false;left-=c;
    }
    return true;
  });
  if(!placed)return failed(o.barter?'仓库空间不足，没有交换':'仓库空间不足，未扣款');
  commitPurchase(p,o,n);
  const before=loyalty(p,id).level;record(p,id,o.barter?d.price*n*o.count:total);
  tradeSound('trade');
  return {ok:true,total,levelUp:loyalty(p,id).level>before?loyalty(p,id).level:0};
}
// 改枪工作台「购买缺件」只走原装散件的现金货单。复核页面看到的货号、单价、
// 数量、解锁条件后整笔入库；仓库放不下任何一件时，不留半笔购买和商人进度。
export function buyPartBundle(p,lines) {
  if (!Array.isArray(lines) || !lines.length || lines.length>512) return null;
  const orders=[],seen=new Set();let total=0;
  for (const line of lines) {
    if (!line || !Number.isSafeInteger(line.n) || line.n<1 || line.n>512 || seen.has(line.key)) return null;
    seen.add(line.key);
    const d=ITEMS[line.key],o=d?.piece && bestOffer(p,line.key);
    if (!o || o.locked || o.byTask || o.barter || o.tree || o.id!==line.id || o.price!==line.price ||
        o.count!==1 || line.n>o.max || !validMoney(o.price)) return null;
    orders.push({o,n:line.n});total+=o.price*line.n;
  }
  if (!validMoney(total) || !validMoney(p.money-total)) return null;
  const placed=cashTransaction(p,[p.stash],()=>{
    p.money-=total;
    for (const {o,n} of orders) for (let i=0;i<n;i++) if (!p.stash.add(offerItem(o))) return false;
    return true;
  });
  if (!placed) return null;
  for (const {o,n} of orders) { commitPurchase(p,o,n); record(p,o.trader,o.price*n); }
  tradeSound('trade');
  return p.money;
}
export function quoteSale(p,id,item,grid=p.stash){
  if(id==='ref')return failed('Ref 仅提供 GP 币和传奇奖章换购');
  const d=ITEMS[item?.id],t=DEALERS[id];
  if(!d || !t || !(grid===p.stash || grid===p.stash.table) || !grid.entry(item))return failed('物品已移动');
  if(!grid.canMove(item))return failed('已锁定');
  if(item.id==='rouble' && usesCash(p))return failed('卢布已计入可用余额，无需出售');
  if(!canDiscard(item))return failed('请先清空容器');
  const restricted=saleRestriction(id,item);if(restricted)return failed(restricted);
  if(id!=='fence'){
    if(!t.accept.includes(d.cat))return failed('该商人不收此类物品');
  }
  const total=id==='fence'&&d.cat==='money'?salePrice(item,true):Math.round(saleValue(item)*t.rate/100);   // 包含枪和弹匣内的实物弹药；只在总价上取整
  return validMoney(total) && total>0?{ok:true,total}:failed('估价无效');
}
export function sell(p,id,items,grid=p.stash){
  if(!items.length || new Set(items).size!==items.length)return failed('请选择可出售的物品');
  let total=0,eligible=0;
  for(const it of items){
    const q=quoteSale(p,id,it,grid);if(!q.ok)return q;
    total+=q.total;if(ITEMS[it.id].cat!=='money')eligible+=q.total;
  }
  if(!validMoney(p.money+total))return failed('金额超出存档范围');
  const credited=cashTransaction(p,[grid],()=>{
    if(!items.every(it=>grid.remove(it)))return false;
    p.money+=total;
    return true;
  });
  if(!credited)return failed('物品无法移出');
  const before=loyalty(p,id).level;
  record(p,id,eligible);if(p.quests)onSell(p,id,items);
  tradeSound('trade');
  return {ok:true,total,levelUp:loyalty(p,id).level>before?loyalty(p,id).level:0};
}
// 维修照 PC 离线端数据：能修的商人 = TestTradersSettings 的 repair.availability（Prapor / Skier / Mechanic；Ragman 不修），
// 费用 = 模板 RepairCost（itemdb repairCost）× 修复点数 ×（1 + 当前等级 repair_price_coef / 100）。式子取 SPT 服务端 RepairService 的写法
// （原版服务端逻辑不在客户端里）；没有 repairCost 的条目退回旧的按价格估算。原版维修还会按 repair.quality 降低耐久上限，本作没做。
// 护甲连装着的插板、头盔连附件一起修, 每件按自己的单价
const damaged=item=>[item,...(ITEMS[item?.id]?.gear?mounted(item):[])].filter(it=>it && ITEMS[it.id]?.dur && it.dur<ITEMS[it.id].dur);
export function repair(p,id,item,commit=false) {
  const d=ITEMS[item?.id], t=TRADER_SOURCE.traders[id];
  if(!t?.repair?.availability || !Object.hasOwn(DEALERS,id) || !damaged(item).length || !p.stash.canMove(item))return failed('无法维修');
  const lv=t.loyaltyLevels?.[loyalty(p,id).level-1] || t.loyaltyLevels?.[0];
  const base=damaged(item).reduce((sum,it)=>{const q=ITEMS[it.id],points=q.dur-it.dur,cost=q.repairCost??gunSpec(it)?.repair;   // 枪的修理单价在 malfunction.json (模板 RepairCost)
    return sum+(cost ? cost*points*(1+(+lv?.repair_price_coef||0)/100) : q.price*points/q.dur*.56);},0);
  const total=Math.max(1,Math.round(base*skillEffects(p.career).charisma));
  if(commit){
    if(!validMoney(p.money-total))return failed('余额不足');
    p.money-=total;for(const it of damaged(item)){it.dur=ITEMS[it.id].dur;delete it.durMax;}record(p,id,total);
    train(p.career,'Charisma',total*TRAINING.repair.points/TRAINING.repair.divisor);
    tradeSound('repair');
  }
  return {ok:true,total};
}
// 仓库里直接修：能修的商人里挑最便宜的一家。不给 commit = 只报价；没有人能修 (满耐久、不能修的东西、不在仓库里) 返回 null
export function bestRepair(p,item,commit=false) {
  const best=Object.keys(DEALERS).map(id=>({id,...repair(p,id,item)})).filter(r=>r.ok).sort((a,b)=>a.total-b.total)[0];
  return !best || !commit ? best||null : {...best,...repair(p,best.id,item,true)};
}
// 商人「任务」页改用原版任务（quests.js）。旧版本地委托 24+8 项已移除，旧存档进度由 quests.migrateLegacy 处理。

