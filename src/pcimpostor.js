// pcimpostor.js - 离线端远处的树 / 灌木公告板 (Amplify Impostors, 半八面体 5×5 帧)。数据 tools/export_impostors.py, 逆向结论写在它的文件头。
//
// 原版: 树的 LOD 组只到屏幕高度 10–25% 就结束 (松树约 62 m), 再远由 EFT.Impostors.ImpostorsRenderer 画公告板; 没有这一级, 树在几十米外整棵消失。
// 顶点着色器 = Amplify 的 OctaImpostorVertex: 在树的局部空间里朝相机立一块八边形, 按视线方向取相邻 3 帧, 每帧算出这条视线打在那一帧拍摄平面上的 uv;
// 片元 = OctaImpostorFragment: 法线图 A 里的深度做视差, 3 帧按重心权重混合, 覆盖率 < _ClipMask 的丢掉; 法线是局部空间的, 按实例旋转到世界。
// 和 meshworld 的衔接: 每棵记着自己是哪个网格的第几个实例; 那个实例的网格正画着 (e.st[k] ≠ 0) 就不画公告板, 网格还没载完时公告板先顶着。
// 全部树一个材质 (底色 / 法线两张纹理数组 + 一张参数表), 按 160 m 的格子分块做视锥裁剪。公告板自己不投影 (原版 64 m 外的树影也由低精度阴影级联管)。
import * as THREE from '../lib/three.module.js';
import { parseTXA, decodeBC3, releaseMapPixels } from './pcterrain.js';
import { MOBILE } from './platform.js';
import { stillGroup } from './pcgrass.js';
import { styleUniforms } from './lightingpipe.js';

const CHUNK = 160, STRIDE = 15;
const NEAR_BAND = 60;          // 比网格最远可见距离再多这么多米的块才需要查「网格画没画」
const HIDE_BAND = 12;          // 整块都超出最远距离再加这么多米才不画 (update 每 0.3 s 一次, 留出这段时间走的路)
const FAR_PER_SIZE = 110;      // 每米尺寸画到多远 (10 m 的松树 1100 m, 2 m 的灌木 220 m): 再远不到 5 个像素

async function buf(url) { const r = await fetch(url); if (!r.ok) throw Error(url + ' HTTP ' + r.status); return r.arrayBuffer(); }

// 每种树一个单层 TXA → 拼成一个纹理数组
async function loadLayers(base, names, kind, renderer) {
  const ext = renderer?.extensions, has = n => !!ext?.has?.(n);
  const s3tc = has('WEBGL_compressed_texture_s3tc'), astc = (MOBILE || !s3tc) && has('WEBGL_compressed_texture_astc');
  const one = async n => { if (astc) { try { return parseTXA(await buf(`${base}/${n}.${kind}.astc.txa`)); } catch { /* 没转 ASTC 的退回 BC3 软解 */ } } return parseTXA(await buf(`${base}/${n}.${kind}.bc3.txa`)); };
  const t = await Promise.all(names.map(one)), f = t[0], N = t.length; let tex;
  if (t.some(x => x.fmt !== f.fmt || x.w !== f.w || x.h !== f.h)) throw Error('impostor layers differ');
  if (f.fmt === 1 && !s3tc) {
    const S = f.w * f.h * 4, data = new Uint8Array(S * N); t.forEach((x, i) => data.set(decodeBC3(x.levels[0].data, x.w, x.h, 1), i * S));
    tex = new THREE.DataArrayTexture(data, f.w, f.h, N); tex.generateMipmaps = true;
  } else {
    const levels = f.levels.map((lv, l) => { const n = lv.data.length, data = new Uint8Array(n * N); t.forEach((x, i) => data.set(x.levels[l].data, i * n)); return { data, width: lv.width, height: lv.height }; });
    const fmt = f.fmt === 1 ? THREE.RGBA_S3TC_DXT5_Format : { '4x4': THREE.RGBA_ASTC_4x4_Format, '6x6': THREE.RGBA_ASTC_6x6_Format, '8x8': THREE.RGBA_ASTC_8x8_Format }[f.block.join('x')];
    tex = new THREE.CompressedArrayTexture(levels, f.w, f.h, N, fmt);
  }
  Object.assign(tex, { colorSpace: THREE.NoColorSpace, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, flipY: false, anisotropy: 1 });
  if (MOBILE && renderer) tex.onUpdate = releaseMapPixels;
  tex.needsUpdate = true; return tex;
}

// 参数表: 每种树一行, 列 0–7 = 八边形顶点 (xy), 8 = (尺寸, 深度, 裁剪, 帧数), 9 = (偏移 xyz, 最远距离), 10 = (uv 偏移 xy, 视差, 贴图 bias), 11 = 校色 (Gamma 值相乘)
export function paramTable(types) {
  const W = 12, d = new Float32Array(W * types.length * 4);
  types.forEach((t, i) => {
    const o = i * W * 4; t.shape.forEach((p, k) => d.set([p[0], p[1], 0, 0], o + k * 4));
    d.set([t.size, t.depth, t.clip, t.frames], o + 32); d.set([t.offset[0], t.offset[1], t.offset[2], Math.max(60, t.size * FAR_PER_SIZE)], o + 36); d.set([t.uvo[0], t.uvo[1], t.parallax, t.bias], o + 40); d.set([...(t.tint || [1, 1, 1]), 0], o + 44);
  });
  return { W, data: d };
}

const VERT_HEAD = `
  attribute vec4 iP;      // 位置 + 种类
  attribute vec4 iQ;      // 旋转
  attribute vec3 iS;      // 缩放
  attribute float iShow;  // 0 = 近处网格正画着
  uniform sampler2D sdcImpT;
  uniform float sdcImpFar; flat varying vec3 vImpT;
  flat varying vec4 vImpQ; flat varying vec4 vImpK; flat varying vec3 vImpW; flat varying vec4 vImpC;
  varying vec4 vImp1; varying vec4 vImp2; varying vec4 vImp3;
  vec3 impRot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
  vec2 impEnc(vec3 n) { n.xy /= dot(vec3(1.0), abs(n)); return vec2(n.x + n.y, n.x - n.y); }
  vec3 impDec(vec2 o) { o = vec2(o.x + o.y, o.x - o.y) * 0.5; return normalize(vec3(o, 1.0 - dot(vec2(1.0), abs(o)))); }
  // 视线 (rayPos, rayDir) 打在法线为 n 的拍摄平面上: xy = 视差方向, zw = 平面坐标
  vec4 impPlane(vec3 n, vec3 rayPos, vec3 rayDir) {
    float t = dot(-rayPos, n) / dot(rayDir, n); vec3 p = rayPos + rayDir * t;
    vec3 tg = normalize(cross(vec3(0.0, 1.0, 0.0), n) + vec3(-0.001, 0.0, 0.0)), bt = cross(tg, n);
    vec2 uv = t <= 0.0 ? vec2(0.0) : -vec2(dot(p, tg), dot(p, bt));
    return vec4(normalize(vec3(dot(tg, rayDir), dot(bt, rayDir), dot(n, rayDir))).xy, uv);
  }
  vec4 impFrame(vec2 cell, vec3 rayPos, vec3 rayDir, float frames, float size, float parallax, vec2 uvo) {
    vec4 r = impPlane(impDec(cell / (frames - 1.0) * 2.0 - 1.0).xzy, rayPos, rayDir);
    return vec4(r.xy * parallax / frames, (r.zw / size + 0.5 + cell) / frames - uvo);
  }
`;
const VERT_MAIN = `
  int impTy = int(iP.w + 0.5);
  vec4 impA = texelFetch(sdcImpT, ivec2(8, impTy), 0), impB = texelFetch(sdcImpT, ivec2(9, impTy), 0), impC = texelFetch(sdcImpT, ivec2(10, impTy), 0);
  vec4 impQi = vec4(-iQ.xyz, iQ.w);
  // 局部空间按 Unity 的来 (x 取反), 贴图和偏移都是在那里烘的
  vec3 impCam = impRot(impQi, cameraPosition - iP.xyz) / iS; impCam.x = -impCam.x; impCam -= impB.xyz;
  vec3 impDir = normalize(impCam);
  vec3 impH = normalize(cross(impDir, vec3(0.0, 1.0, 0.0))), impV = cross(impH, impDir);
  vec2 impS = texelFetch(sdcImpT, ivec2(int(position.x + 0.5), impTy), 0).xy;
  vec3 impBb = impH * impS.x + impV * impS.y, impRay = impBb - impCam;
  vec3 impD = impDir; impD.y = max(0.001, impD.y);
  vec2 impO = (impEnc(impD.xzy) * 0.5 + 0.5) * (impA.w - 1.0), impBase = min(floor(impO), vec2(impA.w - 2.0)), impF = clamp(impO - impBase, 0.0, 1.0);
  vec2 impCor = impF.x > impF.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vImp1 = impFrame(impBase, impCam, impRay, impA.w, impA.x, impC.z, impC.xy);
  vImp2 = impFrame(impBase + impCor, impCam, impRay, impA.w, impA.x, impC.z, impC.xy);
  vImp3 = impFrame(impBase + 1.0, impCam, impRay, impA.w, impA.x, impC.z, impC.xy);
  vImpW = vec3(min(1.0 - impF.x, 1.0 - impF.y), abs(impF.x - impF.y), min(impF.x, impF.y));
  vImpQ = iQ; vImpK = vec4(iP.w, impA.z, impC.w, impA.w); vImpC = vec4(impBase, impCor); vImpT = texelFetch(sdcImpT, ivec2(11, impTy), 0).rgb;
  vec3 impL = impBb + impB.xyz; impL.x = -impL.x;
  vec3 transformed = impRot(iQ, impL * iS) + iP.xyz;
  if (iShow < 0.5 || distance(cameraPosition.xz, iP.xz) > impB.w * max(iS.x, iS.y) * sdcImpFar) transformed = vec3(0.0, -1e5, 0.0);   // 八个顶点缩成一点 = 不画
`;
const FRAG_HEAD = `
  uniform mediump sampler2DArray sdcImpA; uniform mediump sampler2DArray sdcImpN; uniform float sdcFoliageUp; flat varying vec3 vImpT;
  flat varying vec4 vImpQ; flat varying vec4 vImpK; flat varying vec3 vImpW; flat varying vec4 vImpC;
  varying vec4 vImp1; varying vec4 vImp2; varying vec4 vImp3;
  vec3 impRotF(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
  vec3 impLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }
  // xy = 视差偏移后的 uv, z = 1 在自己那一帧里 / 0 出界 (树干一直画到帧边, 不挡住会在树顶上方采到隔壁帧的树干)
  vec3 impUV(vec4 f, vec2 cell) {
    vec2 lo = cell / vImpK.w + 0.002, hi = (cell + 1.0) / vImpK.w - 0.002;
    float d = texture(sdcImpN, vec3(clamp(f.zw, lo, hi), vImpK.x), -1.0).a;
    vec2 u = (d < 0.02 ? 0.0 : 0.5 - d) * f.xy + f.zw;   // 深度 0 = 烘焙时没拍到东西的空白, 不做视差 (否则树旁边冒出黑碎片)
    return vec3(clamp(u, lo, hi), all(greaterThanEqual(u, lo)) && all(lessThanEqual(u, hi)) ? 1.0 : 0.0);
  }
`;
const FRAG_MAP = `
  vec3 impR1 = impUV(vImp1, vImpC.xy), impR2 = impUV(vImp2, vImpC.xy + vImpC.zw), impR3 = impUV(vImp3, vImpC.xy + 1.0);
  vec2 impU1 = impR1.xy, impU2 = impR2.xy, impU3 = impR3.xy; vec3 impIn = vec3(impR1.z, impR2.z, impR3.z) * vImpW;
  vec4 impCol = texture(sdcImpA, vec3(impU1, vImpK.x), vImpK.z + sdcMip[2]) * impIn.x + texture(sdcImpA, vec3(impU2, vImpK.x), vImpK.z + sdcMip[2]) * impIn.y + texture(sdcImpA, vec3(impU3, vImpK.x), vImpK.z + sdcMip[2]) * impIn.z;
  if (impCol.a < vImpK.y) discard;
  diffuseColor.rgb *= impLinear(impCol.rgb / max(1e-3, dot(impIn, vec3(1.0))) * mix(vec3(1.0), vImpT, smoothstep(0.04, 0.14, impCol.g - impCol.b)));   // 校色只管叶子 (绿 > 蓝), 树干不动
`;
const FRAG_NORMAL = `#include <normal_fragment_maps>
  vec3 impNr = (texture(sdcImpN, vec3(impU1, vImpK.x)).rgb * vImpW.x + texture(sdcImpN, vec3(impU2, vImpK.x)).rgb * vImpW.y + texture(sdcImpN, vec3(impU3, vImpK.x)).rgb * vImpW.z) * 2.0 - 1.0;
  impNr.x = -impNr.x; normal = normalize(mix(normalize(mat3(viewMatrix) * impRotF(vImpQ, impNr)), normalize(mat3(viewMatrix) * vec3(0.0, 1.0, 0.0)), sdcFoliageUp));   // 柔和风格: 和近处叶子一样往上混一半
`;

// 低档 (configure({ cheap: true })): 只取权重最大的一帧, 不做深度视差, 法线固定朝上 —— 9 次数组采样变 1 次, 少 3 个插值量; 绕着树走时换帧会跳一下
const VERT_CHEAP = VERT_MAIN.replace(/  vImp1 = impFrame[^]*?  vImpQ = iQ; vImpK/, `  vec3 impWt = vec3(min(1.0 - impF.x, 1.0 - impF.y), abs(impF.x - impF.y), min(impF.x, impF.y));
  vec2 impCell = impBase + (impWt.x >= impWt.y && impWt.x >= impWt.z ? vec2(0.0) : impWt.y >= impWt.z ? impCor : vec2(1.0));
  vImp1 = impFrame(impCell, impCam, impRay, impA.w, impA.x, 0.0, impC.xy).zw; vImpK`).replace('vImpC = vec4(impBase, impCor);', 'vImpC = impCell;');
const VERT_HEAD_CHEAP = VERT_HEAD.replace(/  flat varying vec4 vImpQ;[^]*?varying vec4 vImp3;/, '  flat varying vec4 vImpK; flat varying vec2 vImpC; varying vec2 vImp1;');
const FRAG_HEAD_CHEAP = `
  uniform mediump sampler2DArray sdcImpA; flat varying vec3 vImpT; flat varying vec4 vImpK; flat varying vec2 vImpC; varying vec2 vImp1;
  vec3 impLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }
`;
const FRAG_MAP_CHEAP = `
  vec2 impLo = vImpC / vImpK.w + 0.002, impHi = (vImpC + 1.0) / vImpK.w - 0.002;
  vec4 impCol = texture(sdcImpA, vec3(clamp(vImp1, impLo, impHi), vImpK.x), vImpK.z + sdcMip[2]);
  if (impCol.a < vImpK.y || any(lessThan(vImp1, impLo)) || any(greaterThan(vImp1, impHi))) discard;
  diffuseColor.rgb *= impLinear(impCol.rgb * mix(vec3(1.0), vImpT, smoothstep(0.04, 0.14, impCol.g - impCol.b)));
`;
const FRAG_NORMAL_CHEAP = `#include <normal_fragment_maps>
  normal = normalize(mat3(viewMatrix) * vec3(0.0, 1.0, 0.0));
`;

export function impostorMaterial(albedo, normals, table) {
  const m = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide }); m.name = 'pcimpostor';
  const uniforms = { sdcImpA: { value: albedo }, sdcImpN: { value: normals }, sdcImpT: { value: table }, sdcImpFar: { value: 1 }, sdcFoliageUp: styleUniforms.foliageUp };
  m.userData.sdcImpostor = uniforms; m.customProgramCacheKey = () => m.userData.sdcCheap ? 'pcimpostor:cheap' : 'pcimpostor';
  m.userData.sdcCut = true;   // 片元里 discard, 但没设 alphaTest: 给绘制排序认 (镂空件排在实心件后面)
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, uniforms);
    if (m.userData.sdcCheap) {
      sh.vertexShader = VERT_HEAD_CHEAP + sh.vertexShader.replace('#include <begin_vertex>', VERT_CHEAP);
      sh.fragmentShader = '#define SDC_LEAF\n' + FRAG_HEAD_CHEAP + sh.fragmentShader.replace('#include <map_fragment>', FRAG_MAP_CHEAP).replace('#include <normal_fragment_maps>', FRAG_NORMAL_CHEAP); return;
    }
    sh.vertexShader = VERT_HEAD + sh.vertexShader.replace('#include <begin_vertex>', VERT_MAIN);
    sh.fragmentShader = '#define SDC_LEAF\n' + FRAG_HEAD + sh.fragmentShader.replace('#include <map_fragment>', FRAG_MAP).replace('#include <normal_fragment_maps>', FRAG_NORMAL);
  };
  return m;
}

export class PcImpostors {
  constructor(doc, data, world = null) {
    this.doc = doc; this.world = world; this.group = stillGroup(new THREE.Group()); this.group.name = 'pcimpostor'; this.n = data.length / STRIDE; this.distanceScale = 1; this.cheap = false;
    this.stats = { instances: this.n, chunks: 0, hidden: 0 };
    // 按格子分块
    const cells = new Map();
    for (let i = 0; i < this.n; i++) { const o = i * STRIDE, k = Math.floor(data[o + 5] / CHUNK) + ',' + Math.floor(data[o + 7] / CHUNK); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(i); }
    // 网格号 + 位置 → meshworld 里第几个实例
    const want = new Map(); for (let i = 0; i < this.n; i++) if (data[i * STRIDE + 1] >= 0) want.set(data[i * STRIDE + 1], null);
    const key = (x, y, z) => x + '|' + y + '|' + z;
    if (world?.meshes) for (const id of want.keys()) { const e = world.meshes[id], h = new Map(); if (e) for (let k = 0; k < e.n; k++) h.set(key(e.mats[k * 16 + 12], e.mats[k * 16 + 13], e.mats[k * 16 + 14]), k); want.set(id, h); }
    this.chunks = []; const pos = new Float32Array(24); for (let v = 0; v < 8; v++) pos[v * 3] = v;
    this.base = { position: new THREE.BufferAttribute(pos, 3), normal: new THREE.BufferAttribute(new Float32Array(24).map((_, i) => i % 3 === 1 ? 1 : 0), 3), index: new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5, 0, 5, 6, 0, 6, 7]), 1) };
    this.linked = 0;
    for (const list of cells.values()) {
      const n = list.length, P = new Float32Array(n * 4), Q = new Float32Array(n * 4), Sc = new Float32Array(n * 3), show = new Float32Array(n).fill(1), mesh = new Int32Array(n).fill(-1), inst = new Int32Array(n), box = new THREE.Box3(), v = new THREE.Vector3(); let reach = 0;
      list.forEach((i, j) => {
        const d = data.subarray(i * STRIDE, i * STRIDE + STRIDE), t = doc.types[d[0]], r = t.size * Math.max(d[12], d[13], d[14]); reach = Math.max(reach, Math.max(60, t.size * FAR_PER_SIZE) * Math.max(d[12], d[13]));   // = 着色器里的最远距离
        P.set([d[5], d[6], d[7], d[0]], j * 4); Q.set([d[8], d[9], d[10], d[11]], j * 4); Sc.set([d[12], d[13], d[14]], j * 3);
        box.expandByPoint(v.set(d[5] - r, d[6] - r * .3, d[7] - r)); box.expandByPoint(v.set(d[5] + r, d[6] + r * 1.2, d[7] + r));
        const k = want.get(d[1])?.get(key(d[2], d[3], d[4])); if (k !== undefined) { mesh[j] = d[1]; inst[j] = k; this.linked++; }
      });
      const g = new THREE.InstancedBufferGeometry(); g.setIndex(this.base.index); g.setAttribute('position', this.base.position); g.setAttribute('normal', this.base.normal);
      g.setAttribute('iP', new THREE.InstancedBufferAttribute(P, 4)); g.setAttribute('iQ', new THREE.InstancedBufferAttribute(Q, 4)); g.setAttribute('iS', new THREE.InstancedBufferAttribute(Sc, 3));
      const sa = new THREE.InstancedBufferAttribute(show, 1); sa.setUsage(THREE.DynamicDrawUsage); g.setAttribute('iShow', sa); g.instanceCount = n; g.boundingBox = box; g.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
      this.chunks.push({ g, box, show, attr: sa, mesh, inst, n, near: false, reach, shown: n });
    }
    this.stats.chunks = this.chunks.length;
  }

  static async load(map) {
    const w = map.world, base = map.renderBase; if (!w || !base || base === map.base) return null;
    const doc = await fetch(`${base}/impostors.json`).then(r => r.ok ? r.json() : null); if (!doc) return null;
    // 无植被的图也会列清单，但没有实例和贴图层；不要下载空包或访问第 0 层。
    if (doc.count === 0) return null;
    if (!doc.types?.length) throw Error('impostor instances without layers: ' + base);
    const data = new Float32Array(await buf(`${base}/impostors.bin`)), t = new PcImpostors(doc, data, w), names = doc.types.map(x => x.name);
    const [a, n] = await Promise.all(['a', 'n'].map(k => loadLayers(`${base}/${doc.tex}`, names, k, map.renderer)));
    return t.init(a, n);
  }

  init(albedo, normals) {
    const p = paramTable(this.doc.types), table = new THREE.DataTexture(p.data, p.W, this.doc.types.length, THREE.RGBAFormat, THREE.FloatType); table.needsUpdate = true;
    this.textures = [albedo, normals, table]; this.material = impostorMaterial(albedo, normals, table); this.material.userData.sdcCheap = this.cheap;
    for (const c of this.chunks) { const m = c.obj = new THREE.Mesh(c.g, this.material); m.name = 'pcimpostor'; m.matrixAutoUpdate = false; m.receiveShadow = true; m.castShadow = false; this.group.add(m); }
    return this;
  }

  // 跟在 world.update 后面: 附近的块查一遍哪些树的网格正画着
  update(cam) {
    if (!cam || !this.world) return; const W = this.world, scale = this.distanceScale;
    if (this.reachOf !== W.meshes) { this.reachOf = W.meshes; const s = new Set(); for (const c of this.chunks) for (const id of c.mesh) if (id >= 0) s.add(id); this.ids = [...s]; }
    let far = 0; for (const id of this.ids) far = Math.max(far, W.meshes[id].vis); far = Math.sqrt(far) * 1.2 + NEAR_BAND;
    let hidden = 0; this.group.visible = scale > 0;
    for (const c of this.chunks) {
      const b = c.box, dx = Math.max(b.min.x - cam.x, 0, cam.x - b.max.x), dz = Math.max(b.min.z - cam.z, 0, cam.z - b.max.z), d2 = dx * dx + dz * dz, near = d2 < far * far;
      if (near || c.near) {
        c.near = near; let lo = c.n, hi = -1, off = 0, id = -2, st = null; const { mesh, inst, show } = c;   // 同一个网格的实例多半挨着, 查过的记住
        for (let j = 0; j < c.n; j++) { const m = mesh[j]; if (m !== id) { id = m; st = m >= 0 && W.geo.has(m) ? W.meshes[m].st : null; } const s = st && st[inst[j]] ? 0 : 1; if (!s) off++; if (show[j] !== s) { show[j] = s; if (j < lo) lo = j; hi = j; } }
        hidden += off; c.shown = c.n - off; if (hi >= 0) { const a = c.attr; if (a.updateRanges.length > 6) { a.clearUpdateRanges(); lo = 0; hi = c.n - 1; } a.addUpdateRange(lo, hi - lo + 1); a.needsUpdate = true; }
      }
      if (c.obj) { const r = c.reach * scale + HIDE_BAND; c.obj.visible = c.shown > 0 && d2 < r * r; }   // 整块都让位给网格 / 整块都超出最远距离 (着色器里也会缩成一点): 不提交
    }
    this.stats.hidden = hidden; if (this.material) this.material.userData.sdcImpostor.sdcImpFar.value = scale;
  }
  // 画质档: far = 距离倍率 (0 = 不画), cheap = 便宜着色器 (见 VERT_CHEAP)。默认 1 / false。cheap 变了要重编, 尽量在部署预热之前调
  configure({ far = this.distanceScale, cheap = this.cheap } = {}) {
    this.distanceScale = Math.max(0, far); this.group.visible = far > 0;
    if (!!cheap !== this.cheap) { this.cheap = !!cheap; if (this.material) { this.material.userData.sdcCheap = this.cheap; this.material.needsUpdate = true; } }
    return this;
  }
  setLighting(baked) { if (baked && this.material) baked.apply(this.material); }
  dispose() { for (const c of this.chunks) c.g.dispose(); this.material?.dispose(); for (const t of this.textures || []) t.dispose(); }
}

// map.js 用: 清单 maps_pc/_shared/impostors/maps.json 里列了这张图才读 (没列的不发请求); 挂到 map.group, 部署预热时一起编译 / 上传。
// localStorage.sdc_impostor = '0' 关掉对照
export async function attachImpostors(map) {
  if (!map.world || map.renderBase === map.base || globalThis.localStorage?.getItem('sdc_impostor') === '0') return null;
  try {
    const key = map.renderBase.split('/').filter(Boolean).pop();
    const list = await fetch(`${map.renderBase}/../_shared/impostors/maps.json`).then(r => r.ok ? r.json() : null).catch(() => null); if (!list?.maps?.[key]) return null;
    const t = await PcImpostors.load(map); if (!t) return null; map.group.add(t.group);
    const w = map.world, warm = w.prewarm?.bind(w);
    if (warm) w.prewarm = async (...a) => { const r = await warm(...a), [scene, camera] = a, gl = map.renderer;
      if (gl && scene && camera) { t.update(camera.position); try { await (gl.compileAsync ? gl.compileAsync(t.group, camera, scene) : gl.compile(t.group, camera, scene)); } catch (err) { console.warn('pcimpostor prewarm', err); } for (const x of t.textures) gl.initTexture(x); }
      return r; };
    return t;
  } catch (err) { console.warn('PC impostors unavailable', err); return null; }
}
