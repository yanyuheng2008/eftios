import { resultURL, resultJSON } from './resultAssets.js';
// resultView.js - 战局结束界面，照 PC 离线端 SessionEndUIScene (level50, EFT.UI.SessionEnd.SessionEndUI) 原样排版
//   (tools/export_result_ui.py 导出 → assets/frontend/result/pc-ui)。逆向结论和取舍: analysis/result_screen/REPORT.md
//   五页: 结局 SessionResultExitStatus → 击杀名单 SessionResultKillList → 战局统计 SessionResultStatistics
//         → 获得经验 SessionResultExperienceCount → 战局后治疗 HealthTreatmentScreen (只有 PMC)；结局页的「主菜单」直接跳过后面几页
//   前后的黑屏: 离开战局 1 秒压黑 (StartBlackScreenShow(1, 1))，结算出来 1 秒淡入 (FadeBlackScreen(1, −1), 0x3488fe0)
// 也负责死后黑屏上的面板 deathPanel (GameUIScene 的 Death Screen)，deathcam.js 用。
// 本作附加 (原版没有，照同一套样式放在统计 / 经验页的列表里): 击杀者详情、任务进度、奖励、技能升级、Fence 好感度。
import { adoptLayout, mount, loc, setText, stageIn, renderFigure, figureInto, bindPCButton, readable } from './launcher.js';
import { component, setPCImage } from './pcSourceUI.js';
import { closeMainMenu } from './mainMenu.js';
import { startMenuEnv, setMenuEnvMode } from './menuEnv.js';
import { playerParts, placeName, placeShot } from './deploy.js';
import { blackScreen } from './deathcam.js';
import { levelInfo } from './progression.js';
import { settings } from './settings.js';
import { spaced } from './careerStats.js';
import { healRows, healCost, applyHeal, regenSeconds, healCoef, HEAL, MAX } from './postRaidHeal.js';
import { vitals, vitalsMax } from './hideout.js';
import { ITEMS } from './items.js';
import { prestigeLevel, prestigeAsset } from './prestige.js';

const BASE = new URL('../assets/frontend/result/pc-ui/', import.meta.url), EFT = new URL('../assets/frontend/eft/', import.meta.url).href;
let dataPromise = null, places = null;
export const loadResultUI = () => dataPromise ??= resultJSON(new URL('layout.json', BASE)).then(d => {
  adoptLayout(d, BASE);
  for (const s of Object.values(d.sprites)) {
    const local = resultURL(s.image);
    if (local === s.image) throw Error('结算图片没有备齐，请重新联网。');
    s.image = local;
  }
  return d;
}).catch(e => { dataPromise = null; throw e; });
const loadPlaces = () => places ??= resultJSON(EFT + 'loc/locations.json').then(d => d.locations || d).catch(() => (places = null, []));

// 原版五种撤离状态；color = 状态条底色、icon / glow = SessionResultPanel 的贴图、exp = 经验页的标题键
export const STATUS = {
  survived: { node: 'Status Survived', key: 'Survived', exp: 'ExpBonusSurvived', color: [.573, .871, 0, .6], icon: 'exit_status_survived', glow: 'status_green_glow' },
  runs: { node: 'Status Runner', key: 'Ran Through', exp: 'ExpBonusRunner', color: [.871, .871, .871, .6], icon: 'exit_status_runner', glow: 'status_grey_glow', warn: 'Attention! You’ve completed the raid way too early.' },
  kia: { node: 'Status Killed', key: 'Killed in Action', exp: 'ExpBonusKilled', color: [.8, 0, 0, .6], icon: 'exit_status_killed', glow: 'status_orange_red', warn: 'Attention! All items, brought by you into the raid or found in it, have been lost.' },
  mia: { node: 'Status Missing', key: 'Missed in Action', exp: 'ExpBonusMissingInAction', color: [.8, 0, 0, .6], icon: 'exit_status_missing', glow: 'status_orange_red', warn: 'Attention! All items, brought by you into the raid or found in it, have been lost.' },
  left: { node: 'Status Left', key: 'Left the Action', exp: 'ExpBonusLeft', color: [.914, .278, 0, .6], icon: 'exit_status_left', glow: 'status_orange_glow', warn: 'Attention! You’ve left the raid and lost everything you brought or found in it.' },
};
const PART_KEY = { head: 'Head', thorax: 'Chest', stomach: 'Stomach', larm: 'LeftArm', rarm: 'RightArm', lleg: 'LeftLeg', rleg: 'RightLeg' };
const two = n => String(n).padStart(2, '0');
export const mmss = s => { const t = Math.max(0, Math.floor(s || 0)); return two(Math.floor(t / 60)) + ':' + two(t % 60); };
export const hms = s => { const t = Math.max(0, Math.floor(s || 0)); return two(Math.floor(t / 3600)) + ':' + two(Math.floor(t / 60) % 60) + ':' + two(t % 60); };
const longTime = s => { const t = Math.max(0, Math.ceil(s || 0)); return Math.floor(t / 3600) + ':' + two(Math.floor(t / 60) % 60) + ':' + two(t % 60); };
const weaponName = id => { const d = ITEMS[id]; return d ? d.short || d.name : id || ''; };
// 界面自带的文字表 (layout.json) 里没有的几种死因, 照离线端中文 (ch.json DamageType_*)
const CAUSES = { GrenadeFragment: '破片', Explosion: '爆炸', Landmine: '地雷', Sniper: '狙击手', Trap: '陷阱', Barbed: '铁丝', Flame: '火焰' };   // Trap: 迷宫的陷阱 (labyrinth.js); 离线端按环境伤害报, 这个词是本作加的
export const causeText = (d, type) => CAUSES[type] || loc(d, 'DamageType_' + (type || 'Undefined'));
export const PAGES = { exit: 'Session Result Exit Status', kills: 'Session Result Kill List', stats: 'Session Result Statistics', exp: 'Session Result Experience Count', heal: 'Session Result Health Treatment' };
const SIDES = { Head: 'head', Chest: 'thorax', Stomach: 'stomach', 'Left Arm': 'larm', 'Right Arm': 'rarm', 'Left Leg': 'lleg', 'Right Leg': 'rleg' };
export const pagesFor = scav => scav ? ['exit', 'kills', 'stats', 'exp'] : ['exit', 'kills', 'stats', 'exp', 'heal'];
// 经验页底部「结算」一行的算式: (局内经验 + 固定奖励) × 系数 = 实得 (原版样例 5825 / 3 = 1942)。exp = progression.settleCareer 的返回
export function expFormula(career) {
  const base = Math.round(career.action || 0), { bonus = 0, mult = 1, extra = 1 } = career.match || {}, r2 = v => Math.round(v * 100) / 100;
  if (!base && !bonus) return spaced(career.earned);
  return (bonus ? `(${spaced(base)} + ${bonus})` : spaced(base)) + ` × ${r2(mult)}` + (extra > 1.0005 ? ` × ${r2(extra)}` : '') + ` = ${spaced(career.earned)}`;   // extra: 藏身处的经验加成
}

// 画布: 和其它 PC 界面一样按 1920×1080 缩放；窄屏 (iPad 4:3) 按 1440×1080、手机横屏按 720 高 —— 原版字号在小屏上看不清，这是移动端适配
export function canvasSize(w, h) {
  const scale = h <= 500 ? Math.min(w / 1440, h / 720) : Math.min(w / 1440, h / 1080);
  return { scale, width: w / scale, height: h / scale };
}
function viewportOf(outer, stage, onLayout) {
  const v = { width: 1920, height: 1080, close: () => ro.disconnect() };
  const fit = () => {
    const cs = getComputedStyle(outer), l = parseFloat(cs.paddingLeft) || 0, t = parseFloat(cs.paddingTop) || 0;
    const c = canvasSize(Math.max(1, outer.clientWidth - l - (parseFloat(cs.paddingRight) || 0)), Math.max(1, outer.clientHeight - t - (parseFloat(cs.paddingBottom) || 0)));
    const changed = Math.abs(c.width - v.width) > .5 || Math.abs(c.height - v.height) > .5; v.width = c.width; v.height = c.height;
    Object.assign(stage.style, { width: c.width + 'px', height: c.height + 'px', transform: `translate(${l}px,${t}px) scale(${c.scale})` });
    stage.dataset.scale = c.scale; return changed;
  };
  const ro = new ResizeObserver(() => { if (fit()) onLayout(); }); fit(); ro.observe(outer); return v;
}

const clone = n => structuredClone(n), child = (n, name) => n.children?.find(c => c.name === name);
const deep = (n, path) => path.split('/').reduce((a, k) => a && child(a, k), n);
const LE = (n, w, h) => { let c = component(n, 'LayoutElement'); if (!c) n.comps.push(c = { type: 'LayoutElement', enabled: true, ignore: 0, min: [-1, -1], preferred: [-1, -1], flexible: [-1, -1] }); if (w != null) { c.preferred[0] = w; c.min[0] = Math.min(c.min[0], w); } if (h != null) c.preferred[1] = h; };
const paint = (n, sprite, color) => { const c = component(n, 'Image'); if (c) { if (sprite !== undefined) c.sprite = sprite; if (color) c.color = color.slice(); } };
const hide = n => { if (n) n.active = false; };
// 每页 / 面板都要做的调整: 光晕 (Glow) 原版排在兄弟节点最后，网页里照画会把黑字盖住，挪到最前；内容自适应的文字框按实际字宽算
function common(n, q, vp) {
  if (n.children?.some(c => c.name === 'Glow')) n.children.sort((a, b) => (b.name === 'Glow') - (a.name === 'Glow'));
  if (/^Warning Panel\/(Text|Info Text)$/.test(q)) n.rect.size = [0, 0];
  if (q === '') { if (n.rect.size[0] === 1920) n.rect.size[0] = Math.min(1920, vp.width); return; }
  if (q === 'Subcaption') n.rect.pos[1] -= 7;   // 中文字形比原版的 Bender 高，标题和副标题会叠在一起
  if (q === 'Banner') n.rect.pos[1] -= 16;
  if (q === 'PlayerModelView' && vp.height <= 720) { n.rect.pos[1] = 161; n.rect.size[1] = -368; }   // 手机: 人物整个放进屏幕，不裁头
  if (vp.height <= 720 && (q === 'ButtonsPanel' || q === 'ScreenDefaultButtons')) { n.rect.scale = [1.25, 1.25]; n.rect.pos[1] = 18; }   // 手机: 按钮放大到能点准
}
// 小屏上低于 min 个屏幕像素的字抬到 min
function minFont(v, scale, min = 8.5) { for (const h of v.map.values()) if (h.text) { const f = parseFloat(h.text.style.fontSize) || 0; if (f && f * scale < min) h.text.style.fontSize = min / scale + 'px'; } }
const byName = d => d.byName ??= Object.fromEntries(Object.entries(d.sprites).map(([k, v]) => [v.name, k]));
const rankURL = lv => resultURL(EFT + 'rank' + Math.min(75, Math.max(5, Math.ceil(lv / 5) * 5)) + '.png');

// 列表: 原版的 ScrollRect + 自画滚动条 → 视口自己滚，滑块跟着走
function bindScroll(v, view, bar) {
  const port = v.get(view + '/Viewport') || v.get(view), sb = v.get(bar), handle = v.get(bar + '/Sliding Area/Handle'); if (!port) return;
  port.el.classList.add('rs-scroll'); const el = port.el;
  const sync = () => { const max = el.scrollHeight - el.clientHeight; if (sb) sb.el.hidden = max <= 1; if (handle && max > 1) { const k = el.clientHeight / el.scrollHeight; Object.assign(handle.el.style, { top: el.scrollTop / el.scrollHeight * 100 + '%', height: k * 100 + '%' }); } };
  el.onscroll = sync; sync();
}

// ---------------- 死后黑屏上的面板 (Death Screen) ----------------
export async function deathPanel({ status = 'kia', seconds = 0, name = settings.nickname }) {
  const d = await loadResultUI(), host = document.createElement('section'); host.id = 'deathpanel'; host.className = 'ln'; document.body.append(host);
  const stage = stageIn(host, '死亡'); let vp; const S = STATUS[status];
  const render = () => { stage.replaceChildren(); mount(d, 'Death Screen', stage, vp, (n, p) => {
    common(n, p, vp);
    if (p === 'Info Panel/Name') setText(n, name); if (p === 'Info Panel/Time') setText(n, mmss(seconds));
    if (/^Info Panel\/Status \w+$/.test(p)) n.active = n.name === S.node;
  }); };
  vp = viewportOf(host, stage, render); render(); host.style.opacity = 0;
  return { set opacity(v) { host.style.opacity = v; }, remove() { vp.close(); host.remove(); } };
}

// ---------------- 结算 ----------------
// ctx: { renderer, chars, items, status, result (Raid.onEnd), career (settleCareer 的返回), scav, profile, tally, notes[], loot (文字), money, mapName, save(), table (整理台有东西) }
// 返回 'menu' | 'stash' (Scav 带回来的东西仓库放不下 → 去整理台，对应原版 Scav 局后的物品转移界面)
export async function openResult(host, ctx) {
  const { status, result: r, career, scav, profile: p, tally } = ctx, S = STATUS[status], pages = pagesFor(scav);
  await blackScreen.to(1, blackScreen.el.hidden ? 1 : 0);   // 撤离 / 失踪: 最后一帧画面 1 秒压黑；阵亡时已经是黑的
  closeMainMenu(); host.classList.remove('lobby'); host.classList.add('front', 'ln', 'mm', 'rs'); host.replaceChildren();
  for (const s of document.querySelectorAll('.screen')) s.classList.toggle('show', s === host);
  const box = document.createElement('div'); box.className = 'mm-shell'; host.append(box);
  const stage = stageIn(box, '战局结束'); setMenuEnvMode('side'); startMenuEnv(ctx.renderer, host).then(ok => host.classList.toggle('mm-flat', !ok));
  let page = 'exit', viewport = null, fig = null, closed = false, chosen = null, ask = null, finish;
  const done = new Promise(res => { finish = res; });
  let d, list; try { [d, list] = await Promise.all([loadResultUI(), loadPlaces()]); } catch (e) { console.error(e); return fallback(host, S, ctx, e); }
  const place = list.find(x => x.map === ctx.mapName) || { name: placeName(ctx.mapName), banner: placeShot(ctx.mapName)?.split('/').pop() }, N = byName(d), c = scav ? p.career.scav : p.career, xp = levelInfo(c.xp), oldXP = Math.max(0, c.xp - career.earned);
  const parts = scav ? ctx.chars?.playerParts?.(r.loadout, null, r.look) : ctx.chars && playerParts(ctx.chars, r.loadout, false, null, p.side);
  if (parts?.length && ctx.renderer) renderFigure(ctx.renderer, ctx.chars, parts, { W: 458, H: 812, yaw: -.12, dist: 5.7, camY: 1.15, lookY: 1.15, weapon: r.loadout.guns[0], items: ctx.items }).then(f => { fig = f; if (!closed && page === 'exit') render(); }).catch(e => console.warn('result figure', e));

  const leave = to => { if (closed) return; closed = true; viewport.close(); removeEventListener('keydown', key, true); host.classList.remove('rs'); finish(to); };
  const last = () => leave(ctx.table ? 'stash' : 'menu');
  const go = k => { const i = pages.indexOf(page) + k; if (ask) return; if (i >= pages.length) return last(); if (i < 0) return; page = pages[i]; chosen = null; render(); };
  // 原版: 伤势重又没治就要回主菜单时先问一句 (HealthTreatment/SkipHealthTreatmentDialogue)。「生命值很低」的门槛没查到，按总生命一半
  const toMenu = () => {
    if (!scav && healRows(p).some(x => x.id === 'health' && x.cur < x.max / 2)) { ask = loc(d, 'HealthTreatment/SkipHealthTreatmentDialogue').replace(/\\n/g, '\n').replace(/<[^>]+>/g, ''); return render(); }
    last();
  };
  const key = e => {
    if (closed || !host.classList.contains('show') || !document.getElementById('prefs')?.hidden) return;
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (ask) last(); else go(1); } else if (e.key === 'Escape') { e.stopPropagation(); if (ask) { ask = null; render(); } else go(-1); }
  };
  addEventListener('keydown', key, true);

  // --- 各页: 配置树 (挂载前) + 挂载后处理 ---
  const texts = map => (n, q) => { if (q in map) setText(n, map[q]); };
  const section = (tpl, title, icon, value, rows, itemName = 'Item') => {
    const s = clone(tpl), head = child(s, 'Header'), item = child(s, itemName); s.active = true; head.active = true;
    const t = child(head, 'Text'); t.comps = t.comps.filter(x => x.type !== 'LocalizedText'); setText(t, title); t.rect.size[0] = -44;
    const ic = child(head, 'Icon'); if (icon && N[icon]) paint(ic, N[icon]); else hide(ic);
    const hv = child(head, 'Value') || child(head, 'ExpIcon'); if (hv) { hv.active = value != null; if (value != null) setText(child(hv, 'Text'), value); }
    s.children = [head, ...rows.map(([name, val, o = {}]) => {
      const it = clone(item); it.active = true; const nm = child(it, 'Name'); nm.comps = nm.comps.filter(x => x.type !== 'LocalizedText'); setText(nm, name);
      const vv = child(it, 'Value'), vt = child(vv, 'Text'); setText(vt || vv, val ?? '');
      if (vt && o.plain) paint(vv, null, [1, 1, 1, 0]);   // 不是经验的行不画经验图标
      if (val == null || val === '') { nm.rect.size[0] = -60; hide(vv); }
      if (o.id) it.name = o.id; return it;
    })]; return s;
  };
  const H = () => viewport.height, W = () => viewport.width;
  const cause = r.death, by = cause?.by || null;
  const faction = x => x.boss ? loc(d, 'ScavRole/Boss') : x.side === 'SCAV' ? 'Scav' : x.side;
  const VIEW = {
    exit: {
      tree(n, q) {
        // 离线端这里写死「提前撤离」(EARLY TERMINATION，没有脚本引用它，五种结局都显示)；阵亡 / 失踪 / 正常撤离时说不通，只在真的提前离开时显示
        if (q === 'Subcaption') n.active = status === 'runs' || status === 'left';
        if (/^StatusLine\/Status \w+$/.test(q)) n.active = n.name === S.node;
        if (q === `StatusLine/${S.node}/Text`) setText(n, loc(d, S.key).replace(/\.$/, ''));
        if (q === `StatusLine/${S.node}/Icon`) paint(n, N[S.icon]); if (q === `StatusLine/${S.node}/Glow`) paint(n, N[S.glow]);
        texts({ 'StatusLine/Time Panel/Time/Text': mmss(r.survivedSec), 'Level Panel/Level': two(xp.level), 'Experience Panel/Experience': spaced(career.earned) })(n, q);
        if (n.name === 'AccountType') n.active = false;   // 账号类型是联机账号的
        if (n.name === 'PrestigeLevel') n.active = !scav && prestigeLevel(p) > 0 && q.startsWith('Player Name Panels/Your Name Panel');   // 转生图标 (29×27), 图在 after 里换成对应等级
        if (q === 'Player Name Panels/Killer Name Panel') n.active = !!by;
        if (q === 'Player Name Panels/Killer Name Panel/Name Panel/Name') setText(n, by?.name || '');
        if (q === 'Player Name Panels/Your Name Panel/Name Panel/Name') setText(n, settings.nickname);
        if (q === 'Player Name Panels/Your Name Panel/Name Panel/BodyPart') { n.active = status === 'kia'; const w = cause?.type === 'Bullet' || cause?.type === 'Melee' ? loc(d, PART_KEY[by?.part] || 'Chest') : causeText(d, cause?.type); setText(n, `(${w})`); }
        if (q === 'Warning Panel') { n.active = !!S.warn; }
        if (q === 'Warning Panel/Text') setText(n, S.warn ? loc(d, S.warn) : '');
        if (q === 'Warning Panel/Info Text') { n.active = status === 'left'; setText(n, loc(d, 'When you leave the raid you don’t get anything and also receive Left the Action exit status.')); }
      },
      after(v) { if (!scav && prestigeLevel(p)) setPCImage(v.get('Player Name Panels/Your Name Panel/Name Panel/PrestigeLevel'), resultURL(prestigeAsset('reward/level' + prestigeLevel(p) + '_s.webp')), '转生 ' + prestigeLevel(p) + ' 级'); figureInto(v.get('PlayerModelView'), fig, d, false); setPCImage(v.get('Level Panel/Level Icon'), rankURL(xp.level)); button(v, 'ButtonsPanel/MainMenuButton', 'result-menu', toMenu); },
      next: 'ButtonsPanel/NextButton',
    },
    kills: {
      tree(n, q) {
        if (q === 'Panel/UpperPanel/Player') LE(n, 328);
        if (q === 'Panel/Scroll View') LE(n, null, H() - 430 - 58);
        if (q === 'Panel/NoKills') n.active = !tally?.victims.length;
        if (q === 'Panel/Scroll View/Viewport/KillList') {
          const tpl = n.children[0];
          n.children = (tally?.victims || []).map((k, i) => {
            const x = clone(tpl), T = { Number: i + 1, Location: place?.name || ctx.mapName, Timestamp: hms(k.time), Player: k.name, LVL: k.level || '-', Faction: faction(k), Status: `${loc(d, 'Killed')} (${[weaponName(k.weapon), loc(d, PART_KEY[k.part] || 'Chest'), (Math.round(k.dist * 10) / 10) + 'm'].filter(Boolean).join(', ')})` };
            x.active = true; x.name = 'Victim ' + (i + 1); for (const cc of x.children) if (cc.name in T) setText(cc, T[cc.name]); LE(child(x, 'Player'), 328); return x;
          });
        }
      },
      after(v) { bindScroll(v, 'Panel/Scroll View', 'Panel/Scroll View/Scrollbar'); },
    },
    stats: {
      tree(n, q) {
        if (q === 'Location Name Panel/Name') setText(n, place?.name || ctx.mapName);
        if (q === 'Location Name Panel/Name/Icon') n.active = false;
        if (q === 'Scroll View/Viewport/Content') {
          const L = r.log || {}, K = tally?.kills || {}, tpl = n.children[0], t = k => loc(d, k), out = [];
          if (by || cause) out.push(section(tpl, by ? t('Killed by') : t('Killed in Action'), 'icon_killings', null, [
            by && [t('PLAYERKILLLIST'), by.name + (by.level ? ` · Lv.${by.level}` : ''), { id: 'killer-name' }], by && [t('FACTION'), faction(by), { id: 'killer-side' }], by?.weapon && ['武器', by.weapon, { id: 'killer-weapon' }],
            ['死因', causeText(d, cause.type), { id: 'killer-cause' }], by?.part && ['命中部位', t(PART_KEY[by.part]), { id: 'killer-part' }], by && ['距离', (Math.round(by.dist * 10) / 10) + ' m', { id: 'killer-dist' }]].filter(Boolean)));
          const kills = [['Kills', r.kills], ['savageKills', K.savageKills], ['usecKills', K.usecKills], ['bearKills', K.bearKills], ['headshots', K.headshots], ['longshots', K.longshots]].filter((x, i) => !i || x[1]).map(([k, x]) => [t(k), spaced(x)]);
          if (L.shots) kills.push([t('ammoUsed'), spaced(L.shots)], [t('hitCount'), spaced(L.hits)], [t('overallAccr'), Math.round(L.hits / L.shots * 1000) / 10 + '%']);
          if (tally?.longest) kills.push([t('longshotDist'), Math.round(tally.longest) + ' m']);
          out.push(section(tpl, t('BattleCategory'), 'icon_killings', null, kills));
          out.push(section(tpl, t('Health and physical conditions'), 'icon_health', null, [[t('kmTraveled'), ((L.distance || 0) / 1000).toFixed(2)], ['受到伤害', spaced(L.hurt)], [t('hpHealed'), spaced(L.healed)]]));
          out.push(section(tpl, t('LOOT'), null, null, [[t('placesLooted'), spaced(L.searches)], ['找到的物品', spaced(L.found)], ...(ctx.money ? [['奖励', '₽ ' + spaced(ctx.money), { id: 'reward' }]] : []), ...(ctx.loot ? [[ctx.loot, null, { id: 'loot-note' }]] : [])]));
          if (ctx.notes?.length) out.push(section(tpl, '任务进度', null, null, ctx.notes.map((x, i) => [x, null, { id: 'quest-' + i }])));
          n.children = out;
        }
      },
      after(v) { if (place?.banner) setPCImage(v.get('Banner'), resultURL(EFT + 'loc/' + place.banner + '.jpg')); bindScroll(v, 'Scroll View', 'Scroll View/Scrollbar'); for (const h of v.map.values()) if (/^(quest-|loot-note)/.test(h.source.name)) h.el.classList.add('rs-note'); },
    },
    exp: {
      tree(n, q) {
        const span = xp.next == null ? 1 : xp.next - xp.base, up = levelInfo(oldXP).level < xp.level, a = up ? 0 : Math.max(0, Math.min(1, (oldXP - xp.base) / span)), b = xp.next == null ? 1 : Math.min(1, (c.xp - xp.base) / span);
        const bar = 'Progress Panel/Bar/';
        texts({ 'Progress Panel/Current Level Panel/Level': two(xp.level), 'Progress Panel/Next Level Panel/Level': two(xp.level + 1), 'Progress Panel/Current Text': loc(d, 'current:') + ' ' + spaced(c.xp), 'Progress Panel/Remaining Text': loc(d, 'remaining:') + ' ' + (xp.next == null ? '-' : spaced(xp.next - c.xp)), [bar + 'New Glow/Experience']: '+' + spaced(career.earned), 'NewExpPanel/ExpCount/TotalCount/Experience': spaced(career.earned) })(n, q);
        if (q === 'Progress Panel/Current Text' || q === 'Progress Panel/Remaining Text') n.comps = n.comps.filter(x => x.type !== 'LocalizedText');
        if (q === 'Progress Panel/Next Level Panel') n.active = xp.next != null;
        if (q === bar + 'Base Fill') n.rect.anchorMax[0] = a; if (q === bar + 'New Fill') { n.rect.anchorMin[0] = a; n.rect.anchorMax[0] = Math.max(a, b); } if (q === bar + 'New Glow') { n.rect.anchorMin[0] = n.rect.anchorMax[0] = b; n.rect.size[0] = Math.max(0, Math.min(34.5, (b - a) * (W() - 736))); }
        if (q === 'NewExpPanel/ExpSections') n.rect.size[1] = Math.max(120, H() - 470 - 20 - 10 - 104);
        const P = 'NewExpPanel/ExpCount/Bonus Panel';
        if (q === P) paint(n, undefined, S.color);
        if (q === P + '/Icon') paint(n, N[S.icon]); if (q === P + '/Glow') paint(n, N[S.glow]);
        texts({ [P + '/Caption']: loc(d, S.exp), [P + '/Value']: expFormula(career) })(n, q);
        if (q === 'NewExpPanel/ExpSections/Viewport/Content') {
          const tpl = n.children[0], E = career.exp || {}, t = k => loc(d, k), out = [];
          // 分组和条目名 = 离线端经验页的 Stats* 键: 战斗经验 (歼灭 / 爆头奖励 / 连胜奖励)、掠夺经验、治疗经验；行走的经验本作自己加的，归探索经验
          const walk = Math.round((career.action || 0) - (E.kill || 0) - (E.loot || 0) - (E.heal || 0));
          for (const [title, icon, total, rows] of [['StatsCombatExperience', 'icon_killings', E.kill, [['StatsElimination', E.killBase], ['StatsHeadshot', E.killHead], ['StatsStreak', E.killStreak]]], ['StatsLooting', null, E.loot, [['StatsItems', E.loot]]], ['StatsTreatment', 'icon_health', E.heal, [['StatsHealed', E.heal]]], ['StatsExploring', null, walk, [['kmTraveled', walk]]]])
            if (total > 0) out.push(section(tpl, t(title), icon, spaced(total), rows.filter(x => x[1] > 0).map(([k, v]) => [t(k), spaced(v), { id: k }])));
          if (career.raised?.length) out.push(section(tpl, t('SKILLS'), null, null, career.raised.map((x, i) => [ctx.skillName(x), '升级', { plain: true, id: 'skill-' + i }])));
          if (career.standing) out.push(section(tpl, 'Fence', null, null, [['Fence 好感度', (career.standing > 0 ? '+' : '') + (career.standing / 100).toFixed(2), { plain: true, id: 'fence' }]]));
          n.children = out;
        }
      },
      after(v) {
        setPCImage(v.get('Progress Panel/Current Level Panel/Level Icon'), rankURL(xp.level)); setPCImage(v.get('Progress Panel/Next Level Panel/Level Icon'), rankURL(xp.level + 1));
        bindScroll(v, 'NewExpPanel/ExpSections', 'NewExpPanel/ExpSections/Scrollbar'); v.get('Progress Panel/Bar/New Fill')?.el.classList.add('rs-grow');
      },
    },
    heal: {
      tree(n, q) {
        const w = W() - 190, h = H() - 175, left = (w - 40) * 100 / 270, right = w - 40 - left, inner = right - 10, F = 'HealthTreatmentService/Content/', T = F + 'HealthTreatmentPanel/', rows = healRows(p, chosen), none = !healRows(p).length, tl = h - 35 - 21 - 81 - 60 - 50;
        if (q === F + 'PlayerConditionPanel') LE(n, left, h); if (q === F + 'PlayerConditionPanel/Health') LE(n, left, h - 35); if (q === F + 'HealthTreatmentPanel') LE(n, right, h);
        if (q === T + 'Header') LE(n, right, 81); if (q === T + 'Header/Note') { LE(n, right - 60, 67); setText(n, healCoef(p) ? loc(d, 'UI/HealthTreatmentScreen_Description') : loc(d, 'UI/HealthTreatmentScreen_TrialDescription').replace(/<[^>]+>/g, '').replace('{0}', HEAL.trialLevel).replace('{1}', HEAL.trialRaids).trim()); }
        if (q === T + 'DamageList') { n.active = !none; LE(n, right, tl); } if (q === T + 'NothingToHealMessage') { n.active = none; LE(n, right, tl); }
        if (q === T + 'Buttons') { n.active = !none; LE(n, right, 50); }
        if (q === T + 'DamageList/Header') LE(n, inner, 55); if (q === T + 'DamageList/Content') LE(n, inner, tl - 10 - 110 - 20); if (q === T + 'DamageList/Content/Scroll View') LE(n, inner - 25, tl - 140); if (q === T + 'DamageList/Content/Vertical Scrollbar') LE(n, 10, tl - 140);
        if (q === T + 'DamageList/Header/SelectAll/Button/Text') setText(n, loc(d, chosen.size === rows.length ? 'UI/HealthTreatmentScreen_TreatNone' : 'UI/HealthTreatmentScreen_TreatAll'));
        if (q === T + 'DamageList/TotalCost') LE(n, inner, 55);
        const slim = inner < 900, mid = slim ? 210 : 260, side = (inner - 45 - mid) / 2; if (q === T + 'DamageList/TotalCost/RegenTime') LE(n, side); if (q === T + 'DamageList/TotalCost/CashTotal') LE(n, mid); if (q === T + 'DamageList/TotalCost/CashNeeded') LE(n, side); if (slim && q === T + 'DamageList/TotalCost/RegenTime/TimeIcon') n.active = false;
        if (slim && q === T + 'DamageList/TotalCost/CashNeeded/TotalSum') n.comps.find(x => x.text !== undefined).size = 30; if (slim && q === T + 'Buttons/ApplyButton') n.rect.pos[0] += 150;
        const cost = healCost(p, chosen);
        texts({ [T + 'DamageList/TotalCost/RegenTime/Timer']: longTime(regenSeconds(p, chosen)), [T + 'DamageList/TotalCost/CashTotal/CashInStash']: spaced(p.money), [T + 'DamageList/TotalCost/CashNeeded/TotalSum']: spaced(cost) })(n, q);
        if (q === T + 'DamageList/Content/Scroll View/Content') {
          const [fac, eff] = n.children, col = (inner - 25 - 40 - 20 - 32 - 30 - 110) / 2;
          n.children = rows.map(x => {
            const y = clone(x.parts ? eff : fac), on = chosen.has(x.id); y.active = true; y.name = 'heal-' + x.id; LE(y, inner - 30, 65);
            paint(y, null, [0, 0, 0, 0]); child(y, 'Highlight').active = on; deep(y, 'Checkbox/Checkmark').active = on;
            setText(child(y, 'FactorName'), loc(d, 'UI/HealthTreatmentName_' + x.key)); setText(child(y, 'ActionName'), loc(d, 'UI/HealthTreatmentAction_' + x.key)); setText(child(y, 'Cost'), spaced(x.cost)); LE(child(y, 'ActionName'), col);
            if (x.parts) { const l = child(y, 'EffectsList'); LE(l, col + 42); const t = clone(child(y, 'ActionName')); t.name = 'Parts'; setText(t, x.parts.map(k => loc(d, PART_KEY[k])).join('、')); const tx = t.comps.find(cc => cc.text !== undefined); tx.alignH = 4; LE(t, col + 42); l.children = [t]; }
            else { const vv = child(y, 'Value'); setText(vv, `${x.cur}/${x.max}`); LE(vv, col); paint(child(y, 'Image'), N[{ health: 'health_icon', energy: 'health_icon_energy', hydration: 'health_icon_hydration' }[x.id]]); }
            return y;
          });
        }
        // 左边的人体 (InventoryScreenHealthPanel)
        const B = F + 'PlayerConditionPanel/Health/Health Panel/', V = vitals(p), VM = vitalsMax(p);
        if (q === B.slice(0, -1)) Object.assign(n.rect, { anchorMin: [.5, 1], anchorMax: [.5, 1], pivot: [.5, 1], pos: [0, 0], size: [626, 870] });
        const small = h - 35 < 700, lift = small ? 90 : 0; if (q === B + 'Parameters') n.rect.pos[1] += lift;
        const f = k => Math.max(0, Math.min(1, (V.hp[k] ?? MAX[k]) / MAX[k])), IMG = { HeadImage: 'head', ChestImage: 'thorax', StomachImage: 'stomach', LeftHandImage: 'larm', RightHandImage: 'rarm', LeftLegImage: 'lleg', RightLegImage: 'rleg' };
        if (IMG[n.name]) { const k = f(IMG[n.name]); paint(n, undefined, k <= 0 ? [.12, .1, .1, .95] : [1, 0, 0, (1 - k) * .8]); }
        const own = SIDES[q.slice(B.length).split('/')[0]];
        if (own && q.startsWith(B)) { if (n.name === 'ProgressBarImage') { const k = f(own); paint(n, undefined, [Math.min(1, 2 - 2 * k), Math.min(1, 2 * k), 0, 1]); } if (n.name === 'Value') setText(n, `${Math.round(V.hp[own] ?? MAX[own])}/${MAX[own]}`); if (n.name === 'Broken') n.active = f(own) <= 0; }
        const node = SIDES[n.name];
        if (node && component(n, 'BodyPartView')) n.active = true;
        if (['EffectsPanel', 'DamagePanel', 'BackGlowImage', 'NonTreatedDamage', 'LethalDamege'].includes(n.name) || /\/(Temperature|Poisoning|Radiation|Blood Pressure)$/.test(q) || /\/Buff(Pane)?$/.test(q)) n.active = false;
        if (q.startsWith(B) && /\/(Current|Max)$/.test(q)) {
          const which = q.includes('/Overall Health/') ? [Object.keys(MAX).reduce((s, k) => s + (V.hp[k] ?? MAX[k]), 0), 440] : q.includes('/Hydration/') ? [V.hydration, VM.hydration] : q.includes('/Energy/') ? [V.energy, VM.energy] : null;
          if (which) setText(n, n.name === 'Max' ? '/' + Math.round(which[1]) : String(Math.round(which[0])));
        }
      },
      after(v) {
        const F = 'HealthTreatmentService/Content/', T = F + 'HealthTreatmentPanel/', h = H() - 210, B = F + 'PlayerConditionPanel/Health/Health Panel', V = vitals(p), small = h < 700, left = (W() - 230) * 100 / 270, k = Math.min(1, left / 626, small ? h / 680 : h / 870);
        const hp = v.get(B); if (hp) { hp.el.style.transformOrigin = '50% 0'; hp.el.style.transform = `translateY(${small ? -100 * k : 0}px) scale(${k})`; hp.el.parentElement.style.overflow = 'hidden'; }
        for (const [name, part] of Object.entries(SIDES)) { const g = v.get(`${B}/${name}/ProgressBarImage`)?.el.querySelector(':scope > .pc-graphic'); if (g) g.style.clipPath = `inset(0 ${(1 - Math.max(0, Math.min(1, (V.hp[part] ?? MAX[part]) / MAX[part]))) * 100}% 0 0)`; }
        if (small) for (const h of v.map.values()) if (h.text && h.source._path.includes('/Health Panel/')) h.text.style.fontSize = Math.max(parseFloat(h.text.style.fontSize), 8 / (k * +stage.dataset.scale)) + 'px';
        const rows = healRows(p, chosen), toggle = id => { chosen.has(id) ? chosen.delete(id) : chosen.add(id); render(); };
        for (const x of rows) { const y = v.get(T + 'DamageList/Content/Scroll View/Content/heal-' + x.id); if (y) { bindPCButton(y, () => toggle(x.id), loc(d, 'UI/HealthTreatmentName_' + x.key)); y.el.id = 'heal-' + x.id; y.el.setAttribute('aria-pressed', String(chosen.has(x.id))); } }
        const all = v.get(T + 'DamageList/Header/SelectAll/Button'); if (all) { all.el.id = 'heal-all'; bindPCButton(all, () => { chosen = chosen.size === rows.length ? new Set() : new Set(rows.map(x => x.id)); render(); }); }
        const cost = healCost(p, chosen), poor = cost > p.money, sum = v.get(T + 'DamageList/TotalCost/CashNeeded/TotalSum'); if (poor && sum?.text) sum.text.style.color = '#d23a2e';
        const ap = button(v, T + 'Buttons/ApplyButton', 'heal-apply', () => { if (!chosen.size || poor) return; if (applyHeal(p, chosen).ok) { ctx.save(); chosen = null; render(); } });
        if (ap) { ap.setAttribute('aria-disabled', String(!chosen.size || poor)); ap.title = !chosen.size ? loc(d, 'UI/HealthTreatmentScreen_NoTreatmentSelected') : poor ? loc(d, 'UI/HealthTreatmentScreen_NotEnoughMoney') : ''; }
        bindScroll(v, T + 'DamageList/Content/Scroll View', T + 'DamageList/Content/Vertical Scrollbar'); readable(v.get(T + 'Header/Note'), +stage.dataset.scale, 10);
      },
    },
  };
  function button(v, path, id, fn) { const h = v.get(path); if (!h) return null; h.el.id = id; bindPCButton(h, fn, loc(d, component(h.source, 'DefaultUIButton')?.strings?.[0] || '')); return h.el; }
  function render() {
    if (closed) return;
    const scroll = stage.querySelector('.rs-scroll')?.scrollTop || 0, same = stage.dataset.page === page, view = VIEW[page];
    if (page === 'heal') chosen ??= new Set(healRows(p).map(x => x.id));   // 进来默认全选
    stage.replaceChildren(); stage.dataset.page = page; stage.dataset.status = status;
    const v = mount(d, PAGES[page], stage, viewport, (n, q) => { common(n, q, viewport); view.tree(n, q); }); minFont(v, +stage.dataset.scale); view.after?.(v);
    button(v, view.next || 'ScreenDefaultButtons/NextButton', 'result-next', () => go(1)); button(v, 'ScreenDefaultButtons/BackButton', 'result-back', () => go(-1));
    if (same && scroll) { const s = stage.querySelector('.rs-scroll'); if (s) s.scrollTop = scroll; }
    if (ask) dialog(v); stage.dataset.ready = 'true';
  }
  function dialog() {
    const m = document.createElement('div'); m.className = 'rs-ask'; m.innerHTML = '<div role="alertdialog"><p></p><button id="result-skip"></button><button id="result-stay"></button></div>';
    m.querySelector('p').textContent = ask; const [a, b] = m.querySelectorAll('button'); a.textContent = '确定'; b.textContent = loc(d, 'BACK'); a.onclick = last; b.onclick = () => { ask = null; render(); }; stage.append(m); a.focus();
  }
  viewport = viewportOf(box, stage, render); render();
  blackScreen.to(0, 1); ctx.onShow?.();   // 战局结束音乐
  return done;
}
// 界面数据载不出来时也不能卡在黑屏: 只给结局和一个返回按钮
function fallback(host, S, ctx, e) {
  blackScreen.set(0); host.classList.remove('mm', 'rs'); host.replaceChildren();
  const h = document.createElement('h1'), t = document.createElement('div'), b = document.createElement('button'); h.textContent = S.key; t.className = 'tip'; t.textContent = '结算界面载入失败：' + e.message; b.className = 'acc'; b.id = 'result-menu'; b.textContent = '返回大厅'; host.append(h, t, b);
  return new Promise(res => { b.onclick = () => res(ctx.table ? 'stash' : 'menu'); });
}
