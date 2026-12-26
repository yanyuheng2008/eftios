// mainMenu.js - 大厅主菜单, 照 PC 版原样:
//   主菜单 = CommonUIScene (level44) 的 MenuScreen (逃离塔科夫 / 角色 / 交易 / 藏身处 / 退出, 右下 PvE 区域) + PreloaderUI (level49) 底部任务栏 TaskBar
//   (两棵树由 tools/export_pc_character_ui.py 导出, 任务栏用 pcCharacterUI.taskBar); 背景 = EnvironmentUISceneFactory 3D 场景 (menuEnv.js)。
//   「逃离塔科夫」→ MenuUIScene (level48) 的 MatchMaker Side Selection Screen (Scav 左 / PMC 右, 原版人物预览 + 说明) →「下一步」进选择地点 (locsel.js)。
// 原版主菜单不显示余额 / 等级 / 战绩 (在角色页的总览和仓库顶栏), 任务和技能在角色页页签里; 这里不再单独摆。
// 本作附加: 右上「操作说明」「重置存档」(原版没有)。测试依赖的 id: #stash #trader #signout #lobby-settings (主菜单), #escape, #pmc #scav #side-next #side-back (选阵营)。
import { loadPCCharacterUI } from './pcSourceUI.js';
import { taskBar } from './pcCharacterUI.js';
import { createPCViewport } from './pcViewport.js';
import { adoptLayout, loadLayout, loc, setText, mount, stageIn, renderFigure, figureInto, readable, bindPCButton } from './launcher.js';
import { startMenuEnv, setMenuEnvMode } from './menuEnv.js';
import { playerParts } from './deploy.js';
import { onlineChip } from './onlineCount.js';

const MENU_BASE = new URL('../assets/frontend/menu/pc-ui/', import.meta.url);
const CHAR_BASE = new URL('../assets/frontend/character/pc-ui/', import.meta.url);
const GLOW = new URL('../assets/frontend/menu/env/Top_glow_PVE.png', import.meta.url).href;
let menuData, current = null;
const loadMenuUI = () => menuData ??= loadLayout(MENU_BASE, '主菜单').catch(e => { menuData = null; throw e; });
const strip = s => String(s || '').replace(/\\n/g, '\n').replace(/<[^>]+>/g, '');

export function closeMainMenu() {
  if (!current) return;
  current.close(); current = null;
  const m = document.getElementById('menu'); m?.classList.remove('mm', 'ln'); m?.querySelector(':scope > .mm-shell')?.remove();
}
function shell(host, label) {
  closeMainMenu();
  host.classList.remove('lobby'); host.classList.add('front', 'ln', 'mm'); host.replaceChildren();
  const box = document.createElement('div'); box.className = 'mm-shell'; host.append(box);
  const stage = stageIn(box, label); return { box, stage };
}
const glowInto = stage => { const g = document.createElement('img'); g.className = 'mm-topglow'; g.src = GLOW; g.alt = ''; stage.prepend(g); };

// ---------------- 主菜单 ----------------
export function openMainMenu(host, { renderer, go, play, character, trade, hideout, exit, extras = [] }) {
  const { box, stage } = shell(host, '主菜单'); let viewport, closed = false;
  setMenuEnvMode('menu'); startMenuEnv(renderer, host).then(ok => host.classList.toggle('mm-flat', !ok));
  const corner = document.createElement('div'); corner.className = 'mm-corner';
  for (const [id, text, fn] of extras) { const b = document.createElement('button'); b.className = 'flat'; b.id = id; b.textContent = text; b.onclick = fn; corner.append(b); }
  const ver = document.createElement('span'); ver.className = 'mm-ver'; ver.textContent = '风味搜打撤 LITE 4.1.0 | 单机 PVE | 作者：iiiii空空';
  box.append(corner, ver, onlineChip());
  current = { close() { closed = true; viewport?.close(); } };
  loadPCCharacterUI().then(raw => {
    if (closed) return;
    const d = adoptLayout(raw, null);   // 角色界面数据: 贴图路径由 pcSpriteURL 按角色目录解析, 只补大小写不敏感文案表
    const render = () => {
      stage.replaceChildren(); glowInto(stage);
      const v = mount(d, 'MenuScreen', stage, viewport, (n, p) => {
        if (p === 'ToggleShopButton') n.active = false;   // 扩展商店 (塔币) 是联机付费功能
        if (p.startsWith('ToggleGameModeButton/')) {   // 本作只有 PvE 区域: 固定显示, 不能切
          if (/MainText(Hover)?$/.test(p)) setText(n, loc(d, 'ESessionMode/Pve'));
          if (p.endsWith('/Description')) n.active = false;
          if (p.endsWith('/GlowBackgroundHover')) for (const c of n.comps) if (c.color) c.color[3] = 0;
        }
      });
      const bind = (path, id, fn, label) => { const h = v.get(path); if (!h) return; h.el.id = id; bindPCButton(h, fn, label); };
      bind('PlayButton', 'escape', play, loc(d, 'ESCAPE FROM TARKOV'));
      // 禁止倒卖声明: 贴在「逃离塔科夫」正上方 (用户 2026-12-22)。画布坐标, 小屏上字不小于 12 像素
      const first = v.get('PlayButton')?.el; if (first) {
        const k = +stage.dataset.scale || 1, S = stage.getBoundingClientRect(), b = (first.querySelector('.pc-text') || first).getBoundingClientRect(), free = document.createElement('p'), size = Math.max(22, 12 / k);
        free.className = 'mm-free'; free.textContent = '本游戏仅供免费试玩体验，禁止倒卖'; free.style.fontSize = size + 'px'; free.style.left = ((b.left + b.right) / 2 - S.left) / k + 'px'; free.style.top = (b.top - S.top) / k - size * 1.3 - 26 + 'px'; stage.append(free);
      }
      bind('CharacterButton', 'stash', character, loc(d, 'CHARACTER'));
      bind('TradeButton', 'trader', trade, loc(d, 'TRADING'));
      bind('ExitButtonGroup/ExitButton', 'signout', exit, loc(d, 'EXIT'));
      const hide = v.get('HideoutButton'); if (hide) { hide.el.id = 'hideout'; if (hideout) bindPCButton(hide, hideout, loc(d, 'HIDEOUT')); else { hide.el.setAttribute('aria-disabled', 'true'); hide.el.title = '藏身处尚未移植'; } }   // 藏身处界面 = hideoutView.js（#hideout-screen）
      const tb = taskBar(d, stage, viewport, 'menu', go);
      for (const h of tb.map.values()) if (h.el.dataset.pcNav === 'settings') h.el.id = 'lobby-settings';

      stage.dataset.pcReady = 'true';
    };
    viewport = createPCViewport(box, stage, render); current.close = () => { closed = true; viewport.close(); }; render();
  }).catch(e => { console.error(e); stage.textContent = '主菜单载入失败：' + e.message; });
}

// ---------------- 选择角色 (PMC / Scav) ----------------
// 原版: Scav 在左、PMC 在右, 各自一个人物预览 + 开关; 点人物或开关选中, 下方黑底说明; 「下一步」进选择地点, 「返回」回主菜单。
export function openRaidSide(host, { renderer, chars, items, profile, scav: initial = false, onNext, onBack }) {
  const { box, stage } = shell(host, '选择你的角色'); let viewport, closed = false, waiting = false, scav = initial;
  setMenuEnvMode('side'); startMenuEnv(renderer, host).then(ok => host.classList.toggle('mm-flat', !ok));
  const figs = {}, wait = {}; let redraw = () => {};
  const fig = which => {
    if (figs[which] || wait[which] || !renderer || !chars) return figs[which];
    const l = profile.loadout, w = l.guns[0];
    const parts = which === 'pmc' ? playerParts(chars, l, false, null, profile.side) : chars.randomScav();
    // 人物预览矩形在参考画布上是 -97..797: 头约在 120、脚约在 760, 不挡标题
    wait[which] = renderFigure(renderer, chars, parts, { W: 458, H: 894, yaw: which === 'pmc' ? -0.3 : 0.3, dist: 5.7, camY: 1.15, lookY: 1.15, weapon: which === 'pmc' ? w : null, items })
      .then(f => { figs[which] = f; if (!closed) redraw(); }).catch(e => console.warn('raid side figure', e));
    return figs[which];
  };
  const key = e => { if (closed || !host.classList.contains('show') || !document.getElementById('prefs')?.hidden) return; if (e.key === 'Enter' && !e.target.closest?.('input')) { e.preventDefault(); next(); } else if (e.key === 'Escape') back(); };
  // onNext 返回 false = 没换界面 (正忙): 本界面留着照常用; 真换了才关。
  // waiting: 等 onNext 换界面期间 (第一次要载入地点数据) 不接别的操作, 免得重复打开
  const next = async () => { if (closed || waiting) return; waiting = true; let left = false; try { left = await onNext(scav) !== false; } finally { waiting = false; } if (left) close(); };
  const back = () => { if (closed || waiting) return; close(); onBack(); };
  const close = () => { closed = true; removeEventListener('keydown', key); viewport?.close(); };
  addEventListener('keydown', key);
  current = { close };
  loadMenuUI().then(d => {
    if (closed) return;
    const render = () => {
      if (closed) return;
      stage.replaceChildren(); glowInto(stage);
      const ROOT = 'MatchMaker Side Selection Screen';
      const v = mount(d, ROOT, stage, viewport, (n, p) => {
        if (p === 'Ref' || p === 'AlphaBlocker' || p === 'RandomIcon') n.active = false;
        for (const c of n.comps || []) if (c.type === 'RawImage' && !c.sprite) c.enabled = false;   // 人物预览的相机画面 (RenderTexture): 由下面的离屏渲染代替
        if (p === 'CaptionsHolder/SubCation') setText(n, loc(d, 'ESessionMode/Pve'));
        if (/^PMCs\/(Critical|Low) Warning Panel$/.test(p) || p === 'Savage/Message') n.active = false;   // 伤势警告 / Scav 冷却: 单机里不适用
        if (/AnimatedToggle\(Clone\)\/View$/.test(p)) for (const c of n.comps) if (c.color) c.color[3] = 1;   // 选中底图: 显隐交给 CSS
        if (/^PMCs\/AnimatedToggleSpawner\/AnimatedToggle\(Clone\)\/View\/Text$/.test(p)) setText(n, loc(d, 'PMC'));
        if (/^Savage\/SavageBlocker\/AnimatedToggleSpawner\/AnimatedToggle\(Clone\)\/View\/Text$/.test(p)) setText(n, loc(d, 'Savage'));
        if (p === 'Description') for (const c of n.comps) if (['HorizontalLayoutGroup', 'ContentSizeFitter'].includes(c.type)) c.enabled = false;
        if (p === 'Description/Text') setText(n, strip(loc(d, scav ? 'Tutorial_Savage_Description' : 'Tutorial_Pmc_Description')).split(/\n\s*\n/)[0]);   // 原版这里是一段话; ch.json 的教程说明有三段, 取第一段
      });
      const pick = s => { if (waiting || scav === s) return; scav = s; render(); };
      for (const [k, s, mv] of [['pmc', false, 'PMCs/PMCPlayerMV'], ['scav', true, 'Savage/ScavPlayerMV']]) {
        figureInto(v.get(mv), fig(k), d, false);
        const tg = v.get(k === 'pmc' ? 'PMCs/AnimatedToggleSpawner/AnimatedToggle(Clone)' : 'Savage/SavageBlocker/AnimatedToggleSpawner/AnimatedToggle(Clone)');
        if (tg) { tg.el.id = k; tg.el.classList.add('mm-tg'); tg.el.classList.toggle('on', scav === s); bindPCButton(tg, () => pick(s), k === 'pmc' ? 'PMC' : 'Scav'); tg.el.setAttribute('aria-pressed', String(scav === s)); }
        const area = v.get(k === 'pmc' ? 'PMCs/Button' : 'Savage/Button'); if (area) bindPCButton(area, () => pick(s), k === 'pmc' ? 'PMC' : 'Scav');
        v.get(mv)?.el.classList.toggle('mm-dim', scav !== s);
      }
      // 说明框: 原版按文字高度自适应 (HorizontalLayoutGroup + ContentSizeFitter), 这里按实际换行高度围着原锚点居中
      const desc = v.get('Description'), text = v.get('Description/Text');
      if (desc && text?.text) {
        const scale = +stage.dataset.scale || 1; Object.assign(text.el.style, { left: '14px', top: '6px', width: '642px', height: 'auto' }); text.text.style.position = 'relative'; text.text.style.whiteSpace = 'pre-wrap';
        readable({ text: text.text }, scale, 10); const hh = text.text.scrollHeight + 12, cy = parseFloat(desc.el.style.top);
        Object.assign(desc.el.style, { height: hh + 'px', top: (cy - hh / 2) + 'px' }); text.el.style.height = (hh - 12) + 'px';
      }
      const nb = v.get('ScreenDefaultButtons/NextButton'), bb = v.get('ScreenDefaultButtons/BackButton');
      if (nb) { nb.el.id = 'side-next'; bindPCButton(nb, next, loc(d, 'Next')); }
      if (bb) { bb.el.id = 'side-back'; bindPCButton(bb, back, loc(d, 'Back')); }
      stage.dataset.pcReady = 'true';
    };
    viewport = createPCViewport(box, stage, render); redraw = render; render(); fig('pmc'); fig('scav');
  }).catch(e => { console.error(e); stage.textContent = '选择角色界面载入失败：' + e.message; });
}
