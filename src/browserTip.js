// browserTip.js - 进入页左下角提示换浏览器: 安卓推荐 Edge 或谷歌 (Chrome), 苹果推荐自带的 Safari (用户 2026-12-23)。已经用对的、电脑、加到主屏幕打开的都不提示。
import { MOBILE } from './platform.js';
const ELSE = /MicroMessenger|QQ\/|MQQBrowser|UCBrowser|Quark|baidu|T7\/|CriOS|EdgiOS|FxiOS|OPiOS|OPR\/|Ddg|DuckDuckGo|Weibo|DingTalk|Alipay|aweme|BiliApp|NewsArticle/i;
export function tipFor(ua, mobile, app = false) {
  if (!mobile || app) return '';
  if (/iPhone|iPad|iPod|Macintosh/.test(ua)) return /Version\/[\d.]+.*Safari\//.test(ua) && !ELSE.test(ua) ? '' : '推荐用苹果自带的 Safari 浏览器打开';
  // 谷歌自己的 Chrome 只报「Android 10; K」和 x.0.0.0 (桌面版网站 = X11), 报出手机型号的都是别家套壳
  const chrome = /\((Linux; Android 10; K|X11; Linux x86_64)\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/\d+\.0\.0\.0 (Mobile )?Safari\/537\.36$/.test(ua);
  return chrome || /\bEdgA?\/\d/.test(ua) && !ELSE.test(ua) ? '' : '推荐用 Edge 或谷歌浏览器打开';
}
export function showBrowserTip() {
  const text = tipFor(navigator.userAgent, MOBILE, !!navigator.standalone || !!globalThis.matchMedia?.('(display-mode: standalone)').matches), host = document.getElementById('entry'); if (!text || !host) return;
  const p = document.createElement('p'); p.className = 'ln-tip'; p.textContent = text; host.append(p);
}
