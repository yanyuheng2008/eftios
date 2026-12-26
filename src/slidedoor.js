// slidedoor.js - 滑动的部件: 实验室的卷帘门 / 电梯门 / 感应推拉门 / 水闸的水面 (离线端 Switch / ExfiltrationDoor / AutoDoorSound 带动的物件)
// 数据: doors.json 里 cls 'Slider' 的记录 (tools/export_unity_mechs.py): slide = {segs: [[dx, dy, dz 米, 延时, 时长 秒]], ctl, solid}。
//   segs 有几段就叠加几段 (货梯门三层套着, 里层要加上外层的位移)。什么时候开关由 mechs.js 管。
// 画面和子弹碰撞跟普通门一样 (Door 的 parts / door_pc), 只是整体平移不转; 挡人另外由 Block 管: 离线端的卷帘门有七八米宽,
// doors.js 按「铰链 3 米内」找门扇, 所以沿宽度切成几段 2.4 米以内的板。锁着 = Bot 导航里是墙 (doornav.js), 让开以后才通。
import * as THREE from '../lib/three.module.js';
import { Door } from './doors.js';

export const HEAD = 1.85;        // 卷帘门升到人能站着过去的高度 (米)
const PIECE = 2.4, NO_PARTS = [], smooth = p => p * p * (3 - 2 * p);
const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _m = new THREE.Matrix4();

export class SlideDoor extends Door {
  constructor(d, lib) {
    super({ ...d, open: 0, axis: [0, 1, 0], init: 0, locked: false }, lib);
    this.slide = d.slide; this.solid = false; this.home = this.o.clone(); this.base = [this.ymin, this.ymax];
    this.segs = d.slide.segs.map(([x, y, z, delay, dur]) => ({ d: new THREE.Vector3(x, y, z), delay, dur, wait: 0, p: 0 }));
    this.travel = this.segs.reduce((s, g) => s + g.d.length(), 0); const all = this.segs.reduce((s, g) => s.add(g.d), new THREE.Vector3());
    this.lifts = Math.abs(all.y) > Math.hypot(all.x, all.z); this.through = false; this.blocks = d.slide.solid ? this.split() : [];
  }
  // 部件的包围盒 (相对原点, 关着) → 沿长边切成几段
  split() {
    const lo = new THREE.Vector3(1e9, 1e9, 1e9), hi = lo.clone().negate(), meta = this.lib.world.meta.meshes;
    for (const p of this.parts) { const bb = meta[p.m]?.bbox; if (!bb) continue; _m.compose(_v.set(...p.t), _q.set(...p.q), _s.set(...p.s)); for (let i = 0; i < 8; i++) { _v.set(bb[i & 1 ? 3 : 0], bb[i & 2 ? 4 : 1], bb[i & 4 ? 5 : 2]).applyMatrix4(_m); lo.min(_v); hi.max(_v); } }
    if (!(hi.x > lo.x)) return []; const along = hi.x - lo.x > hi.z - lo.z, L = along ? hi.x - lo.x : hi.z - lo.z, n = Math.max(1, Math.ceil(L / PIECE)), out = [];
    for (let i = 0; i < n; i++) {
      const at = k => along ? new THREE.Vector3(lo.x + L * k / n, 0, (lo.z + hi.z) / 2) : new THREE.Vector3((lo.x + hi.x) / 2, 0, lo.z + L * k / n), a = at(i); out.push(new Block(this, a, at(i + 1).sub(a), lo.y, hi.y));
    }
    return out;
  }
  // 开 / 关: 每段各自等自己的延时再走
  drive(open) { const t = open ? 1 : 0; if (t === this.target) return false; this.target = t; for (const g of this.segs) g.wait = g.delay; return true; }
  toggle() { return false; }
  // k 和 target 相等 = 停着 (reset 直接改 k)
  apply() {
    const S = this.segs; if (!S) return; if (this.k === this.target) for (const g of S) { g.p = this.k; g.wait = 0; }
    this.o.copy(this.home); for (const g of S) this.o.addScaledVector(g.d, smooth(g.p)); this.pivot.position.copy(this.o); this.lib.turned?.add(this); this.pass();
  }
  animate(dt) {
    let sum = 0, done = true;
    for (const g of this.segs) { let t = dt; if (g.wait > 0) { const w = Math.min(g.wait, t); g.wait -= w; t -= w; } g.p = this.target > g.p ? Math.min(1, g.p + t / g.dur) : Math.max(0, g.p - t / g.dur); if (g.p !== this.target) done = false; sum += g.p; }
    this.k = done ? this.target : Math.min(1 - 1e-4, Math.max(1e-4, sum / this.segs.length)); this.apply();
  }
  get lift() { return this.o.y - this.home.y; }
  // 让开了没有: 变化时通知 Bot 导航 (一起改, 只重算一次)。感应门不锁: Bot 走到跟前它自己开
  pass() {
    const on = this.lifts ? this.lift >= HEAD : this.k > .97; if (on === this.through || !this.blocks) return; this.through = on; if (this.slide.ctl.auto !== undefined) return;
    const nav = this.lib.nav; for (const b of this.blocks) { if (on) { b._locked = false; nav?.unlock(b); } else b._locked = true; } if (!on) nav?.rebuild();
  }
}

// 挡人的一段板, 接口和 Door 一样 (doors.js / doornav.js / ai.js 用到的那些)
export class Block {
  constructor(owner, a, leaf, lo, hi) {
    this.owner = owner; this.shotR = 0; this.shotY = [1, -1]; this.lib = owner.lib; this.slide = owner.slide; this.cls = 'Slider'; this.src = 'pc'; this.parts = NO_PARTS; this.axis = owner.axis; this.open = 0; this.init = 0; this.key = ''; this.kickable = false;
    this.at = a; this._o = new THREE.Vector3(); this.leaf = leaf; this.ymin = lo; this.ymax = hi; this.pivot = new THREE.Object3D(); this.pivot.visible = false; this._locked = this.lockedInit = owner.slide.ctl.auto === undefined; this.loaded = true;
  }
  // 往上卷的门不跟着升 (doors.js 判高度时放宽 0.6 米, 门才升一点人就能钻过去), 升够高再整段撤掉
  get o() { const w = this.owner; return this._o.copy(w.lifts ? w.home : w.o).add(this.at); }
  get solid() { return !(this.owner.lifts && this.owner.through); }
  get k() { return this.owner.k; } set k(v) {}
  get target() { return this.owner.target; } set target(v) {}
  get locked() { return this._locked; } set locked(v) { this._locked = !!v; }
  get shotParts() { return NO_PARTS; } set shotParts(v) {}   // 子弹打的是 owner 的真碰撞体
  get noPower() { return false; }
  leafWorld() { return _v.copy(this.leaf).add(this.o); }
  handle(out) { return out.copy(this.leaf).multiplyScalar(.5).add(this.o); }
  toggle() { return this.lib.onAuto?.(this.owner) || false; }   // Bot 走到感应门前
  apply() {} ensure() {} animate() {} breach() { return 0; } kick() { return false; } label() { return ''; }
}
