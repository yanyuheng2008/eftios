// 卢布只记一次：存档 money 只存还没装进格子的数额。旧档无须改版本或批量重写。
// p.money 是兼容既有服务的实时视图，转移、锁定、携带和战局损失立即生效。
import { ITEMS, makeItem } from './items.js';
import { transaction } from './inventory.js';

const states = new WeakMap();
const currencies = new Set(['rouble','dollar','euro']);
const late = new Set(['590c60fc86f77412b13fddcf','5d235bb686f77443f4331278']);
const valid = n => Number.isSafeInteger(n) && n >= 0;
const limit = 2_000_000_000;
export const usesCash = p => states.has(p);
export const savedMoney = p => states.get(p)?.pending ?? p.money;

// Only player-owned grids. Walk worn bags once, not also via slots.*.contents.
// Handles both restored grids and JSON summaries. No mail, sale escrow or scav inventory.
function scan(p, visit) {
  const seen = new Set();
  function walk(g, rank) {
    if (!g?.items || g.sealed || g.search && !g.search.done || seen.has(g)) return;
    seen.add(g);
    for (const e of g.items) {
      const it = e.item;
      if (!it || e.pinLock === 'lock' || g.hidden?.(it)) continue;
      if (currencies.has(it.id) && valid(it.count) && it.count) visit(it, g, rank);
      if (it.contents) walk(it.contents, rank >= 3 ? rank : late.has(ITEMS[it.id]?.id) ? 2 : 1);
    }
  }
  walk(p.stash,0); walk(p.stash?.table,0);
  const l = p.loadout;
  walk(l?.pockets,3); walk(l?.rigGrid,3); walk(l?.bpGrid,3); walk(l?.special,3); walk(l?.secure,4);
}

export function cashBalances(p) {
  const pending = savedMoney(p) ?? 0;
  const result = {rouble:pending, dollar:0, euro:0, carried:0, pending};
  scan(p, (it,g,rank) => {
    result[it.id] += it.count;
    if (rank >= 3 && it.id === 'rouble') result.carried += it.count;
  });
  return result;
}

export function cashRows(p, id = 'rouble') {
  const rows = [];
  scan(p, (item,grid,rank) => { if(item.id===id) rows.push({item,grid,rank}); });
  return rows.sort((a,b) => a.rank-b.rank || (a.rank<3 ? a.item.count-b.item.count : 0));
}

// Include nested and worn stacks in rollback, preserving their original UIDs, FIR and positions.
export function cashTransaction(p, grids, fn, preview=false) {
  const state = states.get(p);
  if (!state) {
    const before=p.money;
    let ok=false;
    try { ok=transaction(grids,fn,preview); return ok; }
    finally { if((!ok||preview) && p.money!==before) p.money=before; }
  }
  const touched = new Set(grids), pending = state.pending;
  touched.add(p.stash);
  scan(p, (_,g) => touched.add(g));
  let ok = false;
  try { ok = transaction([...touched],fn,preview); return ok; }
  finally { if (!ok || preview) state.pending=pending; }
}

function take(p, n) {
  const state = states.get(p);
  const reserved = Math.min(n,state.pending);
  n -= reserved;
  if (n) {
    const rows = cashRows(p);
    const ok = transaction(rows.map(e=>e.grid),()=>{
      for (const {item,grid} of rows) {
        const used = Math.min(n,item.count);
        if (used < item.count) item.count-=used;
        else if (!grid.remove(item)) return false;
        n -= used;
        if (!n) return true;
      }
      return false;
    });
    if (!ok) throw Error('现金已移动或不足，未扣款');
  }
  state.pending -= reserved;
}

// Preserve the old server ledger on accounts that advertise it. Otherwise fill existing
// non-raid stacks, then empty stash cells. A full stash must not trap the sorting screen.
function deposit(p, amount) {
  const state = states.get(p), size = ITEMS.rouble?.stack;
  let n = state.pending + amount;
  if (!valid(n) || !valid(size) || !size) throw Error('现金数值或模板无效');
  if (!state.ledger && n) {
    const rows = cashRows(p).filter(e=>e.rank<3 && !e.item.foundInRaid && e.item.count<size);
    const ok = transaction([p.stash,...rows.map(e=>e.grid)],()=>{
      for (const {item} of rows) {
        const add = Math.min(n,size-item.count);
        item.count+=add; n-=add;
        if (!n) return true;
      }
      while (n>0) {
        const add=Math.min(size,n);
        if (!p.stash.add(makeItem('rouble',add))) break;
        n-=add;
      }
      return n<=limit;
    });
    if (!ok) throw Error('仓库已满，待入库金额超出存档范围');
  }
  if(n>limit) throw Error('待入库金额超出存档范围');
  state.pending=n;
}

export function bindCash(p, ledger=false) {
  if (usesCash(p)) return p;
  const pending=p.money ?? 0;
  if (!valid(pending) || pending>limit) throw Error('角色余额无效，已保留原存档');
  states.set(p,{pending,ledger});
  try { deposit(p,0); } catch(e) { states.delete(p); throw e; }
  Object.defineProperties(p,{
    money:{ enumerable:true, configurable:true,
      get(){ return cashBalances(this).rouble; },
      set(n){
        const diff=n-this.money;
        if(!valid(n) || !Number.isSafeInteger(diff)) throw Error('余额不足或金额无效');
        if(diff<0) take(this,-diff);
        else if(diff>0) deposit(this,diff);
      }
    },
    toJSON:{value(){ return {...this,money:savedMoney(this)}; }}
  });
  return p;
}

// Existing cloud API charges the numeric portion of a save. Move only the amount
// required for THIS order into that field in the pre-order snapshot. The live
// inventory stays intact until confirmation. Both snapshots are valid saves, even
// on disconnect. A rejected order never consumes cash. No optimistic market credit.
export function saveForMarket(p, fee, save) {
  if (!usesCash(p)) return save();
  if (!valid(fee) || fee>limit || fee>p.money) throw Error('可用卢布不足或交易金额无效');
  const s=states.get(p);
  if (fee<=s.pending) return save();
  return cashTransaction(p,[],()=>{
    take(p,fee);
    s.pending=fee;
    return save()===true;
  }, true);
}

export function confirmMarket(p, fee, next, charged) {
  if (!usesCash(p)) { p.money=next.money; return; }
  if (charged!==fee || next.money!==Math.max(0,savedMoney(p)-fee) ||
      cashBalances(next).rouble!==p.money-fee) throw Error('交易回执与现金不符，请重新同步');
  if (fee) take(p,fee);
}
