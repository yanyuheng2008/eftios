// melee.js - 近战武器 (刀鞘里的那把): 拿出 / 收起、砍 (开火键) / 刺 (开镜键)、快速刀击、三把大锤的三连击。
// 规则照 PC 离线端 (GameAssembly 0x25f88a0 / 0xdd5af0 / 0xe8a890 / 0x307d190 / 0xd9c410, 见 analysis/melee/REPORT.md), 数据 = assets/weapons/melee.json (tools/export_melee.py):
//   sets[控制器].states[状态] = {clip, hit (打中后换的片段), speed, swing (受力竭影响), exit (归一化退出时刻), fade, ev [[归一化时刻, 事件, 参数]…]};
//   knives[模板 id] = {set, q / p 网格 → bone_mele 骨骼, box damage_collider 盒子 (同一局部系), snd {事件: 声音}, …}。
import * as THREE from '../lib/three.module.js';
import { ITEMS, BY_ID } from './items.js';
import { settings } from './settings.js';
import { FPAnimator, FPRig, FPAData } from './fpanim.js';
import { traceShot } from './flight.js';

export const EXHAUSTED = { damage: .33, speed: .65 };   // TestGlobals Stamina.ExhaustedMeleeDamageMultiplier / ExhaustedMeleeSpeed
export const DOUBLE_TAP = .3;                            // 双击 = 快速刀击, 单击要等这么久才算拿刀 (离线端 DefaultSharedSettings.DoubleClickTimeout 0.3)
// 冲刺时把手和刀多抬起几度 (绕胸腔)。0 = 离线端: 平视冲刺时短刀在画面下沿以外, 低头 10–16° 才看得见 (analysis/melee/REPORT.md §8); 三把大锤不用
export const SPRINT_LIFT = 0;
export const DEFAULT_KNIFE = { usec: '54491bb74bdc2d09088b4567', bear: '5bffdc370db834001d23eca8' };   // PMC 新档自带 (SPT profiles 各版本): ER Fulcrum / 6h5
// Scav 刀鞘: 79% 带刀, 权重照 SPT assault
export const SCAV_KNIVES = { chance: .79, list: [['57e26fc7245977162a14b800', 5175], ['57e26ea924597715ca604a09', 2925], ['54491bb74bdc2d09088b4567', 490], ['5bc9c1e2d4351e00367fbcf0', 104], ['5c07df7f0db834001b73588a', 67]] };
export const PMC_KNIVES = { chance: 1, list: [['54491bb74bdc2d09088b4567', 5], ['57cd379a24597778e7682ecf', 5], ['57e26ea924597715ca604a09', 5], ['57e26fc7245977162a14b800', 5], ['5bc9c1e2d4351e00367fbcf0', 3], ['5bead2e00db834001c062938', 5],
  ['5bffdc370db834001d23eca8', 5], ['5bffdd7e0db834001b734a1a', 1], ['5bffe7930db834001b734a39', 5], ['5c010e350db83400232feec7', 3], ['5c0126f40db834002a125382', 1], ['5c012ffc0db834001d23f03f', 5], ['5c07df7f0db834001b73588a', 5], ['601948682627df266209af05', 5], ['6540d2162ae6d96b540afcaf', 1]] };
export const AGRO_KNIFE = { bossTagillaAgro: '679ba90d269ddfea47012159', bossKillaAgro: '5bffdc370db834001d23eca8' };   // 迷宫的两个首领: 锁链双刃斧 / 6h5 刺刀 (tarkov.dev PvE 抽样 15 / 15)
export const TAGILLA_HAMMER = '6087e570b998180e9f76dc24';
// 这种人刀鞘里装什么 (物品 key), null = 没有。role: 首领名; side: usec / bear / 空 = Scav
export function rollKnife({ role, side, pmc } = {}, rnd = Math.random) {
  if (role === 'bossTagilla') return BY_ID[TAGILLA_HAMMER]?.key || null;
  if (AGRO_KNIFE[role]) return BY_ID[AGRO_KNIFE[role]]?.key || null;
  // SPT 3.9.8 bots/types: 祭司必带邪教徒的刀, 战士四种, Sanitar 11%
  const own = { sectantPriest: { chance: 1, list: [['5fc64ea372b0dd78d51159dc', 1]] }, sectantWarrior: { chance: 1, list: [['5fc64ea372b0dd78d51159dc', 2891], ['57e26ea924597715ca604a09', 572], ['5bffdc370db834001d23eca8', 566], ['601948682627df266209af05', 31]] }, bossSanitar: { chance: .11, list: [['57e26ea924597715ca604a09', 1]] }, bossKolontay: { chance: 1, list: [['6540d2162ae6d96b540afcaf', 1]] } }[role];
  if (role && role !== 'bossKilla' && !own) return null;   // Shturman 和护卫的刀鞘没有数据
  const T = own ? own : role === 'bossKilla' ? { chance: .15, list: [['5bffdc370db834001d23eca8', 1]] } : pmc || side === 'usec' || side === 'bear' ? PMC_KNIVES : SCAV_KNIVES;
  if (rnd() >= T.chance) return null;
  const L = T.list.filter(([id]) => BY_ID[id]); let r = rnd() * L.reduce((s, x) => s + x[1], 0); for (const [id, w] of L) if ((r -= w) < 0) return BY_ID[id].key; return null;
}
// 尸体刀鞘里的刀能不能拿 (模板 UnlootableFromSide); side: 'usec' / 'bear' / 'savage'
export const knifeLocked = (item, side) => !!ITEMS[item?.id]?.unlootable?.includes(side || 'savage');
// 没有刀的人补一把阵营默认的 (新档 / 旧存档); 返回补的物品
export function grantKnife(loadout, side, makeItem) {
  if (loadout.slots.scabbard) return null; const d = BY_ID[DEFAULT_KNIFE[side] || DEFAULT_KNIFE.usec]; return d ? (loadout.slots.scabbard = makeItem(d.key)) : null;
}
// 一下打多少 (0xd9c410): 模板伤害, 手臂没力气 × .33 取整, × (1 + 力量技能); 穿透 1、护甲伤害系数 1
export function strike(def, stab, exhausted, bonus = 0) {
  const m = def.melee, base = stab ? m.stab : m.slash; return { damage: (exhausted ? Math.trunc(base * EXHAUSTED.damage) : base) * (1 + bonus), pen: stab ? m.stabPen : m.slashPen, armorDamage: 1 };
}
// 状态 → 事件时刻 (归一化)
export const eventAt = (st, fn, arg) => st.ev?.find(e => e[1] === fn && (arg === undefined || e[2] === arg))?.[0];

class MeleeData {
  constructor() { this.json = null; this.fpa = new Map(); }
  load() { return this.p ||= fetch('./assets/weapons/melee.json').then(r => r.ok ? r.json() : null).then(j => this.json = j).catch(e => { console.warn('melee', e); return null; }); }
  spec(def) { const k = this.json?.knives?.[def?.id]; return k && k.q ? { ...k, ...this.json.sets[k.set], def } : null; }
  async clips(fam) {
    if (!this.fpa.has(fam)) this.fpa.set(fam, fetch('./assets/fpanim/' + this.json.fams[fam].file).then(r => { if (!r.ok) throw Error(r.status); return r.arrayBuffer(); }).then(b => new FPAData(b)).catch(e => { console.warn('melee clips', fam, e); this.fpa.delete(fam); return null; }));
    return this.fpa.get(fam);
  }
}
export const meleeData = new MeleeData();

const _m = new THREE.Matrix4(), _v = new THREE.Vector3(), _q = new THREE.Quaternion(), ONE = new THREE.Vector3(1, 1, 1), _x = new THREE.Vector3();
const GRID = [[0, 0, 0], [1, 1, 1], [1, 1, -1], [1, -1, 1], [1, -1, -1], [-1, 1, 1], [-1, 1, -1], [-1, -1, 1], [-1, -1, -1]];
// 盒子沿 dir 扫 dist 米 (0xe8a890 的 BoxCast): 用中心 + 八个角各打一条线代替, 取最近的。c 中心, ax 三条轴, s 尺寸 (世界)
export function sweep(c, ax, s, dir, dist, targets, map) {
  const h = [s[0] / 2, s[1] / 4, s[2] / 2]; let best = null;
  for (const g of GRID) {
    const o = { x: c.x - dir.x * s[1], y: c.y - dir.y * s[1], z: c.z - dir.z * s[1] };
    for (let i = 0; i < 3; i++) { o.x += ax[i].x * h[i] * g[i]; o.y += ax[i].y * h[i] * g[i]; o.z += ax[i].z * h[i] * g[i]; }
    const shot = { eft: true }, hit = traceShot(o, dir, targets, map, best ? best.dist : dist, shot);
    if ((hit.target || hit.blocked) && (!best || hit.dist < best.dist)) best = { ...hit, dir: { x: dir.x, y: dir.y, z: dir.z }, cover: hit.blocked ? shot.coverHit : undefined, from: o };
  }
  return best;
}

export class Melee {
  constructor(R) { this.R = R; this.active = false; this.quickBack = -1; this.op = null; this.want = null; this.tapT = -1; this.log = { hits: 0, swings: 0, kills: 0 }; this.aimWas = false; meleeData.load().then(() => this.preload()); }
  get item() { return this.R.loadout.slots.scabbard; }
  get spec() { return this.item ? meleeData.spec(ITEMS[this.item.id]) : null; }
  // 拿在手里的东西, 给 updateFPA 当「武器」用
  get hands() { const it = this.item; if (!this.active || !it) return null; return this._h?.item === it ? this._h : this._h = { item: it, def: ITEMS[it.id], melee: true, reloading: 0, loaded: 0, auto: false, kind: () => 'pistol', stats: () => null, resetTrigger() {} }; }
  get sprintLift() { return this.s?.states.right ? 0 : (this.lift ?? SPRINT_LIFT) * Math.PI / 180; }
  get exhausted() { return this.R.player.handStamina < 1; }
  get busy() { return !!this.op || !!this.loading; }
  preload() { const s = this.spec; if (s) { meleeData.clips(s.fam); this.R.items?.model?.(this.item); } }
  blocked() { const R = this.R, p = R.player; return p.body.dead || R.searching || R.medT > 0 || R.use?.busy || R.throws?.busy || p.vault || R.doorActs?.busy || R.wop && !R.wop.anim; }
  sound(ev, k = 1) { const cue = this.spec?.snd?.[ev]; if (cue) this.R.audio.impact?.(cue, this.R.player, this.R.player, k, 'melee'); }

  // ---- 按键 ----
  // U 单击 = 拿刀 / 收刀, 双击 = 快速刀击
  key() { const t = this.R.t; if (this.active) { this.tapT = -1; return this.putAway(); } if (this.tapT >= 0 && t - this.tapT <= DOUBLE_TAP) { this.tapT = -1; return this.quick(); } this.tapT = t; return true; }
  // 手机上一个键: 点一下 = 掏刀, 再点 = 收刀换回枪; 按住 = 快速砍一刀再收回 (用户 2026-12-21 定的, 原来反过来)
  tap() { if (!this.active) return this.draw(); this.awayT = this.R.t; return this.putAway(); }
  hold() { if (!this.active) return this.quick(); this.want = { alt: false, t: this.R.t }; return true; }
  draw() { if (this.active || !this.ready()) return false; return this.leaveGun(() => this.raise('draw')); }
  quick() { if (this.active || !this.ready()) return false; return this.leaveGun(() => this.raise('quick'), 2.5); }
  ready() { const R = this.R; if (!this.spec || this.busy || R.switching || R.weapon?.reloading || this.blocked()) return false; const A = R.fpa?.anim; return !(A?.act && !A.act.soft && !A.act.cancel && !R.checking); }
  // 枪先收走。speed: 快速刀击时收得更快
  leaveGun(then, speed = 1) {
    const R = this.R, A = R.fpa, go = () => { R.switching = null; then(); }; R.weapon?.resetTrigger(); R.fireRequest = 0; R.wop = null; this.back = R.weaponIdx;
    if (A && R.weapon && A.anim.has('switch_hands_out')) { R.switching = { knife: true }; A.anim.action(['switch_hands_out'], { fade: .06, onDone: go }); if (A.anim.act?.track) A.anim.act.track.speed *= speed; } else go();
    return true;
  }
  async raise(kind) {
    const R = this.R, s = this.spec; if (!s || !R.fp) return; const token = this.loading = {}; this.active = true; R.refreshViewmodel(); R.hudT = 0;
    const data = await meleeData.clips(s.fam); if (this.loading !== token || !this.active || R.ended) return; this.loading = null;
    if (!data) { this.active = false; return R.refreshViewmodel(); }
    const anim = new FPAnimator(data), rig = new FPRig(R.fp, data, null); rig.k.weapon = data.index.bone_mele;
    const g = R.items.create(this.item, 0), hold = new THREE.Group(); hold.position.fromArray(s.p); hold.quaternion.fromArray(s.q); hold.add(g); this.model = new THREE.Group(); this.model.add(hold);
    for (const c of [...R.fpGun.children]) R.fpGun.remove(c); R.fpGun.add(this.model); R.fpGun.visible = false;
    R.fpa = { data, anim, rig, melee: true, model: 'melee', motion: 'melee', weapon: this.hands, hand: null, mount: null, sight: null, layers: null, gun: null, info: null }; this.setIdle(anim, s);
    this.s = s; this.start(kind);
  }
  setIdle(anim, s) { const c = s.states.idle.clip; if (c !== 'idle_armed') { anim.setIdle(c, 0); anim.toLoco('idle', 0); anim.evaluate(); } }
  putAway(to = this.back ?? 0) {
    if (!this.active || this.op && this.op.kind !== 'look' || this.loading) return false; const R = this.R; if (!R.weapons[to]) to = R.weapons.findIndex(Boolean); if (to < 0) return false;   // 没有枪: 只能拿着刀
    this.back = to; this.awayT = null; this.start('holster'); return true;
  }
  // 收刀去用药 (useitems.js): 收完调 then, 不拿枪
  stow(then) { if (!this.active || this.loading || this.op && this.op.kind !== 'look' || !this.start('holster')) return false; this.op.then = then; return true; }
  // 刀收完 / 快速刀击打完: 换回枪
  leave() {
    const R = this.R; this.active = false; this.op = null; this.model = null; const to = R.weapons[this.back] ? this.back : R.weapons.findIndex(Boolean);
    if (to < 0) { if (this.item) { this.raise('draw'); } else R.refreshViewmodel(); return; }
    R.weaponIdx = to; R.input.latchedAim = false; R.input.aim = false; R.switching = { to, in: true }; R.refreshViewmodel(true); R.hudT = 0;
  }
  drop() { if (!this.active) return; this.active = false; this.op = this.loading = null; this.model = null; this.R.switching = null; const R = this.R; if (!R.weapons[R.weaponIdx]) R.weaponIdx = Math.max(0, R.weapons.findIndex(Boolean)); R.refreshViewmodel(); }   // 刀被换下 / 丢掉

  // ---- 动作 ----
  start(kind, fade) {
    const st = this.s.states[kind], A = this.R.fpa?.anim; if (!st || !A) return false;
    const heavy = !!this.s.states.right, k = st.swing && this.exhausted ? EXHAUSTED.speed : 1, speed = st.speed * k, dur = A.dur(st.clip), op = this.op = { kind, st, n: 0, ev: 0, dur, speed, open: false, stab: kind === 'fire2', hit: false, heavy };
    A.action([{ name: st.clip, speed, until: 1e9, fade: fade ?? (kind === 'draw' || kind === 'quick' ? 0 : .05) }], { tag: 'melee', cancel: kind === 'look', exit: st.fade ?? .1, onCancel: () => { if (this.op === op) { this.op = null; } } });
    if (kind === 'draw' || kind === 'quick') { A.advance(0); A.evaluate(); }
    if (kind !== 'draw' && kind !== 'holster' && kind !== 'look' && !kind.startsWith('exit')) this.log.swings++;
    return true;
  }
  look() { return !!this.active && !this.op && !!this.s?.states.look && this.start('look', .15); }
  // 打中: Deflected = 1, 片段换成 *_collidder, 时刻不变
  deflect(op) {
    if (!op.st.hit || op.clip2) return; const A = this.R.fpa?.anim; if (!A?.act) return; op.clip2 = true; const d2 = A.dur(op.st.hit);
    A.act.track = A.play(op.st.hit, { at: op.n * d2, speed: op.speed, fade: .03 }); op.dur = d2;
  }
  event(op, [, fn, arg]) {
    const p = this.R.player, m = this.s.def.melee;
    if (fn === 'Sound') this.sound(arg);
    else if (fn === 'WeapIn' || fn === 'WeapOut') { if (op.heavy && op.kind !== 'quick') this.sound(fn); }   // 大锤的控制器没有单独的 Sound 事件
    else if (fn === 'FiringBullet') {   // 扣手臂体力, 打开检测
      const quick = op.kind === 'quick', stab = op.stab; op.tired = this.exhausted; p.handStamina = Math.max(0, p.handStamina - (stab || quick ? m.e2 : m.e1)); op.reach = stab ? m.d2 : m.d1; op.open = true;
    } else if (fn === 'FireEnd') op.open = false;
    else if (fn === 'ComboPlanning') op.open = false;
  }
  update(dt, held, pressed) {
    const R = this.R; if (this.tapT >= 0 && R.t - this.tapT > DOUBLE_TAP) { this.tapT = -1; this.draw(); }
    if (!this.active) { this.aimWas = R.input.aim; if (!R.weapons.some(Boolean) && this.item && !this.loading && !this.blocked() && !R.player.body.dead && meleeData.json) this.raise('draw'); return; }
    if (!this.item) return this.drop(); if (this.hands && R.fpa?.melee && R.fpa.weapon !== this.hands) { this.drop(); return; }   // 换了一把刀: 收起来重拿
    const aim = R.input.aim, alt = aim !== this.aimWas && (aim || !settings.hold); this.aimWas = aim; const op = this.op;
    if (pressed || alt) this.want = { alt: alt && !pressed, t: R.t }; if (this.want && R.t - this.want.t > .25) this.want = null;
    if (op) { this.step(op, dt, held); if (this.op !== op || op.kind !== 'look' || !this.want) return; }
    if (this.awayT != null) { if (R.t - this.awayT > 1) this.awayT = null; else if (this.putAway()) return; }   // 拿出 / 挥刀途中点了收刀: 这一下做完就收
    if (!R.fpa?.melee || this.loading || R.switching || this.blocked() || R.fpa.anim.sprintK > .24) return;
    const heavy = !!this.s.states.right;
    if (this.want?.alt) { this.want = null; this.start('fire2'); } else if (this.want || held) { this.want = null; this.start(heavy ? 'right' : 'fire1', heavy ? .1 : undefined); }
  }
  step(op, dt, held) {
    op.n += dt * op.speed / Math.max(.01, op.dur); const E = op.st.ev || [];
    while (op.ev < E.length && E[op.ev][0] <= op.n) { this.event(op, E[op.ev++]); if (this.op !== op) return; }
    // 大锤三连击: 右 → 左 → 下; 过了 .95 还按着开火就接下一下, 过了 .81 没按着就收回
    const next = { right: 'left', left: 'down' }[op.kind];
    if (next) { if (op.n >= .81 && !held) return this.finish(op, op.kind === 'right' ? 'exitRight' : 'exitLeft'); if (op.n >= .95) { this.start(next, .05); return; } }
    else if (op.n >= (op.st.exit ?? 1)) return this.finish(op);
  }
  finish(op, then) {
    const A = this.R.fpa?.anim; if (then) return this.start(then, .05); this.op = null; if (op.then) { this.active = false; this.model = null; return op.then(); } if (op.kind === 'holster' || op.kind === 'quick') return this.leave();
    if (A?.act?.tag === 'melee') { A.act.onCancel = null; A.stopAction(op.st.fade || .05, this.R.fpState); }
  }
  // ---- 命中 ---- 画面更新之后调 (要这一帧的骨骼)
  probe() {
    const op = this.op, R = this.R; if (!op?.open || op.hit || !R.fpa?.melee) return; const inner = R.fp.inner, B = this.s.box, rig = R.fpa.rig; R.vmCamera.quaternion.copy(R.camera.quaternion); inner.updateWorldMatrix(true, false);
    _m.compose(rig.wp, rig.wq, ONE).premultiply(inner.matrixWorld); const c = new THREE.Vector3().fromArray(B.c).applyMatrix4(_m).add(R.camera.position), ax = B.ax.map(a => new THREE.Vector3().fromArray(a).transformDirection(_m)), dir = R.camera.getWorldDirection(_v);
    const hit = this.last = sweep(c, ax, B.s, dir, op.reach, R.bots.filter(b => b.alive), R.map); if (!hit) return; op.hit = true; op.open = false; this.strikeHit(op, hit); this.deflect(op);
  }
  strikeHit(op, hit) {
    const R = this.R, def = this.s.def, p = R.player, s = strike(def, op.stab, op.tired, R.bonuses.melee || 0); this.log.hits++;
    if (hit.target) {
      const was = hit.target.alive; R.log.meleeHits = (R.log.meleeHits || 0) + 1; R.resolveHit(meleeBatch(def, this.item, s), { ...hit, vel: { ...hit.dir }, round: null }); if (was && !hit.target.alive) this.log.kills++; if (def.melee.buffs) R.meleeBuffs?.(hit.target, def.melee.buffs); return;
    }
    p.handStamina = Math.max(0, p.handStamina - def.melee.eWall); R.effects.meleeWall?.(hit);
  }
}
// 走 raid.resolveHit / bulletDamage 用的「一发」: 速度 1、动能比 1, 伤害原样
export const meleeBatch = (def, item, s, extra) => ({ melee: true, weapon: item, def, skill: 'Melee', ammo: null, round: { damage: s.damage, penetration: s.pen, armorDamage: s.armorDamage, speed: 1 }, ...extra });
