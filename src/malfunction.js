// malfunction.js - 武器故障 / 枪管过热 / 磨损 / 弹匣余量的文字, 全部照 PC 离线端 GameAssembly.dll 的函数写 (地址和推导见 analysis/hud_offline/NOTES.md)。
// 数值 = assets/weapons/malfunction.json (tools/export_malfunction.py ← TestItemTemplates / TestGlobals)。这里只有算式, 不碰战局对象。
import { ITEMS } from './items.js';
import { mounted, feed, MAG } from './itemTree.js';

// 故障类型 (离线端 Weapon.EMalfunctionState) 和来源 (EMalfunctionSource)
export const MALF = { MISFIRE: 1, JAM: 2, HARD_SLIDE: 3, SOFT_SLIDE: 4, FEED: 5 };
export const MALF_NAME = { 1: '无法开火', 2: '无法抛壳', 3: '枪闩卡住', 4: '枪闩卡住', 5: '无法上弹' };   // 本地化 Malfunction: Misfire / Jam / HardSlide / SoftSlide / Feed
export const SOURCE = { DURABILITY: 0, AMMO: 1, MAGAZINE: 2, OVERHEAT: 4 };
const DEFAULT = { malf: { AmmoMalfChanceMult: 1, MagazineMalfChanceMult: 1, DurRangeToIgnoreMalfs: { x: 93, y: 100 }, DurFeedWt: .1, DurMisfireWt: .1, DurJamWt: .6, DurSoftSlideWt: .2, DurHardSlideMinWt: .3, DurHardSlideMaxWt: .8,
  AmmoMisfireWt: .7, AmmoFeedWt: .2, AmmoJamWt: .1, OverheatFeedWt: .35, OverheatJamWt: .25, OverheatSoftSlideWt: .7, OverheatHardSlideMinWt: .3, OverheatHardSlideMaxWt: 1.2, ShowGlowAttemptsCount: 3 },
heat: { MinOverheat: 0, MaxOverheat: 200, OverheatProblemsStart: 100, ModHeatFactor: 1, ModCoolFactor: 1, MinWearOnOverheat: .1, MaxWearOnOverheat: .2, MinWearOnMaxOverheat: .2, MaxWearOnMaxOverheat: .7, OverheatWearLimit: .55,
  MinMalfChance: .5, MaxMalfChance: 9, DurReduceMinMult: 1, DurReduceMaxMult: 3, StartSlideOverheat: 200, FixSlideOverheat: 170, MaxOverheatCoolCoef: 6 },
trouble: { EliteDurabilityChanceReduceMult: .3, EliteAmmoChanceReduceMult: .3, EliteMagChanceReduceMult: .3 }, checkTime: 3, guns: {}, mags: {}, mods: {}, ammo: {} };
export const MD = { ...DEFAULT, ready: false };
export function setMalfData(j) { if (j) Object.assign(MD, j, { ready: true }); return MD; }
export function loadMalf(url = './assets/weapons/malfunction.json') { return MD.promise ||= fetch(url).then(r => r.ok ? r.json() : null).then(setMalfData).catch(() => MD); }

const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * clamp(t, 0, 1);
const tid = k => ITEMS[k]?.id ?? k;
export const gunSpec = item => MD.guns[tid(item?.id)] || null;
const magSpec = item => { const m = item?.mods?.[MAG]; return m && MD.mags[tid(m.id)] || [0, 0, 0]; };
const ammoSpec = id => MD.ammo[tid(id)] || null;
// 所有配件的 [发热, 散热, 磨损] 系数连乘 (离线端逐个 mod 虚调用 HeatFactor / CoolFactor / DurabilityBurnModificator)
export function modFactors(item) { const f = [1, 1, 1]; for (const p of mounted(item)) { const m = MD.mods[tid(p.id)]; if (m) for (let i = 0; i < 3; i++) f[i] *= m[i]; } return f; }
export const durabilityOf = item => item?.dur ?? gunSpec(item)?.dur ?? 100;
const percent = item => durabilityOf(item) / (gunSpec(item)?.dur || 100) * 100;

// ---------- 过热 (状态放在 WeaponState.heat: {v 上次开火后的热, t 时刻, slide 正在卡滞}) ----------
// 0x4099890: 上次热按停火时间降下来
export function heatNow(item, heat, t) {
  const g = gunSpec(item), H = MD.heat, last = heat?.v || 0; if (!g || last <= 0) return 0;
  const k = H.MaxOverheatCoolCoef, cool = g.coolMods * modFactors(item)[1] * H.ModCoolFactor, dt = Math.max(0, t - heat.t);
  const drop = dt * last * g.coolGun * cool / (last - Math.pow(last / H.MaxOverheat + .0338 * k + .2925, 9.667 + .0668 * k));
  return clamp(last - drop, H.MinOverheat, H.MaxOverheat);
}
// 0x409b310: 打出一发 → 加热、掉耐久 (item.dur)、过热时连最大耐久一起掉 (item.durMax, 修理时的上限)。返回掉了多少耐久
export function shotWear(item, heat, ammoId, t, { skill = 0, rnd = Math.random } = {}) {
  const g = gunSpec(item), H = MD.heat; if (!g) return 0;
  const a = ammoSpec(ammoId) || [0, 0, 1, 1], f = modFactors(item);
  heat.v = g.heat ? clamp(heatNow(item, heat, t) + a[2] * f[0] * g.heatShot * g.heatGun * H.ModHeatFactor, H.MinOverheat, H.MaxOverheat) : 0; heat.t = t;
  const over = clamp(heat.v, H.OverheatProblemsStart, H.MaxOverheat) / 100 - 1, wear = lerp(H.DurReduceMinMult, H.DurReduceMaxMult, over);
  const loss = g.dur / g.res * g.burn * a[3] * f[2] * wear * (1 - skill), before = durabilityOf(item); item.dur = Math.max(0, before - loss);
  if (heat.v >= H.OverheatProblemsStart && (item.durMax ?? g.dur) / 100 >= H.OverheatWearLimit) {
    const cut = heat.v < H.MaxOverheat ? lerp(H.MinWearOnOverheat, H.MaxWearOnOverheat, over) : lerp(H.MinWearOnMaxOverheat, H.MaxWearOnMaxOverheat, rnd()), max = item.durMax ?? g.dur;
    if (max - cut > item.dur) item.durMax = Math.max(max - cut, H.OverheatWearLimit * 100);
  }
  if (heat.v >= H.StartSlideOverheat) heat.slide = true; if (heat.v <= H.FixSlideOverheat) heat.slide = false;
  return before - item.dur;
}

// ---------- 每发的故障概率 (0x2fa1070) ----------
// reduce: 精英「排障」技能减哪几个来源 (SOURCE 编号的集合)
export function malfChance(item, { ammo, heat = 0, reduce = null } = {}) {
  const g = gunSpec(item), M = MD.malf, H = MD.heat, z = { total: 0, dur: 0, mag: 0, ammo: 0, heat: 0, percent: 100 }; if (!g) return z;
  const a = ammoSpec(ammo) || [0, 0], raw = percent(item), x = Math.floor(raw + 1e-9), fr = g.fr, base = g.base + 1;
  z.percent = x; z.mag = magSpec(item)[0] * M.MagazineMalfChanceMult; z.ammo = (a[0] + a[1]) * M.AmmoMalfChanceMult;
  if (heat >= H.OverheatProblemsStart) z.heat = lerp(H.MinMalfChance, H.MaxMalfChance, (heat - H.OverheatProblemsStart) / (H.MaxOverheat - H.OverheatProblemsStart));
  const pow = x > 59 ? 3 + (100 - x) / (20 - 10 / Math.pow(fr / 10, .322))
    : Math.log10(Math.pow(101 - x, (50 - Math.pow(x, 1.286) / 4.8) / (Math.pow(fr, .17) / 2.9815 + 2.1)));
  z.dur = (Math.pow(base, pow) - 1) / 1000;
  if (reduce?.has(SOURCE.DURABILITY)) z.dur *= MD.trouble.EliteDurabilityChanceReduceMult;
  if (reduce?.has(SOURCE.MAGAZINE)) z.mag *= MD.trouble.EliteMagChanceReduceMult;
  if (reduce?.has(SOURCE.AMMO)) z.ammo *= MD.trouble.EliteAmmoChanceReduceMult;
  if (raw >= M.DurRangeToIgnoreMalfs.x && raw <= M.DurRangeToIgnoreMalfs.y) z.dur = z.mag = z.ammo = 0;   // 93–100% 耐久: 只有过热会出故障
  z.dur = clamp(z.dur, 0, 1); z.total = clamp(Math.round((z.dur + (z.mag + z.ammo + z.heat) / 1000) * 1e5) / 1e5, 0, 1);
  return z;
}
const weighted = (list, r) => { let s = 0; for (const e of list) s += e[1]; r *= s; for (const e of list) if ((r -= e[1]) <= 0) return e[0]; return list.at(-1)?.[0] ?? 0; };
// 这一发出不出故障、出哪种 (0x205a950 → 来源 0x20b3860 → 类型 0x2c7ed60)。roundsLeft = 弹匣里还剩几发 (不算膛里这发)
export function rollMalf(item, { ammo, heat = null, t = 0, roundsLeft = 0, reduce = null, rnd = Math.random } = {}) {
  const g = gunSpec(item); if (!g) return { kind: 0 };
  const M = MD.malf, H = MD.heat, hot = heatNow(item, heat, t), more = roundsLeft > 0, hasMag = !!feed(item), can = k => !g.no.includes(k);
  if (heat?.slide && hot > H.FixSlideOverheat && can(3) && more) return { kind: MALF.SOFT_SLIDE, source: SOURCE.OVERHEAT };   // 打到 200 度: 每发都卡, 降到 170 才好
  const z = malfChance(item, { ammo, heat: hot, reduce }); if (!(rnd() < z.total)) return { kind: 0, chance: z };
  const from = [[SOURCE.DURABILITY, z.dur]]; if (z.ammo > 0) from.push([SOURCE.AMMO, z.ammo / 1000]); if (z.mag > 0 && more && hasMag) from.push([SOURCE.MAGAZINE, z.mag / 1000]); if (z.heat > 0) from.push([SOURCE.OVERHEAT, z.heat / 1000]);
  const source = weighted(from, rnd()), kinds = [], jam = more || !g.catch || !hasMag, worn = z.percent <= 5 ? 1 - z.percent / 5 : -1;
  if (source === SOURCE.DURABILITY) {
    if (more && can(5)) kinds.push([5, M.DurFeedWt]); if (can(1)) kinds.push([1, M.DurMisfireWt]); if (jam && can(2)) kinds.push([2, M.DurJamWt]);
    if (more && can(3)) kinds.push([4, M.DurSoftSlideWt]); if (worn >= 0 && more && can(3)) kinds.push([3, lerp(M.DurHardSlideMinWt, M.DurHardSlideMaxWt, worn)]);
  } else if (source === SOURCE.AMMO) {
    if (can(1)) kinds.push([1, M.AmmoMisfireWt / z.ammo]); if (more && can(5)) kinds.push([5, M.AmmoFeedWt]); if (jam && can(2)) kinds.push([2, M.AmmoJamWt]);
  } else if (source === SOURCE.MAGAZINE) { if (more && can(5)) kinds.push([5, 1]); }
  else {
    if (more && can(5)) kinds.push([5, M.OverheatFeedWt]); if (jam && can(2)) kinds.push([2, M.OverheatJamWt]);
    if (more && can(3)) kinds.push([4, M.OverheatSoftSlideWt]); if (worn >= 0 && more && can(3)) kinds.push([3, lerp(M.OverheatHardSlideMinWt, M.OverheatHardSlideMaxWt, worn)]);
  }
  return { kind: kinds.length ? weighted(kinds, rnd()) : 0, source, chance: z };
}

// ---------- 弹匣余量的文字 ----------
// 弹匣技能每 10 级升一档 (0x91bc20); 弹匣自己的「检查等级」更高就用它 (模板 CheckOverride, 0–2)
export const magLevel = (skillLevel, mag) => Math.max(Math.floor((skillLevel || 0) / 10), mag && MD.mags[tid(mag.id)]?.[1] || 0);
const ROUGH = ['几乎空了', '少于一半', '大约一半', '几乎全满'], ROUGH_GRID = ['~空', '< 1/2', '~ 1/2', '~满'];
const five = n => Math.floor(n / 5 + .5) * 5, third = (n, cap) => Math.min(3, Math.floor(n * 3.33 / cap + .5));
// 手上检查弹匣后右下角写的字 (0x1b07540); open = 转轮 / 多枪膛 / 固定弹仓, 看得见就写准数 (0x3d18fc0)
export function checkText(n, cap, level, open = false) {
  if (open) return n >= cap ? '满' : n ? String(n) : '空';
  if (n >= cap - 1) return '满'; if (!n) return '空';
  if (level <= 0) return ROUGH[third(n, cap)];
  if (level === 1 && cap > 10) return n < 5 ? '少于5' : '约. ' + five(n);
  return String(n);
}
// 背包格子角标 (0x3a63b90): 战局里没检查过的写「?/30」; inGun = 插在枪上的弹匣, 少一发 (上了膛) 也写准数
export function gridText(n, cap, level, checked, inGun = false) {
  if (n <= 0) return '0/' + cap; if (!checked) return '?/' + cap;
  if (n >= (inGun ? cap - 1 : cap)) return n + '/' + cap;
  if (level <= 0) return ROUGH_GRID[third(n, cap)];
  if (level === 1 && cap > 10) return n < 5 ? '<5' : '~' + Math.min(cap, five(n));
  return n + '/' + cap;
}
