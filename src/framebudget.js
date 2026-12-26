// framebudget.js - 每帧能花多少在「把新载入的东西送上显卡」: 帧有余量就多送, 一掉帧马上少送。meshworld (几何 / 解析)、texstream (贴图) 共用一份
//   以前是固定限额 (手机 贴图 6 MB + 网格 3 MB), 帧已经超时了照样用满, 刚到新地方会一直卡在十几帧。
//   三个限: 字节、个数 (每个上传是几次到几十次 GL 调用, Safari 里每次都要跨进程)、毫秒 (Safari 的计时只准到 1 毫秒, 所以毫秒限不小于 1)
import { MOBILE } from './platform.js';
const PHONE = MOBILE && /iPhone|iPod|Android.*Mobile/.test(globalThis.navigator?.userAgent || ''), TOP = MOBILE ? { bytes: PHONE ? 3e6 : 5e6, count: PHONE ? 10 : 16, ms: 4 } : { bytes: 16e6, count: 240, ms: 6 }, LOW = .25;   // 再慢也留两成: 低端机上还是要赶在走到之前载完。手机按张数卡得更紧: Safari 的上传成本在显卡进程里, 脚本计时看不到 (一帧 37 张新贴图 = 720 毫秒); 手机比平板再紧 (iPhone 一帧 3–7 张就要 40–146 毫秒, 每次上传记 2 → 一帧最多 5 张)
export class FrameBudget {
  constructor(top = TOP) { this.top = top; this.level = .5; this.good = 0; this.base = 0; this.open = false; this.busy = 0; this.start(); }
  // 每帧一次: ms = 和上一帧隔了多久, target = 想要的帧间隔。open = 部署界面, 不限
  frame(ms, target) {
    if (ms > 0 && ms < 400) {
      // base = 最近没怎么上传时一帧要多久 (画面本来就重的机器到不了目标, 那不是上传的错, 不能因此把新东西一直压着不放)
      const B = this.base ||= ms; this.base += (ms - B) * (ms < B ? .2 : this.used ? .01 : .08); const ref = Math.max(target, B);
      if (ms > ref * 1.35) { this.good = 0; if (this.used) this.level = Math.max(LOW, this.level * .6); }
      else if (ms <= ref * 1.15 && ++this.good >= 3) this.level = Math.min(1, this.level * 1.12 + .01);
    }
    this.start();
  }
  start() { const k = this.open ? Infinity : this.level, T = this.top; this.bytes = T.bytes * k; this.count = this.open ? Infinity : Math.max(2, Math.ceil(T.count * k)); this.ms = this.open ? Infinity : Math.max(1, T.ms * k); this.used = 0; this.t = 0; }
  get left() { return this.bytes > 0 && this.count > 0 && this.t < this.ms; }
  spend(bytes, count = 1) { if (Number.isFinite(bytes)) this.bytes -= bytes; this.count -= count; this.used++; }
  // 给一段工作计时 (记进毫秒限): const end = b.clock(); … end();
  clock() { const t = performance.now(); return () => { this.t += performance.now() - t; }; }
}
export const budget = new FrameBudget();

// 自动减负: 帧数长时间达不到目标、分辨率也帮不上忙 (处理器在卡) 时, 一级一级收小物件和远处的可见距离; 稳住了再慢慢放回来。0 = 不减
export const RELIEF = [{ view: 1, near: 1 }, { view: .85, near: .75 }, { view: .7, near: .55 }, { view: .55, near: .4 }];
export class Relief {
  constructor() { this.reset(); }
  reset() { this.level = 0; this.ring = []; this.sum = this.ready = 0; this.saved = false; this.good = 0; this.wait = 20; this.up = 0; }
  // ms 帧间隔, target 目标间隔, cpu 脚本毫秒, res 动态分辨率现在的倍率 (null = 没开), loading。返回级别有没有变
  frame(ms, target, cpu, res, loading, ready = 0) {
    if (!(ms > 0) || ms > 400 || loading) return false;
    // 新旧档在同一窗口时，已经达标、或主动等过刷新且第一次机会够早，都不算负载过重。
    if (ms <= target * 1.2 || ready > 0 && ms - ready > 2 && ready < target * 1.18) this.ready++;
    this.ring.push(ms); this.sum += ms; if (this.sum < 2500) return false;
    const v = this.ring.sort((a, b) => a - b), mid = v[v.length >> 1], avg = this.sum / v.length, sec = this.sum / 1000;
    const spare = this.ready > v.length * .96;
    if (spare && this.level && mid > target * 1.2) this.saved = true;
    this.ring.length = this.sum = this.ready = 0; this.up += sec;
    // 手动 60 在 90 Hz 屏上本来就是 11、22 毫秒交替，除了中位数也要看平均。
    if (!spare && mid > target * 1.2 && (ready || avg > target * 1.12) && (cpu > target * .55 || res === null || res <= .7) && this.level < 3) { if (this.level && this.up < 8) this.wait = Math.min(180, this.wait * 2); this.level++; this.good = 0; this.up = 0; return true; }   // 刚放回来就又掉帧: 下次多等一会儿
    // 刚好能顶住时不急着放大视距，否则又会压回低帧档。
    if ((mid < target * 1.06 || (!ready && avg < target * 1.06)) && (!this.saved || cpu < target * .7)) { if ((this.good += sec) > this.wait && this.level) { this.level--; this.saved = false; this.good = 0; this.up = 0; return true; } } else this.good = 0;
    return false;
  }
}
// 屏幕刷新率: 用 requestAnimationFrame 的间隔估。画面慢的时候间隔是刷新间隔的整数倍 (Safari 再取整到 1 毫秒): 找一个能把大部分间隔都解释成整数倍、误差又小的最低刷新率。
//   安卓平板有 144 / 165 赫兹的 (联想、小米, 2026-12-22 真机); 苹果只有 60 / 120, 别给它更多选项 (以前 120 的 iPad 被认成 144)
const RATES = /iPhone|iPad|Macintosh/.test(globalThis.navigator?.userAgent || '') && MOBILE ? [60, 120] : [60, 75, 90, 120, 144, 165, 240];
export class RefreshMeter {
  constructor() { this.v = []; this.hz = 0; this.vote = 0; this.votes = 0; this.short = 0; }
  static guess(v, rates = RATES) {
    // 只问排在第 50%、92% 的数是否过线，不必每个候选都建数组排序。
    const mid = v.length >> 1, high = v.length * .92 | 0;
    for (const hz of rates) {
      const step = 1000 / hz, eps = Math.min(1.3, step * .2);
      let a = 0, b = 0;
      for (let i = 0; i < v.length; i++) {
        const ms = v[i], e = Math.abs(ms - Math.max(1, Math.round(ms / step)) * step);
        if (e < .6) a++;
        if (e <= eps) b++;
      }
      if (a > mid && b > high) return hz;
    }
    return 0;
  }
  push(ms) {
    if (!(ms > 2 && ms < 45)) return false; this.v.push(ms); if (this.v.length < 90) return false; const r = RefreshMeter.guess(this.v);
    let n = 0; if (r && r !== this.hz) for (let i = 0; i < this.v.length; i++) if (this.v[i] <= 12) n++;
    this.v.length = 0;
    if (!r || r === this.hz) { this.short = this.votes = 0; return !!r; }   // 和原来一样也算认出来了: 设置界面另外量过一次 (measureRefresh), 量错了要能改回来
    if (r !== this.vote) this.short = this.votes = 0; this.votes++; this.short += n; this.vote = r; if (this.hz && this.votes < 3) return false;   // 改口要连续三次一样
    if (this.hz > r && r <= 60 && this.short > this.votes * 90 * .03) { this.votes = this.short = 0; return false; }   // 高刷屏上每帧都隔两次刷新时看着就像 60 赫; 这期间还混着明显更短的间隔 = 屏幕没真降到 60
    this.hz = r; this.votes = this.short = 0; return true;
  }
}
// 自动锁帧: 到不了目标时锁在能稳住的那一档, 不在中间忽高忽低。档位 = 屏幕刷新率的整数分之一 (120: 120 60 40 30; 144: 144 72 48 36; 165: 165 82 55 41 33), 每帧隔的刷新次数一样, 才不抖。144 / 165 的屏多一档三分之二 (96 / 110): 室外跑得到九十多帧的平板, 以前只能停在 72
export class Pacer {
  constructor() { this.reset(); }
  reset() { this.seen = {}; this.fell = Infinity; this.rose = this.fromIdle = false; this.ease = 0; this.hz = this.limit = null; this.cap = 0; this.key = ''; this.levels = null; this.wait = 12; this.clean = 0; this.bad = 0; this.age = 0; this.up = false; this.fails = {}; this.n = this.late = this.sum = this.early = 0; }
  // limit 0 = 自动 (最高到屏幕刷新率, 240 的屏到 120。以前卡在 125 以下, 144 的屏只剩 72); 设了限制的, 最高一档就是那个数
  static caps(limit, hz) { const L = []; for (let k = 1; hz / k > 27; k++) L.push(hz / k); if (!limit && hz >= 140 && hz < 170) L.splice(1, 0, hz * 2 / 3); return limit ? [Math.min(limit, hz), ...L.filter(c => c < Math.min(limit, hz) * .95)] : L.filter(c => c < 170); }
  // 刷新率变了 (安卓的高刷屏没人碰时会自己降到 60, 一碰又回去, 线上一局能来回几十次): 不从头来, 不然锁好的 30 / 40 每次都被冲回 60 再掉下来。
  //   这个刷新率以前用过、那一档后来也没被证明站不住 → 接着用; 不然取不高于现在的最接近一档。失败次数和等待照旧。用户改了帧数限制才整套重来
  retune(L, limit, hz, key) {
    const first = () => limit ? L[0] : L.filter(c => c >= 54).at(-1) || L[0];   // 自动: 从 60 上下起步, 有余力再往上
    if (!this.key || limit !== this.limit) { this.reset(); this.cap = first(); }
    else { this.seen[this.hz] = this.cap; const m = this.seen[hz]; this.cap = m < this.fell * .99 ? m : this.rose || this.fell < Infinity ? L.find(c => c < this.cap * 1.01) || L.at(-1) : first(); this.up = false; this.bad = this.n = this.late = this.sum = this.early = 0; }
    this.key = key; this.levels = L; this.limit = limit; this.hz = hz;
  }
  // ms = 帧间隔, cpu = 脚本毫秒 (平滑过的), limit = 设置里的帧数限制, hold = 这一帧不算 (开着界面 / 刚开局; 边走边载入要算, 不然一直载就永远不换档)。返回现在该限多少帧
  // shrink = 动态分辨率还能再降 (显卡吃紧时先降分辨率, 降到七成多还不够才锁低一档)
  frame(ms, cpu, limit, hz, hold = false, shrink = false, ready = ms) {
    this.fromIdle = false;
    if (this.hz !== hz || this.limit !== limit || !this.levels) this.retune(Pacer.caps(limit, hz || 60), limit, hz, limit + '/' + hz);
    const L = this.levels;
    if (hold || !(ms > 0) || ms > 400) { this.n = this.late = this.sum = this.early = 0; return this.cap; }
    const step = 1000 / this.cap, slot = limit ? step : Math.ceil(hz / this.cap - .01) * 1000 / hz; this.n++; this.sum += ms; this.age += ms / 1000; if (ms > Math.max(step * 1.3, slot * 1.2)) this.late++;   // slot: 这一档本来就会有的最长间隔 (96 帧在 144 的屏上是隔一次、隔两次轮着)
    if (!limit && this.cap < 54 && ready > 0 && ms - ready > 2 && ready <= 1000 / L[L.indexOf(this.cap) - 1] + 1) this.early++;
    if (this.sum < 2000) return this.cap;
    const late = this.late / this.n, sec = this.sum / 1000, i = L.indexOf(this.cap), next = L[i - 1], spare = this.early > this.n * .96; this.n = this.late = this.sum = this.early = 0;
    if (late > .2) {
      this.clean = 0; if (shrink) this.bad = 0; else if (++this.bad >= (this.up && this.age < 8 ? 1 : 2) && i < L.length - 1) {   // 刚升上去就不行: 下次多等一倍, 同一档三次都站不住就不再试
        if (this.up && this.age < 20) { this.wait = Math.min(180, this.wait * 2); this.fails[this.cap] = (this.fails[this.cap] || 0) + 1; } this.fell = this.cap; this.ease = 0; this.cap = L[i + 1]; this.bad = this.age = 0; this.up = false; }
    } else {
      this.bad = 0; this.clean = late < .08 ? this.clean + sec : 0;
      // 不到 54 帧且近乎每帧都主动让过刷新、赶得上上一档时，即使脚本估值稍高也允许回升。
      const room = cpu < 1000 / next * .7 || spare;
      if (next && this.clean > this.wait && !(this.fails[next] > 2) && room) { this.fromIdle = spare && next <= 60; this.cap = next; this.clean = this.age = this.bad = 0; this.up = this.rose = true; if (next >= this.fell) this.fell = Infinity; }
      else if ((next <= 48.1 || next <= 60 && spare) && this.fails[next] && room && (this.ease += sec) >= 90) { this.ease = 0; if (this.fails[next]-- === 3) { this.clean = 0; this.wait = Math.max(this.wait, 120); } }   // 走出最重的区域后，低档或有主动空闲证据的 60 可以慢慢恢复。更高的档位仍不反复冲
    }
    return this.cap;
  }
}
// 开着背包 / 地图时背后的 3D 隔多久重画一次: 照「画完一次要拖多久」定, 是它的三倍, 夹在 33 – 100 毫秒。快机器一直是每秒 30 次; 画一次要六七十毫秒的手机降到 10 次, 省下来给界面 (线上 4 台 Adreno 660 开背包每分钟 57 个长帧)
export const bagGap = cost => Math.min(100, Math.max(1000 / 30, cost * 3));
export class BagPace {
  constructor() { this.v = []; this.cost = 0; this.open(); }
  open() { this.skip = 3; this.on = false; }   // 刚打开的头三次照每秒 30 次画, 也不量 (那几帧夹着搭界面)
  // 画完一次
  drawn() { this.on = this.skip === 0; this.late = 0; if (this.skip > 0) this.skip--; }
  // 每次浏览器回调: 比一次刷新多等了多久。ran = 这次轮到跑一帧 → 这一次量完
  raf(ms, hz, ran) {
    if (!this.on) return; if (!(ms > 0) || ms > 400) { this.on = false; return; } const step = 1000 / (hz || 60); this.late += Math.max(0, ms - step); if (!ran) return;
    this.on = false; if (this.skip > 0) return; const v = this.v; v.push(this.late + step / 2); if (v.length > 7) v.shift(); this.cost = v.slice().sort((a, b) => a - b)[v.length >> 1];   // 取最近 7 次的中位: 偶尔一次排版 / 回收不算。回调只在刷新时刻来, 真实耗时按半格估
  }
  get gap() { return this.skip > 0 || this.v.length < 3 ? 1000 / 30 : bagGap(this.cost); }
}
// 限帧: 这次回调该不该画。容差半个屏幕刷新间隔 —— Safari 的时间戳取整到 1 毫秒, 容差太小会 25 / 8 / 17 毫秒地抖, 平均还是 60 帧但看着不顺
export function frameDue(state, now, fps, hz) {
  if (!fps) return true; const step = 1000 / fps, half = 500 / Math.max(hz || 60, fps); if (state.nextFrame && now < state.nextFrame - half) return false;
  state.nextFrame = (state.nextFrame && Math.abs(now - state.nextFrame) < step ? state.nextFrame : now) + step; return true;
}
