// slotMenu.js - 装备页栏位标题 (带「>」的那条) 点开的「可用」窗: 列出仓库里能放进这一栏的东西, 点一件就换上。
// 照离线端 SlotViewHeader + EquipItemWindow (level49 预制体; 规则地址见 analysis/dragmod/REPORT.md 第三节):
//   有: 耳机 / 头 / 面 / 眼 / 护甲 / 三个枪槽 / 刀鞘 / 胸挂 / 背包 / 安全箱 / 臂带 / 狗牌。没有: 口袋 (0x37572a4 写死不给), 特殊装备栏。列的只有仓库和整理台, 战局里没有东西可列, 所以战局里不画箭头 (离线端那边开关没关, 这是本作的取舍)
//   列什么: 仓库 (连箱子里的) 和整理台里进得了这一栏的, 缺基础部件的枪不列, 正穿着的那件不列; 按物品编号排 (0x40ab260)。没有「脱下」那一项
//   样子: 图标 125×125 一行 3 – 6 个, 枪槽 400×125 一行 1 – 2 个, 间隔 8; 右上角的键换成一行一件的文字 500×28, 换过的样子记住 (0x3bfa060)
//   换下来的放回仓库; 仓库放不下就不换 (0x40aa680)
import { ITEMS } from './items.js';
import { el, toast } from './ui.js';
import { transaction } from './inventory.js';
import { gunSlots, sizeOf } from './itemSize.js';
import { incomplete } from './itemTree.js';
import { clash } from './gearBlocks.js';
import { isTouch } from './input.js';

export const MENU_POS = ['headset', 'helmet', 'face', 'armband', 'dogtag', 'armor', 'eyewear', 'primary', 'holster', 'back', 'scabbard', 'rig', 'backpack', 'secure'];
export const slotOf = pos => pos === 'back' ? 'secondary' : ['armband', 'dogtag', 'secure'].includes(pos) ? null : pos;   // 臂带、狗牌本作没有物品; 安全箱是账号自带的, 不是一件东西
const nick = it => (ITEMS[it.id].short || ITEMS[it.id].name).trim(), code = it => String(ITEMS[it.id].id ?? it.id);
const goes = (item, slot) => { const d = ITEMS[item.id]; return d.cat === 'weapon' ? gunSlots(item).includes(slot) : (d.cat === 'knife' ? 'scabbard' : d.cat) === slot; };
// 仓库里能放进这一栏的: [{item, grid}]
export function slotItems(stash, slot) {
  if (!slot) return [];
  const out = []; for (const { item, grid } of stash.walk()) if (goes(item, slot) && !(ITEMS[item.id].build && incomplete(item))) out.push({ item, grid });
  return out.sort((a, b) => code(a.item) < code(b.item) ? -1 : code(a.item) > code(b.item) ? 1 : 0);
}
// 换不上的原因, 空字符串 = 能换。规则和拖上去是同一套 (gearBlocks.js / Loadout.changeGear)
export function equipWhy(loadout, stash, slot, { item, grid }) {
  if (!grid?.canMove(item)) return '物品已锁定'; const old = loadout.slots[slot], hit = clash(loadout.slots, slot, item); if (hit) return hit.why;
  if (old && !transaction([grid, stash], () => { const at = { ...grid.entry(item) }; return grid.remove(item) && stash.settle(old, grid === stash ? at : null); }, true)) return '仓库没有地方放换下来的「' + nick(old) + '」（' + sizeOf(old).join('×') + '）';
  return loadout.changeGear(slot, item, grid, stash, true) ? '' : '这个位置不能装备该物品';
}
export function equipFromStash(loadout, stash, slot, row) {
  const why = equipWhy(loadout, stash, slot, row); if (why) return { ok: false, why };
  const old = loadout.slots[slot]; return loadout.changeGear(slot, row.item, row.grid, stash) ? { ok: true, old } : { ok: false, why: '物品已变动' };
}

const KEY = 'sdc_slot_list', clamp = (v, a, b) => Math.max(a, Math.min(b, v)), text = (tag, cls, s) => { const n = el(tag, cls); n.textContent = s; return n; };
const asList = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
// 离线端按 1920×1080 画; 触屏字和格子不能跟着画布缩没了, 平板又不要照原大小 (用户嫌弹窗大)
export const menuScale = (w, h, touch = isTouch) => { const k = Math.min(w / 1920, h / 1080); return touch ? clamp(Math.min(w / 1500, h / 900), .62, 1) : clamp(k, .85, 2); };
// 一行放几个: 图标 3 – 6, 枪 1 – 2, 文字 1; 屏幕窄就少放
export function columns(n, kind, room) { const [w, lo, hi] = kind === 'list' ? [500, 1, 1] : kind === 'gun' ? [400, 1, 2] : [125, 3, 6]; return Math.max(1, Math.min(clamp(n, lo, hi), Math.floor((room + 8) / (w + 8)))); }

// at() = 标题条现在的位置; onPick(row) 返回真 = 换上了, 关窗
export function openSlotMenu({ root, header, slot, title, loadout, stash, picture, amount, onPick, onClose }) {
  const layer = el('div', 'sm-layer'), win = el('section', 'sm-win'), cap = el('header', 'sm-cap'), search = el('label', 'sm-search'), input = el('input'), view = el('button', 'sm-btn sm-view'), x = el('button', 'sm-btn sm-x'), body = el('div', 'sm-body'), list = el('div', 'sm-list'), none = text('p', 'sm-none', '无可用物品');
  win.setAttribute('role', 'dialog'); win.setAttribute('aria-label', title + '：可用'); win.classList.toggle('sm-touch', isTouch); win.dataset.slot = slot || '';
  input.type = 'search'; input.placeholder = '输入名称'; input.setAttribute('aria-label', '输入名称'); input.autocomplete = 'off'; input.maxLength = 40; view.type = x.type = 'button'; view.dataset.cmd = 'slot-view'; x.dataset.cmd = 'slot-close'; view.setAttribute('aria-label', '换一种列法'); x.setAttribute('aria-label', '关闭');
  search.append(input, el('i')); cap.append(text('strong', '', '可用'), search, view, x); body.append(list); win.append(cap, none, body); layer.append(win); root.append(layer);
  let rows = [], closed = false, small = asList();
  const close = () => { if (closed) return; closed = true; removeEventListener('resize', place); document.removeEventListener('pointerdown', outside, true); header.setAttribute('aria-expanded', 'false'); layer.remove(); onClose?.(); };
  // 点窗外面关掉; 再点标题条由标题条自己关
  function outside(e) { if (!win.contains(e.target) && !header.contains(e.target)) close(); }
  function cell(row) {
    const { item } = row, d = ITEMS[item.id], why = equipWhy(loadout, stash, slot, row), b = el('button', 'sm-cell'); b.type = 'button'; b.dataset.id = item.id; b.row = row; b.classList.toggle('off', !!why);
    b.setAttribute('aria-label', d.name + (why ? '，' + why : '')); b.title = why || d.name; if (!small) b.append(picture(d, false, item)); b.append(text('span', '', small ? d.name.trim() : nick(item)), text('b', '', amount(item)));
    b.onclick = () => { const no = equipWhy(loadout, stash, slot, row); if (no) return toast(no); if (onPick(row)) close(); }; return b;
  }
  function fill() {
    rows = slotItems(stash, slot); win.dataset.kind = small ? 'list' : ['primary', 'secondary'].includes(slot) ? 'gun' : 'icon'; view.setAttribute('aria-pressed', String(small));
    list.replaceChildren(...rows.map(cell)); none.hidden = rows.length > 0; body.hidden = !rows.length; filter();
  }
  function filter() { const q = input.value.trim().toLowerCase(); for (const b of list.children) { const d = ITEMS[b.dataset.id]; b.hidden = !!q && !(d.name + ' ' + (d.short || '')).toLowerCase().includes(q); } place(); }
  // 左上角贴着标题条的右上角 (0x330e580), 出界就挪回来; 手机放中间
  function place() {
    if (closed) return; const css = getComputedStyle(root), L = parseFloat(css.paddingLeft) || 0, R = innerWidth - (parseFloat(css.paddingRight) || 0), T = parseFloat(css.paddingTop) || 0, B = innerHeight - (parseFloat(css.paddingBottom) || 0), u = menuScale(R - L, B - T);
    const n = columns(rows.length, win.dataset.kind, (R - L - 12) / u - 30); win.style.setProperty('--u', u); win.style.setProperty('--cols', n); win.style.maxHeight = Math.min(B - T - 8, isTouch ? 1e4 : (B - T) * .72) + 'px';
    const a = header.isConnected ? header.getBoundingClientRect() : { right: (L + R) / 2, top: T }, w = win.offsetWidth, h = win.offsetHeight, mid = isTouch && innerHeight < 560;
    win.style.left = (mid ? (L + R - w) / 2 : clamp(a.right + 2, L + 4, Math.max(L + 4, R - w - 4))) + 'px'; win.style.top = (mid ? (T + B - h) / 2 : clamp(a.top, T + 4, Math.max(T + 4, B - h - 4))) + 'px';
  }
  input.oninput = filter; x.onclick = close; view.onclick = () => { small = !small; try { localStorage.setItem(KEY, small ? '1' : '0'); } catch {} fill(); };
  header.setAttribute('aria-expanded', 'true'); addEventListener('resize', place); document.addEventListener('pointerdown', outside, true); fill();
  return { close, header, get slot() { return slot; }, get rows() { return rows; }, place };
}
