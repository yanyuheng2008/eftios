import { resultURL } from './resultAssets.js';
// achievements.js - 成就: 条件判定、战局里的计数、补发、存档。界面在 pcAchievementsView.js, 名单在 achievementsData.js (自动生成)。
// 判定依据: 53 条有结构化条件 (SPT achievements.json, analysis/achievements/spt/), 按编号对过; 其余按官方说明文字 (analysis/achievements/RE.md §3)。每条成就只有两种情况:
//   RULES 里有   → 本作能达成, n = 目标数, v(p) = 现在的进度
//   RULES 里没有 → 本作没有对应玩法, 界面写明原因 (WHY), 不给假进度
// 存档 profile.achievements = { got: {编号: 时间}, n: {计数}, fx: {挨过的负面效果} }。战绩 (stats)、任务、转生等级都直接读各自的存档, 不另记一份。
import { decodeClip } from './offlineaudio.js';
import { ACHIEVEMENT_ROWS, ACHIEVEMENT_REWARDS } from './achievementsData.js';
import { QUEST_DATA } from './quests.js';
import { tourComplete,readStory } from './story.js';
import { TERMINAL_TASKS, hasTerminalResult } from './terminalQuestData.js';
import { clearedTicketBranch } from './ticketStory.js';
import { GUN_SLOTS } from './itemSize.js';

const num = v => (Number.isFinite(+v) && +v > 0 ? +v : 0);
export const RARITY = ['普通', '罕见', '传奇'];   // ch.json Achievements/Tab/{Common,Rare,Legendary}Rarity
export const ACHIEVEMENTS = ACHIEVEMENT_ROWS.map(([id, name, desc, rarity, side, hidden, icon], order) => ({ id, name, desc, rarity, side, hidden: !!hidden, icon, order }));
export const ACHIEVEMENT = Object.fromEntries(ACHIEVEMENTS.map(a => [a.id, a]));
const ROOT = new URL('../assets/frontend/achievements/', import.meta.url);
export const achievementAsset = path => path.startsWith('audio/') ? new URL(path, ROOT).href : resultURL(new URL(path, ROOT));
export const achievementIcon = a => achievementAsset('icons/' + a.icon + '.webp');

export function achievementsFrom(o) {
  const out = { got: {}, n: {}, fx: {} };
  for (const [id, t] of Object.entries(o?.got || {})) if (ACHIEVEMENT[id]) out.got[id] = num(t) || 1;
  for (const [k, v] of Object.entries(o?.n || {})) if (num(v)) out.n[k] = num(v);
  for (const k of Object.keys(o?.fx || {})) out.fx[k] = 1;
  if (o) out.v = 1;   // 有这个字段 = 已经按旧战绩补发过
  return out;
}
const state = p => (p.achievements ??= achievementsFrom(null));
const count = key => p => state(p).n[key] || 0;
const task = (p, id) => p.quests?.tasks?.[id]?.s === 'success';
const legacy = (p, key) => num(p.stats?.legacy?.[key]);   // 旧档总数不分 PMC / Scav, 按 PMC 算 (和总览页一样)

// ---- 分项清单 (点开一条能看到做到哪了) ----
const BOSSES = [['bossKilla', 'Killa'], ['bossTagilla', 'Tagilla'], ['bossKojaniy', 'Shturman'], ['bossBully', 'Reshala'], ['bossGluhar', 'Glukhar'], ['bossSanitar', 'Sanitar'], ['bossBoar', 'Kaban'], ['bossKnight', 'Knight'],
  ['followerBigPipe', 'Big Pipe'], ['followerBirdEye', 'Birdeye'], ['bossZryachiy', 'Zryachiy'], ['bossKolontay', 'Kollontay'], ['bossPartisan', 'Partisan']];
const HAVE = new Set(['bossKnight', 'followerBigPipe', 'followerBirdEye', 'bossZryachiy', 'bossGluhar', 'bossKilla', 'bossTagilla', 'bossKojaniy', 'bossSanitar', 'bossKolontay', 'bossBoar']);   // 本作有模型、会刷的首领 (bosses.js)
const BOSS_PROGRESS = BOSSES.length + ' 个首领里本作有 ' + HAVE.size + ' 个';
// 旅行家: 10 张图各以 PMC「幸存」撤离一次 (SPT 条件原样)。工厂昼夜和中心区等级分版各算一地。
const PLACES10 = [['woods', '森林'], ['customs', '海关'], ['factory', '工厂'], ['interchange', '立交桥'], ['streets', '塔科夫街区'], ['lighthouse', '灯塔'], ['shoreline', '海岸线'], ['laboratory', '实验室'], ['reserve', '储备站'], ['sandbox', '中心区']];
const visited = (p, key) => !!count('map:' + key)(p);
const mapKey = map => String(map || '').startsWith('factory') ? 'factory' : map === 'labs' ? 'laboratory' : String(map || '').startsWith('ground_zero') ? 'sandbox' : map;
// 「所有种类负面效果」: 离线端的清单在服务端; 这里 = 本作战局里会有的那些 (healthModel.bodyEffects)
export const NEGATIVE = [['LightBleeding', '轻微出血'], ['HeavyBleeding', '大出血'], ['Fracture', '骨折'], ['Pain', '疼痛'], ['Tremor', '颤栗'], ['Dehydration', '脱水'], ['Exhaustion', '疲劳']];
export const COLLECTOR = '5c51aac186f77432ea65c552';
const GUNSMITH_LAST = '64f83bd983cfca080a362c82';   // 「枪匠大师 - 13」: 原版任务表里它的奖励就写着这个成就。以前要 26 个枪匠任务全做完, 其中 8 个分阵营, 哪边都凑不齐
const gunsmith = p => QUEST_DATA.tasks.filter(t => t.trader === 'mechanic' && t.name.startsWith('枪匠') && (t.faction === 'Any' || t.faction === (p.side || 'USEC')));
const GEAR_LESS = 'noWeapon';

const boss = (role, n) => ({ n, v: count('boss:' + role) });
const RULES = {
  '691212088e10a4e1fb0f48c4': {n:1,v:p=>+(readStory(p.quests?.story)?.falling?.choice==='give')},
  '691213563d597b2ef80a21cf': {n:1,v:p=>+(readStory(p.quests?.story)?.falling?.choice==='keep')},
  '6513f0a10dc723592b0f90cf': boss('bossBoar', 1), '651412b8c31fcb0e163577c5': boss('bossBoar', 15),
  '6512eb3ddfb0ae1ee75a0376': { n: PLACES10.length, v: p => PLACES10.filter(([k]) => visited(p, k)).length, parts: p => PLACES10.map(([k, name]) => ({ name, ok: visited(p, k) })) },
  '6513f1feec10ff011f17c7ea': { n: 1, v: count('knightTrio') }, '6514134eec10ff011f17cc26': boss('bossKnight', 15), '6527d2e2c656a951ad1528c3': boss('followerBigPipe', 15), '6527d3aac656a951ad1528ce': boss('followerBirdEye', 15), '6513f28cb49e3253755f47f3': boss('bossZryachiy', 1), '651413e9c31fcb0e163577c9': boss('bossZryachiy', 15),
  '6513efa1b49e3253755f47eb': boss('bossSanitar', 1), '651411f1cf2f1c285e606423': boss('bossSanitar', 15), '655b49bc91aa9e07687ae47c': boss('bossKolontay', 1), '6513eec00dc723592b0f90cc': boss('bossGluhar', 1), '65141032a3dd9b6aa7159ed3': boss('bossGluhar', 15), '655b4a576689c676ce57acb6': boss('bossKolontay', 15),
  '6512f1e3be73cc7f07358ed5': boss('bossKilla', 1), '6513eb6e0dc723592b0f9095': boss('bossTagilla', 1), '6513ed89cf2f1c285e606068': boss('bossKojaniy', 1),
  '65140ab8ec10ff011f17cc10': boss('bossKilla', 15), '65140b55cf2f1c285e606414': boss('bossTagilla', 15), '65140bbec31fcb0e163577b9': boss('bossKojaniy', 15), '6514143d59647d2cb3213c93': boss('bossKilla', 100),
  '6514174fb1c08b0feb216d73': { n: 1, v: count('head500') }, '651417d6ec10ff011f17cc31': { n: 4, v: count('bestPistolHead'), best: true }, '6514184ec31fcb0e163577d2': { n: 7, v: count('bestPmc'), best: true },
  '65141a3059647d2cb3213c9e': { n: 30, v: count('meleePmc') },
  '65141b9859647d2cb3213ca2': { n: 50, v: p => num(p.stats?.counters?.usecKills) }, '65141bdfcf2f1c285e606446': { n: 50, v: p => num(p.stats?.counters?.bearKills) },
  '65141c30ec10ff011f17cc3b': { n: 1, v: p => num(p.stats?.pmc?.kia) + legacy(p, 'deaths') }, '65141c80ec10ff011f17cc3e': { n: 1, v: p => num(p.stats?.pmc?.survived) + legacy(p, 'extracts') },
  '65141cd2cf2f1c285e606449': { n: 10, v: p => num(p.stats?.pmc?.maxStreak), best: true }, '65141dd6303df252af1c72c9': { n: 300, v: p => num(p.stats?.pmc?.survived) + legacy(p, 'extracts') },
  '65141e37cf2f1c285e606361': { n: 1, v: count('factoryOffice') }, '65141eb5c31fcb0e163577dd': { n: 1, v: count('woodsPlane') },
  '65141f80a3dd9b6aa7159ef0': { n: 1, v: count('allNegative'), parts: p => NEGATIVE.map(([k, name]) => ({ name, ok: !!state(p).fx[k] })), note: '挨过全部负面效果以后，再以 PMC 身份从任意地点撤离一次。' },
  '65145cbc303df252af1c73d5': { n: 1, v: count(GEAR_LESS) }, '6527ee4a647c29201011defe': { n: 1, v: count('scavMate') },
  '66c328aca91e7d66fa1b0b7b': { n: 1, v: p => num(p.stats?.pmc?.transit), note: '以 PMC 身份从一张地图成功转移到另一张地图。' },
  '664f1f8768508d74604bf556': { n: 1, v: p => +task(p, COLLECTOR), note: 'Kappa 安全箱是 Fence 的任务「收藏家」的奖励，完成那个任务就算。' },
  // 原始任务 finishRewards.achievement：识时务者为俊杰完成即可，不要求未接入的 BTR 乘车系统。
  '675709bef4e2a2ce0f058f56': { n: 1, v: p => +task(p, '67460662d0fbbc74ca0f7229'), note: '完成任务「识时务者为俊杰」。' },
  // 本地 3080_BigProfile2.json 中「旅程」成功与「探路者」解锁同秒，和 Ragman 的同名任务分开判定。
  '691213956b60607135006811': { n: 1, v: p => +tourComplete(p), note: '完成主线章节「旅程」。' },
  '664f23e44702fd5db50ee732': { n: 1, v: p => +task(p, GUNSMITH_LAST), parts: p => gunsmith(p).map(t => ({ name: t.name, ok: task(p, t.id) })), note: '做完机械师的「枪匠大师 - 13」就算。' },
};
['676091c0f457869a94017a23', '676094451fec2f7426093be6', '6842c25bd02bc07d70054019', '6842c27a38482d35ac0bd847', '68d3fe84757f8967ec09099b', '68d3ff840531ed76e808866c'].forEach((id, i) => { RULES[id] = { n: i + 1, v: p => num(p.prestige?.level), best: true }; });
for (const t of TERMINAL_TASKS) RULES[t.achievement] = {
  n: 1, v: p => +(hasTerminalResult(p.quests,t) && clearedTicketBranch(p) === t.branch),
  note: '从海岸线携带'+t.pass+'进入码头，完成对应路线撤离。',
};
// 达不成, 但能看到做到哪了
const PARTIAL = {
  '651415feb49e3253755f4b68': { parts: p => BOSSES.map(([role, name]) => ({ name, ok: !!count('boss:' + role)(p), off: !HAVE.has(role) })) },
  '6529097eccf6aa5f8737b3d0': { parts: () => BOSSES.map(([role, name]) => ({ name, ok: false, off: !HAVE.has(role) })) },
};
const NO_BOSS = name => '本作没有 ' + name, EVENT = '限时活动，已经结束', STORY = '此成就需要的主线章节尚未完成移植', NO_MOVE = '马拉松所需的跨图路线尚未全部开放';
const WHY = {
  '6512ea46f7a078264a4376e4': '本作没有开放合作撤离点', '6512f16bde333c33d5127cbc': NO_BOSS('邪教徒'),
  '6513ee11a3dd9b6aa7159b4a': NO_BOSS('Reshala'), '65140c00b1c08b0feb216d50': NO_BOSS('Reshala'),
  '6513f1feec10ff011f17c7ea': NO_BOSS('Knight 三人组'), '6514134eec10ff011f17cc26': NO_BOSS('Knight'), '6527d2e2c656a951ad1528c3': NO_BOSS('Big Pipe'), '6527d3aac656a951ad1528ce': NO_BOSS('Birdeye'),
  '6513f28cb49e3253755f47f3': NO_BOSS('Zryachiy'), '651413e9c31fcb0e163577c9': NO_BOSS('Zryachiy'), '655b49bc91aa9e07687ae47c': NO_BOSS('Kollontay'), '655b4a576689c676ce57acb6': NO_BOSS('Kollontay'),
  '66c328de9dc78468f4040f35': NO_BOSS('Partisan'), '66c32996b4c0c017a3319cc3': NO_BOSS('Partisan'), '651415feb49e3253755f4b68': BOSS_PROGRESS, '6529097eccf6aa5f8737b3d0': BOSS_PROGRESS + '，而且不在同一张图',
  '651419eea3dd9b6aa7159ee5': '本作没有闪光弹', '65141ab70dc723592b0f9482': '本作没有醉酒效果', '6514321bec10ff011f17ccac': '本作没有 Lightkeeper（联机商人）', '66b493bc2d8cd3b5e90a3648': NO_MOVE,
  '675709bef4e2a2ce0f058f56': '本作没有 BTR', '67fce0c2f18dc20eae02240b': '本作没有火箭筒和邪教徒', '67c838a4c566b0028f0f2d07': '限时任务线，已经结束',
};
const EVENTS = new Set(['660fe21454670811e304c045', '6634c8886e083a141f4aa3f4', '6634ca69ee506a5c3e61be56', '6634cae870af846d2868dada', '66742c003a67b164a300fcbf', '668bf47c781d446fdc083711', '66e2a7e5919bad697104f4b3', '670feb95a4e71050310cc14b', '670febed5ee0fc738a0965a4',
  '675998a894008342eb04e47f', '67a0e57117e34930e50075f3', '67a0e57b972c11a3f50773b2', '685d3d6b81d993fda109cdb8', '685d6539127e4806240f3bcd', '68936a7a672ffe94a509446b', '68dfdeb7958a19b62b0ae460', '693a83434cb1cf587c0a63f9', '6984ab58ee0ae2c0d5075f33']);
export const reachable = a => !!RULES[a.id];
export const whyNot = a => RULES[a.id] ? '' : WHY[a.id] || (EVENTS.has(a.id) ? EVENT : STORY);

// 一条成就现在的样子: {at 达成时间 | null, have, need, reach, why, parts, note}
export function achievementRow(p, a) {
  const at = state(p).got[a.id] || null, r = RULES[a.id], x = r || PARTIAL[a.id], need = r ? (typeof r.n === 'function' ? r.n() : r.n) : 1, have = r ? Math.min(need, Math.floor(at ? need : r.v(p))) : +!!at;
  return { a, at, need, have, reach: !!r, why: at ? '' : whyNot(a), parts: x?.parts?.(p) || null, note: r?.note || '', rewards: ACHIEVEMENT_REWARDS[a.id] || null };
}
export function achievementSummary(p) {
  const got = state(p).got, by = [0, 0, 0]; let n = 0;
  for (const a of ACHIEVEMENTS) if (got[a.id]) { n++; by[a.rarity]++; }
  return { got: n, total: ACHIEVEMENTS.length, by, hidden: ACHIEVEMENTS.filter(a => a.hidden && !got[a.id]).length, reachable: ACHIEVEMENTS.filter(a => reachable(a) || got[a.id]).length };
}
// 达成时间在前 → 能做的按进度 → 达不成的在最后。sort: 'date' | 'rarity', dir: 1 / −1
export function achievementList(p, sort = 'date', dir = 1) {
  const rows = ACHIEVEMENTS.filter(a => !a.hidden || state(p).got[a.id]).map(a => achievementRow(p, a)), group = r => r.at ? 0 : r.reach ? 1 : 2;
  return rows.sort((a, b) => group(a) - group(b) || (sort === 'rarity' ? dir * (b.a.rarity - a.a.rarity) : a.at ? dir * (b.at - a.at) : 0) || b.have / b.need - a.have / a.need || a.a.order - b.a.order);
}

// 把够条件的记成达成, 返回这次新达成的 (按名单顺序)。随时可以调, 没有新的就什么都不改
export function checkAchievements(p, now = Date.now()) {
  const s = state(p), fresh = [];
  for (const a of ACHIEVEMENTS) {
    const r = RULES[a.id]; if (!r || s.got[a.id]) continue;
    if (r.v(p) >= (typeof r.n === 'function' ? r.n() : r.n)) { s.got[a.id] = now; fresh.push(a); }
  }
  return fresh;
}
// 旧档第一次读到这个版本: 首领击杀以前没按名字记, 从任务进度里能找回来的先补上, 其余都直接看战绩。返回补发的成就; 已经补过返回 null
const BOSS_TASKS = { '5d25e2e286f77444001e2e48': 'bossKilla', '60c0c018f7afb4354815096a': 'bossTagilla', '5d25e2ee86f77443e35162ea': 'bossKojaniy' };   // 猎人之路: 脱销 / 工厂头目 / 森林管理员
export function backfillAchievements(p, now = Date.now()) {
  const s = state(p); if (s.v) return null; s.v = 1;
  for (const [id, role] of Object.entries(BOSS_TASKS)) if (task(p, id)) s.n['boss:' + role] = Math.max(1, s.n['boss:' + role] || 0);
  return checkAchievements(p, now);
}

// ---- 战局里的计数 ----
// 地点 (本作地图坐标, 从离线端地图包量的): 工厂办公楼二、三层 (Admin_office_*); 森林坠机的机身 (hull, 长 20 米) 四周
const PLACES = { factoryOffice: { maps: ['factory4_day', 'factory4_night'], in: (x, y, z) => x > -37.5 && x < -7.5 && z > 34 && z < 46.7 && y > 3.8 && y < 11.5 }, woodsPlane: { maps: ['woods'], in: (x, y, z) => Math.hypot(x - 253, z + 29) < 18 && y > 2 && y < 22 } };
const TRIO = ['bossKnight', 'followerBigPipe', 'followerBirdEye'];   // 「三人成虎」: 同一局打死三个
export class AchievementRaid {
  constructor(p, { map, scav = false, loadout = null, effects = () => [] } = {}) {
    this.p = p; this.map = map; this.scav = scav; this.effects = effects; this.pmc = 0; this.pistol = 0; this.add = {}; this.fx = {}; this.last = 0;
    if (!scav && loadout && !GUN_SLOTS.some(s => loadout.slots[s])) this.add[GEAR_LESS] = 1;   // 刀不算: 离线端刀鞘里总有一把
  }
  bump(key) { this.add[key] = (this.add[key] || 0) + 1; }
  // 每次命中 / 击杀 (main.js 从 QuestRaid.shot 旁听), cls = progression.weaponClass
  shot(bot, { part, dist, kill } = {}, cls = '') {
    if (!kill || !bot) return;
    if (this.scav) { if (!bot.pmc && !bot.boss) this.bump('scavMate'); return; }
    if (bot.boss && bot.role) { this.bump('boss:' + bot.role); if (TRIO.includes(bot.role) && TRIO.every(r => this.add['boss:' + r])) this.add.knightTrio = 1; }
    if (!bot.pmc) return;
    this.pmc++;
    if (cls === 'Melee') this.bump('meleePmc');
    if (part === 'head' && (cls === 'Pistol' || cls === 'Revolver')) this.pistol++;
    if (part === 'head' && num(dist) > 500) this.bump('head500');
  }
  // 每半秒左右一次: 走到哪了、身上有什么负面效果
  poll(player) {
    if (this.scav || !player || player.body?.dead) return;
    for (const [key, z] of Object.entries(PLACES)) if (!this.add[key] && z.maps.includes(this.map) && z.in(player.x, player.y, player.z)) this.add[key] = 1;
    for (const e of this.effects(player)) if (NEGATIVE.some(n => n[0] === e)) this.fx[e] = 1;
  }
  // 结算: 写进存档。要在战绩 (careerStats.endRaid) 记完之后调, 再调 checkAchievements
  end(result, status = '') {
    const s = state(this.p); if (!this.scav && status === 'survived') s.n['map:' + mapKey(this.map)] = 1;
    for (const [k, v] of Object.entries(this.add)) s.n[k] = (s.n[k] || 0) + v;
    if (!this.scav) { s.n.bestPmc = Math.max(s.n.bestPmc || 0, this.pmc); s.n.bestPistolHead = Math.max(s.n.bestPistolHead || 0, this.pistol); }
    Object.assign(s.fx, this.fx);
    if (!this.scav && result === 'extracted' && NEGATIVE.every(([k]) => s.fx[k])) s.n.allNegative = 1;
    for (const k of Object.keys(s.n)) if (!s.n[k]) delete s.n[k];
  }
}

// 放一段独立的声音 (成就声、转生声), 走「主界面音量」。声音引擎没启动就不放
const clips = {};
export async function playClip(audio, url) {
  const c = audio?.ctx, bus = audio?.bus?.interface; if (!c || !bus) return null;
  try { const buffer = await (clips[url] ??= decodeClip(c, url)), s = c.createBufferSource(); s.buffer = buffer; s.connect(bus); s.start(); return s; }
  catch (e) { delete clips[url]; console.warn('clip', url, e); return null; }
}

// ---- 右下角提示 (离线端 AchievementNotification, 500×50, 按稀有度换光) ----
const queue = []; let showing = false;
export function notifyAchievements(list, { audio = null, summary = false } = {}) {
  if (!list?.length || typeof document === 'undefined') return;
  if (summary && list.length > 1) queue.push({ audio, rarity: Math.max(...list.map(a => a.rarity)), icon: list.reduce((b, a) => a.rarity > b.rarity ? a : b), title: '按以前的战绩补发了 ' + list.length + ' 个成就', text: list.map(a => a.name).join('、') });
  else for (const a of list) queue.push({ audio, rarity: a.rarity, icon: a, title: '已解锁新成就', text: a.name });
  if (!showing) next();
}
function next() {
  const n = queue.shift(); if (!n) { showing = false; return; } showing = true;
  const box = document.createElement('div'), el = (cls, tag = 'div', text) => { const e = document.createElement(tag); e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  box.className = 'ap-note r' + n.rarity; box.setAttribute('role', 'status');
  const left = el('ap-note-left'), words = el('ap-note-text'); left.append(iconNode(n.icon)); words.append(el('t', 'b', n.title), el('n', 'span', n.text)); box.append(left, words); document.body.append(box);
  playClip(n.audio, achievementAsset('audio/achievement.m4a'));
  requestAnimationFrame(() => box.classList.add('on'));
  setTimeout(() => { box.classList.remove('on'); setTimeout(() => { box.remove(); next(); }, 350); }, 4600);   // 成就声 4.6 秒
}
// 图标 = 底 + 图案 + 框 (AchievementIconView), 未达成整个透明度 .25
export function iconNode(a, got = true) {
  const box = document.createElement('span'); box.className = 'ap-icon r' + a.rarity + (got ? '' : ' off');
  const img = new Image(); img.src = achievementIcon(a); img.alt = ''; img.draggable = false; box.append(img); return box;
}
