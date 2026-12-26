// iconStore.js - 画好的物品图标存进浏览器数据库 (IndexedDB)，下次启动直接取，不用再载模型现画。离线端也是把图标存在硬盘的 Icon Cache 里重复用。
// 换了模型、图标视角或画法要作废旧图：改画法时把 REV 加一；重导素材时清单文件变了会自动作废。存不了 (隐私模式等) 就当没有，照旧现画。
const NAME = 'sdc_icons', STORE = 'icons', REV = 1, LIMIT = 6000, FILES = ['./assets/items/items_assets.json', './assets/items/icon_pivots.json', './assets/weapons/offline/manifest.json', './assets/weapons/offline/partrig.json'];
let ready = null, queue = new Map(), timer = 0;
const run = (db, mode, fn) => new Promise(r => { try { const t = db.transaction(STORE, mode), out = fn(t.objectStore(STORE)); t.oncomplete = () => r(out); t.onerror = t.onabort = () => r(null); } catch { r(null); } });
// 清单文件的修改时间和大小；拿不到 (打包后的应用) 就只看 REV 和调用方给的内容摘要
async function stampOf(extra) {
  const heads = await Promise.all(FILES.map(f => fetch(f, { method: 'HEAD' }).then(r => (r.headers.get('last-modified') || '') + '/' + (r.headers.get('content-length') || '')).catch(() => '')));
  return REV + '|' + extra + '|' + heads.join('|');
}
export const digest = text => { let h = 2166136261; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619); return (h >>> 0).toString(36) + text.length; };
export function openIcons(extra = '') {
  return ready ??= new Promise(r => {
    try { const q = indexedDB.open(NAME, 1); q.onupgradeneeded = () => q.result.createObjectStore(STORE); q.onsuccess = () => r(q.result); q.onerror = q.onblocked = () => r(null); } catch { r(null); }
  }).then(async db => {
    if (!db) return null;
    const stamp = await stampOf(extra), old = await run(db, 'readonly', s => { const o = {}; s.get('#stamp').onsuccess = e => { o.stamp = e.target.result; }; s.count().onsuccess = e => { o.n = e.target.result; }; return o; });
    if (!old) return null;
    if (old.stamp !== stamp || old.n > LIMIT) await run(db, 'readwrite', s => { s.clear(); s.put(stamp, '#stamp'); });
    return db;
  });
}
// keys → Map(key → Blob)，没存过的不在里面
export async function readIcons(keys) {
  const db = await openIcons(), out = new Map(); if (!db || !keys.length) return out;
  await run(db, 'readonly', s => { for (const k of keys) s.get(k).onsuccess = e => { if (e.target.result instanceof Blob) out.set(k, e.target.result); }; }); return out;
}
export function saveIcon(key, blob) {
  queue.set(key, blob); timer ||= setTimeout(async () => { timer = 0; const rows = queue; queue = new Map(); const db = await openIcons(); if (db) await run(db, 'readwrite', s => { for (const [k, b] of rows) s.put(b, k); }); }, 400);
}
export function clearStore() { queue.clear(); if (ready) ready = ready.then(async db => { if (db) await run(db, 'readwrite', s => s.clear()); return db; }); }
