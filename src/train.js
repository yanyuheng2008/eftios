// train.js - 储备站的装甲列车 (离线端 MovingPlatforms.Locomotive / Carriage / ExfiltrationDoor)
// 数据: switches.json 的 train (tools/export_reserve_mechs.py, 字段出处写在那里); 车身和车门的网格、挡子弹的碰撞体走门那条路 (doors.json 里 ctl.train 的 Slider), 挡人的碰撞体在 train.json。
// 规则: 战局过了地点 base 的 [MinTime, MaxTime] 里抽中的那一刻, 列车从地图外面开过来 (93 秒到站) → 开门, 停 Count 秒 → 关门、开走 (97 秒后消失)。
// 做法: 车身几百个小件按材质拼成几十个网格, 到点前才载; 停稳以后碰撞体才挪到站台, 开着的时候不挡人 (挨着会被撞)。
// 取舍: 车上的灯、排气热浪没做; 列车只在停站时挡子弹。
import * as THREE from '../lib/three.module.js';
import { trainCargo } from './trainCargo.js';
import { plainOf } from './meshbatch.js';
import { Block } from './slidedoor.js';
const AHEAD = 25, DAMAGE = [[1, 0], [20, 80]], FAR = -10000;   // 提前几秒载模型; 撞人: 车速 (米/秒) → 伤害 (PlatformImpactTrigger 的曲线两端)
const _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _v = new THREE.Vector3(), _m = new THREE.Matrix4(), _one = new THREE.Vector3(1, 1, 1);

// Unity 带权重的曲线: 一段是三次贝塞尔, 横坐标的控制点 = 权重 × 段长 (没开权重的一头按 1/3)
export function weighted(K, t) {
  if (t <= K[0][0]) return K[0][1];
  for (let i = 1; i < K.length; i++) {
    const [t0, v0, , m0, w0, , ow] = K[i - 1], [t1, v1, m1, , w1, iw] = K[i]; if (t > t1) continue;
    const h = t1 - t0, a = (w0 & 2 ? ow : 1 / 3) * h, b = (w1 & 1 ? iw : 1 / 3) * h; let lo = 0, hi = 1;
    for (let k = 0; k < 30; k++) { const s = (lo + hi) / 2, r = 1 - s, x = 3 * r * r * s * a + 3 * r * s * s * (h - b) + s * s * s * h; if (x < t - t0) lo = s; else hi = s; }
    const s = (lo + hi) / 2, r = 1 - s; return r * r * r * v0 + 3 * r * r * s * (v0 + m0 * a) + 3 * r * s * s * (v1 - m1 * b) + s * s * s * v1;
  }
  return K[K.length - 1][1];
}

export class Train {
  constructor(data, world, doors) {
    this.data = data; this.world = world; this.doors = doors; this.start = Infinity; this.stay = data.at[2] - data.at[0]; this.time = -1; this.state = 'away'; this.voices = []; this.loading = null; this.cover = null; this.hits = 0;
    const by = new Map(); for (const d of doors?.list || []) if (d.slide?.ctl.train !== undefined) by.set(d.id, d);
    this.root = new THREE.Group(); this.root.name = 'train'; this.root.visible = false; world?.group?.add(this.root);
    // 门管理器只拿它们挡子弹; 画面归这里
    for (const d of by.values()) { d.apply = d.ensure = d.animate = () => {}; d.solid = false; d.leafParts = null; }
    this.cars = data.cars.map((c, i) => { const g = new THREE.Group(); this.root.add(g); return { ...c, i, door: by.get(c.id), group: g, pos: new THREE.Vector3(), q: new THREE.Quaternion() }; });
    this.leaves = data.doors.map(d => { const g = new THREE.Group(), car = this.cars[d.car], door = by.get(d.id); car.group.add(g); return { ...d, car, door, group: g, at: door && car.door ? door.home.clone().sub(car.door.home) : new THREE.Vector3(), slide: new THREE.Vector3(...d.d) }; });
    this.open = 0; this.openTo = 0; this.hulls = doors ? this.cars.map(c => this.hull(c)) : [];
  }
  // 停站时的外廓: 一圈挡人的板 (2.4 米以内一段), 平时让开。车厢只挡地板以下, 地板上走碰撞体
  hull(c) {
    const lib = this.doors, owner = { lib, slide: { ctl: {} }, axis: new THREE.Vector3(0, 1, 0), o: new THREE.Vector3(), home: new THREE.Vector3(), lifts: true, through: true, k: 0, target: 0 }, H = c.hull; owner.blocks = [];
    for (let i = 0; i < 4; i++) {
      const [x, z] = H[i], [u, w] = H[(i + 1) % 4], n = Math.max(1, Math.ceil(Math.hypot(u - x, w - z) / 2.4));
      for (let k = 0; k < n; k++) { const b = new Block(owner, new THREE.Vector3(x + (u - x) * k / n, 0, z + (w - z) * k / n), new THREE.Vector3((u - x) / n, 0, (w - z) / n), c.y[0], c.y[1]); b._locked = b.lockedInit = false; owner.blocks.push(b); }
    }
    lib.list.push(...owner.blocks); lib._grid = null; return owner;
  }
  // 地点 base: MinTime / MaxTime 之间抽一个开动时刻, Count = 停站秒数
  plan(base = {}, rng = Math.random) { const a = base.min ?? 1200, b = base.max ?? 1500; this.start = a + rng() * Math.max(0, b - a); this.stay = base.count || this.data.at[2] - this.data.at[0]; }
  bindCargo(map,containers) { this.releaseCargo(); this.cargo=trainCargo(this,map,containers); }
  releaseCargo() { this.cargo?.release(); this.cargo=null; }
  reset() { this.releaseCargo(); this.time = -1; this.hush(); this.state = 'away'; this.root.visible = false; this.open = this.openTo = 0; this.settle(false); for (const s of this.data.sounds) s.done = false; }
  // 战局秒数 → 曲线上的秒数 (停站时停在 93)
  curveT(u) { const [arrive, , leave] = this.data.at; return u < arrive ? u : u < arrive + this.stay ? arrive : leave + u - arrive - this.stay; }
  get left() { return this.start + this.data.at[0] + this.stay - this.now; }   // 离开走还有几秒
  get closing() { const [, close, leave] = this.data.at; return leave - close; }
  get boarding() { return this.state === 'stop' && this.left > this.closing; }
  get leaving() { return this.state === 'stop' && !this.boarding; }   // 关门到开动之间: 车里的人这时撤离
  hint() { return this.state === 'away' || this.state === 'come' ? '等待列车抵达' : this.state === 'stop' ? '等待列车发车' : '列车已经开走了'; }

  update(dt, now, L, yaw, raid, audio) {
    this.now = now; const D = this.data, [arrive, , leave, gone] = D.at, u = now - this.start; if (u < -AHEAD) return; if (!this.loading) this.loading = this.load(raid?.map);
    if (u < 0 || this.state === 'gone') return; const t = this.curveT(u), was = this.state; this.state = t >= gone ? 'gone' : u < arrive ? 'come' : u < arrive + this.stay ? 'stop' : 'leave';
    if (this.state !== was) this.enter(this.state, raid, audio);
    if (this.state === 'gone') { this.cargo?.update(raid); return; }
    const s = weighted(D.curve, t), v = Math.abs(s - weighted(D.curve, Math.max(0, t - .1))) / .1; this.speed = this.state === 'stop' ? 0 : v; if (this.state !== 'stop' || this.placed !== s) { this.place(s); this.placed = s; }
    this.cargo?.update(raid);
    this.openTo = this.boarding ? 1 : 0;
    if (this.open !== this.openTo) {
      if (this.open === 0 || this.open === 1) this.say(audio, D.doorSnd?.[this.openTo ? 0 : 1], this.cars[1].pos, L, 50, 1);
      this.open = this.openTo > this.open ? Math.min(1, this.open + dt / D.doorTime) : Math.max(0, this.open - dt / D.doorTime);
      for (const l of this.leaves) l.group.position.copy(l.at).addScaledVector(l.slide, this.open); this.root.updateMatrixWorld(true); if (this.state === 'stop') { this.leafCover(); if (this.world) this.world.shadowDirty = true; } if (this.open === 0 || this.open === 1) this.shots(true);
    }
    this.sound(dt, t, L, yaw, audio); if (this.speed > .5 && raid) this.crush(raid);
  }
  enter(state, raid, audio) {
    if (state === 'come' || state === 'stop') this.root.visible = true;
    if (state === 'stop') this.settle(true, raid?.map); else this.settle(false, raid?.map);
    if (state === 'gone') { this.root.visible = false; this.hush(); }
    for (const g of this.meshes || []) g.castShadow = state === 'stop'; if (this.world) this.world.shadowDirty = true;
  }
  // 车身摆到沿轨道 s 米处 (每 step 米一个姿势, 中间插值)
  place(s) {
    for (const c of this.cars) {
      const P = c.pose, k = Math.max(0, Math.min(P.length - 1.001, s / this.data.step)), i = Math.floor(k), f = k - i, a = P[i], b = P[i + 1];
      c.pos.set(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f); c.q.set(a[3], a[4], a[5], a[6]).slerp(_q.set(b[3], b[4], b[5], b[6]), f); c.group.position.copy(c.pos); c.group.quaternion.copy(c.q);
    }
    this.root.updateMatrixWorld(true);
  }
  // 停稳 / 离站: 挡人的碰撞体和外廓、挡子弹的碰撞体一起换
  settle(on, map = this.map) {
    if (!!this.solid === on) return; this.solid = on; if (on) { this.place(this.data.curve[2][1]); this.placed = this.data.curve[2][1]; }
    for (const o of this.hulls) { o.through = !on; for (const b of o.blocks) { if (on) b._locked = true; else { b._locked = false; this.doors.nav?.unlock(b); } } } if (on) this.doors?.nav?.rebuild();
    if (map) { this.map = map; this.bodies(on); map.vaultSpots?.clear(); map.vaultNarrow?.clear(); map.trainFloor = on ? (x, y, z) => this.aboard(x, y, z) : null; } this.shots(on);
  }
  // 站在车厢里吗 (脚的高度)
  aboard(x, y, z) { return this.cars.some(c => c.i && y > c.y[1] - .1 && y < c.y[1] + 2.6 && inQuad(c.hull, x, z)); }
  rel(owner, m) {   // 相对场景姿势的 12 个数 → 现在的世界矩阵 12 个数
    const g = owner.group.matrixWorld.elements, out = new Float32Array(12);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) out[c * 3 + r] = g[r] * m[c * 3] + g[4 + r] * m[c * 3 + 1] + g[8 + r] * m[c * 3 + 2] + (c === 3 ? g[12 + r] : 0);
    return out;
  }
  bodies(on) {
    const W = this.map?.moveCover, C = this.cover; if (!W || !C) return; const own = new Map([...this.cars, ...this.leaves].map(o => [o.id, o]));
    for (const [id, i, m] of C.parts) { const o = own.get(id); if (o) W.move(i, on ? this.rel(o, m) : [1, 0, 0, 0, 1, 0, 0, 0, 1, m[9], FAR, m[11]]); }
  }
  leafCover() { const W = this.map?.moveCover, C = this.cover; if (!W || !C || !this.solid) return; const own = new Map(this.leaves.map(o => [o.id, o])); for (const [id, i, m] of C.parts) { const o = own.get(id); if (o) W.move(i, this.rel(o, m)); } this.map.vaultSpots?.clear(); this.map.vaultNarrow?.clear(); }
  // 子弹: 借门的那套 (相对铰链、绕轴转 open): 把「从场景姿势转过来」的旋转写成轴角
  shots(on) {
    for (const o of [...this.cars, ...this.leaves]) {
      const d = o.door; if (!d) continue; if (d.shotParts) d.kept = d.shotParts; if (!on) { d.shotParts = null; continue; }
      o.group.matrixWorld.decompose(_p, _q, _v); d.o.copy(_p); if (_q.w < 0) _q.set(-_q.x, -_q.y, -_q.z, -_q.w); const s = Math.sqrt(Math.max(0, 1 - _q.w * _q.w)); d.axis.set(...(s > 1e-6 ? [_q.x / s, _q.y / s, _q.z / s] : [0, 1, 0])); d.open = 2 * Math.acos(Math.min(1, _q.w)); d.k = d.target = 1; d.shotParts = d.kept || null;
    }
    if (this.doors) this.doors._grid = null;
  }
  // 车头 / 车身撞到人: 离线端按车速查伤害, 正面 1–20 米/秒 → 0–80
  crush(raid) {
    const p = raid.player; if (p.body.dead || (this.hits = Math.max(0, this.hits - 1)) > 0) return;
    for (const c of this.cars) {
      _v.set(p.x, p.y + .9, p.z).sub(c.pos).applyQuaternion(_q.copy(c.q).invert()); const f = c.frame ||= this.frame(c), a = _v.x * f.x + _v.z * f.z, b = _v.x * f.z - _v.z * f.x; if (Math.abs(b - f.b) > 1.9 || a < f.a0 || a > f.a1 || Math.abs(_v.y - 1.8) > 3) continue;
      const [[v0, d0], [v1, d1]] = DAMAGE, dmg = d0 + (d1 - d0) * Math.max(0, Math.min(1, (this.speed - v0) / (v1 - v0))); this.hits = 30; p.body.envDamage?.(dmg); raid.hud?.damage?.(); return;
    }
  }
  // 车身在场景姿势里的长轴和前后端 (由停站外廓反推)
  frame(c) {
    const e = this.data.curve[2][1], P = c.pose, a = P[Math.min(P.length - 1, Math.round(e / this.data.step))], q = new THREE.Quaternion(a[3], a[4], a[5], a[6]).invert(), H = c.hull.map(([x, z]) => new THREE.Vector3(x - a[0], 0, z - a[2]).applyQuaternion(q)), l = H[1].distanceTo(H[0]) > H[2].distanceTo(H[1]) ? H[1].clone().sub(H[0]) : H[2].clone().sub(H[1]); l.y = 0; l.normalize();
    const s = H.map(h => h.x * l.x + h.z * l.z), b = H.map(h => h.x * l.z - h.z * l.x); return { x: l.x, z: l.z, a0: Math.min(...s), a1: Math.max(...s), b: (Math.min(...b) + Math.max(...b)) / 2 };
  }

  // ---- 声音: 离线端的事件表 (开动 1 秒起行驶声, 进站前鸣笛, 77 秒刹车声, 开走前鸣笛、起步声); 停站时长改过的, 停站以后的事件跟着往后挪 ----
  sound(dt, t, L, yaw, audio) {
    const D = this.data, [arrive, close, leave] = D.at, P = this.cars[0].pos, u = this.now - this.start, shift = this.stay - (leave - arrive);
    for (const s of D.sounds) { const at = s.t > arrive ? s.t + shift : s.t; if (s.done || u < at) continue; s.done = true; if (u > at + 3 && !s.raw[0]) continue; if (s.raw[0]) this.voices.push({ cue: s.cue, max: s.max, vol: s.vol, fade: s.raw[1] || .5, g: 0, end: s.t < arrive ? D.sounds.find(x => x.kind === 2)?.t + 2 : Infinity }); else this.say(audio, s.cue, P, L, s.max, s.vol); }
    if (D.hum && !this.voices.some(v => v.hum)) this.voices.push({ cue: D.hum.cue, max: D.hum.max, vol: D.hum.vol, fade: .5, g: 0, end: Infinity, hum: true });
    const dx = P.x - L.x, dz = P.z - L.z, d = Math.hypot(dx, P.y - L.y, dz);
    for (const v of this.voices) { const want = u < v.end ? 1 : 0; v.g = Math.max(0, Math.min(1, v.g + (want ? dt : -dt) / v.fade)); const g = v.g * v.vol * Math.max(0, 1 - d / v.max) ** 1.5; if (g <= .001) { v.voice?.stop(); v.voice = null; continue; } v.voice ||= audio?.loop?.('doors', v.cue) || null; v.voice?.set(g, .87 * (dx * Math.cos(yaw) - dz * Math.sin(yaw)) / Math.max(1, d)); }
  }
  say(audio, cue, p, L, max, vol) { const g = Math.max(0, 1 - Math.hypot(p.x - L.x, p.y - L.y, p.z - L.z) / max) * vol; if (cue && g > 0) audio?.doorCue?.(cue, g); }
  hush() { for (const v of this.voices) v.voice?.stop(); this.voices = []; }

  // ---- 载入: 每节车按材质拼成一个个网格 ----
  async load(map) {
    if (map?.base) this.cover = await fetch(`${map.base}/train.json`).then(r => r.ok ? r.json() : null).catch(() => null); this.map = map || this.map; if (this.solid) this.bodies(true);
    const world = this.world, lib = this.doors; if (!world || !lib) return; this.meshes = [];
    const make = async (owner, parts) => {
      const bins = new Map(); await Promise.all(parts.map(async p => { const g = await lib.geometry(p.m); if (!g) return; world.useTextures?.('train:' + p.m, p.m); const names = world.meta.meshes[p.m].mats || []; for (const s of g.groups) { const n = names[s.materialIndex] ?? names[0] ?? ''; let b = bins.get(n); if (!b) bins.set(n, b = []); b.push({ g, s, p }); } }));
      for (const [name, list] of bins) { const mat = world.material(name); if (!mat?.visible) continue; const mesh = new THREE.Mesh(merge(list), plainOf(mat)); mesh.receiveShadow = true; mesh.castShadow = this.state === 'stop' && !mat.transparent; owner.group.add(mesh); if (!mat.transparent) this.meshes.push(mesh); }
    };
    for (const o of [...this.cars, ...this.leaves]) if (o.door) await make(o, o.door.parts);
    for (const l of this.leaves) l.group.position.copy(l.at).addScaledVector(l.slide, this.open); this.root.updateMatrixWorld(true); this.ready = true; world.shadowDirty = true;
  }
}
const inQuad = (H, x, z) => { let c = false; for (let i = 0, j = 3; i < 4; j = i++) if ((H[i][1] > z) !== (H[j][1] > z) && x < (H[j][0] - H[i][0]) * (z - H[i][1]) / (H[j][1] - H[i][1]) + H[i][0]) c = !c; return c; };
// 几个网格里的同一种材质拼成一个
function merge(list) {
  let nv = 0, ni = 0, color = false; const maps = list.map(({ g, s }) => { const I = g.index.array, m = new Map(); for (let k = s.start; k < s.start + s.count; k++) if (!m.has(I[k])) m.set(I[k], nv + m.size); nv += m.size; ni += s.count; color ||= !!g.attributes.color; return m; });
  const pos = new Float32Array(nv * 3), nrm = new Int8Array(nv * 4), uv = new Float32Array(nv * 2), col = color ? new Uint8Array(nv * 4).fill(255) : null, idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni); let at = 0;
  list.forEach(({ g, s, p }, n) => {
    const A = g.attributes, I = g.index.array, M = maps[n]; _m.compose(_p.set(...p.t), _q.set(...p.q), _v.set(...p.s)); const N = new THREE.Matrix3().getNormalMatrix(_m), flip = _m.determinant() < 0;
    for (const [i, o] of M) { _v.fromBufferAttribute(A.position, i).applyMatrix4(_m); pos.set([_v.x, _v.y, _v.z], o * 3); _v.set(A.normal.getX(i), A.normal.getY(i), A.normal.getZ(i)).applyMatrix3(N).normalize(); nrm.set([_v.x * 127, _v.y * 127, _v.z * 127, 0], o * 4); uv[o * 2] = A.uv.getX(i); uv[o * 2 + 1] = A.uv.getY(i); if (col && A.color) col.set([A.color.getX(i) * 255, A.color.getY(i) * 255, A.color.getZ(i) * 255, A.color.getW(i) * 255], o * 4); }
    for (let k = 0; k < s.count; k += 3) { idx[at] = M.get(I[s.start + k]); idx[at + (flip ? 2 : 1)] = M.get(I[s.start + k + 1]); idx[at + (flip ? 1 : 2)] = M.get(I[s.start + k + 2]); at += 3; }
  });
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nrm, 4, true)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); if (col) g.setAttribute('color', new THREE.BufferAttribute(col, 4, true)); g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeBoundingSphere(); return g;
}
