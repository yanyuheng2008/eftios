// raidRulesView.js - 选地图时的「游戏设置」窗口, 尺寸 / 间距 / 字号 / 图片照离线端 RaidSettingsWindow (analysis/raid_settings/window.json); 只列本作有用的项
import { RULES, FLAGS, DEFAULTS, loadRules, saveRules } from './raidrules.js';
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
let shut = null;
export const closeRules = () => shut?.();
// sky = 这张图有没有天空 (工厂没有); onChange(规则)
export function openRules(host, { sky = true, onChange = () => {} } = {}) {
  closeRules(); const r = loadRules(), wrap = el('div', 'rr-wrap'), win = el('section', 'rr-win'), bar = el('header', 'rr-bar'), x = el('button', 'rr-x'), body = el('div', 'rr-body'), rows = []; win.setAttribute('role', 'dialog'); win.setAttribute('aria-label', '游戏设置'); x.type = 'button'; x.setAttribute('aria-label', '关闭'); bar.append(el('i'), el('b', '', '游戏设置'), x);
  const paint = () => { for (const f of rows) f(); }, put = (k, v) => { r[k] = v; saveRules(r); paint(); onChange(r); };
  const drop = (k, label, off = () => false) => { const w = el('label', 'rr-drop'), s = el('select'); s.dataset.rule = k; s.setAttribute('aria-label', label); for (const o of RULES[k]) { const q = el('option', '', o.label); q.value = o.v; s.append(q); } s.onchange = () => put(k, s.value); w.append(s); rows.push(() => { s.value = r[k]; s.disabled = off(); w.classList.toggle('off', s.disabled); }); return w; };
  const check = (k, off = () => false) => { const b = el('button', 'rr-check'); b.type = 'button'; b.dataset.rule = k; b.setAttribute('role', 'checkbox'); b.append(el('i'), el('span', '', FLAGS[k])); b.onclick = () => put(k, !r[k]); rows.push(() => { b.setAttribute('aria-checked', r[k]); b.disabled = off(); }); return b; };
  const row = (name, ...kids) => { const d = el('div', 'rr-row'), g = el('div', 'rr-kids'); g.append(...kids); d.append(el('span', 'rr-name', name), g); return d; }, group = (title, ...kids) => { const g = el('div', 'rr-group'); g.append(el('h3', '', title), ...kids); return g; };
  const none = () => !sky, W = () => !sky || r.randomWeather, T = () => !sky || r.randomTime, B = () => r.amount === 'NoBots';
  body.append(
    group('游戏设置', row('天气状况', drop('clouds', '云', W), drop('rain', '雨', W), drop('fog', '雾', W), check('randomWeather', none)), row('时间', drop('time', '时间', T), drop('flow', '时间流速', none), check('randomTime', none)), row('健康', check('noHunger')), ...(sky ? [] : [el('p', 'rr-note', '这张图在室内，没有天气和时间。')])),
    group('PVE设置', row('AI数量', drop('amount', 'AI数量')), row('AI难度', drop('difficulty', 'AI难度', B)), row('Boss', check('bosses', B), drop('boss', 'Boss', () => B() || !r.bosses)), row('特殊', check('cursed', B))));
  const foot = el('footer', 'rr-foot'), reset = el('button', 'rr-btn', '恢复默认'), ok = el('button', 'rr-btn', '确定'); reset.type = ok.type = 'button'; reset.onclick = () => { Object.assign(r, DEFAULTS); saveRules(r); paint(); onChange(r); }; foot.append(reset, ok); win.append(bar, body, foot); wrap.append(win); host.append(wrap);
  const fit = () => { const k = Math.min(1.15, innerWidth / (win.offsetWidth + 24), innerHeight / (win.offsetHeight + 16)); win.style.transform = `scale(${k})`; }, key = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); shut(); } else if (e.key === 'Enter' && !e.target.closest?.('.rr-win')) { e.stopImmediatePropagation(); shut(); } };
  shut = () => { shut = null; wrap.remove(); removeEventListener('resize', fit); removeEventListener('keydown', key, true); }; x.onclick = ok.onclick = () => shut?.(); wrap.onpointerdown = e => { if (e.target === wrap) shut?.(); }; addEventListener('resize', fit); addEventListener('keydown', key, true); paint(); fit(); return r;
}
