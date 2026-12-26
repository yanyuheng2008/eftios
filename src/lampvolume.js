import * as THREE from '../lib/three.module.js';
import { LampBricks, patchVolume } from './lampbricks.js';
import { exposureUniform } from './lightingpipe.js';

// 室内图 (工厂) 的灯光体积: 场景里全部灯 (日 967 / 夜 874 盏) 离线烘好 (tools/bake_lamps.mjs → lamps.bin, LMP1)。
// 离线端是 Gamma 色彩空间: 屏幕色 = 底色 × ΣE (都是 Gamma 值)。这里取 ΣE 后转线性 (^2.2) × scale (照度单位, 和 lighting.json 的太阳 lux 同一把尺),
// 作为材质的间接光; 场景里的光照探针 (给没打补丁的人物 / 物品 / 第一人称手臂用, 见 updateProbes) 在打了补丁的材质里换掉, 不会算两遍。
// 方向: B 通道 = 按亮度加权的平均来光方向, 长度 = 指向性 d。E(n) = ΣE × mix(FLAT (四面来光), 朗伯 n·l, d)。
// FLAT: 均匀环境是 1/4, 两侧各一盏灯时朝灯的面是 1/2; 取 0.4 (转线性要 2.2 次方, 取 1/4 时走廊里的手和枪接近全黑)。PROBE_MIN: 人物 / 手的照度下限 (lux, 同 scale 的尺)。
const FLAT = 0.4, PROBE_MIN = 2.5;
export class LampVolume {
  constructor(buffer, cfg = {}) {
    const v = new DataView(buffer), magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4)), nx = v.getUint32(4, true), ny = v.getUint32(8, true), nz = v.getUint32(12, true), n = nx * ny * nz;
    if (magic !== 'LMP1' || buffer.byteLength !== 36 + n * 8) throw Error('Invalid lamp volume (LMP1 expected)');
    this.dims = [nx, ny, nz]; this.origin = new THREE.Vector3(v.getFloat32(16, true), v.getFloat32(20, true), v.getFloat32(24, true)); this.cell = v.getFloat32(28, true); this.range = v.getFloat32(32, true);
    this.scale = cfg.scale ?? 100; this.data = new Uint8Array(buffer, 36, n * 8);
    // 两个体积沿第三轴叠成一张 (nx × nz × 2ny), 只占一个采样器
    const t = this.volume = new THREE.Data3DTexture(this.data, nx, nz, ny * 2);
    Object.assign(t, { format: THREE.RGBAFormat, type: THREE.UnsignedByteType, unpackAlignment: 1, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, wrapR: THREE.ClampToEdgeWrapping, generateMipmaps: false, flipY: false });
    t.needsUpdate = true;
    this.uniforms = { sdcLamp: { value: t }, sdcLampO: { value: this.origin }, sdcLampD: { value: new THREE.Vector3(nx, ny, nz) }, sdcLampC: { value: new THREE.Vector3(this.cell, this.range, this.scale) } };
  }
  apply(material) {
    if (!material.isMeshLambertMaterial || material.userData.sdcBakedLighting) return material;
    const previous = material.onBeforeCompile, key = material.customProgramCacheKey.bind(material), uniforms = this.uniforms;
    material.onBeforeCompile = (shader, renderer) => {
      previous?.(shader, renderer); Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSdcWorldPos;\nvarying vec3 vSdcWorldNormal;').replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
          vec4 sdcWorld = vec4(transformed,1.0);
          #ifdef USE_INSTANCING
            sdcWorld = instanceMatrix * sdcWorld;
          #endif
          vSdcWorldPos = (modelMatrix * sdcWorld).xyz;
          vSdcWorldNormal = normalize(inverseTransformDirection(transformedNormal, viewMatrix));`);
      shader.fragmentShader = `uniform highp sampler3D sdcLamp; uniform vec3 sdcLampO; uniform vec3 sdcLampD; uniform vec3 sdcLampC;
        varying vec3 vSdcWorldPos; varying vec3 vSdcWorldNormal;\n` + shader.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
          {
            // 沿几何法线退出半格再采, 免得采到墙里的黑格; 法线用带法线贴图的
            vec3 sdcG = normalize(gl_FrontFacing ? vSdcWorldNormal : -vSdcWorldNormal), sdcN = inverseTransformDirection(normal, viewMatrix);
            vec3 sdcQ = (vSdcWorldPos + sdcG * sdcLampC.x * 0.55 - sdcLampO) / sdcLampC.x + 0.5;   // 格坐标
            vec3 sdcU = vec3(sdcQ.x / sdcLampD.x, sdcQ.z / sdcLampD.z, clamp(sdcQ.y, 0.5, sdcLampD.y - 0.5) / sdcLampD.y * 0.5);
            vec3 sdcS = texture(sdcLamp, sdcU).rgb; sdcS *= sdcS * sdcLampC.y;
            vec3 sdcT = texture(sdcLamp, sdcU + vec3(0.0, 0.0, 0.5)).rgb * 2.0 - 1.0; float sdcL = clamp(length(sdcT), 0.0, 1.0);
            float sdcNL = clamp(dot(sdcN, sdcT / max(sdcL, 1e-3)) * 0.87 + 0.13, 0.0, 1.0);
            vec3 sdcE = sdcS * mix(${FLAT.toFixed(3)}, sdcNL, sdcL);
            // 底色 × 光 + 高光反射都在 Gamma 空间相加 (离线端是 Gamma 色彩空间), 再一起转线性。原来的 pow(E, 2.2) 换成三次多项式
            vec3 sdcAlb = sdcFastGam(diffuseColor.rgb), sdcO = sdcAlb * sdcE;
            #if defined( SDC_GLOSS ) && defined( USE_FOG )
              sdcO += sdcGloss(sdcN, normalize(vSdcFogRel), sdcAlb, sdcFastGam(reflectedLight.directDiffuse * PI / max(diffuseColor.rgb, vec3(1e-4)) / sdcLampC.z), sdcSkyL.xyz, sdcS, sdcT, sdcS * 0.42, sdcS * 0.34, sdcS * 0.22, 1.0);
            #endif
            reflectedLight.indirectDiffuse = sdcFastLin(sdcO) * sdcLampC.z * RECIPROCAL_PI;
          }`);
    };
    material.customProgramCacheKey = () => key() + '|sdc-lamps-v2';
    material.userData.sdcBakedLighting = true; return material;
  }
  // CPU 三线性采样: {S: ΣE (Gamma), D: 方向}
  sample(x, y, z) {
    const [nx, ny, nz] = this.dims, n = nx * ny * nz * 4, d = this.data, c = this.cell, q = [(x - this.origin.x) / c, (y - this.origin.y) / c, (z - this.origin.z) / c].map((v, i) => Math.min([nx, ny, nz][i] - 1.001, Math.max(0, v)));
    const i = q.map(Math.floor), f = q.map((v, k) => v - i[k]), S = [0, 0, 0], D = [0, 0, 0];
    for (let k = 0; k < 8; k++) {
      const w = (k & 1 ? f[0] : 1 - f[0]) * (k & 2 ? f[1] : 1 - f[1]) * (k & 4 ? f[2] : 1 - f[2]); if (!w) continue;
      const o = (((i[1] + (k >> 1 & 1)) * nz + i[2] + (k >> 2 & 1)) * nx + i[0] + (k & 1)) * 4;
      for (let j = 0; j < 3; j++) { S[j] += w * d[o + j] / 255; D[j] += w * (d[n + o + j] / 127.5 - 1); }
    }
    for (let j = 0; j < 3; j++) S[j] *= S[j] * this.range;
    return { S, D };
  }
  // 人物 / 掉落物 / 第一人称手臂没有打补丁: 把相机处的灯光写进场景的 LightProbe (L1), 0.1 s 一次, 平滑过渡
  updateProbes(eye, probes, dt, separateGun = false) {
    const gun = separateGun && probes[1];
    this.t = (this.t || 0) - dt;
    if (this.t <= 0 || !this.cur || (gun && !this.gun?.cur)) {
      this.t = .1;
      const sample = this.sample(eye.x, eye.y, eye.z);
      probeGoal(this, sample, this.scale);
      // 同一份取样。房间、人物、地上的物件仍用原值，只有第一人称探针压亮部。
      if (gun) probeGoal(this.gun ??= {}, gunLight({ S: [...sample.S], D: sample.D }), this.scale);
    }
    const k = 1 - Math.exp(-dt * 8);
    smoothProbe(this, k);
    if (gun) smoothProbe(this.gun, k);
    for (let i = 0; i < probes.length; i++) if (probes[i]) {
      writeProbe(probes[i], gun && i === 1 ? this.gun.cur : this.cur);
    }
  }
  dispose() { this.volume.dispose(); }
}
// 光影第三版 (tools/bake_gi.mjs → lamps.gi.bin, gzip 的 LMB1 分块体积): 灯有软遮挡、环境光有遮蔽、带一次反弹。贴墙贴地的地方格子细 (0.5 m), 空处粗。
// 和上面的整块体积接口一样 (apply / sample / updateProbes / scale); apply 也接人物、掉落物、门的材质, 各按自己所在的位置取光, 不再全用镜头处的。
// 着色在 lightingpipe.js 的 SDC_FIELD 一段。A 通道 = 开阔度 (四周 5 米内有多空), 给反射用
function probeGoal(state, { S, D }, scale) {
  const l = Math.min(1, Math.hypot(...D)), lin = v => Math.pow(Math.max(0, v), 2.2) * scale;
  // 朝来光方向 / 背向的照度 → L0 + L1
  const top = Math.max(...S, 1e-3), floor = S.map(s => PROBE_MIN * s / top * Math.min(1, top * 6));
  const hi = S.map((s, j) => Math.max(floor[j], lin(s * (FLAT + (1 - FLAT) * l))));
  const lo = S.map((s, j) => Math.max(floor[j] * .6, lin(s * FLAT * (1 - l) + s * .13 * l)));
  const u = l > 1e-3 ? D.map(v => v / l) : [0, 1, 0];
  state.goal = { avg: hi.map((h, j) => (h + lo[j]) / 2), amp: hi.map((h, j) => (h - lo[j]) / 2), u };
  state.cur ||= structuredClone(state.goal);
}
function smoothProbe({ cur, goal }, k) {
  for (const f of ['avg', 'amp', 'u']) for (let j = 0; j < 3; j++) cur[f][j] += (goal[f][j] - cur[f][j]) * k;
}
function writeProbe(p, c) {
  // THREE.LightProbe: E(n) = 0.886227·c0 + 2·0.511664·(c1·y + c2·z + c3·x)
  const C = p.sh.coefficients, i = 1 / (p.intensity || 1);
  C[0].fromArray(c.avg).multiplyScalar(i / .886227);
  for (let j = 0; j < 3; j++) C[j + 1].fromArray(c.amp).multiplyScalar(c.u[(j + 1) % 3] * i / 1.023328);
  for (let j = 4; j < 9; j++) C[j].set(0, 0, 0);
}
const FIELD_GLSL = `#define SDC_FIELD
uniform highp sampler3D sdcFIx; uniform highp sampler3D sdcFTx; uniform highp vec3 sdcFO; uniform highp vec3 sdcFN; uniform highp vec3 sdcFT; uniform highp vec4 sdcFK; uniform float sdcFL; uniform float sdcFQ;
// 存的开方值 → ΣE: 亮处软压 (灯底下不再一片白), 暗处垫一点底光 (sdcFL)。CPU 版在 LampField.sample, 要一起改
vec3 sdcFdec(vec3 a) { a *= a * sdcFK.y; return a / (1.0 + sdcFQ * max(a.r, max(a.g, a.b))) + sdcFL; }
varying vec3 vSdcInPos; varying vec3 vSdcInNrm; vec3 sdcFS; vec3 sdcFD; float sdcFA;
// 只要亮度不要方向 (反射、空气光): 少一次采样
vec3 sdcFieldS(vec3 at) {
  highp vec3 p = ((at - sdcFO) * sdcFK.x).xzy; vec4 e = floor(textureLod(sdcFIx, (floor(p) + 0.5) / sdcFN, 0.0) * 255.0 + 0.5); if (e.a > 27.5) return vec3(sdcFL);
  vec3 a = textureLod(sdcFTx, (e.xyz * 8.0 + 0.5 + fract(p * (e.a < 0.5 ? 1.0 : exp2(1.0 - e.a))) * 7.0) / sdcFT, 0.0).rgb; return sdcFdec(a);
}
void sdcField(vec3 at) {
  highp vec3 p = ((at - sdcFO) * sdcFK.x).xzy; vec4 e = floor(textureLod(sdcFIx, (floor(p) + 0.5) / sdcFN, 0.0) * 255.0 + 0.5); sdcFS = vec3(0.0); sdcFD = vec3(0.0); sdcFA = 1.0; if (e.a > 27.5) return;
  highp vec3 q = (e.xyz * 8.0 + 0.5 + fract(p * (e.a < 0.5 ? 1.0 : exp2(1.0 - e.a))) * 7.0) / sdcFT; vec4 a = textureLod(sdcFTx, q, 0.0); sdcFS = sdcFdec(a.rgb); sdcFA = a.a;
  #ifndef SDC_LEAF_V
    float near = 1.0 - smoothstep(12.0, 18.0, distance(at, cameraPosition)); if (near > 0.0) { q.z += sdcFK.w; sdcFD = (textureLod(sdcFTx, q, 0.0).rgb * 2.0 - 1.0) * near; }   // 来光方向: 远处看不出来, 叶子也不需要, 少取一次
  #endif
}
float sdcFE(vec3 n) { float l = clamp(length(sdcFD), 0.0, 1.0); return mix(${FLAT.toFixed(3)}, clamp(dot(n, sdcFD / max(l, 1e-3)) * 0.87 + 0.13, 0.0, 1.0), l); }
`;
// 第一人称的手和枪整个只取镜头那一点的光。眼睛凑到灯跟前时 (工厂 0 号门内的绿色补光挂在 3.07 米, 正好齐眼, 离出生点 0.7 米) 那一点有 2.3, 半米外的枪照原版逐点算只有 0.7,
// 整把枪就顶成荧光绿 (2026-12-23 玩家录屏, analysis/barreltrap/REPORT.md)。超过 0.9 的部分只留两成, 颜色比例不变; 平常的亮度不受影响
export const gunLight = r => { const m = Math.max(...r.S), k = m > .9 ? (.9 + (m - .9) * .2) / m : 1; for (let i = 0; i < 3; i++) r.S[i] *= k; return r; };
export class LampField extends LampBricks {
  constructor(buffer, cfg = {}) {
    super(buffer); this.field = true; this.gain = cfg.gain ?? 1; this.low = cfg.low ?? .03; this.knee = cfg.knee ?? 0; this.scale = cfg.scale ?? 100; const V = this.uniforms;
    this.uniforms = { sdcFIx: V.sdcBrickIx, sdcFTx: V.sdcBricks, sdcFO: { value: this.origin }, sdcFN: V.sdcBrN, sdcFT: V.sdcBrT, sdcFL: { value: this.low }, sdcFQ: this.press = { value: .16 }, sdcFK: { value: new THREE.Vector4(1 / (this.cell * 7), this.range * (cfg.gain ?? 1), this.scale, V.sdcBrL.value.x) } };
  }
  apply(material) { if (material.userData.sdcBakedLighting) return material; return patchVolume(material, this.uniforms, FIELD_GLSL, '|sdc-field-6'); }
  // 第一人称手臂 / 枪和地上的枪共用材质, 视角场景的坐标不是世界坐标: 那一遍改用探针 (updateProbes), z < 0 = 不查体积
  viewPass(on) { this.uniforms.sdcFK.value.z = on ? -this.scale : this.scale; }
  setStyle() {}
  // 暗处自动曝光拉到三倍多 (离线端上限 .9), 灯下一片就顶成纯白, 墙砖花纹全没了 (2026-12-23 实验室配电室、隧道): 曝光越高亮处收得越多, 暗处几乎不变。lighting.json 的 lamps.knee, 没写 = 0 = 原样
  updateProbes(eye, probes, dt) { this.press.value = .16 + this.knee * Math.max(0, Math.sqrt(exposureUniform.value * this.scale / Math.PI) - 1); LampVolume.prototype.updateProbes.call(this, eye, probes, dt, true); }
  sample(x, y, z) { const r = super.sample(x, y, z); const m = 1 + this.press.value * Math.max(...r.S) * this.gain; for (let i = 0; i < 3; i++) r.S[i] = r.S[i] * this.gain / m + this.low; return r; }
}
async function gunzip(b) { const u = new Uint8Array(b, 0, 2); return u[0] === 0x1f && u[1] === 0x8b ? new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() : b; }
export const lampsFrom = (b, cfg) => String.fromCharCode(...new Uint8Array(b, 0, 3)) === 'LMB' ? new LampField(b, cfg) : new LampVolume(b, cfg);
export async function loadLampVolume(base, cfg) { const r = await fetch(`${base}/${cfg.file || 'lamps.bin'}`); if (!r.ok) throw Error('lamps HTTP ' + r.status); return lampsFrom(await gunzip(await r.arrayBuffer()), cfg); }
