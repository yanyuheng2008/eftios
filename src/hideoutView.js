// hideoutView.js - 藏身处界面，照 PC 版 EFT 的 2D 部分排版（1920×1080 参考画布，pcViewport 等比缩放）：
//   左上 HideoutIcon（藏身处）、右上「返回」、左侧发电机开关（HideoutScreenOverlay/GeneratorButton）、
//   底部区域图标栏 BottomAreasPanel（高 100、底边上方 30，黑 47%；每个 AreaPanelTemplate 198×72 = 六边形图标 65×72 + 名字 20 号 + 状态 14 号，间距 50，左右箭头翻页）、
//   右下区域详情 AreaScreenSubstrate（宽 950，右 20 / 下 150；标题栏 115：图标 + 名字 + 状态；内容分「当前等级」「下一等级」两页，底部按钮：
//   当前等级页 = 下一级；下一等级页 = 当前等级 + 建造 / 升级 / 安装）。要求 = ItemRequirementTemplate（64 格图标 + 拥有 / 需要 + 达成勾）/ 区域 / 商人 / 技能，
//   加成 = BonusTemplate（图标 + 说明 + 数值），建造时间 = ConstructionTimePanel，生产 = ProduceView，燃料 = FuelSupplyPanel，比特币 = FarmingView，Scav 宝箱 = ScavCase。
// assets/frontend/hideout/ + 3D bunker_2。仅在场景不可用时改放状态板。
// 调试：sdc.hideoutFF(秒) 快进；测试依赖的 id：#hideout-screen #hideout-back #hideout-generator .ho-area[data-area] #ho-action #ho-next #ho-current .ho-produce[data-recipe]
import { HIDEOUT, AREA, T, tick, fastForward, hideoutState, areaLevel, areaStatus, statusText, requirementRows, nextLevel, startUpgrade, finishUpgrade, bonusList,
  setGenerator, isPowered, generatorBuilt, fuelHours, slotCount, slotItems, slotFilter, installSlot, removeSlot, maxRes, recipesFor, recipeUnlocked, recipeLockReason,
  productions, productionDone, canStart, startProduction, collect, cancelProduction, adjustedTime, WATER_RECIPE, BITCOIN_RECIPE, btcSlots, gpuCount, btcInterval, collectBitcoin,
  startScavCase, collectScavCase, findItems, itemName, haveCount, fuelRate, applyStash, notices, withHideoutStock, recipeQuestRows, recipeAccessNotes } from './hideout.js';
import { createPCViewport } from './pcViewport.js';
import { mapGestures } from './hideoutOverview.js';
import { BY_ID, ITEMS } from './items.js';
import { itemIcon } from './itemicons.js';
import { SKILLS } from './progression.js';
import { fmt, toast } from './ui.js';

const BASE = new URL('../assets/frontend/hideout/', import.meta.url).href;
const SKILL_ICON = new URL('../assets/frontend/character/pc-ui/skills/', import.meta.url).href;
const ICON_FILE = { 0: 'Vents', 1: 'Security', 2: 'WaterCloset', 3: 'Stash', 4: 'Generator', 5: 'Heating', 6: 'WaterCollector', 7: 'MedStation', 8: 'Kitchen', 9: 'RestSpace',
  10: 'Workbench', 11: 'IntelligenceCenter', 12: 'ShootingRange', 13: 'Library', 14: 'ScavCase', 15: 'Illumination', 16: 'PlaceOfFame', 17: 'AirFilteringUnit', 18: 'SolarPower',
  19: 'BoozeGenerator', 20: 'BitcoinFarm', 23: 'Gym', 24: 'WeaponStand', 26: 'EquipmentPresetsStand' };
// 离线 UI 只有 24 枚区域图标。墙与仪式圈用本地矢量标识，避免黑色占位图在黑底上消失。
const areaIcon = ty => ICON_FILE[ty] ? `${BASE}areas/${ICON_FILE[ty]}.png` :
  ty === 22 ? BASE + 'areas/WallMarker.svg' : ty === 27 ? BASE + 'areas/CircleMarker.svg' : BASE + 'ui/hideout_icon_black.png';
const ui = n => `${BASE}ui/${n}.png`, sp = n => `${BASE}layout-sprites/${n}.png`;
// 加成图标（原版 BonusPanel 按类型选图标）
const BONUS_ICON = { AdditionalSlots: 'icon_hideout_fuelslots', FuelConsumption: 'icon_hideout_fuelconsumption', SkillGroupLevelingBoost: 'icon_hideout_skillsboost',
  UnlockWeaponModification: 'icon_hideout_weaponmodunlock', UnlockWeaponRepair: 'icon_hideout_repairBuff', UnlockArmorRepair: 'icon_hideout_repairBuff',
  RepairWeaponBonus: 'icon_hideout_repairBuff', RepairArmorBonus: 'icon_hideout_repairBuff', StashSize: 'icon_hideout_containerparams', TextBonus: 'icon_hideout_textbonus' };
// TextBonus 的原版 Icon 并不全以 icon_hideout 开头。这里只接已从离线 resources.assets 核实导出的精确名称；
// 版本里暂缺的仪式圈/人偶 Icon 仍用通用文字标识，不猜图、不请求不存在的图片。
const CUSTOM_BONUS_ICON = new Set(['EfT_UI_Icons_DogTag', 'EfT_UI_Icons_SmallTrophy', 'EfT_UI_Icons_BigTrophy']);
export const bonusIcon = b => b.icon && (b.icon.startsWith('icon_hideout_') || CUSTOM_BONUS_ICON.has(b.icon)) ? b.icon : BONUS_ICON[b.type] || 'icon_hideout_textbonus';
const PCT = new Set(['HealthRegeneration', 'EnergyRegeneration', 'HydrationRegeneration', 'SkillGroupLevelingBoost', 'ExperienceRate', 'QuestMoneyReward', 'ScavCooldownTimer',
  'InsuranceReturnTime', 'RagfairCommission', 'DebuffEndDelay', 'FuelConsumption', 'RepairArmorBonus', 'RepairWeaponBonus']);
const GROUP = { Physical: '生理', Combat: '战斗', Practical: '实用', Mental: '精神' };
const TRADER_ZH = { prapor: 'Prapor', therapist: 'Therapist', fence: 'Fence', skier: 'Skier', peacekeeper: 'Peacekeeper', mechanic: 'Mechanic', ragman: 'Ragman', jaeger: 'Jaeger' };
// 本作没有的原版玩法：加成照原版列出，标明不生效
// ScavCooldownTimer：单机版不做 Scav 冷却
const NOT_IN_GAME = new Set(['ScavCooldownTimer', 'InsuranceReturnTime', 'DebuffEndDelay']);

let cssDone = false;
function css() {
  if (cssDone) return; cssDone = true;
  const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = new URL('./hideout.css', import.meta.url).href; document.head.append(l);
}
const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const img = (src, cls) => { const e = h('img', cls); e.src = src; e.alt = ''; e.draggable = false; return e; };
const button = (cls, text, fn, disabled = false) => { const b = h('button', 'ho-btn ' + (cls || ''), text); b.type = 'button'; if (disabled) b.setAttribute('aria-disabled', 'true'); b.onclick = e => { e.stopPropagation(); if (b.getAttribute('aria-disabled') === 'true') return; fn(); }; return b; };
export function duration(sec) {
  sec = Math.max(0, Math.ceil(sec));
  const d = Math.floor(sec / 86400), hh = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  if (d) return `${d}天 ${hh}小时 ${m}分`;
  if (hh) return `${hh}小时 ${m}分 ${s}秒`;
  return m ? `${m}分 ${s}秒` : `${s}秒`;
}
function bonusText(b) {
  const name = T('hideout_' + b.type, b.type);
  if (b.type === 'TextBonus') return [b.text || name, ''];
  if (b.type === 'StashSize') return [T('hideout_StashSize', '仓库大小'), `10×${b.rows}`];
  if (b.type === 'AdditionalSlots') { const f = b.filter?.[0]; const what = f ? (BY_ID[f]?.name || '') : ''; return [name + (what ? '（' + what + '）' : ''), '+' + b.value]; }
  if (b.type === 'SkillGroupLevelingBoost') return [name + '（' + (GROUP[b.skill] || b.skill) + '）', (b.value >= 0 ? '+' : '') + Math.round(b.value * 1000) / 10 + '%'];
  if (b.type === 'MaximumEnergyReserve') return [name, '+' + b.value];
  if (PCT.has(b.type)) return [name, (b.value >= 0 ? '+' : '') + Math.round(b.value * 1000) / 10 + '%'];
  return [name, ''];
}
function iconInto(host, tpl, n) {
  const d = BY_ID[tpl];
  if (d) itemIcon({ id: d.key, count: 1 }, { isCurrent: () => host.isConnected, priority: () => true }).then(url => { if (url && host.isConnected) { host.style.backgroundImage = `url("${url}")`; host.classList.add('has-icon'); } });
  const lab = h('span', 'ho-cell-name', d?.short || d?.name || '?'); host.append(lab);
  if (n != null) host.append(h('span', 'ho-cell-n', n));
}

// overlay = 叠在 3D 藏身处（hideoutScene.js）上面：背景透明、不画中间状态板，空白处的指针事件留给 3D 画布；
// onSelect(type|null) = 选中 / 取消区域（底栏点击或面板关闭，3D 场景用来对准镜头），onPanel(open) = 详情面板开 / 关（3D 场景暂停走动、释放指针锁）
export function openHideout(profile, { onClose, onChange = () => {}, now = () => Date.now(), overlay = false, scene = null, onSelect = () => {}, onPanel = () => {}, onModding = null, select: initial = null } = {}) {
  css();
  let outer = document.getElementById('hideout-screen');
  if (!outer) { outer = h('section', 'screen front'); outer.id = 'hideout-screen'; outer.setAttribute('aria-label', T('HIDEOUT', '藏身处')); document.body.append(outer); }
  outer.replaceChildren();
  for (const s of document.querySelectorAll('.screen')) s.classList.remove('show');
  outer.classList.add('show'); outer.classList.toggle('ho-overlay', !!overlay);
  const stage = h('section', 'pc-stage ho-stage'); outer.append(stage);
  const view = scene?.overview;
  let map = null, stations = null, stationError = false;
  let selected = null, page = 'next', scroll = 0, dragged = false, closed = false, panelOpen = false;
  const choose = ty => { selected = ty; page = ty != null && areaLevel(p, ty) && !['install', 'constructing'].includes(areaStatus(p, ty, now())) ? 'current' : 'next'; onSelect(ty); render(); };
  const p = profile;
  const save = () => { applyStash(p); onChange(); };
  const act = (r, ok) => { if (!r.ok) toast(r.error || '操作失败'); else { if (ok) toast(ok); save(); } render(); };
  const close = () => { if (closed) return; closed = true; stations?.destroy(); clearInterval(timer); viewport.close(); removeEventListener('keydown', key); delete window.sdc?.hideoutFF; if (view) view.onChange = null; outer.classList.remove('show', 'ho-overlay'); outer.replaceChildren(); if (panelOpen) onPanel(false); onClose?.(); };
  const key = e => { if (closed || !outer.classList.contains('show') || !document.getElementById('prefs')?.hidden) return; if (e.key === 'Escape') { if (stations?.closeActivity()) return; if (selected != null) choose(null); else close(); } };
  addEventListener('keydown', key);
  if (window.sdc) window.sdc.hideoutFF = s => { fastForward(p, s, now()); save(); render(); return hideoutState(p); };

  function overview() {
    map?.remove(); map = null;
    if (!view) return;
    view.onChange = null;
    if (selected != null) return;
    const switcher = button('ho-camera', scene.bird ? '进入藏身处' : '上帝视角', () => { scene.setBird(!scene.bird); render(); });
    switcher.id = 'ho-camera'; switcher.title = scene.bird ? '第一人称走动' : '返回俯视';
    stage.append(switcher);
    if (!scene.bird) return;
    const t = now(), dots = new Map(), note = new Set(notices(p, t).map(n => n.area));
    map = h('div', 'ho-map');
    outer.insertBefore(map, stage);
    mapGestures(map, view);
    for (const { type } of view.points) {
      const a = HIDEOUT.byType[type], L = areaLevel(p, type), st = areaStatus(p, type, t);
      const m = button('ho-marker st-' + st + (L ? ' built' : '') + (note.has(type) ? ' done' : ''), '', () => choose(type));
      m.dataset.area = type;
      const status = statusText(p, type, t);
      m.setAttribute('aria-label', a.name + ' · ' + L + ' 级 · ' + status);
      const label = h('span', 'ho-map-name', a.name), cap = h('small', '', status);
      label.append(cap);
      m.append(img(ui(isElite(a, L) ? 'area_icon_elite_back' : 'area_icon_default_back'), 'ho-map-bg'), img(areaIcon(type), 'ho-map-icon'), label);
      if (note.has(type) || st === 'install' || st === 'ready' || st === 'constructing') {
        const ico = note.has(type) ? 'icon_status_producing' : st === 'constructing' ? 'icon_status_constructing' : 'icon_status_ready_to_upgrade';
        m.append(img(sp(ico), 'ho-map-status'));
      } else if (L) m.append(h('b', '', L));
      const line = h('i', 'ho-map-line');
      map.append(line, m);
      dots.set(type, { m, line });
    }
    const zoom = h('div', 'ho-zoom');
    for (const [id, text, label, factor] of [['zoom-in', '+', '放大', 1.35], ['fit', '全景', '恢复全景', 0], ['zoom-out', '−', '缩小', 1 / 1.35]]) {
      const b = button('', text, () => factor ? view.move(factor, view.sx, view.sy) : view.fit());
      b.id = 'ho-' + id; b.title = label; b.setAttribute('aria-label', label); zoom.append(b);
    }
    map.append(zoom);
    view.onChange = () => {
      map.style.setProperty('--dot', view.size + 'px');
      const marks = view.markers(), placed = [];
      for (const { x, y, u, v, type } of marks) {
        const { m, line } = dots.get(type), len = Math.hypot(x-u, y-v);
        m.style.left = x + 'px'; m.style.top = y + 'px';
        m.style.visibility = x < 0 || x > view.width || y < 0 || y > view.height ? 'hidden' : '';
        line.style.cssText = 'display:' + (len > view.size * .45 ? 'block' : 'none') +
          ';left:' + u + 'px;top:' + v + 'px;width:' + len + 'px;transform:rotate(' + Math.atan2(y-v, x-u) + 'rad)';
        const label = m.querySelector('.ho-map-name'), w = HIDEOUT.byType[type].name.length * 13 + 18;
        const ly = y + view.size * .5 + 12;
        const show = view.height > 430 && ly < view.height * .86 &&
          !marks.some(q => q.type !== type && Math.abs(q.x - x) < (w + view.size) / 2 && Math.abs(q.y - ly) < view.size / 2 + 13) &&
          !placed.some(q => Math.abs(q.x - x) < (w + q.w) / 2 && Math.abs(q.ly - ly) < 24);
        if (show) placed.push({ x, ly, w });
        label.classList.toggle('ho-map-label', show);
      }
    };
    view.onChange();
  }

  function header() {
    const top = h('div', 'ho-top');
    const icon = h('div', 'ho-title'); icon.append(img(sp('icon_house'), 'ho-title-icon'), h('span', '', T('HIDEOUT', '藏身处'))); top.append(icon);
    const back = button('ho-back', T('BACK', '返回'), close); back.id = 'hideout-back'; top.append(back);
    stage.append(top);
    // 发电机开关（原版左侧图标按钮；悬停说明）
    const gen = h('button', 'ho-gen' + (isPowered(p) ? ' on' : '')); gen.id = 'hideout-generator'; gen.type = 'button';
    gen.append(img(sp('icon_action_background'), 'ho-gen-bg'), img(sp('icon_switcher_generator_off'), 'ho-gen-icon'));
    gen.title = !generatorBuilt(p) ? T('hideout/Generator not constructed', '发电机未建造') : isPowered(p) ? T('hideout/Turn generator off', '关闭发电机') : T('hideout/Turn generator on', '打开发电机');
    gen.onclick = () => act(setGenerator(p, !hideoutState(p).gen.on, now()));
    const gl = h('div', 'ho-gen-label', !generatorBuilt(p) ? T('hideout/Generator not constructed', '发电机未建造') : isPowered(p) ? '供电中 · 燃料约 ' + duration(fuelHours(p) * 3600) : (hideoutState(p).gen.on ? T('hideout/No fuel!', '没有燃料') : T('hideout/Switched off', '关闭')));
    gl.dataset.timer = 'fuel';
    stage.classList.toggle('ho-detail-view', selected != null);
    stage.append(gen, gl);
  }
  // 只刷新打开页面上已在计时的少数节点，不为每秒倒数重建整张配方表。
  const counters = [];
  function countdown(node, text) {
    const update = t => { const v = text(t); if (node.textContent !== v) node.textContent = v; };
    update(now()); counters.push(update);
    return node;
  }
  const speed = a => !a.needsFuel || isPowered(p) ? 1 : HIDEOUT.settings.generatorSpeedWithoutFuel;
  function remaining(a, x) {
    if (productionDone(x)) return '完成';
    if (x.id === WATER_RECIPE && !slotItems(p, AREA.WATER).some(f => f && (f.res ?? 1) > 0)) return '需要安装滤水器';
    if (HIDEOUT.byId[x.id].needFuel && !isPowered(p) || !(speed(a) > 0)) return '暂停 · 没有供电';
    return '剩余 ' + duration((x.time - x.progress) / speed(a));
  }
  // 中间状态板（本作附加：原版这里是 3D 藏身处）
  function board() {
    const b = h('div', 'ho-board');
    b.append(h('div', 'ho-board-title', '藏身处概况'));
    const list = h('div', 'ho-board-list');
    for (const a of HIDEOUT.areas) {
      const hs = hideoutState(p), s = hs.areas[a.type], runs = productions(p, a.type);
      const farm = a.type === AREA.BITCOIN && areaLevel(p, a.type), scav = a.type === AREA.SCAV_CASE && hs.scav;
      if (!s.build && !runs.length && !farm && !scav) continue;
      const text = countdown(h('span'), t => {
        const items = [];
        if (s.build) items.push(areaStatus(p, a.type, t) === 'install' ? statusText(p, a.type, t) : '建造中 ' + duration((s.build.end - t) / 1000));
        for (const x of runs) items.push(itemName(HIDEOUT.byId[x.id].out) + '：' + remaining(a, x));
        if (farm) items.push(`比特币 ${hs.btc.coins}/${btcSlots(p)} · 显卡 ${gpuCount(p)}`);
        if (scav) items.push(t >= scav.end ? '完成：可以取货' : '寻找中 ' + duration((scav.end - t) / 1000));
        return items.join(' · ');
      });
      const row = h('div', 'ho-board-row'); row.append(img(areaIcon(a.type)), h('b', '', a.name), text);
      row.onclick = () => choose(a.type);
      list.append(row);
    }
    if (!list.children.length) list.append(h('div', 'ho-board-empty', '没有进行中的建造或生产。点下方的区域图标查看建造要求。'));
    b.append(list); stage.append(b);
  }
  function areaBar() {
    const bar = h('div', 'ho-bar'); bar.append(img(sp('background_shadow'), 'ho-bar-shadow'));
    const left = button('ho-arrow left', '', () => { slide(-1); }); left.append(img(sp('left_arrow')));
    const right = button('ho-arrow right', '', () => { slide(1); }); right.append(img(sp('right_arrow')));
    const view = h('div', 'ho-bar-view'), content = h('div', 'ho-bar-content');
    // 离线端 AreasScrollRect: 能拖、能用滚轮, 两头的箭头一次翻四格
    const slide = d => view.scrollBy({ left: d * 4 * 248, behavior: 'smooth' });
    view.onscroll = () => { scroll = view.scrollLeft; };
    view.onwheel = e => { view.scrollLeft += e.deltaX || e.deltaY; e.preventDefault(); };
    view.onpointerdown = e => { if (e.pointerType !== 'mouse' || e.button) return; const x0 = e.clientX, s0 = view.scrollLeft, k = view.getBoundingClientRect().width / view.offsetWidth; dragged = false;
      const move = m => { if (Math.abs(m.clientX - x0) > 6) dragged = true; if (dragged) view.scrollLeft = s0 - (m.clientX - x0) / k; }, up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
      addEventListener('pointermove', move); addEventListener('pointerup', up); };
    const t = now(), note = new Set(notices(p, t).map(n => n.area));
    for (const a of HIDEOUT.areas) {
      const st = areaStatus(p, a.type, t), L = areaLevel(p, a.type);
      const cell = h('button', 'ho-area st-' + st + (selected === a.type ? ' selected' : '') + (L ? '' : ' unbuilt')); cell.type = 'button'; cell.dataset.area = a.type;
      const ic = h('div', 'ho-icon');
      ic.append(img(ui(st === 'locked' && !L ? 'area_icon_locked_back' : isElite(a, L) ? 'area_icon_elite_back' : 'area_icon_default_back'), 'ho-hex'), img(areaIcon(a.type), 'ho-glyph'));
      if (productions(p, a.type).some(x => !productionDone(x))) ic.append(img(sp('icon_status_producing'), 'ho-st-produce'));
      if (note.has(a.type)) ic.append(img(ui('area_icon_craft_done_background'), 'ho-done'));
      if (st === 'locked') ic.append(img(sp('icon_lock'), 'ho-lock'));
      else if (st === 'ready') ic.append(img(sp('icon_status_ready_to_upgrade'), 'ho-ready'));
      else if (st === 'constructing') ic.append(img(sp(L ? 'icon_status_upgrading' : 'icon_status_constructing'), 'ho-ready'));
      if (a.needsFuel && L && !isPowered(p)) ic.append(img(sp('icon_out_of_fuel'), 'ho-nofuel'));
      ic.append(h('span', 'ho-level', String(L).padStart(2, '0')));
      const labels = h('div', 'ho-labels'); labels.append(h('span', 'ho-name', a.name), h('span', 'ho-status', statusText(p, a.type, t)));
      cell.append(ic, labels);
      cell.onclick = () => { if (dragged) { dragged = false; return; } choose(selected === a.type ? null : a.type); };
      content.append(cell);
    }
    view.append(content); bar.append(left, view, right); stage.append(bar); view.scrollLeft = scroll;
  }
  const isElite = (a, L) => a.levels.length > 1 && L >= a.levels.length;

  // ---------- 区域详情 ----------
  function substrate() {
    if (selected == null) return;
    const a = HIDEOUT.byType[selected], L = areaLevel(p, a.type), t = now(), st = areaStatus(p, a.type, t), s = hideoutState(p).areas[a.type];
    const box = h('div', 'ho-sub'); box.dataset.area = a.type;
    const cap = h('div', 'ho-cap'), ic = h('div', 'ho-icon');
    ic.append(img(ui('area_icon_default_back'), 'ho-hex'), img(areaIcon(a.type), 'ho-glyph'), h('span', 'ho-level', String(L).padStart(2, '0')));
    const lab = h('div', 'ho-cap-labels'); lab.append(h('div', 'ho-cap-name', a.name));
    const status = h('div', 'ho-cap-status');
    // 这里是区域的电源状态，不代表断电后不能取放物品或查看配方。
    if (a.needsFuel) { const d = h('span', 'ho-detail' + (isPowered(p) ? ' ok' : ' bad'), isPowered(p) ? '通电' : '未供电'); d.prepend(img(sp(isPowered(p) ? 'icon_generators' : 'energy_error_icon'))); status.append(d); }
    const stt = h('span', 'ho-state st-' + st, statusText(p, a.type, t)); stt.dataset.timer = 'status'; status.append(stt);
    lab.append(status); cap.append(ic, lab);
    const x = button('ho-close', '', () => choose(null)); x.append(img(sp('close_window_x'))); cap.append(x);
    box.append(cap);
    const body = h('div', 'ho-body');
    const curL = a.levels[L - 1], next = a.levels[L];
    const tabs = h('div', 'ho-tabs');
    const tc = button('ho-tab' + (page === 'current' ? ' on' : ''), L ? `${T('LEVEL', '等级:')} ${L}` : '未建造', () => { page = 'current'; render(); }); tc.id = 'ho-current';
    const tn = button('ho-tab' + (page === 'next' ? ' on' : ''), next ? (L ? T('LEVEL {0} UPGRADE REQUIREMENTS', '升级要求 {0}').replace('{0}', L + 1) : T('CONSTRUCT REQUIREMENTS', '建造条件')) : T('NoFutureUpgrades', '已升至最高级'), () => { page = 'next'; render(); }); tn.id = 'ho-next';
    tabs.append(tc, tn); box.append(tabs);
    if (page === 'current') {
      body.append(h('p', 'ho-desc', (curL?.desc || a.desc0 || '').replace(/<[^>]+>/g, '')));
      if (L) {   // 仓库各级的 StashSize 是替换不是叠加：只显示当前（最高）一级
        const own = bonusList(p).filter(b => b.area === a.type), top = Math.max(0, ...own.filter(b => b.type === 'StashSize').map(b => b.rows));
        bonusesInto(body, own.filter(b => b.type !== 'StashSize' || b.rows === top), true);
      }
      // 工作台 1 级起能改枪 (原版 UnlockWeaponModification)
      if (a.type === AREA.WORKBENCH && L && onModding) { const m = button('ho-action', '武器改装', onModding); m.id = 'ho-modding'; m.style.margin = '6px 0 10px'; body.append(m); }
      if (L) {
        stations?.current(body, a.type);
        if (stationError) body.append(h('p','ho-muted','设备配置未载入，请重新进入藏身处。'));
      }
      supplies(body, a);
      production(body, a);
    } else if (next) {
      body.append(h('p', 'ho-desc', (next.desc || '').replace(/<[^>]+>/g, '')));
      requirements(body, a, next);
      if (next.bonuses.length) { body.append(h('h4', 'ho-h', '下一等级加成')); bonusesInto(body, next.bonuses.map(b => ({ ...b, active: true })), false); }
      const time = h('div', 'ho-time'); time.append(img(sp('icon_time')), h('span', 'ho-time-cap', T('construction time', '建造时间')));
      const tl = h('b', '', s.build ? (st === 'install' ? '0' : duration((s.build.end - t) / 1000)) : next.time ? duration(next.time) : '立即');
      tl.dataset.timer = 'build'; time.append(tl); body.append(time);
      if (s.build) { const bar = h('div', 'ho-progress'), f = h('i'); f.style.width = Math.min(100, 100 * (t - s.build.start) / Math.max(1, s.build.end - s.build.start)) + '%'; f.dataset.timer = 'buildbar'; bar.append(f); body.append(bar); }
    } else body.append(h('p', 'ho-desc', T('NoFutureUpgrades', '已升至最高级')));
    box.append(body);
    const bottom = h('div', 'ho-bottom');
    if (st === 'install') { const b = button('ho-action', T('INSTALL', '安装'), () => { page = 'current'; act(finishUpgrade(p, a.type, now()), `${a.name} ${L + 1} 级 ${L ? '升级' : '建造'}完成`); }); b.id = 'ho-action'; bottom.append(b); }
    else if (page === 'next' && next) {
      const can = st === 'ready', label = L ? T('UPGRADE', '升级') : T('Construct', '建造');
      const b = button('ho-action', st === 'constructing' ? T('Constructing', '建造中') : label, () => act(startUpgrade(p, a.type, now()), next.time ? `${a.name}开始${L ? '升级' : '建造'}` : ''), !can); b.id = 'ho-action'; bottom.append(b);
    } else if (page === 'current' && next) { const b = button('', tn.textContent, () => { page = 'next'; render(); }); bottom.append(b); }
    box.append(bottom);
    stage.append(box);
  }
  function requirements(host, a, next) {
    const rows = requirementRows(p, a.type, next);
    if (!rows.length) { host.append(h('p', 'ho-muted', '没有建造要求')); return; }
    host.append(h('h4', 'ho-h', T('NEXT LEVEL UPGRADE REQUIREMENTS', '建造要求')));
    const items = h('div', 'ho-reqs'), other = h('div', 'ho-reqs other');
    const hint = h('p', 'ho-source', '点击材料可查看名称与来源'); hint.setAttribute('aria-live','polite');
    for (const r of rows) {
      const cell = h('div', 'ho-req ' + r.kind + (r.ok ? ' ok' : ' bad'));
      if (r.kind === 'item') {
        const box = h('div', 'ho-cell'); iconInto(box, r.row.tpl);
        if (r.row.fir) box.append(h('span', 'ho-fir', '✓'));
        const amt = h('div', 'ho-amount', r.row.money ? `${fmt(Math.min(r.have, r.need))}/${fmt(r.need)}` : `${Math.min(r.have, r.need)}/${r.need}`);
        cell.append(box, amt); cell.title = itemName(r.row) + (r.row.fir ? '（需要战局中找到）' : '') + (r.row.orig ? `\n原版要求「${r.row.origName}」，本作物品库没有，换成同类` : '');
        if (r.row.orig) cell.append(h('span', 'ho-sub-mark', '替代'));
        cell.setAttribute('role','button'); cell.tabIndex=0; cell.dataset.tpl=r.row.tpl;
        cell.setAttribute('aria-label',cell.title+' · 查看来源');
        cell.onclick=()=>{
          const lines=stations?.hints[r.row.tpl];
          const source=lines?.length?'　'+lines.join('；'):'';
          hint.textContent=itemName(r.row)+(r.row.fir?' · 需要战局标记':'')+source;
          for(const c of items.children)c.classList.toggle('inspecting',c===cell);
          hint.scrollIntoView({block:'nearest'});
        };
        cell.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();cell.click();}};
        items.append(cell);
      } else {
        if (r.kind === 'area') cell.append(img(areaIcon(r.area), 'ho-req-icon'), h('span', '', `${HIDEOUT.byType[r.area]?.name} ${T('LEVEL', '等级:')} ${r.need}`));
        if (r.kind === 'trader') cell.append(h('span', 'ho-req-ll', 'LL' + r.need), h('span', '', `${TRADER_ZH[r.trader] || r.trader} ${T('Loyalty level (LL)', '信任度等级')} ${r.need}`));
        if (r.kind === 'skill') { const s = SKILLS[r.skill]; cell.append(img(SKILL_ICON + (s?.icon || 'skill_image.png'), 'ho-req-icon'), h('span', '', `${r.name} ${T('LEVEL', '等级:')} ${r.need}（当前 ${r.have}）`)); }
        cell.append(img(sp(r.ok ? 'icon_requirement_fulfilled' : 'icon_lock_small'), 'ho-ok'));
        other.append(cell);
      }
    }
    if (other.children.length) host.append(other);
    if (items.children.length) host.append(items,hint);
  }
  function bonusesInto(host, list, current) {
    const box = h('div', 'ho-bonuses');
    for (const b of list) {
      const [name, val] = bonusText(b);
      const row = h('div', 'ho-bonus' + (b.value < 0 && b.type !== 'FuelConsumption' && b.type !== 'ScavCooldownTimer' && b.type !== 'DebuffEndDelay' && b.type !== 'InsuranceReturnTime' && b.type !== 'RagfairCommission' ? ' neg' : '') + (b.active === false ? ' off' : ''));
      row.append(img(ui(bonusIcon(b))), h('span', 'ho-bonus-name', name), h('b', '', val));
      if (current && b.active === false) row.append(h('em', '', b.production ? '（运转时生效）' : T('hideout/bonus_is_inactive_due_to_energy', '能量不足，增益未生效')));
      if (NOT_IN_GAME.has(b.type)) row.append(h('em', '', '（本作没有对应玩法）'));
      box.append(row);
    }
    host.append(box);
  }
  // ---------- 燃料 / 滤芯 / 显卡 ----------
  function supplies(host, a) {
    const n = slotCount(p, a.type); if (!n) return;
    const title = a.type === AREA.GENERATOR ? T('FUEL SUPPLY', '燃料供给') : a.type === AREA.BITCOIN ? '显卡' : a.type === AREA.WATER ? '滤水器' :
      a.type === AREA.REST ? '游戏光盘' : a.type === AREA.CULTIST ? '神圣护身符' : '空气滤芯';
    host.append(h('h4', 'ho-h', title + `（${slotItems(p, a.type).filter(Boolean).length}/${n}）`));
    const box = h('div', 'ho-slots'), f = slotFilter(a.type);
    if (![...f.tpls].some(k=>BY_ID[k])) {host.append(h('p','ho-muted',title+'尚无已接入的物品，其他功能不受影响。'));return;}
    const stock = [...f.tpls].flatMap(tpl => findItems(p, tpl).rows).filter(e => (e.item.res ?? 1) > 0);
    const left = e => e.item.res ?? f.res[ITEMS[e.item.id].id] ?? 1;
    stock.sort((u,v)=>left(v)-left(u));
    slotItems(p, a.type).forEach((x, i) => {
      const cell = h('div', 'ho-slot' + (x ? ' full' : ''));
      if (x) {
        const c = h('div', 'ho-cell'); iconInto(c, x.id); cell.append(c);
        const mr = maxRes(a.type, x.id);
        if (mr) {
          const bar = h('div', 'ho-res'), fi = h('i'); bar.append(fi);
          cell.append(bar, countdown(h('span', 'ho-res-n'), () => {
            const value = Math.max(0, x.res ?? mr);
            fi.style.width = Math.min(100, 100 * value / mr) + '%';
            return `${Math.round(value * 10) / 10}/${mr}`;
          }));
        }
        cell.append(button('ho-mini', '取出', () => act(removeSlot(p, a.type, i, now()))));
      } else {
        cell.append(h('span', 'ho-slot-empty', '空'));
        cell.append(button('ho-mini', stock.length ? '安装' : '仓库里没有', () => act(installSlot(p, a.type, i, stock[0].item, now())), !stock.length));
      }
      box.append(cell);
    });
    host.append(box);
    if (a.type === AREA.GENERATOR) host.append(h('p', 'ho-muted', `消耗 ${Math.round(fuelRate(p) * 3600 * 100) / 100} 点/小时（原版流速，太阳能 / 藏身处管理减耗已计入）`));
    if (a.type === AREA.BITCOIN) {
      const hs = hideoutState(p), farm = h('div', 'ho-farm');
      farm.append(h('span', '', `${T('hideout/Farming', '挖矿中')}：${hs.btc.coins}/${btcSlots(p)} 个比特币`));
      if (gpuCount(p)) {
        const it = btcInterval(p), T0 = HIDEOUT.byId[BITCOIN_RECIPE].time;   // progress 记在「1 张卡的配方时长」单位里
        farm.append(countdown(h('span'), () => `每个约 ${duration(it)} · 下一个还要 ${hs.btc.coins >= btcSlots(p) ? '（存满了，先取出）' : isPowered(p) ? duration((T0 - hs.btc.progress) * it / T0) : '（没有供电）'}`));
      }
      farm.append(button('ho-mini', '取出比特币', () => act(collectBitcoin(p, now()), '比特币已放入仓库'), !hs.btc.coins));
      host.append(farm);
    }
  }
  // ---------- 生产 ----------
  function ingredient(cell, it, row, tool) {
    // 手机没有悬停。说明和来源紧跟所点的配方，长列表不跳回顶部。
    cell.setAttribute('role','button'); cell.tabIndex=0; cell.dataset.tpl=it.tpl;
    cell.setAttribute('aria-label',cell.title+' · 查看来源');
    cell.onclick=()=>{
      const old=row.querySelector('.ho-source'), toggle=cell.classList.contains('inspecting');
      old?.remove();
      row.querySelector('.inspecting')?.classList.remove('inspecting');
      if (toggle) return;
      const label=cell.title+' ×'+it.n+(tool?' · 完成后归还':' · 开工时消耗')+(it.fir?' · 需要战局标记':'');
      const lines=stations?.hints[it.tpl];
      const hint=h('div','ho-source',label+(lines?.length?'\n'+lines.join('；'):''));
      hint.setAttribute('role','status');
      row.append(hint);
      cell.classList.add('inspecting');
      hint.scrollIntoView({block:'nearest'});
    };
    cell.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();cell.click();}};
  }
  function production(host, a) {
    if (a.type === AREA.SCAV_CASE && areaLevel(p, a.type)) return scavCase(host);
    const list = recipesFor(p, a.type), running = productions(p, a.type);
    const water = running.find(x => x.id === WATER_RECIPE);
    if (water) {
      host.append(h('h4', 'ho-h', '循环生产'));
      const row = h('div', 'ho-produce'); row.dataset.recipe = WATER_RECIPE;
      const out = h('div', 'ho-cell'); iconInto(out, HIDEOUT.byId[WATER_RECIPE].out.tpl, 1);
      row.append(out, countdown(h('span', 'ho-prod-time'), () => remaining(a, water)));
      row.append(button('ho-mini', T('hideout/Take crafted items', '拿取物品'), () => act(collect(p, a.type, running.indexOf(water), now()), '净化水已放入仓库'), !productionDone(water)));
      host.append(row);
    }
    if (!list.length) return;
    host.append(h('h4', 'ho-h', T('PRODUCTION:', '生产：')));
    host.append(h('p', 'ho-muted ho-recipe-help', '点击原料或工具查看用途与来源'));
    const box = h('div', 'ho-prods');
    for (const r of list) {
      const x = running.find(y => y.id === r.id), unlocked = recipeUnlocked(p, r);
      const row = h('div', 'ho-produce' + (unlocked ? '' : ' locked') + (x ? ' running' : '')); row.dataset.recipe = r.id;
      const ins = h('div', 'ho-prod-in'), inputs = [...r.in, ...(r.tools || [])];
      for (const it of inputs) {
        const have = haveCount(p, it);
        const c = h('div', 'ho-cell small' + (have >= it.n ? '' : ' lack')); iconInto(c, it.tpl, (r.tools || []).includes(it) ? '工具' : `${Math.min(have, it.n)}/${it.n}`);
        c.title = itemName(it) + (it.missing ? '（本作没有）' : '') + (it.orig ? `（原版「${it.origName}」的替代）` : '') + (it.functional ? '（需功能完好）' : '');
        ingredient(c, it, row, r.tools?.includes(it));
        ins.append(c);
      }
      if (r.questItems) for (const q of recipeQuestRows(p, r)) {
        const count = x ? '' : ' ' + Math.min(q.have, q.n) + '/' + q.n;
        const kind = q.consumed ? '消耗' : '不消耗';
        const detail = !x && !q.met && !q.registered ? ' · 任务物品暂未收录' : '';
        ins.append(h('span', 'ho-qitem' + (!x && !q.met ? ' lack' : ''),
          '任务栏：' + q.name + count + '（' + kind + '）' + detail));
      }
      const reward = x && r.legacyReturn || r.out;
      const out = h('div', 'ho-cell'); iconInto(out, reward.tpl, reward.n); out.title = itemName(reward);
      row.append(ins, h('span', 'ho-arrow-r', '→'), out);
      const info = h('div', 'ho-prod-info');
      info.append(h('span', 'ho-prod-name', (x && r.legacyReturn ? '旧订单归还：' : '') + itemName(reward)), x ? countdown(h('span', 'ho-prod-time'), () => remaining(a, x)) : h('span', 'ho-prod-time', duration(adjustedTime(p, r))));
      const subs = [...inputs, r.out].filter(i => i.orig);
      const missing = [...inputs, r.out].filter(i => i.missing);
      if (missing.length) info.append(h('em', 'ho-unavailable', '暂缺物品：' + [...new Set(missing.map(itemName))].join('、')));
      if (subs.length) {
        const reason = r.out.orig ? '替代产物，非「' + r.out.origName + '」' : '使用替代材料';
        info.append(h('em', 'ho-replacement', reason));
      }
      if (inputs.some(i => i.functional && BY_ID[i.tpl]?.cat === 'weapon')) info.append(h('em', '', '用作材料的武器须装齐必要配件'));
      if (r.needFuel) info.append(h('em', '', T('hideout/ElectricityRequirement', '该过程要求持续供电')));
      const accessNotes = recipeAccessNotes(p, r);
      for (const note of accessNotes) info.append(h('em', 'ho-external', note));
      const lockReason = !unlocked && recipeLockReason(p, r);
      if (lockReason && !accessNotes.includes(lockReason)) info.append(h('em', '', lockReason));
      row.append(info);
      if (x) {
        if (productionDone(x)) row.append(button('ho-mini', T('hideout/Take crafted items', '拿取物品'), () => act(collect(p, a.type, running.indexOf(x), now()), '已放入仓库')));
        else {
          const bar = h('div', 'ho-progress'), f = h('i'), update = () => { f.style.width = Math.min(100, 100 * x.progress / x.time) + '%'; };
          update(); counters.push(update); bar.append(f);
          row.append(bar, button('ho-mini', T('hideout/Stop', '停止'), () => { if (confirm('停止生产？投入的材料不会退回（工具会还给你）。')) act(cancelProduction(p, a.type, running.indexOf(x), now())); }));
        }
      } else if (unlocked) {
        const c = canStart(p, r);
        row.append(button('ho-mini start', '开始', () => {
          if (subs.length) {
            const qty = it => itemName(it) + ' ×' + it.n;
            const notice = '此配方使用替代物品。\n原物品：' + [...new Set(subs.map(it => it.origName))].join('、') +
              '\n实际消耗：' + r.in.map(qty).join('、') + '\n实际获得：' + qty(r.out) + '\n仍要开始生产吗？';
            if (!confirm(notice)) return;
          }
          act(startProduction(p, r.id, now()), '开始生产');
        }, !c.ok));
        if (!c.ok) row.title = c.error;
      }
      box.append(row);
    }
    host.append(box);
  }
  function scavCase(host) {
    const hs = hideoutState(p), t = now();
    host.append(h('h4', 'ho-h', T('ScavCase', 'Scav宝箱')));
    if (hs.scav) {
      const done = t >= hs.scav.end, row = h('div', 'ho-produce');
      row.append(h('span', 'ho-prod-name', done ? `找到 ${hs.scav.rewards.length} 件物品` : 'Scav 正在寻找物品'), countdown(h('span', 'ho-prod-time'), at => done ? '完成' : duration((hs.scav.end - at) / 1000)));
      row.append(button('ho-mini', T('hideout/Take crafted items', '拿取物品'), () => act(collectScavCase(p, now()), '物品已放入仓库'), !done));
      host.append(row); return;
    }
    for (const r of HIDEOUT.scav) {
      const row = h('div', 'ho-produce'); row.dataset.recipe = r.id;
      for (const c of r.cost) { const cell = h('div', 'ho-cell small'); iconInto(cell, c.tpl, c.money ? fmt(c.n) : c.n); row.append(cell); }
      row.append(h('span', 'ho-prod-time', duration(r.time)), h('span', 'ho-muted', Object.entries(r.rewards).filter(([, [, b]]) => b).map(([k, [lo, hi]]) => ({ common: '普通', rare: '稀有', superrare: '极稀有' })[k] + ` ${lo}–${hi}`).join(' · ')));
      const ok = r.cost.every(c => !c.missing && haveCount(p, c) >= c.n);
      row.append(button('ho-mini start', '开始', () => act(startScavCase(p, r.id, now()), 'Scav 出发寻找物品'), !ok));
      host.append(row);
    }
  }
  function render() {
    if (closed) return;
    tick(p, now());
    const old=stage.querySelector('.ho-sub'), top=old && Number(old.dataset.area)===selected && old.querySelector('#ho-'+page)?.classList.contains('on') ? old.querySelector('.ho-body').scrollTop : 0;
    counters.length = 0;
    withHideoutStock(p, () => { stage.replaceChildren(); header(); overview(); if (!overlay) board(); areaBar(); substrate(); sig = signature(); });
    if(top)stage.querySelector('.ho-body').scrollTop=top;
    if (panelOpen !== (selected != null)) { panelOpen = selected != null; onPanel(panelOpen); }
    stations?.refresh();
  }
  // 计时：每秒结算一次并刷新计时文字；有状态变化（完工 / 燃料烧完 / 生产完成）才整页重画
  let sig = '';
  const signature = () => withHideoutStock(p, () => {
    const t = now(), hs = hideoutState(p);
    const levels = HIDEOUT.areas.map(a => areaLevel(p, a.type) + ':' + areaStatus(p, a.type, t));
    const jobs = Object.values(hs.prod).flatMap(list => list.map(x => x.id + ':' + +productionDone(x)));
    const filters = [AREA.AFU,AREA.WATER].map(ty => slotItems(p,ty).some(f => f && (f.res ?? 1) > 0));
    return [levels, isPowered(p), notices(p,t).map(n => n.area + n.kind), jobs, hs.btc.coins, filters].join('|');
  });
  const timer = setInterval(() => {
    if (closed || !outer.classList.contains('show')) return;
    tick(p, now()); const s = signature();
    if (s !== sig) { render(); onChange(); return; }
    stations?.refresh();
    const t = now(), a = selected != null ? HIDEOUT.byType[selected] : null, bs = a && hideoutState(p).areas[a.type].build;
    for (const update of counters) update(t);
    for (const e of stage.querySelectorAll('[data-timer]')) {
      if (e.dataset.timer === 'build' && bs) e.textContent = duration((bs.end - t) / 1000);
      if (e.dataset.timer === 'buildbar' && bs) e.style.width = Math.min(100, 100 * (t - bs.start) / Math.max(1, bs.end - bs.start)) + '%';
      if (e.dataset.timer === 'fuel' && isPowered(p)) e.textContent = '供电中 · 燃料约 ' + duration(fuelHours(p) * 3600);
    }
  }, 1000);
  const viewport = createPCViewport(outer, stage, render);
  if (initial != null) choose(initial); else render();
  import('./hideoutStationView.js').then(m=>m.stations()).then(create=>{
    if (closed) return;
    stations=create({p,root:outer,scene,h,button,duration,now,act,save,render,toast});
    if(selected!=null)render();
  }).catch(e=>{ if(!closed){stationError=true;console.warn('hideout stations',e);if(selected!=null)render();} });
  // select(type) = 打开该区域的详情面板（3D 场景里走到区域前按交互时调用），select(null) = 关面板
  return { close, render, select: choose, get selected() { return selected; } };
}
