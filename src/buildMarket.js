import { cashTransaction } from './cashBalance.js';
// One confirmation per quote. Never substitute another listing or an offline
// offer after confirmation. Trader-only orders use one inventory transaction.
import {ITEMS} from './items.js';
import {transaction} from './inventory.js';
import {bestOffer, buyPartBundle} from './trading.js';
import * as F from './flea.js';

const positive = n => Number.isSafeInteger(n) && n > 0;
const shared = o => o.kind === 'stock' || o.kind === 'remote';
const pending = new WeakSet();
const stale = '报价已变化或售出，请刷新后重新确认。';

// A refresh can preserve a checked line only while it is still the same quote.
export function sameBuildOffer(a,b) {
  return !!a && !!b && a.key===b.key && a.kind===b.kind && a.id===b.id &&
    a.price===b.price && a.left===b.left && a.round===b.round &&
    a.expires===b.expires && a.dur===b.dur;
}

// Local purchases are synchronous. Keep the outer grid transaction open
// through save(), including every dealer whose quota may have changed.
function buyLocal(p, orders, save) {
  const money = p.money, flea = p.flea;
  const dealers = new Map(), taken = new Map();
  for (const {o} of orders) {
    if (o.kind==='player') taken.set(o.id,flea?.taken[o.id]);
    else {
      const dealer=p.career.dealers[o.trader];
      if (!dealers.has(dealer)) dealers.set(dealer,{...dealer,purchases:dealer.purchases &&
        {...dealer.purchases,used:{...dealer.purchases.used}}});
    }
  }
  try {
    cashTransaction(p,[p.stash], () => {
      if (orders.every(({o})=>o.kind==='trader' && ITEMS[o.key].piece)) {
        const lines=orders.map(({o,n})=>({key:o.key,id:o.id,price:o.price,n}));
        if (buyPartBundle(p,lines)===null) throw Error('仓库空间不足或报价已变化，本笔未扣款。');
      } else for (const {o,n} of orders) {
        const result = F.buy(p, o, n);
        if (!result.ok) throw Error(result.error);
      }
      if (save() !== true) throw Error('本机保存失败，本笔已撤销。');
      return true;
    });
  } catch (err) {
    p.money = money;
    for (const [dealer,before] of dealers) {
      Object.assign(dealer, before);
      if (!before.purchases) delete dealer.purchases;
    }
    if (!flea) delete p.flea;
    else for (const [id,prior] of taken) {
      if (prior===undefined) delete flea.taken[id];
      else flea.taken[id]=prior;
    }
    throw err;
  }
}

export function buildMarket(p, market, save) {
  let seq = 0, current = new Map();
  const member = () => market?.member(p) && (!market.profile || market.profile() === p);
  const connected = () => member() && market.available && !market.offline;
  function check() {
    if (market && !member()) throw Error('账号已切换，请重新打开改枪界面。');
    if (market?.trading || market?.ready?.() === false) throw Error('正在同步，请稍后重试。');
  }
  function row(key, n) {
    const d = ITEMS[key], offers = [];
    if ((!d?.piece && !d?.gearPart) || d.quest) return {key,n,offers,why:'该物品不支持缺件购买'};
    const dealer = bestOffer(p,key);
    if (dealer && !dealer.locked && !dealer.byTask && !dealer.tree && !dealer.barter &&
        !dealer.soldOut && dealer.count === 1 && positive(dealer.price) && positive(Math.min(dealer.left,dealer.max))) {
      offers.push({...dealer, kind:'trader', seller:dealer.dealer, left:Math.min(dealer.left,dealer.max)});
    }
    const data = F.fleaData(), rule = data?.items[key];
    let why = '暂无可单买的卢布报价';
    if (!data) why='市场数据尚未加载';
    else if (!F.isOpen(p)) why='跳蚤市场 '+data.cfg.minUserLevel+' 级开放';
    else if (!rule || rule[2]) why='该零件禁止在跳蚤市场交易';
    else if (F.itemLevel(key)>F.levelOf(p)) why='跳蚤市场交易需要 '+F.itemLevel(key)+' 级';
    else if (connected()) {
      const now=market.now(), mine=new Set(market.mine.map(o=>o.id));
      for (const list of [market.offers,market.stock || []]) for (const o of list) {
        if (!shared(o) || o.key!==key || mine.has(o.id) || o.pack || o.locked || o.barter || o.tree ||
            !positive(o.price) || !positive(o.left) || !(o.expires>now)) continue;
        offers.push({...o});
      }
    } else if (!market || market.offline) {
      for (const o of F.market(p,key)) if (!o.locked) offers.push({...o,round:p.flea?.round||0});
    } else why='市场暂不可用，请刷新';
    offers.sort((a,b)=>a.price-b.price);
    return {key,n,offers,why:offers.length?'':why};
  }

  async function quote(keys, include=[]) {
    check();
    if (pending.has(p)) throw Error('正在购买，请稍候。');
    const version=++seq, counts=new Map();
    current.clear();
    for (const k of keys) counts.set(k,(counts.get(k)||0)+1);
    // ToggleInclude also lists held parts. Keep the actual shortage as the
    // order limit; a fully owned part needs a separate, explicit selection.
    const optional = new Set();
    for (const k of include) if (!counts.has(k)) {
      counts.set(k,1);
      optional.add(k);
    }
    if (!F.fleaData()) await F.loadFlea().catch(()=>null);
    if (market && F.fleaData() && F.isOpen(p)) await market.refresh();
    check();
    if (version!==seq) throw Error('报价已刷新。');
    const rows=Array.from(counts,([key,n])=>({...row(key,n),owned:optional.has(key)}));
    for (const r of rows) for (const offer of r.offers) {
      Object.freeze(offer);
      current.set(offer,r.n);
    }
    const note=!F.fleaData() ? '跳蚤市场数据未加载，当前仅显示商人报价' :
      !F.isOpen(p) ? '跳蚤市场尚未解锁（'+F.fleaData().cfg.minUserLevel+' 级开放），当前仅显示商人报价' :
      connected() ? '商人、玩家及系统市场报价' : '商人及离线市场报价';
    return {rows,note};
  }

  async function purchase(lines) {
    let count=0, spent=0;
    if (pending.has(p)) return {count,spent,error:'正在购买，请勿重复提交。'};
    pending.add(p);
    const valid=current;
    current=new Map(); seq++;
    try {
      check();
      if (!Array.isArray(lines) || !lines.length) throw Error('请选择要购买的零件。');
      const seen=new Set(), totals=new Map();
      const orders=lines.map(({offer:o,n})=>{
        if (!valid.has(o) || seen.has(o)) throw Error(stale);
        seen.add(o);
        const needed=(totals.get(o.key)||0)+n;
        if (!positive(n) || n>o.left || needed>valid.get(o)) throw Error('购买数量无效。');
        totals.set(o.key,needed);
        return {o,n};
      });
      if (orders.some(({o})=>shared(o))) await market.refresh();
      function verify({o,n}) {
        check();
        const fresh=row(o.key,n).offers.find(x=>sameBuildOffer(x,o));
        if (!fresh) throw Error(stale);
        return {o:fresh,n};
      }
      function funds(total) {
        if (!positive(total) || !Number.isSafeInteger(p.money) || p.money<total) throw Error('余额不足。');
      }
      if (orders.every(({o})=>o.kind==='trader')) {
        const batch=orders.map(verify);
        const total=batch.reduce((sum,{o,n})=>sum+o.price*n,0);
        funds(total);
        buyLocal(p,batch,save);
        return {count:batch.reduce((sum,{n})=>sum+n,0),spent:total,error:''};
      }
      for (const order of orders) {
        const {o,n}=verify(order), total=n*o.price;
        funds(total);
        let receipt;
        if (shared(o)) receipt=await market.buy(o,n);
        else buyLocal(p,[{o,n}],save);
        spent+=total; count+=n;
        if (receipt?.inMail) throw Error('仓库空间不足，已购买的物品请到消息中领取。');
      }
      return {count,spent,error:''};
    } catch (err) {
      return {count,spent,error:(count?'已成交 '+count+' 件，已停止后续购买。':'')+(err.message || '购买失败，请核对仓库和消息。')};
    } finally { pending.delete(p); }
  }
  return {quote,purchase,get money(){return p.money;}};
}
