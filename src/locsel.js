// locsel.js - 「选择地点」界面, 照 PC 版《逃离塔科夫》MenuUIScene 的「Matchmaker Location Selection」一比一:
//   顶部「选择地点 / PVE区域」; 中左区域大地图 (region_map_external) 上按地点 base 的 IconX/IconY 摆地点按钮
//   (名牌底图 + 阴影 + 可用圆点 / 不可用锁 +「不可用」); 右侧所选地点的 banner + 名称 + 介绍 + 时长 / 人数 / 首领;
//   底部中间 下一步 / 返回 竖排, 左「地图」右「准备」。
// 布局数值全部来自原版预制体 (tools/eft_ui_layout.py -> analysis/eft_ui/locsel_tree.json), 素材与地点数据来自
//   tools/export_eft_ui.py --locations (assets/frontend/eft/loc/)。带 map 字段的地点可查看，出战资格按角色、剧情和门禁卡判断。
// 坐标换算: Unity 画布按屏幕高缩放 (虚拟高恒为 1080), RectTransform 左边 = anchorMin.x·W + pos.x − pivot.x·size.x,
//   宽 = (anchorMax.x − anchorMin.x)·W + size.x (y 同理, 向上), 用 CSS calc 的 % + px 原样表达。
import { PLAYERS } from './pmcbots.js';
import { openRules, closeRules } from './raidRulesView.js';
import { loadRules, summary } from './raidrules.js';

const $ = s => document.querySelector(s);
const LOC = './assets/frontend/eft/loc/';
const PAPER = { interchange: './assets/frontend/raidpaper_interchange.png', customs: './assets/frontend/raidpaper_customs.png',
  factory4_day: './assets/frontend/raidpaper_factory4_day.jpg', factory4_night: './assets/frontend/raidpaper_factory4_day.jpg',
  woods: './assets/frontend/raidpaper_woods.jpg',
  shoreline: [['海岸线', './assets/frontend/raidpaper_shoreline.jpg'], ['疗养院', './assets/frontend/raidpaper_shoreline_sanatorium.jpg']] };   // 几张纸的写成 [[名字, 图], …]
// 原版纸质地图 (tools/export_paper_map.py)
// 转移专用地点不单列；旧清单还带有正式服截图里的占位点。
const transitOnly = new Set(['icebreaker', 'terminal', 'labyrinth']);
// 进图要的门禁卡 (地点 base 的 AccessKeys; locations.json 条目带 keys)
const cardOf = L => L?.keys?.length && opts?.mode === 'raid' ? opts.accessCard?.(L.keys) || null : undefined;   // undefined = 不用卡, null = 要卡但没有
function restriction(L) {
  if (opts?.mode !== 'raid') return '';
  if (opts.scav) return L.noScav ? '这一地区不向Scav开放' : '';
  // 「旅程」在治疗师处一次性付款。选图只读取进度，不再收钱。
  if (L.map === 'streets' && !opts.streetAccess) return '在主线「旅程」中向治疗师支付 250,000 ₽ 后，PMC 即可进入街区。';
  return '';
}
let data = null, ui = null, opts = null, sel = null, keyHandler = null, ph = 0;   // ph: 选中的时间段 (phases 下标)

// RectTransform -> 绝对定位 (父元素需有确定宽高)
function rt(el, { amin = [0.5, 0.5], amax = amin, pos = [0, 0], size = [0, 0], pivot = [0.5, 0.5] }) {
  const s = el.style; s.position = 'absolute';
  s.left = `calc(${amin[0] * 100}% + ${pos[0] - pivot[0] * size[0]}px)`; s.width = `calc(${(amax[0] - amin[0]) * 100}% + ${size[0]}px)`;
  s.bottom = `calc(${amin[1] * 100}% + ${pos[1] - pivot[1] * size[1]}px)`; s.height = `calc(${(amax[1] - amin[1]) * 100}% + ${size[1]}px)`;
  return el;
}
const mk = (tag, cls, parent, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; if (parent) parent.appendChild(e); return e; };

function fit() {   // 画布按屏幕高缩放: 虚拟高 1080, 虚拟宽 = 屏宽 / k
  const root = ui?.root; if (!root) return;
  const k = innerHeight / 1080; root.style.setProperty('--k', k);
  root.style.width = (innerWidth / k) + 'px'; root.style.transform = `scale(${k})`;
}

function build() {
  const scr = $('#locsel'); scr.innerHTML = '';
  const root = mk('div', 'ls-root', scr);
  mk('div', 'ls-bg', root);
  const cap = mk('div', 'ls-cap', root, '<b>选择地点</b><small>PVE区域</small>');   // ch.json: SELECT LOCATION / ESessionMode/Pve
  const content = rt(mk('div', 'ls-content', root), { amin: [0, 0], amax: [1, 1], size: [-740, 0] });
  // 地图: Map (锚 x 0.42, 右上角为轴心) 里的 Image 用 AspectRatioFitter(适应父框, 1:1)
  const map = rt(mk('div', 'ls-map', content), { amin: [0.42, 0], amax: [0.42, 1], pos: [200, 0], size: [796.985, -280], pivot: [1, 1] });
  const side = Math.min(796.985, 1080 - 280), img = mk('div', 'ls-mapimg', map);
  Object.assign(img.style, { position: 'absolute', width: side + 'px', height: side + 'px', left: (796.985 - side) / 2 + 'px', bottom: (800 - side) / 2 + 'px' });
  const scale = side / data.map[0], buttons = {};
  for (const L of data.locations) {
    const b = rt(mk('div', 'ls-loc' + (L.map ? '' : ' locked'), img), { amin: [0, 0], pos: [L.x * scale, L.y * scale], size: [191.2, 32], pivot: [0, 0.5] });
    b.dataset.loc = L.id;
    rt(mk('i', 'ls-shadow', b), { size: [406, 95] });
    rt(mk('i', 'ls-plate', b), { amin: [0, 0.5], pos: [13, 0], size: [184, 29], pivot: [0, 0.5] });
    if (L.map) rt(mk('i', 'ls-avail', b), { amin: [0, 0.5], size: [49, 49] });
    else {
      rt(mk('i', 'ls-lock', b), { amin: [0, 0.5], size: [17, 19] });
      const info = mk('span', 'ls-info', b, L.lock || '不可用');   // ch.json: NOT AVAILABLE
      Object.assign(info.style, { left: `calc(50% - 27px)`, top: `calc(50% + 20px)` });
    }
    const tg = mk(L.map ? 'button' : 'span', 'ls-tg', b, `<i></i><b>${L.name}</b>`);
    if (L.map) { tg.type = 'button'; tg.onclick = () => select(L.id); tg.setAttribute('aria-pressed', 'false'); }
    else tg.setAttribute('aria-disabled', 'true');
    buttons[L.id] = b;
  }
  // 右侧地点信息 (LocationInfoPanel): 锚 x 0.58, 全高
  const info = rt(mk('div', 'ls-panel', content), { amin: [0.58, 0], amax: [0.58, 1], pos: [100, 0], size: [490, 0], pivot: [0, 1] });
  const banner = rt(mk('div', 'ls-banner', info), { pos: [0, 80], size: [490, 260], pivot: [0.5, 0] });
  const nameBlock = rt(mk('div', 'ls-nameblock', banner), { amin: [0, 0], pos: [45, 20], size: [406, 40], pivot: [0, 0] });
  rt(mk('i', 'ls-nameshadow', nameBlock), { pos: [-130.29, 0], size: [406, 95] });
  const name = mk('b', 'ls-name', nameBlock);
  const desc = rt(mk('div', 'ls-desc', info), { pos: [0, 80], size: [490, 0], pivot: [0.5, 1] });
  const text = mk('p', 'ls-text', desc);
  const icons = mk('div', 'ls-icons', mk('div', 'ls-bottom', desc));
  const stat = (icon, cls) => { const g = mk('span', 'ls-stat ' + cls, icons); mk('img', '', g).src = LOC + icon + '.png'; return mk('span', '', g); };
  const time = stat('icon_timer', 'ls-time'), players = stat('icon_players', 'ls-players'), boss = stat('Bosses-on-Map_Icons_0', 'ls-boss');
  // 底部按钮 (DefaultUIButton): 下一步 / 返回 竖排居中 (ScreenDefaultButtons, y 56, 间距 2); 地图 −300; 准备 +300
  const btn = (label, parent, cls) => { const e = mk('button', 'ls-btn ' + (cls || ''), parent, `<i></i><span>${label}</span>`); e.type = 'button'; return e; };
  const stack = mk('div', 'ls-stack', root);
  const next = btn('下一步', stack, 'ls-next'), back = btn('返回', stack, 'ls-back');   // ch.json: Next / Back
  const mapBtn = btn('地图', root, 'ls-mapbtn'), ready = btn('准备', root, 'ls-ready');   // MAP / READY
  // 离线端在选完地点后的练习模式界面里有「游戏设置」按钮 (齿轮) → RaidSettingsWindow; 本作没有那一屏, 按钮放到这里
  const rules = btn('游戏设置', root, 'ls-rules'), sum = mk('div', 'ls-rules-sum', root); rules.onclick = () => openRules(scr, { sky: !/^(factory|lab)/.test(mapOf(sel) || ''), onChange: r => { sum.textContent = summary(r); } });
  back.onclick = () => close(opts.onBack);
  next.onclick = () => confirm();
  ready.onclick = () => confirm();
  mapBtn.onclick = () => showPaper();
  // 选时间段 (原版 Conditions Panel → TimePhaseContainer: 571×89, 底部居中 y 175; 两个 Toggle x 15 / 211.2, 勾选框 20×21, 钟点 36 号字)。
  // locations.json 条目带 phases: [{time, map, minutes, players}] 才显示; 工厂的两个时间段 = 日 / 夜两个地点
  const phase = rt(mk('div', 'ls-phase', root), { amin: [0.5, 0], pos: [0, 175], size: [571, 89], pivot: [0.5, 0] });
  mk('small', '', phase, '选择时间段：');   // ch.json: SELECT TIME PHASE:
  const phases = [15, 211.2].map((x, i) => {
    const b = mk('button', 'ls-ph', phase, '<i></i><b></b>'); b.type = 'button'; b.style.left = x + 'px'; b.setAttribute('role', 'radio');
    b.onclick = () => { ph = i; paint(); }; return b;
  });
  phase.setAttribute('role', 'radiogroup'); phase.hidden = true;
  ui = { phase, phases, scr, root, cap, buttons, banner, name, text, time, players, boss, next, ready, mapBtn, rules, sum };
}

function select(id) {
  const L = data.locations.find(l => l.id === id); if (!L || !L.map) return;
  if (sel !== L) ph = Math.max(0, L.phases?.findIndex(p => p.map === opts?.current) ?? 0);
  sel = L;
  for (const [k, b] of Object.entries(ui.buttons)) { const on = k === id; b.classList.toggle('on', on); b.querySelector('button')?.setAttribute('aria-pressed', on); }
  ui.banner.style.backgroundImage = `url('${LOC}${L.banner}.jpg')`;
  ui.name.textContent = L.name;
  // 原版这里显示地点 base 的 EscapeTimeLimit 与 Min-MaxPlayers (海关 10–12 / 立交桥 10–14, 只算玩家不算 AI Scav);
  // 单机里 PMC Bot 补满玩家名额 (pmcbots.js PLAYERS, 同一组数), 所以人数照原版显示; Scav 走原版波次, 和原版一样不计入
  ui.boss.textContent = '首领';
  paint();
}
// 时间段相关的部分: 时长 / 人数按选中的时间段 (工厂日 20 分钟、夜 25 分钟)
// levels: 同一地点按玩家等级分两版 (中心区: 地点 base 的 RequiredPlayerLevelMax 20 → 20 级及以下一版, 21 级起另一版), 界面上只有一个入口, 等级决定进哪一版; Scav 也按 PMC 的等级算
const tierOf = L => L?.levels?.find(v => (opts?.level || 1) <= (v.max ?? 999));
const mapOf = L => L?.phases?.[ph]?.map ?? tierOf(L)?.map ?? L?.map;
function paint() {
  const L = sel, P = L.phases?.[ph] || tierOf(L) || L;
  ui.time.textContent = `${P.minutes} 分钟`;   // ch.json: Min
  const pl = PLAYERS[mapOf(L)] || P.players; ui.players.textContent = pl ? `${pl[0]}-${pl[1]}` : '1';
  ui.phase.hidden = !L.phases;
  ui.phases.forEach((b, i) => { const p = L.phases?.[i]; b.hidden = !p; b.querySelector('b').textContent = p?.time || ''; b.classList.toggle('on', i === ph); b.setAttribute('aria-checked', i === ph); });
  ui.mapBtn.disabled = !PAPER[mapOf(L)];
  const warning = restriction(L) || (cardOf(L) === null ? '警告！你没有访问TerraGroup Labs的钥匙卡！' : '');
  ui.next.disabled = ui.ready.disabled = !!warning;
  ui.text.textContent = L.description + (warning ? '\n\n' + warning : '');
  ui.text.scrollTop = 0;
}

function confirm() { if (sel && !ui.next.disabled) close(() => opts.onConfirm(mapOf(sel), sel.keys)); }
function close(then) { hidePaper(); closeRules(); ui.scr.classList.remove('show'); removeEventListener('resize', fit); removeEventListener('keydown', keyHandler); then && then(); }

function showPaper() {
  if (!sel || !PAPER[mapOf(sel)]) return;
  const P = PAPER[mapOf(sel)], many = Array.isArray(P), btn = (c, t) => `<button type="button" class="ls-btn ${c}"><i></i><span>${t}</span></button>`;
  const o = mk('div', 'ls-paper', ui.scr, `<img alt="${sel.name}地图"><div class="ls-paper-keys">${many ? P.map(([t]) => btn('ls-paper-tab', t)).join('') : ''}${btn('ls-paper-back', '返回')}</div>`), img = o.querySelector('img');
  img.src = many ? P[0][1] : P;
  o.querySelectorAll('.ls-paper-tab').forEach((b, i) => { b.setAttribute('aria-pressed', !i); b.onclick = e => { e.stopPropagation(); img.src = P[i][1]; o.querySelectorAll('.ls-paper-tab').forEach(x => x.setAttribute('aria-pressed', x === b)); }; });
  o.onclick = hidePaper;
}
function hidePaper() { ui?.scr.querySelector('.ls-paper')?.remove(); }

// mode: 'raid' = PMC / Scav 出战前 (下一步 / 准备 都开局); 'pick' = 大厅地点卡片 (下一步 = 换图回大厅, 不显示准备)
export async function openLocationSelect(o) {
  if (!data) {
    data = await (await fetch(LOC + 'locations.json', { cache: 'no-cache' })).json();
    data.locations = data.locations.filter(l => !transitOnly.has(l.id.toLowerCase()));
  }
  opts = o; if (!ui) build();
  for (const s of document.querySelectorAll('.screen')) s.classList.remove('show');
  ui.scr.classList.add('show'); ui.scr.dataset.mode = o.mode;
  ui.ready.hidden = ui.rules.hidden = ui.sum.hidden = o.mode !== 'raid'; ui.sum.textContent = summary(loadRules());
  fit(); addEventListener('resize', fit);
  keyHandler = e => {
    if (!$('#prefs')?.hidden) return;
    const paper = ui.scr.querySelector('.ls-paper');
    if (e.key === 'Escape') { if (paper) hidePaper(); else close(opts.onBack); }
    else if (e.key === 'Enter') {   // 焦点在按钮上: 回车只算点这个按钮 (不然「返回」会一边返回一边开局); 没焦点、或焦点在已选中的地点 / 时间段上 = 下一步
      const b = e.target.closest?.('button');
      if (b && (paper || ui.scr).contains(b) && !b.matches('[aria-pressed=true],[aria-checked=true]')) return;
      e.preventDefault(); if (!paper) confirm();
    }
  };
  addEventListener('keydown', keyHandler);
  for (const L of data.locations) if (L.map) ui.buttons[L.id].classList.toggle('barred', L.map !== 'labs' && !!restriction(L));
  const current = data.locations.find(l => l.map && (l.map === o.current || l.phases?.some(p => p.map === o.current) || l.levels?.some(p => p.map === o.current)));
  select(current?.id || (transitOnly.has(o.current) ? 'Shoreline' : data.locations.find(l => l.map)?.id));
}
