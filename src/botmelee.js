// botmelee.js - Bot 的近战。离线端只有几种 Bot 有近战设置 (resources.assets 的 *_BotGlobalSettings), 本作里是塔吉拉 (大锤) 和迷宫的两个首领 (锁链双刃斧 / 刺刀): 换成近战武器冲上来, 重武器三连击。
// 普通 Scav / PMC / Killa / Shturman 没有这组设置, 刀只在刀鞘里 (melee.rollKnife)。数值见 analysis/melee/REPORT.md 第 3 节。
import * as THREE from '../lib/three.module.js';
import { ITEMS } from './items.js';
import { meleeData, meleeBatch, strike, sweep } from './melee.js';

export const MELEE_ROLES = new Set(['bossTagilla', 'bossTagillaAgro', 'bossKillaAgro']);   // 设置里有 USE_MELEE_COMBOS / TAGILLA_MELEE_CHANCE_* 的, 三份数值相同
export const TAGILLA = {
  hit: 2.25, combo: 1.75, stopSprint: 3,      // DIST_TO_HIT_MELEE / ..._CONTINUE_COMBO / DIST_TO_STOP_SPRINT_MELEE
  chance: .75,                                 // TAGILLA_MELEE_CHANCE_RELOAD / INTERACTION / INVENTORY / MEDS
  period: 6, noShoot: 15, radius: 30, forced: 2,   // NEXT_DECISION_PERIOD / IF_NO_SHOOT / ASSAULT_RADIUS / FORCED_CLOSE_ATTACK_DIST (bossTagillaAgro 写着这几个数; 普通塔吉拉和活动版基拉没写, 设置类构造函数 0x9fce90 的默认值也是 6 / 15 / 30 / 2)
};
const EXTENSION = .7;                          // KnifeCollider._weaponRootExtension
const RUN = 5.2, STEP = 2.4, GIVE_UP = 14;    // 冲刺 / 挥锤时跟上去的速度 (米/秒), 追多久放弃 (秒): 本作的走位参数, 离线端没有明文
const CLIP = { draw: 'SledgeHammer_Equip', holster: 'SledgeHammer_Unequip', right: 'SledgeHammer_Attack_Right', left: 'SledgeHammer_Attack_Left', down: 'SledgeHammer_Attack_Down', fire1: 'idle_melee_Attack1_Knife', fire2: 'idle_melee_Attack_Alt_Knife' };
const LOOP = new Set(['SledgeHammer_Idle', 'SledgeHammer_Run_0', 'SledgeHammer_Sprint_Fast']), FADE = .15;   // 淡化 0.15 秒 (离线端走跑状态之间也是这个时长)
const NEXT = { right: 'left', left: 'down' };

export class BotMelee {
  constructor(bot, key) { this.bot = bot; this.def = ITEMS[key]; this.state = 'off'; this.t = 0; this.phase = 0; this.think = 1; this.quiet = 0; this.rush = 0; meleeData.load(); }
  get lib() { return this.bot.char?.lib.melee; }
  get on() { return this.state !== 'off'; }
  // 要不要冲上去
  wants(dt, dist, sees) {
    this.quiet = this.bot.fired ? 0 : this.quiet + dt; this.bot.fired = false; if (dist < TAGILLA.forced && sees) return true;
    if ((this.think -= dt) > 0) return false; this.think = TAGILLA.period; if (!sees || dist > TAGILLA.radius) return false;
    const R = this.bot.world, busy = R.weapon?.reloading > 0 || R.searching || R.medT > 0 || R.doorActs?.busy; return busy ? Math.random() < TAGILLA.chance : this.quiet > TAGILLA.noShoot;
  }
  // 返回 true = 这一帧归近战管 (不开枪, 走位也在这里)
  update(dt, player, sees, dist) {
    const b = this.bot, D = meleeData.json; if (!D || !this.def || !this.lib) return false;
    if (!this.on) { if (b.reload > 0 || !this.wants(dt, dist, sees)) return false; this.hold(true); this.go('draw'); this.rush = 0; }
    this.rush += dt; const st = this.state;
    if (st === 'run') {
      if (player.body.dead || this.rush > GIVE_UP && dist > TAGILLA.hit || b.seenT > 5) { this.go('holster'); return true; }
      if (dist <= TAGILLA.hit) this.go(this.heavy ? 'right' : 'fire1');
      else { if ((this.pathT = (this.pathT || 0) - dt) <= 0) { this.pathT = .4; if (!b.setPathTo(b.lastSeen || player, true)) { this.go('holster'); return true; } } b.followPath(dt, dist > TAGILLA.stopSprint ? RUN : STEP * 1.5); }
      return true;
    }
    const spec = this.spec, s = spec?.states[st], dur = this.lib.meta.clips[CLIP[st]]?.duration || 1, before = this.t; this.t += dt / dur;
    for (const e of s?.ev || []) if (e[0] > before - 1e-9 && e[0] <= this.t && (e[0] > before || !before)) {
      if (e[1] === 'Sound') this.sound(e[2]); else if (e[1] === 'FiringBullet') { this.open = true; this.swung = false; } else if (e[1] === 'ComboPlanning' || e[1] === 'FireEnd') this.open = false;
    }
    if (st !== 'draw' && st !== 'holster') {
      if (dist > 1.1 && this.t < .5) { b.dirX = (player.x - b.x) / dist; b.dirZ = (player.z - b.z) / dist; const v = STEP * dt, nx = b.x + b.dirX * v, nz = b.z + b.dirZ * v, l = b.map.locate(nx, nz, b.y, 2.2); if (l && !b.map.doors?.crossed?.(b.x, b.z, nx, nz, b.y)) { b.x = nx; b.z = nz; b.y = l.y; b.poly = l.poly; } }
      if (this.open && !this.swung) this.strike(player);
    }
    if (this.t >= .95 && NEXT[st] && dist <= TAGILLA.combo && !player.body.dead) this.go(NEXT[st]); else if (this.t >= 1) { if (st === 'holster') this.off(); else this.go('run'); }
    return true;
  }
  get spec() { return this._s ||= meleeData.json && { ...meleeData.json.knives[this.def.id], ...meleeData.json.sets[meleeData.json.knives[this.def.id].set] }; }
  get heavy() { return !!this.spec?.states.right; }
  go(state) { this.state = state; this.t = 0; this.open = false; }
  sound(ev) { const cue = this.spec?.snd?.[ev]; if (cue) this.bot.world.audio?.impact?.(cue, { x: this.bot.x, y: this.bot.y + 1.2, z: this.bot.z }, this.bot.world.player, 1, 'melee'); }
  // 0x3195c20: 从武器根沿视线, 长度 = 盒子 y + .7, 三个轴 × 模板缩放
  strike(player) {
    const b = this.bot, R = b.world, k = this.def.melee.scale || [1, 1, 1], S = this.spec.box.s, len = (S[1] + EXTENSION) * k[1], from = { x: b.x, y: b.y + 1.25, z: b.z }, to = player.camPos(), dx = to.x - from.x, dy = to.y - .25 - from.y, dz = to.z - from.z, l = Math.hypot(dx, dy, dz) || 1, dir = new THREE.Vector3(dx / l, dy / l, dz / l);
    const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize(), up = new THREE.Vector3().crossVectors(side, dir), o = { x: from.x + dir.x * .3, y: from.y + dir.y * .3, z: from.z + dir.z * .3 };
    const who = { x: player.x, y: player.y + player.jumpY, z: player.z, yaw: player.yaw, height: player.eyeHeight() + .14, capsules: player.hitVolumes, body: player.body }, hit = sweep(o, [side, up, dir], [S[0] * k[0], 0, S[2] * k[2]], dir, len, [who], R.map); if (!hit) return;
    this.swung = true; if (!hit.target) return R.effects.meleeWall?.(hit);
    const m = strike(this.def, false, false); R.resolveHit(meleeBatch(this.def, null, m, { enemy: true, by: b }), { ...hit, vel: { ...hit.dir }, round: null }); if (this.def.melee.buffs) R.meleeBuffs?.(player, this.def.melee.buffs, R.lastHit?.part);
  }
  // 大锤拿到右手 (挂在右手掌骨下), 枪先藏起来
  hold(v) {
    const ch = this.bot.char, D = meleeData.json; if (!ch || !D) return; ch.gun.visible = !v;
    if (!v) { this.model?.removeFromParent(); return; }
    if (!this.model) { const s = this.spec, h = D.fams[s.fam].palm, g = new THREE.Group(), mesh = new THREE.Group(); g.position.fromArray(h.p); g.quaternion.fromArray(h.q); mesh.position.fromArray(s.p); mesh.quaternion.fromArray(s.q); mesh.add(this.bot.world.items.create(this.def.key, 0)); g.add(mesh); this.model = g; }
    ch.bones[ch.lib.index.Base_HumanRPalm].add(this.model);
  }
  off() { this.state = 'off'; this.think = TAGILLA.period; this.quiet = 0; this.hold(false); }
  die() { if (this.on) { this.hold(false); this.state = 'off'; } }
  // characters.js 的 s.action
  pose(dt, speed) {
    if (!this.on || !this.lib) { if (this.act) this.act.w = 0; return null; } const C = this.lib.meta.clips; let clip = CLIP[this.state], t = this.t;
    if (this.state === 'run') { clip = speed > .5 ? (speed > 3 ? 'SledgeHammer_Sprint_Fast' : 'SledgeHammer_Run_0') : 'SledgeHammer_Idle'; const c = C[clip]; this.phase = (this.phase + dt / c.duration * (speed > .5 ? speed / c.speed : 1)) % 1; t = this.phase; }
    const w = this.state === 'holster' ? Math.min(1, (1 - this.t) / .15) : this.state === 'draw' ? Math.min(1, this.t / .1) : 1; // 换段 (跑 → 挥锤 → 下一锤 → 站) 从上一段淡过来; 原来直接切, 手脚一帧跳 0.6–1.7 米
    const A = this.act ||= { clip: null, t: 0, w: 0, from: null, ft: 0, k: 1 }, u = Math.min(1, t); if (A.w > 0 && clip !== A.clip) { A.from = A.clip; A.ft = A.t; A.k = 0; }
    if (A.from) { A.k = Math.min(1, A.k + dt / FADE); A.ft += dt / C[A.from].duration; A.ft = LOOP.has(A.from) ? A.ft % 1 : Math.min(1, A.ft); if (A.k >= 1) A.from = null; }
    A.clip = clip; A.t = u; A.w = w > 1e-3 ? w : 0; return A.w ? A : null;
  }
}

