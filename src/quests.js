// 原版任务引擎。数据来自 tools/build_quests.py（tarkov.dev pve/tasks + 中文本地化），本文件只管状态、前置、目标计数、奖励和失败。
// 存档：profile.quests = {tasks:{id:{s,t,obj:{目标id:数量},fin}}, items:[{id,n}], offers:{商人:[模板]}, traders:{}, legacy}
// 状态：locked 锁定 / available 可接 / started 进行中 / ready 可交付 / success 完成 / fail 失败
import { canPlayTradeSound, questSound } from './tradeQuestSounds.js';
import { ITEMS, BY_ID, LOOT_TABLES, makeItem } from './items.js';
import {SkyRaid,SKY_TEMPLATES} from './fallingSkies.js';
import {TicketRaid,TICKET_TEMPLATES,TICKET_REGULAR} from './ticketStory.js';
import {MazeStoryRaid,MAZE_ITEMS} from './mazeStory.js';
import {BoreasRaid,BOREAS_ITEMS} from './boreasStory.js';
import {InvestigationRaid,syncInvestigationItems} from './investigations.js';
import {CASE_TEMPLATES} from './investigationData.js';
import {clearLost} from './chapterOps.js';
const chapterLoot=new Set([...Object.keys(SKY_TEMPLATES),...Object.keys(TICKET_TEMPLATES),...Object.keys(MAZE_ITEMS),...Object.keys(CASE_TEMPLATES),...Object.keys(BOREAS_ITEMS)]);
import { markRaid, fromTree, capacity } from './itemTree.js';
import { renew } from './gearMods.js';
import { meetsBuild } from './gunstats.js';
import { loadWeights } from './weight.js';
import { loadBallistics } from './ballistics.js';
import { canDiscard, walkGrid, transaction } from './inventory.js';
import { post, bindTasks } from './mail.js';
import { levelInfo, addSkillLevels, skillInfo, SKILLS } from './progression.js';
import { applyServiceStanding } from './traderStanding.js';
import { withTerminalQuestItems } from './terminalCampaign.js';
import {terminalAction,applyTerminalAction,settleTerminal} from './terminalRun.js';
import { TERMINAL_TASKS, registerTerminalTask, exclusiveTerminalTask } from './terminalQuestData.js';
import { clearedTicketBranch } from './ticketStory.js';
import { readStory, storySurvival, storyTransitZone, storyKill, hasStoryEvent, PortCall, surveyTourLabs } from './story.js';

export const QUEST_DATA = { tasks: [], byId: {}, questItems: {}, meta: {}, byTrader: {}, unlockedBy: {}, ready: false };
export const ROUBLE = '5449016a4bdc2d6f028b456f';
const CURRENCY = { '5449016a4bdc2d6f028b456f': 'rouble', '5696686a4bdc2da3298b456a': 'dollar', '569668774bdc2da2298b4568': 'euro' };
// 原版条件里只在服务端判定的部分，本作用固定值代替（见 analysis/quests/REPORT.md）
export const QUEST_RULES = { plantSeconds: 5, markSeconds: 4, runnerSeconds: 420 };
const STATUS_WORD = { complete: 'success', active: 'started', failed: 'fail' };

// 本机中、英文目标均明确要求同局。只分组这些目标，不靠译文匹配，不影响同名另一阵营。
const ONE_RAID = new Set([
  '6397ae22e301557ae24cbfe7', '63a9ad4cc31b00242d28a99d', '6397af5cf376f0344e457120', // 以牙还牙：同局消灭目标、放信号和幸存撤离
  '6a7af67630b640e1392221b7', '6a7af6808295795b9de6d790', // 双手插袋
  '6744a4e6c8a456e74064e7d7', // 稳定业务：同局七杀，另列的撤离仍按原状态表
  '5d25d09286f77444001e284c', // 生存者之路 - 硬汉
  '63aaccae87413d64ae079631', '639285879444fb141f4e6f25', // 管理者（BEAR）
  '626c317e05f287031503c7fd', '626c318147ea7f506e5493c7', '626c3183af14a41d9a1f4ea7', // 流浪狗
  '6a4532e48e82d8ffea0c3eb0', // 猎人之路 - 控制
  // 新路线，新机遇：两处侦察和指定转移缺一不可。目的地尚未接入，不开放捷径。
  '66aa5be8035c6a410dc570b2', '66aa5b2cecad9c067780924b', '66aa5bb281dff8466b076894',
]);
function clearPartial(p, t, group) {
  const row = questState(p).tasks[t.id];
  if (row?.s !== 'started' || group.every(o => objectiveDone(p, t, o))) return false;
  let changed = false;
  for (const o of t.linkedRaid ? t.objectives : group) if (row.obj[o.id]) { delete row.obj[o.id]; changed = true; }
  return changed;
}

// 艰难抉择要求虐待狂进行中，且不能杀 Sanitar。只认本条任务记录，不追溯接猎杀任务以前的战绩。
const HUNT = '5edab4b1218d181e29451435', PROTECT = '5edac34d0bb72a50635c2bfa', SANITAR_KILL = '5edab5a6cecc0069284c0ec2';
function sanitarConflict(q, id) {
  if (id === HUNT) return q.tasks[PROTECT]?.s === 'success';
  if (id !== PROTECT) return false;
  const hunt = q.tasks[HUNT];
  return hunt?.s === 'success' || hunt?.obj?.[SANITAR_KILL] >= 1;
}

export function initQuests(data) {
  data = withTerminalQuestItems(data);
  data = {...data,items:{...TICKET_REGULAR,...data.items},questItems:{...SKY_TEMPLATES,...TICKET_TEMPLATES,...MAZE_ITEMS,...CASE_TEMPLATES,...BOREAS_ITEMS,...data.questItems}};
  QUEST_DATA.tasks = data.tasks; QUEST_DATA.meta = data.meta; QUEST_DATA.questItems = data.questItems;
  QUEST_DATA.byId = {}; QUEST_DATA.byTrader = {}; QUEST_DATA.unlockedBy = {};
  // Story tasks are indexed by the same IDs as saved progress. They have no
  // trader, no direct accept/turn-in and do not affect the merchant counts.
  for (const t of TERMINAL_TASKS) QUEST_DATA.byId[t.id] = t;
  for (const t of data.tasks) {
    if (QUEST_DATA.byId[t.id]?.terminal) throw Error('码头剧情与商人任务 ID 冲突 · ' + t.id);
    QUEST_DATA.byId[t.id] = t;
    (QUEST_DATA.byTrader[t.trader] ??= []).push(t);
    for (const tr of t.finish?.traders || []) QUEST_DATA.unlockedBy[tr] = t.id;
  }
  // 本作补的原版物品（PMC 狗牌等，定义在任务数据 items 里）
  for (const [tpl, d] of Object.entries(data.items || {})) if (!ITEMS[tpl]) { ITEMS[tpl] = { ...d, key: tpl }; BY_ID[tpl] = ITEMS[tpl]; }
  // 任务物品注册成普通物品（cat quest），能进背包、不能出售
  for (const [tpl, q] of Object.entries(data.questItems)) {
    if (ITEMS[tpl] && Number.isFinite(q.weight)) ITEMS[tpl].weight = q.weight;
    if (ITEMS[tpl]) { Object.assign(ITEMS[tpl], { cat: 'quest', quest: true, desc: ITEMS[tpl].desc || q.desc }); BY_ID[tpl] = ITEMS[tpl]; continue; }   // 物品库里登记成普通交易品的 (铁鸟坠落的两件): 照样是任务物品, 不然撤离时不进任务仓库
    const d = { id: tpl, key: tpl, name: q.name, short: q.short, desc: q.desc, cat: 'quest', sub: 'Quest items', price: 0, w: q.w || 1, h: q.h || 1, quest: true };
    if (Number.isFinite(q.weight)) d.weight = q.weight;
    ITEMS[tpl] = d; BY_ID[tpl] = d;
  }
  // 物品库先于任务载入。按旧 sub 生成的通用科技表仍含「铁鸟坠落」两件，
  // 会让没接任务的玩家从森林电脑里摸到。只清理回退表，不改 PC 快照和任务刷点。
  for (const [name, rows] of Object.entries(LOOT_TABLES)) {
    const keep = rows.filter(([key]) => !ITEMS[key]?.quest && !data.questItems[ITEMS[key]?.id]);
    if (keep.length !== rows.length) LOOT_TABLES[name] = keep.length ? keep : [['tape', 1]];
  }
  QUEST_DATA.ready = true; bindTasks(QUEST_DATA.byId);
  return QUEST_DATA;
}
export async function loadQuests(url = './assets/quests/quests.json') {
  if (/^https?:/.test(globalThis.location?.href || '')) { loadWeights(); loadBallistics(); }   // 改枪任务要枪的重量和初速，大厅里也得有
  if (QUEST_DATA.ready) return QUEST_DATA;
  return initQuests(await (await fetch(url)).json());
}

const finite = (x, d = 0) => Number.isFinite(x) ? x : d;
// 仅保留确实随任务结算寄出的 Epsilon 的信件编号。旧档没有记录不等于漏发。
const PUNISHER6 = '59ca2eb686f77445a80ed049', EPSILON = '59db794186f77448bc595262';
export function questsFrom(data) {
  const q = { tasks: {}, items: [], offers: {}, traders: {}, sold: {}, legacy: data?.legacy || null };
  const story=readStory(data?.story);
  if(story)q.story=story;
  for (const [id, s] of Object.entries(data?.tasks || {})) {
    if (!['started', 'success', 'fail'].includes(s?.s)) continue;
    const obj = {};
    for (const [k, v] of Object.entries(s.obj || {})) if (finite(v) > 0) obj[k] = finite(v);
    q.tasks[id] = { s: s.s, t: finite(s.t), obj, ...(s.fin ? { fin: finite(s.fin) } : {}) };
    if (id === PUNISHER6 && s.s === 'success' && Number.isSafeInteger(s.epsilonMail) && s.epsilonMail > 0) q.tasks[id].epsilonMail = s.epsilonMail;
  }
  for (const it of data?.items || []) if (typeof it?.id === 'string' && finite(it.n) > 0) q.items.push({ id: it.id, n: Math.floor(it.n) });
  for (const [k, v] of Object.entries(data?.offers || {})) if (v && typeof v === 'object') {
    q.offers[k] = {}; for (const [tpl, lvl] of Object.entries(v)) if (/^[0-9a-f]{24}$/.test(tpl)) q.offers[k][tpl] = Math.max(1, Math.min(4, Math.floor(finite(lvl, 1))));
  }
  // 旧版把 RShG-2 预设号误当成商品号。只校正已结算任务的解锁，不重发邮件、货币或物品。
  if (q.tasks['67b45467814ab0ffa000c7e7']?.s === 'success') {
    const offers = (q.offers.prapor ??= {});
    delete offers['67a328326e3613a197068d05'];
    offers['676bf44c5539167c3603e869'] = 4;
  }
  for (const k of Object.keys(data?.traders || {})) q.traders[k] = true;
  for (const [k, v] of Object.entries(data?.sold || {})) if (finite(v) > 0) q.sold[k] = finite(v);
  syncInvestigationItems(q);
  if (story?.ticket?.steps.at(-1) === 'clearance') registerTerminalTask(q, clearedTicketBranch({quests:q}));
  return q;
}
export const questState = p => (p.quests ??= questsFrom(null));
// 旧版本地委托（trading.js 的 24+8 项）不是原版内容：已领的经验 / 好感度 / 卢布保留，进行中的作废。只记录一次。
export function migrateLegacy(p) {
  const q = questState(p); moveQuestItems(p);
  if (q.legacy) return null;
  const dealers = p.career?.dealers || {};
  let done = 0, cancelled = 0;
  for (const s of Object.values(dealers)) {
    done += Math.floor(finite(s.done)); if (s.active) cancelled++;
    s.active = false; s.baseline = 0;
  }
  q.legacy = { done, cancelled, at: Date.now() };
  return done || cancelled ? q.legacy : null;
}

// 旧档: 任务物品以前被当成普通交易品、撤离后留在仓库 / 身上的, 挪进任务物品仓库, 对应的「找到任务物品」目标补上。没有就什么都不改, 每次读档都可以跑
// 安全箱和特殊槽不动: 死了也留着的东西不能算带出来, 下次撤离时 end() 会认
export function moveQuestItems(p) {
  let n = 0;
  for (const g of [p.stash, p.stash?.table, p.loadout?.pockets, p.loadout?.rigGrid, p.loadout?.bpGrid].filter(Boolean)) for (const e of [...walkGrid(g)]) {
    const it = e.item; if (!ITEMS[it.id]?.quest || !QUEST_DATA.questItems[it.id] || !e.grid.remove(it)) continue; n++; addQuestItem(p, it.id, 1);
    const hit = activeTasks(p).flatMap(t => t.objectives.map(o => [t, o])).find(([t, o]) => o.type === 'findQuestItem' && o.qitem === it.id && !objectiveDone(p, t, o));
    if (hit) { const s = questState(p).tasks[hit[0].id]; s.obj[hit[1].id] = (s.obj[hit[1].id] || 0) + 1; }
  }
  return n;
}

// ---------- 状态与前置 ----------
const side = p => p.side || 'USEC';   // 旧存档没有阵营字段：第一人称袖子是 USEC，按 USEC 计
const compare = (a, op, b) => op === '>=' ? a >= b : op === '<=' ? a <= b : op === '>' ? a > b : op === '<' ? a < b : op === '==' ? a === b : a >= b;
const dealerLevel = (p, id, loyalty) => loyalty ? loyalty(p, id).level : 1;
let LOYALTY = null;   // trading.loyalty，由 trading.js 注入，避免循环依赖
export function bindLoyalty(fn) { LOYALTY = fn; }
let MONEY_BONUS = () => 0;   // 藏身处 QuestMoneyReward（hideout.js，由 main.js 注入）
export function bindQuestMoney(fn) { MONEY_BONUS = fn || (() => 0); }
export function doneCount(p, trader) {
  const q = questState(p); let n = 0;
  for (const t of QUEST_DATA.byTrader[trader] || []) if (q.tasks[t.id]?.s === 'success') n++;
  return n;
}
export function traderUnlocked(p, trader) {
  const by = QUEST_DATA.unlockedBy[trader];
  // 解锁任务本身在本作完成不了时不锁商人，否则整条线都没法玩。森林接进来后 Jaeger 照原版要先做「介绍」（森林）;
  // 在那之前就接过他任务的老存档不倒锁
  const q = questState(p);
  return !by || !!QUEST_DATA.byId[by]?.block || !!q.traders[trader] || q.tasks[by]?.s === 'success' || Object.keys(q.tasks).some(id => QUEST_DATA.byId[id]?.trader === trader);
}
// 任务只给另一个阵营、本阵营有一条对应的 (同商人、同进度门槛, build_quests.py 的 twin): 前置和商人货单都看本阵营那条
export const sideTask = (p, id) => { const t = QUEST_DATA.byId[id]; return t && t.faction !== 'Any' && t.faction !== side(p) && t.twin ? t.twin : id; };
// 任务自己的门槛: 角色等级、商人等级 / 好感、剧情进度
function gateReasons(p, t) {
  const out = [], lv = levelInfo(p.career.xp).level;
  if (t.sourceStrict && t.block) out.push('剧情内容尚未补齐：' + t.block);
  if (t.storyEvent && !hasStoryEvent(p,t.storyEvent)) out.push(t.storyEvent==='boreasTransportReported'?'需要在破冰船剧情中向 Mechanic 汇报交通工具的线索':'需要先完成对应的剧情目标');
  if (lv < t.level) out.push('需要角色等级 ' + t.level);
  for (const [tr, kind, op, v] of t.traderReq || []) {
    if (kind === 'level' && !compare(dealerLevel(p, tr, LOYALTY), op, v)) out.push('需要商人等级 ' + v);
    if (kind === 'reputation' && !compare((p.career.dealers?.[tr]?.rep || 0) / 100, op, v)) out.push('需要商人好感度 ' + v);
  }
  // 5.0 补录任务的变量只累计列出的成功任务，同组奖励只计一次。
  if (t.routeProgress) {
    const {credits, need} = t.routeProgress, tasks = questState(p).tasks;
    const n = credits.filter(group => group.some(id => tasks[id]?.s === 'success')).length;
    const standing = (p.career.dealers?.[t.trader]?.rep || 0) / 100;
    if (n < need && !(t.standingAlternative != null && standing >= t.standingAlternative)) {
      out.push('需要指定委托进度 ' + n + '/' + need + (t.standingAlternative == null ? '' : ' 或商人好感度 ' + t.standingAlternative));
    }
  }
  // 原版剧情变量（服务端，增量规则未公开）近似为该商人已完成任务数
  for (const [, op, v] of t.vars || []) {
    const n = doneCount(p, t.trader);
    if (!compare(n, op, v)) out.push('需要剧情进度 ' + v + '（单机版按该商人已完成任务数计：' + n + '）');
  }
  return out;
}
// 前置满足没有。前置任务本作做不完 (block) 的先当作已完成, 免得后面整条线锁死 —— 但它自己的前置照样要做到
function reqMet(p, [id0, sts], seen = new Set(), strict = false) {
  const q = questState(p), id = sideTask(p, id0), t = QUEST_DATA.byId[id], s = q.tasks[id]?.s || 'none', want = sts.map(x => STATUS_WORD[x] || x);
  if (want.includes(s)) return true; if (!t) return false;
  if (strict || t.sourceStrict) return false;   // 新剧情必须真实完成前置，未移植不等于完成
  if (t.faction !== 'Any' && t.faction !== side(p)) return true;   // 只给另一个阵营、又没有对应的: 这个阵营永远做不了, 不拿它卡人
  return !!t.block && s !== 'fail' && !gateReasons(p, t).length && !seen.has(id) && (seen.add(id), (t.req || []).every(r => reqMet(p, r, seen)));
}
export const skippedReqs = (p, t) => t.sourceStrict ? [] : (t.req || []).map(([id]) => QUEST_DATA.byId[sideTask(p, id)]).filter(x => x?.block && !x.sourceStrict && questState(p).tasks[x.id]?.s !== 'success');
export function lockReasons(p, t, now = Date.now()) {
  const q = questState(p), out = [];
  if (sanitarConflict(q, t.id)) out.push(t.id === PROTECT ? '已消灭 Sanitar，不能再保护他' : '已完成「艰难抉择」');
  if (t.faction !== 'Any' && t.faction !== side(p)) out.push('仅限 ' + t.faction + ' 阵营');
  const own = gateReasons(p, t); out.push(...own.filter(x => x.startsWith('需要角色等级')));
  if (!traderUnlocked(p, t.trader)) out.push('需要先解锁商人');
  for (const r of t.req || []) {
    const sts = r[1]; let id = sideTask(p, r[0]);
    if (reqMet(p, r, new Set(), !!t.sourceStrict)) continue;
    if (t.sourceStrict) {
      const prior = QUEST_DATA.byId[id];
      out.push((sts.includes('failed') ? '需要任务失败：' : sts.includes('active') ? '需要进行中：' : '需要完成：') + (prior?.name || id) + (prior?.block ? '（' + prior.block + '）' : ''));
      continue;
    }
    for (const seen = new Set(); QUEST_DATA.byId[id]?.block && !seen.has(id) && q.tasks[id]?.s !== 'fail';) { seen.add(id); const up = (QUEST_DATA.byId[id].req || []).find(x => !reqMet(p, x)); if (!up) break; id = sideTask(p, up[0]); }   // 卡在做不完的任务前面那条: 直接写要做的是哪条
    const stuck = QUEST_DATA.byId[id]; if (stuck?.block && q.tasks[id]?.s !== 'fail') { const g = gateReasons(p, stuck); if (g.length) { for (const x of g) if (!out.includes(x) && !own.includes(x)) out.push(x); continue; } }   // 做不完的那条卡在它自己的门槛上: 写门槛, 别让人去做它
    out.push((sts.includes('failed') ? '需要任务失败：' : sts.includes('active') ? '需要进行中：' : '需要完成：') + (QUEST_DATA.byId[id]?.name || id));
  }
  out.push(...own.filter(x => !x.startsWith('需要角色等级')));
  if (t.delay && t.req?.length) {
    const fin = Math.max(0, ...t.req.map(([id]) => q.tasks[sideTask(p, id)]?.fin || 0));
    const wait = fin + t.delay[0] * 1000 - now;
    if (wait > 0) out.push('商人准备中，约 ' + Math.ceil(wait / 60000) + ' 分钟后可接');
  }
  return out;
}
export function objectiveGoal(o) { return Math.max(1, o.count ?? 1); }
export function objectiveValue(p, t, o) {
  const st = questState(p).tasks[t.id];
  switch (o.type) {
    case 'traderLevel': return dealerLevel(p, o.trader, LOYALTY) >= o.level ? 1 : 0;
    case 'traderStanding': return o.trader && compare((p.career.dealers?.[o.trader]?.rep || 0) / 100, o.op, o.value) ? 1 : 0;
    case 'skill': return skillInfo(p.career.skills?.[o.skill]).level >= o.level ? 1 : 0;
    case 'taskStatus': { if (o.deferred) return 1; const s = questState(p).tasks[o.task]?.s; return o.status.some(x => (STATUS_WORD[x] || x) === s) ? 1 : 0; }   // deferred: 指向没收录的任务（别的地图），先当作已满足
    case 'dialogue': return 1;
    default: return st?.obj?.[o.id] || 0;
  }
}
export function objectiveDone(p, t, o) {
  if (['traderLevel', 'traderStanding', 'skill', 'taskStatus', 'dialogue'].includes(o.type)) return objectiveValue(p, t, o) >= 1;
  return objectiveValue(p, t, o) >= objectiveGoal(o);
}
export function status(p, t, now = Date.now()) {
  const s = questState(p).tasks[t.id];
  if (t.terminal) return s?.s || 'locked';
  if (s?.s === 'success' || s?.s === 'fail') return s.s;
  // 旧档原样读入；冲突的未领奖分支不能再提交，实际失败落账交给 checkFailures。
  if (s?.s === 'started' && sanitarConflict(questState(p), t.id)) return 'started';
  if (s?.s === 'started') return t.objectives.every(o => o.optional || objectiveDone(p, t, o)) ? 'ready' : 'started';
  return lockReasons(p, t, now).length ? 'locked' : 'available';
}
export function tasksFor(p, trader, filter = s => s !== 'locked') {
  return (QUEST_DATA.byTrader[trader] || []).map(t => ({ t, s: status(p, t) })).filter(r => filter(r.s, r.t));
}
export function activeTasks(p) {
  const q = questState(p);
  return Object.entries(q.tasks).filter(([, s]) => s.s === 'started').map(([id]) => QUEST_DATA.byId[id]).filter(t=>t&&!t.terminal);
}

// ---------- 接取 / 交付 / 奖励 ----------
const failed = error => ({ ok: false, error });
export function acceptQuest(p, id, now = Date.now()) {
  const t = QUEST_DATA.byId[id]; if (!t) return failed('任务不存在');
  if (t.terminal) return failed('请在海岸线核验与本路线对应的通行凭据');
  const s = status(p, t, now); if (s !== 'available') return failed(s === 'locked' ? lockReasons(p, t, now)[0] : '已接取');
  beforeQuestChange(p);
  questState(p).tasks[id] = { s: 'started', t: now, obj: {} };
  const given = grant(p, t.start || {}); post(p, t.trader, { k: 'start', q: id }, given.parcel, now);
  checkFailures(p);
  if (questState(p).tasks[id].s === 'started') questSound('started');
  return { ok: true, given };
}
// 东西 (含卢布、任务物品) 照离线端不直接入库: 收进 out.parcel, 由调用的地方随商人的来信发出去 (mail.js), 玩家自己领
function giveItems(rows, out) {
  const { parcel } = out;
  for (const r of rows || []) {
    if (r.missing) { out.missing.push(r.missing + ' ×' + r.n); continue; }
    if (r.tpl === ROUBLE) { const n = Math.round(r.n * (1 + MONEY_BONUS())); parcel.rub += n; out.money += n; continue; }   // 情报中心「任务金钱奖励提升」
    const d = BY_ID[r.tpl]; if (!d) { out.missing.push(r.tpl + ' ×' + r.n); continue; }
    if (d.quest) { const it = makeItem(d.key); it.count = r.n; parcel.items.push(it); out.items.push(d.name + ' ×' + r.n); continue; }
    const stack = d.stack || CURRENCY[r.tpl];
    if (stack) {
      let left = r.n; const per = d.stack || r.n;
      while (left > 0) { const it = markRaid(makeItem(d.key, Math.min(per, left))); parcel.items.push(it); left -= it.count; }
    } else for (let i = 0; i < r.n; i++) { const it = markRaid(r.tree ? fromTree(d.key, r.tree) : makeItem(d.key)); if (d.cat === 'weapon' && d.mag) it.loaded = r.tree ? capacity(it) : d.mag; renew(it); parcel.items.push(it); }   // tree: 奖励写明装法的整枪 (原版预设)
    out.items.push((r.name || d.name) + ' ×' + r.n);
  }
}
export function grant(p, rw) {
  const q = questState(p), out = { xp: 0, money: 0, items: [], missing: [], standing: [], skills: [], offers: 0, traders: [], parcel: { items: [], rub: 0 } };
  if (rw.xp) { p.career.xp += rw.xp; out.xp = rw.xp; }
  for (const [tr, v] of rw.standing || []) {
    if (!Number.isFinite(v)) continue;
    if (applyServiceStanding(p.career, tr, v)) { out.standing.push([tr, v]); continue; }
    if (!Object.hasOwn(p.career.dealers || {}, tr)) continue;
    const s = p.career.dealers[tr]; if (!s) continue;
    const lo = tr === 'fence' ? -700 : 0;
    s.rep = Math.max(lo, Math.min(600, Math.round((s.rep || 0) + v * 100)));
    out.standing.push([tr, v]);
  }
  giveItems(rw.items, out);
  for (const [skill, n] of rw.skills || []) if (addSkillLevels(p.career, skill, n)) out.skills.push([skill, n]);
  for (const [tr, lvl, tpl] of rw.offers || []) { (q.offers[tr] ??= {})[tpl] = lvl; out.offers++; }
  for (const tr of rw.traders || []) { q.traders[tr] = true; out.traders.push(tr); }
  return out;
}
export function completeQuest(p, id, now = Date.now()) {
  const t = QUEST_DATA.byId[id]; if (!t) return failed('任务不存在');
  if (t.sourceStrict && t.block) return failed('剧情内容尚未补齐：' + t.block);
  if (status(p, t) !== 'ready') return failed('尚未完成全部目标');
  beforeQuestChange(p);
  const s = questState(p).tasks[id]; s.s = 'success'; s.fin = now;
  const given = grant(p, { ...(t.finish || {}), xp: t.xp });
  const sent = post(p, t.trader, { k: 'done', q: id }, given.parcel, now);
  if (id === PUNISHER6 && given.parcel.items.some(it => ITEMS[it.id]?.id === EPSILON)) s.epsilonMail = sent.i;
  checkFailures(p);
  questSound('success');
  return { ok: true, given };
}
export function restartQuest(p, id) {
  const t = QUEST_DATA.byId[id], s = questState(p).tasks[id];
  if (!t?.restartable || s?.s !== 'fail') return failed('不能重新开始');
  delete questState(p).tasks[id]; return { ok: true };
}
function failTask(p, t, now = Date.now()) {
  const s = questState(p).tasks[t.id] ??= { obj: {} };
  if (s.s === 'success' || s.s === 'fail') return false;
  s.s = 'fail'; s.fin = now; post(p, t.trader, { k: 'fail', q: t.id }, grant(p, t.failOut || {}).parcel, now);
  questSound('fail');
  return true;
}
// taskStatus 失败条件（选择分支等）：别的任务到达指定状态时本任务失败
export function checkFailures(p) {
  const failedNow = [];
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const t of activeTasks(p)) {
      if (sanitarConflict(questState(p), t.id) && failTask(p, t)) { failedNow.push(t); changed = true; continue; }
      for (const f of t.fail || []) {
        if (f.type === 'taskStatus' && objectiveValue(p, t, f) >= 1 && failTask(p, t)) { failedNow.push(t); changed = true; break; }
      }
    }
    if (!changed) break;
  }
  return failedNow;
}

// 交付：仓库里（含容器内）符合条件的物品；卢布从余额扣
export const keysOf = tpls => new Set((tpls || []).map(t => BY_ID[t]?.key).filter(Boolean));
function matches(o, it) {
  const d = ITEMS[it.id];
  if (o.fir && !it.foundInRaid) return false;
  if (o.build && !meetsBuild(it, o.build)) return false;   // 改枪任务：人机工效、后坐等全部达标才算 (离线端 0x27abd70)
  if (o.dogtag && (it.dogtag?.level || 0) < o.dogtag) return false;   // 狗牌等级要求（原版 dogTagLevel）
  if (o.dur && d?.dur && it.dur != null) { const pct = 100 * it.dur / d.dur; if (pct < o.dur[0] || pct > o.dur[1]) return false; }
  return true;
}
export function deliverable(p, t, o) {
  const keys = keysOf(o.items), rows = [];
  if (o.type === 'giveQuestItem') { const n = questState(p).items.find(x => x.id === o.qitem)?.n || 0; return { n, rows }; }
  if (o.items?.length === 1 && o.items[0] === ROUBLE) return { n: p.money, rows, money: true };
  let n = 0;
  for (const g of [p.stash, p.stash.table].filter(Boolean)) for (const e of walkGrid(g)) {
    const it = e.item; if (!keys.has(it.id) || e.locked || !e.grid.canMove(it) || !canDiscard(it) || !matches(o, it)) continue;
    rows.push(e); n += it.count || 1;
  }
  return { n, rows };
}
// 只跟踪已接任务中随等级、信誉、技能和其他任务变化的目标，不写回存档。
const derivedGoals = new Set(['traderLevel', 'traderStanding', 'skill', 'taskStatus']);
function watchGoals(p, tasks) {
  const audio = globalThis.sdc?.audio;
  if (!audio?.ctx || !p.quests?.tasks) return;
  const watching = [];
  for (const t of tasks || activeTasks(p)) for (const o of t.objectives) {
    if (!o.block && !o.deferred && derivedGoals.has(o.type) && !objectiveDone(p, t, o)) {
      watching.push([t, o, p.quests.tasks[t.id]]);
    }
  }
  if (!watching.length) return;
  return () => {
    for (let i = watching.length - 1; i >= 0; --i) {
      const [t, o, s] = watching[i];
      if (p.quests?.tasks[t.id] === s && s.s === 'started') {
        if (!objectiveDone(p, t, o)) continue;
        questSound(!o.optional && status(p, t) === 'ready' ? 'ready' : 'subtask', audio);
      }
      watching.splice(i, 1);
    }
    return watching.length;
  };
}
// 只能在变更前取基线；只读查询、翻列表、加载旧档均不触发。
export function beforeQuestChange(p) {
  if (!canPlayTradeSound(globalThis.sdc?.audio)) return;
  const check = watchGoals(p);
  if (check) queueMicrotask(check);
}
// 仅响应本次写入跨过目标值，不在列表刷新、导入旧档或只增加部分计数时播放。
function progress(p, t, o, s, value, audio = globalThis.sdc?.audio) {
  const goal = objectiveGoal(o), old = s.obj[o.id] || 0;
  s.obj[o.id] = value;
  if (old >= goal || value < goal || o.block || !canPlayTradeSound(audio)) return;
  queueMicrotask(() => {
    if (p.quests?.tasks[t.id] !== s || s.s !== 'started' || (s.obj[o.id] || 0) < goal) return;
    questSound(!o.optional && status(p, t) === 'ready' ? 'ready' : 'subtask', audio);
  });
}
export function handOver(p, id, objId) {
  const t = QUEST_DATA.byId[id], o = t?.objectives.find(x => x.id === objId);
  if (!o || !['giveItem', 'giveQuestItem', 'buildWeapon'].includes(o.type)) return failed('目标无效');
  if (questState(p).tasks[id]?.s !== 'started') return failed('任务未进行');
  if (sanitarConflict(questState(p), id)) return failed('已选择另一条任务路线');
  const s = questState(p).tasks[id], need = objectiveGoal(o) - (s.obj[o.id] || 0);
  if (need <= 0) return failed('已交付');
  const have = deliverable(p, t, o); if (!have.n) return failed('仓库里没有符合条件的物品');
  let given = 0;
  if (o.type === 'giveQuestItem') {
    const row = questState(p).items.find(x => x.id === o.qitem); given = Math.min(need, row.n); row.n -= given;
    questState(p).items = questState(p).items.filter(x => x.n > 0);
  } else if (have.money) { given = Math.min(need, p.money); p.money -= given; }
  else {
    const ok = transaction([...new Set(have.rows.map(e => e.grid))], () => {
      for (const e of have.rows) {
        if (given >= need) break;
        const it = e.item, c = it.count || 1;
        if (ITEMS[it.id].stack && c > need - given) { it.count -= need - given; given = need; break; }
        if (!e.grid.remove(it)) return false;
        given += c;
      }
      return true;
    });
    if (!ok) return failed('物品已移动');
    given = Math.min(given, need);
  }
  progress(p, t, o, s, (s.obj[o.id] || 0) + given);
  return { ok: true, given };
}
export function addQuestItem(p, tpl, n = 1) {
  const q = questState(p), row = q.items.find(x => x.id === tpl);
  if (row) row.n += n; else q.items.push({ id: tpl, n });
}
// sellItem 目标：接取后卖给商人的指定物品数量
export function onSell(p, dealer, items) {
  for (const t of activeTasks(p)) for (const o of t.objectives) {
    if (o.type !== 'sellItem' || (o.sellTo && dealer !== o.sellTo)) continue;
    const keys = keysOf(o.items);
    let n = 0; for (const it of items) if (keys.has(it.id) && matches(o, it)) n += it.count || 1;
    if (n) { const s = questState(p).tasks[t.id]; progress(p, t, o, s, Math.min(objectiveGoal(o), (s.obj[o.id] || 0) + n)); }
  }
}
// 任务解锁的商品（本作物品库里有的）
export function unlockedOffers(p, trader) {
  return Object.keys(questState(p).offers[trader] || {}).map(tpl => BY_ID[tpl]).filter(Boolean);
}

// ---------- 战局 ----------
export function inZone(z, x, y, zz) {
  if (z.y0 != null && z.y1 != null && (y < z.y0 - 1.5 || y > z.y1 + 1.5)) return false;
  if (z.poly) {
    let inside = false; const P = z.poly, R = .366;   // 离线端是人的胶囊 (半径 0.366) 碰到触发盒就算, 不是中心点进去才算
    for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      const [xi, zi] = P[i], [xj, zj] = P[j], ex = xj - xi, ez = zj - zi, t = Math.max(0, Math.min(1, ((x - xi) * ex + (zz - zi) * ez) / (ex * ex + ez * ez || 1)));
      if (Math.hypot(x - xi - ex * t, zz - zi - ez * t) <= R) return true;
      if ((zi > zz) !== (zj > zz) && x < (xj - xi) * (zz - zi) / (zj - zi) + xi) inside = !inside;
    }
    return inside;
  }
  if (z.y0 == null && Math.abs(y - z.c[1]) > 3) return false;
  return Math.hypot(x - z.c[0], zz - z.c[2]) <= (z.r || 3);
}
const onMap = (o, map) => !o.maps || o.maps.includes(map);
// 有方向的转移必须是实际出口，不能拿同地图另一条线或普通撤离抵数。
function carriesRouteKey(o, loadout) {
  if (!o.routeKey) return true;
  for (const {item} of loadout?.walk?.(true) || []) if (ITEMS[item.id]?.id === o.routeKey) return true;
  return false;
}
function routeMatches(o, map, r) {
  if (o.routeId != null && r.transit?.id !== o.routeId) return false;
  return r.result === 'transit' && onMap(o, map) && r.exit === o.exitRoute &&
    r.transit?.name === o.exitRoute && r.transit.to === o.toMap && carriesRouteKey(o, r.loadout);
}
function priorDone(p, t, o) {
  const ids = [...(o.afterGoal ? [o.afterGoal] : []), ...(o.afterGoals || [])];
  return ids.every(id => {
    const prior = t.objectives.find(x => x.id === id);
    return !!prior && objectiveDone(p, t, prior);
  });
}
const targetOf = bot => bot.boss ? (bot.role || 'bossKilla') : bot.pmc ? (bot.side === 'BEAR' ? 'Bear' : 'Usec') : 'Savage';
function targetMatch(o, bot) {
  const tg = targetOf(bot), list = o.targets || [];
  if (list.includes('Any')) return true;
  if (list.includes(tg) || bot.role && list.includes(bot.role) /* 首领的护卫: 平时算 Scav, 也有点名要杀护卫的 */ || bot.role === 'pmcBot' && list.includes('PmcBot') || bot.role === 'exUsec' && list.includes('ExUsec')) return true;   // 掠夺者既算 Scav, 也有点名要杀他们的任务
  if (bot.pmc && list.includes('AnyPmc')) return true;
  return false;
}
// ---------- 条件: 时段、状态、穿戴 ----------
// [22, 7] = 22:00 到次日 7:00
export function inHours(h, [from, to]) { return from <= to ? h >= from && h < to : h >= from || h < to; }
// 玩家 / 敌人身上现在有没有这个状态 (原版效果名)。兴奋剂 = 正在起作用的增益, 手雷震的那条不算 (addBuffs 加的才带 skill 字段)
const STIM = '5448f3a64bdc2d60728b456a Name';
export function playerHas(pl, fx) {
  const b = pl?.body; if (!b) return false;
  if (fx === 'Pain') return b.pain > 0 || !!b.inPain?.();
  if (fx === 'Tremor') return !!(b.tremor || b.tremorBuff);
  if (fx === 'Dehydration') return pl.hydration <= 0;
  if (fx === STIM) return (pl.buffs || []).some(x => 'skill' in x && !(x.delay > 0) && x.left > 0);
  return false;
}
export function enemyHas(bot, fx) { return fx === 'Stun' && bot.blindT > 0; }   // 被闪光弹闪瞎 (botnade.js)
// 状态要一直保持 o.seconds 秒 (脱水 5 分钟): 断了从头计
function holdEffect(q, t, o, dt) {
  if (o.timedEffect) {
    const b = q.raid?.player?.body;
    const e = b?.effects?.find(x => x.type === o.timedEffect.type && x.part === o.timedEffect.part);
    if (!b?.dead && e?.left > 0 && e.stacks > 0 && Number.isFinite(e.age) && e.age >= o.seconds) q.bump(t, o, 1, o.text);
    return;
  }
  const on = (o.effects || []).every(e => playerHas(q.raid?.player, e)), k = q.held[o.id] = on ? (q.held[o.id] || 0) + dt : 0;
  if (k >= (o.seconds || 1)) q.bump(t, o, 1, o.text);
}
// 身上穿的 (连同装在头盔 / 枪上的附件), 包里装的不算
function wornKeys(l) { const out = new Set(), add = it => { if (!it) return; out.add(it.id); for (const c of Object.values(it.mods || {})) add(c); }; for (const it of Object.values(l?.slots || {})) add(it); return out; }
// 原版的 [[A, B], [C]]: 「A 和 B 一起」或者「C」, 组之间任选一组、组里要齐; 没有组 = 没有要求。notWear 一件都不能有
export function wornFor(l, o) {
  if (!o.wear?.length && !o.notWear?.length) return true; if (!l) return false; const worn = wornKeys(l), on = t => worn.has(BY_ID[t]?.key);
  return (!o.wear?.length || o.wear.some(g => g.every(on))) && !(o.notWear || []).some(on);
}
const modsFor = (gun, o) => !o.mods?.length || o.mods.some(g => g.every(t => gun?.id === BY_ID[t]?.key || hasMod(gun, BY_ID[t]?.key)));
// 失败条件没有译文的 (原表只有编号): 用目标名拼一句
export const failText = f => f.text && !/^[0-9a-f]{24}$/.test(f.text) ? f.text : f.type === 'shoot' ? '击杀了 ' + [...new Set((f.targetText || []).filter(x => !/^boss|^follower/.test(x)).map(x => x.replace(/[：:]$/, '')))].slice(0, 6).join('、') + ((f.targetText || []).length > 6 ? ' 等' : '') : f.type === 'taskStatus' ? '任务「' + (QUEST_DATA.byId[f.task]?.name || f.task) + '」完成' : '';
// 地图尚无对应敌人或下挂发射器时，保留来源限制。仅接收明确有原目标的击杀；
// 目标缺失或武器列表被重新生成为空时，不能让普通击杀顶替。
const trackable = o => !o.block || (o.type === 'shoot' && o.kill && (
  (o.exactKill === 'role' && o.targets?.length === 1 && o.targets[0] !== 'Any') ||
  (o.exactKill === 'weapon' && o.weapons?.length === 1)));
// 一局一个：kill / hit / tick / 交互 / 结算。立即生效的（击杀、到达、标记、放置）直接写进存档，
// 找到物品 / 任务物品 / 撤离只有成功撤离才算（原版「战局中找到」规则）。
export class QuestRaid {
  constructor(p, { map, scav = false } = {}) {
    this.p = p; this.map = map; this.scav = scav; this.notes = []; this.done = new Set(); this.held = {}; this.action = null; this.raid = null;
    if(map==='shoreline'&&!scav)this.portCall=new PortCall(this,inZone);
    if((map==='shoreline'||map==='labyrinth')&&!scav)this.mazeStory=new MazeStoryRaid(this,inZone);
    if(!scav&&['ground_zero','ground_zero_high','woods','lighthouse','reserve','customs'].includes(map))this.boreas=new BoreasRaid(this,inZone,makeItem);
    if(!scav)this.cases=new InvestigationRaid(this,inZone);
    if(!scav&&(map==='woods'||map==='shoreline'))this.sky=new SkyRaid(this,inZone,makeItem);
    if(!scav&&['labs','streets','lighthouse','interchange','reserve','woods','factory4_day','factory4_night','customs'].includes(map))this.ticket=new TicketRaid(this,inZone);
    this.tasks = activeTasks(p).filter(t => !t.block || t.objectives.some(o => trackable(o) && onMap(o, map)));
    this.groups = [];
    this.journeys = [];
    this.tasks = this.tasks.filter(t => {
      if (sanitarConflict(questState(p), t.id)) return false;
      if (t.linkedRaid) {
        if (scav || status(p, t) === 'ready') return false;
        // 同一趟必须经指定的转移线进入下一图。直接选目的地不继承上次进度。
        // startRaid 在建好下一局之后才清掉 p.transit，因此重载途中票据也能续上。
        const leg = t.objectives.find(o => o.exitRoute), ticket = p.transit;
        const arrived = ticket && (leg.routeId == null || (ticket.v === 1 && ticket.id === leg.routeId)) &&
          ticket.name === leg.exitRoute && ticket.to === map &&
          map === leg.toMap && onMap(leg, ticket.from) && objectiveDone(p, t, leg) && carriesRouteKey(leg, p.loadout);
        const group = t.objectives.filter(o => !o.optional);
        if (!arrived) clearPartial(p, t, group);
        if (!arrived && !onMap(leg, map)) return false;
        this.journeys.push({t, leg, group});
      }
      const group = t.objectives.filter(o => ONE_RAID.has(o.id));
      if (!group.some(o => onMap(o, map))) return true;
      // 已达标未交的硬汉不因以后另一局用药而失败；达标当局仍执行原用药失败规则。
      if (status(p, t) === 'ready') return false;
      clearPartial(p, t, group);  // 旧档或上次未正常结算的半组不能带入新尝试
      this.groups.push([t, group]);
      return true;
    });
    this.watchGoals = watchGoals(p, this.tasks);
    this.goalTime = 0;
    this.startUids = null;
  }
  attach(raid) { this.raid = raid; this.startUids = new Set(raid.loadout.allItems().map(it => it.uid)); }
  objectives(types) {
    const out = [];
    for (const t of this.tasks) {
      if (questState(this.p).tasks[t.id]?.s !== 'started') continue;
      for (const o of t.objectives) if (types.includes(o.type) && trackable(o) && onMap(o, this.map) && priorDone(this.p, t, o) && !objectiveDone(this.p, t, o)) out.push([t, o]);
    }
    return out;
  }
  bump(t, o, n = 1, msg = '') {
    const s = questState(this.p).tasks[t.id]; if (!s) return;
    const goal = objectiveGoal(o), v = Math.min(goal, (s.obj[o.id] || 0) + n);
    progress(this.p, t, o, s, v, this.raid?.audio);
    this.note((msg || o.text) + '  ' + v + ' / ' + goal + (v >= goal ? '  ✓' : ''), t);
  }
  note(text, t) { const line = (t ? '「' + t.name + '」' : '') + text; this.notes.push(line); this.raid?.hud?.feed?.('任务 · ' + line); }
  wearOk(o) { return wornFor(this.raid?.loadout, o); }
  hour() { return this.raid?.map?.tod?.hour ?? this.raid?.sky?.hour ?? 11.52; }   // 室内图没有天空, 用开局选的钟点 (没选 = 11:31)
  shot(bot, { part, dist, weapon, kill }) {
    if(kill){
      this.ticket?.kill(bot);
      this.cases?.kill(bot);
      this.boreas?.kill(bot);
      const note=storyKill(this.p,this.map,this.scav);
      if(note)this.note(note);
    }
    const pl = this.raid?.player;
    for (const [t, o] of this.objectives(['shoot'])) {
      if (o.kill !== kill || !targetMatch(o, bot)) continue;
      if (o.parts && !o.parts.includes(part)) continue;
      if (o.dist && !compare(dist, o.dist[0], o.dist[1])) continue;
      if (o.exactKill==='weapon' && o.weapons?.length!==1) continue;
      if (o.weapons?.length && !keysOf(o.weapons).has(weapon?.id)) continue;
      if (!modsFor(weapon, o)) continue;
      if (o.hours && !inHours(this.hour(), o.hours)) continue;
      if (o.zones?.length && pl && !o.zones.some(z => z.m === this.map && inZone(z, pl.x, pl.y, pl.z))) continue;
      if (o.playerFx && !o.playerFx.every(fx => playerHas(pl, fx))) continue;
      if (o.enemyFx && !o.enemyFx.every(fx => enemyHas(bot, fx))) continue;
      if (!this.wearOk(o)) continue;
      this.bump(t, o, 1, o.text || (kill ? '击杀' : '命中'));
    }
    for (const t of this.tasks) for (const f of t.fail || []) {
      // 旧 PvE「声东击西 - 2」是 hit，击伤和击杀都算；其他任务保留原有击杀判定。
      if (!kill && !(t.id==='68341d7d7559f4e6d50bc0db' && f.id==='68341d7d7559f4e6d50bc0e0' && f.kill===false)) continue;
      if (f.type === 'shoot' && targetMatch(f, bot) && onMap(f, this.map) && questState(this.p).tasks[t.id]?.s === 'started') {
        failTask(this.p, t); this.note('任务失败：' + (failText(f) || '击杀了禁止的目标'), t);
      }
    }
  }
  // 用了药品 / 道具 (raid.applyMed): 「不能使用任何医疗物品」这类失败条件
  used(item) {
    const tpl = ITEMS[item?.id]?.id, at = this.raid?.player; if (!tpl) return;
    this.ticket?.signal(item);
    this.boreas?.signal(item);
    if (at) for (const [t, o] of this.objectives(['useItem'])) if (o.items?.includes(tpl) && (o.zones || []).some(z => z.m === this.map && inZone(z, at.x, at.y, at.z))) this.bump(t, o, 1, o.text || '已使用');   // 在目标区域里打信号弹
    for (const t of this.tasks) for (const f of t.fail || []) if (f.type === 'useItem' && f.items?.includes(tpl) && onMap(f, this.map) && questState(this.p).tasks[t.id]?.s === 'started') { failTask(this.p, t); this.note('任务失败：' + (failText(f) || '用了不能用的物品'), t); }
  }
  tick(dt, pl) {
    if (this.watchGoals && (this.goalTime += dt) >= .5) {
      this.goalTime = 0;
      if (!this.watchGoals()) this.watchGoals = null;
    }
    this.portCall?.tick(pl);
    if(this.map==='labs'&&!this.scav)surveyTourLabs(this,pl,inZone);
    for (const [t, o] of this.objectives(['experience'])) holdEffect(this, t, o, dt);
    for (const [t, o] of this.objectives(['visit'])) {
      if ((o.zones || []).some(z => z.m === this.map && inZone(z, pl.x, pl.y, pl.z))) this.bump(t, o, objectiveGoal(o), o.text || '到达地点');
    }
    const a = this.action;
    if(a?.boreas)return this.boreas?.repairTick(dt,pl);
    if (a) {
      if (this.raid?.ended || pl.body?.dead || (!a.investigation&&!priorDone(this.p, a.t, a.o))) { this.action = null; return; }
      if (!inZone(a.zone, pl.x, pl.y, pl.z)) { this.action = null; this.raid?.hud?.message?.('已离开目标区域，操作中断', 2); return; }
      const before=a.investigation&&Math.ceil(a.total-a.el);
      a.el += dt;
      if(a.investigation&&a.el<a.total&&Math.ceil(a.total-a.el)!==before)this.raid?.hud?.message?.(a.verb+'中 · '+Math.ceil(a.total-a.el)+' 秒',1.1);
      if (a.el >= a.total) { this.action = null; if(a.investigation)this.cases?.start(a,true);else this.finishAction(a); }
    }
  }
  // 任务物品撤离后自动进专柜。跨地图放置优先从专柜取，当前战局刚拾取的仍可随身放置。
  interactables(pl) {
    const out = [], l = this.raid?.loadout; if (!l) return out;
    if(this.map==='terminal'){
      const next=terminalAction(this.raid);
      if(next)out.push(next);
    }
    const sky=this.sky?.current(pl);
    if(sky)out.push(sky);
    const ticket=this.ticket?.current(pl);
    if(ticket)out.push(ticket);
    const maze=this.mazeStory?.current(pl);
    if(maze)out.push(maze);
    const boarding=this.boreas?.current(pl);
    if(boarding)out.push(boarding);
    if(this.cases)out.push(...this.cases.current(pl));
    for (const [t, o] of this.objectives(['plantItem', 'plantQuestItem', 'mark'])) {
      const z = (o.zones || []).find(z => z.m === this.map && inZone(z, pl.x, pl.y, pl.z)); if (!z) continue;
      const keys = o.type === 'mark' ? keysOf([o.marker]) : o.type === 'plantQuestItem' ? new Set([o.qitem]) : keysOf(o.items);
      const stored = o.type === 'plantQuestItem' && questState(this.p).items.some(row => row.id === o.qitem && row.n > 0);
      const item = stored ? { id: o.qitem } : l.allItems().find(it => keys.has(it.id) && (o.type !== 'plantItem' || matches(o, it)));
      const label = (o.type === 'mark' ? '标记' : '放置') + (item ? ' ' + (ITEMS[item.id]?.short || ITEMS[item.id]?.name) : '') + ' · ' + t.name;
      out.push({ t, o, z, item, stored, label, x: z.c[0], y: z.c[1], zz: z.c[2] });
    }
    // 同一点有好几个目标时，优先展示当前能做的，避免缺一件就挡住其他目标。
    return out.sort((a, b) => Number(!!b.item) - Number(!!a.item));
  }
  start(entry) {
    if(entry.sky)return this.sky?.start(entry);
    if(entry.chapterKey?.startsWith('terminal-'))return this.map==='terminal'&&applyTerminalAction(this.raid,entry);
    if(entry.chapterKey?.startsWith('maze-'))return this.mazeStory?.start(entry)??false;
    if(entry.chapterKey?.startsWith('boreas-'))return this.boreas?.start(entry)??false;
    if(entry.chapterKey?.startsWith('case-'))return this.cases?.start(entry)??false;
    if(entry.chapterKey)return this.ticket?.start(entry)??false;
    if (this.raid?.ended || this.raid?.player?.body?.dead || !priorDone(this.p, entry.t, entry.o)) return;
    if (!entry.item) { this.raid?.hud?.message?.(entry.o.type === 'mark' ? '需要标记器（MS2000）' : '背包里没有需要放置的物品', 2.5); return; }
    const total = entry.o.type === 'mark' ? QUEST_RULES.markSeconds :
      entry.t.id === '67a09673972c11a3f507731d' && entry.o.plantTime === 10 ? 10 : QUEST_RULES.plantSeconds;
    this.action = { ...entry, zone: entry.z, el: 0, total };
    this.raid?.hud?.message?.((entry.o.type === 'mark' ? '正在标记…' : '正在放置…') + ' ' + total + ' 秒', total);
  }
  finishAction(a) {
    const state = questState(this.p);
    if (this.raid?.ended || this.raid?.player?.body?.dead || state.tasks[a.t.id]?.s !== 'started' ||
        !priorDone(this.p, a.t, a.o) || objectiveDone(this.p, a.t, a.o)) return;
    const missing = () => this.raid?.hud?.message?.('物品无法取出', 2);
    let item = a.item;
    if (a.stored && a.o.type === 'plantQuestItem') {
      // 计时完成才扣，离开区域、取消或中途物品被用掉都不扣也不计进度。
      const i = state.items.findIndex(row => row.id === a.o.qitem && row.n > 0);
      if (i < 0 || !ITEMS[a.o.qitem]?.quest) return missing();
      item = makeItem(a.o.qitem);
      if (!--state.items[i].n) state.items.splice(i, 1);
    } else {
      if (!this.raid?.loadout?.remove(item)) return missing();
      // 当局拾取后直接放置，撤离时背包已没有这件物品，同时结算对应的寻找目标。
      if (a.o.type === 'plantQuestItem') this.foundQuestItem(item.id);
    }
    this.raid.questPlaced?.(item);
    this.bump(a.t, a.o, 1, a.o.text || (a.o.type === 'mark' ? '已标记' : '已放置'));
  }
  foundQuestItem(id) {
    for (const [t, o] of this.objectives(['findQuestItem'])) if (o.qitem === id) {
      this.bump(t, o, 1, o.text || '找到任务物品');
      break;
    }
  }
  // 开局时为进行中的「找到任务物品」目标在原版刷点之一放一件任务物品
  questLoot() {
    const out = [];
    // 四条码头任务共用同一对现场文件。只允许已获许可的 PMC 在任务中自行拾取；
    // 存入任务仓库后不再刷新，不增加通用掉落、结局判定或额外奖励。
    if (!this.scav && this.map === 'terminal') {
      const q = questState(this.p), branch = clearedTicketBranch(this.p);
      const t = TERMINAL_TASKS.find(t => t.branch === branch), s = q.tasks[t?.id];
      if (s?.s === 'started' && s.obj?.permit === 1 && exclusiveTerminalTask(q,t)) {
        for (const [tpl,x,y,z] of [["68ea992027da8dde060ebfef",-177.857,-59.523,256.515],["68ea998f01b9ce77ac07081c",-177.84808,-59.524,256.54114]]) {
          if (!ITEMS[tpl]?.quest || q.items.some(a => a.id === tpl && a.n > 0) ||
              this.raid?.loadout?.allItems?.().some(it => it.id === tpl)) continue;
          out.push({x,y,z,item:markRaid(makeItem(tpl)),quest:[t.id,tpl]});
        }
      }
    }
    for (const [t, o] of this.objectives(['findQuestItem'])) {
      const sp = (o.spawns || []).filter(s => s.m === this.map).flatMap(s => s.p);
      if (!sp.length || !ITEMS[o.qitem]) continue;
      const pos = sp[Math.floor(Math.random() * sp.length)];
      out.push({ x: pos[0], y: pos[1], z: pos[2], item: markRaid(makeItem(o.qitem)), quest: [t.id, o.id] });
    }
    return out;
  }
  // 战局结束：r = {result:'extracted'|'transit'|'died'|'mia', exit, survivedSec, loadout}
  enterTransitZone(point) {
    const text=storyTransitZone(this.p,this.map,this.scav,point);
    if(text)this.note(text);
    if (!this.scav && point) for (const [t, o] of this.objectives(['visit'])) {
      if (o.visitRoute && o.visitRoute === point.name && o.routeId === point.id && o.toMap === point.to) this.bump(t, o);
    }
  }
  end(r, matchStatus) {   // 用战绩的判定（局内经验达标也算幸存）；未传结算状态的旧调用仍按时间
    if(this.map==='terminal')settleTerminal(this,r);
    const p = this.p, moved = r.result === 'transit', ok = r.result === 'extracted' || moved;   // 转移 (transit.js): 这一局到此结束, 找到的东西和任务物品照撤离算
    const status = moved ? 'Transit' : ok ? ((matchStatus == null ? (r.survivedSec ?? 1e9) < QUEST_RULES.runnerSeconds : matchStatus === 'runs') ? 'Runner' : 'Survived') : r.result === 'died' ? 'Killed' : r.result === 'left' ? 'Left' : 'MissingInAction';
    if (ok) {
      for (const [t, o] of this.objectives(['extract'])) {
        if (!o.status.includes(status)) continue;
        // 撤离当下的指定部位状态；受过伤或曾经中毒都不能代替还在生效。
        if (o.exitEffect) {
          const body = this.raid?.player?.body;
          if (!body || body.dead || !body.hasEffect?.(o.exitEffect.type, o.exitEffect.part)) continue;
        }
        if (o.exitRoute && !routeMatches(o, this.map, r)) continue;
        if (o.carryQuest && !questState(p).items.some(x => x.id === o.carryQuest && x.n > 0) &&
            !r.loadout?.allItems().some(it => it.id === o.carryQuest) &&
            !t.objectives.some(x => x.type === 'plantQuestItem' && x.qitem === o.carryQuest && objectiveDone(p, t, x))) continue; // 旧档已放过，原物已经扣除，仍须走指定路线
        if (o.exit && o.exit !== r.exit) continue;
        if (!wornFor(r.loadout || this.raid?.loadout, o)) continue;
        this.bump(t, o, 1, o.text || '撤离');
      }
      const items = r.loadout?.allItems() || [];
      const fresh = items.filter(it => it.foundInRaid && (!this.startUids || !this.startUids.has(it.uid)));
      for (const [t, o] of this.objectives(['findItem'])) {
        const keys = keysOf(o.items); let n = 0;
        for (const it of fresh) if (keys.has(it.id) && matches(o, it)) n += it.count || 1;
        if (n) this.bump(t, o, n, o.text || '找到物品');
      }
      // 任务物品进任务专用仓库（原版 Quest items special stash）
      for (const it of items.filter(it => ITEMS[it.id]?.quest)) {
        if (r.loadout.remove(it)) { this.foundQuestItem(it.id); addQuestItem(p, it.id, 1); }
      }
    }
    for (const t of this.tasks) for (const f of t.fail || []) {
      if (f.type !== 'extract' || questState(p).tasks[t.id]?.s !== 'started' || !onMap(f, this.map)) continue;
      const st = (f.status || []);
      if (st.includes(status) || (!ok && st.some(s => /Killed|Missing|Left/.test(s)))) { failTask(p, t); this.note('任务失败：' + (failText(f) || '未能撤离'), t); }
    }
    for (const {t, leg, group} of this.journeys || []) {
      if (routeMatches(leg, this.map, r) && objectiveDone(p, t, leg)) continue;
      if (clearPartial(p, t, group)) this.note('本次路线未完成，下次从' + (leg.fromName || '灯塔') + '重新开始', t);
    }
    // 转移也结束这一局；同局整组已完成则保留，不额外要求幸存。
    for (const [t, group] of this.groups || []) if (clearPartial(p, t, group)) this.note('本局未达标，同局目标下次重新计算', t);
    checkFailures(p);
    // A restored fatal raid no longer has its live pickup references.
    if(!ok&&!this.scav)clearLost(r.loadout||this.raid?.loadout,chapterLoot);
    this.sky?.settle(ok,r.loadout||this.raid?.loadout);
    this.ticket?.settle(ok,status);
    this.mazeStory?.settle(ok);
    this.boreas?.settle(ok,r.loadout||this.raid?.loadout,addQuestItem);
    this.cases?.settle(ok,status);
    const story=storySurvival(p,this.map,this.scav,r.result,matchStatus);
    if(story)this.note(story);
    if (this.watchGoals) queueMicrotask(this.watchGoals);
    return this.notes;
  }
}
function hasMod(item, key) {
  for (const c of Object.values(item?.mods || {})) if (c.id === key || hasMod(c, key)) return true;
  return false;
}
export const QUEST_STATUS_TEXT = { locked: '锁定', available: '可接受', started: '进行中', ready: '可交付', success: '已完成', fail: '已失败' };
export function skillName(id) { return SKILLS[id]?.name || id; }
