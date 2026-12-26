// botnade.js - 人机扔雷、躲雷、被闪、隔烟打。照 PC 离线端 1.0.6.5 (GameAssembly.dll 的地址和逐条证据: analysis/roadmap/bot_grenade/REPORT.md; 接到 ai.js / raid.js / throws.js 哪几行: 同目录 INTEGRATION.md)。
// 扔 (0x3481b60 → 0x3243de0 → 0x229d240): 普通 Scav / PMC 只有「看得见敌人、站着能打的时候顺手扔一颗」这一种扔法, 没有专门去扔躲着的人。
// 压制扔 (决策 0x18, 0x15e0ad0 / 0x281e360 → 0x6f1230 → 0xe5e4b0): 只有 Killa、Tagilla 和邪教徒战士的战术里有: 22–41 米、看不见 (打不着) 他、他离最后看见的地方不到 5 米、没有比自己更靠近他的掩体可去、没在压制中 → 往最后看见的地方 45° 抛一颗破片雷, 扔完 8 秒内不再压 (见 suppress)。
//   每次尝试隔 DELTA_NEXT_ATTEMPT 10 秒 (试了没扔成也算); 对方在冲刺不扔; 落点 8 米内有同组的不扔; 离目标不到 12 米不扔; 仰角固定 (多数 15°, 首领和护卫 45°), 按仰角反算初速, 弹道分 10 段逐段看有没有挡住;
//   方向三个分量各加 ±GrenadePrecision 的随机偏移。同组刚有人扔过: 头两次隔 5 秒, 之后隔 2 秒。
// 躲 (0x20c19f0 → 0x3fe9450 → 0x122ce30 → 0x1cb2000): 雷一出手, 65 米内的 Bot 全都知道 (不看有没有看见、听见), 喊「手雷」; 过 DELTA_GRENADE_START_TIME (Scav 0.7 秒, 别人 0.01 秒) 以后, 只要离雷现在的位置不到 13.2 米就跑,
//   跑去最近的、和雷之间有东西挡着的地方; 找不到就背着雷跑 12 米。炸了或者过 7 秒就算完。
// 不碰画面。用到战局 (R) 的: t / bots / map / throws / talk / botShot / fpLib。b.nade = 每个 Bot 自己的一份。
import { THROWABLE_SPECS } from './throwablesData.js';
import { BODY } from './throwablesPhys.js';
import { kindOf } from './throwables.js';
import { fullAuto, shotGap } from './botfire.js';
import { NADE_RULES, NADE_CARRY } from './botnadeData.js';
import { NadeView } from './botnadeview.js';
import { mount } from './posts.js';

export const NADE = { g: 9.81, lift: 1.1, skip: .2, parts: 10, mass: .5, force: 1.3, aim: 1,   // 出手点 = 脚上 1.1 米; 瞄敌人脚上 1 米; 初速 = 反算的 × 1.3 × 0.5 ÷ 刚体质量 (0x112aea9 / 0x3ea63a0)
  gap: [5, 5, 2], run: 13.2, live: 7, again: [1.4, 3], away: 12, clear: 1, think: .5,      // 全局 DELTA_GRENADE_RUN_DIST 11 × 1.2, DELTA_GRENADE_END_TIME 7
  dim: .7, dimSight: 6, smokeUp: 1.3, smokeEvery: 1, cast: 4, paths: 2, scans: 3, reach: 600, detour: 2.5,
  // 压制扔 (Boss 段的 KILLA_*, 三个角色数值相同): 距离 KILLA_MIDDLE_ATTACK_DIST–KILLA_LARGE_ATTACK_DIST, 最后看见超过 KILLA_START_SEARCH_SEC 就去找人了; 全局 DELTA_SUPRESS_DISTANCE 5; pct 0.5 是代码里写死的; hush = DAMAGE_GRENADE_SUPPRESS_DELTA
  sup: { roles: new Set(['bossKilla', 'bossTagilla', 'bossTagillaAgro', 'bossKillaAgro', 'sectantWarrior']), from: 22, to: 41, late: 40, near: 5, ang: 45, pct: .5, hush: 8, look: 1 } };                            // 被闪的头 70% 时间完全看不见, 剩下只看得见 6 米 (视距 120 × FLASH_VISION_DIST 0.05)
export const ANGLE = { 1: 45, 2: 25, 3: 65, 4: 15, 5: 35, 6: 55 };                         // ANG_TYPE → 仰角 (0x3244181 的分支 + 0x7099a0 的表)
export const SAY_NADE = { enemy: 11, own: 22, smoke: 0x100000, flash: 0x200000 };          // EPhraseTrigger OnEnemyGrenade / OnGrenade
// 从开始掏雷算起: 拔销、出手、手空出来 (秒)。手部控制器按 Bot 的按法 (拿稳就按, 0.4 秒后松手) 跑出来的; 收枪 0.5 秒是推断
const STOW = .5, WIND = { pin: 1.65, fire: 3.15, done: 5.17 }, WIND_RDG = { pin: 2.2, fire: 3.92, done: 6.33 }, RDG = '5a2a57cfc4a2826c6e06d44a';
export const windOf = id => { const w = id === RDG ? WIND_RDG : WIND; return { stow: STOW, pin: w.pin + STOW, fire: w.fire + STOW, done: w.done + STOW }; };
const RUN = 5.2;   // 跑的速度 (米/秒): 和 botmelee.js 冲刺同一个数, 离线端没有明文
const d2 = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2, dist3 = (a, b) => Math.sqrt(d2(a, b)), up = (p, h) => ({ x: p.x, y: p.y + h, z: p.z });

export const roleOf = b => b.marksman ? 'marksman' : b.role || (b.boss ? 'bossKilla' : b.pmc ? 'pmcUSEC' : 'assault');
// 这个 Bot 的设置。首领只有 normal 一份; PMC 没有 impossible, 用 hard
const COMMON = ['5448be9a4bdc2dfd2f8b456a', '5710c24ad2720bc3458b45a3', '5a0c27731526d80618476ac4'];   // RGD-5 / F-1 / Zarya: Scav 和 PMC 只带这三种
const cache = new Map();
export function ruleOf(b) {
  const role = NADE_RULES[roleOf(b)] ? roleOf(b) : 'assault', diff = b.diff || 'normal', key = role + diff; let r = cache.get(key); if (r) return r;
  const S = NADE_RULES[role]; cache.set(key, r = { ...S.normal, ...(S[diff] || diff === 'impossible' && S.hard || null) }); return r;
}
const weighted = (list, rnd) => { let r = rnd() * list.reduce((s, [, w]) => s + w, 0); for (const [k, w] of list) if ((r -= w) < 0) return k; return list.at(-1)[0]; };
// 身上带哪几颗 (模板 id)
export function rollCarry(role, rnd = Math.random) {
  const c = NADE_CARRY[role]; if (!c) return []; if (c.fixed) return [...c.fixed]; const n = weighted(c.n.map((w, i) => [i, w]), rnd); return Array.from({ length: n }, () => weighted(c.kinds, rnd));
}
// 先扔哪颗 (0x29809c0): 破片 → 闪光 → 剩下的随机
export function chooseNade(ids, rnd = Math.random) {
  if (!ids.length) return null; for (const k of ['frag_grenade', 'flash_grenade']) { const id = ids.find(i => THROWABLE_SPECS[i]?.sourceFields.ThrowType === k); if (id) return id; } return ids[Math.min(ids.length - 1, rnd() * ids.length | 0)];
}

/** 弹道 (0x229d240)。from 出手的人脚下, to 要砸的点, ang 仰角 (度), vmax 最大初速, near 最近距离, pct 离目标的直线距离 ÷ 平地射程 至少要这么多。clear(a, b) = 这一段没挡住。
 *  → { ok, v 反算的初速, dir 单位方向, start 出手点, points } 或 { ok: false, why } */
export function solveThrow({ from, to, ang, vmax, near = 12, pct = .6, clear = null }) {
  const start = up(from, NADE.lift), dx = to.x - start.x, dy = to.y - start.y, dz = to.z - start.z, D2 = dx * dx + dy * dy + dz * dz, no = why => ({ ok: false, why }); if (D2 < near * near) return no('near');
  const a = ang * Math.PI / 180, c = Math.cos(a), t = Math.tan(a), h = Math.hypot(dx, dz), den = (h * t - dy) * 2 * c * c, v2 = NADE.g * h * h / den; if (!(den > 0) || !(h > .01)) return no('high'); const v = Math.sqrt(v2); if (v > vmax) return no('far');
  const L = Math.sqrt(D2), s0 = { x: start.x + dx / L * NADE.skip, y: start.y + dy / L * NADE.skip, z: start.z + dz / L * NADE.skip }, ux = dx / h, uz = dz / h; if (dist3(s0, to) / (v2 * Math.sin(2 * a) / NADE.g) < pct) return no('steep');
  const points = [s0]; for (let i = 1; i < NADE.parts; i++) { const s = h * i / NADE.parts; points.push({ x: s0.x + ux * s, y: s0.y + s * t - NADE.g * s * s / (2 * v2 * c * c), z: s0.z + uz * s }); } points.push({ ...to });
  if (clear) for (let i = 1; i < points.length; i++) if (!clear(points[i - 1], points[i])) return { ...no('blocked'), at: i };
  return { ok: true, v, dir: { x: ux * c, y: Math.sin(a), z: uz * c }, start, points };
}
export const throwError = (p, rnd = Math.random) => ({ x: (rnd() * 2 - 1) * p, y: (rnd() * 2 - 1) * p, z: (rnd() * 2 - 1) * p });
// 真正出手的速度: 方向加偏移再归一; 不加人的速度, 不受手部体力影响
export function launchVelocity(shot, err, mass) { const x = shot.dir.x + err.x, y = shot.dir.y + err.y, z = shot.dir.z + err.z, l = Math.hypot(x, y, z) || 1, v = shot.v * NADE.force * NADE.mass / mass; return { x: x / l * v, y: y / l * v, z: z / l * v }; }
// 离线端拿来判断「离我多近」的预计落点 (0xa94890): 平地射程那一点, 中间撞到东西就算撞到的地方。cast 同 throwphysics.mapWorld
export function landing(p, v, cast = null) {
  const h = Math.hypot(v.x, v.z), r = 2 * h * Math.abs(v.y) / NADE.g; if (h < 1e-3 || r < .05) return { ...p }; const d = { x: v.x / h, y: 0, z: v.z / h }, hit = cast?.(p, d, r, null); const k = hit ? hit.t : r; return { x: p.x + d.x * k, y: p.y, z: p.z + d.z * k };
}
// 被闪多久 (0x8a60a0 里给 Bot 的那两份): 白屏秒数 × FLASH_GRENADE_TIME_COEF × 强度。dot = clamp01(看的方向 · 雷的方向)。deaf = 听不见 (不看朝向)
export function blindTimes(rule, spec, { dist, dot }) { const b = spec.sourceFields.Blindness, k = b.x === b.y ? 0 : Math.max(0, Math.min(1, (dist - b.y) / (b.x - b.y))), s = Math.max(0, rule.flash) * b.z * k; return { deaf: s, blind: s * Math.max(0, Math.min(1, dot)) }; }

export class BotNades {
  constructor(R, rnd = Math.random) { this.R = R; this.rnd = rnd; this.groups = new Map(); this.log = { tried: 0, thrown: 0, ran: 0, no: {} };
    this.warmed = new Set(); Promise.resolve().then(() => { this.warm(COMMON); for (const b of R.bots || []) this.of(b); }).catch(e => console.warn('bot nade warm', e)); }   // 等战局建完 (同一拍里人机都刷好了) 再掷各人带什么
  // 会被扔的那几种雷: 贴图 / 网格 / 着色器趁部署时备好 (primer.js), 不然第一个人机掏雷那一帧现编 (电脑实测 211 毫秒)。手里那颗用第 1 级网格, 飞出去的用第 0 级
  warm(ids) {
    const R = this.R, P = R.primer; if (!P || !R.items?.create) return; for (const id of ids) { if (this.warmed.has(id)) continue; this.warmed.add(id); for (const lod of [1, 0]) { const g = R.items.create(id, lod); g.userData.ready?.then(() => { if (R.ended || !g.children.length) return; R.litModel?.(g); P.add(g, 90); }); } }
  }
  get now() { return this.R.t; }
  of(b) { if (b.nade) return b.nade; const n = b.nade = { left: rollCarry(roleOf(b), this.rnd), next: this.now + ruleOf(b).again, op: null, danger: null, away: null, flash: null, smoke: new Map(), first: null, since: null, run: null }; this.warm(n.left); return n; }
  chance(p) { return p > this.rnd() * 100; }
  mates(b) { return b.group == null ? [b] : this.R.bots.filter(o => o.alive && o.group === b.group); }
  clear(a, b) { return this.R.map.lineOfSight(a, b); }
  // 弹道那几段用全部碰撞体查 (离线端用的层掩码是 LayerMask 类的第 0 个, 和视线 / 开枪那几个不是同一个, 0x229dcf9): 看得穿的铁丝网、玻璃也算挡住, 不然隔着网扔会弹回来炸自己
  open(a, b) {
    const W = this.R.throws?.world; if (!W) return this.clear(a, b); const x = b.x - a.x, y = b.y - a.y, z = b.z - a.z, l = Math.hypot(x, y, z); return l < 1e-3 || !W.cast(a, { x: x / l, y: y / l, z: z / l }, l, null) && this.clear(a, b);
  }
  // ---------- 每帧 (ai.js 的 Bot.update 里, 感知之后、状态机之前)。true = 这一帧归这里管: 不开枪、不走原来的路 ----------
  step(b, dt, player, sees, dist) {
    const n = this.of(b), t = this.now; if (b.state !== 'combat') n.since = null; else n.since ??= t; if (sees) n.first ??= t; if (n.flash && t > n.flash.deaf && t > n.flash.end) n.flash = null;
    const run = this.threat(b, n); if (run && !(n.op && !n.op.done && n.op.t > n.op.w.pin)) { n.op = null; return this.flee(b, n, run, dt); }   // 插销已经拔了的先扔出去再跑
    if (n.run) { n.run = null; b.path = null; b.stateT = 0; }
    if (n.op) return this.wind(b, n, dt);
    if (n.away && !this.over(n.away.B)) { if (t >= n.away.at) { this.face(b, n.away.B.p, dt, true); return true; } } else n.away = null;   // 自己扔的闪光弹: 转过身去
    return this.ready(b, n, player, sees, dist) ? this.attempt(b, n, player) : !sees && this.suppress(b, n, player, dist);
  }
  // 够不够格扔 (0x3481b60)
  ready(b, n, player, sees, dist) {
    const r = ruleOf(b), t = this.now; if (!n.left.length || t < n.next || r.off || !r.quick || !r.any || !sees || b.state !== 'combat' || b.own || b.melee?.on || b.kickOp || b.reload > 0 || !(b.loaded > 0) || (b.reactT || 0) > 0) return false;
    return !player.sprint && !player.body?.dead && t - n.since >= r.settle && t - n.first > r.seen - 1e-9;
  }
  // 试一次: 不管成不成, 下一次都要再等 again 秒 (同组刚扔过时不算试过)
  attempt(b, n, player) {
    const R = this.R, r = ruleOf(b), t = this.now, key = b.group ?? b, G = this.groups.get(key), miss = why => { this.log.no[why] = (this.log.no[why] || 0) + 1; return false; }; if (G && t <= G.until) return false;
    n.next = t + r.again; this.log.tried++; const to = up(player, NADE.aim + (player.jumpY || 0)); if (this.mates(b).some(o => d2(o, to) < r.mates * r.mates)) return miss('mates');
    const shot = solveThrow({ from: b, to, ang: ANGLE[r.ang] || 45, vmax: r.power / NADE.mass, near: r.near, pct: r.pct, clear: (p, q) => this.open(p, q) }); if (!shot.ok) return miss(shot.why);
    const k = G?.n || 0; this.groups.set(key, { n: k + 1, until: t + (NADE.gap[k] ?? NADE.gap[2]) }); const id = chooseNade(n.left, this.rnd), kind = kindOf(THROWABLE_SPECS[id]); n.op = { id, sol: shot, t: 0, w: windOf(id), err: throwError(r.err, this.rnd), to, done: false };
    this.say(b, SAY_NADE.own, { mask: SAY_NADE[kind] || 0 }); b.path = null; b.crouch = false; return true;
  }
  // 压制扔: 人躲起来了, 往最后看见的地方抛。离线端这一支不看同组冷却、不看 8 米内有没有自己人、不看上次尝试隔多久 (0x15e0ad0 只查有没有破片雷 + 弹道), 也不管对方在不在冲刺
  suppress(b, n, player, dist) {
    const S = NADE.sup, t = this.now, L = b.lastSeen; if (!S.roles.has(roleOf(b)) || !n.left.length || !L || b.state !== 'combat' || dist < S.from || dist > S.to || t < (n.hush || 0) || t < (n.look || 0)) return false; n.look = t + S.look;
    if (b.own || b.melee?.on || b.kickOp || b.reload > 0 || b.blindT > 0 || b.seenT > S.late || player.body?.dead || d2(L, player) > S.near ** 2) return false; const id = n.left.find(i => THROWABLE_SPECS[i]?.sourceFields.ThrowType === 'frag_grenade'); if (!id || this.closer(b, L)) return false;
    const r = ruleOf(b), to = up(L, NADE.aim), shot = solveThrow({ from: b, to, ang: S.ang, vmax: r.power / NADE.mass, near: r.near, pct: S.pct, clear: (p, q) => this.open(p, q) }); if (!shot.ok) { this.log.no['压制·' + shot.why] = (this.log.no['压制·' + shot.why] || 0) + 1; return false; }
    const G = this.groups.get(b.group ?? b), k = G?.n || 0; this.groups.set(b.group ?? b, { n: k + 1, until: t + (NADE.gap[k] ?? NADE.gap[2]) }); this.log.pressed = (this.log.pressed || 0) + 1; n.op = { id, sol: shot, t: 0, w: windOf(id), err: throwError(r.err, this.rnd), to, done: false, press: true };
    this.say(b, SAY_NADE.own); b.path = null; b.crouch = false; return true;
  }
  // 有没有比自己近至少 1 米、又被挡着的地方可以先过去 (离线端查掩体点 0x189fa40: 自己和他中间那一片, 半径 max(2, 距离 ÷ 3 − 1)。本作没有掩体点, 用能站的面加射线代替)
  closer(b, L) {
    const M = this.R.map, x = (b.x + L.x) / 2, z = (b.z + L.z) / 2, d = Math.hypot(b.x - L.x, b.z - L.z), R = Math.max(2, d / 3 - 1), a0 = this.rnd() * 6.28;
    for (let i = 0; i < 12; i++) { const a = a0 + i * 2.4, r = R * Math.sqrt((i + .5) / 12), px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r; if (Math.hypot(px - L.x, pz - L.z) > d - 1) continue; const l = M.locate(px, pz, b.y, 2.2); if (l && !this.clear({ x: px, y: l.y + 1, z: pz }, up(L, 1.5))) return true; } return false;
  }
  // 手上: 收枪 → 掏出来 → 拔销 → 扔 → 手空出来。这段时间站着不动、不开枪
  wind(b, n, dt) {
    const o = n.op; o.t += dt; b.crouchT = Math.max(b.crouchT || 0, 1);   /* 手里拿着雷时不随机蹲下 */ if (!o.done) this.face(b, o.to, dt); else if (n.away && this.now >= n.away.at && !this.over(n.away.B)) this.face(b, n.away.B.p, dt, true);   /* 自己的闪光弹: 引信 (1.5–2 秒) 比手空出来 (2.02 秒) 还短, 等手空了再转就晚了 */
    if (!o.done && o.t >= o.w.fire) { o.done = true; this.fire(b, n, o.id, o.sol.start, launchVelocity(o.sol, o.err, BODY[o.id].mass)); }
    if (o.done && o.press) n.hush = Math.max(n.hush || 0, this.now + NADE.sup.hush - (o.t - o.w.fire)); if (o.t >= o.w.done) { n.op = null; n.next = Math.max(n.next, this.now + ruleOf(b).again); } return true;
  }
  fire(b, n, id, position, velocity) {
    const V = this.R.throws, spec = THROWABLE_SPECS[id], i = n.left.indexOf(id); if (i >= 0) n.left.splice(i, 1); if (!V) return null; this.log.thrown++;
    return V.launch({ templateId: id, spec, item: { id, count: 1 }, mode: 'high', by: b, position: { ...position }, velocity, releasedAt: V.now, armedAt: V.now, detonateAt: V.now + spec.sourceFields.explDelay }, BODY[id]);
  }
  // 死了: 拔了插销还没扔的掉在脚边照样炸 (和玩家同一条, 离线端没核到)。返回还剩下的 (放进尸体)
  died(b) { const n = b.nade; if (!n) return rollCarry(roleOf(b), this.rnd); const o = n.op; if (o && !o.done && o.t >= o.w.pin) this.fire(b, n, o.id, up(b, .4), { x: 0, y: 0, z: 0 }); n.op = n.danger = n.run = null; n.view?.die(); return n.left.splice(0); }
  // 第三人称动作 (ai.js 的 animate 里, 每帧都调)
  pose(b, dt) { const n = b.nade; return !n || !n.op && !n.view ? null : (n.view ||= new NadeView(b)).pose(n.op, dt); }
  // ---------- 有雷出手了 (throws.launch 里调)。B = 飞着的那颗, B.shot.by = 哪个 Bot 扔的 (玩家 = 没有) ----------
  notice(B) {
    const R = this.R, by = B.shot.by || null, kind = kindOf(B.shot.spec), t = this.now, at = landing(B.p, B.v, R.throws?.world?.cast);
    for (const b of R.bots) {
      if (!b.alive) continue; const r = ruleOf(b), n = this.of(b); if (by === b && kind === 'flash') { n.away = { B, at: t + r.turn }; continue; }
      if (by && r.calm || kind === 'smoke' && r.smokeOk) continue;   // 自己人 (这里 Bot 之间都不敌对) 的雷: 多数角色不躲, 只有 Scav 和邪教徒躲
      if (Math.min(dist3(b, at), dist3(b, B.p)) >= r.far || !this.chance(r.notice)) continue;
      this.say(b, SAY_NADE.enemy, { group: true }); n.danger = { B, from: t + r.react, end: t + NADE.live, again: kind === 'frag' ? NADE.again.map(s => t + s) : [] };
    }
  }
  over(B) { return !!B.done || !(this.R.throws?.bodies || []).includes(B); }   // 炸了 / 烟已经喷出来了
  threat(b, n) {
    const t = this.now, d = n.danger; if (d) { while (d.again.length && t >= d.again[0]) { d.again.shift(); d.from = Math.min(d.from, t); d.end = t + NADE.live; } if (t > d.end || this.over(d.B)) n.danger = null; else if (t > d.from && d2(b, d.B.p) < NADE.run ** 2) return d.B.p; }
    const f = n.flash; return f?.run && t < f.end ? f.at : null;   // 被闪瞎的 PMC / 首领: 跑去躲 (CHANCE_RUN_FLASHED_100)
  }
  // ---------- 跑开 ----------
  // 找地方和寻路分摊到各帧: 每个 Bot 每帧最多看 cast 个地方, 全场每帧最多寻 paths 次路 (路远得离谱 / 找不到路的地方不要)
  flee(b, n, p, dt) {
    if (b.stationary) { b.path = null; b.cur = 0; b.crouch = true; return true; } // Roof post has no walkable nav.
    const t = this.now; let r = n.run; if (!r) { r = n.run = { at: -1, goal: null, list: null, far: false }; b.path = null; this.log.ran++; b.crouch = false; if (b.own) mount(b, false); }   // 在固定武器上: 先下来
    if (r.goal && t >= r.at) { r.at = t + NADE.think; if (!this.hidden(r.goal, p)) r.goal = r.list = null; }   // 雷滚到别处, 这个地方不挡了: 重新找
    if (!r.goal && (r.list || this.scan())) { r.list ||= this.spots(b, p); for (let i = 0; i < NADE.cast && r.list.length && !r.goal; i++) { const q = r.list[0], bad = this.taken(b, q) || !this.hidden(q, p); if (!bad && !this.turn()) break; r.list.shift(); if (!bad && this.go(b, q)) { r.goal = q; r.at = t + NADE.think; r.far = true; } } }
    if (!r.far && this.turn()) { r.far = true; for (const q of this.back(b, p)) if (this.go(b, q)) break; }                                                   // 还没找到 / 找不到: 先背着它跑 12 米
    if (r.far && !r.goal && !b.path && r.list && !r.list.length) {   // 挡的地方没有、背着跑也走不通 (窄巷子、悬空过道): 哪儿离雷远就往哪儿走, 不傻站着。离线端这种时候怎样没核到
      const e = b.pos(), own = d2(e, p); r.wide ||= this.spots(b, p, true).sort((u, v) => d2(v, p) - d2(u, p)); while (r.wide.length) { const q = r.wide[0]; if (d2(q, p) < own + 4 || this.taken(b, q)) { r.wide.shift(); continue; } if (!this.turn()) break; r.wide.shift(); if (this.go(b, q, 4)) break; }
    }
    if (b.path && b.pathI < b.path.length) b.followPath(dt, RUN * (b.body?.mobility?.() ?? 1)); return true;
  }
  fresh() { if (this.tick !== this.now) { this.tick = this.now; this.used = this.seen = 0; } }
  turn() { this.fresh(); return this.used++ < NADE.paths; }
  scan() { this.fresh(); return this.seen++ < NADE.scans; }   // 找一圈能站的地方要四五十次查面: 一群人同时躲时每帧只让几个人找, 别人晚一两帧
  go(b, q, detour = NADE.detour) {
    if (b.stationary) { b.path = null; return false; }
    const M = this.R.map, d = Math.hypot(q.x - b.x, q.z - b.z); if (d < .6) { b.path = null; return true; } if (!M.findPath) return b.setPathTo(q, true);
    const Z = M.doorNav; if (Z && !Z.joined(b.poly, q.poly)) return false; const P = M.findPath(b.pos(), q, NADE.reach); if (!P) return false; let L = 0, x = b.x, z = b.z; for (const s of P) { L += Math.hypot(s[0] - x, s[2] - z); x = s[0]; z = s[2]; } if (L > d * detour + 4) return false; b.path = P; b.pathI = 0; b.pathDst = q; return true;
  }
  hidden(q, p) { return !this.clear(up(q, NADE.clear), up(p, .1)); }
  taken(b, q) { return this.R.bots.some(o => o !== b && o.alive && o.nade?.run?.goal && d2(o.nade.run.goal, q) < 1); }
  // 附近能站的地方, 近的在前; 要从雷旁边挤过去的不要
  spots(b, p, any = false) {
    const M = this.R.map, out = [{ x: b.x, y: b.y, z: b.z, poly: b.poly }], a0 = this.rnd() * 6.28, own = Math.hypot(b.x - p.x, b.z - p.z);
    for (const r of [3, 5, 7.5, 10, 13]) for (let i = 0; i < 10; i++) {
      const a = a0 + (i + r % 1) * .628, x = b.x + Math.cos(a) * r, z = b.z + Math.sin(a) * r, k = Math.max(0, Math.min(1, ((p.x - b.x) * (x - b.x) + (p.z - b.z) * (z - b.z)) / (r * r))); if (Math.hypot(b.x + (x - b.x) * k - p.x, b.z + (z - b.z) * k - p.z) < Math.min(own * .8, 3) && !any) continue;
      const l = M.locate(x, z, b.y, 2.2); if (l) out.push({ x, y: l.y, z, poly: l.poly });
    } return out;
  }
  // 背着雷的方向上能去的地方, 正后方 12 米最先
  *back(b, p) { const l = Math.hypot(b.x - p.x, b.z - p.z), a = l > .05 ? Math.atan2(b.z - p.z, b.x - p.x) : this.rnd() * 6.28, M = this.R.map; for (const r of [NADE.away, NADE.away / 2]) for (const s of [0, .6, -.6, 1.2, -1.2]) { const x = b.x + Math.cos(a + s) * r, z = b.z + Math.sin(a + s) * r, q = M.locate(x, z, b.y, 2.2); if (q) yield { x, y: q.y, z, poly: q.poly }; } }
  face(b, p, dt, back = false) { const s = back ? -1 : 1, w = Math.atan2(-(p.x - b.x) * s, -(p.z - b.z) * s) - b.yaw, a = Math.atan2(Math.sin(w), Math.cos(w)); b.yaw += a * Math.min(1, dt * 8); }
  // ---------- 闪光 (throwblast.js 的 flash 里, 给 Bot 的那一支改成调这个) ----------
  flash(b, spec, { dist, dot, at }) {
    const r = ruleOf(b), s = blindTimes(r, spec, { dist, dot }), t = this.now, n = this.of(b); if (!(s.deaf > 0)) return null; n.flash = { deaf: t + s.deaf, dim: t + s.blind * NADE.dim, end: t + s.blind, shoot: t + r.blindFire, run: s.blind > 0 && this.chance(r.blindRun), at: b.lastSeen ? up(b.lastSeen, 1.6) : { ...at } };
    b.blindT = Math.max(b.blindT || 0, s.blind * NADE.dim); if (s.blind > 0) b.sawLast = false; return s;
  }
  deaf(b) { return !!b.nade?.flash && this.now < b.nade.flash.deaf; }
  sight(b) { const f = b.nade?.flash; return !f || this.now >= f.end ? Infinity : this.now < f.dim ? 0 : NADE.dimSight; }   // 这会儿最远看得见几米
  // ---------- 看不见也开枪 ----------  被闪的: 4 秒以后朝最后看见的地方打 (10 米内、中间没墙); 隔着烟: 敌人就在烟边上、刚看见过
  blindTarget(b, player) {
    const n = this.of(b), r = ruleOf(b), t = this.now, L = b.lastSeen, f = n.flash; if (!L || b.state !== 'combat') return null;
    if (f && t < f.end) return !f.run && t > f.shoot && d2(b, L) < r.blindNear ** 2 && this.clear(b.eye(), up(L, 1.6)) ? L : null;
    const list = this.R.throws?.smokes?.list; if (!list?.length) { if (n.smoke.size) n.smoke.clear(); return null; }
    if (t >= (n.smokeAt || 0)) { n.smokeAt = t + NADE.smokeEvery; n.through = false; for (const s of list) { if (!(s.r > 0)) continue; if (!n.smoke.has(s)) n.smoke.set(s, this.chance(r.smokeShot)); const c = up(s.at, NADE.smokeUp), e = b.eye(); if (n.smoke.get(s) && b.seenT < r.smokeT && d2(player, c) < r.smokeNear ** 2 && this.clear(e, { x: e.x + (c.x - e.x) * .9, y: e.y + (c.y - e.y) * .9, z: e.z + (c.z - e.z) * .9 })) { n.through = true; break; } } }
    return n.through ? L : null;
  }
  // 返回 true = 这一帧在瞎打 (ai.js 交战、看不见那一支里调)
  blindShoot(b, dt, player) {
    const L = b.own || b.reload > 0 || !(b.loaded > 0) ? null : this.blindTarget(b, player); if (!L) return false; this.face(b, L, dt); if (b.cool > 0) return true; const w = b.weapon, auto = fullAuto(w), d = Math.sqrt(d2(b, L));
    b.loaded--; b.burst++; b.cool = auto ? 60 / Math.min(w.rpm, 420) : shotGap(b, d, this.R.fpLib?.gun?.(w.key)); if (auto && b.burst >= 3 + (this.rnd() * 4 | 0)) { b.cool += .5 + this.rnd() * .8; b.burst = 0; } b.fired = true; this.R.botShot(b, L, false, L); return true;
  }
  say(b, trig, o) { this.R.talk?.want?.(b, trig, o); }
}
