// 原版任务界面：PC 版商人「任务」页（TraderQuestsTab）+ 角色「任务」页共用的任务详情。
// 节点、模板、位置来自 PC 离线端导出的 layout.json；任务状态全部来自 quests.js。
import { mountPCUI, component, bindPCButton } from './pcSourceUI.js';
import { QUEST_DATA, tasksFor, status, lockReasons, objectiveValue, objectiveGoal, objectiveDone, acceptQuest, completeQuest, handOver,
  restartQuest, deliverable, QUEST_STATUS_TEXT, questState, skippedReqs, failText } from './quests.js';
import { BY_ID } from './items.js';
import { soldPlain } from './trading.js';
import { HIDEOUT } from './hideout.js';
import { SKILLS } from './progression.js';
import { TRADER_SOURCE } from './traderSource.js';
import { LIGHTKEEPER } from './traderStanding.js';
import { fmt } from './ui.js';

export const QUEST = 'TraderQuestsTab/MainArea/Center';
const ORDER = { ready: 0, started: 1, available: 2, locked: 3, fail: 4, success: 5 };
const MAPS = { customs: '海关', interchange: '立交桥', factory4_day: '工厂', factory4_night: '工厂（夜间）', woods: '森林', labs: '实验室', shoreline: '海岸线', reserve: '储备站', ground_zero: '中心区', ground_zero_high: '中心区', streets: '塔科夫街区', lighthouse: '灯塔', icebreaker: '破冰船', labyrinth: '迷宫' };
const traderName = id => TRADER_SOURCE?.traders?.[id]?.name || QUEST_DATA.meta.traderNames?.[id] || id;
const textOf = (n, value) => { for (const c of n.comps || []) if (c.text !== undefined) c.text = String(value); };
const tree = (root, path) => path.split('/').filter(Boolean).reduce((n, k) => n?.children.find(c => c.name === k), root);
export function mapText(t) {
  if (!t.map) return '任意地点';
  return MAPS[t.map] || t.map;
}
const relayed = trader => (QUEST_DATA.byTrader[LIGHTKEEPER] || []).filter(t => t.relay === trader);
export function questRows(p, trader, { done = false, locked = false } = {}) {
  const show = s => (done || s !== 'success') && (locked || s !== 'locked');
  const extra = relayed(trader).map(t => ({t,s:status(p,t)})).filter(r => show(r.s));
  return tasksFor(p, trader, show).concat(extra)
    .sort((a, b) => ORDER[a.s] - ORDER[b.s] || a.t.level - b.t.level || a.t.name.localeCompare(b.t.name, 'zh'));
}

// ---------- 任务详情（DOM，放进原版 QuestView 的滚动区） ----------
let styled = false;
function style() {
  if (styled || typeof document === 'undefined') return; styled = true;
  const s = document.createElement('style');
  s.textContent = `.pc-quest{font:14px Bender,"Microsoft YaHei",sans-serif;color:#c7c5b3;padding:14px 18px 24px;line-height:1.5}
.pc-quest h4{margin:16px 0 6px;color:#9a9a8c;font-size:13px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;border-bottom:1px solid #3a3d3c;padding-bottom:3px}
.pc-quest p{margin:0 0 6px;white-space:pre-line}.pc-quest .warn{color:#c25b46}.pc-quest .note{color:#8f8f80;font-size:12px}
.pc-quest-obj{display:flex;align-items:center;gap:10px;padding:5px 8px;margin:3px 0;background:rgba(0,0,0,.28);border-left:2px solid #4e5250}
.pc-quest-obj.done{border-left-color:#6e8c3c}.pc-quest-obj.block{border-left-color:#8c3c2e;opacity:.8}.pc-quest-obj .t{flex:1}
.pc-quest-obj .n{color:#e3e1cf;min-width:64px;text-align:right}.pc-quest-obj.done .n{color:#9fc05a}
.pc-quest-obj .why{display:block;color:#c25b46;font-size:12px}.pc-quest-obj .opt{color:#8f8f80;font-size:12px}
.pc-quest button.pc-quest-hand{font:13px Bender,"Microsoft YaHei",sans-serif;min-width:0;padding:3px 12px;background:#c7c5b3;color:#141414;border:0;cursor:pointer}
.pc-quest button.pc-quest-hand:disabled{background:#4a4b47;color:#8a8a80;cursor:default}
.pc-quest-rw{display:inline-block;margin:2px 8px 2px 0;padding:2px 8px;background:rgba(0,0,0,.3);border:1px solid #3a3d3c}
.pc-quest-rw.miss{color:#8f8f80;text-decoration:line-through}
.pc-quest-row{cursor:pointer}.pc-quest-row[aria-pressed=true]{outline:1px solid #c7c5b3;outline-offset:-1px}
.pc-quest-accept[aria-disabled=false]{cursor:pointer;box-shadow:inset 0 0 0 1px rgba(199,197,179,.75)}
.pc-quest-accept[aria-disabled=false]:hover{box-shadow:inset 0 0 0 1px #e3e1cf;background:rgba(199,197,179,.16)}
.pc-quest.inline{padding:10px 18px 12px}.pc-quest.inline h4{margin:11px 0 5px}.pc-quest.inline>.note:first-child{margin:0}
.pc-quest-empty{color:#8f8f80;font:14px Bender,"Microsoft YaHei",sans-serif;padding:20px}`;
  document.head.append(s);
}
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
function itemName(tpl) { const d = BY_ID[tpl]; return d ? (d.short || d.name) : null; }
// 特殊订单：缺少新掉落来源不等于仓库中已有的战局物品不合格。
// 沿用任务本身的来源、模板、锁定和可移动判定；点击时 handOver 会重新核验。
function visibleBlock(p, t, st, o) {
  if (!o) return !t.objectives.some(x => x.block) || t.objectives.some(x => x.block && visibleBlock(p, t, st, x));
  if (o.exactKill) return st !== 'ready' && st !== 'success' && !objectiveDone(p, t, o);
  if (t.id !== '68ee1c18b4e5bc9a68018cd7' || o?.id !== '68ee1cc7e8b13097f525e6f2' ||
      o.type !== 'giveItem' || !o.fir || !p.stash) return true;
  return st !== 'ready' && st !== 'success' && deliverable(p, t, o).n < objectiveGoal(o);
}
function objectiveRow(p, t, o, st, onChange) {
  const row = el('div', 'pc-quest-obj'), done = st !== 'available' && st !== 'locked' && objectiveDone(p, t, o);
  const blocked = o.block && visibleBlock(p, t, st, o);
  if (done) row.classList.add('done'); if (blocked) row.classList.add('block');
  const left = el('span', 't', o.text || o.type); row.dataset.objective = o.id; row.dataset.type = o.type;
  if (o.optional) left.append(el('span', 'opt', '（可选）'));
  if (o.need) left.append(el('span', 'why', o.need));   // 改枪任务的条件
  if (blocked) left.append(el('span', 'why', o.block));
  for (const sub of o.subs || []) left.append(el('span', 'opt', '（原版 ' + sub.fromName + '，本作用 ' + sub.toName + ' 代替）'));
  if (o.deferred) left.append(el('span', 'opt', '（指向的任务在别的地图，先当作已完成）'));
  row.append(left);
  if (['traderLevel', 'traderStanding', 'skill', 'taskStatus', 'dialogue'].includes(o.type)) row.append(el('span', 'n', objectiveValue(p, t, o) >= 1 ? '✓' : '—'));
  else {
    const goal = objectiveGoal(o), v = st === 'started' || st === 'ready' || st === 'success' ? Math.min(goal, objectiveValue(p, t, o)) : 0;
    row.append(el('span', 'n', (goal >= 10000 ? fmt(v) + ' / ' + fmt(goal) : v + ' / ' + goal)));
    if (['giveItem', 'giveQuestItem', 'buildWeapon'].includes(o.type) && st === 'started' && !done && !blocked) {
      const have = deliverable(p, t, o).n, b = el('button', 'pc-quest-hand', '上交' + (have ? ' (' + fmt(have) + ')' : ''));
      b.type = 'button'; b.disabled = !have; b.dataset.pcCommand = 'quest-handover'; b.title = have ? '从仓库上交符合条件的物品' : (o.fir ? '仓库里没有「战局中找到」的所需物品' : '仓库里没有所需物品');
      b.onclick = () => onChange(handOver(p, t.id, o.id));
      row.append(b);
    }
  }
  return row;
}
function rewardChips(box, rw, xp, task) {
  const add = (text, miss) => box.append(el('span', 'pc-quest-rw' + (miss ? ' miss' : ''), text));
  if (xp) add('+' + fmt(xp) + ' 经验');
  for (const [tr, v] of rw?.standing || []) add(traderName(tr) + ' 好感度 ' + (v > 0 ? '+' : '') + v);
  for (const r of rw?.items || []) {
    if (r.tpl === '5449016a4bdc2d6f028b456f') add('₽ ' + fmt(r.n));
    else if (r.orig && BY_ID[r.tpl]) add(itemName(r.tpl) + ' ×' + fmt(r.n) + '（代替原版 ' + r.origName + '）');
    else if (r.missing || !BY_ID[r.tpl]) add((r.missing || r.tpl) + ' ×' + r.n + '（本作没有）', true);
    else add((r.name || itemName(r.tpl)) + ' ×' + fmt(r.n));
  }
  for (const [sk, n] of rw?.skills || []) add((SKILLS[sk]?.name || sk) + ' +' + n + ' 级');
  for (const [tr, lv, tpl, base, name] of rw?.offers || []) add('解锁 ' + traderName(tr) + ' ' + ['', 'I', 'II', 'III', 'IV'][lv] + ' 级商品：' + (itemName(tpl) || BY_ID[base] && (soldPlain(task, tr, base) ? itemName(base) : name) || '本作没有的物品'), !BY_ID[tpl] && !BY_ID[base]);   // 整枪预设: 后面带着底枪编号和名字
  for (const tr of rw?.traders || []) add('解锁商人 ' + traderName(tr));
  if (rw?.crafts) {   // 原版 craftUnlock：配方的 taskUnlock 指向本任务（hideout.js）
    const list = (HIDEOUT.recipes || []).filter(r => r.task && r.task === task);
    if (list.length) for (const r of list) add('解锁藏身处配方：' + (HIDEOUT.byType[r.area]?.name || '') + ' ' + r.level + ' 级 → ' + (BY_ID[r.out.tpl]?.name || r.out.missing || r.out.tpl), !!r.out.missing);
    else add('解锁藏身处配方 ×' + rw.crafts);
  }
  for (const c of rw?.custom || []) add('外观：' + c + '（本作没有）', true);
}
export function questDetail(p, t, onChange) {
  style();
  const st = status(p, t), box = el('div', 'pc-quest');
  box.dataset.quest = t.id; box.dataset.status = st;
  box.append(el('p', 'note', traderName(t.trader) + ' · ' + mapText(t) + (t.level > 1 ? ' · 需要等级 ' + t.level : '') + (t.faction !== 'Any' ? ' · 仅限 ' + t.faction : '') + (t.kappa ? ' · Kappa 任务' : '')));
  if (t.block && visibleBlock(p, t, st)) box.append(el('p', 'warn', t.id === '68ee1c18b4e5bc9a68018cd7'
    ? '只能交带有“战局中找到”标记的冰镐。换购的不算。'
    : '本作暂时无法完成：' + t.block));
  if (st === 'locked') {
    box.append(el('h4', '', '任务解锁条件'));
    for (const r of lockReasons(p, t)) box.append(el('p', 'warn', r));
  }
  if (t.desc) { box.append(el('h4', '', '描述')); for (const x of t.desc.replace(/<[^>]+>/g, '').split(/\n\s*\n/)) if (x.trim()) box.append(el('p', '', x.trim())); }
  box.append(el('h4', '', '目标'));
  for (const o of t.objectives) box.append(objectiveRow(p, t, o, st, onChange));
  if (t.fail?.length) {
    box.append(el('h4', '', '失败条件'));
    for (const f of t.fail) box.append(el('p', 'warn', failText(f) || f.type));
  }
  if (t.start) { box.append(el('h4', '', '接受时获得')); const r = el('div'); rewardChips(r, t.start); box.append(r); }
  box.append(el('h4', '', '奖励')); const rw = el('div'); rewardChips(rw, t.finish, t.xp, t.id); box.append(rw);
  const skip = skippedReqs(p, t); if (skip.length) box.append(el('p', 'note', '前置「' + skip.map(x => x.name).join('」「') + '」本作暂时做不完，先当作已完成。'));
  if (t.deferredRequires?.length) box.append(el('p', 'note', '原版前置「' + t.deferredRequires.map(x => x[2]).join('」「') + '」在别的地图，先当作已完成；以后补上地图后恢复。'));
  if (t.deferredObjectives?.length) box.append(el('p', 'note', '另有 ' + t.deferredObjectives.length + ' 个可选目标在别的地图，先不收。'));
  if (t.vars?.length) box.append(el('p', 'note', '原版另有服务端剧情进度条件（≥ ' + t.vars.map(v => v[2]).join(' / ') + '），单机版按该商人已完成任务数计。'));
  if (t.dialogue) box.append(el('p', 'note', '原版需要先与商人对话，单机版视为已对话。'));
  return box;
}

// ---------- 商人任务页 ----------
// configure 里调用：p 是相对 'Trader Screens Group' 的路径；ctx = {profile, trader, sel, showDone, showLocked}
export function questTabConfigure(n, p, ctx) {
  if (!p.startsWith(QUEST + '/')) return;
  if (p === QUEST + '/QuestView') resolveSel(ctx);   // QuestView 是第一个子节点：先定选中项，标题 / 状态才对
  const t = ctx.sel && QUEST_DATA.byId[ctx.sel], st = t ? status(ctx.profile, t) : null, rel = p.slice(QUEST.length + 1);
  if (rel === 'QuestList/List/Scrollview/Content/QuestItem') n.active = false;
  if (rel === 'QuestList/Blocker') n.active = false;
  if (rel === 'QuestList/Filters/ToggleShowCompleted/Label') textOf(n, '显示已完成');
  if (rel === 'QuestList/Filters/ToggleShowLocked/Label') textOf(n, '显示锁定');
  if (rel === 'QuestList/Filters/ToggleShowCompleted/Background/Checkmark') n.active = !!ctx.showDone;
  if (rel === 'QuestList/Filters/ToggleShowLocked/Background/Checkmark') n.active = !!ctx.showLocked;
  if (rel === 'QuestList/Filters/Completed/Counter') { const all = [...QUEST_DATA.byTrader[ctx.trader] || [],...relayed(ctx.trader)], q = questState(ctx.profile); textOf(n, all.filter(x => q.tasks[x.id]?.s === 'success').length + '/' + all.length); }
  if (rel === 'QuestList/Header/ButtonsZone/ReRollButton') n.active = false;
  if (rel.startsWith('QuestList/Header/ButtonsZone/AcceptButton/') && (n.name === 'Label' || n.name === 'SizeLabel'))
    textOf(n, !t ? '接受' : st === 'available' ? '接受' : st === 'ready' ? '完成' : st === 'started' ? '进行中' : st === 'fail' ? (t.restartable ? '重新开始' : '已失败') : st === 'success' ? '已完成' : '锁定');
  if (rel === 'QuestView') n.active = true;
  if (rel === 'QuestView/Center/Header/DailyBackground') n.active = false;
  if (rel === 'QuestView/Center/Header/LeftBlock/Title') textOf(n, t ? t.name : '没有可显示的任务');
  if (rel === 'QuestView/Center/Header/RightBlock/Scav' || rel === 'QuestView/Center/Header/RightBlock/TimeIcon' || rel === 'QuestView/Center/Header/RightBlock/TimeLimited' || rel === 'QuestView/Center/Header/RightBlock/QuestType') n.active = false;
  if (rel === 'QuestView/Center/Header/RightBlock/LockedIcon') n.active = st === 'locked';
  if (rel === 'QuestView/Center/Header/RightBlock/Location') textOf(n, t ? mapText(t) : '');
  if (rel === 'QuestView/Center/Header/RightBlock/QuestStatus') textOf(n, t ? QUEST_STATUS_TEXT[st] : '');
  if (rel === 'QuestView/Center/Scrollview/Content/CenterBlock') n.active = false;   // 原版的嵌套模板换成 questDetail
}
export function questActionable(st, t) { return st === 'available' || st === 'ready' || (st === 'fail' && t?.restartable); }
export function questAction(p, t) {
  const st = status(p, t);
  if (st === 'available') return acceptQuest(p, t.id);
  if (st === 'ready') return completeQuest(p, t.id);
  if (st === 'fail') return restartQuest(p, t.id);
  return { ok: false, error: lockReasons(p, t)[0] || '任务进行中' };
}
// 任务列表行 + 详情：v = 已挂载的 Trader Screens Group 视图
function resolveSel(ctx) {
  const rows = questRows(ctx.profile, ctx.trader, { done: ctx.showDone, locked: ctx.showLocked });
  if (!ctx.sel || !rows.some(r => r.t.id === ctx.sel)) ctx.sel = rows[0]?.t.id || null;
  return rows;
}
export function renderQuestTab(v, data, ctx) {
  style();
  const rows = resolveSel(ctx);
  const list = v.get(QUEST + '/QuestList/List/Scrollview'), tpl = tree(data.roots['Trader Screens Group'], QUEST + '/QuestList/List/Scrollview/Content/QuestItem');
  if (list && tpl) {
    const scroll = el('div', 'pc-grid-scroll'); scroll.dataset.pcScroll = 'quests'; list.el.append(scroll);
    const inner = el('div'); inner.style.position = 'relative'; scroll.append(inner);
    const h = Math.max(30, tpl.rect?.size?.[1] || 40), w = list.box.w - 4;
    if (!rows.length) inner.append(el('div', 'pc-quest-empty', '这个商人目前没有可接的任务。勾选「显示锁定」查看全部。'));
    rows.forEach(({ t, s }, i) => {
      const blocked = t.block && visibleBlock(ctx.profile, t, s);
      const row = mountPCUI(data, tpl, inner, { box: { x: 0, y: i * h, w, h }, configure(n, path) {
        if (n === tpl || path === tpl.name) n.active = true;
        if (n.name === 'DailyBackground' || n.name === 'ScavBackground' || n.name === 'TimerBlock' || n.name === 'StarMark') n.active = false;
        if (n.name === 'SelectedArrow') n.active = t.id === ctx.sel;
        if (n.name === 'LockedImage') n.active = s === 'locked';
        if (n.name === 'Title') textOf(n, (t.relay ? '灯塔委托 · ' : '') + t.name + (blocked ? '  ⚠' : ''));
        if (n.name === 'StatusText') textOf(n, QUEST_STATUS_TEXT[s]);
      } });
      const r = row.get(''); if (!r) return;
      r.el.classList.add('pc-quest-row'); r.el.dataset.quest = t.id; r.el.dataset.status = s; r.el.title = t.name + (blocked ? '\n' + t.block : '');
      r.el.setAttribute('aria-pressed', String(t.id === ctx.sel));
      bindPCButton(r, () => { ctx.sel = t.id; ctx.refresh(); }, t.name);
    });
    inner.style.height = rows.length * h + 'px';
  }
  const view = v.get(QUEST + '/QuestView/Center/Scrollview'), t = ctx.sel && QUEST_DATA.byId[ctx.sel];
  if (view) {
    const scroll = el('div', 'pc-grid-scroll'); scroll.dataset.pcScroll = 'quest-detail'; view.el.append(scroll);
    if (t) scroll.append(questDetail(ctx.profile, t, r => ctx.transact(r)));
  }
  const accept = v.get(QUEST + '/QuestList/Header/ButtonsZone/AcceptButton');
  if (accept) {
    const st = t ? status(ctx.profile, t) : null;
    bindPCButton(accept, () => t && ctx.transact(questAction(ctx.profile, t)), '任务操作'); accept.el.dataset.pcCommand = 'quest-accept';
    // 中文「接受」比原版 ACCEPT 量出来的文字框宽一点，pre-wrap 会折成两行叠在一起：文字 span 不换行
    for (const n of accept.el.querySelectorAll('.pc-text')) { n.style.whiteSpace = 'nowrap'; n.style.overflow = 'visible'; }
    accept.el.classList.add('pc-quest-accept');
    accept.el.setAttribute('aria-disabled', String(!t || !questActionable(st, t)));
  }
  for (const [key, path, flag] of [['quest-show-done', 'ToggleShowCompleted', 'showDone'], ['quest-show-locked', 'ToggleShowLocked', 'showLocked']]) {
    const h = v.get(QUEST + '/QuestList/Filters/' + path); if (!h) continue;
    bindPCButton(h, () => { ctx[flag] = !ctx[flag]; ctx.refresh(); }, path); h.el.dataset.pcCommand = key; h.el.setAttribute('aria-pressed', String(!!ctx[flag]));
  }
}
