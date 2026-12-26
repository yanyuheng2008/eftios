// factions.js - Bot 对玩家的敌我关系 (照 PC 离线端: resources.assets 里 normal_<角色>_BotGlobalSettings 的 Mind / Boss 段,
// __BotGlobalSettings, 以及 SPT FenceSettings.Levels 的 HostileScavs / HostileBosses; 摘录见 analysis/REPORT.md「敌我关系」)。
//  * PMC 玩家: 所有 Bot 都是敌人 (首领 DEFAULT_USEC/BEAR_BEHAVIOUR = AlwaysEnemies; Scav 对 PMC 默认敌对)。
//  * Scav 玩家: 普通 Scav (assault) 默认友好, Fence 档位 HostileScavs (−6 / −7 档) 时全体敌对;
//    首领按 DEFAULT_SAVAGE_BEHAVIOUR: Killa AlwaysEnemies; Reshala / 卫兵 / Tagilla / PMC Bot 是 Warn (靠近先警告, 不走就开火);
//    Fence 6 档 (HostileBosses=false) 时首领也友好。
//  * 挑衅: 打伤 Bot → 它所在的整组敌对 (同一次刷出来的一组, 首领和卫兵同组); 打死 Bot → 另外 DEAD_AGR_DIST 60 m 内的同类也敌对。
//    敌对只增不减, 只对本局有效; Fence 好感度的扣分在 progression.settleCareer (friendlyKills / bossKills)。
import { STREETS_FACTIONS } from './streetsBossData.js';
export const DEAD_AGR_DIST = 60;
// __BotGlobalSettings: MAX_WARNS_BEFORE_KILL / TOTAL_TIME_KILL_AFTER_WARN
export const WARN_RULES = { maxWarns: 4, afterWarn: 5 };
// 每个角色对 Savage 玩家的默认行为与警告距离 (Boss.BOSS_DIST_TO_WARNING / _OUT, WAIT_NO_ATTACK_SAVAGE)
export const ROLES = {
  ...STREETS_FACTIONS,
  // Local policy for the missing sniper Savage field. Follow Kaban's own
  // warning and reputation rules without modifying the extracted Mind data.
  bossBoarSniper: STREETS_FACTIONS.bossBoar,
  // PC normal_bossWedge / normal_pmcBotBlackDiv, Mind and Boss settings.
  bossWedge: { savage: 'Warn', boss: true, warn: { dist: 25, out: 30, wait: 10 } },
  pmcBotBlackDiv: { savage: 'Warn', boss: true, warn: { dist: 25, out: 30, wait: 10 } },
  assault: { savage: 'Fence' },
  bossKilla: { savage: 'AlwaysEnemies', boss: true },
  bossBully: { savage: 'Warn', boss: true, warn: { dist: 34, out: 43, wait: 4 } },
  followerBully: { savage: 'Warn', boss: true, warn: { dist: 34, out: 43, wait: 10 } },
  bossTagilla: { savage: 'Warn', boss: true, warn: { dist: 15, out: 20, wait: 1 } },
  bossTagillaAgro: { savage: 'Warn', boss: true, warn: { dist: 15, out: 20, wait: 1 } }, bossKillaAgro: { savage: 'Warn', boss: true, warn: { dist: 15, out: 20, wait: 1 } },   // 迷宫 (Scav 进不去, 照设置写上)
  bossKojaniy: { savage: 'AlwaysEnemies', boss: true },   // normal_bossKojaniy_BotGlobalSettings (analysis/raid_data/bot_settings)
  followerKojaniy: { savage: 'Warn', boss: true, warn: { dist: 80, out: 80, wait: 4 } },
  // normal_<角色>_BotGlobalSettings。Sanitar 对 Savage 是 Neutral (不主动打, 惹了才打)
  bossSanitar: { savage: 'Neutral', boss: true }, followerSanitar: { savage: 'Warn', boss: true, warn: { dist: 40, out: 40, wait: 4 } },
  sectantPriest: { savage: 'AlwaysEnemies', boss: true }, sectantWarrior: { savage: 'AlwaysEnemies', boss: true },
  bossKolontay: { savage: 'Warn', boss: true, warn: { dist: 34, out: 43, wait: 10 } }, followerKolontaySecurity: { savage: 'Warn', boss: true, warn: { dist: 34, out: 43, wait: 10 } },
  // normal_{bossGluhar,followerGluhar*}_BotGlobalSettings (离线端 resources.assets)
  bossGluhar: { savage: 'Warn', boss: true, warn: { dist: 34, out: 43, wait: 10 } },
  followerGluharAssault: { savage: 'Warn', boss: true, warn: { dist: 34, out: 43, wait: 10 } },
  followerGluharSecurity: { savage: 'Warn', boss: true, warn: { dist: 34, out: 43, wait: 10 } },
  followerGluharScout: { savage: 'Warn', boss: true, warn: { dist: 34, out: 43, wait: 10 } },
  // 灯塔 (analysis/raid_data/bot_settings)。Rogue: BEAR 见面就打, USEC 和 Savage 先警告 (距离取 *_SQRT 那两项: 20 / 25 米); Zryachiy 只管灯塔岛 (guard: posts.js guarded)
  exUsec: { savage: 'Warn', usec: 'Warn', warn: { dist: 20, out: 25, wait: 4 } },
  bossKnight: { savage: 'Warn', boss: true, warn: { dist: 34, out: 40, wait: 4 } }, followerBigPipe: { savage: 'AlwaysEnemies', boss: true }, followerBirdEye: { savage: 'AlwaysEnemies', boss: true },
  bossZryachiy: { savage: 'AlwaysEnemies', boss: true, guard: true }, followerZryachiy: { savage: 'AlwaysEnemies', boss: true, guard: true },
  pmcBot: { savage: 'Warn', warn: { dist: 25, out: 30, wait: 10 } },
  // PMC Bot (pmcbots.js): 对伪装 (Scav) 玩家也是先警告, 不是见面就打 (analysis/eft_locations/normal_pmcUSEC / pmcBEAR_BotGlobalSettings.txt:
  // DEFAULT_SAVAGE_BEHAVIOUR Warn, BOSS_DIST_TO_WARNING 25, _OUT 40, WAIT_NO_ATTACK_SAVAGE 10)
  pmcUSEC: { savage: 'Warn', warn: { dist: 25, out: 40, wait: 10 } },
  pmcBEAR: { savage: 'Warn', warn: { dist: 25, out: 40, wait: 10 } },
};
export const roleOf = bot => bot.role || (bot.boss ? 'bossKilla' : 'assault');

export class Factions {
  // side: 'pmc' | 'scav'; fence: progression.fenceRules() 的结果 (Scav 局才用); onEvent(type, bot) 给 HUD 提示
  constructor({ side = 'pmc', fence = null, onEvent = null, faction = null, guard = null } = {}) {   // faction: PMC 玩家是 'usec' 还是 'bear'; guard(player): 2 = 进了攻击区
    this.faction = faction; this.guard = guard; this.side = side; this.fence = fence; this.onEvent = onEvent;
    this.groups = new Set(); this.bots = new WeakSet(); this.warn = new WeakMap();
  }
  // PMC 玩家也不是一见面就挨打的角色 (Rogue 对 USEC、Zryachiy)
  soft(bot) { const r = ROLES[roleOf(bot)]; return !!r && (!!(r.guard && this.guard) || this.side !== 'scav' && r[this.faction] === 'Warn'); }
  isAngry(bot) { return this.bots.has(bot) || (bot.group != null && this.groups.has(bot.group)); }
  // 每次感知 (ai.js 看 / 听) 调用; now = 战局秒数, player = {x, y, z}; seen = 这一刻真看得见玩家 (听声音时不算, 隔着墙不警告)
  hostile(bot, player, now = 0, seen = true) {
    if (this.isAngry(bot)) return true; const r = ROLES[roleOf(bot)] || ROLES.assault, f = this.fence;
    if (r.guard && this.guard) return this.guard(player, bot) === 2;
    if (this.side !== 'scav') return this.soft(bot) ? this.warnStep(bot, r.warn, player, now, seen) : true;
    if (r.savage === 'Fence') return !f || !!f.HostileScavs;
    if (r.boss && f && !f.HostileBosses) return false;
    if (r.savage === 'AlwaysEnemies') return true;
    if (r.savage === 'Warn' && r.warn) return this.warnStep(bot, r.warn, player, now, seen);
    return false;
  }
  // 警告: 进入 dist 内发一次警告; 警告后 wait 秒还在 out 内就开火; 离开 out 重新计时; 第 maxWarns 次以后直接开火
  warnStep(bot, w, player, now, seen = true) {
    const s = this.warn.get(bot) || { n: 0, at: -1 }, d = Math.hypot(player.x - bot.x, player.z - bot.z);
    this.warn.set(bot, s);
    if (s.at < 0) {
      if (d > w.dist || !seen) return false;
      s.n++; s.at = now; this.onEvent?.('warn', bot);
      if (s.n > WARN_RULES.maxWarns) return this.anger(bot, 'ignored');
      return false;
    }
    if (d > w.out) { s.at = -1; return false; }
    if (seen && now - s.at >= Math.min(w.wait, WARN_RULES.afterWarn)) return this.anger(bot, 'ignored');
    return false;
  }
  anger(bot, why, foe = false) {   // foe: 本来就是敌人 (基拉、邪教徒…), 不存在「转为敌对」, 不提示
    const fresh = !foe && !this.isAngry(bot);
    this.bots.add(bot); if (bot.group != null) this.groups.add(bot.group);
    if (fresh) this.onEvent?.(why, bot);
    return true;
  }
  // 玩家的子弹打中 Bot (damage > 0)。返回这次新变成敌对的 Bot 列表
  onPlayerHit(bot, bots, killed = false) {
    if (this.side !== 'scav' && !this.soft(bot)) return [];
    const before = new Set(bots.filter(b => b.alive !== false && this.hostileNow(b))); if (this.hostileNow(bot)) before.add(bot);
    this.anger(bot, killed ? 'kill' : 'hit', before.has(bot));
    if (killed) for (const b of bots) if (b !== bot && b.alive !== false && roleOf(b) === roleOf(bot) && Math.hypot(b.x - bot.x, b.z - bot.z) <= DEAD_AGR_DIST) { this.bots.add(b); if (b.group != null) this.groups.add(b.group); }
    return bots.filter(b => b.alive !== false && !before.has(b) && this.hostileNow(b));
  }
  // 不推进警告状态的查询 (结算 / 测试用)
  hostileNow(bot) {
    if (this.isAngry(bot)) return true; if (this.soft(bot)) return false; if (this.side !== 'scav') return true;
    const r = ROLES[roleOf(bot)] || ROLES.assault, f = this.fence;
    if (r.savage === 'Fence') return !f || !!f.HostileScavs;
    if (r.boss && f && !f.HostileBosses) return false;
    return r.savage === 'AlwaysEnemies';
  }
  // 这个 Bot 按 Fence 档位对 Scav 玩家是不是友军 (打它算「袭击友军」, 结算扣 Fence 好感; 与原来 scavHostile 的口径相同)
  friendlyByDefault(bot) {
    if (this.side !== 'scav') return false;
    const r = ROLES[roleOf(bot)] || ROLES.assault, f = this.fence;
    if (r.savage === 'Fence') return !(f && f.HostileScavs);
    return !!(r.boss && f && !f.HostileBosses);
  }
}
