import { usesCash } from './cashBalance.js';
// prestige.js - 转生 (官方中文把 Prestige 叫「转生」): 条件、奖励、带走的物品、清档、备份和恢复。界面在 pcPrestigeView.js, 数据在 prestigeData.js (自动生成)。
// 规则照离线端文案 (Prestige/Conformation/Lost、Save): 重置商人信任度、任务进度、角色等级、物品、藏身处; 保留 S% 技能、M% 专精、成就、角色资料 (战绩)、转生进度。
// 会清掉角色进度, 所以次序固定 (obtainPrestige):
//   1 在内存里拼好整份新存档 → 2 把现在的存档原样写进备份键, 读回来逐字核对 → 3 一次写入覆盖存档。
//   在哪一步关网页都安全: 1、2 之后存档还是原来的; 3 是单次写入, 要么是旧的要么是新的。备份写不进 (空间不够) 就不转生。
// 存档 profile.prestige = { level, at: { 1: 时间, … } }
import { ITEMS, BY_ID, makeItem } from './items.js';
import { Grid, containerGrid } from './inventory.js';
import { restoreItem } from './itemTree.js';
import { levelInfo, skillLevel, addSkillLevels, SKILLS } from './progression.js';
import { areaLevel, HIDEOUT } from './hideout.js';
import { QUEST_DATA } from './quests.js';
import { post, SYSTEM } from './mail.js';
import { PRESTIGE_LEVELS, PRESTIGE_ALLOW, PRESTIGE_ITEMS } from './prestigeData.js';

export { PRESTIGE_LEVELS };
export const MAX_PRESTIGE = PRESTIGE_LEVELS.length;
export const BACKUP_KEY = 'sdc_prestige_backup_v1';
const num = v => (Number.isFinite(+v) && +v > 0 ? +v : 0), fmt = n => Math.round(n).toLocaleString('zh-CN');
const ROOT = new URL('../assets/frontend/achievements/', import.meta.url);
export const prestigeAsset = path => new URL(path, ROOT).href;
// 奖励里原来物品库没有的 (臂带、海报、玩偶) 登记成普通收藏品: 能放仓库、能卖, 不进战利品表。物品库 (loadItemDB) 读完后调一次, 读存档之前
export function registerPrestigeItems() { for (const [tpl, d] of Object.entries(PRESTIGE_ITEMS)) if (!ITEMS[tpl] && !BY_ID[tpl]) { ITEMS[tpl] = { ...d, noRandomSupply: true }; BY_ID[tpl] = ITEMS[tpl]; } }

export function prestigeFrom(o) {
  const level = Math.max(0, Math.min(MAX_PRESTIGE, Math.floor(num(o?.level)))), at = {};
  for (let i = 1; i <= level; i++) at[i] = num(o?.at?.[i]) || 1;
  return { level, at };
}
const state = p => (p.prestige ??= prestigeFrom(null));
export const prestigeLevel = p => state(p).level;

// ---- 条件 ----
const money = p => usesCash(p) ? p.money : num(p.money) + (p.stash?.cash?.().find(c => c.id === 'rouble')?.count || 0);
export function conditionRows(p, level) {
  const L = PRESTIGE_LEVELS[level - 1], row = (group, name, have, need, text = [have, need]) => ({ group, name, have, need, haveText: String(text[0]), needText: String(text[1]), ok: have >= need });
  return L.conditions.map(c => {
    if (c.t === 'level') return row('达到角色等级', '等级', levelInfo(p.career.xp).level, c.n);
    if (c.t === 'money') return row('持有卢布', '卢布', money(p), c.n, [fmt(money(p)), fmt(c.n)]);
    if (c.t === 'skill') return row('技能等级', SKILLS[c.id]?.name || c.id, skillLevel(p.career, c.id), c.n);
    if (c.t === 'area') return row('藏身处区域等级', HIDEOUT.byType[c.area]?.name || c.id, areaLevel(p, c.area), c.n);
    return row('完成任务', QUEST_DATA.byId[c.id]?.name || '收藏家', +(p.quests?.tasks?.[c.id]?.s === 'success'), 1);
  });
}
// 'claimed' 已领取 | 'ready' 可以转生 | 'locked' 条件没满足 | 'previous' 前一级还没领取
export function levelState(p, level) {
  const now = prestigeLevel(p);
  if (level <= now) return 'claimed';
  if (level > now + 1) return 'previous';
  return conditionRows(p, level).every(r => r.ok) ? 'ready' : 'locked';
}
export const nextLevel = p => (prestigeLevel(p) < MAX_PRESTIGE ? prestigeLevel(p) + 1 : null);

// ---- 带走的物品 ----
const allow = PRESTIGE_ALLOW.map(list => new Set(list));
export const transferGrid = level => new Grid(...PRESTIGE_LEVELS[level - 1].grid, '带走的物品');
export const allowedItems = level => PRESTIGE_ALLOW[PRESTIGE_LEVELS[level - 1].allow].map(k => ITEMS[k]).filter(Boolean);
export function transferCheck(item, level) {
  if (!allow[PRESTIGE_LEVELS[level - 1].allow].has(item.id)) return '这件物品不在允许带走的清单里';
  if (item.contents?.items?.length) return '你无法转移装有物品的容器。';   // ch.json UI/Prestige/NonEmptyContainerError
  return '';
}

// ---- 拼新存档 ----
const scale = (obj, k, digits = 1000) => { const out = {}; for (const [id, v] of Object.entries(obj || {})) { const x = Math.round(num(v) * k * digits) / digits; if (x > 0) out[id] = x; } return out; };
const clone = item => { const it = JSON.parse(JSON.stringify(item)); restoreItem(it); if (it.contents) containerGrid(it); return it; };
export const rewardItems = level => PRESTIGE_LEVELS[level - 1].rewards.filter(r => r.item).map(r => BY_ID[r.item]?.key).filter(Boolean);
// fresh: main.js 的 newProfile (新档自带的东西照发, 和离线端转生后「从头开始」一样)。旧存档 p 一个字都不改
export function buildPrestige(p, level, carried, fresh, now = Date.now()) {
  if (levelState(p, level) !== 'ready') throw Error('条件尚未满足');
  const room = transferGrid(level); for (const it of carried) { const bad = transferCheck(it, level); if (bad) throw Error(bad); if (!room.add(clone(it))) throw Error('带走的物品放不进 ' + room.w + '×' + room.h + ' 的格子'); }
  const L = PRESTIGE_LEVELS[level - 1], n = fresh(), old = p.career;
  const keep = (to, from) => { Object.assign(to.skills, scale(from?.skills, L.skills)); to.mastery = scale(from?.mastery, L.mastering); to.totals = { ...to.totals, ...(from?.totals || {}) }; };
  keep(n.career, old); keep(n.career.scav, old?.scav);
  for (const r of L.rewards) if (r.skill) addSkillLevels(n.career, r.skill, r.n);
  // 带走的和奖励照离线端随系统来信发 (模板 676ae11c… / 676bc75c…); 转生前的旧信和没领的附件跟仓库一样清掉
  const send = (k, items) => { if (items.length) post(n, SYSTEM, { k }, { items }, now); };
  send('kept', carried.map(clone)); send('reward', rewardItems(level).map(key => makeItem(key)));
  n.stats = p.stats; n.created = p.created; n.side = p.side; n.achievements = p.achievements; if (p.wish) n.wish = p.wish;
  n.prestige = { level, at: { ...state(p).at, [level]: now } };
  return n;
}

// ---- 备份 / 写入 / 恢复 ----
export function readBackup(storage) {
  try { const b = JSON.parse(storage.getItem(BACKUP_KEY)); if (!b || typeof b.save !== 'string' || !JSON.parse(b.save)?.stash) return null; return { level: b.level, at: b.at, save: b.save }; } catch { return null; }
}
// pack: main.js 把存档转成字符串的函数。成功返回新存档对象, 失败抛错 (存档没动)
export function obtainPrestige({ storage, key, pack, profile, level, carried = [], fresh, now = Date.now() }) {
  const next = buildPrestige(profile, level, carried, fresh, now), text = pack(next), before = pack(profile);
  if (!JSON.parse(text)?.prestige) throw Error('新存档不完整');
  const had = storage.getItem(BACKUP_KEY), backup = JSON.stringify({ v: 1, level, at: now, save: before });
  try { storage.setItem(BACKUP_KEY, backup); } catch { throw Error('浏览器的存储空间不够，没法先备份存档，所以没有转生。存档没有变。'); }
  try {
    if (storage.getItem(BACKUP_KEY) !== backup) throw Error('备份读回来和原来不一样，没有转生。存档没有变。');
    storage.setItem(key, text);
    if (storage.getItem(key) !== text) throw Error('新存档写进去和读出来不一样。');
  } catch (e) {
    try { storage.setItem(key, before); if (had === null) storage.removeItem(BACKUP_KEY); else storage.setItem(BACKUP_KEY, had); } catch {}
    throw e.message.includes('不一样') ? e : Error('新存档写不进去，没有转生。存档没有变。');
  }
  return next;
}
// 恢复转生前的存档: 只能用一次 (恢复成功就删掉备份)。返回恢复的转生等级; 之后要重新载入网页
export function restoreBackup(storage, key) {
  const b = readBackup(storage); if (!b) throw Error('没有可以恢复的备份');
  storage.setItem(key, b.save);
  if (storage.getItem(key) !== b.save) throw Error('恢复失败，备份还在');
  storage.removeItem(BACKUP_KEY); return b.level;
}
