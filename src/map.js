// map.js - 地图包加载、三维渲染、导航网格 (点定位 / A* / 视线)
import * as THREE from '../lib/three.module.js';
import { MeshWorld } from './meshworld.js';
import { Doors } from './doors.js';
import { loadSwitches } from './switches.js';
import { loadStationary } from './stationary.js';   // 固定机枪 / 榴弹发射器 (储备站、灯塔)
import { ShotWorld } from './shotworld.js';
import { groundMaterial } from './ground.js';
import { loadBakedLighting } from './bakedlighting.js';
import { loadLampVolume } from './lampvolume.js';
import { findLamps, LampGlow } from './glow.js';
import { installLightingPipeline, skyMaterial } from './lightingpipe.js';
import { attachPcTerrain } from './pcterrain.js';
import { attachImpostors } from './pcimpostor.js';
import { attachWater } from './pcwater.js';
import { loadTod } from './todlight.js';
import { liftToTerrain, inNavBounds, NAV_EPS } from './navwalk.js';
import { pickData } from './pick.js';
import { PathCore } from './pathcore.js';
import { seg } from './perfseg.js';
import { pool } from './workpool.js';
import { buildTrees } from './lootjob.js';
import { warmCoverTrees } from './coverJobs.js';

// 保留原 4 m 格原点和面序。格内多边形编号连续存储，大图不再常驻十几万个 JS 数组。
const EMPTY_CELL = Object.freeze([]);
function buildNavGrid(bb, bbox) {
  const cell = 4, x0 = bbox[0] - 1, z0 = bbox[2] - 1;
  let minI = 0, minK = 0, maxI = -1, maxK = -1, count = 0;
  // 有旧清单的地图会伸出 bbox，取实际边界，避免把边缘裁掉。
  for (let b = 0; b < bb.length; b += 4) {
    const i = Math.floor((bb[b] - x0) / cell), j = Math.floor((bb[b+2] - x0) / cell);
    const k = Math.floor((bb[b+1] - z0) / cell), l = Math.floor((bb[b+3] - z0) / cell);
    minI = Math.min(minI, i); minK = Math.min(minK, k);
    maxI = Math.max(maxI, j); maxK = Math.max(maxK, l);
    count += (j - i + 1) * (l - k + 1);
  }
  const width = maxI - minI + 1, depth = maxK - minK + 1, cells = width * depth;
  if (!(cells <= 4e6 && count >= 0 && count <= 16e6)) throw RangeError('nav: invalid grid extent');
  const offset = new Uint32Array(cells + 1), ids = new Uint32Array(count);
  // 第一遍计数，前缀和作为反向填充的写指针。完成后就是每格起始偏移，没有临时副本。
  let size = 0;
  for (let pass = 0; pass < 2; pass++) {
    for (let b = bb.length - 4; b >= 0; b -= 4) {
      const i0 = Math.floor((bb[b] - x0) / cell) - minI, i1 = Math.floor((bb[b+2] - x0) / cell) - minI;
      const k0 = Math.floor((bb[b+1] - z0) / cell) - minK, k1 = Math.floor((bb[b+3] - z0) / cell) - minK;
      for (let i = i0; i <= i1; i++) for (let j = i * depth + k0; j <= i * depth + k1; j++) {
        if (pass) ids[--offset[j]] = b / 4;
        else offset[j]++;
      }
    }
    if (!pass) {
      let end = 0;
      for (let i = 0; i < cells; i++) {
        if (offset[i]) size++;
        end += offset[i]; offset[i] = end;
      }
      offset[cells] = end;
    }
  }
  return { cell, x0, z0, grid:{ minI, minK, width, depth, size, offset, ids,
    keys:new Int32Array(1024).fill(-1), views:new Array(1024) } };
}

// 两图导航顶点的水平坐标在 10 cm 栅格上；分块导出时同一条接缝两侧可差 1 个 Float32 单位。
// 仅消除小于 0.1 mm 的量化误差。保留不在栅格上的坐标和所有垂直坐标。
function alignNav(v) {
  const rounded=Math.round(v*10)/10;
  return Math.abs(rounded-v)<.0001 ? Math.fround(rounded) : v;
}

// 表面类型 -> 颜色 (FINS surface 字段, 0..19)
const SURF = [0x8a8a86,0x9c9a92,0x6f7a86,0x7a6a55,0x8c7b5a,0x9a9a9a,0x5e6b5e,0x7d7d80,0x6b6f78,0x9b8f7c,
              0x8b8680,0x76797e,0x8f8a7e,0x6d6a62,0x8a8d93,0x5a5f66,0x7c8a9a,0x8e8674,0x707a70,0x6a8a5c];

export class GameMap {
  constructor(base, renderer) { this.base = base; this.renderer = renderer; this.group = new THREE.Group(); }

  // 灯具光晕 (glow.js): 换灯光体积 (合闸) 后重算一遍。只有分块体积的图有 (要靠它判断灯亮不亮)
  addGlow() { this.glow?.dispose(); this.glow = null; const v = this.bakedLighting; if (!this.shotCover || !v?.sample || !(v.field || v.lamps) || !this.world?.meshes) return; try { const L = findLamps(this.world, this.world.mats, (x, y, z) => { const q = v.sample(x, y, z); if (v.low) q.S = q.S.map(c => Math.max(0, c - v.low)); return q; }, this.lightingConfig?.lamps?.lit); if (L.length) { this.glow = new LampGlow(L, this.shotCover, () => this.doors); this.group.add(this.glow.mesh); } } catch (e) { console.warn('lamp glow', e); } }
  async load(onProgress) {
    const required = async n => {
      const r = await fetch(`${this.base}/${n}`);
      if (!r.ok) throw Error(`地图文件 ${n} 下载失败（HTTP ${r.status}），请返回后重试。`);
      return r;
    };
    const j = async n => (await required(n)).json();
    const b = async n => (await required(n)).arrayBuffer();
    pool.fill(); onProgress?.('读取清单'); this.manifest = await j('manifest.json');
    onProgress?.('读取导航网格'); this.loadNav(await b('nav.bin'));
    if (this.manifest.nav?.isles) this.setIsles(await fetch(this.base + '/' + this.manifest.nav.isles).then(r => r.ok ? r.json() : null).catch(() => null));
    if (this.manifest.pick) this.pick = pickData(await fetch(this.base + '/' + this.manifest.pick).then(r => r.ok ? r.json() : null).catch(() => null));   // 能交互的东西的碰撞盒 (pick.js)
    onProgress?.('读取地形'); if (this.manifest.terrain) this.buildTerrain(await b('terrain.bin'));   // 期 3 的新地图没有 Lite 地形 (tools/new_map_base.py 的 manifest 没有 terrain 字段)
    this.buildSky();
    // 原版网格 (meshes.json 存在时) 否则退回碰撞灰盒
    // 渲染来源: 有离线端地图包 (assets/maps_pc/<map>, tools/export_pc_map.py) 就用它, localStorage.sdc_maprender = 'lite' 切回 Lite 网格。
    // 导航 / 碰撞 / 物资 / 出生 / 光照仍读 this.base; 门的 doors.json 跟着渲染包 (网格编号重排过)
    let rbase = this.base;
    // 先看清单 assets/maps_pc/index.json (导出器写; 列出已导出的地图), 没列的图不去请求 maps_pc 下的文件 (测试不许有 404)
    const pc = this.base.replace(/\/maps\//, '/maps_pc/'), key = this.base.split('/').filter(Boolean).pop();
    const pcOnly = !this.manifest.shapes;   // 没有 Lite 版的图 (期 3) 不理会切回 Lite 的开关
    const entry = pc !== this.base && (pcOnly || globalThis.localStorage?.getItem('sdc_maprender') !== 'lite') ? (await pcMapIndex(this.base))?.maps?.[key] : null;
    if (entry) rbase = entry.base ? pc.replace(/[^/]+\/?$/, entry.base) : pc;   // {base}: 和另一张图共用一个包 (工厂夜 → 工厂日), 只属于一版的实例按 cells.json 的 only 挑
    this.renderBase = rbase;
    const probe = await fetch(`${rbase}/meshes.json`).catch(() => null);   // 不用 HEAD: App 内 capacitor:// 资源处理器对 HEAD 支持不可靠
    if (probe && probe.ok && this.renderer) { this.world = new MeshWorld(rbase, this.renderer, this.group); this.world.mapKey = key; await this.world.load(onProgress); this.applyGroundTextures(this.world); this.doors = await new Doors().load(rbase, this.world); this.group.add(this.doors.group); if (rbase !== this.base) { this.switches = await loadSwitches(this.base, this.world, this.doors); this.stationary = await loadStationary(this); } }
    else { onProgress?.('读取几何'); const shapes = await b('shapes.bin'); const inst = await b('instances.bin'); onProgress?.('构建场景'); this.buildGeometry(shapes, inst); }
    // 离线端 Unity 地形 (pcterrain.js, maps_pc/index.json 的 terrain 里列了才读): 替换 Lite 地形块, terrainHeight 也换成它
    this.pcTerrain = await attachPcTerrain(this, onProgress);
    if (this.pcTerrain && this.renderBase !== this.base) this.world?.dropFloating?.((x, z) => this.pcTerrain.heightAt(x, z));   // 借来的 Lite 草贴不上离线端地形的丢掉 (meshworld.js)
    this.impostors = await attachImpostors(this);   // 离线端远处的树公告板 (pcimpostor.js; maps_pc/_shared/impostors/maps.json 列了才读)
    this.pcWater = await attachWater(this);   // 离线端湖 / 河 / 沼泽水面 (pcwater.js; maps_pc/_shared/water/maps.json 列了才读)
    this.hazards = this.manifest.hazards ? await j('hazards.json') : null;   // 雷区 / 边界狙击 / 固定武器 (hazards.js, posts.js)
    this.loot = await j('loot.json'); this.lights = await j('lights.json');
    // 原版光照参数 (关卡太阳 / 天光 / 高度雾 / 自动曝光 / 天空穹顶, tools/export_lighting.py; 期 3 的新图 tools/new_map_base.py)
    // 离线端场景的光照 = 离线端时间天气数据 (todlight.js; maps_pc/_shared/tod/index.json 列了的室外图): 太阳 / 环境光 / 雾 / 天空 + 室内遮光体积。
    // 有它就不读 lighting.json 和 Lite 的 FIBL 体积; localStorage.sdc_light = 'lite' 或画 Lite 网格时、以及没列的图 (工厂等室内图) 走下面原来的
    this.tod = await loadTod(this);
    this.lightingConfig = this.tod ? this.tod.config : await fetch(`${this.base}/lighting.json`).then(r => r.ok ? r.json() : null).catch(() => null);
    // 室内图 (工厂): lighting.json 的 lamps = 全部灯烘好的体积 (lampvolume.js), 实时灯不再用; 其它图 = Lite 的 FIBL 体积, lighting.json 写 baked: false 的没有
    const lamps = this.lightingConfig?.lamps;
    this.bakedLighting = this.tod ? this.tod.indoor : lamps || this.lightingConfig?.baked !== false ? await (lamps ? loadLampVolume(this.base, lamps) : loadBakedLighting(this.base)).catch(error => {
      console.warn('Baked map lighting unavailable',error);
      return null;
    }) : null;
    if ((lamps && this.bakedLighting) || this.tod?.indoor?.lamps) this.lights = [];   // 灯都在体积里, 不用实时灯 (Lite 的 lights.json 只在 sdc_light = 'lite' 时还用)
    if (this.tod) { installLightingPipeline(); const old = this.sky; this.sky = this.tod.makeSky(old); this.group.add(this.sky); if (old) { old.removeFromParent(); old.geometry.dispose(); old.material.dispose(); } }
    else if (this.lightingConfig) { installLightingPipeline(this.lightingConfig.tonemap); this.setupSky(this.lightingConfig.sky); }
    if (key === 'customs' && this.switches && this.tod?.indoor?.lamps) await (await import('./roomLights.js')).attachRoomLights(this);
    if (key === 'labs' && this.switches && this.bakedLighting?.field) await (await import('./labEmergency.js')).attachLabEmergency(this);
    this.addGlow();   // 要等灯光体积和碰撞都到齐, 哪个后到哪个触发
    this.world?.setLighting(this.bakedLighting); this.pcTerrain?.setLighting(this.bakedLighting); this.impostors?.setLighting(this.bakedLighting); this.pcWater?.setLighting(this.bakedLighting); this.pcWater?.setSky(this.tod);
    this.pickExtracts(); await this.loadExtracts();
    return this;
  }
  async loadCover() {
    await Promise.all([this.loadMoveCover(), this.loadShotCover()]);
    // 离线端两个包都在时 Lite 的 shapes.bin 没人用了 (子弹 / 视线 / 脚步声 / 布娃娃 / 室内判断用 shotCover, 身体净空用 moveCover), 不读, 省 30 多 MB
    if (this.cover || (this.shotCover && this.moveCover) || !this.manifest.shapes || !this.manifest.instances) return;
    const get = async name => {
      const res = await fetch(this.base + '/' + name);
      if (!res.ok) throw Error(name + ' ' + res.status);
      return res.arrayBuffer();
    };
    try {
      const [shapes,instances]=await Promise.all([get('shapes.bin'),get('instances.bin')]);
      this.cover=new ShotWorld(this.manifest,shapes,instances);
    } catch(err) {
      console.warn('Collision geometry unavailable; using navigation fallback',err);
    }
  }
  // 离线端场景的挡人碰撞包 (tools/export_unity_colliders.py --cover → maps/<map>/cover_pc.*, manifest.coverPC 列了才读):
  // 跨缝 / 起跳 / 走下落差 / 改姿势的身体净空用它 (navwalk / player 先看 moveCover); 子弹和视线用下面的 shotCover。
  // 只在渲染离线端场景时读; localStorage.sdc_maprender = 'lite' 时画面是 Lite, 净空也用 Lite 的。
  async loadMoveCover() {
    const pc = this.manifest.coverPC;
    if (this.moveCover || !pc || !this.renderBase || this.renderBase === this.base) return;
    try {
      const get = async name => { const r = await fetch(this.base + '/' + name); if (!r.ok) throw Error(name + ' ' + r.status); return r; };
      const [meta, shapes, inst] = await Promise.all([get(pc.meta).then(r => r.json()), get(pc.bin).then(r => r.arrayBuffer()), get(pc.inst).then(r => r.arrayBuffer())]);
      this.moveCover = new ShotWorld({ shapes: { offsets: meta.offsets }, instances: meta.instances }, shapes, inst);
      buildTrees(this.moveCover);   // 约 30–60 ms, 放在部署时, 免得第一次翻越判定碰到大模型时卡一下
    } catch (err) { console.warn('PC collision pack unavailable; body clearance uses Lite collision', err); }
  }
  // 离线端场景的挡子弹 / 视线碰撞包 (export_unity_colliders.py --ballistic --prefix shot_pc → maps/<map>/shot_pc.*, manifest.coverPCShot):
  // 子弹 (flight.coverDistance, 按 BallisticCollider 判穿透) 和 Bot 视线 (lineOfSight, 跳过玻璃 / 铁丝网层) 用它。
  // 同 loadMoveCover 只在渲染离线端场景时读; 没有时子弹 / 视线退回 Lite 的 this.cover。this.cover 照旧读 (脚步声 / 布娃娃 / 室内判断还用)
  async loadShotCover() {
    // 门板自己的碰撞体 (manifest.coverPCDoors, doors.js 跟着门转): 玻璃门 / 铁栅门看得穿, 木门 / 铁皮门按材质判穿透; 没有就整扇当实心板
    const leaf = this.manifest.coverPCDoors;
    if (leaf && this.doors && !this.doors.shot && this.renderBase && this.renderBase !== this.base)
      await ShotWorld.load(this.base, leaf).then(w => this.doors.attachShot(w)).catch(err => console.warn('door collision unavailable; doors block as solid panels', err));
    const pc = this.manifest.coverPCShot;
    if (this.shotCover || !pc || !this.renderBase || this.renderBase === this.base) return;
    try {
      this.shotCover = await ShotWorld.load(this.base, pc);
      this.doors?.attachLids(this.shotCover, this.pick?.l); this.addGlow();
      void warmCoverTrees(this.shotCover, this.world);
    }
    catch (err) { console.warn('PC shot collision unavailable; bullets / sight use Lite collision', err); }
  }

  // ---------------- 导航网格 ----------------
  loadNav(buf) {
    const dv = new DataView(buf); let o = 0; const n = dv.getUint32(o, true); o += 4;
    // 文件按「面头 + 顶点 + 邻接」交错存。先只读头和偏移，再一次分配最终的三张表；
    // 大图上避免 JS 数组翻倍扩容和转 Float32Array 时的多份峰值，面和邻接顺序不变。
    // 每面至少 3 个顶点。先卡住异常面数，避免损坏的头部让移动端按数百万个伪面分表。
    if (n > (buf.byteLength - 4) / 40) throw RangeError('nav: short header');
    const vStart = new Uint32Array(n + 1), lStart = new Uint32Array(n + 1), area = new Int8Array(n);
    let vertices = 0, links = 0;
    for (let p = 0; p < n; p++) {
      const nv = dv.getUint8(o), nl = dv.getUint8(o + 1), a = dv.getUint16(o + 2, true);
      if (nv < 3) throw RangeError('nav: invalid polygon');
      area[p] = a >> 8 === 0x4c ? (a & 3) === 3 ? -1 : a & 3 : 0;
      vStart[p] = vertices; lStart[p] = links; vertices += nv; links += nl;
      o += 4 + nv * 12 + nl * 16;
    }
    if (o > buf.byteLength) throw RangeError('nav: short payload');
    vStart[n] = vertices; lStart[n] = links;
    const verts = new Float32Array(vertices * 3), lnb = new Uint32Array(links), lpt = new Float32Array(links * 3);
    const cx = new Float32Array(n), cy = new Float32Array(n), cz = new Float32Array(n);
    const bb = new Float32Array(n * 4); // minx,minz,maxx,maxz
    o = 4;
    for (let p = 0; p < n; p++) {
      o += 4;
      const end = vStart[p + 1], nv = end - vStart[p];
      let sx = 0, sy = 0, sz = 0, mnx = 1e9, mnz = 1e9, mxx = -1e9, mxz = -1e9;
      for (let i = vStart[p] * 3; i < end * 3; i += 3, o += 12) {
        const x = alignNav(dv.getFloat32(o, true)), y = dv.getFloat32(o + 4, true), z = alignNav(dv.getFloat32(o + 8, true));
        verts[i] = x; verts[i + 1] = y; verts[i + 2] = z;
        sx += x; sy += y; sz += z;
        if (x < mnx) mnx = x; if (x > mxx) mxx = x; if (z < mnz) mnz = z; if (z > mxz) mxz = z;
      }
      if (!Number.isFinite(sx + sy + sz)) throw RangeError('nav: invalid vertex');
      cx[p] = sx / nv; cy[p] = sy / nv; cz[p] = sz / nv;
      bb[p * 4] = mnx; bb[p * 4 + 1] = mnz; bb[p * 4 + 2] = mxx; bb[p * 4 + 3] = mxz;
      for (let i = lStart[p]; i < lStart[p + 1]; i++, o += 16) {
        lnb[i] = dv.getUint32(o, true);
        lpt[i * 3] = dv.getFloat32(o + 4, true); lpt[i * 3 + 1] = dv.getFloat32(o + 8, true); lpt[i * 3 + 2] = dv.getFloat32(o + 12, true);
      }
    }
    // 多边形头里的 u16 (高字节 0x4c 是记号) = 走上去要用的姿势 (tools/navgen): 0 站着 / 1 只能蹲 (净空 1.30–1.70 m) / 2 只能趴 (0.82–1.30 m)。
    // 1 / 2 只给玩家用: locate / 随机点 / 寻路默认都不认, 连通块里算主块 (它们都是从主块钻得进去才留下的)
    // −1 (文件里写 3) = 站着走的正常地面, 但入口要蹲着才进得去 (海关在建楼地下室): 玩家当主块走, Bot / 随机点照样不认 (它们都只问「是不是 0」)
    this.nav = { n, vStart, lStart, low: area, verts, lnb, lpt, cx, cy, cz, bb };
    // 连通块编号: 屋顶、封闭房间等孤岛 (Customs 234 块, Interchange 132 块) 和主网格不连通, Bot 选目标点时要排除
    const comp = new Int32Array(n).fill(-1), st = [], LN = this.nav.lnb;
    for (let s = 0, c = 0; s < n; s++) { if (comp[s] >= 0 || area[s]) continue; comp[s] = c; st.push(s); while (st.length) { const p = st.pop(); for (let l = lStart[p]; l < lStart[p + 1]; l++) if (comp[LN[l]] < 0 && !area[LN[l]]) { comp[LN[l]] = c; st.push(LN[l]); } } c++; }
    this.nav.comp = comp;
    // 主连通块的编号与导出顺序有关（海关不是 0）。出生和撤离都要落在同一张路网上。
    const counts = [];
    let main = 0;
    for (const id of comp) {
      if (id < 0) continue;
      counts[id] = (counts[id] || 0) + 1;
      if (counts[id] > counts[main]) main = id;
    }
    this.nav.main = main;
    for (let p = 0; p < n; p++) if (area[p]) comp[p] = main;
    this.navGrid = buildNavGrid(bb, this.manifest.nav.bbox);
  }
  _cellPolys(x, z) {
    const { x0, z0, cell, grid:g } = this.navGrid;
    const i = Math.floor((x - x0) / cell) - g.minI, k = Math.floor((z - z0) / cell) - g.minK;
    if (!(i >= 0 && i < g.width && k >= 0 && k < g.depth)) return EMPTY_CELL;
    const index = i * g.depth + k, start = g.offset[index], end = g.offset[index + 1];
    if (start === end) return EMPTY_CELL;
    // 只缓存最近用的视图。视图本身只读，嵌套定位 / 寻路不会覆盖外层正在遍历的结果。
    const slot = index & 1023;
    if (g.keys[slot] !== index) {
      g.keys[slot] = index;
      g.views[slot] = g.ids.subarray(start, end);
    }
    return g.views[slot];
  }
  // 导航多边形不一定共面。用中心和各边组成三角扇，落脚点按所在三角形插值。
  // 两个多边形在公共边上使用相同的两个顶点，不把对面的坡度外推到脚下。
  // 孤岛能不能回主块 (tools/navgen/isles.mjs): 位表, 按连通块编号。和 nav.bin 对不上就不用
  setIsles(j) { this.isles = j && j.polys === this.nav.n ? Uint8Array.from(atob(j.ok), c => c.charCodeAt(0)) : null; }
  polyHeight(p, x, z) {
    const {verts:v, vStart, cx, cy, cz}=this.nav, start=vStart[p]*3, end=vStart[p+1]*3;
    const dx=x-cx[p], dz=z-cz[p], y=cy[p];
    let best=-Infinity, result=y;
    for (let i=start;i<end;i+=3) {
      const j=i+3<end?i+3:start;
      const ax=v[i]-cx[p], az=v[i+2]-cz[p], bx=v[j]-cx[p], bz=v[j+2]-cz[p];
      const det=ax*bz-az*bx;
      if (Math.abs(det)<1e-10) continue;
      const u=(dx*bz-dz*bx)/det, w=(ax*dz-az*dx)/det, inside=Math.min(u,w,1-u-w);
      if (inside>best) {
        best=inside;
        result=y+u*(v[i+1]-y)+w*(v[j+1]-y);
        if (inside>=-1e-7) break;
      }
    }
    if (best < -1e-7) {
      // 共线或容差内的极窄接缝：扇面外不能继续按斜率外推（立交桥曾把
      // 19.9 m 的路面算成 414 m）。用最近短边的有限线段插值，不抬高楼层。
      let distance=Infinity, length=Infinity;
      for (let i=start;i<end;i+=3) {
        const j=i+3<end?i+3:start;
        const ex=v[j]-v[i], ez=v[j+2]-v[i+2], len=ex*ex+ez*ez;
        if (len<1e-12) continue;
        const t=Math.max(0,Math.min(1,((x-v[i])*ex+(z-v[i+2])*ez)/len));
        const d=(v[i]+ex*t-x)**2+(v[i+2]+ez*t-z)**2;
        if (d<distance-1e-12 || (d<=distance+1e-12 && len<length)) {
          result=v[i+1]+t*(v[j+1]-v[i+1]); distance=d; length=len;
        }
      }
    }
    return result;
  }
  pointInPoly(p, x, z) {
    // 共线的缝在两端以外叉积也等于零，必须限制在真实端点内。
    if (!inNavBounds(this.nav,p,x,z)) return false;
    const v = this.nav.verts, s = this.nav.vStart[p], e = this.nav.vStart[p + 1]; let sign = 0;
    for (let i = s; i < e; i++) {
      const j = i + 1 < e ? i + 1 : s; const x1 = v[i * 3], z1 = v[i * 3 + 2], x2 = v[j * 3], z2 = v[j * 3 + 2];
      const c = (x2 - x1) * (z - z1) - (z2 - z1) * (x - x1); if (Math.abs(c) <= NAV_EPS * (Math.abs(x2-x1)+Math.abs(z2-z1))) continue;
      const sg = c > 0 ? 1 : -1; if (sign === 0) sign = sg; else if (sg !== sign) return false;
    }
    return true;
  }
  // 定位: 返回 {poly, y} 或 null. yHint 用来在多层中选择最近的一层
  // level: 最矮能用什么姿势 (0 站 / 1 蹲 / 2 趴), 只有玩家自己移动时才传
  locate(x, z, yHint, tol = 2.2, level = 0) {
    let best = null, bestD = tol;
    for (const p of this._cellPolys(x, z)) {
      if (this.nav.low?.[p] > level) continue;
      const bb = this.nav.bb; if (x < bb[p * 4] - 0.01 || x > bb[p * 4 + 2] + 0.01 || z < bb[p * 4 + 1] - 0.01 || z > bb[p * 4 + 3] + 0.01) continue;
      if (!this.pointInPoly(p, x, z)) continue;
      const y = liftToTerrain(this, this.polyHeight(p, x, z), x, z); const d = yHint === undefined ? 0 : Math.abs(y - yHint);
      if (d < bestD) { bestD = d; best = { poly: p, y }; if (yHint === undefined) break; }
    }
    return best;
  }
  // 返回移动线段穿过的边；凸多边形在角点优先选择最早遇到的一条边。
  contactEdge(poly,x,z,dx,dz) {
    if (poly<0 || poly>=this.nav.n) return null;
    const {vStart,verts:v}=this.nav, s=vStart[poly],end=vStart[poly+1];
    let best=null, tmin=1.00001;
    for (let i=s;i<end;i++) {
      const j=i+1<end?i+1:s, ax=v[3*i]-x, az=v[3*i+2]-z;
      const ex=v[3*j]-v[3*i], ez=v[3*j+2]-v[3*i+2], det=dx*ez-dz*ex;
      if (Math.abs(det)<1e-10) continue;
      const t=(ax*ez-az*ex)/det, u=(ax*dz-az*dx)/det;
      if (t < -.001 || t>tmin || u<-.001 || u>1.001) continue;
      tmin=t; best={dx:ex,dz:ez};
    }
    return best;
  }

  // 最近的导航点 (搜索半径 r)
  nearestNav(x, y, z, r = 6) {
    const exact=this.locate(x,z,y,1.6);
    if (exact) return {x,z,...exact};
    let best = null, bd = 1e9;
    for (let dx = -r; dx <= r; dx += 1.5) for (let dz = -r; dz <= r; dz += 1.5) { const l = this.locate(x + dx, z + dz, y, 4); if (l) { const d = dx * dx + dz * dz + (l.y - y) * (l.y - y); if (d < bd) { bd = d; best = { x: x + dx, y: l.y, z: z + dz, poly: l.poly }; } } }
    return best;
  }
  playerSpawn() {
    const {spawn,nav:{bbox:b}} = this.manifest;
    const {cx,cy,cz,comp,main,bb} = this.nav;
    const fixed = spawn && this.nearestNav(...spawn.p,10);
    if (!fixed || comp[fixed.poly] !== main || Math.random() >= .6) {
      const cx0=(b[0]+b[3])/2, cz0=(b[2]+b[5])/2;
      const pt=this.randomNavPoint(q=>comp[q]===main && Math.abs(cy[q]-(spawn?.p[1]??20))<2.5 &&
        Math.hypot(cx[q]-cx0,cz[q]-cz0)>180 && bb[4*q+2]-bb[4*q]>.5 && bb[4*q+3]-bb[4*q+1]>.5);
      if (pt) return {...pt,yaw:Math.random()*2*Math.PI};
    }
    const pt=fixed && comp[fixed.poly]===main ? fixed : this.randomNavPoint(q=>comp[q]===main);
    return {...pt,yaw:-(spawn?.yaw??0)*Math.PI/180};
  }
  randomNavPoint(filter) {
    const n = this.nav.n; for (let t = 0; t < 2000; t++) { const p = (Math.random() * n) | 0; if (this.nav.low?.[p] || filter && !filter(p)) continue; return { x: this.nav.cx[p], y: this.nav.cy[p], z: this.nav.cz[p], poly: p }; }
    return null;
  }
  // A* 求多边形走廊, 再沿走廊的公共边 (portal) 拉绳, 返回拐点序列 (世界坐标, 不含起点) 直到终点。
  // 原来直接返回各连接点 (多为公共边中点), 相邻两点连线在走廊拐弯处会擦出导航网格, Bot 走到一半就卡住
  // partial: 到不了时走到 A* 搜过的范围里离目标最近的多边形 (Bot 追到锁着的门前停下)
  findPath(from, to, maxIter = 20000, partial = false) {
    const start = from.poly, goal = to.poly; if (start === goal) return [[to.x, to.y, to.z]];
    const corr = this.findCorridor(start, goal, to, maxIter, partial); if (!corr) return null;
    if (corr.end !== undefined) to = { x: this.nav.cx[corr.end], y: this.nav.cy[corr.end], z: this.nav.cz[corr.end] };
    const P = [[from.x, from.y, from.z, from.x, from.y, from.z]];
    for (let i = 0; i < corr.length; i++) P.push(this.portal(corr[i][0], corr[i][1]));
    P.push([to.x, to.y, to.z, to.x, to.y, to.z]);
    return stringPull(P);
  }
  // A*: 返回 [[多边形, 连接下标], ...] (从起点多边形走出去的每条连接)
  // 锁着的门压着的多边形 (doorNav.bar, doornav.js) 当墙
  findCorridor(start, goal, to, maxIter, partial = false) {
    const t = seg.on ? performance.now() : 0; if (this.core?.nav !== this.nav) this.core = new PathCore(this.nav);
    const pursue = partial && (this.doorNav ? this.doorNav.joined(start, goal) : this.nav.comp[start] === this.nav.comp[goal]);
    const out = this.core.corridor(start, goal, to, maxIter, partial, this.doorNav?.bar, pursue); if (seg.on) { seg.add(5, performance.now() - t); seg.add(6, 1); seg.add(7, this.core.it); } return out;
  }
  // 连接 l (多边形 cur → 邻居) 的公共边: 连接点所在的 cur 边与邻居共线边的重叠段, 两端各向内收一点 (贴着网格边缘走时 locate 会因浮点误差失败)。
  // 返回 [左x,y,z, 右x,y,z] (左右按 stringPull 的约定, 由穿过方向决定); 找不到重合边时退化成连接点
  portal(cur, l) {
    const nav = this.nav, v = nav.verts, s = nav.vStart[cur], e = nav.vStart[cur + 1];
    const px = nav.lpt[l * 3], py = nav.lpt[l * 3 + 1], pz = nav.lpt[l * 3 + 2], nb = nav.lnb[l];
    let bi = -1, bd = 0.05;
    for (let i = s; i < e; i++) { const j = i + 1 < e ? i + 1 : s; const d = segDist(px, pz, v[i * 3], v[i * 3 + 2], v[j * 3], v[j * 3 + 2]); if (d < bd) { bd = d; bi = i; } }
    const pt = [px, py, pz, px, py, pz]; if (bi < 0) return pt;
    const bj = bi + 1 < e ? bi + 1 : s;
    const ax = v[bi * 3], ay = v[bi * 3 + 1], az = v[bi * 3 + 2], ex = v[bj * 3] - ax, ey = v[bj * 3 + 1] - ay, ez = v[bj * 3 + 2] - az, L = Math.hypot(ex, ez);
    if (L < 1e-4) return pt;
    // 邻居里与这条边共线的边, 投影到 [0,1] 取重叠区间 (T 形接缝时邻居的边比这条短)
    const ns = nav.vStart[nb], ne = nav.vStart[nb + 1]; let t0 = 0, t1 = -1;
    for (let i = ns; i < ne; i++) {
      const j = i + 1 < ne ? i + 1 : ns; let ok = true, lo = 1e9, hi = -1e9;
      for (const k of [i, j]) { const qx = v[k * 3] - ax, qz = v[k * 3 + 2] - az; if (Math.abs(qx * ez - qz * ex) / L > 0.05) { ok = false; break; } const t = (qx * ex + qz * ez) / (L * L); lo = Math.min(lo, t); hi = Math.max(hi, t); }
      if (!ok) continue; lo = Math.max(0, lo); hi = Math.min(1, hi); if (hi - lo > t1 - t0) { t0 = lo; t1 = hi; }
    }
    if (t1 - t0 < 1e-3) return pt;
    const m = Math.min(0.15, (t1 - t0) * L * 0.3) / L; t0 += m; t1 -= m;
    const A = [ax + ex * t0, ay + ey * t0, az + ez * t0], B = [ax + ex * t1, ay + ey * t1, az + ez * t1];
    // 穿过方向: 公共边中点 → 邻居中心; 叉积 > 0 的一端为 "右"
    const mx = (A[0] + B[0]) / 2, mz = (A[2] + B[2]) / 2, dx = nav.cx[nb] - mx, dz = nav.cz[nb] - mz;
    return (A[0] - mx) * dz - dx * (A[2] - mz) > 0 ? [...B, ...A] : [...A, ...B];
  }
  // 视线: 沿线段采样, 每点需落在导航网格上且高度接近 (近似: 离开可行走区域 = 被墙/货架挡住)
  // 渲染离线端场景时用 shotCover (跳过 TransparentCollider 30 / Water 4: 窗玻璃、铁丝网、格栅看得穿), 地形按 terrainHeight 每 1.2 m 采样也挡
  lineOfSight(a, b, step = 0.8) {
    const cover = this.shotCover ?? this.cover;
    if (cover) {
      const dir = new THREE.Vector3().subVectors(b,a), len=dir.length();
      if (len<.001) return true;
      dir.divideScalar(len);
      if (Number.isFinite(cover.distance(a,dir,len,null,cover.sightSkip)) || Number.isFinite(this.doors?.shotDistance(a,dir,len,this.doors.sightSkip))) return false;
      if (this.shotCover && (this.terrain || this.pcTerrain)) {
        const under = (s) => a.y + dir.y * s < this.terrainHeight(a.x + dir.x * s, a.z + dir.z * s);
        for (let s = 1.2, above = !under(0); s < len; s += 1.2) if (!under(s)) above = true; else if (above) return false;   // 地形单面: 从上往下穿才挡, 在地形面以下的地下室里不挡 (同 flight.coverDistance)
      }
      return true;
    }
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z; const d = Math.hypot(dx, dz); const n = Math.max(1, Math.ceil(d / step));
    for (let i = 1; i < n; i++) { const t = i / n; const x = a.x + dx * t, z = a.z + dz * t, y = a.y + dy * t; const l = this.locate(x, z, y, 2.6); if (!l) return false; }
    return true;
  }

  // ---------------- 地形 ----------------
  buildTerrain(buf) {
    const t = this.manifest.terrain; const h = new Float32Array(buf); const ds = 2; const nx = Math.floor((t.nx - 1) / ds) + 1, nz = Math.floor((t.nz - 1) / ds) + 1;
    const pos = new Float32Array(nx * nz * 3), col = new Float32Array(nx * nz * 3), uv = new Float32Array(nx * nz * 2), tile = new Int8Array(nx * nz); const c = new THREE.Color();
    // 地形块: 4 块 700m, 原点 (ox, oz) 为 x 最大/z 最小角 (见 formats.py): ix=(ox-x)/cell, iz=(z-oz)/cell
    const tiles = (this.manifest.terrainTiles || [[-52.8, -110.12], [-52.8, -810.12], [647.2, -110.12], [647.2, -810.12]]); const TS = 700.0;
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i; const y = h[(j * ds) * t.nx + i * ds]; const x = t.x0 + i * ds * t.cell, z = t.z0 + j * ds * t.cell; pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z;
      const g = THREE.MathUtils.clamp((y - 20) / 20, 0, 1); c.setRGB(0.30 + 0.10 * g, 0.34 + 0.08 * g, 0.22); col.set([c.r, c.g, c.b], k * 3);
      // 块内坐标 (u0 = 距 x 最大边, v0 = 距 z 最小边); 贴图方向经权重图与草实例相关性判定为 转置+翻转: tex = (v0, 1 - u0)
      let ti = 0; for (let q = 0; q < tiles.length; q++) { const [ox, oz] = tiles[q]; const u0 = (ox - x) / TS, v0 = (z - oz) / TS; if (u0 >= 0 && u0 < 1 && v0 >= 0 && v0 < 1) { ti = q; uv[k * 2] = v0; uv[k * 2 + 1] = 1 - u0; break; } }
      tile[k] = ti;
    }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    // 按块分组 (每块一个材质)
    const idxByTile = [[], [], [], []];
    for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) { const a = j * nx + i, b = a + 1, c2 = a + nx, d = c2 + 1; idxByTile[tile[a]].push(a, c2, b, b, c2, d); }
    const total = idxByTile.reduce((a, b) => a + b.length, 0); const idx = new Uint32Array(total); let start = 0; for (let q = 0; q < 4; q++) { idx.set(idxByTile[q], start); geo.addGroup(start, idxByTile[q].length, q); start += idxByTile[q].length; }
    geo.setIndex(new THREE.BufferAttribute(idx, 1)); geo.computeVertexNormals();
    this.terrain = { h, nx: t.nx, nz: t.nz, x0: t.x0, z0: t.z0, cell: t.cell };
    this.terrainMats = [0, 1, 2, 3].map(() => new THREE.MeshLambertMaterial({ vertexColors: true }));
    const mesh = new THREE.Mesh(geo, this.terrainMats); mesh.receiveShadow = true; mesh.name = 'terrain'; this.group.add(mesh);
  }
  // 天空: 渐变穹顶
  buildSky() {
    const sky = new THREE.Mesh(new THREE.SphereGeometry(820, 24, 12), new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, depthTest: false, uniforms: { top: { value: new THREE.Color(0x5d7fa6) }, bottom: { value: new THREE.Color(0xc9d3dc) } }, vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }', fragmentShader: 'uniform vec3 top; uniform vec3 bottom; varying vec3 vP; void main(){ float h = clamp(normalize(vP).y * 1.6 + 0.15, 0.0, 1.0); gl_FragColor = vec4(mix(bottom, top, pow(h, 0.7)), 1.0); }' }));
    sky.name = 'sky'; sky.frustumCulled = false; sky.renderOrder = -10; this.sky = sky; this.group.add(sky);
  }
  // 天空穹顶换成 Lite 的半球鱼眼天空 (物理亮度, 与场景一起叠雾、色调映射); 贴图载入前保留旧渐变
  setupSky(cfg) {
    if (!cfg?.texture || !this.sky) return;
    new THREE.TextureLoader().load(`${this.base}/${cfg.texture}`, tex => {
      tex.colorSpace = THREE.NoColorSpace; tex.flipY = false; tex.generateMipmaps = false; tex.minFilter = THREE.LinearFilter;
      const old = this.sky.material; this.sky.material = skyMaterial(tex, cfg); old.dispose();
    });
  }
  // 地形以资源块号绑定底色和权重；不同地图每块的权重图数量不同。
  applyGroundTextures(world) {
    this.groundMats = {};
    for (const name of world.cells.ground || []) {
      const id = /^T_Ground_(\d+)_Albedo$/.exec(name)?.[1];
      if (!id) continue;
      const mat = groundMaterial(world,id,name);
      if (mat) { this.groundMats[id] = mat; world.materials.set('ground:'+id,mat); }
    }
    world.groundMaterial = id => this.groundMats[id] || null;
    const own = this.group.getObjectByName('terrain');
    if (own && world.meshes.some(e=>e.terrainTile && e.ok && e.n && this.groundMats[e.terrainTile])) own.visible = false;
  }

  terrainHeight(x, z) { const t = this.terrain; if (!t) return -1000; const fx = (x - t.x0) / t.cell, fz = (z - t.z0) / t.cell; const i = Math.floor(fx), j = Math.floor(fz); if (i < 0 || j < 0 || i >= t.nx - 1 || j >= t.nz - 1) return -1000; const a = t.h[j * t.nx + i], b = t.h[j * t.nx + i + 1], c = t.h[(j + 1) * t.nx + i], d = t.h[(j + 1) * t.nx + i + 1]; const u = fx - i, v = fz - j; return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v; }

  // ---------------- 几何 ----------------
  buildGeometry(shapesBuf, instBuf) {
    const m = this.manifest; const dv = new DataView(shapesBuf); const geos = [];
    for (let i = 0; i < m.shapes.count; i++) {
      let o = m.shapes.offsets[i]; const nv = dv.getUint32(o, true), nt = dv.getUint32(o + 4, true); o += 8;
      const pos = new Float32Array(shapesBuf, o, nv * 3); o += nv * 12;
      const idx = nv <= 65535 ? new Uint16Array(shapesBuf, o, nt * 3) : new Uint32Array(shapesBuf, o, nt * 3);
      geos.push({ pos, idx, nv, nt });
    }
    const stride = m.instances.stride, n = m.instances.count; const iv = new DataView(instBuf);
    const perShape = Array.from({ length: m.shapes.count }, () => []);
    const inst = [];
    for (let k = 0; k < n; k++) {
      const o = k * stride; const shape = iv.getUint16(o, true), surf = iv.getUint8(o + 2); const f = new Float32Array(instBuf, o + 4, 18);
      const mat = new THREE.Matrix4().set(f[0], f[3], f[6], f[9], f[1], f[4], f[7], f[10], f[2], f[5], f[8], f[11], 0, 0, 0, 1);
      const size = Math.max(f[15] - f[12], f[16] - f[13], f[17] - f[14]);
      const rec = { shape, surf, mat, cx: (f[12] + f[15]) / 2, cy: (f[13] + f[16]) / 2, cz: (f[14] + f[17]) / 2, size };
      inst.push(rec); perShape[shape].push(rec);
    }
    this.instances = inst;
    // 1) 单实例形状 -> 按 48m 分块烘焙为静态网格; 2) 多实例形状 -> InstancedMesh (按距离动态显隐)
    const chunks = new Map(); const CH = 48; const color = new THREE.Color(); const tmp = new THREE.Vector3(); const nmat = new THREE.Matrix3();
    this.instanced = [];
    const material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    let bakedTris = 0, instTris = 0;
    for (let s = 0; s < m.shapes.count; s++) {
      const list = perShape[s]; if (!list.length) continue; const g = geos[s];
      if (list.length === 1 || g.nt * list.length < 60) {
        for (const r of list) {
          if (r.size < 0.5) continue; // 过小的杂物只用于脚步, 不渲染
          const key = `${Math.floor(r.cx / CH)}_${Math.floor(r.cz / CH)}`; let ch = chunks.get(key); if (!ch) { ch = { pos: [], col: [], idx: [], base: 0 }; chunks.set(key, ch); }
          color.setHex(SURF[r.surf % SURF.length]);
          for (let i = 0; i < g.nv; i++) { tmp.set(g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]).applyMatrix4(r.mat); ch.pos.push(tmp.x, tmp.y, tmp.z); ch.col.push(color.r, color.g, color.b); }
          for (let i = 0; i < g.idx.length; i++) ch.idx.push(g.idx[i] + ch.base);
          ch.base += g.nv; bakedTris += g.nt;
        }
      } else {
        const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(g.pos, 3)); geo.setIndex(new THREE.BufferAttribute(g.idx, 1)); geo.computeVertexNormals();
        const im = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ side: THREE.DoubleSide }), list.length); im.frustumCulled = false; im.count = 0;
        im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 3), 3);
        const thr = Math.min(260, 28 + list[0].size * 14);
        this.instanced.push({ im, list, thr: thr * thr }); this.group.add(im); instTris += g.nt * list.length;
      }
    }
    this.chunks = [];
    for (const [key, ch] of chunks) {
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(ch.pos, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(ch.col, 3)); geo.setIndex(ch.idx); geo.computeVertexNormals(); geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, material); this.group.add(mesh); this.chunks.push(mesh);
    }
    console.log(`map: baked tris ${bakedTris} in ${this.chunks.length} chunks; instanced shapes ${this.instanced.length} (${instTris} tris)`);
  }
  // 每隔一段时间按相机位置刷新可见实例
  // 每帧: 上一帧留下的地形刷新, 再按余量生成一点草
  tick(ms = 1.5) { const W = this.world; if (W?.job) { if (W.updateSome(this.chunk ||= Math.max(4000, Math.ceil(W.meshes.reduce((s, e) => s + (e.ok ? e.n : 0), 0) / 10)))) this.impostors?.update(this.terrainDue || W.job); return; }   // 可见性刷新分到十来帧做
    const c = this.terrainDue; if (c) { this.terrainDue = null; this.pcTerrain?.update(c); } else this.pcTerrain?.pump?.(ms); }
  updateVisibility(cam, dt, spread = false) {   // spread: 只起个头, 剩下的由 tick 每帧接着做
    if (spread && this.world) { if (this.world.job) return; this.terrainDue = { x: cam.x, y: cam.y, z: cam.z }; this.world.startUpdate(cam, dt); return; }
    // 地形 / 草和网格错开一帧 (tick), 不挤在一起
    if (this.world) { this.terrainDue = cam; this.world.update(cam, dt); this.impostors?.update(cam); return; } this.pcTerrain?.update(cam);
    const px = cam.x, py = cam.y, pz = cam.z; const col = new THREE.Color();
    for (const e of this.instanced) {
      let c = 0; const arr = e.im.instanceMatrix.array, carr = e.im.instanceColor.array;
      for (const r of e.list) {
        const dx = r.cx - px, dy = r.cy - py, dz = r.cz - pz; if (dx * dx + dy * dy + dz * dz > e.thr) continue;
        arr.set(r.mat.elements, c * 16); col.setHex(SURF[r.surf % SURF.length]); carr[c * 3] = col.r; carr[c * 3 + 1] = col.g; carr[c * 3 + 2] = col.b; c++;
      }
      e.im.count = c; e.im.instanceMatrix.needsUpdate = true; e.im.instanceColor.needsUpdate = true;
    }
    for (const ch of this.chunks) { const d = ch.geometry.boundingSphere.center.distanceTo(cam); ch.visible = d < 320 + ch.geometry.boundingSphere.radius; }
  }

  // ---------------- 撤离点: 地面层导航网格的四周 ----------------
  // 原版撤离点（tools/build_quests.py → assets/quests/extracts.json，坐标已换成本作 = tarkov.dev x 取反）。
  // PMC / Scav 分开；合作、信号弹、秘密、付费撤离点需要的机制本作没有，先不开放。贴不到主导航网格的也跳过。
  async loadExtracts() {
    const source = this.switches?.sourceExtracts?.(this);
    if (source) { this.realExtracts = source; return; }
    try {
      const key = this.base.split('/').filter(Boolean).pop();
      const url = new URL('../../quests/extracts.json', new URL(this.base + '/', globalThis.location?.href));
      const all = await fetch(url).then(r => r.ok ? r.json() : null);
      const out = { pmc: [], scav: [] };
      for (const e of all?.[key]?.extracts || []) {
        if (e.flags?.length && !e.on) continue;   // on: 条件在 exitreq.js 里做了的 (付费车 / 协同)
        let nav = this.nearestNav(e.p[0], e.p[1], e.p[2], 6);
        // 中心点吸附到的不在主连通块 (下面的沟 / 船底 / 门外) 时, 在撤离区多边形里找离中心最近的可走面 (海关老路大门、森林 RUAF 大门 / 那艘船)
        if (!nav || (this.nav.comp && this.nav.comp[nav.poly] !== this.nav.main)) nav = this.zoneNav(e) || (e.stand && this.nearestNav(...e.stand, 1));   // stand: 导航在洞口断开、按碰撞走得到的 (灯塔洞穴)
        if (!nav) continue;
        const row = { id: e.name, name: e.text, x: nav.x, y: nav.y, z: nav.z, poly: nav.poly, ...(e.box ? { zone: { poly: e.poly, y0: e.y0, y1: e.y1 } } : {}), ...(e.on ? { flags: e.flags, pay: e.pay } : {}), ...(e.t ? { waitT: e.t } : {}) };   // box: 按离线端触发区判人在不在里面
        if (e.faction !== 'scav') out.pmc.push(row); if (e.faction === 'scav' || e.faction === 'shared') out.scav.push({ ...row });   // shared: 两边都能走 (储备站的人防门 / 检修孔 / 列车)
      }
      if (out.pmc.length || out.scav.length) this.realExtracts = out;
    } catch { /* 没有原版撤离点数据时用 pickExtracts 的合成点 */ }
  }
  zoneNav(e) {
    const N = this.nav, P = e.poly; if (!P || !N.comp) return null; let b = null, bd = 1e9;
    for (let q = 0; q < N.n; q++) {
      const x = N.cx[q], y = N.cy[q], z = N.cz[q]; if (N.comp[q] !== N.main || N.low?.[q] || y < (e.y0 ?? -1e9) - 1 || y > (e.y1 ?? 1e9) + 1) continue;
      const d = Math.hypot(x - e.p[0], z - e.p[2], (y - e.p[1]) * .5); if (d >= bd) continue; let c = false;
      for (let i = 0, j = P.length - 1; i < P.length; j = i++) if ((P[i][1] > z) !== (P[j][1] > z) && x < (P[j][0] - P[i][0]) * (z - P[i][1]) / (P[j][1] - P[i][1]) + P[i][0]) c = !c;
      if (c) { bd = d; b = { x, y, z, poly: q }; }
    }
    return b;
  }
  raidExtracts(scav) { const r = this.realExtracts?.[scav ? 'scav' : 'pmc']; return r?.length ? r : null; }
  pickExtracts() {
    // New source ports must not turn missing story/conditional exits into the
    // four legacy, invented map-edge exits. loadExtracts installs real boxes.
    if (this.manifest?.noSyntheticExtracts) { this.extracts = []; return; }
    const nav = this.nav, sp = this.manifest.spawn; const groundY = sp ? sp.p[1] : nav.cy[0];
    const cands = [];
    for (let p=0; p<nav.n; p++) {
      if (nav.comp[p]===nav.main && !nav.low?.[p] && Math.abs(nav.cy[p]-groundY)<3) cands.push(p);
    }
    if (!cands.length) cands.push(nav.comp.indexOf(nav.main));
    const pick = (score) => { let b = null, bs = -1e18; for (const p of cands) { const s = score(p); if (s > bs) { bs = s; b = p; } } return b; };
    const cx0 = (this.manifest.nav.bbox[0] + this.manifest.nav.bbox[3]) / 2, cz0 = (this.manifest.nav.bbox[2] + this.manifest.nav.bbox[5]) / 2;
    const dirs = [[1, 0, '东侧公路'], [-1, 0, '西侧铁路'], [0, 1, '南侧仓库'], [0, -1, '北侧检查站']];
    this.extracts = dirs.map(([dx, dz, name]) => { const p = pick(q => (nav.cx[q] - cx0) * dx + (nav.cz[q] - cz0) * dz); return { name, x: nav.cx[p], y: nav.cy[p], z: nav.cz[p], poly: p }; });
  }
}

// 离线端地图包清单 (maps_pc/index.json), 整个页面只读一次
let pcIndex = null;
function pcMapIndex(base) {
  const url = base.replace(/\/maps\/[^/]+\/?$/, '/maps_pc/index.json');
  return pcIndex ??= fetch(url).then(r => r.ok ? r.json() : null).catch(() => null);
}
function segDist(px, pz, ax, az, bx, bz) { const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz; const t = L2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / L2)) : 0; return Math.hypot(px - ax - dx * t, pz - az - dz * t); }
// 拉绳 (Mononen 的 Simple Stupid Funnel): P = [[左, 右], ...] 首尾为起点/终点 (左右相同), 返回走廊内最短折线的拐点 (不含起点)
function stringPull(P) {
  const tri = (a, b, c) => (c[0] - a[0]) * (b[2] - a[2]) - (b[0] - a[0]) * (c[2] - a[2]);
  const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-5 && Math.abs(a[2] - b[2]) < 1e-5;
  const left = (i) => [P[i][0], P[i][1], P[i][2]], right = (i) => [P[i][3], P[i][4], P[i][5]];
  const out = []; let apex = left(0), L = left(0), R = right(0), li = 0, ri = 0;
  for (let i = 1; i < P.length; i++) {
    const l = left(i), r = right(i);
    if (tri(apex, R, r) <= 0) {
      if (same(apex, R) || tri(apex, L, r) > 0) { R = r; ri = i; }
      else { out.push(L); apex = L; R = L; ri = li; i = li; continue; }   // 右边越过左边: 左端点是拐角
    }
    if (tri(apex, L, l) >= 0) {
      if (same(apex, L) || tri(apex, R, l) < 0) { L = l; li = i; }
      else { out.push(R); apex = R; L = R; li = ri; i = ri; continue; }
    }
  }
  const end = left(P.length - 1); if (!out.length || !same(out[out.length - 1], end)) out.push(end);
  return out;
}
class MinHeap {
  constructor() { this.a = []; } get size() { return this.a.length; }
  push(v, k) { const a = this.a; a.push([v, k]); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p][1] <= a[i][1]) break;[a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop() { const a = this.a; const top = a[0]; const last = a.pop(); if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && a[l][1] < a[m][1]) m = l; if (r < a.length && a[r][1] < a[m][1]) m = r; if (m === i) break;[a[m], a[i]] = [a[i], a[m]]; i = m; } } return top[0]; }
}
