// raidmenu.js - 右上角「三条杠」: 多级菜单 (手机才有, 键鼠用按键)。一级是分类, 点开在旁边出二级; 加功能只要往 MENU 里加一行。
// 收哪些: 离线端按键表里有、本作已经做了、手机上又没有单独按键的 (analysis/hud_offline/REPORT.md)。名称照离线端键位表的中文。
// 「角色」分类用户 2026-12-21 要求删掉 (健康点左上人形, 技能和总览在背包页签); 瞄具和倍率有自己的键 (sightControls.js)。
// 动作名就是 raid.js 主循环认的 action (和按键共用), 所以这里不碰战局逻辑。
import { canFull, fullLabel } from './fullscreen.js';
import { EQUIP_MENU } from './equipKeys.js';
const gun = r => r.weapon, idle = r => !!gun(r) && !(gun(r).reloading > 0) && !r.switching && !r.wop && !r.player.body.dead && !(r.medT > 0);
// 按下到战局处理之间可能换枪或已开始排障。两个时点都按手中这把枪判断。
export function jamAction(r) {
  const w = gun(r), act = r.fpa?.weapon === w ? r.fpa?.anim?.act : null;
  if (!w?.malf || w.tube || !idle(r) || r.inUI || r.searching || r.throws?.busy || r.use?.busy || (act && !act.soft)) return null;
  return w.malfKnown ? 'checkchamber' : 'inspect';
}
function jamLabel(r) {
  const w = gun(r);
  if (!w) return '卡壳排障·无枪';
  if (w.tube) return '卡壳排障·停用';
  if (!w.malf) return '卡壳排障·正常';
  if (r.wop?.kind === 'inspect') return '正在检视武器';
  if (r.fpa?.weapon === w && r.fpa.anim?.act?.tag === 'repair') return '正在排除卡壳';
  return w.malfKnown ? '卡壳排障·修复' : '卡壳排障·检视';
}
export const MENU = [
  { id: 'weapon', label: '武器', items: [
    { action: 'clearjam', label: jamLabel, on: jamAction },
    { action: 'checkmag', label: '检查弹匣', on: idle },
    { action: 'checkchamber', label: '检查枪膛', on: r => idle(r) && !gun(r).malf },
    { action: 'inspect', label: '检视武器', on: r => r.melee?.active || idle(r) },
  ] },
  { id: 'gear', label: '装备', items: EQUIP_MENU },   // 枪托 / 归零 / 头盔灯 (equipOps.js)
  { id: 'comms', label: '交流', items: [
    { action: 'comms', label: '手势和语音' },
    { action: 'voice', label: '快速语音' },
  ] },
  { id: 'info', label: '战局信息', items: [
    { action: 'exitlist', label: '撤离点' },
    { action: 'exittime', label: '剩余时间' },
    { action: 'fullscreen', label: fullLabel, show: canFull },   // 只有安卓有
  ] },
];
const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
export class RaidMenu {
  constructor(zone, root, button) {
    this.zone = zone; this.root = root; this.button = button; this.isOpen = false; this.sub = null;
    this.first = make('div', 'rm-col'); this.second = make('div', 'rm-col rm-second'); this.second.hidden = true; root.replaceChildren(this.second, this.first);
    for (const c of MENU) { const b = make('button', '', c.label); b.setAttribute('role', 'menuitem'); b.setAttribute('aria-haspopup', 'true'); b.setAttribute('aria-expanded', 'false'); b.dataset.action = 'menu:' + c.id; this.first.append(b); }
    // 点空白处收起。摇杆那半边、开火键不算空白, 走位和开火时菜单留着
    zone.ownerDocument.addEventListener('pointerdown', e => { if (!this.isOpen || root.contains(e.target) || button.contains(e.target)) return; const act = e.target.closest?.('[data-action]')?.dataset.action; if (act === 'fire' || act === 'move' || !act && e.clientX < innerWidth * .43) return; this.toggle(false); }, true);
  }
  toggle(open = !this.isOpen, raid = null) {
    this.isOpen = !!open; this.root.hidden = !open; this.zone.classList.toggle('menu-open', !!open); this.button.classList.toggle('active', !!open); this.button.setAttribute('aria-expanded', String(!!open)); this.pick(null, raid || this.raid);
    if (open) { this.raid = raid || this.raid; this.place(); }
  }
  pick(id, raid = this.raid) {
    if (raid) this.raid = raid; this.sub = this.sub === id ? null : id; const cat = MENU.find(c => c.id === this.sub); this.second.hidden = !cat;
    for (const b of this.first.children) { const c = MENU.find(c => 'menu:' + c.id === b.dataset.action); b.hidden = !c.items.some(i => !i.show || i.show(this.raid));   // 一项都没有的类不列
      const on = b.dataset.action === 'menu:' + this.sub; b.classList.toggle('sel', on); b.setAttribute('aria-expanded', String(on)); }
    if (!cat) return; this.items = cat.items.filter(i => !i.show || i.show(this.raid));
    this.second.replaceChildren(...this.items.map(i => { const b = make('button'); b.setAttribute('role', 'menuitem'); b.dataset.action = i.action; return b; }));
    const i = [...this.first.children].filter(b => !b.hidden).findIndex(b => b.dataset.action === 'menu:' + cat.id), rowH = this.first.children[0].offsetHeight + 2; this.second.style.marginTop = '0'; this.update(this.raid);
    // 武器最多七行。矮屏只向上挪二级菜单，保留分类键原位。
    const free = this.zone.clientHeight - this.root.offsetTop - this.second.offsetHeight - 6; this.second.style.marginTop = Math.max(4 - this.root.offsetTop, Math.min(i * rowH, free)) + 'px';
  }
  // 贴着按钮下沿往下展开, 右边对齐按钮; 不盖开火键和开镜键 (要盖到就往左挪)
  place() {
    const z = this.zone, b = this.button, w = this.first.offsetWidth, h = this.first.offsetHeight, top = Math.min(b.offsetTop + b.offsetHeight + 6, z.clientHeight - h - 4); let right = b.offsetLeft + b.offsetWidth;
    for (const id of ['aimb', 'fire', 'scopeb']) { const k = z.querySelector('#' + id); if (k?.offsetWidth && top + h > k.offsetTop - 2 && right > k.offsetLeft - 4 && right - w < k.offsetLeft + k.offsetWidth) right = k.offsetLeft - 6; }
    this.root.style.top = Math.max(4, top) + 'px'; this.root.style.right = Math.max(4, z.clientWidth - Math.max(w * 2 + 6, right)) + 'px';
  }
  update(raid) {
    if (!this.isOpen || !raid || !this.sub) return;
    [...this.second.children].forEach((b, i) => { const it = this.items[i], t = typeof it.label === 'function' ? it.label(raid) : it.label, off = it.on ? !it.on(raid) : false; if (b.textContent !== t) b.textContent = t; if (b.disabled !== off) b.disabled = off; });
  }
}
