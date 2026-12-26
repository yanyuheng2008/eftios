// Every current client enters the SAME admission protocol, even if native locks work.
// Web Locks alone cannot exclude a WebView without that API. A short IndexedDB
// readwrite transaction orders admissions; no IDB transaction spans game frames.
const MUTEX = 'sdc-play-v2', GATE = 'sdc-admission-3', LIFE = 'sdc-live-3-';
const MEMBERS = 'sdc_member_3_';
export const SIGNAL = 'sdc_raid_notice_v2';
export const busy = () => Object.assign(Error('另一页正在进行战局或同步账号。请回到原页面，等结束或关闭后再试。'),{code:'active_raid'});
export const storageProblem = err => Object.assign(Error(
  err?.name === 'QuotaExceededError' ? '本机空间不足，未能安全存档。请释放设备空间，不要删除本站数据，然后重试。' :
  '浏览器没有允许本机保存。请允许网站数据，使用普通窗口或启用持久存储的应用后重试。请勿删除原存档。'
),{code:'storage_unavailable'});
// Local correlation only, never used for credentials, backup identity or signatures.
let seq = 0;
export function localId() {
  try { return globalThis.crypto.randomUUID(); } catch {}
  try { return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join(''); } catch {}
  return Date.now().toString(36)+'-'+(++seq)+'-'+Math.random().toString(36).slice(2)+'-'+Math.random().toString(36).slice(2);
}
export function checkStorage() {
  const key = 'sdc_probe_' + localId();
  try {
    localStorage.setItem(key,'ok');
    if (localStorage.getItem(key)!=='ok') throw Error();
    localStorage.removeItem(key);
  } catch (err) { throw storageProblem(err); }
}
export function signal() { return localStorage.getItem(SIGNAL); }
function removeIf(k,v) { try { if (localStorage.getItem(k)===v) localStorage.removeItem(k); } catch {} }
function native(mode) {
  return new Promise((resolve,reject) => {
    let expired=false;
    const fail = () => { expired=true; clearTimeout(timer); resolve(null); };
    const timer=setTimeout(fail,1800);
    try {
      const p = navigator.locks.request(MUTEX,{mode,ifAvailable:true},lock=>{
        clearTimeout(timer);
        if (expired) return;
        if (!lock) { reject(busy()); return; } // genuine denial is never a compatibility error
        return new Promise(done=>resolve(done));
      });
      p.catch(fail);
    } catch { fail(); }
  });
}
// Optional bridge for a mixed old/new deployment. A missing worker API is
// supported, not a grant. Current pages always interlock in the common gate.
function compatibilityLock(mode) {
  return new Promise((resolve,reject)=>{
    let worker,timer,finished=false;
    function stop(){clearTimeout(timer);worker?.terminate();}
    function unavailable(){if (!finished) {finished=true;stop();resolve(null);}}
    try {
      worker=new Worker(new URL('./raidCompatWorker.js',import.meta.url));
      timer=setTimeout(unavailable,1800);
      worker.onerror=e=>{e.preventDefault();unavailable();};
      worker.onmessage=e=>{
        if (finished) return;
        if (e.data==='busy') {finished=true;stop();reject(busy());return;}
        if (e.data!=='held') {unavailable();return;}
        finished=true;clearTimeout(timer);
        resolve(()=>{worker.postMessage('release');setTimeout(stop,250);});
      };
      worker.postMessage(mode);
    } catch {unavailable();}
  });
}
function open(name,setup) {
  return new Promise(resolve=>{
    let expired=false;
    const finish=db=>{clearTimeout(timer); if (expired) db?.close(); else resolve(db); expired=true;};
    const timer=setTimeout(()=>finish(null),2200);
    try {
      const req=indexedDB.open(name,1);
      req.onupgradeneeded=()=>setup?.(req.result);
      req.onsuccess=()=>finish(req.result);
      req.onerror=req.onblocked=()=>finish(null);
    } catch { finish(null); }
  });
}
// Each document holds a unique connection, including while hidden. An attempted
// deletion is blocked while the connection is open. A timeout is NOT proof of death.
const page=localId();
let witness, gate, disconnected=false;
async function prepare() {
  witness ??= open(LIFE+page);
  gate ??= open(GATE,db=>db.createObjectStore('turn'));
  const [life,mutex]=await Promise.all([witness,gate]);
  if (life) {
    life.onversionchange=()=>{}; // deliberately keep this page's connection
    life.onclose=()=>{disconnected=true;};
  }
  return {life,mutex};
}
export function disconnectedPage() { return disconnected; }
const pending=new Map();
function gone(id) {
  if (pending.has(id)) return Promise.resolve(false);
  return new Promise(resolve=>{
    const timer=setTimeout(()=>resolve(false),1800);
    try {
      const req=indexedDB.deleteDatabase(LIFE+id);pending.set(id,req);
      const finish=ok=>{clearTimeout(timer);pending.delete(id);resolve(ok);};
      req.onblocked=()=>{clearTimeout(timer);resolve(false);};
      req.onerror=()=>finish(false);
      req.onsuccess=()=>finish(true);
    } catch { clearTimeout(timer); resolve(false); }
  });
}
function ordered(db,fn) {
  if (!db) return Promise.resolve(fn());
  return new Promise((resolve,reject)=>{
    let ran=false;
    const run=()=>{if (ran) return; ran=true;clearTimeout(timer);try { resolve(fn()); } catch(e){ reject(e); }};
    const timer=setTimeout(run,2200);
    try {
      const tx=db.transaction('turn','readwrite');
      tx.objectStore('turn').get(0).onsuccess=run;
      tx.onabort=run;
    } catch { run(); }
  });
}
function conflicts(write,own) {
  const result=[];
  for (const k of Object.keys(localStorage)) {
    if (!k.startsWith(MEMBERS) || k===own) continue;
    const raw=localStorage.getItem(k);
    if (raw===null) continue;
    const row=JSON.parse(raw);
    if (write || row.write) result.push({k,raw,row});
  }
  return result;
}
const held=new Set();
export function shutDown() {
  disconnected=true;
  for (const lease of held) lease.close();
  gate?.then(db=>db?.close());
  witness?.then(db=>{
    db?.close();
    if (db) try { indexedDB.deleteDatabase(LIFE+page); } catch {}
  });
}
export async function acquire(write) {
  checkStorage();
  const mode=write?'exclusive':'shared';
  const primary=await native(mode);
  const unlock=primary || await compatibilityLock(mode);
  const id=localId(), key=MEMBERS+id;
  let value,closed=false;
  const lease={
    id, write, path:'', valid:()=>!closed&&!disconnected && localStorage.getItem(key)===value && (!write || signal()===id),
    close() {
      if (closed) return;
      closed=true;held.delete(lease);
      if (write) removeIf(SIGNAL,id);
      removeIf(key,value);unlock?.();
    }
  };
  held.add(lease);
  try {
    const {life,mutex}=await prepare();
    lease.path=primary?'native+common':unlock?'worker+common':life&&mutex?'indexeddb':'storage';
    value=JSON.stringify({page,write,native:!!unlock,life:!!life});
    // Membership is announced before testing contention. In a storage-only shell
    // two simultaneous writers can both back off; neither may assume priority.
    for (let retry=0;retry<4;retry++) {
      const others=await ordered(mutex,()=>{
        if (closed||disconnected) throw busy();
        localStorage.setItem(key,value);
        const rows=conflicts(write,key);
        if (rows.length) { removeIf(key,value); return rows; }
        const current=signal();
        if (current && current!==id) {
          // A pre-migration page only published a signal and held the native lock.
          if (localStorage.getItem(MEMBERS+current)) throw busy();
          if (!unlock) throw Object.assign(busy(),{uncertain:{key:SIGNAL,raw:current,id:current}});
          removeIf(SIGNAL,current);
        }
        if (write) localStorage.setItem(SIGNAL,id);
        return [];
      });
      if (!others.length) {
        if (!unlock) await new Promise(r=>setTimeout(r,35)); // contention check, never a lease expiry
        if (!lease.valid() || conflicts(write,key).length) throw busy();
        return lease;
      }
      for (const {k,raw,row} of others) {
        if (localStorage.getItem(k)!==raw) continue;
        if (row.page===page) throw busy();
        // Another conflicting native lock could not still be held. Otherwise require
        // positive confirmation that the old connection has closed, never a missed pulse.
        if (!(unlock && row.native) && !(row.life && await gone(row.page))) {
          if (!row.life && !row.native) {
            throw Object.assign(busy(),{uncertain:{key:k,raw,id:k.slice(MEMBERS.length)}});
          }
          throw busy();
        }
        if (row.write) removeIf(SIGNAL,k.slice(MEMBERS.length));
        removeIf(k,raw);
      }
    }
    throw busy();
  } catch(err) {
    lease.close();
    throw err?.code==='active_raid'?err:storageProblem(err);
  }
}
// A storage-only environment has no connection death signal. Never silently
// reclaim a page based on age. A user must explicitly confirm closure.
export function confirmClosed({key,raw,id}) {
  if (localStorage.getItem(key)!==raw) return;
  removeIf(SIGNAL,id);removeIf(key,raw);
}
