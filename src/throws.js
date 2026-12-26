// throws.js - 手雷总管 (raid.throws): 选哪颗 → 手上动作 (throwhands.js) → 飞行 (throwphysics.js) → 爆炸 / 闪光 / 烟幕 (throwblast.js + throwfx.js)。
// 只读写 R (战局) 已有的东西: player / bots / map / loadout / audio.impact / effects / fpa。接到 raid.js / input.js / hud.js 哪几行见 analysis/roadmap/throwables/INTEGRATION.md。
import * as THREE from '../lib/three.module.js';
import { ITEMS } from './items.js';
import { loadIconPivots } from './iconPivots.js';
import { hasRoof } from './audio.js';
import { THROWABLE_SPECS } from './throwablesData.js';
import { BODY } from './throwablesPhys.js';
import { ThrowableState, throwVelocity, detonationReason, kindOf, THROW } from './throwables.js';
import { GrenadeBody, mapWorld } from './throwphysics.js';
import { explode, SmokeField } from './throwblast.js';
import { ThrowFx } from './throwfx.js';
import { ThrowHands, throwData } from './throwhands.js';

export const COOK = false;         // 温雷: 离线端没有, 用户 2026-12-23 定「按离线版」, 不做
export const specOf = it => THROWABLE_SPECS[ITEMS[it?.id]?.throwable || ITEMS[it?.id]?.id || it?.id] || null;
// 够得着的手雷: 胸挂和口袋 (同药品快捷键)。同一种只列一次, 带个数; 顺序 = 杀伤 → 闪光 → 烟, 同类按背包里的先后
const ORDER = { frag: 0, flash: 1, smoke: 2 };
export function handyThrowables(loadout) {
  const by = new Map();
  for (const g of [loadout?.rigGrid, loadout?.pockets]) for (const {item} of g?.items || []) {
    const s = specOf(item);
    if (!s || g.canMove?.(item) === false) continue;
    const r = by.get(s.id);
    if (r) r.count += item.count || 1;
    else by.set(s.id, { id: s.id, item, spec: s, kind: kindOf(s), count: item.count || 1 });
  }
  return [...by.values()].sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
}
// 声音清单片段 (assets/throwables/audio.json) 并进已经载好的 index.json; 换进游戏时正式并进去以后这里就什么都不做
let frag = null;
export async function mergeAudio(bank) {
  if (!bank) return; frag ||= fetch('./assets/throwables/audio.json').then(r => r.ok ? r.json() : null).catch(() => null); const [meta, j] = await Promise.all([bank.index?.().catch(() => null), frag]); if (!meta || !j) return j;
  meta.groups.throw ||= j.groups.throw; for (const [k, v] of Object.entries(j.clips)) meta.clips[k] ||= v; return j;
}
// 飞出去的 / 掉地上的模型: 正式并进 items_assets.json 以前, 进局时先把清单补进已经载好的那份 (同上, 并进去以后什么都不做)
let models = null;
export async function mergeModels(items) {
  const M = items?.meta; if (!M?.meshes) return; models ||= fetch('./assets/throwables/models.json').then(r => r.ok ? r.json() : null).catch(() => { models = null; return null; }); const j = await models; if (!j) return;
  for (const k of ['meshes', 'materials', 'textures']) for (const [n, v] of Object.entries(j[k] || {})) (M[k] ||= {})[n] ||= v; const P = await loadIconPivots(); for (const [n, v] of Object.entries(j.pivots || {})) P[n] ||= v;
}
const _v = new THREE.Vector3(), _q = new THREE.Quaternion();

export class Throwables {
  constructor(R) {
    this.R = R; this.bodies = []; this.smokes = new SmokeField(); this.fx = new ThrowFx(R); this.world = mapWorld(R.map); this.pick = null; this.now = 0; this.log = { thrown: 0, cooked: 0, back: 0, dropped: 0 }; this.last = null;
    this.state = new ThrowableState({ consume: it => this.consume(it), allowCook: COOK });
    this.hand = new ThrowHands(R, { pin: () => this.state.pullPin(this.now), pinBack: () => { if (this.state.pinBack(this.now)) this.log.back++; }, sound: ev => this.sound(ev), fire: mode => this.fire(mode), end: () => this.settle('stow') });
    mergeAudio(R.audio?.recordings).then(j => { this.audio = j; }); mergeModels(R.items); this.preload();
  }
  get busy() { return this.hand.busy; }                 // 手里正拿着 (或正在拿 / 收) 手雷
  get active() { return this.hand.active; }
  get hands() { return this.hand.hands; }
  get armed() { return this.state.phase === 'armed'; }
  get left() { const c = this.state.current; return c?.detonateAt != null ? Math.max(0, c.detonateAt - this.now) : null; }   // 温雷还剩几秒
  get locked() { return this.busy ? this.hand.item : null; }   // 背包里不能动的那一颗
  list() { return handyThrowables(this.R.loadout); }
  chosen(L = this.list()) { return L.find(r => r.id === this.pick) || L[0] || null; }
  async preload() { const j = await throwData.load(); if (!j) return; for (const r of this.list()) if (!this.R.ended) await this.hand.fetch(r.item).then(d => d && this.hand.compile(d)).catch(() => {}); for (const c of ['Pin', 'Lever', 'Throw', 'Draw', 'SndFuse', 'boom', 'boomFar', 'thud0']) this.R.audio?.recordings?.warm?.('throw', c); }
  consume(it) { const L = this.R.loadout; if (it.count > 1) it.count--; else if (!L.allItems().includes(it) || L.remove(it) !== true) return false; if (this.R.inUI) this.R.medDone = true; return true; }   // 松了手马上开包, 出手那一刻包已经开着: 让界面重画一次 (同用完一件药), 不留一颗假的在格子里   // 锁住 / 封着的拿不出来: 当没扔
  // ---- 操作 ----
  // 拿出来 (id 不给 = 上次用的那种)。正拿着同一种 = 收起来; 拿着别的种类 = 换
  draw(id = null) {
    const L = this.list(); if (id) this.pick = id; const r = this.chosen(L); if (!r || this.R.player.body.dead) return false;
    if (this.busy) { if (this.hand.item && !this.hand.shot && specOf(this.hand.item)?.id === r.id) return this.stow(), true; if (this.armed) return false; return this.next(r.id); }
    if (!this.hand.begin(r.item)) return false; this.pick = r.id; this.state.hold(r.item, r.spec, this.now); return true;
  }
  // 手上这颗收好 / 扔完就直接换成那一种, 中间不把枪掏出来
  next(id) { this.pick = id; this.stow(null, back => { if (this.R.inUI || !this.draw(id)) return false; this.hand.back = back; return true; }); return true; }
  cycle(step = 1) { const L = this.list(); if (L.length < 2) return null; const i = Math.max(0, L.findIndex(r => r.id === this.chosen(L).id)); this.pick = L[(i + step + L.length) % L.length].id; if (this.busy && !this.armed) this.draw(this.pick); return this.pick; }
  press(mode = 'high') { return !this.state.busy ? false : this.hand.press(mode); }      // 按住: 拔插销端着
  release() { return this.hand.let(); }                                                    // 松开: 扔
  swap(mode) { return this.hand.swap(mode); }
  abort() { return !this.armed && this.hand.abort(); }                                      // 插回去
  cook() { if (!this.hand.aiming || !this.state.releaseLever(this.now)) return false; this.log.cooked++; this.sound('Lever'); return true; }   // 端着的时候才能温
  stow(to = null, then = null) { if (this.armed) { this.let(to); return; } this.hand.stow(to, then); }          // 收起来 / 换枪。保险片松了就只能丢掉
  let(to) { this.hand.to = to ?? this.hand.to; if (this.hand.want === 'high') this.hand.swap('low'); this.hand.let(); }
  sound(ev) { const c = this.audio?.snd?.[specOf(this.hand.item)?.id]?.[ev]; if (c) this.R.audio.impact?.(c, this.R.player, this.R.player, 1, 'throw'); }
  // 手空了。保险片已经松了还走到这里 (手里的东西被别的界面换掉): 掉在脚边, 引信接着走
  settle(reason) { if (this.state.busy) this.dropped(this.state.interrupt(reason, this.now, { position: this.origin(), velocity: this.walk() })); }
  // ---- 出手 ----
  origin() {
    const R = this.R, eye = R.camera.position.clone(), p = eye.clone(); if (R.fpGun?.parent && this.hand.m) { R.vmCamera.quaternion.copy(R.camera.quaternion); R.vmCamera.updateMatrixWorld?.(true); p.copy(R.fpGun.getWorldPosition(_v)).add(eye); if (!(p.distanceTo(eye) < 1.6)) p.copy(eye); }
    const d = p.clone().sub(eye), l = d.length(); if (l > .02) { d.divideScalar(l); const h = this.world.cast(eye, d, l + .05, null); if (h) p.copy(eye).addScaledVector(d, Math.max(0, h.t - .1)); } return p;   // 手伸进墙里: 退回墙面前 10 厘米 (0x1a35800)
  }
  fire(mode) {
    const R = this.R, P = R.player, c = this.state.current, spec = c?.spec, body = spec && BODY[spec.id]; if (!body) return false; const f = R.camera.getWorldDirection(new THREE.Vector3()), at = this.origin(), max = P.maxHandStamina || 80;
    const velocity = throwVelocity({ forward: f, mass: body.mass, mode, hands: P.handStamina == null ? 1 : P.handStamina / max, body: this.walk(), strength: R.bonuses?.throwForce || 0 }), shot = this.state.release(mode, this.now, { position: at, velocity }); if (!shot) return false;
    if (P.handStamina != null) P.handStamina = Math.max(0, P.handStamina - THROW.stamina[mode]); this.launch(shot, body, _q.copy(R.camera.quaternion)); this.log.thrown++; if (R.log) R.log.throws = (R.log.throws || 0) + 1; return true;
  }
  walk() { const p = this.R.player, v = Math.hypot(p.vx || 0, p.vz || 0), k = v > 1e-3 ? Math.min(1, (p.speedNow ?? v) / v) : 0; return { x: (p.vx || 0) * k, y: p.vy || 0, z: (p.vz || 0) * k }; }   // 离线端 0x4050a70: 人物控制器的速度 (顶着墙推不动时是 0, 所以按实际走出的速度算)
  dropped(shot) { if (shot?.releasedAt == null) return; this.launch(shot, BODY[shot.templateId]); this.log.dropped++; }
  launch(shot, body, q = null) {
    const R = this.R, axis = _v.set(0, 1, 0).applyQuaternion(q || _q.identity()), B = new GrenadeBody({ body, position: shot.position, velocity: shot.velocity, axis }); B.shot = shot; B.axis0 = q ? q.clone() : new THREE.Quaternion(); B.item = shot.item || this.hand.item;
    B.mesh = R.items?.create?.(shot.templateId, 0) || null; if (B.mesh) { B.mesh.name = 'grenade'; R.scene.add(B.mesh); this.place(B); }
    if (shot.spec.sourceFields.PlayFuzeSound && this.audio?.snd?.[shot.templateId]?.SndFuse) B.hiss = .12; this.bodies.push(B); this.last = B; R.botnades?.notice(B); for (const b of R.bots || []) if (b.alive && Math.hypot(b.x - shot.position.x, b.z - shot.position.z) < 20) b.listen?.({ at: { ...shot.position }, come: false, delay: .4 }); return B;
  }
  place(B) { const m = B.mesh; if (!m) return; m.position.set(B.p.x, B.p.y, B.p.z); m.quaternion.set(B.q.x, B.q.y, B.q.z, B.q.w).multiply(B.axis0); const g = m.userData; if (g.bbox && !g.mid && g.mesh) { g.mid = true; g.mesh.position.y = -(g.bbox[1] + g.bbox[4]) / 2; g.mesh.position.x = -(g.bbox[0] + g.bbox[3]) / 2; g.mesh.position.z = -(g.bbox[2] + g.bbox[5]) / 2; } }
  // ---- 每帧 ----
  update(dt) {
    const R = this.R, P = R.player; this.now += dt;
    if (P.body.dead && this.state.busy) { const at = { x: P.x, y: P.y + .4, z: P.z }, shot = this.state.interrupt('death', this.now, { dead: true, position: at, velocity: { x: 0, y: 0, z: 0 } }); this.dropped(shot); }
    this.hand.update(dt); this.state.tick(this.now);
    const boom = this.state.drainEvents().find(e => e.type === 'detonate_held'); if (boom) {   // 从事件里取: 出手 / 掉落和到点撞在同一帧时, 是 release() 里面判到点的
      const o = this.origin(); this.hand.shot = true; this.log.thrown++; this.blow(boom.spec, { x: o.x, y: o.y, z: o.z }, boom.item, null); if (!P.body.dead && this.hand.busy) this.hand.over(true); }
    for (let i = this.bodies.length - 1; i >= 0; i--) {
      const B = this.bodies[i]; let touch = false; if (B.done) { if (B.asleep || (B.update(dt, this.world), true)) this.place(B); if (this.now > B.done) this.remove(i); continue; }
      B.update(dt, this.world, h => { if (h.glass) {
        const pane = R.windowGlass?.hit({instance:h.id},h.point);
        // A successful removal already excludes this face from all casts.
        // A later bounce must still see intact cells in the same strip.
        if (pane && R.windowGlass.panes.get(h.id).n > 1) B.pass.delete(h.id);
        R.effects?.impacts?.hit?.({ point: h.point, normal: h.normal, mat: h.mat, speed: 150, own: true, pane }); return;
      } touch = true; if (h.thud) R.audio?.impact?.('thud' + B.b.thud, { ...h.point, map: R.map }, P, Math.min(1, .25 + Math.sqrt(h.speed2) / 8), 'throw'); });
      this.place(B); if (B.hiss > 0 && (B.hiss -= dt) <= 0) R.audio?.impact?.(this.audio.snd[B.shot.templateId].SndFuse, { ...B.p, map: R.map }, P, 1, 'throw');
      if (B.p.y < -300) { this.remove(i); continue; } if (detonationReason(B.shot, this.now, touch)) this.ripe(B, i);
    }
    this.smokes.update(this.now); this.hissLoop(); this.fx.tick(dt); this.fx.tickWhite(dt); this.fx.tickQuake(dt); if (R.renderer) this.fx.draw(R.renderer);
  }
  ripe(B, i) {
    const s = B.shot.spec; if (kindOf(s) !== 'smoke') { this.remove(i); this.blow(s, { ...B.p }, B.item, B); return; }
    // 烟雾弹: 从这一刻开始喷, 到「出手后 EmitTime 秒」停 (0x2ddc630), 弹体留着
    const m18 = B.b.thud === 3, f = this.smokes.add(s, B.b, B.p, this.now), secs = Math.max(1, s.sourceFields.EmitTime - (this.now - B.shot.armedAt)); B.done = this.now + secs + 60; this.fx.smoke(m18 ? 'smokeM18' : 'smokeRdg', f, B, secs); B.puff = { cue: m18 ? 'hissM18' : 'hissRdg', end: this.now + secs }; if (m18) this.R.audio?.impact?.('hissM18Start', { ...B.p, map: this.R.map }, this.R.player, 1, 'throw');
  }
  // 喷烟的循环声: 音量按距离
  hissLoop() { const A = this.R.audio, P = this.R.player; for (const B of this.bodies) { const h = B.puff; if (!h) continue; if (this.now >= h.end) { h.src?.stop(); B.puff = null; if (h.cue === 'hissM18') A?.impact?.('hissM18End', { ...B.p, map: this.R.map }, P, 1, 'throw'); continue; } h.src ||= A?.loop?.('throw', h.cue, 'guns') || null; const s = this.audio?.groups.throw.settings.cues[h.cue], d = Math.hypot(B.p.x - P.x, B.p.y - P.y, B.p.z - P.z); h.src?.set((s?.BaseVolume ?? .7) * Math.max(0, 1 - d / (s?.Rolloff || 25)) ** 2); } }
  blow(spec, p, item, B) { const at = { x: p.x, y: p.y + .08, z: p.z }; this.report = explode(this.R, { ...spec, short: ITEMS[spec.id]?.short || ITEMS[spec.id]?.name }, at, { item, by: B?.shot?.by || null }); this.fx.explosion(spec, at); this.boom(spec, at); return this.report; }
  // 爆炸声: 近 / 远 / 很远三层按 10–30、60–200 米过渡 (grenadeBlendOptions), 有屋顶用室内那套
  boom(spec, at) {
    const A = this.R.audio, L = this.R.player, d = Math.hypot(at.x - L.x, at.y - L.y, at.z - L.z), r = (a, b) => Math.max(0, Math.min(1, (d - a) / (b - a))), n = r(10, 30), f = r(60, 200), e = spec.sourceFields.ExplosionEffectType, base = kindOf(spec) === 'flash' ? 'bang' : e === 'Grenade_new2' ? 'boomRgn' : 'boom', cues = this.audio?.groups.throw.cues || {}, room = hasRoof(at, this.R.map) ? 'Room' : '', src = { ...at, map: this.R.map };
    for (const [k, g] of [['', 1 - n], ['Far', n * (1 - f)], ['Distant', f]]) if (g > .01) { const c = base + k + room; A?.impact?.(cues[c] ? c : base + k, src, L, g, 'throw'); }
  }
  eyeGuard() { return 1; }   // 眼镜 / 面罩 / 头盔挡闪光: 物品的 BlindnessProtection 本作还没导出, 先按没戴算
  // Bot 和玩家的视线是不是被烟幕挡住 (ai.js canSee 里接)
  hides(a, b) { return this.smokes.list.length > 0 && this.smokes.blocks(a, b); }
  remove(i) { const B = this.bodies[i]; B.puff?.src?.stop(); B.mesh?.parent?.remove(B.mesh); this.bodies.splice(i, 1); }
  dispose() { while (this.bodies.length) this.remove(0); this.smokes.list.length = 0; this.hand.drop(); this.fx.dispose(); }
}
