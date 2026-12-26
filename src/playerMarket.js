import { saveForMarket, confirmMarket, usesCash, savedMoney } from './cashBalance.js';
// Authenticated orders are not reference prices or local simulation offers.
// Only this owner's confirmed cloud transactions may change stock, money or mail.
import { ITEMS, restoreItemUids } from './items.js';
import { restoreItem } from './itemTree.js';
import { receiveMarketMail, takeAll } from './mail.js';
import { fleaOf, itemLevel, levelOf, whyNot, quote, stockOffer } from './flea.js';

const online = () => globalThis.navigator?.onLine !== false;
const visible = () => !globalThis.document?.hidden;
const validCount = n => Number.isSafeInteger(n) && n > 0;
function entries(rows, profile) {
  if (!Array.isArray(rows)) throw Error('没有收到玩家报价。');
  return rows.flatMap(o => {
    if (!Object.hasOwn(ITEMS, o.key) || o.item?.id !== o.key || !/^[0-9a-f]{32}$/.test(o.id) ||
        !validCount(o.price) || !validCount(o.left) || !validCount(o.count) || o.left > o.count ||
        typeof o.pack !== 'boolean' || typeof o.seller !== 'string' || !Number.isFinite(o.rating)) return [];
    const item = restoreItem(o.item), max = ITEMS[o.key].dur, lv = itemLevel(o.key);
    return [{ ...o, item, kind: 'remote', sold: o.count - o.left,
      dur: max && item.dur != null && item.dur < max ? item.dur : null, locked: lv > levelOf(profile) ? lv : 0 }];
  });
}

export class PlayerMarket {
  constructor({ sync, profile, save, ready = () => true, interval = 5000 }) {
    Object.assign(this, { sync, profile, save, ready, interval });
    this.listeners = new Set(); this.offers = []; this.mine = [];
    this.slots = new Map(); this.unreachable = false;
    this.version = ''; this.seq = 0; this.available = false; this.trading = false;
    this.resume = () => { if (visible() && online()) void this.refresh(); else this.hide(!online()); };
    this.sync.onMarketPending = () => this.receive();
  }
  member(p = this.profile()) {
    return !!p && this.sync.loggedIn && this.sync.matches() && this.sync.rec.subject === p._sdcOwner;
  }
  canBrowse(p = this.profile()) {
    return this.member(p);
  }
  get offline() { return !this.canBrowse() || !online() || this.unreachable || this.sync.status === 'offline' && !this.available; }
  get reserved() { return this.available ? this.mine.length : this.profile()?.flea?.reserved || 0; }
  get stock() { return this.available ? this.slots.values() : this.offline ? null : []; }
  now() { return Date.now() + (this.offset || 0); }
  notify(keys) {
    for (const fn of this.listeners) {
      try { fn(keys); } catch (err) { console.error('玩家报价刷新失败', err); }
    }
  }
  hide(failed = false) {
    const changed = this.available || this.unreachable !== failed;
    this.seq++; this.version = ''; this.offers = []; this.mine = []; this.slots.clear();
    this.available = false; this.unreachable = failed;
    if (changed) this.notify();
  }
  watch(fn) {
    if (!this.canBrowse()) return () => {};
    this.listeners.add(fn);
    if (this.listeners.size === 1) {
      for (const e of ['online', 'offline', 'pageshow']) globalThis.window?.addEventListener(e, this.resume);
      globalThis.document?.addEventListener('visibilitychange', this.resume);
      this.timer = setInterval(() => {
        if (visible() && this.canBrowse() && online() && !this.trading && !this.loading) void this.refresh();
      }, this.interval);
      void this.refresh();
    }
    return () => {
      this.listeners.delete(fn);
      if (this.listeners.size) return;
      clearInterval(this.timer);
      for (const e of ['online', 'offline', 'pageshow']) globalThis.window?.removeEventListener(e, this.resume);
      globalThis.document?.removeEventListener('visibilitychange', this.resume);
      this.hide();
    };
  }
  async refresh() {
    if (!this.canBrowse() || !online()) { this.hide(!online()); return; }
    const seq = ++this.seq, p = this.profile(); this.loading = seq;
    try {
      const data = await this.sync.request('market' + (this.version ? '?since=' + this.version : ''));
      if (seq !== this.seq || this.profile() !== p || !this.canBrowse(p) || !online()) return;
      if (!data.version || data.subject !== (p._sdcOwner || null) || !validCount(data.serverTime)) throw Error('玩家报价更新失败。');
      this.offset = data.serverTime - Date.now();
      // 市场版本只跟报价和总入口有关。升级时也要更新没有出现在增量里的商品锁。
      const level = levelOf(p), levelChanged = this.available && this.bookLevel !== level;
      if (data.version !== this.version || levelChanged) {
        if (!this.version && (!data.replaceStock || !data.offers || !data.mine)) throw Error('未收到市场全量报价。');
        const offers = data.offers ? entries(data.offers, p) : this.offers;
        const mine = data.mine ? entries(data.mine, p) : this.mine;
        const changes = new Set();
        if (data.replaceStock) this.slots.clear();
        for (const row of data.stock || []) {
          const [slot, key, generation, price, left, dur, expires] = row;
          if (!validCount(slot)) throw Error('库存格式错误。');
          const old = this.slots.get(slot);
          if (old) changes.add(old.key);
          if (row.length === 1 || !Object.hasOwn(ITEMS,key)) { this.slots.delete(slot); continue; }
          if (!validCount(generation) || !validCount(price) || !validCount(left) || !validCount(expires) ||
              dur !== null && (!validCount(dur) || dur > ITEMS[key].dur)) throw Error('市场库存无效。');
          this.slots.set(slot, stockOffer(p, slot, key, generation, price, left, dur, expires));
          changes.add(key);
        }
        if (levelChanged) {
          for (const rows of [offers, mine, this.slots.values()]) for (const row of rows) {
            const needed = itemLevel(row.key);
            row.locked = needed > level ? needed : 0;
          }
        }
        Object.assign(this, { offers, mine, bookLevel: level, version: data.version, available: true, unreachable: false });
        this.notify(levelChanged || data.offers || data.replaceStock ? null : changes);
      }
      if (data.marketPending) this.receive();
    } catch (err) {
      if (seq === this.seq) this.hide(err.code !== 'expired' && err.code !== 'changed');
    } finally { if (this.loading === seq) this.loading = 0; }
  }
  receive() {
    // Called by both the market poll and the normal cloud sync. No sale is
    // dropped if the seller is offline, in a raid or already trading.
    if (!this.member() || this.trading || !online() || !visible() || this.sync.busy() || !this.ready()) return;
    if (Date.now() < (this.retryAt || 0)) return;
    this.retryAt = Date.now() + 10000;
    void this.act('collect', {}).then(() => { this.retryAt = 0; }).catch(() => { /* pending stays on the server */ });
  }
  async act(action, fields, charge = action === 'sell' ? fields.fee : 0) {
    const p = this.profile();
    if (!this.member(p) || !online()) throw Error('玩家交易需要登录并联网。');
    if (this.trading || !this.ready() || this.sync.busy()) throw Error('正在同步，请稍后再试。');
    const active = () => this.profile() === p && this.member(p) && this.ready();
    const reserved = usesCash(p) && charge > savedMoney(p);
    let confirmed = false;
    this.trading = true;
    try {
      if (saveForMarket(p, charge, () => this.save()) !== true) throw Error('请先保存本机进度。');
      const result = await this.sync.trade(action, fields, active, (next, receipt, prior) => {
        confirmed = true;
        if (action === 'sell') {
          const selected = new Set(fields.uids);
          p.stash.items = p.stash.items.filter(e => !selected.has(e.item.uid));
        }
        p._sdcMarket = next._sdcMarket;
        const s = fleaOf(p);
        s.reserved = next.flea.reserved;
        if (action === 'collect') {
          // A payout arrives as a letter, never a balance overwrite. A local craft or
          // merchant trade may have changed this inventory while the receipt was in flight.
          s.rating = Math.round((s.rating + next.flea.rating - (prior.flea?.rating || 0)) * 1e4) / 1e4;
          s.log = [...next.flea.log.slice(0, receipt.sales), ...s.log].slice(0, 30);
          let seq = p.mail?.seq || 0;
          const list = next.mail.box.ragman.list.filter(m => m.i > (prior.mail?.seq || 0))
            .map(m => ({ ...m, i: ++seq }));
          if (list.length !== receipt.sales + (receipt.returned || 0)) throw Error('请同步后核对交易来信。');
          if (receipt.returned) restoreItemUids([JSON.parse(JSON.stringify(p)), list]);
          receiveMarketMail(p, { seq, box: { ragman: { list } } });
        } else {
          confirmMarket(p, charge, next, action === 'buy' ? receipt.sum : action === 'sell' ? receipt.fee : 0);
          s.rating = next.flea.rating; s.log = next.flea.log;
        }
        if (action !== 'collect' && next.mail && next.mail.seq > (p.mail?.seq || 0)) {
          restoreItemUids(next);
          const messages = receiveMarketMail(p, next.mail);
          if (action === 'buy') {
            // The paid goods were first persisted as mail: a full stash, reload or
            // lost response cannot lose them. Auto-move only this purchase.
            const delivered = messages.filter(m => m.i === receipt.mail && m.k === 'bought');
            if (delivered.length !== 1) throw Error('请到消息中核对购买结果。');
            const moved = takeAll(p, delivered);
            receipt.inMail = moved.left > 0;
          }
        }
        if (this.save() !== true) throw Error('交易已确认，请重新载入账号进度。');
      });
      if (this.listeners.size) {
        await this.refresh();
        if (action === 'collect') this.notify();
      }
      return result;
    } catch (err) {
      // Undo only a definite business refusal, never an uncertain write, account
      // conflict, or an exception while applying an already confirmed receipt.
      if (reserved && !confirmed && [400,403,409].includes(err.status) &&
          ['bad_trade','trade_rule','changed','moved','owner','fee_changed'].includes(err.code) &&
          active() && !this.sync.busy() && !this.sync.frozen) {
        if (this.save() !== true) throw Error('未成交，金额已保留。请检查本机空间并重新同步。');
      }
      if (this.listeners.size) void this.refresh();
      throw err;
    } finally { this.trading = false; }
  }
  sell(items, price, pack) {
    const p = this.profile();
    if (!items.length || !validCount(price) || price > 999999999) throw Error('请先选择物品并填好价格。');
    for (const it of items) { const reason = whyNot(p, it); if (reason) throw Error(reason); }
    const { fee } = quote(p, items, price, pack);
    return this.act('sell', { uids: items.map(it => it.uid), key: items[0].id, price, pack, fee });
  }
  buy(o, n) {
    const latest = o.kind === 'stock' ? this.slots.get(o.slot) : this.offers.find(x => x.id === o.id);
    if (!this.available || latest?.id !== o.id || latest.left !== o.left || latest.price !== o.price || latest.expires <= this.now()) throw Error('报价已变化或售出，请刷新后重新确认。');
    if (!validCount(n) || n > latest.left || latest.pack && n !== latest.left) return Promise.reject(Error('请核对购买数量。'));
    return this.act('buy', { id: o.id, price: o.price, left: o.left, n }, latest.price * (latest.pack ? 1 : n));
  }
  cancel(o) {
    if (!this.available || !this.mine.some(x => x.id === o.id && x.left === o.left)) throw Error('挂单已变化，请刷新后重新确认。');
    return this.act('cancel', { id: o.id, left: o.left });
  }
}
