// shoteffects.js - 开火效果: 枪口火焰 / 火星 / 烟 / 枪管余烟 / 照亮周围的灯 (照 PC 离线端), 曳光; 弹着点在 impacts.js、弹壳在 shells.js, 由这里带着跑
// 数据: assets/weapons/offline/muzzlefx.json + fx/{muzzle,noise}.png (tools/export_muzzle_fx.py), 规则来自 GameAssembly.dll 和着色器反汇编 (analysis/muzzle/README.md):
//   用哪些节点 (0x1ebfae0): 整把枪里带特效组件的节点, 只留层级最深的一批 → 消音器 > 制退器 / 消焰器 > 枪管 > 枪身自带; 抛壳口的烟另算
//   每发 (0x11d2920): 每条火焰按 Chance 掷一次出不出现, 整体随机转角 / 图集格; 自己和看得见的人都有火星, 烟只在 10 m 内; 灯: 有火焰的枪口才亮 (装消音器没有)
//   灯 (MuzzleLight): 点光 (1, .65, .45), 射程每发 6–12 m, 强度 1.2 → 0 / 0.06 s, 没有阴影
// 灯不用 THREE.PointLight (数量一变全部材质要重编): 三盏灯的位置颜色写在一组共用 uniform 里, 着色器块 aomap_fragment 前面补一段, 没人开火时只多一次比较。
import * as THREE from '../lib/three.module.js';
import { mechSecs } from './botfire.js';
import { ITEMS, makeItem } from './items.js';
import { ejectTimes } from './shells.js';
import { AMMO_FOR as ammoFor } from './weapons.js';
import { signature } from './itemTree.js';
import { matOf } from './weaponRig.js';
import { TOD_GLSL, exposureUniform, styleUniforms } from './lightingpipe.js';
import { Impacts, loadImpactFx, probe, slope, IMPACT } from './impacts.js';
import { Shells } from './shells.js';
import { Blood } from './blood.js';
import { FxWarm } from './fxwarm.js';
import { perflog } from './perflog.js';

export const SHOT = { length: .12, color: [1, .65, .45], range: [6, 12], gain: 2, curve: [.6, .5],   // MuzzleManager.ShotLength; MuzzleLight: 强度 = 2 × 线性 (0 → .6, .5 → 0)
  hdr: 1.2, window: 1.3699, phase: 2, tint: [1, .4625, .2647],                                       // 材质 MuzzleFlashTest
  fumeDist: 10, lightDist: 20, near: 2, lights: 3 };
const MOVE = [[0, -.53, 1.75, 1.75], [1, 1.217, .45, 1.52]], JET_LIGHT = [[0, 0, 2, 2], [.128, 1, .02, .02], [.609, 1, .06, .06], [1, 0, 0, 0]];   // MuzzleManager.MoveCurve / JetLightCurve
const FUME = { size: [[0, .613, .26, .26], [1, 1, 0, 0]], alpha: [[0, 0], [.1176, 1], [.4412, .337], [1, 0]], green: [.247, 1], spin: .0873, dampen: .8, distort: .274, scroll: .3 };   // 粒子系统 Effect Muzzle Smoke
const SPARK = { size: .04, fadeIn: 8, turb: [8, 5, 30, 1], tint: [2, 1.1261, .5804], trail: 1 / 30 };   // 材质 SimpleSparksTestMaterial
const MAX = { jet: 128, spark: 128, fume: 56, puff: 14, view: 24, trail: 48 };

// Unity AnimationCurve: 关键帧 [t, 值, 入斜率, 出斜率] 的 Hermite 求值
export function curveAt(k, t) {
  if (t <= k[0][0]) return k[0][1]; const n = k.length - 1; if (t >= k[n][0]) return k[n][1];
  let i = 0; while (t > k[i + 1][0]) i++; const a = k[i], b = k[i + 1], d = b[0] - a[0], u = (t - a[0]) / d, u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * a[1] + (u3 - 2 * u2 + u) * d * a[3] + (3 * u2 - 2 * u3) * b[1] + (u3 - u2) * d * b[2];
}
const lineAt = (k, t) => { if (t <= k[0][0]) return k[0][1]; for (let i = 1; i < k.length; i++) if (t <= k[i][0]) return k[i - 1][1] + (k[i][1] - k[i - 1][1]) * (t - k[i - 1][0]) / (k[i][0] - k[i - 1][0] || 1); return k.at(-1)[1]; };
// 个数: CountMin + 随机整数 % CountRange (0x27d51b0), 可以是负数 = 这一发没有
export const countOf = ([min, range], rnd = Math.random) => range >= 1 ? min + Math.floor(rnd() * range) : min;
// 灯的强度: 开火后 t 秒
export const lightAt = t => { const u = t / SHOT.length; return u < SHOT.curve[1] ? SHOT.gain * SHOT.curve[0] * (1 - u / SHOT.curve[1]) : 0; };

// ---- 选节点 ----
const _m = new THREE.Matrix4(), _v = new THREE.Vector3(), _w = new THREE.Vector3(), _u = new THREE.Vector3();
// nodes = weaponRig.nodes(物品) → {jets, sparks, fumes, trail, eject, chance, light, src}; 坐标都在枪模系 (+X 前 +Y 上 +Z 右)
export function buildSet(nodes, fx) {
  let deep = -1, list = []; const out = { jets: [], sparks: [], fumes: [], trail: null, eject: [], chance: 0, light: null, src: [] };
  for (const n of nodes || []) {
    if (/(^|\/)mod_launcher(\/|$)/.test(n.route || '')) continue;   // 下挂榴弹发射器是另一把枪, 有自己的 MuzzleManager
    if (!out.light && n.rec?.f) out.light = new THREE.Vector3().setFromMatrixPosition(_m.multiplyMatrices(n.M, matOf(n.rec.f[0]))).add(_v.set(0, 0, -.05));   // 灯挂在 fireport 旁边 5 cm (0x3ff42f0)
    for (const [T, depth, port, jet, spark, fume, smoke] of fx.parts[n.tid] || []) {
      const M = new THREE.Matrix4().multiplyMatrices(n.M, matOf(T)), e = { p: new THREE.Vector3().setFromMatrixPosition(M), d: new THREE.Vector3(1, 0, 0).transformDirection(M), jet, spark, fume, smoke, tid: n.tid };
      if (port) { out.eject.push(e); continue; }
      const D = n.depth + depth; if (D < deep) continue; if (D > deep) { deep = D; list = []; } list.push(e);
    }
  }
  for (const e of list) {
    out.src.push(e.tid);
    for (const i of e.jet) { const j = fx.jet[i], x = j.p.map(q => q[0]), a = Math.min(...x), b = Math.max(...x); out.chance += j.c; out.jets.push({ p: e.p, d: e.d, chance: j.c, shift: j.f, parts: j.p.map(([pos, size]) => [pos, size, b > a ? (pos - a) / (b - a) : 0]) }); }
    for (const i of e.spark) out.sparks.push({ p: e.p, d: e.d, ...fx.spark[i] });
    for (const i of e.fume) out.fumes.push({ p: e.p, d: e.d, ...fx.fume[i] });
    if (!out.trail && e.smoke.length) out.trail = { p: e.p, d: e.d, ...fx.smoke[e.smoke[0]] };
  }
  out.eject = out.eject.flatMap(e => e.fume.map(i => ({ p: e.p, d: e.d, ...fx.fume[i] })));
  out.light ||= out.jets[0]?.p.clone() || new THREE.Vector3(); return out;
}

// ---- 照亮周围: 全部受光材质共用 ----
// 后面空出来的 15 格归手电 / 激光 / 夜视补光 (torch.js): 并在同一个数组里, 每次换材质少传三回
export const TORCH_AT = SHOT.lights * 2, shotBlock = new Float32Array(SHOT.lights * 8 + 60);
const shotLights = shotBlock.subarray(0, SHOT.lights * 8), shotMode = new Float32Array(4);
let patched = false;
export function installShotLights() {
  if (patched) return; patched = true; const C = THREE.ShaderChunk;
  for (const k of ['lambert', 'phong', 'toon', 'standard', 'physical']) { const U = THREE.ShaderLib[k].uniforms; U.sdcShot = { value: shotBlock }; U.sdcShotM = { value: shotMode }; }   // 不是普通数组, Three 克隆 uniform 时留引用
  C.lights_pars_begin += `
#define SDC_SHOT_LIGHTS
uniform vec4 sdcShot[ ${SHOT.lights * 2 + 15} ]; uniform vec4 sdcShotM[ 1 ];
vec3 sdcShotGam( vec3 c ) { c = max( c, vec3( 0.0 ) ); return mix( c * 12.92, 1.055 * pow( c, vec3( 0.4166667 ) ) - 0.055, step( vec3( 0.0031308 ), c ) ); }`;
  // 衰减同场景灯 (tools/bake_lamp_bricks.mjs): 1 / (1 + 25 u²), 末尾 20% 收到 0。离线端是 Gamma 值直接相加; 工厂 (sdcShotM.x = 1) 的灯体积是线性单位, 先换回 Gamma 再加
  C.aomap_fragment = `#ifdef SDC_SHOT_LIGHTS
if ( sdcShot[ 0 ].w > 0.0 ) {
  vec3 sdcSE = vec3( 0.0 );
  for ( int i = 0; i < ${SHOT.lights}; i ++ ) {
    vec4 sdcSP = sdcShot[ i * 2 ]; if ( sdcSP.w <= 0.0 ) break;
    vec3 sdcSD = ( viewMatrix * vec4( sdcSP.xyz, 1.0 ) ).xyz + vViewPosition; float sdcSL = max( length( sdcSD ), 1e-3 ), sdcSU = sdcSL / sdcSP.w;
    if ( sdcSU < 1.0 ) sdcSE += sdcShot[ i * 2 + 1 ].rgb * ( ( 1.0 - smoothstep( 0.8, 1.0, sdcSU ) ) / ( 1.0 + 25.0 * sdcSU * sdcSU ) * max( dot( normal, sdcSD / sdcSL ), 0.0 ) );
  }
  if ( sdcShotM[ 0 ].x < 0.5 ) reflectedLight.directDiffuse += sdcShotGam( material.diffuseColor ) * sdcSE;
  else {
    vec3 sdcSB = material.diffuseColor * ( RECIPROCAL_PI * sdcShotM[ 0 ].y ) + 1e-5, sdcSR = max( reflectedLight.directDiffuse + reflectedLight.indirectDiffuse, vec3( 0.0 ) );
    reflectedLight.directDiffuse += sdcSB * pow( pow( sdcSR / sdcSB, vec3( 0.4545455 ) ) + sdcSE, vec3( 2.2 ) ) - sdcSR;
  }
}
#endif
` + C.aomap_fragment;
}
installShotLights();

// ---- 粒子材质 ----
export const toneU = { exposure: exposureUniform, styleSoft: styleUniforms.soft, shotM: { value: shotMode } };
// g = 离线端画面缓冲里的 Gamma 值 (没乘曝光) → 线性显示值。工厂走另一条色调曲线, 按「反照率 1 的面被同样亮的灯照着」换算
export const TONE = `uniform float exposure, styleSoft; uniform vec4 shotM[1];
${TOD_GLSL}
vec3 shotTone(vec3 g, float e) { return shotM[0].x < 0.5 ? sdcTodTone(g * e, styleSoft) : sdcFilmic(sdcTodLin(g) * shotM[0].y * 0.3183 * e, styleSoft); }`;
const ADD = { transparent: true, depthWrite: false, toneMapped: false, fog: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcColorFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor };
// 离线端叠加发生在色调映射之前; 这里直接画到屏幕上, 用滤色混合 (1 − (1 − 底)(1 − 火)) 代替, 不会一叠就死白
function jetMaterial(map) {
  return new THREE.ShaderMaterial({ ...ADD, uniforms: { map: { value: map }, ...toneU },
    vertexShader: `attribute vec4 iA, iB; attribute float iC; varying vec2 vUv; varying float vCut;
      void main() { vec2 c = position.xy * 0.7071068; vec4 mv = viewMatrix * vec4(iA.xyz, 1.0); mv.xy += vec2(c.x * iB.x - c.y * iB.y, c.x * iB.y + c.y * iB.x) * iA.w;
        gl_Position = projectionMatrix * mv; vUv = (position.xy * 0.5 + 0.5) * 0.5 + iB.zw; vCut = iC; }`,
    fragmentShader: `uniform sampler2D map; varying vec2 vUv; varying float vCut; ${TONE}
      void main() { float t = texture2D(map, vUv).r, c = t * (t - vCut); if (t < vCut || c < 0.01) discard;
        gl_FragColor = vec4(shotTone(vec3(${SHOT.tint.join(', ')}) * (c * ${SHOT.hdr}), exposure), 1.0);
        #include <colorspace_fragment>
        gl_FragColor.a = clamp(max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b)), 0.0, 1.0);
      }` });
}
// 火星: 整条轨迹在顶点着色器里算 (Custom/SimpleParticleMoveAdd): 阻力 + 重力 + 两层噪声抖动, 画最近 1/30 秒走过的一段
function sparkMaterial() {
  return new THREE.ShaderMaterial({ ...ADD, uniforms: { now: { value: 0 }, step: { value: SPARK.trail }, px: { value: new THREE.Vector2(1, 1) }, ...toneU },
    vertexShader: `attribute vec4 iP, iV, iD, iT; uniform float now, step; uniform vec2 px; varying vec2 vUv; varying float vF;
      vec3 wob(vec3 s) { vec3 a = abs(fract(s + 0.5) * 2.0 - 1.0); return a * a * (3.0 - 2.0 * a) - 0.5; }
      vec3 at(float t, float k) { return iV.xyz * ((exp2(k * t) - 1.0) / (k * 0.6931472)) - vec3(0.0, t * t * iD.x, 0.0); }
      void main() {
        float t = max(now - step * (1.0 - position.x) - iP.w, 0.0), u = t / iV.w, f = 4.0 * u * (1.0 - u); vUv = uv; vF = f * iD.w;
        if (f <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
        float k = log2(iD.y); vec3 a = at(t, k), b = at(t - 0.04, k), p = iP.xyz + a, w = iP.xyz * 0.37 + iV.zxy;
        float r = min(t * ${SPARK.fadeIn.toFixed(1)}, 1.0) * iT.x; vec3 n = (fract(w * vec3(769.0, 773.0, 787.0)) + 0.2) * (t + 17.0);
        p += (wob(n * iT.y * ${SPARK.turb[0].toFixed(1)} + iT.z) * ${SPARK.turb[1].toFixed(1)} + wob(n.yzx * iT.y * ${SPARK.turb[2].toFixed(1)} + 1.0 - iT.z) * ${SPARK.turb[3].toFixed(1)}) * r;
        vec4 q = projectionMatrix * viewMatrix * vec4(p, 1.0), o = projectionMatrix * viewMatrix * vec4(p + b - a, 1.0);
        vec2 d = (q.xy / q.w - o.xy / o.w) / px; d = dot(d, d) > 1e-12 ? normalize(d) : vec2(1.0, 0.0);
        float s = max(iD.z * ${SPARK.size} / px.y, 1.6 * q.w); q.xy += (d * position.y + vec2(-d.y, d.x) * position.z) * s * px;   // 至少 1.6 像素宽, 不然远处闪没
        gl_Position = q; }`,
    fragmentShader: `varying vec2 vUv; varying float vF; ${TONE}
      void main() { vec2 c = (vUv - 0.5) * 2.0; float g = exp(-dot(c, c) * 5.0) - 0.0067; if (g * vF < 0.004) discard;
        gl_FragColor = vec4(shotTone(vec3(${SPARK.tint.join(', ')}) * (g * vF), exposure), 1.0);
        #include <colorspace_fragment>
        gl_FragColor.a = clamp(max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b)), 0.0, 1.0);
      }` });
}
// 烟 (Particles/Smoke Distorted): 三层滚动噪声推 UV, 亮度 = 环境光 + 灯 (CPU 按粒子算好), 普通透明混合
function fumeMaterial(map, noise) {
  return new THREE.ShaderMaterial({ transparent: true, depthWrite: false, toneMapped: false, fog: false, uniforms: { map: { value: map }, noise: { value: noise }, now: { value: 0 }, ...toneU },
    vertexShader: `attribute vec4 iA, iB; attribute vec3 iC; varying vec2 vUv; varying vec3 vL; varying vec2 vK;
      void main() { vec4 mv = viewMatrix * vec4(iA.xyz, 1.0); float z = -mv.z; mv.xy += vec2(position.x * iB.x - position.y * iB.y, position.x * iB.y + position.y * iB.x) * iA.w * 0.5;
        gl_Position = projectionMatrix * mv; vUv = position.xy * 0.5 + 0.5; vL = iC; vK = vec2(iB.z * smoothstep(0.08, 0.35, z), iB.w); }`,
    fragmentShader: `uniform sampler2D map, noise; uniform float now; varying vec2 vUv; varying vec3 vL; varying vec2 vK; ${TONE}
      void main() { float t = now * ${FUME.scroll}; vec2 n = texture2D(noise, vUv + vec2(0.0, 0.96 * t)).rg + texture2D(noise, vUv + vec2(0.866, -0.5) * t).gb + texture2D(noise, vUv + vec2(-0.866, -0.5) * t * 1.03).br - 1.5;
        float a = texture2D(map, vUv + n * vK.y * ${FUME.distort}).b * vK.x; if (a < 0.003) discard;
        gl_FragColor = vec4(shotTone(vL, exposure), a);
        #include <colorspace_fragment>
      }` });
}
// 枪管余烟 (Custom/MuzzleSmoke): 一条带子, 越往上越宽越淡。原版不受光; 夜里曝光放得比离线端高 (上限 .9), 这里按 .9 封顶, 不然烟会发亮
function trailMaterial(map) {
  return new THREE.ShaderMaterial({ transparent: true, depthWrite: false, toneMapped: false, fog: false, side: THREE.DoubleSide, uniforms: { map: { value: map }, ...toneU },
    vertexShader: `attribute vec3 dir; attribute vec4 k; varying vec2 vUv; varying float vA;
      void main() { vec4 mv = viewMatrix * vec4(position, 1.0); vec2 d = (viewMatrix * vec4(dir, 0.0)).xy; d = dot(d, d) > 1e-12 ? normalize(d) : vec2(0.0, 1.0);
        mv.xy += vec2(-d.y, d.x) * k.x * (k.z * k.z * 60.0 + 0.005); gl_Position = projectionMatrix * mv; vUv = vec2(max(k.x, 0.0), k.y * 0.03);
        vA = k.w * clamp(k.z / 0.0003, 0.0, 1.0) * clamp((0.03 - k.z) / 0.05, 0.0, 1.0); }`,
    fragmentShader: `uniform sampler2D map; varying vec2 vUv; varying float vA; ${TONE}
      void main() { gl_FragColor = vec4(shotTone(vec3(1.0), min(exposure, 0.9)), texture2D(map, vUv).g * vA);
        #include <colorspace_fragment>
      }` });
}

// 一种粒子一次绘制: 实例化的小方片, 没有粒子时不提交
class Batch {
  constructor(max, material, sizes, base = null) {
    const g = this.geometry = new THREE.InstancedBufferGeometry(); this.max = max; this.sizes = sizes;
    if (base) { g.setAttribute('position', new THREE.Float32BufferAttribute(base.pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(base.uv, 2)); g.setIndex(base.idx); }
    else { g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]); }
    this.a = {}; for (const [n, s] of Object.entries(sizes)) { const t = new THREE.InstancedBufferAttribute(new Float32Array(max * s), s); t.setUsage(THREE.DynamicDrawUsage); g.setAttribute(n, t); this.a[n] = t; }
    this.mesh = new THREE.Mesh(g, material); this.mesh.frustumCulled = false; this.mesh.visible = false; this.mesh.castShadow = this.mesh.receiveShadow = false; this.mesh.name = 'shotfx'; this.n = 0;
  }
  begin() { this.n = 0; }
  put(...rows) { if (this.n >= this.max) return false; let i = 0; for (const n in this.a) { const s = this.sizes[n], d = this.a[n].array, o = this.n * s, v = rows[i++]; for (let j = 0; j < s; j++) d[o + j] = s === 1 ? v : v[j]; } this.n++; return true; }
  end(n = this.n) { this.geometry.instanceCount = n; this.mesh.visible = n > 0; if (n) for (const k in this.a) { const t = this.a[k]; t.clearUpdateRanges(); t.addUpdateRange(0, n * this.sizes[k]); t.needsUpdate = true; } }
  dispose() { this.mesh.parent?.remove(this.mesh); this.geometry.dispose(); }
}
const SPARK_BASE = (() => { const pos = [], uv = [], idx = []; [[0, -1, 0], [0, 0, .5], [.34, 0, .5], [.67, 0, .5], [1, 0, .5], [1, 1, 1]].forEach(([a, e, u], i) => { pos.push(a, e, -1, a, e, 1); uv.push(u, 0, u, 1); if (i) idx.push(i * 2 - 2, i * 2, i * 2 - 1, i * 2 - 1, i * 2, i * 2 + 1); }); return { pos, uv, idx }; })();

let library = null;
export function loadMuzzleFx(base = './assets/weapons/offline') {
  return library ||= fetch(`${base}/muzzlefx.json`).then(r => { if (!r.ok) throw Error('muzzlefx HTTP ' + r.status); return r.json(); }).then(j => {
    const tex = n => new THREE.TextureLoader().loadAsync(`${base}/fx/${n}.png`).then(t => Object.assign(t, { colorSpace: THREE.NoColorSpace, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, needsUpdate: true }));
    return Promise.all([tex('muzzle'), tex('noise')]).then(([map, noise]) => prepareFx(Object.assign(j, { map, noise })));
  }).catch(e => { console.warn('Muzzle effects unavailable', e); library = null; return null; });
}
// 火星的 8 条曲线查 128 格表, 同一个随机下标 (0x2d892d0)
export function prepareFx(j) { for (const s of j.spark) s.table = s.k.map(([c, v]) => Float32Array.from({ length: 128 }, (_, i) => curveAt(j.curves[c], i / 127) * v)); return j; }

const ball = (o, s) => { do o.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1); while (o.lengthSq() > 1); return o.multiplyScalar(s); };

export class ShotEffects {
  constructor(scene, raid = null) {
    this.scene=scene;this.raid=raid;this.active=[];this.pool={trail:[]};this.impacts=new Impacts(this);this.shells=new Shells(this);this.blood=new Blood(this);this.flashes=[];
    this.warm=new FxWarm(this);this.logged=new Set();this.after=0;
    this.now=0;this.guns=new Map();this.sets=new WeakMap();this.stock=new Map();this.fumes=[];this.sparkI=0;this.sparkEnd=0;this.lit=[];this.stats={jets:0,fumes:0,lights:0};shotLights.fill(0);
    this.ready=Promise.all([loadMuzzleFx(),loadImpactFx()]).then(([fx,hits])=>{if(!fx||this.gone)return;this.setup(fx);
      if(hits){hits.spark.table||=hits.spark.k.map(([c,v])=>Float32Array.from({length:128},(_,i)=>curveAt(c,i/127)*v));this.impacts.setup(hits,fx.noise);if(hits.blood&&hits.wound)this.blood.setup(hits);this.shells.setup(hits);}});
  }
  // 枪口位置的挂点 (raid.fpFlash / raid.flash, 每帧跟着实际装的枪口件走)
  flash(){ return new THREE.Object3D(); }
  setup(fx) {
    this.fx = fx; const M = this.materials = { jet: jetMaterial(fx.map), spark: sparkMaterial(), fume: fumeMaterial(fx.map, fx.noise), trail: trailMaterial(fx.map) };
    const jet = { iA: 4, iB: 4, iC: 1 }, fume = { iA: 4, iB: 4, iC: 3 };
    // 第一人称的火焰和贴着枪的烟画在手臂那个场景里 (和枪互相遮挡), 飞出去的烟、火星、Bot 的都在世界里
    this.b = { jet: new Batch(MAX.jet, M.jet, jet), jetV: new Batch(MAX.view * 2, M.jet, jet), spark: new Batch(MAX.spark, M.spark, { iP: 4, iV: 4, iD: 4, iT: 3 }, SPARK_BASE), fume: new Batch(MAX.fume, M.fume, fume), fumeV: new Batch(MAX.view, M.fume, fume) };
    for (const [k, b] of Object.entries(this.b)) { b.mesh.renderOrder = /jet|spark/.test(k) ? 31 : 30; if (!k.endsWith('V')) this.scene.add(b.mesh); }
    const g = this.ribbon = new THREE.BufferGeometry(), n = MAX.trail; for (const [k, s] of [['position', 3], ['dir', 3], ['k', 4]]) { const t = new THREE.BufferAttribute(new Float32Array(n * 2 * s), s); t.setUsage(THREE.DynamicDrawUsage); g.setAttribute(k, t); }
    const idx = []; for (let i = 0; i < n - 1; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3); g.setIndex(idx); this.ribbonMesh = new THREE.Mesh(g, M.trail); this.ribbonMesh.frustumCulled = false; this.ribbonMesh.visible = false; this.ribbonMesh.renderOrder = 30;
    this.hook = (r, s, cam) => { this.draw(r, cam); this.warm.before(r, 'world'); }; this.unhook = () => this.warm.after(); this.scene.onBeforeRender = this.hook; this.scene.onAfterRender = this.unhook;   // warm: 还没画过的特效捎带画一个看不见的 (fxwarm.js)
    // 一开始就放进两个场景 (没有粒子时不画), 载入时的预编译 (deploy.js) 能带上, 第一枪不卡
    const V = this.raid?.vmScene; if (V) { V.add(this.b.jetV.mesh, this.b.fumeV.mesh, this.ribbonMesh); V.onBeforeRender = r => { this.lights(true); this.warm.before(r, 'vm'); }; V.onAfterRender = () => { this.lights(false); this.warm.after(); }; }
    if (this.raid?.renderer) for (const t of [fx.map, fx.noise]) if (t?.image) this.raid.renderer.initTexture(t);
  }
  roundId(id) { return ITEMS[id]?.id || id; }   // 弹匣里记的是短名或模板 id, 弹壳表按模板 id
  // 性能日志 (perflog.js): 第一次发生的事记一笔, 之后 12 帧也标上, 真机日志里的长帧就看得出是不是它
  first(what) { if (this.logged.has(what)) return; this.logged.add(what); this.mark = what; this.after = 12; perflog.event('首次' + what + (this.warm.ready ? '' : ' 特效没备好')); }
  // 物品 → 特效; 默认配置的枪 (Bot) 按物品 key 存一份
  setFor(item) {
    const rig = this.raid?.items?.assemblies?.rig; if (!this.fx || !rig || !item) return null;
    if (typeof item === 'string') { if (!this.stock.has(item)) this.stock.set(item, ITEMS[item] ? buildSet(rig.nodes(makeItem(item)), this.fx) : null); return this.stock.get(item); }
    const sig = signature(item), c = this.sets.get(item); if (c?.sig === sig) return c.set; const set = buildSet(rig.nodes(item), this.fx); this.sets.set(item, { sig, set }); return set;
  }
  // 第一人称开了一枪
  shotView() {
    const R = this.raid, w = R?.weapon, set = this.setFor(w?.item); if (!set) return;
    // 泵动 / 栓动的壳不是这一刻抛出来的, 抛壳口的烟只给自动武器
    this.first('开火 ' + w.item.id); this.fire('view', set, true, 0, !(w.def.boltAction || w.def.pump || w.pump || this.fx && R.fpa?.anim?.has?.('rechamber')));
  }
  // 第一人称抛壳: 在 raid.fpShot 之后调 (拉栓动作的时长这时已写进 cooldown)。没有抛壳时刻又不拉栓的 = 撅把 / 转轮, 空壳记在枪上, 换弹时倒
  shellView(w,ammo) {
    const R=this.raid,A=R.fpa,key=w.item.id,G=A?.gun,bolt=G?.boltAction,cycle=Math.min(2,Math.max(w.cooldown||0,60/(w.def.rpm||40))),id=ammo?.id,n=this.shells.data?.guns[key]?.port.length||0;
    if(n>1||G?.mode==='OnlyBarrel'){(w.spent||=[]).push(id);return;}
    if(bolt||G?.actions?.fire?.steps?.some(s=>s.ev?.some(e=>e[1]==='ShellEject'))){if(bolt&&!(w.loaded>0))w.spent=[id];else this.shells.shot('view',key,id,G,{rate:w.rpm||w.def.rpm,cycle:bolt?[.12,cycle]:null});}
    else this.shells.later(.04,'view',key,id);
  }
  // 换弹倒壳 / 开栓抛最后一发; steps = 换弹路线的步 (没有路线时按总时长的 12%)
  shellReload(w,steps,total) { const G=this.raid.fpa?.gun,ev={}; if(!w.spent?.length)return; for(const r of Object.values(G?.routes||{}))for(const s of r?.steps||[])if(s.ev)ev[s.n]=s.ev; this.shells.reload('view',w.item.id,w.spent,steps?.map(s=>({...s,ev:s.ev||ev[s.name]})),total); w.spent=null; }
  // 排故障: 哑火 / 供弹失败退出整发, 卡壳抛出空壳 (1 秒后消失), 时刻取排故动作的 ShellEject
  shellRepair(w,k,ammo) { const s=this.raid.fpa?.gun?.actions?.['repair'+k]?.steps,t=ejectTimes(s)[0]; if(t!==undefined)this.shells.later(t,'view',w.item.id,ammo?.id,{set:k===2?2:k===1?1:3,life:k===2?1:3}); }
  // 一颗子弹打到障碍物 (raid.fly): hit = 命中, c = 碰撞体数值, res = penetration.collide 的结果。打穿时从背面往回探一条线, 找出口补一处 (没有声音)
  impactRound(hit,c,res,b) {
    const I=this.impacts,map=this.raid?.map,W=hit.cover?.world,k=hit.cover?.index,mat=c?c.matId:hit.cover?5:IMPACT.soil,own=!b.batch?.enemy,speed=Math.hypot(hit.vel.x,hit.vel.y,hit.vel.z),frag=b.ammo?.fragment?1:0; if(!I.data)return;
    const pane=this.raid?.windowGlass?.isPane?.(hit.cover,hit.point);
    const n=hit.normal||(hit.cover?{x:-hit.dir.x,y:-hit.dir.y,z:-hit.dir.z}:slope(map,hit.point.x,hit.point.z)); I.hit({point:hit.point,normal:n,mat,speed,own,frag,pane,ricochet:res?.action==='ricochet',door:W?W.doorIds?.[k]:map.doors?.lidOf?.get(hit.cover?.instance)?.id});   // lidOf: 柜门 / 后备箱盖, 弹孔跟着转
    if(pane)return; // Both faces of this sheet disappear. Do not leave an exit decal in space.
    if(res?.action!=='penetrate'||IMPACT.water.includes(mat))return; const S=W||map.shotCover,i=k??hit.cover.instance,d=res.children[0].dir,L=1.2; if(!S?.distance||W)return this.doorExit(hit,d,mat,speed,own,W,i);
    const o={x:hit.point.x+d.x*L,y:hit.point.y+d.y*L,z:hit.point.z+d.z*L},r={x:-d.x,y:-d.y,z:-d.z},info={},t=S.distance(o,r,L-.004,info,j=>j!==i);
    if(t<L-.004&&info.normal&&info.normal.x*d.x+info.normal.y*d.y+info.normal.z*d.z>.05)I.hit({point:{x:o.x+r.x*t,y:o.y+r.y*t,z:o.z+r.z*t},normal:info.normal,mat,speed,own,exit:true,door:map.doors?.lidOf?.get(info.instance)?.id});
  }
  doorExit(hit,d,mat,speed,own,W,i) {
    const D=this.raid.map.doors,L=.3,o={x:hit.point.x+d.x*L,y:hit.point.y+d.y*L,z:hit.point.z+d.z*L},r={x:-d.x,y:-d.y,z:-d.z},info={},t=D?.shotDistance?.(o,r,L-.004,j=>j!==i,info);
    if(t<L-.004&&info.normal&&info.normal.x*d.x+info.normal.y*d.y+info.normal.z*d.z>.05)this.impacts.hit({point:{x:o.x+r.x*t,y:o.y+r.y*t,z:o.z+r.z*t},normal:info.normal,mat,speed,own,exit:true,door:W.doorIds?.[i]});
  }
  // 刀砍到东西 (melee.js): 照材质出碎屑和声音, 音量满, 不留弹孔
  meleeWall(hit) {
    const pane=this.raid?.windowGlass?.hit(hit.cover,hit.point);
    const I=this.impacts;if(!I?.data)return;const c=hit.cover?this.raid.coverCollider(hit):null,W=hit.cover?.world,n=hit.normal||hit.cover?.normal||(hit.cover?{x:-hit.dir.x,y:-hit.dir.y,z:-hit.dir.z}:slope(this.raid.map,hit.point.x,hit.point.z));
    I.hit({point:hit.point,normal:n,mat:c?c.matId:hit.cover?5:IMPACT.soil,speed:256,own:true,blade:true,pane,door:W?W.doorIds?.[hit.cover?.index]:this.raid.map.doors?.lidOf?.get(hit.cover?.instance)?.id});
  }
  // 枪口已经伸进墙里: 从镜头到枪口之间挡着的那一点
  impactNear(o,d,len,round) { const h=this.raid&&probe(this.raid.map,o,d,len+.01,false); if(!h)return;
    const point={x:o.x+d.x*h.t,y:o.y+d.y*h.t,z:o.z+d.z*h.t};
    const pane=this.raid.windowGlass?.hit(h,point);
    this.impacts.hit({point,normal:h.n,mat:h.mat,speed:round.speed,own:true,door:h.door,pane});
  }
  // 打在人身上 (Bot、尸体): 护甲挡住 = 护甲 / 头盔那套, 没挡住 = 血。声音走 audio.hit, 这里只出粒子和血迹 (blood.js)。霰弹每颗弹丸各来一次 (离线端 PlayHitEffect 也是每颗一次)
  bodyHit(r,hit,blade=false) {
    this.first('打中人'); const v=r.vol,p=r.point; let n={x:-r.dir.x,y:-r.dir.y,z:-r.dir.z};
    if(v?.a){const x=v.b.x-v.a.x,y=v.b.y-v.a.y,z=v.b.z-v.a.z,l=x*x+y*y+z*z,t=l>1e-9?Math.max(0,Math.min(1,((p.x-v.a.x)*x+(p.y-v.a.y)*y+(p.z-v.a.z)*z)/l)):0,q={x:p.x-v.a.x-x*t,y:p.y-v.a.y-y*t,z:p.z-v.a.z-z*t},m=Math.hypot(q.x,q.y,q.z);if(m>1e-4)n={x:q.x/m,y:q.y/m,z:q.z/m};}
    // 命中判定的胶囊比衣服和头盔小一圈 (量过: 胸口埋进去 7 厘米, 头 5–16 厘米), 粒子往枪口方向挪出来, 不然一半被身体挡住
    const l=Math.hypot(r.dir.x,r.dir.y,r.dir.z)||1,out=(r.target?.alive===false?0:hit?.part==='head'?.15:.07)/l,q={x:p.x-r.dir.x*out,y:p.y-r.dir.y*out,z:p.z-r.dir.z*out};
    const held=hit?.armor&&hit.blunt; if(!this.impacts.hit({point:q,normal:n,mat:held?(hit.part==='head'?IMPACT.helmet:IMPACT.armor):IMPACT.body,own:true,body:true}))return;
    this.blood.hit(r.target?.char,p,r.dir,{flesh:!held,part:hit?.part,blade});
  }
  // 子弹穿过尸体 (布娃娃的刚体): 出血花, 不拦子弹 (离线端尸体也是身体碰撞体, 本作的弹道不和尸体算碰撞)
  corpseHits(a,b,round) {
    const x=b.x-a.x,y=b.y-a.y,z=b.z-a.z,l=Math.hypot(x,y,z); if(l<1e-6)return; for(const bot of this.raid.bots){
      const R=bot.char?.ragdoll; if(!R?.bodies||!bot.char.dead||round.corpse?.has(bot))continue; for(const B of R.bodies){const c=B.x,t=((c.x-a.x)*x+(c.y-a.y)*y+(c.z-a.z)*z)/l; if(t<0||t>l)continue;
        const p={x:a.x+x/l*t,y:a.y+y/l*t,z:a.z+z/l*t},q={x:p.x-c.x,y:p.y-c.y,z:p.z-c.z}; if(q.x*q.x+q.y*q.y+q.z*q.z>.0225)continue; (round.corpse||=new Set()).add(bot); this.bodyHit({target:bot,point:{x:p.x-x/l*.12,y:p.y-y/l*.12,z:p.z-z/l*.12},dir:{x:x/l,y:y/l,z:z/l}}); this.raid.audio.impact?.('Body',c,this.raid.player,1); break;}
    }
  }
  // 第三人称 (Bot) 开了一枪: 看得见 (在画面里) 时全套, 看不见时只有 2 m 内有烟和火星、20 m 内有灯
  shotBot(bot) {
    const set = this.setFor(bot.weapon?.held || bot.weapon?.key), g = bot.char?.gun?.children[0]; if (!set || !g?.userData.bbox) return;
    const cam = this.raid.camera, p = _u.set(bot.x, bot.y + 1.3, bot.z), d2 = p.distanceToSquared(cam.position); cam.updateMatrixWorld();
    const q = p.clone().applyMatrix4(cam.matrixWorldInverse), seen = q.z < 1 && Math.abs(q.x) < -q.z * cam.aspect * Math.tan(cam.fov * Math.PI / 360) + 1.5;
    this.fire(bot, set, seen, d2, true);
    if (d2 < 400) { const G = this.raid.fpLib?.gun?.(bot.weapon.key), n = this.shells.data?.guns[bot.weapon.key]?.port.length; if (n === 1 && G?.mode !== 'OnlyBarrel') this.shells.shot(bot, bot.weapon.key, (bot.kit && !bot.own ? bot.kit.roundAt(bot.loaded + 1) : ammoFor(bot.weapon.ammo))?.id, G, { rate: 60 / mechSecs(bot.weapon, G), cycle: G?.boltAction ? [.15, mechSecs(bot.weapon, G)] : null }); }
  }
  // 枪模系 → 世界 (第一人称: 手臂场景的坐标 = 世界 − 镜头位置)
  frame(key, o = _m) {
    if (key === 'view') { const R = this.raid, F = R.fpa ? R.fpGun : null, pose = R.fpa?.mount?.pose; if (!F) return null; R.vmCamera.quaternion.copy(R.camera.quaternion); F.updateWorldMatrix(true, false); o.copy(F.matrixWorld); return pose ? o.multiply(_pose.makeTranslation(pose.x, pose.y, pose.z)) : o; }
    const g = key.char?.gun?.children[0], b = g?.userData.bbox; if (!b || !key.char.gun.visible) return null; g.updateWorldMatrix(true, false);
    return o.copy(g.matrixWorld).multiply(_pose.makeTranslation(-(b[0] + b[3]) / 2, -(b[1] + b[4]) / 2, -(b[2] + b[5]) / 2));
  }
  // 手臂场景的点 → 世界里画在屏幕同一处的点 (开倍镜时两边视场角不一样)
  toWorld(v) {
    const R = this.raid, a = Math.tan(R.camera.fov * Math.PI / 360) / Math.tan(R.vmCamera.fov * Math.PI / 360);
    if (Math.abs(a - 1) > 1e-3) { const q = R.camera.quaternion; v.applyQuaternion(_q.copy(q).invert()); v.x *= a; v.y *= a; v.applyQuaternion(q); } return v.add(R.camera.position);
  }
  fire(key, set, seen, d2, eject) {
    this.drawn = -1; let s = this.guns.get(key); if (!s) this.guns.set(key, s = { key }); const near = d2 < SHOT.near ** 2, view = key === 'view'; if (s.set !== set) s.trail = null;
    Object.assign(s, { set, t: 0, seen, item: view ? this.raid.weapon.item : null, range: SHOT.range[0] + Math.random() * (SHOT.range[1] - SHOT.range[0]), light: set.chance > 0 && (seen || d2 < SHOT.lightDist ** 2) });
    // 每发重掷: 整体转角、图集格、每条火焰出不出现 + 相位 / 前移
    const a = Math.random() * 2 * Math.PI, cx = Math.random() < .5 ? 0 : .5, cy = Math.random() < .5 ? 0 : .5; s.jets = [];
    for (const j of set.jets) if (Math.random() < j.chance) { const q = Math.random(); s.jets.push({ j, q, parts: j.parts.map(([pos, size, b]) => { const r = a + Math.random() * 2 * Math.PI; return [pos + q * b * j.shift, size, b + (q - .5) * SHOT.phase + .5, Math.cos(r), Math.sin(r), (cx + (Math.random() < .5 ? 0 : .5)) % 1, (cy + (Math.random() < .5 ? 0 : .5)) % 1]; }) }); }
    const M = this.frame(key, new THREE.Matrix4()); if (!M) return;
    const put = (e, dir, spread, rad) => { _v.copy(e.p).applyMatrix4(M); if (rad) _v.add(ball(_w, rad)); dir.copy(e.d).transformDirection(M).add(ball(_w, spread)).normalize(); return view ? this.toWorld(_v) : _v; };
    if (seen || near) for (const e of set.sparks) for (let i = countOf(e.n); i > 0; i--) { const d = new THREE.Vector3(); this.spark(put(e, d, e.cone, e.r), d, e); }
    if (seen ? d2 < SHOT.fumeDist ** 2 : near) {
      const puff = (e, vm) => { for (let i = countOf(e.n); i > 0; i--) { const d = new THREE.Vector3(), p = put(e, d, e.cone, e.r).clone(), r = Math.random(), c = this.fx.curves;
        // 大烟团 (寿命 5 秒、一米多宽) 叠多了手机填充率吃不消: 最多留 MAX.puff 团, 挤掉最老的 (那时已经淡到看不出)
        if (e.life > 1) { let n = 0, old = -1; this.fumes.forEach((f, j) => { if (f.big) { n++; if (old < 0 || f.t / f.life > this.fumes[old].t / this.fumes[old].life) old = j; } }); if (n >= MAX.puff) this.fumes.splice(old, 1); }
        if (this.fumes.length >= MAX.fume) this.fumes.shift();
        this.fumes.push({ p, v: d.multiplyScalar(curveAt(c[e.k[1]], r) * e.speed), t: 0, life: curveAt(c[e.k[2]], r) * e.life, size: Math.max(.02, (curveAt(c[e.k[0]], r) + (Math.random() * 2 - 1) * e.rnd) * e.size), a: lineAt(e.a, r), rot: Math.random() * 6.2832, spin: (Math.random() * 2 - 1) * FUME.spin, big: e.life > 1, vm: view && vm, L: [0, 0, 0] }); } };
      for (const e of set.fumes) puff(e, e.life < 1); if (eject) for (const e of set.eject) puff(e, true);
    }
    if (view && set.trail) { const T = s.trail ||= { heat: 0, pts: [], n: 0, len: 0, pos: null }; T.heat = Math.min(1, T.heat + set.trail.SmokeIncreasingByShot); if (T.heat >= 1) { T.pts.length = 0; T.n = 1; T.len = set.trail.SmokeLength + Math.random() * set.trail.SmokeLengthRandomness; } }
  }
  spark(p, d, e) {
    const b = this.b.spark, i = this.sparkI++ % MAX.spark, r = Math.random() * 128 | 0, T = e.table, k = T.map(t => t[r]), at = (n, ...v) => b.a[n].array.set(v, i * b.sizes[n]);
    at('iP', p.x, p.y, p.z, this.now + e.dt); at('iV', d.x * k[1], d.y * k[1], d.z * k[1], k[0]); at('iD', k[2], Math.min(.999, k[3]), k[5] / 255, k[4] / 255); at('iT', k[6] / 255, k[7] / 255, Math.random());
    this.sparkEnd = Math.max(this.sparkEnd, this.now + e.dt + k[0]); b.dirty = true;
  }
  // 粒子受的光 (Gamma 值): 天空环境光 + 太阳 (不分朝向, 同原版逐顶点光; 在影子里没有) + 场景灯
  ambient(p, o) {
    const m = this.raid?.map, tod = m?.tod, L = m?.bakedLighting;
    if (tod) { const sh = tod.state.sh, up = sh.ambient([0, 1, 0]), I = tod.indoor, S = I?.sample?.(p.x, p.y, p.z), k = I ? Math.min(1, I.viewScale(p.x, p.y, p.z)) : 1, l = this.raid.lighting?.sun, sun = (l?.intensity ?? 0) * (this.raid.sunVis ?? 1);
      for (let c = 0; c < 3; c++) o[c] = up[c] * k + (S ? S.S[c] * .5 * (I.uniforms.sdcBrK?.value.z ?? 1) : 0) + (l ? l.color.getComponent?.(c) ?? [l.color.r, l.color.g, l.color.b][c] : 0) * sun; }
    else if (L?.sample) { const { S } = L.sample(p.x, p.y, p.z); for (let c = 0; c < 3; c++) o[c] = Math.max(.04, S[c] * .5); }
    else o[0] = o[1] = o[2] = .4; return o;
  }
  // 灯写进共用 uniform。vm = 正在画手臂场景 (原点在镜头)
  lights(vm) {
    const c = this.raid?.camera.position, A = shotLights; if (!this.lit.length && !A[3]) return; A.fill(0);
    this.lit.forEach((l, i) => { const p = vm ? l.vp || _w.copy(l.p).sub(c) : l.p; A[i * 8] = p.x; A[i * 8 + 1] = p.y; A[i * 8 + 2] = p.z; A[i * 8 + 3] = l.r; for (let k = 0; k < 3; k++) A[i * 8 + 4 + k] = (l.c || SHOT.color)[k] * l.e; });
  }
  // 画之前填这一帧的实例 (这时枪和骨骼的位置都已是最新)
  draw(renderer, cam) {
    const b = this.b; if (!b || this.drawn === this.now) return; this.drawn = this.now; const eye = this.raid?.camera.position || cam.position, m = this.raid?.map;
    shotMode[0] = m && !m.tod ? 1 : 0; shotMode[1] = m?.bakedLighting?.scale || 100;
    b.jet.begin(); b.jetV.begin(); this.lit.length = 0; let glow = 0;
    for (const s of this.guns.values()) {
      if (s.t >= SHOT.length) continue; const view = s.key === 'view'; if (view && this.raid.weapon?.item !== s.item) continue; const M = this.frame(s.key); if (!M) continue;
      const u = s.t / SHOT.length, move = 2 * curveAt(MOVE, u), dim = 1 - curveAt(JET_LIGHT, u), out = view ? b.jetV : b.jet;
      if (s.jets.length) glow++;
      if (dim < 1) for (const { j, parts } of s.jets) for (const [pos, size, ph, rc, rs, cx, cy] of parts) { const cut = Math.abs(ph - move) * SHOT.window + dim; if (cut >= 1) continue; _v.copy(j.d).multiplyScalar(pos).add(j.p).applyMatrix4(M); out.put([_v.x, _v.y, _v.z, size], [rc, rs, cx, cy], cut); }
      const e = s.light ? lightAt(s.t) : 0; if (e > .001) { const p = s.set.light.clone().applyMatrix4(M), vp = view ? p.clone() : null; if (view) this.toWorld(p); this.lit.push({ p, vp, r: s.range, e, w: e / (1 + p.distanceToSquared(eye) / 36) }); }
    }
    for (const f of this.flashes) { const e = f.c[4] * .5 * (1 - f.t / f.c[5]); if (e > .001) this.lit.push({ p: f.p, vp: null, r: f.c[3], e, c: f.c, w: e / (1 + f.p.distanceToSquared(eye) / 36) * .5 }); }   // 金属 / 混凝土上的一闪 (Effect.Light)
    this.impacts.draw(renderer); this.shells.draw();
    b.jet.end(); b.jetV.end(); if (this.lit.length > 1) this.lit.sort((x, y) => y.w - x.w); this.lit.length = Math.min(this.lit.length, SHOT.lights); this.lights(false);
    // 烟: 从远到近
    b.fume.begin(); b.fumeV.begin(); const F = this.fumes; if (F.length) { for (const f of F) f.z = f.p.distanceToSquared(eye); F.sort((x, y) => y.z - x.z); }
    for (const f of F) {
      const u = f.t / f.life, vm = f.vm && f.z < 2.25; if (((this.ambK = (this.ambK || 0) + 1) & 7) === 0 || !f.lit) { this.ambient(f.p, f.L); f.lit = true; }
      let r = f.L[0], g = f.L[1], bl = f.L[2]; for (const l of this.lit) { const d = Math.sqrt(l.p.distanceToSquared(f.p)) / l.r; if (d < 1) { const k = l.e / (1 + 25 * d * d); r += k * SHOT.color[0]; g += k * SHOT.color[1]; bl += k * SHOT.color[2]; } }
      const al = f.a * lineAt(FUME.alpha, u); if (al < .008) continue;
      const p = vm ? _v.copy(f.p).sub(eye) : f.p; (vm ? b.fumeV : b.fume).put([p.x, p.y, p.z, f.size * curveAt(FUME.size, u)], [Math.cos(f.rot), Math.sin(f.rot), al, FUME.green[0] + (FUME.green[1] - FUME.green[0]) * u], [r, g, bl]);
    }
    b.fume.end(); b.fumeV.end(); const M = this.materials; M.fume.uniforms.now.value = M.spark.uniforms.now.value = this.now;
    b.spark.mesh.visible = this.now < this.sparkEnd; if (b.spark.mesh.visible) { const S = renderer.getDrawingBufferSize(_s); M.spark.uniforms.px.value.set(1 / S.x, 1 / S.y); M.spark.uniforms.step.value = Math.max(SPARK.trail, this.dt || 0); if (b.spark.dirty) { b.spark.dirty = false; b.spark.end(Math.min(MAX.spark, this.sparkI)); } }
    this.drawTrail(eye); this.stats.jets = b.jet.n + b.jetV.n; this.stats.fumes = F.length; this.stats.lights = this.lit.length;
    // 自己发光的火焰不参与自动曝光: 有火焰的帧不量 (连射太久时每 0.5 秒还是量一次, 免得走进屋里曝光卡住)
    const ex = this.raid?.exposure; if (ex) { this.held = glow || this.lit.length ? (this.held || 0) + (this.dt || 0) : 0; const on = !this.held || this.held > .5; if (this.held > .5) this.held = 0; if (!on && ex.enabled !== false) { ex.enabled = false; this.exOff = true; } else if (on && this.exOff) { ex.enabled = true; this.exOff = false; } }
  }
  // 枪管余烟: 按 60 Hz 走的一串点 (0x2ea1940 / 0x64d350 / 0x9604a0), 头一个点钉在枪口, 离开 1 cm 就放走、再补一个
  stepTrail(s, h) {
    const T = s.trail, D = s.set.trail, C = this.fx.curves, M = T && D && this.frame('view'); if (!T) return; T.heat = Math.max(0, T.heat - h * (D?.ShotFactorDropTime ?? .5)); if (!M) return;
    const at = this.toWorld(_v.copy(D.p).applyMatrix4(M)); if (!T.pos) { T.pos = at.clone(); T.vel = new THREE.Vector3(); T.speed = 0; T.phase = Math.random() * 99; }
    _w.copy(T.pos); T.pos.lerp(at, .125); T.vel.lerp(_u.copy(T.pos).sub(_w).divideScalar(h), .03125); T.speed += (T.vel.length() * D.MuzzleSpeedMultiplier - T.speed) * .25;
    const u = T.n / (T.len || 1), power = T.n && u < 1 ? curveAt(C[D.k[4]], u) * D.SmokeStrength : 0, P = T.pts, add = () => P.unshift({ p: T.pos.clone(), v: new THREE.Vector3(), w: new THREE.Vector3(), d: 0, a: Math.min(1, curveAt(C[D.k[2]], T.speed) * power), id: T.id = (T.id || 0) + 1, free: false });
    if (power > .001) {
      if (!P.length) { add(); add(); P[1].free = true; } P[0].p.copy(T.pos);
      if (P[0].p.distanceToSquared(P[1].p) > D.BrakeDistance ** 2) {
        T.n++; T.phase += curveAt(C[D.k[0]], T.speed) * D.TurbulenceDensity; const f = _u.set(0, 0, -1).applyQuaternion(this.raid.camera.quaternion), n = _w.set(T.vel.x, T.vel.y + .1, T.vel.z).cross(f).normalize(), i = Math.floor(T.phase), q = T.phase - i, h1 = hash(i), k = (h1 + (hash(i + 1) - h1) * q * q * (3 - 2 * q)) * D.TurbulenceIntensity;
        const e = P[0]; e.w.copy(n).multiplyScalar(k); e.v.copy(e.w).multiplyScalar(curveAt(C[D.k[1]], T.speed)).add(T.vel).multiplyScalar(D.SmokeVelocity); e.d = curveAt(C[D.k[3]], T.speed) * D.SmokeEnd; e.free = true; add();
      }
    } else if (P.length && !P[0].free) P[0].free = true;
    for (const e of P) if (e.free) { e.v.y -= h * D.Gravity; e.v.multiplyScalar(D.DragValue); _u.copy(e.v).add(e.w).multiplyScalar(h); e.p.add(_u); e.d += _u.lengthSq() * D.SmokeDiffusionBySmokeVelocity; }
    while (P.length && (P.at(-1).d >= D.SmokeEnd || P.length > MAX.trail)) P.pop();
  }
  drawTrail(eye) {
    const P = this.guns.get('view')?.trail?.pts, m = this.ribbonMesh; if (!(m.visible = !!P && P.length > 2)) return; const g = this.ribbon.attributes, n = P.length;
    P.forEach((e, i) => { const a = P[Math.max(0, i - 1)].p, b = P[Math.min(n - 1, i + 1)].p; for (let s = 0; s < 2; s++) { const o = i * 2 + s; g.position.setXYZ(o, e.p.x - eye.x, e.p.y - eye.y, e.p.z - eye.z); g.dir.setXYZ(o, b.x - a.x, b.y - a.y, b.z - a.z); g.k.setXYZW(o, s ? 1 : -1, e.id, e.d, e.a); } });
    this.ribbon.setDrawRange(0, (n - 1) * 6); for (const k in g) g[k].needsUpdate = true;
  }
  line(type){
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.BufferAttribute(new Float32Array(6),3));
    const obj=new THREE.Line(g,new THREE.LineBasicMaterial({transparent:true,depthWrite:false,toneMapped:false,fog:false}));
    obj.frustumCulled=false;
    obj.userData.type=type;
    return obj;
  }
  trailPool(n){while(this.pool.trail.length+this.active.length<n)this.pool.trail.push(this.line('trail'));return this.pool.trail;}   // 先备好几条弹道线 (fxwarm.js)
  borrow(type,life){
    const obj=this.pool[type].pop()||this.line(type);
    obj.userData.life=life;this.active.push(obj);this.scene.add(obj);
    return obj;
  }
  trail(a,b,enemy) {
    const obj=this.borrow('trail',.042);
    const pos=obj.geometry.attributes.position;
    // 画整段 (一帧最多 20 m): 第一帧从枪口开始, 不会像只画末 3 m 那样第一眼出现在屏幕中央
    const k=Math.min(1,20/(Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)||1));
    pos.setXYZ(0,b.x+(a.x-b.x)*k,b.y+(a.y-b.y)*k,b.z+(a.z-b.z)*k);
    pos.setXYZ(1,b.x,b.y,b.z);pos.needsUpdate=true;
    obj.material.color.set(enemy?0xffa254:0xffeda8);
    obj.material.opacity=enemy ? .76:.58;
  }
  tick(dt){
    for(let i=this.active.length-1;i>=0;i--){
      const obj=this.active[i];obj.userData.life-=dt;
      if(obj.userData.life>0){
        obj.material.opacity*=Math.exp(-dt*29);
        continue;
      }
      this.scene.remove(obj);this.active.splice(i,1);
      this.pool[obj.userData.type].push(obj);
    }
    if(!Number.isFinite(dt)||!this.fx)return;
    if(this.after>0)perflog.event('首次'+this.mark+'后'+(12-this.after--)+'帧');
    this.now+=dt;this.dt=dt;this.impacts.tick(dt);this.blood.tick(dt);this.shells.tick(dt);for(let i=this.flashes.length-1;i>=0;i--){const f=this.flashes[i];if((f.t+=dt)>=f.c[5])this.flashes.splice(i,1);}
    for(const [key,s] of this.guns){
      s.t+=dt;if(key==='view'){if(s.trail&&(s.trail.pts.length||s.trail.heat>0||s.trail.n)&&this.raid.weapon?.item===s.item)for(let n=Math.min(6,Math.max(1,Math.round(dt*60)));n>0;n--)this.stepTrail(s,1/60);else if(s.trail)s.trail.pts.length=0;}
      else if(s.t>1)this.guns.delete(key);
    }
    // 粒子系统的限速 (Limit 0, Dampen .2, 按 60 帧算): 速度每帧 ×.8, 冲出去不到一米就停住, 慢慢散
    const k=Math.pow(FUME.dampen,dt*60),step=dt>0?(1-k)/(-Math.log(FUME.dampen)*60):0;
    for(let i=this.fumes.length-1;i>=0;i--){const f=this.fumes[i];f.t+=dt;if(f.t>=f.life){this.fumes.splice(i,1);continue;}f.p.addScaledVector(f.v,step);f.v.multiplyScalar(k);f.rot+=f.spin*dt;}
  }
  dispose(){
    this.tick(Infinity);this.gone=true;this.guns.clear();this.fumes.length=0;this.lit.length=this.flashes.length=0;shotLights.fill(0);this.blood.dispose();this.impacts.dispose();this.shells.dispose();
    if(this.exOff&&this.raid?.exposure)this.raid.exposure.enabled=true;
    if(this.b){for(const b of Object.values(this.b))b.dispose();this.ribbonMesh.parent?.remove(this.ribbonMesh);this.ribbon.dispose();for(const m of Object.values(this.materials))m.dispose();if(this.scene.onBeforeRender===this.hook)this.scene.onBeforeRender=()=>{};if(this.scene.onAfterRender===this.unhook)this.scene.onAfterRender=()=>{};}
    for(const obj of this.pool.trail){
      if(obj.isLine)obj.geometry.dispose();
      obj.material.dispose();
    }
  }
}
const _pose = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector2(), hash = i => { const s = Math.sin(i * 127.1) * 43758.5453; return (s - Math.floor(s)) * 2 - 1; };
