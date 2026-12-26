// labyrinth.js - 迷宫 (The Labyrinth) 的机关: 绊网 / 坑 / 枪陷阱 / 喷火 / 蒸汽 / 酸液 / 毒水, 关它们的按钮、拉杆、阀门, 两扇气割门, 首领警报
// 数据: maps/labyrinth/switches.json (tools/export_labyrinth_mechs.py, 每个字段的离线端出处和反汇编地址写在那个文件头; 全部机关清单 analysis/labyrinth/MECHS.md)。
// 离线端是一套按名字广播的事件 (EFT.GameTriggers), 这里照搬: 触发区发名字 → 扣血 / 中毒 / 开枪 / 声音 / 动画各自收名字; 关陷阱 = 把名字放进停用名单。
//   * 触发区: 0 进、1 出、4 只响一次、5 进来 + 每挪 move 米再来一次。noBot = 1 的不管 Bot; 活动版塔吉拉 / 基拉 (IGNORE_TRAP) 什么都不触发。
//   * 扣血: 进来立刻一次, 以后每 every 秒一次, 收到停止事件才停; 间隔小于 0.1 的只打一次。不算护甲。
//   * 开关: 按下去走完 dur 秒才算打开, 这时发事件, 不能再拉回来。要物品的 (阀门手轮 / 喷枪) 身上有才能用, 用掉一次。
//   * 坑盖和绊网开局随机 (离线端 0x1043c50); 每局几个是服务器给的, 客户端没有 → data.pick 是猜的。
//   * 警报区 (首领的场子四块): 踩进去响警报、把塔吉拉招来; 五个按钮任何一个都能关掉, 关了这局不再响。
//   * 塔吉拉: 玩家进过他的场子以后每 10 秒知道一次人在哪。响警报之前先按过按钮 → 这条也停; 响过再按只停声音 (离线端 0x34dd1e0 就是这么判的)。
// 会动的东西 (格栅、挂锁、水面、坑盖、绊网) 都是地图包里的静态实例, 按网格名 + 位置认出来挪 (同 lids.js), 碰撞跟着挪 (ShotWorld.move)。
// 画面反馈在 labyrinthFeedback.js，绊网和酸池的减速由 labyrinthContacts.js 处理。
import * as THREE from '../lib/three.module.js';
import { Switches, LOCKED, SHUT, OPEN } from './switches.js';
import { ITEMS } from './items.js';
import { groundAt } from './vault.js';
import { spendKey } from './keyUsage.js';
import { pool } from './mechs.js';
import { LabyrinthContacts } from './labyrinthContacts.js';
import { MonitorWall, pollutionLayer, jetSources } from './labyrinthFeedback.js';

export const BUSY = 8, IMMUNE = new Set(['bossTagillaAgro', 'bossKillaAgro', 'tagillaHelperAgro']);   // 离线端设置 IGNORE_TRAP
export const TOXIN = { delay: 10, every: 3, dmg: 1 };   // config.Health.Effects.Intoxication: DefaultDelay / HealthLoopTime / DamageHealth
const GONE = -400, smooth = p => p * p * (3 - 2 * p), nameOf = tpl => Object.values(ITEMS).find(d => d.id === tpl)?.name || '物品';
const RAD = .3;   // 离线端角色胶囊半径 0.35, 收一点免得隔着墙碰到
const ENV_NAME = { Barbed: '铁丝', Flame: '火焰' };

// 身体 (脚底 y、高 h) 碰没碰到盒子 [中心, 三条半轴]: 沿身高取点, 盒子按水平方向放宽一个半径
export function touches(b, x, y, z, h = 1.7, r = RAD) {
  const dx = x - b[0], dz = z - b[2]; if (dx * dx + dz * dz > (Math.hypot(b[3], b[5]) + Math.hypot(b[6], b[8]) + Math.hypot(b[9], b[11]) + r) ** 2) return false;
  const n = Math.max(2, Math.ceil(h / .12));
  for (let q = 0; q <= n; q++) {
    const dy = y + .03 + (h - .03) * q / n - b[1]; let ok = true;
    for (let i = 3; i < 12 && ok; i += 3) { const L = Math.hypot(b[i], b[i + 1], b[i + 2]); if (L < 1e-6) { ok = false; break; } const pad = r * Math.hypot(b[i], b[i + 2]) / L; ok = Math.abs(dx * b[i] + dy * b[i + 1] + dz * b[i + 2]) / L <= L + pad; }
    if (ok) return true;
  }
  return false;
}
const inside = (b, x, y, z, k = 1) => { const d = [x - b[0], y - b[1], z - b[2]]; for (let i = 3; i < 12; i += 3) { const l = b[i] ** 2 + b[i + 1] ** 2 + b[i + 2] ** 2; if (Math.abs(d[0] * b[i] + d[1] * b[i + 1] + d[2] * b[i + 2]) > l * k) return false; } return true; };
// 先抽数量，再洗牌。两端分别按数组长度截断，Random.Range(int,int) 不含上限。
export function draw(n, [lo, hi], rng = Math.random) {
  const m = Math.min(lo, n), M = Math.min(hi, n);
  const k = M > m ? m + Math.floor(rng() * (M - m)) : m;
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return new Set(a.slice(0, k));
}

export class Labyrinth extends Switches {
  constructor(data, world = null, doors = null, rng = Math.random) {
    super({ nodes: data.nodes, alarms: [], doors: {}, readers: [], exits: [] }, world, doors);
    this.data = data; this.lib = doors; this.world = world; this.rng = rng; this.time = 0; this.fired = new Map(); this.mine = []; this.raid = null; this.log = [];
    for (const n of this.nodes) if (n.need) Object.defineProperty(n, 'tip', { get: () => (this.has(n.need) ? `${n.word} ` : '需要 ') + nameOf(n.need), enumerable: true, configurable: true }), n.word = data.nodes[n.id].tip;
    // 事件 → 收的人
    this.subs = new Map(); const on = (ev, f) => { if (!ev) return; const l = this.subs.get(ev); if (l) l.push(f); else this.subs.set(ev, [f]); };
    for (const d of data.disable) on(d.on, () => this.disable(d.names));
    for (const d of data.damage) { on(d.on, who => this.start(d, who)); on(d.off, who => this.halt(d, who)); }
    for (const e of data.effects) on(e.on, who => this.affect(e, who));
    for (const s of data.shoots) on(s.on, who => this.shoot(s, who));
    for (const d of data.delays) on(d.on, () => this.later(d.t, () => this.emit(d.out)));
    for (const u of data.unlock) on(u.on, () => { const d = (this.lib?.list || []).find(q => q.id === u.door); if (d) d.locked = false; });
    for (const b of data.bots) on(b.on, who => this.bot(b.name, who));
    for (const s of data.shots) on(s.on, () => this.play(s.cue, s.p, s.vol, s.max));
    this.loops = data.loops.map(l => ({ ...l, st: 0, voice: null, t: 0 }));
    for (const l of this.loops) { on(l.on, () => { if (l.st === 0) this.begin1(l); }); on(l.off, () => { if (l.st) { l.st = 0; l.voice?.stop(); l.voice = null; this.play(l.end, l.p, l.vol, l.max); } }); }
    const S = this.siren = { ...data.siren, on: false, voice: null }; for (const e of data.siren.on) on(e, () => { S.on = true; }); for (const e of data.siren.off) on(e, () => { S.on = false; });
    for (const [i, w] of data.wires.entries()) for (const e of w.on) if (/enter/.test(e)) on(e, () => { const c = data.wireSnd.cues; this.play(c[Math.floor(this.rng() * c.length)], data.wires[i].p, data.wireSnd.vol, data.wireSnd.max); });
    this.moves = data.moves.map(m => ({ ...m, k: 0, t: -1, bits: this.find(m.insts) })); for (const m of this.moves) on(m.on, () => { if (m.t < 0) { m.t = 0; m.beep = !!m.snd; if (m.spark) this.torch = { p: m.spark, t: 0 }; } });
    on(data.steam.on, () => { this.steamOff ??= this.time; });
    on(data.fire.on, () => { this.fireOff ??= this.time; });
    on(data.mist.on, () => { this.mistOff ??= this.time; this.puffs?.quench(new Set(['mist'])); });
    on(data.valve.on, () => { this.later(data.valve.delay, () => this.wheel()); });
    this.wires = data.wires.map(w => ({ ...w, set: new Set(w.on), gone: false, bits: this.find(w.insts) })); this.pits = data.pits.map(p => ({ ...p, open: false, bits: this.find(p.insts) }));
    this.zones = data.zones.map(z => ({ ...z, wire: this.wires.find(w => w.set.has(z.on)) || null, once: false, in: new Map() }));
    this.contacts = new LabyrinthContacts(data.contacts);
    this.jets = jetSources(data);
    if (world?.group) {
      this.monitors = new MonitorWall(world);
      this.waters = data.water.map(w => {
        const o = pool({ ...w, to: [0, 0, 0], color: w.move ? [.17, .33, .05] : [.16, .42, .035], glow: w.move ? [.02, .045, .006] : [.035, .1, .01] }, world);
        o.src = w;
        // 原静态污迹为不透明材质，会挡住动态水面。
        this.shift(this.find(w.dirt), null, sunk);
        o.film = pollutionLayer(o, data);
        return o;
      });
      this.puffs = new Puffs(world.group);
    }
    this.off = new Set(); this.jobs = []; this.hurts = new Map(); this.agro = { in: false, t: 0, stop: false, alarm: false };
  }
  // 地图包里的实例: 网格名 + 位置 (2 厘米内)
  find(list) {
    if (!this.world?.meshes) return []; const by = this.names ||= (() => { const m = new Map(); for (const e of this.world.meshes) { const n = e.md?.name?.replace(/_m$/, ''); if (!n || !e.n || !e.mats) continue; const l = m.get(n); if (l) l.push(e); else m.set(n, [e]); } return m; })(), out = [];
    for (const [n, x, y, z] of list) { let best = null, bd = .02; for (const e of by.get(n) || []) for (let k = 0; k < e.n; k++) { const o = k * 16, d = Math.hypot(e.mats[o + 12] - x, e.mats[o + 13] - y, e.mats[o + 14] - z); if (d < bd && !out.some(b => b.e === e && b.k === k)) { bd = d; best = { e, k }; } } if (best) out.push({ ...best, m: new THREE.Matrix4().fromArray(best.e.mats, best.k * 16) }); else (this.lost ||= []).push(n); }
    return out;
  }
  // 实例和碰撞一起挪: D = 世界增量矩阵 (null = 放回原处)。
  shift(bits, cols, D) {
    for (const b of bits) this.world.setInstanceMatrix(b.e.id, b.k, D ? _a.multiplyMatrices(D, b.m) : b.m);
    if (!cols?.length) return; const wait = this.wait ||= new Map(), M = this.map; if (!M) return; if (!M.moveCover?.move || !M.shotCover?.move) { wait.set(cols, D && D.clone()); return; } wait.delete(cols);   // 开局摆坑盖时碰撞包可能还没下完: 记着, 到齐了补 (update)
    for (const [W, l] of this.solid(cols)) for (const q of l) { if (!D) { W.move(q.i, q.m); continue; } const m = q.m, o = new Float32Array(12); for (let c = 0; c < 12; c += 3) { _v.set(m[c], m[c + 1], m[c + 2]); c === 9 ? _v.applyMatrix4(D) : dir(_v, D); o[c] = _v.x; o[c + 1] = _v.y; o[c + 2] = _v.z; } W.move(q.i, o); }
    { M.vaultSpots?.clear(); M.vaultNarrow?.clear(); M.vaultExit?.clear(); }
  }
  // 碰撞体 → 挡人包 / 子弹包里的实例 (只找一次; 挪走以后位置就对不上了)。cols = [[层, 原点 3, 下边界, 上边界]]: 坑盖和坑壁原点重合, 按上下边界分。层直接读实例表: 挡人包没开 layerOf
  solid(cols) {
    const C = this.solids ||= new Map(); let r = C.get(cols); if (r) return r; r = [];
    for (const W of [this.map.moveCover, this.map.shotCover]) {
      const l = [], f = W.f;
      for (const [lay, x, y, z, y0, y1] of cols) { let best = null, bd = .06; for (let i = 0; i < W.count; i++) { const k = i * 19; if (Math.abs(f[k + 10] - x) > .02 || Math.abs(f[k + 12] - z) > .02 || Math.abs(f[k + 11] - y) > .02 || W.ids[i * 38 + 1] !== lay) continue; const d = Math.max(Math.abs(f[k + 14] - y0), Math.abs(f[k + 17] - y1)); if (d < bd && !l.some(q => q.i === i)) { bd = d; best = i; } } if (best !== null) l.push({ i: best, m: W.matrixOf(best) }); }
      r.push([W, l]);
    }
    C.set(cols, r); return r;
  }
  get map() { return this.lib?.nav?.map || this._map || null; }
  // ---------- 每局 ----------
  reset(audio = this.audio) {
    super.reset(audio); this.time = 0; this.fired.clear(); this.off = new Set(); this.jobs = []; this.hurts.clear(); this.raid = null; this.log.length = 0; this.steamOff = this.fireOff = this.mistOff = undefined; this.torch = null;
    for (const n of this.nodes) { n.op = 0; n.done = false; } for (const z of this.zones) { z.once = false; z.in.clear(); }
    for (const l of this.loops) { l.st = 0; if (!l.on) this.begin1(l, true); } this.siren.on = false; this.agro = { in: false, t: 0, stop: false, alarm: false };
    for (const m of this.moves) { if (m.t >= 0) this.shift(m.bits, m.cols, null); m.t = -1; m.k = 0; m.beep = false; } for (const w of this.waters || []) { w.position.fromArray(w.src.p); w.updateMatrix(); w.matrixWorldNeedsUpdate = true; }
    this.fxSeed = 7853;
    this.updateFilms(); this.monitors?.reset(); this.puffs?.clear(); this.emitT = null; this.botT = 0; this.last = null; this.called = 0;
    const D = this.data.pick, open = draw(this.pits.length, D.pits, this.rng), live = draw(this.wires.length, D.wires, this.rng);
    this.pits.forEach((p, i) => this.lid(p, open.has(i))); this.wires.forEach((w, i) => this.wire(w, live.has(i))); this.bar();
  }
  lid(p, open) { if (p.open === open) return; p.open = open; this.shift(p.bits, p.cols, open ? sunk : null); }
  wire(w, live) {
    if (w.gone === !live) return;
    w.gone = !live;
    this.shift(w.bits, w.cols, live ? null : sunk);
    if (!live) this.contacts.refreshObstacles(this);
  }
  // Bot 不走坑 (离线端九个坑上都有 NavMeshModifierVolume, 盖着也不走): 压着的导航多边形当成锁门那样的墙
  bar() {
    const nav = this.lib?.nav; if (!nav?.map?.nav) return;
    if (!nav.pits) {
      const M = nav.map, N = M.nav; nav.pits = this.data.noBot.map(b => { const s = new Set(), hx = Math.abs(b[3]) + Math.abs(b[9]), hz = Math.abs(b[5]) + Math.abs(b[11]); for (let u = -1; u <= 1.01; u += .1) for (let v = -1; v <= 1.01; v += .1) for (const q of M._cellPolys(b[0] + hx * u, b[2] + hz * v)) if (Math.abs(N.cx[q] - b[0]) < hx && Math.abs(N.cz[q] - b[2]) < hz && Math.abs(N.cy[q] - b[1]) < 2.4) s.add(q); const f = { solid: true, locked: true }; nav.polys.set(f, [...s]); return f; });   // 导航沿坑边切开过 (tools/navgen/cut_boxes.mjs): 中心在里面 = 整块在里面
      const base = nav.rebuild; nav.rebuild = function () { const L = this.doors.list; L.push(...this.pits); try { base.call(this); } finally { L.length -= this.pits.length; } };
    }
    nav.rebuild();
  }
  linkExits(list) { this.mine = []; return list; }
  // ---------- 事件 ----------
  emit(ev, who = null) { if (!ev || this.off.has(ev)) return false; this.log.push({ t: this.time, ev, bot: !!who?.bot }); if (this.log.length > 400) this.log.splice(0, 200); for (const f of this.subs.get(ev) || []) f(who); return true; }
  later(t, run) { this.jobs.push({ t, run }); }
  has(tpl) { return !!this.raid?.keyItem?.(tpl); }
  *usable() { for (const n of this.nodes) if (n.box && !n.op && !n.done && (n.state === SHUT || n.state === LOCKED && n.need)) yield n; }
  use(n) {
    if (n.op || n.done) return false;
    if (n.state === LOCKED) {
      const it = n.need && this.raid?.keyItem?.(n.need); if (!it) { this.audio?.click?.(); this.say?.(`需要 ${nameOf(n.need)}`); return false; }
      if (this.raid.ended || this.raid.player?.body?.dead || !this.raid.loadout || spendKey(this.raid.loadout, it) === null) return false;
      if (this.raid.fpa) this.raid.hands?.play?.('hand_key_use'); this.say?.(`已使用 ${ITEMS[it.id]?.name || nameOf(n.need)}`); n.state = SHUT; n.done = true; this.fire(n, SHUT); return true;   // 用上以后这个位置就空了 (动画把 PlaceHolder 关掉)
    }
    if (n.state !== SHUT) return false; n.state = BUSY; n.op = n.dur || .01; this.lids.open(n.id); return true;
  }
  fire(n, st) { this.fired.set(n.key, this.time); for (const [s, ev] of n.fire) if (s === st) this.emit(ev, { p: this.raid?.player || null }); }
  // ---------- 伤害 ----------
  // 关闭机关时，已经站在里面的人等不到出口事件。只撤销这组来源的伤害，
  // 包括本帧刚好到期的一跳。离区事件仍可安全重复处理。
  disable(names) {
    for (const name of names) this.off.add(name);
    this.puffs?.quench(this.off);
    this.updateFilms();
    for (const [p, active] of this.hurts) {
      for (const d of active.keys()) if (this.off.has(d.on)) active.delete(d);
      if (!active.size) this.hurts.delete(p);
    }
  }
  start(d, who) {
    const p = who?.p;
    if (!p?.body || p.body.dead || d.ticks === 0 || this.hurts.get(p)?.has(d)) return;
    if (!this.hit(d.parts, who, d.name) || d.ticks === 1 || d.every < .1) return;
    let active = this.hurts.get(p);
    if (!active) this.hurts.set(p, active = new Map());
    active.set(d, { next: this.time + d.every, remaining: d.ticks === -1 ? Infinity : d.ticks - 1, who });
  }
  halt(d, who) {
    const active = this.hurts.get(who?.p);
    if (active?.delete(d) && !active.size) this.hurts.delete(who.p);
  }
  // 首次接触属于当前帧末端，不能拿进入前的 dt 再抵扣一次。先处理离开，再触发到期的一跳。
  tickDamage() {
    for (const [p, active] of this.hurts) {
      for (const [d, h] of active) {
        if (p.body.dead || (h.who.bot && !p.alive)) { active.clear(); break; }
        if (this.time + 1e-9 < h.next) continue;
        if (!this.hit(d.parts, h.who, d.name)) { active.clear(); break; }
        if (--h.remaining <= 0) active.delete(d);
        else h.next = this.time + d.every;
      }
      if (!active.size) this.hurts.delete(p);
    }
  }
  // 按表扣一轮 → 还活着吗
  hit(parts, who, name) {
    const p = who.p, b = p.body; if (!b || b.dead) return false; let worst = null, sum = 0;
    for (const [part, dmg] of parts) { b.damage(part, dmg); sum += dmg; if (!worst || dmg > worst[1] || b.dead) worst = [part, dmg]; if (b.dead) break; }
    if (who.bot) { if (b.dead) p.die?.(); return !b.dead; }
    const R = this.raid; if (!R) return !b.dead;
    R.hurtBy = { type: ENV_NAME[name] ? name : 'Trap', name: ENV_NAME[name] || '陷阱', bot: null, weapon: null, part: worst[0], dist: 0, dir: null, fatal: b.dead }; if (R.log) R.log.hurt += sum; b.pain = Math.min(1, b.pain + sum / 240 * (b.painChance ?? 1));
    R.hitfx?.hit({ part: worst[0], dmg: worst[1], absorbed: 0, painkiller: b.analgesia > 0 }); R.audio?.hurt?.({ armor: false, part: worst[0], damage: worst[1], dead: b.dead, critical: b.total() / b.totalMax() < .2 }); this.last = name; return !b.dead;
  }
  affect(e, who) {
    if (!who || who.p?.body.dead || this.rng() > e.chance) return; const p = who.p;
    if (e.type === 'Contusion') { if (!who.bot) (p.buffs ??= []).push({ type: 'Contusion', value: 0, delay: 0, left: e.time }), this.raid?.kickCamera?.(.4); return; }
    if (p.body.addEffect?.('Intoxication', 'stomach')) { if (!who.bot) this.say?.('你中毒了'); }
  }
  // 中毒 (Intoxication): 10 秒后起效, 每 3 秒全身每个部位扣一次, 只能用全氟碳 (Perfotoran) 解 (meds.js)。系数同脱水 (envDamage)
  toxin(p, dt) {
    const e = p.body.effects?.find(q => q.type === 'Intoxication');
    if (!e || p.body.dead) return;
    const before = e.wait || 0;
    e.wait = before + dt;
    if (e.wait <= TOXIN.delay) return;
    e.tH += e.wait - Math.max(before, TOXIN.delay);
    while (e.tH + 1e-9 >= TOXIN.every && !p.body.dead) {
      e.tH = Math.max(0, e.tH - TOXIN.every);
      p.body.envDamage(TOXIN.dmg);
    }
    if (!p.body.dead) return;
    if (p === this.raid?.player) this.raid.hurtBy = { type: 'Trap', name: '中毒', bot: null, weapon: null, part: 'head', dist: 0, dir: null, fatal: true };
    else p.die?.();
  }
  // 枪陷阱: 枪响 + 火光 + 直接按表扣触发的人 (离线端不算弹道)
  shoot(s, who) {
    const G = this.data.gunSnd, L = this.listener, d = L ? Math.hypot(s.p[0] - L.x, s.p[1] - L.y, s.p[2] - L.z) : 0, set = d < 12 ? G.indoor_close : d < 40 ? G.indoor_distant : d < 80 ? G.distant : G.far; this.play(set[Math.floor(this.rng() * set.length)], s.p, 1, G.max);
    this.puffs?.flash(s.p, s.dir); if (who) this.hit(s.parts, who, s.name); for (const b of this.raid?.bots || []) if (b.alive && Math.hypot(b.x - s.p[0], b.z - s.p[2]) < 60 && !IMMUNE.has(b.role)) b.listen?.({ at: { x: s.p[0], y: s.p[1], z: s.p[2] }, come: false, delay: .3 });
  }
  // ---------- 首领 ----------
  bot(name) {
    const A = this.agro; if (A.stop || A.alarm) return;   // 0x34dd1e0: 停过 / 响过就不再收
    if (name === 'alarm_stop') { A.stop = true; A.in = false; return; } A.alarm = true; A.in = true; this.call();   // 响警报当下就告诉他一次是推断 (字段只记下「响过」)
  }
  call() { const p = this.raid?.player; if (!p || p.body.dead) return 0; let n = 0; for (const b of this.raid.bots) if (b.alive && b.role === this.data.agro.role) { b.listen?.({ at: { x: p.x, y: p.y, z: p.z }, come: true, delay: 0 }); n++; } this.called = (this.called || 0) + n; return n; }
  // ---------- 每帧 ----------
  updateFilms() {
    for (const { film } of this.waters || []) if (film) {
      film.layer.visible = !film.events.every(ev => this.off.has(ev));
      film.layer.material.uniforms.clock.value = this.time;
    }
  }
  hitSurface(hit) { return this.monitors?.strike(hit) ?? false; }
  begin(raid) { this.raid = raid; this.lastBots = 0; if (raid.map && !this.lib?.nav) this._map = raid.map; const R = raid.audio?.recordings; if (R?.meta?.groups?.laby || !R?.meta) void R?.load?.('laby'); if (!this.say && typeof document !== 'undefined') import('./ui.js').then(m => { this.say = m.toast; }).catch(() => {}); }
  update(dt, listener, yaw = 0, raid = null) {
    this.listener = listener; this.time += dt; this.yaw = yaw; if (raid && raid !== this.raid) this.begin(raid); this.lids.update(dt, listener);
    for (const n of this.nodes) if (n.op && (n.op -= dt) <= 0) { n.op = 0; n.state = OPEN; n.done = true; this.fire(n, OPEN); }
    if (this.jobs.length) { const due = []; this.jobs = this.jobs.filter(j => (j.t -= dt) > 0 || (due.push(j), false)); for (const j of due) j.run(); }
    if (this.wait?.size && this.map?.moveCover?.move && this.map.shotCover?.move) for (const [c, D] of [...this.wait]) this.shift([], c, D);
    this.animate(dt);
    this.updateFilms();
    this.monitors?.update(dt);
    if (raid && !raid.ended) {
      const p = raid.player, player = { p, bot: false };
      this.toxin(p, dt);
      this.scan(p, player, p.prone ? .6 : p.crouch ? 1.3 : 1.7, p.y + Math.max(0, p.jumpY || 0));
      this.contacts.update(dt, player, this);
      this.fall(p);
      // 触发区按 10 Hz 扫描，已中的毒按实际经过时间结算，避免不同帧率下 Bot 中毒时长不同。
      const scanBots = this.time + 1e-9 >= (this.botT || 0);
      if (scanBots) this.botT = this.time + .1;
      for (const b of raid.bots) if (b.alive) {
        this.toxin(b, dt);
        if (!b.alive) continue;
        const w = this.whos ||= new WeakMap();
        let q = w.get(b);
        if (!q) w.set(b, q = { p: b, bot: true });
        // IGNORE_TRAP 属于 TriggerZone，火桶和铁丝直接检查身体部位。
        if (scanBots && !IMMUNE.has(b.role)) this.scan(b, q, 1.7, b.y);
        this.contacts.update(dt, q, this);
      }
      this.tickDamage();
      for (const q of this.contacts.limited) if (q.body.dead || q !== p && (!q.alive || !raid.bots.includes(q))) this.contacts.release(q);
      const A = this.agro; if (!A.stop) { if (!A.in && !p.body.dead && touches(this.data.agro.box, p.x, p.y, p.z)) A.in = true; if ((A.t -= dt) <= 0) { A.t = this.data.agro.every; if (A.in) this.call(); } }
    } else if (this.contacts.limited.size) this.contacts.clear();
    this.sound(dt, listener, yaw); if (this.puffs) { this.smoke(dt, listener); this.puffs.tick(dt); }
  }
  // 一个人对全部触发区: 先出后进按场景里的组件顺序
  scan(p, who, h, y) {
    const dead = p.body?.dead;
    for (const z of this.zones) {
      if (who.bot && z.noBot) continue; const was = z.in.get(p), now = !dead && !z.wire?.gone && touches(z.box, p.x, y, p.z, h);
      if (now && was === undefined) { z.in.set(p, { x: p.x, y: p.y, z: p.z }); if (z.type === 0 || z.type === 5) this.emit(z.on, who); else if (z.type === 4 && !z.once) { z.once = true; this.emit(z.on, who); } }
      else if (!now && was !== undefined) { z.in.delete(p); if (z.type === 1) this.emit(z.on, who); }
      else if (now && z.type === 5 && Math.hypot(p.x - was.x, p.y - was.y, p.z - was.z) > z.move) { z.in.set(p, { x: p.x, y: p.y, z: p.z }); this.emit(z.on, who); }
    }
  }
  // 站在没盖的坑上 → 掉下去 (导航上那块地还在, 要自己放手)
  fall(p) {
    if (p.body.dead || p.vault || p.gap || (p.jumpY || 0) > .02) return; const y = p.free ? p.floorY : p.y;
    for (const q of this.pits) {
      if (!q.open || Math.abs(y - q.box[1]) > .5 || !inside([q.box[0], y, q.box[2], ...q.box.slice(3)], p.x, y, p.z, .86)) continue; const g = this.map ? groundAt(this.map, p.x, p.z, y - .35, 5) : -Infinity; if (!(g > -Infinity) || y - g < .5) return;
      p.free = true; p.poly = -1; p.jumpY = y - g; p.y = p.floorY = g; p.vy = Math.min(0, p.vy || 0) - .01; p.stood = { x: p.x, z: p.z }; p.settle = true; p.walked = false; p.sprint = false; this.log.push({ t: this.time, ev: 'fall', d: y - g }); return;
    }
  }
  animate(dt) {
    for (const m of this.moves) {
      if (m.t < 0 || m.k >= 1) continue; m.t += dt; if (m.beep && m.t >= m.delay + m.snd[1]) { m.beep = false; this.play(m.snd[0], m.insts[0]?.slice(1) || m.p, 1, m.snd[2]); }
      const s = m.t - m.delay; if (s <= 0) continue; const k = m.k = Math.min(1, s / m.dur); let D;
      if (m.keys) { const K = m.keys, t = k * m.dur; let i = 1; while (i < K.length - 1 && K[i][0] < t) i++; const a = K[i - 1], b = K[i], u = Math.max(0, Math.min(1, (t - a[0]) / Math.max(1e-6, b[0] - a[0]))); D = blend(a, b, u); }
      else if (m.d) { const e = smooth(k); D = _d.makeTranslation(m.d[0] * e, m.d[1] * e, m.d[2] * e); for (const w of this.waters || []) if (w.src.move === m.id) { w.position.set(w.src.p[0] + m.d[0] * e, w.src.p[1] + m.d[1] * e, w.src.p[2] + m.d[2] * e); w.updateMatrix(); w.matrixWorldNeedsUpdate = true; } }
      else D = _d.makeTranslation(...m.p).multiply(_a.makeRotationAxis(_v.set(...m.axis), m.deg * Math.PI / 180 * smooth(k))).multiply(_b.makeTranslation(-m.p[0], -m.p[1], -m.p[2]));
      if (m.bits.length || k >= 1) this.shift(m.bits, k >= 1 ? m.cols : null, D.clone());
    }
  }
  // 阀门手轮装上去: 用那件物品的模型
  wheel() {
    const id = this.data.valve.item, key = Object.keys(ITEMS).find(k => (ITEMS[k].id || k) === id), R = this.raid; if (this.hub || !R?.items || !key) return;
    const m = new THREE.Matrix4().set(...this.data.valve.m), g = this.hub = R.items.create(key, 0, grp => { R.litModel?.(grp); grp.visible = true; }); g.applyMatrix4(m); g.userData.t0 = this.time; R.scene?.add(g);
  }
  // ---------- 声音 ----------
  play(cue, p, vol = 1, max = 35) { const L = this.listener; if (!cue || !L) return; const dx = p[0] - L.x, dz = p[2] - L.z, d = Math.hypot(dx, p[1] - L.y, dz), g = Math.max(0, 1 - d / max) * vol; if (g > 0) this.audio?.recorded?.('laby', cue, 'interface', g, undefined, { gain: 1, pan: .87 * (dx * Math.cos(this.yaw || 0) - dz * Math.sin(this.yaw || 0)) / Math.max(1, d) }); }
  begin1(l, quiet = false) { l.st = 1; l.t = quiet || !l.start ? 0 : (this.audio?.recordings?.meta?.clips?.[this.audio.recordings.meta.groups?.laby?.cues[l.start]?.[0]]?.frames || 44100) / 44100; if (!quiet) this.play(l.start, l.p, l.vol, l.max); }
  sound(dt, L, yaw) {
    const A = this.audio, voice = (o, cue, g, dx, dz, d) => { if (g <= .001) { o.voice?.stop(); o.voice = null; return; } o.voice ||= A?.loop?.('laby', cue) || null; o.voice?.set(g, .87 * (dx * Math.cos(yaw) - dz * Math.sin(yaw)) / Math.max(1, d)); };
    for (const l of this.loops) { if (l.st && l.t > 0) { l.t -= dt; continue; } const dx = l.p[0] - L.x, dz = l.p[2] - L.z, d = Math.hypot(dx, l.p[1] - L.y, dz); voice(l, l.loop, l.st ? Math.max(0, 1 - d / l.max) * l.vol : 0, dx, dz, d); }
    const S = this.siren; if (!S.on) { voice(S, S.cue, 0); return; } let b = null; for (const p of S.at) { const d = Math.hypot(p[0] - L.x, p[1] - L.y, p[2] - L.z); if (!b || d < b[1]) b = [p, d]; } voice(S, S.cue, Math.max(0, 1 - b[1] / S.max) ** 2 * S.vol, b[0][0] - L.x, b[0][2] - L.z, b[1]);   // 七个喇叭放同一条, 只出最近的一个
  }
  stop() { super.stop(); this.contacts?.clear(); for (const l of this.loops || []) { l.voice?.stop(); l.voice = null; } if (this.siren?.voice) { this.siren.voice.stop(); this.siren.voice = null; } this.hub?.removeFromParent(); this.hub = null; this.hurts?.clear(); this.jobs = []; for (const z of this.zones || []) z.in.clear(); this.raid = null; }   // 散局: 不留着这一局的人
  // ---------- 烟火 ----------
  smoke(dt, L) {
    const P = this.puffs, D = this.data;
    const R = () => (this.fxSeed = (this.fxSeed ?? 7853)*16807 % 2147483647) / 2147483647;
    const r = a => (R()-.5)*a, far = p => Math.hypot(p[0]-L.x,p[2]-L.z) > 32;
    const run = (key, rate, fn) => {
      const T = this.emitT ||= {};
      T[key] = (T[key] || 0) + dt*rate;
      while (T[key] >= 1) { T[key]--; fn(); }
    };
    const left = (off, fade) => off === undefined ? 1 : Math.max(0,1-(this.time-off)/fade);
    D.steam.p.forEach((p,i)=>{
      const zone = this.jets.steam[i];
      if (!zone || far(p)) return;
      if (this.off.has(zone.event)) {
        run('cool'+i,12*left(this.steamOff,D.steam.fade),()=>
          P.add(...p,r(.24),-.3,r(.25),.08,.35,.45,[.65,.69,.76],.09));
        return;
      }
      // 以喷口为起点向下延展，沿着伤害盒的宽度在脚边形成薄雾。
      run('s'+i,45,()=>P.add(p[0]+r(.1),p[1],p[2]+r(.13),r(.86),-5.6-R()*.5,
        r(.48)-.9,.08,.82,.65+R()*.21,[.8,.86,.93],.31,false,0,zone.event));
      run('v'+i,14,()=>P.add(zone.center[0]+r(zone.half[0]*1.7),zone.center[1]-zone.half[1]+.35,
        zone.center[2]+r(zone.half[2]),r(.5),R()*.32,r(.32),.42,.44,1.1,[.63,.69,.76],.21,false,0,zone.event));
    });
    D.fire.p.forEach((p,i)=>{
      const zone = this.jets.fire[i];
      if (!zone || far(p)) return;
      const off = this.off.has(zone.event);
      if (!off) run('f'+i,88,()=>{
        const aimX = zone.center[0] + r(zone.half[0]*1.65);
        const hot = R() < .4;
        P.add(p[0]+r(.13),p[1]-.1+r(.15),p[2]+r(.1),(aimX-p[0])*2.5,r(1.4)+.75,
          6.5+R()*.55,.085,.73,.48+R()*.19,hot?[1,.88,.52]:[1,.36+R()*.23,.06],.93,true,0,zone.event);
      });
      const [x,y,z] = D.fire.smoke[i];
      run('k'+i,7*(off ? left(this.fireOff,D.fire.fade) : 1),()=>
        P.add(x+r(.35),y+.3,z+.8+r(.6),r(.3),.5+R()*.4,.5,.35,.7,1.6,[.12,.11,.1],.2));
    });
    this.jets.barrels.forEach((p,i)=>{
      if (far(p)) return;
      run('b'+i,24,()=>P.add(p[0]+r(.24),p[1]+.29,p[2]+r(.24),r(.18),1.18+R()*.56,
        r(.18),.12,.057,.33+R()*.18,R()<.45?[1,.81,.35]:[1,.33,.05],.78,true,0,'barrel'+i));
    });
    if (this.mistOff === undefined) D.mist.p.forEach((p,i)=>{
      if (!far(p)) run('m'+i,3.5,()=> P.add(p[0]+r(2.2),p[1]+.45,p[2]+r(2),r(.16),
        .1+R()*.1,r(.16),.6,.28,2.4,[.53,.72,.2],.12,false,0,'mist'));
    });
    if (this.torch) { this.torch.t += dt; const t = this.torch.t - .75; if (t > .7) this.torch = null; else if (t > 0) run('torch', 90, () => P.add(...this.torch.p, r(3), R() * 2, r(3), .035, 0, .3 + R() * .25, R() < .6 ? [1, .8, .45] : [.6, .8, 1], 1, true, 6)); }
  }
}
const _a = new THREE.Matrix4(), _b = new THREE.Matrix4(), _d = new THREE.Matrix4(), _v = new THREE.Vector3(), _p0 = new THREE.Vector3(), _q0 = new THREE.Quaternion(), _s0 = new THREE.Vector3(), _p1 = new THREE.Vector3(), _q1 = new THREE.Quaternion(), _s1 = new THREE.Vector3();
const sunk = new THREE.Matrix4().makeTranslation(0, GONE, 0);
const dir = (v, D) => { const e = D.elements, { x, y, z } = v; return v.set(e[0] * x + e[4] * y + e[8] * z, e[1] * x + e[5] * y + e[9] * z, e[2] * x + e[6] * y + e[10] * z); };
const mat = k => _b.set(k[1], k[2], k[3], k[4], k[5], k[6], k[7], k[8], k[9], k[10], k[11], k[12], 0, 0, 0, 1);
const blend = (a, b, u) => { mat(a).decompose(_p0, _q0, _s0); mat(b).decompose(_p1, _q1, _s1); return _d.compose(_p0.lerp(_p1, u), _q0.slerp(_q1, u), _s0.lerp(_s1, u)); };

// 蒸汽 / 火 / 烟 / 火花: 一次绘制的软圆点 (同 hazards.js 的 Cloud), 发亮的不吃光
const VERT = `attribute vec4 a; attribute vec4 b; varying vec2 vUv; varying vec4 vC; void main(){ vUv = position.xy; vC = b; vec4 p = viewMatrix * vec4(a.xyz, 1.0); p.xy += position.xy * a.w; gl_Position = projectionMatrix * p; }`;
const FRAG = `varying vec2 vUv; varying vec4 vC; void main(){ float d = dot(vUv, vUv) * 4.0; if (d > 1.0) discard; float s = (1.0 - d) * (1.0 - d); gl_FragColor = vec4(vC.rgb, vC.a * s); }`;
class Puffs {
  constructor(scene, max = 300) {
    const g = this.geometry = new THREE.InstancedBufferGeometry(), q = new THREE.PlaneGeometry(1, 1); g.index = q.index; g.setAttribute('position', q.attributes.position); this.max = max; this.list = [];
    this.a = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4); this.b = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4); g.setAttribute('a', this.a); g.setAttribute('b', this.b); g.instanceCount = 0;
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, toneMapped: false })); this.mesh.frustumCulled = false; this.mesh.visible = false; this.mesh.renderOrder = 4; this.mesh.name = 'labypuffs'; this.mesh.castShadow = this.mesh.receiveShadow = false; scene.add(this.mesh);
  }
  add(x, y, z, vx, vy, vz, r, grow, life, c, o, glow = false, g = 0, source = null) {
    if (this.list.length < this.max) this.list.push({ x,y,z,vx,vy,vz,r,grow,life,c:glow ? c : c.map(v=>v*.55),o,g,t:0,source });
  }
  quench(off) {
    for (let i = this.list.length - 1; i >= 0; i--) if (off.has(this.list[i].source)) this.list.splice(i,1);
  }
  flash(p, d) { this.add(p[0] + d[0] * .15, p[1] + d[1] * .15, p[2] + d[2] * .15, 0, 0, 0, .55, 0, .06, [1, .8, .45], 1, true); for (let i = 0; i < 10; i++) this.add(p[0], p[1], p[2], d[0] * (1 + i * .2), d[1] * (1 + i * .2), d[2] * (1 + i * .2), .12, .8, .5 + i * .05, [.6, .6, .58], .16); }
  tick(dt) {
    const L = this.list; if (!L.length) { this.mesh.visible = false; return; } let n = 0;
    for (let i = L.length - 1; i >= 0; i--) { const p = L[i]; if ((p.t += dt) >= p.life) { L.splice(i, 1); continue; } const d = Math.exp(-dt * 1.4); p.vx *= d; p.vz *= d; p.vy = p.vy * d - p.g * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.r += p.grow * dt; }
    for (const p of L) { const k = 1 - p.t / p.life, i = Math.min(1, p.t / p.life * 6); this.a.setXYZW(n, p.x, p.y, p.z, p.r * 2); this.b.setXYZW(n++, p.c[0], p.c[1], p.c[2], p.o * k * i + (p.life < .1 ? p.o * k : 0)); }
    this.geometry.instanceCount = n; this.mesh.visible = n > 0; this.a.needsUpdate = this.b.needsUpdate = true;
  }
  clear() { this.list.length = 0; this.mesh.visible = false; }
}
