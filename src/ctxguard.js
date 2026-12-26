// ctxguard.js - 显卡上下文丢了 (内存紧张 / 切后台太久, iPad 上会有): 流式贴图和合批页在处理器端不留数据, 恢复了也是一片黑, 只能重新载入
//   提示一句, 3 秒后自动重载; 在后台就等切回来再载。5 分钟内已经自动载过两次就不再自动, 留个按钮, 免得反复重载
import { perflog } from './perflog.js';
const KEY = 'sdc_ctxlost', AGAIN = 300000;
const times = () => { try { return JSON.parse(sessionStorage.getItem(KEY) || '[]').filter(t => Date.now() - t < AGAIN); } catch { return []; } };
export function watchContext(canvas, reload = () => location.reload()) {
  let gone = false;
  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault(); if (gone) return; gone = true; const L = times(), auto = L.length < 2; perflog.put({ k: 'err', m: '显卡上下文丢失', f: document.hidden ? '在后台' : '在前台' }); perflog.send();
    const box = document.createElement('div'), p = document.createElement('p'), b = document.createElement('button'); box.id = 'boot-fail'; b.type = 'button'; b.textContent = '重新载入'; p.textContent = '画面中断了，通常是设备内存不够。' + (auto ? '正在重新载入…' : '请关掉别的网页和应用，再重新载入。'); box.append(p, b); document.body.append(box);
    const go = () => { try { sessionStorage.setItem(KEY, JSON.stringify([...L, Date.now()])); } catch { /* 隐私模式 */ } reload(); }; b.onclick = go; if (!auto) return;
    const later = () => { if (!document.hidden) { document.removeEventListener('visibilitychange', later); setTimeout(go, 3000); } }; document.addEventListener('visibilitychange', later); later();
  });
}
