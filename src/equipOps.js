// equipOps.js - 对局里的装备操作总管 (raid.equip): 屏息、归零、夜视 / 热成像 / 面罩、枪托折叠、手电 / 激光
// raid.js 只管调: new EquipOps(this) → key(动作) → tick(dt) → apply(anim, dt) (左手) → heat(r, cam) (热成像) → dispose()。键位在 equipKeys.js 和设置的键位表, 触屏三个键在 equipTouch.js, 互斥和出处见 analysis/roadmap/fill/equip_ops/INTEGRATION.md
import * as THREE from '../lib/three.module.js';
import { EQUIP, loadEquipData, walkItem, tplOf } from './equipData.js';
import { Breath } from './breath.js';
import { stepZero, zeroNow } from './zeroing.js';
import { foldable, foldSet, FoldPose, FoldAnims } from './foldstock.js';
import { devicesOn, toggleDevices, nextMode, modeText, emitters, anyLit } from './tacdevice.js';
import { headItems, toggleTarget, isDown, vision, HEAD_ACT } from './headgear.js';
import { zeroList } from './zeroing.js';
import { Torch } from './torch.js';
import { VisionFX } from './vision.js';
import { HandLayer } from './handsanim.js';
import { FPAData } from './fpanim.js';
import { screen } from './upscale.js';
import { toneU } from './shoteffects.js';
import { probe } from './impacts.js';
import { targetSig } from './fxwarm.js';
import { updateEquipKeys } from './equipTouch.js';
import { ITEMS } from './items.js';
import { settings } from './settings.js';

// 夜视开着时场景补的环境光 (Gamma 值): 各图 LevelSettings 的 NightVisionSky / Equator / GroundColor。室外图是 .04 (海关、储备站 .06); 工厂、实验室取三色平均 × 强度; 迷宫是单色模式 (Flat), 天空色就是 0, 夜视只放大灯光。再加物品的 DiffuseIntensity (加法是推断)
const NV_AMBIENT = { factory4_day: [.088, .107, .112], factory4_night: [.088, .107, .112], labs: [.05, .051, .053], labyrinth: [0, 0, 0], customs: [.06, .06, .06], reserve: [.06, .06, .06], default: [.04, .04, .04] };
const HOLD = .3;   // 战术设备键按多久算「换档」(离线端是 Ctrl+T, 浏览器里 Ctrl+T 开新标签页, 拦不住)
export const EQUIP_KEYS = ['breath', 'zeroup', 'zerodown', 'goggles', 'tactical', 'headlight', 'fold'], EXTRA = ['tactmode', 'headmode'];
const _m = new THREE.Matrix4(), _v = new THREE.Vector3(), _hq = new THREE.Quaternion();

export class EquipOps {
  constructor(raid, optic = null) {   // optic: raid.js 的 opticView (倍镜画中画), 夜视 / 热成像瞄具用
    this.R = raid; this.optic = optic; this.breath = new Breath(); this.hands = new HandLayer('./assets/fpanim', 'equip.fpa'); this.folds = new FoldAnims(); this.torch = null; this.fold = null; this.head = null; this.press = {}; this.gain = 1; this.t = 0; this.disposed = false; this.sticky = false; this.seen = ''; this.drew = { torch: null, heat: null }; this.vis = { night: null, thermal: null, shield: null };
    this.fx = new VisionFX(screen, raid.renderer); this.ready = loadEquipData().then(() => { if (this.disposed) return; this.torch = new Torch(raid.scene); this.refresh(); this.mergeAudio(); void this.hands.load(); });
  }
  // 录音并进已经载好的清单 (正式并进 audio/index.json 以后什么都不做)
  async mergeAudio() {
    const bank = this.R.audio?.recordings; if (!bank) return; const [meta, j] = await Promise.all([bank.index?.().catch(() => null) ?? bank.meta, fetch('./assets/equip/audio.json').then(r => r.ok ? r.json() : null).catch(() => null)]); if (!meta || !j) return;
    meta.groups.equip ||= j.groups.equip; for (const [k, v] of Object.entries(j.clips)) meta.clips[k] ||= v; void bank.load?.('equip');
  }
  sound(cue) { const p = this.R.player; return this.R.audio?.impact?.(cue, p, p, 1, 'equip'); }
  say(text, detail = '') { this.R.hud?.info?.flash ? this.R.hud.info.flash(text, detail) : this.R.hud?.message?.(text, 2); }
  get slots() { return this.R.loadout?.slots || this.R.loadout; }
  get gun() { const w = this.R.weapon; return w && !this.R.melee?.active ? w : null; }
  // 配件树每帧要问好几次: 换了枪或身上的东西变了 (watch) 才重新数
  get kit() { const w = this.gun, K = this.kitOf; if (K && K.w === w && K.rev === this.rev) return K; return this.kitOf = { w, rev: this.rev, devices: w ? devicesOn(w.item) : [], lamps: ['helmet', 'face'].flatMap(s => this.slots?.[s] ? devicesOn(this.slots[s]) : []), fold: w ? foldable(w.item) : null }; }
  get devices() { return this.kit.devices; }
  get lamps() { return this.kit.lamps; }
  // 手上正忙 (换弹、切枪、检查、用药、翻越、拿着手雷…): 折枪托和拨头盔都不行。空 = 能
  busy() {
    const R = this.R, w = R.weapon; if (R.ended || R.inUI || R.player.body.dead) return '现在不行';
    if (w?.reloading > 0 || R.switching || R.wop || R.melee?.active && R.melee.busy || R.medT > 0 || R.use?.busy || R.player.vault || R.doorActs?.busy || R.searching || R.hands?.busy || R.comms?.gestures.busy || R.throws?.busy || R.map?.stationary?.using || this.head) return '先等手上的动作做完'; return '';
  }
  // 身上有没有夜视 / 热成像 / 面罩 / 这类瞄具 (三把枪都看): 有的话合成的着色器和贴图先备好, 按下去那一下不现编。一局里备过就不撤
  refresh() {
    const L = this.slots; this.vis = vision(L); this.sticky ||= headItems(L).length > 0 || ['primary', 'secondary', 'holster'].some(s => [...walkItem(L?.[s])].some(([it]) => EQUIP.scopes[tplOf(it.id)])); this.fx.set(this.vis, this.sticky); this.rev = (this.rev || 0) + 1;
    this.carry = ['helmet', 'face', 'primary', 'secondary', 'holster'].some(s => L?.[s] && devicesOn(L[s]).length > 0);
  }
  // 换枪、捡装备、关背包以后身上的东西可能变了 (每秒几次, 只拼一个字符串比一比)
  watch(dt) {
    if ((this.watchT = (this.watchT || 0) - dt) > 0) return; this.watchT = .4; const L = this.slots; let s = ''; for (const k of ['helmet', 'face', 'eyewear', 'headset', 'primary', 'secondary', 'holster']) if (L?.[k]) for (const [it] of walkItem(L[k])) s += it.id + (it.on ?? '') + ','; if (s !== this.seen) { this.seen = s; this.refresh(); }
  }
  // 部署界面还盖着时等数据和贴图到齐、着色器编好 (fxwarm.js rehearse)
  async warm() {
    const late = new Promise(r => setTimeout(r, 4000)); await Promise.race([this.ready, late]); if (this.disposed || !EQUIP.ready) return; this.watchT = 0; this.watch(0); if (this.fx.armed) await Promise.race([this.fx.prepare(), late]);   // 网络卡住也不挡着进局
  }
  // ---- 按键 / 菜单。返回 true = 这个动作归这里管
  key(action) {
    if (!EQUIP_KEYS.includes(action) && !EXTRA.includes(action)) return false; if (this.R.inUI || this.R.player.body.dead || !EQUIP.ready) return true;
    if (action === 'zeroup' || action === 'zerodown') this.zero(action === 'zeroup' ? 1 : -1);
    else if (action === 'goggles') this.goggles();
    else if (action === 'fold') this.foldStock();
    else if (action === 'breath') { /* 只看按没按着 (tick) */ }
    else if (action === 'tactical' || action === 'headlight') { if (this.R.input?.keys?.[action]) this.press[action] = { t: 0, done: false }; else this.light(action, false); }   // 键盘: 看松手快慢; 触屏菜单: 直接开关
    else if (action === 'tactmode' || action === 'headmode') this.light(action === 'tactmode' ? 'tactical' : 'headlight', true);
    this.keyT = 0; return true;
  }
  zero(d) { const v = stepZero(this.R.fpa?.mount, d); if (v == null) return this.say(zeroNow(this.gun?.def, this.R.fpa?.mount) + ' 米', '这个瞄具不能调归零'); this.sound('switch'); this.say(v + ' 米', '归零距离'); }
  light(which, mode) {
    const L = which === 'tactical' ? this.devices : this.lamps; if (!L.length) return which === 'tactical' ? this.say('没有战术设备') : this.say('头盔上没有灯');
    if (mode) { if (nextMode(L)) { this.sound('switch'); this.say(modeText(L), anyLit(L) ? '' : '（关着）'); } } else { const on = toggleDevices(L); this.sound('switch'); this.say(on ? modeText(L) : '关', '战术设备'); }
  }
  goggles() {
    const e = toggleTarget(this.slots); if (!e) return this.say('头上没有能翻的东西'); const why = this.busy(); if (why) return this.say(why); const down = !isDown(e.item), A = HEAD_ACT[e.kind], clip = down ? A.on : A.off, dur = EQUIP.hands[clip] || 1.2;
    this.R.weapon?.resetTrigger?.(); const seen = this.hands.has(clip) && this.R.fpa && this.hands.play(clip); this.head = { ...e, down, t: 0, at: (seen ? dur : .5) * A.at, dur: seen ? dur : .5, done: false };
  }
  flip(h) {
    if (h.kind === 'shield') { if (h.down) delete h.item.on; else h.item.on = false; this.sound('goggles'); } else { if (h.down) h.item.on = true; else delete h.item.on; this.sound(h.down ? 'powerOn' : 'powerOff'); if (h.down) this.gain = 0; } this.refresh();
  }
  foldStock() {
    const R = this.R, w = this.gun, f = w && foldable(w.item); if (!f) return this.say('这把枪不能折叠枪托'); const why = this.busy(); if (why) return this.say(why); const A = R.fpa?.weapon === w ? R.fpa : null, to = !f.item.folded, base = to ? 'fold' : 'unfold', set = A ? foldSet(w.item, A.motion) : '', clip = base + set;
    const flip = () => { if (to) f.item.folded = true; else delete f.item.folded; w.statsKey = null; R.hudT = 0; };
    if (!A?.data?.clips[clip] || A.anim.act && !A.anim.act.soft) { flip(); this.say(to ? '枪托已折叠' : '枪托已展开'); return; }
    const op = { kind: 'fold', clip, t: 0, anim: true }; const snd = EQUIP.folds[A.motion + set]?.snd[base] || []; this.foldSnd = { q: snd.map(s => [...s]), track: null };
    this.pose?.set(false); this.folding = true; const end = ok => { if (R.wop === op) R.wop = null; this.folding = false; if (ok) flip(); this.foldSnd = null; };
    op.dur = A.anim.action([{ name: clip }], { run: true, fade: .2, exit: .25, tag: 'fold', onDone: () => end(true), onCancel: () => end(false) }); R.wop = op; if (R.input) { R.input.latchedAim = false; R.input.sync?.(); }
  }
  // 触屏那三个键 (equipTouch.js) 和菜单「装备」一类 (equipKeys.js EQUIP_MENU) 要的状态
  menuState() {
    const w = this.gun, D = this.devices, H = this.lamps, f = this.kit.fold, g = EQUIP.ready && toggleTarget(this.slots), M = this.R.fpa?.mount, Z = zeroList(M?.sightTid, M?.sightAt), many = L => L.some(it => (EQUIP.devices[ITEMS[it.id]?.id]?.count || 1) > 1);
    return { devices: D.length > 0, lit: anyLit(D), what: modeText(D), modes: many(D), lamps: H.length > 0, lamp: anyLit(H), lampModes: many(H), fold: !!f, folded: !!f?.item.folded, zeros: Z?.length > 1, zero: w ? this.zeroMeters : 0, gear: g?.kind || '', down: !!g && isDown(g.item), breath: !!w && !!this.R.aiming, holding: this.breath.holding, oxygen: this.breath.level };
  }
  hidden(id) { return !!settings.layoutHide?.[id]; }
  // ---- 每帧。放在 tickRecoil 之前 (屏息要给晃动用)
  tick(dt) {
    const R = this.R, p = R.player; if (this.disposed) return; this.t += dt; if (EQUIP.ready) this.watch(dt); const live = !R.inUI && !p.body.dead;
    // 屏息: 开着镜按住
    const want = live && !!R.aiming && !!(R.input?.keys?.breath || R.input?.breathHold || R.input?.breathLatch), ev = this.breath.tick(dt, want, p.stamina, p.maxStamina); if (ev === 'spent') R.audio?.breath?.(1); if (R.input && (ev === 'spent' || !R.aiming)) R.input.breathLatch = false;   // 触屏点一下锁住的: 憋完、收镜就松开
    // 键盘: 战术设备 / 头灯 短按开关, 按住换档
    for (const k in this.press) { const e = this.press[k]; if (!e) continue; e.t += dt; if (!R.input?.keys?.[k]) { if (!e.done && live) this.light(k, false); this.press[k] = null; } else if (!e.done && e.t >= HOLD) { e.done = true; if (live) this.light(k, true); } }
    const h = this.head; if (h) { h.t += dt; if (!h.done && h.t >= h.at) { h.done = true; if (live) this.flip(h); } if (h.t >= h.dur || !live) this.head = null; }
    this.tickFold(); this.gain += (1 - this.gain) * Math.min(1, dt * 6); this.fx.gain = this.gain;
    if (!live && (this.vis.night || this.vis.thermal) && p.body.dead) { this.vis = { ...this.vis, night: null, thermal: null }; this.fx.set(this.vis, true); }
    this.scope(); this.fx.tick(dt, this.t); this.shine(); if ((this.keyT = (this.keyT || 0) - dt) <= 0 || this.aimWas !== R.aiming) { this.keyT = .1; this.aimWas = R.aiming; updateEquipKeys(this); }
  }
  tickFold() {
    const A = this.R.fpa, w = this.R.weapon; if (!A?.data || !A.parts || A.weapon !== w || A.melee || A.use || A.throw) { this.pose = null; return; }
    const set = foldSet(w.item, A.motion), fam = A.motion + set, m = EQUIP.folds[fam]; if (!m || !this.kit.fold) { this.pose = null; return; }
    if (!A.data.clips['folded' + set]) { if (this.asked !== fam) { this.asked = fam; this.folds.merge(fam, A.data, FPAData).then(ok => { if (!ok) setTimeout(() => { this.asked = null; }, 5000); }); } return; }
    if (this.pose?.parts !== A.parts) this.pose = new FoldPose(A.parts, A.data, m.bones, set); this.pose.set(!!this.kit.fold.item.folded && !this.folding);
    const S = this.foldSnd, a = A.anim.curAct; if (S && a && /^(un)?fold(#1)?$/.test(a.name)) while (S.q.length && a.t >= S.q[0][0]) this.R.audio?.mechanism?.(null, w.def, undefined, undefined, undefined, S.q.shift()[1]);
  }
  // 开着夜视 / 热成像瞄具: 告诉画面哪一圈是镜片
  scope() {
    const R = this.R, O = this.optic, s = O && R.fpSight, d = s && EQUIP.scopes[s.tpl]?.data, P = d?.[Math.min(d.length - 1, s.mode || 0)]; if (!P?.kind || !(O.open > .02) || O.flat) return this.fx.setLens(null);
    const v = O.view; if (!v) return this.fx.setLens(null); this.fx.setLens(P, [v[0] + v[2] / 2, v[1] + v[3] / 2, v[3] / 2 * .985, O.open]);
  }
  shine() {
    const R = this.R, T = this.torch; if (!T) return; const w = this.gun, night = !!this.vis.night, eq = this.R.effects, base = this.ambient(), d = this.vis.night?.DiffuseIntensity || 0;
    const list = { lights: [], lasers: [] }; if (w && !R.player.body.dead && anyLit(this.devices)) { const nodes = R.fpa?.mount?.nodes || R.items?.assemblies?.rig?.nodes(w.item); const e = emitters(nodes, night); list.lights.push(...e.lights); list.lasers.push(...e.lasers); }
    if (anyLit(this.lamps)) { const e = emitters(this.lamps.map(item => ({ item, M: null, head: true })), night); list.lights.push(...e.lights); list.lasers.push(...e.lasers); }
    const nv = night ? base.map(v => (v + d) * this.gain * this.dim()) : null; if (!list.lights.length && !list.lasers.length && !nv) { if (T.on) T.off(); T.mode = this.torchMode(); return; }
    const G = w && eq?.frame?.('view', _m); const place = (e, at, dir) => {
      if (e.n.head) { _hq.copy(R.camera.quaternion); if (R.look?.active) _hq.multiply(R.look.q); at.copy(R.camera.position).add(_v.set(.09, .1, -.05).applyQuaternion(_hq)); dir.set(0, 0, -1).applyQuaternion(_hq); return true; }   // 头盔灯: 贴着镜头右上方, 转头时跟着头 (freelook.js; 这时镜头还没转过去)
      if (!G) return false; at.set(...e.l.p).applyMatrix4(e.n.M).applyMatrix4(G); eq.toWorld(at); _v.set(...e.l.d).transformDirection(e.n.M).transformDirection(G); dir.copy(_v); return true; };
    T.update(list, { place, eye: R.camera.position, night, nv, k: this.dim(), t: this.t, mode: this.torchMode(), hit: (o, v, len) => this.ray(o, v, len) });
  }
  // 室外夜里本作的曝光比离线端高 (impacts.js 的自发光同一个办法), 灯和补光按 .9 折回来, 不然近处一片死白
  dim() { return toneU.shotM.value[0] > .5 ? 1 : Math.min(1, .9 / Math.max(.01, toneU.exposure.value)); }
  torchMode() { const m = toneU.shotM.value; return m[0] > .5 ? 2 + m[1] : 1; }
  // 激光打到哪: 世界 + 人 (粗略的竖直圆柱)
  ray(o, d, len) {
    let h = probe(this.R.map, o, d, len); for (const b of this.R.bots || []) { if (!b.alive) continue; const dx = b.x - o.x, dz = b.z - o.z, k = dx * d.x + dz * d.z, l2 = d.x * d.x + d.z * d.z; if (l2 < 1e-4) continue; const t = k / l2; if (t < .3 || t > (h?.t ?? len)) continue; const ox = o.x + d.x * t - b.x, oz = o.z + d.z * t - b.z, y = o.y + d.y * t - b.y; if (ox * ox + oz * oz > .05 || y < 0 || y > (b.height || 1.75)) continue; const s = Math.sqrt(Math.max(0, .05 - ox * ox - oz * oz)); h = { t: t - s, n: { x: -d.x, y: 0, z: -d.z } }; const n = Math.hypot(h.n.x, h.n.z) || 1; h.n.x /= n; h.n.z /= n; } return h;
  }
  // 左手: 拨夜视 / 面罩 (和搜刮、手势同一层, 排在它们后面)
  apply(anim, dt) { return this.hands.apply(anim, dt); }
  // 画世界之前 (每个视角一次): 夜视瞄具的补光只给镜内那一遍
  before(cam) { const T = this.torch, P = this.fx.lens?.P; if (T) this.rehearse(); if (T && (P || this.filled)) { this.filled = !!P; T.fill(P?.kind === 'night' && cam === this.optic?.cam ? this.ambient().map(v => (v + .025) * this.dim()) : null); } }
  ambient() { return NV_AMBIENT[this.R.map?.base?.split('/').filter(Boolean).pop()] || NV_AMBIENT.default; }
  heat(r, cam) {
    if (this.undo) { this.undo(); this.undo = null; } if (!this.fx.thermalOn && !this.fx.lens) { this.rehearseHeat(r, cam); return 0; } const R = this.R, lens = !!this.optic && cam === this.optic.cam; return this.fx.heat(r, cam, [...(R.bots || []).map(b => ({ ch: b.char, dead: !b.alive })), ...(R.corpses || []).filter(c => c.char && !(R.bots || []).some(b => b.char === c.char)).map(c => ({ ch: c.char, dead: true }))], lens);
  }
  // 激光点 / 光束和热成像那一遍: 换了一种目标 (开局、改画质) 就跟着正常画面捎带画一个看不见的, 第一次打开不现建 (同 fxwarm.js)。身上没有这类东西的不画
  rehearse() {
    const sig = targetSig(this.R.renderer); if (!sig || sig === this.drew.torch || !this.carry) return; this.drew.torch = sig; this.undo = this.torch.blank();
  }
  rehearseHeat(r, cam) {
    if (!this.fx.armed || !this.fx.loaded) return; const sig = targetSig(r); if (!sig || sig === this.drew.heat) return; const b = (this.R.bots || []).find(b => b.char?.meshes?.some(m => m.sm?.isSkinnedMesh)); this.drew.heat = sig; this.fx.blank(r, cam, b?.char);
  }
  get hold() { return this.breath.holding; }
  get oxygen() { return this.breath.level; }
  get zeroMeters() { return zeroNow(this.gun?.def, this.R.fpa?.mount); }
  dispose() { if (this.disposed) return; this.disposed = true; this.pose?.set(false); this.torch?.dispose(); this.fx.dispose(); updateEquipKeys(null); }
}
