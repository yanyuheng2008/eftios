// vision.js - 夜视 / 热成像 / 面罩的画面 (头上戴的和瞄具里的)。照 PC 离线端着色器反汇编: Hidden/NightVision、Hidden/ThermalVision、Hidden/MaskTexture、Hidden/VisorEffect
// 不多一趟全屏: 接在受伤画面 (hiteffects.js) 后面, 合进 upscale.js 写画布的那一趟 (screen.fx)。没戴、也没开着这类瞄具时原样让路。
//   夜视: 亮度和 (r+g+b), √(和² + 噪点 × NoiseIntensity) × 颜色 × Intensity × 0.45; 场景另外补一点环境光 (torch.js 的 nv)
//   热成像: 亮度 × 热度 → 色带。离线端每种材质有自己的 _Temperature (人 0.1–1, 物件压在 0.1–0.2), 这里世界按亮度压到冷的那一截,
//     人和尸体在画完世界之后用洋红记号再画一遍 (heat()), 最后一趟认出记号换成热的那一截。瞄具里的像素块照 BlockCount; 掉帧 (FpsStuck) 和花屏 (Glitch) 没做
//   瞄具里的: 画完镜内那一遍, 把那一块的透明度写成 0.5 (颜色不动), 之后盖上去的枪身和黑圈会写回 1 → 最后一趟只处理真正露出来的镜内画面。最后一趟取的不是场景图时 (FSR + 锐化、FXAA + 放大) 退回按圆圈算
//   遮罩: 贴图只有透明度, 按 MaskSize 和画面宽高比缩放。面罩: 划痕 + 边缘遮罩, 从上往下落
import * as THREE from '../lib/three.module.js';
const PAL = { Fusion: 0, Rainbow: 1, BlackHot: 2, WhiteHot: 3 }, MASK = { Anvis: [0, 2], Binocular: [1, 2], GasMask: [2, 2], OldMonocular: [3, 1], Monocular: [3, 1], Thermal: [4, 1] };   // [第几格, 贴图宽高比]
export const FX_VISION = `
uniform sampler2D uVMask, uVNoise, uVRamp, uVVisor, uVScr; uniform vec4 uVOn, uVMaskP, uVNight, uVNightC, uVTherm, uVThermB, uVLens, uVShield; uniform vec4 uVRnd;
vec3 sdcVisNight(vec3 c, vec2 uv, vec4 P, vec3 col) {
  float v = c.r + c.g + c.b, n = texture(uVNoise, uv * uVRnd.zw * P.z + uVRnd.xy).r * P.y; return clamp(sqrt(v * v + n) * col * P.x * 0.45, 0.0, 1.0);
}
vec3 sdcVisTherm(vec3 c, vec2 uv, vec4 A, vec4 B) {
  float hot = min(c.r, c.b) - c.g, lum = dot(c, vec3(0.22, 0.707, 0.071)), k = smoothstep(0.10, 0.30, hot);
  float x = mix(clamp(0.02 + lum * 0.36, 0.02, 0.3), clamp(min(c.r, c.b) * 0.8, 0.0, 1.0), k) * A.x + A.y * 0.5 - A.z / (1.0 - A.z);
  x = clamp(x, 0.0, 1.0); if (B.y > 0.0) x = sqrt(x * x + texture(uVNoise, uv * uVRnd.zw * 5.0 + uVRnd.xy).r * B.y * 0.785);
  return texture(uVRamp, vec2(clamp(x, 0.004, 0.996), (B.x + 0.5) / 4.0)).rgb;
}
vec3 sdcFx(vec2 uv) {
  float asp = uScreen.x / uScreen.y; vec2 q = uv; bool lens = false, near = false;
  if (uVLens.w > 0.0) { vec2 d = (uv - uVLens.xy) * vec2(asp, 1.0) / uVLens.z; lens = dot(d, d) < 1.0; if (uVOn.w > 0.0) { near = dot(d, d) < 2.4; float a = texture(tSrc, sdcST(uv)).a; lens = near && a > 0.35 && a < 0.75; } }
  float blk = lens ? uVThermB.z : uVOn.y > 1.5 ? uVThermB.w : 0.0; if (blk > 0.0 && (lens ? uVLens.w > 1.5 : true)) { vec2 s = blk * vec2(asp, 1.0) / (lens ? uVLens.z * 2.0 : 1.0); vec2 b = (floor(uv * s) + 0.5) / s; float a = texture(tSrc, sdcST(b)).a; if (!lens || uVOn.w < 0.5 || a > 0.35 && a < 0.75) q = b; }   // 像素块的中心落在镜片外: 用自己
  vec3 c = sdcFx0(q);
  if (lens) return uVLens.w > 1.5 ? sdcVisTherm(c, uv, uVTherm, uVThermB) : sdcVisNight(c, uv, uVNight, uVNightC.rgb);
  if (near && uVLens.w > 1.5) { float m = min(c.r, c.b) - c.g; if (m > 0.05) c = mix(c, vec3(c.g), smoothstep(0.05, 0.16, m)); }   // 分划和镜片边上半透明的像素: 去掉露出来的洋红记号
  if (uVOn.x > 0.0) {   // 戴着的
    if (uVOn.y > 1.5) c = sdcVisTherm(c, uv, uVTherm, uVThermB); else if (uVOn.y > 0.5) c = sdcVisNight(c, uv, uVNight, uVNightC.rgb);
    vec2 m = clamp(vec2((uv.x - 0.5) * asp / uVMaskP.y, uv.y - 0.5) * uVMaskP.z + 0.5, 0.004, 0.996); float cell = uVMaskP.x, a = texture(uVMask, vec2((mod(cell, 2.0) + m.x) * 0.5, 1.0 - (floor(cell * 0.5) + 1.0 - m.y) / 3.0)).r;
    c *= 1.0 - a; c *= uVOn.z;
  }
  if (uVShield.x > 0.0) {   // 面罩: 从上往下落, uVShield.x 0–1; 下沿有一段渐隐, 落到底时正好出画面
    float y = uv.y + uVShield.x * 1.1 - 1.0;
    if (y > 0.0) {
      vec2 w = vec2(uv.x, clamp(uv.y + uVShield.x - 1.0, 0.0, 1.0)); vec4 s = texture(uVScr, w); float lum = dot(c, vec3(0.3, 0.59, 0.11)); vec3 g = mix(c, s.rgb * (0.12 + lum * 0.75), s.a * uVShield.y);
      if (uVShield.z > 0.0) g *= mix(1.0, texture(uVVisor, w).a, uVShield.z); c = mix(c, g, min(y / 0.1, 1.0));
    }
  }
  return c;
}`;
const heatMat = () => new THREE.ShaderMaterial({ toneMapped: false, fog: false, depthWrite: false, depthFunc: THREE.LessEqualDepth, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -8, uniforms: { fade: { value: .03 }, warm: { value: 1 } },
  vertexShader: `#include <common>
#include <skinning_pars_vertex>
varying vec3 vN; varying float vZ; void main(){
#include <beginnormal_vertex>
#include <skinbase_vertex>
#include <skinnormal_vertex>
#include <defaultnormal_vertex>
#include <begin_vertex>
#include <skinning_vertex>
#include <project_vertex>
vN = normalize(transformedNormal); vZ = -mvPosition.z; }`,
  fragmentShader: `uniform float fade, warm; varying vec3 vN; varying float vZ; void main(){ float k = (0.62 + 0.38 * abs(normalize(vN).z)) * pow(exp(-fade * max(vZ, 0.0)), 0.25) * warm; k = max(k, 0.42); gl_FragColor = vec4(k, 0.0, k, 1.0); }` });

const markMat = () => new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, toneMapped: false, transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.ZeroFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.ZeroFactor, vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0., 1.); }', fragmentShader: 'void main(){ gl_FragColor = vec4(0., 0., 0., .5); }' });

export class VisionFX {
  constructor(pipe, renderer, base = './assets/equip') {
    this.pipe = pipe; this.r = renderer; this.base = base; this.night = this.thermal = this.shield = null; this.drop = 0; this.gain = 1; this.lens = null; this.armed = false; this.hot = new THREE.Scene(); this.hot.matrixWorldAutoUpdate = false; this.pairs = new Map(); this.mats = [heatMat(), heatMat()]; this.tag = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), markMat()); this.tag.frustumCulled = false; this.tagS = new THREE.Scene(); this.tagS.add(this.tag); this.tagC = new THREE.Camera();
    const V = (...a) => ({ value: new THREE.Vector4(...a) }), T = () => ({ value: null });
    this.uniforms = { uVMask: T(), uVNoise: T(), uVRamp: T(), uVVisor: T(), uVScr: T(), uVOn: V(), uVMaskP: V(0, 2, 1, 0), uVNight: V(), uVNightC: V(), uVTherm: V(), uVThermB: V(), uVLens: V(), uVShield: V(), uVRnd: V(0, 0, 1, 1) };
    // screen.fx 原来归 hiteffects.js 一家: 它照旧读写, 拿到的是合成后的那一份
    let inner = pipe.fx || { active: false, uniforms: {}, glsl: '' }; const me = this;
    const both = { get active() { return !!(inner?.active || me.showing); }, set active(v) { if (inner) inner.active = v; }, get uniforms() { return me.armed ? { ...inner?.uniforms, ...me.uniforms } : inner?.uniforms || {}; },
      get glsl() { if (!me.armed || !me.loaded) return inner?.glsl || ''; const g = inner?.glsl || ''; if (me.src !== g) { me.src = g; me.full = (g ? g.replace(/\bsdcFx\b/g, 'sdcFx0') : 'vec3 sdcFx0(vec2 uv){ return sdcFetch(uv); }') + FX_VISION; } return me.full; } };
    Object.defineProperty(pipe, 'fx', { configurable: true, enumerable: true, get: () => both, set: v => { inner = v; } }); this.release = () => { const v = inner; delete pipe.fx; pipe.fx = v; };
  }
  load() {
    return this.loading ||= Promise.all([['uVMask', 'masks.png'], ['uVNoise', 'noise.png'], ['uVRamp', 'ramps.png'], ['wide', 'visor_wide.webp'], ['narrow', 'visor_narrow.webp'], ['uVScr', 'visor_scratch.webp']].map(async ([k, f]) => {
      const t = await new THREE.TextureLoader().loadAsync(`${this.base}/${f}`); t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = false; t.minFilter = t.magFilter = k === 'uVRamp' ? THREE.NearestFilter : THREE.LinearFilter; t.wrapS = t.wrapT = k === 'uVNoise' ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping; if (k === 'uVRamp') t.flipY = false; if (this.uniforms[k]) this.uniforms[k].value = t; else this[k] = t; return t;
    })).then(all => { this.tex = all; this.uniforms.uVVisor.value = this.wide; this.loaded = true; for (const t of all) this.r?.initTexture?.(t); return true; }).catch(e => { console.warn('vision', e); this.loading = null; return false; });
  }
  // 头上现在的状态 (headgear.vision) + 开着的瞄具 (参数, 见 equip.json scopes)。armed: 身上有这类东西时一直用合成的着色器, 翻下来那一下不用现编
  set({ night, thermal, shield }, armed) { this.night = night; this.thermal = thermal; this.shield = shield; this.armed = armed || !!(night || thermal || shield || this.lens); if (this.armed && !this.loaded && !this.loading) void this.prepare(); }
  // P: 瞄具参数 | null; at: [中心 x, 中心 y, 半径 (画面高 = 1), 开镜进度]
  setLens(P, at) { this.lens = P && at ? { P, at } : null; if (this.lens && !this.armed) { this.armed = true; void this.prepare(); } }
  // 贴图到齐, 合成的那份着色器编好 (不等显卡的那种编译, 局里捡到夜视仪也不卡); 然后让 upscale.js 下一帧把几种画法各画一个像素
  async prepare() {
    if (!await this.load() || !this.armed || !this.release) return; const P = this.pipe, r = this.r; if (!P.quad && P.ensureQuad) P.ensureQuad(); if (this.ready === P.kindKey?.()) return;
    try { const was = P.fx.active; P.fx.active = true; const L = P.plan().filter(p => !p[2]).map(p => P.material(p[0], true)); P.fx.active = was; for (const m of L) { P.quad.material = m; r.compile(P.quadScene, P.quadCam); } } catch (e) { console.warn('vision warm', e); }
    P.tried = null; this.ready = P.kindKey?.();
  }
  // 热成像那一遍和瞄具的记号: 画一个看不见的 (人缩成一点)
  blank(r, cam, ch) {
    const sm = ch?.meshes?.find(m => m.sm?.isSkinnedMesh)?.sm; if (sm) { const p = new THREE.SkinnedMesh(sm.geometry, this.mats[0]); p.bindMode = sm.bindMode; p.frustumCulled = false; p.matrixAutoUpdate = p.matrixWorldAutoUpdate = false; p.skeleton = sm.skeleton; p.bindMatrix.copy(sm.bindMatrix); p.bindMatrixInverse.copy(sm.bindMatrixInverse); p.matrixWorld.makeScale(0, 0, 0); this.hot.add(p); this.pass(r, this.hot, cam); this.hot.remove(p); }
    const u = this.tag.scale.x; this.tag.material.blendSrcAlpha = THREE.ZeroFactor; this.tag.material.blendDstAlpha = THREE.OneFactor; this.pass(r, this.tagS, this.tagC); this.tag.material.blendSrcAlpha = THREE.OneFactor; this.tag.material.blendDstAlpha = THREE.ZeroFactor;
  }
  // 画面上真有东西要画 (戴着、面罩还没掀完、开着这类瞄具)。都没有 = 画面照原来的走, 不多一趟也不多一步
  get showing() { return !!(this.armed && this.loaded && (this.night || this.thermal || this.shield || this.drop > 0 || this.lens)); }
  get thermalOn() { return !!(this.loaded && (this.thermal || this.lens?.P.kind === 'thermal')); }
  tick(dt, t = 0) {
    this.drop += ((this.shield ? 1 : 0) - this.drop) * (1 - Math.exp(-dt * 12)); if (Math.abs((this.shield ? 1 : 0) - this.drop) < .004) this.drop = this.shield ? 1 : 0; const U = this.uniforms; if (!this.armed) return;
    const h = this.pipe.outH || this.r?.domElement.height || 1080, w = this.pipe.outW || this.r?.domElement.width || 1920, kind = this.thermal ? 2 : this.night ? 1 : 0, P = this.thermal || this.night, L = this.lens;
    U.uVRnd.value.set((t * 14345.677) % 1, (t * 12345.677) % 1, w / 512, h / 512); U.uVOn.value.set(kind ? 1 : 0, kind, this.gain, this.pipe.plan?.().at(-1)?.[1] === 'scene' ? 1 : 0);
    if (P) { const [cell, asp] = MASK[P.Mask] || MASK.Binocular; U.uVMaskP.value.set(cell, asp, 1 / P.MaskSize, 0); }
    const N = L?.P.kind === 'night' ? L.P : this.night, T = L?.P.kind === 'thermal' ? L.P : this.thermal;
    if (N) { U.uVNight.value.set(N.Intensity, N.NoiseIntensity, N.NoiseScale, 0); U.uVNightC.value.set(...N.Color, 0); }
    if (T) { U.uVTherm.value.set(1, T.MinimumTemperatureValue, T.RampShift, T.DepthFade); U.uVThermB.value.set(PAL[T.RampPalette] ?? 2, T.IsNoisy ? T.NoiseIntensity : 0, L && T.IsPixelated && T.blockAlpha > .1 ? T.blocks : 0, 0); this.mats[0].uniforms.fade.value = T.DepthFade; this.mats[1].uniforms.fade.value = T.DepthFade; this.mats[1].uniforms.warm.value = .72; }
    if (L) U.uVLens.value.set(...L.at.slice(0, 3), L.at[3] > .02 ? L.P.kind === 'thermal' ? 2 : 1 : 0); else U.uVLens.value.set(0, 0, 0, 0);
    const S = this.shield || this.lastShield; if (S) { this.lastShield = S; U.uVVisor.value = S.mask === 'Narrow' ? this.narrow : this.wide; U.uVShield.value.set(this.drop > .003 ? this.drop : 0, .45, S.mask === 'NoMask' ? 0 : 1, 0); }
  }
  // 画完世界 (每个视角一次) 接着调: 把活人和尸体再画一遍热的记号。people: [{ch: Character, dead}]; lens: 这一遍是镜内的
  heat(r, cam, people, lens = false) {
    if (lens && this.loaded && this.lens) { const n = this.lens.P.kind === 'thermal' ? this.hotPass(r, cam, people) : 0; this.pass(r, this.tagS, this.tagC); return n; } return this.loaded && this.thermal ? this.hotPass(r, cam, people) : 0;
  }
  pass(r, scene, cam) { const ac = r.autoClear, sh = r.shadowMap.autoUpdate; r.autoClear = false; r.shadowMap.autoUpdate = false; try { r.render(scene, cam); } finally { r.autoClear = ac; r.shadowMap.autoUpdate = sh; } }
  hotPass(r, cam, people) {
    const keep = new Set();
    for (const { ch, dead } of people) { if (!ch?.root?.visible) continue; for (const { sm } of ch.meshes || []) { if (!sm?.visible || !sm.isSkinnedMesh || sm.nV === 0) continue; let p = this.pairs.get(sm); if (!p) { p = new THREE.SkinnedMesh(sm.geometry, this.mats[0]); p.bindMode = sm.bindMode; p.frustumCulled = false; p.matrixAutoUpdate = p.matrixWorldAutoUpdate = false; this.pairs.set(sm, p); this.hot.add(p); }
      p.geometry = sm.geometry; p.skeleton = sm.skeleton; p.bindMatrix.copy(sm.bindMatrix); p.bindMatrixInverse.copy(sm.bindMatrixInverse); p.matrixWorld.copy(sm.matrixWorld); p.material = this.mats[dead ? 1 : 0]; p.visible = true; keep.add(p); } }
    for (const [sm, p] of this.pairs) if (!keep.has(p)) { p.visible = false; if (!sm.parent) { this.pairs.delete(sm); this.hot.remove(p); } }
    if (keep.size) this.pass(r, this.hot, cam); return keep.size;
  }
  dispose() { this.release?.(); this.release = null; for (const m of [...this.mats, this.tag.material]) m.dispose(); this.tag.geometry.dispose(); for (const t of this.tex || []) t.dispose(); this.pairs.clear(); this.hot.clear(); }
}
