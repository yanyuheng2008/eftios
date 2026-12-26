// PC 版角色界面「总览」页 (InventoryScreen/Overall Panel = EFT.UI.OverallScreen):
//   左: 人物 (InventoryPlayerModelWithStatsWindow) + 等级 / 简要战绩 (ShortStatsPanel) + 昵称 / 经验
//   右: 总览 / PMC / SCAV 开关 → 战绩面板 (OverallStatsPanel 两行 7 格) + 统计数据列表 (StatisticsSpawn)
// 数据在 careerStats.js。人物离屏渲染沿用 launcher.renderFigure (和选择角色页同一套)。
import { loadPCCharacterUI, mountPCUI, setPCText, setPCImage } from './pcSourceUI.js';
import { createPCViewport } from './pcViewport.js';
import { characterFrame, taskBar, treeAt, sourceText, sourceDefaults, sourceButton } from './pcCharacterUI.js';
import { dashboard, STAT_GROUPS, LABELS, statRow, spaced, hoursText, clockText, pct, kdText } from './careerStats.js';
import { levelInfo } from './progression.js';
import { renderFigure } from './launcher.js';
import { playerParts } from './deploy.js';
import { settings } from './settings.js';
import { overlay } from './ui.js';
import { prestigeLevel } from './prestige.js';
import { prestigeBadge } from './pcAchievementsView.js';

const P = 'Overall Panel', CHAR = P + '/LeftSide/CharacterPanel', MV = CHAR + '/PlayerModelView', LEVEL = CHAR + '/Level Panel';
const RIGHT = P + '/RightSide', DASH = RIGHT + '/Dashboard', SCROLL = RIGHT + '/Scroll View', CONTENT = SCROLL + '/Viewport/Content';
const TOGGLES = [['overall', 'Overall', '总览'], ['pmc', 'PMC', 'PMC'], ['scav', 'SCAV', 'SCAV']];
const togglePath = name => RIGHT + '/Buttons/Placeholder/' + name + '/' + name + 'ToggleSpawner/AnimatedToggle(Clone)';
// 分组标题 (ch.json) 与图标。原版各组图标在加密代码里, 除「健康和生理状况」(模板自带 icon_health) 外按同图集里的图标近似
const GROUP = { 'Common stats': ['基本统计', 'resources.assets_4795'], 'Health and physical conditions': ['健康和生理状况', 'sharedassets44.assets_764'], LOOT: ['物资', 'resources.assets_5735'], BattleCategory: ['战斗', 'resources.assets_5559'] };
const BEAR_LOGO = new URL('../assets/frontend/login/pc-ui/sprites/sharedassets47.assets_44.png', import.meta.url).href;   // 角色图集里只有 icon_usec, BEAR 借登录界面的 Logo_BEAR
const MAP_NAMES = { interchange: '立交桥', customs: '海关', factory4_day: '工厂', factory4_night: '工厂（夜间）', woods: '森林', labs: '实验室', shoreline: '海岸线', reserve: '储备站', ground_zero: '中心区', ground_zero_high: '中心区', streets: '塔科夫街区', lighthouse: '灯塔', icebreaker: '破冰船', labyrinth: '迷宫' };

export function openPCOverall(profile, save, onClose, { data: provided, onSettings, renderer, chars, items, embed } = {}) {   // embed = 嵌在战局背包里 (raidPages.js)
  const outer = embed ? embed.host : overlay(true); outer.classList.add('pc-character'); if (!embed) outer.classList.add('pc-trading');
  const stage = document.createElement('section'); stage.className = 'pc-stage'; stage.setAttribute('role', 'dialog'); stage.setAttribute('aria-label', '角色总览'); outer.append(stage);
  let data = provided, closed = false, viewport, tab = 'overall', scrollTop = 0, figure = null, figureWait = null;
  const go = embed ? embed.go : target => { if (target === 'settings' && onSettings) { onSettings(); return; } if (target === 'overall') return; exit(target); };
  function exit(target = 'menu') { if (closed) return; closed = true; viewport.close(); if (embed) return; removeEventListener('keydown', key); save(); outer.classList.remove('pc-trading', 'pc-character'); overlay(false); onClose(target); }
  function key(e) { if (e.key === 'Escape' && document.getElementById('prefs')?.hidden !== false) { e.preventDefault(); exit(); } }
  if (!embed) addEventListener('keydown', key); viewport = (embed?.viewport || createPCViewport)(outer, stage, render);
  function figureCanvas() {
    if (figure || figureWait || !renderer || !chars) return figure;
    const l = profile.loadout, w = l.guns[0];
    figureWait = renderFigure(renderer, chars, playerParts(chars, l, false, null, profile.side), { W: 624, H: 967, yaw: -0.35, dist: 6.0, camY: 1.0, lookY: 0.95, weapon: w, items })
      .then(c => { figure = c; if (!closed) render(); }).catch(e => console.warn('overall figure', e));
    return figure;
  }
  function render() {
    if (closed || !data) return;
    scrollTop = stage.querySelector('[data-pc-scroll="overall-stats"]')?.scrollTop ?? scrollTop; stage.replaceChildren();
    const s = profile.stats, d = dashboard(s, tab), all = dashboard(s, 'overall'), info = levelInfo(profile.career.xp);
    const fill = (n, key, value) => { const f = data.locale?.[key]; sourceText(n, f ? f.replace('{0}', value) : value); };
    const counts = {
      'FirstLine/Raids': spaced(d.raids), 'FirstLine/Survived': spaced(d.survived), 'FirstLine/KIA': spaced(d.kia), 'FirstLine/MIA': spaced(d.mia), 'FirstLine/AWOL': spaced(d.left), 'FirstLine/Kills': spaced(d.kills), 'FirstLine/Online': hoursText(d.online),
      'SecondLine/Runs': spaced(d.runs), 'SecondLine/SR': pct(d.survivalRate) + '%', 'SecondLine/Average lifetime': clockText(d.avgLifetime), 'SecondLine/MaxS': spaced(d.maxStreak), 'SecondLine/LeaveRate': pct(d.leaveRate) + '%', 'SecondLine/KD': kdText(d.kd), 'SecondLine/Overall lifetime': hoursText(d.lifetime),
    };
    const v = characterFrame(data, stage, viewport, 'overall', go, (n, p) => {
      if (p === P) n.active = true;
      for (const c of n.comps || []) if (p === MV && c.type === 'RawImage' && !c.sprite) c.enabled = false;   // 人物相机画面 (RenderTexture): 由离屏渲染代替
      if (p === MV + '/IconsContainer/PrestigeImageHolder') n.active = prestigeLevel(profile) > 0;
      if (p === MV + '/BottomField/NicknameAndKarma/AccountType') n.active = false;   // 账号版本图标: 单机没有
      if (p === LEVEL + '/Level') sourceText(n, info.level);
      if (p === MV + '/BottomField/NicknameAndKarma/Label') sourceText(n, settings.nickname);
      if (p === MV + '/BottomField/Experience/ExpValue') sourceText(n, spaced(profile.career.xp));
      // 左侧简要战绩: 原版 ShortStatsPanel, 文案是 ch.json 的「R: {0}」等
      if (p === LEVEL + '/Stats/Raids') fill(n, 'Raids Short', spaced(all.raids));
      if (p === LEVEL + '/Stats/Kills') fill(n, 'Kills Short', spaced(all.kills));
      if (p === LEVEL + '/Stats/LeaveRate') fill(n, 'Leave Rate Short', pct(all.leaveRate));
      if (p === LEVEL + '/Stats/SurvivalRate') fill(n, 'Survival Rate Short', pct(all.survivalRate));
      if (p === LEVEL + '/Stats/KillsDeathsRate') fill(n, 'Kills Death Rate Short', kdText(all.kd));
      if (p === LEVEL + '/Stats/OnlineTime') fill(n, 'Online Time Short', Math.floor(all.online / 3600));
      if (p === RIGHT + '/StatisticsLabel') sourceText(n, '统计数据');   // ch.json「Statistics」
      for (const [k, name, label] of TOGGLES) {
        const base = togglePath(name);
        if (p === base + '/View') for (const c of n.comps || []) if (c.type === 'Image') c.color[3] = tab === k ? 1 : 0;
        if (p === base + '/View/Text') { sourceText(n, label); for (const c of n.comps || []) if (c.color && c.text !== undefined) c.color = tab === k ? [0, 0, 0, 255] : [197, 195, 178, 255]; }
      }
      for (const [path, value] of Object.entries(counts)) if (p === DASH + '/' + path + '/Count') sourceText(n, value);
      // 战绩面板: 导出的 RectTransform 已是 Unity 排好的结果。网页的布局组没有 Unity 的「首选高度不超过可用高度」, 格子的 LayoutElement 首选高 870 会把数字排到面板外, 这里关掉布局组直接用原矩形
      if (p === DASH || p === DASH + '/FirstLine' || p === DASH + '/SecondLine' || /^Overall Panel\/RightSide\/Dashboard\/SecondLine\/[^/]+$/.test(p)) for (const c of n.comps || []) if (/LayoutGroup$/.test(c.type)) c.enabled = false;
      // 简要战绩: 中文「擅离率: 25%」比原版英文「LR: 3%」宽, 原 70 宽会折行压到下一行。面板向左加宽 (左边只有等级数字), 左列放宽到 108
      if (p === LEVEL + '/Stats' && n.rect) { n.rect.size[0] = 260; n.rect.pos[0] = -130; }
      if (p.startsWith(LEVEL + '/Stats/') && n.rect && n.rect.anchorMin[0] === 0) n.rect.size[0] = 108;

      if (p === CONTENT) n.children = [];
    });
    // 人物
    const mv = v.get(MV);
    if (mv) {
      const c = figureCanvas();
      if (c) { const img = document.createElement('canvas'); img.width = c.width; img.height = c.height; img.getContext('2d').drawImage(c, 0, 0); Object.assign(img.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', objectFit: 'contain', objectPosition: '50% 100%', pointerEvents: 'none' }); img.dataset.pcFigure = 'overall'; mv.el.prepend(img); }
    }
    if (profile.side === 'BEAR') setPCImage(v.get(MV + '/IconsContainer/SideImageHolder/SideImage'), BEAR_LOGO, 'BEAR');
    prestigeBadge(v.get(MV + '/IconsContainer/PrestigeImageHolder'), prestigeLevel(profile));
    for (const [k, name, label] of TOGGLES) { const h = sourceButton(v, togglePath(name), 'overall-tab-' + k, () => { if (tab === k) return; tab = k; scrollTop = 0; render(); }, label); h?.el.setAttribute('aria-pressed', String(tab === k)); }
    // 旧档说明: 悬停在受影响的格子上
    const L = s.legacy;
    if (L && tab === 'overall') {
      const tip = { Survived: '含旧存档 ' + L.extracts + ' 次撤离（旧存档不区分幸存 / 匆匆逃离，都按幸存计）', KIA: '含旧存档 ' + L.deaths + ' 次死亡（旧存档不区分阵亡 / 失踪，都按阵亡计）', AWOL: L.left ? '含旧存档 ' + L.left + ' 局开局后没结算（按擅离计）' : '', Raids: '含旧存档 ' + L.raids + ' 局（不分 PMC / Scav）' };
      for (const [cell, t] of Object.entries(tip)) { const h = v.get(DASH + '/FirstLine/' + cell); if (h && t) h.el.title = t; }
      for (const cell of ['Average lifetime', 'Overall lifetime']) { const h = v.get(DASH + '/SecondLine/' + cell); if (h) h.el.title = '只算有记录局内时长的战局（旧存档没有）'; }
    }
    const life = v.get(DASH + '/SecondLine/Overall lifetime'); if (life && !life.el.title) life.el.title = '战局内存活总时长（原版 LifeTime 计数）';
    for (const [path] of Object.entries(counts)) { const h = v.get(DASH + '/' + path); if (h) h.el.dataset.overallStat = path.split('/')[1]; }
    statistics(v, s);
    if (!embed) taskBar(data, stage, viewport, 'overall', go, () => exit('overall'));
    stage.dataset.pcScreen = 'overall'; stage.dataset.pcTab = tab; stage.dataset.pcReady = 'true'; viewport.update();
  }
  // 统计数据列表: 原版 StatGroupView (Header + StatItemView 行)。两栏排列 (模板里 Section 外层是横向的 VerticalGroup)
  function statistics(v, s) {
    const host = v.get(SCROLL + '/Viewport'), root = data.roots.InventoryScreen;
    const head = treeAt(root, CONTENT + '/Section/Header'), item = treeAt(root, CONTENT + '/Section/Item');
    if (!host || !head || !item) return;
    const scroll = document.createElement('div'); scroll.className = 'pc-grid-scroll'; scroll.dataset.pcScroll = 'overall-stats'; host.el.append(scroll);
    const inner = document.createElement('div'); inner.style.position = 'relative'; scroll.append(inner);
    const gap = 16, w = Math.floor((host.box.w - 16 - gap) / 2), HH = 44, IH = 34, PITCH = 35;
    const col = [0, 0];
    for (const [title, rows] of STAT_GROUPS) {
      const c = col[0] <= col[1] ? 0 : 1, x = c * (w + gap); let y = col[c];
      const [label, icon] = GROUP[title];
      const hv = mountPCUI(data, head, inner, { box: { x, y, w, h: HH }, configure(n, path) { sourceDefaults(n, data); if (n === head || path === head.name) n.active = true; if (path === head.name + '/Text') sourceText(n, label); if (path === head.name + '/Icon') for (const cc of n.comps || []) if (cc.type === 'Image') cc.sprite = icon; } });
      hv.root.dataset.statGroup = title; y += HH + 1;
      for (const [key, type] of rows) {
        const r = statRow(s, profile, key, type, { mapName: m => MAP_NAMES[m] || m });
        const row = mountPCUI(data, item, inner, { box: { x, y, w, h: IH }, configure(n, path) { sourceDefaults(n, data); if (n === item || path === item.name) n.active = true; if (path === item.name + '/Name') sourceText(n, data.locale?.[key] ?? LABELS[key] ?? key); if (path === item.name + '/Value') { sourceText(n, r.text); if (n.rect) n.rect.size[0] = 200; } } });   // 值列原 130 宽, 放不下「2026-12-21 02:51」
        row.root.dataset.stat = key; row.root.dataset.value = r.text; if (r.why) row.root.title = r.why; y += PITCH;
      }
      col[c] = y + 12;
    }
    inner.style.height = Math.max(col[0], col[1]) + 'px'; scroll.scrollTop = scrollTop;
  }
  if (data) render(); else loadPCCharacterUI().then(d => { data = d; render(); }).catch(e => { if (!closed) stage.textContent = '角色界面载入失败：' + e.message; });
  return { close: exit };
}
