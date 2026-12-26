// hearing.js - 枪声: 有没有装消音器, Bot 多远能听到。照 PC 离线端 (地址是 GameAssembly.dll 的 RVA, 全文 analysis/offline_audio/HEARING.md)
import { ITEMS } from './items.js';
import { mounted } from './itemTree.js';
import { normalScale } from './botTargeting.js';

// 实际装着的配件里有没有消音器 (workbench.json 的 silencer = 模板父类是 Silencer)
export function silenced(item) {
  for (const part of mounted(item || {})) if (ITEMS[part.id]?.silencer) return true;
  return false;
}

// 出厂配置带不带消音器 (Bot 只有物品定义 bot.weapon, 没有装配树时用这个)。build = {槽: [物品, 序号, 子树]}
export const stockSilenced = def => (function has(tree) {
  return Object.values(tree || {}).some(([id, , sub]) => ITEMS[id]?.silencer || has(sub));
})(def?.build);

// 0x391a590: 开枪通知 Bot, 同一人最多每秒一次; 声音强度只看有没有消音器 (__BotGlobalSettings 的 GUNSHOT_SPREAD / GUNSHOT_SPREAD_SILENCE),
// 配件的 Loudness 和弹药的 ammoHear 都不参与
export const GUNSHOT = 280, GUNSHOT_SILENCED = 60, GUNSHOT_EVERY = 1;
// 开门 / 踹门 (踹开踹不开一样) 的声音强度: __BotGlobalSettings 的 SOUND_DOOR_OPEN_METERS / SOUND_DOOR_BREACH_METERS。开锁没有单独的数, 按开门算
export const DOOR_OPEN = 10, DOOR_BREACH = 35;
// <难度>_<角色>_BotGlobalSettings: [HearingSense, HEAR_DELAY_WHEN_PEACE, DISPERSION_COEF]
const SCAV = { easy: [1.05, .85, 1.6], normal: [1.85, .75, 2.6], hard: [2.85, .75, 3.6], impossible: [2.85, .75, 3.6] };
const SENSE = { assault: SCAV, marksman: { ...SCAV, impossible: [3.85, .5, 10.6] }, pmcUSEC: [2.9, 0, 10], pmcBEAR: [2.9, 0, 10], pmcBot: [2.9, 0, 10],
  bossKilla: [3.95, 0, 10], bossTagilla: [3.95, 0, 10], bossTagillaAgro: [3.95, 0, 10], bossKillaAgro: [3.95, 0, 10], bossKojaniy: [3.9, 0, 10], followerKojaniy: [3.9, 0, 10],
  exUsec: [10.9, 0, 20], bossKnight: [3.9, 0, 10], followerBigPipe: [3.95, 0, 10], followerBirdEye: [3.9, 0, 10], bossZryachiy: [4.9, 0, 10], followerZryachiy: [2.9, 0, 10],
  bossSanitar: [3.9, 0, 10], followerSanitar: [3.9, 0, 10], sectantPriest: [2.9, 0, 10], sectantWarrior: [2.9, 0, 10], bossGluhar: [3.9, 0, 10], followerGluharAssault: [3.9, 0, 10], followerGluharSecurity: [3.9, 0, 10], followerGluharScout: [3.9, 0, 10], bossKolontay: [3.9, 0, 10], followerKolontaySecurity: [3.9, 0, 10] };
export function hearingOf(bot) {
  const row = SENSE[bot.marksman ? 'marksman' : bot.role] || (bot.boss ? SENSE.bossKilla : SCAV);
  const [sense, delay, spread] = Array.isArray(row) ? row : row[bot.diff] || row.normal;
  return { sense, delay, spread };
}
const SPREAD_GUN = 40.6;   // DISPERSION_COEF_GUN: 听出来的位置在 x / z 上各偏 ± 距离 / 40.6
// 听到以后跑不跑过来, 离线端由小队的「待查地点」安排, 本作的 Bot 没有这一层。取舍: 走过来查看的距离和听到的距离成正比,
// 比例让「普通难度 Scav 听没装消音器的枪」保持本作原来的 75 m; 更远的只转身警戒
export const COME = 75 / (GUNSHOT * 1.85);

// 0x23cc980: 三维距离 < 强度 × HearingSense 才听得到。返回 {at 听出来的位置, come 走过来看, delay 反应延迟秒} 或 null
export function hearShot(bot, pos, power, rng = Math.random, coef = SPREAD_GUN) {
  // Keep the source preset available to the importer. In a raid, scale
  // detection range, localization precision and reaction speed once each.
  const scale = bot.world?.rules ? normalScale(bot) : 1;
  const { sense, delay } = hearingOf(bot), range = power * sense * scale;
  const d = Math.hypot(pos.x - bot.x, (pos.y ?? bot.y) - bot.y, pos.z - bot.z);
  if (!(d < range)) return null;
  const off = () => (rng() * 2 - 1) * d / (coef * scale);
  return { at: { ...pos, x: pos.x + off(), z: pos.z + off() }, come: d < range * COME, delay: delay / scale, distance: d };
}

// 玩家开了一枪: 每个活着的 Bot 各自判断。走得到的过去查看 (Bot.hear), 远处听到的转身警戒 (Bot.listen)。返回听到的 Bot 和结果, 给测试用
export function gunshotHeard(bots, pos, quiet, rng = Math.random) {
  const out = [];
  for (const bot of bots) {
    if (!bot.alive) continue;
    const heard = hearShot(bot, pos, quiet ? GUNSHOT_SILENCED : GUNSHOT, rng);
    if (!heard) continue;
    out.push({ bot, ...heard });
    if (bot.listen) bot.listen(heard); else if (heard.come) bot.hear(heard.at, Infinity);
  }
  return out;
}

// 开门 / 踹门 / 开锁: 听得见的距离同样是强度 × HearingSense (普通 Scav 开门 18.5 m、踹门 65 m)。听出来的位置按这个 Bot 自己的 DISPERSION_COEF 偏 (推断: 算法和枪声一样)。
// 听见就过来查看, 最远 COME_MAX = 普通 Scav 听枪声过来的距离, 再远 (首领听踹门能到 138 m) 只转身警戒 (本作的取舍)
export const COME_MAX = 75;
export function doorHeard(bots, pos, power, rng = Math.random) {
  const out = [];
  for (const bot of bots) {
    if (!bot.alive) continue; const h = hearShot(bot, pos, power, rng, hearingOf(bot).spread); if (!h) continue;
    h.come = h.distance < COME_MAX * (bot.world?.rules ? normalScale(bot) : 1); out.push({ bot, ...h }); if (bot.listen) bot.listen(h); else if (h.come) bot.hear(h.at, Infinity);
  }
  return out;
}

// 机关只传物理声源的坐标。不要把门、操作者或任务对象写进 Bot 的听觉记忆。
function sourcePoint(p) {
  if (!p) return null;
  const x = p.x ?? p[0], y = p.y ?? p[1], z = p.z ?? p[2];
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? { x, y, z } : null;
}

// 沿用普通门的听觉规则；刷卡提示、待机循环、开锁但没推门不算门动。
export function mechanismDoor(raid, source) {
  if (!raid?.bots?.length || raid.ended) return;
  const at = sourcePoint(source);
  if (at) doorHeard(raid.bots, at, DOOR_OPEN);
}

// 与原有投掷物共用爆炸反应：按各 Bot 到爆点的三维距离，警觉而非获得玩家目标。
export function blastHeard(raid, source) {
  if (!raid?.bots?.length || raid.ended) return;
  const at = sourcePoint(source);
  if (!at) return;
  for (const b of raid.bots) {
    if (b.alive && !b.body?.dead && Math.hypot(b.x-at.x, b.y-at.y, b.z-at.z) < 200)
      b.listen?.({ at: { ...at }, come: false, delay: .3 });
  }
}
