// assetDownload.js - 「下载整张地图」: 按清单把一组素材全部存到本机。可以暂停, 再点继续时已经存好的不重下 (按文件续传); 一次只下一组, 别的排队; 战局里自动停下, 出局接着下。
import { cache, ready, download, stored, byTag, sweep, onCache, mb, refreshManifest, until } from './assetCache.js';
import { limit } from './cacheCore.js';
import { RETRIES, cacheErrorText, loginExpired } from './manifestFetch.js';
import { aac } from './offlineaudio.js';

// 手机和 Apple 芯片的 Mac 读 ASTC, 别的电脑读 DXT (和 meshworld.js 的判断一致), 两边要下的文件不同
let kind = null;
export function deviceKind() { if (kind) return kind; try { const gl = document.createElement('canvas').getContext('webgl2'); kind = gl?.getExtension('WEBGL_compressed_texture_astc') ? 'phone' : 'desktop'; gl?.getExtension('WEBGL_lose_context')?.loseContext(); } catch { kind = 'desktop'; } return kind; }
export async function setFiles(name) {
  await ready; await aac.check(); const M = cache.manifest, def = M?.root.sets[name]; if (!def) return []; const skip = deviceKind() === 'phone' ? 'df' : 'pf', all = [], out = { push: q => { const k = byTag(q[0]) ? q[0] : q[1].fp; if (seen.has(k)) return; seen.add(k); all.push(q); } }, seen = new Set();   // 内容一样的只算一次 (图片和字体除外, 见 byTag)
  // 解不了 AAC 的浏览器 (安卓 Edge): 声音下 .ogg, 不下用不了的 .m4a
  const twin = path => path.replace('audio/m4a/', 'audio/opus/').replace(/\.m4a$/, '.ogg');
  const root = M.root;
  for (const p of def.parts) { const rows = await M.part(p) || new Map(); for (const [path, e] of rows) if (aac.no && path.endsWith('.ogg') || (!e.kind || !skip.includes(e.kind)) && !(aac.no && path.endsWith('.m4a') && rows.has(twin(path)))) out.push([path, e]); }
  if (def.shared) {
    for (const path of (await M.loadText(def.shared)).split('\n')) {
      if (!path) continue;
      const e = await M.find(path);
      if (!e && !root.partial) throw Error('共享清单不完整，请重新获取清单');
      if (e && (!e.kind || !skip.includes(e.kind))) out.push([path, e]);
    }
  }
  if (root !== M.root) throw Error('地图清单已更新，请重新获取清单');
  return all;
}
const has = stored;   // 内容一样的在别的路径上存过也算
export async function setState(name) { const files = await setFiles(name); let bytes = 0, have = 0, left = 0; for (const [p, e] of files) { bytes += e.size; if (has(p, e)) have += e.size; else left++; } return { bytes, have, left, files: files.length }; }
export const setNames = () => Object.entries(cache.manifest?.root.sets || {}).map(([id, s]) => ({ id, title: s.title }));
// 本机还能存多少 (只有安全环境能问; 局域网 http 问不到 = null)
export async function room() { try { const e = await limit(navigator.storage.estimate(), 3000, '查空间'); return { free: Math.max(0, e.quota - e.usage), used: e.usage }; } catch { return null; } }

// 同时下多少个: 素材平均一个才 60 多 KB, 服务器隔着国境来回一趟约 0.2 秒, 下得多快只看同时下几个 (实测 6 个 0.5 MB/s, 32 个 6 MB/s, 再多一条连接也跑不动了)。nginx 同一个地址最多 512 个
// 大文件不能一起堆在内存里: 正在下的和下完等着写盘的加起来不超过 FLIGHT
const LANES = 32, FLIGHT = 48e6;

export const jobs = new Map();   // 名字 → {state: 'wait' | 'run' | 'pause' | 'done' | 'error' | 'full', got, total, speed, note}
const watchers = new Set();
export const onJobs = fn => { watchers.add(fn); return () => watchers.delete(fn); };
let running = false, lastTell = 0; const say = force => { const t = performance.now(); if (!force && t - lastTell < 200) return; lastTell = t; for (const f of watchers) f(); };
export function pauseSet(name) { const j = jobs.get(name); if (j && (j.state === 'run' || j.state === 'wait')) { j.state = 'pause'; j.stop?.abort(); j.inFlight = j.speed = 0; j.phase = ''; say(true); } }
export function startSet(name) { const j = jobs.get(name) || { got: 0, total: 0, speed: 0 }; if (j.state === 'run' || j.state === 'wait') return; j.state = 'wait'; j.note = ''; jobs.set(name, j); say(true); void pump(); }
const inRaid = () => { const r = globalThis.sdc?.raid; return !!r && !r.paused; }, sleep = ms => new Promise(r => setTimeout(r, ms));
async function pump() { if (running) return; running = true; try { for (;;) { const next = [...jobs].find(([, j]) => j.state === 'wait'); if (!next) break; await run(...next); say(true); } } finally { running = false; } }
async function run(name, j, renew = 0, budgets = new Map()) {
  const stop = j.stop = new AbortController(), signal = stop.signal;
  // 暂停不必等排队写入、核对清单或退避结束。已提交的浏览器写入可以正常收尾。
  const wait = work => until(Promise.resolve(work), signal);
  const end = (state, note) => {
    if (signal.aborted || j.stop !== stop) return;
    j.state = state; j.note = note; stop.abort();
  };
  Object.assign(j, { state: 'run', speed: 0, inFlight: 0, phase: '正在核对清单', note: '' }); say(true);
  try {
    for (let i = 0; i < 90 && cache.manifest?.root.partial; i++) {
      j.note = '服务器正在整理素材清单，稍等'; say(true); await wait(refreshManifest());
      if (cache.offline) break;
      if (cache.manifest.root.partial) await wait(sleep(1000));
    }
    if (cache.manifest?.root.partial) throw Error('素材清单还没准备好');
    j.note = '';
    const files = await wait(setFiles(name)), todo = files.filter(([p, e]) => !has(p, e));
    if (signal.aborted) return;
    j.total = files.reduce((s, [, e]) => s + e.size, 0);
    const need = todo.reduce((s, [, e]) => s + e.size, 0);
    j.got = j.total - need;
    if (!cache.on || !cache.writing) return end('error', cache.why || '本机存储用不了');
    const r = await wait(room());
    if (r && need > r.free * .97) {
      j.phase = '正在清理旧素材'; say(true);
      await wait(limit(sweep(), 15000, '清理旧素材').catch(() => 0));
      const q = await wait(room());
      if (q && need > q.free * .97) return end('full', '还要 ' + mb(need) + '，浏览器只给了 ' + mb(q.free) + '。先清掉不玩的，或者腾出设备空间再下。');
    }
    if (signal.aborted) return;
    cache.full = false;
    // got 只记保存成功的文件。inFlight 包含已收未存的字节，换线时仅撤回该文件。
    let flight = 0, reading = 0, writing = 0, retrying = 0, stale = false;
    let t0 = performance.now(), last = t0, received = 0;
    j.phase = '正在连接下载站';
    const clock = setInterval(() => {
      if (signal.aborted) return;
      const now = performance.now();
      if (now - t0 >= 1000) {
        const v = received * 1000 / (now - t0);
        if (received) j.speed = j.speed ? j.speed * .6 + v * .4 : v;
        t0 = now; received = 0;
      }
      if (!reading || now - last >= 2000) j.speed = 0;
      j.phase = !reading && writing ? '正在写入本机' : retrying ? '正在重试' :
        j.inFlight || received ? '正在接收素材' : '正在连接下载站';
      say();
    }, 250);
    async function lane() {
      while (todo.length && !signal.aborted && !stale) {
        if (inRaid()) { j.note = '战局里先停下，出局接着下'; await wait(sleep(1000)); continue; }
        j.note = '';
        if (flight && flight + todo[0][1].size > FLIGHT) { await sleep(20); continue; }
        const [p, e] = todo.shift();
        flight += e.size;
        // 每个内容版本首次 + 最多五次重试，包含切换镜像和更新总清单后的请求。
        const key = p + ':' + e.fp;
        const budget = budgets.get(key) || { left: RETRIES + 1 };
        budgets.set(key, budget);
        const started = performance.now();
        let failures = 0;
        try {
          while (!signal.aborted && !stale) {
            if (failures && inRaid()) { j.note = '战局里先停下，出局接着下'; await wait(sleep(1000)); continue; }
            j.note = '';
            let n = 0, saving = false, open = true;
            const onProgress = bytes => {
              if (!open || saving || signal.aborted) return;
              if (bytes > n) { received += bytes - n; last = performance.now(); }
              j.inFlight += bytes - n; n = bytes;
            };
            reading++;
            try {
              if (!budget.left) return end('error', '下载中断，已保存的素材会保留，点继续重试。');
              const { data, saved } = await download(p, e, { signal, onProgress, budget, foreground: failures > 0 });
              if (signal.aborted) return;
              if (data.byteLength !== e.size) { stale = true; return; }
              onProgress(e.size);
              saving = true; reading--; writing++;
              if (!await wait(saved) && !has(p, e)) {
                if (cache.full) return end('full', '本机空间满了。先清掉不玩的，或者腾出设备空间再点继续。');
                throw Error(cache.why || '写不进本机存储');
              }
              if (!signal.aborted) j.got += e.size;
              budgets.delete(key);
              break;
            } catch (err) {
              if (signal.aborted || stale) return;
              if (err?.response?.status === 404) { stale = true; return; }
              if (loginExpired(err)) return end('error', cacheErrorText(err) + '。已下载的素材会保留。');
              failures++;
              if (!cache.on || !cache.writing || !budget.left || failures > RETRIES || (failures >= 2 && performance.now() - started >= 20000)) {
                return end('error', cacheErrorText(err) + '。已经存好的不会重下，点继续重试。');
              }
            } finally {
              open = false;
              if (saving) writing--; else reading--;
              if (!signal.aborted) j.inFlight -= n;
            }
            retrying++;
            try { await wait(sleep(Math.min(5000, 1000 * 2 ** (failures - 1)))); } finally { retrying--; }
          }
        } finally { flight -= e.size; }
      }
    }
    try { await Promise.all(Array.from({ length: Math.min(todo.length, LANES) }, lane)); }
    finally { clearInterval(clock); }
    if (signal.aborted) return;
    if (stale) {
      if (renew >= 2) return end('error', '下载站的素材和清单不一致，稍后点继续。已存好的文件会保留。');
      j.phase = '正在更新清单'; j.speed = 0; say(true);
      await wait(sleep(1000)); await wait(refreshManifest());
      if (!signal.aborted) { stop.abort(); return await run(name, j, renew + 1, budgets); }
    } else end('done', '');
  } catch (e) {
    end('error', cacheErrorText(e) + '。已保存的素材会保留。');
  } finally {
    if (j.stop === stop) { j.stop = null; j.speed = j.inFlight = 0; j.phase = ''; }
  }
}
onCache(what => { if (what === 'change' || what === 'broken') say(true); });
