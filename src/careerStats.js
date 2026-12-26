// careerStats.js — 角色页「总览」(PC 版 InventoryScreen/Overall Panel = EFT.UI.OverallScreen) 的战绩数据。
// 存档 profile.stats:
//   raids / extracts / kills / deaths / earned  旧字段, 照旧累加 (部署界面 levelOf、旧逻辑在用)
//   v: 2, pmc / scav: 分阵营计数 (原版 Stats.Eft.OverallCounters 的 Sessions / ExitStatus / Kills / LifeTime / LongestWinStreak 按 Pmc、Scav 分开)
//   legacy: 旧档 (v2 之前) 的总数。旧档不分 PMC / Scav、撤离不分「幸存 / 匆匆逃离」、死亡不分「阵亡 / 失踪」, 原样留着, 只计入「总览」页签
//   counters: 统计列表 (StatisticsSpawn) 里本作能记的项, 不分阵营; online: 在线秒数; maps: 每张图出战次数; active: 进行中的战局 (关页面 = 擅离)
// 「匆匆逃离」(Run through) 照原版 globals exp.match_end: 撤离时局内不到 survived_seconds_requirement 420 s 且局内经验 (不含撤离奖励) 不到 survived_exp_requirement 200。
export const SURVIVE_SEC = 420, SURVIVE_EXP = 200;
const num = v => (Number.isFinite(+v) && +v > 0 ? +v : 0);
const sideCounter = () => ({ raids: 0, survived: 0, runs: 0, kia: 0, mia: 0, left: 0, transit: 0, kills: 0, lifetime: 0, streak: 0, maxStreak: 0 });

// 原版撤离状态: action = 局内经验 (不含撤离奖励)。结算经验 (progression.js) 和战绩用同一个判断
export const exitStatus = (r, action) => r.result === 'transit' ? 'transit' : r.result === 'extracted' ? (num(r.survivedSec) < SURVIVE_SEC && num(action) < SURVIVE_EXP ? 'runs' : 'survived') : r.result === 'died' ? 'kia' : r.result === 'left' ? 'left' : 'mia';   // left = 设置里「退出战局」(离线端 Left the Action); transit = 转移到下一张图: 单独一种状态, 每一段都算一局 (离线端自带的两份存档 BigProfile: Sessions 301 = 幸存 237 + 阵亡 55 + 转移 8 + 离开 1; 733 也正好对上)

export function statsFrom(o) {
  const s = o && typeof o === 'object' ? o : {};
  for (const k of ['raids', 'extracts', 'kills', 'deaths', 'earned']) s[k] = num(s[k]);
  if (s.v !== 2) {
    // 旧档的 raids 在开局时就加 1, 撤离 / 死亡在结算时加: 多出来的就是开局后没结算 (关了页面) = 原版的擅离职守 (AWOL)
    s.legacy = s.raids ? { raids: s.raids, extracts: s.extracts, deaths: s.deaths, kills: s.kills, left: Math.max(0, s.raids - s.extracts - s.deaths) } : null;
    s.v = 2;
  }
  for (const side of ['pmc', 'scav']) { const c = { ...sideCounter(), ...(s[side] || {}) }; for (const k in c) c[k] = num(c[k]); s[side] = c; }
  s.online = num(s.online); s.counters = { ...(s.counters || {}) }; s.maps = { ...(s.maps || {}) };
  s.last = s.last ? num(s.last) : null; s.active = s.active?.side === 'pmc' || s.active?.side === 'scav' ? s.active : null;
  // 上次开局后没走到结算 (关页面 / 崩溃): 原版把中途退出记为擅离 (Left), 连胜中断
  if (s.active) { const c = s[s.active.side]; c.left++; c.streak = 0; s.active = null; }
  return s;
}

export function beginRaid(s, { scav = false, map = null } = {}) {
  const side = scav ? 'scav' : 'pmc';
  s[side].raids++; if (map) s.maps[map] = (s.maps[map] || 0) + 1;
  s.active = { side, t: Date.now() };
}

// 结算: r = Raid.onEnd 的结果, career = settleCareer 的返回 ({action, exp}), tally = 本局 RaidTally。返回原版的撤离状态。
export function endRaid(s, r, { scav = false, career = null, tally = null, now = Date.now() } = {}) {
  const c = s[scav ? 'scav' : 'pmc'], t = num(r.survivedSec), kills = num(r.kills), log = r.log || {};
  s.active = null; s.last = now;
  c.lifetime += t; c.kills += kills;
  const status = exitStatus(r, career?.action);
  c[status]++;
  if (status === 'survived') { c.streak++; c.maxStreak = Math.max(c.maxStreak, c.streak); } else if (status !== 'transit') c.streak = 0;
  const k = s.counters, add = (key, v) => { v = num(v); if (v) k[key] = Math.round(((k[key] || 0) + v) * 1000) / 1000; }, max = (key, v) => { v = num(v); if (v > (k[key] || 0)) k[key] = v; };
  add('kmTraveled', num(log.distance) / 1000); add('hpHealed', log.healed); add('ammoUsed', log.shots); add('hitCount', log.hits); add('placesLooted', log.searches);
  if (career?.exp) { add('expKill', career.exp.kill); add('expLoot', career.exp.loot); add('expHeal', career.exp.heal); add('expSurvive', career.exp.survive); }
  max('killStreak', kills);
  if (!Number.isFinite(k.knifesBroken)) k.knifesBroken = 0;   // 离线端近战命中不掉刀的耐久 (0xd9c410 没有写耐久), 所以一直是 0
  if (status === 'kia') add(DEATHS[r.death?.type], 1);   // 死因 (deathcam.deathCause)
  if (tally) { for (const [key, v] of Object.entries(tally.kills)) add(key, v); max('longshotDist', Math.round(tally.longest)); }
  return status;
}

// 本局击杀明细: 旁听 QuestRaid.shot (raid.js 每次确认命中、每次击杀都会调它), 不改 raid.js。classOf(武器物品) → progression.weaponClass
const CLASS_KILLS = { Pistol: 'pistolKills', Revolver: 'pistolKills', SMG: 'smgKills', Shotgun: 'shotgunKills', Assault: 'assaultKills', Sniper: 'sniperKills', DMR: 'sniperKills', LMG: 'mgKills', Launcher: 'glKills', Melee: 'knifeKills', Throwing: 'explKills' };
// 死因 → 统计项 (结算数据 r.death.type = 原版 EDamageType 名)
const DEATHS = { Melee: 'knifeDeaths', Bullet: 'firearmsDeaths', Dehydration: 'dehydrDeaths', Exhaustion: 'starvDeaths', GrenadeFragment: 'explDeaths' };
export const LONG_SHOT = 100;   // 离线端 TestGlobals exp.kill.longShotDistance (米)
export class RaidTally {
  // clock: 战局已用秒数 (结算「击杀名单」的时间列)；victims: 原版 EftStats.Victims 的对应物
  constructor(classOf = () => null, clock = () => 0) { this.classOf = classOf; this.clock = clock; this.kills = {}; this.longest = 0; this.victims = []; }
  shot(bot, { part, dist, weapon, kill } = {}) {
    if (num(dist) > this.longest) this.longest = num(dist);   // longshotDist「最远命中距离」: 每次命中都算
    if (!kill || !bot) return;
    const add = key => { if (key) this.kills[key] = (this.kills[key] || 0) + 1; };
    add(bot.pmc ? (bot.side === 'BEAR' ? 'bearKills' : 'usecKills') : 'savageKills');   // 首领原版属于 Savage 阵营
    if (part === 'head') add('headshots');
    add(CLASS_KILLS[this.classOf(weapon)]);
    if (part === 'head' && num(dist) >= LONG_SHOT) add('longshots');   // 原版条目 = Long-distance headshot kills
    this.victims.push({ time: num(this.clock()), name: bot.name || 'Scav', level: num(bot.level) || null, side: bot.pmc ? bot.side : 'SCAV', pmc: !!bot.pmc, boss: !!bot.boss, role: bot.role || null, weapon: weapon?.id || null, part: part || null, dist: num(dist) });
  }
}

// ---------------- 显示 ----------------
export const sum = (s, key) => s.pmc[key] + s.scav[key];
// tab: 'overall' | 'pmc' | 'scav'。总览 = PMC + Scav + 旧档总数 (旧档撤离按「幸存」、死亡按「阵亡」计, 中途关页面按「擅离」计)
export function dashboard(s, tab = 'overall') {
  const L = tab === 'overall' ? s.legacy || {} : {}, c = tab === 'overall' ? null : s[tab], g = key => (c ? c[key] : sum(s, key));
  const d = {
    raids: g('raids') + num(L.raids), survived: g('survived') + num(L.extracts), kia: g('kia') + num(L.deaths), mia: g('mia'),
    left: g('left') + num(L.left), runs: g('runs'), kills: g('kills') + num(L.kills), lifetime: g('lifetime'),
    maxStreak: c ? c.maxStreak : Math.max(s.pmc.maxStreak, s.scav.maxStreak), online: s.online,
  };
  const ended = ['survived', 'runs', 'kia', 'mia', 'transit'].reduce((n, k) => n + g(k), 0);   // 有局内时长记录的局数 (旧档没有)
  d.survivalRate = d.raids ? d.survived / d.raids * 100 : 0;
  d.leaveRate = d.raids ? d.left / d.raids * 100 : 0;
  d.kd = d.kia ? d.kills / d.kia : d.kills;
  d.avgLifetime = ended ? d.lifetime / ended : null;
  return d;
}
export const spaced = n => String(Math.round(num(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');   // 原版千位用空格: 3 805 562
export const hoursText = sec => { const m = Math.floor(num(sec) / 60); return Math.floor(m / 60) + '时' + String(m % 60).padStart(2, '0') + '分'; };   // ch.json「{0}h{1:00}m」= {0}时{1:00}分
export const clockText = sec => { if (sec == null) return '—'; const t = Math.round(num(sec)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };
export const pct = v => String(Math.round(num(v)));
export const kdText = v => (Math.round(num(v) * 100) / 100).toFixed(2);

// 统计列表 (StatisticsSpawn)。条目、顺序和类型取自 PC 客户端 resources.assets 的 TestAccountProfiles (Stats.BaseStats / OtherStats);
// 分组的边界在加密的 IL2CPP 代码里拿不到, 按列表本身的分段 + ch.json 里的分组标题推断 (标题键: Common stats / Health and physical conditions / LOOT / BattleCategory)。
export const STAT_GROUPS = [
  ['Common stats', [['registrationDate', 'Date'], ['lastSession', 'DateTime'], ['survClass', 'SurvivorClass'], ['expKill', 'Experience'], ['expLoot', 'Experience'], ['expHeal', 'Experience'], ['expSurvive', 'Experience']]],
  ['Health and physical conditions', [['bloodLost', 'Litres'], ['bodypartsLost'], ['hpHealed'], ['fractures'], ['contusions'], ['dehydrations'], ['exhaustions'], ['drinksUsed'], ['foodUsed'], ['medicineUsed'], ['stationHeals'], ['starvDeaths'], ['dehydrDeaths'], ['explDeaths'], ['knifeDeaths'], ['firearmsDeaths'], ['kmTraveled', 'Km']]],
  ['LOOT', [['creditsFound'], ['creditsSaved'], ['bodiesLooted'], ['placesLooted'], ['unlockedSafes'], ['casesFound'], ['casesOpened'], ['weapFound'], ['ammoFound'], ['modsFound'], ['throwFound'], ['specFound'], ['foodDrinksFound'], ['keysFound'], ['bartitemsFound'], ['contFound'], ['eqipFound']]],
  ['BattleCategory', [['damApplied'], ['ammoUsed'], ['hitCount'], ['fatalHits'], ['overallAccr', 'Percent'], ['weapBroken'], ['knifesBroken'], ['armorBroken'], ['savageKills'], ['bearKills'], ['usecKills'], ['010Kills'], ['1030Kills'], ['3050Kills'], ['5070Kills'], ['7099Kills'], ['100Kills'], ['headshots'], ['longshots'], ['longshotDist', 'Meters'], ['doubleKills'], ['tripleKills'], ['quadKills'], ['fighterClass', 'Class'], ['knifeKills'], ['pistolKills'], ['smgKills'], ['shotgunKills'], ['assaultKills'], ['carbineKills'], ['sniperKills'], ['mgKills'], ['glKills'], ['explKills'], ['specKills'], ['killStreak'], ['suicides'], ['lessDamagedPart', 'Part'], ['freqDeathPart', 'Part'], ['favLocation', 'Location'], ['freqLoot', 'Item']]],
];
// 角色界面 layout.json 自带的本地化表里没有的条目名: 前 6 个取自 ch.json, armorBroken 连 ch.json 都没有, 照 weapBroken「武器损坏」自译
export const LABELS = { '010Kills': '0-10级玩家击杀数', '1030Kills': '11-30级玩家击杀数', '3050Kills': '31-50级玩家击杀数', '5070Kills': '51-70级玩家击杀数', '7099Kills': '71-99级玩家击杀数', '100Kills': '100级玩家击杀数', armorBroken: '护甲损坏' };
// 本作记不了的项 (显示「—」, 悬停看原因)
const WHY = {
  survClass: '幸存者风格由原版服务端按战绩评定，单机没有这套评定',
  fighterClass: '战士风格由原版服务端按战绩评定，单机没有这套评定',
  bloodLost: '战局没有记录失血量', bodypartsLost: '战局没有记录部位损毁次数', fractures: '战局没有记录骨折次数', dehydrations: '战局没有记录脱水次数', exhaustions: '战局没有记录力竭次数',
  contusions: '本作没有脑震荡', stationHeals: '本作没有藏身处 / 战局外治疗',
  drinksUsed: '战局只记录补充的水分，不记件数', foodUsed: '战局只记录补充的能量，不记件数', medicineUsed: '战局只记录治愈的症状，不记药品件数',
  creditsFound: '搜刮只记件数，不分类别', creditsSaved: '搜刮只记件数，不分类别', bodiesLooted: '搜刮次数没有区分尸体和容器（都计在「地点搜刮数」）',
  unlockedSafes: '本作没有保险箱', casesFound: '搜刮只记件数，不分类别', casesOpened: '本作没有可开启的箱子',
  weapFound: '搜刮只记件数，不分类别', ammoFound: '搜刮只记件数，不分类别', modsFound: '搜刮只记件数，不分类别', throwFound: '搜刮只记件数，不分类别', specFound: '搜刮只记件数，不分类别',
  foodDrinksFound: '搜刮只记件数，不分类别', keysFound: '搜刮只记件数，不分类别', bartitemsFound: '搜刮只记件数，不分类别', contFound: '搜刮只记件数，不分类别', eqipFound: '搜刮只记件数，不分类别',
  damApplied: '结算数据里没有造成的总伤害', fatalHits: '结算数据里没有致命一击次数',
  weapBroken: '本作没有武器损坏', armorBroken: '战局没有记录护甲损毁',
  '010Kills': '按被击杀玩家等级分档，单机只有 Bot', '1030Kills': '按被击杀玩家等级分档，单机只有 Bot', '3050Kills': '按被击杀玩家等级分档，单机只有 Bot', '5070Kills': '按被击杀玩家等级分档，单机只有 Bot', '7099Kills': '按被击杀玩家等级分档，单机只有 Bot', '100Kills': '按被击杀玩家等级分档，单机只有 Bot',
  doubleKills: '原版多杀的时间窗口没找到', tripleKills: '原版多杀的时间窗口没找到', quadKills: '原版多杀的时间窗口没找到',
  carbineKills: '本作武器分类不区分卡宾枪（计在突击步枪）', specKills: '本作没有特殊武器', suicides: '本作没有自杀途径',
  lessDamagedPart: '战局没有按部位记录承伤', freqDeathPart: '战局没有按部位记录承伤', freqLoot: '搜刮只记件数，不记物品种类',
};
export function statRow(s, profile, key, type = 'Number', { mapName = k => k, now = Date.now() } = {}) {
  const k = s.counters, date = (t, time) => { const d = new Date(t), p = n => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + (time ? ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) : ''); };
  if (WHY[key]) return { key, text: '—', why: WHY[key] };
  if (key === 'registrationDate') return { key, text: profile?.created ? date(profile.created) : '—', why: profile?.created ? '' : '旧存档没有建档时间' };
  if (key === 'lastSession') return { key, text: s.last ? date(s.last, true) : '—', why: s.last ? '' : '还没有结算过战局（旧存档没有记录）' };
  if (key === 'overallAccr') return { key, text: k.ammoUsed ? (Math.round(num(k.hitCount) / k.ammoUsed * 1000) / 10) + '%' : '—' };
  if (key === 'favLocation') { const top = Object.entries(s.maps).sort((a, b) => b[1] - a[1])[0]; return { key, text: top ? mapName(top[0]) : '—' }; }
  const v = num(k[key]);
  if (type === 'Km') return { key, text: (Math.round(v * 100) / 100).toFixed(2) };
  if (type === 'Meters') return { key, text: Math.round(v) + ' m' };
  return { key, text: spaced(v) };
}
