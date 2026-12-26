// actionMenu.js - 准星上的交互菜单: 离线端战局界面 level44 `EFTBattleUIScreen Variant/ActionPanel` (节点树 analysis/door_menu/action_panel.json)
//   Cursor                          能交互时准星换成手 (cursor_hand), 做不到时手上打红叉 (cursor_hand_error)
//   Interaction Buttons Container   准星上方 30.5: 黑底, 边距 3, 行距 2, 竖排; 每行 11 号字, 选中的那行灰底 #838383 黑字
//   Item Panel / Error Panel        准星下方 37: 近黑底白字的物品名 / 暗红底的报错, 两者占同一个位置
// 数字都是 1080 高画布上的, 乘 --k。手机 (触屏): 同样的外观, 每行 42 高能直接点, 菜单放到准星下面; 多于一项时先收起, 主操作右边一个向下的箭头点开全部。
import { isTouch } from './input.js';

// 画布缩放: 和离线端一样按 1920×1080 等比; 窗口小的时候字不小于 13 像素
export const menuScale = (w, h) => Math.max(13 / 11, Math.min(w / 1920, h / 1080));
// 要画的选项编号, 按从上到下的顺序。触屏: 主操作 = 第一个能做的 (锁着没钥匙时直接是「破门」), 收起时只画它; 电脑照离线端的原顺序
export function rowOrder(options, touch, open) {
  const all = options.map((_, i) => i); if (!touch) return all;
  const main = Math.max(0, options.findIndex(o => !o.off)); return open ? [main, ...all.filter(i => i !== main)] : [main];
}

class ActionMenu {
  constructor() { this.key = ''; this.open = false; this.ref = null; this.errText = ''; this.errAt = -1e9; }
  get el() { return this._el ||= document.querySelector('#prompt'); }
  // s = null 收起; {ref 目标, options, pick, name}
  show(s) {
    const el = this.el; if (!el) return;
    if (!s?.options?.length) { if (!el.hidden) { el.hidden = true; el.parentElement?.parentElement?.classList.remove('acting'); } this.key = ''; this.open = false; this.ref = null; this.errAt = -1e9; return; }
    if (this.ref !== s.ref) { this.ref = s.ref; this.open = false; this.errAt = -1e9; }
    const err = performance.now() - this.errAt < 2200 ? this.errText : '', n = s.options.length, rows = rowOrder(s.options, isTouch, this.open), pick = isTouch ? rows[0] : s.pick || 0;
    const k = isTouch ? 1 : menuScale(innerWidth, innerHeight), key = JSON.stringify([s.options, s.name, pick, err, rows, isTouch, k]);
    if (key === this.key) return; this.key = key;
    if (el.hidden) { el.hidden = false; el.parentElement.parentElement.classList.add('acting'); }
    el.style.setProperty('--k', k.toFixed(3) + 'px'); el.classList.toggle('error', !!err);
    const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
    const menu = mk('div', 'act-menu');
    rows.forEach((i, k) => {
      const o = s.options[i], b = mk('button', 'act-row', o.label), row = k || !(isTouch && n > 1) ? null : mk('div', 'act-head'); b.dataset.action = 'interact:' + i; b.classList.toggle('sel', i === pick); b.classList.toggle('off', !!o.off);
      if (!row) return menu.append(b);
      const more = mk('button', 'act-more'); more.dataset.action = 'actmore'; more.setAttribute('aria-label', this.open ? '收起' : '展开全部选项'); more.setAttribute('aria-expanded', String(this.open)); more.innerHTML = '<svg viewBox="0 0 20 12"><path d="M2 2l8 8 8-8"/></svg>';
      row.append(b, more); menu.append(row);
    });
    el.replaceChildren(mk('i', 'act-hand'), menu, ...(err || s.name ? [mk('div', 'act-name', err || s.name)] : []));
  }
  toggle() { this.open = !this.open; }
  close() { this.open = false; }
  // 做不到: 手上打叉 + 准星下面一条红的
  fail(text) { this.errText = text; this.errAt = performance.now(); }
}
export const actionMenu = new ActionMenu();
