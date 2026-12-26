// splitDialog.js - 拆分数量窗和确认窗。仓库 / 箱子 / 战局背包 / 整理台 / 商人共用这一份。
// 拆分窗照离线端 Split Dialog (sharedassets49.assets, analysis/stash_offline/eft/Split_Dialog.txt): 418×200, 标题条, 拖动条 300 + 数字框 56, 右下「确定」133×18, 后面压暗 42%。
// 离线端 0x1723800: 从 1 到全部, 开窗时是「一半 + 1」; 出现在松手的地方 (0x26ed760)。离线端只有「确定」和右上的叉, 这里另加「取消」; 触屏多一对加减键。
// 确认窗照 ConfirmationWindow: 456 宽, 18 号字, 「是 (Y) / 否 (N)」, 后面压暗 60%。
import { el } from './ui.js';
import { isTouch } from './input.js';
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), text = (tag, cls, s) => { const n = el(tag, cls); n.textContent = s; return n; };
const scale = () => { const k = Math.min(innerWidth / 1920, innerHeight / 1080); return isTouch ? clamp(Math.min(innerWidth / 460, innerHeight / 250), 1, 1.35) : Math.max(1, k); };
let current = null;   // 同时只有一个
export const dialogOpen = () => !!current;
export const closeDialog = () => current?.done(null);
export const halfOf = max => Math.floor(max / 2) + 1;

function show(cls, label, at, build) {
  current?.done(null);
  return new Promise(resolve => {
    const layer = el('div', 'ask-layer ' + cls), box = el('section', 'ask-win'), back = document.activeElement;
    layer.setAttribute('role', 'presentation'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', label);
    const cap = el('header', 'ask-cap'), x = el('button', 'ask-x'); x.type = 'button'; x.dataset.cmd = 'cancel-dialog'; x.setAttribute('aria-label', '关闭'); cap.append(text('strong', '', label), x);
    const done = v => { if (current?.layer !== layer) return; current = null; removeEventListener('resize', resized); layer.remove(); back?.isConnected && back.focus?.({ preventScroll: true }); resolve(v); }; x.onclick = () => done(null);
    box.append(cap); current = { layer, done, keys: {} }; const focus = build(box, done, current); layer.append(box); document.body.append(layer);
    layer.addEventListener('pointerdown', e => { if (e.target === layer) e.preventDefault(); });   // 点外面不关: 离线端后面整块挡住
    // 窗口中心按屏幕比例记着: 开着时转屏 / 改窗口大小, 重新缩放并留在屏幕里
    let mid = at && !isTouch ? [at.x / innerWidth, at.y / innerHeight] : [.5, .5];
    const place = () => { box.style.setProperty('--u', scale()); const w = box.offsetWidth, h = box.offsetHeight; box.style.left = clamp(mid[0] * innerWidth - w / 2, 4, Math.max(4, innerWidth - w - 4)) + 'px'; box.style.top = clamp(mid[1] * innerHeight - h / 2, 4, Math.max(4, innerHeight - h - 4)) + 'px'; };
    function resized() { place(); } place(); addEventListener('resize', resized);
    let grab = null; cap.addEventListener('pointerdown', e => { if (e.target.closest('button')) return; const r = box.getBoundingClientRect(); grab = [e.clientX - r.left, e.clientY - r.top]; cap.setPointerCapture(e.pointerId); }); cap.addEventListener('pointermove', e => { if (grab) { box.style.left = clamp(e.clientX - grab[0], 40 - box.offsetWidth, innerWidth - 40) + 'px'; box.style.top = clamp(e.clientY - grab[1], 0, innerHeight - 24) + 'px'; const r = box.getBoundingClientRect(); mid = [(r.left + r.width / 2) / innerWidth, (r.top + r.height / 2) / innerHeight]; } }); for (const t of ['pointerup', 'pointercancel']) cap.addEventListener(t, () => { grab = null; });
    focus?.focus({ preventScroll: true });
  });
}
const act = (cmd, label, run, cls = '') => { const b = text('button', cls, label); b.type = 'button'; b.dataset.cmd = cmd; b.onclick = run; return b; };

// → 选的数量, 取消是 null。note(n) 可以在下面写一行跟着变的字 (商人写价钱)
export function askAmount({ title = '拆分', max, min = 1, value = halfOf(max), at = null, note = null, ok = '确定' }) {
  max = Math.floor(max); if (!(max > min)) return Promise.resolve(max >= min ? max : null);
  return show('ask-amount', title, at, (box, done, me) => {
    let n = clamp(Math.floor(value) || min, min, max);
    const row = el('div', 'ask-row'), range = el('input', 'ask-range'), input = el('input', 'ask-num'), foot = el('div', 'ask-foot'), hint = el('p', 'ask-note');
    range.type = 'range'; range.min = min; range.max = max; range.step = 1; range.setAttribute('aria-label', title + '数量'); input.type = 'text'; input.inputMode = 'numeric'; input.maxLength = 9; input.setAttribute('aria-label', '数量'); input.dataset.cmd = 'amount';
    const set = (v, typing) => { n = clamp(Math.floor(v) || min, min, max); range.value = n; range.style.setProperty('--at', (n - min) / (max - min)); if (!typing) input.value = n; if (note) hint.textContent = note(n); }, step = d => set(n + d);
    range.oninput = () => set(+range.value); input.oninput = () => { const v = input.value.replace(/\D/g, ''); if (v !== input.value) input.value = v; if (v) set(+v, true); }; input.onblur = () => set(n); input.onfocus = () => input.select();
    row.addEventListener('wheel', e => { e.preventDefault(); step(e.deltaY < 0 ? 1 : -1); }, { passive: false });
    row.append(range, ...(isTouch ? [act('minus', '−', () => step(-1), 'ask-step')] : []), input, ...(isTouch ? [act('plus', '+', () => step(1), 'ask-step')] : []));
    foot.append(act('cancel', '取消', () => done(null)), act('apply-split', ok, () => done(n), 'main')); box.append(row, hint, foot); set(n);
    me.keys = { Enter: () => done(n), NumpadEnter: () => done(n), Escape: () => done(null), ArrowLeft: () => step(-1), ArrowRight: () => step(1), ArrowUp: () => step(1), ArrowDown: () => step(-1) };
    return isTouch ? null : input;   // 触屏不自动弹键盘
  });
}
// → true / false
export function askConfirm(message, { title = '注意', yes = '是', no = '否' } = {}) {
  return show('ask-confirm', title, null, (box, done, me) => {
    const foot = el('div', 'ask-foot'), a = act('dialog-yes', yes + (isTouch ? '' : ' (Y)'), () => done(true), 'main'); foot.append(a, act('dialog-no', no + (isTouch ? '' : ' (N)'), () => done(false)));
    box.append(text('p', 'ask-text', message), foot); me.keys = { Enter: () => done(true), KeyY: () => done(true), KeyN: () => done(false), Escape: () => done(false) }; return a;
  }).then(v => !!v);
}
// 开着的时候键盘全归它: 数字照常进输入框, 但不会触发界面和战局的快捷键。模块载入时就挂上, 早于各界面自己的
if (globalThis.addEventListener) for (const type of ['keydown', 'keyup']) addEventListener(type, e => { if (!current) return; e.stopImmediatePropagation(); const run = type === 'keydown' && current.keys[e.code]; if (run && !e.isComposing) { e.preventDefault(); if (!e.repeat || /^Arrow/.test(e.code)) run(); } }, true);
