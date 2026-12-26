// itemInfo.js - 物品详情窗 (检视)。照 PC 离线端 ItemInfoWindowTemplate (sharedassets49.assets, 布局 analysis/stash_offline/eft/ItemInfoWindowTemplate.txt):
//   标题栏 20 高「检视: 名称」→ 预览区 (至少 300 高, 能转能缩放) → 一排操作按钮 175×18 → 属性条 23 高 → 两列小格 23 高 → 64×64 槽位 → 说明文字 13 号。
// 仓库 / 装备栏 / 容器 / 战局背包 / 商人 / 改枪界面共用这一份。写什么在 itemInfoRows.js。
// 电脑: 能同时开几个, 标题栏拖动, 右下角拉大小, 点一下提到最上面。手机和竖屏: 只开一个并居中。窗口不挡住也不暂停战局, 模型只在转动时画。
import { el } from './ui.js';
import { ITEMS } from './items.js';
import { isTouch } from './input.js';
import { itemModel, drawItemView } from './itemicons.js';
import { roundKey } from './roundModels.js';
import { infoRows, infoSlots, describeItem, typeOf, compatible, totalWeight, kg, loadInfo } from './itemInfoRows.js';
import { benchSound } from './benchSounds.js';
import { dialogOpen } from './splitDialog.js';

const ART = './assets/frontend/iteminfo/', MODS = './assets/frontend/modding/', MAX = 6;
const GLYPH = new Set(['barrel', 'bipod', 'catch', 'charge', 'flashlight', 'foregrip', 'gas_block', 'hammer', 'handguard', 'launcher', 'magazine', 'mount', 'muzzle', 'pistol_grip', 'pistolgrip', 'reciever', 'scope', 'sight_front', 'sight_rear', 'silencer', 'stock', 'tactical', 'trigger']);
const windows = [];   // 从下到上
const text = (tag, cls, s) => { const n = el(tag, cls); n.textContent = s; return n; }, clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const icon = name => { const i = el('i', 'iw-ico'); i.style.backgroundImage = 'url(' + ART + name + '.png)'; return i; };
let layer = null, still = 0;

// 缩放: 和离线端一样按 1920×1080, 窗口小时不小于 1 倍; 触屏字不小于 12 像素 (原来 13, 用户嫌窗口太大)
export const infoScale = (w, h, touch = isTouch) => { const k = Math.min(w / 1920, h / 1080); return touch ? Math.max(12 / 11, k) : Math.max(1, k); };
const single = () => isTouch && Math.min(innerWidth, innerHeight) < 560 || innerWidth < 700;

class InfoWindow {
  constructor(item, opts) {
    this.item = item; this.opts = opts; this.yaw = 0; this.pitch = 0; this.zoom = 1; this.open = false;
    const root = this.root = el('section', 'iw'); root.setAttribute('role', 'dialog'); root.dataset.info = item.id; root.classList.toggle('iw-touch', isTouch); root.tabIndex = -1; root.win = this;
    root.setAttribute('aria-label', '检视 ' + ITEMS[item.id].name);
    const cap = el('header', 'iw-cap'), x = el('button', 'iw-close'); x.type = 'button'; x.dataset.iw = 'close'; x.setAttribute('aria-label', '关闭'); x.onclick = () => this.close();
    cap.append(icon('icon_search'), text('strong', '', '检视: ' + ITEMS[item.id].name), x);
    this.view = el('div', 'iw-view'); this.canvas = el('canvas'); this.mass = text('span', 'iw-mass', ''); this.type = text('span', 'iw-type', ''); this.load = el('i', 'iw-spin');
    this.view.append(el('i', 'iw-corner bl'), el('i', 'iw-corner tr'), this.canvas, this.type, this.mass, this.load);
    this.buttons = el('div', 'iw-btns'); this.body = el('div', 'iw-body'); const grip = el('i', 'iw-grip');
    const side = el('div', 'iw-side'); side.append(this.buttons, this.body); root.append(cap, this.view, side, grip);
    root.addEventListener('pointerdown', () => this.front(), true);
    this.drag(cap, (dx, dy, s) => this.move(s.x + dx, s.y + dy)); this.drag(grip, (dx, dy, s) => { root.style.width = Math.max(420, s.w + dx) + 'px'; root.style.height = Math.max(300, s.h + dy) + 'px'; this.sized = true; this.paint(); });
    this.spin();
  }
  // 标题栏拖动 / 右下角拉大小
  drag(node, run) {
    let s = null; node.addEventListener('pointerdown', e => { if (e.button || e.target.closest('button') || this.root.classList.contains('full')) return; const r = this.root.getBoundingClientRect(); s = { px: e.clientX, py: e.clientY, x: r.left, y: r.top, w: r.width, h: r.height, id: e.pointerId }; node.setPointerCapture(e.pointerId); e.preventDefault(); });
    node.addEventListener('pointermove', e => { if (s?.id === e.pointerId) run(e.clientX - s.px, e.clientY - s.py, s); }); for (const t of ['pointerup', 'pointercancel']) node.addEventListener(t, () => { s = null; });
  }
  move(x, y) { const r = this.root; this.x = clamp(x, 60 - r.offsetWidth, innerWidth - 60); this.y = clamp(y, 0, innerHeight - 24); r.style.left = this.x + 'px'; r.style.top = this.y + 'px'; }
  // 模型: 拖动旋转, 滚轮 / 双指缩放
  spin() {
    const v = this.view, at = new Map(); let gap = 0;
    v.addEventListener('pointerdown', e => { if (e.button) return; at.set(e.pointerId, [e.clientX, e.clientY]); v.setPointerCapture(e.pointerId); gap = 0; });
    v.addEventListener('pointermove', e => {
      const p = at.get(e.pointerId); if (!p) return; const dx = e.clientX - p[0], dy = e.clientY - p[1]; at.set(e.pointerId, [e.clientX, e.clientY]);
      if (at.size > 1) { const [a, b] = [...at.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (gap) this.zoom = clamp(this.zoom * d / gap, .5, 5); gap = d; } else { this.yaw += dx * .01; this.pitch = clamp(this.pitch + dy * .01, -1.55, 1.55); }
      this.paint();
    });
    for (const t of ['pointerup', 'pointercancel']) v.addEventListener(t, e => { at.delete(e.pointerId); gap = 0; });
    v.addEventListener('wheel', e => { e.preventDefault(); this.zoom = clamp(this.zoom * Math.exp(-e.deltaY * .0012), .5, 5); this.paint(); }, { passive: false });
  }
  paint() { if (this.raf || !this.model) return; this.raf = requestAnimationFrame(() => { this.raf = 0; if (this.root.isConnected) drawItemView(this.canvas, this.model, this.yaw, this.pitch, this.zoom); }); }
  show() {
    layer.append(this.root); this.fill(); this.place(); benchSound('inspect');
    loadInfo().then(() => { if (this.root.isConnected) { this.fill(); if (!this.moved) this.place(); } });
  }
  async updateModel(key) {
    this.roundKey = key;
    const request = this.modelRequest = {};
    let model;
    try { model = await itemModel(this.item); } catch (e) { console.warn('item view', e); }
    if (request !== this.modelRequest || !this.root.isConnected) return;
    this.model = model; this.load.remove(); this.root.dataset.ready = this.model ? 'model' : 'picture';
    if (this.model) this.paint(); else if (this.opts.picture) { const p = this.opts.picture(ITEMS[this.item.id], false, this.item); p.classList.add('iw-pic'); this.canvas.replaceWith(p); }
  }
  place() {
    const u = infoScale(innerWidth, innerHeight), full = single(), r = this.root; r.classList.toggle('full', full); r.classList.toggle('iw-split', full && innerWidth > innerHeight); r.style.setProperty('--u', u);
    if (full) { r.style.cssText = '--u:' + u; return this.paint(); }
    const n = windows.length - 1, w = r.offsetWidth, h = r.offsetHeight; this.move((innerWidth - w) / 2 + n * 28, Math.max(4, Math.min((innerHeight - h) / 2 + n * 24, innerHeight - h - 4))); this.paint();
  }
  front() { const i = windows.indexOf(this); if (i < 0 || i === windows.length - 1) return; windows.push(...windows.splice(i, 1)); windows.forEach((w, k) => { w.root.style.zIndex = k + 1; }); }
  bar(b) {
    const r = el('div', 'iw-bar'), seg = (cls, a, z) => { const n = el('u', cls); n.style.left = Math.min(a, z) * 100 + '%'; n.style.width = Math.abs(z - a) * 100 + '%'; return n; };
    r.append(...(b.dur ? [seg('worn', 0, 1), seg('full', 0, b.at)] : [seg('full', 0, Math.min(b.at, b.base)), seg(b.tone < 0 ? 'minus' : 'plus', b.base, b.at)]), icon(b.icon), text('span', '', b.name), text('b', '', b.value)); r.dataset.row = b.icon; return r;
  }
  cell(c, wide) { const r = el('div', 'iw-cell' + (wide ? ' wide' : '') + (c.tone > 0 ? ' plus' : c.tone < 0 ? ' minus' : '')); r.append(icon(c.icon), text('span', '', c.name), text('b', '', c.value)); r.dataset.row = c.icon; return r; }
  fill() {
    this.syncRounds();
    const it = this.item, d = ITEMS[it.id], { bars, rows, wide } = infoRows(it), slots = infoSlots(it), out = [], o = this.opts, scroll = this.body.scrollTop;
    this.type.textContent = typeOf(it); this.mass.textContent = kg(totalWeight(it));
    if (bars.length) { const box = el('div', 'iw-bars'); box.append(...bars.map(b => this.bar(b))); out.push(box); }
    const grid = el('div', 'iw-grid'); grid.append(...rows.map(c => this.cell(c)), ...wide.map(c => this.cell(c, true)));
    const mates = o.owned && (d.cat === 'ammo' || d.cat === 'magazine' || d.mounts || d.piece || d.gearPart) ? compatible(it, o.owned()) : [];
    if (mates.length) {
      const b = el('button', 'iw-cell wide iw-more'); b.type = 'button'; b.dataset.iw = 'compatible'; b.append(icon('compatibleWith'), text('span', '', '与以下物品兼容'), text('b', '', mates.length + ' 种'), el('i', 'iw-arrow'));
      const list = text('p', 'iw-mates', mates.map(m => ITEMS[m.id].name).join('、')); list.hidden = !this.open; b.setAttribute('aria-expanded', String(this.open)); b.onclick = () => { this.open = !this.open; list.hidden = !this.open; b.setAttribute('aria-expanded', String(this.open)); }; grid.append(b, list);
    }
    if (grid.children.length) out.push(grid);
    if (slots.length) {
      const box = el('div', 'iw-slots');
      for (const s of slots) {
        const n = el(s.child || s.gear && o.fitSlot ? 'button' : 'div', 'iw-slot' + (s.child || s.plate ? '' : ' empty') + (s.required && !s.child ? ' need' : '')); n.title = s.label + (s.child ? ': ' + ITEMS[s.child.id].name : s.hint ? ' · ' + s.hint : '');
        if (s.child) { n.type = 'button'; n.dataset.iw = 'part'; n.setAttribute('aria-label', n.title); if (o.picture) n.append(o.picture(ITEMS[s.child.id], false, s.child)); n.append(text('span', '', ITEMS[s.child.id].short || s.label)); if (s.gear && ITEMS[s.child.id].cls) n.append(text('b', '', ITEMS[s.child.id].cls + ' 级')); n.onclick = () => openItemInfo(s.child, { ...o, actions: s.gear && o.partActions ? () => o.partActions(s.child) : null }); }
        else if (s.plate) { const i = icon('icon_armor_plate'); n.append(i, text('b', '', s.text), text('span', '', s.label)); }
        else {
          const i = s.plateSlot ? icon('icon_armor_plate') : el('i', 'iw-glyph'); if (!s.plateSlot) i.style.backgroundImage = 'url(' + MODS + 'mod_' + (GLYPH.has(s.key) ? s.key : s.key === 'stock_axis' ? 'stock' : 'mount') + '.png)'; n.append(i, text('span', '', s.label));
          if (s.gear && o.fitSlot) { n.type = 'button'; n.dataset.iw = 'gear-slot'; n.onclick = () => o.fitSlot(it, s.gear); }   // 空的插板 / 附件槽: 点一下去拆装界面挑
        }
        if (s.gear) n.gearSlot = { root: it, name: s.gear.name, owner: s.gear.owner };   // 从背包里拖一件过来松手 (kit.js)
        box.append(n);
      }
      out.push(box);
    }
    const about = describeItem(it); if (about) out.push(text('p', 'iw-text', about));
    this.body.replaceChildren(...out); this.body.scrollTop = scroll;
    const acts = o.actions?.(it) || []; this.buttons.hidden = !acts.length;
    this.buttons.replaceChildren(...acts.map(a => { const b = text('button', a.red ? 'red' : '', a.label); b.type = 'button'; b.dataset.act = a.id; b.disabled = !!a.off; b.onclick = () => { if (a.leave) this.close(); a.run(); }; return b; }));
  }
  syncRounds() {
    const key = roundKey(this.item);
    if (key !== this.roundKey) this.updateModel(key);
  }
  close() { const i = windows.indexOf(this); if (i < 0) return; windows.splice(i, 1); cancelAnimationFrame(this.raf); this.root.remove(); benchSound('inspectOff'); if (!windows.length) { layer.hidden = true; this.opts.focus?.(); } }
}

// opts: actions(item) → [{id, label, run, red, off, leave 点了先关窗}], owned() → 手上全部物品 (算「兼容」), alive(item) → 还在不在, picture 画图标, focus 关掉后焦点还给谁
export function openItemInfo(item, opts = {}) {
  if (!item || !ITEMS[item.id]) return null;
  if (!layer?.isConnected) { layer = el('div'); layer.id = 'item-info'; document.body.append(layer); }
  layer.hidden = false; const old = windows.find(w => w.item === item); if (old) { old.opts = opts; old.fill(); old.front(); return old; }
  while (windows.length >= (single() ? 1 : MAX)) windows[0].close(); layer.hidden = false;
  const w = new InfoWindow(item, opts); windows.push(w); windows.forEach((q, k) => { q.root.style.zIndex = k + 1; }); w.show(); return w;
}
export function closeItemInfo() { while (windows.length) windows.at(-1).close(); }
// 背包动过之后: 数字跟着变, 东西没了就关
export function refreshItemInfo() { if (windows.length) { cancelAnimationFrame(still); still = requestAnimationFrame(() => { for (const w of [...windows]) if (w.opts.alive && !w.opts.alive(w.item)) w.close(); else w.fill(); }); } }
export const infoOpen = () => windows.length > 0;
// 合堆不触发背包重绘。只更新画面，保留窗口的角度、滚动位置和按钮焦点。
export function refreshItemRounds() { for (const w of windows) w.syncRounds(); }

// Esc 先关最上面的窗口。监听在模块载入时就挂上, 早于各界面自己的
if (globalThis.addEventListener) {
  addEventListener('keydown', e => { if (e.code !== 'Escape' || !windows.length || dialogOpen()) return; e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) windows.at(-1).close(); }, true);
  addEventListener('resize', () => { for (const w of windows) w.place(); });
}

// 不走仓库那套操作的界面 (商人货架等): 鼠标双击 / 右键 / 中键, 手指长按都打开详情。find(节点) → 物品
export function bindItemInfo(root, find, opts = () => ({})) {
  let timer = 0, from = null, held = 0; const show = t => { const it = find(t); if (it) openItemInfo(it, opts()); return !!it; }, stop = () => { clearTimeout(timer); timer = 0; };
  root.addEventListener('dblclick', e => { if (e.pointerType !== 'touch' && !isTouch) show(e.target); });
  root.addEventListener('auxclick', e => { if (e.button === 1 && show(e.target)) e.preventDefault(); });
  root.addEventListener('contextmenu', e => { if (!find(e.target)) return; e.preventDefault(); if (!timer && performance.now() - held > 800 && !isTouch) show(e.target); });
  root.addEventListener('pointerdown', e => { stop(); if (e.pointerType === 'mouse' || !e.isPrimary) return; from = [e.clientX, e.clientY]; const t = e.target; timer = setTimeout(() => { timer = 0; if (show(t)) held = performance.now(); }, 450); }, true);
  root.addEventListener('pointermove', e => { if (timer && Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 9) stop(); }, true);
  for (const t of ['pointerup', 'pointercancel']) root.addEventListener(t, stop, true);
  root.addEventListener('click', e => { if (performance.now() - held < 700) { held = 0; e.preventDefault(); e.stopImmediatePropagation(); } }, true);   // 长按完松手不算点选
}
