// Device-only reference prices. Never call an upstream from a player device and
// never store market data in the profile or the localStorage save quota.
const ID = /^[0-9a-f]{24}$/, LIMIT = 20000, REST = './__api/flea/snapshot';
const positive = n => Number.isFinite(n) && n > 0 && n <= 1e12;
const mod = source => source === 'liveflea' || source === 'liveflea-gitee';
const validPrice = (price, source) => mod(source) ? Number.isSafeInteger(price) && price > 0 && price <= 999999999 : positive(price);
const isWeb = () => !globalThis.location || /^https?:$/.test(globalThis.location.protocol);
const offline = () => globalThis.navigator?.onLine === false;

function decodeCache(record) {
  if (record?.schema !== 1 || !(mod(record.source) || record.source === 'tarkov.dev') ||
      !Number.isSafeInteger(record.checkedAt) || record.checkedAt <= 0 || record.checkedAt > Date.now() + 300000 ||
      !Array.isArray(record.rows) || !record.rows.length || record.rows.length > LIMIT) return null;
  const result = new Map();
  for (const entry of record.rows) {
    if (!Array.isArray(entry) || entry.length !== 2) return null;
    const [id, price] = entry;
    if (typeof id !== 'string' || !ID.test(id) || result.has(id) || !validPrice(price, record.source)) return null;
    result.set(id, price);
  }
  return result;
}

// One compact, atomic snapshot per origin. Read/compare/write in the same IDB
// transaction so an old tab finishing late cannot overwrite a newer check.
function deviceCache(update) {
  return new Promise(resolve => {
    let db, done = false;
    const finish = value => {
      clearTimeout(timeout); done = true; db?.close(); resolve(value);
    };
    const timeout = setTimeout(() => finish(null), 1500);
    try {
      const req = globalThis.indexedDB.open('sdc_flea_prices', 1);
      req.onblocked = req.onerror = () => finish(null);
      req.onupgradeneeded = () => req.result.createObjectStore('prices');
      req.onsuccess = () => {
        db = req.result;
        if (done) return db.close();
        try {
          const tx = db.transaction('prices', update ? 'readwrite' : 'readonly');
          const store = tx.objectStore('prices'), old = store.get('current');
          old.onsuccess = () => {
            if (update && !(old.result?.checkedAt > update.checkedAt && decodeCache(old.result))) store.put(update, 'current');
          };
          tx.oncomplete = () => finish(old.result);
          tx.onerror = tx.onabort = () => finish(null);
        } catch { finish(null); }
      };
    } catch { finish(null); } // storage disabled or unavailable
  });
}

export class FleaPriceFeed {
  constructor({ fetch = (...a) => globalThis.fetch(...a), EventSource = globalThis.EventSource,
    clock = () => globalThis.performance?.now?.() ?? Date.now(), timer = (f, ms) => setTimeout(f, ms),
    cancel = id => clearTimeout(id), cache = deviceCache,
    source = globalThis.document?.querySelector?.('meta[name="sdc-flea"]')?.content } = {}) {
    Object.assign(this, { fetch, EventSource, clock, timer, cancel, cache });
    this.items = new Map(); this.listeners = new Set(); this.revision = 0;
    this.cached = new Map(); this.cachedAt = 0; this.cacheSource = source;
    this.meta = null; this.checked = 0; this.serverTime = 0; this.at = 0; this.status = 'offline'; this.running = false; this.failures = 0;
    this.generation = 0;
  }
  emit() { this.revision++; for (const f of this.listeners) { try { f(); } catch (error) { console.error('Flea view refresh failed', error); } } }
  allowed() { return !this.account || !!this.account()?.token; }
  restore() {
    if (!this.allowed()) return Promise.resolve();
    return this.restoring ??= (async () => {
      try {
        const record = await this.cache();
        const saved = decodeCache(record);
        if (!saved || this.cacheSource && this.cacheSource !== record.source || this.cachedAt >= record.checkedAt) return;
        this.cached = saved; this.cachedAt = record.checkedAt; this.cacheSource = record.source;
        this.emit();
      } catch { /* cache miss: stay with the game's own simulation */ }
    })();
  }
  // Game lifetime: one startup sync and a light, conditional check each hour
  // outside the market. No SSE connection in a raid. Opening the view wins.
  prime() {
    if (!this.allowed()) return Promise.resolve();
    if (this.priming) return this.priming;
    if (isWeb() && globalThis.window?.addEventListener && !this.onResume) {
      this.onResume = () => {
        if (!this.running && !offline() && globalThis.document?.visibilityState !== 'hidden') {
          if (this.status !== 'ready' || this.clock() >= this.nextCheck) this.prime();
          else this.schedulePrime();
        }
      };
      globalThis.window.addEventListener('online', this.onResume);
      globalThis.document?.addEventListener?.('visibilitychange', this.onResume);
    }
    this.cancel(this.primeTimer);
    return this.priming = (async () => {
      const generation = this.generation;
      await this.restore();
      if (!this.allowed() || this.running || generation !== this.generation || !isWeb() || offline() || globalThis.document?.visibilityState === 'hidden') return;
      const controller = this.warming = new AbortController();
      const timeout = this.timer(() => controller.abort(), 12000);
      try {
        const data = await this.request(controller);
        if (generation === this.generation && !offline()) this.accept(data, data?.baseVersion != null);
      } catch {
        if (generation === this.generation) { this.status = 'offline'; this.nextCheck = this.clock() + 300000; }
      }
      finally { this.cancel(timeout); this.warming = null; }
    })().finally(() => { this.priming = null; this.schedulePrime(); });
  }
  schedulePrime() {
    this.cancel(this.primeTimer);
    if (!this.allowed() || !this.onResume || this.running || offline() || globalThis.document?.visibilityState === 'hidden') return;
    const delay = this.nextCheck - this.clock();
    this.primeTimer = this.timer(() => this.prime(), delay > 0 ? delay : 300000);
  }
  async request(controller) {
    const headers = {};
    if (this.account) {
      const rec = this.account();
      if (!rec?.token) throw Error('请先登录。');
      headers.Authorization = 'Bearer ' + rec.token;
    }
    if (this.meta && mod(this.meta.source) && this.items.size) headers['X-Flea-Version'] = this.meta.epoch + ':' + this.meta.version;
    const response = await this.fetch(REST, { cache: 'no-store', signal: controller.signal, headers });
    if (!response.ok) throw Error('Quotes unavailable');
    return response.json();
  }
  remember(source, checkedAt, rows) {
    // Preserve earlier per-template references when the mod only publishes a
    // partial list. Don't merge different sources or invent an unavailable offer.
    if (this.cacheSource !== source) {
      this.cached.clear(); this.cachedAt = 0; this.cacheSource = source;
    }
    if (!Number.isFinite(checkedAt) || checkedAt < this.cachedAt || !rows.size) return;
    const current = new Map();
    for (const [id, row] of rows) {
      if (row.price && row.lastOfferCount !== 0 && (mod(source) || row.validScan)) current.set(id, row.price);
    }
    if (!current.size) return;
    if (mod(source)) for (const [id, price] of this.cached) {
      if (current.size >= LIMIT) break;
      if (!current.has(id)) current.set(id, price);
    }
    this.cached = current; this.cachedAt = checkedAt;
    const record = { schema: 1, source, checkedAt, rows: [...current] };
    this.saving = Promise.resolve().then(() => this.cache(record)).catch(() => {}); // quota: memory stays usable
  }
  accept(data, delta = false) {
    const source = data?.source, referenceOnly = mod(source);
    const now = Date.parse(data?.serverTime), checked = Date.parse(data?.checkedAt);
    if (data?.schema !== 1 || !referenceOnly && source !== 'tarkov.dev' ||
        data.mode !== (source === 'liveflea-gitee' ? 'spt' : 'pve') ||
        !Number.isSafeInteger(data.version) || data.version < 0 || typeof data.epoch !== 'string' || !/^[\w-]{1,80}$/.test(data.epoch) ||
        !['ready', 'degraded', 'unavailable'].includes(data.status) ||
        !Number.isFinite(now) || !Number.isFinite(data.maxAgeSeconds) || data.maxAgeSeconds < 60 || data.maxAgeSeconds > 86400 ||
        data.status !== 'unavailable' && (!(checked > 0) || checked > now + 300000) ||
        !data.items || typeof data.items !== 'object' || Array.isArray(data.items) ||
        (data.removed != null && (!delta || !Array.isArray(data.removed) || data.removed.length > LIMIT))) throw Error('Invalid quote snapshot');
    if (delta && (!this.meta || source !== this.meta.source || data.epoch !== this.meta.epoch ||
        data.baseVersion !== this.meta.version || data.version < data.baseVersion)) throw Error('Quote revision gap');
    const changes = Object.entries(data.items);
    if (changes.length > LIMIT) throw Error('Oversize snapshot');
    const heartbeat = delta && !changes.length && !data.removed?.length;
    const next = heartbeat ? this.items : delta ? new Map(this.items) : new Map();
    for (const [id, row] of changes) {
      if (!ID.test(id) || row?.id !== id) throw Error('Invalid template ID');
      if (referenceOnly) {
        if (!validPrice(row.price, source)) throw Error('Invalid reference price');
        next.set(id, { id, price: row.price });
      } else {
        const scan = Date.parse(row.lastScan);
        next.set(id, { id, price: positive(row.price) ? row.price : null,
          avg24hPrice: positive(row.avg24hPrice) ? row.avg24hPrice : null, lastOfferCount: row.lastOfferCount,
          lastScan: row.lastScan, validScan: Number.isFinite(scan) && scan <= now + 300000, status: row.status });
      }
    }
    for (const id of data.removed || []) {
      if (typeof id !== 'string' || !ID.test(id)) throw Error('Invalid removed ID');
      next.delete(id);
    }
    if (next.size > LIMIT || (data.status === 'unavailable' ? next.size > 0 : !next.size && (!delta || referenceOnly))) throw Error('Invalid snapshot size');
    const changed = !heartbeat || this.status !== data.status || this.meta?.version !== data.version || this.clock() - this.at > 90000;
    const refresh = changed || this.meta?.checkedAt !== data.checkedAt;
    this.checked = checked; this.serverTime = now;
    this.nextCheck = this.clock() + (data.status === 'ready' ? Math.max(30000, Math.min(3600000, 3605000 + checked - now)) : 300000);
    this.items = next; this.meta = data; this.at = this.clock(); this.status = data.status;
    if (refresh && (checked !== this.cachedAt || !heartbeat || this.cacheSource !== source)) this.remember(source, checked, next);
    if (changed) this.emit();
  }
  quote(id) {
    if (!this.allowed()) return { status:'missing', price:null, avg24hPrice:null, via:null, usable:false };
    const row = this.items.get(id), source = this.meta?.source ?? this.cacheSource, referenceOnly = mod(source);
    const elapsed = Math.max(0, this.clock() - this.at);
    const connected = (this.status === 'ready' || this.status === 'degraded') && elapsed <= 90000 &&
      !this.networkOffline && !offline() && !(this.cachedAt > this.checked);
    if (!connected || referenceOnly && (!row || this.status === 'degraded')) {
      const price = this.cached.get(id);
      if (price) return { id, price, source, referenceOnly, via: 'cache', status: 'cached', usable: true, avg24hPrice: null };
    }
    if (!row || !connected) return { status: 'missing', price: null, avg24hPrice: null, via: null, usable: false };
    if (referenceOnly) return { ...row, source, referenceOnly, via: 'server', status: 'reference', usable: true, avg24hPrice: null };
    // Legacy provider quotes have real scan metadata; old scans stay distinguishable.
    const now = this.serverTime + elapsed, limit = this.meta.maxAgeSeconds * 1000;
    const status = !row.price || row.lastOfferCount === 0 ? 'no_quote' : !row.validScan ? 'invalid_time' :
      now - this.checked > limit || now - Date.parse(row.lastScan) > limit || row.status !== 'fresh' ? 'expired' : 'fresh';
    const usable = status === 'fresh' || status === 'expired';
    return { ...row, source, referenceOnly, status, usable, via: usable ? 'server' : null };
  }
  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  start() {
    if (!this.allowed() || this.running) return;
    this.restore();
    if (!isWeb()) return; // bundled offline app has no same-origin API
    this.cancel(this.primeTimer);
    this.warming?.abort();
    this.running = true;
    this.networkOffline = offline();
    this.onOffline = () => {
      this.networkOffline = true; this.generation++;
      this.stream?.close(); this.stream = null; this.controller?.abort();
      this.cancel(this.retryTimer); this.cancel(this.watchdog); this.status = 'offline'; this.emit();
    };
    this.onOnline = () => { if (this.running && this.networkOffline) { this.networkOffline = false; this.failures = 0; this.connect(); } };
    globalThis.window?.addEventListener('offline', this.onOffline);
    globalThis.window?.addEventListener('online', this.onOnline);
    if (this.networkOffline) this.onOffline();
    this.connect();
  }
  stop() {
    this.running = false; this.status = 'offline'; this.warming?.abort(); this.generation++;
    globalThis.window?.removeEventListener('offline', this.onOffline);
    globalThis.window?.removeEventListener('online', this.onOnline);
    this.stream?.close(); this.stream = null; this.controller?.abort();
    this.cancel(this.retryTimer); this.cancel(this.watchdog);
    this.schedulePrime();
  }
  connect() {
    if (!this.allowed() || !this.running || this.networkOffline) return;
    const generation = ++this.generation;
    const active = () => this.running && this.generation === generation;
    let failed = false;
    const retry = () => {
      if (!active() || failed) return; failed = true;
      this.stream?.close(); this.stream = null; this.cancel(this.watchdog);
      if (this.status !== 'offline') { this.status = 'offline'; this.emit(); }
      const ms = Math.min(60000, 1000 * 2 ** Math.min(this.failures++, 6)) * (.85 + Math.random() * .3);
      this.retryTimer = this.timer(() => this.connect(), ms);
    };
    const alive = () => { this.cancel(this.watchdog); this.watchdog = this.timer(retry, 45000); };
    // Native EventSource cannot send the account header. Never put login details in a URL.
    if (!this.account && this.EventSource && this.failures < 3) {
      try {
        this.stream = new this.EventSource('./__api/flea/stream');
        for (const event of ['snapshot', 'change']) this.stream.addEventListener(event, e => {
          if (!active() || failed) return;
          try { this.accept(JSON.parse(e.data), event === 'change'); this.failures = 0; alive(); } catch { retry(); }
        });
        this.stream.onerror = retry; alive();
      } catch { retry(); }
    } else {
      const controller = this.controller = new AbortController();
      const timeout = this.timer(() => controller.abort(), 12000);
      this.request(controller).then(data => {
        if (!active()) return; this.accept(data, data?.baseVersion != null); this.failures = 0;
        this.retryTimer = this.timer(() => this.connect(), 30000);
      }).catch(retry).finally(() => this.cancel(timeout));
    }
  }
}
export const fleaPrices = new FleaPriceFeed();
fleaPrices.account = () => null; // opt in only after account setup
