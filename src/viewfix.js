// viewfix.js - iPhone / iPad 从桌面图标打开时, 系统把页面高度少报一个状态栏 (iPad Pro 13: 屏幕 1032, innerHeight 1000), 画面到不了底, 下面空一条 (用户 2026-12-22)。
// 只在「桌面图标打开 + 宽度就是整块屏幕 + 差得不多」时补: innerHeight 改报真实高度 (画布、镜头、各处布局都用它), <html>/<body> 定死成整屏高; body 当容器, 里面所有 position:fixed 跟着铺到底。
// 页面一加高, 系统报的高度可能跟着变对 (1000 → 1032): 这时不能撤, 撤了又变回 1000, 整个画面就一直上下抽 (第一版的毛病)。所以这个方向上认出过一次就一直保持, 高度写死成像素, 不跟着系统报的数走。
// 必须最先载入 (main.js 第一行)。分屏、小窗口、浏览器里打开都不动。
const W = globalThis, D = W.document;
const find = () => { for (let o = W; o; o = Object.getPrototypeOf(o)) { const d = Object.getOwnPropertyDescriptor(o, 'innerHeight'); if (d) return d; } return null; };
// w, h = 系统报的窗口; sw, sh = 屏幕 (iOS 横过来也报竖着的数, 所以按长短边比)。返回要补多少
export function shortBy(w, h, sw, sh) {
  const long = Math.max(sw, sh), short = Math.min(sw, sh), full = Math.abs(w - long) < 1.5 ? short : Math.abs(w - short) < 1.5 ? long : 0, gap = full - h; return gap > 0 && gap <= 64 ? gap : 0;
}
export let viewGap = () => 0;
if (D && W.navigator?.standalone === true) {
  const d = find(), real = d?.get ? () => d.get.call(W) : null;
  if (real) try {
    const gap = () => shortBy(W.innerWidth, real(), W.screen.width, W.screen.height), kept = new Map(); let shown = -1, resets = 0, since = 0;
    Object.defineProperty(W, 'innerHeight', { configurable: true, enumerable: true, get: () => real() + gap() }); viewGap = gap;
    const paint = () => {
      const w = W.innerWidth, g = gap(); if (g) kept.set(w, real() + g); const full = kept.get(w), use = full && Math.abs(full - (real() + g)) < 1.5 ? full : 0; if (use === shown) return; shown = use;
      const r = D.documentElement; r.classList.toggle('view-short', !!use); if (use) r.style.setProperty('--view-full', use + 'px');
    };
    paint(); W.addEventListener('resize', paint, true); W.addEventListener('orientationchange', paint, true); W.addEventListener('pageshow', paint, true); setInterval(() => { if (!D.hidden) paint(); }, 700);
    // 页面比系统以为的高, 按钮拿到焦点时会被整页滚上去几像素: 拉回来。一秒里最多拉两次, 剩下的等停了再归位一次; 连着三回都归不了位 = 系统非要滚, 由它, 绝不跟它来回抢
    let late = 0, lost = 0; const off = () => !!shown && (W.scrollY > 0 || W.scrollX > 0);
    const settle = () => { late = 0; if (!off()) { lost = 0; return; } if (++lost > 3) return; W.scrollTo(0, 0); if (!off()) lost = Math.max(0, lost - 1); };
    W.addEventListener('scroll', () => {
      if (!off()) return; const t = performance.now(); if (t - since > 1000) { since = t; resets = 0; } if (resets++ < 2) return W.scrollTo(0, 0);
      if (lost <= 3) { clearTimeout(late); late = setTimeout(settle, 1100); }
    }, { passive: true });
  } catch (e) { console.warn('viewfix', e); }
}
