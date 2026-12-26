// pcterrain.js - PC 离线端 (EFT) 的 Unity 地形: 地形块网格 + MicroSplat 着色 (tools/export_unity_terrain.py → assets/maps_pc/<map>/terrain/)
//
// 着色照离线端 MicroSplat (关键字 _MICROTERRAIN _USEGRADMIP _MAX12TEXTURES _PERTEXUVSCALEOFFSET _PERTEXBRIGHTNESS _PERTEXCONTRAST):
//   1. 3 张权重图 (12 层) 里每个像素取权重最大的 4 层;
//   2. 每层 uv = 地形 uv × _UVScale × 该层 UV 缩放 + 偏移, 用同一套导数 (textureGrad) 采颜色数组 (RGB + 高度 A) 和 NormalSAO 数组
//      (A、G = 法线 xy, R = 光滑度, B = AO); 颜色先按该层对比度 ((c - .5)·k + .5)、亮度 (+b) 调整 (gamma 值上算, 离线端是 Gamma 色彩空间);
//   3. 高度混合 (MicroSplat ComputeWeights): w·max(h, .001) → 以最大值为准、过渡宽度 = _Contrast·最大值 → 归一;
//   4. 混合后的颜色从 gamma 转线性, 交给 Lambert + 本项目的光照管线 (太阳 / 天光 / 雾 / 曝光 / 柔和风格 / 烘焙体积); AO 只压间接光。
//   地形法线是逐像素的 (Unity 实例化地形 m_DrawInstanced = 1 用的是高度图生成的法线图), 这里在载入时从高度算一张法线图;
//   切线空间照 Unity 地形: T = cross(N, +Z_unity), w = -1 → 本项目坐标里 T = cross(+Z, N), B = cross(N, T)。
//   光滑度 (R) 给高光那半光用: 离线端地面是 漫反射 .779 + 高光 F0 .221, 算式在 lightingpipe.js 的 SDC_GROUND。
// 采样器: 权重数组 + 颜色数组 + NormalSAO 数组 + 地形法线图 = 4 个 (外加 Three 的日影, 有 Lite 烘焙光照时再加 1), 远低于 iPhone 的 16。
//
// 网格: 每块地形 (1025² 高度) 分成 8×8 块, 每块 128 格; 每块按屏幕误差 (导出时算好的每级最大高度误差 ÷ 距离) 选 LOD (步长 1–32),
// 和相邻块 LOD 不同时把细的一边的边上顶点压到粗的一边的折线上 (没有裂缝, 不用裙边); 有地形洞的块固定最细一级并去掉洞里的三角形。
// 相邻两块地形的共用边在离线端数据里最多差 0.25 m (海关), 载入时取两边平均。
// 省开销 (画面不变): 没有洞的块同一级共用一份索引; 换 LOD 由 pump() 每帧做一点, 没轮到的继续画旧级别 (接边按「正在画的级别」shown 算);
// 同一块地形里 2×2 块都到第 2 级以下 (≥ MERGE_LOD) 就拼成一个网格画 (顶点和三角形原样拼接, 少一半左右绘制次数)。
import * as THREE from '../lib/three.module.js';
import { styleUniforms } from './lightingpipe.js';
import { PcGrass, stillGroup } from './pcgrass.js';
import { adaptIndex } from './terrainmesh.js';   // 按起伏省三角形
import { PX } from './outdoor.js';
import { pool } from './workpool.js';   // 后台线程池
import { MOBILE } from './platform.js';

export const TERRAIN_OWN_SAMPLERS = 4;
const PIXEL_ERROR = 3;          // LOD 允许的屏幕误差 (像素, 1080p 等效; 误差 = 导出时每块顶点误差的 99.9 分位)
const FOV = 65;                 // 原版垂直 FOV (raid.js VIEW.fov)
const MERGE_LOD = 2;            // 2×2 块都在这一级或更粗时拼成一个网格
const FIT_LOD = 3;              // 这一级和更细的按起伏省三角形 (再粗的本来就没几个)
const NEAR_READY = 200;         // 部署时这么多米以内的块把前后一级的几何也先建好
const LOW_AO = '0.86';          // 低档不采 NormalSAO: AO 用这套贴图 12 层的平均值 (各层 0.77–0.93)

async function fetchBuffer(url) {
  const r = await fetch(url);
  if (!r.ok) throw Error(url + ' HTTP ' + r.status);
  let buf = await r.arrayBuffer();
  const h = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (h[0] === 0x1f && h[1] === 0x8b) buf = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  return buf;
}

// ---------- 文件格式 ----------
export function parseTile(buf) {
  const dv = new DataView(buf); if (String.fromCharCode(...new Uint8Array(buf, 0, 4)) !== 'TRN1') throw Error('not TRN1');
  const u = i => dv.getUint32(4 + 4 * i, true), f = i => dv.getFloat32(36 + 4 * i, true);
  const res = u(1), ares = u(2), nControl = u(3), flags = u(4), chunk = u(5), nLod = u(6);
  const pos = [f(0), f(1), f(2)], size = [f(3), f(4), f(5)];
  const nc = (res - 1) / chunk; let o = 68;
  const err = new Float32Array(buf, o, nc * nc * nLod); o += err.byteLength;
  const range = new Float32Array(buf, o, nc * nc * 2); o += range.byteLength;
  const h16 = new Uint16Array(buf, o, res * res); o += h16.byteLength; o = (o + 3) & ~3;
  let holes = null; if (flags & 1) { holes = new Uint8Array(buf, o, (res - 1) * (res - 1)); o += holes.byteLength; o = (o + 3) & ~3; }
  const control = new Uint8Array(buf, o, nControl * ares * ares * 4);
  return { res, ares, nControl, chunk, nLod, nc, pos, size, err, range, h16, holes, control };
}

export function parseTXA(buf) {
  const dv = new DataView(buf); if (String.fromCharCode(...new Uint8Array(buf, 0, 4)) !== 'TXA1') throw Error('not TXA1');
  const u = i => dv.getUint32(4 + 4 * i, true);
  const fmt = u(1), block = [u(2), u(3)], w = u(4), h = u(5), depth = u(6), mips = u(7);
  let o = 36; const levels = [];
  for (let i = 0; i < mips; i++) { const n = dv.getUint32(o, true); o += 4; levels.push({ data: new Uint8Array(buf, o, n), width: Math.max(1, w >> i), height: Math.max(1, h >> i) }); o = (o + n + 3) & ~3; }
  return { fmt, block, w, h, depth, levels };
}

// 没有 S3TC / ASTC 的设备: BC3 (DXT5) 解成 RGBA8 (只解第 0 级, mip 由 GPU 生成)
export function decodeBC3(src, w, h, depth) {
  const out = new Uint8Array(w * h * 4 * depth), bw = Math.max(1, (w + 3) >> 2), bh = Math.max(1, (h + 3) >> 2), per = bw * bh * 16;
  const c = new Uint8Array(16), a = new Uint8Array(8);
  for (let L = 0; L < depth; L++) for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    const o = L * per + (by * bw + bx) * 16;
    a[0] = src[o]; a[1] = src[o + 1];
    if (a[0] > a[1]) for (let i = 1; i < 7; i++) a[i + 1] = ((7 - i) * a[0] + i * a[1] + 3) / 7 | 0;
    else { for (let i = 1; i < 5; i++) a[i + 1] = ((5 - i) * a[0] + i * a[1] + 2) / 5 | 0; a[6] = 0; a[7] = 255; }
    const c0 = src[o + 8] | src[o + 9] << 8, c1 = src[o + 10] | src[o + 11] << 8;
    const rgb = v => [(v >> 11 & 31) * 255 / 31 | 0, (v >> 5 & 63) * 255 / 63 | 0, (v & 31) * 255 / 31 | 0];
    const p0 = rgb(c0), p1 = rgb(c1);
    for (let k = 0; k < 3; k++) { c[k] = p0[k]; c[4 + k] = p1[k]; c[8 + k] = (2 * p0[k] + p1[k]) / 3 | 0; c[12 + k] = (p0[k] + 2 * p1[k]) / 3 | 0; }
    const abits = src[o + 2] | src[o + 3] << 8 | src[o + 4] << 16, abits2 = src[o + 5] | src[o + 6] << 8 | src[o + 7] << 16;
    const cbits = (src[o + 12] | src[o + 13] << 8 | src[o + 14] << 16 | src[o + 15] << 24) >>> 0;
    for (let py = 0; py < 4; py++) for (let px = 0; px < 4; px++) {
      const x = bx * 4 + px, y = by * 4 + py; if (x >= w || y >= h) continue;
      const i = py * 4 + px, ai = i < 8 ? (abits >> (3 * i)) & 7 : (abits2 >> (3 * (i - 8))) & 7, ci = (cbits >>> (2 * i)) & 3;
      const d = ((L * h + y) * w + x) * 4; out[d] = c[ci * 4]; out[d + 1] = c[ci * 4 + 1]; out[d + 2] = c[ci * 4 + 2]; out[d + 3] = a[ai];
    }
  }
  return out;
}

// 地图专用的常驻数组只上传一次；改各向异性走 setAniso，不会再次读源像素。
// 必须等 Three 完成上传再解引用。尺寸、层数和 mip 描述仍供着色器使用。丢上下文由 ctxguard 整页恢复。
export function releaseMapPixels(tex) {
  tex.onUpdate = null;
  if (tex.image?.data) tex.image.data = null;
  for (const mip of tex.mipmaps) mip.data = null;
}
function releaseControl(tile) {
  return tex => {
    releaseMapPixels(tex);
    // 这些视图共用整个 TRN1 文件。H、normals 和洞掩码仍用于高度、接缝和分块；
    // 已经展开的原始高度、权重不再保留。小表单独复制，以免把完整文件留下来。
    if (tile.holes) tile.holes = tile.holes.slice();
    tile.err = tile.err.slice(); tile.range = tile.range.slice();
    tile.h16 = tile.control = null;
  };
}

// ---------- 纹理数组 ----------
async function loadArray(base, ent, renderer) {
  const ext = renderer?.extensions, has = n => !!ext?.has?.(n);
  const files = ent.files || {};
  let tex;
  // 手机优先用随移动包下载的 ASTC，桌面仍优先原始 BC3。
  const astc = files.astc && has('WEBGL_compressed_texture_astc');
  if (!(MOBILE && astc) && files.bc3 && has('WEBGL_compressed_texture_s3tc')) {
    const t = parseTXA(await fetchBuffer(`${base}/${files.bc3}`));
    tex = new THREE.CompressedArrayTexture(t.levels, t.w, t.h, t.depth, THREE.RGBA_S3TC_DXT5_Format);
  } else if (astc) {
    const t = parseTXA(await fetchBuffer(`${base}/${files.astc}`));
    const fmt = { '4x4': THREE.RGBA_ASTC_4x4_Format, '6x6': THREE.RGBA_ASTC_6x6_Format, '8x8': THREE.RGBA_ASTC_8x8_Format }[t.block.join('x')];
    tex = new THREE.CompressedArrayTexture(t.levels, t.w, t.h, t.depth, fmt);
  } else if (files.bc3) {
    const t = parseTXA(await fetchBuffer(`${base}/${files.bc3}`));
    tex = new THREE.DataArrayTexture(decodeBC3(t.levels[0].data, t.w, t.h, t.depth), t.w, t.h, t.depth);
    tex.generateMipmaps = true;
  } else throw Error('terrain texture array: no usable format');
  // 离线端是 Gamma 项目: 颜色按原值采样, 着色器里混合完再转线性
  Object.assign(tex, { colorSpace: THREE.NoColorSpace, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, magFilter: THREE.LinearFilter,
    minFilter: THREE.LinearMipmapLinearFilter, flipY: false, anisotropy: Math.min(8, renderer?.capabilities?.getMaxAnisotropy?.() || 1) });
  if (MOBILE && renderer) tex.onUpdate = releaseMapPixels;
  tex.needsUpdate = true;
  return tex;
}

// 改各向异性: 没传上去的只改字段; 已经在显卡上的直接改采样参数, 不重传 (两张数组 15–33 MB)
function setAniso(renderer, tex, n) {
  if (!tex || tex.anisotropy === n) return; tex.anisotropy = n; const p = renderer?.properties?.get(tex); if (!p?.__webglTexture) return;
  const gl = renderer.getContext(), ext = renderer.extensions.get('EXT_texture_filter_anisotropic'); if (!ext) return;
  renderer.state.bindTexture(gl.TEXTURE_2D_ARRAY, p.__webglTexture); gl.texParameterf(gl.TEXTURE_2D_ARRAY, ext.TEXTURE_MAX_ANISOTROPY_EXT, n); p.__currentAnisotropy = n;
}

// ---------- 材质 ----------
const SRGB_TO_LINEAR = 'vec3 sdcToLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }';

// 权重最大的 K 层: 边读边插入排序 (并列时层号小的在前), 不用变量下标数组。低档 K = 2 时后面的分量恒为 0
function putFn(K) {
  const X = 'xyzw', at = p => { const l = X.slice(0, p), r = X.slice(p, K - 1), pad = 4 - K, f = (T, v) => `${T}(${[l && 'V.' + l, v, r && 'V.' + r, ...Array(pad).fill('0')].filter(Boolean).join(', ')})`.replace(/V/g, T === 'vec4' ? 'W' : 'I'); return `{ W = ${f('vec4', 'w')}; I = ${f('ivec4', 'i')}; }`; };
  let body = ''; for (let p = 0; p < K; p++) body += p < K - 1 ? `if (w > W.${X[p]}) ${at(p)} else ` : at(p);
  return `void sdcPut(float w, int i, inout vec4 W, inout ivec4 I) { if (w > W.${X[K - 1]}) { ${body} } }`;
}
// MicroSplat 取层 + 高度混合。省掉的都是最后权重恰好为 0 的: 某层的得分 = 权重 × 高度 ≤ 权重, 已经不超过「当前最大得分 − 过渡宽度」就不用采 (权重是降序, 后面的也不用);
// 法线数组只给混合后权重 > 0 的层采。结果和「4 层全采」相等 (tools/test_perf_terrain.mjs 随机对拍)
function mapFragment(L, C, { layers: K, normals }) {
  const X = 'xyzw', ks = [...Array(K).keys()]; let s = `
        // ---- MicroSplat: 取权重最大的 ${K} 层 ----
        vec4 sdcWt = vec4(0.0); ivec4 sdcI = ivec4(0); vec4 sdcW4;
        vec2 sdcCuv = vSdcUV * sdcCtl.xy + sdcCtl.zw;`;
  for (let c = 0; c < C; c++) { s += `\n        sdcW4 = texture(sdcControl, vec3(sdcCuv, ${c}.0));`; for (let k = 0; k < 4 && c * 4 + k < L; k++) s += ` sdcPut(sdcW4.${X[k]}, ${c * 4 + k}, sdcWt, sdcI);`; }
  s += `
        vec2 sdcBase = vSdcUV * sdcUVScale.xy + sdcUVScale.zw;
        vec2 sdcDx = dFdx(sdcBase) * exp2(sdcMip[2]), sdcDy = dFdy(sdcBase) * exp2(sdcMip[2]);   // 时间超分时按输出分辨率挑 mip (upscale.js)
        vec4 ${ks.map(k => `sdcA${k} = vec4(0.0)`).join(', ')}, sdcHW = vec4(0.0); float sdcMax = 0.0;\n        `;
  for (const k of ks) s += `if (sdcWt.${X[k]} > 0.0${k ? ` && sdcWt.${X[k]} > sdcCutoff(sdcMax)` : ''}) { sdcA${k} = sdcLayer(sdcI.${X[k]}, sdcBase, sdcDx, sdcDy); sdcHW.${X[k]} = sdcWt.${X[k]} * max(sdcA${k}.a, 0.001); sdcMax = max(sdcMax, sdcHW.${X[k]});\n        `;
  s += '}'.repeat(K) + `
        // ---- 高度混合 (MicroSplat ComputeWeights) ----
        float sdcTr = max(sdcContrast * sdcMax, 0.0001);
        sdcHW = clamp((sdcHW - (sdcMax - sdcTr)) / sdcTr, 0.0, 1.0);${K < 4 ? ` sdcHW *= vec4(${ks.map(() => '1.0').concat(Array(4 - K).fill('0.0')).join(', ')});` : ''}
        sdcHW /= max(sdcHW.x + sdcHW.y + sdcHW.z + sdcHW.w, 0.001);
        vec3 sdcAlb = ${ks.map(k => `sdcA${k}.rgb * sdcHW.${X[k]}`).join(' + ')};`;
  if (normals) {
    s += `\n        vec4 ${ks.map(k => `sdcN${k} = vec4(0.0, 0.5, 1.0, 0.5)`).join(', ')};`;
    for (const k of ks) s += `\n        if (sdcWt.${X[k]} > 0.0 && sdcHW.${X[k]} > 0.0) sdcN${k} = sdcLayerN(sdcI.${X[k]}, sdcBase, sdcDx, sdcDy);`;
    s += `\n        vec4 sdcNSb = ${ks.map(k => `sdcN${k} * sdcHW.${X[k]}`).join(' + ')};\n        float sdcAO = sdcNSb.b;`;
  } else s += `\n        float sdcAO = ${LOW_AO};`;
  return s + '\n        diffuseColor.rgb *= sdcToLinear(sdcAlb);' + (normals ? ' sdcGroundSm = sdcNSb.r;' : '');
}

// tier = { layers 1–4, normals }: 画质档 (PcTerrain.configure), 同一张图的材质共用一个对象, 编译时才读
export const FULL_TIER = { layers: 4, normals: true };
export function terrainMaterial(mat, tile, textures, tier = FULL_TIER) {
  const L = mat.layers.length, C = tile.nControl;
  const m = new THREE.MeshLambertMaterial({ color: 0xffffff });
  m.name = 'pcterrain:' + mat.name;
  const res = tile.res, ares = tile.ares;
  const uniforms = {
    sdcControl: { value: textures.control }, sdcDiffuse: { value: textures.diffuse }, sdcNormalSAO: { value: textures.normsao },
    sdcTerrainNormal: { value: textures.normal },
    sdcUVScale: { value: new THREE.Vector4(...mat.uvScale) }, sdcContrast: { value: mat.contrast },
    sdcLayerUV: { value: mat.layers.map(l => new THREE.Vector4(...l.uv)) },
    sdcLayerBC: { value: mat.layers.map(l => new THREE.Vector4(l.brightness, l.contrast, l.normalStrength ?? 1, 0)) },
    sdcLayerTint: { value: mat.layers.map(l => new THREE.Vector3(...(l.tint || [1, 1, 1]))) },
    // 权重图: Unity 地形把贴图边缘对到像素中心 (uv·(N-1)+.5)/N; 法线图每个像素就是一个高度顶点
    sdcCtl: { value: new THREE.Vector4((ares - 1) / ares, (ares - 1) / ares, 0.5 / ares, 0.5 / ares) },
    sdcNrm: { value: new THREE.Vector4((res - 1) / res, (res - 1) / res, 0.5 / res, 0.5 / res) },
    sdcTileOrigin: { value: new THREE.Vector2(tile.pos[0], tile.pos[2]) },
    sdcTileInvSize: { value: new THREE.Vector2(1 / tile.size[0], 1 / tile.size[2]) },
    sdcGroundNormal: styleUniforms.groundNormal,
  };
  m.userData.sdcTerrain = uniforms;
  m.customProgramCacheKey = () => `pcterrain:${L}:${C}` + (tier.layers === 4 && tier.normals ? '' : `:${tier.layers}${tier.normals ? 'n' : ''}`);
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = 'uniform vec2 sdcTileOrigin;\nuniform vec2 sdcTileInvSize;\nvarying highp vec2 vSdcUV;\n' + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
      vec4 sdcTerrW = modelMatrix * vec4(transformed, 1.0);   // 不能叫 sdcWorld: bakedlighting.js 的补丁在同一个 main 里声明了它
      vSdcUV = vec2(-sdcTerrW.x - sdcTileOrigin.x, sdcTerrW.z - sdcTileOrigin.y) * sdcTileInvSize;   // Unity 地形 uv (x 取反回 Unity)`);
    sh.fragmentShader = `#define SDC_LAYERS ${L}
      #define SDC_GROUND
      float sdcGroundSm = 0.08;   // 光滑度 (NormalSAO 的 R; 低档不采, 取 12 层平均): 高光那半光在 lightingpipe.js
      uniform highp sampler2DArray sdcControl;
      uniform mediump sampler2DArray sdcDiffuse;
      ${tier.normals ? 'uniform mediump sampler2DArray sdcNormalSAO;' : ''}
      uniform sampler2D sdcTerrainNormal;
      uniform vec4 sdcUVScale;
      uniform float sdcContrast;
      uniform vec4 sdcLayerUV[SDC_LAYERS];
      uniform vec4 sdcLayerBC[SDC_LAYERS];
      uniform vec3 sdcLayerTint[SDC_LAYERS];
      uniform vec4 sdcCtl;
      uniform vec4 sdcNrm;
      uniform float sdcGroundNormal;
      varying highp vec2 vSdcUV;
      ${SRGB_TO_LINEAR}
      ${putFn(tier.layers)}
      float sdcCutoff(float m) { return (m - max(sdcContrast * m, 0.0001)) * 0.999; }   // 权重不超过它的层混合后必为 0 (0.999 = 留出舍入误差)
      vec4 sdcLayer(int li, vec2 base, vec2 dx, vec2 dy) {
        vec4 st = sdcLayerUV[li], bc = sdcLayerBC[li], a = textureGrad(sdcDiffuse, vec3(base * st.xy + st.zw, float(li)), dx * st.xy, dy * st.xy);
        a.rgb = clamp((a.rgb - 0.5) * bc.y + 0.5, 0.0, 1.0);   // _PERTEXCONTRAST
        a.rgb = clamp(a.rgb + bc.x, 0.0, 1.0);                 // _PERTEXBRIGHTNESS
        a.rgb *= sdcLayerTint[li]; return a;
      }
      ${tier.normals ? `vec4 sdcLayerN(int li, vec2 base, vec2 dx, vec2 dy) {
        vec4 st = sdcLayerUV[li], n = textureGrad(sdcNormalSAO, vec3(base * st.xy + st.zw, float(li)), dx * st.xy, dy * st.xy);
        n.ag = (n.ag - 0.5) * sdcLayerBC[li].z + 0.5; return n;
      }` : ''}
      ` + sh.fragmentShader
      .replace('#include <map_fragment>', mapFragment(L, C, tier))
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          vec3 Nw = normalize(texture(sdcTerrainNormal, vSdcUV * sdcNrm.xy + sdcNrm.zw).xyz * 2.0 - 1.0);
${tier.normals ? `          vec3 Tw = normalize(cross(vec3(0.0, 0.0, 1.0), Nw));
          vec3 Bw = cross(Nw, Tw);
          vec2 nxy = (sdcNSb.ag * 2.0 - 1.0) * sdcGroundNormal;   // A = 切线 x, G = 切线 y; 柔和风格压低凹凸
          vec3 nw = Tw * nxy.x + Bw * nxy.y + Nw * sqrt(max(1.0 - dot(nxy, nxy), 0.0));
          normal = normalize(mat3(viewMatrix) * nw);` : '          normal = normalize(mat3(viewMatrix) * Nw);'}
        }`)
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\n        reflectedLight.indirectDiffuse *= sdcAO;');
  };
  return m;
}

// ---------- 地形块 ----------
class Tile {
  constructor(meta, data, done = null) {
    Object.assign(this, data); this.meta = meta;
    const { res, pos, size } = this; this.cell = size[0] / (res - 1); this.cellZ = size[2] / (res - 1);
    if (done) { this.H = done; return; } const H = new Float32Array(res * res), k = size[1] / 32766;
    for (let i = 0; i < H.length; i++) H[i] = pos[1] + this.h16[i] * k;
    this.H = H;
  }
  // Three 坐标 → 格坐标 (i 沿 Unity +x, j 沿 Unity +z)
  heightAt(x, z) {
    const fi = (-x - this.pos[0]) / this.cell, fj = (z - this.pos[2]) / this.cellZ, n = this.res - 1;
    if (!(fi >= 0 && fj >= 0 && fi <= n && fj <= n)) return null;
    const i = Math.min(n - 1, Math.floor(fi)), j = Math.min(n - 1, Math.floor(fj)), u = fi - i, v = fj - j;
    if (this.holes && this.holes[j * n + i] === 0) return -1000;
    const r = this.res, H = this.H, a = H[j * r + i], b = H[j * r + i + 1], c = H[(j + 1) * r + i], d = H[(j + 1) * r + i + 1];
    return u + v <= 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v);
  }
}

// 只有高度数据时取高度 (散落物线程用, lootjob.js): 和 PcTerrain.heightAt 同一套
export const fieldHeight = (tiles, x, z) => { for (const t of tiles) { const y = Tile.prototype.heightAt.call(t, x, z); if (y !== null) return y; } return -1000; };
// n × n 个顶点的格网索引; x 取反后 (a, b, c) 从上往下看是逆时针 = 正面朝上; 对角线 b-c 同碰撞体。hole(a, b) = 这一格是洞, 不画
function gridIndex(n, hole = null) {
  const T = n * n > 65535 ? Uint32Array : Uint16Array, idx = new T((n - 1) * (n - 1) * 6); let o = 0;
  for (let b = 0; b < n - 1; b++) for (let a = 0; a < n - 1; a++) {
    if (hole?.(a, b)) continue; const A = b * n + a, B = A + 1, C = A + n;
    idx[o] = A; idx[o + 1] = B; idx[o + 2] = C; idx[o + 3] = B; idx[o + 4] = C + 1; idx[o + 5] = C; o += 6;
  }
  return new THREE.BufferAttribute(o === idx.length ? idx : idx.slice(0, o), 1);
}

class Chunk {
  constructor(terrain, tile, bx, bz, gx, gz) {
    this.terrain = terrain; this.tile = tile; this.bx = bx; this.bz = bz; this.gx = gx; this.gz = gz;
    const t = tile, N = t.chunk, ci = bz * t.nc + bx;
    this.err = Array.from({ length: t.nLod }, (_, k) => t.err[ci * t.nLod + k]);
    this.hasHoles = false;
    if (t.holes) { const n = t.res - 1; outer: for (let j = bz * N; j < (bz + 1) * N; j++) for (let i = bx * N; i < (bx + 1) * N; i++) if (t.holes[j * n + i] === 0) { this.hasHoles = true; break outer; } }
    const x1 = -(t.pos[0] + bx * N * t.cell), x0 = -(t.pos[0] + (bx + 1) * N * t.cell), z0 = t.pos[2] + bz * N * t.cellZ, z1 = t.pos[2] + (bz + 1) * N * t.cellZ;
    this.box = new THREE.Box3(new THREE.Vector3(x0, t.range[ci * 2], z0), new THREE.Vector3(x1, t.range[ci * 2 + 1], z1));
    this.geos = new Array(t.nLod).fill(null); this.fitAt = null; this.ver = 0; this.lod = -1; this.shown = -1; this.quad = null; this.nb = [null, null, null, null];   // lod = 想要的级别, shown = 正在画的级别
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), tile.material); this.mesh.name = `pcterrain_${tile.meta.name}_${bx}_${bz}`;
    this.mesh.receiveShadow = true; this.mesh.castShadow = true; this.mesh.matrixAutoUpdate = false; this.mesh.visible = false;
  }
  geometry(k) {
    if (this.geos[k]) return this.geos[k];
    const t = this.tile, N = t.chunk, s = 1 << k, n = N / s + 1, r = t.res, i0 = this.bx * N, j0 = this.bz * N;
    const pos = new Float32Array(n * n * 3), nor = new Int8Array(n * n * 4), nrm = t.normals, H = t.H;   // 法线 4 字节一个 (第 4 个不用), 显卡要 4 字节对齐
    for (let b = 0, v = 0; b < n; b++) {
      const j = j0 + b * s, z = t.pos[2] + j * t.cellZ;
      for (let a = 0, g = j * r + i0; a < n; a++, v++, g += s) {
        const p = v * 3, q = v * 4, m = g * 4; pos[p] = -(t.pos[0] + (i0 + a * s) * t.cell); pos[p + 1] = H[g]; pos[p + 2] = z;
        nor[q] = nrm[m] - 128; nor[q + 1] = nrm[m + 1] - 128; nor[q + 2] = nrm[m + 2] - 128;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 4, true));
    geo.setIndex(k === 0 && this.hasHoles ? gridIndex(n, (a, b) => t.holes[(j0 + b) * (r - 1) + i0 + a] === 0) : this.terrain.index(n));
    geo.boundingBox = this.box.clone().expandByScalar(0.5); geo.boundingSphere = geo.boundingBox.getBoundingSphere(new THREE.Sphere());
    geo.userData.snap = [0, 0, 0, 0]; geo.userData.n = n;
    this.geos[k] = geo; return geo;
  }
  // 边上顶点压到相邻粗一级块的折线上 (边 0: i = 0, 1: i = N, 2: j = 0, 3: j = N); 按邻居正在画的级别。返回改没改
  snap(geo, k) {
    const want = this.nb.map(c => c && c.shown > k ? c.shown : 0); const have = geo.userData.snap;
    if (want.every((w, e) => w === have[e])) return false;
    const t = this.tile, N = t.chunk, s = 1 << k, n = geo.userData.n, r = t.res, i0 = this.bx * N, j0 = this.bz * N, P = geo.attributes.position.array, rows = []; let cols = false;
    for (let e = 0; e < 4; e++) {
      if (want[e] === have[e]) continue;
      const S = want[e] ? 1 << want[e] : s;   // 0 = 还原原高度
      if (e < 2) cols = true; else rows.push(e === 2 ? 0 : n - 1);
      for (let q = 0; q < n; q++) {
        const p = q * s;   // 沿边的格位置
        const [a, b] = e === 0 ? [0, q] : e === 1 ? [n - 1, q] : e === 2 ? [q, 0] : [q, n - 1];
        const gi = (e < 2 ? i0 + a * s : i0 + p), gj = (e < 2 ? j0 + p : j0 + b * s);
        let y;
        if (p % S === 0) y = t.H[gj * r + gi];
        else {
          const p0 = Math.floor(p / S) * S, f = (p - p0) / S;
          const h = pp => e < 2 ? t.H[(j0 + pp) * r + gi] : t.H[gj * r + i0 + pp];
          y = h(p0) * (1 - f) + h(p0 + S) * f;
        }
        P[(b * n + a) * 3 + 1] = y;
      }
      have[e] = want[e];
    }
    // 只传改过的: 沿 j 不变的两条边是整行; 沿 i 不变的两条边散在各行, 整块传 (积压太多没传的也整块)
    const at = geo.attributes.position, w3 = n * 3; if (cols || n < 65 || at.updateRanges.length > 6) { at.clearUpdateRanges(); at.addUpdateRange(0, P.length); } else for (const b of rows) at.addUpdateRange(b * w3, w3);
    at.needsUpdate = true; return true;
  }
  // 按起伏省三角形: 顶点和 geos[] 里那份共用, 只有索引是自己的。镜头挪了一段 (距离的四分之一) 再重算
  fit() {
    const T = this.terrain, k = this.shown, g = this.geos[k], old = this.mesh.geometry, p = T.lastPos; if (!g) return; let geo = g;
    if (T.fit && PX.terrain > 0 && p && k <= FIT_LOD && !(k === 0 && this.hasHoles)) {
      geo = new THREE.BufferGeometry(); for (const n in g.attributes) geo.setAttribute(n, g.attributes[n]); geo.setIndex(new THREE.BufferAttribute(adaptIndex(g.attributes.position.array, g.userData.n, p.x, p.y, p.z, FIT_K / PX.terrain), 1)); geo.boundingBox = g.boundingBox; geo.boundingSphere = g.boundingSphere; geo.userData = g.userData; geo.sdcFit = true; this.fitAt = { x: p.x, y: p.y, z: p.z, on: PX.terrain };
    } else this.fitAt = null;
    if (old !== geo) { this.mesh.geometry = geo; this.ver++; if (old.sdcFit) dropFit(old); }
  }
  stale(p) { if (!this.terrain.fit || this.shown > FIT_LOD || this.shown === 0 && this.hasHoles) return false; const f = this.fitAt; return f ? f.on !== PX.terrain || Math.hypot(f.x - p.x, f.y - p.y, f.z - p.z) > Math.max(3, this.dist * .25) : PX.terrain > 0; }
  // 换成想要的级别, 自己和四邻的接边一起改 (同一帧里做完, 不会有裂缝)
  swap() {
    const same = this.shown === this.lod; this.shown = this.lod; const g = this.geometry(this.shown); this.snap(g, this.shown); this.fit(); this.touch(); if (same) return;   // 级别没变, 只是省三角形的重算一遍
    for (const c of this.nb) if (c && c.shown >= 0 && c.snap(c.geometry(c.shown), c.shown)) c.touch();
  }
  touch() { if (this.quad) this.quad.dirty = this.terrain.stale = true; }
}

const FIT_K = 1080 / (2 * Math.tan(FOV * Math.PI / 360)), dropFit = (g) => { for (const k of Object.keys(g.attributes)) g.deleteAttribute(k); g.dispose(); };   // 顶点是共用的, 先摘下来再释放
// 同一块地形里对齐的 2×2 块: 四块都够粗时把它们的顶点 / 三角形原样拼成一个网格, 画一次。四块自己的几何照旧留着 (接边、换级都在上面做)
class Quad {
  constructor(terrain, chunks) {
    this.terrain = terrain; this.chunks = chunks; this.dirty = true; this.key = ''; this.mesh = null; for (const c of chunks) c.quad = this;
    this.box = chunks.reduce((b, c) => b.union(c.box), new THREE.Box3()).expandByScalar(0.5); this.sphere = this.box.getBoundingSphere(new THREE.Sphere());
  }
  refresh() {
    this.dirty = false; const cs = this.chunks, on = this.terrain.merge && cs.every(c => c.shown >= MERGE_LOD);
    if (on) this.rebuild(); if (this.mesh) this.mesh.visible = on; for (const c of cs) c.mesh.visible = !on && c.shown >= 0;
  }
  rebuild() {
    const gs = this.chunks.map(c => c.mesh.geometry), nv = gs.reduce((s, g) => s + g.attributes.position.count, 0), ni = gs.reduce((s, g) => s + g.index.count, 0); let geo = this.mesh?.geometry;
    if (!geo || geo.attributes.position.count < nv || geo.index.count < ni) {   // 装不下才换新的缓冲
      geo?.dispose(); geo = new THREE.BufferGeometry(); const dyn = a => a.setUsage(THREE.DynamicDrawUsage); this.key = '';
      geo.setAttribute('position', dyn(new THREE.BufferAttribute(new Float32Array(nv * 3), 3))); geo.setAttribute('normal', dyn(new THREE.BufferAttribute(new Int8Array(nv * 4), 4, true))); geo.setIndex(dyn(new THREE.BufferAttribute(new Uint16Array(this.terrain.fit ? Math.ceil(ni * 1.3 / 3) * 3 : ni), 1)));
      geo.boundingBox = this.box; geo.boundingSphere = this.sphere;
      if (this.mesh) this.mesh.geometry = geo; else { const c = this.chunks[0], m = this.mesh = new THREE.Mesh(geo, c.tile.material); m.name = c.mesh.name + '_2x2'; m.receiveShadow = m.castShadow = true; m.matrixAutoUpdate = false; this.terrain.group.add(m); }
    }
    const put = (a, n) => { a.clearUpdateRanges(); a.addUpdateRange(0, n); a.needsUpdate = true; }, P = geo.attributes.position, key = this.chunks.map(c => c.shown + '.' + c.ver).join(); let v = 0;
    for (const g of gs) { P.array.set(g.attributes.position.array, v * 3); v += g.attributes.position.count; } put(P, nv * 3);
    if (key === this.key) return; this.key = key;   // 级别没变 = 只是接边高度变了, 法线和索引不动
    const N = geo.attributes.normal, I = geo.index; let o = 0; v = 0;
    for (const g of gs) { N.array.set(g.attributes.normal.array, v * 4); const s = g.index.array, d = I.array; for (let q = 0; q < s.length; q++) d[o++] = s[q] + v; v += g.attributes.position.count; }
    put(N, nv * 4); put(I, ni); geo.setDrawRange(0, ni);
  }
}

export class PcTerrain {
  constructor(base, doc) {
    this.base = base; this.doc = doc; this.group = stillGroup(new THREE.Group()); this.group.name = 'pcterrain'; this.tiles = []; this.chunks = []; this.quads = []; this.grid = new Map(); this.lastPos = null;
    this.tier = { ...FULL_TIER }; this.merge = true; this.indices = new Map(); this.queue = []; this.paced = false; this.stale = false; this.fit = false;   // fit: 按起伏省三角形 (build 里有显卡时打开)
  }
  // 没有洞的块共用的索引 (每种边长一份; 跟着本地形走, 不跨图共用, dispose 时一起删)
  index(n) { let a = this.indices.get(n); if (!a) this.indices.set(n, a = gridIndex(n)); return a; }

  // 画质档: layers = 每像素混合几层 (1–4), normals = 采不采 NormalSAO (凹凸 + AO), aniso = 地面贴图各向异性, merge = 远处 2×2 合并 (只给对照用)。
  // 默认 4 / true / 载入时的 min(8, 上限)。layers / normals 变了要重编着色器, 尽量在部署预热之前调
  configure({ layers = this.tier.layers, normals = this.tier.normals, aniso = null, merge = this.merge } = {}) {
    layers = Math.min(4, Math.max(1, Math.round(layers))); normals = !!normals;
    if (layers !== this.tier.layers || normals !== this.tier.normals) { Object.assign(this.tier, { layers, normals }); for (const t of this.tiles) t.material.needsUpdate = true; }
    if (aniso) { const n = Math.max(1, Math.min(aniso, this.renderer?.capabilities?.getMaxAnisotropy?.() || 1)); for (const t of this.tiles) { setAniso(this.renderer, t.textures.diffuse, n); setAniso(this.renderer, t.textures.normsao, n); } }
    if (merge !== this.merge) { this.merge = merge; for (const q of this.quads) q.refresh(); }
    return this;
  }

  static async load(base, renderer, onProgress) {
    const doc = await fetch(`${base}/terrain.json`).then(r => r.ok ? r.json() : null).catch(() => null);
    if (!doc?.tiles?.length) return null;
    onProgress?.('读取离线端地形');
    const arrays = await Promise.all(doc.materials.map(async m => ({ diffuse: await loadArray(base, m.textures.diffuse, renderer), normsao: await loadArray(base, m.textures.normsao, renderer) })));
    const data = await Promise.all(doc.tiles.map(async m => parseTile(await fetchBuffer(`${base}/${m.file}`))));
    // 高度场、接缝、法线图在后台线程算 (workpool.js; 储备站在平板上约 0.2 秒), 不行就 build 里当场算。只送算它们要的几样 (复制)
    const few = data.map(d => ({ res: d.res, chunk: d.chunk, pos: d.pos, size: d.size, h16: d.h16.slice() })), pre = renderer ? await pool.run('terrain', few, few.map(d => d.h16.buffer), () => null) : null;
    return PcTerrain.build(base, doc, data, arrays, renderer, pre);
  }

  // 不连 GPU 也能建 (tools/test_pcterrain.mjs 用): data = parseTile 的结果, arrays[材质] = {diffuse, normsao} 纹理
  // 只算高度、接缝、法线 (线程里用, jobs.js): → { tiles: [{H, normals}], seams }
  static shape(tiles) { const t = new PcTerrain('', {}); t.tiles = tiles.map(d => new Tile(null, d)); t.fixSeams(); t.buildNormals(); return { tiles: t.tiles.map(q => ({ H: q.H, normals: q.normals })), seams: t.seams }; }
  static build(base, doc, data, arrays, renderer = null, pre = null) {
    const t = new PcTerrain(base, doc); t.renderer = renderer; t.fit = !!renderer;
    t.tiles = doc.tiles.map((m, i) => new Tile(m, data[i], pre?.tiles[i].H));
    if (pre) { t.globalGrid(); t.tiles.forEach((q, i) => { q.normals = pre.tiles[i].normals; }); t.seams = pre.seams; } else { t.fixSeams(); t.buildNormals(); }
    for (const tile of t.tiles) {
      const ctl = new THREE.DataArrayTexture(tile.control, tile.ares, tile.ares, tile.nControl);
      Object.assign(ctl, { format: THREE.RGBAFormat, type: THREE.UnsignedByteType, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
        generateMipmaps: true, flipY: false, colorSpace: THREE.NoColorSpace, unpackAlignment: 1 });
      if (MOBILE && renderer) ctl.onUpdate = releaseControl(tile);
      ctl.needsUpdate = true;
      const nt = new THREE.DataTexture(tile.normals, tile.res, tile.res, THREE.RGBAFormat, THREE.UnsignedByteType);
      Object.assign(nt, { minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, flipY: false, colorSpace: THREE.NoColorSpace, unpackAlignment: 1 });
      nt.needsUpdate = true;
      tile.textures = { control: ctl, normal: nt, ...arrays[tile.meta.material] };
      tile.material = terrainMaterial(doc.materials[tile.meta.material], tile, tile.textures, t.tier);
    }
    t.buildChunks();
    return t;
  }

  // 各地形块在全局格网里的起点 (所有块同尺寸同分辨率, 原点对齐在 (res-1) 格的整数倍上)
  globalGrid() {
    const t0 = this.tiles[0], ux = Math.min(...this.tiles.map(t => t.pos[0])), uz = Math.min(...this.tiles.map(t => t.pos[2]));
    for (const t of this.tiles) { t.gi0 = Math.round((t.pos[0] - ux) / t0.cell); t.gj0 = Math.round((t.pos[2] - uz) / t0.cellZ); }
  }

  // 相邻地形块共用的边 / 角: 同一个全局格点上各块的高度取平均 (离线端数据里海关差到 0.25 m、海岸线 1.7 m, 不处理会有缝)
  fixSeams() {
    this.globalGrid();
    const acc = new Map();
    for (const t of this.tiles) {
      const r = t.res;
      for (let q = 0; q < r; q++) for (const [i, j] of [[q, 0], [q, r - 1], [0, q], [r - 1, q]]) {
        const key = (t.gj0 + j) * 1e6 + t.gi0 + i, idx = j * r + i;
        let e = acc.get(key); if (!e) acc.set(key, e = { refs: [] });
        if (!e.refs.some(([tt, ii]) => tt === t && ii === idx)) e.refs.push([t, idx]);
      }
    }
    let shared = 0, mx = 0;
    for (const e of acc.values()) {
      if (e.refs.length < 2) continue;
      shared++; let s = 0, lo = Infinity, hi = -Infinity;
      for (const [t, i] of e.refs) { const v = t.H[i]; s += v; lo = Math.min(lo, v); hi = Math.max(hi, v); }
      mx = Math.max(mx, hi - lo); const m = s / e.refs.length; for (const [t, i] of e.refs) t.H[i] = m;
    }
    this.seams = { sharedVertices: shared, maxAbs: +mx.toFixed(4) };
  }

  // 全局格坐标取高度 (跨地形块), 用于法线和接缝
  globalHeight(gi, gj) {
    for (const t of this.tiles) {
      const i = gi - t.gi0, j = gj - t.gj0;
      if (i >= 0 && j >= 0 && i < t.res && j < t.res) return t.H[j * t.res + i];
    }
    return null;
  }

  buildNormals() {
    for (const t of this.tiles) {
      const r = t.res, H = t.H, out = new Uint8Array(r * r * 4), cx = t.cell, cz = t.cellZ;
      const hh = (i, j) => (i >= 0 && j >= 0 && i < r && j < r) ? H[j * r + i] : (this.globalHeight(t.gi0 + i, t.gj0 + j) ?? H[Math.min(r - 1, Math.max(0, j)) * r + Math.min(r - 1, Math.max(0, i))]);
      for (let j = 0; j < r; j++) for (let i = 0; i < r; i++) {
        const inner = i > 0 && j > 0 && i < r - 1 && j < r - 1;
        const hl = inner ? H[j * r + i - 1] : hh(i - 1, j), hr = inner ? H[j * r + i + 1] : hh(i + 1, j);
        const hd = inner ? H[(j - 1) * r + i] : hh(i, j - 1), hu = inner ? H[(j + 1) * r + i] : hh(i, j + 1);
        // 本项目坐标: x = -(ux + i·cell) → ∂h/∂x = -(∂h/∂i)/cell; 法线 = (-∂h/∂x, 1, -∂h/∂z)
        let nx = (hr - hl) / (2 * cx), ny = 1, nz = -(hu - hd) / (2 * cz); const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
        const o = (j * r + i) * 4; out[o] = Math.round(nx * 127 + 128); out[o + 1] = Math.round(ny * 127 + 128); out[o + 2] = Math.round(nz * 127 + 128); out[o + 3] = 255;
      }
      t.normals = out;
    }
  }

  buildChunks() {
    for (const t of this.tiles) {
      t.chunks = []; const gcx = Math.round(t.gi0 / t.chunk), gcz = Math.round(t.gj0 / t.chunk);
      for (let bz = 0; bz < t.nc; bz++) for (let bx = 0; bx < t.nc; bx++) {
        const c = new Chunk(this, t, bx, bz, gcx + bx, gcz + bz); this.chunks.push(c); t.chunks.push(c); this.grid.set(`${c.gx},${c.gz}`, c); this.group.add(c.mesh);
      }
    }
    for (const c of this.chunks) c.nb = [this.grid.get(`${c.gx - 1},${c.gz}`), this.grid.get(`${c.gx + 1},${c.gz}`), this.grid.get(`${c.gx},${c.gz - 1}`), this.grid.get(`${c.gx},${c.gz + 1}`)].map(x => x || null);
    for (const t of this.tiles) for (let bz = 0; bz + 1 < t.nc; bz += 2) for (let bx = 0; bx + 1 < t.nc; bx += 2) { const at = (i, j) => t.chunks[(bz + j) * t.nc + bx + i]; this.quads.push(new Quad(this, [at(0, 0), at(1, 0), at(0, 1), at(1, 1)])); }
  }

  // 按相机位置选每块的 LOD (map.updateVisibility 每 0.3 s 调一次; 位置没怎么变就跳过)。换级排队给 pump(); 从上次 update 到现在没人调过 pump (载图、测试) 就当场做完
  update(cam) {
    if (!cam) return;
    this.grass?.update(cam); const paced = this.paced; this.paced = false;
    if (this.lastPos && Math.abs(this.lastPos.x - cam.x) + Math.abs(this.lastPos.y - cam.y) + Math.abs(this.lastPos.z - cam.z) < 0.5 && !this.dirty) return;
    this.lastPos = { x: cam.x, y: cam.y, z: cam.z }; this.dirty = false;
    const K = 1080 / (2 * Math.tan(FOV * Math.PI / 360)), tau = this.pixelError ?? PIXEL_ERROR;
    const p = new THREE.Vector3(cam.x, cam.y, cam.z); let first = false;
    for (const c of this.chunks) {
      const d = c.dist = Math.max(1, c.box.distanceToPoint(p)); let k = 0;
      if (!c.hasHoles) for (k = c.err.length - 1; k > 0; k--) if (c.err[k] * K <= tau * d) break;
      c.lod = k; if (c.shown < 0) first = true;
    }
    if (first || !paced) this.applyLods(); else this.queue = this.chunks.filter(c => c.lod !== c.shown || c.stale(cam)).sort((a, b) => a.dist - b.dist);
  }

  // 每帧调一次 (代替直接调 grass.pump): 先换地形级别 (由近到远, 每次至少一块), 剩下的时间给草。返回还剩多少没做
  pump(budgetMs = 1.5) {
    this.paced = true; const t0 = performance.now(), end = t0 + budgetMs;
    if (this.queue.length) { do this.queue.shift().swap(); while (this.queue.length && performance.now() < end); this.refreshQuads(); }
    return this.queue.length + (this.grass?.pump(Math.max(0, end - performance.now())) || 0);
  }

  // 所有块马上换到各自的 c.lod (几何、接边、合并)
  applyLods() {
    this.queue = []; for (const c of this.chunks) if (c.shown !== c.lod) { c.shown = c.lod; c.touch(); }
    for (const c of this.chunks) { const g = c.geometry(c.shown); if (c.snap(g, c.shown)) c.touch(); if (this.fit) { if (c.mesh.geometry !== g && !c.mesh.geometry.sdcFit || c.mesh.geometry.userData !== g.userData || c.stale(this.lastPos || c.tile)) { c.fit(); c.touch(); } } else if (c.mesh.geometry !== g) c.mesh.geometry = g; if (!c.quad) c.mesh.visible = true; }
    this.refreshQuads();
  }
  refreshQuads() { if (!this.stale) return; this.stale = false; for (const q of this.quads) if (q.dirty) q.refresh(); }

  heightAt(x, z) {
    for (const t of this.tiles) { const y = t.heightAt(x, z); if (y !== null) return y; }
    return -1000;
  }

  setLighting(baked) { if (!baked) return; for (const t of this.tiles) baked.apply(t.material); if (this.grass) baked.apply(this.grass.material); }

  stats() {
    const lods = new Array(6).fill(0); let tris = 0;
    for (const c of this.chunks) { lods[c.shown] = (lods[c.shown] || 0) + 1; tris += (c.mesh.geometry.index?.count || 0) / 3; }
    return { tiles: this.tiles.length, chunks: this.chunks.length, meshes: this.group.children.reduce((n, m) => n + m.visible, 0), lods, tris, seams: this.seams, grass: this.grass ? { ...this.grass.stats } : null };
  }

  async prewarm(scene, camera) {
    const r = this.renderer; if (!r) return;
    // 按真正的出生点一次做完: 地形级别 (附近的块连前后一级的几何也先建好)、草
    this.paced = false; this.dirty = true; this.update(camera.position); for (const c of this.chunks) if (c.dist < NEAR_READY && !c.hasHoles) for (const k of [c.lod - 1, c.lod + 1]) if (k >= 0 && k < c.geos.length) c.geometry(k);
    this.grass?.flush();
    try { await (r.compileAsync ? r.compileAsync(this.group, camera, scene) : r.compile(this.group, camera, scene)); } catch (err) { console.warn('pcterrain prewarm', err); }
    for (const t of this.tiles) for (const tex of Object.values(t.textures)) r.initTexture(tex);
    if (this.grass) { try { await (r.compileAsync ? r.compileAsync(this.grass.group, camera, scene) : r.compile(this.grass.group, camera, scene)); } catch (err) { console.warn('pcgrass prewarm', err); } r.initTexture(this.grass.texture); }
  }

  dispose() {
    // 走动中换下来的级别 (fit): 借用顶点的那份几何早扔了, 顶点留在显卡上 (走回去不用重传), 本尊又从没画过、dispose 它不起作用, 以前要等浏览器回收 (海关约 20 MB, 灯塔约 45 MB)。
    //   Three 只还「画过的几何」身上挂着的顶点, 所以把所有级别的顶点都挂到一份画过的上面 (登记过 = 有 dispose 监听), 跟着它当场还掉
    const drawn = this.group.children.map(m => m.geometry).find(g => g._listeners?.dispose?.length); let n = 0;
    if (drawn) { for (const c of this.chunks) for (const g of c.geos) if (g) for (const a of Object.values(g.attributes)) drawn.setAttribute('left' + n++, a); drawn.dispose(); }
    for (const c of this.chunks) { c.mesh.geometry.dispose(); for (const g of c.geos) g?.dispose(); }   // 共用的索引跟着第一个释放的几何一起删, 整张图一起放掉所以没事
    for (const q of this.quads) q.mesh?.geometry.dispose(); this.queue = [];
    const seen = new Set();
    for (const t of this.tiles) { t.material.dispose(); for (const tex of Object.values(t.textures)) if (!seen.has(tex)) { seen.add(tex); tex.dispose(); } }
    this.grass?.dispose();
  }
}

// map.js 用: 有 assets/maps_pc/<map>/terrain/terrain.json 就载入离线端地形, 藏掉 Lite 地形 (map.js 自己的 'terrain' 网格和 meshworld 里的 Terrain_* 块),
// 高度查询 (map.terrainHeight) 也换成离线端 (地形洞里返回 -1000 = 没有地面)。localStorage.sdc_terrain = 'lite' 切回 Lite。
// 先看地形清单 maps_pc/_shared/terrain/maps.json (tools/export_unity_terrain.py 写), 没列的图不请求 (测试不许有 404)。
// maps_pc/index.json 和 maps_pc/<map>/ 根目录归块 B (export_pc_map.py), 这里只用 <map>/terrain/ 和 _shared/terrain/。
// 树: 场景里 Slice_*_trees 下的 GameObject 就是 TerrainData 的 TreeInstance (位置 99% 在 10 cm 内重合), 由场景导出画, trees.bin 不画。
let terrainIndex = null;
export async function attachPcTerrain(map, onProgress) {
  if (globalThis.localStorage?.getItem('sdc_terrain') === 'lite' || !map.renderer) return null;
  const pc = map.base.replace(/\/maps\//, '/maps_pc/') + '/terrain', key = map.base.split('/').filter(Boolean).pop();
  if (pc === map.base + '/terrain') return null;
  terrainIndex ??= fetch(map.base.replace(/\/maps\/[^/]+\/?$/, '/maps_pc/_shared/terrain/maps.json')).then(r => r.ok ? r.json() : null).catch(() => null);
  if (!(await terrainIndex)?.maps?.[key]) return null;
  let t = null;
  try { t = await PcTerrain.load(pc, map.renderer, onProgress); } catch (err) { console.warn('PC terrain unavailable', err); return null; }
  if (!t) return null;
  map.group.add(t.group);
  // 离线端细节草 (pcgrass.js): 有就不再画 meshworld 里借来的 Lite 草 (Grass 层)
  try { t.grass = await PcGrass.load(t, pc, map.renderer); } catch (err) { console.warn('PC grass unavailable', err); t.grass = null; }
  if (t.grass) map.group.add(t.grass.group);
  const own = map.group.getObjectByName('terrain'); if (own) own.visible = false;
  const w = map.world;
  if (w) {
    // 借来的 Lite 地形块: 块 B 的正式开关 world.hideTerrainTiles() (只在本地形载成功时调)
    if (w.hideTerrainTiles) w.hideTerrainTiles();
    else for (const e of w.meshes) if (e.terrainTile) { if (w.geo.has(e.id)) w.unload(e); e.ok = false; }
    // 借来的 Lite 草: 有离线端 GPUI 草就整个不画 (块 B 的开关 world.hideLiteGrass(); 没有这个方法时退回同样的做法)
    if (t.grass) {
      if (w.hideLiteGrass) w.hideLiteGrass();
      else for (const e of w.meshes) if (e.kind === 'grass' && e.ok) { if (w.geo.has(e.id)) w.unload(e); e.ok = false; }
    }
    // 部署界面预编译 (deploy.js → world.prewarm) 时顺带编译地形着色器、上传纹理数组
    const prewarm = w.prewarm?.bind(w);
    if (prewarm) w.prewarm = async (scene, camera) => { await prewarm(scene, camera); await t.prewarm(scene, camera); };
  }
  map.terrainHeight = (x, z) => t.heightAt(x, z);
  const sp = map.manifest?.spawn?.p; t.update(sp ? { x: sp[0], y: sp[1] + 1.6, z: sp[2] } : { x: 0, y: 0, z: 0 });
  console.log('pcterrain', JSON.stringify(t.stats()));
  return t;
}
