// impacts.js - 弹着点: 按碰撞面材质出碎屑 / 尘土 / 火星 / 弹孔 / 声音, 照 PC 离线端 (Effects.EffectsArray)
// 数据 assets/weapons/offline/impactfx.json + fx/{impact,decal,decal_n}.png (tools/export_impact_fx.py), 规则出处见 analysis/impacts/README.md:
//   材质 → 效果查表, 查不到的什么都不出; 粒子方向按 RandomType; 打穿的出口也出粒子和弹孔但没有声音; 音量随弹速; 同一批里 2.5 cm 内只出一次
// 粒子: 一次绘制。出生时写一次实例, 之后的位置 / 大小 / 颜色全在顶点着色器里按时间算 (匀减速 + 重力 + 落地弹一下), 不用每帧更新。
// 弹孔: 一次绘制的方片网格, 用地图同一套光照 (Lambert + bakedLighting.apply); 门上的跟着门转。
import * as THREE from '../lib/three.module.js';
import { coverDistance } from './flight.js';
import { TONE, toneU } from './shoteffects.js';
import { exposureUniform } from './lightingpipe.js';
import { settings, MOBILE } from './settings.js';

export const IMPACT = { shift: .015, same: .025, speed: [64, 192], grid: 1024, puffs: 2, near: 60, ambient: .18, decals: 200, doorDecals: 60, soil: 22, water: [25, 26, 33],
  body: 2, armor: 32, helmet: 34, visor: 35, ricochet: 36 };
const UP = new THREE.Vector3(0, 1, 0), TAU = Math.PI * 2, STEPS = 32, HEAD = 5, WIDE = HEAD + STEPS * 2;
const sphere = (o, rnd) => { do o.set(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1); while (o.lengthSq() > 1 || o.lengthSq() < 1e-6); return o; };

// 音量: clamp01((弹速 − 64) / 192), 碎片再 × 0.5 / 碎片编号 (0x19c3c70)
export const impactGain = (speed, frag = 0) => Math.max(0, Math.min(1, (speed - IMPACT.speed[0]) / IMPACT.speed[1])) * (frag > 0 ? .5 / frag : 1);
// 个数: MinCount + 随机整数 % range (range < 1 时只有 MinCount)
export const partCount = (min, range, rnd = Math.random) => range >= 1 ? min + Math.floor(rnd() * range) : min;
// RandomType 0–5 → 方向 (随机向量表 0x2bd5db0, 类型表 0x3cc1690)。原版不归一, 直接乘速度
export function partDir(type, n, scale, rnd = Math.random, o = new THREE.Vector3()) {
  const up = () => { sphere(o, rnd); o.y = Math.abs(o.y) + .3; return o.normalize(); };
  if (type === 0) o.copy(n);
  else if (type === 1) sphere(o, rnd).normalize().add(n);
  else if (type === 2) up();
  else if (type === 3) { const a = rnd() * TAU; o.set(Math.cos(a), 0, Math.sin(a)); }
  else if (type === 4) up().add(n).normalize();
  else { const p = (rnd() * 2 - 1) * Math.PI / 3, y = rnd() * TAU; o.set(Math.sin(p) * Math.sin(y), Math.cos(p), Math.sin(p) * Math.cos(y)); }
  if (scale) { o.x *= scale[0]; o.y *= scale[1]; o.z *= scale[2]; }
  return o;
}
// 烟团填充率: 活着的烟一共能盖几层全屏 (按 3D 画面的像素算, 分辨率低自然更省)。手机四档 省电 / 流畅 / 均衡 / 画质, 电脑四档 低 / 中 / 高 / 极致; 自定义按模型细节那一档
export const PUFF_LAYERS = { phone: [1, 1.5, 2.5, 4], pc: [4, 8, 16, 32] };
export const paneBudget = (s = settings, phone = MOBILE) => phone
  ? [5, 7, 9, 12][Math.max(0,Math.min(3,s.quality < 4 ? s.quality : s.lodDetail ?? 2))] : Infinity;
export const puffBudget = (s = settings, phone = MOBILE) => PUFF_LAYERS[phone ? 'phone' : 'pc'][Math.max(0, Math.min(3, s.quality < 4 ? s.quality : s.lodDetail ?? 2))];
// 一团占屏幕的几分之几: 直径 size (寿命里平均八成大, 贴图圆形约占方片六成)
export const cover = (size, dist, cam) => { const h = 2 * Math.max(.3, dist) * Math.tan(cam.fov * Math.PI / 360); return Math.min(1, (size * .8) ** 2 * .6 / (h * h * cam.aspect)); };
const lineAt = (k, t, c = 1) => { if (t <= k[0][0]) return k[0][c]; for (let i = 1; i < k.length; i++) if (t <= k[i][0]) return k[i - 1][c] + (k[i][c] - k[i - 1][c]) * (t - k[i - 1][0]) / (k[i][0] - k[i - 1][0] || 1); return k.at(-1)[c]; };
// 限速 (每帧收掉 drag, 按 60 帧) → 指数衰减率; 竖直: v' = −g − k·v
export const rateOf = drag => drag > 0 ? -60 * Math.log(1 - Math.min(.999, drag)) : 0;
export const fallAt = (g, k, t) => k > 1e-4 ? g * (t - (1 - Math.exp(-k * t)) / k) / k : .5 * g * t * t;
export const goAt = (k, s, t) => s * t + (1 - s) * (k > 1e-4 ? (1 - Math.exp(-k * t)) / k : t);
// 落到 floor 的时刻 (碎玻璃、火星、塑料屑: 落地弹一下就停), 到寿命还没落地 = −1
export function landTime(y, vy, g, k, s, floor, life) {
  if (!(g > 0) || !Number.isFinite(floor)) return -1; let a = 0, b = Math.min(life, .02);
  const h = t => y + vy * goAt(k, s, t) - fallAt(g, k, t) - floor; if (h(0) <= 0) return -1;
  while (h(b) > 0) { if (b >= life) return -1; a = b; b = Math.min(life, b * 1.5); }
  for (let i = 0; i < 14; i++) { const m = (a + b) / 2; if (h(m) > 0) a = m; else b = m; } return b;
}
// 每种粒子一行: 5 格常量 + 32 格 (大小, 透明, 扭曲) + 32 格颜色
export function systemTable(systems) {
  const d = new Float32Array(WIDE * systems.length * 4);
  systems.forEach((s, y) => { const put = (x, ...v) => d.set(v, (y * WIDE + x) * 4), m = s.mat || {}, n = s.tiles[0] * s.tiles[1];
    put(0, ...(s.uv || [0, 0, 1, 1])); put(1, s.tiles[0], s.tiles[1], s.tiles[2], Math.max(1, Math.round(n * (s.tiles[3] || 1)))); put(2, s.grav * 9.81, rateOf(s.drag), s.mode, s.vel); put(3, s.len, m.kind ?? 0, s.bounce, m.dist || 0); put(4, m.anim || 0, m.emis ? 1 : 0, m.dbl ? 1 : 0, 0);
    for (let i = 0; i < STEPS; i++) { const t = i / (STEPS - 1); put(HEAD + i, lineAt(s.ks, t), lineAt(s.ka, t), s.kg ? lineAt(s.kg, t) : 1, 0); put(HEAD + STEPS + i, ...(s.kc ? [1, 2, 3].map(c => lineAt(s.kc, t, c)) : [1, 1, 1]), 0); } });
  return d;
}

// blood: 只画血 (kind 4)。原版是 Legacy Shaders/Particles/Multiply 和 Multiply (Double): 画面 × lerp(1, 贴图 × 粒子色 [× 4], 透明), 材质里的 _TintColor 着色器没有用到。混合写成 2 × 源 × 画面, 源 = 一半
function material(map, noise, table, blood = false) {
  return new THREE.ShaderMaterial({ defines: blood ? { BLOOD: 1 } : {}, transparent: true, depthWrite: false, toneMapped: false, fog: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: blood ? THREE.DstColorFactor : THREE.OneFactor, blendDst: blood ? THREE.SrcColorFactor : THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    uniforms: { map: { value: map }, noise: { value: noise }, table: { value: table }, now: { value: 0 }, px: { value: 1 / 720 }, ...toneU },
    vertexShader: `attribute vec4 iA, iB, iC, iD, iE; uniform highp sampler2D table; uniform float now, px;
      varying vec2 vUv, vCell; varying vec4 vC, vR; varying vec3 vK;
      vec4 T(int x, int y) { return texelFetch(table, ivec2(x, y), 0); }
      void main() {
        float t = now - iA.w, u = t / iB.w; int y = int(iC.w + 0.5); gl_Position = vec4(2.0, 2.0, 2.0, 1.0); if (t < 0.0 || u >= 1.0) return;
        vec4 a = T(1, y), b = T(2, y), c = T(3, y);
        #ifdef BLOOD
          if (c.y != 4.0) return;
        #else
          if (c.y == 4.0) return;
        #endif
        vR = T(0, y); float f = u * ${STEPS - 1}.0, q = fract(f); int i = int(f);
        vec4 s = mix(T(${HEAD} + i, y), T(${HEAD} + min(i + 1, ${STEPS - 1}), y), q); vec3 col = mix(T(${HEAD + STEPS} + i, y), T(${HEAD + STEPS} + min(i + 1, ${STEPS - 1}), y), q).rgb;
        float w = iE.x >= 0.0 ? min(t, iE.x) : t, k = b.y, d = k > 0.0 ? exp(-k * w) : 1.0, e = k > 0.0 ? (1.0 - d) / k : w, g = k > 0.0 ? (w - e) / k : 0.5 * w * w;
        vec3 v = iB.xyz * (iE.z + (1.0 - iE.z) * d), p = iA.xyz + iB.xyz * (iE.z * w + (1.0 - iE.z) * e); v.y -= b.x * e; p.y -= b.x * g;
        if (t > w) { float h = -v.y * c.z, r = t - w, n = b.x > 0.0 ? 2.0 * h / b.x : 0.0; p.xz += v.xz * 0.8 * min(r, n); p.y = iE.y + (r < n ? h * r - 0.5 * b.x * r * r : 0.0); v = r < n ? vec3(v.x * 0.8, h - b.x * r, v.z * 0.8) : vec3(0.0); }
        vec4 mv = viewMatrix * vec4(p, 1.0); float z = max(-mv.z, 1e-3), size = iC.x * s.x, one = px * z, thin = 1.0; vec2 o = position.xy;
        if (b.z < 0.5) { float g2 = iC.y + iC.z * (t > w ? w : t); vec2 h = o * max(size, one) * 0.5; thin = min(1.0, size / one); mv.xy += vec2(h.x * cos(g2) - h.y * sin(g2), h.x * sin(g2) + h.y * cos(g2)); }
        else if (b.z < 1.5) { vec3 vv = (viewMatrix * vec4(v, 0.0)).xyz; float l = length(vv.xy), len = c.x * size + length(v) * b.w; vec2 x = l > 1e-4 ? vv.xy / l : vec2(1.0, 0.0); float wd = max(size, one); thin = min(1.0, size / one); mv.xy += x * ((o.x - 1.0) * 0.5 * max(len, wd)) + vec2(-x.y, x.x) * (o.y * 0.5 * wd); }
        else { vec2 h = o * size * 0.5; float ca = cos(iC.y), sa = sin(iC.y); mv = viewMatrix * vec4(p + vec3(h.x * ca - h.y * sa, 0.01, h.x * sa + h.y * ca), 1.0); }
        gl_Position = projectionMatrix * mv;
        if (c.y > 1.5 && c.y < 2.5) { vec4 q2 = projectionMatrix * vec4(mv.xy, mv.z + min(size * 0.5, z * 0.6), 1.0); gl_Position.z = q2.z / q2.w * gl_Position.w; }   // 烟: 深度往镜头这边挪半个身位, 不被墙切出硬边 (原版是软粒子)
        float fr = floor(mix(iE.w, u, a.z) * a.w); vCell = vec2(mod(fr, a.x), a.y - 1.0 - floor(fr / a.x)); vUv = o * 0.5 + 0.5; vK = vec3(c.y, c.w * s.z, c.y == 4.0 ? T(4, y).z : T(4, y).x);
        vC = vec4(iD.rgb * col, iD.a * s.y * thin * (c.y > 1.5 && c.y < 2.5 ? smoothstep(0.08, 0.5, z) : 1.0)); vR = vec4(vR.xy, vR.zw / a.xy);
      }`,
    fragmentShader: `uniform sampler2D map, noise; uniform float now; varying vec2 vUv, vCell; varying vec4 vC, vR; varying vec3 vK; ${TONE}
      void main() {
        vec2 u = vUv; if (vK.x > 1.5 && vK.x < 2.5) { float t = now * vK.z; u += (texture2D(noise, u + vec2(0.0, 0.96 * t)).rg + texture2D(noise, u + vec2(0.866, -0.5) * t).gb + texture2D(noise, u + vec2(-0.866, -0.5) * t * 1.03).br - 1.5) * vK.y; if (u.x < 0.0 || u.y < 0.0 || u.x > 1.0 || u.y > 1.0) discard; }
        vec4 t = texture2D(map, vR.xy + (vCell + clamp(u, 0.02, 0.98)) * vR.zw); float a = clamp(vC.a * t.a, 0.0, 1.0); if (a < 0.004) discard;
        #ifdef BLOOD
          gl_FragColor = vec4(mix(vec3(0.5), min(vC.rgb * t.rgb * (vK.z > 0.5 ? 2.0 : 0.5), 1.0), a), 1.0); return;
        #endif
        vec3 c = vC.rgb * t.rgb; float e = vK.x > 0.5 && vK.x < 2.5 ? exposure : min(exposure, 0.9);
        if (vK.x > 1.5 && vK.x < 2.5) c = vC.rgb;
        c = shotTone(vK.x > 2.5 && vK.x < 3.5 ? c * a : c, vK.x > 2.5 && vK.x < 3.5 ? exposure : e);
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
        if (vK.x > 2.5 && vK.x < 3.5) gl_FragColor.a = max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b)) * 0.7; else gl_FragColor = vec4(gl_FragColor.rgb * a, a);
      }` });
}

// 探一段直线: 碰到的面 {t, n 法线, mat 材质号, door, index} (静态碰撞包 + 门板 + 地形), 水当没有
const _n = new THREE.Vector3(), shotStub = { eft: true, coverHit: null, passed: null };
export function probe(map, o, d, len, skipWater = true) {
  shotStub.passed = null;
  for (let i = 0; i < 3; i++) {
    shotStub.coverHit = null; const t = coverDistance(o, d, map, len, shotStub); if (!(t <= len)) return null; const h = shotStub.coverHit;
    if (h) { const W = h.world || map.shotCover, k = h.index ?? h.instance, mat = W.material?.[k] ?? 5; if (skipWater && IMPACT.water.includes(mat)) { (shotStub.passed ||= new Set()).add(h.instance); continue; } return { t, instance: h.instance, n: h.normal || { x: -d.x, y: -d.y, z: -d.z }, mat, door: h.world ? W.doorIds?.[k] : map.doors?.lidOf?.get(k)?.id }; }
    const x = o.x + d.x * t, z = o.z + d.z * t, H = map.terrainHeight?.(x, z);
    if (Number.isFinite(H) && Math.abs(H - (o.y + d.y * t)) < .1) return { t, n: slope(map, x, z), mat: IMPACT.soil };
    return { t, n: { x: -d.x, y: -d.y, z: -d.z }, mat: 5 };
  }
  return null;
}
export function slope(map, x, z) { const h = map.terrainHeight, e = .25; _n.set(h.call(map, x - e, z) - h.call(map, x + e, z), 2 * e, h.call(map, x, z - e) - h.call(map, x, z + e)).normalize(); return { x: _n.x, y: _n.y, z: _n.z }; }

// ---- 弹孔 ----
// 贴在面上的弹孔 / 血迹的材质
export function holeMaterial(map, normalMap) {
  const M = new THREE.MeshLambertMaterial({ map, normalMap, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -12 }); M.name = 'bulletholes';
  // 碰撞面和看得见的面常差几厘米 (石头、树干): 深度往镜头推 4 cm, 不然弹孔埋在里面 (原版是投影到画面深度上的)
  M.onBeforeCompile = s => { s.vertexShader = s.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n{ vec4 q = projectionMatrix * vec4(mvPosition.xy, min(mvPosition.z + 0.04, -0.01), 1.0); gl_Position.z = q.z / q.w * gl_Position.w; }');
      // 原版延迟贴花往环境光缓冲写 0: 弹孔里没有环境光, 只吃太阳和灯, 所以在阴影里是黑的 (留不到两成, 免得全黑看不出形状)。工厂的光照体积本来就全是灯, 不动
      s.fragmentShader = s.fragmentShader.replace('#include <aomap_fragment>', `
if ( abs( toneMappingExposure ) > 500.0 ) {
  vec3 sdcHole = reflectedLight.indirectDiffuse * ${IMPACT.ambient.toFixed(2)};
  #ifdef SDC_LAMPS
    sdcHole = max( sdcHole, sdcTodGam( material.diffuseColor ) * sdcLampE( inverseTransformDirection( normal, viewMatrix ) ) );
  #endif
  reflectedLight.indirectDiffuse = sdcHole;
}
#include <aomap_fragment>`); }; M.customProgramCacheKey = () => 'sdc-holes2'; return M;
}
export class Decals {
  constructor(max, material, list, side = 1) {   // side: 每块切几格 (血迹面大, 切开了贴着面走)
    const V = this.V = (side + 1) ** 2, T = this.T = side * side * 6; this.max = max; this.side = side; this.list = list; this.n = 0; this.items = new Array(max).fill(null); const g = this.geometry = new THREE.BufferGeometry(); this.dirty = null;
    for (const [k, s] of [['position', 3], ['normal', 3], ['uv', 2]]) g.setAttribute(k, new THREE.BufferAttribute(new Float32Array(max * V * s), s).setUsage(THREE.DynamicDrawUsage));
    const idx = []; for (let i = 0; i < max; i++) if (side === 1) idx.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3); else for (let c = 0; c < side * side; c++) idx.push(...this.cell(i, c)); g.setIndex(idx); g.index.setUsage(THREE.DynamicDrawUsage); g.setDrawRange(0, 0);
    const m = this.mesh = new THREE.Mesh(g, material); m.frustumCulled = false; m.receiveShadow = true; m.renderOrder = -.5; m.name = 'bulletholes'; m.visible = false;
  }
  cell(i, c) { const S = this.side + 1, a = i * this.V + Math.floor(c / this.side) * S + c % this.side; return [a, a + 1, a + S + 1, a, a + S + 1, a + S]; }
  // p 中心, n 法线, q 四角 (相对中心的向量); 满了盖掉最老的。cells: 哪几格要画 (落空的不画)
  add(p, n, corners, uv, door = null, cells = null) { const i = this.n++ % this.max; this.items[i] = { p, n, corners, door, k: null }; const U = this.geometry.attributes.uv; uv.forEach((v, j) => U.setXY(i * this.V + j, v[0], v[1])); if (cells) { const I = this.geometry.index; cells.forEach((on, c) => I.array.set(on ? this.cell(i, c) : [0, 0, 0, 0, 0, 0], i * this.T + c * 6)); I.addUpdateRange(i * this.T, this.T); I.needsUpdate = true; } this.write(i); this.geometry.setDrawRange(0, Math.min(this.n, this.max) * this.T); this.mesh.visible = true; this.touch('uv', i); return i; }
  write(i, R = null, o = null) {
    const e = this.items[i], P = this.geometry.attributes.position, N = this.geometry.attributes.normal, v = _v, c = _c.copy(e.p); if (R) c.applyQuaternion(R).add(o); _n.copy(e.n); if (R) _n.applyQuaternion(R);
    e.corners.forEach((q, j) => { v.copy(q); if (R) v.applyQuaternion(R); P.setXYZ(i * this.V + j, c.x + v.x, c.y + v.y, c.z + v.z); N.setXYZ(i * this.V + j, _n.x, _n.y, _n.z); }); this.touch('position', i); this.touch('normal', i);
  }
  touch(k, i) { const a = this.geometry.attributes[k]; a.addUpdateRange(i * this.V * a.itemSize, this.V * a.itemSize); a.needsUpdate = true; }
  // 门上的: 门转动时按当前角度重摆
  follow() { for (let i = 0; i < Math.min(this.n, this.max); i++) { const e = this.items[i], d = e?.door; if (!d) continue; const a = d.open * d.k; if (a === e.k) continue; e.k = a; this.write(i, _q.setFromAxisAngle(_a.copy(d.axis), a), d.o); } }
  clear() { this.n = 0; this.items.fill(null); this.geometry.setDrawRange(0, 0); this.mesh.visible = false; }
  dispose() { this.mesh.parent?.remove(this.mesh); this.geometry.dispose(); }
}
const _v = new THREE.Vector3(), _c = new THREE.Vector3(), _a = new THREE.Vector3(), _q = new THREE.Quaternion(), _d = new THREE.Vector3(), _p = new THREE.Vector3(), _x = new THREE.Vector3(), _y = new THREE.Vector3(), _s = new THREE.Vector2();

let library = null;
export function loadImpactFx(base = './assets/weapons/offline') {
  return library ||= fetch(`${base}/impactfx.json`).then(r => { if (!r.ok) throw Error('impactfx HTTP ' + r.status); return r.json(); }).then(j => {
    const tex = (n, o) => new THREE.TextureLoader().loadAsync(`${base}/fx/${n}.png`).then(t => Object.assign(t, o, { needsUpdate: true }));
    return Promise.all([tex('impact', { colorSpace: THREE.NoColorSpace }), tex('decal', { colorSpace: THREE.SRGBColorSpace, anisotropy: 4 }), tex('decal_n', { colorSpace: THREE.NoColorSpace }), fetch(`${base}/fx/shells.bin`).then(r => r.arrayBuffer()),
      ...[['blood', { colorSpace: THREE.SRGBColorSpace, anisotropy: 4 }], ['blood_n', { colorSpace: THREE.NoColorSpace }], ['wound', { colorSpace: THREE.NoColorSpace }]].map(([n, o]) => tex(n, o).catch(() => null))]).then(([map, decal, normal, shells, blood, bloodN, wound]) => Object.assign(j, { map, decal, normal, bin: shells, blood, bloodN, wound }));
  }).catch(e => { console.warn('Impact effects unavailable', e); library = null; return null; });
}

export class Impacts {
  constructor(effects) { this.fx = effects; this.now = 0; this.end = 0; this.head = 0; this.sent = 0; this.recent = []; this.puffs = []; this.stats = { hits: 0, parts: 0, decals: 0, sounds: 0, rays: 0 }; }
  setup(data, noise) {
    this.data = data; const N = data.systems.length, table = this.table = new THREE.DataTexture(systemTable(data.systems), WIDE, N, THREE.RGBAFormat, THREE.FloatType); table.needsUpdate = true;
    const g = this.geometry = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]);
    this.a = ['iA', 'iB', 'iC', 'iD', 'iE'].map(k => { const t = new THREE.InstancedBufferAttribute(new Float32Array(IMPACT.grid * 4).fill(-1e9), 4).setUsage(THREE.DynamicDrawUsage); g.setAttribute(k, t); return t; }); g.instanceCount = 0;
    this.material = material(data.map, noise, table); this.mesh = new THREE.Mesh(g, this.material); this.mesh.frustumCulled = false; this.mesh.visible = false; this.mesh.renderOrder = 29; this.mesh.name = 'impactfx'; this.fx.scene.add(this.mesh);
    this.bloodMat = material(data.map, noise, table, true); this.mist = new THREE.Mesh(g, this.bloodMat); this.mist.frustumCulled = false; this.mist.visible = false; this.mist.renderOrder = 28; this.mist.name = 'bloodfx'; this.fx.scene.add(this.mist); this.bloodEnd = 0;
    // 投掷物只借用粒子管线，没弹孔的特效不需要两套常驻贴花缓冲和材质。
    if (data.decals?.length) {
      const M = this.holeMaterial = holeMaterial(data.decal, data.normal);
      this.fx.raid?.map?.bakedLighting?.apply(M);
      this.still = new Decals(IMPACT.decals, M, data.decals); this.moving = new Decals(IMPACT.doorDecals, M, data.decals); this.fx.scene.add(this.still.mesh, this.moving.mesh);
    }
    if (this.fx.raid?.renderer) for (const t of [data.map, data.decal, data.normal]) if (t?.image) this.fx.raid.renderer.initTexture(t);
    data.sparkSet = { ...data.spark, table: data.spark.table };
  }
  effect(mat) { const i = this.data?.mats[mat]; return i === undefined ? null : this.data.effects[i]; }
  seen(p) { const c = this.fx.raid.camera; c.updateMatrixWorld(); _v.copy(p).applyMatrix4(c.matrixWorldInverse); if (_v.z >= 0) return false; const t = Math.tan(c.fov * Math.PI / 360); return Math.abs(_v.y) < -_v.z * t * 1.02 && Math.abs(_v.x) < -_v.z * t * c.aspect * 1.02; }
  // 一次命中。h: {point, normal, mat 材质号, speed, own 自己开的枪, exit 出口, ricochet, frag 碎片编号, door 门 id, body 打在人身上}
  hit(h) {
    if (!this.data) return null; const p = h.point; if (this.recent.some(q => Math.abs(q.x - p.x) < IMPACT.same && Math.abs(q.y - p.y) < IMPACT.same && Math.abs(q.z - p.z) < IMPACT.same)) return null; this.recent.push(p);
    const e = this.effect(h.mat), raid = this.fx.raid, n = new THREE.Vector3(h.normal.x, h.normal.y, h.normal.z), at = new THREE.Vector3(p.x, p.y, p.z), dist = at.distanceTo(raid.camera.position); this.stats.hits++;
    if (h.ricochet) this.sound('Ricochet', at, 1);
    if (!e) return null; at.addScaledVector(n, IMPACT.shift);
    if (e.decal >= 0 && !h.pane && !h.body && !h.blade && dist < IMPACT.near) this.hole(e.decal, p, n, h.door, h.own && dist < 25);
    if (h.own || this.seen(at)) this.burst(e, at, n, dist, h.pane ? paneBudget() : Infinity);
    const gain = h.exit || h.body ? 0 : impactGain(h.speed ?? 900, h.frag); if (gain > 0) this.sound(e.name, at, gain); return e;
  }
  load() { let a = 0; for (let i = this.puffs.length - 1; i >= 0; i--) { if (this.puffs[i].end <= this.now) this.puffs.splice(i, 1); else a += this.puffs[i].a; } return a; }
  sound(cue, at, gain) { this.stats.sounds++; this.fx.raid.audio?.impact?.(cue, at, this.fx.raid.player, gain); }
  burst(e, at, n, dist, remaining = Infinity) {
    const L = this.fx.ambient(_p.copy(at).addScaledVector(n, .3), [0, 0, 0]); let floor;
    for (const [i, near, far, type, min, range, scale] of e.parts) {
      if (dist < near || dist > far) continue; let c = Math.min(remaining, partCount(min, range)); if (c <= 0) continue;
      remaining -= c;
      if (i < 0) { const s = this.data.sparkSet; if (this.fx.b && s.table) for (; c > 0; c--) this.fx.spark(at, partDir(type, n, scale, Math.random, _d), s); continue; }
      const s = this.data.systems[i]; let k = 1;
      // 大团烟尘 (一发 12–31 团, 每团一米多宽): 叠起来的屏幕面积有预算 (puffBudget), 超了才减团, 每团的浓度按「叠起来一样浓」加回去。远处的团占屏很小, 不会减
      if (s.mat?.kind === 2 || s.trail >= 0) { const T = s.trail >= 0 ? this.data.systems[s.trail] : s, q = s.trail >= 0 ? 4 * cover(.5, dist, this.fx.raid.camera) : cover(s.size[0] + s.size[1] / 2, dist, this.fx.raid.camera), left = puffBudget() - this.load(), most = Math.max(left > 0 ? IMPACT.puffs : 1, Math.floor(left / q)); if (c > most) { k = c / most; c = most; } this.puffs.push({ end: this.now + (T.life[0] + T.life[1] / 2) * .6, a: q * c }); }
      if (s.bounce && floor === undefined) floor = this.floorBelow(at);
      for (; c > 0; c--) { const d = partDir(type, n, scale, Math.random, _d), o = type === 3 ? _p.copy(at).setY(at.y + .3) : _p.copy(at); s.trail >= 0 ? this.fragment(s, o, d, L, k) : this.emit(i, o, d, L, k, 0, floor); }
    }
    const l = e.light; if (l && dist < l[6]) this.fx.flashes?.push({ p: at.clone().addScaledVector(n, .05), c: l, t: 0 });
  }
  floorBelow(p) { this.stats.rays++; const h = probe(this.fx.raid.map, { x: p.x, y: p.y + .02, z: p.z }, { x: 0, y: -1, z: 0 }, 8); return h ? p.y + .02 - h.t + .004 : -Infinity; }
  // 冒烟的碎块 (看不见, 每飞 1 米撒 15 团烟, 起始大小在 0.08 秒里收到 0; 远处那种按时间每秒 100 团): 沿它的轨迹摆 4 团, 浓度按原来的团数补
  fragment(s, p, d, L, k = 1) {
    const v = s.speed[0] + Math.random() * s.speed[1], T = this.data.systems[s.trail], far = T.life[0] < .5 || s.life[0] < .1, span = far ? s.life[0] + Math.random() * s.life[1] : .08;
    for (let i = 0; i < 4; i++) { const t = span * (i + .5) / 4; _x.copy(d).multiplyScalar(v * t).add(p); _x.y -= .5 * 9.81 * s.grav * t * t; this.emit(s.trail, _x, _y.copy(d).normalize().multiplyScalar(.3), L, k * Math.max(1, (far ? span * 100 : v * d.length() * .08 * 15) / 4), t, undefined, far ? 1 : .85 * (1 - t / .08)); }
  }
  emit(i, p, d, L, dense = 1, delay = 0, floor, scale = 1) {
    const s = this.data.systems[i], m = s.mat, r = Math.random; if (!m) return; const v = s.speed[0] + r() * s.speed[1], life = s.life[0] + r() * s.life[1], size = (s.size[0] + r() * s.size[1]) * scale, x = d.x * v, y = d.y * v, z = d.z * v, sp = Math.hypot(x, y, z);
    const lim = s.limit[0] + r() * (s.limit[1] - s.limit[0]), k = rateOf(s.drag), steady = k && sp > 1e-3 ? Math.min(1, lim / sp) : 1, g = s.grav * 9.81, tf = s.bounce && floor !== undefined ? landTime(p.y, y, g, k, steady, floor, life) : -1;
    const glow = Math.min(1, .9 / Math.max(.01, exposureUniform.value));   // 自发光的那部分: 本作夜里曝光比离线端高, 按 .9 封顶
    const X = m.x2 ? 2 : 1, q = c => { const t = m.tint[c] * s.color[c];
      if (m.kind === 2) return m.tint[c] * L[c];                                           // 烟: 只受光, 粒子颜色只用透明度
      if (m.kind === 1) return (m.fog ? Math.min(.7, L[c]) : L[c]) * t + (m.emis ? m.emis[c] * glow : 0) * t;
      if (m.kind === 4) return s.color[c];                                                 // 血: 正片叠底, 颜色全在贴图里
      return m.kind === 5 ? 2 * (m.night[c] + (m.tint[c] - m.night[c]) * Math.min(1, L[c])) : X * t; };
    let a = m.tint[3] * s.color[3] * X; if (m.kind === 5) a = 2 * (m.night[3] + (m.tint[3] - m.night[3]) * Math.min(1, L[1])); if (dense > 1) a = 1 - (1 - Math.min(.98, a)) ** dense;
    const j = this.head++ % IMPACT.grid, A = this.a, q4 = j * 4, set = (n, x, y, z, w) => { const d = A[n].array; d[q4] = x; d[q4 + 1] = y; d[q4 + 2] = z; d[q4 + 3] = w; }, t0 = this.now + delay;
    set(0, p.x, p.y, p.z, t0); set(1, x, y, z, life); set(2, size, s.rot ? r() * TAU : 0, (r() * 2 - 1) * s.spin, i); set(3, q(0), q(1), q(2), a); set(4, tf, floor ?? 0, steady, r() * .9999);
    this.end = Math.max(this.end, t0 + life); if (m.kind === 4) this.bloodEnd = Math.max(this.bloodEnd, t0 + life); this.stats.parts++;
  }
  // 弹孔: 半边长随机、整体随机转; 四角探一下有没有面, 悬空的缩小 (原版是投影贴花, 边缘外自然没有); 地形上四角贴着地面
  // exact: 自己打的、近处的才探四角 (每处最多 8 条射线)
  hole(i, p, n, doorId, exact = true) {
    const D = this.data.decals[i], map = this.fx.raid.map; if (!D?.uv) return; let half = D.size[0] + Math.random() * (D.size[1] - D.size[0]); const door = doorId === undefined ? null : map.doors?.list.find(d => d.id === doorId);
    const x = _x.crossVectors(Math.abs(n.y) > .999 ? _a.set(1, 0, 0) : UP, n).normalize().applyAxisAngle(n, Math.random() * TAU), y = _y.crossVectors(n, x), K = [[-1, -1], [1, -1], [1, 1], [-1, 1]], d = { x: -n.x, y: -n.y, z: -n.z }, ground = n.y > .5 && map.terrainHeight && Math.abs(map.terrainHeight(p.x, p.z) - p.y) < .05;
    if (!ground && exact) for (let k = 0; k < 2; k++) { let ok = 0; for (const [u, v] of K) { this.stats.rays++; const r = half * .55, h = probe(map, { x: p.x + (x.x * u + y.x * v) * r + n.x * .06, y: p.y + (x.y * u + y.y * v) * r + n.y * .06, z: p.z + (x.z * u + y.z * v) * r + n.z * .06 }, d, .12, false); if (h && h.n.x * n.x + h.n.y * n.y + h.n.z * n.z > .8) ok++; else break; } if (ok === 4) break; if (k) return; half = Math.max(D.size[0], half) * .5; if (half < .018) return; }
    const c = new THREE.Vector3(p.x, p.y, p.z).addScaledVector(n, .004), corners = K.map(([u, v]) => { const q = new THREE.Vector3().addScaledVector(x, u * half).addScaledVector(y, v * half); if (ground) q.y = map.terrainHeight(c.x + q.x, c.z + q.z) + .012 - c.y; return q; });
    const [tx, ty] = D.tiles, cx = Math.floor(Math.random() * tx), cy = Math.floor(Math.random() * ty), [ux, uy, uw, uh] = D.uv, uv = K.map(([u, v]) => [ux + (cx + (u + 1) / 2) * uw / tx, uy + (cy + (v + 1) / 2) * uh / ty]); this.stats.decals++;
    if (door) { const a = -door.open * door.k, R = _q.setFromAxisAngle(_a.copy(door.axis), a); c.sub(_v.copy(door.o)).applyQuaternion(R); const m = n.clone().applyQuaternion(R); corners.forEach(q => q.applyQuaternion(R)); this.moving.add(c, m, corners, uv, door); this.moving.follow(); }
    else this.still.add(c, n.clone(), corners, uv);
  }
  tick(dt) { this.now += dt; this.recent.length = 0; if (this.data) this.moving?.follow(); }
  draw(renderer) {
    if (!this.data) return; const on = this.mesh.visible = this.now < this.end; this.mist.visible = this.now < this.bloodEnd; if (!on) { if (this.now > 1e4) this.now = this.end = this.bloodEnd = 0; return; }
    const G = IMPACT.grid, n = Math.min(this.head - this.sent, G); if (n) { const a = (this.head - n) % G, first = Math.min(n, G - a); for (const t of this.a) { t.addUpdateRange(a * 4, first * 4); if (n > first) t.addUpdateRange(0, (n - first) * 4); t.needsUpdate = true; } this.sent = this.head; }   // 这一帧新出生的一次上传
    this.geometry.instanceCount = Math.min(this.head, G); const U = this.material.uniforms, c = this.fx.raid.camera; for (const V of [U, this.bloodMat.uniforms]) { V.now.value = this.now; V.px.value = 2 * Math.tan(c.fov * Math.PI / 360) / Math.max(1, renderer.getDrawingBufferSize(_s).y); }
  }
  dispose() { if (!this.data) return; this.mesh.parent?.remove(this.mesh); this.mist.parent?.remove(this.mist); this.bloodMat.dispose(); this.geometry.dispose(); this.material.dispose(); this.table.dispose(); this.still?.dispose(); this.moving?.dispose(); this.holeMaterial?.dispose(); this.data = null; }
}
