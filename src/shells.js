// shells.js - 抛弹壳, 照 PC 离线端 (ShellExtractionData / BouncingObject, 出处见 analysis/impacts/README.md 第二节)
//   抛出: 壳的朝向 × 力 × 3; 飞行: 抛物线按 0.15 s 一步投射, 一共最多 20 次, 碰到后方向 = 归一(入射 + 2 × 法线 + 随机 × .15)、速度 × .8; 3 秒后消失
//   转: 每秒 转速 × 100°, 每次弹起重掷 ±(.1–.2) × 速度²; 落地声按 口径组 (弹药预制体 _caliber) × 地面材质, 两声至少隔 3 帧
//   (本作多留一会儿: 原版 3 秒正好还在弹就回收; 这里 3 秒后不再弹得那么高、落稳平躺, 再留 6 秒)
//   时机: 手部动画的 ShellEject 事件 (fpanim.json); 栓动 / 泵动在拉枪机时, 撅把 / 转轮在换弹倒壳时
// 一种弹壳一次绘制 (InstancedMesh), 顶点色 (从原版贴图采), 不用贴图; 光照和地图同一套。
import * as THREE from '../lib/three.module.js';
import { probe } from './impacts.js';
import { ITEMS } from './items.js';

export const SHELL = { speed: 3, step: .15, casts: 20, keep: .8, jitter: .15, radius: .001, life: 3, lie: 6, jamLife: 1, settle: .3, spin: [.1, .2], spinRate: 100 * Math.PI / 180, g: 9.81, max: 96, far: 20, gap: 3 / 60, plastic: .6, view: .25 };
// 地面材质 → 落地声 (0xa2ef60 的跳转表: 混凝土 / 沥青, 金属, 木, 土 / 草 / 碎石, 其余 = 塑料 × .6; 水洼没有声音)
const GROUND = { Concrete: [0, 1, 5, 21, 24, 31, 11, 10], Metal: [4, 7, 12, 16, 17, 37], Wood: [27, 28], Soil: [13, 14, 15, 18, 19, 22, 23, 38], none: [25, 26, 33] }, BY = {}; for (const [k, l] of Object.entries(GROUND)) for (const m of l) BY[m] = k;
export const groundOf = mat => BY[mat] || 'Plastic';
const mix = (r, rnd) => r[0] + rnd() * (r[1] - r[0]), ball = (o, s, rnd) => { do o.set(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1); while (o.lengthSq() > 1); return o.multiplyScalar(s); };
// 抛出参数 → 枪模系 (+X 前 +Y 上 +Z 右) 的速度、壳自己的转速 (弧度/秒)。整发退出 (set 3) 的力在抛壳口自己的轴上 (Y = 后, Z = 上), 其余在竖起来的壳的轴上 (Y = 上, Z = 前)
export function throwOf(set, q, live = false, rnd = Math.random) {
  const [fx, fy, fz, rx, ry, rz] = set, f = [fx, fy, fz].map(r => mix(r, rnd)), v = (live ? new THREE.Vector3(-f[1], f[2], f[0]) : new THREE.Vector3(f[2], f[1], f[0])).multiplyScalar(SHELL.speed); if (q) v.applyQuaternion(q);
  return { v, w: new THREE.Vector3(-mix(rz, rnd), -mix(ry, rnd), -mix(rx, rnd)).multiplyScalar(SHELL.spinRate) };   // 左手系 → 右手系: 轴对调、方向反过来
}
// 一段抛物线: 每 0.15 秒投射一次, 返回 {t 时长, hit | null}; s.casts 用完就停在那
export function flightOf(map, s) {
  let t = 0; const o = s.p.clone(), q = new THREE.Vector3(), d = new THREE.Vector3();
  while (s.casts > 0) {
    s.casts--; t += SHELL.step; q.copy(s.v).multiplyScalar(t).add(s.p); q.y -= .5 * SHELL.g * t * t; d.copy(q).sub(o); const len = d.length(); if (len < 1e-7) continue; d.divideScalar(len);
    const h = probe(map, o, d, len); if (h) return { t: t - (1 - h.t / len) * SHELL.step, hit: h, d: d.clone(), at: o.clone().addScaledVector(d, h.t).addScaledVector(h.n, SHELL.radius) };
    o.copy(q);
  }
  return { t, hit: null, at: o };
}
export function bounce(s, f, rnd = Math.random) {
  const e = new THREE.Vector3(s.v.x, s.v.y - SHELL.g * f.t, s.v.z), sp = e.length(), n = f.hit.n; s.p.copy(f.at); s.v.copy(f.d); s.v.x += 2 * n.x; s.v.y += 2 * n.y; s.v.z += 2 * n.z; s.v.add(ball(e, SHELL.jitter, rnd)).normalize().multiplyScalar(sp * (s.calm ? SHELL.settle : SHELL.keep));
  const w = () => (rnd() < .5 ? -1 : 1) * mix(SHELL.spin, rnd) * sp * sp * SHELL.spinRate; s.w.set(0, w(), w()); return sp;
}
export function parseShells(buf) {
  const v = new DataView(buf), n = v.getUint32(4, true), ni = v.getUint32(8, true); let o = 16; const position = new Float32Array(buf, o, n * 3); o += n * 12; const normal = new Int8Array(buf, o, n * 4); o += n * 4; const color = new Uint8Array(buf, o, n * 4); o += n * 4; return { position, normal, color, index: new Uint16Array(buf, o, ni) };
}
// 一条动作路线里的抛壳时刻 [秒, 正在播的片段开始算]; loops: 循环步 (逐发装填) 播几圈
export function ejectTimes(steps, loops = 1) {
  const out = []; let t = 0;
  for (const s of steps || []) { const sp = s.sp || s.speed || 1, at = s.at || 0, once = Math.max(0, ((s.until ?? at) - at) / sp); for (const [ct, name] of s.ev || []) if (name === 'ShellEject' && ct >= at - 1e-3 && (s.until === undefined || ct <= s.until + 1e-3)) out.push(t + (ct - at) / sp); t += s.loop ? once * loops : once; }
  return out;
}

// 金属壳的反光: 原版是金属度贴图 + 环境反射。这里按反射方向取天 / 地两色 (亮度跟着这一点受的光), 加一道窄高光; 塑料壳 (霰弹) 只留一点
function shiny(M, metal) {
  const old = M.onBeforeCompile, key = M.customProgramCacheKey.bind(M);
  M.onBeforeCompile = (s, r) => { old?.(s, r); s.fragmentShader = s.fragmentShader.replace('#include <aomap_fragment>', `
{ vec3 sN = normalize( normal ), sV = normalize( vViewPosition ), sR = reflect( - sV, sN ); float sY = ( vec4( sR, 0.0 ) * viewMatrix ).y, sF = pow( 1.0 - max( dot( sN, sV ), 0.0 ), 3.0 );
  vec3 sL = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse; float sB = dot( sL, vec3( 0.333 ) ) / max( dot( diffuseColor.rgb, vec3( 0.333 ) ), 0.05 );
  vec3 sC = diffuseColor.rgb / max( max( diffuseColor.r, max( diffuseColor.g, diffuseColor.b ) ), 0.05 );
  reflectedLight.indirectDiffuse += mix( ${metal ? 'sC * vec3( 0.92, 0.74, 0.42 )' : 'sC'}, vec3( 1.0 ), 0.06 + 0.5 * sF ) * sB * ${metal ? '0.42' : '0.08'} * ( 0.15 + 0.6 * smoothstep( -0.15, 0.35, sY ) + 1.1 * smoothstep( 0.78, 0.96, sY ) ); }
#include <aomap_fragment>`); };
  M.customProgramCacheKey = () => key() + '|sdc-shell' + (metal ? 1 : 0); return M;
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1), _e = new THREE.Vector3(), _y = new THREE.Vector3(0, 1, 0);
export class Shells {
  constructor(effects) { this.fx = effects; this.list = []; this.wait = []; this.kinds = new Map(); this.stats = { made: 0, rays: 0, sounds: 0 }; }
  setup(data) {
    this.data = data.shells; this.bin = parseShells(data.bin);
    // 世界里的一份吃地图光照; 刚抛出来的 0.25 秒画在手臂那个场景里 (和枪互相遮挡, 看得到从抛壳口出来), 用手臂场景自己的灯
    const make = (view, metal) => { const M = shiny(new THREE.MeshLambertMaterial({ vertexColors: true }), metal); M.name = 'shells'; M.userData.sdcReactive = .8; if (!view) this.fx.raid?.map?.bakedLighting?.apply(M); return M; };   // sdcReactive: 时间超分 (temporal.js), 实例矩阵没有上一帧, 按反应遮罩处理
    this.materials = [make(0, 0), make(0, 1), make(1, 0), make(1, 1)]; this.hull = new Set(Object.values(this.data.ammo).filter(k => k[1] === 1).map(k => k[0])); this.viewKinds = new Map();
    const one = [...this.hull][0] ?? 0, two = Object.values(this.data.ammo).find(k => k[1] !== 1)?.[0] ?? 0; for (const i of [one, two]) { this.kind(i); this.kind(i, true); }   // 先放进场景, 载入时的预编译能带上
    // 没导出壳的弹药 (只有 7.62x39 MAI AP) 用同口径别的
    this.type = {}; this.byCal = {}; for (const d of Object.values(ITEMS)) if (d.cat === 'ammo') { this.type[d.id] = d.type; const k = this.data.ammo[d.id]; if (k) this.byCal[d.type] ||= k; }
  }
  kind(i, view = false) {
    const K = view ? this.viewKinds : this.kinds; let k = K.get(i); if (k) return k; const V = this.fx.raid?.vmScene; if (view && !V) return null; const metal = !this.hull.has(i), g = (view && this.kinds.get(i) || !view && this.viewKinds.get(i))?.geometry || this.shape(i, metal);
    const m = new THREE.InstancedMesh(g, this.materials[(view ? 2 : 0) + (metal ? 1 : 0)], view ? 8 : SHELL.max); m.count = 0; m.visible = false; m.frustumCulled = false; m.castShadow = false; m.receiveShadow = !view; m.name = 'shells'; (view ? V : this.fx.scene).add(m); K.set(i, m); return m;
  }
  shape(i, metal) {
    const [vs, vn, is, inn] = this.data.meshes[i], B = this.bin, g = new THREE.BufferGeometry(), gain = metal ? 1.9 : 1.2, c = new Float32Array(vn * 3);
    g.setAttribute('position', new THREE.BufferAttribute(B.position.slice(vs * 3, (vs + vn) * 3), 3)); g.setAttribute('normal', new THREE.BufferAttribute(B.normal.slice(vs * 4, (vs + vn) * 4), 4, true));
    for (let j = 0; j < vn; j++) for (let q = 0; q < 3; q++) { const s = B.color[(vs + j) * 4 + q] / 255; c[j * 3 + q] = Math.min(.8, gain * (s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4)); }   // 金属壳的底色贴图很暗 (亮度靠反射), 提亮
    const E = [0, 0, 0]; for (let j = vs; j < vs + vn; j++) for (let q = 0; q < 3; q++) E[q] = Math.max(E[q], Math.abs(B.position[j * 3 + q])); const L = E.indexOf(Math.max(...E)); (this.long ||= [])[i] = new THREE.Vector3().setComponent(L, 1); (this.radius ||= [])[i] = Math.max(...E.filter((_, q) => q !== L));   // 长轴和半径, 落稳时放平用
    g.setAttribute('color', new THREE.BufferAttribute(c, 3)); g.setIndex(new THREE.BufferAttribute(B.index.slice(is, is + inn), 1)); return g;
  }
  // key: 枪物品 key; ammo: 弹药模板 id; set: 0 正常 1 哑火 2 卡壳 3 退整发; n: 第几个抛壳口 (撅把 / 转轮有几个)
  eject(owner, key, ammo, { set = 0, port = 0, life = SHELL.life } = {}) {
    const G = this.data?.guns[key]; if (!G?.port.length) return null; const k = this.data.ammo[ammo] || this.byCal[this.type[ammo]]; if (!k) return null;
    const M = this.fx.frame(owner, new THREE.Matrix4()); if (!M) return null; const [pos, q] = G.port[port % G.port.length], Q = new THREE.Quaternion(...q), t = throwOf(G.set[set], Q, set === 3), p = _v.set(...pos).applyMatrix4(M).clone(), R = new THREE.Quaternion().setFromRotationMatrix(_m.extractRotation(M));
    if (owner === 'view') this.fx.toWorld(p); if (p.distanceTo(this.fx.raid.camera.position) > SHELL.far) return null;
    const s = { p, v: t.v.applyQuaternion(R), w: t.w, q: R.multiply(Q), kind: k[0], cal: k[1], t: 0, age: 0, life, casts: SHELL.casts, last: -1, view: owner === 'view' }; s.f = flightOf(this.fx.raid.map, s); this.list.push(s); if (this.list.length > SHELL.max) this.list.shift(); this.stats.made++; this.kind(k[0]); if (s.view) this.kind(k[0], true); return s;
  }
  later(t, owner, key, ammo, opt) { this.wait.push({ t, owner, key, ammo, opt }); }
  // 开了一枪: 按这把枪的开火 / 拉栓动作里 ShellEject 的时刻抛。delay: 拉栓动作从开火后多久开始
  shot(owner, key, ammo, gun, { rate = 0, cycle = null } = {}) {
    if (!this.data?.guns[key]) return; const f = gun?.actions?.fire, t = ejectTimes(f?.steps);
    if (t.length) { const len = f.secs || 1, k = rate > 0 && len > 60 / rate ? 60 / rate / len : 1; this.later(cycle && t[0] < cycle[0] ? cycle[0] + (cycle[1] - cycle[0]) * .3 : t[0] * k, owner, key, ammo); }
    else if (cycle) this.later(cycle[0] + (cycle[1] - cycle[0]) * .3, owner, key, ammo);   // 栓动: 片段里没有导出时刻, 用拉枪机那一下 (guncues 的 pull 0.23 之后)
    // 撅把 / 转轮: 开火不抛, 换弹时倒 (reload)
  }
  reload(owner, key, spent, steps, total) {   // spent: 膛里剩的空壳 (弹药模板 id 数组)
    if (!spent?.length) return; const t = ejectTimes(steps)[0] ?? total * .12; spent.forEach((a, i) => this.later(t, owner, key, a, { port: i }));
  }
  tick(dt) {
    if (!this.data || !(dt > 0)) return; const map = this.fx.raid.map;
    for (let i = this.wait.length - 1; i >= 0; i--) { const w = this.wait[i]; if ((w.t -= dt) <= 0) { this.wait.splice(i, 1); this.eject(w.owner, w.key, w.ammo, w.opt); } }
    for (let i = this.list.length - 1; i >= 0; i--) {
      const s = this.list[i]; s.age += dt; if (s.age >= (s.life < SHELL.life ? s.life : s.life + SHELL.lie)) { this.list.splice(i, 1); continue; } if (s.rest) continue; s.t += dt;
      if (!s.calm && s.age >= SHELL.life) { s.calm = true; if (s.casts < 12 && !s.f.hit) { s.p.addScaledVector(s.v, s.t); s.p.y -= .5 * SHELL.g * s.t * s.t; s.v.y -= SHELL.g * s.t; s.t = 0; s.casts = 24; s.f = flightOf(map, s); } else s.casts = Math.max(s.casts, 24); }
      for (let n = 0; n < 20 && s.t >= s.f.t; n++) {
        if (!s.f.hit) { if (!s.calm && s.life >= SHELL.life) { s.p.addScaledVector(s.v, s.f.t); s.p.y -= .5 * SHELL.g * s.f.t * s.f.t; s.v.y -= SHELL.g * s.f.t; s.t -= s.f.t; s.calm = true; s.casts = 24; s.f = flightOf(map, s); continue; } s.p.copy(s.f.at); s.rest = true; break; } const left = s.t - s.f.t, h = s.f.hit, sp = bounce(s, s.f); s.t = left;
        if (s.age - s.last >= SHELL.gap || s.last < 0) { s.last = s.age; if (sp > .3) this.sound(s, h.mat); }
        if (s.calm && h.n.y > .5 && sp < 1.6) { this.lie(s, h.n); break; } if (s.casts <= 0) { if (s.life < SHELL.life) { s.rest = true; break; } s.calm = true; s.casts = 24; } s.f = flightOf(map, s);
      }
      if (!s.rest) { const a = s.w.length() * dt; if (a > 1e-5) s.q.multiply(_q.setFromAxisAngle(_e.copy(s.w).normalize(), a)); }
    }
  }
  // 落稳: 壳的长轴放平, 贴着地面
  lie(s, n) { s.rest = true; const a = Math.random() * 6.2832; _e.set(n.x, n.y, n.z); _v.set(Math.cos(a), 0, Math.sin(a)).cross(_e).normalize(); s.q.setFromUnitVectors(this.long?.[s.kind] || _y, _v); s.p.addScaledVector(_e, (this.radius?.[s.kind] || .005) - SHELL.radius); }
  sound(s, mat) { const g = groundOf(mat); if (g === 'none') return; this.stats.sounds++; this.fx.raid.audio?.shell?.(s.cal + g, s.p, this.fx.raid.player, g === 'Plastic' ? SHELL.plastic : 1); }
  draw() {
    if (!this.data) return; const all = [...this.kinds.values(), ...this.viewKinds.values()], R = this.fx.raid; for (const m of all) m.count = 0;
    const k = Math.tan(R.vmCamera?.fov * Math.PI / 360) / Math.tan(R.camera.fov * Math.PI / 360), Q = R.camera.quaternion, eye = R.camera.position;
    for (const s of this.list) { const near = s.view && s.age < SHELL.view && R.vm?.visible, m = near && this.viewKinds.get(s.kind) || this.kinds.get(s.kind); if (m.count >= m.instanceMatrix.count) continue; const t = s.rest ? 0 : s.t; _v.copy(s.v).multiplyScalar(t).add(s.p); _v.y -= .5 * SHELL.g * t * t;
      if (near) { _v.sub(eye); if (Math.abs(k - 1) > 1e-3) { _v.applyQuaternion(_q.copy(Q).invert()); _v.x *= k; _v.y *= k; _v.applyQuaternion(Q); } }   // 手臂场景的坐标 = 世界 − 镜头, 两边视场角不同时换算 (shoteffects.toWorld 反过来)
      m.setMatrixAt(m.count++, _m.compose(_v, s.q, _one)); }
    for (const m of all) { m.visible = m.count > 0; if (m.visible) { m.instanceMatrix.clearUpdateRanges(); m.instanceMatrix.addUpdateRange(0, m.count * 16); m.instanceMatrix.needsUpdate = true; } }
  }
  dispose() { for (const K of [this.kinds, this.viewKinds || new Map()]) { for (const m of K.values()) { m.parent?.remove(m); m.geometry.dispose(); m.dispose(); } K.clear(); } this.materials?.forEach(m => m.dispose()); this.data = null; this.list.length = this.wait.length = 0; }
}
