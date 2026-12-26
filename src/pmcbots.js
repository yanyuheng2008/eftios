// pmcbots.js - PMC Bot（USEC / BEAR）。Lite 原包没有 PMC Bot（只有 Scav 波次），这里按 PC 版 EFT 补上：
//  * 外观：PC 离线端人物网格（pc.json，tools/export_pc_characters.py），按 SPT 3.9.8 usec / bear 预设抽上衣 / 裤子 / 头 + 装备
//    （pcchars.js）；没有 pc.json 时回退 Lite MobileAiRoster 的 8 套（之前这里写的「PC 离线端搭配」其实是 Lite 的 roster）。
//  * 出生：原版 PMC 出生点（spawns.json 的 pmc = PC 离线端地点 base 里 Categories=Player、Sides=Pmc 的点，tools/export_spawns.py），
//    开局一起刷，离玩家至少 MinDistToFreePoint（base，海关 60 / 立交桥 50 m）；彼此尽量相隔 SPREAD 米（本地规则，免得扎堆）。
//  * 血量：玩家同款 PART_MAX（原版 PMC 435）；护甲 / 头盔是真实物品，走 raid.gearOf 的原版护甲计算，死后连同武器、弹药一起掉落。
//  * 敌我：对 PMC 和 Scav 玩家都敌对（factions.js ROLES pmcUSEC / pmcBEAR）；任务击杀目标 AnyPmc / Usec / Bear（quests.js）。
//  * 人数：照原版地点 base 的 MinPlayers–MaxPlayers（海关 10–12、立交桥 10–14 名玩家，含你自己），PMC Bot 补满其余名额：PLAYERS。
import { Bot } from './ai.js';
import { takeKit } from './botkit.js';
import { ITEMS, makeItem, rollTable, pickWeighted } from './items.js';
import { navPoint } from './spawns.js';
import { markRaid } from './itemTree.js';
import { renew } from './gearMods.js';
import { levelInfo } from './progression.js';
import { pickVoice } from './bottalk.js';
// 原版狗牌（tools/build_quests.py DOGTAGS；模型 tools/export_dogtags.py）。每个 PMC 身上一块，记昵称、阵营、等级
export const DOGTAG = { BEAR: '59f32bb586f774757e1e8442', USEC: '59f32c3b86f77472a31742f0' };
// PMC 等级：玩家等级 −5 ~ +25（本地规则；原版 PvE 的 PMC Bot 等级也围绕玩家等级浮动）
export function pmcLevel(playerLevel, rng = Math.random) { return Math.max(1, Math.min(79, playerLevel - 5 + Math.floor(rng() * 31))); }

// Select one tag per PMC, never an independent loose-loot roll. The variant
// table is restricted to 46221 customizations for this faction.
const tagVersions=[["standard",2],["left_behind",1],["prepare_for_escape",1],["edge_of_darkness",4],["unheard_edition",2]];
const tagPools={"BEAR":{"default":[["675dc9d37ae1a8792107ca96",1],["675dcb0545b1a2d108011b2b",1],["684180bc51bf8645f7067bc8",1],["684181208d035f60230f63f9",1],["59f32bb586f774757e1e8442",35]],"edge_of_darkness":[["6662e9aca7e0b43baa3d5f74",35],["675dc9d37ae1a8792107ca96",1],["675dcb0545b1a2d108011b2b",1],["684180bc51bf8645f7067bc8",1],["684181208d035f60230f63f9",1]],"unheard_edition":[["6662e9cda7e0b43baa3d5f76",35],["675dc9d37ae1a8792107ca96",1],["675dcb0545b1a2d108011b2b",1],["684180bc51bf8645f7067bc8",1],["684181208d035f60230f63f9",1]]},"USEC":{"default":[["6764207f2fa5e32733055c4a",1],["6764202ae307804338014c1a",1],["68418091b5b0c9e4c60f0e7a",1],["684180ee9b6d80d840042e8a",1],["59f32c3b86f77472a31742f0",35]],"edge_of_darkness":[["6662e9f37fa79a6d83730fa0",35],["6764207f2fa5e32733055c4a",1],["6764202ae307804338014c1a",1],["68418091b5b0c9e4c60f0e7a",1],["684180ee9b6d80d840042e8a",1]],"unheard_edition":[["6662ea05f6259762c56f3189",35],["6764207f2fa5e32733055c4a",1],["6764202ae307804338014c1a",1],["68418091b5b0c9e4c60f0e7a",1],["684180ee9b6d80d840042e8a",1]]}};
export function rollPmcTag(side,rng=Math.random) {
  const pools=Object.hasOwn(tagPools,side)&&tagPools[side];
  if(!pools)return null;
  const version=pickWeighted(tagVersions,rng);
  const id=pickWeighted(pools[version]||pools.default,rng);
  return {version,id};
}
export function makeDogtag(side, name, level, template=DOGTAG[side]) {
  if(!Object.hasOwn(DOGTAG,side))return null;
  const id=ITEMS[template]?.dogtagSide===side?template:DOGTAG[side];
  if (!ITEMS[DOGTAG[side]]) return null;
  const it = markRaid(makeItem(id)); it.dogtag = { name, side, level }; return it;
}

// 一局玩家数 (含玩家自己), PC 离线端 bigmap1 / Interchange1 的 MinPlayers / MaxPlayers (spawns.json director.players 同值)
export const PLAYERS = { customs: [10, 12], interchange: [10, 14], factory4_day: [5, 6], factory4_night: [5, 6], labs: [8, 10], shoreline: [10, 13], reserve: [10, 12], ground_zero: [10, 12], ground_zero_high: [9, 10], streets: [12, 16], lighthouse: [10, 12], icebreaker: [1, 3], labyrinth: [5, 5] };
// PMC Bot 数 = 玩家数 − 1 (范围); 旧接口 PMC_COUNT 保留为范围中值
export const PMC_RANGE = Object.fromEntries(Object.entries(PLAYERS).map(([k, [a, b]]) => [k, [a - 1, b - 1]]));
export const PMC_COUNT = Object.fromEntries(Object.entries(PMC_RANGE).map(([k, [a, b]]) => [k, Math.round((a + b) / 2)]));
export const MIN_DIST = 60, SPREAD = 40;
// 优先读 spawns.json 的 director.players (tools/export_spawns.py 从地点 base 导出, 任意地图), 没有时查 PLAYERS
export const pmcCount = (key, rng = Math.random, players = null) => { const p = players || PLAYERS[key], r = p && [p[0] - 1, p[1] - 1]; return r ? r[0] + Math.min(r[1] - r[0], Math.floor(rng() * (r[1] - r[0] + 1))) : 0; };
// 配枪和改法照 SPT usec / bear 预设 (botkit.js, 两边的枪表一样, spawnPMCs 里取)。下面这张是配装表没载到时才用的：USEC 偏西方枪，BEAR 偏 AK 系
const WEAPONS = {
  USEC: [['m4a1', 5], ['hk416', 4], ['mdr762', 2], ['scarh', 2], ['mp7a2', 2], ['p90', 1], ['vector9', 1], ['sa58', 1], ['axmc', 0.5]],
  BEAR: [['ak74n', 5], ['akm', 4], ['rpk16', 2], ['aks74u', 2], ['ash12', 1], ['asval', 1], ['sa58', 1], ['pkm', 0.5], ['dvl10', 0.5]],
};
const NAMES = { USEC: 'USEC', BEAR: 'BEAR' };
const pickFrom = (list, rng) => { let s = 0; for (const e of list) s += e[1]; let r = rng() * s; for (const e of list) { r -= e[1]; if (r <= 0) return e[0]; } return list[list.length - 1][0]; };

// 阵营、配枪、护甲 / 头盔、外观网格。rng 可替换（单测用固定种子）
export function pmcLoadout(side, chars, rng = Math.random) {
  const guns = WEAPONS[side].filter(([k]) => ITEMS[k]?.cat === 'weapon');
  const weapon = guns.length ? pickFrom(guns, rng) : null;
  const tier = (cat, lo, hi) => Object.values(ITEMS).filter(d => d.cat === cat && d.cls >= lo && d.cls <= hi && d.dur > 0).sort((a, b) => a.key.localeCompare(b.key));
  // 离线端 (pcchars.js): 外观和身上装备都按 SPT 3.9.8 usec / bear 预设抽, 装备物品就是身上画的那件 (尸体掉落一致); 护甲 / 头盔满耐久
  const look = chars?.look?.(side.toLowerCase(), rng);
  if (look) {
    const gear = look.gear.filter(([, k]) => ITEMS[k]).map(([slot, k]) => { return [slot, renew(makeItem(k))]; });
    return { side, weapon, gear, parts: look.parts };
  }
  const armors = tier('armor', 3, 5), helmets = tier('helmet', 3, 4);
  const gear = [];
  if (armors.length && rng() < 0.85) { const d = armors[Math.floor(rng() * armors.length)]; gear.push(['armor', renew(makeItem(d.key))]); }
  if (helmets.length && rng() < 0.65) { const d = helmets[Math.floor(rng() * helmets.length)]; gear.push(['helmet', renew(makeItem(d.key))]); }
  const roster = (chars?.meta?.roster || []).filter(r => r.side === side && chars.meta.meshes[r.body]);
  const r = roster.length ? roster[Math.floor(rng() * roster.length)] : null;
  const parts = r ? [r.body, ...r.equip.filter(e => chars.meta.meshes[e])] : null;
  return { side, weapon, gear, parts };
}

// 开局刷 PMC：raid 已建好玩家与 Scav（setupBots 之后调用）
export function spawnPMCs(raid, rng = Math.random) {
  const m = raid.map, data = m.spawns, key = String(m.base || '').split('/').filter(Boolean).pop();
  if (data?.port?.disablePmcBots) return [];   // 剧情地图只使用已核对的源敌人事件，不补造 PMC 小队。
  const n = pmcCount(key, rng, data?.director?.players), pts = data?.pmcBots || data?.pmc || [];   // pmcBots: 迷宫的 PMC Bot 有自己的点 (玩家点在锁着的出生房里)
  if (!n || !pts.length) return [];
  const p = raid.player, minDist = data.director?.minDist ?? MIN_DIST;
  const cand = pts.map((s, i) => ({ s, i })).filter(({ s }) => Math.hypot(s[0] - p.x, s[2] - p.z) >= minDist);
  const out = [], placed = [[p.x, p.y, p.z]];   // 也和玩家错开 (工厂 MinDistToFreePoint 只有 10 m)
  for (let k = 0; k < n && cand.length; k++) {
    // 尽量彼此分开：先挑离玩家和已刷 PMC 都 ≥ SPREAD 的点
    const fresh = cand.filter(c => placed.every(q => Math.hypot(c.s[0] - q[0], c.s[2] - q[2]) >= SPREAD)), pool = fresh.length ? fresh : cand;
    const c = pool[Math.floor(rng() * pool.length)]; cand.splice(cand.indexOf(c), 1);
    const l = navPoint(m, c.s); if (!l) { k--; continue; }
    placed.push(c.s);
    const side = rng() < 0.5 ? 'USEC' : 'BEAR', kit = pmcLoadout(side, raid.chars, rng);
    const name = NAMES[side] + ' ' + (out.length + 1), level = pmcLevel(levelInfo(raid.career?.xp || 0).level, rng);
    const tag = rollPmcTag(side,rng);
    const b = new Bot(m, raid, l, { pmc: true, side, kit: takeKit('pmc' + side, rng) || undefined, weapon: kit.weapon || undefined, parts: kit.parts || undefined,
      gear: [...kit.gear.map(g => g[1]), makeDogtag(side, name, level,tag.id), ...pmcExtraLoot(rng)], name, voice: pickVoice(side, rng), skill: 0.95 + rng() * 0.35 });
    b.gameVersion = tag.version;
    b.level = level; b.role = side === 'USEC' ? 'pmcUSEC' : 'pmcBEAR'; b.group = 'pmc' + b.id; b.yaw = c.s[3] ?? b.yaw; b.syncMesh?.();
    // Bot.initGear 已按互斥检查后的 gearSlots 建好护甲，沿用该套实例和耐久。
    raid.bots.push(b); out.push(b);
  }
  if (out.length) raid.hud?.feed?.('情报：本局有 ' + out.length + ' 名 PMC');
  return out;
}
// PMC 尸体多带一点物资（原版 PMC 背包里通常有药品和交易品）
export function pmcExtraLoot(rng = Math.random) {
  const out = [];
  for (let i = 0; i < 2; i++) out.push(rollTable(pickWeighted([['med', 3], ['valuables', 2], ['tech', 2], ['food', 1]], rng), rng));
  return out;
}
