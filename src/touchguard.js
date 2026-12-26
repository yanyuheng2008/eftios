// touchguard.js - 挡掉手机浏览器自己的页面放大 (双指、双击、点输入框), 整个游戏都用不上; 误触放大后也能自己缩回来。
// iPhone / iPad 的 Safari 不理会 viewport 里的 user-scalable=no, 只能拦 gesture* 事件; 安卓靠 touch-action。
const stop = e => { if (e.cancelable) e.preventDefault(); }, opt = { passive: false, capture: true };
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(type, stop, opt);   // 只有 WebKit 有
// 列表用一根手指滚, 两根以上只会是放大。拦截的监听只在两根手指时挂上: 一直挂着的话, 单指滚动也要先等脚本回话才动, 主线程一忙就滑不动 (iPad, 2026-12-22)
const pinch = e => { if (e.touches.length > 1) stop(e); }, count = e => { document.removeEventListener('touchmove', pinch, opt); if (e.touches.length > 1) document.addEventListener('touchmove', pinch, opt); };
for (const type of ['touchstart', 'touchend', 'touchcancel']) document.addEventListener(type, count, { passive: true, capture: true });
document.addEventListener('dblclick', stop, opt);
// 万一还是放大了 (系统把页面放大后再进战局, 里面缩不回去): 重写一次 viewport, 浏览器会回到 1 倍
const V = globalThis.visualViewport, meta = document.querySelector('meta[name=viewport]'), base = meta?.content;
let last = 0, timer = 0;
const back = () => { timer = 0; if (!meta || !V || V.scale < 1.02 || document.activeElement?.matches?.('input,textarea') || performance.now() - last < 1500) return; last = performance.now(); meta.content = base + ', minimum-scale=1'; setTimeout(() => { meta.content = base; }, 120); };
V?.addEventListener('resize', () => { if (V.scale > 1.02) { clearTimeout(timer); timer = setTimeout(back, 350); } });
document.addEventListener('focusout', () => setTimeout(back, 300));
