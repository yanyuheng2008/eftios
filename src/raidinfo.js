// raidinfo.js - 战斗界面里「要看才出来」的几块, 照 PC 离线端 (布局 / 颜色 / 时间出处见 analysis/hud_offline/NOTES.md):
//   撤离点列表 + 剩余时间 (level46 TimerPanel)、撤离倒计时 (TriggerExitPanel / InvalidEPPanel)、右下角一行字 (level44 AmmoPanel: 查弹匣、切射击模式)、通知、故障光 (level49 MalfunctionGlow)。
// 尺寸按 1080 画布的单位乘 --e; 手机上字放大到看得清 (触屏适配)。
import { isTouch } from './input.js';

const q = s => document.querySelector(s);
const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
export const clock = s => { s = Math.max(0, Math.ceil(s)); return Math.floor(s / 3600) + ':' + String(Math.floor(s / 60) % 60).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };

// 名单只列走得了的, 和满足条件才走得了的 (用户 2026-12-21: 「不用显示完吧？只需要显示能撤离的和能撤离需要条件的」; 离线端是全列、没探明的写问号)。
// 1 现在就能走 绿、写剩余时间 / 3 要先做一件事 黄、下面写条件
export const listedExits = list => (list || []).filter(e => e.open);
export const beamColor = e => !e.open ? null : exitRow(e).state === 3 ? 0xf2c14b : 0x55ff77;   // 光柱和地图标记跟着名单走
export const exitMarks = list => listedExits(list).map(e => ({ x: e.x, z: e.z, name: e.name, col: '#' + beamColor(e).toString(16).padStart(6, '0') }));   // 地图页和雷达上的标记
export function exitRow(e) { const wait = !!e.power && !e.power(); return { state: wait ? 3 : 1, need: wait ? [e.hint || '需要先通电'] : [], timed: !wait }; }
// 触屏时名单放哪: 行高按剩下的高度缩 (最矮约 17 像素), 右边缘让开同一高度上的按键; 性能读数 (调试用) 让得开就让, 让开会盖住准星时就先把读数藏起来
export function placeExits(w, h, n, { perf = null, keys = [] } = {}) {
  const top = Math.min(14, Math.max(6, h * .022)) + 2, units = 58 + 52 * n, low = keys.filter(b => b.t > h * .55 && b.l < w * .66), floor = Math.min(h, ...low.map(b => b.t)) - 8;
  const most = Math.min(Math.max(h / 1080, .6), (floor - top) / units, n && h > 500 ? h * .62 / units : 9), room = x => (x - w / 2 - 12) / 572;   // room: 准星右边还剩多宽
  const tryAt = k => {
    const H = units * k, hit = b => b.t < top + H + 6 && b.b > top - 6, side = Math.min(w, ...keys.filter(b => hit(b) && b.l > w * .5).map(b => b.l)) - 8, beside = perf && hit(perf) ? Math.min(side, perf.l - 8) : side;
    const want = n ? Math.max(k, .46) : k, over = room(beside) < Math.min(want, .44), right = over ? side : beside, kw = Math.max(.34, Math.min(want, room(right))); k = Math.min(k, kw);
    return { k, kw, top, right, width: 572 * kw, height: units * k, overPerf: over && !!perf && side > perf.l - 8, ok: room(right) >= Math.min(want, .44) };
  };
  let P = tryAt(most); for (let k = most - .02; !P.ok && k >= .3; k -= .02) { const t = tryAt(k); if (t.ok) P = t; }   // 太高会撞上开火键、只剩窄窄一条: 压矮一点, 停在开火键上面
  return P;
}
const TITLE = { find: '找到撤离点', inside: '停留在撤离点内', outside: '回到撤离点内' };   // FindEp / StayInEpInside / StayInEpOutside
// 三种光的透明度曲线 (秒, 透明度): 红 = 发现故障, 黄 = 看出类型, 绿 = 排除完
const GLOW = {
  red: [[0, 0], [.099, 0], [.102, 1], [.13, 1], [.154, 0], [.2, 0], [.201, 1], [.236, 1], [.251, 0], [.301, 0], [.302, 1], [.35, 1], [.352, 0], [.497, 0], [.5, 1], [.547, 1], [.556, 0], [.7, 0], [.705, 1], [.749, 1], [.768, 0], [.905, 0], [.906, 1], [.951, 1], [.955, 0], [1.1, 0], [1.106, 1], [1.148, 1], [1.156, 0]],
  yellow: [[0, 0], [.16, 1], [.327, 1], [.623, 0]],
  green: [[0, 0], [.075, 1], [.159, 1], [.218, 0], [.292, 0], [.358, 1], [.44, 1], [.505, 0]],
};
const fade = (el, hold) => { el.hidden = false; el.getAnimations?.().forEach(a => a.cancel()); const ms = 1000 + hold * 1000, a = el.animate([{ opacity: 0 }, { opacity: 1, offset: 500 / ms }, { opacity: 1, offset: 1 - 500 / ms }, { opacity: 0 }], { duration: ms }); a.onfinish = () => { el.hidden = true; }; return a; };

export class RaidInfo {
  constructor(zone) {
    this.zone = zone; this.exfil = q('#exfil'); this.list = this.exfil.querySelector('.ex-list'); this.time = this.exfil.querySelector('.ex-main time'); this.title = this.exfil.querySelector('.ex-title b');
    this.exfil.addEventListener('pointerdown', e => { e.stopPropagation(); this.hide(); q('#c').dispatchEvent(new PointerEvent('pointerdown', e)); });   // 点一下提前收起; 这一下转给画面, 接着拖照样转视角
    this.count = q('#exit-count'); this.ammo = q('#ammo-panel'); this.notices = q('#notices'); this.glowEl = q('#malf-glow'); this.rows = []; this.reset();
  }
  reset() { this.hide(); this.inside = false; this.leftAt = -1e9; this.exfil.hidden = this.count.hidden = this.ammo.hidden = true; document.body.classList.remove('ammo-note'); this.notices.replaceChildren(); this.glowEl.getAnimations?.().forEach(a => a.cancel()); }
  // 按一下: 只看时间, 停 3 秒; 按两下 / 菜单里点「撤离点」/ 开局 / 踩进撤离点: 连撤离点一起, 停 5 秒
  show(raid, withExits, now = performance.now()) {
    const again = this.mode && now < this.until; this.mode = withExits ? 'exits' : 'time';
    this.until = now + (withExits ? 1000 + 1000 + 5000 + 500 : 500 + 3000); this.exfil.classList.toggle('list', withExits); this.exfil.classList.remove('closing');
    this.build(raid); this.paint(raid); this.fit(raid);
    if (this.exfil.hidden || !again) { this.exfil.hidden = false; this.exfil.classList.remove('open'); void this.exfil.offsetWidth; } this.exfil.classList.add('open'); this.zone.classList.add('exits-open');
  }
  hide() { this.until = 0; this.mode = null; this.exfil.hidden = true; this.exfil.classList.remove('open', 'closing'); this.zone.classList.remove('exits-open'); }   // exits-open 要去掉: battle.css 靠它藏消息和性能读数 (以前用 :has(#exfil.open): 里面随便哪个数字一变, 整个战斗界面 450 个元素的样式就全部重算)
  get showing() { return this.exfil.hidden ? null : this.mode; }
  build(raid) {
    const exits = listedExits(raid.extracts), n = exits.length; this.rows = [...exits, ...(raid.transits?.listed() || [])].map((e, i) => {
      const row = make('div', 'ex-row'), head = make('div', 'ex-line'), left = make('span', 'ex-name'), index = make('b', '', (e.transit ? '转移点' : '撤离点') + String(i + 1 - (e.transit ? n : 0)).padStart(2, '0')), t = make('time'), need = make('div', 'ex-need');
      left.append(index, make('span', '', e.name)); head.append(left, t); row.append(head, need); return { e, row, t, need };
    });
    this.list.replaceChildren(...this.rows.map(r => r.row));
  }
  paint(raid) {
    const now = clock(raid.time), T = this.inside ? TITLE.inside : performance.now() - this.leftAt < 5000 ? TITLE.outside : TITLE.find;
    if (this.time.textContent !== now) this.time.textContent = now; if (this.title.textContent !== T) this.title.textContent = T; this.exfil.classList.toggle('late', raid.time <= 120);
    for (const r of this.rows) {
      const s = exitRow(r.e), txt = s.timed ? now : '有条件'; if (r.row.dataset.state !== String(s.state)) r.row.dataset.state = s.state;
      if (r.t.textContent !== txt) r.t.textContent = txt; const need = s.need.join('\n'); if (r.need.textContent !== need) r.need.textContent = need; r.need.hidden = !need;
    }
  }
  // 离线端贴右上角; 触屏右上角是按键和性能读数, 右下角是开火那一圈: 名单放准星右边的空当里, 谁都不压 (placeExits 算位置)。
  // 开局弹出来时读数还没有字、玩家也可能拖过按键, 所以开着的时候每 .1 秒重算一次, 变了才写
  fit(raid) {
    const w = this.zone.clientWidth, h = this.zone.clientHeight, tel = q('#telemetry'), n = this.mode === 'exits' ? this.rows.length + this.rows.filter(r => !r.need.hidden).length * .8 : 0, S = this.zone.style, X = this.exfil.style;
    const set = (o, k, v) => { if (o.getPropertyValue(k) !== v) o.setProperty(k, v); };
    if (!isTouch) {
      const k = Math.max(.44, n ? Math.min(Math.max(h / 1080, .5), h * .62 / (58 + 52 * n), w * .46 / 572) : Math.max(h / 1080, .5));
      set(S, '--e', k.toFixed(3) + 'px'); set(S, '--ew', k.toFixed(3) + 'px'); set(X, 'right', ''); set(X, 'top', tel ? Math.round(tel.offsetTop + tel.offsetHeight + 8) + 'px' : ''); this.zone.classList.remove('exits-over-perf'); return;
    }
    const z = this.zone.getBoundingClientRect(), box = id => { const e = q(id), r = e?.getBoundingClientRect(); return r?.width ? { l: r.left - z.left, r: r.right - z.left, t: r.top - z.top, b: r.bottom - z.top } : null; };
    const P = placeExits(w, h, n, { perf: box('#perf'), keys: ['#battle-settings', '#wmenub', '#mapb', '#invb', '#aimb', '#scopeb', '#tacb', '#nvgb', '#eyeb', '#fire', '#jumpb', '#knifeb', '#nadeb', '#reloadb', '#proneb', '#crouchb', '#ammo', '#fire-mode'].map(box).filter(Boolean) });
    set(S, '--e', P.k.toFixed(3) + 'px'); set(S, '--ew', P.kw.toFixed(3) + 'px'); set(X, 'right', Math.round(w - P.right) + 'px'); set(X, 'top', Math.round(P.top) + 'px'); this.zone.classList.toggle('exits-over-perf', P.overPerf);
  }
  // 每 .1 秒一次 (hud.updateRaid)
  update(raid, exit, now = performance.now()) {
    const at = raid.exitAt || null, inside = !!at?.open;
    if (inside !== this.inside) { if (!inside && this.inside) this.leftAt = now; this.inside = inside; }
    if (!this.exfil.hidden) {
      if (now >= this.until && !this.exfil.classList.contains('closing')) { this.exfil.classList.add('closing'); this.closeAt = now + 500; }
      if (this.exfil.classList.contains('closing') && now >= this.closeAt) this.hide(); else { this.paint(raid); this.fit(raid); }
    }
    const c = this.count, bad = at && !at.open, move = raid.transits?.line, show = !raid.player.body.dead && (move || exit || bad);
    if (c.hidden === !!show) c.hidden = !show;
    if (show) { c.classList.toggle('bad', !exit && !move); const t = move ? move : exit ? '撤离倒计时 ' + Math.max(0, (exit.time ?? 8) - raid.extractT).toFixed(1) : '撤离点无效', b = c.lastElementChild; if (b.textContent !== t) b.textContent = t; }
  }
  // 右下角一行字: 淡入 .5 秒、停 3 秒、淡出 .5 秒 (0x3085550)。detail = 弹药名, 有它才带弹匣图标
  flash(text, detail = '') { const e = this.ammo; e.querySelector('b').textContent = text; e.querySelector('small').textContent = detail; e.classList.toggle('detail', !!detail); const C = document.body.classList, a = fade(e, 3), done = a.onfinish; C.add('ammo-note'); a.onfinish = () => { done(); C.remove('ammo-note'); }; }
  notify(text) { const n = make('div', 'notice'); n.append(make('i'), make('span', '', text)); this.notices.append(n); while (this.notices.children.length > 3) this.notices.firstChild.remove(); fade(n, 3.5).onfinish = () => n.remove(); }
  glow(kind) {
    const K = GLOW[kind], ms = K.at(-1)[0] * 1000, e = this.glowEl; e.getAnimations?.().forEach(a => a.cancel()); e.dataset.kind = kind;
    e.animate(K.map(([t, a]) => ({ opacity: a, offset: Math.min(1, t * 1000 / ms) })), { duration: ms });
  }
}
