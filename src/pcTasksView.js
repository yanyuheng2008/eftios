// PC 版角色 → 任务：原版 Tasks Panel，主线见 pcStoryPanel，进行中任务用 TaskTemplate 展开详情。
// 右侧按离线端的两个 GridView 显示存放和携带的任务物品，不改变存放与交付规则。
import { loadPCCharacterUI, mountPCUI, setPCImage, bindPCButton, component, rectInParent } from './pcSourceUI.js';
import { createPCViewport } from './pcViewport.js';
import { characterFrame, taskBar, treeAt, sourceText, sourceDefaults, fillSource } from './pcCharacterUI.js';
import { QUEST_DATA, questState, status, objectiveDone, QUEST_STATUS_TEXT } from './quests.js';
import { questDetail, mapText } from './pcQuestTab.js';
import { TRADER_SOURCE } from './traderSource.js';
import { TRADER_PORTRAITS } from './traderPortraits.js';
import { LIGHTKEEPER } from './traderStanding.js';
import { ITEMS } from './items.js';
import { CELL, pack, rowsOf } from './pcGoodsGrid.js';
import { streamItemIcon } from './itemicons.js';
import { overlay, toast } from './ui.js';
import { TASKS_PART, prepareQuestPanels, bindQuestTabs, renderPCJournal, fitQuestColumns } from './pcStoryPanel.js';

const PANEL = 'Tasks Panel', SIDE = PANEL + '/TasksPart/SideQuestsPanel', LIST = SIDE + '/Tasks/Scrollview', TEMPLATE = LIST + '/Content/TaskTemplate';
const ASSET = new URL('../assets/frontend/traders/', import.meta.url);
const HEAD = { Merchant: '商人', Type: '类型', Task: '任务', Location: '地点', Status: '状态', Progress: '进度' };
const STORAGE = PANEL + '/QuestItemsPanel';
const STASH_GRID = STORAGE + '/LobbyStashPanel/StashPanel/Grid';
const RAID_GRID = STORAGE + '/RaidStashPanel/RaidPanel/Grid';
const AREA = '/Mask/Scroll Area', VIEW = AREA + '/Content/GridView';

// Offline inventory questRaidItems / questStashItems: use Grids[].cellsH/V,
// not the legacy "stash 8x6" display name. This is a read-only view, not a capacity rule.
function questGrid(items, inRaid = false) {
  const columns = 8, rows = inRaid ? 12 : 40;
  const cells = pack(items.map(item => {
    const def = ITEMS[item.id];
    return {item, def, w:def?.w || 1, h:def?.h || 1};
  }), columns);
  return {cells, size:[columns * CELL, Math.max(rows, rowsOf(cells)) * CELL]};
}

function prepareStorage(panel, viewport, stash, raid) {
  const {w,h} = rectInParent(panel.rect, viewport.width, viewport.height);
  const carried = treeAt(panel,'RaidStashPanel'), lobby = treeAt(panel,'LobbyStashPanel');
  carried.active = !!raid;
  const header = treeAt(lobby, 'StashItemsHeader');
  const used = raid ? carried.rect.size[1] + component(panel,'VerticalLayoutGroup').spacing : 0;
  component(header, 'LayoutElement').preferred[0] = w;
  component(treeAt(carried,'RaidItemsHeader'), 'LayoutElement').preferred[0] = w;
  treeAt(lobby, 'StashPanel').rect.size[1] = h - used - header.rect.size[1];
  for (const [box, name, grid] of [[lobby,'StashPanel',stash],[carried,'RaidPanel',raid]]) {
    if (!grid) continue;
    const view = treeAt(box, name+'/Grid'+VIEW);
    view.active = true;
    view.rect.size = grid.size;
  }
}

function drawQuestGrid(v, path, grid, name, top) {
  const scroll = v.get(path+AREA).el, host = v.get(path+VIEW).el;
  scroll.classList.add('pc-grid-scroll','pc-goods');
  scroll.dataset.pcScroll = name;
  scroll.tabIndex = 0;
  scroll.setAttribute('aria-label', name === 'quest-items' ? '任务物品专用仓库' : '任务物品栏');
  host.setAttribute('role', 'list');
  // Centered repeats would start half a cell off when the column count is even.
  v.get(path+VIEW+'/Background Tile').el.querySelector('.pc-graphic').style.backgroundPosition = '0 0';
  for (const {item,def,x,y,w,h} of grid.cells) {
    const cell = document.createElement('div');
    cell.className = 'pc-node pc-item-source pc-quest-cell';
    cell.dataset.item = item.id;
    cell.setAttribute('role','listitem');
    const count = '×' + (item.n || item.count || 1);
    cell.title = (def?.name || item.id)+' '+count+(def?.desc ? '\n'+def.desc : '');
    cell.setAttribute('aria-label',cell.title);
    Object.assign(cell.style, {left:x*CELL+'px',top:y*CELL+'px',width:w*CELL+'px',height:h*CELL+'px'});
    const art = document.createElement('span'), label = document.createElement('span'), amount = document.createElement('span');
    art.className = 'pc-cell-art';
    label.className = 'pc-item-label';
    label.textContent = def?.short || def?.name || item.id;
    amount.className = 'pc-cell-count';
    amount.textContent = count;
    cell.append(art,label,amount);
    host.append(cell);
    if (def) streamItemIcon(art, item.id, url => {
      const img = document.createElement('img');
      img.src = url;
      img.alt = '';
      img.draggable = false;
      art.append(img);
    });
  }
  const bar = v.get(path+'/Vertical Scrollbar').el;
  const thumb = v.get(path+'/Vertical Scrollbar/Sliding Area/Handle').el;
  function sync() {
    const max = scroll.scrollHeight - scroll.clientHeight;
    bar.hidden = max <= 1;
    if (bar.hidden) return;
    const track = thumb.parentElement.clientHeight;
    const size = Math.max(16,track * scroll.clientHeight / scroll.scrollHeight);
    thumb.style.height = size+'px';
    thumb.style.top = (track - size) * scroll.scrollTop / max+'px';
  }
  bar.classList.add('pc-quest-scrollbar');
  let grip = 0;
  function drag(e) {
    if (!bar.hasPointerCapture(e.pointerId)) return;
    const track = thumb.parentElement.getBoundingClientRect();
    const range = track.height - thumb.getBoundingClientRect().height;
    if (range > 0) scroll.scrollTop = (e.clientY-track.top-grip) / range * (scroll.scrollHeight-scroll.clientHeight);
  }
  bar.onpointerdown = e => {
    if (e.button !== 0) return;
    const r = thumb.getBoundingClientRect();
    grip = e.clientY >= r.top && e.clientY <= r.bottom ? e.clientY-r.top : r.height/2;
    bar.setPointerCapture(e.pointerId);
    drag(e);
  };
  bar.onpointermove = drag;
  scroll.addEventListener('scroll', sync, {passive:true});
  scroll.scrollTop = top || 0;
  sync();
}

export function activeRows(p) {
  const q = questState(p), out = [];
  for (const [id, s] of Object.entries(q.tasks)) {
    const t = QUEST_DATA.byId[id]; if (!t || s.s !== 'started') continue;
    const req = t.objectives.filter(o => !o.optional), done = req.filter(o => objectiveDone(p, t, o)).length;
    out.push({ t, s: status(p, t), pct: req.length ? done / req.length : 1 });
  }
  return out.sort((a, b) => (a.s === 'ready' ? 0 : 1) - (b.s === 'ready' ? 0 : 1) || a.t.trader.localeCompare(b.t.trader) || a.t.name.localeCompare(b.t.name, 'zh'));
}
export function openPCTasks(profile, save, onClose, { data: provided, onSettings, embed } = {}) {   // embed = 嵌在战局背包里 (raidPages.js)
  const outer = embed ? embed.host : overlay(true); outer.classList.add('pc-character'); if (!embed) outer.classList.add('pc-trading');
  const stage = document.createElement('section'); stage.className = 'pc-stage'; stage.setAttribute('role', 'dialog'); stage.setAttribute('aria-label', '角色任务'); outer.append(stage);
  let data = provided, closed = false, viewport, sel = null, jump = false, scrollTop = 0;
  let tab = 'side';
  const journal = {};
  const go = embed ? embed.go : target => { if (target === 'settings' && onSettings) { onSettings(); return; } if (target === 'tasks') return; exit(target); };
  function exit(target = 'menu') { if (closed) return; closed = true; viewport.close(); if (embed) return; removeEventListener('keydown', key); save(); outer.classList.remove('pc-trading', 'pc-character'); overlay(false); onClose(target); }
  function key(e) { if (e.key === 'Escape' && document.getElementById('prefs')?.hidden !== false) { e.preventDefault(); exit(); } }
  if (!embed) addEventListener('keydown', key); viewport = (embed?.viewport || createPCViewport)(outer, stage, render);
  function render() {
    if (closed || !data) return;
    const offset = name => stage.querySelector('[data-pc-scroll="' + name + '"]')?.scrollTop;
    scrollTop = offset('tasks') ?? scrollTop;
    journal.listTop = offset('story-chapters') ?? journal.listTop;
    journal.detailTop = offset('story-detail') ?? journal.detailTop;
    const stashTop = offset('quest-items'), raidTop = offset('raid-quest-items');
    const stash = questGrid(questState(profile).items), raid = embed && questGrid(embed.carried, true);
    stage.replaceChildren();
    const rows = tab === 'side' ? activeRows(profile) : [];
    const v = characterFrame(data, stage, viewport, 'tasks', go, (n, p) => {
      if (p === PANEL) n.active = true;
      if (p === PANEL + '/QuestsFilterInput' || p === PANEL + '/ExitButton' || p === PANEL + '/NoteWindow' || p === PANEL + '/NotesPart') n.active = false;
      if (p === TASKS_PART) prepareQuestPanels(n, data, viewport, tab);
      if (p === STORAGE) prepareStorage(n, viewport, stash, raid);
      if (p.startsWith(STORAGE+'/') && (n.name === 'WarningIcon' || n.name === 'Horizontal Scrollbar')) n.active = false;
      if (p === SIDE + '/Tasks/Scrollbar') n.active = false;
      if (p === TEMPLATE || p === LIST + '/Content/FavoriteSeparator') n.active = false;
      if (p === SIDE + '/Tasks/NoActiveTasksLabel') n.active = !rows.length;
      if (p === SIDE + '/Tasks/NoFilterResultLabel') n.active = false;
      for (const [k, label] of Object.entries(HEAD)) if (p === SIDE + '/LabelsPanel/' + k + '/Label') sourceText(n, label);
      if (p === PANEL + '/QuestItemsPanel/LobbyStashPanel/StashItemsHeader/TransferItemsPanel') n.active = false;
    });
    bindQuestTabs(v, tab, key => {
      tab = key;
      render();
      stage.querySelector('[data-task-type="' + key + '"]')?.focus({ preventScroll: true });
    });
    if (tab === 'story') renderPCJournal(v, profile, journal, embed ? null : {save, refresh:render});
    // 任务行（原版 TaskTemplate：商人头像 / 类型 / 任务名 / 地点 / 状态 / 进度条）
    const host = v.get(LIST), tpl = treeAt(data.roots.InventoryScreen, TEMPLATE);
    if (tab === 'side' && host && tpl) {
      const scroll = document.createElement('div'); scroll.className = 'pc-grid-scroll'; scroll.dataset.pcScroll = 'tasks'; host.el.append(scroll);
      const inner = document.createElement('div'); inner.style.position = 'relative'; scroll.append(inner);
      const h = Math.max(40, tpl.rect?.size?.[1] || 56), w = host.box.w - 8;
      let y = 0, shown = null;
      for (const { t, s, pct } of rows) {
        const row = mountPCUI(data, tpl, inner, { box: { x: 0, y, w, h }, configure(n, path) {
          sourceDefaults(n, data);
          if (n === tpl || path === tpl.name) n.active = true;
          if (n.name === 'BackgroundScav' || n.name === 'Time' || n.name === 'FavoriteButton') n.active = false;
          if (n.name === 'TaskShortInfo') fitQuestColumns(n, w);
          if (n.name === 'TaskLabel') {
            n.rect.anchorMax[0] = 1;
            n.rect.size[0] = -2 * n.rect.pos[0];
            sourceText(n, (t.trader===LIGHTKEEPER?'灯塔委托 · ':'') + t.name);
          }
          if (n.name === 'LocationName') sourceText(n, mapText(t));
          if (path.endsWith('Status/Status')) sourceText(n, QUEST_STATUS_TEXT[s]);
          if (path.endsWith('ConditionNamePanel/TextContainer/Text')) sourceText(n, Math.round(pct * 100));
          if (n.name === 'IconDone') n.active = s === 'ready';
        } });
        const r = row.get(''); if (!r) continue;
        r.el.classList.add('pc-quest-row'); r.el.dataset.quest = t.id; r.el.dataset.status = s; r.el.setAttribute('aria-pressed', String(sel === t.id));
        fillSource(row, 'TaskShortInfo/Progress/Objective/ProgressBar/Progress/Image', pct);
        const portrait = TRADER_PORTRAITS[t.trader], dealer = TRADER_SOURCE.traders[t.trader] || (t.trader===LIGHTKEEPER ? {name:'灯塔商人'} : null);
        const av = row.get('TaskShortInfo/Merchant/Avatar');
        if (av && dealer) setPCImage(av, new URL(portrait?.file || dealer.portrait || 'ui/default_avatar.png', ASSET).href, dealer.name);
        bindPCButton(r, () => { sel = sel === t.id ? null : t.id; jump = !!sel; render(); }, t.name);
        y += h;
        if (sel === t.id) {
          const box = document.createElement('div'); Object.assign(box.style, { position: 'absolute', left: '0', top: y + 'px', width: w + 'px', background: 'rgba(10,11,11,.92)', borderBottom: '1px solid #3a3d3c' });
          box.dataset.taskDetail = t.id;   // 内容多高就多高, 长的跟着整个列表一起滑 (以前固定占 62%, 短任务下面空一大块)
          const body = questDetail(profile, t, res => { if (!res.ok) { toast(res.error); return; } save(); render(); }); body.classList.add('inline'); box.append(body);
          inner.append(box); shown = { top: y - h, end: y + box.offsetHeight }; y = shown.end;
        }
      }
      inner.style.height = y + 'px'; scroll.scrollTop = scrollTop;
      // 刚点开的那条: 展开的部分露不全就往上滑, 最多滑到它自己那行顶着边
      if (shown && jump) { const need = Math.min(shown.top, shown.end - scroll.clientHeight); if (need > scroll.scrollTop) scroll.scrollTop = need; } jump = false;
    }
    if (raid) drawQuestGrid(v, RAID_GRID, raid, 'raid-quest-items', raidTop);
    drawQuestGrid(v, STASH_GRID, stash, 'quest-items', stashTop);
    if (!embed) taskBar(data, stage, viewport, 'tasks', go, () => exit('tasks'));
    stage.dataset.pcScreen = 'tasks'; stage.dataset.pcReady = 'true'; viewport.update();
  }
  if (data) render(); else loadPCCharacterUI().then(d => { data = d; render(); }).catch(e => { if (!closed) stage.textContent = '角色界面载入失败：' + e.message; });
  return { close: exit };
}
