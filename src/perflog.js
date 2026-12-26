// perflog.js - 自动采集性能: 每 2 秒一行帧数 / 每一段耗时, 外加每个长帧发生时在干什么, 攒 10 秒发给服务器 (tools/serve_game.py 存进 analysis/perf/live/, 用 tools/perf_live.mjs 看)
//   只有服务器说收 (index.html 里有 <meta name="sdc-perf">) 才开, 别的地方什么都不做、不发请求。只记性能和设备, 不记昵称、存档。localStorage.sdc_perflog = '0' 关掉
import { viewGap } from './viewfix.js';
import { settings, PRESET_NAMES } from './settings.js';
import { screen } from './upscale.js';
import { seg, calibrate } from './perfseg.js';
import { METRICS_VERSION, baselineFromSearch, measurementTarget, frameMetrics, queueSnapshot } from './perfMetrics.js';
const BATCH = 60000, bytes = s => s.length + 2 * (s.match(/[^\x00-\x7f]/g)?.length || 0);   // 一批最多多少字节 (按 UTF-8 往大估): sendBeacon 一次只收 64 KB, 离开页面时那批再大就发不出去; 收集端上限 400 KB
let sizes = 0; globalThis.addEventListener?.('resize', () => sizes++); const resized = () => { const n = sizes; sizes = 0; return n; };   // 这一段里页面重排了几次: 一直大于 0 = 画面在上下抽 (viewfix.js)
const PARTS = ['逻辑', '剔除', '世界', '手枪', '收尾'], q = (v, k) => { const s = v.slice().sort((a, b) => a - b); return +(s[Math.min(s.length - 1, s.length * k | 0)] || 0).toFixed(1); };
export class PerfLog {
  constructor() { let off = false; try { off = localStorage.getItem('sdc_perflog') === '0'; } catch { /* 隐私模式 */ } this.on = !off && !!globalThis.document?.querySelector?.('meta[name="sdc-perf"]'); this.out = []; this.outBytes = 0; this.sent = 0; this.fails = 0; this.reset(); }
  reset() { this.gaps = []; this.cpus = []; this.sum = [0, 0, 0, 0, 0]; this.rafs = []; this.long = 0; this.t0 = 0; this.steps = new Float64Array(seg.v.length); this.mem0 = null; this.hid = 0; this.uiFrames = 0; this.excludedGaps = 0; this.counts = new Float64Array(seg.n.length); }
  put(o) {
    const line = JSON.stringify(o), n = bytes(line) + 1; if (this.out.length && (this.out.length >= 300 || this.outBytes + n > BATCH)) this.send(); if (this.out.length >= 400) { this.out = []; this.outBytes = 0; }   // 满一批先发走, 不丢旧的; 还没有编号 (没进过局) 发不了, 攒太多就扔掉
    this.out.push(line); this.outBytes += n;
  }
  // 一局开始
  open(raid) {
    if (!this.on) return; if (this.raid && this.gaps.length) this.sample(); this.raid = raid; this.reset(); seg.on = true; seg.clear(); this.events = []; this.at = performance.now(); this.last = this.at; this.longs = 0; this.broke = false; this.prevCpu = 0; raid.audio?.newShotLog?.(raid);
    this.watcher ||= setInterval(() => { if (this.raid?.ended) this.close('ended'); }, 1000);   // 局结束时没人来说一声, 自己看 raid.ended: 最后不满一批的马上发走, 也不再抓着打完的那一局不放
    this.baseline = baselineFromSearch(globalThis.location?.search || ''); this.target = measurementTarget(this.baseline.target, settings.fps);
    if (!this.id) { this.id = Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join(''); addEventListener('pagehide', () => this.leave()); document.addEventListener('visibilitychange', () => { this.broke = true; if (document.hidden) this.leave(); else this.send(); }); addEventListener('error', e => this.put({ k: 'err', m: String(e.message).slice(0, 300), f: String(e.filename).split('/').pop() + ':' + e.lineno })); }
    const r = raid.renderer, gl = r.getContext(), x = gl.getExtension('WEBGL_debug_renderer_info'), pick = ['resolution', 'upscale', 'algo', 'aa', 'fps', 'textures', 'shadows', 'shadowDist', 'lodDetail', 'viewDist', 'aniso', 'grass', 'dynRes', 'pip', 'ao', 'lens', 'lightStyle', 'autoQuality', 'gyro', 'gyroAds', 'gyro2', 'gyro4', 'gyro8', 'gyro9', 'gyroV', 'gyroSensitivity', 'gyroInvert', 'gyroInvertX'];
    const set = Object.fromEntries(pick.map(k => [k, settings[k]])); this.key = JSON.stringify(set); this.pick = pick; this.put({ k: 'start', at: new Date().toISOString(), ua: navigator.userAgent, dpr: devicePixelRatio, vw: innerWidth, vh: innerHeight, scr: [globalThis.screen.width, globalThis.screen.height], app: navigator.standalone === true, sec: globalThis.isSecureContext === true, proto: globalThis.location?.protocol || '', gap: viewGap(), canvas: [r.domElement.width, r.domElement.height], gpu: x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : '', cores: navigator.hardwareConcurrency, map: raid.map?.base?.split('/').filter(Boolean).pop(), preset: PRESET_NAMES[settings.quality], set, metrics: METRICS_VERSION, baseline: this.baseline, target: this.target, mode: navigator.standalone === true || globalThis.matchMedia?.('(display-mode: standalone)').matches ? 'standalone' : 'browser', gpuTiming: 'not-measured' });
  }
  raf(ms) { if (this.on && this.raid && (this.raid.paused || document.hidden)) this.broke = true; if (this.on && this.raid && ms > 0 && ms < 60) this.rafs.push(ms); }   // 浏览器多久叫一次 (不管这次画不画): 看屏幕真正的刷新率
  // 触摸出了岔子: 浏览器 / 系统中途收走手指 (cancel)、对账时发现少了 (lost)、按着却很久没有消息然后跳了一大截 (gap)
  touch(why, o) { if (!this.on || !this.raid || (this.touches = (this.touches || 0) + 1) > 200) return; this.put({ k: 'touch', t: Math.round(performance.now() - this.at), why, ...o }); }
  // 手机上关着 Three 的着色器检查 (每个新程序省 4 次同步查询), 链接失败的材质会静默不画。这里每 2 秒补查几个新程序, 每个只查一次; 短局没轮到的在局结束时一次查完 (close)
  checkPrograms(most = 2) {
    const r = this.raid.renderer, gl = r.getContext(), seen = this.checked ||= new WeakSet(); let n = 0;   // 局里每次最多查 2 个: Safari 上每查一个都要等显卡进程回话, 一次 10 个会顶出一个长帧
    for (const q of r.info.programs || []) { if (seen.has(q)) continue; if (++n > most) break; seen.add(q); const P = q.program; if (!P || gl.getProgramParameter(P, gl.LINK_STATUS)) continue;
      const log = [gl.getProgramInfoLog(P), ...gl.getAttachedShaders(P).map(x => gl.getShaderInfoLog(x))].filter(Boolean).join(' | ').slice(0, 400); this.put({ k: 'shaderfail', name: String(q.name || '?').slice(0, 80), key: String(q.cacheKey || '').slice(0, 160), log }); }
  }
  // 盯几种「真机上看不见、电脑上复现不了」的网格 (默认立交桥胶合板, localStorage.sdc_watch = '名字片段,…' 换): 走到 25 米内时记下最近那块在剔除每一步的状态
  watch() {
    const W = this.raid.map?.world, P = this.raid.player; if (!W?.meshes || !P) return; const keys = (globalThis.localStorage?.getItem('sdc_watch') || 'Plywood_board').split(',').filter(Boolean);
    this.watchIds ||= W.meshes.filter(e => keys.some(k => e.md?.name?.includes(k))).map(e => e.id); let best = null, bd = 625;
    for (const id of this.watchIds) { const e = W.meshes[id]; for (let k = 0; k < e.n; k++) { const d = (e.cx[k] - P.x) ** 2 + (e.cy[k] - P.y) ** 2 + (e.cz[k] - P.z) ** 2; if (d < bd) { bd = d; best = [e, k]; } } }
    if (!best) return; const [e, k] = best, g = W.geo.get(e.id), li = e.st[k] - 1, im = g?.ims?.[Math.max(0, li)], bk = g?.bk?.[Math.max(0, li)], pg = bk?.secs?.[0]?.page, seen = W.occl?.look?.(P.x, P.y + 1.6, P.z);
    let inAct = false; if (e.act) for (let q = 0; q < e.na; q++) if (e.act[q] === k) { inAct = true; break; }
    const key = e.id + ':' + k; if (this.watched === key && (this.watchN = (this.watchN || 0) + 1) % 5) return; this.watched = key;
    this.put({ k: 'watch', name: e.md.name, d: +Math.sqrt(bd).toFixed(1), at: [e.cx[k], e.cy[k], e.cz[k]].map(v => +v.toFixed(1)), ok: e.ok, loaded: !!g, up: g?.up, blank: g?.blank, st: e.st[k], inAct, vis: Math.round(Math.sqrt(e.vis)), lods: g?.lods?.length, baked: !!bk, unbaked: !!e.unbaked?.[k], im: im && [im.visible, im.count, im.nV, im.nS], page: pg && [pg.mesh.visible, pg.vn, pg.sn, !!pg.mesh.parent, !!this.raid.renderer.properties.get(pg.mesh.material)?.currentProgram], atom: e.atom ? [e.atom[k], seen ? seen[e.atom[k]] : -1] : null, soft: W.soft?.live, walled: W.stats.walled, mats: [].concat(im?.material || []).map(m => [m.name, m.visible, m.opacity, m.transparent].join('/')).slice(0, 3), prog: [].concat(im?.material || []).map(m => !!this.raid.renderer.properties.get(m)?.currentProgram).join() });
  }
  event(name) { if (this.on && this.events && this.events.length < 12) this.events.push(name); }
  begin() { if (this.on && seg.on) { this.m = [performance.now()]; seg.clear(); seg.start(); } }
  mark(i) { if (this.on && this.m) this.m[i + 1] = performance.now(); }   // 0 逻辑做完 1 剔除完 2 世界画完 3 手枪画完 4 收尾完
  end(calls, tris) {
    if (!this.on || !this.m || !this.raid) return; const m = this.m, now = performance.now(), gap = m[0] - this.last, cpu = now - m[0]; this.last = m[0]; this.m = null;
    // 切后台、暂停 (设置页) 之后的第一个间隔不是掉帧, 不算并记个数; 前台真停了两秒以上的照算
    if (!(gap > 0) || this.broke || document.hidden) { if (gap > 0) this.excludedGaps++; this.broke = false; this.events = []; return; }
    this.calls = calls; this.tris = tris; if (this.raid.inUI) this.uiFrames++;
    const part = PARTS.map((_, i) => m[i + 1] === undefined ? 0 : m[i + 1] - (m[i] ?? m[0])); part.forEach((v, i) => { this.sum[i] += v; }); this.gaps.push(gap); this.cpus.push(cpu); for (let i = 0; i < seg.v.length; i++) this.steps[i] += seg.v[i]; for (let i = 0; i < seg.n.length; i++) this.counts[i] += seg.n[i]; this.t0 ||= now;
    // 这一帧里显卡资源多了什么
    const I = this.raid.renderer.info, W = this.raid.map?.world, now3 = [I.programs?.length || 0, I.memory.textures, I.memory.geometries], was = this.was || now3; this.was = now3; ['新程序', '新贴图', '新几何'].forEach((n, i) => { if (now3[i] > was[i]) this.event(n + (now3[i] - was[i])); else if (i && now3[i] < was[i]) this.event('释放' + ['', '贴图', '几何'][i] + (was[i] - now3[i])); });
    this.mem0 ||= [now3[1], now3[2]]; if (document.hidden) this.hid++;
    if (now3[0] > was[0]) for (const q of I.programs.slice(was[0] - now3[0])) this.event('程序:' + String(q.name || '?').slice(0, 40));   // 现场编的是哪个材质, 好补预热
    const usual = this.usual || gap; this.usual = usual + (Math.min(gap, usual * 2) - usual) * .02;
    const goal = this.baseline.target, budgetMs = 1000 / this.target.fps;   // 详细长帧记录: 平时和以前一样 34 毫秒起; 采样链接写了目标的按目标起 (120 帧时 17 毫秒就算长)。不能只看目标: 锁 30 帧的手机会每帧都记, 越记越卡
    if (gap > Math.max(goal ? Math.min(34, Math.max(budgetMs * 1.5, budgetMs + 1)) : 34, usual * 1.7) && this.longs < 40) { this.longs++; this.long++; this.put({ k: 'x', t: Math.round(now - this.at), gap: +gap.toFixed(1), cpu: +this.prevCpu?.toFixed(1) || 0, target: this.target.fps, part: this.prevPart, st: this.prevSt, ct: this.prevCt, ev: this.prevEv, tex: W ? Math.round(W.stream.stats.bytesGPU / 1e6) : 0, mem: [now3[1], now3[2]], hid: +!!document.hidden, next: [+cpu.toFixed(1), this.events.slice(0, 6)] }); }   // 间隔长 = 上一帧做得久 (或显卡没跟上): 记上一帧干了什么。每段最多 40 条; 完整次数看 fm
    this.prevCpu = cpu; this.prevPart = part.map(v => +v.toFixed(0)); this.prevEv = this.events; this.prevSt = cpu > (goal ? Math.min(20, budgetMs) : 20) ? Array.from(seg.v, v => +v.toFixed(0)) : undefined; this.prevCt = Array.from(seg.n, v => +v.toFixed(0)); this.events = [];
    if (now - this.t0 < 2000) return; if (this.changed()) { this.reset(); this.open(this.raid); } else this.sample(now);   // 中途改了画质: 这一段两种混着, 不要了, 另起一段
  }
  changed() { return this.key !== JSON.stringify(Object.fromEntries(this.pick.map(k => [k, settings[k]]))); }
  // 记一段。不满 2 秒的尾巴 (离局、切后台、暂停前后) 也记, 标 partial, 只算进总数
  sample(now = performance.now()) {
    if (!this.on || !this.raid || !this.gaps.length) return; const ms = this.gaps.reduce((a, b) => a + b, 0), partial = ms < 1900; if (partial && this.changed()) return this.reset();
    const I = this.raid.renderer.info, W = this.raid.map?.world, now3 = [I.programs?.length || 0, I.memory.textures, I.memory.geometries], { calls = 0, tris = 0 } = this;
    const n = this.gaps.length, p = this.raid.player; if (!this.raid.inUI && !partial) this.recent = { gap: q(this.gaps, .5), cpu: q(this.cpus, .5), hz: screen.refresh };   // 设置界面的「开超分有没有用」
    const fm = frameMetrics(this.gaps, this.cpus, this.target), heap = performance.memory;
    const G = this.raid.input?.gyro, ge = G ? G.events - (this.gyroN || 0) : 0; this.gyroN = G?.events || 0;   // 陀螺仪: 每秒来几个读数、屏幕转了几度、认成哪种轴序 (2026-12-23 用户问性能, 当时没记)
    this.put({ k: 's', t: Math.round(now - this.at), n, gy: settings.gyro && G ? [Math.round(ge * 1000 / ms), Math.round(G.angle * 180 / Math.PI), G.order, Math.round(G.gap * 1000)] : undefined, fps: +(n * 1000 / ms).toFixed(1), gap: [q(this.gaps, .5), q(this.gaps, .95), q(this.gaps, 1)], cpu: [q(this.cpus, .5), q(this.cpus, .95), q(this.cpus, 1)], part: this.sum.map(v => +(v / n).toFixed(1)), st: Array.from(this.steps, v => +(v / n).toFixed(2)), ct: Array.from(this.counts, v => +(v / n).toFixed(1)), cal: partial || (this.nCal = (this.nCal ?? -1) + 1) % (settings.gyro ? 2 : 5) ? undefined : +(calibrate() * 3).toFixed(1), cap: Math.round(this.raid.pacer?.cap) || undefined, dmem: this.mem0 && [now3[1] - this.mem0[0], now3[2] - this.mem0[1]], hid: this.hid || undefined, rz: resized() || undefined, raf: [q(this.rafs, .1), q(this.rafs, .5)], long: this.long, dc: calls, tri: Math.round(tris / 1000), px: [screen.stats.w, screen.stats.h], up: /lattice|sgsr|easu/.exec(screen.stats.passes?.join('>') || '')?.[0], sp: screen.cfg.algo === 'split' && screen.cfg.mode > 0 && !screen.at ? screen.spotLog?.slice(0, 600) : undefined, dyn: screen.dyn?.scale, hz: screen.refresh, relief: W?.relief || 0, wait: W?.stats.heldUploads || 0, pos: p && [Math.round(p.x), Math.round(p.y), Math.round(p.z)], ui: +!!this.raid.inUI, aim: +!!this.raid.aiming, tex: W ? Math.round(W.stream.stats.bytesGPU / 1e6) : 0, fm, uiN: this.uiFrames, excludedGaps: this.excludedGaps, queues: queueSnapshot(W), heap: heap ? { used: heap.usedJSHeapSize, total: heap.totalJSHeapSize, limit: heap.jsHeapSizeLimit } : null, partial: partial || undefined, snd: this.raid.audio?.soundLog?.() });   // snd: 开了枪却没按自己的录音响 / 音频没在跑时才有 (audio.js soundLog)
    if (!partial) try { this.checkPrograms(); if (this.nCal % 5 === 2) this.watch(); } catch (e) { this.put({ k: 'err', m: '诊断出错 ' + String(e.message).slice(0, 200) }); }
    this.reset(); this.longs = 0; if (now - this.sent > 10000) this.send();
  }
  leave() { this.send(true); this.sample(); this.send(true); }   // 页面要走了: 先把攒着的用信标发掉再收尾巴。倒过来的话, 快满一批时收尾那一行会触发普通请求, 页面一关整批就没了
  close(how) { if (!this.id) return; if (this.on) { try { this.sample(); } catch { /* 场景已经拆了 */ } try { if (this.raid) this.checkPrograms(Infinity); } catch { /* 同上 */ } this.put({ k: 'end', how, snd: this.raid?.audio?.soundLog?.(true) }); this.send(); } this.raid = null; seg.on = false; this.m = null; }
  send(leaving = false) {
    this.sent = performance.now(); if (!this.out.length || !this.id) return; const body = this.out.join('\n') + '\n', kept = this.out, size = this.outBytes; this.out = []; this.outBytes = 0;
    if (leaving && navigator.sendBeacon) { let ok = false; try { ok = navigator.sendBeacon('__perf?id=' + this.id, body); } catch { /* 当没收 */ } if (!ok) { this.out = kept; this.outBytes = size; } return; }   // 浏览器不收 (前一批还占着额度): 留着, 切回来或下次离开再发, 不重复发
    fetch('__perf?id=' + this.id, { method: 'POST', body, headers: { 'content-type': 'text/plain' } }).then(r => { if (!r.ok) throw Error(r.status); this.fails = 0; }).catch(() => { if (++this.fails >= 3) this.on = false; });   // 服务器不收: 不再试
  }
}
export const perflog = new PerfLog();
