// throwphysics.js - 飞出去的手雷: 离线端是 Unity 刚体 (PhysX) + 胶囊碰撞体, 这里照同样的参数自己积分。
// 参数全部来自离线端: 刚体质量 / 阻力 / 转动阻力、胶囊尺寸 (throwablesPhys.js BODY)、碰撞材质的摩擦和弹性 (SURFACE)、PhysicsManager: 重力 9.81、每步 1/60 秒、
// 弹起的门槛 2 米/秒、最大转速 7 弧度/秒 (所以手雷贴地快不起来: 滚动线速度顶多 0.25 米/秒, 剩下的靠摩擦刹住)。碰到玻璃 (材质 10) 且够快: 穿过去、速度不变 (0x2a40480)。
// 和 PhysX 不同的地方: 接触面用射线找 (沿运动方向 + 正下方 + 记住的面), 只看胶囊两头的球; 小物件的棱角碰不到。
// 坐标: 世界 Y 朝上, 米。world.cast(o, d, len, skip) → {t, n, mat, id} | null, d 单位向量, n 朝外的法线, mat = 离线端材质号, id 用来跳过
import { coverDistance } from './flight.js';
import { SURFACE } from './throwablesPhys.js';

export const PHYS = { step: 1 / 60, g: 9.81, bounce: 2, spin: 7, contact: .01, still: 45, glass: 10, glassSpeed2: .5, thud2: .2, thudEvery: .5 };
// 离线端材质号 → 场景碰撞体上挂的物理材质。场景里逐个碰撞体的 PhysicMaterial 没有导出, 按表面种类归 (推断)
const SURF = { 4: 'metal', 7: 'metal', 12: 'metal', 16: 'metal', 17: 'metal', 27: 'wood', 28: 'wood', 10: 'glass', 11: 'glass', 35: 'glass', 20: 'plastic', 29: 'plastic', 13: 'soil', 14: 'soil', 15: 'soil', 18: 'soil', 22: 'soil', 23: 'soil' }, WATER = new Set([25, 26, 33]);
export const surfaceOf = mat => SURFACE[SURF[mat] || 'concrete'];
// Unity 的合并方式: 两边不一样时取优先级高的 平均 0 < 取小 2 < 相乘 1 < 取大 3
const RANK = { 0: 0, 2: 1, 1: 2, 3: 3 };
export function combine(a, b, ka, kb) { const m = RANK[ka] > RANK[kb] ? ka : kb; return m === 0 ? (a + b) / 2 : m === 1 ? a * b : m === 2 ? Math.min(a, b) : Math.max(a, b); }
export function pair(own, mat) { const a = SURFACE[own] || SURFACE.metal, b = surfaceOf(mat); return { mu: combine(a.friction, b.friction, a.fc, b.fc), e: combine(a.bounce, b.bounce, a.bc, b.bc) }; }

const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z, cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }), len = a => Math.hypot(a.x, a.y, a.z);
const add = (a, b, k) => { a.x += b.x * k; a.y += b.y * k; a.z += b.z * k; }, at = (o, d, t) => ({ x: o.x + d.x * t, y: o.y + d.y * t, z: o.z + d.z * t });

export class GrenadeBody {
  constructor({ body, position, velocity, axis = { x: 0, y: 1, z: 0 }, spin = { x: 0, y: 0, z: 0 } }) {
    this.b = body; this.p = { ...position }; this.v = { ...velocity }; const l = len(axis) || 1; this.a = { x: axis.x / l, y: axis.y / l, z: axis.z / l }; this.w = { ...spin };
    this.q = { x: 0, y: 0, z: 0, w: 1 }; this.r = body.radius; this.h = Math.max(0, body.height / 2 - body.radius); this.reach = this.r + this.h;
    this.im = 1 / body.mass; this.ia = 1 / (.5 * body.mass * this.r * this.r); this.ip = 1 / (body.mass * (3 * this.r * this.r + body.height * body.height) / 12);
    this.t = 0; this.rest = 0; this.quiet = 0; this.asleep = false; this.planes = []; this.pass = new Set(); this.lastThud = -9; this.bounces = 0;
  }
  // 冲量 j 打在相对质心 r 处
  kick(r, j) { add(this.v, j, this.im); const T = cross(r, j), k = dot(T, this.a), P = this.ip, d = (this.ia - P) * k; this.w.x += T.x * P + this.a.x * d; this.w.y += T.y * P + this.a.y * d; this.w.z += T.z * P + this.a.z * d; }
  give(r, n) { const T = cross(r, n), k = dot(T, this.a), P = this.ip, d = (this.ia - P) * k, I = { x: T.x * P + this.a.x * d, y: T.y * P + this.a.y * d, z: T.z * P + this.a.z * d }; return this.im + dot(cross(I, r), n); }
  // on(hit): 第一次碰到某个面 {point, normal, mat, speed2, glass}
  update(dt, world, on) { this.rest += Math.min(dt, .25); while (this.rest >= PHYS.step - 1e-9) { this.rest -= PHYS.step; this.step(PHYS.step, world, on); } return this; }
  step(dt, world, on) {
    this.t += dt; if (this.asleep) return; const v = this.v, w = this.w, B = this.b; v.y -= PHYS.g * dt; const kv = Math.max(0, 1 - B.drag * dt), kw = Math.max(0, 1 - B.spin * dt); v.x *= kv; v.y *= kv; v.z *= kv; w.x *= kw; w.y *= kw; w.z *= kw;
    this.find(dt, world, on); this.solve(dt, on); this.turned(dt, world, on); const s = len(w); if (s > PHYS.spin) { const k = PHYS.spin / s; w.x *= k; w.y *= k; w.z *= k; }
    add(this.p, v, dt); this.turn(dt);
    if (dot(v, v) <= B.still) { if (++this.quiet > PHYS.still && this.planes.length) { this.asleep = true; v.x = v.y = v.z = w.x = w.y = w.z = 0; } } else this.quiet = 0;
  }
  turn(dt) {
    const w = this.w, s = len(w); if (s < 1e-6) return; const a = s * dt / 2, k = Math.sin(a) / s, x = w.x * k, y = w.y * k, z = w.z * k, c = Math.cos(a), Q = this.q;
    const n = { w: c * Q.w - x * Q.x - y * Q.y - z * Q.z, x: c * Q.x + x * Q.w + y * Q.z - z * Q.y, y: c * Q.y - x * Q.z + y * Q.w + z * Q.x, z: c * Q.z + x * Q.y - y * Q.x + z * Q.w }, l = Math.hypot(n.x, n.y, n.z, n.w); Q.x = n.x / l; Q.y = n.y / l; Q.z = n.z / l; Q.w = n.w / l;
    const A = this.a, u = { x, y, z }, t = cross(u, A); t.x *= 2; t.y *= 2; t.z *= 2; const e = cross(u, t); A.x += c * t.x + e.x; A.y += c * t.y + e.y; A.z += c * t.z + e.z; const m = len(A); A.x /= m; A.y /= m; A.z /= m;
  }
  // 沿 d 往前探, 够快的玻璃直接撞碎穿过去
  ahead(d, far, speed, world, on) {
    for (let k = 0; k < 4; k++) {
      const h = world.cast(this.p, d, far, this.pass); if (!h || h.breakable === false || h.mat !== PHYS.glass || speed * speed <= PHYS.glassSpeed2 || h.id === undefined) return h;
      this.pass.add(h.id); on?.({ point: at(this.p, d, h.t), normal: h.n, mat: h.mat, speed2: speed * speed, glass: true, id: h.id });
    } return null;
  }
  // 弹开 / 贴着面滑以后方向变了, 照新方向再探一次: 前面还有面就一起算, 不然在墙角、桌腿缝里会从另一面穿出去
  turned(dt, world, on) {
    const v = this.v; for (let k = 0; k < 4; k++) {
      const s = len(v); if (s * dt < 1e-4) return; const d = { x: v.x / s, y: v.y / s, z: v.z / s }, h = this.ahead(d, s * dt + this.r, s, world, on); if (!h) return;
      const l = len(h.n) || 1, n = { x: h.n.x / l, y: h.n.y / l, z: h.n.z / l }; if (dot(n, d) > 0) { n.x = -n.x; n.y = -n.y; n.z = -n.z; }
      const q = at(this.p, d, h.t), room = Math.max(0, dot(this.p, n) - dot(q, n) - this.r), low = -room / dt; if (dot(v, n) >= low - 1e-6) return;   // 这一步碰不到
      if (k < 2 && !this.planes.some(e => dot(e.n, n) > .995 && Math.abs(dot(e.q, n) - dot(q, n)) < .02)) { this.planes.push({ q, n, mat: h.mat, id: h.id, seen: false, ...pair(this.b.mat, h.mat) }); this.solve(dt, on); }
      const un = dot(v, n); if (un < low) add(v, n, low - un);   // 还是要撞进去: 朝里的速度去掉
      if (k === 3) v.x = v.y = v.z = 0;
    }
  }
  find(dt, world, on) {
    const out = [], put = (h, o, d) => { if (!h) return; const n = h.n, l = len(n) || 1, q = at(o, d, h.t), m = { x: n.x / l, y: n.y / l, z: n.z / l }; if (dot(m, d) > 0) { m.x = -m.x; m.y = -m.y; m.z = -m.z; } if (out.some(e => dot(e.n, m) > .995 && Math.abs(dot(e.q, m) - dot(q, m)) < .02)) return; const old = this.planes.find(e => e.id === h.id && dot(e.n, m) > .9); out.push({ q, n: m, mat: h.mat, id: h.id, seen: old?.seen || false, ...pair(this.b.mat, h.mat) }); };
    const speed = len(this.v), far = speed * dt + this.reach;
    if (speed > .05) {
      const d = { x: this.v.x / speed, y: this.v.y / speed, z: this.v.z / speed };
      put(this.ahead(d, far, speed, world, on), this.p, d);
    }
    const down = { x: 0, y: -1, z: 0 }, near = this.reach + .06; put(world.cast(this.p, down, near, this.pass), this.p, down);
    for (const e of this.planes) if (e.n.y < .9) { const d = { x: -e.n.x, y: -e.n.y, z: -e.n.z }; put(world.cast(this.p, d, near, this.pass), this.p, d); }
    this.planes = out;
  }
  solve(dt, on) {
    if (!this.planes.length) return; const C = [];
    for (const e of this.planes) for (const s of this.h > 1e-4 ? [1, -1] : [0]) {
      const c = at(this.p, this.a, s * this.h), gap = dot(c, e.n) - dot(e.q, e.n) - this.r, r = { x: c.x - e.n.x * this.r - this.p.x, y: c.y - e.n.y * this.r - this.p.y, z: c.z - e.n.z * this.r - this.p.z }, u = this.rel(r), un = dot(u, e.n);
      if (gap > PHYS.contact && gap + un * dt > 0) continue; C.push({ e, r, gap, jn: 0, jt: 0, aim: un < -PHYS.bounce ? -e.e * un : 0, m: 1 / this.give(r, e.n), un, u });
      if (!e.seen && un < -.05) { e.seen = true; const s2 = dot(u, u); if (s2 >= PHYS.thud2) { this.bounces++; on?.({ point: at(this.p, r, 1), normal: e.n, mat: e.mat, speed2: s2, id: e.id, thud: this.t - this.lastThud >= PHYS.thudEvery }); if (this.t - this.lastThud >= PHYS.thudEvery) this.lastThud = this.t; } }
    }
    for (let i = 0; i < 8; i++) for (const c of C) {
      const n = c.e.n, want = c.aim > 0 ? c.aim : c.gap > 0 ? -c.gap / dt : Math.min(1.5, -.2 * (c.gap + .002 < 0 ? c.gap + .002 : 0) / dt); let u = this.rel(c.r), j = (want - dot(u, n)) * c.m; const old = c.jn; c.jn = Math.max(0, old + j); j = c.jn - old; if (j) this.kick(c.r, { x: n.x * j, y: n.y * j, z: n.z * j });
      u = this.rel(c.r); const un = dot(u, n), t = { x: u.x - n.x * un, y: u.y - n.y * un, z: u.z - n.z * un }, s = len(t); if (s < 1e-6) continue; t.x /= s; t.y /= s; t.z /= s;
      const f = Math.min(s / this.give(c.r, t), Math.max(0, c.e.mu * c.jn - c.jt)); if (f > 0) { c.jt += f; this.kick(c.r, { x: -t.x * f, y: -t.y * f, z: -t.z * f }); }
    }
  }
  rel(r) { const c = cross(this.w, r); return { x: this.v.x + c.x, y: this.v.y + c.y, z: this.v.z + c.z }; }
}

// 真地图: 子弹用的碰撞包 (BallisticCollider) + 门板 + 地形。铁丝网 / 格栅子弹能过, 手雷过不去, 所以不跳
export function mapWorld(map) {
  const cast = (o, d, limit, pass) => {
    const shot = { eft: true, passed: pass, coverHit: null }, t = coverDistance(o, d, map, limit, shot); if (!(t <= limit)) return null; const h = shot.coverHit;
    if (!h) {
      const x = o.x + d.x * t, z = o.z + d.z * t, y = o.y + d.y * t, H = map.terrainHeight?.(x, z); if (Number.isFinite(H) && Math.abs(H - y) < .15) { const e = .25, n = { x: map.terrainHeight(x - e, z) - map.terrainHeight(x + e, z), y: 2 * e, z: map.terrainHeight(x, z - e) - map.terrainHeight(x, z + e) }, l = Math.hypot(n.x, n.y, n.z); return { t, n: { x: n.x / l, y: n.y / l, z: n.z / l }, mat: 22, id: 'terrain' }; }
      return { t, n: { x: -d.x, y: -d.y, z: -d.z }, mat: 5, id: 'edge' };
    }
    const W = h.world || map.shotCover, i = h.index ?? h.instance, mat = W.material?.[i] ?? 5; if (WATER.has(mat)) { const p = new Set(pass || []); if (p.has(h.instance)) return null; p.add(h.instance); return cast(o, d, limit, p); }
    let n = h.normal; if (!n) { const u = Math.abs(d.y) < .9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }, a = cross(d, u), la = len(a); a.x /= la; a.y /= la; a.z /= la; const b = cross(d, a), q = s => { const k = { x: o.x + s.x * .01, y: o.y + s.y * .01, z: o.z + s.z * .01 }, g = { eft: true, passed: pass, coverHit: null }, tt = coverDistance(k, d, map, t + .1, g); return tt <= t + .1 ? at(k, d, tt) : null; }, p1 = q(a), p2 = q(b), p0 = at(o, d, t); if (p1 && p2) { n = cross({ x: p1.x - p0.x, y: p1.y - p0.y, z: p1.z - p0.z }, { x: p2.x - p0.x, y: p2.y - p0.y, z: p2.z - p0.z }); const l = len(n); n = l > 1e-9 ? { x: n.x / l, y: n.y / l, z: n.z / l } : null; } }
    const breakable = map.world?.cells?.windows ? !h.world && !!W.breakablePanes?.has(i) : undefined;
    return { t, n: n || { x: -d.x, y: -d.y, z: -d.z }, mat:breakable ? PHYS.glass : mat, breakable, id: h.instance, cover: { level: W.penLevel?.[i], chance: W.penChance?.[i] } };
  };
  return { cast };
}
