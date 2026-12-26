import { withAccess, fenced } from './raidGuard.js';
// Account operations are serialized. Keep credentials and the live slot pointer in ONE storage item.
// Neither the global v1 save, the v1 account record nor any old undo file is a source of cloud data.
import { PROFILE, SETTINGS, PRESTIGE, KEYS, RECORD, partition, record, checkOwner, digest, writeSafe } from './saveStore.js';

const DEVICE = 'sdc_device_v1', QUIET = ['sdc_online_v1', 'sdc_map'];
const parked = subject => 'sdc2:parked:' + subject;
const parse = text => { try { return JSON.parse(text); } catch { return null; } };
const slot = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join('');
export class ApiError extends Error {
  constructor(message, code, status = 0, body = {}) {
    super(message); Object.assign(this, { code, status, body });
  }
}
const stale = () => new ApiError('账号或进度已经变化，请先刷新并同步。', 'changed');
const dirty = () => new ApiError('这台设备还有进度没同步，请先同步再试。', 'dirty');
function valid(data, subject) {
  checkOwner(data[PROFILE], subject);
  if (PRESTIGE in data) checkOwner(JSON.parse(data[PRESTIGE]).save, subject);
}
function discard(storage) {
  for (const key of Object.keys(KEYS)) for (const suffix of ['', '_bak', '_seal']) {
    try { storage.removeItem(key + suffix); } catch {}
  }
}

export class AccountSync {
  constructor({ storage = globalThis.localStorage, fetch = (...args) => globalThis.fetch(...args),
    base = './__api/', deviceKeys = [], defaults = {}, deviceName = '网页', busy = () => false,
    onConflict = async () => { throw dirty(); }, onReplaced = () => {}, delay = 1200 } = {}) {
    Object.assign(this, { storage, fetch, base, deviceKeys: new Set(deviceKeys), defaults, busy, onConflict, onReplaced, delay });
    this.snapshot = storage.getItem(RECORD);
    this.rec = record(this.snapshot);
    this.status = this.loggedIn ? 'idle' : this.rec ? 'expired' : 'guest';
    this.listeners = new Set();
    this.timer = this.at = this.fails = 0;
    this.running = null;
    let id = storage.getItem(DEVICE);
    if (!id) {
      id = Math.random().toString(36).slice(2, 10);
      try { storage.setItem(DEVICE, id); } catch {}
    }
    this.device = { id, name: deviceName };
  }
  get loggedIn() { return !!this.rec?.token; }
  get name() { return this.rec?.name || ''; }
  get nickname() { return this.rec?.nickname || ''; }
  rename(nickname, previous = this.nickname) {
    const subject = this.rec?.subject;
    return this.serial(async () => {
      this.requireLogin();
      if (!subject || subject !== this.rec.subject) throw stale();
      if (this.nickname === nickname) return nickname;
      let r;
      try { r = await this.request('nickname', { nickname, previous }); }
      catch (err) {
        if (err.code === 'nickname_changed' && typeof err.body.nickname === 'string') {
          this.keep({ nickname: err.body.nickname }); this.set(this.status);
        }
        throw err;
      }
      if (r.subject !== subject || typeof r.nickname !== 'string' || !r.nickname) throw stale();
      this.keep({ nickname: r.nickname }); this.set(this.status);
      return r.nickname;
    });
  }
  set(status) { this.status = status; for (const f of this.listeners) f(status); }
  matches() { return this.snapshot === this.storage.getItem(RECORD); }
  guard() { if (fenced() || !this.matches()) throw stale(); }
  requireLogin() { this.guard(); if (!this.loggedIn) throw new ApiError('请先登录原账号。', 'expired'); }
  activate(next) {
    this.guard();
    const text = next ? JSON.stringify(next) : null;
    if (text) this.storage.setItem(RECORD, text); else this.storage.removeItem(RECORD);
    this.snapshot = text;
    this.rec = next;
  }
  keep(patch) { this.activate({ ...this.rec, ...patch }); }
  get area() { return partition(this.storage, this.rec, () => this.guard()); }
  has() { return this.area.getItem(PROFILE) !== null; }
  canPlay() {
    return this.matches() && (!this.rec || this.loggedIn && (this.has() ||
      this.area.getItem(PROFILE + '_bak') !== null || !this.rec.rev && !this.rec.pending));
  }
  local(area = this.area) {
    const data = {};
    for (const k of Object.keys(KEYS)) {
      const v = area.getItem(k);
      if (v !== null) data[k] = v;
    }
    const s = parse(data[SETTINGS]);
    if (s) {
      for (const k of this.deviceKeys) delete s[k];
      data[SETTINGS] = JSON.stringify(s);
    } else delete data[SETTINGS];
    return data;
  }
  mark(data = this.local()) {
    return digest(JSON.stringify(Object.keys(KEYS).filter(k => k in data && !QUIET.includes(k)).map(k => [k, data[k]])));
  }
  get dirty() { return this.has() && this.mark() !== this.rec?.mark; }
  // Merge only device-specific preferences from this device, never its profile or nickname.
  mergeSettings(source, target) {
    const mine = parse(source) || {}, next = { ...this.defaults, ...parse(target) };
    for (const k of this.deviceKeys) {
      if (k in mine) next[k] = mine[k];
      else if (k in this.defaults) next[k] = this.defaults[k];
      else delete next[k];
    }
    return JSON.stringify(next);
  }
  stage(subject, data, rev, epoch) {
    if (data) valid(data, subject);
    const next = { subject, slot: slot(), rev, epoch }, st = partition(this.storage, next);
    try {
      for (const key of Object.keys(KEYS)) if (key !== SETTINGS && typeof data?.[key] === 'string') st.setItem(key, data[key]);
      st.setItem(SETTINGS, this.mergeSettings(this.area.getItem(SETTINGS), data?.[SETTINGS]));
      if (data && st.getItem(PROFILE) !== data[PROFILE]) throw Error();
      next.mark = this.mark(this.local(st));
      return next;
    } catch {
      discard(st);
      throw new ApiError('本机空间不足，未能准备新存档。原进度还在。', 'quota');
    }
  }
  park() {
    if (!this.rec) return;
    const { token, ...rest } = this.rec;
    this.storage.setItem(parked(rest.subject), JSON.stringify(rest));
  }
  detach() {
    this.guard(); clearTimeout(this.timer);
    if (this.rec) {
      this.park();
      this.storage.setItem(SETTINGS, this.mergeSettings(this.area.getItem(SETTINGS), this.storage.getItem(SETTINGS)));
    }
    this.activate(null); this.set('guest');
  }
  serial(fn) {
    const run = () => withAccess(() => { this.guard(); return fn(); });
    const p = (this.running || Promise.resolve()).then(run);
    const tail = p.catch(() => {}).then(() => { if (this.running === tail) this.running = null; });
    this.running = tail;
    return p;
  }
  async request(path, body, token = this.rec?.token, subject = this.rec?.subject) {
    this.guard();
    const browsing = !body && (path === 'market' || path.startsWith('market?'));
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), body?.data || body?.file ? 60000 : browsing ? 6000 : 15000);
    let r, out;
    try {
      r = await this.fetch(this.base + path, {
        method: body ? 'POST' : 'GET', cache: 'no-store', signal: stop.signal,
        headers: { ...(body && { 'Content-Type': 'application/json' }), ...(token && { Authorization: 'Bearer ' + token }) },
        ...(body && { body: JSON.stringify({ ...body, device: this.device }) })
      });
      out = await r.json();
    } catch { throw new ApiError('未收到服务器确认，本机进度已保留。请联网后核对账号历史。', 'offline'); }
    finally { clearTimeout(timer); }
    this.guard();
    if (!r.ok) {
      if (r.status === 401 && out.error === 'expired' && token && token === this.rec?.token) {
        this.keep({ token: null }); this.set('expired');
      }
      throw new ApiError(out.message || '服务器出错了。', out.error, r.status, out);
    }
    if (token && out.subject && out.subject !== subject) throw stale();
    return out;
  }
  enter(kind, name, password) {
    return this.serial(async () => {
      if (this.loggedIn || !['register', 'login'].includes(kind) || this.busy()) throw stale();
      const r = await this.request(kind, { name, password, protocol: 2 }, null);
      if (!/^[0-9a-f]{32}$/.test(r.subject) || !r.token || this.busy()) throw stale();
      const same = this.rec?.subject === r.subject;
      const saved = same ? this.rec : record(this.storage.getItem(parked(r.subject)));
      let next, fresh;
      if (saved?.subject === r.subject) {
        next = saved;
        const st = partition(this.storage, next);
        if (!same) st.setItem(SETTINGS, this.mergeSettings(this.area.getItem(SETTINGS), st.getItem(SETTINGS)));
      } else {
        const cloud = r.save && await this.request('save', undefined, r.token, r.subject);
        if (cloud && (cloud.subject !== r.subject || cloud.rev !== r.save.rev)) throw stale();
        fresh = next = this.stage(r.subject, cloud?.data, cloud?.rev || 0, r.epoch);
      }
      try {
        if (!same) this.park();
        this.activate({ ...next, name: r.name, nickname: r.nickname, id: r.id, token: r.token, pending: !!r.save });
      } catch (e) { if (fresh) discard(partition(this.storage, fresh)); throw e; }
      this.storage.removeItem(parked(r.subject));
      this.set('idle');
      this.onReplaced({ switched: true });
      return 'entered';
    });
  }
  logout() {
    return this.serial(async () => {
      this.requireLogin();
      if (this.busy()) throw stale();
      if (await this.once({ strict: true }) !== 'ok' || this.dirty) throw dirty();
      await this.request('logout', {});
      this.detach();  // Also parks any last local edit made while waiting for logout.
    });
  }

  sync(options = {}) {
    const p = this.serial(() => this.once(options));
    if (options.strict) return p;
    return p.catch(() => { this.set('stale'); return 'stale'; });
  }
  async once({ strict = false } = {}) {
    clearTimeout(this.timer); this.timer = 0;
    if (!this.loggedIn) return this.status;
    try {
      if (this.dirty) this.set('saving');
      const { save, subject, epoch, marketStamp, marketPending, nickname } = await this.request('me');
      if (subject !== this.rec.subject) throw stale();
      if (nickname && nickname !== this.nickname) { this.keep({ nickname }); this.set(this.status); }
      const base = save?.rev || 0;
      this.fails = 0;
      if (this.has()) valid(this.local(), subject);
      else if (this.area.getItem(PROFILE + '_bak') !== null)
        throw new ApiError('本机主存档缺失，已保留轮换副本。请先进入游戏检查进度。', 'backup');
      if (this.rec.pending) this.keep({ pending: false });
      if (epoch === this.rec.epoch && base > this.rec.rev && this.rec.sent && save.mark === this.rec.sent) {
        this.keep({ rev: base, mark: this.rec.sent, sent: null });
      }
      // An interrupted restore might have reached the server. Never silently pick a side.
      const moved = this.rec.epoch !== epoch || base < this.rec.rev || !!this.rec.uncertain;
      if (this.rec.uncertain && this.rec.epoch === epoch && this.rec.rev === base) {
        this.keep({ uncertain: undefined });
        this.later(300);
        return 'stale';
      }
      if (moved || this.rec.rev !== base || save && !this.has()) {
        if (this.busy()) { this.set('stale'); return 'stale'; }
        if (!save) {
          if (this.has() || this.rec.rev) throw new ApiError('服务器回退后找不到原进度，本机已保留。请联系管理员核实。', 'rollback');
          this.keep({ epoch });
        } else {
          const mark = this.mark();
          let localWins = false;
          if (this.has() && (this.dirty || moved)) {
            this.set('conflict');
            const data = this.local();
            const traded = marketStamp !== undefined && (parse(data[PROFILE])?._sdcMarket ?? null) !== marketStamp;
            const choice = await this.onConflict({ server: save, traded, local: { data, at: Number((this.area.getItem(PROFILE + '_seal') || '').split('|')[0]) } });
            this.guard();
            if (this.busy() || mark !== this.mark() || !['local', 'server'].includes(choice)) throw stale();
            if (traded && choice === 'local') throw stale();
            localWins = choice === 'local';
            if (!localWins) await this.request('save', { data, mark, aside: true, base, epoch });
          }
          if (localWins) await this.push(base, epoch, true);
          else {
            const row = await this.request('save');
            if (this.busy() || row.rev !== base || mark !== this.mark()) throw stale();
            this.replace(this.stage(subject, row.data, base, epoch), false);
            return 'pulled';
          }
        }
      } else if (this.dirty) await this.push(base, epoch);
      this.at = Date.now(); this.set('ok');
      if (marketPending) this.onMarketPending?.();
    } catch (e) {
      if (e.code !== 'expired') {
        this.why = e.message; this.set(e.code === 'offline' ? 'offline' : 'error');
        this.later(e.code === 'conflict' ? 300 : Math.min(60000, 4000 * 2 ** this.fails++));
      }
      if (strict) throw e;
    }
    return this.status;
  }
  async push(base, epoch, keep = false) {
    const data = this.local(), mark = this.mark(data);
    valid(data, this.rec.subject);
    this.keep({ sent: mark });
    const result = await this.request('save', { base, epoch, data, mark, keep });
    this.keep({ rev: result.rev, epoch, mark, sent: null, uncertain: undefined });
    if (this.dirty) this.later();
  }
  // Server-authoritative trade, serialized with cloud sync, logout, save restore and raid start.
  // No optimistic debits or local exchange on error. Retrying uses the very same operation ID.
  trade(action, fields, active, apply) {
    const subject = this.rec?.subject;
    return this.serial(async () => {
      this.requireLogin();
      const safe = () => this.rec.subject === subject && !this.busy() && active();
      if (!safe()) throw stale();
      if (this.dirty || this.rec.pending || this.rec.sent || this.rec.uncertain) {
        if (await this.once({ strict: true }) !== 'ok' || this.dirty || !safe()) throw dirty();
      }
      const { rev: base, epoch } = this.rec, before = this.local(), op = slot();
      const request = () => this.request('market/' + action, { ...fields, base, epoch, op });
      let reply;
      try {
        try { reply = await request(); }
        catch (e) {
          if (e.code !== 'offline' || !safe() || globalThis.navigator?.onLine === false) throw e;
          reply = await request();
        }
        if (reply.op !== op || reply.epoch !== epoch || reply.subject !== subject) throw stale();
        if (action === 'collect' && reply.result?.sales === 0 && reply.rev === base) return reply.result;
        if (!Number.isSafeInteger(reply.rev) || reply.rev <= base || !safe()) throw stale();
        const concurrent = this.area.getItem(PROFILE) !== before[PROFILE];
        // Collect only appends mail and adjusts rating/log. Preserve a local stash edit made
        // in flight, but never rebase a buy/sell/cancel or a switch to a different profile.
        const prior = action === 'collect' ? checkOwner(before[PROFILE], subject) : null;
        if (concurrent) {
          const latest = checkOwner(this.area.getItem(PROFILE), subject);
          if (!prior || latest._sdcMarket !== prior._sdcMarket || latest.created !== prior.created) throw stale();
        }
        const profile = checkOwner(reply.profile, subject);
        if (!/^[0-9a-f]{32}$/.test(profile._sdcMarket)) throw stale();
        // First persist the confirmed receipt, including unclaimed deliveries, then update UI.
        if (!concurrent) writeSafe(PROFILE, reply.profile, this.area);
        // When collecting alongside another edit, persist the combined state before
        // advancing the pointer. A failed write cannot mark an old profile as current.
        if (concurrent) apply(profile, reply.result, prior);
        this.keep({ rev: reply.rev, mark: this.mark({ ...before, [PROFILE]: reply.profile }), sent: null, undo: null });
        this.at = reply.at; this.set('ok');
        if (!concurrent) apply(profile, reply.result, prior);
        if (this.dirty) this.later();
        return reply.result;
      } catch (e) {
        if (reply && this.matches()) {
          // Commit succeeded but the view/storage changed. Reopen authoritative data instead
          // of allowing the obsolete in-memory inventory to overwrite the new version.
          this.set('stale'); this.onReplaced({ market: true });
        } else if (['conflict', 'duplicate', 'offline', 'market_changed'].includes(e.code)) {
          this.set(e.code === 'offline' ? 'offline' : 'stale'); this.later(500);
        }
        throw e;
      }
    });
  }
  replace(next, old, undo = this.rec.undo) {
    const before = partition(this.storage, this.rec);
    try { this.keep({ ...next, sent: null, pending: false, uncertain: undefined, undo }); }
    catch (e) { discard(partition(this.storage, next)); throw e; }
    // Only after the atomic switch. Discard uses an unguarded view of the old slot.
    if (before.subject === next.subject) discard(before);
    this.at = Date.now(); this.set('ok');
    this.onReplaced({ old });
  }
  history() { this.requireLogin(); return this.request('history').then(r => r.saves); }
  exportFile() {
    return this.serial(async () => {
      this.requireLogin();
      if (this.busy() || await this.once({ strict: true }) !== 'ok' || this.dirty) throw dirty();
      if (!this.rec.rev) throw new ApiError('还没有云存档，请先开始游戏并同步。', 'empty');
      return (await this.request('backup/export', { rev: this.rec.rev })).file;
    });
  }
  importFile(file, confirm) { return this.recover({ file }, confirm); }
  restore(rev) { return this.recover({ rev }, () => true); }
  undo() {
    if (!this.rec?.undo) throw new ApiError('没有可撤销的导入。', 'empty');
    return this.restore(this.rec.undo);
  }
  recover(source, confirm) {
    const expected = this.rec?.subject;
    return this.serial(async () => {
      this.requireLogin();
      if (this.busy() || expected !== this.rec.subject) throw stale();
      // Validate BEFORE any sync, confirmation, writes or side effects. Don't pull over dirty progress.
      const preview = await this.request('backup/preview', source);
      valid(preview.data, expected);
      if (this.rec.uncertain) throw new ApiError('上次恢复还没有收到确认，请先同步核对账号进度。', 'uncertain');
      if (this.dirty) throw dirty();
      if (!await confirm(preview)) return 'cancelled';
      this.guard();
      if (this.busy() || this.dirty) throw stale();
      const { rev: base, epoch } = this.rec;
      const next = this.stage(expected, preview.data, preview.rev, epoch);
      let result;
      try {
        // Reserve space for the activation record and persist the ambiguity before the network call.
        this.keep({ uncertain: true, sent: null });
        result = await this.request('backup/restore', { ...source, base, epoch });
        if (this.busy() || this.dirty || result.previous !== base) throw stale();
      } catch (e) {
        discard(partition(this.storage, next));
        if (e.status && e.status < 500 && this.matches()) this.keep({ uncertain: undefined });
        throw e;
      }
      next.rev = result.rev;
      try { this.replace(next, true, 'file' in source ? base : null); }
      catch { throw new ApiError('账号已恢复，本机切换未完成。请保留本机数据，联网后核对账号历史。', 'activation'); }
      return 'restored';
    });
  }
  later(ms = this.delay) {
    if (!this.loggedIn || !this.matches()) return;
    clearTimeout(this.timer); this.timer = setTimeout(() => { void this.sync(); }, ms);
  }
  poll() { if (!this.running && !this.timer && this.loggedIn && !this.busy()) void this.sync(); }
  wrote() { if (this.status !== 'conflict') this.later(); }
}
