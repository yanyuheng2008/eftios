// workpool.js - 后台线程池: 载图时主线程上的重活 (地形法线、灯光块解包、贴图重排、散落物摆放) 搬到 Worker 做。活的内容在 jobs.js
//   没有 Worker / 还没起来 / 报错 / 超时 → 当场在主线程做 (调用方给的 local), 画面和数值不变, 只是没省到时间
//   开几个: 先看处理器核数和内存, 再实测 —— 每多开一个就和已有的一起算同一道题, 各自的速度掉到单独算的六成以下就不要这一个 (核不够或系统在限速)
//   localStorage.sdc_pool: '0' = 关掉, 数字 = 固定开几个 (对照用)。看状态: pool.info()
import { MOBILE } from './platform.js';
const nav = globalThis.navigator || {}, now = () => performance.now(), LIMIT = 12000, BOOT = 60000;   // 线程多少毫秒没动静就当它没了 (每回一件重新算起); 起步要先把代码载齐, 没人等它, 给得宽
// 留两个核给主线程和浏览器自己的显卡进程; 手机最多 2 个 (每个要多占十几 MB), 电脑最多 4 个
export function poolSize(cores = nav.hardwareConcurrency || 2, memory = nav.deviceMemory || 8, mobile = MOBILE) { return memory <= 2 || cores <= 2 ? 0 : Math.max(1, Math.min(mobile ? 2 : 4, memory <= 4 ? 1 : 4, cores - 2 >> 1)); }
// 固定的一道题 (和 jobs.js 里的是同一份), 返回每毫秒算多少步
export function speed(ms = 4) { let x = 1, n = 0; const t = now(); let e = 0; while (e < ms) { for (let i = 0; i < 2000; i++) x = Math.imul(x ^ x >>> 13, 1597334677) + i | 0; n += 2000; e = now() - t; } return x === .5 ? 0 : n / e; }

export class WorkPool {
  constructor(max = poolSize(), make = null) {
    this.max = max; this.make = make || (() => new Worker(new URL('./jobs.js', import.meta.url), { type: 'module', name: 'sdc-pool' })); this.list = []; this.queue = []; this.n = 0; this.held = 0; this.bad = {}; this.off = !max || !make && (typeof Worker === 'undefined' || globalThis.name === 'sdc-pool');   // 池里的线程不再往下开
    this.fails = 0; this.solo = 0; this.fit = 1;   // fit = 实测能一起开几个; 借走关掉以后补回这个数不再重测 (载图正忙时测会偏慢, 一局少一个, 几局后就只剩一个)
    this.stats = { jobs: 0, local: 0, errors: 0, ms: 0, by: {} };
  }
  // 把线程补齐 (大厅空闲时、进图开头叫一次)。一个一个起: 上一个好了、实测还有余量才起下一个
  fill() {
    if (this.off || this.list.length + this.held >= this.max || this.list.some(w => !w.ready)) return;
    let w; try { w = { id: ++this.n, port: this.make(), ready: false, busy: null, calls: new Map(), rate: 0, seen: 0 }; } catch (e) { return this.fail(null, e); }
    this.list.push(w); w.port.onmessage = e => this.reply(w, e.data); w.port.onerror = e => { e.preventDefault?.(); this.fail(w, e.message || 'Worker 载入失败'); }; w.port.onmessageerror = () => this.fail(w, '回信读不出来'); w.boot = setTimeout(() => this.fail(w, '起不来 (超时)'), BOOT);
  }
  reply(w, m) {
    if (w.dead) return; w.seen = now(); if (m.down) return this.fail(w, m.down); if (m.up) { clearTimeout(w.boot); return this.probe(w); }
    const c = w.calls.get(m.id); if (!c) return; w.calls.delete(m.id); clearTimeout(c.timer); if (m.error !== undefined) { this.stats.errors++; this.bad[c.kind] = (this.bad[c.kind] || 0) + 1; c.no(Error(m.error)); } else { this.bad[c.kind] = 0; const s = this.stats.by[c.kind] ||= { n: 0, ms: 0 }; s.n++; s.ms += m.ms; this.stats.ms += m.ms; c.ok(m.out); } if (!w.calls.size && w.busy === 'job') w.busy = null; this.next();
  }
  // 新来的这个值不值得留: 和别的线程一起算, 看掉多少速
  async probe(w) {
    const all = this.list.filter(q => q.ready && !q.busy); for (const q of all) q.busy = 'probe';
    const r = (await Promise.allSettled([w, ...all].map(q => this.call(q, 'speed', 4)))).map(x => x.value || 0); for (const q of all) if (q.busy === 'probe') q.busy = null;   // 测速时死了一个: 别的照用, 不能一直占着
    if (w.dead) return this.next(); if (!r[0]) return this.fail(w, '测速没有结果'); w.rate = r[0];
    const others = this.list.some(q => q !== w && q.ready), total = this.list.filter(q => q.ready).length + this.held + 1; if (!others) this.solo = Math.max(this.solo, r[0]);   // 只有它一个: 再慢也留着, 有总比没有好
    else if (total > this.fit && Math.min(...r.filter(v => v)) < this.solo * .6) { this.max = Math.max(1, this.list.length + this.held - 1); this.drop(w); this.next(); return; }
    this.fit = Math.max(this.fit, others ? total : 1); w.ready = true; this.next(); this.fill();
  }
  // 等多久: 从线程最后一次有动静算起 (一次塞几百件排队也不会误判)。到点再宽限 1 秒: 网页切到后台停了一阵, 回来时计时器先响、回信还在路上
  call(w, kind, data, transfer = [], limit = LIMIT) {
    return new Promise((ok, no) => {
      const id = ++this.n, c = { ok, no, kind, timer: 0 }; let grace = true; if (!w.calls.size) w.seen = now();
      const late = () => { const rest = w.seen + limit - now(); if (rest > 5) { grace = true; c.timer = setTimeout(late, rest); } else if (grace) { grace = false; c.timer = setTimeout(late, 1000); } else this.fail(w, kind + ' 超时'); };
      w.calls.set(id, c); c.timer = setTimeout(late, limit);
      try { w.port.postMessage({ id, kind, data }, transfer); } catch (e) { clearTimeout(c.timer); w.calls.delete(id); if (w.busy === 'job') w.busy = null; no(e); queueMicrotask(() => this.next()); }   // 送不过去 (内存不够等): 线程没坏, 要放它回去, 不然后面排队的永远等不到
    });
  }
  drop(w) { if (w.dead) return; w.dead = true; if (w.busy === 'held') this.held--; clearTimeout(w.boot); const i = this.list.indexOf(w); if (i >= 0) this.list.splice(i, 1); try { w.port.terminate(); } catch { /* 已经没了 */ } for (const c of w.calls.values()) { clearTimeout(c.timer); c.no(Error('线程没了')); } w.calls.clear(); }
  // 坏过两次就整个关掉, 以后全在主线程做。一个能用的都没有了: 排着队的马上退回, 不等新线程起来
  fail(w, why) {
    if (w?.dead) return; this.stats.errors++; this.why = String(why?.message || why); if (++this.fails >= 2) { this.off = true; for (const q of [...this.list]) if (q !== w) this.drop(q); } if (w) this.drop(w); console.warn('workpool', this.why, this.off ? '→ 改回主线程' : '');
    if (!this.ready) for (const j of this.queue.splice(0)) j.no(Error('线程没了')); if (!this.off) this.fill();
  }
  next() { for (const w of this.list) { if (!this.queue.length) return; if (w.ready && !w.busy) { const j = this.queue.shift(); w.busy = 'job'; this.call(w, j.kind, j.data, j.transfer).then(j.ok, j.no); } } }
  get ready() { return !this.off && this.list.some(w => w.ready); }
  // 做一件活。local() = 主线程上的做法, 线程不可用或出错时用它 (data 里被转走的缓冲已经没了, 要的话 local 自己重取)
  async run(kind, data, transfer, local) {
    this.fill(); if (!this.ready || this.bad[kind] >= 2) { this.stats.local++;   /* 同一种活连着报错两次: 以后不再送 */ return local(); } this.stats.jobs++;
    try { return await new Promise((ok, no) => { this.queue.push({ kind, data, transfer, ok, no }); this.next(); }); } catch (e) { console.warn('workpool', kind, e.message); this.stats.local++; return local(); }
  }
  // 借走一个线程专用 (里面要留着大块数据的活): { call(kind, data, transfer), close() }, 没有现成空闲的 = null。一次塞几百件排队做, 只要一直有回信就不算超时。close 直接关掉线程, 内存马上还。借走的也算在总数里 (手机一共最多 2 个)
  hold() { const w = !this.off && this.list.find(q => q.ready && !q.busy); if (!w) { this.fill(); return null; } w.busy = 'held'; this.held++; this.list.splice(this.list.indexOf(w), 1); return { call: (k, d, t) => w.dead ? Promise.reject(Error('线程没了')) : this.call(w, k, d, t), close: () => this.drop(w) }; }
  info() { return { off: this.off, max: this.max, held: this.held, queued: this.queue.length, up: this.list.filter(w => w.ready).length, rate: this.list.map(w => Math.round(w.rate)), why: this.why || null, ...this.stats }; }
}
const want = (() => { try { return globalThis.localStorage?.getItem('sdc_pool'); } catch { return null; } })();
export const pool = new WorkPool(want === null || want === undefined ? poolSize() : +want || 0);
if (globalThis.document) globalThis.sdcPool = pool;
if (globalThis.document && !pool.off) { const go = () => pool.fill(); globalThis.requestIdleCallback ? requestIdleCallback(go, { timeout: 5000 }) : setTimeout(go, 2500); }   // 首页空下来再起, 不和首屏抢
