// mailView.js - 「消息」窗口、收取附件界面、右下角来信提示、任务栏角标。规则和存档全在 mail.js, 这里只管画和点。
// 尺寸、颜色、图标照离线端 ChatScreen (1140×450: 左 390 会话, 右 750 信) / DialogueView / AttachmentMessage new / Transfer Items Screen / Notifier (tools/export_pc_messenger_ui.py, 节点树在 analysis/messenger/pc-ui/layout.json)。
// 只有「特殊通讯」(商人和系统): PMC 频道、好友、群聊、输入框、举报都是联机功能, 没有。窗口按屏幕像素排, 手机平板比离线端小、字不缩。
import { ITEMS } from './items.js';
import { toast, fmt } from './ui.js';
import { askConfirm, dialogOpen } from './splitDialog.js';
import { goodsGrid, pack } from './pcGoodsGrid.js';
import { createPCViewport } from './pcViewport.js';
import { bindItemInfo, openItemInfo, closeItemInfo, infoOpen } from './itemInfo.js';
import { sizeOf } from './itemSize.js';
import { bySize } from './inventory.js';
import { TRADER_SOURCE } from './traderSource.js';
import { LIGHTKEEPER } from './traderStanding.js';
import { TRADER_PORTRAITS } from './traderPortraits.js';
import { playClip } from './achievements.js';
import * as M from './mail.js';

const ROOT = new URL('../assets/frontend/messenger/', import.meta.url), TRADERS = new URL('../assets/frontend/traders/', import.meta.url), art = n => new URL(n, ROOT).href;
const h = (tag, cls = '', text) => { const e = document.createElement(tag); e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const btn = (cls, text, cmd, run, label) => { const b = h('button', cls, text); b.type = 'button'; b.dataset.cmd = cmd; b.onclick = run; if (label) { b.setAttribute('aria-label', label); b.title = label; } return b; };
const nameOf = id => id === M.SYSTEM ? '系统消息' : id === LIGHTKEEPER ? '灯塔商人' : TRADER_SOURCE.traders[id]?.name || id, faceOf = id => id === M.SYSTEM ? art('icon_system_big.png') : new URL(TRADER_PORTRAITS[id]?.file || 'ui/default_avatar.png', TRADERS).href;
const two = n => String(n).padStart(2, '0'), clock = t => { const d = new Date(t); return two(d.getHours()) + ':' + two(d.getMinutes()); }, day = t => { const d = new Date(t); return d.getFullYear() + '.' + two(d.getMonth() + 1) + '.' + two(d.getDate()); };
const cap = n => n > 99 ? '>99' : String(n), remain = ms => { if (ms === Infinity) return ''; const s = Math.max(0, Math.ceil(ms / 1000)), d = Math.floor(s / 86400); return (d ? d + ' 天 ' : '') + [Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60].map(two).join(':'); }, money = n => ({ id: 'rouble', count: n });

// main.js 接上: profile() 当前存档, save() 存盘, audio 声音, busy() 战局里 / 结算页时先不弹提示, picture 详情窗画图标
let app = { profile: () => null, save() {}, audio: null, busy: () => false, picture: null }, win = null, take = null, dirty = false, after = null, picked = null, pageRefresh = null;   // pageRefresh: 现在这一页怎么重画 (商人页、仓库…), 从右下角提示点进来时用
export function bindMail(o) { app = { ...app, ...o }; }
const P = () => app.profile(), sound = n => playClip(app.audio, art('audio/' + n + '.m4a'));

// ---------- 角标 ----------
// 离线端 NewInformation: 绿底 = 没看的信, 米色底带回形针 = 还有附件没领。小屏上字不小于 11 像素
function badge(scale = 1) {
  const e = h('span', 'ml-badge'), size = Math.max(16, 11 / scale), draw = () => { const p = P(), { fresh, clips } = p ? M.unread(p) : { fresh: 0, clips: 0 }; e.replaceChildren(...(fresh ? [h('b', 'ml-new', cap(fresh))] : []), ...(clips ? [h('b', 'ml-clip', cap(clips))] : [])); e.hidden = !fresh && !clips; e.title = [fresh && fresh + ' 封新消息', clips && clips + ' 封有附件没领'].filter(Boolean).join('，'); };
  e.style.setProperty('--b', size + 'px'); draw(); watch(e, draw); return e;
}
function watch(e, draw) { let seen = false; const f = () => { if (e.isConnected) seen = true; else if (seen) { M.onMail.delete(f); return; } draw(); }; M.onMail.add(f); }
// 任务栏的「消息」。refresh: 领过东西以后重画当前这一页 (仓库、总览等)
export function mailButton(handle, bind, refresh) { pageRefresh = refresh; bind(handle, () => win ? closeMail() : openMail(null, refresh), '消息'); handle.el.classList.add('ml-tab-btn'); handle.el.append(badge(+handle.el.closest('.pc-stage')?.dataset.scale || 1)); }
// 没有任务栏的地方 (商人页) 和手机的大厅右上角: 单独一个按钮
export function mailChip(refresh = null, scale = 1) { pageRefresh = refresh; const b = btn('ml-chip', '消息', 'mail-open', () => win ? closeMail() : openMail(null, refresh)); b.append(badge(scale)); return b; }

// ---------- 来信提示 (离线端 Notifier, 右下 500 宽) ----------
const waiting = []; let note = null;
const titleOf = ({ post: m, from }) => m.k === 'sold' ? '你的报价已售出。请查看你的信息！' : nameOf(from) + '：' + (KIND(m).task ? KIND(m).label + '「' + M.taskName(m) + '」' : M.textOf(m).split('\n')[0]) + (m.had ? '，附件待领取' : '');
const KIND = m => M.KINDS[m.k];
M.onMail.add(e => { if (!e.post || typeof document === 'undefined') return; waiting.push(e); queueMicrotask(flushMail); });
export function flushMail() {
  if (!waiting.length || app.busy()) return; const list = waiting.splice(0), last = list.at(-1);
  if (win) { win.draw(); sound(list.some(e => e.post.had) ? 'message_items' : 'message'); return; }
  sound(list.some(e => e.post.had) ? 'message_items' : 'message'); note?.remove(); const refresh = pageRefresh;
  const e = note = btn('ml-note', '', 'mail-note', () => { e.remove(); openMail(last.from, refresh); }), text = h('span', '', list.length > 1 ? `收到 ${list.length} 封新消息，最后一封来自 ${nameOf(last.from)}` : titleOf(last)); e.setAttribute('role', 'status'); e.append(text); document.body.append(e);
  requestAnimationFrame(() => e.classList.add('on')); setTimeout(() => { e.classList.remove('on'); setTimeout(() => e.remove(), 350); }, 4200);
}
export function setMailPage(refresh) { pageRefresh = refresh; }

// ---------- 窗口 ----------
export function closeMail() { if (!win) return; take?.close(); const w = win; win = null; clearInterval(w.timer); w.menu?.remove(); w.root.remove(); M.onMail.delete(w.draw); const f = after; after = null; if (dirty) { dirty = false; f?.(); } }
export function openMail(id = null, refresh = null) {
  if (!P()) return; note?.remove(); if (win) { if (id) win.pick(id); return; } after = refresh; dirty = false;
  const root = h('div', 'ml-layer'), w = h('section', 'ml-win'), side = h('div', 'ml-side'), list = h('div', 'ml-dialogs'), chat = h('div', 'ml-chat'), cap_ = h('header', 'ml-cap'), msgs = h('div', 'ml-msgs'), foot = h('div', 'ml-foot');
  w.setAttribute('role', 'dialog'); w.setAttribute('aria-label', '消息'); const tab = h('div', 'ml-tab'); tab.append(h('i'), h('span', '', '特殊通讯')); side.append(tab, list); chat.append(cap_, msgs, foot); w.append(side, chat); root.append(w); document.body.append(root);
  root.addEventListener('click', e => { if (e.target === root) closeMail(); });
  let shown = '', lastDraw = '';
  const pick = to => { if (picked === to && shown === to) return; picked = to; sound('select'); draw(); };
  function draw() {
    const p = P(), rows = M.dialogs(p); if (id) { picked = id; id = null; } if (!rows.some(r => r.id === picked)) picked = rows[0]?.id || null;
    if (picked && M.read(p, picked)) { app.save(); return; }   // 看过了: 记下来, 由 onMail 再画一次
    const all = picked ? M.messages(p, picked) : [], sign = JSON.stringify([rows.map(r => [r.id, r.pin, r.fresh, r.clips, r.last.i]), picked, all.map(m => [m.i, M.pending(m), M.expired(m)])]); if (sign === lastDraw) return; lastDraw = sign;
    const at = list.scrollTop; list.replaceChildren(...rows.map(row)); list.scrollTop = at; if (!rows.length) list.append(h('p', 'ml-empty', '没有会话'));
    w.dataset.empty = String(!rows.length); drawChat(all);
  }
  function row(r) {
    const e = h('article', 'ml-dialog'); e.dataset.dialog = r.id; e.setAttribute('role', 'button'); e.tabIndex = 0; e.setAttribute('aria-pressed', String(r.id === picked)); e.onclick = () => pick(r.id); e.onkeydown = ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(r.id); } };
    const face = h('img', r.id === M.SYSTEM ? 'sys' : ''); face.src = faceOf(r.id); face.alt = ''; face.draggable = false; const mid = h('div', 'ml-who'), end = h('div', 'ml-end'), marks = h('div', 'ml-marks');
    mid.append(h('strong', '', nameOf(r.id)), h('span', '', M.textOf(r.last).replace(/\s+/g, ' '))); if (r.fresh) marks.append(h('b', 'ml-new', cap(r.fresh))); if (r.clips) marks.append(h('b', 'ml-clip', cap(r.clips)));
    const today = day(r.last.t) === day(Date.now()); end.append(h('time', '', '[' + (today ? clock(r.last.t) : day(r.last.t).slice(5)) + ']'), marks);
    const more = btn('ml-more' + (r.pin ? ' pinned' : ''), '', 'mail-more', ev => { ev.stopPropagation(); options(r, more); }, '对话选项'); e.append(face, mid, end, more); return e;
  }
  function options(r, by) {
    win.menu?.remove(); const m = win.menu = h('div', 'ml-menu'), done = f => ev => { ev.stopPropagation(); m.remove(); f(); };
    m.append(btn('', r.pin ? '取消置顶' : '置顶', 'mail-pin', done(() => { M.pin(P(), r.id); app.save(); })), btn('', '删除对话', 'mail-delete', done(async () => {
      if (r.clips) return toast('还有附件没收取，先收取再删除。'); if (!await askConfirm('您确定您想删除该对话吗？')) return; if (M.removeDialog(P(), r.id)) app.save(); })));
    root.append(m); const b = by.getBoundingClientRect(); m.style.left = Math.min(innerWidth - m.offsetWidth - 6, b.left) + 'px'; m.style.top = Math.min(innerHeight - m.offsetHeight - 6, b.bottom + 2) + 'px';
    setTimeout(() => root.addEventListener('click', () => m.remove(), { once: true, capture: false }));
  }
  function drawChat(all) {
    const fresh = shown !== picked, bottom = fresh || msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 40, keep = msgs.scrollTop; shown = picked;
    cap_.replaceChildren(h('i'), h('strong', '', picked ? nameOf(picked) : '未选择聊天'), btn('ml-x', '', 'mail-close', closeMail, '关闭'));
    const out = []; let d = ''; for (const m of all) { const now = day(m.t); if (now !== d) { d = now; const s = h('div', 'ml-day'); s.append(h('span', '', now)); out.push(s); } out.push(bubble(m)); }
    if (!all.length) { const e = h('div', 'ml-none'); e.append(h('strong', '', '你目前没有会话'), h('p', '', '接任务、交任务，或者在跳蚤市场卖出东西以后，来信会出现在这里。')); out.push(e); }
    msgs.replaceChildren(...out); msgs.scrollTop = bottom ? msgs.scrollHeight : keep;
    const wait = all.filter(M.pending), b = btn('ml-all', '收取全部', 'mail-all', () => openTake(wait)); b.disabled = !wait.length; foot.replaceChildren(b);
  }
  function bubble(m) {
    const kind = M.KINDS[m.k], sys = picked === M.SYSTEM && !m.had, e = h('article', 'ml-msg' + (sys ? ' sys' : '')); e.dataset.mail = m.i; e.dataset.kind = m.k;
    e.append(h('strong', '', nameOf(picked)), h('p', '', M.textOf(m)), h('time', '', clock(m.t)));
    if (m.had) {
      const a = h('div', 'ml-att' + (kind.task ? ' task' : '')), wait = M.pending(m), t = h('span', 'ml-label', kind.label); if (kind.task && M.taskName(m)) t.append(h('small', '', M.taskName(m)));
      if (wait && M.timeLeft(m) !== Infinity) { const k = h('span', 'ml-time', '(' + remain(M.timeLeft(m)) + ')'); k.title = '过了这个时间附件就领不了了'; k.mail = m; t.append(k); }
      a.append(h('i'), t, wait ? btn('ml-get', '收取', 'mail-get', () => openTake([m])) : h('em', '', M.expired(m) ? '(已失效)' : '(已收取)')); e.append(a);
    }
    return e;
  }
  const tick = () => { for (const k of msgs.querySelectorAll('.ml-time')) k.textContent = '(' + remain(M.timeLeft(k.mail)) + ')'; draw(); };   // 离线端也是一秒一跳 (0x2d63be0)
  win = { root, draw, pick, menu: null, timer: setInterval(tick, 1000) }; M.onMail.add(draw); draw(); M.loadWords().then(() => { lastDraw = ''; if (win?.root === root) draw(); });
  let grab = null; cap_.addEventListener('pointerdown', e => { if (e.target.closest('button') || e.pointerType !== 'mouse') return; const r = w.getBoundingClientRect(); grab = [e.clientX - r.left, e.clientY - r.top]; cap_.setPointerCapture(e.pointerId); });   // 离线端能拖着标题挪窗口
  cap_.addEventListener('pointermove', e => { if (!grab) return; Object.assign(w.style, { left: Math.max(0, Math.min(innerWidth - w.offsetWidth, e.clientX - grab[0] )) + 'px', top: Math.max(0, Math.min(innerHeight - w.offsetHeight, e.clientY - grab[1])) + 'px', bottom: 'auto', transform: 'none' }); }); cap_.addEventListener('pointerup', () => { grab = null; });
}

// ---------- 收取附件 (Transfer Items Screen): 左边信里的东西, 右边仓库 ----------
function openTake(list) {
  take?.close(); closeItemInfo(); const p = P(), root = h('div', 'ml-take pc-trading'), stage = h('div', 'pc-stage'), stop = new AbortController(), view = {}; let viewport, busy = 0; root.append(stage); document.body.append(root);
  const ids = new WeakMap(); let n = 0; const idOf = o => { if (!ids.has(o)) ids.set(o, ++n); return ids.get(o); }, find = new Map(), cash = new Map();
  const cellsLeft = () => {
    find.clear(); const rows = []; for (const m of list.filter(M.pending)) { if (m.rub) { let c = cash.get(m); if (c?.count !== m.rub) cash.set(m, c = money(m.rub)); rows.push({ m, it: c, rub: true }); } }
    const items = list.filter(M.pending).flatMap(m => (m.grid?.items || []).map(e => ({ m, it: e.item }))).sort((a, b) => bySize(a.it, b.it));
    return pack([...rows, ...items].map(({ m, it, rub }) => { const d = ITEMS[it.id], [w, hh] = rub ? [1, 1] : sizeOf(it), id = 'mail' + idOf(it); find.set(id, { m, it, rub }); return { id, item: it, w, h: hh, price: '', note: d.short || d.name, count: it.count > 1 ? fmt(it.count) : '', title: (rub ? '₽ ' + fmt(it.count) : d.name) + '，点一下收取' }; }));
  };
  const cellsRight = () => p.stash.items.map(e => { const [w, hh] = p.stash.dims(e), d = ITEMS[e.item.id]; return { id: 'own' + idOf(e.item), item: e.item, x: e.x, y: e.y, w, h: hh, price: '', note: d.short || d.name, count: e.item.count > 1 ? fmt(e.item.count) : '', title: d.name }; });
  const left = () => list.some(M.pending);
  function draw() {
    stage.replaceChildren(); const L = h('div', 'ml-left'), R = h('div', 'ml-right'), tile = art('grid_cell.png'), scale = +stage.dataset.scale || 1; stage.style.setProperty('--t', Math.max(1, .62 / scale));
    L.append(h('header', 'ml-head', '附件')); R.append(h('header', 'ml-head', '仓库')); view.money = h('span', 'ml-money'); R.append(view.money); const a = h('div', 'ml-grid'), b = h('div', 'ml-grid'); L.append(a); R.append(b);
    view.hint = h('p', 'ml-hint'); view.all = btn('ml-big ml-receive', '收取全部', 'take-all', all); view.done = btn('ml-big ml-done', '', 'take-close', close); stage.append(L, R, view.hint, view.all, view.done);
    view.warn = h('div', 'ml-warn'); view.warn.append(h('span', '', '包裹将过期于：'), h('b')); stage.append(view.warn);
    view.a = goodsGrid(a, 'mail-items', 10, { kind: 'pc-mail', tile, signal: stop.signal, onPick: c => one(find.get(c.id)) }); view.b = goodsGrid(b, 'mail-stash', p.stash.w, { kind: 'pc-owned', tile, signal: stop.signal, onPick: c => openItemInfo(c.item, info()) }); fill();
  }
  function fill() { view.a.set(cellsLeft()); view.b.set(cellsRight(), p.stash.h); view.money.textContent = '₽ ' + fmt(p.money); const more = left(); view.all.disabled = !more; view.done.textContent = more ? '稍后' : '完成'; view.hint.textContent = more ? '点一下东西就收进仓库，' + (matchMedia('(hover:hover)').matches ? '右键' : '长按') + '看详情' : '没有能收取的附件了'; warn(); }
  function warn() { const t = Math.min(...list.filter(M.pending).map(M.timeLeft)); view.warn.hidden = !Number.isFinite(t); view.warn.lastChild.textContent = remain(t); const n = list.filter(M.expired).length; if (n > gone) { gone = n; toast('包裹已经过期。'); fill(); } }
  let gone = 0; const timer = setInterval(warn, 1000);
  const info = () => ({ picture: app.picture, owned: () => [...(p.loadout?.allItems() || []), ...p.stash.items.map(e => e.item)] }), full = '剩余仓库大小不足以移动物品', moved = '物品已被成功转移到任务物品专用仓库';
  function commit() { dirty = true; app.save(); fill(); }
  function one(c) {
    if (!c) return; busy = performance.now(); if (c.rub) { const k = M.takeMoney(p, c.m); if (!k) return toast('卢布已经到上限了'); commit(); return toast('₽ ' + fmt(k) + ' 已到账'); }
    const quest = ITEMS[c.it.id].quest; if (!M.takeItem(p, c.m, c.it)) return toast(full); commit(); if (quest) toast(moved);
  }
  function all() {
    const r = M.takeAll(p, list); if (r.moved || r.rub) commit(); const got = [r.moved - r.quest && (r.moved - r.quest) + ' 件物品收进仓库', r.rub && '₽ ' + fmt(r.rub) + ' 到账', r.quest && moved].filter(Boolean).join('，');
    if (r.left || r.kept) return toast((got ? got + '。' : '') + (r.left ? full + `，还有 ${r.left} 件留在信里。` : '卢布已经到上限了。')); close(); toast(got);
  }
  function close() { if (take?.root !== root) return; take = null; clearInterval(timer); closeItemInfo(); viewport.close(); stop.abort(); root.remove(); win?.draw(); }
  bindItemInfo(root, t => { const c = t.closest?.('.pc-item-source')?.dataset.cell; if (!c || performance.now() - busy < 600) return null; const x = find.get(c); return x ? x.it : p.stash.items.find(e => 'own' + idOf(e.item) === c)?.item || null; }, info);
  take = { root, close }; viewport = createPCViewport(root, stage, draw); draw();
}

// 开着的时候键盘归它: Esc 一层层退, 别的键不漏给后面的界面。监听在模块载入时就挂上, 早于各界面自己的
if (globalThis.addEventListener) for (const type of ['keydown', 'keyup']) addEventListener(type, e => { if (!win || dialogOpen()) return; if (infoOpen()) { e.stopImmediatePropagation(); if (type === 'keydown' && e.key === 'Escape') { e.preventDefault(); closeItemInfo(); } return; } if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); if (type === 'keydown' && !e.repeat) { if (win.menu?.isConnected) win.menu.remove(); else if (take) take.close(); else closeMail(); } } else if (!['Tab', 'Enter', ' '].includes(e.key)) e.stopImmediatePropagation(); }, true);
