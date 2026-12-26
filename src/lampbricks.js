// lampbricks.js - 室外大图 (有时间天气光照的图) 的场景灯 + 室内遮光: 稀疏分块体积 (tools/bake_lamp_bricks.mjs → maps_pc/_shared/tod/<图>.lamps.bin, 格式写在那个文件头)
// 只在有灯光 / 遮光变化的地方存小块: 索引 3D 图 (每格 4.2 m, 查块的坐标 / 类型 / 格距倍数) + 块图集 (三段: ΣE + 遮光、来光方向、遮光的方向项) = 2 个采样器, 每像素 2 次采样, 有灯处 3 次, 灯和门窗光都有处 4 次。
// 遮光带一阶方向项 (a + g·n): 白天靠门窗处变亮是离线端的门窗光源 (AnalyticSource) 把遮光乘小的结果, 朝窗的面亮、背窗的面暗。
// 灯是 Gamma 空间直接相加的 (离线端延迟渲染的灯光通道): lightingpipe.js 的 TOD_LIGHTS 里 贴图 × (环境光 × (1 − 遮光) + 灯)。
// 接口和 todlight.js 的 IndoorVolume 一样 (apply / at / viewScale / uniforms.sdcAmbUp / sdcInScale / dispose), 多了 light() 和 viewProbe()。
import * as THREE from '../lib/three.module.js';
import { LAMP_KNEE, exposureUniform, styleUniforms } from './lightingpipe.js';

// 同 lampvolume.js: 没有方向的光按 FLAT 算; 有方向的按朗伯, 背面留一点
const FLAT = .4, WRAP = .13, OFFSET = .6, FLAT0 = 28, STEP = [[1, 1, 1], [2, 2, 1], [2, 2, 2], [4, 4, 4]];   // STEP: 块的格距倍数 (x, z, y), 同 bake_lamp_bricks.mjs
const gam = c => c <= .0031308 ? Math.max(0, c) * 12.92 : 1.055 * c ** (1 / 2.4) - .055, lin = c => c <= .04045 ? Math.max(0, c) / 12.92 : ((c + .055) / 1.055) ** 2.4;

// 给材质接上体积采样 (世界坐标 / 法线 varying + glsl 里的 sdcShade)。物品 / 枪 / 人物的材质几张图共用: 换了图 (另一套 uniforms) 就从原样重接
const patched = new WeakMap();
let current = null, epoch = 0;
export function patchVolume(material, uniforms, glsl, tag) {
  if (!(material.isMeshLambertMaterial || material.isMeshPhongMaterial || material.isMeshStandardMaterial) || material.userData.water) return material;
  const was = patched.get(material); if (was?.uniforms === uniforms) return material;
  const previous = was ? was.compile : material.onBeforeCompile, key = was ? was.key : material.customProgramCacheKey.bind(material); patched.set(material, { uniforms, compile: previous, key });
  // 换了一张图 (参数表换了) 就换一个程序键: 键不变时 Three 直接拿这个材质编过的程序, 不再调 onBeforeCompile, 贴图还是上一张图的。
  //   号是全局的「第几份参数表」, 不是这个材质自己重接过几次: 人物材质跨局共用, 各自重接的次数不一样, 键就五花八门, 部署时预热的那份对不上, 第二局起每遇到一种就现场编 (iPad 实验室 107 毫秒)
  if (uniforms !== current) { current = uniforms; epoch++; } tag = '#' + epoch + tag;
  const glass = String(key()).includes('|sdc-glass');   // EFT 玻璃 (meshworld.glassAlpha): 原版走前向渲染, 环境光不乘室内遮光 (那只作用在延迟渲染的不透明物体上)
  material.onBeforeCompile = (sh, r) => {
    previous?.(sh, r); Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSdcInPos;\nvarying vec3 vSdcInNrm;')
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
          { vec4 sdcW = vec4(transformed, 1.0);
          #ifdef USE_BATCHING
            sdcW = batchingMatrix * sdcW;
          #endif
          #ifdef USE_INSTANCING
            sdcW = instanceMatrix * sdcW;
          #endif
          vSdcInPos = (modelMatrix * sdcW).xyz; vSdcInNrm = normalize(inverseTransformDirection(transformedNormal, viewMatrix)); }`);
    // 树叶 / 草 (SDC_LEAF 写在材质自己那段, 在这段后面, 所以另立一个名字放最前): 少取两次, 叶子上看不出方向
    const leaf = /#define SDC_LEAF\b/.test(sh.fragmentShader) ? '#define SDC_LEAF_V\n' : '';
    sh.fragmentShader = (glass ? '#define SDC_GLASS\n' : '') + leaf + glsl + sh.fragmentShader;
  };
  material.customProgramCacheKey = () => key() + tag; material.userData.sdcIndoor = true; material.needsUpdate = true;
  return material;
}

const GLSL = `#define SDC_INDOOR
        #define SDC_LAMPS
        uniform highp sampler3D sdcBrickIx; uniform highp sampler3D sdcBricks; uniform vec3 sdcBrO; uniform vec3 sdcBrN; uniform vec3 sdcBrT; uniform vec2 sdcBrL; uniform vec3 sdcBrK; uniform vec3 sdcAmbUp; uniform float sdcInScale;
        varying vec3 vSdcInPos; varying vec3 vSdcInNrm; vec3 sdcLampS; vec3 sdcLampD; float sdcGlow; uniform float sdcFloor;
        float sdcShade(vec3 n) {
          // 沿几何法线外移 0.6 m 再采样: 外墙面取到室外的值, 内墙面取到室内的值, 也不会采到墙里的黑格
          vec3 p = ((vSdcInPos + normalize(gl_FrontFacing ? vSdcInNrm : -vSdcInNrm) * ${OFFSET.toFixed(2)} - sdcBrO) * sdcBrK.x).xzy;
          vec4 e = floor(textureLod(sdcBrickIx, (floor(p) + 0.5) / sdcBrN, 0.0) * 255.0 + 0.5); sdcLampS = vec3(0.0); sdcLampD = vec3(0.0); sdcGlow = 1.0;
          if (e.a > ${FLAT0 - 1}.5) return (e.a - ${FLAT0}.0) / ${255 - FLAT0}.0 * sdcInScale;
          float m = mod(e.a, 4.0); vec3 q = (e.xyz * 8.0 + 0.5 + fract(p * exp2(-vec3(ceil(m * 0.5), ceil(m * 0.5), max(m - 1.0, 0.0)))) * 7.0) / sdcBrT; vec4 a = textureLod(sdcBricks, q, 0.0);
          if (e.a > 3.5 && e.a < 19.5) return dot(a, vec4(equal(vec4(floor(e.a * 0.25) - 1.0), vec4(0.0, 1.0, 2.0, 3.0)))) * sdcInScale;
          vec3 g = vec3(0.5);
          if (e.a > 19.5 && e.a < 23.5) g = a.rgb;
          #ifdef SDC_LEAF_V
          else sdcLampS = a.rgb * a.rgb * sdcBrK.y * sdcBrK.z;
          return clamp(a.a, 0.0, 1.0) * sdcInScale;
          #else
          else { sdcLampS = a.rgb * a.rgb * sdcBrK.y * sdcBrK.z; vec4 d = textureLod(sdcBricks, q + vec3(0.0, 0.0, sdcBrL.x), 0.0); sdcLampD = d.rgb * 2.0 - 1.0; sdcGlow = d.a; if (e.a > 23.5) g = textureLod(sdcBricks, q + vec3(0.0, 0.0, sdcBrL.y), 0.0).rgb; }
          return clamp(a.a + dot(g * 2.0 - 1.0, n), 0.0, 1.0) * sdcInScale;
          #endif
        }
        vec3 sdcLampE(vec3 n) { float l = clamp(length(sdcLampD), 0.0, 1.0); return sdcLampS * mix(${FLAT.toFixed(2)}, clamp(dot(n, sdcLampD / max(l, 1e-3)) * ${(1 - WRAP).toFixed(2)} + ${WRAP.toFixed(2)}, 0.0, 1.0), l); }
        `;

// LMB3 → LMB4: tools/lightbake/compact.mjs 的成对梯度图集。查表、颜色、方向、遮光都是原精度。
// LMB2 (tools/lightbake/common.mjs 的 pack2, 分通道 + 差分, 下载小三成) → LMB1
export function unpackBricks(buffer) {
  const v = new DataView(buffer); const magic=v.getUint32(0,false); if (magic!==0x4c4d4232&&magic!==0x4c4d4233) return buffer; const u = i => v.getUint32(4 + 4 * i, true), n = u(0) * u(1) * u(2) * 4, ax = u(4), az = u(5), H = u(6) + u(7) + u(8), w = ax * 8, h = az * 8, src = new Uint8Array(buffer), out = new Uint8Array(buffer.byteLength), T = 60 + n; if (!H || !ax || !az || T+ax*az*H*2048!==buffer.byteLength) throw Error('Invalid lamp brick layout'); out.set(src.subarray(0, T)); out[3] = magic===0x4c4d4233 ? 0x34 : 0x31;
  let o = T; for (let c = 0; c < 4; c++) for (let Y = 0; Y < H; Y++) for (let Z = 0; Z < az; Z++) for (let X = 0; X < ax; X++) { let row = 0; for (let y = 0; y < 8; y++) for (let z = 0; z < 8; z++) { let q = T + (((Y * 8 + y) * h + Z * 8 + z) * w + X * 8) * 4 + c, last = row; for (let x = 0; x < 8; x++, q += 4) { last = last + src[o++] & 255; out[q] = last; if (!x) row = last; } } }
  return out.buffer;
}
// 只有成对图集用这段着色器，其他图不增加指令、采样或 uniform。
const PAIR_GLSL=GLSL.replace('if (e.a > 23.5) g = textureLod(sdcBricks, q + vec3(0.0, 0.0, sdcBrL.y), 0.0).rgb;', `
  if (e.a > 23.5) {
    float offset = floor((e.z + 1.0) * 0.5) * 8.0 / sdcBrT.z;
    vec4 pairG = textureLod(sdcBricks, q + vec3(0.0, 0.0, sdcBrL.y-offset), 0.0);
    vec2 xz = mod(e.z,2.0) < 0.5 ? pairG.rg : pairG.ba;
    g = vec3(xz.x,d.a,xz.y);
    sdcGlow = 1.0;
  }`);
export class LampBricks {
  constructor(buffer, { cabin = false } = {}) {
    this.cabin = cabin;
    buffer = unpackBricks(buffer);
    const v = new DataView(buffer), u = i => v.getUint32(4 + 4 * i, true), f = i => v.getFloat32(40 + 4 * i, true), [nx, nz, ny, count, ax, az, ay, by, cy] = [0, 1, 2, 3, 4, 5, 6, 7, 8].map(u), n = nx * nz * ny * 4, H = ay + by + cy, T = ax * az * H * 512 * 4;
    const magic=String.fromCharCode(...new Uint8Array(buffer,0,4));
    this.paired=magic==='LMB4';
    if ((!this.paired&&magic!=='LMB1') || buffer.byteLength !== 60 + n + T) throw Error('Invalid lamp bricks');
    this.lamps = true; this.count = count; this.dims = [nx, nz, ny]; this.origin = new THREE.Vector3(f(0), f(1), f(2)); this.cell = f(3); this.range = f(4); this.atlas = [ax * 8, az * 8, H * 8]; this.dirAt = ay * 8; this.gAt = (ay + by) * 8;
    this.index = new Uint8Array(buffer, 60, n); this.data = new Uint8Array(buffer, 60 + n, T);
    const tex = (d, w, h, z, filter) => { const t = new THREE.Data3DTexture(d, w, h, z); Object.assign(t, { format: THREE.RGBAFormat, type: THREE.UnsignedByteType, unpackAlignment: 1, minFilter: filter, magFilter: filter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, wrapR: THREE.ClampToEdgeWrapping, generateMipmaps: false, flipY: false }); t.needsUpdate = true; return t; };
    this.indexTexture = tex(this.index, nx, nz, ny, THREE.NearestFilter); this.texture = tex(this.data, ...this.atlas, THREE.LinearFilter);
    // sdcBrK = 1/块边长, 量程, 灯光倍数 (风格)
    this.uniforms = { sdcBrickIx: { value: this.indexTexture }, sdcBricks: { value: this.texture }, sdcBrO: { value: this.origin }, sdcBrN: { value: new THREE.Vector3(nx, nz, ny) }, sdcBrT: { value: new THREE.Vector3(...this.atlas) }, sdcBrL: { value: new THREE.Vector2(ay / H, (ay + by) / H) },
      sdcBrK: { value: new THREE.Vector3(1 / (this.cell * 7), this.range, 1) }, sdcAmbUp: { value: new THREE.Vector3(.3, .3, .3) }, sdcInScale: { value: 1 }, sdcFloor: { value: 0 } };
  }
  get bytes() { return this.index.length + this.data.length; }
  setStyle(st) { this.uniforms.sdcInScale.value = st.indoor; this.uniforms.sdcBrK.value.z = st.lamp ?? 1; }
  // 一点的 { shade, G: 遮光 = shade + G·n (没乘风格), S: ΣE (Gamma, 没乘倍数), D: 来光方向 (长度 = 指向性) }, 和着色器同一套
  sample(x, y, z) {
    const [nx, nz, ny] = this.dims, k = 1 / (this.cell * 7), p = [(x - this.origin.x) * k, (z - this.origin.z) * k, (y - this.origin.y) * k], i = p.map((v, j) => Math.min([nx, nz, ny][j] - 1, Math.max(0, Math.floor(v)))), o = ((i[2] * nz + i[1]) * nx + i[0]) * 4, ix = this.index, a = ix[o + 3];
    const S = [0, 0, 0], D = [0, 0, 0], G = [0, 0, 0]; if (a >= FLAT0) return { shade: (a - FLAT0) / (255 - FLAT0), S, D, G };
    const st = STEP[a & 3], type = a >> 2, lit = type === 0 || type === 6, ch = type >= 1 && type <= 4 ? type - 1 : 3, gAt = type === 5 ? 0 : type === 6 ? this.gAt : -1, q = p.map((v, j) => { const w = v / st[j]; return ix[o + j] * 8 + (w - Math.floor(w)) * 7; }), c = q.map(Math.floor), f = q.map((v, j) => v - c[j]), [w, h] = this.atlas, d = this.data; let shade = 0;
    const paired=this.paired&&type===6, delta=paired?((ix[o+2]+1)>>1)*8:0, chG=(ix[o+2]&1)*2;
    for (let e = 0; e < 8; e++) {
      const g = (e & 1 ? f[0] : 1 - f[0]) * (e >> 1 & 1 ? f[1] : 1 - f[1]) * (e >> 2 ? f[2] : 1 - f[2]); if (!g) continue;
      const t = (((c[2] + (e >> 2)) * h + c[1] + (e >> 1 & 1)) * w + c[0] + (e & 1)) * 4, b = t + this.dirAt * w * h * 4; shade += g * d[t + ch] / 255;
      for (let j = 0; j < 3; j++) { if (lit) { S[j] += g * d[t + j] / 255; D[j] += g * (d[b + j] / 127.5 - 1); } if (gAt >= 0) {
          const offset=paired ? (j===1?b+3:t+(gAt-delta)*w*h*4+chG+(j>>1)) : t+gAt*w*h*4+j;
          G[j] += g * (d[offset] / 127.5 - 1);
        } }
    }
    for (let j = 0; j < 3; j++) S[j] *= S[j] * this.range; return { shade, S, D, G };
  }
  // 画第一人称场景前后开关: 手臂 / 枪和地上的枪共用材质, 视角场景的坐标不是世界坐标, 那一遍不查体积 (光在 viewProbe 里)
  viewPass(on) { this.uniforms.sdcBrK.value.x = on ? 0 : 1 / (this.cell * 7); }
  at(x, y, z) { return this.sample(x, y, z).shade; }
  viewScale(x, y, z, s = this.at(x, y, z)) { const k = 1 - s * this.uniforms.sdcInScale.value; return k * (1 + .85 * (1 - k ** 1.54)); }
  // 视角场景 (第一人称手臂 / 枪) 的材质没接体积: 把镜头处的 环境光 × 遮光 + 灯 换算成一只 LightProbe。灯是 Gamma 相加的, 所以先在 32 个方向上算出 Gamma 结果, 转线性后再拟合 9 个 SH 系数
  viewProbe(target, base, x, y, z, dt) {
    if ((this.vt = (this.vt ?? 0) - dt) <= 0 || !this.vGoal) {
      this.vt = .1; const { shade, S, D, G } = this.sample(x, y, z), up = this.uniforms.sdcAmbUp.value.toArray(), sc = this.uniforms.sdcInScale.value, g0 = this.uniforms.sdcBrK.value.z, gain = g0 / (1 + (styleUniforms.soft.value ? Math.max(.3 * S[0] + .59 * S[1] + .11 * S[2], .8 * Math.max(...S)) * g0 * exposureUniform.value * LAMP_KNEE : 0))   /* 和世界里的灯同样收一收 (lightingpipe.js) */, l = Math.min(1, Math.hypot(...D)), out = Array.from({ length: 9 }, () => [0, 0, 0]), F = shFit(), co = base.sh.coefficients;
      for (let i = 0; i < F.dirs.length; i++) {
        const n = F.dirs[i], b = F.basis[i], nl = Math.min(1, Math.max(0, l > 1e-3 ? (n[0] * D[0] + n[1] * D[1] + n[2] * D[2]) / l * (1 - WRAP) + WRAP : 0)), e = FLAT + (nl - FLAT) * l, K = 1 - Math.min(1, Math.max(0, shade + G[0] * n[0] + G[1] * n[1] + G[2] * n[2])) * sc, m = 1 - K ** 1.54;
        for (let c = 0; c < 3; c++) { let irr = 0; for (let j = 0; j < 9; j++) irr += co[j].getComponent(c) * b[j]; const amb = gam(irr * base.intensity), v = lin((amb + (up[c] - amb) * m) * K + S[c] * gain * e); for (let j = 0; j < 9; j++) out[j][c] += F.inv[j][i] * v; }
      }
      this.vGoal = out; this.vCur ||= out.map(v => [...v]);
    }
    const m = 1 - Math.exp(-dt * 8); target.intensity = 1; this.vCur.forEach((v, j) => { for (let c = 0; c < 3; c++) v[c] += (this.vGoal[j][c] - v[c]) * m; target.sh.coefficients[j].fromArray(v); });
  }
  apply(material) {
    const source = this.paired ? PAIR_GLSL : GLSL;
    const tag = this.paired ? '|sdc-lamps-g2' : '|sdc-lamps-b2';
    return patchVolume(material, this.uniforms, this.cabin ? '#define SDC_CABIN\n' + source : source, this.cabin ? tag + '-cabin' : tag);
  }
  // 换成另一份数据 (合闸前 / 后): 材质引用的 uniform 对象不变, 只换里面的值, 不用重接材质; 风格的倍数留着
  swap(buffer) {
    const b = new LampBricks(buffer), U = this.uniforms, V = b.uniforms;
    if (this.paired!==b.paired) { b.dispose(); throw Error('Mismatched power atlas layout'); }
    this.dispose();
    for (const k of ['count', 'dims', 'cell', 'range', 'atlas', 'dirAt', 'gAt', 'index', 'data', 'texture', 'indexTexture']) this[k] = b[k];
    this.origin.copy(b.origin); U.sdcBrickIx.value = b.indexTexture; U.sdcBricks.value = b.texture; for (const k of ['sdcBrN', 'sdcBrT', 'sdcBrL']) U[k].value.copy(V[k].value);
    U.sdcBrK.value.x = V.sdcBrK.value.x; U.sdcBrK.value.y = V.sdcBrK.value.y; this.vt = 0;
  }
  dispose() { this.texture.dispose(); this.indexTexture.dispose(); }
  // 整张图不要了 (main.js dropMap): 人、枪、物品的材质跨图留着, 还拿着这组 uniform, 一份体积 24–36 MB 就跟着放不掉。换成一格「没有灯、没有遮光」的空壳
  free() { this.dispose(); for (const u of Object.values(this.uniforms)) if (u.value?.isData3DTexture) u.value = empty(); }   // 按类型换: 室内图 (LampField) 的参数名和这里不一样
}
let none = null;
const empty = () => { if (!none) { none = new THREE.Data3DTexture(new Uint8Array([0, 0, 0, FLAT0]), 1, 1, 1); none.format = THREE.RGBAFormat; none.unpackAlignment = 1; none.needsUpdate = true; } return none; };

// Three 的 shGetIrradianceAt 基函数在 32 个方向上的最小二乘拟合矩阵
let fit = null;
export function shFit() {
  if (fit) return fit; const N = 32, dirs = Array.from({ length: N }, (_, i) => { const y = 1 - (2 * i + 1) / N, r = Math.sqrt(1 - y * y), a = i * 2.399963; return [r * Math.cos(a), y, r * Math.sin(a)]; });
  const basis = dirs.map(([x, y, z]) => [.886227, 1.023328 * y, 1.023328 * z, 1.023328 * x, .858086 * x * y, .858086 * y * z, .743125 * z * z - .247708, .858086 * x * z, .429043 * (x * x - y * y)]);
  const M = Array.from({ length: 9 }, (_, i) => [...Array.from({ length: 9 }, (_, j) => basis.reduce((s, b) => s + b[i] * b[j], 0)), ...basis.map(b => b[i])]);   // 正规方程 [BᵀB | Bᵀ], 高斯消元
  for (let i = 0; i < 9; i++) { let p = i; for (let r = i; r < 9; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r; [M[i], M[p]] = [M[p], M[i]]; const d = M[i][i]; for (let c = i; c < 9 + N; c++) M[i][c] /= d; for (let r = 0; r < 9; r++) if (r !== i) { const k = M[r][i]; if (k) for (let c = i; c < 9 + N; c++) M[r][c] -= k * M[i][c]; } }
  return fit = { dirs, basis, inv: M.map(r => r.slice(9)) };
}
