// cacheCore.js - 素材缓存的公共部分, 页面 (assetCache.js) 和 Service Worker (sw.js) 都用, 所以这里不能碰 DOM。
//   清单: assets/manifest.json 总清单 + assets/cache/<指纹>.txt 分清单 (tools/web_manifest.py 生成, 格式见那里)。文件名和网址都带内容指纹, 内容变了网址就变。
//   存哪里: 有 HTTPS (或 localhost) 用 Cache Storage; 局域网 http 没有它, 用 IndexedDB。
//   IndexedDB 只存 ArrayBuffer 不存 Blob: iOS 18.4 读库里的 Blob 会让 Safari 的网络进程崩掉 (WebKit 292142)。
import {packed,inflate,entry} from './cacheCodec.js';
export const ROOT = './assets/manifest.json', CACHE = 'sdc-assets-v2', SHELL = 'sdc-shell-v1', DB = 'sdc_assets', STATE = '#root';
const TYPES = { json: 'application/json', txt: 'text/plain', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', svg: 'image/svg+xml', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav', otf: 'font/otf', ttf: 'font/ttf', woff2: 'font/woff2', wasm: 'application/wasm' };
export const typeOf = path => TYPES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] || 'application/octet-stream';
export const respond = (path, data) => new Response(data, { status: 200, headers: { 'content-type': typeOf(path), 'content-length': String(data.byteLength ?? data.length) } });
export const partOf = path => { const c = path.split('/'); return (c[0] === 'maps' || c[0] === 'maps_pc') && c.length > 2 ? c[0] + '/' + c[1] : c[0]; };
// '=目录' 一行, 下面每行 '文件名 \t 字节 \t 指纹 \t 类别'
export function parsePart(text) {
  const out = new Map(); let dir = '';
  for (const line of text.split('\n')) { if (!line) continue; if (line[0] === '=') { dir = line.length > 1 ? line.slice(1) + '/' : ''; continue; } const f = line.split('\t'); out.set(dir + f[0], { size: +f[1], fp: f[2], kind: f[3] || '' }); }
  return out;
}
const record = v => !!v && typeof v === 'object' && !Array.isArray(v);
export function validRoot(r) {
  if (!r || r.v !== 1 || !r.id || typeof r.id !== 'string' || !record(r.parts) || !record(r.sets)) return false;
  const file = f => typeof f === 'string' && /^[\w-]+(?:\.txt)?$/.test(f) &&
    (r.integrity == null || /^[\da-f]{64}$/.test(r.integrity[f]));
  return (r.shell == null || file(r.shell)) && Object.values(r.parts).every(row =>
    Array.isArray(row) && file(row[0]) && (row.length === 1 ||
      Number.isSafeInteger(row[1]) && row[1] > 0 && Number.isSafeInteger(row[2]) && row[2] >= 0)) &&
    Object.values(r.sets).every(s => Array.isArray(s?.parts) && s.parts.every(p =>
      typeof p === 'string' && (r.partial || Object.hasOwn(r.parts, p))) && (s.shared == null || file(s.shared)));
}

export class Manifest {
  constructor(root, loadText) { this.root = root; this.loadText = loadText; this.parts = new Map(); }   // loadText(文件名) → 分清单的文字
  // 换成新的总清单: 没变的分清单留着
  adopt(root) { const old = this.root; this.root = root; for (const p of [...this.parts.keys()]) if (old.parts[p]?.[0] !== root.parts[p]?.[0]) this.parts.delete(p); }
  part(name) {
    const row = this.root.parts[name]; if (!row) return Promise.resolve(null);
    let job = this.parts.get(name); if (!job) { job = this.loadText(row[0]).then(t => { const m = parsePart(t); job.rows = m; return m; }); this.parts.set(name, job); job.catch(() => { if (this.parts.get(name) === job) this.parts.delete(name); }); }
    return job;
  }
  async find(path) { return (await this.part(partOf(path)))?.get(path) || null; }
  peek(path) { return this.parts.get(partOf(path))?.rows?.get(path) || null; }   // 分清单已经读好才有
}

// ---- 两种存法, 用法相同: list() 全部 [路径 → {fp, size}], get(路径, 清单项) → Response | null, put(路径, 清单项, ArrayBuffer), del([[路径, 清单项]]), clear()
// Cache Storage 只放内容; 目录 (路径 → 指纹、大小) 和清单记在 IndexedDB 里: 存到两三万个文件时 cache.keys() 会报「Operation too large」, 整个缓存就废了 (offline-full 测试抓到的)。
// 先放内容再记目录: 中间被杀掉就当没存, 下次重下时盖在同一个网址上, 不会越积越多
// Serialize writes for each resource, not the whole download. Keep the
// original accessible until the new representation is indexed.
const mutations=new Map();
function exclusive(key,fn){
  const prior=mutations.get(key);
  const job=prior?prior.then(fn,fn):Promise.resolve().then(fn);
  mutations.set(key,job);
  const done=()=>{if(mutations.get(key)===job)mutations.delete(key);};
  job.then(done,done);return job;
}
const asEntry=m=>Array.isArray(m)?entry({fp:m[0],size:m[1]},m[2]):null;
const sameStored=(m,e)=>m?.[0]===e.fp&&m[1]===e.size&&(m[2]||0)===(e.disk||0);
const checkLength=(e,data)=>{if(data.byteLength!==(e.disk||e.size))throw Error('缓存长度不符');};
export class CacheStore {
  constructor(c, index, base) { this.c = c; this.index = index; this.base = base; this.name = 'cache'; }
  static async open(base) { const [c, index] = await Promise.all([caches.open(CACHE), IdbStore.open()]); return new CacheStore(c, index, base); }
  key(path, e) { return this.base + path.split('/').map(encodeURIComponent).join('/') + '?v=' + e.fp + '&n=' + e.size + (packed(e)?'&z=1':''); }
  list() { return this.index.list(); }
  async get(path,e) {
    const r=await this.c.match(this.key(path,e));
    if(!r)return null;
    const n=r.headers.get('content-length');
    if(n!==null && +n!==(e.disk||e.size))return null;
    if(!packed(e))return r;
    const data=await inflate(r.body,e);
    return data?respond(path,data):null;
  }
  async discard(path,e){
    const key=this.key(path,e);
    try{
      const current=await this.index.current(path);
      if(!current||this.key(path,current)!==key)await this.c.delete(key);
    }catch{ /* an indexed entry always takes precedence over cleanup */ }
  }
  put(path,e,data) {
    checkLength(e,data);
    return exclusive(this.base+path,async()=>{
      const key=this.key(path,e);
      await this.c.put(key,respond(path,data));
      let prev;
      try{prev=await this.index.note(path,e);}
      catch(err){await this.discard(path,e);throw err;}
      if(prev&&this.key(path,prev)!==key)await this.discard(path,prev);
    });
  }
  compact(path,prev,e,data){
    checkLength(e,data);
    if(prev.fp!==e.fp||prev.size!==e.size||prev.disk||!e.disk)return Promise.resolve(false);
    return exclusive(this.base+path,async()=>{
      const zip=packed(e);
      if(zip)await this.c.put(this.key(path,e),respond(path,data));
      let ok=false;
      try{ok=await this.index.replace(path,prev,e);return ok;}
      finally{if(zip)await this.discard(path,ok?prev:e);}
    });
  }
  async del(rows) {
    for(let i=0;i<rows.length;i+=50){
      const batch=rows.slice(i,i+50);
      await this.index.forget(batch);
      await Promise.all(batch.map(([p,e])=>exclusive(this.base+p,()=>this.discard(p,e))));
    }
  }
  async clear() { await this.index.clear(); await caches.delete(CACHE); this.c = await caches.open(CACHE); }
  text(key) { return this.index.text(key); }
  setText(key, text) { return this.index.setText(key, text); }
  delText(key) { return this.index.delText(key); }
}

const done = (tx, value) => new Promise((ok, no) => { tx.oncomplete = () => ok(value()); tx.onerror = tx.onabort = () => no(tx.error || Error('数据库操作失败')); });
export class IdbStore {
  constructor() { this.db = null; this.opening = null; this.name = 'idb'; }
  static async open() { const s = new IdbStore(); await s.connect(); return s; }
  connect() {
    if (this.db) return Promise.resolve(this.db);
    return this.opening ||= new Promise((ok, no) => {
      const q = indexedDB.open(DB, 1); q.onupgradeneeded = () => { q.result.createObjectStore('meta'); q.result.createObjectStore('data'); };
      q.onsuccess = () => { const db = this.db = q.result; db.onclose = () => { if (this.db === db) this.db = null; }; db.onversionchange = () => { db.close(); this.db = null; }; ok(db); };
      q.onerror = () => no(q.error); q.onblocked = () => no(Error('数据库被别的页面占着'));
    }).finally(() => { this.opening = null; });
  }
  // 切到后台久了 iOS 会断开数据库连接: 重连一次再试
  async run(stores, mode, fn) {
    for (let i = 0; ; i++) {
      try { const db = await this.connect(), tx = mode === 'readwrite' ? db.transaction(stores, mode, { durability: 'relaxed' }) : db.transaction(stores, mode); return await done(tx, fn(tx)); }
      catch (e) { if (i || e?.name === 'QuotaExceededError') throw e; try { this.db?.close(); } catch { /* 已经断了 */ } this.db = null; }
    }
  }
  list() { return this.run(['meta'], 'readonly', tx => { const s = tx.objectStore('meta'), k = s.getAllKeys(), v = s.getAll(); return () => { const out = new Map(); k.result.forEach((p, i) => { if (Array.isArray(v.result[i])) out.set(p, entry({fp:v.result[i][0],size:v.result[i][1]},v.result[i][2])); }); return out; }; }); }
  async get(path, e) {
    const [m, d] = await this.run(['meta', 'data'], 'readonly', tx => { const a = tx.objectStore('meta').get(path), b = tx.objectStore('data').get(path); return () => [a.result, b.result]; });
    if(m?.[0]!==e.fp||m[1]!==e.size||!(d instanceof ArrayBuffer)||d.byteLength!==(m[2]||m[1]))return null;
    const q=entry(e,m[2]);
    const bytes=packed(q)?await inflate(new Blob([d]).stream(),q):d;
    return bytes?respond(path,bytes):null;
  }
  put(path,e,data) {
    checkLength(e,data);
    return this.run(['meta','data'],'readwrite',tx=>{
      tx.objectStore('data').put(data,path);
      tx.objectStore('meta').put([e.fp,e.size,e.disk||0],path);
      return ()=>{};
    });
  }
  compact(path,prev,e,data){
    checkLength(e,data);
    if(prev.fp!==e.fp||prev.size!==e.size||prev.disk||!e.disk)return Promise.resolve(false);
    return this.replace(path,prev,e,data);
  }
  replace(path,prev,e,data){
    return this.run(data?['meta','data']:['meta'],'readwrite',tx=>{
      const s=tx.objectStore('meta'),q=s.get(path);let ok=false;
      q.onsuccess=()=>{
        const m=q.result;
        if(m?.[0]!==prev.fp||m[1]!==prev.size||m[2])return;
        if(data&&packed(e))tx.objectStore('data').put(data,path);
        s.put([e.fp,e.size,e.disk||0],path);ok=true;
      };
      return ()=>ok;
    });
  }
  current(path){return this.run(['meta'],'readonly',tx=>{const q=tx.objectStore('meta').get(path);return ()=>asEntry(q.result);});}
  note(path,e){
    return this.run(['meta'],'readwrite',tx=>{
      const s=tx.objectStore('meta'),q=s.get(path);
      s.put([e.fp,e.size,e.disk||0],path);
      return ()=>asEntry(q.result);
    });
  }
  forget(rows) { return this.run(['meta'], 'readwrite', tx => { const s = tx.objectStore('meta'); for (const [p, e] of rows) { const q = s.get(p); q.onsuccess = () => { if (sameStored(q.result,e)) s.delete(p); }; } return () => {}; }); }
  async del(rows) {
    for(let i=0;i<rows.length;i+=200)await this.run(['meta','data'],'readwrite',tx=>{
      const meta=tx.objectStore('meta'),data=tx.objectStore('data');
      for(const [p,e] of rows.slice(i,i+200)){
        const q=meta.get(p);
        q.onsuccess=()=>{if(sameStored(q.result,e)){meta.delete(p);data.delete(p);}};
      }
      return ()=>{};
    });
  }
  clear() { return this.run(['meta', 'data'], 'readwrite', tx => { tx.objectStore('meta').clear(); tx.objectStore('data').clear(); return () => {}; }); }
  text(key) { return this.run(['data'], 'readonly', tx => { const q = tx.objectStore('data').get(key); return () => typeof q.result === 'string' ? q.result : null; }); }
  setText(key, text) { return this.run(['data'], 'readwrite', tx => { tx.objectStore('data').put(text, key); return () => {}; }); }
  delText(key) { return this.run(['data'], 'readwrite', tx => { tx.objectStore('data').delete(key); return () => {}; }); }
}
export const limit = (job, ms, what) => { let t; return Promise.race([job, new Promise((_, no) => { t = setTimeout(() => no(Error(what + '超时')), ms); })]).finally(() => clearTimeout(t)); };
