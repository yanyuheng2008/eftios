// commsView.js - 手势和语音菜单。照离线端 BattleUIGesturesMenu (level44): 中间一簇六边形手势, 四周是语音分组, 指到哪组, 那组的句子就在六边形两侧错开排开。
// 位置是预制体里 PredefinedLayoutGroup 的原始坐标 (1920×1080, y 向上)。触屏改成两边放分组、中间出句子 (原版的条只有 15 像素高, 手指点不准)。
// 菜单开着时世界照走, 只是手上的输入停掉 (和开背包一样), 选完马上关。
import { GESTURES, GROUPS, MUMBLE, MUMBLE_NAME, gestureBlock } from './playerComms.js';
import { isTouch } from './input.js';
import { settings } from './settings.js';
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const at = (e, x, y) => { e.style.setProperty('--x', x); e.style.setProperty('--y', y); return e; };
const HAND = [[-42, 138], [42, 138], [0, 66], [-83, 66], [83, 66], [-125, -5], [125, -5]];   // 六边形上沿的中点
const HEX = { reaction: [-500, 0], command: [-380, 210], enemy: [380, 210], help: [-380, -210], loot: [380, -210], mumble: [500, 0] };
const ROW = [[70, 9], [70, -9], [70, 27], [70, -27], [60, 45], [60, -45], [35, 63], [35, -63]];   // 句子的行: 每行左右各一条, 原版从中间往上下加行; 用到几行就从上往下填, 读起来顺
const TOUCH = { command: [-1, 1], reaction: [-1, 0], help: [-1, -1], enemy: [1, 1], mumble: [1, 0], loot: [1, -1] };

export class CommsView {
  constructor(comms) { this.comms = comms; this.raid = comms.raid; this.isOpen = false; this.group = null; }
  toggle() { if (this.isOpen) this.close(); else this.open(); }
  open() {
    const css = document.querySelector('link[data-comms]') || document.head.appendChild(Object.assign(el('link'), { rel: 'stylesheet', href: new URL('./comms.css', import.meta.url).href })); css.dataset.comms = '';
    this.isOpen = true; this.group = null; this.touch = isTouch; this.raid.hud.menu?.toggle(false); this.raid.input.setEnabled(false, true);
    const root = this.root = el('div'); root.id = 'comms'; root.className = this.touch ? 'touch' : 'mouse'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', '手势和语音');
    const stage = el('div', 'cm-stage'); root.append(stage); this.build(stage); this.fit(); document.body.append(root); document.body.classList.toggle('comms-touch', this.touch);
    root.addEventListener('pointerdown', e => { e.stopPropagation(); if (!e.target.closest('button')) { e.preventDefault(); if (this.touch && this.group) this.pick(null); else this.close(); } });   // 点空白: 先收句子, 再关
    root.addEventListener('contextmenu', e => e.preventDefault());
    let armed = false; root.addEventListener('pointerdown', () => { armed = true; }, true);   // 点三条杠打开时, 那根手指抬起补发的点击可能正好落在新按钮上
    root.addEventListener('click', e => { if (!armed && e.detail) { e.stopPropagation(); e.preventDefault(); } }, true);
    this.onKey = e => {
      if (e.code === 'Tab') return; if (e.code === 'Escape' || e.code === settings.keys.comms) { if (!e.repeat) this.close(); } else if (e.code !== 'Enter' && e.code !== 'Space') return;
      if (e.code !== 'Enter' && e.code !== 'Space') { e.preventDefault(); e.stopImmediatePropagation(); }
    };
    this.onSize = () => this.fit(); document.addEventListener('keydown', this.onKey, true); addEventListener('resize', this.onSize);
    this.update(true); void this.comms.ready().then(() => { if (this.isOpen) this.update(true); });
  }
  build(stage) {
    this.hands = GESTURES.map(([id, label, clip], i) => {
      const b = at(el('button', 'cm-hand'), ...HAND[i]), icon = el('i'); icon.style.backgroundImage = `url(./assets/frontend/raid/comms/${id}.png)`; b.dataset.gesture = id; b.dataset.clip = clip; b.append(icon, el('span', '', label));
      b.onclick = () => this.run(() => this.comms.gesture(id)); stage.append(b); return b;
    });
    this.hexes = []; this.lists = [];
    for (const g of [...GROUPS, { id: 'mumble', label: MUMBLE_NAME }]) {
      const [x, y] = (this.touch ? TOUCH : HEX)[g.id], b = at(el('button', 'cm-hex'), x, y); b.append(el('span', g.label.length > 2 ? 'long' : '', g.label)); b.dataset.group = g.id; stage.append(b); this.hexes.push(b);
      if (!g.items) { b.onclick = () => this.run(() => this.comms.say(MUMBLE)); b.onpointerenter = () => { if (!this.touch) this.pick(null); }; continue; }
      b.setAttribute('aria-expanded', 'false'); b.onclick = e => this.pick(this.group === g.id && (this.touch || !e.detail) ? null : g.id); if (!this.touch) b.onpointerenter = () => this.pick(g.id);
      const list = el('div', 'cm-list'); list.dataset.group = g.id; list.hidden = true; list.setAttribute('role', 'group'); list.setAttribute('aria-label', g.label); this.lists.push(list); b.after(list);
      for (const [trig, label] of g.items) { const s = el('button', 'cm-line', label); s.dataset.say = trig; s.onclick = () => this.run(() => this.comms.say(trig)); list.append(s); }
    }
    this.note = el('p', 'cm-note'); this.note.setAttribute('role', 'status'); const out = el('button', 'cm-out', '取消'); if (!this.touch) out.append(el('kbd', '', 'Esc')); out.onclick = () => this.close(); stage.append(this.note, out);
  }
  // 整块按屏幕缩放: 键鼠照 1080 高的比例, 小窗口也不小于 0.85; 触屏照手机横屏 (932×430) 的比例
  fit() { const w = innerWidth, h = innerHeight; this.root.style.setProperty('--s', (this.touch ? Math.min(1.65, Math.max(.7, Math.min(h / 430, w / 900))) : Math.min(1.5, Math.max(.85, Math.min(h / 1080, w / 1400)))).toFixed(3)); }
  pick(id) {
    if (id === this.group) return; this.group = id; this.root.classList.toggle('open', !!id);
    for (const b of this.hexes) { b.classList.toggle('sel', b.dataset.group === id); if (b.hasAttribute('aria-expanded')) b.setAttribute('aria-expanded', String(b.dataset.group === id)); }
    for (const l of this.lists) l.hidden = l.dataset.group !== id;
  }
  run(fn) { this.close(); void fn(); }
  // 开着时手上的事会变 (换弹完了、药打完了): 变灰的跟着变
  update(force = false) {
    if (!this.isOpen) return; const C = this.comms, ready = !!C.lines.groups, why = ready ? gestureBlock(this.raid) : C.error || '正在载入…'; if (!force && why === this.why) return; this.why = why;
    for (const b of this.hands) b.disabled = !!why; this.note.textContent = why; this.note.hidden = !why;
    for (const b of this.hexes) b.disabled = !ready; if (!ready) return;
    for (const l of this.lists) {
      const say = [...l.children].filter(s => !(s.hidden = !C.can(+s.dataset.say))), rows = ROW.slice(0, Math.ceil(say.length / 2)).sort((a, b) => b[1] - a[1]), [gx, gy] = HEX[l.dataset.group];
      say.forEach((s, i) => { const [x, y] = rows[i >> 1], side = i % 2 ? 1 : -1; at(s, gx + side * x, gy + y * 1.15).classList.toggle('left', side < 0); });   // 行距放宽一点: 中文字比原版的高
    }
  }
  close(resume = true) {
    if (!this.isOpen) return; this.isOpen = false; this.why = null; this.root.remove(); document.body.classList.remove('comms-touch'); document.removeEventListener('keydown', this.onKey, true); removeEventListener('resize', this.onSize);
    if (resume && !this.comms.inactive) this.raid.input.setEnabled(true, true);
  }
}
