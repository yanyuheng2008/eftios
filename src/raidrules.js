// raidrules.js - 开局前的「游戏设置」: 天气 / 时间 / AI 数量和难度 / BOSS…。选项和中文名照离线端 RaidSettingsWindow (level48 #8148, tools/eft_ui_layout.py → analysis/raid_settings/)
//   窗口在 raidRulesView.js; 雨在 rain.js; 用在 raid.js (setupLighting / setupBots) 和 spawns.js (BotDirector)。存在本机, 每局沿用上次选的。
//   离线端每一档对应多少数字在服务器上, 客户端里没有: 倍率、云量、雾浓度是本作自己定的。原版标着 Coming soon 的几项 (自由视角、打开的门、耐力…) 没做; 风速、Scav 内战本作没有对应玩法, 不列。
import { readSafe, writeSafe } from './saveStore.js';
const KEY = 'sdc_raidrules_v1';
const pick = (...rows) => rows.map(([v, label, x]) => ({ v, label, x }));
export const RULES = {
  clouds: pick(['default', '默认'], ['Clear', '晴', -1], ['PartlyCloudy', '部分多云', -.6], ['Cloudy', '多云', -.3], ['CloudyWithGaps', '多云转晴', 0], ['HeavyCloudCover', '积云', .4], ['Thundercloud', '雷云', 1]),
  rain: pick(['NoRain', '不下雨', 0], ['Drizzling', '小雨', .25], ['Rain', '下雨', .5], ['Heavy', '大雨', .75], ['Shower', '倾盆大雨', 1]),
  fog: pick(['default', '默认'], ['NoFog', '无雾', .0004], ['Faint', '轻微雾天', .006], ['Fog', '雾天', .016], ['Heavy', '大雾天', .035], ['Continuous', '持续雾天', .06]),
  time: pick(['default', '默认 11:31'], ['5', '05:00', 5], ['7', '07:00', 7], ['9', '09:00', 9], ['14', '14:00', 14], ['17', '17:00', 17], ['19', '19:00', 19], ['21', '21:00', 21], ['0', '00:00', 0], ['3', '03:00', 3]),
  flow: pick(['x0', 'x0 - 时间静止', 0], ['x0_25', 'x0.25 - 非常慢', .25], ['x0_5', 'x0.5 - 慢', .5], ['x1', 'x1 - 同在线', 1], ['x2', 'x2 - 快', 2], ['x4', 'x4 - 非常快', 4], ['x8', 'x8 - 超级快', 8]),
  amount: pick(['AsOnline', '同在线', 1], ['NoBots', '无', 0], ['Low', '低', .5], ['Medium', '中等', 1], ['High', '高', 1.5], ['Horde', '排山倒海', 2.5]),
  difficulty: pick(['AsOnline', '同在线'], ['Easy', '简单', 'easy'], ['Medium', '中等', 'normal'], ['Hard', '困难', 'hard'], ['Impossible', '地狱', 'impossible'], ['Random', '随机', 'random']),
  boss: pick(['AsOnline', '同在线', null], ['Always', '必定出现', 1]),
};
export const FLAGS = { randomWeather: '随机天气状况', randomTime: '随机时间', bosses: '开启BOSS', cursed: '被标记诅咒', noHunger: '不再消耗水分与能量' };
export const DEFAULTS = { clouds: 'default', rain: 'NoRain', fog: 'default', time: 'default', flow: 'x0', amount: 'AsOnline', difficulty: 'AsOnline', boss: 'AsOnline', randomWeather: false, randomTime: false, bosses: true, cursed: false, noHunger: false };
export function clean(o) { const r = { ...DEFAULTS }; for (const k in DEFAULTS) if (k in RULES ? RULES[k].some(x => x.v === o?.[k]) : typeof o?.[k] === 'boolean') r[k] = o[k]; return r; }
export function loadRules() { try { return clean(JSON.parse(readSafe(KEY, t => { JSON.parse(t); return t; }).value)); } catch { return { ...DEFAULTS }; } }
export function saveRules(r) { try { writeSafe(KEY, JSON.stringify(clean(r))); } catch { /* 存不下: 这次照用, 下次回默认 */ } }
export const value = (r, k) => RULES[k].find(x => x.v === r[k])?.x;
export const labelOf = (r, k) => RULES[k].find(x => x.v === r[k])?.label;
// 选地图界面按钮上方那行小字: 只写和默认不一样的
export function summary(r) {
  const o = []; if (r.randomWeather) o.push('随机天气'); else for (const k of ['clouds', 'rain', 'fog']) if (r[k] !== DEFAULTS[k]) o.push(labelOf(r, k)); if (r.randomTime) o.push('随机时间'); else if (r.time !== 'default') o.push(labelOf(r, 'time'));
  if (r.flow !== 'x0') o.push('时间 ' + r.flow.replace('_', '.')); if (r.amount !== 'AsOnline') o.push('AI ' + labelOf(r, 'amount')); if (r.difficulty !== 'AsOnline') o.push('难度 ' + labelOf(r, 'difficulty')); if (!r.bosses) o.push('无BOSS'); else if (r.boss === 'Always') o.push('必出BOSS'); if (r.cursed) o.push('诅咒'); if (r.noHunger) o.push('不耗水食');
  return o.join(' · ');
}
// 这一局的天空: { hour, cloudiness, fog, rain 0–1, flow }; 没选的 = undefined, 用地图原来的
export function skyOf(r, rng = Math.random) {
  const any = k => { const L = RULES[k].filter(x => x.v !== 'default'); return L[rng() * L.length | 0].x; }, W = r.randomWeather;
  const rain = W ? (rng() < .3 ? any('rain') : 0) : value(r, 'rain') || 0; let cloudiness = W ? any('clouds') : value(r, 'clouds'), fog = W ? (rng() < .7 ? .002 : any('fog')) : value(r, 'fog'), hour = r.randomTime ? 5 + rng() * 16.5 : value(r, 'time');
  if (rain) { cloudiness = Math.max(cloudiness ?? -1, .15 + rain * .7); fog = Math.max(fog ?? 0, .003 + rain * .006); }   // 下雨天总有云, 远处发灰
  return { hour, cloudiness, fog, rain, flow: value(r, 'flow') || 0 };
}
export const SKILL = { easy: .85, normal: 1, hard: 1.15, impossible: 1.3 };   // 和 raid.directorStep 的波次难度同一组倍率
const LEVELS = Object.keys(SKILL);
// AI: null = 一个都不刷; { k 数量倍率, diff(原来的难度) → 这局的难度 }
export function botsOf(r, rng = Math.random) { const k = value(r, 'amount'), d = value(r, 'difficulty'); return k === 0 ? null : { k, amount:r.amount, forced: !!d, diff: was => d === 'random' ? LEVELS[rng() * LEVELS.length | 0] : d || was }; }
// 首领名单: 关 = 空; 必定出现 = 每一组的概率都当 100%
export function bossesOf(r, list = [], rng = Math.random) { if (!r.bosses || r.amount === 'NoBots') return []; if (r.boss !== 'Always') return list; return list.map(b => [rng(), { ...b, chance: 1 }]).sort((a, b) => a[0] - b[0]).map(x => x[1]); }
