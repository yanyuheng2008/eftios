// onlineCount.js - 主页的「在线 N 人」。每分钟跟服务器打一次招呼 (tools/accounts.py 的 /__api/online), 服务器回现在有几个人开着网页。
//   只送一个临时编的号, 不送账号和别的东西。服务器没有这个接口、断网、超时 = 不知道, 就不显示。
const EVERY = 60000, KEY = 'sdc_visit', fresh = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), b => b.toString(16).padStart(2, '0')).join('');
// 存在这个标签页里: 刷新还是同一个人, 关掉就没了
const id = (() => { try { const old = sessionStorage.getItem(KEY); if (/^[0-9a-f]{18}$/.test(old || '')) return old; const n = fresh(); sessionStorage.setItem(KEY, n); return n; } catch { return fresh(); } })();
let count = 0, timer = 0, busy = null, missed = 0;
const boxes = new Set();
const paint = () => { for (const b of boxes) { if (!b.isConnected && b.dataset.seen) { boxes.delete(b); continue; } if (b.isConnected) b.dataset.seen = '1'; b.hidden = !(count > 0); b.lastChild.textContent = '在线 ' + count.toLocaleString('zh-CN') + ' 人'; } };
async function hello() {
  clearTimeout(timer); timer = setTimeout(hello, EVERY); if (document.visibilityState === 'hidden') return; busy?.abort();   // 切到后台时卡住的那次不等了
  const stop = busy = new AbortController(), late = setTimeout(() => stop.abort(), 8000);
  try { const r = await fetch('./__api/online', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }), cache: 'no-store', signal: stop.signal }), j = r.ok ? await r.json() : null; if (busy !== stop) return; missed = 0; count = Number.isInteger(j?.online) ? j.online : 0; }
  catch { if (busy !== stop) return; if (++missed > 1 || !navigator.onLine) count = 0; clearTimeout(timer); timer = setTimeout(hello, missed > 1 ? EVERY : 8000); }   // 偶尔断一下: 数字先留着, 8 秒后再问一次
  finally { clearTimeout(late); if (busy === stop) { busy = null; paint(); } }
}
export function startOnline() {
  if (timer || !document.querySelector('meta[name="sdc-account"]')) return;
  addEventListener('offline', () => { count = 0; paint(); }); addEventListener('online', hello); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') hello(); }); hello();
}
export function onlineChip() {
  const b = document.createElement('span'); b.className = 'mm-online'; b.hidden = true; b.append(document.createElement('i'), document.createElement('span')); boxes.add(b); queueMicrotask(paint); return b;
}
