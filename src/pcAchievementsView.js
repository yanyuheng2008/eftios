// pcAchievementsView.js - 角色界面「成就」页 (离线端 level44 InventoryScreen/InventoryAchievementsTab = EFT.UI.AchievementsScreen), 以及成就 / 转生两页共用的外壳。
// 左边人物、等级、简要战绩用原版节点 (和总览页同一套); 右边进度和列表按原版 RectTransform 的尺寸用网页排版 (achievements.css), 图都是离线端的。
// 原版「% 玩家」一列是联机数据, 本机没有, 换成稀有度; 排序还是原版那两个 (稀有度 / 达成时间)。隐藏成就照原版合成最后一行, 不列名字。
// 手机横屏整块缩小后字只有 5–6 px, 所以同一份 DOM 按真实像素另排 (和 mobileRaidPages.js 同一个例外)。
import { loadPCCharacterUI, setPCImage } from './pcSourceUI.js';
import { createPCViewport } from './pcViewport.js';
import { characterFrame, taskBar, sourceText } from './pcCharacterUI.js';
import { dashboard, spaced, pct, kdText } from './careerStats.js';
import { levelInfo } from './progression.js';
import { renderFigure } from './launcher.js';
import { playerParts } from './deploy.js';
import { settings } from './settings.js';
import { overlay } from './ui.js';
import { prestigeLevel, prestigeAsset } from './prestige.js';
import { RARITY, achievementList, achievementSummary, checkAchievements, iconNode } from './achievements.js';

export const node = (cls, text, tag = 'div') => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = text; return e; };
export const press = (cls, text, run) => { const b = node(cls, text, 'button'); b.type = 'button'; b.onclick = run; return b; };
export const phoneSize = () => innerHeight < 520 || innerWidth < 760;
const BEAR_LOGO = new URL('../assets/frontend/login/pc-ui/sprites/sharedassets47.assets_44.png', import.meta.url).href;
const PHONE_TABS = [['overall', '总览'], ['stash', '装备'], ['skills', '技能'], ['map', '地图'], ['tasks', '任务'], ['achievements', '成就'], ['prestige', '转生']];

// 外壳: tab 'achievements' | 'prestige'。fill(host, phone) 往页面里画内容; figure = 左边要不要人物。embed = 嵌在战局背包里 (raidPages.js)
export function openCharacterPage(tab, profile, save, onClose, { fill, configure = () => {}, after = () => {}, label, data: provided, onSettings, embed } = {}) {
  const outer = embed ? embed.host : overlay(true); outer.classList.add('pc-character'); if (!embed) outer.classList.add('pc-trading');
  let data = provided, closed = false, viewport = null, stage = null, phone = null;
  const go = embed ? embed.go : target => { if (target === 'settings' && onSettings) { onSettings(); return; } if (target !== tab) exit(target); };
  function exit(target = 'menu') {
    if (closed) return; closed = true; viewport?.close(); removeEventListener('resize', mode); if (embed) return;
    removeEventListener('keydown', key); save(); outer.classList.remove('pc-trading', 'pc-character'); overlay(false); onClose(target);
  }
  function key(e) { if (e.key === 'Escape' && document.getElementById('prefs')?.hidden !== false && !document.querySelector('.ob-screen')) { e.preventDefault(); exit(); } }
  function mode() {
    if (closed) return; const want = embed ? !!embed.mobile : phoneSize(); if (want === phone) return;
    phone = want; viewport?.close(); viewport = null; outer.replaceChildren(); stage = null;
    if (phone) { stage = node('ap-phone' + (embed ? ' in-raid' : '')); } else { stage = node('pc-stage', null, 'section'); }
    stage.setAttribute('role', 'dialog'); stage.setAttribute('aria-label', label); outer.append(stage);
    if (!phone) viewport = (embed?.viewport || createPCViewport)(outer, stage, render);
    render();
  }
  function render() {
    if (closed || !data || !stage) return;
    const scroll = [...stage.querySelectorAll('[data-keep-scroll]')].map(e => [e.dataset.keepScroll, e.scrollTop]); stage.replaceChildren();
    let host;
    if (phone) {
      if (!embed) {
        const head = node('ap-phone-head', null, 'nav'); head.setAttribute('aria-label', '角色页签');
        for (const [id, name] of PHONE_TABS) { const b = press('ap-tab', name, () => go(id)); b.setAttribute('aria-selected', String(id === tab)); b.dataset.pcCommand = 'character-' + id; head.append(b); }
        const back = press('ap-back', '返回', () => go('menu')); back.dataset.pcCommand = 'character-back'; head.append(back); stage.append(head);
      }
      host = node('ap-phone-body'); stage.append(host);
    } else {
      const panel = tab === 'prestige' ? 'InventoryPrestigeTab' : 'InventoryAchievementsTab', slot = tab === 'prestige' ? panel : panel + '/TasksPanel';
      const v = characterFrame(data, stage, viewport, tab, go, (n, p) => { if (p === panel) n.active = true; if (p === slot) { n.children = []; for (const c of n.comps || []) if (/LayoutGroup$/.test(c.type)) c.enabled = false; } configure(n, p); });
      host = v.get(slot).el; host.classList.add('ap-slot'); after(v);
      if (!embed) taskBar(data, stage, viewport, tab, go);
    }
    fill(host, phone, render);
    for (const [k, top] of scroll) { const e = stage.querySelector('[data-keep-scroll="' + k + '"]'); if (e) e.scrollTop = top; }
    stage.dataset.pcScreen = tab; stage.dataset.pcReady = 'true'; viewport?.update();
  }
  if (!embed) addEventListener('keydown', key); addEventListener('resize', mode);
  const start = () => { if (!closed) mode(); };
  if (data) start(); else loadPCCharacterUI().then(d => { data = d; start(); }).catch(e => { if (!closed) outer.append(node('ap-error', '角色界面载入失败：' + e.message)); });
  return { close: exit, render: () => render(), get phone() { return phone; } };
}

// ---- 左边人物 (PlayerModelWithStats)。场景里这一块是关着的, 里面几层的尺寸要布局组算, 这里直接铺满 ----
const PM = 'InventoryAchievementsTab/PlayerModelWithStats', CHAR = PM + '/CharacterPanel', MV = CHAR + '/PlayerModelView', LEVEL = CHAR + '/Level Panel';
const FULL = () => ({ anchorMin: [0, 0], anchorMax: [1, 1], pos: [0, 0], size: [0, 0], pivot: [.5, .5], scale: [1, 1] });
function figurePane(profile, data, { renderer, chars, items, redraw }) {
  let figure = null, wait = null;
  const canvas = () => {
    if (figure || wait || !renderer || !chars) return figure; const l = profile.loadout;
    wait = renderFigure(renderer, chars, playerParts(chars, l, false, null, profile.side), { W: 624, H: 967, yaw: -0.35, dist: 6.0, camY: 1.0, lookY: 0.95, weapon: l.guns[0], items }).then(c => { figure = c; redraw(); }).catch(e => console.warn('achievements figure', e));
    return figure;
  };
  const all = dashboard(profile.stats, 'overall'), info = levelInfo(profile.career.xp), level = prestigeLevel(profile);
  const text = { Raids: ['Raids Short', spaced(all.raids)], Kills: ['Kills Short', spaced(all.kills)], LeaveRate: ['Leave Rate Short', pct(all.leaveRate)], SurvivalRate: ['Survival Rate Short', pct(all.survivalRate)], KillsDeathsRate: ['Kills Death Rate Short', kdText(all.kd)], OnlineTime: ['Online Time Short', Math.floor(all.online / 3600)] };
  return {
    configure(n, p, d) {
      if (p === PM) for (const c of n.comps || []) if (/LayoutGroup$/.test(c.type)) c.enabled = false;
      if (p === CHAR) { n.rect = FULL(); n.active = true; }
      if (p === PM + '/ClothingPanel') n.active = false;
      for (const c of n.comps || []) if (p === MV && c.type === 'RawImage' && !c.sprite) c.enabled = false;
      if (p === MV + '/IconsContainer/PrestigeImageHolder') n.active = level > 0;
      if (p === MV + '/BottomField/NicknameAndKarma/AccountType') n.active = false;
      if (p === LEVEL + '/Level') sourceText(n, info.level);
      if (p === MV + '/BottomField/NicknameAndKarma/Label') sourceText(n, settings.nickname);
      if (p === MV + '/BottomField/Experience/ExpValue') sourceText(n, spaced(profile.career.xp));
      if (p === MV + '/BottomField/Experience/ExpIcon' && n.rect) n.rect.size = [44, 31];   // 场景里这一块关着, 图标尺寸是 0
      if (p === LEVEL + '/Stats' && n.rect) { n.rect.size[0] = 260; n.rect.pos[0] = -130; }
      if (p.startsWith(LEVEL + '/Stats/')) { const t = text[n.name], f = t && d.locale?.[t[0]]; if (t) sourceText(n, f ? f.replace('{0}', t[1]) : t[1]); if (n.rect?.anchorMin[0] === 0) n.rect.size[0] = 108; }
    },
    after(v) {
      const mv = v.get(MV), c = canvas();
      if (mv && c) { const img = document.createElement('canvas'); img.width = c.width; img.height = c.height; img.getContext('2d').drawImage(c, 0, 0); img.className = 'ap-figure'; mv.el.prepend(img); }
      if (profile.side === 'BEAR') setPCImage(v.get(MV + '/IconsContainer/SideImageHolder/SideImage'), BEAR_LOGO, 'BEAR');
      if (level) prestigeBadge(v.get(MV + '/IconsContainer/PrestigeImageHolder'), level);
    },
  };
}
// 人物旁边的转生图标 (原版 PrestigeImageHolder 156×140), 总览页也用
export function prestigeBadge(holder, level) {
  if (!holder || !level) return; holder.el.hidden = false; const img = new Image(); img.src = prestigeAsset('reward/level' + level + '.webp'); img.alt = '转生 ' + level + ' 级'; img.className = 'ap-badge'; img.draggable = false;
  holder.el.querySelectorAll('.ap-badge').forEach(e => e.remove()); for (const c of holder.el.children) c.hidden = true; holder.el.append(img); holder.el.title = '转生等级：' + level;
}

const stamp = t => { const d = new Date(t), p = n => String(n).padStart(2, '0'); return [d.getFullYear() + '.' + p(d.getMonth() + 1) + '.' + p(d.getDate()), p(d.getHours()) + ':' + p(d.getMinutes())]; };
export function openPCAchievements(profile, save, onClose, { renderer, chars, items, data, onSettings, embed } = {}) {
  checkAchievements(profile);
  let sort = 'date', dir = 1, open = null, page = null, pane = null;
  const setSort = k => { if (sort === k) dir = -dir; else { sort = k; dir = 1; } page.render(); };
  function rowView(r) {
    const { a } = r, row = node('ap-row r' + a.rarity + (r.at ? ' done' : r.reach ? '' : ' blocked')), main = node('ap-main'); row.dataset.achievement = a.id;
    const info = node('ap-info'); info.append(node('ap-name', a.name), node('ap-desc', a.desc));
    if (r.at || r.reach) { const bar = node('ap-bar'), fill = node('ap-fill'); fill.style.width = r.have / r.need * 100 + '%'; bar.append(fill, node('ap-count', r.have + '/' + r.need, 'span')); info.append(bar); }
    else info.append(node('ap-why', '暂时达不成 · ' + r.why));
    const date = node('ap-date'); if (r.at > 1) { const [d, t] = stamp(r.at); date.append(node('', d, 'b'), node('', t, 'span')); } else date.textContent = r.at ? '已达成' : '尚未达成';
    main.append(iconNode(a, !!r.at), info, node('ap-rarity', RARITY[a.rarity]), date); row.append(main);
    if (r.parts || r.note || r.rewards) {
      row.classList.add('more'); main.tabIndex = 0; main.setAttribute('role', 'button'); main.setAttribute('aria-expanded', String(open === a.id));
      const toggle = () => { open = open === a.id ? null : a.id; page.render(); }; main.onclick = toggle; main.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } };
      if (open === a.id) {
        const box = node('ap-parts'); if (r.parts || r.note) box.append(node('ap-parts-title', '目标')); if (r.note) box.append(node('ap-note-line', r.note));
        if (r.parts) { const list = node('ap-parts-list'); for (const x of r.parts) list.append(node(x.ok ? 'ok' : x.off ? 'off' : '', x.name + (x.off ? '（本作没有）' : ''), 'span')); box.append(list); }
        if (r.rewards) { box.append(node('ap-parts-title', '奖励')); const list = node('ap-parts-list'); for (const x of r.rewards) list.append(node('off', x + '（本作没有）', 'span')); box.append(list); }
        row.append(box);
      }
    }
    return row;
  }
  function fill(host, phone) {
    const s = achievementSummary(profile), percent = Math.round(s.got / s.total * 100);
    const top = node('ap-top'), left = node('ap-progress'), line = node('ap-upper'), words = node('ap-words');
    words.append(node('ap-title', '你的成就'), node('ap-sub', '已达成 ' + s.total + ' 个成就中的 ' + s.got + ' 个（' + percent + '%） · 本作现在能达成 ' + s.reachable + ' 个'));
    const now = node('ap-now'); now.append(node('', String(s.got).padStart(2, '0'), 'b'), node('', '/' + s.total, 'span')); line.append(words, now);
    const bar = node('ap-bar big'), f = node('ap-fill'); f.style.width = s.got / s.total * 100 + '%'; bar.append(f); left.append(line, bar);
    const by = node('ap-by'); RARITY.forEach((name, i) => by.append(node('r' + i, name + ' - ' + s.by[i], 'span'))); top.append(left, by);
    const part = node('ap-list'), head = node('ap-head');
    const label = (k, text) => { const b = press('ap-sort' + (sort === k ? ' on' + (dir < 0 ? ' up' : '') : ''), text, () => setSort(k)); b.dataset.apSort = k; b.setAttribute('aria-pressed', String(sort === k)); return b; };
    head.append(node('ap-head-main', '成就描述'), label('rarity', '稀有度'), label('date', '达成时间'));
    const scroll = node('ap-scroll'); scroll.dataset.keepScroll = 'achievements';
    let blocked = false;
    for (const r of achievementList(profile, sort, dir)) { if (!r.at && !r.reach && !blocked) { blocked = true; scroll.append(node('ap-split', '下面这些暂时达不成：本作没有对应的地图、首领、玩法或活动')); } scroll.append(rowView(r)); }
    if (s.hidden) { const h = node('ap-row hidden-row'), main = node('ap-main'), icon = node('ap-icon r0 plus', null, 'span'), info = node('ap-info'); icon.append(node('', '+' + s.hidden, 'b')); info.append(node('ap-name', '隐藏成就'), node('ap-desc', '剩余隐藏成就：' + s.hidden)); main.append(icon, info); h.append(main); scroll.append(h); }
    part.append(head, scroll); host.append(top, part); host.classList.add('ap-page'); if (phone) host.dataset.phone = '';
  }
  pane = figurePane(profile, data, { renderer, chars, items, redraw: () => { if (page && !page.phone) page.render(); } });
  let ui = data; const cfg = (n, p) => pane.configure(n, p, ui || {});
  page = { render() {}, phone: true };
  if (ui) page = openCharacterPage('achievements', profile, save, onClose, { fill, configure: cfg, after: v => pane.after(v), label: '成就', data: ui, onSettings, embed });
  else {   // 文案要用本地化表, 先读好布局再开
    let closed = false, late = null; page = { render() {}, phone: true, close() { closed = true; } };
    loadPCCharacterUI().then(d => { if (closed) return; ui = d; late = openCharacterPage('achievements', profile, save, onClose, { fill, configure: cfg, after: v => pane.after(v), label: '成就', data: d, onSettings, embed }); page = late; }).catch(e => console.error('achievements', e));
    return { close: t => late ? late.close(t) : (closed = true) };
  }
  return page;
}
