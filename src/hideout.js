import { usesCash } from './cashBalance.js';
// 藏身处引擎（原版 EFT 1.0）。数据由 tools/build_hideout.py 生成（assets/hideout/hideout.json）；本文件只管状态、要求判定、建造计时、
// 发电机燃料与供电、加成、生产 / 循环生产（集水器、比特币）/ Scav 宝箱、离线结算和存档迁移。界面在 hideoutView.js。
// 结算公式照 SPT 服务端（HideoutHelper.ts，原版服务端算法不公开）：燃料 generatorFuelFlowRate × (1 − 燃料加成 − 藏身处管理减耗)，
// 无电时耗电区域的生产按 generatorSpeedWithoutFuel 走，比特币 1 + (显卡数 − 1) × gpuBoostRate，制作时间按工艺 / 藏身处管理等级减。
// 存档：profile.hideout = { v, t(上次结算 ms), areas:{type:{level, build:{start,end}|null, ready}}, gen:{on},
//   slots:{type:[{id, res}|null]}, prod:{type:[生产]}, btc:{progress, coins}, scav, vitals, hm(资源点余数), crafting }
// 单机版不做 Scav 冷却（用户 2026-12-21：离线版还搞倒计时没有意思）：情报中心的 ScavCooldownTimer 加成只照原版列出、不生效
// 所有时间都是真实时间（Date.now），关掉游戏期间按同样规则补算（tick 分段：燃料在中途烧完会切到无电速度）。
import { ITEMS, BY_ID, makeItem } from './items.js';
import { markRaid, restoreItem, incomplete } from './itemTree.js';
import { renew } from './gearMods.js';
import { Grid, Loadout, walkGrid, gridTree, canDiscard, transaction } from './inventory.js';
import { skillLevel, train, SKILLS, ELITE, isElite } from './progression.js';
import { SKILL_RULES } from './progressionData.js';
import { questState, QUEST_DATA } from './quests.js';
import { EDITION } from './edition.js';

import { HIDEOUT } from './hideoutCatalog.js';
export { HIDEOUT };
export const AREA = { VENTS: 0, SECURITY: 1, LAVATORY: 2, STASH: 3, GENERATOR: 4, HEATING: 5, WATER: 6, MED: 7, NUTRITION: 8, REST: 9, WORKBENCH: 10,
  INTEL: 11, RANGE: 12, LIBRARY: 13, SCAV_CASE: 14, LIGHT: 15, FAME: 16, AFU: 17, SOLAR: 18, BOOZE: 19, BITCOIN: 20, WALL: 22, GYM: 23, WEAPON_RACK: 24, GEAR_RACK: 26, CULTIST: 27 };
export const WATER_RECIPE = '5d5589c1f934db045e6c5492', BITCOIN_RECIPE = '5d5c205bd582a50d042a3c0e';
const ROUBLE = '5449016a4bdc2d6f028b456f', BITCOIN = '59faff1d86f7746c51718c9c';
// 原版 PART 名 → 本作身体部位
const BODY = { Head: 'head', Chest: 'thorax', Stomach: 'stomach', LeftArm: 'larm', RightArm: 'rarm', LeftLeg: 'lleg', RightLeg: 'rleg' };
const MAX_HP = { head: 35, thorax: 85, stomach: 70, larm: 60, rarm: 60, lleg: 65, rleg: 65 };
// 只有通电时才生效的百分比加成（原版界面「能量不足，增益未生效」）
const POWERED = new Set(['HealthRegeneration', 'EnergyRegeneration', 'HydrationRegeneration', 'SkillGroupLevelingBoost', 'ExperienceRate', 'QuestMoneyReward',
  'ScavCooldownTimer', 'InsuranceReturnTime', 'RagfairCommission', 'DebuffEndDelay', 'MaximumEnergyReserve', 'RepairArmorBonus', 'RepairWeaponBonus']);
// 藏身处管理「提升藏身处所有区域奖励值」作用的加成（百分比类）
const ZONE_BOOSTED = new Set(['HealthRegeneration', 'EnergyRegeneration', 'HydrationRegeneration', 'SkillGroupLevelingBoost', 'ExperienceRate', 'QuestMoneyReward',
  'ScavCooldownTimer', 'InsuranceReturnTime', 'RagfairCommission', 'RepairArmorBonus', 'RepairWeaponBonus', 'DebuffEndDelay']);

export function initHideout(data) {
  Object.assign(HIDEOUT, { areas: data.areas, recipes: data.recipes, scav: data.scav, settings: data.settings, skills: data.skills, text: data.text || {},
    regen: data.regeneration, waterFilterRate: data.waterFilterRate ?? 0.00333, scavRewards: data.scavRewards, meta: data.meta });
  HIDEOUT.byType = {}; HIDEOUT.byId = {}; HIDEOUT.byArea = {};
  for (const a of data.areas) HIDEOUT.byType[a.type] = a;
  for (const r of data.recipes) { HIDEOUT.byId[r.id] = r; (HIDEOUT.byArea[r.area] ??= []).push(r); }
  for (const [tpl, d] of Object.entries(data.items || {})) if (!ITEMS[tpl] && !BY_ID[tpl]) { ITEMS[tpl] = { ...d, key: tpl }; BY_ID[tpl] = ITEMS[tpl]; }
  HIDEOUT.ready = true;
  return HIDEOUT;
}
export async function loadHideout(url = './assets/hideout/hideout.json') {
  if (HIDEOUT.ready) return HIDEOUT;
  return initHideout(await (await fetch(url)).json());
}
export const T = (key, fallback) => HIDEOUT.text[key] ?? fallback ?? key;

// ---------- 事件（给 3D 场景 hideoutScene.js 等用；区域 id = EAreaType 整数 type，同 tarkov.dev areaType / SPT type） ----------
// 浏览器里同时派发 window 事件：'sdc:hideout-level' {type, level}（安装完成、等级变了）、'sdc:hideout-power' {on}（发电机供电开 / 关，含燃料烧完自动关机）
const listeners = new Set(), lastPower = new WeakMap();
export function onHideout(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit(name, detail) {
  for (const fn of [...listeners]) { try { fn({ name, ...detail }); } catch (e) { console.warn('hideout listener', e); } }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('sdc:hideout-' + name, { detail }));
}
function notifyPower(p) {
  const on = isPowered(p);
  if (lastPower.has(p) && lastPower.get(p) !== on) emit('power', { on });
  lastPower.set(p, on);
}

// ---------- 存档 ----------
const fin = (x, d = 0) => Number.isFinite(x) ? x : d;
const clampLevel = (a, l) => Math.max(0, Math.min(a.levels.length, Math.floor(fin(l))));
// 仓库等级：与当前仓库行数对应的那一级（旧档 / 新档默认 10×40 = 2 级；原版标准版 1 级 10×30，见 REPORT）
export function stashLevelFor(rows) {
  const a = HIDEOUT.byType[AREA.STASH]; if (!a) return 1;
  let best = 1;
  for (const l of a.levels) { const b = l.bonuses.find(x => x.type === 'StashSize'); if (b && b.rows <= rows) best = l.level; }
  return best;
}
export function hideoutFrom(data, stash = null, now = Date.now()) {
  const h = { v: 1, t: fin(data?.t, now), areas: {}, gen: { on: !!data?.gen?.on }, slots: {}, prod: {}, btc: { progress: fin(data?.btc?.progress), coins: Math.floor(fin(data?.btc?.coins)) },
    scav: null, vitals: null, hm: { gen: fin(data?.hm?.gen), water: fin(data?.hm?.water), air: fin(data?.hm?.air) },
    crafting: { hours: fin(data?.crafting?.hours), unique: Array.isArray(data?.crafting?.unique) ? data.crafting.unique.filter(x => typeof x === 'string') : [] } };
  if (h.t > now) h.t = now;
  for (const a of HIDEOUT.areas) {
    const s = data?.areas?.[a.type];
    const level = s ? clampLevel(a, s.level) : a.type === AREA.STASH ? stashLevelFor(stash?.h ?? 40) : 0;
    const build = s?.build && level < a.levels.length && Number.isFinite(s.build.start) && Number.isFinite(s.build.end) ? { start: s.build.start, end: s.build.end } : null;
    h.areas[a.type] = { level, build, ready: !!(build && s?.ready) };
  }
  for (const [ty, list] of Object.entries(data?.slots || {})) if (HIDEOUT.byType[ty] && Array.isArray(list))
    h.slots[ty] = list.map(x => x && ITEMS[BY_ID[x.id]?.key] ? { id: x.id, res: x.res == null ? null : Math.max(0, fin(x.res)), fir: !!x.fir } : null);
  for (const [ty, list] of Object.entries(data?.prod || {})) if (HIDEOUT.byType[ty] && Array.isArray(list))
    h.prod[ty] = list.filter(x => HIDEOUT.byId[x?.id]).map(x => ({ id: x.id, start: fin(x.start, now), progress: Math.max(0, fin(x.progress)), time: Math.max(1, fin(x.time, HIDEOUT.byId[x.id].time)),
      given: Array.isArray(x.given) ? x.given : [], ...(x.done ? { done: true } : {}),
      ...(HIDEOUT.byId[x.id].legacyReturn && x.craftVersion === 2 ? { craftVersion: 2 } : {}) }));
  if (data?.scav && HIDEOUT.scav.some(r => r.id === data.scav.id)) h.scav = { id: data.scav.id, start: fin(data.scav.start, now), end: fin(data.scav.end, now), rewards: Array.isArray(data.scav.rewards) ? data.scav.rewards : [] };
  if (data?.vitals) {
    const v = data.vitals, hp = {};
    for (const p of Object.keys(MAX_HP)) hp[p] = Math.max(0, Math.min(MAX_HP[p], fin(v.hp?.[p], MAX_HP[p])));
    h.vitals = { hp, energy: Math.max(0, fin(v.energy, 100)), hydration: Math.max(0, fin(v.hydration, 100)) };
  }
  // 展品、架上装备与供品保存实例，不保存第二份仓库引用。模型清单尚未加载也能读旧档。
  const display = data?.display, ritual = data?.ritual;
  h.display = { fame: {}, racks: [], stands: [] };
  for (const [slot, it] of Object.entries(display?.fame || {})) {
    if (/^(dogtag|smallTrophies|bigTrophies)\d+$/.test(slot) && it?.id) h.display.fame[slot] = ITEMS[it.id] ? restoreItem(it) : it;
  }
  if (Array.isArray(display?.racks)) h.display.racks = display.racks.map(g => g && Grid.from(g));
  if (Array.isArray(display?.stands)) h.display.stands = display.stands.map(o => o && Loadout.from(o));
  const job = ritual?.job;
  h.ritual = { grid: ritual?.grid ? Grid.from(ritual.grid) : null, job: null,
    used: Array.isArray(ritual?.used) ? ritual.used.filter(x => typeof x === 'string') : [] };
  if (job && Number.isFinite(job.end) && Array.isArray(job.items)) h.ritual.job = {
    start: fin(job.start, now), end: job.end, delivered: !!job.delivered,
    items: job.items.map(it => ITEMS[it.id] ? restoreItem(it) : it)
  };
  h.gym = { until: fin(data?.gym?.until), reps: fin(data?.gym?.reps), hits: fin(data?.gym?.hits), injury: !!data?.gym?.injury };
  h.range = { best: fin(data?.range?.best), hits: fin(data?.range?.hits), shots: fin(data?.range?.shots) };
  return h;
}
export const hideoutState = p => (p.hideout ??= hideoutFrom(null, p.stash));

// ---------- 等级 / 技能 ----------
const areaLevel = (p, ty) => hideoutState(p).areas[ty]?.level || 0;
export { areaLevel };
// 原版技能等级换算（SPT：等级 51 按 50 算）
const lvl = (p, id) => Math.min(ELITE - 1, skillLevel(p.career, id));
export const hmConsumption = p => lvl(p, 'HideoutManagement') * HIDEOUT.skills.HideoutManagement.ConsumptionReductionPerLevel / 100;
export const hmZoneBoost = p => lvl(p, 'HideoutManagement') * HIDEOUT.skills.HideoutManagement.SkillBoostPercent / 100;
export const craftReduction = p => lvl(p, 'Crafting') * HIDEOUT.skills.Crafting.ProductionTimeReductionPerLevel / 100;
const eliteHM = p => isElite(p.career, 'HideoutManagement');
const pointsRate = () => SKILL_RULES?.progressRate ?? 0.4;
function addSkill(p, id, points) { if (points > 0 && SKILLS[id]) train(p.career, id, points * pointsRate() * (1 + skillBoost(p, id))); }

// ---------- 加成 ----------
// 已建等级的加成按原版叠加（每一级的加成都进档案；燃料槽 2+2+2、显卡 10+15+25）；仓库取最高一级的行数；易碎墙 6 级移除 2–5 级的减益
export function fameBoost(p) {
  // 本地 HideoutHelper.ts:1308：排除自己的狗牌，等级合计 × 0.01 百分点，再乘管理技能。
  let levels = 0;
  for (const [slot, it] of Object.entries(p.hideout?.display?.fame || {})) {
    const tag = it?.dogtag;
    if (!slot.startsWith('dogtag') || !tag || (p.aid != null && String(tag.accountId) === String(p.aid))) continue;
    levels += Math.max(0, fin(tag.level));
  }
  return Math.round(levels * (1 + fin(p.career?.skills?.HideoutManagement) / 10000)) / 10000;
}
export function bonusList(p, { power = isPowered(p) } = {}) {
  const out = [], zone = 1 + hmZoneBoost(p);
  for (const a of HIDEOUT.areas) {
    const L = areaLevel(p, a.type);
    for (const l of a.levels) {
      if (l.level > L) break;
      if (a.type === AREA.WALL && L >= 6 && l.level < 6) continue;
      for (const b of l.bonuses) {
        if (b.type === 'TextBonus') continue;
        const active = !(a.needsFuel && POWERED.has(b.type) && !power) && !(b.production && !productionBonusActive(p, a.type));
        const fame = a.type === AREA.FAME && b.type === 'SkillGroupLevelingBoost';
        if (fame && l.level !== L) continue; // 同一架上的狗牌只统计一次
        const value = fame ? fameBoost(p) : ZONE_BOOSTED.has(b.type) && b.value > 0 ? b.value * zone : b.value;
        out.push({ ...b, value, area: a.type, level: l.level, active });
      }
    }
  }
  return out;
}
export function bonusSum(p, type, skill = null, opts) {
  let s = 0;
  for (const b of bonusList(p, opts)) if (b.type === type && b.active && (skill == null || b.skill === skill)) s += b.value;
  return s;
}
export function skillBoost(p, id) { const g = SKILLS[id]?.group; return g ? bonusSum(p, 'SkillGroupLevelingBoost', g) : 0; }
export const xpRate = p => bonusSum(p, 'ExperienceRate');
export const questMoneyRate = p => bonusSum(p, 'QuestMoneyReward');
export function stashRows(p) {
  let rows = 0; const L = areaLevel(p, AREA.STASH), a = HIDEOUT.byType[AREA.STASH];
  for (const l of a?.levels || []) if (l.level <= L) for (const b of l.bonuses) if (b.type === 'StashSize') rows = Math.max(rows, b.rows);
  return rows;
}
// 仓库扩容：行数只增不减（原版仓库等级只升不降）
export function applyStash(p) {
  const rows = stashRows(p); if (rows && p.stash && p.stash.h < rows) { p.stash.h = rows; return true; }
  return false;
}
// 槽位数（燃料罐 / 滤水器 / 空气滤芯 / 显卡）= 已建各级 AdditionalSlots 之和 + 精英藏身处管理
export function slotCount(p, ty) {
  let n = 0; const L = areaLevel(p, ty), a = HIDEOUT.byType[ty];
  for (const l of a?.levels || []) if (l.level <= L) for (const b of l.bonuses) if (b.type === 'AdditionalSlots' && b.filter) n += b.value;
  if (n && eliteHM(p) && a.eliteSlots?.Slots) n += a.eliteSlots.Slots;
  return n;
}
export function slotFilter(ty) {
  const a = HIDEOUT.byType[ty]; const f = new Set(), res = {};
  for (const l of a?.levels || []) for (const b of l.bonuses) if (b.type === 'AdditionalSlots' && b.filter) { for (const x of b.filter) f.add(x); Object.assign(res, b.res || {}); }
  return { tpls: f, res };
}
const maxRes = (ty, tpl) => slotFilter(ty).res[tpl] || 0;
function slots(p, ty) {
  const h = hideoutState(p), n = slotCount(p, ty), s = (h.slots[ty] ??= []);
  while (s.length < n) s.push(null);
  return s;
}
export const slotItems = (p, ty) => slots(p, ty).slice(0, slotCount(p, ty));
const fuelLeft = p => slotItems(p, AREA.GENERATOR).reduce((s, x) => s + (x ? x.res ?? maxRes(AREA.GENERATOR, x.id) : 0), 0);
export const generatorBuilt = p => areaLevel(p, AREA.GENERATOR) > 0;
export const isPowered = p => generatorBuilt(p) && hideoutState(p).gen.on && fuelLeft(p) > 1e-9;
export function fuelRate(p) {
  // 原版：燃料加成（太阳能 −50%、易碎墙 ±）与藏身处管理减耗相加，合起来不低于 0
  const bonus = -bonusSum(p, 'FuelConsumption', null, { power: true });
  return HIDEOUT.settings.generatorFuelFlowRate * Math.max(0, 1 - (bonus + hmConsumption(p)));
}
function productionBonusActive(p, ty) {
  if (ty === AREA.AFU) return isPowered(p) && slotItems(p, ty).some(x => x && (x.res ?? maxRes(ty, x.id)) > 0);
  return (hideoutState(p).prod[ty] || []).some(x => !productionDone(x));
}

// ---------- 要求判定 ----------
const TRADER_NAME = { prapor: 'Prapor', therapist: 'Therapist', fence: 'Fence', skier: 'Skier', peacekeeper: 'Peacekeeper', mechanic: 'Mechanic', ragman: 'Ragman', jaeger: 'Jaeger' };
let LOYALTY = null;   // trading.loyalty，由 trading.js / main.js 注入（避免循环依赖）
export function bindHideoutLoyalty(fn) { LOYALTY = fn; }
const traderLevel = (p, id) => LOYALTY ? LOYALTY(p, id).level : 1;
// 同一次界面绘制/状态检查中 26 个区域共享一趟仓库遍历，退出立即失效。
// 建造、生产等写操作仍重新核验，不用 UI 显示时的数量。
const stocks = new WeakMap();
export function withHideoutStock(p, draw) {
  if (stocks.has(p)) return draw();
  const counts = new Map();
  for (const g of [p.stash, p.stash?.table].filter(Boolean)) for (const e of walkGrid(g)) {
    const it = e.item;
    if (e.locked || !e.grid.canMove(it) || !canDiscard(it)) continue;
    let c = counts.get(it.id);
    if (!c) counts.set(it.id, c = [0, 0]);
    c[0] += it.count || 1;
    if (it.foundInRaid) c[1] += it.count || 1;
  }
  stocks.set(p, counts);
  try { return draw(); } finally { stocks.delete(p); }
}
// 交付时的「功能完好」与局内武器共用必装件判定，不要求子弹或另行装匣。
export function findItems(p, tpl, fir = false, functional = false) {
  const key = BY_ID[tpl]?.key, rows = []; let n = 0;
  if (!key) return { n, rows };
  for (const g of [p.stash, p.stash?.table].filter(Boolean)) for (const e of walkGrid(g)) {
    const it = e.item; if (it.id !== key || e.locked || !e.grid.canMove(it) || !canDiscard(it) || (fir && !it.foundInRaid)) continue;
    if (functional && incomplete(it)) continue;
    rows.push(e); n += it.count || 1;
  }
  return { n, rows };
}
export function haveCount(p, row) {
  if (row.missing) return 0;
  // 账户余额和从战局带回的实物卢布是两个来源，不能把余额当成有战局标记的钱。
  if (row.tpl === ROUBLE && !row.fir && usesCash(p)) return p.money;
  const wallet = row.tpl === ROUBLE && !row.fir ? p.money || 0 : 0;
  const snap = stocks.get(p);
  if (snap) {
    const counts = snap.get(BY_ID[row.tpl]?.key), k = row.fir ? 1 : 0;
    if (!counts?.[k]) return wallet;
    // 只有少数配方要求功能完好，且库存里要有对应物品才需要检查配件树。
    return wallet + (row.functional ? (counts[k + 2] ??= findItems(p, row.tpl, !!row.fir, true).n) : counts[k]);
  }
  return wallet + findItems(p, row.tpl, !!row.fir, !!row.functional).n;
}
export function itemName(row) { return row.missing || BY_ID[row.tpl]?.name || row.tpl; }
export function nextLevel(p, ty) { const a = HIDEOUT.byType[ty]; return a?.levels[areaLevel(p, ty)] || null; }
// 下一级的每项要求：{kind, ok, ...}
export function requirementRows(p, ty, l = nextLevel(p, ty)) {
  if (!l) return [];
  const out = [];
  for (const it of l.req.items || []) { const have = haveCount(p, it); out.push({ kind: 'item', row: it, have, need: it.n, ok: have >= it.n }); }
  for (const [aty, n] of l.req.areas || []) out.push({ kind: 'area', area: aty, need: n, have: areaLevel(p, aty), ok: areaLevel(p, aty) >= n });
  for (const [tr, n] of l.req.traders || []) out.push({ kind: 'trader', trader: tr, name: TRADER_NAME[tr] || tr, need: n, have: traderLevel(p, tr), ok: traderLevel(p, tr) >= n });
  for (const [sk, n] of l.req.skills || []) out.push({ kind: 'skill', skill: sk, name: SKILLS[sk]?.name || sk, need: n, have: skillLevel(p.career, sk), ok: skillLevel(p.career, sk) >= n });
  return out;
}
// 区域状态（原版 EAreaStatus 文案）：locked / ready（可建 / 可升）/ constructing / install（完工待安装）/ max
export function areaStatus(p, ty, now = Date.now()) {
  const s = hideoutState(p).areas[ty], a = HIDEOUT.byType[ty];
  if (!a || !s) return 'locked';
  if (s.build) return s.ready || now >= s.build.end ? 'install' : 'constructing';
  if (s.level >= a.levels.length) return 'max';
  const rows = requirementRows(p, ty);
  // 区域 / 商人 / 技能条件不满足 = 锁定；只差物品 = 可以打开但不能建（原版「需求未能满足」）
  if (rows.some(r => r.kind !== 'item' && !r.ok)) return 'locked';
  return rows.every(r => r.ok) ? 'ready' : 'items';
}
export const STATUS_TEXT = () => ({ locked: [T('LockedToConstruct', '锁定中'), T('LockedToUpgrade', '锁定中')], ready: [T('ReadyToConstruct', '准备建造'), T('ReadyToUpgrade', '准备升级')],
  items: [T('hideout/Requirements are not fulfilled', '需求未能满足'), T('hideout/Requirements are not fulfilled', '需求未能满足')], constructing: [T('Constructing', '建造中'), T('Constructing', '建造中')],
  install: [T('ReadyToInstallConstruct', '建造完成'), T('readytoinstallupgrade', '升级完成')], max: [T('NoFutureUpgrades', '已升至最高级'), T('NoFutureUpgrades', '已升至最高级')] });
export function statusText(p, ty, now = Date.now()) { const s = areaStatus(p, ty, now); return STATUS_TEXT()[s][areaLevel(p, ty) > 0 ? 1 : 0]; }

// ---------- 交物品 / 扣钱 ----------
const failed = error => ({ ok: false, error });
function takeRows(p, list, tools = []) {
  // 工具和原料一次提交。包括背包、收纳箱的实际子网格，否则失败时只回滚最外一层。
  const grids = [p.stash, p.stash.table].filter(Boolean).flatMap(g => [...gridTree(g)]);
  let money = 0;
  const ok = transaction(grids, () => {
    for (const e of tools) if (!e.grid.remove(e.item)) return false;
    for (const { row, n } of list) {
      let need = n;
      if (row.tpl === ROUBLE && !row.fir) {
        const paid = Math.min(need, Math.max(0, p.money - money));
        money += paid; need -= paid;
        if (need && usesCash(p)) return false;
        if (!need) continue;
      }
      const { rows } = findItems(p, row.tpl, !!row.fir, !!row.functional);
      if (!row.fir) rows.sort((a, b) => Number(!!a.item.foundInRaid) - Number(!!b.item.foundInRaid));
      for (const e of rows) {
        if (need <= 0) break;
        const it = e.item, c = it.count || 1, d = ITEMS[it.id];
        if (d.stack && c > need) { it.count -= need; need = 0; break; }
        if (!e.grid.remove(it)) return false;
        need -= c;
      }
      if (need > 0) return false;
    }
    return money <= p.money;
  });
  if (!ok) return false;
  p.money -= money; return true;
}
function stashPut(p, it) { return p.stash.add(it) || p.stash.table?.add(it); }
function giveItem(p, tpl, n, fir = true) {
  const d = BY_ID[tpl]; if (!d) return [];
  const out = [];
  if (tpl === ROUBLE) { p.money += n; return out; }
  const per = d.stack || 1;
  let left = n;
  while (left > 0) {
    const it = makeItem(d.key, d.stack ? Math.min(per, left) : undefined);
    if (fir) markRaid(it);
    if (d.cat === 'weapon' && d.mag) it.loaded = d.mag;
    renew(it);
    out.push(it); left -= d.stack ? it.count : 1;
  }
  return out;
}

// ---------- 建造 / 升级 ----------
export function startUpgrade(p, ty, now = Date.now()) {
  tick(p, now);
  const a = HIDEOUT.byType[ty], s = hideoutState(p).areas[ty];
  if (!a || !s) return failed('区域不存在');
  if (s.build) return failed(T('Constructing', '建造中'));
  const l = nextLevel(p, ty); if (!l) return failed(T('NoFutureUpgrades', '已升至最高级'));
  const rows = requirementRows(p, ty, l), bad = rows.find(r => !r.ok);
  if (bad) return failed(T('hideout/Requirements are not fulfilled', '需求未能满足'));
  if (!takeRows(p, (l.req.items || []).map(row => ({ row, n: row.n })))) return failed('物品已移动');
  s.build = { start: now, end: now + l.time * 1000 }; s.ready = false;
  if (l.time <= 0) s.ready = true;
  return { ok: true, end: s.build.end };
}
export function finishUpgrade(p, ty, now = Date.now()) {
  tick(p, now);
  return installBuilt(p, ty, now);
}
function installBuilt(p, ty, now) {
  const a = HIDEOUT.byType[ty], s = hideoutState(p).areas[ty];
  if (!s?.build) return failed('没有进行中的建造');
  if (now < s.build.end) return failed(T('Constructing', '建造中'));
  s.level++; s.build = null; s.ready = false;
  addSkill(p, 'HideoutManagement', HIDEOUT.skills.HideoutManagement.SkillPointsPerAreaUpgrade);
  if (ty === AREA.STASH) applyStash(p);
  ensureContinuous(p, now);
  emit('level', { type: a.type, level: s.level });
  return { ok: true, level: s.level, area: a };
}
// 易碎墙前三阶是自动安装。不能从 tick 回调 finishUpgrade → tick，或读档就会栈溢出。
function autoFinish(p, now) {
  const h = hideoutState(p);
  for (const a of HIDEOUT.areas) { const s = h.areas[a.type]; if (s?.build && now >= s.build.end) { s.ready = true; if (a.levels[s.level]?.auto) installBuilt(p, a.type, now); } }
}

// ---------- 发电机 / 槽位 ----------
export function setGenerator(p, on, now = Date.now()) {
  tick(p, now);
  if (on && !generatorBuilt(p)) return failed(T('hideout/Generator not constructed', '发电机未建造'));
  if (on && fuelLeft(p) <= 0) return failed(T('hideout/No fuel!', '没有燃料'));
  hideoutState(p).gen.on = !!on; notifyPower(p); return { ok: true };
}
export function installSlot(p, ty, index, item, now = Date.now()) {
  tick(p, now);
  const list = slots(p, ty), n = slotCount(p, ty), d = ITEMS[item?.id];
  if (!Number.isInteger(index) || !(index >= 0 && index < n) || list[index]) return failed('槽位不可用');
  if (!d || !slotFilter(ty).tpls.has(d.id)) return failed('这个槽位不能放这件物品');
  const max = maxRes(ty, d.id);
  if (max && item.res != null && (!Number.isFinite(item.res) || item.res <= 0 || item.res > max)) return failed('耗材已用尽或余量无效');
  const e = [...walkGrid(p.stash), ...(p.stash.table ? walkGrid(p.stash.table) : [])].find(x => x.item === item);
  if (!e || e.locked || !canDiscard(item) || !e.grid.canMove(item) || !e.grid.remove(item)) return failed('物品已移动');
  list[index] = { id: d.id, res: item.res ?? (max || null), fir: !!item.foundInRaid };
  if (ty === AREA.WATER) ensureContinuous(p, now);
  return { ok: true };
}
export function removeSlot(p, ty, index, now = Date.now()) {
  tick(p, now);
  const list = slots(p, ty), x = list[index]; if (!x) return failed('槽位是空的');
  const d = BY_ID[x.id]; const it = makeItem(d.key); if (x.fir) markRaid(it);
  if (x.res != null && x.res < (maxRes(ty, x.id) || Infinity)) it.res = x.res;
  if (!stashPut(p, it)) return failed(T('Warnings/Inventory/NotEnoughSpaceInStash', '仓库空间不足'));
  list[index] = null;
  if (ty === AREA.GENERATOR && fuelLeft(p) <= 0) hideoutState(p).gen.on = false;
  notifyPower(p);
  return { ok: true, item: it };
}

// ---------- 生产 ----------
export function adjustedTime(p, r) {
  if (r.id === BITCOIN_RECIPE) return r.time;
  let red = craftReduction(p);
  if (r.id === WATER_RECIPE) red += hmConsumption(p);
  return Math.max(5, r.time * (1 - red));
}
// 配方里的任务/版本是来源数据的条件，不因某任务尚未移植而自动满足。
// 旧存档没有 edition 时沿用项目现有 Unheard 约定；纯 Unheard 不等同 EOD 升级版。
const EDITION_NAMES = { edge_of_darkness: 'Edge of Darkness（黑边）', eod_tue_edition: 'The Unheard（由黑边升级）', unheard_edition: 'The Unheard', standard: '标准版', standard_edition: '标准版' };
export function hideoutEdition(p) {
  const id = typeof p.edition === 'string' ? p.edition : typeof p.edition?.id === 'string' ? p.edition.id : EDITION.id;
  return id === 'unheard' ? 'unheard_edition' : id;
}
const editionName = id => EDITION_NAMES[id] || id;
const editionRequirement = (p, r) => '限定版本：' + r.editions.map(editionName).join(' / ') + '；当前：' + editionName(hideoutEdition(p));
const recipeTaskName = r => QUEST_DATA.byId[r.task]?.name || r.taskName || r.task;
export function recipeAccessNotes(p, r) {
  const notes = [];
  if (r.task && !QUEST_DATA.byId[r.task]) notes.push('解锁任务「' + recipeTaskName(r) + '」暂未接入，仍需完成任务，不自动解锁');
  if (r.editions?.length) notes.push(editionRequirement(p, r));
  return notes;
}
export const recipeUnlocked = (p, r) => !recipeLockReason(p, r);
export function recipeLockReason(p, r) {
  if (areaLevel(p, r.area) < r.level) return `需要 ${HIDEOUT.byType[r.area]?.name} ${r.level} 级`;
  if (r.task && questState(p).tasks[r.task]?.s !== 'success') return `完成任务「${recipeTaskName(r)}」后解锁` + (!QUEST_DATA.byId[r.task] ? '（任务暂未接入）' : '');
  if (r.editions?.length && !r.editions.includes(hideoutEdition(p))) return editionRequirement(p, r);
  return '';
}
export const recipesFor = (p, ty) => (HIDEOUT.byArea[ty] || []).filter(r => r.id !== WATER_RECIPE && r.id !== BITCOIN_RECIPE);
export const maxProductions = p => 1 + (isElite(p.career, 'Crafting') ? HIDEOUT.skills.Crafting.EliteExtraProductions : 0);
export const productions = (p, ty) => hideoutState(p).prod[ty] || [];
// 任务随身栏、仓库是不同的来源。只在真正存在任务物前置时查询，不把同名普通材料算进去。
export function recipeQuestRows(p, r) {
  if (!r.questItems?.length) return [];
  const q = questState(p).items || [];
  return r.questItems.map((x, i) => {
    const def = QUEST_DATA.questItems?.[x.tpl], have = q.find(y => y.id === x.tpl)?.n || 0;
    const label = def?.name || r.questItemNames?.[i];
    const name = label && label !== x.tpl ? label : '未命名任务物品';
    return { ...x, name, have, met: have >= x.n, registered: !!def };
  });
}
export function canStart(p, r) {
  if (r.continuous) return failed('循环生产由已安装的物资自动启动');
  if (!recipeUnlocked(p, r)) return failed(recipeLockReason(p, r));
  // 完成但还没取的也占位（原版要先「拿取物品」）；集水器的循环生产不占普通配方的位
  if (productions(p, r.area).filter(x => x.id !== WATER_RECIPE).length >= maxProductions(p)) return failed(T('hideout/Producing', '生产中'));
  if (r.needFuel && !isPowered(p)) return failed(T('hideout/cannot start production without the fuel in generator', '发电机内无燃料时无法开始生产'));
  for (const row of [...r.in, ...(r.tools || []), r.out]) if (row.missing) return failed('本作没有：' + row.missing);
  for (const row of [...r.in, ...(r.tools || [])]) if (haveCount(p, row) < row.n) return failed(T('hideout/Requirements are not fulfilled', '需求未能满足'));
  const unmet = r.questItems && recipeQuestRows(p, r).find(x => !x.met);
  if (unmet) return failed('缺少任务物品：' + unmet.name + (unmet.registered ? '' : '（本作暂未收录）'));
  return { ok: true };
}
export function startProduction(p, id, now = Date.now()) {
  tick(p, now);
  const r = HIDEOUT.byId[id]; if (!r) return failed('配方不存在');
  const c = canStart(p, r); if (!c.ok) return c;
  // 工具：从仓库取出，完成后原样还回（原版「这件物品将被用作为辅助工具」）
  const toolItems = [];
  for (const row of r.tools || []) {
    const { rows } = findItems(p, row.tpl, !!row.fir, !!row.functional); let need = row.n;
    for (const e of rows) { if (need <= 0) break; toolItems.push(e); need -= e.item.count || 1; }
  }
  const tools = toolItems.map(e => e.item);
  if (!takeRows(p, r.in.map(row => ({ row, n: row.n })), toolItems)) return failed('物品已移动');
  const q = questState(p);
  for (const x of r.questItems || []) if (x.consumed) { const row = q.items.find(y => y.id === x.tpl); if (row) row.n -= x.n; }
  q.items = (q.items || []).filter(x => x.n > 0);
  (hideoutState(p).prod[r.area] ??= []).push({ id, start: now, progress: 0, time: adjustedTime(p, r), given: JSON.parse(JSON.stringify(tools)),
    ...(r.legacyReturn ? { craftVersion: 2 } : {}) });
  return { ok: true };
}
export function productionDone(x) { return x.done || x.progress >= x.time - 1e-6; }
export function collect(p, ty, index = 0, now = Date.now()) {
  tick(p, now);
  const list = productions(p, ty), x = list[index]; if (!x || !productionDone(x)) return failed('尚未完成');
  const r = HIDEOUT.byId[x.id];
  // Unversioned Boreas orders originally paid a BEAR figurine. Honour that
  // exact input once, even when the current recipe has a different product.
  const out = r.legacyReturn && x.craftVersion !== 2 ? r.legacyReturn : r.out;
  if (!BY_ID[out.tpl]) return failed('本作没有：' + itemName(out));
  const items = [...giveItem(p, out.tpl, out.n), ...x.given.map(it => ({ ...it }))];
  const ok = transaction([p.stash, p.stash.table].filter(Boolean), () => items.every(it => p.stash.add(it)));
  if (!ok) return failed(T('Warnings/Inventory/NotEnoughSpaceInStash', '仓库空间不足'));
  list.splice(index, 1);
  craftedSkill(p, r, x.time);
  ensureContinuous(p, now);
  return { ok: true, items };
}
// 工艺技能（原版 globals Crafting）：每累计 CraftingCycleHours 小时的制作得 PointsPerCraftingCycle 点，本周期第一次做某配方再加 PointsPerUniqueCraftCycle；
// 藏身处管理每次制作 SkillPointsPerCraft 点。只有 craftGivesExp 的区域计入。
function craftedSkill(p, r, seconds) {
  const a = HIDEOUT.byType[r.area]; if (!a?.craftExp) return;
  const C = HIDEOUT.skills.Crafting, h = hideoutState(p).crafting;
  addSkill(p, 'HideoutManagement', HIDEOUT.skills.HideoutManagement.SkillPointsPerCraft);
  h.hours += seconds / 3600;
  let pts = 0;
  if (!h.unique.includes(r.id) && h.unique.length < C.UniqueCraftsPerCycle) { h.unique.push(r.id); pts += C.PointsPerUniqueCraftCycle; }
  while (h.hours >= C.CraftingCycleHours) { h.hours -= C.CraftingCycleHours; pts += C.PointsPerCraftingCycle; h.unique = []; }
  addSkill(p, 'Crafting', pts);
}
export function cancelProduction(p, ty, index = 0, now = Date.now()) {
  // 原版取消生产时投入的物品不退（工具退回）
  tick(p, now);
  const list = productions(p, ty), x = list[index]; if (!x) return failed('没有生产');
  if (x.id === WATER_RECIPE) return failed('循环生产不能取消');
  if (productionDone(x)) return failed('已完成，请拿取物品');
  if (!transaction([p.stash, p.stash.table].filter(Boolean), () => x.given.every(it => stashPut(p, { ...it }))))
    return failed(T('Warnings/Inventory/NotEnoughSpaceInStash', '仓库空间不足'));
  list.splice(index, 1); return { ok: true };
}
// 集水器 3 级：装了滤水器就自动开始循环生产净化水（原版 continuous，产出上限 1）
function ensureContinuous(p, now) {
  const h = hideoutState(p), r = HIDEOUT.byId[WATER_RECIPE];
  if (!r || areaLevel(p, AREA.WATER) < r.level) return;
  const list = (h.prod[AREA.WATER] ??= []);
  if (!list.some(x => x.id === WATER_RECIPE)) list.push({ id: WATER_RECIPE, start: now, progress: 0, time: adjustedTime(p, r), given: [] });
}
export const btcSlots = p => (HIDEOUT.byId[BITCOIN_RECIPE]?.limit || 3) + (eliteHM(p) ? (HIDEOUT.byType[AREA.BITCOIN]?.eliteSlots?.Container || 2) : 0);
export const gpuCount = p => slotItems(p, AREA.BITCOIN).filter(Boolean).length;
export function btcInterval(p) {
  const n = gpuCount(p), r = HIDEOUT.byId[BITCOIN_RECIPE]; if (!n || !r) return Infinity;
  return r.time / (1 + (n - 1) * HIDEOUT.settings.gpuBoostRate);
}
export function collectBitcoin(p, now = Date.now()) {
  tick(p, now);
  const h = hideoutState(p); if (!h.btc.coins) return failed('没有比特币');
  const items = giveItem(p, BITCOIN, h.btc.coins);
  if (!transaction([p.stash, p.stash.table].filter(Boolean), () => items.every(it => p.stash.add(it)))) return failed(T('Warnings/Inventory/NotEnoughSpaceInStash', '仓库空间不足'));
  const n = h.btc.coins; h.btc.coins = 0; return { ok: true, n };
}

// ---------- Scav 宝箱 ----------
let RNG = Math.random;
export function setHideoutRandom(fn) { RNG = fn || Math.random; }
function scavPool(min, max) {
  return Object.values(ITEMS).filter(d => d.key && !['money', 'quest', 'weapon', 'case'].includes(d.cat) && !d.quest && !d.noPool && !d.noRandomSupply && d.price >= min && d.price <= max && d.sub !== 'Dogtags');
}
function rollScav(r) {
  const out = [], V = HIDEOUT.scavRewards?.value || {};
  for (const [rar, [a, b]] of Object.entries(r.rewards)) {
    const n = a + Math.floor(RNG() * (b - a + 1)), rng = V[rar]; if (!n || !rng) continue;
    const pool = scavPool(rng.min, rng.max); if (!pool.length) continue;
    for (let i = 0; i < n; i++) { const d = pool[Math.floor(RNG() * pool.length)]; out.push({ tpl: d.id, n: d.cat === 'ammo' ? Math.min(d.stack || 30, 30) : 1 }); }
  }
  return out;
}
export function startScavCase(p, id, now = Date.now()) {
  tick(p, now);
  const h = hideoutState(p), r = HIDEOUT.scav.find(x => x.id === id);
  if (!r) return failed('配方不存在');
  if (areaLevel(p, AREA.SCAV_CASE) < 1) return failed('Scav 宝箱未建造');
  if (h.scav) return failed(T('hideout/Producing', '生产中'));
  for (const row of r.cost) if (row.missing || haveCount(p, row) < row.n) return failed(T('hideout/Requirements are not fulfilled', '需求未能满足'));
  if (!takeRows(p, r.cost.map(row => ({ row, n: row.n })))) return failed('物品已移动');
  h.scav = { id, start: now, end: now + r.time * 1000, rewards: rollScav(r) };
  return { ok: true };
}
export function collectScavCase(p, now = Date.now()) {
  tick(p, now);
  const h = hideoutState(p); if (!h.scav || now < h.scav.end) return failed('尚未完成');
  const items = h.scav.rewards.flatMap(x => giveItem(p, x.tpl, x.n, true));
  if (!transaction([p.stash, p.stash.table].filter(Boolean), () => items.every(it => stashPut(p, it)))) return failed(T('Warnings/Inventory/NotEnoughSpaceInStash', '仓库空间不足'));
  h.scav = null; return { ok: true, items };
}

// ---------- 体征（战局之间保留，藏身处按原版速率恢复） ----------
export function vitalsMax(p) { return { energy: 100 + bonusSum(p, 'MaximumEnergyReserve'), hydration: 100 }; }
export function vitals(p) { const h = hideoutState(p); return h.vitals ??= { hp: { ...MAX_HP }, energy: 100, hydration: 100 }; }
function regen(p, seconds, power) {
  const v = hideoutState(p).vitals; if (!v || seconds <= 0) return;
  const R = HIDEOUT.regen; if (!R) return;
  const mins = seconds / 60, m = vitalsMax(p);
  const k = type => 1 + bonusSum(p, type, null, { power });
  v.energy = Math.min(m.energy, v.energy + R.energy * mins * k('EnergyRegeneration'));
  v.hydration = Math.min(m.hydration, v.hydration + R.hydration * mins * k('HydrationRegeneration'));
  const kh = k('HealthRegeneration');
  for (const [part, rate] of Object.entries(R.body || {})) { const key = BODY[part]; if (key) v.hp[key] = Math.min(MAX_HP[key], (v.hp[key] ?? MAX_HP[key]) + rate * mins * kh); }
}
// 战局开始：把保留的体征套到玩家身上
export function applyVitals(p, player, now = Date.now()) {
  if (!player?.body) return;
  tick(p, now);
  const v = vitals(p);
  for (const part of Object.keys(player.body.hp)) if (v.hp[part] != null) player.body.hp[part] = Math.max(1, Math.min(player.body.max[part], Math.round(v.hp[part] * player.body.max[part] / MAX_HP[part])));
  player.maxEnergy = vitalsMax(p).energy;
  player.energy = Math.max(1, Math.min(player.maxEnergy, v.energy)); player.hydration = Math.max(1, Math.min(100, v.hydration));
}
// 战局结束：撤离保留伤势与能量水分；阵亡 / 失踪按满状态重置（近似，见 REPORT）
export function storeVitals(p, player, result, now = Date.now()) {
  tick(p, now);
  const h = hideoutState(p);
  if (result !== 'extracted' && result !== 'transit' || !player?.body) { h.vitals = { hp: { ...MAX_HP }, energy: Math.max(30, player?.energy ?? 100), hydration: Math.max(30, player?.hydration ?? 100) }; return; }
  const hp = {};
  for (const part of Object.keys(MAX_HP)) hp[part] = Math.max(0, (player.body.hp[part] ?? MAX_HP[part]) * MAX_HP[part] / (player.body.max[part] || MAX_HP[part]));
  h.vitals = { hp, energy: Math.max(0, player.energy ?? 100), hydration: Math.max(0, player.hydration ?? 100) };
}


// ---------- 结算（离线也照算） ----------
function drain(p, ty, amount, key, pointsPer) {
  // 按槽位顺序消耗（原版先用第一个有剩余的），返回实际消耗量
  let left = amount, used = 0;
  for (const x of slotItems(p, ty)) {
    if (!x || left <= 0) continue;
    const r = x.res ?? maxRes(ty, x.id); if (r <= 0) continue;
    // 消耗按实际秒数累加，不能在每次刷新或卸下时取整，否则前台与离线耗时不一致。
    const take = Math.min(r, left); x.res = r - take; left -= take; used += take;
    if (x.res < 1e-9) x.res = 0;
  }
  // 藏身处管理：每消耗 ResourceSpent 点资源得 PointsGained 点
  const h = hideoutState(p), rate = HIDEOUT.skills.HideoutManagement.SkillPointsRate?.[pointsPer];
  if (rate && used > 0) { h.hm[key] += used; const n = Math.floor((h.hm[key] + 1e-9) / rate.ResourceSpent); if (n > 0) { h.hm[key] = Math.max(0, h.hm[key] - n * rate.ResourceSpent); addSkill(p, 'HideoutManagement', n * rate.PointsGained); } }
  return used;
}
function advance(p, sec, power) {
  const h = hideoutState(p), S = HIDEOUT.settings;
  if (power) drain(p, AREA.GENERATOR, fuelRate(p) * sec, 'gen', 'Generator');
  // 空气过滤单元：通电时按 airFilterUnitFlowRate × (1 − 管理减耗) 消耗
  if (power && areaLevel(p, AREA.AFU) > 0) drain(p, AREA.AFU, S.airFilterUnitFlowRate * (1 - hmConsumption(p)) * sec, 'air', 'AirFilteringUnit');
  for (const [ty, list] of Object.entries(h.prod)) {
    const a = HIDEOUT.byType[ty]; if (!a) continue;
    const speed = !a.needsFuel || power ? 1 : S.generatorSpeedWithoutFuel;
    for (const x of list) {
      if (productionDone(x)) continue;
      const r = HIDEOUT.byId[x.id];
      if (r.needFuel && !power) continue;
      let dt = sec * speed;
      if (x.id === WATER_RECIPE) {
        // 原版：没滤水器不走；滤水器按 waterFilterRate × (1 − 管理减耗 − 工艺减时) 随进度消耗
        const k = hmConsumption(p) + craftReduction(p), rate = HIDEOUT.waterFilterRate * (k ? 1 - k : 1);
        const have = slotItems(p, AREA.WATER).reduce((s, y) => s + (y ? y.res ?? maxRes(AREA.WATER, y.id) : 0), 0);
        if (have <= 0) continue;
        dt = Math.min(dt, x.time - x.progress, have / rate);
        drain(p, AREA.WATER, rate * dt, 'water', 'WaterCollector');
      }
      x.progress = Math.min(x.time, x.progress + dt);
    }
  }
  // 比特币矿场：只在通电时运转；存满（3 个，精英管理 +2）就停
  if (power && areaLevel(p, AREA.BITCOIN) > 0 && gpuCount(p) > 0) {
    const r = HIDEOUT.byId[BITCOIN_RECIPE], mult = 1 + (gpuCount(p) - 1) * S.gpuBoostRate, cap = btcSlots(p);
    if (h.btc.coins >= cap) h.btc.progress = 0;
    else {
      h.btc.progress += sec * mult;
      while (h.btc.progress >= r.time) { if (h.btc.coins < cap) { h.btc.coins++; h.btc.progress -= r.time; } else { h.btc.progress = 0; break; } }
    }
  }
  regen(p, sec, power);
}
// 从上次结算推进到 now。发电机通电时按燃料余量分段：燃料在中途烧完，之后按无电速度走，发电机自动关闭（原版）
export function tick(p, now = Date.now()) {
  const h = hideoutState(p);
  let sec = (now - h.t) / 1000;
  if (!(sec > 0)) { autoFinish(p, now); notifyPower(p); return h; }
  let guard = 0;
  while (sec > 1e-6 && guard++ < 64) {
    const power = isPowered(p);
    let seg = sec;
    if (power) { const r = fuelRate(p); if (r > 0) seg = Math.min(sec, fuelLeft(p) / r); }
    seg = Math.max(seg, Math.min(sec, 1e-3));
    advance(p, seg, power);
    sec -= seg;
    if (power && fuelLeft(p) <= 1e-9) h.gen.on = false;
  }
  h.t = now;
  autoFinish(p, now);
  notifyPower(p);
  return h;
}
// 调试：时间快进（不改真实时钟：把所有时间戳往前挪，再按真实规则结算）
export function fastForward(p, seconds, now = Date.now()) {
  const h = hideoutState(p), ms = seconds * 1000;
  h.t -= ms;
  for (const s of Object.values(h.areas)) if (s.build) { s.build.start -= ms; s.build.end -= ms; }
  if (h.scav) { h.scav.start -= ms; h.scav.end -= ms; }
  if (h.ritual?.job) { h.ritual.job.start -= ms; h.ritual.job.end -= ms; }
  if (h.gym?.until) h.gym.until -= ms;
  return tick(p, now);
}
// 底栏 / 任务栏用的提醒：有完工待安装、生产完成、比特币可收、燃料将尽
export function notices(p, now = Date.now()) {
  const out = [];
  for (const a of HIDEOUT.areas) {
    const s = hideoutState(p).areas[a.type];
    if (s?.build && (s.ready || now >= s.build.end)) out.push({ area: a.type, kind: 'install' });
    if (productions(p, a.type).some(productionDone)) out.push({ area: a.type, kind: 'craft' });
  }
  if (hideoutState(p).btc.coins) out.push({ area: AREA.BITCOIN, kind: 'craft' });
  if (hideoutState(p).scav && now >= hideoutState(p).scav.end) out.push({ area: AREA.SCAV_CASE, kind: 'craft' });
  const job = hideoutState(p).ritual?.job;
  if (job && now >= job.end) out.push({ area: AREA.CULTIST, kind: 'craft' });
  return out;
}
// 各区域当前等级 {type: level}（0 = 未建）
export const areaLevels = p => Object.fromEntries(HIDEOUT.areas.map(a => [a.type, areaLevel(p, a.type)]));
export const fuelHours = p => { const r = fuelRate(p); return r > 0 ? fuelLeft(p) / r / 3600 : Infinity; };
export { fuelLeft, maxRes, MAX_HP };
