// sw.js - Service Worker, 只在 HTTPS / localhost 上有 (局域网 http 没有, 那时全靠页面里的 assetCache.js)。做两件页面自己做不到的事:
//   1. <img>、样式表里的背景图、字体: 也按内容指纹从本机读 (脚本用 fetch 取的素材由 assetCache.js 自己管, 这里不插手)
//   2. 断网时还能打开网页: 页面和脚本永远先问服务器要最新的, 问不到才用上次存的那份
import { Manifest, CacheStore, ROOT, CACHE, SHELL, STATE, typeOf, respond, limit } from './src/cacheCore.js';
import { partLoader, requestText, jsonRoot, mirrorBases } from './src/manifestFetch.js';
const HOME = new URL('./', location.href).href, ASSETS = HOME + 'assets/', shellKey = path => HOME + path;
let store = null, manifest = null, loading = null;
const open = () => store ||= CacheStore.open(ASSETS);
// 总清单: 打开网页时向服务器要新的; Service Worker 被系统停掉又叫醒时用页面刚存下的那份
async function load(fresh) {
  const s = await open(); let root = null;
  if (fresh) try { root = jsonRoot(await requestText(fetch, HOME + ROOT.slice(2), 4000)); } catch { /* 断网 */ }
  root ??= jsonRoot(await s.text(STATE).catch(() => null)); if (!root) return manifest;
  if (manifest) manifest.adopt(root);
  else manifest = new Manifest(root, partLoader(ASSETS, fetch, () => store, () => manifest.root));
  return manifest;
}
const ready = () => loading || (manifest ? Promise.resolve(manifest) : loading = load(false).catch(() => null).finally(() => { loading = null; }));
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(Promise.all([self.clients.claim(), caches.keys().then(all => Promise.all(all.filter(n => n.startsWith('sdc-') && n !== CACHE && n !== SHELL).map(n => caches.delete(n))))])));
self.addEventListener('message', e => {
  if (e.data?.type === 'root') { store = null; loading = load(false).catch(() => null).finally(() => { loading = null; }); e.waitUntil(loading); }
  if (e.data?.type === 'shell') e.waitUntil(keepShell(e.data.files).then(n => e.source?.postMessage({ type: 'shell', n }), err => e.source?.postMessage({ type: 'shell', error: String(err?.message || err) })));
});
// 页面跑起来以后把整套脚本存一份 (断网打开用): files = [[路径, 指纹]]; 没变的不重下, 清单里没有了的删掉
async function keepShell(files) {
  const c = await caches.open(SHELL), old = new Map(); for (const r of await c.keys()) old.set(r.url, (await c.match(r))?.headers.get('x-sdc-fp'));
  const want = new Map(files.map(([p, fp]) => [shellKey(p), fp])); let n = 0; const todo = [...want].filter(([u, fp]) => old.get(u) !== fp);
  await Promise.all(Array.from({ length: 24 }, async () => { while (todo.length) { const [u, fp] = todo.shift(), r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw Error(u + ' ' + r.status); await c.put(u, new Response(await r.arrayBuffer(), { headers: { 'content-type': r.headers.get('content-type') || typeOf(u), 'x-sdc-fp': fp } })); n++; } }));
  for (const u of old.keys()) if (!want.has(u)) await c.delete(u); return n;
}
async function shell(req, url) {
  const key = url.pathname.endsWith('/') ? shellKey('index.html') : url.origin + url.pathname;
  try { return await (req.mode === 'navigate' ? limit(fetch(req), 12000, '网页') : fetch(req)); }
  catch (e) { const r = await (await caches.open(SHELL)).match(key); if (r) return r; throw e; }
}
let nextMirror = 0;
async function readAsset(req, e) {
  const mirrors = mirrorBases(manifest?.root.mirrors, ASSETS);
  const tail = req.url.slice(ASSETS.length).split('?')[0] + '?v=' + e.fp;
  const offset = nextMirror++;
  let error;
  for (let i = 0; i < (mirrors.length || 1); i++) {
    const controller = new AbortController();
    let timer;
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), 20000); };
    if (mirrors.length) arm();
    try {
      const base = mirrors.length ? mirrors[(offset + i) % mirrors.length] : ASSETS;
      const r = await fetch(base + tail, {cache:'no-store', credentials:mirrors.length ? 'omit' : 'same-origin', signal:controller.signal});
      if (!r.ok) { error = r; continue; }
      // 弱网的大图片可能超过 20 秒。只在连续没有数据时切站，保持读取的文件不重下。
      let data;
      if (mirrors.length && r.body?.getReader) {
        const reader = r.body.getReader(), bytes = new Uint8Array(e.size);
        let n = 0;
        arm();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value.length) continue;
          if (n + value.length > bytes.length) { controller.abort(); throw Error('素材长度不符'); }
          bytes.set(value, n); n += value.length; arm();
        }
        if (n !== e.size) { error = new Response(null, {status:502}); continue; }
        data = bytes.buffer;
      } else data = await r.arrayBuffer();
      if (data.byteLength === e.size) return data;
      error = new Response(null, {status:502});
    } catch (err) { error = err; }
    finally { clearTimeout(timer); }
  }
  if (error instanceof Response) return error;
  throw error;
}
async function asset(req, path) {
  let e = null; const s = await open(); try { e = await (await ready())?.find(path); } catch { /* 清单读不到就直接要 */ }
  if (!e) return fetch(req);
  const had = await s.get(path, e).catch(() => null); if (had) return had;
  const data = await readAsset(req, e);
  if (data instanceof Response) return data;
  s.put(path, e, data).catch(() => { /* 存满了: 照常显示, 只是没存 */ });
  return respond(path, data);
}
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url); if (req.method !== 'GET' || url.origin !== location.origin || req.headers.has('range')) return;
  if (req.mode === 'navigate') { if (url.href.split(/[?#]/)[0] !== HOME && url.pathname !== new URL('index.html', HOME).pathname) return; loading = load(true).catch(() => null).finally(() => { loading = null; }); e.respondWith(shell(req, url)); return; }
  if (!req.destination) return;   // fetch() 发的: 页面自己管
  if (url.href.startsWith(ASSETS)) { if (url.search) return; e.respondWith(asset(req, decodeURIComponent(url.pathname.slice(new URL(ASSETS).pathname.length)))); return; }
  if (/\.(js|css)$/.test(url.pathname)) e.respondWith(shell(req, url));
});
