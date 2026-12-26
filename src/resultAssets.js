// Cache only existing end-of-raid resources. Independent of service-worker activation.
// A release can reuse unchanged bytes, but never another version of a changed asset.
import manifest from './resultManifest.js';
const ROOT = new URL('../assets/frontend/', import.meta.url);
const CACHE = 'raid-result-v1:' + ROOT.pathname;
const urls = new Map();
let running, started = false, generation = 0;
export const resultURL = url => urls.get(String(url)) || String(url);
const css = path => '--rs-' + path.split('/').pop().split('.')[0];
const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  v => v.toString(16).padStart(2,'0')).join('');
async function verified(res, hash) {
  if (!res?.ok) return null;
  const bytes = await res.arrayBuffer();
  if (await digest(bytes) !== hash) return null;
  return new Blob([bytes],{type:res.headers.get('content-type') || ''});
}
async function fill(cache, path, signal, epoch) {
  const hash = manifest[path], url = new URL(path, ROOT).href;
  if (urls.has(url)) return;
  const key = url + '?resultVersion=' + hash;
  let blob,hasDigest=false;
  try { hasDigest=!!globalThis.crypto?.subtle?.digest; } catch {}
  if (hasDigest) try { blob = await verified(await cache?.match(key), hash); } catch {}
  if (!blob && !signal.aborted) {
    if (hasDigest) blob = await verified(await fetch(key, { signal, cache:'no-store' }), hash);
    else {
      // Some shells have Fetch integrity but not SubtleCrypto. Bypass unverifiable
      // persistent entries; the browser checks this individual fresh response.
      const integrity='sha256-'+btoa(String.fromCharCode(...hash.match(/../g).map(h=>parseInt(h,16))));
      const req=new Request(key,{integrity,signal,cache:'no-store'});
      if (req.integrity!==integrity) return;
      const res=await fetch(req);
      if (res.ok) blob=await res.blob();
    }
    if (!blob) return;
    if (hasDigest) try { await cache?.put(key, new Response(blob)); } catch {} // no disk space: keep session copy
  }
  if (!blob || signal.aborted || epoch !== generation) return;
  const local = URL.createObjectURL(blob);
  urls.set(url, local);
  if (/\/(note-[\w-]+|sub\d|frame\d|exit-status-runner)\.png$/.test(path))
    document.documentElement.style.setProperty(css(path), 'url("' + local + '")');
}
const names = Object.keys(manifest);
async function prepare(epoch) {
  const control = new AbortController(), {signal} = control;
  const status = () => ({ready:urls.size === names.length, loaded:urls.size, total:names.length});
  const load = async () => {
    let cache;
    try { cache = await caches.open(CACHE); } catch {}
    let index = 0;
    async function worker() {
      while (index < names.length && !signal.aborted) {
        const path = names[index++];
        try { await fill(cache, path, signal, epoch); } catch {} // retry missing entries on next deployment
      }
    }
    await Promise.all(Array.from({length:6},worker));
    return status();
  };
  let timer;
  const timeout = new Promise(resolve => { timer = setTimeout(() => { control.abort(); resolve(status()); }, 12000); });
  try { return await Promise.race([load(), timeout]); }
  catch { return status(); }
  finally { clearTimeout(timer); }
}
export function prepareResults() {
  started = true;
  return running ??= prepare(generation).finally(() => { running = null; });
}
export async function clearResultAssets() {
  generation++;
  await running;
  try { await caches.delete(CACHE); } catch {}
  // Keep currently displayed blobs alive until the document is unloaded.
}
// Missing/changed layout must use the game's fallback, not a stale, incompatible layout.
export async function resultJSON(url) {
  if (!started || running) await prepareResults();
  const local = urls.get(String(url));
  if (!local) throw Error('本机还没备齐结算资源，请联网后重试。');
  return (await fetch(local)).json();
}
