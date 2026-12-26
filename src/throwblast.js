// throwblast.js - 爆炸: 冲击伤害、破片、护甲磨损、脑震荡、闪光、镜头震动、烟幕挡视线。上半是纯函数 (单测对着公式算), 下半 explode() 把结果交给战局。
// 出处 = GameAssembly.dll 1.0.6.5 (RVA), 全文 analysis/roadmap/throwables/REPORT.md:
//   0x1e2b460 总流程: 半径 = max(2 × MaxExplosionDistance, Blindness.y, Contusion.y) 里的人各记一次距离 → 闪光 → 对着人飞的破片 → 冲击 → 剩下的破片乱飞
//   0x283dcd0 冲击: 每个命中碰撞体各算一次 Strength × 反插值(最远 → 最近, 距离) × 遮挡系数, 同一部位只取最大的一次; 全身每个部位都吃。伤害类型 0x20, 不乘「环境伤害系数」(那只管铁丝网和火, 0x1ffabb0 掩码 0x18)
//             脑震荡秒数 = 反插值(y → x, 距离) × z, 全被墙挡住时再 × 反插值(0.4 米 → 0.01 米, 墙厚), 超过 2 秒才算; 护甲掉耐久 = (1 − 反插值(x → y, 距离)) × z
//   0x8a60a0 闪光: 眼睛到手雷没有遮挡, 强度 = 反插值(y → x, 距离) × clamp01(视线方向 · 手雷方向); 白屏时长 = 反插值(y → 0, 距离) × z; 眩晕时长 = z × 强度 (都再加 0.2 秒)
//   0x2d9d600 破片: 一共最多 30 片; 初速 × (0.5 … 0.95); 贴着地面炸时往下的四分之三翻成往上, 离地超过 4 米时往上的四分之三翻成往下
import { PART_INDEX, EFT, eftWounds } from './damage.js';
import { blastHeard } from './hearing.js';
import { coverDistance } from './flight.js';
import { SHRAPNEL } from './throwablesPhys.js';
import { onSphere, kindOf } from './throwables.js';

const c01 = v => v < 0 ? 0 : v > 1 ? 1 : v, d3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
// Mathf.InverseLerp: a == b 时 0
export const inv = (a, b, v) => a === b ? 0 : c01((v - a) / (b - a));
export const BLAST = { shards: 30, aim: { most: 3, least: .3, step: 2, up: .8, off: .5 }, speed: [.5, 20], ground: 4, low: .3, wall: [.4, .01], contusion: 2, residue: .2, penPlus: 2 };
// TestGlobals ArmorMaterials.*.ExplosionDestructibility
export const EXPLOSION_WEAR = { Aluminium: .45, Aramid: .15, ArmoredSteel: .45, Ceramic: .525, Combined: .2, Glass: .6, Titan: .375, UHMWPE: .3 };
const F = spec => spec.sourceFields;
export const reach = spec => { const f = F(spec); return Math.max(2 * f.MaxExplosionDistance, f.Blindness.y, f.Contusion.y); };
export const blastDamage = (spec, d) => F(spec).Strength * inv(F(spec).MaxExplosionDistance, F(spec).MinExplosionDistance, d);
export const armorWear = (spec, d) => { const a = F(spec).ArmorDistanceDistanceDamage; return (1 - inv(a.x, a.y, d)) * a.z; };
export const contusionTime = (spec, d) => { const c = F(spec).Contusion; return inv(c.y, c.x, d) * c.z; };
export const shake = (spec, d) => inv(3 * F(spec).MaxExplosionDistance, .5 * F(spec).MinExplosionDistance, d);
// 挡着的东西 [{level, chance}…] → 系数; null = 完全挡住。pen = 破片的穿透力: 每穿一层减 (层级 + 2), 剩余比例 t → 1 − √(1 − t²)
export function coverFactor(layers, pen) {
  let sum = 0; for (const l of layers) { if (l.level > pen || !(l.chance > 1e-6)) return null; if (l.level > 1e-6) sum += l.level + BLAST.penPlus; }
  if (!(pen > 1e-6)) return 1; const t = c01((pen - sum) / pen); return 1 - Math.sqrt(1 - t * t);
}
export const wallFactor = thick => inv(BLAST.wall[0], BLAST.wall[1], thick);
// 闪光。guard = 眼镜 / 面罩 / 头盔剩下的比例 (1 = 没戴)。返回 {power 强度, white 白屏秒, stun 眩晕秒}
export function flashAt(spec, { dist, dot, guard = 1 }) {
  const b = F(spec).Blindness, power = inv(b.y, b.x, dist) * c01(dot); if (!(power > 1e-5)) return null;
  const near = inv(b.y, 0, dist) * guard; return { power, white: near * b.z * guard + BLAST.residue, stun: b.z * power * guard + BLAST.residue };
}
// 对着某个人飞的破片: 每一条是离准心的偏移量 (米); 总数 × 2 ÷ 球面积, 不到 0.3 就没有
export function aimedShards(count, d) {
  let n = Math.min(BLAST.aim.most, Math.max(0, 2 * count / (4 * Math.PI * d * d))); const out = []; while (n > BLAST.aim.least) { const p = Math.min(BLAST.aim.step, Math.max(BLAST.aim.least, n)); n -= p; out.push(BLAST.aim.off / p); } return out;
}
// 剩下乱飞的。height: 离正下方地面多高 (Infinity = 4 米内没有)
export function looseShards(count, aimed, height, rnd = Math.random) {
  const out = []; for (let i = 0; i < Math.min(BLAST.shards, count) - aimed; i++) { const d = onSphere(rnd); if ((height >= BLAST.ground ? d.y > 0 : height < BLAST.low && d.y < 0) && i % 4 < 3) d.y = -d.y; out.push({ dir: d, k: BLAST.speed[0] + ((i + aimed) % 10) / BLAST.speed[1] }); } return out;
}
// 破片 = 一发子弹 (ballistics.js 的弹药格式)
const shards = new Map();
export function shardRound(id) {
  if (shards.has(id)) return shards.get(id); const a = SHRAPNEL[id]; if (!a) return null;
  const r = { speed: a.InitialSpeed, mass: a.BulletMassGram / 1000, diameter: a.BulletDiameterMilimeters / 1000, bc: a.BallisticCoeficient, damage: a.Damage, penetration: a.PenetrationPower, armorDamage: a.ArmorDamage / 100, tracer: false, pellets: 1, acc: 1, arf: 1, spread: 0, coi: 0, lightBleed: a.LightBleedingDelta, heavyBleed: a.HeavyBleedingDelta, frag: a.FragmentationChance, fragMin: a.MinFragmentsCount, fragMax: a.MaxFragmentsCount, penObs: a.PenetrationChanceObstacle, penDmgMod: a.PenetrationDamageMod, ricochet: a.RicochetChance, penDev: 0 };
  shards.set(id, r); return r;
}

// 从 a 到 b 之间逐层碰到的碰撞体
export function layersBetween(map, a, b) {
  const L = d3(a, b), out = []; if (L < .02) return out; const d = { x: (b.x - a.x) / L, y: (b.y - a.y) / L, z: (b.z - a.z) / L }, passed = new Set(); let from = 0;
  for (let i = 0; i < 12; i++) {
    const shot = { eft: true, passed, coverHit: null }, o = { x: a.x + d.x * from, y: a.y + d.y * from, z: a.z + d.z * from }, t = coverDistance(o, d, map, L - from, shot); if (!(t <= L - from)) return out; const h = shot.coverHit;
    if (!h) { out.push({ level: Infinity, chance: 0, t: from + t }); return out; }   // 地形
    const W = h.world || map.shotCover, k = h.index ?? h.instance; out.push({ level: W.penLevel?.[k] ?? Infinity, chance: W.penChance?.[k] ?? 0, t: from + t }); passed.add(h.instance);
  }
  out.push({ level: Infinity, chance: 0, t: L }); return out;
}
// 墙有多厚: 从两头各打一条, 中间夹着的
export function wallThickness(map, a, b) { const f = layersBetween(map, a, b), g = layersBetween(map, b, a); if (!f.length || !g.length) return 0; return Math.max(0, d3(a, b) - f[0].t - g[0].t); }

// ---- 烟幕挡视线 ----  SmokeGrenadeSettings: 触发球半径 0.8 米、球心在上方 0.5 米, 整个按 曲线 × 初始半径 × 倍率 (5 倍) 放大 → 最大 4 米; 时间 = 喷了多久 ÷ EmitTime, 曲线走到 1.24 (0x3c06da0 / 0x25421d0)
export const SMOKE = { r: .8, lift: .5, on: .1 };
const hermite = (k, t) => { if (t <= k[0][0]) return k[0][1]; const n = k.length - 1; if (t >= k[n][0]) return k[n][1]; let i = 0; while (t > k[i + 1][0]) i++; const a = k[i], b = k[i + 1], d = b[0] - a[0], u = (t - a[0]) / d, m = q => Math.abs(q) > 1e4 ? 0 : q, u2 = u * u, u3 = u2 * u; return (2 * u3 - 3 * u2 + 1) * a[1] + (u3 - 2 * u2 + u) * d * m(a[3]) + (3 * u2 - 2 * u3) * b[1] + (u3 - u2) * d * m(b[2]); };
export class SmokeField {
  constructor() { this.list = []; }
  add(spec, body, at, now) { const s = { cfg: body.smoke, emit: F(spec).EmitTime, at, t0: now, r: 0, c: { ...at }, k: 0 }; this.list.push(s); return s; }
  update(now) {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const s = this.list[i], x = (now - s.t0) / s.emit, K = s.cfg.size, k = s.k = c01(hermite(K, x)); if (x > K.at(-1)[0]) { this.list.splice(i, 1); continue; } const big = k * s.cfg.r0 * s.cfg.k;
      s.r = k > SMOKE.on ? SMOKE.r * big : 0; s.c.x = s.at.x; s.c.y = s.at.y + SMOKE.lift * big; s.c.z = s.at.z;
    }
  }
  blocks(a, b) { for (const s of this.list) { if (!(s.r > 0)) continue; const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, l2 = dx * dx + dy * dy + dz * dz || 1, u = c01(((s.c.x - a.x) * dx + (s.c.y - a.y) * dy + (s.c.z - a.z) * dz) / l2); if (Math.hypot(a.x + dx * u - s.c.x, a.y + dy * u - s.c.y, a.z + dz * u - s.c.z) < s.r) return true; } return false; }
}

// ---- 接到战局上 ----
const PART7 = Object.keys(PART_INDEX);
const mid = v => ({ x: (v.a.x + v.b.x) / 2, y: (v.a.y + v.b.y) / 2, z: (v.a.z + v.b.z) / 2 });
// 一个人的命中体 → [{part, p}] (没有骨骼体积时按身高给七个点)
export function targetsOf(who) {
  const V = typeof who.volumes === 'function' ? who.volumes() : who.volumes; if (V?.length) return V.map(v => ({ part: v.part, p: mid(v) })); const h = who.height || 1.75;
  return PART7.map(part => ({ part, p: { x: who.x, y: who.y + h * ({ head: .93, thorax: .75, stomach: .58, larm: .7, rarm: .7, lleg: .25, rleg: .25 })[part], z: who.z } }));
}
/** 炸一次。at: 爆心 (离地 8 厘米), by: 谁扔的 (null = 玩家)。R = 战局。返回 {hits: [...], shards} 供记录和测试 */
export function explode(R, spec, at, { by = null, item = null, rnd = Math.random, height = null } = {}) {
  const f = F(spec), kind = kindOf(spec), P = R.player, map = R.map, round = shardRound(f.FragmentType), pen = round?.penetration ?? 0, out = { hits: [], shards: 0, kind }, name = spec.short || spec.sourceName, far = reach(spec);
  const player = { who: P, me: true, x: P.x, y: P.y + (P.jumpY || 0), z: P.z, height: (P.eyeHeight?.() || 1.6) + .14, volumes: P.hitVolumes, body: P.body }, all = [player, ...R.bots.filter(b => b.alive).map(b => ({ who: b, x: b.x, y: b.y, z: b.z, height: b.height, volumes: b.char?.hitVolumes ? () => { b.poseNow?.(); return b.char.hitVolumes(); } : null /* 画面外的人姿势是攒着没算的 (ai.js poseBots), 从没露过面的七个部位全缩在脚底: 炸之前先补上 */, body: b.body }))];
  const near = all.filter(t => !t.body.dead && Math.hypot(t.x - at.x, t.y + .9 - at.y, t.z - at.z) <= far + 1);
  for (const t of near) { t.at = targetsOf(t); t.d = Math.hypot(t.x - at.x, t.y - at.y, t.z - at.z); }
  if (kind === 'flash') for (const t of near) flash(R, spec, at, t, map, rnd, out);
  if (f.FragmentsCount > 0 && round) {
    const fire = (dir, k, foe) => R.rounds?.push({ pos: { ...at }, v: { x: dir.x * round.speed * k, y: dir.y * round.speed * k, z: dir.z * round.speed * k }, ammo: round, time: 1.6, dist: 0, batch: { enemy: foe, round, ammo: null, by, weapon: item, def: null, grenade: name, confirmed: false }, visible: false, eft: true, life: 1, rico: 0 });
    let aimed = 0; for (const t of near) for (const off of aimedShards(f.FragmentsCount, Math.max(.5, t.d))) { const s = onSphere(rnd), d = { x: t.x + s.x * off - at.x, y: t.y + BLAST.aim.up + s.y * off - at.y, z: t.z + s.z * off - at.z }, l = Math.hypot(d.x, d.y, d.z) || 1; aimed++; fire({ x: d.x / l, y: d.y / l, z: d.z / l }, 1, !!t.me); }
    const h = height ?? groundBelow(map, at);
    for (const s of looseShards(f.FragmentsCount, aimed, h, rnd)) {   // 一颗弹丸在 raid.fly 里只能打「玩家」或「机器人」一边: 朝着玩家那边去的算打玩家的
      const px = P.x - at.x, py = P.y + .9 - at.y, pz = P.z - at.z, l = Math.hypot(px, py, pz) || 1, c = (s.dir.x * px + s.dir.y * py + s.dir.z * pz) / l; fire(s.dir, s.k, c > 0 && Math.sqrt(Math.max(0, 1 - c * c)) * l < 1.1); aimed++; }
    out.shards = aimed;
  }
  if (f.Strength > 0 || f.Contusion.z > 0) for (const t of near) if (t.d <= Math.max(f.MaxExplosionDistance, f.Contusion.y)) blast(R, spec, at, t, map, pen, rnd, out, { by, item, name });
  if (kind === 'frag' && f.Strength > 0)
    R.windowGlass?.blast(at, f.MaxExplosionDistance, coverDistance, R.effects?.impacts);
  const my = Math.hypot(P.x - at.x, P.y + .9 - at.y, P.z - at.z), k = shake(spec, my); if (k > 0 && !P.body.dead) R.throws?.fx?.quake(k);
  blastHeard(R, at);
  return out;
}
export function groundBelow(map, at) { const t = coverDistance({ x: at.x, y: at.y + .05, z: at.z }, { x: 0, y: -1, z: 0 }, map, BLAST.ground, { eft: true, passed: new Set(), coverHit: null }); return t <= BLAST.ground ? Math.max(0, t - .05) : Infinity; }
function blast(R, spec, at, t, map, pen, rnd, out, { by, item, name }) {
  const best = {}, wear = {}, me = !!t.me, body = t.body; let open = false;
  for (const { part, p } of t.at) {
    const d = d3(at, p), k = coverFactor(layersBetween(map, at, p), pen); if (k === null) continue; open = true;
    const dmg = blastDamage(spec, d) * k; if (dmg > (best[part] || 0)) best[part] = dmg; wear[part] = Math.max(wear[part] || 0, armorWear(spec, d));
  }
  const was = !body.dead; let total = 0;
  const gear = Object.values(wear).some(v => v > 0) && (me ? R.gearOf?.(R.loadout?.slots) : t.who.gearState); if (gear?.armors?.length) { for (const a of gear.armors) { const w = Math.max(0, ...a.c.cols.map(c => wear[partOfCollider(c)] || 0)); if (w > 0 && a.st.cur > 0) a.st.cur = Math.max(0, a.st.cur - w * (EXPLOSION_WEAR[a.c.mat] ?? .4)); } R.wearBack?.(gear); }
  for (const part of PART7) { const dmg = best[part]; if (!(dmg > .5) || body.dead) continue; body.shot(part, dmg, dmg, rnd, eftWounds(PART_INDEX[part], dmg, body.max[part], {}, false, rnd)); total += dmg; }
  if (!me && !by && total > 0) upset(R, t.who);
  let con = contusionTime(spec, t.d); if (con > BLAST.contusion) { if (!open) con *= wallFactor(wallThickness(map, at, t.at.find(q => q.part === 'thorax')?.p || t.at[0].p)); if (con > BLAST.contusion && me && !body.dead) { (t.who.buffs ??= []).push({ type: 'Contusion', value: 0, delay: .1, left: con }); out.contusion = con; } }
  const hit = { me, who: t.who, d: t.d, parts: best, total, open, killed: was && body.dead }; out.hits.push(hit); if (!(total > 0)) return;
  if (me) {
    R.hurtBy = { type: 'GrenadeFragment', name, bot: by, weapon: null, part: Object.keys(best).sort((a, b) => best[b] - best[a])[0], dist: t.d, dir: { x: t.x - at.x, y: 0, z: t.z - at.z }, fatal: body.dead }; if (R.log) R.log.hurt = (R.log.hurt || 0) + total;
    R.hitfx?.hit({ part: 'thorax', dmg: Math.min(80, total / 3), absorbed: 0, painkiller: body.analgesia > 0 }); R.audio?.hurt?.({ armor: false, part: 'thorax', damage: Math.min(80, total / 3), dead: body.dead, critical: body.total() / body.totalMax() < .2 });
  } else if (body.dead && t.who.alive) fell(R, t.who, by, item, name, t.d);
}
// 玩家的雷伤到同伙 (Scav 局 / 会先警告的首领): 敌对和「袭击友军」的记账和 raid.resolveHit 一样
export function upset(R, b) {
  const f = R.factions; if (!f || !(R.scavMode || f.soft(b))) return; if (f.friendlyByDefault(b)) b.friendlyHit = true;
  const p = R.player, pos = { x: p.x, y: p.y, z: p.z }; for (const o of f.onPlayerHit(b, R.bots, b.body.dead)) if (o.alive && !o.body.dead) o.hear?.(pos, Infinity);
}
// 炸死一个机器人: 保留击杀数 / 任务, 和 raid.resolveHit 一样不提供即时击杀确认
export function fell(R, b, by, item, name, dist) {
  b.lastHit = { part: 'thorax', raw: 0, dmg: 0, dist }; if (by && b.friendlyHit) b.friendlyHit = false; b.die(); if (by) return;   /* Bot 炸死 Bot: 不记玩家的击杀 / 误杀 */ R.kills = (R.kills || 0) + 1; R.quests?.shot?.(b, { part: 'thorax', dist, weapon: item, kill: true });
}
// EFT 命中碰撞体名 → 部位 (护甲磨损用)
export const partOfCollider = c => EFT.colliders.find(k => k.col === c)?.part || (/head|eye|ear|jaw/i.test(c) ? 'head' : /Arm/.test(c) ? c.startsWith('Left') ? 'larm' : 'rarm' : /Thigh|Calf/.test(c) ? c.startsWith('Left') ? 'lleg' : 'rleg' : /Low|Pelvis|ChestDown|SpineDown/.test(c) ? 'stomach' : 'thorax');
function flash(R, spec, at, t, map, rnd, out) {
  const head = t.at.find(q => q.part === 'head')?.p || { x: t.x, y: t.y + 1.6, z: t.z }, d = d3(head, at); if (d > F(spec).Blindness.y || map.lineOfSight && !map.lineOfSight(head, at)) return;
  const l = d || 1, w = t.who, yaw = (w.yaw || 0) + (w.headYaw || 0), pitch = t.me ? (w.pitch || 0) + (w.headPitch || 0) : 0, look = { x: -Math.sin(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: -Math.cos(yaw) * Math.cos(pitch) }, dot = ((at.x - head.x) * look.x + (at.y - head.y) * look.y + (at.z - head.z) * look.z) / l;
  if (!t.me && R.botnades) { const s = R.botnades.flash(w, spec, { dist: d, dot, at }); if (s) out.hits.push({ me: false, who: w, d, flash: s }); return; }   // Bot 按自己那套时长 (botnade.js)
  const r = flashAt(spec, { dist: d, dot, guard: t.me ? R.throws?.eyeGuard?.() ?? 1 : 1 }); if (!r) return; out.hits.push({ me: !!t.me, who: w, d, flash: r }); if (t.me) R.throws?.fx?.blind(r); else { w.blindT = Math.max(w.blindT || 0, F(spec).Blindness.z * r.power); w.sawLast = false; }
}
