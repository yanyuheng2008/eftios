// fullscreen.js - 手机 / 平板收起网址栏 (用户 2026-12-22)。安卓: 首屏、主页、战局三条杠和设置里的「全屏」按钮, 走浏览器的全屏接口;
// iPhone / iPad: 首屏提示「添加到主屏幕」(从桌面图标打开就没有网址栏; iPhone 的 Safari 不让网页全屏, iPad 全屏时往下滑会退出, 打着打着就掉出来)。电脑不加, 用 F11。
import { MOBILE } from './platform.js';
import { toast } from './ui.js';
const nav = globalThis.navigator || {}, ua = nav.userAgent || '';
export const IOS = /iPhone|iPad|iPod/i.test(ua) || /Macintosh/.test(ua) && nav.maxTouchPoints > 1;
// 已经是从桌面图标打开的 (或装成 App): 本来就没有网址栏
export const standalone = () => nav.standalone === true || !!globalThis.Capacitor?.isNativePlatform?.() || ['standalone', 'fullscreen'].some(m => !document.fullscreenElement && !!globalThis.matchMedia?.(`(display-mode: ${m})`).matches);
export const canFull = () => MOBILE && !IOS && !standalone();   // 给不给按钮。浏览器不支持的点了会说, 不藏起来, 免得别人以为没做
export const isFull = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
export const fullLabel = () => isFull() ? '退出全屏' : '全屏';
const WANT = 'sdc_fullscreen', get = k => { try { return localStorage.getItem(k); } catch { return null; } }, put = (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* 隐私模式 */ } };
async function enter() {
  const e = document.documentElement, f = e.requestFullscreen || e.webkitRequestFullscreen; if (!f) throw Error('unsupported');
  await f.call(e, { navigationUI: 'hide' }); await screen.orientation?.lock?.('landscape').catch(() => {});   // 平板、手机都横着玩; 锁不了就算了
}
export async function toggleFull() {
  if (isFull()) { put(WANT, null); return (document.exitFullscreen || document.webkitExitFullscreen).call(document); }
  try { await enter(); put(WANT, '1'); } catch { toast('这个浏览器不支持网页全屏，换 Chrome 或 Edge 打开试试'); }
}
// 上次是全屏玩的: 网页重新打开后, 首屏点「下一步」时自动回到全屏 (浏览器只准在手指点按时进)
export function resumeFull() { if (canFull() && get(WANT) && !isFull()) enter().catch(() => {}); }
// 按钮上的字跟着状态变 (用返回手势退出的也算)
export function bindFull(b) {
  const paint = () => { if (!b.isConnected && b.dataset.bound) { for (const t of EV) document.removeEventListener(t, paint); return; } const s = b.querySelector('span') || b; s.textContent = fullLabel(); };
  b.onclick = toggleFull; for (const t of EV) document.addEventListener(t, paint); paint(); requestAnimationFrame(() => { b.dataset.bound = '1'; }); return b;
}
const EV = ['fullscreenchange', 'webkitfullscreenchange'];

// ---------- iPhone / iPad ----------
const TIP = 'sdc_home_tip';
export const HOME_STEPS = ['点浏览器的「分享」按钮（方框加向上箭头，没看到就点「…」再找）', '往下找到「添加到主屏幕」，点「添加」', '以后从桌面图标打开，就没有网址栏了'];
export function homeTip(host, force = false) {
  document.querySelector('.home-tip')?.remove(); if (!force && (!IOS || standalone() || get(TIP))) return null;
  const box = document.createElement('aside'), h = document.createElement('b'), list = document.createElement('ol'), note = document.createElement('p'), ok = document.createElement('button'); box.className = 'home-tip'; box.setAttribute('aria-label', '添加到主屏幕');
  h.textContent = '想要没有网址栏？'; list.append(...HOME_STEPS.map(t => { const li = document.createElement('li'); li.textContent = t; return li; })); note.textContent = '桌面图标里的存档和浏览器里的可能是分开的，登录同一个账号就能同步。';
  ok.type = 'button'; ok.className = 'flat'; ok.textContent = '知道了'; ok.onclick = () => { put(TIP, '1'); box.remove(); }; box.append(h, list, note, ok); host.append(box); return box;
}
