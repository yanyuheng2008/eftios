// 页面和 Service Worker 共用的清单读取器。排队的是单次网络请求，
// 本地命中、等待退避、解析以及同文件的其他调用者都不占名额。
import { validRoot, limit } from './cacheCore.js';

export const RETRIES = 5;
const waiting = [];
let active = 0;
async function limited(run) {
  if (active < 3) active++;
  else await new Promise(resolve => waiting.push(resolve));
  try { return await run(); }
  finally { if (waiting.length) waiting.shift()(); else active--; }
}
export const statusOf = e => e?.response?.status ?? e?.status;
export function loginExpired(e) { return [401, 403, 419].includes(statusOf(e)); }
export function cacheErrorText(e) {
  const n = statusOf(e);
  if (loginExpired(e)) return '登录已失效，请重新登录';
  if (n === 408 || n === 504 || e?.name === 'TimeoutError' || /超时|timed? ?out/i.test(e?.message)) return '网络超时，请检查网络后重试';
  if (n === 429) return '请求过多，请稍后重试';
  if (n === 404) return '服务器上找不到文件，请重新获取清单';
  if (n >= 500) return '服务器异常（' + n + '），请稍后重试';
  if (n) return '请求失败（HTTP ' + n + '）';
  if (e?.invalid) return '清单内容不完整或校验失败，请重新获取清单';
  if (globalThis.navigator?.onLine === false) return '网络已断开，请联网后重试';
  if (e instanceof TypeError || /网络|连接失败|offline|fetch|network/i.test(e?.message)) return '网络连接失败，请检查网络后重试';
  return e?.message || '下载失败，请稍后重试';
}
const invalid = () => Object.assign(Error('清单内容不完整或校验失败'), { invalid: true });
export function jsonRoot(text) {
  try { const r = JSON.parse(text); return validRoot(r) ? r : null; } catch { return null; }
}
export function mirrorBases(list, assets) {
  return [...new Set((Array.isArray(list) ? list : []).filter(base => {
    if (typeof base !== 'string' || !base.endsWith('/')) return false;
    try {
      const u = new URL(base);
      return u.protocol === 'https:' && u.origin !== new URL(assets).origin &&
        !u.username && !u.password && !u.search && !u.hash;
    } catch { return false; }
  }))];
}

// 超时覆盖正文，不只等响应头。即使原生 fetch 不响应 abort，也会让出队列位置。
export function requestText(net, url, ms, mirror = false) {
  return limited(async () => {
    const stop = new AbortController();
    let timer;
    const read = async () => {
      const r = await net(url, { signal: stop.signal, cache: 'no-store', credentials: mirror ? 'omit' : 'same-origin' });
      if (!r.ok) throw Object.assign(Error('HTTP ' + r.status), { status: r.status });
      const text = await r.text();
      if (/text\/html/i.test(r.headers?.get('content-type')) || /^\s*<(?:!doctype|html|form)/i.test(text)) {
        if (!mirror) throw Object.assign(Error('登录已失效'), { status: 401 });
        throw invalid();
      }
      if (!text?.trim()) throw invalid();
      return text;
    };
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = Error('清单网络超时');
        reject(error); stop.abort(error);
      }, ms);
    });
    try { return await Promise.race([read(), timeout]); }
    finally { clearTimeout(timer); }
  });
}

// 换线也计入同一份预算：首次 + 最多五次。登录失效不换线，不以重试掩盖问题。
export async function retryManifest(attempt, routes, retries = RETRIES) {
  let last;
  for (let i = 0; ; i++) {
    if (i >= routes) await new Promise(done => setTimeout(done, Math.min(3000, 350 * 2 ** (i - routes))));
    try { return await attempt(i); }
    catch (error) {
      if (loginExpired(error) || globalThis.navigator?.onLine === false) throw error;
      // 镜像还没有文件时，保留主站实际的故障原因。
      if (!last || statusOf(error) !== 404) last = error;
      if (i >= retries) throw last;
    }
  }
}
async function matches(text, expected) {
  if (!expected || !globalThis.crypto?.subtle) return false;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('') === expected;
}

// 备用根只包含素材目录，地址和摘要来自同版本页面，而非镜像返回的数据。
// 不让旧页面的备用根替换已在使用的新清单，也不拿它来清理本机或更新网页脚本。
export function backupRoute(assets) {
  try {
    const data = JSON.parse(document.querySelector('meta[name="sdc-manifest-backup"]').content);
    const mirrors = mirrorBases(data.mirrors, assets);
    if (mirrors.length && /^[\w-]{8}\.json$/.test(data.file) && /^[a-f0-9]{64}$/.test(data.sha256)) return { ...data, mirrors };
  } catch { /* 未配置 */ }
  return null;
}
export async function readBackup(net, route, index, ms) {
  const base = route.mirrors[index % route.mirrors.length];
  const raw = await requestText(net, base + 'cache/' + route.file, ms, true);
  if (!await matches(raw, route.sha256)) throw invalid();
  const root = { ...JSON.parse(raw), id: 'backup-' + route.file, mirrors: route.mirrors, backup: true };
  if (!validRoot(root) || root.partial) throw invalid();
  return { root, text: JSON.stringify(root) };
}

async function validPart(text, file, root) {
  if (!text || typeof text !== 'string' || !text.endsWith('\n') || !text.trim()) return false;
  const expected = root.integrity?.[file];
  if (expected && globalThis.crypto?.subtle) return matches(text, expected);
  // 兼容老清单和不支持 Web Crypto 的局域网 HTTP：核对行数、总字节、路径与字段。
  const row = Object.values(root.parts).find(r => r[0] === file);
  if (!row && root.shell !== file) return text.trimEnd().split('\n').every(p => /^[^<>\t\r\n]+\/[^<>\t\r\n]+$/.test(p));
  if (!text.startsWith('=')) return false;
  let count = 0, bytes = 0;
  for (const line of text.trimEnd().split('\n')) {
    if (line.startsWith('=')) continue;
    const fields = line.split('\t');
    if (!fields[0] || !/^\d+$/.test(fields[1]) || !fields[2] || fields.length > 4) return false;
    count++; bytes += Number(fields[1]);
  }
  return count > 0 && (row?.[1] == null || (count === row[1] && bytes === row[2]));
}

export function partLoader(assets, net, getStore, getRoot) {
  const jobs = new Map();
  let preferUntil = 0, preferred = '';
  async function load(file, root) {
    const store = getStore();
    const had = store && await limit(store.text(file), 5000, '读本机清单').catch(() => null);
    if (await validPart(had, file, root)) return had;
    const mirrors = mirrorBases(root.mirrors, assets);
    const routes = [assets, ...mirrors];
    const text = await retryManifest(async i => {
      if (!i && performance.now() < preferUntil && mirrors.includes(preferred)) {
        routes.splice(routes.indexOf(preferred), 1); routes.unshift(preferred);
      }
      const base = routes[i % routes.length];
      const body = await requestText(net, base + 'cache/' + file, mirrors.length ? 8000 : 20000, base !== assets);
      if (!await validPart(body, file, root)) throw invalid();
      if (base !== assets) { preferred = base; preferUntil = performance.now() + 30000; }
      else preferUntil = 0;
      return body;
    }, routes.length);
    store?.setText(file, text).catch(() => {});
    return text;
  }
  return file => {
    const root = getRoot();
    // parts 和 shared 都可能被多张地图、清理任务、重复进入的设置页同时请求。
    const key = file + ':' + (root.integrity?.[file] || '');
    if (!jobs.has(key)) {
      const job = load(file, root);
      jobs.set(key, job);
      // 普通分清单在 Manifest.parts 中已有解析结果，不额外常驻十几 MB 的原文。
      const shared = Object.values(root.sets).some(s => s.shared === file);
      job.then(() => { if (!shared) jobs.delete(key); }, () => jobs.delete(key));
    }
    return jobs.get(key);
  };
}
