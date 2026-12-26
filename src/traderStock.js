// Local single-player merchant quotas. The cache supplies quantities and one
// reset timestamp per merchant, not a recurring interval. The 2h interval is
// this game's fallback, phased from the individual timestamp. Online market
// listings and server-owned market stock use their own independent clocks.
import {TRADER_ANCHOR,TRADER_STOCK} from './traderStockData.js';
export const SUPPLY_PERIOD=2*60*60*1000;
const offset=id=>(TRADER_ANCHOR[id]||0)%SUPPLY_PERIOD;
function period(p,id,now){
  const round=id==='fence'?Math.max(0,Math.trunc(p.stats?.raids||0)):Math.floor((now-offset(id))/SUPPLY_PERIOD);
  // Moving the local clock back is not a new shipment.
  return Math.max(round,p.career?.dealers?.[id]?.purchases?.round??0);
}
export function replenishment(p,id,now=Date.now()){
  return id==='fence'?0:offset(id)+(period(p,id,now)+1)*SUPPLY_PERIOD;
}
export function restockText(until,now=Date.now()){
  if(!until)return '战局后';
  const left=Math.max(0,Math.ceil((until-now)/1000));
  const two=x=>String(x).padStart(2,'0');
  return [Math.floor(left/3600),Math.floor(left/60)%60,left%60].map(two).join(':');
}
// Import only positive integral amounts under the same dealer. No references
// to the old save object are retained. Older profiles have no purchases.
export function restorePurchases(data,id) {
  if(!Number.isSafeInteger(data?.round)||data.round<0||data.round>1e8||!data.used||typeof data.used!=='object')return;
  const used={};
  for(const [k,v] of Object.entries(data.used)){
    if(!k.startsWith(id+'#')||!/^[a-zA-Z0-9_-]{1,96}$/.test(k.slice(id.length+1))||!Number.isSafeInteger(v)||v<=0)continue;
    used[k]=v;
  }
  return {round:data.round,used};
}
// Limits are denominated in trades, not individual rounds inside a barter pack.
export function availability(p,o,d,now=Date.now()){
  const id=o.trader, supply=TRADER_STOCK[id]?.[o.index];
  const stack=d.cat==='ammo'||d.cat==='money'?d.stack||1:1;
  const cap=supply?(supply[0]||supply[1]):id==='fence'?stack:stack*99;
  const limit=supply?Math.min(cap,supply[1]):cap;
  const round=period(p,id,now),book=p.career?.dealers?.[id]?.purchases;
  const purchased=book?.round===round?book.used[o.id]||0:0;
  const left=Math.max(0,limit-purchased);
  return {round,limit,purchased,left,soldOut:left===0,restockAmount:supply?.[1]??cap,
    restockAt:id==='fence'?0:offset(id)+(round+1)*SUPPLY_PERIOD};
}
// Called only after the entire storage transaction succeeded. Use the instant
// at which the order was checked, even if the timer just rolled over.
export function commitPurchase(p,o,n){
  const dealer=p.career.dealers[o.trader];
  if(dealer.purchases?.round!==o.round)dealer.purchases={round:o.round,used:{}};
  dealer.purchases.used[o.id]=o.purchased+n;
}
