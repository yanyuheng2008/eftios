// texstream.js - 地图网格材质的贴图流式加载 (meshworld.material 用; 地面 / 水面仍走 meshworld.texture 直接加载)
//   占位: 正式贴图没到之前材质先绑 8x8 占位图 (texproxy.bin, 颜色明暗同正式贴图; 法线图用平法线), 不再是没数据的黑色 / 纯灰。
//   优先级: meshworld.update 每轮按「距离 × 视线方向 × 屏幕占比」给每张贴图打分 (want), 近处和视线方向的先下;
//           只有用到它的网格要显示 / 在预载范围内才会下载, 不再网格一建材质就全部开下。
//   上传: 下载 + 解码 (ASTC 直传 / 回退图 createImageBitmap 在后台线程解码) 完成后进上传队列, 每帧按字节预算 initTexture 上传 GPU,
//         传完才把材质从占位换成正式贴图 (换 map 引用不会重编着色器)。部署界面 flush() 一次传完。
//   释放: 记录每张贴图被哪些已载入网格用到; 网格卸载后没人用的贴图 30 s 后释放 GPU, 材质换回占位 (以后再用到会重新下载)。
//         正式贴图上传后不再保留 CPU 端数据 (ASTC 的 mip 数组 / ImageBitmap), iOS WKWebView 内存上限低。
//   离线端地图包 (maps_pc) 的格式: iPhone 读 ASTC (textures.json 的 astc 记录, 文件在各图共用的 maps_pc/_shared/tex/<键>.astc, tools/transcode_astc.py);
//         每张分两个文件: <键>.s.astc = 小级 (首级 ≤ 256), <键>.astc = 更大的几级。先载小级, 再按「离相机多近 × 网格 UV 多密」算出屏幕上够用的首级边长,
//         不够才补大级, 走远 20 s 后降回去 (edgeFor / endFrame / swap)。常驻显存约为全尺寸的 1/6。
//         桌面读 DXT 原数据: 拆过的 (textures.json 的 dxt.s, tools/split_dxt.py) 和 ASTC 一样分 <名>.s.dxt 小级 / <名>.b.dxt 大级按需取、走远降级 (lod / fetchDxt);
//         没拆的整个 .dxt 载入。都没有才用回退图。ASTC 法线存成 RGB = x、A = y ('ra'), 占位和着色器解法跟着换 (meshworld.unityNormals)。
import * as THREE from '../lib/three.module.js';
import { budget } from './framebudget.js';
import { MOBILE } from './platform.js';
import { seg } from './perfseg.js';
import { pool } from './workpool.js';
const SPLIT_OFF = globalThis.localStorage?.getItem('sdc_dxtsplit') === '0';   // 调试: 电脑不用拆过的 DXT, 照旧读整个 .dxt (对照用)

const IDLE = 0, QUEUED = 1, FETCHING = 2, DECODED = 3, READY = 4;
const sizeOf = en => en.next?.bytes ?? en.bytes;
function discard(tex) { tex?.image?.close?.(); tex?.dispose(); }
// 同一文件的连续 mip 共享一个缓冲。只用低级时，视图仍可能留着整份原件。
function retained(en) {
  const tex = en.next?.tex ?? en.base;
  let bytes = 0, prev;
  for (const m of tex.mipmaps) {
    const buf = m.data?.buffer;
    if (buf && buf !== prev) { bytes += buf.byteLength; prev = buf; }
  }
  return Math.max(bytes, sizeOf(en));
}

export class TexStream {
  constructor(world) {
    this.w = world; this.entries = new Map(); this.queue = []; this.decoded = []; this.byMat = new WeakMap();
    this.fetching = 0; this.maxFetch = 6; this.touched = []; this.nTouched = 0; this.graves = [];   // graves: 等着晚点 dispose 的旧贴图 (bury)
    this.maxBuffered = MOBILE ? 16 : 48; this.maxDecodedBytes = (MOBILE ? 8 : 32) * 1024 * 1024; this.decodedBytes = 0;
    this.lowBytes = MOBILE ? 300e6 : 1.5e9;   // 显存用不到这么多就不急着降级 (降级也要重读重传一遍, 来回走会反复传); 电脑显存大, 拆过的 DXT 换细了一般不降回去
    this.releaseAfter = 30; this.t = 0; this.relT = 0; this.round = 0;
    this.proxyPix = new Map(); this.proxySize = 8;
    this.quality = { cap: 4096, k: 1 };   // 纹理质量 (meshworld.setTextureQuality)
    this.lowAfter = 20;   // 用不着这么细了多少秒后降级
    this.stats = { swaps: 0, fetched: 0, uploaded: 0, released: 0, uploadMsMax: 0, bytesGPU: 0, framesWithUpload: 0 };
    this.flat = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1); this.flat.needsUpdate = true; this.flat.userData.sdcPlaceholder = true;
    this.flatRA = new THREE.DataTexture(new Uint8Array([128, 128, 128, 128]), 1, 1); this.flatRA.needsUpdate = true; this.flatRA.userData.sdcPlaceholder = true;   // 'ra' 法线的平面
    this.grey = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1); this.grey.colorSpace = THREE.SRGBColorSpace; this.grey.wrapS = this.grey.wrapT = THREE.RepeatWrapping; this.grey.needsUpdate = true; this.grey.userData.sdcPlaceholder = true;
  }
  async loadProxies(url) {
    try {
      const r = await fetch(url); if (!r.ok) return; const buf = await r.arrayBuffer(), dv = new DataView(buf);
      if (dv.getUint32(0, true) !== 0x31505854) return;   // 'TXP1'
      const n = dv.getUint32(4, true), s = dv.getUint32(8, true), jl = dv.getUint32(12, true);
      const names = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 16, jl))); let o = 16 + jl;
      this.proxySize = s; for (let i = 0; i < n; i++, o += s * s * 4) this.proxyPix.set(names[i], new Uint8Array(buf, o, s * s * 4));
    } catch (e) { console.warn('texproxy', e); }
  }
  // ---------- 材质绑定 ----------
  entry(name, normal) {
    const key = normal ? name + '|n' : name; let en = this.entries.get(key);
    if (!en) { en = { key, name, normal, tm: this.w.texmeta[name], state: IDLE, base: null, variants: new Map(), proxies: new Map(), binds: [], users: new Set(), prio: Infinity, idleT: 0, bytes: 0, round: -1, wantT: 0, need: 0, floor: 0 }; this.entries.set(key, en); }
    return en;
  }
  // 材质的 map / normalMap 槽绑到某张贴图 (uv = 原版材质的 UVScale / UVOffset); 返回当前该用的贴图 (占位或正式)
  bind(mat, slot, name, uv, normal = false) {
    if (!name || !this.w.texmeta?.[name]) return null;
    const en = this.entry(name, normal), uvk = uv ? uv.join(',') : '';
    en.binds.push({ mat, slot, uvk, uv }); this.matList(mat).push(en);
    return en.state === READY ? this.variant(en, uvk, uv) : this.proxy(en, uvk, uv);
  }
  // 材质 → 绑定的贴图 (不放 userData: Material.clone 会把 userData 走一遍 JSON)
  matList(mat) { let l = this.byMat.get(mat); if (!l) this.byMat.set(mat, l = []); return l; }
  // 复制出来的材质 (草的淡出材质、路面细节材质等) 也要跟着换贴图
  cloneBinds(from, to) {
    for (const en of new Set(this.byMat.get(from))) for (const b of en.binds.filter(b => b.mat === from)) { en.binds.push({ ...b, mat: to }); this.matList(to).push(en); }
  }
  // 不经 clone (clone 会把共享的 source 标脏, 迫使 GPU 重传): 新 Texture 直接指向同一个 source, 版本号照抄, 共用同一张 GPU 贴图
  share(src, uv) {
    // 同一个类 (DataTexture / CompressedTexture / Texture) + 全部采样参数相同 → GPU 缓存键相同, 共用同一张 GPU 贴图;
    // copy() 会把共享 source 的版本号 +1 (迫使重传, 而正式贴图传完已经没有 CPU 数据了), 这里把它还原
    const sv = src.source.version, t = new src.constructor(); t.copy(src); src.source.version = sv; t.version = src.version;
    t.userData = { ...src.userData }; if (uv) { t.repeat.set(uv[0], uv[1]); t.offset.set(uv[2], uv[3]); }
    return t;
  }
  proxy(en, uvk, uv) {
    if (en.normal) return this.w.pcAstc && en.tm?.astc?.nm === 'ra' ? this.flatRA : this.flat;
    let p = en.proxies.get(uvk); if (p) return p;
    let base = en.proxies.get('#');
    if (!base) {
      const pix = this.proxyPix.get(en.name);
      if (pix) { const s = this.proxySize; base = new THREE.DataTexture(pix, s, s); base.colorSpace = THREE.SRGBColorSpace; base.wrapS = base.wrapT = THREE.RepeatWrapping;
        base.minFilter = THREE.LinearMipmapLinearFilter; base.magFilter = THREE.LinearFilter; base.generateMipmaps = true; base.flipY = false; base.userData.sdcPlaceholder = true; base.needsUpdate = true; }
      else base = this.grey;
      en.proxies.set('#', base);
    }
    p = uv ? this.share(base, uv) : base; en.proxies.set(uvk, p); return p;
  }
  variant(en, uvk, uv) {
    let v = en.variants.get(uvk); if (v) return v;
    v = uv ? this.share(en.base, uv) : en.base; en.variants.set(uvk, v); return v;
  }
  // ---------- 使用计数 / 优先级 ----------
  use(id, list) { for (const en of list) { en.users.add(id); en.idleT = 0; } }
  unuse(id, list) { for (const en of list) { en.users.delete(id); if (!en.users.size) en.idleT = this.t; } }
  beginFrame() { this.round++; this.nTouched = 0; }   // touched 不清空只记个数: 电脑每轮几千张, length = 0 再 push 会每轮重新分配
  // prio 越小越先 (近处 / 视线方向 / 大件); 每轮可见性刷新 (meshworld.update) 在 beginFrame / endFrame 之间调用
  // rho (每张贴图的 uv/米, 网格载入后才知道; meshworld.texDensity) + d (最近的实例离相机多少米) → 首级要多少像素; need = 直接指定
  // pxPerM: 不给 = 主画面的; 倍镜里看见的东西由 meshworld 传镜内的
  want(list, prio, rho = null, d = 0, need = 0, pxPerM = this.w.pxPerM) {
    const k = pxPerM / Math.max(1, d);
    for (let i = 0; i < list.length; i++) {
      const en = list[i]; if (need) en.floor = Math.max(en.floor || 0, need); const px = Math.max(rho ? k / rho[i] : 0, en.floor || 0);   // floor: 门这类不在逐帧刷新里的使用者定的下限
      if (en.round !== this.round) { en.round = this.round; en.prio = prio; en.need = px; if (this.lod(en)) this.touched[this.nTouched++] = en; } else { if (prio < en.prio) en.prio = prio; if (px > en.need) en.need = px; }
      en.wantT = this.t;
      if (en.state === IDLE && !(en.failT && performance.now() - en.failT < 5000)) { en.state = QUEUED; this.queue.push(en); }
    }
  }
  // 按需换级用哪份记录 ({w, h, mips, s}): 手机 ASTC / 电脑拆过的 DXT; null = 整张载入, 不换级
  lod(en) { const tm = en.tm; return this.w.pcAstc ? tm?.astc || null : !SPLIT_OFF && tm?.dxt?.s && (tm.dxt.fmt === 'BC7' ? this.w.bptc : this.w.s3tc) ? tm.dxt : null; }
  fetchLod(en, edge) { return this.w.pcAstc ? this.fetchAstc(en.tm.astc, edge) : this.fetchDxt(en, edge); }
  // 首级边长: 够 need 个像素用的最小一级, 不低于小级文件的首级
  edgeFor(en, need) { const a = this.lod(en), q = this.quality, top = Math.max(a.w, a.h), low = Math.max(1, top >> (a.mips - a.s)); let e = top; need *= q.k; while (((e >> 1) >= need || e > q.cap) && (e >> 1) >= low) e >>= 1; return e; }   // q: 纹理质量设置
  endFrame() {
    const T = this.touched; for (let i = 0, n = this.nTouched; i < n; i++) { const en = T[i];
      if (en.state === IDLE || en.state === QUEUED) { en.goal = this.edgeFor(en, en.need); continue; }
      if (en.state !== READY || en.busy) continue;
      const up = this.edgeFor(en, en.need), down = this.edgeFor(en, en.need * 1.5);   // 降级多留一半余量, 免得在阈值上来回换
      if (up > en.edge) { en.goal = up; en.lowT = null; } else if (down < en.edge) { en.lowT ??= this.t; if (this.stats.bytesGPU < this.lowBytes) continue; if (this.t - en.lowT < this.lowAfter) continue; en.goal = down; } else { en.lowT = null; en.goal = en.edge; continue; }
      if (!en.swapQ) { en.swapQ = true; this.queue.push(en); }
    }
    for (const en of this.queue) if (en.round !== this.round) en.prio = Infinity;
    this.queue.sort((a, b) => a.prio - b.prio); this.pump(); }
  // 还没下载完的 (排队 / 下载中), 只算最近一轮要的或已有网格在用的 —— 进局预热按它等
  pending() { let n = 0; for (const en of this.entries.values()) if ((en.state === QUEUED || en.state === FETCHING || en.busy || en.swapQ) && (en.users.size || en.round === this.round)) n++; return n; }
  // ---------- 下载 / 解码 ----------
  pump() {
    while (this.fetching < this.maxFetch && this.queue.length) {
      // 缓存命中可能一口气解出上百张，上传却要好多帧。按数量及已解出的字节限流，部署预热仍全速。
      let i = 0;
      if (!this.w.preloading && (this.decoded.length + this.fetching >= this.maxBuffered || this.decodedBytes >= this.maxDecodedBytes)) {
        // 只剩换级图时给第一张正式图留一个机会，不让近处的占位图等慢速换级。
        if (this.fetching || this.decoded.some(e => !e.next)) return;
        i = this.queue.findIndex(e => e.state === QUEUED); if (i < 0) return;
      }
      const en = i ? this.queue.splice(i, 1)[0] : this.queue.shift(), swap = en.swapQ;
      if (swap) { en.swapQ = false; if (en.state !== READY || en.goal === en.edge) continue; en.busy = true; }
      else { if (en.state !== QUEUED) continue; en.state = FETCHING; }
      this.fetching++; this.load(en, swap);
    }
  }
  async load(en, swap) {
    // fetch 会写 bytes/edge，写到本次任务里。旧地图的回信不能覆盖新任务，也不能占着新图的并发槽。
    const job = en.job = { name: en.name, normal: en.normal, tm: en.tm, goal: en.goal };
    try {
      const r = swap ? await this.fetchLod(job, job.goal) : await this.fetch(job);
      if (en.job !== job) { discard(swap ? r.tex : r); return; }
      if (swap) en.next = { tex: this.prepare(en, r.tex), bytes: r.bytes, edge: job.goal };
      else { en.base = r; en.bytes = job.bytes; en.edge = job.edge; en.state = DECODED; }
      en.retained = retained(en);
      this.decoded.push(en); this.decodedBytes += en.retained; this.stats.fetched++;
    } catch (err) {
      if (en.job !== job) return;
      console.warn('tex', en.name, err);
      if (swap) en.busy = false; else { en.state = IDLE; en.failT = performance.now(); }
    } finally {
      if (en.job === job) { en.job = null; this.fetching--; this.pump(); }
    }
  }
  async fetch(en) {
    const w = this.w, tm = en.tm, base = w.base + '/tex/' + en.name;
    let tex;
    if (w.pcAstc && tm.astc) { const goal = en.goal || this.edgeFor(en, 0), r = await this.fetchAstc(tm.astc, goal); tex = r.tex; en.bytes = r.bytes; en.edge = goal; }
    else if (w.astc && tm.block) {   // 离线端地图包 (maps_pc) 暂时只有回退图, 没有 block 字段 → 手机上也走回退图
      const r = await fetch(base + '.astc'); if (!r.ok) throw Error('HTTP ' + r.status); const buf = await r.arrayBuffer(), dv = new DataView(buf);
      const nm = dv.getUint16(6, true); let o = 16; const mips = []; let bytes = 0;
      for (let i = 0; i < nm; i++) { const mw = dv.getUint32(o, true), mh = dv.getUint32(o + 4, true), sz = dv.getUint32(o + 8, true); o += 12; mips.push({ data: new Uint8Array(buf, o, sz), width: mw, height: mh }); o += sz; bytes += sz; }
      tex = new THREE.CompressedTexture(mips, mips[0].width, mips[0].height, w.astcFormat(tm), THREE.UnsignedByteType);
      tex.minFilter = nm === 1 ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; en.bytes = bytes;
    } else if (this.lod(en)) { const goal = en.goal || this.edgeFor(en, 0), r = await this.fetchDxt(en, goal); tex = r.tex; en.bytes = r.bytes; en.edge = goal; }
    else if (tm.dxt && (tm.dxt.fmt === 'BC7' ? w.bptc : w.s3tc)) {
      // 离线端地图包 (桌面): DXT1 / DXT5 / BC7 原数据 (tools/pc_texture.py), 'S3TC' u8 格式 u8 0 u16 mip 数 u32 宽 u32 高, 每级 u32 宽 高 字节数 + 数据
      const r = await fetch(base + '.dxt'); if (!r.ok) throw Error('HTTP ' + r.status); const buf = await r.arrayBuffer(), dv = new DataView(buf);
      if (dv.getUint32(0, true) !== 0x43543353) throw Error('bad .dxt');
      const code = dv.getUint8(4), nm = dv.getUint16(6, true); let o = 16; const mips = []; let bytes = 0;
      for (let i = 0; i < nm; i++) { const mw = dv.getUint32(o, true), mh = dv.getUint32(o + 4, true), sz = dv.getUint32(o + 8, true); o += 12; mips.push({ data: new Uint8Array(buf, o, sz), width: mw, height: mh }); o += sz; bytes += sz; }
      while (mips.length > 1 && Math.max(mips[0].width, mips[0].height) > this.quality.cap) bytes -= mips.shift().data.length;   // 纹理质量: 丢掉最大的几级
      // DXT1 一律按 RGBA 解: Unity 的镂空叶子 / 栅栏常用 DXT1 的 1 位透明 (3 色模式的第 4 个索引), 按 RGB 解那些像素是不透明的黑色
      const fmt = code === 1 ? THREE.RGBA_S3TC_DXT1_Format : code === 5 ? THREE.RGBA_S3TC_DXT5_Format : THREE.RGBA_BPTC_Format;
      tex = new THREE.CompressedTexture(mips, mips[0].width, mips[0].height, fmt, THREE.UnsignedByteType);
      tex.minFilter = nm === 1 ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; en.bytes = bytes; this.stats.dxt = (this.stats.dxt || 0) + 1;
    } else {
      const r = await fetch(base + '.' + tm.fallback); if (!r.ok) throw Error('HTTP ' + r.status);
      const bmp = await createImageBitmap(await r.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });   // 后台线程解码
      tex = new THREE.Texture(bmp); tex.minFilter = THREE.LinearMipmapLinearFilter; en.bytes = bmp.width * bmp.height * 4 * 1.33;
    }
    return this.prepare(en, tex);
  }
  // 离线端 ASTC: 'ASTC' u8 块宽 u8 块高 u16 mip 数 u32 宽 u32 高, 每级 u32 宽 高 字节数 + 数据。
  // 桌面模拟 (localStorage.sdc_astcsim = '1', 预览服务器用 tools/serve_astcsim.py): 服务器解码成 RGBA 再给, 画面 = iPhone 上的 ASTC 画面, 字节数仍按 ASTC 记
  async fetchAstc(a, edge = 4096) {
    const sim = this.w.astcSim, low = Math.max(a.w, a.h) >> (a.mips - a.s), mid = low << (a.m || 0);   // m: 上线版把大级再拆开 (tools/asset_pack.py), <键>.m.astc = 512 那一级, <键>.astc 只剩 1024; 屏幕上只要 512 的就不下 1024
    const part = async (ext) => {
      const r = await fetch(`${this.w.base.replace(/[^/]+\/?$/, '_shared/tex/')}${a.f}${ext}${sim ? '?rgba' : ''}`); if (!r.ok) throw Error('HTTP ' + r.status);
      const buf = await r.arrayBuffer(), dv = new DataView(buf); if (dv.getUint32(0, true) !== (sim ? 0x41424752 : 0x43545341)) throw Error('bad .astc');
      const n = dv.getUint16(6, true), out = []; let o = 16;
      for (let i = 0; i < n; i++) { const width = dv.getUint32(o, true), height = dv.getUint32(o + 4, true), sz = dv.getUint32(o + 8, true); o += 12; out.push({ data: new Uint8Array(buf, o, sz), width, height }); o += sz; }
      return out;
    };
    const [big, half, small] = await Promise.all([edge > mid && a.mips > a.s + (a.m || 0) ? part('.astc') : [], a.m && edge > low ? part('.m.astc') : [], part('.s.astc')]);
    const mips = [...[...big, ...half].filter(m => Math.max(m.width, m.height) <= edge), ...small], nm = mips.length; let bytes = 0;
    for (const m of mips) bytes += Math.ceil(m.width / a.block[0]) * Math.ceil(m.height / a.block[1]) * 16;
    let tex; if (sim) { tex = new THREE.DataTexture(mips[0].data, mips[0].width, mips[0].height); tex.mipmaps = mips; tex.generateMipmaps = false; } else tex = new THREE.CompressedTexture(mips, mips[0].width, mips[0].height, this.w.astcFormat(a), THREE.UnsignedByteType);
    tex.minFilter = nm === 1 ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; this.stats.astc = (this.stats.astc || 0) + 1; return { tex, bytes };
  }
  // 电脑拆过的 DXT (tools/split_dxt.py): <名>.s.dxt = 首级 ≤ 256 的几级, <名>.b.dxt = 更大的几级 (edge 比小级首级大才取)。容器同 .dxt, 头里第 6 字节 = 1 表示块按字段拆开存
  async fetchDxt(en, edge = 4096) {
    const d = en.tm.dxt, low = Math.max(d.w, d.h) >> (d.mips - d.s), base = this.w.base + '/tex/' + en.name;
    const part = async (ext, cap = Infinity) => {
      const get = async () => { const r = await fetch(base + ext); if (!r.ok) throw Error('HTTP ' + r.status); return r.arrayBuffer(); };
      const buf = await get();
      // 只重排目标级及以下的块。失败时原件已转给线程才重取。
      if (buf.byteLength > 131072 && pool.ready && new Uint8Array(buf)[5]) {
        return pool.run('dxt', { buf, edge: cap }, [buf], async () => readDxt(buf.byteLength ? buf : await get(), cap));
      }
      return readDxt(buf, cap);
    };
    const [big, small] = await Promise.all([edge > low && d.big !== false && d.mips > d.s ? part('.b.dxt', edge) : null, part('.s.dxt')]);
    const mips = [...(big?.mips || []), ...small.mips]; let bytes = 0; for (const m of mips) bytes += m.data.length;
    const fmt = small.code === 1 ? THREE.RGBA_S3TC_DXT1_Format : small.code === 5 ? THREE.RGBA_S3TC_DXT5_Format : THREE.RGBA_BPTC_Format;   // DXT1 按 RGBA 解, 理由见 fetch()
    const tex = new THREE.CompressedTexture(mips, mips[0].width, mips[0].height, fmt, THREE.UnsignedByteType);
    tex.minFilter = mips.length === 1 ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; this.stats.dxt = (this.stats.dxt || 0) + 1; return { tex, bytes };
  }
  // 法线图线性空间 (NoColorSpace), 底色 sRGB; 平铺, 不翻转 (UE 的 UV 原点)
  prepare(en, tex) {
    tex.flipY = false; tex.colorSpace = en.normal ? THREE.NoColorSpace : THREE.SRGBColorSpace; tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.anisotropy = this.w.anisotropy ?? 4;
    tex.needsUpdate = true; return tex;
  }
  // ---------- 上传 / 换贴图 ----------
  // 每帧 (meshworld.cull) 调用: 按优先级在这一帧的上传预算 (framebudget.js) 里上传, 至少一张; all = 全部传完 (部署界面)
  tick(renderer, dt = 1 / 60, all = false) {
    this.t += dt;
    if (this.decoded.length) {
      // 还是占位图的先传, 换清楚一级的排后面 (和新东西抢上传只会让占位多停一会儿)
      this.decoded.sort((a, b) => !!a.next - !!b.next || a.prio - b.prio); let n = 0; const t0 = performance.now();
      while (this.decoded.length && (all || n === 0 || budget.left && sizeOf(this.decoded[0]) <= budget.bytes)) {
        // 只是换细一级的不急: 帧一吃紧就隔几帧才传一张。以前每帧至少传一张, 开镜时上百张接连换, iPad 上连着两秒只有 24 帧
        if (!all && this.decoded[0].next) { if (this.swapWait > 0) { this.swapWait--; break; } this.swapWait = budget.level > .9 ? 0 : Math.round((1 - budget.level) * 6); }
        const en = this.decoded.shift(), bytes = sizeOf(en); this.decodedBytes -= en.retained;
        const end = budget.clock(); if (!all) budget.spend(bytes, 2); if (en.next) this.swap(renderer, en); else this.upload(renderer, en); end(); n++;
      }
      if (!this.decoded.length) this.decodedBytes = 0;
      if (n) { const ms = performance.now() - t0; this.stats.framesWithUpload++; if (ms > this.stats.uploadMsMax) this.stats.uploadMsMax = ms; this.pump(); }
    }
    this.relT += dt; if (this.relT > 1) { this.relT = 0; this.collect(); }
    if (this.graves.length) this.digest();
  }
  flush(renderer) { this.tick(renderer, 0, true); }
  // 换级: 新的传上显卡 → 所有材质换过去 → 释放旧的
  swap(renderer, en) {
    const nx = en.next; en.next = null; en.busy = false; if (en.state !== READY) { nx.tex.dispose(); return; }   // 换的过程中被释放了
    const old = new Set([en.base, ...en.variants.values()]); renderer.initTexture(nx.tex); seg.add(3, nx.bytes / 1024); en.base = nx.tex; en.variants.clear();   // seg 3 = 贴图KB (perfseg.js)
    for (const b of en.binds) b.mat[b.slot] = this.variant(en, b.uvk, b.uv);
    this.bury(old); this.stats.bytesGPU += nx.bytes - en.bytes; this.stats.swaps++; en.bytes = nx.bytes; en.edge = nx.edge; en.lowT = null; this.dropCPU(en);
  }
  upload(renderer, en) {
    renderer.initTexture(en.base); seg.add(3, en.bytes / 1024); en.state = READY; this.stats.uploaded++; this.stats.bytesGPU += en.bytes;
    for (const b of en.binds) b.mat[b.slot] = this.variant(en, b.uvk, b.uv);
    this.dropCPU(en);
  }
  // GPU 有了就不再留 CPU 端数据 (texture.version 不变, Three 不会再传; 以后要重传 (改各向异性) 走 reload)
  dropCPU(en) {
    const src = en.base;
    if (src.isCompressedTexture) { const dims = src.mipmaps.map(m => ({ width: m.width, height: m.height, data: null })); for (const v of [src, ...en.variants.values()]) v.mipmaps = dims; }
    else if (src.isDataTexture) { const dims = src.mipmaps.map(m => ({ width: m.width, height: m.height, data: null })); for (const v of [src, ...en.variants.values()]) v.mipmaps = dims; src.source.data = { width: dims[0].width, height: dims[0].height, data: null }; }   // 模拟 ASTC
    else if (src.image?.close) { const im = src.image; src.source.data = { width: im.width, height: im.height }; im.close(); }
  }
  // 没有已载入网格在用、闲置超过 releaseAfter 秒的贴图: 释放 GPU, 材质换回占位
  collect() {
    for (const en of this.entries.values()) {
      // 网格还留着 (卸载要等 120 s)、但已经在预载圈外的: 降到小级
      if (en.state === READY && en.edge && !en.floor && !en.busy && !en.swapQ && this.stats.bytesGPU > this.lowBytes && this.t - (en.wantT || 0) > this.lowAfter) { const g = this.edgeFor(en, 0); if (g < en.edge) { en.goal = g; en.swapQ = true; this.queue.push(en); } }
      if (en.users.size || en.busy || en.state === IDLE || this.t - en.idleT < this.releaseAfter || this.t - (en.wantT || 0) < this.releaseAfter) continue;
      if (en.state === QUEUED || en.state === FETCHING) continue;   // 下载中的等它到 (下一轮再判)
      this.release(en);
    }
  }
  release(en) {
    if (en.job) { en.job = null; this.fetching--; en.busy = false; }
    const i = this.decoded.indexOf(en);
    if (i >= 0) { this.decoded.splice(i, 1); this.decodedBytes = this.decoded.length ? this.decodedBytes - en.retained : 0; }
    if (en.state === DECODED) { discard(en.base); en.base = null; }
    if (en.state === READY) { for (const b of en.binds) b.mat[b.slot] = this.proxy(en, b.uvk, b.uv); this.stats.bytesGPU -= en.bytes; this.stats.released++; }
    this.bury(new Set([...en.variants.values(), en.base].filter(Boolean))); en.base = null; en.variants.clear(); en.state = IDLE; en.prio = Infinity; en.edge = 0; en.lowT = null; en.swapQ = false;
    if (en.next) { en.next.tex.dispose(); en.next = null; en.busy = false; }   // 换级的那张已经下好、还没换上: 一起丢掉, 留着的话重新载入的正式贴图会被它顶掉, 一直停在占位色块
  }
  // 换下来 / 释放的贴图晚 4 秒再还给显卡 (中心区一轮分帧阴影件多、帧率低时 1.5 秒不够): 分帧阴影 (shadows.js) 规划时把镂空材质的深度版连贴图一起排进任务, 后面几帧才画完;
  // 这期间旧贴图已经没有 CPU 数据, 马上 dispose 的话 Three 会当成新贴图重传, 传的是空数据 (compressedTexSubImage2D 报错, 那张画黑)
  bury(list) { for (const t of list) this.graves.push(t, this.t + 4); }
  digest(all = false) { const g = this.graves; let i = 0; while (i < g.length && (all || g[i + 1] <= this.t)) { g[i].dispose(); i += 2; } if (i) g.splice(0, i); }
  // 整张图不用了 (meshworld.sleep): 已上传的全部释放
  sleep() {
    this.queue.length = 0;
    for (const en of this.entries.values()) {
      en.swapQ = false;
      if (en.state === QUEUED) en.state = IDLE;
      else if (en.state !== IDLE) this.release(en);
    }
    this.digest(true);
  }
  // 各向异性等采样参数变了: 已上传的贴图没有 CPU 数据, 只能释放后重新下载
  reloadAll() { for (const en of this.entries.values()) if (en.state === READY || en.state === DECODED) { const users = en.users.size; this.release(en); if (users) this.want([en], 1e6); } this.endFrame(); }
  info() {
    let ready = 0, proxy = 0, idle = 0; for (const en of this.entries.values()) { if (en.state === READY) ready++; else if (en.users.size) proxy++; else idle++; }
    const edges = {}; for (const en of this.entries.values()) if (en.state === READY && en.edge) edges[en.edge] = (edges[en.edge] || 0) + 1;
    return { edges, entries: this.entries.size, ready, waiting: proxy, idle, queued: this.queue.length, fetching: this.fetching, decoded: this.decoded.length, decodedBytes: this.decodedBytes, mbGPU: +(this.stats.bytesGPU / 1e6).toFixed(1), ...this.stats };
  }
}

// .s.dxt / .b.dxt → { code, mips: [{data, width, height}] }。拆过字段的 (第 6 字节 = 1) 拼回每块原来的字节顺序 (tools/split_dxt.py 的 shuffle 反过来):
//   DXT1 每块 8 字节 = 颜色 4 + 索引 4 → 文件里先全部颜色、再全部索引; DXT5 16 字节 = alpha 端点 2 + alpha 索引 6 + 颜色 4 + 索引 4 → 四条。按 u32 / u16 搬, 4096² 的 DXT5 约十几毫秒
export function readDxt(buf, edge = Infinity) {
  const dv = new DataView(buf); if (dv.getUint32(0, true) !== 0x43543353) throw Error('bad .dxt');
  const code = dv.getUint8(4), z = dv.getUint8(5), nm = dv.getUint16(6, true), mips = []; let o = 16;
  for (let i = 0; i < nm; i++) {
    const width = dv.getUint32(o, true), height = dv.getUint32(o + 4, true), sz = dv.getUint32(o + 8, true); o += 12;
    if (Math.max(width, height) <= edge) mips.push({ data: z ? unsplit(code, buf, o, sz) : new Uint8Array(buf, o, sz), width, height });
    o += sz;
  }
  return { code, mips };
}
function unsplit(code, buf, o, sz) {
  if (code === 1) {
    const n = sz >> 3, out = new Uint32Array(n * 2), c = new Uint32Array(buf, o, n), x = new Uint32Array(buf, o + n * 4, n);
    for (let k = 0, j = 0; k < n; k++, j += 2) { out[j] = c[k]; out[j + 1] = x[k]; }
    return new Uint8Array(out.buffer);
  }
  if (code === 5) {
    const n = sz >> 4, out = new Uint16Array(n * 8), s = new Uint16Array(buf, o, n * 8), A = n, C = n * 4, X = n * 6;
    for (let k = 0, j = 0; k < n; k++, j += 8) { const a = A + k * 3, c = C + k * 2, x = X + k * 2; out[j] = s[k]; out[j + 1] = s[a]; out[j + 2] = s[a + 1]; out[j + 3] = s[a + 2]; out[j + 4] = s[c]; out[j + 5] = s[c + 1]; out[j + 6] = s[x]; out[j + 7] = s[x + 1]; }
    return new Uint8Array(out.buffer);
  }
  return new Uint8Array(buf, o, sz);
}
