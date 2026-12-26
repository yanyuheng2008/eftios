// meshbatch.js - 同材质小件合批 (总计划块 D): 压离线端地图的 draw call
//   问题: 离线端场景一个视野里有 2000–3000 种网格、每种多半只有 1–2 个可见实例, 实例化网格 (meshworld) 是「每种网格 × 每个材质段 × 每级 LOD」一次绘制。
//   做法: 网格载入后, 总体积小的那些 LOD (实例数 × 该级几何 ≤ limit) 把每个实例按世界矩阵烘进「每种材质一个」的共用顶点页,
//         画的时候一种材质绑定一次状态, 用 WEBGL_multi_draw 一次提交所有可见实例的索引段 (没有这个扩展就循环 drawElements, 中间不换状态)。
//         实例多 / 几何大的 LOD 仍走实例化 (烘一份副本太占显存)。
//   不变: LOD 迟滞状态 (e.st)、逐实例视锥 / 阴影视锥裁剪、贴图优先级、载入 / 卸载都还在 meshworld, 这里只换「怎么画」。
//   顶点页: 自己建 GL 缓冲 (GLBufferAttribute), JS 侧不留副本; 上传走 COPY_WRITE_BUFFER 绑定点 (Three 不缓存这个绑定, 不会弄乱它的状态; 索引缓冲先绑一次 ELEMENT_ARRAY_BUFFER 定类型);
//         装不下时按 1.5 倍扩容, 旧内容用 copyBufferSubData 在显卡里搬。索引 u16, 一页最多 65535 个顶点。
//   会动的实例 (容器盖子 / 抽屉, lids.js → world.setInstanceMatrix): 第一次被改时退回实例化画法 (e.unbaked)。
//   localStorage.sdc_batch = '0' 关掉对照; sdc_batchlim = 每级 LOD 的上限 (KB)。
import * as THREE from '../lib/three.module.js';
import { seg } from './perfseg.js';

export const MAX_V = 65535;   // u16 索引里 0xFFFF 是图元重启, 不能当顶点号
const ROOM = 1.25;   // 开局时每页多留这么多空位: 刚好开满的话, 走到新地方第一个新网格就要把整页重新分配、拷一遍
const LIMIT = 128 * 1024;     // 一级 LOD 烘完 (全部实例) 的字节上限; 只有 1 个实例的不受限 (没有副本)

// 贴花 (贴在不透明面上的标线 / 污渍): 统一排在其它透明件之前画, 不用按远近排序 —— 它底下的不透明面写了深度, 挡在前后的玻璃都不会画错
export const isDecal = (m) => m.transparent && m.polygonOffset, DECAL_ORDER = -1;

// 只在阴影视锥里的实例: 合并包围盒 → 包围球。球在主视锥外 Three 就不把它画进主画面 (阴影通道照画)
export function emptyBox(box) {
  if (!box) return [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  box[0] = box[1] = box[2] = Infinity;
  box[3] = box[4] = box[5] = -Infinity;
  return box;
}
export function growBox(b, e, k) { const i = k * 3, x = e.cx[k], y = e.cy[k], z = e.cz[k], h = e.bounds; if (x - h[i] < b[0]) b[0] = x - h[i]; if (y - h[i + 1] < b[1]) b[1] = y - h[i + 1]; if (z - h[i + 2] < b[2]) b[2] = z - h[i + 2]; if (x + h[i] > b[3]) b[3] = x + h[i]; if (y + h[i + 1] > b[4]) b[4] = y + h[i + 1]; if (z + h[i + 2] > b[5]) b[5] = z + h[i + 2]; }
export function boxSphere(b, s) { s.center.set((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2); s.radius = Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 2; }

// 同一个材质既画实例化网格又画普通网格 (合批页、门) 时, Three 每切换一次就重新拼程序键、重传全部参数 (立交桥 1444 个材质里约 400 个两种都用)。
// 给普通网格一份「影子」: 编号自己一份, Three 就把两边分开记; 程序照样共用, 不多编译。其余字段照抄原材质: 合批页每帧画之前抄一遍 (BatchPool.end), 门 / 火车这些在 begin 里统一抄 (loose)。
//   以前影子的原型就是原材质 (Object.create), 改什么都自动跟着; 但几百个材质就有几百种原型, 引擎的属性缓存全部失效, 画世界的脚本里有三成花在查属性上
const plains = new WeakMap(), loose = new Set(); let plainId = 1e9;
export function syncPlain(v) {
  const m = v.sdcOf; v.map = m.map; v.normalMap = m.normalMap; v.emissiveMap = m.emissiveMap; v.visible = m.visible; v.opacity = m.opacity; v.emissiveIntensity = m.emissiveIntensity; v.transparent = m.transparent; v.side = m.side; v._alphaTest = m._alphaTest; v.depthWrite = m.depthWrite;   // 会不打招呼就改的 (贴图换级)
  if (v.version === m.version && ++v.sdcTick & 63) return v; v.version = m.version;   // 其余的: 材质声明变了, 或者每 64 次抄一遍
  v.name = m.name; v.blending = m.blending; v.side = m.side; v.vertexColors = m.vertexColors; v.opacity = m.opacity; v.transparent = m.transparent; v.alphaHash = m.alphaHash; v.premultipliedAlpha = m.premultipliedAlpha;
  v.depthFunc = m.depthFunc; v.depthTest = m.depthTest; v.depthWrite = m.depthWrite; v.colorWrite = m.colorWrite; v.shadowSide = m.shadowSide; v.polygonOffset = m.polygonOffset; v.polygonOffsetFactor = m.polygonOffsetFactor; v.polygonOffsetUnits = m.polygonOffsetUnits;
  v.dithering = m.dithering; v.alphaToCoverage = m.alphaToCoverage; v.forceSinglePass = m.forceSinglePass; v.visible = m.visible; v.toneMapped = m.toneMapped; v.userData = m.userData; v._alphaTest = m._alphaTest;
  v.color = m.color; v.map = m.map; v.emissive = m.emissive; v.emissiveIntensity = m.emissiveIntensity; v.emissiveMap = m.emissiveMap; v.normalMap = m.normalMap; v.normalScale = m.normalScale; v.normalMapType = m.normalMapType;
  v.lightMap = m.lightMap; v.lightMapIntensity = m.lightMapIntensity; v.aoMap = m.aoMap; v.aoMapIntensity = m.aoMapIntensity; v.bumpMap = m.bumpMap; v.specularMap = m.specularMap; v.alphaMap = m.alphaMap; v.envMap = m.envMap; v.displacementMap = m.displacementMap;
  v.combine = m.combine; v.reflectivity = m.reflectivity; v.refractionRatio = m.refractionRatio; v.wireframe = m.wireframe; v.flatShading = m.flatShading; v.fog = m.fog; v.onBeforeCompile = m.onBeforeCompile; v.customProgramCacheKey = m.customProgramCacheKey; v.onBeforeRender = m.onBeforeRender;
  return v;
}
const isFlat = v => !!v.sdcOf && Object.getPrototypeOf(v) !== v.sdcOf;
// 换图时 (MeshWorld.sleep) 把这张图的登记去掉; 门和火车每局重建, 会再登记
export function dropLoose(has) { for (const v of loose) if (has(v.sdcOf)) loose.delete(v); }
// paged: 合批页自己会抄, 不用登记
export function plainOf(mat, paged = false) {
  if (!mat?.isMaterial || mat.sdcOf || mat.transparent && mat.side === THREE.DoubleSide && !mat.forceSinglePass) return mat;   // 双面半透明: Three 画的时候会改材质本身的 side / version, 不能分开
  let v = plains.get(mat);
  if (!v) {
    if (mat.constructor === THREE.MeshLambertMaterial && !mat.defines) { v = new THREE.MeshLambertMaterial(); v.id = plainId++; v.sdcP = 0; v.sdcC = undefined; v.sdcTick = plainId & 63; v.sdcOf = mat; v.version = -1; }
    else { v = Object.create(mat); Object.defineProperties(v, { id: { value: plainId++ }, uuid: { value: THREE.MathUtils.generateUUID() }, sdcOf: { value: mat }, _listeners: { value: undefined, writable: true } }); }
    mat.addEventListener('dispose', () => { v.dispose(); loose.delete(v); }); plains.set(mat, v);
  }
  if (isFlat(v)) { syncPlain(v); if (paged !== true) loose.add(v); } return v;   // === true: 别处写 mats.map(plainOf), 第二个参数是序号
}
// 阴影图: 不镂空的合批页用自己的深度材质 (和 Three 内部那个一样), 不和实例化网格抢同一个来回切
let depthMat = null; const depthOf = (mat) => mat.alphaTest > 0 || mat.alphaMap || mat.displacementMap ? undefined : depthMat ||= new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });

// 空闲段表: 首次适配 + 归还时合并相邻段
export class FreeList {
  constructor(size) { this.size = size; this.list = size ? [[0, size]] : []; this.used = 0; }
  alloc(n) { for (let i = 0; i < this.list.length; i++) { const s = this.list[i]; if (s[1] < n) continue; const at = s[0]; if (s[1] === n) this.list.splice(i, 1); else { s[0] += n; s[1] -= n; } this.used += n; return at; } return -1; }
  free(at, n) {
    this.used -= n; const L = this.list; let i = 0; while (i < L.length && L[i][0] < at) i++;
    L.splice(i, 0, [at, n]);
    if (i + 1 < L.length && L[i][0] + L[i][1] === L[i + 1][0]) { L[i][1] += L[i + 1][1]; L.splice(i + 1, 1); }
    if (i > 0 && L[i - 1][0] + L[i - 1][1] === L[i][0]) { L[i - 1][1] += L[i][1]; L.splice(i, 1); }
  }
  grow(size) { const add = size - this.size, at = this.size; this.size = size; this.used += add; this.free(at, add); }
  fits(n) { return this.list.some((s) => s[1] >= n); }
}

// 一个 LOD 的一个材质段 → 只留用到的顶点。返回 { verts: 源顶点号, idx: 页内相对索引 }
const stamp = { a: new Int32Array(0), r: new Int32Array(0), v: new Uint32Array(0), n: 0 };
export function compact(index, start, count, nv) {
  if (stamp.a.length < nv) { stamp.a = new Int32Array(nv); stamp.r = new Int32Array(nv); stamp.v = new Uint32Array(nv); stamp.n = 0; }
  const { a, r, v: verts } = stamp, id = ++stamp.n, idx = new Uint32Array(count); let n = 0;
  for (let i = 0; i < count; i++) { const v = index[start + i]; if (a[v] !== id) { a[v] = id; r[v] = n; verts[n++] = v; } idx[i] = r[v]; }
  return { verts: verts.slice(0, n), idx };
}

// 把一段几何按 n 个世界矩阵烘进输出数组 (位置 f32×3, 法线 i8×4; 法线按 Three 实例化着色器的同一公式: 除以各轴缩放平方再乘旋转缩放)
export function bake(sec, src, mats, n, out) {
  const { verts, idx } = sec, nv = verts.length, ni = idx.length, P = src.pos, N = src.nrm, U = src.uv, C = src.col;
  for (let k = 0; k < n; k++) {
    const o = k * 16, m0 = mats[o], m1 = mats[o + 1], m2 = mats[o + 2], m4 = mats[o + 4], m5 = mats[o + 5], m6 = mats[o + 6], m8 = mats[o + 8], m9 = mats[o + 9], ma = mats[o + 10], tx = mats[o + 12], ty = mats[o + 13], tz = mats[o + 14];
    const sx = 1 / (m0 * m0 + m1 * m1 + m2 * m2 || 1), sy = 1 / (m4 * m4 + m5 * m5 + m6 * m6 || 1), sz = 1 / (m8 * m8 + m9 * m9 + ma * ma || 1), base = k * nv;
    for (let i = 0; i < nv; i++) {
      const v = verts[i], p = v * 3, q = v * 4, w = base + i, x = P[p], y = P[p + 1], z = P[p + 2];
      out.pos[w * 3] = m0 * x + m4 * y + m8 * z + tx; out.pos[w * 3 + 1] = m1 * x + m5 * y + m9 * z + ty; out.pos[w * 3 + 2] = m2 * x + m6 * y + ma * z + tz;
      const a = N[q] * sx, b = N[q + 1] * sy, c = N[q + 2] * sz; let nx = m0 * a + m4 * b + m8 * c, ny = m1 * a + m5 * b + m9 * c, nz = m2 * a + m6 * b + ma * c; const l = 127 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
      out.nrm[w * 4] = Math.round(nx * l); out.nrm[w * 4 + 1] = Math.round(ny * l); out.nrm[w * 4 + 2] = Math.round(nz * l); out.nrm[w * 4 + 3] = N[q + 3];   // 第 4 个字节 = 贴着的面第几层 (tools/mark_layers.mjs)
      out.uv[w * 2] = U[v * 2]; out.uv[w * 2 + 1] = U[v * 2 + 1];
      if (C) { out.col[w * 4] = C[q]; out.col[w * 4 + 1] = C[q + 1]; out.col[w * 4 + 2] = C[q + 2]; out.col[w * 4 + 3] = C[q + 3]; }
    }
    const io = k * ni, v0 = out.v0 + base; for (let i = 0; i < ni; i++) out.idx[io + i] = v0 + idx[i];
  }
}

const still = () => {};
// 一种材质 (× UV 格式 × 有无顶点色 × 投不投影) 的一页顶点
class Page {
  constructor(pool, key, mat, uv32, color, casts, capV, capI) {
    this.pool = pool; this.key = key; this.uv32 = uv32; this.color = color; this.blocks = 0;
    this.V = new FreeList(0); this.I = new FreeList(0); this.bufs = {}; this.ix = new Uint16Array(0); this.ixDirty = false;   // ix: 索引在脚本里留一份, 有改动就整页重传一次 (flush)
    this.vn = 0; this.vs = new Int32Array(16); this.vc = new Int32Array(16); this.sn = 0; this.ss = new Int32Array(16); this.sc = new Int32Array(16); this.ln = 0; this.ls = new Int32Array(16); this.lc = new Int32Array(16);   // l* = 倍镜镜内那一遍; 主画面 / 阴影要画的索引段 (字节偏移, 个数)
    const g = this.geo = new THREE.BufferGeometry(); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity); this.box = null; this.resize(capV, capI);
    this.flat = isFlat(plainOf(mat, true)); const m = this.mesh = new THREE.Mesh(g, plainOf(mat, true)); m.sdcStill = true; m.name = 'batch:' + mat.name; m.matrixAutoUpdate = false; m.updateMatrixWorld = still; if (casts) m.customDepthMaterial = depthOf(mat); m.castShadow = casts; m.receiveShadow = true; m.visible = false; m.renderOrder = isDecal(mat) ? DECAL_ORDER : 0; m.userData.sdcBatch = true;
    // Three 正常画第一段 (绑好材质 / 缓冲), 其余的段在它的回调里接着画, 中间没有任何状态变化。count = -1: Three 直接返回, 一个 GL 绘制都不发
    const first = (n, s, c) => { g.drawRange.start = n ? s[0] >> 1 : 0; g.drawRange.count = n ? c[0] : -1; };
    //   主画面 / 镜内: 多于一段时, Three 绑好状态后由 sdcMulti 一次 multi-draw 全交出去, 少一次调用。影子那边 (shadows.js 直接调) many 是 false, 照旧先画第一段
    let many = false; const ext = pool.ext; m.sdcMulti = (r, start, count) => { if (many) { const L = pool.renderer.sdcLens; pool.all(many, L ? this.ls : this.vs, L ? this.lc : this.vc); } else r.render(start, count); };
    m.onBeforeRender = () => { const L = pool.renderer.sdcLens, n = L ? this.ln : this.vn; first(n, L ? this.ls : this.vs, L ? this.lc : this.vc); many = ext && n > 1 ? n : false; };
    m.onAfterRender = () => { if (many) many = false; else if (pool.renderer.sdcLens) pool.rest(this.ln, this.ls, this.lc); else pool.rest(this.vn, this.vs, this.vc); };
    m.onBeforeShadow = () => first(this.sn, this.ss, this.sc); m.onAfterShadow = () => pool.rest(this.sn, this.ss, this.sc);
    m.parent = pool.group;   // 要画的那一帧才挂进场景 (meshworld.relist)
  }
  layout() { return [['position', 'pos', 3, 4, 12], ['normal', 'nrm', 4, 1, 4], ['uv', 'uv', 2, this.uv32 ? 4 : 2, this.uv32 ? 8 : 4], ...(this.color ? [['color', 'col', 4, 1, 4]] : [])]; }
  resize(capV, capI) {
    this.geo.sdcGen = (this.geo.sdcGen || 0) + 1;   // 换缓冲了: 引擎那边的静物短路要重新核对一次
    const gl = this.pool.gl, g = this.geo;
    const make = (name, old, oldBytes, bytes) => {
      const b = gl.createBuffer();
      if (name === 'idx') {   // WebGL 按第一次绑定定缓冲类型: 索引缓冲必须先绑一次 ELEMENT_ARRAY_BUFFER, 否则以后不能当索引用。绑在空 VAO 上, 再还原 Three 当前的 VAO
        const vao = gl.getParameter(gl.VERTEX_ARRAY_BINDING); gl.bindVertexArray(null); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null); gl.bindVertexArray(vao);
      }
      gl.bindBuffer(gl.COPY_WRITE_BUFFER, b); gl.bufferData(gl.COPY_WRITE_BUFFER, bytes, gl.STATIC_DRAW);
      if (old && oldBytes && name !== 'idx') { gl.bindBuffer(gl.COPY_READ_BUFFER, old); gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, 0, 0, oldBytes); gl.bindBuffer(gl.COPY_READ_BUFFER, null); }
      gl.bindBuffer(gl.COPY_WRITE_BUFFER, null); if (old) gl.deleteBuffer(old); this.bufs[name] = b; this.pool.bytes += bytes - oldBytes; return b;
    };
    if (capV > this.V.size) {
      for (const [attr, name, size, el, stride] of this.layout()) {
        const a = new THREE.GLBufferAttribute(make(name, this.bufs[name], this.V.size * stride, capV * stride), name === 'pos' || (name === 'uv' && this.uv32) ? gl.FLOAT : name === 'uv' ? gl.HALF_FLOAT : name === 'nrm' ? gl.BYTE : gl.UNSIGNED_BYTE, size, el, capV);
        if (el === 1) a.normalized = true; g.setAttribute(attr, a);   // 换新的属性对象: Three 据此重绑 VAO
      }
      this.V.grow(capV);
    }
    if (capI > this.I.size) { capI += capI & 1; const ix = new Uint16Array(capI); ix.set(this.ix); this.ix = ix; this.dirty(); g.setIndex(new THREE.GLBufferAttribute(make('idx', this.bufs.idx, this.I.size * 2, capI * 2), gl.UNSIGNED_SHORT, 1, 2, capI)); this.I.grow(capI); }
  }
  // 索引有改动, 等这一帧末尾传。每次弄脏都要记进 pool.fresh: 原来新开的页 / 扩容的页只标了脏、没记账, 这一帧别的页又没动的话 end() 就不传,
  // 显卡里那一页全是 0 = 整页的东西都看不见 (碰撞还在): 森林围墙「有缺口却走不过去」, 2026-12-23, analysis/traps/REPORT.md
  dirty() { if (!this.ixDirty) { this.ixDirty = true; this.pool.fresh++; } }
  // 往显卡正在用的索引缓冲中间补一段, Safari 要「显卡搬旧内容 → 处理器重扫索引 → 等显卡」, 一帧碰几页就等几次。整块重传是新缓冲, 不用等
  flush() { if (!this.ixDirty) return 0; this.ixDirty = false; const gl = this.pool.gl; gl.bindBuffer(gl.COPY_WRITE_BUFFER, this.bufs.idx); gl.bufferData(gl.COPY_WRITE_BUFFER, this.ix, gl.DYNAMIC_DRAW); gl.bindBuffer(gl.COPY_WRITE_BUFFER, null); seg.add(1, this.ix.byteLength / 1024); return this.ix.byteLength; }
  // 预留: 尽量扩容到能装下 nv / ni; 顶点到 65535 封顶, 装不下返回 false (另开一页)
  ensure(nv, ni) {
    const need = (F, n, cap) => F.fits(n) ? F.size : Math.min(cap, Math.max(F.size + n, Math.ceil(F.size * 1.5)));
    const v = need(this.V, nv, MAX_V), i = need(this.I, ni, 1 << 28); if (!this.V.fits(nv) && v - this.V.size < nv) return false;
    this.resize(v, i); return true;
  }
  // to: 0 主画面 / 1 阴影 / 2 倍镜镜内。和上一段首尾相接就并成一段 (同一网格的几份、相邻网格在页里常常挨着)
  push(to, start, count) {
    let S = to === 0 ? this.vs : to === 1 ? this.ss : this.ls, C = to === 0 ? this.vc : to === 1 ? this.sc : this.lc; const n = to === 0 ? this.vn : to === 1 ? this.sn : this.ln;
    if (n && S[n - 1] + C[n - 1] * 2 === start * 2) { C[n - 1] += count; return; }
    if (n >= S.length) { const s2 = new Int32Array(n * 2), c2 = new Int32Array(n * 2); s2.set(S); c2.set(C); S = s2; C = c2; if (to === 0) { this.vs = S; this.vc = C; } else if (to === 1) { this.ss = S; this.sc = C; } else { this.ls = S; this.lc = C; } }
    S[n] = start * 2; C[n] = count; if (to === 0) this.vn++; else if (to === 1) this.sn++; else this.ln++;
  }
  dispose() { const L = this.pool.w.shown?.children, at = L ? L.indexOf(this.mesh) : -1; if (at >= 0) L.splice(at, 1); this.mesh.parent = null; for (const L of [this.pool.live, this.pool.seen]) { const i = L.indexOf(this); if (i >= 0) L.splice(i, 1); } this.geo.dispose(); for (const b of Object.values(this.bufs)) this.pool.gl.deleteBuffer(b); this.pool.bytes -= this.V.size * this.layout().reduce((s, l) => s + l[4], 0) + this.I.size * 2; }
}

export class BatchPool {
  constructor(world) {
    const ls = globalThis.localStorage; this.w = world; this.group = world.group; this.renderer = world.renderer; this.gl = world.renderer.getContext?.(); this.ext = world.renderer.extensions.get('WEBGL_multi_draw');
    this.on = ls?.getItem('sdc_batch') !== '0' && !!this.gl?.copyBufferSubData;   // 要 WebGL2; 没有就全走实例化
    this.limit = (+ls?.getItem('sdc_batchlim') * 1024) || LIMIT;
    this.pages = new Map(); this.live = []; this.seen = []; this.fresh = 0; this.bytes = 0; this.scratch = null; this.stats = { lods: 0, instances: 0 };
  }
  // 剩下的索引段: 状态已经由 Three 绑好
  rest(n, s, c) {
    if (n < 2) return; const gl = this.gl; let total = 0; for (let i = 1; i < n; i++) total += c[i];
    if (this.ext) { this.ext.multiDrawElementsWEBGL(gl.TRIANGLES, c, 1, gl.UNSIGNED_SHORT, s, 1, n - 1); this.renderer.info.update(total, gl.TRIANGLES, 1); }
    else for (let i = 1; i < n; i++) { gl.drawElements(gl.TRIANGLES, c[i], gl.UNSIGNED_SHORT, s[i]); this.renderer.info.update(c[i], gl.TRIANGLES, 1); }
  }
  all(n, s, c) { const gl = this.gl; let total = 0; for (let i = 0; i < n; i++) total += c[i]; this.ext.multiDrawElementsWEBGL(gl.TRIANGLES, c, 0, gl.UNSIGNED_SHORT, s, 0, n); this.renderer.info.update(total, gl.TRIANGLES, 1); }
  // 载入后定哪几级 LOD 合批 (只算账, 不上传)。返回 [每级: null | {secs, bytes, done}] 或 null
  plan(e, lods, mats, casts) {
    if (!this.on || e.md.src !== 'pc' || (e.kind !== 'arch' && e.kind !== 'detail') || !e.bounds || e.stride !== 1) return null;
    const at = lods[0].attributes, uv32 = at.uv.array.BYTES_PER_ELEMENT === 4, color = !!at.color, vs = 20 + (uv32 ? 4 : 0) + (color ? 4 : 0), nv = at.position.count; let any = false;
    const out = lods.map((g) => {
      if (e.n > 1 && g.index.count * 2 * e.n > this.limit) return null;   // 光索引就超了
      const secs = []; let bytes = 0;
      for (const { start, count, materialIndex } of g.groups.length ? g.groups : [{ start: 0, count: g.index.count, materialIndex: 0 }]) {
        const mat = mats[materialIndex] || mats[0]; if (!count || !mat.visible) continue; if (mat.userData.water || (mat.transparent && !isDecal(mat))) return null;   // 玻璃 / 半透明要按远近排序, 不能并
        const s = compact(g.index.array, start, count, nv); if (s.verts.length * e.n > MAX_V) return null;
        bytes += e.n * (s.verts.length * vs + count * 2); secs.push({ mat, verts: s.verts, idx: s.idx, nv: s.verts.length, ni: count });
      }
      if (e.n > 1 && bytes > this.limit) return null;
      any = true; return { secs, bytes, done: false, uv32, color, casts };
    });
    return any ? out : null;
  }
  key(mat, l) { return `${mat.uuid}|${+l.uv32}${+l.color}${+l.casts}`; }
  page(mat, l, nv, ni, hint) {
    const key = this.key(mat, l); let list = this.pages.get(key); if (!list) this.pages.set(key, list = []);
    for (const p of list) if (p.V.fits(nv) && p.I.fits(ni)) return p;
    const last = list[list.length - 1]; if (last?.ensure(nv, ni)) return last;
    const p = new Page(this, key, mat, l.uv32, l.color, l.casts, Math.min(MAX_V, Math.max(nv, Math.ceil((hint?.nv || 0) * ROOM))), Math.max(ni, hint ? Math.ceil(hint.ni * Math.min(ROOM, MAX_V / Math.max(1, hint.nv))) : 0)); list.push(p); return p;
  }
  // 烘 + 上传一个网格的合批 LOD (meshworld.cull 按每帧预算放行时调)
  commit(e, g, hints) {
    const at = g.lods[0].attributes, src = { pos: at.position.array, nrm: at.normal.array, uv: at.uv.array, col: at.color?.array }, gl = this.gl;
    for (const l of g.bk) {
      if (!l || l.done) continue; l.done = true; this.stats.lods++; this.stats.instances += e.n;
      for (const s of l.secs) {
        const nv = s.nv * e.n, ni = s.ni * e.n, p = s.page = this.page(s.mat, l, nv, ni, hints?.get(this.key(s.mat, l)));
        s.v0 = p.V.alloc(nv); s.i0 = p.I.alloc(ni); p.blocks++;
        const o = this.buffers(nv, ni, l); o.v0 = s.v0; bake(s, src, e.mats, e.n, o);
        const put = (buf, at, view) => { gl.bindBuffer(gl.COPY_WRITE_BUFFER, buf); gl.bufferSubData(gl.COPY_WRITE_BUFFER, at, view); };
        for (const [, name, size, , stride] of p.layout()) put(p.bufs[name], s.v0 * stride, o[name].subarray(0, nv * size));
        p.ix.set(o.idx.subarray(0, ni), s.i0); p.dirty(); gl.bindBuffer(gl.COPY_WRITE_BUFFER, null); s.verts = s.idx = null;   // 烘完不留
      }
    }
  }
  // 复用的临时数组
  buffers(nv, ni, l) {
    let s = this.scratch; if (!s || s.nv < nv || s.ni < ni) { const v = Math.max(nv, s?.nv || 4096), i = Math.max(ni, s?.ni || 12288); s = this.scratch = { nv: v, ni: i, pos: new Float32Array(v * 3), nrm: new Int8Array(v * 4), uv16: new Uint16Array(v * 2), uv32: new Float32Array(v * 2), col: new Uint8Array(v * 4), idx: new Uint16Array(i), v0: 0 }; }
    s.uv = l.uv32 ? s.uv32 : s.uv16; return s;
  }
  // 部署界面: 已载入的一次烘完; 先按材质合计大小, 页一次开够, 不用反复扩容
  commitAll(geo, meshes) {
    const hints = new Map(), todo = [];
    for (const [id, g] of geo) { if (!g.bk || g.committed) continue; todo.push([meshes[id], g]); for (const l of g.bk) if (l && !l.done) for (const s of l.secs) { const k = this.key(s.mat, l); let h = hints.get(k); if (!h) hints.set(k, h = { nv: 0, ni: 0 }); h.nv += s.nv * meshes[id].n; h.ni += s.ni * meshes[id].n; } }
    for (const [e, g] of todo) { this.commit(e, g, hints); g.committed = true; }
    this.scratch = null; this.flush(); return todo.length;
  }
  free(e, g) {
    for (const l of g.bk || []) {
      if (!l?.done) continue; this.stats.lods--; this.stats.instances -= e.n;
      for (const s of l.secs) { const p = s.page; p.V.free(s.v0, s.nv * e.n); p.I.free(s.i0, s.ni * e.n); if (!--p.blocks) { p.dispose(); const L = this.pages.get(p.key); L.splice(L.indexOf(p), 1); if (!L.length) this.pages.delete(p.key); } }
    }
    g.bk = null;
  }
  // 有改动的索引页整页传上去 (每页一次)。fresh = 这一帧新弄脏了几页 (meshworld.admit 按它记账)
  flush() { this.fresh = 0; for (const L of this.pages.values()) for (const p of L) p.flush(); }
  // live = 这一帧有东西要画的页 (draw 里登记), seen = 上一帧的。只碰这些, 不用每帧把上千页走两三遍
  begin() { for (const v of loose) syncPlain(v); const L = this.live; for (let i = 0; i < L.length; i++) { const p = L[i]; p.vn = p.sn = p.ln = 0; p.box = null; p.hot = false; } this.live = this.seen; this.live.length = 0; this.seen = L; }
  draw(l, e, k, view, shadow, lens = false) {
    const S = l.secs;
    for (let i = 0; i < S.length; i++) {
      const s = S[i], at = s.i0 + k * s.ni, p = s.page;
      if (!p.hot) { p.hot = true; this.live.push(p); }
      if (view) p.push(0, at, s.ni);
      if (lens) p.push(2, at, s.ni);
      if (shadow) {
        p.push(1, at, s.ni);
        if (!p.vn) {
          if (!p.box) p.box = p.shadowBox = emptyBox(p.shadowBox);
          growBox(p.box, e, k);
        }
      }
    }
  }
  end() {
    if (this.fresh) this.flush(); let n = 0, subs = 0; const L = this.live, S = this.seen;
    for (let i = 0; i < S.length; i++) if (!S[i].hot) { const m = S[i].mesh; m.visible = false; m.nV = m.nL = 0; }
    for (let i = 0; i < L.length; i++) { const p = L[i], m = p.mesh; m.nV = p.vn; m.nL = p.ln; m.visible = p.vn + p.sn + p.ln > 0; if (p.flat) syncPlain(m.material); subs += p.vn; if (p.vn) n++; if (p.vn || p.ln) p.geo.boundingSphere.radius = Infinity; else if (p.sn) boxSphere(p.box, p.geo.boundingSphere); }
    this.stats.drawn = n; this.stats.subs = subs;
  }
  info() { let n = 0, uv = 0, cv = 0; for (const L of this.pages.values()) for (const p of L) { n++; uv += p.V.used; cv += p.V.size; } return { on: this.on, multiDraw: !!this.ext, limitKB: this.limit / 1024, pages: n, materials: this.pages.size, mb: +(this.bytes / 1e6).toFixed(1), fill: cv ? +(uv / cv).toFixed(2) : 0, ...this.stats }; }
}
