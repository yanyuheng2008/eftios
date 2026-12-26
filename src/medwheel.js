// medwheel.js - 医疗键上的「推荐药」和按住弹出的环形圈。只认战术胸挂和口袋里的药 (meds.js handyMeds)。
// 手指由 input.js 管 (kind 'med': 点一下 = 推荐的, 按住 .25 秒 = 开圈, 滑动方向 input.wheel), 真正用药只走 raid.useItem(item)
import { ITEMS } from './items.js';
import { itemIcon } from './itemicons.js';
import { handyMeds, bestMed, medStacks, medLabel, medAmount } from './meds.js';

export const DEAD = 18;   // 离按下的地方不到这么多像素 = 停在中间 (松手取消)
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
// 滑动方向 → 第几格 (0 在正上方, 顺时针), −1 = 还在中间
export function sector(dx, dy, n) { if (!n || Math.hypot(dx, dy) < DEAD) return -1; const a = Math.atan2(dx, -dy), k = Math.PI * 2 / n; return Math.floor(((a + k / 2) / (Math.PI * 2) % 1 + 1) % 1 * n) % n; }
const arc = (r0, r1, a, b) => { const p = (r, t) => `${(r * Math.sin(t)).toFixed(2)} ${(-r * Math.cos(t)).toFixed(2)}`, big = b - a > Math.PI ? 1 : 0; return `M${p(r1, a)}A${r1} ${r1} 0 ${big} 1 ${p(r1, b)}L${p(r0, b)}A${r0} ${r0} 0 ${big} 0 ${p(r0, a)}Z`; };

export class MedWheel {
  constructor(zone, button) {
    this.key = button; this.pic = button.querySelector('img'); this.amount = button.querySelector('output'); this.root = zone.querySelector('#medwheel'); this.isOpen = false; this.sign = null; this.rows = []; this.at = -1;
  }
  // 医疗键: 画推荐的那件和剩余量; 一件都没有就变灰
  update(raid) {
    if (this.isOpen && (!raid.input.wheel || raid.player.body.dead || raid.inUI)) this.close();
    const using = raid.medT > 0 && raid.medItem, items = handyMeds(raid.loadout), best = using ? null : bestMed(raid.player.body, items);
    const it = using || best?.item, n = using ? medAmount([it]) : it ? medAmount(items.filter(x => x.id === it.id)) : '', sign = it ? it.id + '|' + n + '|' + (using ? 'cancel' : best.why) : '';
    if (sign === this.sign) return; const same = this.sign?.split('|')[0] === it?.id; this.sign = sign;
    this.key.classList.toggle('empty', !it); this.key.classList.toggle('need', !!best?.why); this.amount.textContent = n; this.key.setAttribute('aria-label', using ? '取消使用：'+ITEMS[it.id].name : it ? `医疗：${ITEMS[it.id].name}，按住选药` : '医疗：胸挂和口袋里没有药');
    if (!it) { this.pic.hidden = true; return; } if (same) return; this.pic.hidden = true;
    itemIcon(it, { isCurrent: () => this.sign?.split('|')[0] === it.id, priority: () => true }).then(url => { if (this.sign?.split('|')[0] === it.id) { if (url) this.pic.src = url; this.pic.hidden = !url; } });
  }
  open(raid) { const items = handyMeds(raid.loadout), best = bestMed(raid.player.body, items); this.why = best?.why || ''; return this.spread(raid, medStacks(items), best?.item, '推荐', '选药'); }
  // 画一圈: rows [{item, amount}], best 那格左上标 tag。手雷的圈也用它 (nadewheel.js)
  spread(raid, rows, best, tag, title) {
    this.rows = rows; if (!rows.length) return false; const n = rows.length; this.root.setAttribute('aria-label', title);
    this.raid = raid; this.isOpen = true; this.at = -2; const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), step = Math.PI * 2 / n, gap = n > 1 ? .012 : 0; svg.setAttribute('viewBox', '-100 -100 200 200');
    this.cells = rows.map((r, i) => {
      const p = document.createElementNS(NS, 'path'); p.setAttribute('d', n > 1 ? arc(47, 99, (i - .5) * step + gap, (i + .5) * step - gap) : arc(47, 99, 1e-4, Math.PI) + arc(47, 99, Math.PI, Math.PI * 2 - 1e-4)); svg.append(p);
      const c = el('div', 'mw-item'), a = i * step, img = el('img'); img.alt = ''; img.hidden = true; c.style.left = 50 + 36.5 * Math.sin(a) + '%'; c.style.top = 48.8 - 36 * Math.cos(a) + '%'; c.append(img, el('small', '', r.amount));
      if (best?.id === r.item.id) { c.classList.add('best'); c.append(el('b', '', tag)); }
      itemIcon(r.item, { isCurrent: () => this.cells?.[i]?.c === c, priority: () => true }).then(url => { if (url && c.isConnected) { img.src = url; img.hidden = false; } }); return { p, c };
    });
    const mid = this.mid = el('div', 'mw-mid'); mid.append(el('strong'), el('span'), el('em')); this.root.replaceChildren(svg, mid, ...this.cells.map(x => x.c)); this.root.style.setProperty('--n', n); this.root.classList.toggle('many', n > 7); this.root.hidden = false; this.point(0, 0); return true;
  }
  point(dx, dy) {
    if (!this.isOpen) return; const k = sector(dx, dy, this.rows.length); if (k === this.at) return; this.at = k; this.cells.forEach(({ p, c }, i) => { p.classList.toggle('on', i === k); c.classList.toggle('on', i === k); });
    this.words(this.rows[k]).forEach((s, i) => { this.mid.children[i].textContent = s; });
  }
  // 圈中间三行字
  words(r) { const L = r && medLabel(r.item, this.raid.bonuses); return r ? [ITEMS[r.item.id].short || ITEMS[r.item.id].name, L.cures, L.secs] : ['选药', '往药的方向滑', '停在中间松手取消']; }
  // 松手: 返回选中的那件 (最少的先用), 没选 = null
  release() { const r = this.isOpen ? this.rows[this.at] : null; this.close(); return r?.item || null; }
  close() { if (!this.isOpen) return; this.isOpen = false; this.cells = null; this.rows = []; this.root.hidden = true; this.root.replaceChildren(); }
}
