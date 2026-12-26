// throwhands.js - 手雷的第一人称: 收枪 → 拿出 → 拔插销 → 端着 → 高抛 / 低抛 / 插回去 → 收起 → 枪拿回来。动作、网格、声音时刻都是离线端手部控制器里的 (assets/throwables/throw.json, tools/export_throwables_assets.py anim)。
// 状态机解释器、网格格式、收枪拿枪借 useitems.js (药品那一套)。控制器参数和离线端同名:
//   GrenadeFire / GrenadeAltFire: 0 = 没按 (端着时回到 0 → FIRE ABORT 插回去), 1 = 按着, 2 = 松手扔出去; Active = 假 → 收起; 事件 Sound「Pin」拔销、FiringBullet 出手、Cook 擦着火 (只有 RDG-2B)
//   RDG-2B 没有「端着」: 按下就一路撕盖、擦火、扔出去, 中间停不下来
import * as THREE from '../lib/three.module.js';
import { FPAnimator, FPRig, FPAData } from './fpanim.js';
import { Machine, UseItems, parseUIM, dress } from './useitems.js';
import { ITEMS } from './items.js';

const BASE = './assets/throwables/';
class ThrowData {
  constructor() { this.json = null; this.fpa = new Map(); this.mesh = new Map(); }
  load() { return this.p ||= fetch(BASE + 'throw.json').then(r => r.ok ? r.json() : null).then(j => this.json = j).catch(e => { console.warn('throwables', e); this.p = null; return null; }); }
  once(map, key, url, make) { if (!map.has(key)) map.set(key, fetch(url).then(r => { if (!r.ok) throw Error(r.status); return r.arrayBuffer(); }).then(make).catch(e => { console.warn('throwables', key, e); map.delete(key); return null; })); return map.get(key); }
  clips(fam) { return this.once(this.fpa, fam, './assets/fpanim/' + this.json.fams[fam].file, b => new FPAData(b)); }
  geo(id) { return this.once(this.mesh, id, `${BASE}${id}.bin`, parseUIM); }
}
export const throwData = new ThrowData();
const PINNED = new Set(['FIRE IDLE', 'ALT FIRE IDLE']), ABORT = new Set(['FIRE ABORT OUT', 'FIRE ABORT INV']);

export class ThrowHands {
  // on: {ready(), pin(), pinBack(), cookable(), fire(mode, since), sound(cue), end(thrown)}
  constructor(R, on) { this.R = R; this.on = on; this.phase = null; this.item = null; this.m = null; this.stats = null; throwData.load().then(j => { if (j && R.items) R.items.packs.throw = { base: './assets/throwables', meta: j }; }); }
  get active() { return this.phase === 'hold'; }
  get busy() { return !!this.phase; }
  get hands() { return this.active ? this._h ||= { item: {}, def: {}, melee: true, use: true, throw: true, reloading: 0, loaded: 0, auto: false, kind: () => 'pistol', stats: () => null, resetTrigger() {} } : null; }
  get state() { return this.m?.state || null; }
  get aiming() { return PINNED.has(this.state); }                 // 插销拔了、端着等松手
  get waiting() { return this.busy && !this.m; }
  spec(it) { const id = ITEMS[it?.id]?.id || it?.id; return this.R.fp && this.R.items?.packs.throw ? throwData.json?.items?.[id] || null : null; }
  async fetch(it) {
    const s = this.spec(it), id = ITEMS[it.id]?.id || it.id; if (!s) return null; const [data, geo] = await Promise.all([throwData.clips(s.fam), throwData.geo(id)]); if (!data || !geo) return null;
    const mats = s.mats.map(n => dress(this.R.items.material(n || '', 'throw'), throwData.json.materials[n])); await Promise.race([Promise.all(mats.map(m => m.map?.userData.ready)), new Promise(r => setTimeout(r, 1500))]); return { data, geo, mats };
  }
  // 拿出来。false = 现在不行 (已经拿着别的 / 没有数据)
  begin(it) {
    const R = this.R, s = this.spec(it); if (!s || this.phase) return false; this.item = it; this.s = s; this.want = null; this.shot = false; this.to = null; this.leave = false;
    this.back = { idx: R.weaponIdx, melee: !!R.melee?.active }; this.ready = this.fetch(it); this.phase = 'wait'; this.tryStow(); return true;
  }
  async raise() {
    const R = this.R, M = R.melee, token = this.token = {}; if (M?.active) { M.active = false; M.op = M.loading = M.model = null; }
    this.phase = 'hold'; this.m = null; R.switching = null; R.refreshViewmodel(); R.hudT = 0; const t0 = performance.now(), rec = await this.ready; if (this.token !== token || this.phase !== 'hold') return; if (R.ended || !R.fp) return this.drop();
    if (!rec) { this.over(false); return; } this.stats = { ms: performance.now() - t0 };
    const { data, geo, mats } = rec, ctrl = throwData.json.ctrls[this.s.ctrl], anim = new FPAnimator(data), rig = new FPRig(R.fp, data, null); rig.k.aim = rig.k.fire = rig.k.mag = rig.k.weapon;
    const sm = new THREE.SkinnedMesh(geo, mats.length === 1 ? mats[0] : mats); sm.bindMode = 'detached'; sm.frustumCulled = false; sm.name = 'throw:' + this.item.id; this.bones = this.s.bones.map(() => { const b = new THREE.Bone(); b.matrixAutoUpdate = false; return b; }); sm.bind(new THREE.Skeleton(this.bones, this.bones.map(() => new THREE.Matrix4())), new THREE.Matrix4());
    this.src = this.s.bones.map(([n, m]) => ({ k: data.index[n], s: data.index['s:' + n], w: n === 'weapon', m: new THREE.Matrix4().set(...m, 0, 0, 0, 1) })); for (const c of [...R.fpGun.children]) R.fpGun.remove(c); R.fpGun.add(sm);
    R.fpa = { data, anim, rig, use: true, throw: true, model: 'throw', motion: 'throw', weapon: this.hands, hand: null, mount: null, sight: null, layers: null, gun: null, info: null, skin: sm };
    let first = true; this.cooked = null; this.time = 0;
    this.m = new Machine(ctrl, c => anim.dur(c), {
      enter: e => { anim.action([{ name: e.clip, at: e.at, speed: e.speed, loop: e.loop, until: 1e9, fade: first ? 0 : e.fade }], { tag: 'use' }); if (anim.act?.track) anim.act.track.loop = e.loop; first = false; },
      event: (fn, p) => this.event(fn, p)
    }, { Active: true, GrenadeFire: 0, GrenadeAltFire: 0, FireMode: 6, Inventory: false, QuickFire: false }); anim.evaluate(); if (this.leave) this.m.P.Active = false;
  }
  event(fn, p) {
    if (fn === 'Sound') { this.on.sound?.(p); if (p === 'Pin') this.on.pin?.(); }
    else if (fn === 'SoundAtPoint') this.late = p;                       // 引信的嘶声: 跟着弹体放
    else if (fn === 'Cook') { this.on.pin?.(); this.cooked = this.time; } else if (fn === 'WeapIn' || fn === 'IdleStart') this.on.ready?.();
    else if (fn === 'FiringBullet') { this.shot = true; const low = this.m.state.startsWith('ALT'); if (this.on.fire?.(low ? 'low' : 'high', 0) === false) { this.shot = false; this.leave = true; } if (this.m) this.m.P.Active = false; }   // 出手后不再自动掏下一颗; 没扔成 (背包里已经没有这颗) 也收起来, 不留一颗假的在手里
    else if (fn === 'WeapOut') this.gone = true;
  }
  // 按下 / 松开 / 插回去
  press(mode) { const P = this.m?.P; if (!P || this.want || this.shot || this.leave) return false; this.want = mode; P.GrenadeFire = P.GrenadeAltFire = 0; P[mode === 'low' ? 'GrenadeAltFire' : 'GrenadeFire'] = 1; return true; }
  let() { const P = this.m?.P; if (!P || !this.want) return false; P[this.want === 'low' ? 'GrenadeAltFire' : 'GrenadeFire'] = 2; return true; }
  // 端着时临时改高抛 / 低抛: 离线端是两条分开的状态, 端着的姿势一样, 直接换到另一条
  swap(mode) { const M = this.m; if (!this.aiming || mode === this.want) return false; const i = M.S.findIndex(s => s.n === (mode === 'low' ? 'ALT FIRE IDLE' : 'FIRE IDLE')); if (i < 0) return false; const n = M.n; this.want = mode; M.P.GrenadeFire = +(mode !== 'low'); M.P.GrenadeAltFire = +(mode === 'low'); M.enter(i, n % 1, 0); return true; }
  abort() { const P = this.m?.P; if (!P || !this.want || this.shot) return false; P.GrenadeFire = P.GrenadeAltFire = 0; this.want = null; return true; }
  // 收起来, 换回 to (枪的下标 / 'knife' / null = 原来那把)。then(back): 手空出来以后接着做的事 (用药、换另一颗、翻越、踹门…), 返回 true = 手被它接走了, 不掏枪
  stow(to = null, then = null) {
    if (!this.phase) return; if (to != null) this.to = to; this.then = then; if (this.phase === 'wait') { const back = this.back; this.then = null; this.clear(); this.on.end?.(false); then?.(back); return; }
    if (this.phase === 'stow') { const M = this.R.melee; if (M?.op?.then) { M.op = M.op.then = null; M.active = false; } return this.over(false); } this.leave = true; this.abort(); if (this.m) this.m.P.Active = false;
  }
  clear() { this.phase = this.item = this.m = this.s = this.bones = this.token = null; }
  over(thrown) {
    const f = this.then, back = this.back, to = this.to; this.then = null; if (!f) { this.restore(); this.on.end?.(thrown); return; }
    this.clear(); this.R.switching = null; this.on.end?.(thrown); if (f(back)) return; this.back = back; this.to = to; this.restore();
  }
  tryStow() { if (!this.R.use?.busy) UseItems.prototype.tryStow.call(this); }   // 药还没收好: 等着 (收好时 useitems.restore 直接把手让过来)
  drop() { if (!this.phase) return; this.then = null; this.clear(); this.R.switching = null; }   // 死了 / 战局结束
  update(dt) {
    const R = this.R; if (!this.phase) return; if (R.player.body.dead) return this.drop(); if (this.phase === 'wait') return this.tryStow();
    if (this.phase === 'stow') { if (R.melee?.active ? !R.melee.op?.then : !R.switching?.use) { R.switching = null; this.raise(); } return; }
    if (!this.m) return; if (!R.fpa?.throw) { this.m = null; return this.over(false); }   // 手里的东西被别的界面换掉了
    this.time += dt; const was = this.m.state; this.m.update(dt); const now = this.m?.state; if (now !== was && ABORT.has(now)) this.on.pinBack?.();
    if (this.gone) { this.gone = false; return this.over(this.shot); } if (this.shot && now === 'SPAWN') this.over(true);
  }
}
for (const k of ['restore', 'compile', 'pose']) ThrowHands.prototype[k] = UseItems.prototype[k];
