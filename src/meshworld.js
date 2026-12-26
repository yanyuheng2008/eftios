// meshworld.js - 原版静态网格的流式加载与实例化渲染 (ASTC 贴图 / JPG 回退, 距离 LOD, 按需加载/卸载)
import { windowSlots, appendSlots } from './windowGlass.js';
import { glossOf, applyGloss } from './gloss.js';
import * as THREE from '../lib/three.module.js';
import { stitchTerrain, repairUV, keepSections } from './mapgeometry.js';
import { loadWater, waterMaterial } from './water.js';
import { fogSheetMaterial } from './fogsheet.js';
import { shipSnowHorizon } from './shipNight.js';
import { styleUniforms } from './lightingpipe.js';
import { screen } from './upscale.js';
import { TexStream } from './texstream.js';   // 网格材质贴图: 占位 → 按优先级下载 → 每帧限量上传 → 换上; 没人用就释放
import { pcRecord, shaderStats } from './pcmaterials.js';   // 离线端 (EFT Unity) 着色器 → 画法映射表
import { rockDetail, rockTextures } from './rockdetail.js';
import { MOBILE } from './platform.js';
import { SoftOcc, occluderTris } from './softocc.js';   // 逐帧遮挡: 眼前的墙后面不提交
import { seg } from './perfseg.js';
import { budget } from './framebudget.js';   // 每帧上传 / 解析的余量
import { VisSet, rowsHash } from './occlusion.js';   // 室内遮挡剔除: 离线端烘好的可见集 (有 vis.bin 的图)
import { WorldRows } from './worldRows.js';
import { BatchPool, plainOf, dropLoose, isDecal, DECAL_ORDER, emptyBox, growBox, boxSphere } from './meshbatch.js';   // 同材质小件合批 (运行时烘进共用顶点页 + multi-draw), 压 draw call

const ASTC_FMT = { '4x4': THREE.RGBA_ASTC_4x4_Format, '5x5': THREE.RGBA_ASTC_5x5_Format, '6x6': THREE.RGBA_ASTC_6x6_Format, '8x8': THREE.RGBA_ASTC_8x8_Format, '10x10': THREE.RGBA_ASTC_10x10_Format, '12x12': THREE.RGBA_ASTC_12x12_Format, '5x4': THREE.RGBA_ASTC_5x4_Format, '6x5': THREE.RGBA_ASTC_6x5_Format, '8x5': THREE.RGBA_ASTC_8x5_Format, '8x6': THREE.RGBA_ASTC_8x6_Format, '10x5': THREE.RGBA_ASTC_10x5_Format, '10x6': THREE.RGBA_ASTC_10x6_Format, '10x8': THREE.RGBA_ASTC_10x8_Format, '12x10': THREE.RGBA_ASTC_12x10_Format };

const still = () => {};
// 底色颜色照离线端 Gamma 算法的图 (pcmaterials.js 的 exact)。别的图同样算错了, 换过去整张图会偏暗、反差变大, 要先给用户看对比图再加进来。调试: localStorage.sdc_exact = '1' 全部开 / '0' 全部关
const EXACT_TINT = /\/ground_zero(_high)?\/?$/;
export class MeshWorld {
  constructor(base, renderer, group) {
    this.base = base; { const v = globalThis.localStorage?.getItem('sdc_exact'); this.exact = v === '1' || v !== '0' && EXACT_TINT.test(base); } this.renderer = renderer; this.group = group; this.astc = !!renderer.extensions.get('WEBGL_compressed_texture_astc');
    // 桌面: 离线端地图包的 DXT1 / DXT5 原数据直接上传 (颜色图是 sRGB, 要 s3tc_srgb); BC7 要 BPTC。没有就用回退图
    const ext = (n) => !!renderer.extensions.get(n);
    this.s3tc = ext('WEBGL_compressed_texture_s3tc') && ext('WEBGL_compressed_texture_s3tc_srgb'); this.bptc = ext('EXT_texture_compression_bptc');
    if (globalThis.localStorage?.getItem('sdc_nodxt') === '1') this.s3tc = this.bptc = false;   // 调试: 强制走回退图对照
    // 离线端地图包的 ASTC (块 D): iPhone 原生; 桌面可以用 tools/serve_astcsim.py 模拟画面 (sdc_astcsim = '1')
    this.astcSim = !this.astc && globalThis.localStorage?.getItem('sdc_astcsim') === '1'; this.pcAstc = this.astc || this.astcSim;
    // 离线端 QualitySettings.lodBias 四档画质都是 2: 原版的 LOD 切换 / 消失距离 = 导出器按 screenRelativeHeight 算的 2 倍。桌面照原版; 手机按画质档 (settings.js, 移动端适配)
    this.lodBias = MOBILE ? 1 : 2; this.soft = new SoftOcc(); this.occT = 0; this.waiting = new Set(); this.parsed = []; this.shadowDirty = true; this.shadowReach = 140;   // shadowDirty: 阴影盒附近的投影件多了 / 少了, 该重画阴影了 (单纯换粗细不算)
    this.pxPerM = 850;   // 1 米外 1 米宽的东西占多少像素 (cull 按当前相机更新, 开镜放大时跟着变大): texstream 按它定贴图要多细
    this.meshes = []; this.geo = new Map(); this.loading = new Set(); this.queue = []; this.textures = new Map(); this.materials = new Map(); this.instanced = new Map(); this.stats = { draws: 0, tris: 0, loaded: 0 };
    this.texLoader = new THREE.TextureLoader(); this.variants = {}; this.maxConcurrent = 6; this.t = 0;
    this.scale = 1; this.budget = MOBILE ? 1600000 : 2600000;   // 每帧三角形预算
    // 画质 (settings.applyVideo -> configure): 视距倍率 / LOD 距离倍率 / 小物件距离倍率 / 草距离与抽稀步长 / 雾终点 / 动态性能调节
    this.opts = { view: 1, lod: 1, detail: 1, grass: 35, grassStride: 1, fogFar: 420, auto: true };
    this.grassFade = { value: 35 }; this.fadeNow = { value: 0 }; this.clock0 = performance.now() / 1000; this.trisAvg = null; this.govT = 0; this.texStarted = 0; this.texLoading = 0;
    this.shown = new THREE.Group(); this.shown.name = 'meshworld'; this.shown.matrixAutoUpdate = false; this.shown.updateMatrixWorld = still; group?.add(this.shown);
    this.stream = new TexStream(this); this.batch = new BatchPool(this);
  }
  // 按画质重算每个网格的可见 / LOD 距离 (平方)。只改阈值, 实例的显示状态 (st) 保留, 由 update 的迟滞处理过渡。
  configure(o = {}) {
    const p = Object.assign(this.opts, o), B = p.biasView ?? this.lodBias, BL = p.biasLod ?? this.lodBias, [f0, f1, f2] = p.near || [64, 64, 64]; this.grassFade.value = p.grass; this.shadowDirty = true;
    for (const e of this.meshes) {
      let v = e.base * (e.biasV ? B : 1); const L1 = e.l1 * (e.biasL ? BL : 1), L2 = e.biasL === 2 ? e.l2 * BL : e.biasL ? Math.max(e.l2, L1 * 2) : e.l2;
      if (e.kind === 'arch') v = v * p.view;
      else if (e.kind === 'detail') v = v * p.view * p.detail;
      else if (e.kind === 'grass') v = p.grass;
      else if (e.kind === 'door') v = v * p.view;
      else if (e.kind === 'terrain') v = Math.min(v, p.fogFar + 100);   // 雾终点以外的地形全是雾色, 不画 (旧版画到 1500 m × 自适应系数, 多出几十个 draw call)
      if (e.loot) v=Math.max(v,Math.max(40,f0));
       // Quality may coarsen geometry, never remove solid props within the walking corridor.
       // near = [小于 0.6 米, 0.6–2 米, 更大的] 至少画多远: 低档只放小件提前消失, 挡人挡子弹的大件不动
       if (['arch','detail','door'].includes(e.kind)) v=Math.max(v,e.loot?Math.max(40,f0):e.wsize<.6?f0:e.wsize<2?f1:f2);
      e.vis = v * v; e.lod1 = (L1 * p.lod) ** 2; e.lod2 = (L2 * p.lod) ** 2; e.stride = e.kind === 'grass' ? Math.max(1, p.grassStride | 0) : 1;
    }
    if (!p.auto) this.scale = 1;
  }
  async load(onProgress) {
    const j = async (n) => (await fetch(`${this.base}/${n}`)).json();
    onProgress?.('读取网格清单'); this.meta = await j('meshes.json'); this.mats = await j('materials.json'); this.texmeta = await j('textures.json'); this.cells = await j('cells.json');
    this.surfaces = await j('surfaces.json');
    await this.stream.loadProxies(`${this.base}/texproxy.bin`);   // 8x8 占位图 (tools/build_tex_proxies.py)
    this.water = await loadWater(this);
    // 路面细节: 离线端原版路面材质的底层贴图 / 法线 (tools/export_road_materials.py), 只有海关有
    // 只有用到 Lite 路面材质 (mode 'road') 的图才有这个文件 (现在只有 Lite 海关), 其它图不请求, 免得 404
    this.roadDetails = Object.values(this.mats).some(m => m?.mode === 'road') ? await fetch(`${this.base}/road_details.json`).then(r => r.ok ? r.json() : null).catch(() => null) : null;
    const ib = new Float32Array(await (await fetch(`${this.base}/cells.bin`)).arrayBuffer());
    this.occl = !this.cells.vis ? null : await VisSet.load(this.base, ib).catch(err => { console.warn('vis.bin 读取失败, 不做遮挡剔除', err); return null; });
    // Terminal playback and the inactive Icebreaker cast own specific source renderers.
    // Keep original row identities independently of PVS atom IDs and Detail dedupe.
    const trackRows = this.mapKey === 'terminal' || this.mapKey === 'icebreaker' || this.trackSourceRows;
    this.containerRows = ib.length / 11;
    this.containerHash = this.occl?.info.hash ?? rowsHash(new Uint32Array(ib.buffer, ib.byteOffset, ib.length));
    this.sourceRows = trackRows ? new WorldRows(this.containerRows, this.containerHash, ib.byteOffset) : null;
    // 按网格归并实例
    const per = this.meta.meshes.map(() => []);
    for (const c of this.cells.cells) {
      if (c.only && this.mapKey && !c.only.includes(this.mapKey)) continue;   // 日夜共用包 (工厂): 只属于另一版的实例不画 (map.js 设 mapKey)
      if (c.layer === 'Door') continue;   // 门由 doors.js 单独构建 (旧导出把门部件的相对变换当成了世界变换)
      for (let k = 0; k < c.n; k++) { const o = (c.off + k * 11); const mi = ib[o] | 0; per[mi].push(ib.subarray(o + 1, o + 11)); }
    }
    const q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), m = new THREE.Matrix4();
    this.windowSlots = windowSlots(this, per, ib.length / 11);
    this.meshes = this.meta.meshes.map((md, i) => {
      // 同一网格的相同变换只画一次；不合并材质不同的网格，也不量化相邻物件。
      let list=per[i];
      if (md.layer==='Detail' && list.length>1) {
        const unique=new Set();
        list=list.filter(a=>{
          const key=a.join(',');
          if (unique.has(key)) return false;
          unique.add(key); return true;
        });
      }
      this.sourceRows?.bind(i, per[i], list);
      const spare = this.windowSlots?.spare.get(i);
      let hidden = null;
      if (spare) ({ list, hidden } = appendSlots(list, spare));
      const n = list.length; const mats = new Float32Array(n * 16); const cx = new Float32Array(n), cy = new Float32Array(n), cz = new Float32Array(n); let scaleMax = 1;
      // 大件按每个实例的世界包围盒最近点算距离。只看中心会让长墙、路面和整幢建筑在脚下消失。
      const bounds = md.layer!=='Grass' && md.bbox ? new Float32Array(n*3) : null;
      const bb = md.bbox || [0, 0, 0, 1, 1, 1]; const bc = new THREE.Vector3((bb[0] + bb[3]) / 2, (bb[1] + bb[4]) / 2, (bb[2] + bb[5]) / 2); const size = Math.max(bb[3] - bb[0], bb[4] - bb[1], bb[5] - bb[2]);
      for (let k = 0; k < n; k++) { const a = list[k]; p.set(a[0], a[1], a[2]); q.set(a[3], a[4], a[5], a[6]); s.set(a[7], a[8], a[9]); m.compose(p, q, s); mats.set(m.elements, k * 16); const c = bc.clone().applyMatrix4(m); cx[k] = c.x; cy[k] = c.y; cz[k] = c.z; scaleMax = Math.max(scaleMax, Math.abs(a[7]), Math.abs(a[8]), Math.abs(a[9]));
        if (bounds) {
          const a=m.elements;
          for (let axis=0;axis<3;axis++) bounds[3*k+axis]=.5*(
            Math.abs(a[axis])*(bb[3]-bb[0])+Math.abs(a[axis+4])*(bb[4]-bb[1])+Math.abs(a[axis+8])*(bb[5]-bb[2]));
        }
      }
      // 实例 → 可见集里的原子号 (行号从它在 cells.bin 里的位置倒推); 整个网格都不剔 (全 0) 就不留表
      // VIS2 switches to u32 above 65,535 atoms (Icebreaker has 80,562).
      // Keep that width here: truncating a hull's id tests an unrelated room's visibility.
      let atom = null; if (this.occl && bounds) { atom = new this.occl.atom.constructor(n); let any = 0; for (let k = 0; k < n; k++) any |= atom[k] = this.occl.atom[((list[k].sourceOffset ?? list[k].byteOffset) / 4 - 1) / 11]; if (!any) atom = null; }
      let lit = null; if (this.occl?.lit && bounds) { lit = new Uint8Array(n); let all = 1; for (let k = 0; k < n; k++) all &= lit[k] = this.occl.lit[((list[k].sourceOffset ?? list[k].byteOffset) / 4 - 1) / 11]; if (all) lit = null; }   // 0 = 照不到太阳, 不用投影
      const wsize = size * scaleMax; const layer = md.layer;
      const ok = md.ok; const terrainTile = md.name.startsWith('Terrain_') ? md.name.split('_')[1] : null;   // 原版地形块网格 -> 使用按块的 splat 材质
      // 基础可见距离 (米, 倍率 1): 按世界尺寸; 草/细节更近。实际值由 configure 按画质缩放
      const kind = terrainTile ? 'terrain' : layer === 'Vista' ? 'vista' : layer === 'Grass' ? 'grass' : layer === 'Detail' && wsize < 24 ? 'detail' : layer === 'Door' ? 'door' : 'arch';
      const base = kind === 'terrain' ? 1500 : kind === 'vista' ? 2000 : kind === 'grass' ? 35 : kind === 'detail' ? Math.min(110, 18 + wsize * 10) : kind === 'door' ? 60 : Math.min(620, 28 + wsize * 16);
      // LOD 距离: 地形块 87.5 m 见方、LOD0 3.2 万面, 原来按尺寸算到 394 m 才降级 (占掉六成预算, 逼得自适应把全图视距压到 0.5×); 改为 150 / 350 m
      let l1 = kind === 'terrain' ? 150 : Math.max(28, wsize * 4.5), l2 = kind === 'terrain' ? 350 : Math.max(60, wsize * 10), b0 = base;
      // 离线端场景 (tools/export_pc_map.py): LOD 切换距离和消失距离按 Unity LODGroup 的 screenRelativeHeight 换算好了
      // 倍率在 configure 里乘 (跟画质档走): biasL 1 = 只有第一级有原版距离 (第二级取两倍), 2 = 两级都有
      const biasL = md.lodDist ? md.lodDist[1] ? 2 : 1 : 0, biasV = !!md.cull && kind !== 'terrain' && !md.biased;
      if (md.lodDist) { l1 = md.lodDist[0]; if (md.lodDist[1]) l2 = md.lodDist[1]; }
      if (md.cull && kind !== 'terrain') b0 = md.cull;   // biased: 导出时已经乘过 (森林的大石头, 手机上也要这么远)
      // agg: 全部实例合起来的包围盒 (中心 + 半边长)。相机离它都够不着预载圈的网格, update() 一次比较就跳过
      const agg = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]; for (let k = 0; k < n; k++) { const hx = bounds ? bounds[k * 3] : 0, hy = bounds ? bounds[k * 3 + 1] : 0, hz = bounds ? bounds[k * 3 + 2] : 0; agg[0] = Math.min(agg[0], cx[k] - hx); agg[1] = Math.min(agg[1], cy[k] - hy); agg[2] = Math.min(agg[2], cz[k] - hz); agg[3] = Math.max(agg[3], cx[k] + hx); agg[4] = Math.max(agg[4], cy[k] + hy); agg[5] = Math.max(agg[5], cz[k] + hz); }
      return { biasL, biasV, agg, lastUsed: 0, moved: null, unbaked: null, hidden, sorts: false, rho: null, act: bounds ? new Int32Array(n) : null, na: 0, box: new Float64Array(6), id: i, md, n, mats, bounds, atom, lit, cx, cy, cz, wsize, kind, base: b0, l1, l2, vis: b0 * b0, lod1: l1 * l1, lod2: l2 * l2, stride: 1, st: new Uint8Array(n), ok, tris: md.lods || [1], terrainTile };
    });
    this.configure(); this.streamPrepare();
    console.log(`meshworld: ${this.meshes.length} meshes, ${ib.length / 11} instances, astc=${this.astc}`);
  }
  // ---------- 贴图 / 材质 ----------
  // 同一贴图在不同材质里有不同 UVScale/UVOffset 时用变体 (共享图像数据, 各自的 repeat/offset)
  textureUV(name, uv) {
    const base = this.texture(name); if (!base || !uv) return base; const key = `${name}|${uv.join(',')}`; if (this.textures.has(key)) return this.textures.get(key);
    const t = base.clone(); t.repeat.set(uv[0], uv[1]); t.offset.set(uv[2], uv[3]); if (base.isCompressedTexture ? !base.mipmaps.length : !base.image?.width) t.version = 0;   // 未加载完: 等基础贴图加载回调再标记更新
    (this.variants[name] = this.variants[name] || []).push(t); this.textures.set(key, t); return t;
  }
  texture(name) {
    if (this.textures.has(name)) return this.textures.get(name);
    const tm = this.texmeta[name]; let tex;
    if (!tm) { tex = null; }
    else if (this.astc) {
      tex = new THREE.CompressedTexture([], tm.w, tm.h, ASTC_FMT[`${tm.block[0]}x${tm.block[1]}`] || THREE.RGBA_ASTC_8x8_Format, THREE.UnsignedByteType); tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter;
      this.texStarted++; this.texLoading++;   // 进局预热 (preload) 按这两个数等贴图到齐
      fetch(`${this.base}/tex/${name}.astc`).then(r => r.arrayBuffer()).then(buf => { const dv = new DataView(buf); const nm = dv.getUint16(6, true); let o = 16; const mips = []; for (let i = 0; i < nm; i++) { const w = dv.getUint32(o, true), h = dv.getUint32(o + 4, true), sz = dv.getUint32(o + 8, true); o += 12; mips.push({ data: new Uint8Array(buf, o, sz), width: w, height: h }); o += sz; } tex.mipmaps = mips; tex.image = { width: mips[0].width, height: mips[0].height }; if (nm === 1) tex.minFilter = THREE.LinearFilter; tex.needsUpdate = true;
        for (const v of this.variants[name] || []) { v.mipmaps = mips; v.image = tex.image; v.minFilter = tex.minFilter; v.needsUpdate = true; } }).catch(e => console.warn('tex', name, e)).finally(() => this.texLoading--);
    } else {
      this.texStarted++; this.texLoading++;
      tex = this.texLoader.load(`${this.base}/tex/${name}.${tm.fallback}`, () => { this.texLoading--; for (const v of this.variants[name] || []) v.needsUpdate = true; }, undefined, () => this.texLoading--); tex.minFilter = THREE.LinearMipmapLinearFilter;
    }
    if (tex) { tex.flipY = false; tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.anisotropy = this.anisotropy ?? 4; }
    this.textures.set(name, tex); return tex;
  }
  material(name) {
    if (this.materials.has(name)) return this.materials.get(name);
    if (this.water && name===this.water.config.material) {
      const mat=waterMaterial(this); this.materials.set(name,mat); return mat;
    }
    // 离线端材质 (maps_pc, 带 unity 原始参数): 画法按 pcmaterials.js 的着色器映射表现算 (改映射不用重导)
    const m = this.mats[name]?.unity ? pcRecord(this.mats[name].unity, this.texmeta, this.exact) : (this.mats[name] || {}); const mode = m.mode || 'opaque';
    if (m.fogSheet) { const mat=fogSheetMaterial(this,name,m); this.materials.set(name,mat); return mat; }
    // 贴图走 texstream: 先绑占位 (8x8 同色图 / 平法线), 正式贴图传上 GPU 后自动换上 (换 map 引用不重编着色器)
    const mat = new THREE.MeshLambertMaterial({ color: m.base && this.texmeta?.[m.base] ? 0xffffff : 0x8a8a86 });
    mat.map = this.stream.bind(mat, 'map', m.base, m.uv); mat.normalMap = this.stream.bind(mat, 'normalMap', m.normal, m.nuv || m.uv, true);   // nuv: 法线图有自己的平铺 (pcmaterials.js)
    if (m.tint) mat.color.setRGB(m.tint[0], m.tint[1], m.tint[2]);   // 原版材质实例的 Tint (线性), 底色贴图 × Tint; 无贴图时即为纯色
    if (mode === 'masked' || mode === 'foliage' || mode === 'grass') { mat.alphaTest = m.cutoff ?? (mode === 'grass' ? 0.3 : 0.45); mat.side = THREE.DoubleSide; mat.alphaToCoverage = true;   /* MSAA 开着时镂空边也抗锯齿 (upscale.js) */ }
    if (mode === 'foliage' || mode === 'grass') foliageNormals(mat, m.hue);   // 柔和风格: 叶片法线朝上一半, 不再一面白一面黑
    if (mode === 'translucent' || mode === 'glass') { mat.transparent = true; mat.opacity = m.tint && m.tint[3] < 0.995 ? Math.max(0.15, m.tint[3] * (m.opacity ?? 1)) : (m.opacity ?? 0.6); mat.depthWrite = false; }
    if (mode === 'glass') { mat.side=THREE.DoubleSide; mat.forceSinglePass=true; if (m.glass) glassAlpha(mat, m.glass); }
    if (mode === 'road' || m.decal || m.offset) { mat.polygonOffset=true; mat.polygonOffsetFactor=m.offset?.[0] ?? -1; mat.polygonOffsetUnits=m.offset?.[1] ?? -1; }
    if (m.double) mat.side = THREE.DoubleSide;
    if (m.emissive) { mat.emissive.setRGB(...m.emissive.map(x => Math.min(x, 6))); if (m.emissiveMap) mat.emissiveMap = this.stream.bind(mat, 'emissiveMap', m.emissiveMap, m.uv); }
    const ra = this.pcAstc && this.texmeta[m.normal]?.astc?.nm === 'ra';
    if (m.rock) rockDetail(this, mat, m); else if (m.normal && !m.vertPaint && (ra || this.texmeta[m.normal]?.nm === 'ag')) unityNormals(mat, ra);   // DXT5nm (x 在 A): 按 Unity UnpackNormalmapRGorAG 解
    if (m.vertPaint && m.layers) this.vertPaint(mat, m);
    if (mode === 'invisible') mat.visible = false;
    // 单面墙板和薄屋顶必须从阳光一侧也能投影。
    if (!mat.transparent && !mat.polygonOffset) mat.shadowSide=THREE.DoubleSide;
    mat.name = name;
    if (this.mapKey === 'icebreaker' && name === 'Snow_pile_02#15') shipSnowHorizon(mat);
    if (mode === 'opaque' || mode === 'glass' || mode === 'masked') applyGloss(mat, glossOf(name, this.mats[name]?.unity, this.exact));   // 高光和反射 (gloss.js)
    this.bakedLighting?.apply(mat);
    this.materials.set(name, mat); return mat;
  }
  setLighting(lighting) {
    this.bakedLighting=lighting;
    if (lighting) for (const material of this.materials.values()) lighting.apply(material);
  }
  // 各向异性按原版画质表 (settings.liteQuality); 改了要重新上传已载入的贴图
  setAnisotropy(n) {
    if (this.anisotropy === n) return; this.anisotropy = n;
    for (const t of this.textures.values()) if (t && t.anisotropy !== n) { t.anisotropy = n; if (t.version > 0) t.needsUpdate = true; }
    this.stream.reloadAll();   // 流式贴图传完不留 CPU 数据, 改采样参数只能重新下载
  }
  // 纹理质量 (settings.TEXTURE): 首级最大边长 cap / 需要的像素数打折 k。ASTC 按需换级自动生效; 桌面的 DXT 整张载入, 要重新下载
  setTextureQuality(q) {
    if (MOBILE) this.stream.lowBytes = q.cap <= 256 ? 120e6 : q.cap <= 512 ? 200e6 : 300e6; const o = this.stream.quality; if (o.cap === q.cap && o.k === q.k) return; this.stream.quality = q; if (!this.pcAstc) this.stream.reloadAll();
  }
  // ---------- 几何 ----------
  parseMesh(buf) { return parseSMB(buf); }
  // 换到别的图时 (main.js dropMap): 网格、合批页、流式贴图全部放掉
  sleep() {
    this.sourceRows?.clear();
    // 换图后旧请求即使迟到，也不能把旧网格挂回来或删掉下次同编号的加载标记。
    this.loading = new Set(); this.queue.length = 0;
    for (const stop of this.meshReads || []) stop();
    for (const pending of this.parsed.splice(0)) pending.cancel();
    for (const e of this.meshes) if (this.geo.has(e.id)) this.unload(e);
    this.waiting.clear(); this.job = null; dropLoose(m => this.materials.get(m.name) === m); this.stream.sleep(); this.soft?.pickDrop(); this.occNow = true; this.culled = false;
  }
  // 正式开关 (块 C pcterrain.js 调): 有离线端地形时不画 Lite 地形块 (terrainTile); 已载入的卸掉, 以后也不再载。返回藏掉的块数
  hideTerrainTiles() { let n = 0; for (const e of this.meshes) if (e.terrainTile && e.ok) { if (this.geo.has(e.id)) this.unload(e); e.ok = false; n++; } this.stats.terrainTilesHidden = n; return n; }
  // 同上, 离线端细节草 (块 C pcgrass.js) 载入后不画借来的 Lite 草 (kind 'grass')
  hideLiteGrass() { let n = 0; for (const e of this.meshes) if (e.kind === 'grass' && e.ok) { if (this.geo.has(e.id)) this.unload(e); e.ok = false; n++; } this.stats.liteGrassHidden = n; return n; }
  // 容器盖子 / 抽屉 (lids.js) 等改单个实例的摆放: 写进 e.mats, update() / cull() 下一轮照常拷给可见实例
  setInstanceMatrix(meshId, k, m) { const e = this.meshes[meshId]; if (!e || k < 0 || k >= e.n) return false; const a = m.elements ?? m, g = this.geo.get(meshId);
    if (g?.bk) for (let i = 0; i < 16; i++) if (Math.abs(e.mats[k * 16 + i] - a[i]) > 1e-6) { (e.unbaked ||= new Uint8Array(e.n))[k] = 1; break; }   // 已烘进合批页的实例要动了: 以后走实例化画法
    const mv = e.moved ||= new Uint8Array(e.n); if (!mv[k]) { mv[k] = 1; this.occNow = true; this.soft?.pickDrop(); }   // 会动的不当遮挡面: 第一次动时整批马上重挑; 以后它已经不在里面, 不用每帧再挑
    this.shadowDirty = true; if (e.atom) e.atom[k] = 0; if (e.lit) e.lit[k] = 1;   // 会动的实例不再按可见集剔 (盖子翻起来能从掩体后面露头)
    e.mats.set(a, k * 16); if (g) g.sig = null; return true; }
  // Successful takeover is applied by the next cull, before any render pass.
  // Reject fade/non-bounded paths rather than hiding a whole shared mesh.
  setHiddenRows(owner, rows, identity) {
    return this.sourceRows?.set(owner, rows, identity,
      id => this.geo.get(id)?.fims ? null : this.meshes[id], entries => this.rowsChanged(entries)) ?? false;
  }
  restoreHiddenRows(owner) { return this.sourceRows?.restore(owner, entries => this.rowsChanged(entries)) ?? false; }
  rowsChanged(entries) {
    for (const e of entries) { const g = this.geo.get(e.id); if (g) g.sig = null; }
    this.shadowDirty = true; this.occNow = true; this.soft?.pickDrop();
    // Previously selected triangles may belong to the hidden renderer. Remove
    // that stale occluder set before the next frame, not one frame afterwards.
    this.soft?.choose?.([], 0, 0, 0);
  }
  // 借来的 Lite 草 (maps_pc 的 Grass 格子) 贴到离线端地形上: 实例离地面高差超过 tol 的丢掉。
  // 立交桥外圈 Lite 改过地形 (块 C 核对: 15% 的点差 0.5 m 以上), 照搬的草在那里浮空 / 埋地。要在网格载入前调 (map.js 接地形后)
  dropFloating(heightAt, tol = 0.35) {
    let dropped = 0;
    for (const e of this.meshes) {
      if (e.kind !== 'grass' || e.md.src !== 'lite-temp' || this.geo.has(e.id) || !e.n) continue;
      const keep = []; for (let k = 0; k < e.n; k++) { const h = heightAt(e.mats[k * 16 + 12], e.mats[k * 16 + 14]); if (h > -999 && Math.abs(e.mats[k * 16 + 13] - h) <= tol) keep.push(k); }
      if (keep.length === e.n) continue; dropped += e.n - keep.length;
      const pick = (a, w) => { const o = new Float32Array(keep.length * w); keep.forEach((k, i) => o.set(a.subarray(k * w, k * w + w), i * w)); return o; };
      e.mats = pick(e.mats, 16); e.cx = pick(e.cx, 1); e.cy = pick(e.cy, 1); e.cz = pick(e.cz, 1); if (e.bounds) e.bounds = pick(e.bounds, 3); e.n = keep.length; e.st = new Uint8Array(e.n);
    }
    this.stats.grassDropped = dropped; return dropped;
  }
  // 调试 (离线端地图包): 每个着色器多少材质、映射成什么画法
  shaderStats() { const pc = Object.fromEntries(Object.entries(this.mats).filter(([, m]) => m?.unity).map(([k, m]) => [k, m.unity])); return shaderStats(pc, this.texmeta); }
}
// 草 / 树叶 (双面 alphaTest): 网格法线本来朝上, Three 给背面的法线乘 faceDirection 翻成朝下 → 背面拿不到日光和天光 (天光下半球黑) → 整簇纯黑,
// 绕着走正反面互换就一闪一闪。这里先撤掉翻转, 再向世界上方混 styleUniforms.foliageUp (柔和 0.5 / 原版 0)
// 注意: 每个 onBeforeCompile 补丁都要在 customProgramCacheKey 上加自己的标记。Three 默认的键是「最后一个 onBeforeCompile 的源码」,
// 外面再包一层烘焙光照 (bakedlighting.apply) 后, 植被和普通镂空 / 法线材质的键就一模一样, 共用一个程序 → 植被修正丢了, 背光的叶片发黑
// hue = SpeedTree 的 _HueVariation (Gamma rgb + 强度): 原版每棵树按位置取 0–1 的随机数 × 强度往这个颜色偏, 再把最亮的通道补回一半。以前没做, 树全是一样的荧光绿。
//   合批以后着色器里不知道是哪棵树, 随机数改用世界坐标的缓变噪声; 照原数值松树会成片变橙, 和原版观感对不上 (EFT 自己的 SpeedTreeEFT 着色器怎么用这个值没核到) → 只取三成 (几米一变)
function foliageNormals(mat, hue) {
  const prev = mat.onBeforeCompile, key = mat.customProgramCacheKey.bind(mat);
  mat.onBeforeCompile = (sh, r) => {
    prev?.(sh, r); sh.uniforms.sdcFoliageUp = styleUniforms.foliageUp;
    sh.fragmentShader = '#define SDC_LEAF\nuniform float sdcFoliageUp;\n' + sh.fragmentShader.replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nvec3 sdcUp = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz); normal = normalize(mix(normal * faceDirection, sdcUp, sdcFoliageUp) + sdcUp * 0.001);');
    if (hue) {
      sh.uniforms.sdcHue = { value: new THREE.Vector4(...hue) };
      sh.fragmentShader = 'uniform vec4 sdcHue;\n' + sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
#ifdef USE_FOG
  { vec2 sdcHp = (vSdcFogRel + cameraPosition).xz; float sdcHa = clamp((0.55 + 0.3 * sin(sdcHp.x * 0.83 + sin(sdcHp.y * 0.37) * 2.0) + 0.3 * sin(sdcHp.y * 0.71 + 1.7)) * sdcHue.a * 0.3, 0.0, 1.0); vec3 sdcHb = sqrt(diffuseColor.rgb), sdcHs = mix(sdcHb, sdcHue.rgb, sdcHa);
    sdcHs *= max(sdcHb.r, max(sdcHb.g, sdcHb.b)) / max(max(sdcHs.r, max(sdcHs.g, sdcHs.b)), 1e-3) * 0.5 + 0.5; diffuseColor.rgb = sdcHs * sdcHs; }
#endif`);
    }
  };
  mat.customProgramCacheKey = () => key() + (hue ? '|sdc-foliage-h' : '|sdc-foliage');
}
// EFT 玻璃的不透明度: 贴图 A (光泽度) 的 dirt 次方 + offset (pcmaterials.js 有出处)。反射没做, 所以比原版少一层亮的倒影
function glassAlpha(mat, [dirt, offset]) {
  const prev = mat.onBeforeCompile, key = mat.customProgramCacheKey.bind(mat), u = { sdcGlass: { value: new THREE.Vector2(dirt, offset) } };
  mat.onBeforeCompile = (sh, r) => { prev?.(sh, r); Object.assign(sh.uniforms, u); sh.fragmentShader = 'uniform vec2 sdcGlass;\n' + sh.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n\tdiffuseColor.a = clamp(pow(max(diffuseColor.a, 1e-4), sdcGlass.x) + sdcGlass.y, 0.0, 1.0);'); };
  mat.customProgramCacheKey = () => key() + '|sdc-glass';
}
// 离线端法线图: Unity 的法线贴图多是 DXT5nm (x 在 A、y 在 G、R≈1), 回退图 / 普通 RGB 法线 A = 1。
// Unity UnpackNormalmapRGorAG: x *= w 两种都对, z 按单位长度补
const UNITY_NM = 'vec4 sdcNm = texture2D( normalMap, vNormalMapUv, sdcMip[ 2 ] ); sdcNm.x *= sdcNm.w; vec3 mapN = vec3( sdcNm.xy * 2.0 - 1.0, 0.0 ); mapN.z = sqrt( max( 0.0, 1.0 - dot( mapN.xy, mapN.xy ) ) );';
// ra = ASTC 存法 (tools/transcode_astc.py): RGB = x、A = y
const ASTC_NM = 'vec2 sdcNm = texture2D( normalMap, vNormalMapUv, sdcMip[ 2 ] ).ra * 2.0 - 1.0; vec3 mapN = vec3( sdcNm, sqrt( max( 0.0, 1.0 - dot( sdcNm, sdcNm ) ) ) );';
function unityNormals(mat, ra = false) {
  const prev = mat.onBeforeCompile, key = mat.customProgramCacheKey.bind(mat);
  mat.onBeforeCompile = (sh, r) => { prev?.(sh, r); sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_maps>', THREE.ShaderChunk.normal_fragment_maps.replace('vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;', ra ? ASTC_NM : UNITY_NM)); };
  mat.customProgramCacheKey = () => key() + (ra ? '|sdc-astc-nm' : '|sdc-unity-nm');
}
// Vert Paint (EFT Custom/Vert Paint Shader Solid / SoftCutout Decal): 三层底色 + 法线, 顶点色 rgb = 各层权重, 按 _Heights 高度遮罩咬合; a = 软边透明度 (路面盖在地形上)。
// 原版着色器源码没有 (编译后的), 混合式是推断: w = 顶点色 × (0.25 + 高度), 四次方后归一 (高的一层在交界处先露出来)
MeshWorld.prototype.vertPaint = function vertPaint(mat, m) {
  const L = m.layers, has = L.map(Boolean), u = { vpBlend: { value: 4 } }, uvU = (a) => new THREE.Vector4(...(a || [1, 1, 0, 0]));
  for (let i = 0; i < 3; i++) {
    if (!L[i]) continue;
    u['vpMap' + i] = { value: null }; u['vpMap' + i].value = this.stream.bind(u['vpMap' + i], 'value', L[i].base, null);
    u['vpUv' + i] = { value: uvU(L[i].uv) }; u['vpTint' + i] = { value: new THREE.Color().setRGB(L[i].tint[0], L[i].tint[1], L[i].tint[2]) };
    if (L[i].normal) { u['vpNrm' + i] = { value: null }; u['vpNrm' + i].value = this.stream.bind(u['vpNrm' + i], 'value', L[i].normal, null, true); u['vpNuv' + i] = { value: uvU(L[i].nuv) }; }
  }
  const hasH = !!m.heights; if (hasH) { u.vpH = { value: null }; u.vpH.value = this.stream.bind(u.vpH, 'value', m.heights.t, null, true); u.vpHuv = { value: uvU(m.heights.uv) }; }
  const nrm = L.map(l => !!l?.normal), soft = !!m.decal;
  // map / normalMap 绑第一层的贴图: 只为让 Three 打开 USE_MAP / 法线 TBN, 着色器里实际按层自己采; 绑真贴图是为了 texbench 能看到加载状态
  const l0 = L.find(Boolean), n0 = L.find(l => l?.normal);
  if (!mat.map && l0) mat.map = this.stream.bind(mat, 'map', l0.base, null);
  if (!mat.normalMap && n0) mat.normalMap = this.stream.bind(mat, 'normalMap', n0.normal, null, true);
  const ra = L.map(l => !!(l?.normal && this.pcAstc && this.texmeta[l.normal]?.astc?.nm === 'ra'));   // ASTC 法线: x 在 RGB、y 在 A → 重排成 vpN 要的 (x, y, _, 1)
  const unpack = (i) => { const t = `texture2D(vpNrm${i}, vVpUv * vpNuv${i}.xy + vpNuv${i}.zw, sdcMip[2])`; return ra[i] ? `vpN(vec4(${t}.ra, 0.0, 1.0))` : `vpN(${t})`; };
  const prev = mat.onBeforeCompile, key = mat.customProgramCacheKey.bind(mat);
  mat.onBeforeCompile = (sh, r) => {
    prev?.(sh, r); Object.assign(sh.uniforms, u);
    sh.vertexShader = 'attribute vec4 color;\nvarying vec4 vVpCol;\nvarying vec2 vVpUv;\n' + sh.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\n\tvVpCol = color; vVpUv = uv;');
    const decl = ['varying vec4 vVpCol;', 'varying vec2 vVpUv;', 'uniform float vpBlend;', 'vec3 vpN(vec4 p) { p.x *= p.w; vec3 n = vec3(p.xy * 2.0 - 1.0, 0.0); n.z = sqrt(max(0.0, 1.0 - dot(n.xy, n.xy))); return n; }'];
    for (let i = 0; i < 3; i++) if (has[i]) { decl.push(`uniform sampler2D vpMap${i};`, `uniform vec4 vpUv${i};`, `uniform vec3 vpTint${i};`); if (nrm[i]) decl.push(`uniform sampler2D vpNrm${i};`, `uniform vec4 vpNuv${i};`); }
    if (hasH) decl.push('uniform sampler2D vpH;', 'uniform vec4 vpHuv;');
    const wts = `vec3 vpW = vVpCol.rgb * vec3(${has.map(h => h ? '1.0' : '0.0').join(', ')}); ${hasH ? 'vpW *= 0.25 + texture2D(vpH, vVpUv * vpHuv.xy + vpHuv.zw, sdcMip[2]).rgb;' : ''}
      vpW = pow(max(vpW, vec3(1e-4)), vec3(vpBlend)); vpW /= max(dot(vpW, vec3(1.0)), 1e-6);`;
    const col = [0, 1, 2].filter(i => has[i]).map(i => `vpW[${i}] * texture2D(vpMap${i}, vVpUv * vpUv${i}.xy + vpUv${i}.zw, sdcMip[2]).rgb * vpTint${i}`).join(' + ');
    sh.fragmentShader = decl.join('\n') + '\n' + sh.fragmentShader
      .replace('#include <map_fragment>', `${wts}\n\tdiffuseColor.rgb *= ${col};${soft ? '\n\tdiffuseColor.a *= vVpCol.a;' : ''}`)
      .replace('#include <color_fragment>', '');
    if (nrm.some(Boolean)) {
      const nm = [0, 1, 2].map(i => has[i] ? `vpW[${i}] * ${nrm[i] ? unpack(i) : 'vec3(0.0, 0.0, 1.0)'}` : null).filter(Boolean).join(' + ');
      sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_maps>', THREE.ShaderChunk.normal_fragment_maps.replace('vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;', `vec3 mapN = normalize(${nm});`));
    }
  };
  mat.customProgramCacheKey = () => key() + `|sdc-vp-${has.map(Number).join('')}${nrm.map(Number).join('')}${+hasH}${+soft}${ra.map(Number).join('')}`;
};
// SMB1 网格解析 (供 meshworld / itemmodels 共用): 返回 LOD 几何数组 (共享顶点属性)
// 第 13 字节 flags (tools/pc_mesh.py; 旧文件为 0): bit0 = UV 后跟 u8×4 顶点色, bit1 = UV 存 f32 (离线端路面样条 UV 到 400–1900, f16 不够)
// 离线端有些面只隔零点几毫米叠着 (反向深度分得清, 我们的 24 位深度远看就来回闪, 2026-12-22 实验室大厅的木条): 外面那层沿法线垫高几毫米。
// lift = [[材质段, 毫米], …], 由 tools/find_zfight.mjs 算好写在 meshes.json 里。各级 LOD 共用顶点, 每个顶点只垫一次
export function liftFaces(lods, lift) {
  const pos = lods[0].attributes.position, nrm = lods[0].attributes.normal, done = new Uint8Array(pos.count);
  for (const [sec, mm] of lift) for (const g of lods) for (const r of g.groups) if (r.materialIndex === sec) for (let i = r.start; i < r.start + r.count; i++) { const v = g.index.getX(i); if (done[v]) continue; done[v] = 1; const k = mm / 1000; pos.setXYZ(v, pos.getX(v) + nrm.getX(v) * k, pos.getY(v) + nrm.getY(v) * k, pos.getZ(v) + nrm.getZ(v) * k); }
}
export function parseSMB(buf) {
  {
    const dv = new DataView(buf); const nv = dv.getUint32(4, true), nlod = dv.getUint32(8, true), use32 = dv.getUint8(12), flags = dv.getUint8(13); let o = 16 + 24;
    const pos = new Float32Array(buf, o, nv * 3); o += nv * 12; const nrm = new Int8Array(buf, o, nv * 4); o += nv * 4;
    let uvA; if (flags & 2) { uvA = new THREE.BufferAttribute(new Float32Array(buf, o, nv * 2), 2); o += nv * 8; } else { uvA = new THREE.Float16BufferAttribute(new Uint16Array(buf, o, nv * 2), 2); o += nv * 4; }
    let colA = null; if (flags & 1) { colA = new THREE.BufferAttribute(new Uint8Array(buf, o, nv * 4), 4, true); o += nv * 4; }
    const posA = new THREE.BufferAttribute(pos, 3), nrmA = new THREE.BufferAttribute(nrm, 4, true);
    const mk = () => { const g = new THREE.BufferGeometry(); g.setAttribute('position', posA); g.setAttribute('normal', nrmA); g.setAttribute('uv', uvA); if (colA) g.setAttribute('color', colA); return g; }; // 多 LOD 共享顶点属性, 法线为 int8x4 (w 填充)
    const base = mk();
    const lods = [];
    for (let l = 0; l < nlod; l++) {
      const ntri = dv.getUint32(o, true), nsec = dv.getUint32(o + 4, true); o += 8; const secs = [];
      for (let s = 0; s < nsec; s++) { secs.push([dv.getUint32(o, true), dv.getUint32(o + 4, true), dv.getUint32(o + 8, true)]); o += 12; }
      const cnt = ntri * 3; const idx = use32 ? new Uint32Array(buf, o, cnt) : new Uint16Array(buf, o, cnt); o += cnt * (use32 ? 4 : 2); if (!use32 && cnt % 2) o += 2;
      const g = l === 0 ? base : mk(); g.setIndex(new THREE.BufferAttribute(idx, 1)); g.clearGroups(); for (const [m, f, c] of secs) g.addGroup(f, c, m); lods.push(g);
    }
    return lods;
  }
}
// 网格文件地址: 手机包把各图重复的网格合到共用池 (tools/slim_assets.py dedupe, meshes.json 的 f = 内容键), 其余照旧按编号
MeshWorld.prototype.meshURL = function meshURL(id) { const f = this.meta.meshes[id]?.f; return f ? `${this.base.replace(/[^/]+\/?$/, '_shared/meshes/')}${f}.bin` : `${this.base}/meshes/${id}.bin`; };
// 只给读取限时，不计入排队解析的时间。响应头或正文悬挂都会占死并发槽；
// 即使本地资源处理器不响应 abort，也要释放槽，让原有的退避重试生效。
async function readMesh(url, reads) {
  const controller = new AbortController();
  let stop;
  const interrupted = new Promise((_, reject) => {
    stop = () => { reject(Error('mesh read interrupted')); controller.abort(); };
  });
  reads.add(stop);
  const timer = setTimeout(stop, 8000);
  try {
    const request = fetch(url, { signal: controller.signal }).then(r => {
      if (!r.ok) throw Error('mesh HTTP '+r.status);
      return r.arrayBuffer();
    });
    return await Promise.race([request, interrupted]);
  } finally { clearTimeout(timer); reads.delete(stop); }
}
// 加载: 队列由 update 每轮按距离重排 (近的先载), 并发上限 maxConcurrent
MeshWorld.prototype.ensureLoaded = function ensureLoaded(e) {
    if (this.geo.has(e.id) || this.loading.has(e.id) || !e.ok) return; if (this.loading.size >= this.maxConcurrent) { if (!this.queue.includes(e)) this.queue.push(e); return; }
    const active = this.loading; active.add(e.id);
    readMesh(this.meshURL(e.id), this.meshReads ||= new Set()).then(buf => {
      if (active !== this.loading || !e.ok) return;
      if (this.preloading || !this.parsed) return make(buf);
      return new Promise((ok, no) => this.parsed.push({ e, cancel: ok, run: () => {
        try { if (e.ok) make(buf); ok(); } catch (x) { no(x); }
      } }));   // 局里: 排队, 由 build() 按每帧余量做
    })
    .catch(err => {
      if (active !== this.loading) return;
      // 网络/本地资源读取偶发失败时允许重试，别把一块地图永久关掉。
      e.failures=(e.failures || 0)+1;
      e.retryAt=performance.now()+Math.min(30000,500*2**Math.min(6,e.failures-1));
      console.warn('mesh load failed',e.id,err);
    }).finally(() => { if (active === this.loading) { active.delete(e.id); this.pump(); } });
    const make = (buf) => {
      const lods = this.parseMesh(buf);
      if (e.md.lift) liftFaces(lods, e.md.lift);
      if (e.terrainTile) stitchTerrain(lods);
      else if (e.md.src !== 'pc') {   // 这两步只修 Lite 网格 (f16 UV 坏值 / 我们自己简化的 LOD); 离线端的 LOD 是美术做的, UV 可能是 f32
        repairUV(lods[0]);
        keepSections(lods, e.md.mats.map((n,i)=>this.mats[n]?.decal?i:-1).filter(i=>i>=0));
      }
      e.tris=lods.map(g => g.index.count/3);
      let mats = e.md.mats.map(n => this.material(n)); if (!mats.length) mats.push(this.material(''));
      const road = this.roadDetails?.meshes?.[e.md.name]; if (road) mats = mats.map(m => this.roadMaterial(m, road));
      if (e.terrainTile && this.groundMaterial) { const gm = this.groundMaterial(e.terrainTile); if (gm) { mats = [gm]; for (const g of lods) { g.clearGroups(); } } }
      if (e.kind === 'grass') mats = mats.map(m => this.fadeMaterial(m));
      const casts = (e.kind === 'arch' || (e.kind === 'detail' && e.wsize >= 2)) &&
        mats.some(m => m.visible && !m.transparent && !m.polygonOffset && !m.userData.water);
      const sorts = mats.some(m => m.visible && m.transparent && !isDecal(m)); e.sorts = sorts;
      const mk = (g, m) => {
        const im = new THREE.InstancedMesh(g, m.length === 1 ? m[0] : m, e.n);
        im.count=0; im.visible=false; im.name=e.md.name; if (e.bounds) { im.boundingSphere=new THREE.Sphere(new THREE.Vector3(),Infinity); if (!sorts && mats.some(isDecal)) im.renderOrder=DECAL_ORDER; }   // 包围球由 cull() 填: 视锥里有实例 = 无限大; 只有投影用的 = 真实大小 (不进主画面); 球心给玻璃 / 半透明件排序用 (update 里算)
        im.castShadow=casts;
        // cull() 把看得见的实例排在前 nV 个, 只为投影留着的排在后面: 主画面画 nV 个, 阴影通道画全部 nS 个
        im.onBeforeRender=()=>{ if(im.nV!==undefined) im.count=this.renderer.sdcLens?im.nL||0:im.nV; }; im.onBeforeShadow=()=>{ if(im.nS!==undefined) im.count=im.nS; };
        im.receiveShadow=e.kind !== 'vista'; im.matrixAutoUpdate=false; im.sdcStill=true; im.updateMatrixWorld=still;   // 世界矩阵永远是单位阵 (动的是实例矩阵), 不用每帧重算几千遍
        im.parent=this.shown;   // 不常驻在场景树里: relist() 每帧只把要画的挂上
        return im;
      };
      const ims = lods.map(g => mk(g, mats));
      // Solid props are prefetched before visibility. Screen-space stipple made wall decals shimmer.
      const fims=null;
      // 首次上屏要把顶点 / 索引传上 GPU: 记下字节数, cull() 按每帧预算放行 (up), 部署预载 (preloading) 期间载入的直接放行
      let bytes = 0; const seen = new Set(); for (const g of lods) { for (const a of Object.values(g.attributes)) if (!seen.has(a)) { seen.add(a); bytes += a.array.byteLength; } bytes += g.index.array.byteLength; }
      e.rho = this.texDensity(e, lods[0]);
      const bk = this.batch.plan(e, lods, mats, casts); e.unbaked = null; if (bk) bytes = bk.reduce((s, l) => s + (l?.bytes || 0), bk.every(Boolean) ? 0 : bytes);
      e.failures=0; e.retryAt=0; e.st.fill(0); this.geoN = (this.geoN || 0) + 1; this.geo.set(e.id, { e, lods, ims, fims, bk, bytes, up: !!this.preloading, blank: false, committed: false, clipIndex: -1, sig: null, occ: null, since: null }); e.vehicleGlassChanged?.(this.geo.get(e.id)); if (!this.preloading) this.waiting?.add(e.id); e.na = 0; this.stats.loaded++; this.stream.use(e.id, e.tex);
    };
};
// 进局预热 (main.js 部署界面): 按出生点把预载半径内的网格和它们的贴图全部载完再开局; 载完的实例直接显示, 不走淡入
// onProgress(网格已载, 网格需要, 贴图已载, 贴图需要); 超时就不等了 (边玩边载, 和以前一样)
MeshWorld.prototype.preload = async function preload(pos, onProgress, timeout = 30000) {
    const t0 = performance.now(), conc = this.maxConcurrent, texConc = this.stream.maxFetch, texBase = this.texStarted - this.texLoading, texBase2 = this.stream.stats.fetched, need = new Set();
    await this.occl?.ready(pos.x, pos.y, pos.z);   // 遮挡剔除: 出生点周围的可见集先载齐
    this.maxConcurrent = Math.max(conc, 24); this.stream.maxFetch = Math.max(texConc, 24); this.preloading = true; this.culled = false; budget.open = true; for (const p of this.parsed?.splice(0) || []) p.run(); for (const g of this.geo.values()) g.up = true; this.waiting?.clear();   // 预热时多开几路下载; 载入的网格不走分帧上屏
    try {
      for (;;) {
        this.update(pos, 0.3);
        for (const e of this.queue) need.add(e.id); for (const id of this.loading) need.add(id);
        let done = 0; for (const id of need) if (this.geo.has(id) || !this.meshes[id].ok || this.meshes[id].failures>=2) done++;
        this.stream.flush(this.renderer);   // 边载边传: 小级传完才知道要不要补大级 (离线端 ASTC)
        const sp = this.stream.pending(), texNeed = this.texStarted - texBase + this.stream.stats.fetched - texBase2 + sp, texDone = texNeed - this.texLoading - sp;
        onProgress?.(done, need.size, texDone, texNeed);
        if ((done >= need.size && !this.texLoading && !sp) || performance.now() - t0 > timeout) break;
        await new Promise(r => setTimeout(r, 60));
      }
    } finally { this.maxConcurrent = conc; this.stream.maxFetch = texConc; this.preloading = false; budget.open = false; budget.start(); }
    for (const e of this.meshes) if (e.ft) e.ft.fill(-1e3);
    this.update(pos, 0.3); this.stream.flush(this.renderer);   // 预热: 已下载的贴图一次传完, 开局不用占位
};
MeshWorld.prototype.pump = function pump() {
    while (this.loading.size < this.maxConcurrent && this.queue.length) { const e = this.queue.shift(); if (e.ok && !this.geo.has(e.id) && !this.loading.has(e.id)) this.ensureLoaded(e); }
};
MeshWorld.prototype.unload = function unload(e) { const g = this.geo.get(e.id); if (!g) return; e.vehicleGlassChanged?.(null); for (const im of [...g.ims, ...(g.fims || [])]) { const at = this.shown.children.indexOf(im); if (at >= 0) this.shown.children.splice(at, 1); im.parent = null; im.dispose(); } for (const l of g.lods) l.dispose(); if (g.bk) this.batch.free(e, g); this.geo.delete(e.id); this.geoN = (this.geoN || 0) + 1; this.waiting?.delete(e.id); e.st.fill(0); e.na = 0; this.stats.loaded--; this.stream.unuse(e.id, e.tex); };
// 淡入材质: 实例属性 instFade = 出现时刻, 片元按 (现在 - 出现时刻)/0.5 s 与屏幕噪声比较做抖动 discard
// 路面: Lite 的烘焙图集颜色 (低频, 含标线) × 离线端原版沥青 / 碎石贴图的亮度 (按原版平铺尺寸世界坐标平铺, 除以均值保持 Lite 的颜色),
// 再加原版法线 (世界水平面切线空间)。细节贴图走 JPG/PNG (512², iOS 也用这份, 没有 ASTC)
MeshWorld.prototype.roadTexture = function roadTexture(file, srgb) {
  const key = 'road:' + file; if (this.textures.has(key)) return this.textures.get(key);
  const t = this.texLoader.load(`${this.base}/tex/${file}`); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = this.anisotropy ?? 4;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; this.textures.set(key, t); return t;
};
MeshWorld.prototype.roadMaterial = function roadMaterial(base, cfg) {
  const tex = this.roadDetails.textures[cfg.detail]; if (!tex) return base;
  const key = `${base.name}@${cfg.detail}@${cfg.tile}`; if (this.materials.has(key)) return this.materials.get(key);
  const m = base.clone(); m.name = key; delete m.userData.sdcBakedLighting; this.stream.cloneBinds(base, m);
  const st = this.roadDetails.strength || {}, u = {
    roadColor: { value: this.roadTexture(tex.color, true) }, roadNormal: { value: tex.normal ? this.roadTexture(tex.normal, false) : null },
    roadTile: { value: cfg.tile }, roadMean: { value: Math.max(1e-3, tex.mean) }, roadColorK: { value: st.color ?? 1 }, roadNormalK: { value: tex.normal ? st.normal ?? 0.6 : 0 },
    sdcGroundNormal: styleUniforms.groundNormal };
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = 'varying vec3 vRoadW;\n' + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
      vec4 roadP = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        roadP = instanceMatrix * roadP;
      #endif
      vRoadW = (modelMatrix * roadP).xyz;`);
    sh.fragmentShader = 'uniform sampler2D roadColor;\nuniform sampler2D roadNormal;\nuniform float roadTile, roadMean, roadColorK, roadNormalK, sdcGroundNormal;\nvarying vec3 vRoadW;\n' + sh.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
        vec2 roadUv = vRoadW.xz / roadTile;
        float roadL = dot(texture2D(roadColor, roadUv, sdcMip[2]).rgb, vec3(0.2126, 0.7152, 0.0722)) / roadMean;
        diffuseColor.rgb *= mix(1.0, clamp(roadL, 0.0, 3.0), roadColorK);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        if (roadNormalK > 0.0) {
          vec2 rn = texture2D(roadNormal, roadUv, sdcMip[2]).xy * 2.0 - 1.0;
          vec3 rt = mat3(viewMatrix) * vec3(rn.x, 0.0, rn.y);
          normal = normalize(normal + roadNormalK * sdcGroundNormal * (rt - normal * dot(normal, rt)));
        }`);
  };
  m.customProgramCacheKey = () => 'sdc-road-detail';
  this.bakedLighting?.apply(m);
  this.materials.set(key, m); return m;
};
MeshWorld.prototype.fadeInMaterial = function fadeInMaterial(base) {
    const key = base.name + '|in'; if (this.materials.has(key)) return this.materials.get(key);
    const m = base.clone(); m.name = key; const now = this.fadeNow; this.stream.cloneBinds(base, m);
    m.onBeforeCompile = sh => {
      sh.uniforms.fadeNow = now;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float instFade;\nvarying float vFadeT;').replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvFadeT = instFade;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float fadeNow;\nvarying float vFadeT;')
        .replace('void main() {', 'void main() {\n\tif (clamp((fadeNow - vFadeT) * 2.0, 0.0, 1.0) <= fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))) discard;');
    };
    m.customProgramCacheKey = () => 'sdc-fade-in';
    this.bakedLighting?.apply(m);
    this.materials.set(key, m); return m;
};
// 草: 按片元到相机的距离降低 alpha (配合 alphaTest), 草在可见距离内逐渐变稀, 不会在边界整丛冒出来
MeshWorld.prototype.fadeMaterial = function fadeMaterial(base) {
    const key = base.name + '|fade'; if (this.materials.has(key)) return this.materials.get(key);
    const m = base.clone(); m.name = key; const fade = this.grassFade; this.stream.cloneBinds(base, m);
    m.onBeforeCompile = sh => {
      sh.uniforms.fadeFar = fade; sh.uniforms.sdcFoliageUp = styleUniforms.foliageUp;
      sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'uniform float fadeFar;\nuniform float sdcFoliageUp;\nvoid main() {')
        .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nvec3 sdcUp = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz); normal = normalize(mix(normal * faceDirection, sdcUp, sdcFoliageUp) + sdcUp * 0.001);')
        .replace('#include <alphatest_fragment>', 'diffuseColor.a *= clamp((fadeFar - length(vViewPosition)) / (fadeFar * 0.35), 0.0, 1.0);\n#include <alphatest_fragment>');
    };
    m.customProgramCacheKey = () => 'sdc-grass-fade';
    this.materials.set(key, m); return m;
};
// ---------- 每次可见性刷新 ----------
// 每个实例记住自己的状态 st (0 隐藏, 1..3 = LOD0..2), 用迟滞避免在阈值附近来回切换:
//   出现: 距离 < 可见距离;  消失: 距离 > 1.1× 可见距离;  变粗: > 1.1× LOD 阈值;  变细: < 0.9× LOD 阈值
//   实物在可见距离外再预载 60m，进入范围直接显示；不使用屏幕噪声淡入。
// 自适应 (opts.auto): 平均三角形数持续超预算才慢慢降 scale (一档 5%), 只缩大件的 LOD 距离
//   (LOD0 不低于 24 m、LOD1 不低于 48 m, 小物件不受影响), 不动可见距离, 所以不会让物体消失
const HIDE = 1.21, COARSER = 1.21, FINER = 0.81, PRELOAD = 1.44, FADE = 0.5;
// 每个网格最多三级。只在处理当前网格时使用，不让相机每转一圈产生几万对临时数组。
const _counts = new Int32Array(3), _fadeCounts = new Int32Array(3);
function modelDistance(e,k,dx,dy,dz) {
  if (e.bounds) {
    const b=e.bounds, i=k*3;
    dx=Math.max(0,Math.abs(dx)-b[i]);
    dy=Math.max(0,Math.abs(dy)-b[i+1]);
    dz=Math.max(0,Math.abs(dz)-b[i+2]);
  }
  return dx*dx+dy*dy+dz*dz;
}
// 一口气做完 (部署预热、单测)。局里走 startUpdate + updateSome: 一轮分到十几帧做, 不然每 0.3 秒就有一帧突然多花十几毫秒
MeshWorld.prototype.update = function update(cam, dt) { this.startUpdate(cam, dt); this.updateSome(Infinity); };
MeshWorld.prototype.startUpdate = function startUpdate(cam, dt) { dt = dt || 0.3; this.t += dt; this.job = { x: cam.x, y: cam.y, z: cam.z, dt, i: 0, want: [], draws: 0, tris: 0, now: performance.now() / 1000 - this.clock0 }; this.stream.beginFrame(); };
// 接着做这一轮, 最多 n 个实例的量 (至少一个网格)。返回这一轮做完没有
MeshWorld.prototype.updateSome = function updateSome(n) {
    const J = this.job; if (!J) return true; const { x: px, y: py, z: pz, dt, now, want } = J; let { draws, tris } = J;
    const seen = this.occl?.look(px, py, pz);   // 三角形预算只算可见集里的 (墙后面的不画)
    const s = this.opts.auto ? this.scale : 1, fl = s * s, reach = (this.shadowReach || 140) ** 2;
    for (; J.i < this.meshes.length && n > 0; J.i++) { const e = this.meshes[J.i];
      if (!e.ok || e.n === 0) continue; n -= 4; const g = this.geo.get(e.id), st = e.st, step = e.stride;
      const A = e.agg; if (A && !e.na && (e.bounds || !g)) { const ax = Math.max(A[0] - px, 0, px - A[3]), ay = Math.max(A[1] - py, 0, py - A[4]), az = Math.max(A[2] - pz, 0, pz - A[5]), far = Math.sqrt(e.vis) + (e.kind==='grass'?10:60);
        if (ax * ax + ay * ay + az * az > far * far) { if (g && this.t - (e.lastUsed || 0) > 120) this.unload(e); continue; } }
      n -= e.n;
      const vis = e.vis, out = vis * HIDE, pre = (Math.sqrt(vis) + (e.kind==='grass'?10:60)) ** 2, cx = e.cx, cy = e.cy, cz = e.cz;
      if (!g) {   // 未加载: 预载半径内最近的实例决定排队顺序
        // No geometry or textures needed while every instance belongs to an inactive cast.
        if (e.hidden && !e.hidden.includes(0)) continue;
        if (e.retryAt && performance.now()<e.retryAt) continue;
        let best = Infinity, bk = 0; for (let k = 0; k < e.n; k += step) { const dx = cx[k] - px, dy = cy[k] - py, dz = cz[k] - pz; const d2 = modelDistance(e,k,dx,dy,dz); if (d2 < best) { best = d2; bk = k; } }
        if (best < pre) { e.lastUsed = this.t; const pr = e.prio = this.loadPrio(e, bk, best, px, py, pz); this.stream.want(e.tex, pr); if (!this.loading.has(e.id)) want.push([e.loot && best<225 ? pr*.1 : pr, e]); }
        continue;
      }
      const nl = g.lods.length, l1 = Math.min(e.lod1, Math.max(e.lod1 * fl, 576)), l2 = Math.min(e.lod2, Math.max(e.lod2 * fl, 2304));
      const bounds = e.bounds, atom = seen && e.atom, ims = g.ims, fims = g.fims, ft = e.ft, counts = _counts.fill(0), fcounts = ft && _fadeCounts.fill(0), act = e.act; let used = false, bd = Infinity, bk = 0, na = 0, x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, moved = false;
      for (let k = 0; k < e.n; k += step) {
        const x=cx[k], y=cy[k], z=cz[k], i=k*3;
        let dx=x-px, dy=y-py, dz=z-pz;
        if (bounds) {
          dx=Math.max(0,Math.abs(dx)-bounds[i]);
          dy=Math.max(0,Math.abs(dy)-bounds[i+1]);
          dz=Math.max(0,Math.abs(dz)-bounds[i+2]);
        }
        const d2=dx*dx+dy*dy+dz*dz;
        if (d2 < pre) { used = true; if (d2 < bd) { bd = d2; bk = k; } }
        let li = st[k] - 1;
        if (li < 0) { if (d2 > vis) continue; li = nl > 2 && d2 > l2 ? 2 : nl > 1 && d2 > l1 ? 1 : 0; if (ft) ft[k] = now; }
        else if (d2 > out) { st[k] = 0; if (d2 < reach) moved = true; continue; }
        else {
          if (li >= nl) li = nl - 1;
          if (li === 0 && nl > 1 && d2 > l1 * COARSER) li = 1;
          if (li === 1 && nl > 2 && d2 > l2 * COARSER) li = 2;
          if (li === 2 && d2 < l2 * FINER) li = 1;
          if (li === 1 && d2 < l1 * FINER) li = 0;
        }
        if (st[k] !== li + 1) { if (!st[k] && d2 < reach) moved = true; st[k] = li + 1; }
        if (act) { act[na++] = k; const b = bounds; if (x - b[i] < x0) x0 = x - b[i]; if (x + b[i] > x1) x1 = x + b[i]; if (y - b[i + 1] < y0) y0 = y - b[i + 1]; if (y + b[i + 1] > y1) y1 = y + b[i + 1]; if (z - b[i + 2] < z0) z0 = z - b[i + 2]; if (z + b[i + 2] > z1) z1 = z + b[i + 2]; }
        if (!atom || seen[atom[k]]) tris += e.tris[li] || 0;
        if (ft && now - ft[k] < FADE) { const c = fcounts[li]++; putMatrix(fims[li].instanceMatrix.array, c, e.mats, k); g.lods[li].attributes.instFade.array[c] = ft[k]; }
        else { if (!e.bounds) putMatrix(ims[li].instanceMatrix.array, counts[li], e.mats, k); counts[li]++; }   // 有包围盒的由 cull() 每帧按视锥填矩阵
      }
      if (act) { e.na = na; const B = e.box; B[0] = (x0 + x1) / 2; B[1] = (y0 + y1) / 2; B[2] = (z0 + z1) / 2; B[3] = (x1 - x0) / 2; B[4] = (y1 - y0) / 2; B[5] = (z1 - z0) / 2; if (moved && ims[0].castShadow) this.shadowDirty = true; }
      if (act && this.flat?.boxes && this.flat.g[g.clipIndex] === g) cacheGroup(this.flat, g.clipIndex);
      let any = false;
      for (let l = 0; l < nl; l++) { const im = ims[l], c = counts[l]; if (c) any = true;
        if (e.bounds) { if (c && !g.bk?.[l]) draws++; if (c && e.sorts) sortSphere(e, l + 1, im); if (!this.culled) { im.nV = im.nS = undefined; im.count = g.bk?.[l] ? 0 : c; im.visible = im.count > 0; } continue; }   // 第一次 cull 之前 (部署预热那一帧) 按 LOD 状态留着个数, 让几何先传上显卡
        if (c) { draws++; im.count = c; im.instanceMatrix.needsUpdate = true; im.computeBoundingSphere(); } else im.count = 0; im.visible = c > 0; }
      if (fims) for (let l = 0; l < nl; l++) { const im = fims[l], c = fcounts[l]; if (c) { any = true; draws++; im.count = c; im.instanceMatrix.needsUpdate = true; g.lods[l].attributes.instFade.needsUpdate = true; im.computeBoundingSphere(); } else im.count = 0; }
      if (used) this.stream.want(e.tex, e.prio = this.loadPrio(e, bk, bd, px, py, pz), e.rho, Math.sqrt(bd));
      if (used && this.lensD?.has(e.id)) this.stream.want(e.tex, e.prio, e.rho, Math.sqrt(this.lensD.get(e.id)), 0, this.lensPx);   // 倍镜里看得见的: 按镜内倍率要更细的级别
      if (used || any) e.lastUsed = this.t;
      else if (this.t - (e.lastUsed || 0) > 120) this.unload(e);
    }
    J.draws = draws; J.tris = tris; if (J.i < this.meshes.length) return false; this.job = null;
    want.sort((a, b) => a[0] - b[0]); this.queue = want.map(w => w[1]); this.pump(); this.stream.endFrame();
    if (!this.culled) this.relist();   // 第一次剔除之前 (部署预热那一帧) 按 LOD 状态画
    this.stats.draws = draws; this.stats.tris = tris;
    // 三角形数约 2 s 的滑动平均; 持续超预算 10% 才降一档 (间隔 ≥2 s), 低于 75% 满 4 s 才升一档: 每一档都会让一批大件换 LOD, 所以宁可迟钝
    this.trisAvg = this.trisAvg === null ? tris : this.trisAvg + (tris - this.trisAvg) * 0.15; this.govT += dt;
    if (!this.opts.auto) this.scale = 1;
    else if (this.trisAvg > this.budget * 1.1 && this.govT > 2) { this.scale = Math.max(0.5, Math.round(this.scale * 20 - 1) / 20); this.govT = 0; }
    else if (this.trisAvg < this.budget * 0.75 && this.scale < 1 && this.govT > 4) { this.scale = Math.min(1, Math.round(this.scale * 20 + 1) / 20); this.govT = 0; }
    return true;
  }
;

// 距离状态 (哪些实例在用、哪级 LOD) 由 update() 每 0.3 秒定一次, 和每帧的视锥无关; cull() 每帧从里面挑出看得见的, 排紧了给显卡。
// 一个 InstancedMesh 可能横跨整张图: 只靠它自己的包围球裁, 会提交成千上万个画面外的实例。
// 透明件排序用的中心: 这一级正在画的实例的包围盒中心平均 (Three 按它离相机的深度排序)
function sortSphere(e,level,im){ const s=im.boundingSphere||=new THREE.Sphere(); let n=0; s.center.set(0,0,0); for(let k=0;k<e.n;k++) if(e.st[k]===level){ s.center.x+=e.cx[k]; s.center.y+=e.cy[k]; s.center.z+=e.cz[k]; n++; } if(n) s.center.multiplyScalar(1/n); }
// 视锥 → 六个平面摊平成数字: 法线, 常数, |法线|
function flatFrustum(f, F) { let o = 0; for (const p of f.planes) { const n = p.normal; F[o] = n.x; F[o + 1] = n.y; F[o + 2] = n.z; F[o + 3] = p.constant; F[o + 4] = Math.abs(n.x); F[o + 5] = Math.abs(n.y); F[o + 6] = Math.abs(n.z); o += 7; } return F; }
// 投影专用临时包围盒只在 cullFill 中同步使用，不能分配到每一件物体上。
const _shadowBox = new Float64Array(6);
function inFrustum(F, B) { return meetsFrustum(F,B[0],B[1],B[2],B[3],B[4],B[5]); }
function meetsFrustum(F,x,y,z,hx,hy,hz) {
  for (let o = 0; o < 42; o += 7) if (F[o] * x + F[o + 1] * y + F[o + 2] * z + F[o + 3] + F[o + 4] * hx + F[o + 5] * hy + F[o + 6] * hz < -.05) return false;
  return true;
}
const _FV = new Float64Array(42), _FS = new Float64Array(42), _FL = new Float64Array(42), _cnt = new Int32Array(9), _main = new Uint8Array(3), _hash = new Int32Array(3), _all = { n: 0 };
const _pick = [0, 1, 2, 3, 4, 5, 6, 7, 8].map(() => new Int32Array(256));   // [LOD × 3 + (0 镜内看得见 / 1 只有主画面看得见 / 2 只投影)] → 实例号
const _ims = [];   // 这一帧要挂进场景的实例化网格
function growPick(n){
  const size=Math.ceil(n*1.5);
  for(let i=0;i<_pick.length;i++)_pick[i]=new Int32Array(size);
}
// 把实例矩阵排进显卡缓冲的第 at 个位置
function putMatrix(out, at, mats, k) { let o = at * 16, i = k * 16; for (const end = i + 16; i < end;) out[o++] = mats[i++]; }
// 一个网格这一帧的活, 拆成两个小函数、每个网格各调一次: 以前全写在 cull() 的一个大循环里, cull 一帧只进一次, Safari 的引擎一直等不到把它编成快代码
//   (iPad 上 17 毫秒, 电脑上同样的位置 2 毫秒)。C = 这一帧共用的东西和计数, 整局用同一个对象, 字段不增不减
const PICK_SPLIT=globalThis.localStorage?.getItem('sdc_picksplit')!=='0';   // '0' = 回到一帧挑完
const CTX={w:null,batch:null,soft:null,occ:false,pickOcc:null,seen:null,shadow:false,sunOnly:false,lensCam:false,lens:0,cp:null,drawn:0,culled:0,hidden:0,walled:0};
function blankMesh(g) {
  if(!g.blank){
    const ims=g.ims;
    for(let i=0;i<ims.length;i++){const im=ims[i];im.nL=im.nV=im.nS=im.count=0;im.visible=false;}
    g.blank=true;
  }
  return false;
}
// 绝大多数帧没有倍镜，也不用生成这一件的影子。保持和双视锥路径完全一样的
// 可见集、挡墙候选和合批顺序；没有未合批的实例就不用再逐个 LOD 整理空缓冲。
function pickMain(C,g,e,na){
  const act=e.act,b=e.bounds,cx=e.cx,cy=e.cy,cz=e.cz,st=e.st,seen=C.seen,at=seen&&e.atom;
  const bk=g.bk,un=e.unbaked,pick=C.pickOcc&&e.wsize>1.4,soft=C.soft,B=C.occ&&soft.b;
  const P=_pick,cnt=_cnt;
  let hidden=0,walled=0,culled=0,drawn=0,loose=false;
  if(C.occ)B[6]=.012;
  for(let q=0;q<na;q++){
    const k=act[q],li=st[k]-1;
    if(li<0||e.hidden&&e.hidden[k])continue;
    if(at&&!seen[at[k]]){hidden++;culled++;continue;}
    const i=k*3;
    // 只有一个静态实例时，前面对整组的测试已经判过同一个盒子。
    if((na>1||e.moved)&&!meetsFrustum(_FV,cx[k],cy[k],cz[k],b[i],b[i+1],b[i+2])){culled++;continue;}
    if(pick&&!(e.moved&&e.moved[k])){const o=C.w.occluder(e,g,li);if(o)C.pickOcc.push(o,e.mats,k);}
    if(B){
      B[0]=cx[k];B[1]=cy[k];B[2]=cz[k];B[3]=b[i];B[4]=b[i+1];B[5]=b[i+2];
      if(soft.probe()){walled++;culled++;continue;}
    }
    drawn++;
    if(bk&&bk[li]&&!(un&&un[k])){C.batch.draw(bk[li],e,k,true,false,false);continue;}
    if(!loose){cnt.fill(0);_main[0]=_main[1]=_main[2]=0;loose=true;}
    _main[li]=1;const w=li*3+1;P[w][cnt[w]++]=k;
  }
  C.hidden+=hidden;C.walled+=walled;C.culled+=culled;C.drawn+=drawn;
  if(!loose)return blankMesh(g);
  g.blank=false;return true;
}
// 挑出这个网格看得见 / 要投影的实例, 按 [LOD × 3 + 类] 放进 _pick, 个数在 _cnt。返回 false = 这个网格没有要画的, 不用往下做
function cullPick(C,g,e){
  if(!g.up){ if(!g.blank){ for(const im of g.ims){ im.count=im.nV=im.nS=0; im.visible=false; } if(g.fims) for(const im of g.fims) im.count=0; g.blank=true; } return false; }
  if(!e.bounds||g.fims)return false; if(g.bk&&!g.committed){ C.batch.commit(e,g); g.committed=true; }
  const act=e.act,na=act?e.na:Math.ceil(e.n/e.stride),box=act&&e.box;
  let casts=C.shadow&&g.ims[0].castShadow,lensCam=C.lensCam,view=true;
  // 这个网格没有在用的实例, 或者在用的全在画面外 (影子也不用画): 整个跳过
  if(act&&(!na||!casts&&!inFrustum(_FV,box)&&!(lensCam&&inFrustum(_FL,box)))){
    C.culled+=na; return blankMesh(g); }
  if(na>_pick[0].length)growPick(na);
  if(act&&!casts&&!lensCam)return pickMain(C,g,e,na);
  // 同一组在一次距离更新内共用包围盒。只有静态组能据此排除整条通道，
  // 门、抽屉等变换过的实例仍按各自当帧坐标检测。画面之外的投影也要保留。
  if(act&&!e.moved&&na>=4){
    if(casts)casts=inFrustum(_FS,box);
    if(lensCam)lensCam=inFrustum(_FL,box);
    view=inFrustum(_FV,box);
    if(view&&!casts&&!lensCam)return pickMain(C,g,e,na);
    if(!view&&!casts&&!lensCam&&!e.hidden&&!(C.seen&&e.atom)){
      C.culled+=na;return blankMesh(g);
    }
  }
  // sig: 这一级画的是哪几个实例 (滚动哈希; 0–2 看得见的, 3–5 接在后面只投影的)。和上一帧一样就不重排、不重传矩阵
  const seen=C.seen,soft=C.soft,batch=C.batch,pick=C.pickOcc&&e.wsize>1.4,cp=C.cp,B=C.occ&&soft.b;if(B)B[6]=.012;
  let hidden=0,walled=0,culled=0,drawn=0,loose=false;
  const bk=g.bk,un=e.unbaked,at=seen&&e.atom,lit=C.sunOnly&&e.lit,st=e.st,cx=e.cx,cy=e.cy,cz=e.cz,b=e.bounds,cnt=_cnt,P=_pick;
  for(let q=0;q<na;q++){
    const k=act?act[q]:q*e.stride,li=st[k]-1;if(li<0||e.hidden&&e.hidden[k])continue;
    const x=cx[k],y=cy[k],z=cz[k],i=k*3,hx=b[i],hy=b[i+1],hz=b[i+2]; let iv=false,il=false;
    if(at&&!seen[at[k]]){hidden++;}else {
      iv=view&&meetsFrustum(_FV,x,y,z,hx,hy,hz);
      if(lensCam)il=meetsFrustum(_FL,x,y,z,hx,hy,hz);
      if(iv&&pick&&!(e.moved&&e.moved[k])){ const o=C.w.occluder(e,g,li); if(o)C.pickOcc.push(o,e.mats,k); }
      if(iv&&B){
        B[0]=x;B[1]=y;B[2]=z;B[3]=hx;B[4]=hy;B[5]=hz;
        if(soft.probe()){ iv=false; walled++; }
      }
    }
    const is=casts&&(!(iv||il)||bk)&&(!lit||lit[k])&&meetsFrustum(_FS,x,y,z,hx,hy,hz);
    if(!iv&&!il&&!is){culled++;continue;}
    if(il&&C.lens){ const d2=modelDistance(e,k,x-cp[12],y-cp[13],z-cp[14]); if(!(d2>=C.w.lensD.get(e.id)))C.w.lensD.set(e.id,d2); }
    drawn++;
    if(bk&&bk[li]&&!(un&&un[k])){ batch.draw(bk[li],e,k,iv,is,il); continue; }   // 只在镜内看得见的 (主画面里被墙挡着): 主画面那一遍不画
    if(!loose){cnt.fill(0);_main[0]=_main[1]=_main[2]=0;loose=true;}
    if(iv)_main[li]=1; const w=li*3+(il?0:iv?1:2); P[w][cnt[w]++]=k;
  }
  C.hidden+=hidden;C.walled+=walled;C.culled+=culled;C.drawn+=drawn;
  if(!loose)return blankMesh(g);
  g.blank=false;return true;
}
// 挑好的排进各级 InstancedMesh 的显卡缓冲 (和上一帧一样就不动)
function cullFill(g,e){
  const cnt=_cnt,P=_pick;
  const sig=g.sig||=[0,0,0,0,0,0];
  for(let l=0;l<g.ims.length;l++){
    const im=g.ims[l],w=l*3,nL=cnt[w],nV=nL+cnt[w+1],nX=cnt[w+2],nS=nV+nX,a=im.instanceMatrix,L=P[w],M=P[w+1],X=P[w+2];
    im.nL=nL;im.nV=_main[l]?nV:0;im.nS=im.count=nS;im.visible=nS>0;if(!nS)continue;_ims.push(im);   // 0 个也 visible 的话, Three 照样切程序 / 绑贴图 / 绑 VAO 走一遍再什么都不画
    if(nV){
      let h=7; for(let q=0;q<nL;q++)h=(Math.imul(h,16777619)^(L[q]+1))|0; for(let q=0;q<nV-nL;q++)h=(Math.imul(h,16777619)^(M[q]+1))|0;
      if(h!==sig[l]){ for(let q=0;q<nL;q++)putMatrix(a.array,q,e.mats,L[q]); for(let q=nL;q<nV;q++)putMatrix(a.array,q,e.mats,M[q-nL]);
        a.clearUpdateRanges();a.addUpdateRange(0,nV*16);a.needsUpdate=true;sig[l]=h;sig[l+3]=0;seg.add(0,nV/16); }
    }
    let box=null;
    if(nX){
      let h=nV+7;for(let q=0;q<nX;q++)h=(Math.imul(h,16777619)^(X[q]+1))|0;
      if(h!==sig[l+3]){ for(let q=0;q<nX;q++)putMatrix(a.array,nV+q,e.mats,X[q]);
        if(a.updateRanges.length>8){ a.clearUpdateRanges();a.addUpdateRange(0,nS*16); } else a.addUpdateRange(nV*16,nX*16); a.needsUpdate=true;seg.add(0,nX/16);sig[l+3]=h;if(!nV)sig[l]=0; }   // 投影件占了前面的位置: 看得见的下次要重传
      if(!nV){ box=emptyBox(_shadowBox);for(let q=0;q<nX;q++)growBox(box,e,X[q]); }
    }
    const bs=im.boundingSphere||=new THREE.Sphere();if(nV)bs.radius=Infinity;else boxSphere(box,bs);   // 只有投影的: 真实大小, 在主视锥外的不进主画面 (被墙挡住、在视锥里的会进, 但 nV = 0 引擎跳过)
  }
}
// 载入的网格排成数组 (geo 是 Map, 每帧遍历它慢)。载入 / 卸载时 geoN 加一, 下次剔除前重排
MeshWorld.prototype.flatten = function flatten(){ const F={n:0,of:this.geoN,g:[],e:[],boxes:null}; this.geo.forEach((g,id)=>{ F.g.push(g); F.e.push(g.e||=this.meshes[id]); F.n++; }); return this.flat=F; };
function cullOne(g,id){ const C=CTX,e=g.e||=C.w.meshes[id]; if(!g.up&&!C.w.waiting?.has(id))g.up=true; if(cullPick(C,g,e))cullFill(g,e); else if(!g.blank)for(let l=0;l<g.ims.length;l++)if(g.ims[l].visible)_ims.push(g.ims[l]); }   // 没有包围盒的 (Lite 草) 由 update 定显不显示
// 主画面初筛: 距离更新时同步整组包围盒，每帧按原有顺序扫这张表，
// 避免为大量已被整组剔除的实例去查多层对象。每组 7 个双精度数：
// 在用数量、中心 xyz、半尺寸 xyz。-1 走旧流程（草、等待上屏、尚未烘焙等）。
function cacheGroup(F, i) {
  const g = F.g[i], e = F.e[i], p = F.boxes, t = i * 7;
  if (!g.up || !e.act || !e.bounds || g.fims || (g.bk && !g.committed)) { p[t] = -1; return; }
  p[t] = e.na;
  if (!e.na) return;
  const b = e.box;
  p[t+1] = b[0]; p[t+2] = b[1]; p[t+3] = b[2];
  p[t+4] = b[3]; p[t+5] = b[4]; p[t+6] = b[5];
}
function screenGroups(G, C) {
  // 增删网格或重排时 flatten 生成新表头。复用数组，按新的下标全量重写；
  // 不缓存可见性，始终以本帧的相机、可见集和软遮挡为准。
  if (!G.boxes) {
    const w = C.w;
    if (!w.groupBoxes || w.groupBoxes.length < G.n*7)
      w.groupBoxes = new Float64Array(Math.ceil(G.n / 256) * 256 * 7);
    G.boxes = w.groupBoxes;
    for (let i = 0; i < G.n; i++) { G.g[i].clipIndex = i; cacheGroup(G, i); }
  }
  const p = G.boxes, gs = G.g, es = G.e;
  let cut = 0;
  for (let i = 0, t = 0; i < G.n; i++, t += 7) {
    const n = p[t];
    if (n < 0) {
      const g = gs[i], e = es[i];
      cullOne(g, e.id);
      if (g.up && e.act && !g.fims) cacheGroup(G, i);
      continue;
    }
    if (!n || !meetsFrustum(_FV,p[t+1],p[t+2],p[t+3],p[t+4],p[t+5],p[t+6])) {
      cut += n;
      if (!gs[i].blank) blankMesh(gs[i]);
      continue;
    }
    if (n > _pick[0].length) growPick(n);
    if (pickMain(C, gs[i], es[i], n)) cullFill(gs[i], es[i]);
  }
  C.culled += cut;
}
// 主画面的相机 camera; lensCam = 开着倍镜 (画中画) 时镜内的相机: 两个视锥一次判完, 排成 [镜内 nL | 主画面多出来的 → nV | 只投影 → nS], 镜内那遍画前 nL 个, 主画面画前 nV 个。
// 以前两遍各剔一次、共用同一份缓冲, 开镜时每帧把几百个网格的矩阵重传两遍
MeshWorld.prototype.cull = function cull(camera,sun,lensCam=null){
  this.viewFrustum ||= new THREE.Frustum();this.shadowFrustum ||= new THREE.Frustum();this.clipMatrix ||= new THREE.Matrix4();
  camera.updateMatrixWorld(true); lensCam?.updateMatrixWorld(true); this.build(); seg.at(8);
  // 贴图: 记下视线方向 (下一轮加载排队用)
  this.viewDir = camera.getWorldDirection(this.viewDir || new THREE.Vector3()); const tNow = performance.now(), dt = Math.min(0.25, (tNow - (this.cullT || tNow)) / 1000); this.cullT = tNow;
  const px = this.renderer.domElement?.height, lens = lensCam?.userData.sdcLens;   // 倍镜 (optic.js; 值 = 镜内画面占屏幕高度的比例): 放大倍率只算给镜内看得见的件 (lensD: 网格号 → 最近距离平方), 不动主画面的 pxPerM
  if (px) this.pxPerM = px / 2 * camera.projectionMatrix.elements[5]; if (px && lens) { this.lensPx = px / 2 * lensCam.projectionMatrix.elements[5] * lens; this.lensT = tNow; (this.lensD ||= new Map()).clear(); } else if (tNow - (this.lensT || 0) > 700) this.lensD = null;
  flatFrustum(this.viewFrustum.setFromProjectionMatrix(this.clipMatrix.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)),_FV);
  if(lensCam)flatFrustum(this.viewFrustum.setFromProjectionMatrix(this.clipMatrix.multiplyMatrices(lensCam.projectionMatrix,lensCam.matrixWorldInverse)),_FL);
  // 不重画阴影的帧不用准备投影件: 省视锥判断、也不会把只投影的实例带进主画面
  const shadow=sun?.castShadow&&this.renderer.shadowMap?.enabled!==false&&(sun.shadow.autoUpdate||sun.shadow.needsUpdate)&&sun.shadow;
  if(shadow){sun.updateMatrixWorld();sun.target.updateMatrixWorld();shadow.updateMatrices(sun);
    flatFrustum(this.shadowFrustum.setFromProjectionMatrix(this.clipMatrix.multiplyMatrices(shadow.camera.projectionMatrix,shadow.camera.matrixWorldInverse)),_FS);}
  // 遮挡剔除: 相机所在格子的可见集 (换格子才重新展开); null = 这一帧不剔。只管主画面 (镜内的眼睛在同一处), 影子照旧
  const cp=camera.matrixWorld.elements,seen=this.occl?.look(cp[12],cp[13],cp[14]);
  const sunOnly=shadow&&this.occl?.sunOk(sun);
  const batch=this.batch; batch.begin(); this.culled=true; seg.at(9);
  this.admit(tNow); seg.at(10);
  // 遮挡: 用上几帧挑好的墙面 (都是正在画的静物)、这一帧的相机画小深度图; 每 6 帧或刚挪了地方重新挑一次
  const soft=this.soft?.on?this.soft:null,occ=soft&&soft.begin(this.clipMatrix.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).elements),hop=soft?(cp[12]-this.occX)**2+(cp[13]-this.occY)**2+(cp[14]-this.occZ)**2:0;if(!(hop<4)||this.occT===0&&this.soft){this.occNow=true;soft?.pickDrop();}const pickOcc=soft&&!soft.picking&&(--this.occT<=0||hop>.36||this.occNow)?this.occList||=[]:null; seg.at(11);
  const C=CTX;C.w=this;C.batch=batch;C.soft=soft;C.occ=!!occ;C.pickOcc=pickOcc;C.seen=seen||null;C.shadow=!!shadow;C.sunOnly=!!sunOnly;C.lensCam=!!lensCam;C.lens=lens||0;C.cp=cp;C.drawn=C.culled=C.hidden=C.walled=0;
  // 载入的网格有一两千个, 这一帧在用的只有几百个: 没有在用的实例、上一帧也没画的, 在这里一眼跳过, 不用各调两层函数
  _ims.length=0; const G=this.flat?.n===this.geo.size&&this.flat.of===this.geoN?this.flat:this.flatten();
  if (!shadow && !lensCam) screenGroups(G, C);
  else for(let i=0;i<G.n;i++){ const g=G.g[i],e=G.e[i]; if(g.blank&&g.up&&e.act!==null&&e.na===0&&(g.committed||g.bk===null))continue; cullOne(g,e.id); }
  seg.at(12);
  if(pickOcc){ soft.pickStart(pickOcc,cp[12],cp[13],cp[14]); this.occT=6; this.occX=cp[12];this.occY=cp[13];this.occZ=cp[14]; }
  if(soft?.picking){ soft.pickStep(this.occNow||!PICK_SPLIT?Infinity:Math.max(300,Math.ceil(soft.job.total/4))); if(!soft.picking)this.occNow=false; }
  seg.at(13); this.stats.walled=C.walled;
  batch.end(); this.relist(_ims); seg.at(14); this.stream.tick(this.renderer, dt); seg.at(15); seg.add(4,C.drawn);   // 几何放行完, 剩下的预算给贴图
  this.stats.drawnInstances=C.drawn;this.stats.culledInstances=C.culled;this.stats.occluded=C.hidden;C.w=C.batch=C.soft=C.pickOcc=C.seen=C.cp=null;
};
// 场景树里只留这一帧要画 / 要投影的网格和合批页。以前几千个 InstancedMesh (每种网格 × 每级 LOD) 常驻, Three 每帧把它们全走一遍才发现不可见
MeshWorld.prototype.relist = function relist(ims=null){   // ims = 刚剔除完挑出来的 (不用再把所有网格走一遍); 没给 = 按 visible 全部重挑
  if(!this.shown)return; const L=this.shown.children; let n=0;
  if(ims){ for(let i=0;i<ims.length;i++)L[n++]=ims[i]; ims.length=0; const P=this.batch.live; for(let i=0;i<P.length;i++)if(P[i].mesh.visible)L[n++]=P[i].mesh; L.length=n; return; }
  for(const g of this.geo.values())if(!g.blank)for(const im of g.ims)if(im.visible)L[n++]=im;
  if(this.batch.pages)for(const P of this.batch.pages.values())for(const p of P)if(p.mesh.visible)L[n++]=p.mesh;
  L.length=n;
};
// 这个网格这一级能当遮挡面的三角形 (载入后第一次用到时抽, 存着)
MeshWorld.prototype.occluder = function occluder(e,g,li){
  const O=g.occ||=[]; if(O[li]!==undefined)return O[li]; const size=e.md.bbox?Math.max(e.md.bbox[3]-e.md.bbox[0],e.md.bbox[4]-e.md.bbox[1],e.md.bbox[5]-e.md.bbox[2]):0,ms=[].concat(g.ims[li].material);
  return O[li]=occluderTris(g.lods[li],size>0?e.wsize/size:1,(i)=>{ const m=ms[i]||ms[0]; return !m||!m.visible||m.transparent||m.alphaTest>0||m.polygonOffset||m.userData.water?0:m.side===THREE.DoubleSide?2:m.side===THREE.FrontSide?1:0; });
};
// 分帧上屏: 新载入的网格第一次画时整块传顶点 / 索引 (合批的先烘), 进人多的区域一帧能冒出上千个。
// 每帧按 framebudget.js 的余量放行, 近的先; 没轮到的先不画 (都在可见距离外的预载圈里, 最多晚几帧)。压太久的每帧强制放一个, 不会一直缺块
MeshWorld.prototype.admit = function admit(now){
  const wait=this.waiting; if(!wait?.size){ this.stats.heldUploads=0; return; }
  const list=[]; for(const id of wait){ const g=this.geo.get(id); if(!g||g.up){ wait.delete(id); continue; } list.push([this.meshes[id].prio??Infinity,id,g]); } list.sort((a,b)=>a[0]-b[0]);
  let forced=false;
  for(const [prio,id,g] of list){
    const late=!forced&&now-(g.since??=now)>1500;   // 1.5 秒还没轮到
    if(!budget.left&&!late&&!(prio<150&&budget.t<budget.ms*2))continue; if(!budget.left&&late)forced=true;
    const e=this.meshes[id],end=budget.clock(),was=this.batch.fresh; if(g.bk&&!g.committed){ this.batch.commit(e,g); g.committed=true; } end();
    budget.spend(g.bytes,2+(this.batch.fresh-was)); seg.add(2,g.bytes/1024);   // 每弄脏一页索引要整页重传一次, 也记账
    g.up=true; wait.delete(id); if(g.ims[0].castShadow&&(e.prio??0)<this.shadowReach**2)this.shadowDirty=true;
  }
  this.stats.heldUploads=wait.size;
};
// 下载完的网格排队在这里解析 (compact 逐个索引去重, 大件几毫秒): 每帧按余量做, 至少一个
MeshWorld.prototype.build = function build(){
  const P=this.parsed; if(!P?.length)return; if(P.length>1)P.sort((a,b)=>(a.e.prio??Infinity)-(b.e.prio??Infinity));
  let n=0; while(P.length&&(!n||budget.t<budget.ms*.6)){ const end=budget.clock(); P.shift().run(); end(); n++; }
};

// ---------- 贴图流式加载的接入 (texstream.js) ----------
// 每个网格用到的流式贴图 (底色 + 法线); 地形块用地面材质 (ground.js 直接加载), 水面材质自己加载法线
MeshWorld.prototype.streamPrepare = function streamPrepare() {
  const water = this.water?.config?.material, rec = new Map();
  const recOf = (n) => { if (!rec.has(n)) { const m = this.mats[n]; rec.set(n, m?.unity ? pcRecord(m.unity, this.texmeta, this.exact) : m); } return rec.get(n); };
  for (const e of this.meshes) {
    const set = new Map(); let slot = 0;   // 贴图 → 用到它的 [材质槽, UV 倍率] (texDensity 算要多细)
    const add = (t, normal, uv) => { if (!t || !this.texmeta[t]) return; const en = this.stream.entry(t, normal); if (!set.has(en)) set.set(en, []); set.get(en).push([slot, uv ? Math.max(1e-3, Math.min(Math.abs(uv[0]), Math.abs(uv[1]))) : 1]); };
    if (!e.terrainTile) for (const [si, n] of (e.md.mats || []).entries()) {
      slot = si;
      const m = recOf(n); if (!m || n === water || m.mode === 'invisible') continue;
      add(m.base, false, m.uv); add(m.normal, true, m.nuv || m.uv); add(m.emissiveMap, false, m.uv);
      for (const l of m.vertPaint && m.layers || []) if (l) { add(l.base, false, l.uv); add(l.normal, true, l.nuv); }
      if (m.rock) for (const [t, n, k] of rockTextures(m.rock)) add(t, n, [k, k]);
      if (m.vertPaint && m.heights) add(m.heights.t, true, m.heights.uv);   // 高度遮罩是数据图: 线性 (同法线图的取法)
    }
    e.tex = [...set.keys()]; e.texUse = [...set.values()];
  }
};
// 每张贴图在这个网格上铺得多密 (uv/米): 每个材质槽抽最多 64 个三角形, 取面积加权第 10 百分位 (铺得最开的那部分决定要多细) × UV 倍率。手机 ASTC 和电脑拆过的 DXT (texstream.lod) 按它选级
MeshWorld.prototype.texDensity = function texDensity(e, g) {
  if ((!this.pcAstc && !this.s3tc) || !e.texUse) return null;
  const p = g.attributes.position.array, uv = g.attributes.uv, ix = g.index.array, bb = e.md.bbox, size = bb ? Math.max(bb[3] - bb[0], bb[4] - bb[1], bb[5] - bb[2]) : 0, k = size > 0 ? Math.max(1e-3, e.wsize / size) : 1, slot = {};
  for (const { start, count, materialIndex } of g.groups.length ? g.groups : [{ start: 0, count: ix.length, materialIndex: 0 }]) {
    const n = count / 3 | 0, step = Math.max(1, n / 64), a = []; let tot = 0;
    for (let q = 0; q < n; q += step) {
      const t = start + (q | 0) * 3, i = ix[t], j = ix[t + 1], m = ix[t + 2], ax = p[j * 3] - p[i * 3], ay = p[j * 3 + 1] - p[i * 3 + 1], az = p[j * 3 + 2] - p[i * 3 + 2], bx = p[m * 3] - p[i * 3], by = p[m * 3 + 1] - p[i * 3 + 1], bz = p[m * 3 + 2] - p[i * 3 + 2];
      const w = Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx), u0 = uv.getX(i), v0 = uv.getY(i), s = Math.abs((uv.getX(j) - u0) * (uv.getY(m) - v0) - (uv.getX(m) - u0) * (uv.getY(j) - v0));
      if (w > 1e-10 && s > 0 && isFinite(s)) { a.push([Math.sqrt(s / w), w]); tot += w; }
    }
    a.sort((x, y) => x[0] - y[0]); let c = 0, r = Infinity; for (const [d, w] of a) { c += w; if (c >= tot * 0.1) { r = d; break; } }
    slot[materialIndex] = Math.min(slot[materialIndex] ?? Infinity, r / k);
  }
  return e.texUse.map(list => { let r = Infinity; for (const [s, m] of list) r = Math.min(r, (slot[s] ?? Infinity) * m); return r; });
};
// 加载优先级 (越小越先, 量纲同距离平方): 距离 × 视线方向 (身后 ×3、侧面 ×1.8) ÷ 尺寸 (大件先到, 0.5–3 倍)
MeshWorld.prototype.loadPrio = function loadPrio(e, k, d2, px, py, pz) {
  let f = 1; const v = this.viewDir;
  if (v && d2 > 4) { const dx = e.cx[k] - px, dy = e.cy[k] - py, dz = e.cz[k] - pz, l = Math.hypot(dx, dy, dz) || 1, c = (dx * v.x + dy * v.y + dz * v.z) / l; f = c > 0.5 ? 1 : c > 0 ? 1.8 : 3; }
  const sz = Math.min(3, Math.max(0.5, e.wsize / 6));
  return d2 * (f * f) / (sz * sz);
};
MeshWorld.prototype.astcFormat = function astcFormat(tm) { return ASTC_FMT[`${tm.block[0]}x${tm.block[1]}`] || THREE.RGBA_ASTC_8x8_Format; };
// 部署界面: 预编译这张图所有网格材质的着色器 (含草的淡出 / 路面细节变体; 实例化网格的程序和普通网格不同, 用 1 个实例的假网格),
// 把下载好的流式贴图全部传上 GPU, 再把直接加载的贴图 (地面 / 水面 / 路面细节) 也传上去。开局后走动时不再现场编译着色器
MeshWorld.prototype.prewarm = async function prewarm(scene, camera) {
  const r = this.renderer, tmp = new THREE.Scene(), geo = new THREE.BufferGeometry(), t0 = performance.now();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)); const nrm = new THREE.BufferAttribute(new Int8Array([0, 0, 127, 0, 0, 0, 127, 0, 0, 0, 127, 0]), 4, true); geo.setAttribute('normal', nrm); geo.setAttribute('uv', new THREE.Float16BufferAttribute(new Uint16Array([0, 0, 15360, 0, 0, 15360]), 2));   // 顶点格式要和真网格一样 (法线 i8×4、UV 半精度): 苹果的管线按「程序 + 顶点格式」建, 不一样等于没预热
  const mats = new Set(), plain = new Set(), batched = new Set();
  if (this.batch.on) this.batch.commitAll(this.geo, this.meshes);
  for (const e of this.meshes) {
    // 门 (doors.js) 用普通 Mesh 画, 着色器和实例化的不同, 单独编译
    if (e.ok && e.md.layer === 'Door') { for (const n of e.md.mats || []) { const m = this.material(n); if (m.visible) { plain.add(m); mats.add(m); } } continue; }   // 实例化的那份也要: doorbatch.js
    if (!e.ok || !e.n || e.terrainTile) continue;
    let ms = (e.md.mats || []).map(n => this.material(n)); if (!ms.length) ms.push(this.material(''));
    const road = this.roadDetails?.meshes?.[e.md.name]; if (road) ms = ms.map(m => this.roadMaterial(m, road));
    if (e.kind === 'grass') ms = ms.map(m => this.fadeMaterial(m));
    for (const m of ms) if (m.visible) { mats.add(m); if (this.batch.on && e.md.src === 'pc') batched.add(m); }
  }
  for (const m of mats) { const im = new THREE.InstancedMesh(geo, m, 1); im.receiveShadow = true; im.frustumCulled = false; tmp.add(im); }
  for (const m of new Set([...plain, ...batched].map(m => plainOf(m, true)))) { const pm = new THREE.Mesh(geo, m); pm.receiveShadow = true; tmp.add(pm); }   // 门 / 合批页都是普通 Mesh
  const before = r.info.programs?.length || 0;
  try { await (r.compileAsync ? r.compileAsync(tmp, camera, scene) : r.compile(tmp, camera, scene)); } catch (err) { console.warn('prewarm compile', err); }
  // 阴影深度程序 (镂空材质要带 UV 的深度变体、实例化变体) 不在 compile 里, 第一次画阴影时才现场编译 (texbench 路线中 2 个):
  // 做法: 临时网格放到主相机看不见的第 31 层、临时挂进战局场景, 太阳的阴影相机打开第 31 层, 正常画一帧 → 主通道看不到它们,
  // 阴影通道给每个材质编深度程序。必须用真实场景: 深度程序的缓存键里有场景的灯光数, 另建一个临时场景编出来的对不上。
  // (shadowMap.render 不能在 render() 外单独调, 没有渲染状态)
  const suns = []; scene?.traverse?.(o => { if (o.isDirectionalLight && o.castShadow) suns.push(o); });
  if (r.shadowMap?.enabled && camera && scene && suns.length) {
    const p0 = r.info.programs?.length || 0, L = 31, holder = new THREE.Group(), nu = r.shadowMap.needsUpdate;
    try {
      // 不透明件共用一个深度材质, Three 只在「实例化 / 普通网格」切换时才按当时的贴图有无、正反面取程序: 每种组合排成 实例化 → 普通 一对, 把变体都编出来
      const combo = new Set(); for (const m of mats) { if (m.alphaTest > 0 || m.transparent) continue; const k = `${!!m.map}|${m.shadowSide ?? m.side}`; if (combo.has(k)) continue; combo.add(k);
        for (const one of [new THREE.InstancedMesh(geo, m, 1), new THREE.Mesh(geo, m)]) { one.frustumCulled = false; tmp.add(one); } }
      for (const o of [...tmp.children]) { o.castShadow = true; o.layers.set(L); holder.add(o); }
      scene.add(holder); for (const s of suns) { s.shadow.camera.layers.enable(L); s.shadow.needsUpdate = true; }
      // 画两帧: 阴影通道跑在 Three 统计灯光之前, 用的是上一帧的灯数; 只画一帧的话深度程序按 0 盏点光源编, 开局后灯数对不上又现场编一遍
      for (let i = 0; i < 2; i++) { for (const s of suns) s.shadow.needsUpdate = true; r.shadowMap.needsUpdate = true; r.render(scene, camera); }
    } catch (err) { console.warn('prewarm shadow', err); }
    scene.remove(holder); for (const o of [...holder.children]) tmp.add(o);
    for (const s of suns) { s.shadow.camera.layers.disable(L); s.shadow.needsUpdate = true; }   // 下一帧重画真正的阴影
    r.shadowMap.needsUpdate = nu; this.stats.prewarmDepth = (r.info.programs?.length || 0) - p0;
  }
  // 每个材质真画一遍 (三个顶点叠在镜头前同一点, 看不见): 光编译不够 —— Three 第一次画才去查参数表, 苹果显卡第一次画才建管线, 不先画的话都算在战局里第一次看见它的那一帧
  if (camera && scene && r.getContext) { const holder = new THREE.Group(), p = camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(2).add(camera.getWorldPosition(new THREE.Vector3())), pos = geo.attributes.position; for (let i = 0; i < 3; i++) pos.setXYZ(i, 0, 0, 0); pos.needsUpdate = true;
    const all = [...tmp.children], hid = scene.children.filter(o => !o.isLight && o.visible), sh = r.shadowMap.autoUpdate; for (const o of hid) o.visible = false; r.shadowMap.autoUpdate = false; scene.add(holder);   // 灯留着: 盏数在着色器的键里
    try { for (let i = 0; i < all.length; i += 48) { const part = all.slice(i, i + 48); for (const o of part) { o.layers.set(0); o.castShadow = false; o.position.copy(p); o.frustumCulled = false; holder.add(o); }
      const off = screen.begin(r); try { r.render(scene, camera); } finally { if (off) screen.end(r); } for (const o of part) tmp.add(o); await new Promise(q => setTimeout(q, 0)); } }
    catch (err) { console.warn('prewarm draw', err); } finally { scene.remove(holder); for (const o of hid) o.visible = true; r.shadowMap.autoUpdate = sh; } }
  for (const im of tmp.children) im.dispose?.(); geo.dispose();
  this.stream.flush(r);
  for (const t of this.textures.values()) if (t && (t.mipmaps?.length || t.image?.width)) r.initTexture(t);
  this.stats.prewarm = { materials: mats.size + plain.size, programs: (r.info.programs?.length || 0) - before, ms: Math.round(performance.now() - t0) };
  console.log('meshworld prewarm', this.stats.prewarm);
};
// 不在 meshes 实例里画、却用网格材质的东西 (门 doors.js): 登记为常驻使用者并请求贴图, 否则一直是占位
MeshWorld.prototype.useTextures = function useTextures(key, meshId) {
  const e = this.meshes[meshId]; if (!e?.tex?.length) return;
  this.stream.use(key, e.tex); this.stream.beginFrame(); this.stream.want(e.tex, 100, null, 0, 1024); this.stream.endFrame();   // 门会贴脸看, 直接要全尺寸
};
