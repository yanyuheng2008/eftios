import { clearResultAssets } from './resultAssets.js';
// assetCache.js - 素材 (地图、模型、贴图、声音) 第一次下载后存在本机, 再进直接读本机, 不再问服务器。main.js 第一个引用它: 要赶在别的脚本取素材之前换掉 fetch。
//   只有服务器给了清单 (index.html 里有 <meta name="sdc-cache">, tools/serve_game.py 和 tools/web_manifest.py --out 会加) 才起作用; 安装包、旧服务器、测试服务器上什么都不变。
//   哪份新: 清单里每个文件有内容指纹, 对不上就重下, 下完换掉旧的; 清单里没有的文件照旧直接问服务器。每次打开网页和换图时重新取一次清单。
//   任何一步出错 (库打不开、读超时、存满、写到一半被杀) 都退回直接下载, 游戏照常。
//   调试: localStorage.sdc_cache = '0' 关掉; sdc.cache 看状态。
import * as THREE from '../lib/three.module.js';
import { Manifest, CacheStore, IdbStore, ROOT, STATE, respond, partOf, parsePart, limit } from './cacheCore.js';
import { backupRoute, readBackup, requestText, retryManifest, jsonRoot, partLoader, mirrorBases, cacheErrorText, loginExpired, RETRIES } from './manifestFetch.js';
export { cacheErrorText };
import {forDisk,canShrink} from './cacheZip.js';
import { PACKED, unpackResponse } from './unpack.js';

const HOME = globalThis.location ? new URL('./', location.href).href : 'http://none/', ASSETS = HOME + 'assets/', net = globalThis.fetch.bind(globalThis);
const offered = !!globalThis.document?.querySelector?.('meta[name="sdc-cache"]'), off = (() => { try { return localStorage.getItem('sdc_cache') === '0'; } catch { return false; } })();
export const cache = { on: false, mode: '', why: '', full: false, writing: true, have: new Map(), store: null, manifest: null, manifestError: '', offline: false, worker: '', stats: { netBytes: 0, netFiles: 0, hitBytes: 0, hitFiles: 0, want: 0, got: 0, stored: 0, failed: 0 } };
const S = cache.stats, listeners = new Set(), inflight = new Map(), writes = { n: 0, wait: [] }; let troubles = 0, epoch = 0, compactJob = null, clearing = null;
const busyWrites=new Set();
function track(p){busyWrites.add(p);const done=()=>busyWrites.delete(p);p.then(done,done);return p;}
export const onCache = fn => { listeners.add(fn); return () => listeners.delete(fn); };   // fn('full' | 'broken' | 'change')
// 内容一样的文件只存一份、只下一次 (同一张贴图每张地图各列一个路径): 指纹 → 本机已有的那个路径。查的时候再核对, 过期的自然不算
const twins = new Map(); let twinsOf = null;
export function twin(fp) { if (twinsOf !== cache.have) { twinsOf = cache.have; twins.clear(); for (const [p, e] of cache.have) twins.set(e.fp, p); } const p = twins.get(fp); return p !== undefined && cache.have.get(p)?.fp === fp ? p : ''; }
// 图片和字体由 <img> / 样式表直接要, 断网时 Service Worker (sw.js) 只认自己的路径: 这几种各存各的, 不拿别处那份顶替 (一共就几 MB)
export const byTag = path => /\.(?:jpe?g|png|webp|gif|svg|otf|ttf|woff2?|mp4|webm)$/i.test(path);
export const stored = (path, e) => {
  const at = cache.have.get(path)?.fp === e.fp ? path : !byTag(path) && twin(e.fp);
  return !!at && cache.have.get(at)?.size === e.size;
};
const tell = what => { for (const f of listeners) try { f(what); } catch (e) { console.warn(e); } };

// ---------- 启动 ----------
export function until(job, signal) {
  if (!signal) return job;
  return new Promise((ok, no) => {
    const stop = () => no(signal.reason);
    if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
    job.then(ok, no).finally(() => signal.removeEventListener('abort', stop));
  });
}
const readText = key => cache.store ? limit(cache.store.text(key), 5000, '读本机清单').catch(() => null) : null;
const partText = partLoader(ASSETS, net, () => cache.store, () => cache.manifest.root);
const backup = offered && backupRoute(ASSETS);
async function freshRoot(ms = 10000) {
  const text = await requestText(net, ROOT, ms), root = jsonRoot(text);
  if (!root) throw Object.assign(Error('清单格式不认识'), { invalid: true });
  return { text, root };
}
function fetchRoot(first, allowBackup, retries) {
  const route = allowBackup && backup, count = 1 + (route?.mirrors?.length || 0);
  return retryManifest(i => {
    if (i === 0) return first;
    const line = i % count;
    return line ? readBackup(net, route, line - 1, 8000) : freshRoot();
  }, count, retries);
}
function rootError(e) {
  cache.manifestError = cacheErrorText(e); cache.offline = true;
  if (!cache.manifest) cache.why = cache.manifestError;
}
async function applyRoot({ root, text }) {
  const old = cache.manifest?.root;
  cache.offline = !text;
  if (text) cache.manifestError = '';
  setMirrors(root.mirrors);
  if (!old) {
    cache.manifest = new Manifest(root, partText);
    cache.on = true; cache.why = '';
  } else {
    if (old.id === root.id && JSON.stringify(root.mirrors || []) === JSON.stringify(old.mirrors || [])) return;
    cache.manifest.adopt(root);
  }
  if (text) {
    await saveRoot(text);
    if (!root.backup && old?.id !== root.id) setTimeout(() => sweep().catch(e => console.warn('清理旧素材', e)), 6000);
  }
}
async function openStore() {
  // caches 只在安全环境 (HTTPS / localhost) 有; iOS 偶尔会卡在打开数据库这一步, 等 6 秒就不等了
  if (globalThis.isSecureContext && globalThis.caches) try { return await limit(CacheStore.open(ASSETS), 6000, '打开缓存'); } catch (e) { console.warn('Cache Storage 用不了', e); }
  if (globalThis.indexedDB) return limit(IdbStore.open(), 6000, '打开数据库');
  throw Error('这个浏览器没有可用的本机存储');
}
async function start() {
  // 总清单要核对当前脚本版本，分清单则永远先读本机。目录暂时打不开不代表内容坏了。
  const first = freshRoot(); first.catch(() => {});
  try {
    cache.store = await openStore(); cache.mode = cache.store.name;
    cache.have = await limit(cache.store.list(), 10000, '读缓存目录');
  } catch (e) {
    cache.store = null; cache.why = '本机存储打不开：' + e.message; console.warn(cache.why);
    try { setMirrors((await first).root.mirrors); } catch { cache.offline = true; }
    return;
  }
  let result;
  try { result = await first; }
  catch (e) {
    const local = jsonRoot(await readText(STATE));
    if (local && !local.partial) {
      rootError(e); result = { root: local, text: null };
    } else {
      try { result = await fetchRoot(first, true); }
      catch (err) { rootError(err); if (!local) return; result = { root: local, text: null }; }
    }
  }
  await applyRoot(result);
}
async function saveRoot(text) {
  const old = jsonRoot(await readText(STATE));
  try { await limit(cache.store.setText(STATE, text), 5000, '写本机清单'); } catch { return; }
  const current = jsonRoot(text);
  if (old && !current.partial && !current.backup) dropTexts(old, current);
  globalThis.navigator?.serviceWorker?.controller?.postMessage({ type: 'root' });
}
const texts = root => [...Object.values(root.parts).map(p => p[0]), ...Object.values(root.sets).map(s => s.shared).filter(Boolean), root.shell];
function dropTexts(old, now) { const keep = new Set(texts(now)); for (const f of texts(old)) if (f && !keep.has(f)) cache.store.delText?.(f).catch(() => {}); }
// 禁用本机存储时仍获取分流配置, 不打开数据库和 Service Worker。
async function routesOnly() { try { setMirrors((await freshRoot(4000)).root.mirrors); cache.offline = false; } catch { cache.offline = true; } }
export const ready = !offered ? Promise.resolve(cache.why = '这个服务器没有提供素材清单')
  : off ? routesOnly().then(() => cache.why = '已用 sdc_cache = 0 关掉') : start();

// 设置页重试和换图共用一次更新；更新失败不清旧目录，也不影响进行中的整图下载。
let updating;
export async function reloadManifest(retries = RETRIES) {
  await ready;
  if (!cache.store || (!cache.on && cache.manifest)) throw Error(cache.why || '本机存储不可用');
  if (!updating) updating = fetchRoot(freshRoot(), !cache.manifest, retries)
    .then(applyRoot).catch(e => { rootError(e); throw e; }).finally(() => { updating = null; });
  return updating;
}
export async function refreshManifest() {
  await ready;
  if (!cache.store || (!cache.on && cache.manifest)) { if (offered) await routesOnly(); return; }
  // 前台换图有可用根时不等待整轮退避。
  await reloadManifest(0).catch(() => {});
}
// 物品库和存档对不上时用: 一定拿到服务器现在的清单并记下来 (之后重新载入网页就是新的)。拿不到 = false
export async function renewRoot(ms = 60000) { try { await ready; const { text } = await freshRoot(ms); if (cache.store) await saveRoot(text); return true; } catch (e) { console.warn('更新清单', e); return false; } }
// 清掉过期的: 清单里没有了, 或者指纹变了
export async function sweep() {
  const root = cache.manifest?.root;
  if (!cache.on || cache.offline || root.partial || root.backup || !Object.keys(root.parts).length) return 0;
  const by = new Map(), dead = []; for (const p of cache.have.keys()) { const k = partOf(p); if (!by.has(k)) by.set(k, []); by.get(k).push(p); }
  for (const [part, paths] of by) {
    const rows = await cache.manifest.part(part);
    if (cache.offline || root !== cache.manifest.root) return 0;
    for (const p of paths) { const e = cache.have.get(p); if (e && rows?.get(p)?.fp !== e.fp) dead.push([p, e]); }
  }
  for (const [p,prev] of dead) if(cache.have.get(p)===prev) cache.have.delete(p); if (dead.length) { await cache.store.del(dead); tell('change'); } return dead.length;
}

// ---------- 取素材 ----------
const pathOf = u => u.href.startsWith(ASSETS) && !u.search ? decodeURIComponent(u.pathname.slice(new URL(ASSETS).pathname.length)) : '';
class HttpError extends Error { constructor(r) { super('HTTP ' + r.status); this.response = r; } }
function trouble(e) { if (++troubles < 4) return console.warn('读本机素材出错, 改从服务器取', e); if (troubles === 4) { cache.on = false; cache.why = '本机存储出错：' + (e?.message || e); console.warn(cache.why); tell('broken'); } }
async function readLocal(path, e) {
  const at = cache.have.get(path)?.fp === e.fp ? path : byTag(path)?'':twin(e.fp);
  const meta=at&&cache.have.get(at); if (!meta||meta.size!==e.size) return null;
  try { const r = await limit(cache.store.get(at,meta), 10000, '读本机素材'); if (r) { troubles = 0; return r; } if(cache.have.get(at)===meta)cache.have.delete(at); } catch (err) { trouble(err); } return null;
}
// ---------- 从哪台下 ----------
// hosts[0] 只供没有镜像的本地/离线版使用。清单配了镜像, 刷新、缓存满、故障切换都只走镜像。
// 整台镜像 8 秒没应答时快速切换。已有正文或同机其他请求在传输时, 每个文件独立判断 20 秒静默。
const host = (base, ms) => ({ base, ms, ms0: ms, n: 0, at: 0, last: 0, until: 0, fails: 0, retryAt: 0, files: 0, bytes: 0 }), hosts = cache.hosts = [host(ASSETS, 300)];
const QUIET = 8000, FILE_QUIET = 20000, RETRY_WINDOW = 2500;
export function setMirrors(list) {
  const want = mirrorBases(list, ASSETS);
  for (let i = hosts.length - 1; i > 0; i--) if (!want.includes(hosts[i].base)) hosts.splice(i, 1); for (const base of want) if (!hosts.some(h => h.base === base)) hosts.push(host(base, 60));
}
export function pickHost(now = performance.now(), tried) {
  if (hosts.length === 1) return hosts[0];
  let best = null; const score = h => (h.n + 1) * (!h.n && now - h.at > 30000 ? h.ms0 : h.ms);
  for (const h of hosts) if (h !== hosts[0] && !tried?.has(h.base) && h.until <= now && !h.probe && !(h.fails && h.n) && (!best || score(h) < score(best))) best = h;
  return best;
}
export function restHost(h, now = performance.now()) {
  if (h.until > now) return;
  const scale = 2 ** h.fails++;
  h.until = now + Math.min(300000, 15000 * scale);
  h.retryAt = now + Math.min(5000, 1000 * scale);
}
function liveHost(h) { h.fails = h.until = h.retryAt = 0; }
// 主动点重试时允许立刻探测，仍只放行一份前台请求，直到收到首块。
export function retryMirrors() {
  for (const h of hosts.slice(1)) if (h.fails && !h.probe) h.retryAt = 0;
}
// 从一台取一个文件 → ArrayBuffer。add(字节) 边下边记
async function pull(h, tail, e, init, add, healthy) {
  const mirror = h !== hosts[0], stop = new AbortController(), outer = init.signal, t0 = performance.now();
  let timer, reader, headers = false, last = t0;
  const abort = reason => { stop.abort(reason); reader?.cancel(reason).catch(() => {}); };
  const pass = () => abort(outer.reason);
  const watch = () => {
    const now = performance.now(), left = Math.min(last + FILE_QUIET, mirror && !headers ? Math.max(t0, h.last) + QUIET : Infinity) - now;
    if (left <= 0) abort(Error('素材下载超时')); else timer = setTimeout(watch, left);
  };
  if (outer?.aborted) throw outer.reason;
  outer?.addEventListener('abort', pass, { once: true });
  if (!h.n++) h.last = t0;
  watch();
  async function receive() {
    const r = await net(h.base + tail, { ...init, ...(mirror && { credentials: 'omit' }), signal: stop.signal });
    if (stop.signal.aborted) throw stop.signal.reason;
    headers = true; last = h.last = performance.now();
    if (!r.ok) throw new HttpError(r);
    if (!e) { liveHost(h); return r; } // 清单之外的素材直接把响应交给浏览器
    let data, got = 0;
    if (r.body?.getReader) {
      reader = r.body.getReader();
      const out = new Uint8Array(e.size), more = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (stop.signal.aborted) throw stop.signal.reason;
        if (done) break;
        if (!value.length) continue;
        last = h.last = performance.now();
        if (!got) healthy?.();
        if (got + value.length <= e.size && !more.length) out.set(value, got); else more.push(value);
        got += value.length; add(value.length);
      }
      if (got === e.size) data = out.buffer; else { const all = new Uint8Array(got); all.set(out.subarray(0, Math.min(got, e.size))); let o = got - more.reduce((s, v) => s + v.length, 0); if (more.length) { for (const v of more) { all.set(v, o); o += v.length; } } data = all.buffer; }
    } else { data = await r.arrayBuffer(); if (stop.signal.aborted) throw stop.signal.reason; add(data.byteLength); }
    h.at = performance.now(); h.ms = h.ms * .8 + Math.min(5000, (h.at - t0) / (1 + e.size / 1e5)) * .2; if (data.byteLength === e.size) { liveHost(h); h.files++; h.bytes += got || data.byteLength; } return data;
  }
  try { return await until(receive(), stop.signal); }
  finally { h.n--; clearTimeout(timer); outer?.removeEventListener('abort', pass); }
}
async function fromHosts(tail, e, init, { add, rollback, foreground, budget } = {}) {
  if (hosts.length === 1) {
    if (budget) budget.left--;
    return pull(hosts[0], tail, e, init, add);
  }
  const tried = new Set(), started = performance.now(); let last, stale, retryUntil;
  for (;;) {
    if (init.signal?.aborted) throw init.signal.reason;
    if (budget?.left === 0) throw stale || last || Error('下载次数已用完');
    const now = performance.now();
    let h = pickHost(now, tried);
    if (!h || h === hosts[0]) {
      // 唯一可用的镜像正在探测恢复时, 同一批的其他文件等探测结果。
      const pending = hosts.filter(m => m.probe && !tried.has(m.base)).map(m => m.probe);
      if (pending.length) { await until(Promise.race(pending), init.signal); continue; }
      // 前台加载遇到短暂双站故障时多试一轮。整图下载器有自己的重试和暂停逻辑。
      // 用当前文件探测，不向主站要素材。同批请求在上面等首个探测的首块。
      if (foreground && !stale && now - started < QUIET && hosts.length > 1) {
        if (!retryUntil) { retryUntil = now + RETRY_WINDOW; tried.clear(); }
        // 同批旧请求仍在返回错误时 n 可大于 0，不能让最先失败的文件跳过等待。
        const cold = hosts.slice(1).filter(m => m.fails && !m.probe && !tried.has(m.base) && m.retryAt <= retryUntil)
          .sort((a, b) => a.retryAt - b.retryAt)[0];
        if (cold) {
          if (cold.retryAt > now) {
            await until(new Promise(done => setTimeout(done, Math.ceil(cold.retryAt - now))), init.signal);
            continue;
          }
          h = cold;
        }
      }
      if (!h || h === hosts[0]) throw stale || last || Error('资源镜像暂时不可用，请稍后重试');
    }
    tried.add(h.base);
    if (budget) budget.left--;
    let release;
    if (h.fails) h.probe = new Promise(done => { release = done; });
    try {
      const data = await pull(h, tail, e, init, add, release && (() => {
        // 首块数据即证明线路恢复，不让一份慢速大文件占住整批下载。
        liveHost(h); h.probe = null; release(); release = null;
      }));
      if (e && data.byteLength !== e.size) throw new HttpError(new Response(null, { status: 404 })); // 触发整图下载器更新清单
      return data;
    } catch (err) {
      rollback?.();
      if (init.signal?.aborted) throw init.signal.reason;
      if (loginExpired(err)) throw err;
      // 404 和清单长度不符都只影响当前文件。仍尝试另一站，保留整图下载的清单更新信号。
      if (err?.response?.status === 404) { stale = err; if (release) liveHost(h); }
      else {
        if (release) h.until = 0; // 提前探测失败，重新计算退避
        if (err?.message !== '素材下载超时' || performance.now() - h.last >= QUIET) restHost(h);
        last = err instanceof HttpError || err?.message === '素材下载超时' ? err : Error('资源镜像连接失败，请稍后重试');
      }
    } finally { if (release) { h.probe = null; release(); } }
  }
}
// 下载一个文件 (同一个文件同时只下一次), 边下边计数; 大小和清单一致才存
export function download(path, e, { reload = false, signal, onProgress, foreground = false, budget } = {}) {
  const previous=inflight.get(path);
  let job = (previous?.fp===e.fp&&previous) || !byTag(path) && inflight.get('#' + e.fp);
  if (job && !reload) { job.watch(onProgress, signal); return until(job, signal); }
  const generation=clearing?-1:epoch;
  let got = 0, listeners;
  // 每个任务有自己的订阅者和绝对进度。共享下载时补发已收到的字节，切换镜像时只清零当前文件。
  const notify = () => listeners?.forEach(fn => fn());
  const watch = (onProgress, signal) => {
    if (!onProgress || signal?.aborted) return;
    const fn = () => { if (!signal?.aborted) try { onProgress(Math.min(got, e.size)); } catch { /* UI 异常不影响传输 */ } };
    (listeners ||= new Set()).add(fn); if (got) fn();
  };
  watch(onProgress, signal);
  job = (async () => {
    S.want += e.size;
    try {
      const keep = cache.on && cache.writing && !cache.full, tail = path.split('/').map(encodeURIComponent).join('/') + '?v=' + e.fp, init = { cache: reload ? 'reload' : keep ? 'no-store' : 'default', signal };   // 自己存了就别让浏览器再存一份; 存不下时交给浏览器的缓存
      const add = n => { got += n; S.got += n; S.netBytes += n; notify(); };
      const rollback = () => { if (got) { S.got -= got; got = 0; notify(); } };
      const data = await fromHosts(tail, e, init, { add, rollback, foreground, budget });
      S.netFiles++; return { data, saved: data.byteLength === e.size && generation===epoch && !clearing ? track(save(path,e,data,generation)) : Promise.resolve(false) };   // 大小对不上 = 服务器上的刚换过: 给这次用, 不存, 下次打开清单就是新的
    } finally { S.want += got - e.size; listeners?.clear(); }
  })();
  job.fp=e.fp; job.watch=watch;
  const tag = '#' + e.fp; inflight.set(path, job); inflight.set(tag, job); const free = () => { for (const k of [path, tag]) if (inflight.get(k) === job) inflight.delete(k); }; job.then(free, free); return job;
}
// 写本机: 同时最多 4 个。存满先清过期的再试一次, 还不行就这次开着不再存
async function save(path,e,data,generation) {
  if (!cache.on || !cache.writing || cache.full) return false; if (writes.n >= 4) await new Promise(r => writes.wait.push(r)); writes.n++;
  try {
    if(generation!==epoch||clearing||!cache.writing||cache.full)return false;
    // 压缩是可选的。压缩器长时间没回信, 直接保存原件。
    const {meta,data:bytes}=await limit(forDisk(path,e,data),30000,'压缩素材').catch(()=>({meta:e,data}));
    if(generation!==epoch||clearing||!cache.writing||cache.full)return false;
    // Another download can finish ahead of a slow compression task.
    const desired=cache.manifest?.peek?.(path);
    if(desired&&desired.fp!==e.fp)return false;
    const put = () => limit(cache.store.put(path,meta,bytes),20000,'写入本机缓存');
    try { await put(); }
    catch (err) {
      if (err?.name !== 'QuotaExceededError' || !await limit(sweep(),15000,'清理旧素材').catch(() => 0)) throw err;
      if(generation!==epoch||clearing||!cache.writing)return false;
      await put();
    }
    if(generation!==epoch||clearing)return false;
    cache.have.set(path,meta); if (twinsOf === cache.have) twins.set(e.fp, path); S.stored++; S.failed = 0; return true;
  } catch (err) {
    if (err?.name === 'QuotaExceededError') { if (!cache.full) { cache.full = true; console.warn('本机空间不够, 新素材不再存'); tell('full'); } }
    else if ((++S.failed >= 5 || err?.message === '写入本机缓存超时') && cache.writing) { cache.writing = false; cache.why = '写不进本机存储：' + (err?.message || err); console.warn(cache.why); tell('broken'); } return false;
  } finally { writes.n--; writes.wait.shift()?.(); }
}
async function get(path, raw, init) {
  await ready;
  let e = null; if (cache.on) try { e = await cache.manifest.find(path); } catch { /* 分清单没取到 */ }
  if (!e) return rawAsset(raw, init, new URL(raw, HOME));
  if (init?.method === 'HEAD') return new Response(null, { headers: { 'last-modified': e.fp, 'content-length': String(e.size) } });   // iconStore.js 拿它判断素材换没换
  const reload = init?.cache === 'reload';
  if (!reload) { const r = await readLocal(path, e); if (r) { S.want += e.size; S.got += e.size; S.hitBytes += e.size; S.hitFiles++; return r; } }
  for (let i = 0; ; i++) try { const { data } = await until(download(path, e, { reload, foreground: true }), init?.signal); return respond(path, data); } catch (err) { if (err instanceof HttpError) return err.response; if (i || err?.name !== 'AbortError' || init?.signal?.aborted) throw err; }   // 搭了「下载整张地图」的车、那边点了暂停: 自己再下一次
}
// 未入清单、显式版本参数、Request (例如带完整性校验的结算图) 仍走镜像, 不转发主站的凭证。
async function rawAsset(input, init, u) {
  await ready;
  if (hosts.length === 1) return net(input, init);
  const req = new Request(typeof input === 'string' ? u : input, init);
  const { method, cache, integrity, signal } = req, headers = new Headers();
  for (const k of ['accept', 'range']) if (req.headers.has(k)) headers.set(k, req.headers.get(k));
  try { return await fromHosts(u.href.slice(ASSETS.length), null, { method, cache, integrity, signal, headers }, { foreground: true }); }
  catch (err) { if (err instanceof HttpError) return err.response; throw err; }
}
if (offered) {
  globalThis.fetch = function fetch(input, init) {
    const request = input instanceof Request, method = init?.method || (request ? input.method : 'GET');
    if (method === 'GET' || method === 'HEAD') {
      let u; try { u = new URL(request ? input.url : input, location.href); } catch { return net(input, init); }
      if (u.href.startsWith(ASSETS) && !/^(?:manifest\.json(?:[?#]|$)|cache\/)/.test(u.href.slice(ASSETS.length))) {
        if (request || u.search) return rawAsset(input, init, u);
        const path = pathOf(u); if (path) return PACKED.test(path) ? get(path, input, init).then(unpackResponse) : get(path, input, init);
      }
    }
    return net(input, init);
  };
}
if (offered && !off) {
  // Three 的贴图用 <img> 加载, 不经过 fetch: 没有 Service Worker 时改成从本机取数据再交给 <img>
  const load = THREE.ImageLoader.prototype.load;
  THREE.ImageLoader.prototype.load = function (url, onLoad, onProgress, onError) {
    let u; try { u = new URL((this.path ?? '') + url, location.href); } catch { u = null; } const path = u && pathOf(u); if (!path || navigator.serviceWorker?.controller) return load.call(this, url, onLoad, onProgress, onError);
    const img = document.createElementNS('http://www.w3.org/1999/xhtml', 'img'), me = this; this.manager.itemStart(url);
    get(path, u.href).then(r => { if (!r.ok) throw Error('HTTP ' + r.status); return r.blob(); }).then(b => { const src = URL.createObjectURL(b); img.onload = () => { URL.revokeObjectURL(src); onLoad?.(img); me.manager.itemEnd(url); }; img.onerror = e => { URL.revokeObjectURL(src); fail(e); }; img.src = src; }, e => fail(e));
    const fail = e => { onError?.(e); me.manager.itemError(url); me.manager.itemEnd(url); }; return img;
  };
} else if (!offered && globalThis.document) globalThis.fetch = (input, init) => typeof input === 'string' && PACKED.test(input.split('?')[0]) ? net(input, init).then(unpackResponse) : net(input, init);   // 不开缓存时也要能读重排过的素材 (unpack.js)

// ---------- 进度 ----------
export const sizeOf = path => cache.manifest?.peek(path)?.size || 0;
// 从现在起要了多少、到了多少 (含读本机的), 其中有多少是现下的
export function meter() { const a = { ...S }; return { get want() { return S.want - a.want; }, get got() { return S.got - a.got; }, get net() { return S.netBytes - a.netBytes; } }; }
export const mb = n => n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : (n / 1e6).toFixed(n < 1e7 ? 1 : 0) + ' MB';
export const assetPath = url => { try { return pathOf(new URL(url, location.href)); } catch { return ''; } };

export function diskUsage(){
  let bytes=0,original=0,eligible=0;
  for(const [p,e] of cache.have){
    original+=e.size; bytes+=e.disk||e.size;
    if(canShrink(p,e))eligible+=e.size;
  }
  return {bytes,original,saved:original-bytes,eligible};
}
// Repack previous releases in place, one item at a time. A new version,
// cancellation, full disk or page close leaves the original usable.
export function compactAssets({signal,progress}={}){
  if(compactJob)return compactJob;
  const version=epoch;
  const cancelled=()=>signal?.aborted||version!==epoch||clearing||!cache.on||cache.full||!cache.writing||globalThis.sdc?.raid||globalThis.sdc?.busy;
  compactJob=(async()=>{
    await ready;
    let done=0,saved=0,total=0,last=0;
    const tasks=[];
    for(const [p,e] of cache.have)if(canShrink(p,e)){total+=e.size;tasks.push([p,e]);}
    for(const [p,e] of tasks){
      if(cancelled())break;
      if(cache.have.get(p)!==e||inflight.has(p))continue;
      const r=await cache.store.get(p,e);
      if(!r)continue;
      const data=await r.arrayBuffer();
      if(cancelled()||data.byteLength!==e.size)continue;
      const item=await forDisk(p,e,data);
      if(cancelled()||!item.meta.disk||cache.have.get(p)!==e||inflight.has(p))continue;
      if(!await cache.store.compact(p,e,item.meta,item.data))continue;
      if(cache.have.get(p)===e)cache.have.set(p,item.meta);
      saved+=e.size-item.meta.disk;done+=e.size;
      if(performance.now()-last>200){progress?.({done,total,saved});last=performance.now();}
    }
    return {done,total,saved,paused:!!cancelled()};
  })().finally(()=>{compactJob=null;tell('change');});
  return compactJob;
}
export function clearAssets(){
  if(clearing)return clearing;
  ++epoch;inflight.clear();
  clearing=(async()=>{
    await clearResultAssets();await ready;if(!cache.store)return;
    await Promise.allSettled([...busyWrites,compactJob]);
    const root=cache.manifest&&JSON.stringify(cache.manifest.root);
    await cache.store.clear();cache.have.clear();twins.clear();
    if(root)await cache.store.setText(STATE,root).catch(()=>{});
    cache.full=false;cache.writing=true;S.failed=0;
    navigator.serviceWorker?.controller?.postMessage({type:'root'});tell('change');
  })().finally(()=>{clearing=null;});
  return clearing;
}

// ---------- Service Worker (HTTPS / localhost 才有) ----------
export async function startWorker() {
  const sw = navigator.serviceWorker; if (!sw) { cache.worker = '没有'; return; }
  if (!offered || off) { for (const r of await sw.getRegistrations()) if (r.scope === HOME) { await r.unregister(); console.info('这个服务器不提供素材清单, 撤掉以前装的 Service Worker'); } return; }
  try {
    await sw.register('./sw.js', { type: 'module', updateViaCache: 'none' }); const reg = await sw.ready; await ready; if (!cache.on || cache.offline) { cache.worker = '在用'; return; }
    if (!cache.manifest.root.shell) { cache.worker = '在用'; return; }
    const files = [...parsePart(await partText(cache.manifest.root.shell))].map(([p, e]) => [p, e.fp]); cache.worker = '在存网页';
    sw.addEventListener('message', e => { if (e.data?.type === 'shell') { cache.worker = e.data.error ? '网页没存全：' + e.data.error : '在用'; if (e.data.error) console.warn(cache.worker); tell('change'); } }); (reg.active || sw.controller)?.postMessage({ type: 'shell', files });
  } catch (e) { cache.worker = '装不上：' + e.message; console.warn('Service Worker', e); }
}
if (!globalThis.document?.readyState) { /* 单测里没有网页 */ } else if (document.readyState === 'complete') startWorker().catch(e => console.warn(e)); else addEventListener('load', () => startWorker().catch(e => console.warn(e)), { once: true });
