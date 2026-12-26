// hideoutScene.js - 藏身处 3D 场景: PC 离线端 bunker_2.unity (level161), 由 tools/export_unity_scene.py 导出到 assets/hideout/scene/
//
// 对外接口 (藏身处会话的逻辑 / 2D 界面用, 两边不改对方文件):
//   const h = await enterHideout({ renderer, input, getLevel, getLighting, areaName, onInteract, onExit, onProgress })
//     getLevel(type) → 区域当前等级 (EAreaType 整数, 0 = 未建)      getLighting() → 1 没电 (蜡烛) / 2 发电机开 (台灯) / 3 照明升级 (日光灯)
//     onInteract(type) → 玩家在区域前按「交互」(开 2D 面板)       onExit() → 玩家点「返回」/ Esc
//   h.setLevel(type, level) / h.refresh()  等级变了 (也监听 window 的 'sdc:hideout-level' 事件, detail {type, level})
//   h.setLighting(k)  h.focusArea(type)  h.pause(bool) (2D 面板打开时停输入)  h.exit()  h.stats()
//
// 原版结构 (analysis/hideout/scene/REPORT.md): 根对象 NN_<名字> = 区域 (NN = EAreaType), 子对象 levelK = 第 K 级外观, 只显示当前等级;
// levelK/light_levels/<1light|2light|3light> 是按照明等级 (ELightingLevel) 切换的灯具和灯; STYLE / SceneContent 是地堡本体。
// 光照: 离线端是 Gamma 色彩空间 + 延迟渲染, 环境光强度 0, 全靠 1149 盏实时灯 —— 这里同样在 gamma 空间算 (贴图不做 sRGB 解码、输出不编码),
// 每 0.25 s 从可见的灯里挑离镜头最近的若干盏放进固定大小的灯池 (着色器不随灯数重编), 衰减照 Unity 内置管线 1/(1+25·(d/r)²)。
import { GYRO_GAIN } from './gyro.js';
import { MOBILE } from './platform.js';
import * as THREE from '../lib/three.module.js';
import { parseSMB } from './meshworld.js';
import { settings } from './settings.js';
import { screen } from './upscale.js';
import { actionMenu } from './actionMenu.js';
import { HideoutOverview } from './hideoutOverview.js';
import { HideoutExhibits, frameBoard, frameStand } from './hideoutExhibits.js';

const BASE = new URL('../assets/hideout/scene/', import.meta.url).href;

const POOL = MOBILE ? { point: 10, spot: 3 } : { point: 20, spot: 6 };
const ASTC_FMT = { '4x4': THREE.RGBA_ASTC_4x4_Format, '5x5': THREE.RGBA_ASTC_5x5_Format, '6x6': THREE.RGBA_ASTC_6x6_Format, '8x8': THREE.RGBA_ASTC_8x8_Format };
const EYE = 1.6, RADIUS = 0.3, HEIGHT = 1.75, STEP = 0.35, WALK = 2.8845, SPRINT = 4.5;   // 原版步行速度 (player.js GAIT.stand); 冲刺 4.5
const REACH = 6;   // 看向区域的射线目标多远内能交互 (米); 原版藏身处镜头点离区域 4–6 m
const EXPOSURE = 2.2;
const CELL = 8, SMALL = 0.6, SMALL_FAR = MOBILE ? 12 : 20, MID = 3, MID_FAR = MOBILE ? 22 : 35;   // 批次空间格 (米); 小 / 中等物件尺寸与剔除距离
const REPEAT = 8, MERGE_MAX_VERTS = 60000;   // 同格重复 ≥8 次的网格保留实例化; 太大的网格也不合并 (省内存)
// Unity 内置管线的点光 / 聚光衰减贴图: 1 / (1 + 25 x), x = (d / range)², 80% 之后线性降到 0
const LIGHTS_CHUNK = THREE.ShaderChunk.lights_pars_begin.replace(/float getDistanceAttenuation\([\s\S]*?\n}\n/,
  `float getDistanceAttenuation( const in float lightDistance, const in float cutoffDistance, const in float decayExponent ) {
\tfloat x = lightDistance * lightDistance / max( cutoffDistance * cutoffDistance, 1e-4 );
\treturn saturate( ( 1.0 - x ) * 5.0 ) / ( 1.0 + 25.0 * x );
}
`);
// ASTC 法线按 rrrg 压缩 (x 在 RGB, y 在 A), 回退图是普通 RGB 法线
const ASTC_NORMAL = 'vec4 hsN = texture2D( normalMap, vNormalMapUv ); vec3 mapN = vec3( hsN.r * 2.0 - 1.0, hsN.a * 2.0 - 1.0, 0.0 ); mapN.z = sqrt( max( 0.0, 1.0 - dot( mapN.xy, mapN.xy ) ) );';

export class HideoutScene {
  constructor(renderer) {
    this.renderer = renderer; this.scene = new THREE.Scene(); this.scene.background = new THREE.Color(0.005, 0.008, 0.015);
    this.camera = new THREE.PerspectiveCamera(65, innerWidth / innerHeight, 0.05, 200);
    this.astc = !!renderer.extensions.get('WEBGL_compressed_texture_astc');
    this.tex = new Map(); this.mats = new Map(); this.geos = new Map(); this.levels = {}; this.lighting = 2;
    this.pendingClones = new Map(); this.revision = 0;
    this.texLoading = 0; this.texDone = 0; this.drawStats = { calls: 0, tris: 0 }; this.small = [];
    this.pos = new THREE.Vector3(); this.yaw = 0; this.pitch = 0; this.vy = 0; this.grounded = true;
  }

  async load(onProgress) {
    const get = async (n, kind) => { const r = await fetch(BASE + n); if (!r.ok) throw new Error(`藏身处场景 ${n}: HTTP ${r.status}`); return kind === 'json' ? r.json() : r.arrayBuffer(); };
    onProgress?.('读取场景清单', 0.05); this.data = await get('scene.json', 'json');
    onProgress?.('读取网格', 0.15);
    const [geo, inst, col] = await Promise.all([get('geometry.bin'), get('instances.bin'), get('colliders.bin')]);
    this.geoBuf = geo; this.instMat = new Float32Array(inst);
    const d = this.data;
    this.groups = d.groups.map((name, i) => {
      const [a, k, v] = name.split(':');
      return { i, name, area: name === 'base' ? null : +a, level: k === undefined ? null : (k === 'default' ? 'default' : +k), variant: v ?? null, inst: [], obj: null, visible: false };
    });
    for (let k = 0; k < d.instances.count; k++) this.groups[d.instances.group[k]].inst.push(k);
    this.areas = d.areas;
    for (const t in this.areas) this.levels[t] = 1;
    this.collision = new Collision(col, this.groups);
    this.buildLights();
    // 原版环境光为 0, 但有 HDR 后处理 (眼睛适应 / 色调映射); 这里 ACES + 曝光 2.2 + 一点底光 (灯池换灯时远处不至于全黑), 按观感定的
    this.ambient = new THREE.HemisphereLight(0x8c96a0, 0x30302c, 0.12 * Math.PI);
    this.scene.add(this.ambient, this.camera);
    const sp = d.spawns?.[0]; this.pos.set(...(sp?.p || [0, 0, 0])); this.yaw = sp?.yaw || 0; this.pitch = 0;
    onProgress?.('构建场景', 0.3);
    this.refresh();
    return this;
  }

  // ---------- 状态 ----------
  setLevel(type, level) { this.levels[type] = level; if (+type === 24) this.levels[25] = level; this.refresh(); }
  setLighting(k) { if (this.lighting !== k) { this.lighting = k; this.refresh(); } }
  level(type) { const a = this.areas[type]; if (!a) return 0; const n = a.levels.length; return Math.max(0, Math.min(n - 1, Math.round(this.levels[type] ?? 0))); }
  groupVisible(g) {
    if (g.area === null) return true;
    if (g.level === 'default') return false;   // 22 号区域 (易碎墙) 的 level_defaul (地下室挡板 Stub_basement_room), 存档里是隐藏的
    if (g.level !== this.level(g.area)) return false;
    if (!g.variant) return true;
    const lit = this.areas[g.area].levels[g.level]?.lighting || {};
    return lit[String(this.lighting)] === g.variant;
  }
  refresh() {
    this.revision++;
    for (const g of this.groups) {
      const v = this.groupVisible(g); g.visible = v;
      if (v && !g.obj && g.inst.length) this.buildGroup(g);
      if (g.obj) g.obj.visible = v;
    }
    this.lightsDirty = true;
  }

  // ---------- 网格 / 材质 / 贴图 ----------
  geometry(mi) {
    let g = this.geos.get(mi); if (g) return g;
    const m = this.data.meshes[mi]; g = parseSMB(this.geoBuf.slice(m.off, m.off + m.len))[0];
    g.computeBoundingSphere(); this.geos.set(mi, g); return g;
  }
  texture(ti) {
    if (this.tex.has(ti)) return this.tex.get(ti);
    const t = this.data.textures[ti]; let tex = null;
    if (t?.file) {
      const url = BASE + 'tex/' + t.file;
      const done = () => {
        this.texLoading--; this.texDone++;
        for (const sync of this.pendingClones.get(ti) || []) sync();
        this.pendingClones.delete(ti);
      };
      if (this.astc) {
        tex = new THREE.CompressedTexture([], t.w, t.h, ASTC_FMT[t.block.join('x')] || THREE.RGBA_ASTC_6x6_Format, THREE.UnsignedByteType);
        tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; this.texLoading++;
        fetch(url + '.astc').then(r => r.arrayBuffer()).then(buf => {
          const dv = new DataView(buf), nm = dv.getUint16(6, true), mips = []; let o = 16;
          for (let i = 0; i < nm; i++) { const w = dv.getUint32(o, true), h = dv.getUint32(o + 4, true), sz = dv.getUint32(o + 8, true); o += 12; mips.push({ data: new Uint8Array(buf, o, sz), width: w, height: h }); o += sz; }
          tex.mipmaps = mips; tex.image = { width: mips[0].width, height: mips[0].height }; if (nm === 1) tex.minFilter = THREE.LinearFilter; tex.needsUpdate = true;
        }).catch(e => console.warn('hideout tex', t.file, e)).finally(done);
      } else {
        this.texLoading++;
        tex = new THREE.TextureLoader().load(url + '.' + (t.fallback || 'jpg'), done, undefined, done);
        tex.minFilter = THREE.LinearMipmapLinearFilter;
      }
      tex.flipY = false; tex.colorSpace = THREE.NoColorSpace;   // gamma 管线: 原值直接参与光照
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.anisotropy = MOBILE ? 2 : 4;
    }
    this.tex.set(ti, tex); return tex;
  }
  material(mi) {
    if (this.mats.has(mi)) return this.mats.get(mi);
    const m = this.data.materials[mi] || { mode: 'skip' };
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    mat.name = m.name || '';
    if (m.mode === 'skip') { mat.visible = false; this.mats.set(mi, mat); return mat; }
    if (mat.name === 'HideoutSky') this.sky = mat;
    if (m.color) mat.color.setRGB(m.color[0], m.color[1], m.color[2]);
    if (m.map != null) { mat.map = this.texture(m.map); if (m.uv && mat.map) { mat.map = mat.map.clone(); mat.map.version = 0; /* clone 会标成要上传, 图还没载完时 ASTC 一上传就抛错、整帧画不出来; 等 trackClone 同步后再传 */ mat.map.repeat.set(m.uv[0], m.uv[1]); mat.map.offset.set(m.uv[2], m.uv[3]); this.trackClone(m.map, mat.map); } }
    else if (!m.color) mat.color.setRGB(0.5, 0.5, 0.5);
    let astcNormal = false;
    if (m.normal != null) { mat.normalMap = this.texture(m.normal); astcNormal = this.astc; }
    if (m.emissive) { mat.emissive.setRGB(m.emissive[0], m.emissive[1], m.emissive[2]); if (m.emissiveMap != null) mat.emissiveMap = this.texture(m.emissiveMap); }
    if (m.mode === 'cutout') mat.alphaTest = m.cutoff ?? 0.5;
    if (m.mode === 'transparent') { mat.transparent = true; mat.opacity = m.opacity ?? 0.4; mat.depthWrite = false; }
    if (m.double) mat.side = THREE.DoubleSide;
    mat.onBeforeCompile = sh => {
      // 仅剖视时去掉顶板。用世界坐标而非实例原点，跨房间的大网格也能正确切开。
      // 祭祀圈在地堡外面的上层；沿北侧台阶放高剖面。局限于藏身处材质，不碰 renderer 全局裁剪。
      const vary = 'varying vec2 hsSection;\n';
      sh.vertexShader = vary + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
        hsSection = (vec4(mvPosition.xyz, 0.0) * viewMatrix).yz + cameraPosition.yz;`);
      sh.fragmentShader = vary + sh.fragmentShader.replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        if (isOrthographic && hsSection.x > 2.05 + clamp((-10.0 - hsSection.y) * 0.84, 0.0, 4.25)) discard;`);
      sh.fragmentShader = sh.fragmentShader.replace('#include <lights_pars_begin>', LIGHTS_CHUNK);
      if (astcNormal) sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_maps>', THREE.ShaderChunk.normal_fragment_maps.replace('vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;', ASTC_NORMAL));   // 这时片段还没展开, 要连 include 一起换 (直接换那一行不生效: iPhone 上法线全错, 墙和地一片片黑斑)
    };
    mat.customProgramCacheKey = () => 'hideout' + (astcNormal ? '-astcN' : '');
    this.mats.set(mi, mat); return mat;
  }
  trackClone(ti, clone) {   // UV 变体共用图像; 原图载完时变体也要标记更新
    const base = this.tex.get(ti); if (!base) return;
    const sync = () => { clone.mipmaps = base.mipmaps; clone.image = base.image; clone.minFilter = base.minFilter; clone.needsUpdate = true; };
    const ready = () => base.isCompressedTexture ? base.mipmaps?.length : base.image?.width;
    if (ready()) sync();
    else {
      if (!this.pendingClones.has(ti)) this.pendingClones.set(ti, []);
      this.pendingClones.get(ti).push(() => { if (ready()) sync(); });
    }
  }
  // 一组 (区域某一级 / 地堡本体) 的实例: 按 (网格, 材质组, 8 m 空间格) 合成 InstancedMesh; 小物件 (世界尺寸 < 0.6 m) 记下来做距离剔除
  buildGroup(g) {
    const d = this.data, by = new Map(), M = new THREE.Matrix4();
    for (const k of g.inst) {
      const o = k * 16, cx = Math.floor(this.instMat[o + 12] / CELL), cz = Math.floor(this.instMat[o + 14] / CELL);
      const key = `${d.instances.mesh[k]}|${d.instances.set[k]}|${cx}|${cz}`; if (!by.has(key)) by.set(key, []); by.get(key).push(k);
    }
    const obj = new THREE.Group(); obj.name = g.name;
    const merge = new Map();   // 「材质 | 空间格 | 小物件」→ 要预变换合并的 (实例, 网格, 子网格)
    for (const [key, list] of by) {
      const [mi, si, cx, cz] = key.split('|').map(Number);
      // 保留射击区靶面和吊架的独立变换。训练只用原有可见网格，不叠加第二套靶子，
      // 也不对合并后混进了旁边杂物的三角面做命中判断。
      if (g.area === 12 && g.level > 0 && /^(?:metal_target|Target_stand|Target_white|Shooting_range_(?:target|target_rails|popper_part_03))_LOD\d+$/i.test(d.meshes[mi].name)) {
        const mats = d.matsets[si].map(x => this.material(x));
        for (const k of list) {
          const part = new THREE.Mesh(this.geometry(mi), mats.length === 1 ? mats[0] : mats);
          part.name = d.meshes[mi].name; part.matrixAutoUpdate = false; part.matrix.fromArray(this.instMat, k * 16);
          obj.add(part); (g.rangeParts ??= []).push(part);
        }
        continue;
      }
      const bb = d.meshes[mi].bbox, diag = Math.hypot(bb[3] - bb[0], bb[4] - bb[1], bb[5] - bb[2]);
      let scale = 0; for (const k of list) { M.fromArray(this.instMat, k * 16); scale = Math.max(scale, M.getMaxScaleOnAxis()); }
      const size = diag * scale, small = size < SMALL ? 1 : size < MID ? 2 : 0;   // 1 小物件 / 2 中等 / 0 不剔除
      // 同一格里重复很多次的 (墙板、瓶子、子弹) 保留实例化; 其余按材质合并, 绘制次数按「材质 × 格」算
      if (list.length < REPEAT && d.meshes[mi].nv * list.length <= MERGE_MAX_VERTS) {
        const geo = this.geometry(mi), secs = geo.groups.length ? geo.groups : [{ start: 0, count: geo.index.count, materialIndex: 0 }];
        for (const s of secs) {
          const mat = d.matsets[si][s.materialIndex] ?? -1; if (mat < 0 || this.data.materials[mat]?.mode === 'skip') continue;
          const mk = `${mat}|${cx}|${cz}|${small}`; if (!merge.has(mk)) merge.set(mk, []);
          for (const k of list) merge.get(mk).push([k, mi, s.start, s.count]);
        }
        continue;
      }
      const mats = d.matsets[si].map(x => this.material(x));
      const im = new THREE.InstancedMesh(this.geometry(mi), mats.length === 1 ? mats[0] : mats, list.length);
      list.forEach((k, j) => { M.fromArray(this.instMat, k * 16); im.setMatrixAt(j, M); });
      im.instanceMatrix.needsUpdate = true; im.computeBoundingSphere(); im.name = d.meshes[mi].name;
      if (small) { im.userData.far = small === 1 ? SMALL_FAR : MID_FAR; this.small.push(im); }
      obj.add(im);
    }
    for (const [mk, parts] of merge) {
      const [mat, , , small] = mk.split('|').map(Number);
      const mesh = new THREE.Mesh(this.mergeParts(parts), this.material(mat)); mesh.name = 'merged:' + (this.data.materials[mat]?.name || mat);
      mesh.geometry.computeBoundingSphere(); mesh.matrixAutoUpdate = false;
      if (small) { mesh.userData.far = small === 1 ? SMALL_FAR : MID_FAR; this.small.push(mesh); }
      obj.add(mesh);
    }
    g.obj = obj; this.scene.add(obj);
  }
  // 把若干 (实例矩阵 × 网格的一段索引) 预变换成一个网格: 位置 f32、法线 i8x4 (法线矩阵变换后重新量化)、UV 半精度原样拷
  mergeParts(parts) {
    let nv = 0, ni = 0; const remaps = [];
    for (const [, mi, start, count] of parts) {
      const idx = this.geometry(mi).index.array, map = new Map();
      for (let i = start; i < start + count; i++) if (!map.has(idx[i])) map.set(idx[i], nv + map.size);
      remaps.push(map); nv += map.size; ni += count;
    }
    const pos = new Float32Array(nv * 3), nrm = new Int8Array(nv * 4), uv = new Uint16Array(nv * 2), index = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
    const M = new THREE.Matrix4(), N = new THREE.Matrix3(), v = new THREE.Vector3(); let io = 0;
    parts.forEach(([k, mi, start, count], pi) => {
      const g = this.geometry(mi), P = g.attributes.position.array, Nn = g.attributes.normal.array, U = g.attributes.uv.array, idx = g.index.array, map = remaps[pi];
      M.fromArray(this.instMat, k * 16); N.getNormalMatrix(M);
      for (const [src, dst] of map) {
        v.set(P[src * 3], P[src * 3 + 1], P[src * 3 + 2]).applyMatrix4(M); pos[dst * 3] = v.x; pos[dst * 3 + 1] = v.y; pos[dst * 3 + 2] = v.z;
        v.set(Nn[src * 4] / 127, Nn[src * 4 + 1] / 127, Nn[src * 4 + 2] / 127).applyMatrix3(N).normalize();
        nrm[dst * 4] = Math.round(v.x * 127); nrm[dst * 4 + 1] = Math.round(v.y * 127); nrm[dst * 4 + 2] = Math.round(v.z * 127);
        uv[dst * 2] = U[src * 2]; uv[dst * 2 + 1] = U[src * 2 + 1];
      }
      for (let i = start; i < start + count; i++) index[io++] = map.get(idx[i]);
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 4, true));
    geo.setAttribute('uv', new THREE.Float16BufferAttribute(uv, 2)); geo.setIndex(new THREE.BufferAttribute(index, 1));
    return geo;
  }

  // ---------- 灯光 ----------
  buildLights() {
    this.lightList = this.data.lights.map((l, i) => ({ i, g: this.groups[l.g], spot: l.t === 'spot', on: l.on, p: new THREE.Vector3(...l.p), d: l.d ? new THREE.Vector3(...l.d) : null,
      c: new THREE.Color(l.c[0], l.c[1], l.c[2]), I: l.i * Math.PI, r: Math.max(0.05, l.r), a: l.a, ai: l.ai }));
    // Unity: 漫反射 = 反照率 × 灯色 × 强度 × 衰减 × N·L; Three 的 Lambert 带 1/π → 强度 ×π
    const mk = spot => { const L = spot ? new THREE.SpotLight(0xffffff, 0, 1, 1, 0.4, 2) : new THREE.PointLight(0xffffff, 0, 1, 2); if (spot) this.scene.add(L.target); this.scene.add(L); return L; };
    this.pool = { point: Array.from({ length: POOL.point }, () => mk(false)), spot: Array.from({ length: POOL.spot }, () => mk(true)) };
    this.lightT = 0; this.lightsDirty = true;
  }
  updateLights(dt, overview = null) {
    this.lightT -= dt; if (this.lightT > 0 && !this.lightsDirty) return; this.lightT = 0.25; this.lightsDirty = false;
    const eye = overview?.focus || this.camera.position, fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const cand = { point: [], spot: [] };
    for (const l of this.lightList) {
      if (!l.on || !l.g.visible || l.I <= 0) continue;
      const v = l.p.clone().sub(eye), dist = v.length(), edge = Math.max(0, dist - l.r);
      if (edge > 22) continue;
      const behind = dist > l.r + 1 && v.dot(fwd) < -0.3 * dist ? 6 : 0;   // 身后的灯排后面
      const weight = overview ? edge * .12 * overview.zoom - Math.min(6, l.I * l.r * .05) : edge + behind - Math.min(2, l.I * l.r * 0.02);
      cand[l.spot ? 'spot' : 'point'].push([weight, l]);
    }
    let used = 0;
    for (const kind of ['point', 'spot']) {
      let list = cand[kind].sort((a, b) => a[0] - b[0]);
      if (overview) { // 俯视要同时照亮好几个房间，先按格取灯
        const cells = new Set(), rest = [];
        list = list.filter(pair => {
          const p = pair[1].p, cell = Math.floor(p.x / 4) * 1000 + Math.floor(p.z / 4);
          if (cells.has(cell)) { rest.push(pair); return false; }
          cells.add(cell); return true;
        }).concat(rest);
      }
      const pool = this.pool[kind];
      pool.forEach((L, j) => {
        const l = list[j]?.[1];
        if (!l) { L.intensity = 0; L.visible = true; return; }
        used++;
        L.position.copy(l.p); L.color.copy(l.c); L.intensity = l.I; L.distance = l.r;
        if (kind === 'spot') { L.angle = THREE.MathUtils.degToRad(Math.min(170, l.a) / 2); L.penumbra = l.ai > 0 ? Math.max(0.05, 1 - l.ai / l.a) : 0.45; L.target.position.copy(l.p).add(l.d); L.target.updateMatrixWorld(); }
      });
    }
    this.lightsUsed = used;
  }

  // ---------- 走动 ----------
  step(dt, move, look) {
    this.yaw -= look.x; this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch - look.y * (settings.invert ? -1 : 1)));
    const sp = (move.sprint && move.z > 0.3 ? SPRINT : WALK);
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    const vx = (move.x * c - move.z * s) * sp, vz = (-move.x * s - move.z * c) * sp;
    const n = Math.max(1, Math.ceil(Math.hypot(vx, vz) * dt / 0.12));   // 一次最多走 12 cm, 防穿墙
    for (let i = 0; i < n; i++) {
      this.pos.x += vx * dt / n; this.pos.z += vz * dt / n;
      this.collision.push(this.pos, RADIUS, HEIGHT, STEP);
    }
    // 地面: 从台阶高度往下找可走面; 找不到就下落
    const floor = this.collision.floor(this.pos.x, this.pos.z, this.pos.y + STEP, this.pos.y - (this.grounded ? 0.6 : 0.05) + Math.min(0, this.vy * dt));
    if (floor !== null && floor >= this.pos.y + Math.min(0, this.vy * dt) - 0.6) { this.pos.y = floor; this.vy = 0; this.grounded = true; }
    else { this.vy = Math.max(-20, this.vy - 9.81 * dt); this.pos.y += this.vy * dt; this.grounded = false; if (this.pos.y < -30) this.respawn(); }
  }
  respawn() { const sp = this.data.spawns?.[0]; this.pos.set(...(sp?.p || [0, 0, 0])); this.vy = 0; }
  placeCamera() {
    this.camera.position.set(this.pos.x, this.pos.y + EYE, this.pos.z);
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.updateMatrixWorld();
  }

  // ---------- 交互 ----------
  // 看向某个区域当前等级的射线盒 (原版 layer 22 *_raycast_collider) 或 站在区域触发盒 (layer 13 *_collider) 里 → 这个区域
  pick() {
    const o = this.camera.position, dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    let best = null, bestT = REACH;
    for (const t in this.areas) for (const b of this.areas[t].targets || []) {
      if (!this.groups[b.g].visible) continue;
      const hit = rayBox(o, dir, b); if (hit !== null && hit < bestT) { bestT = hit; best = +t; }
    }
    if (best !== null) return best;
    const feet = new THREE.Vector3(this.pos.x, this.pos.y + 0.9, this.pos.z);
    for (const t in this.areas) for (const b of this.areas[t].triggers || []) {
      if (!this.groups[b.g].visible) continue;
      if (inBox(feet, b)) { const hit = rayBox(o, dir, b, 4); if (hit !== null) return +t; }
    }
    return null;
  }
  // 定位到区域: 站到原版藏身处镜头 (VCamera_<区域>) 脚下, 看向区域点; 镜头下面没有可走面时退到区域点前 1.6 m
  focusArea(type) {
    const a = this.areas[type]; if (!a?.point) return;
    const p = new THREE.Vector3(...a.point);
    let placed = false;
    if (a.camera) {
      const c = new THREE.Vector3(...a.camera.p), f = this.collision.floor(c.x, c.z, c.y, c.y - 4);
      if (f !== null) { this.pos.set(c.x, f, c.z); placed = true; }
    }
    if (!placed) {
      const from = new THREE.Vector3(this.pos.x, p.y, this.pos.z).sub(p); from.y = 0; if (from.lengthSq() < 0.01) from.set(0, 0, 1);
      from.normalize().multiplyScalar(1.6); const t = p.clone().add(from);
      const f = this.collision.floor(t.x, t.z, p.y + 0.5, p.y - 3);
      if (f !== null) this.pos.set(t.x, f, t.z);
      else if (a.camera) { const c = a.camera.p; this.pos.set(c[0], c[1] - EYE, c[2]); }   // 区域所在房间还没打通 (如易碎墙后的装备架): 视点放在原版镜头上
      else this.pos.set(t.x, p.y, t.z);
    }
    this.collision.push(this.pos, RADIUS, HEIGHT, STEP);
    const dx = p.x - this.pos.x, dz = p.z - this.pos.z;
    this.yaw = Math.atan2(-dx, -dz); this.pitch = Math.max(-0.8, Math.min(0.5, Math.atan2(p.y - (this.pos.y + EYE), Math.hypot(dx, dz)))); this.vy = 0;
    this.lightsDirty = true;
  }

  // 详情镜头不搬动玩家；右侧详情占去一部分屏幕，移轴，不拉伸视野。
  showcase(type, w, h, stand) {
    const a = this.areas[type], c = a?.camera;
    if (!c) { this.placeCamera(); return; }
    const cam = this.camera;
    cam.position.fromArray(c.p);
    cam.lookAt(new THREE.Vector3(...c.d).add(cam.position));
    const panel = Math.min(w / 1920, h / 1080) * (h < 551 ? 1280 : 950);
    cam.setViewOffset(w, h, panel * .47, h * .04, w, h);
    if (type === 24 || type === 25) frameBoard(cam, this.levels[24], w, h, panel);
    if (type === 26) frameStand(cam, this.levels[26], stand);
    cam.updateMatrixWorld();
  }
  render(overview = null, detail = false, training = false) {
    const r = this.renderer, eye = overview?.focus || this.camera.position;
    // 详情/训练相机模拟室内适应，断电时仍看得清架子和远处靶面，不打开未通电的灯。
    this.ambient.intensity = (training ? 1.12 : overview ? .62 : detail ? .63 : .12) * Math.PI;
    if (this.sky) this.sky.visible = !overview;   // 环绕地堡的遮罩壳只用于室内镜头
    for (const im of this.small) { const s = im.boundingSphere || im.geometry.boundingSphere; im.visible = s.center.distanceTo(eye) - s.radius < im.userData.far; }   // 合并网格已在世界坐标
    r.render(this.scene, overview?.camera || this.camera);
    this.drawStats = { calls: r.info.render.calls, tris: r.info.render.triangles };
  }
  dispose() {
    this.pendingClones.clear();
    this.scene.traverse(o => { o.geometry?.dispose(); if (o.isInstancedMesh) o.dispose(); for (const m of [].concat(o.material || [])) { m.map?.dispose(); m.dispose(); } });   // 合并出来的网格、复制的贴图不在下面几个表里
    for (const g of this.geos.values()) g.dispose();
    for (const m of this.mats.values()) m.dispose();
    for (const t of this.tex.values()) t?.dispose();
    this.scene.clear();
  }
}

// ---------- 碰撞 (原版挡玩家层的碰撞体三角形, 按组显隐; 1 m 网格) ----------
class Collision {
  constructor(buf, groups) {
    const dv = new DataView(buf), n = dv.getUint32(8, true);
    this.tri = new Float32Array(buf, 12, n * 9); this.grp = new Uint16Array(buf.slice(12 + n * 36, 12 + n * 36 + n * 2)); this.groups = groups; this.n = n;
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity; const T = this.tri;
    for (let i = 0; i < n * 9; i += 3) { x0 = Math.min(x0, T[i]); x1 = Math.max(x1, T[i]); z0 = Math.min(z0, T[i + 2]); z1 = Math.max(z1, T[i + 2]); }
    this.x0 = Math.floor(x0) - 1; this.z0 = Math.floor(z0) - 1; this.nx = Math.ceil(x1 - this.x0) + 2; this.nz = Math.ceil(z1 - this.z0) + 2;
    const cells = Array.from({ length: this.nx * this.nz }, () => []);
    for (let t = 0; t < n; t++) {
      const o = t * 9, ax = Math.min(T[o], T[o + 3], T[o + 6]), bx = Math.max(T[o], T[o + 3], T[o + 6]), az = Math.min(T[o + 2], T[o + 5], T[o + 8]), bz = Math.max(T[o + 2], T[o + 5], T[o + 8]);
      for (let cx = Math.floor(ax - this.x0); cx <= Math.floor(bx - this.x0); cx++) for (let cz = Math.floor(az - this.z0); cz <= Math.floor(bz - this.z0); cz++) cells[cz * this.nx + cx].push(t);
    }
    this.cells = cells.map(c => Int32Array.from(c)); this.stamp = new Uint32Array(n); this.frame = 0;
  }
  query(x, z, r, fn) {
    this.frame++; const f = this.frame;
    for (let cx = Math.floor(x - r - this.x0); cx <= Math.floor(x + r - this.x0); cx++) for (let cz = Math.floor(z - r - this.z0); cz <= Math.floor(z + r - this.z0); cz++) {
      if (cx < 0 || cz < 0 || cx >= this.nx || cz >= this.nz) continue;
      for (const t of this.cells[cz * this.nx + cx]) { if (this.stamp[t] === f) continue; this.stamp[t] = f; if (this.groups[this.grp[t]].visible) fn(t); }
    }
  }
  // 三个球 (脚上方台阶高度 / 腰 / 头) 推出墙面, 只推水平分量 (地面交给 floor)
  push(p, r, h, step) {
    const T = this.tri, c = new THREE.Vector3(), q = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3();
    const ys = [step + r, Math.max(step + r, h / 2), h - r];
    for (let it = 0; it < 3; it++) {
      let moved = false;
      for (const y of ys) {
        c.set(p.x, p.y + y, p.z);
        this.query(p.x, p.z, r + 0.05, t => {
          const o = t * 9; a.set(T[o], T[o + 1], T[o + 2]); b.set(T[o + 3], T[o + 4], T[o + 5]); d.set(T[o + 6], T[o + 7], T[o + 8]);
          closestOnTri(c, a, b, d, q);
          const dx = c.x - q.x, dy = c.y - q.y, dz = c.z - q.z, dd = dx * dx + dy * dy + dz * dz;
          if (dd >= r * r) return;
          const hl = Math.hypot(dx, dz); if (hl < 1e-5) return;   // 正上 / 正下方的面 (地板 / 顶) 不水平推
          const len = Math.sqrt(dd), push = (r - len) * (hl / len);
          p.x += dx / hl * push; p.z += dz / hl * push; c.x = p.x; c.z = p.z; moved = true;
        });
      }
      if (!moved) break;
    }
  }
  // (x, z) 处 [lo, hi] 之间最高的可走面 (法线 y > 0.5)
  floor(x, z, hi, lo) {
    const T = this.tri; let best = null;
    this.query(x, z, 0.01, t => {
      const o = t * 9;
      const ax = T[o], ay = T[o + 1], az = T[o + 2], bx = T[o + 3], by = T[o + 4], bz = T[o + 5], cx = T[o + 6], cy = T[o + 7], cz = T[o + 8];
      const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, nl = Math.hypot(nx, ny, nz);
      if (nl < 1e-9 || Math.abs(ny) / nl < 0.5) return;
      // 重心坐标 (XZ 平面投影)
      const det = ux * vz - uz * vx; if (Math.abs(det) < 1e-12) return;
      const px = x - ax, pz = z - az, s = (px * vz - pz * vx) / det, w = (ux * pz - uz * px) / det;
      if (s < -1e-4 || w < -1e-4 || s + w > 1 + 1e-4) return;
      const y = ay + s * uy + w * vy;
      if (y <= hi && y >= lo && (best === null || y > best)) best = y;
    });
    return best;
  }
}
function closestOnTri(p, a, b, c, out) {
  // Ericson, Real-Time Collision Detection 5.1.5
  const ab = b.clone().sub(a), ac = c.clone().sub(a), ap = p.clone().sub(a);
  const d1 = ab.dot(ap), d2 = ac.dot(ap); if (d1 <= 0 && d2 <= 0) return out.copy(a);
  const bp = p.clone().sub(b), d3 = ab.dot(bp), d4 = ac.dot(bp); if (d3 >= 0 && d4 <= d3) return out.copy(b);
  const vc = d1 * d4 - d3 * d2; if (vc <= 0 && d1 >= 0 && d3 <= 0) return out.copy(a).addScaledVector(ab, d1 / (d1 - d3));
  const cp = p.clone().sub(c), d5 = ab.dot(cp), d6 = ac.dot(cp); if (d6 >= 0 && d5 <= d6) return out.copy(c);
  const vb = d5 * d2 - d1 * d6; if (vb <= 0 && d2 >= 0 && d6 <= 0) return out.copy(a).addScaledVector(ac, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4; if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return out.copy(b).addScaledVector(c.clone().sub(b), (d4 - d3) / ((d4 - d3) + (d5 - d6)));
  const den = 1 / (va + vb + vc); return out.copy(a).addScaledVector(ab, vb * den).addScaledVector(ac, vc * den);
}
const _o = new THREE.Vector3(), _d = new THREE.Vector3();
function boxLocal(b) { if (!b.inv) { b.inv = new THREE.Matrix4().fromArray(b.m).invert(); } return b.inv; }
// 射线 (单位方向) 与有向盒: 起点和 (起点 + 方向) 都换到盒子局部坐标, 局部方向不归一化 → 参数 t 仍是世界距离
function rayBox(o, dir, b, maxT = Infinity) {
  const inv = boxLocal(b), lo = _o.copy(o).applyMatrix4(inv), ld = _d.copy(o).add(dir).applyMatrix4(inv).sub(lo);
  let t0 = 0, t1 = Infinity;
  for (let i = 0; i < 3; i++) {
    const ax = 'xyz'[i], h = b.h[i], oo = lo[ax], dd = ld[ax];
    if (Math.abs(dd) < 1e-9) { if (Math.abs(oo) > h) return null; continue; }
    let ta = (-h - oo) / dd, tb = (h - oo) / dd; if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb); if (t0 > t1) return null;
  }
  return t0 <= maxT ? t0 : null;
}
function inBox(p, b) { _o.copy(p).applyMatrix4(boxLocal(b)); return Math.abs(_o.x) <= b.h[0] && Math.abs(_o.y) <= b.h[1] && Math.abs(_o.z) <= b.h[2]; }

// ---------- 进入 / 退出 ----------
let active = null;
// 开局载图之前 (main.js loadMap) 整个放掉: 贴图加网格一份 110–335 MB, 不放就一直叠在战局上面。下次进藏身处重新载几秒
export function dropHideout() { if (active || !enterHideout.cache) return; enterHideout.cache.dispose(); enterHideout.cache = null; }
export async function enterHideout(opts) {
  if (active) return active.handle;
  const { renderer, input } = opts;
  const hs = opts.scene || (enterHideout.cache ??= new HideoutScene(renderer));
  if (!hs.data) await hs.load(opts.onProgress);
  const read = () => { for (const t in hs.areas) hs.levels[t] = opts.getLevel ? opts.getLevel(+t === 25 ? 24 : +t) ?? 0 : (hs.levels[t] ?? 1); if (opts.getLighting) hs.lighting = opts.getLighting() ?? 2; hs.refresh(); };
  read();
  // 安卓首次进入时 ASTC 可能只到了一小部分，空纹理会把地板、墙体画黑。
  // 保持原加载屏至首批纹理就绪。慢请求超时后仍沿用 texDone 增量重绘。
  if (opts.profile && opts.onProgress && hs.texLoading > 0) {
    const total = hs.texDone + hs.texLoading, start = performance.now();
    let last = -1, changed = start;
    while (hs.texLoading > 0) {
      const now = performance.now();
      if (last !== hs.texDone) {
        last = hs.texDone; changed = now;
        opts.onProgress('载入藏身处贴图 ' + last + '/' + total, .35 + .63 * last / total);
      }
      // 仍有进度时给冷启动留出时间，个别请求挂起时提前进入可操作画面。
      if (now - start >= 12000 || now - changed >= 3000) break;
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    opts.onProgress('准备视角', .99);
  }
  // 渲染器状态: gamma 管线 (输出不编码), 退出时还原
  const saved = { cs: renderer.outputColorSpace, tm: renderer.toneMapping, te: renderer.toneMappingExposure, sh: renderer.shadowMap.enabled, ac: renderer.autoClear };
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = EXPOSURE; renderer.shadowMap.enabled = false;
  const ui = overlay(opts); let paused = false, raf = 0, last = performance.now(), prompt = null, fps = 60, frames = 0, fpsT = 0, cpuMs = 0;
  const overview = opts.profile && opts.areaName ? new HideoutOverview(hs.areas, opts.areaName) : null;
  const hud = document.getElementById('hud'), size = new THREE.Vector2();
  let bird = !!overview, panel = null, rendered = '', range = null, stand = 0;
  const invalidate = () => { rendered = ''; hs.lightsDirty = true; };
  const displays = opts.profile && opts.items ? new HideoutExhibits(hs,opts,invalidate) : null;
  const resetInput = () => {
    const walk = !paused && !bird;
    input?.setEnabled(walk, !bird);
    hud?.classList.toggle('show', walk); hud?.classList.toggle('hs-mode', walk);
    ui.root.classList.toggle('paused', !walk);
    if (!walk) { prompt = null; ui.prompt(null); }
    invalidate();
  };
  overview?.resize(innerWidth, innerHeight);
  resetInput();
  addEventListener('resize', invalidate);
  document.addEventListener('visibilitychange', invalidate);
  renderer.domElement.addEventListener('webglcontextrestored', invalidate);
  // 性能读数默认不显示 (和藏身处叠层右上的返回键挨着); 调试: localStorage.sdc_hsperf = 1, 或 handle.stats()
  if (localStorage.getItem('sdc_hsperf')) document.getElementById('hud')?.classList.add('hs-perf');
  const onLevel = e => { const { type, level } = e.detail || {}; if (type != null) hs.setLevel(type, level); };
  addEventListener('sdc:hideout-level', onLevel);
  const frame = now => {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000)); last = now;
    const w = innerWidth, h = innerHeight;
    if (!w || !h) return;
    renderer.getSize(size);
    if (size.x !== w || size.y !== h) { renderer.setSize(w, h); invalidate(); }
    overview?.resize(w, h);
    // 俯视与详情里没有走动，贴图、光照、等级、相机不变则保持上一帧。
    // 不把停绘时长作为战局动态分辨率的慢帧。
    const plan = bird && panel === null && !range ? overview : null;
    if (displays) displays.root.visible = !plan && !range;
    range?.step(now);
    if (bird || paused) {
      const key = [w, h, panel, plan?.revision, hs.revision, hs.texDone, range?.revision].join('/');
      if (rendered === key) return;
      rendered = key; hs.lightsDirty = true;
    }
    if (hs.camera.aspect !== w / h) { hs.camera.aspect = w / h; hs.camera.updateProjectionMatrix(); }
    const t0 = performance.now();
    if (!bird && !paused && input) {
      const p = input.poll(), tilt = settings.gyro === 2 ? settings.gyroSensitivity / 100 * GYRO_GAIN : 0;   // poll 先按键位更新 mx / mz
      hs.step(dt, { x: input.mx, z: input.mz, sprint: input.sprint }, { x: p.lookX + p.headX + p.gyroX * tilt * (settings.gyroInvertX ? -1 : 1), y: p.lookY + p.headY + p.gyroY * tilt * settings.gyroV / 100 * (settings.gyroInvert === settings.invert ? 1 : -1) });
      for (const a of p.actions) {
        if (a.startsWith('interact') && prompt !== null) opts.onInteract?.(prompt);
        else if (a === 'esc') { handle.exit(); return; }
      }
    }
    if (range) range.place();
    else if (bird && panel !== null) hs.showcase(panel, w, h, stand);
    else if (!bird) { if (hs.camera.view?.enabled) hs.camera.clearViewOffset(); hs.placeCamera(); }
    hs.updateLights(dt, plan);
    if (!bird && !paused) {
      prompt = hs.pick();
      if (prompt === 25) prompt = 24;
      if (prompt != null && opts.areaName && !opts.areaName(prompt)) prompt = null;
      ui.prompt(prompt, prompt === null ? '' : (opts.areaName?.(prompt) || hs.areas[prompt]?.name || `区域 ${prompt}`));
    }
    if (bird || paused) hs.render(plan, panel !== null || paused, !!range);
    else { screen.begin(renderer); try { hs.render(); } finally { screen.end(renderer); } }
    cpuMs = cpuMs * 0.9 + (performance.now() - t0) * 0.1; frames++; fpsT += dt;
    if (fpsT >= 0.5) { fps = frames / fpsT; frames = 0; fpsT = 0; ui.perf(`FPS ${fps.toFixed(0)} · ${hs.drawStats.calls} 次绘制 · ${(hs.drawStats.tris / 1e3).toFixed(0)}k 面 · 灯 ${hs.lightsUsed}`); }
  };
  raf = requestAnimationFrame(frame);
  const handle = {
    scene: hs,
    audio: opts.audio,
    startRange(controller) {
      if (!paused || range || active?.handle !== handle) return null;
      range = controller; invalidate();
      return () => {
        if (range !== controller) return;
        range = null; controller.restore(); invalidate();
      };
    },
    setLevel: (t, l) => hs.setLevel(t, l), setLighting: k => hs.setLighting(k), refresh: read,
    overview, get bird() { return bird; },
    setBird(v) { if (!overview || paused) return; bird = !!v; if(!bird)displays?.walk(); resetInput(); },
    syncExhibits(type,i) {
      if(type===26 && i!==stand){stand=i;invalidate();}
      displays?.sync(type);
    },
    focusArea(t) {
      if (bird) { panel = t; invalidate(); }
      else hs.focusArea(t);
    },
    pause(v) { paused = !!v; if (!paused) panel = null; resetInput(); },
    stats: () => ({ fps, cpuMs, ...hs.drawStats, lights: hs.lightsUsed, textures: hs.tex.size, texLoading: hs.texLoading, programs: renderer.info.programs?.length, geometries: renderer.info.memory.geometries, texturesGPU: renderer.info.memory.textures }),
    exit() {
      if (active?.handle !== handle) return;
      range?.restore(); range = null;
      displays?.dispose();
      cancelAnimationFrame(raf); removeEventListener('sdc:hideout-level', onLevel); ui.root.remove(); active = null;
      removeEventListener('resize', invalidate); document.removeEventListener('visibilitychange', invalidate);
      renderer.domElement.removeEventListener('webglcontextrestored', invalidate);
      hs.camera.clearViewOffset();
      if (overview) overview.onChange = null;
      document.getElementById('hud')?.classList.remove('show', 'hs-mode', 'hs-perf'); actionMenu.show(null);
      input?.setEnabled(false);
      Object.assign(renderer, { outputColorSpace: saved.cs, toneMapping: saved.tm, toneMappingExposure: saved.te, autoClear: saved.ac }); renderer.shadowMap.enabled = saved.sh;
      opts.onExit?.();
    },
  };
  active = { handle };
  return handle;
}

function overlay(opts) {
  if (!document.getElementById('hs-style')) {
    const s = document.createElement('style'); s.id = 'hs-style';
    s.textContent = `
#hud.hs-mode #battle-zone>:not(#stick,#prompt,#mouse-help,#telemetry){display:none!important}
#hud.hs-mode #telemetry{display:none}
#hud.hs-mode.hs-perf #telemetry{display:flex;top:64px}
#hud.hs-mode.hs-perf #telemetry>:not(#perf){display:none}
#hud.hs-mode #mouse-help{left:50%;right:auto;top:68px;bottom:auto;transform:translateX(-50%);max-width:none;border-right:0;border-bottom:2px solid var(--accent)}
#hud.hs-mode #mouse-help>div,#hud.hs-mode #mouse-help[data-state=locked]{display:none}
#hud.hs-mode.acting~#hs-ui .hs-dot{opacity:0}
#hs-ui{position:fixed;inset:0;z-index:11;pointer-events:none;font:14px/1.4 system-ui,sans-serif;color:#e9ecdf;text-shadow:0 1px 3px #000}
#hs-ui .hs-back{position:absolute;left:max(14px,var(--safe-l,0px));top:max(12px,var(--safe-t,0px));pointer-events:auto;min-width:0;padding:8px 16px;border:1px solid #c5c9b855;background:#0c1316cc;color:inherit;font:600 14px system-ui;letter-spacing:.06em}
#hs-ui .hs-dot{position:absolute;left:50%;top:50%;width:4px;height:4px;margin:-2px;border-radius:50%;background:#e9ecdfcc;box-shadow:0 0 2px #000}
#hs-ui.paused .hs-dot{display:none}`;
    document.head.append(s);
  }
  const root = document.createElement('div'); root.id = 'hs-ui';
  const dot = document.createElement('i'); dot.className = 'hs-dot';
  root.append(dot);
  if (opts.backButton !== false) {   // 藏身处 2D 叠层有原版 BackButton 时不画自己的 (会和左上角标题重叠)
    const back = document.createElement('button'); back.className = 'hs-back'; back.textContent = '返回'; back.id = 'hs-back';
    back.onclick = () => active?.handle.exit(); root.prepend(back);
  }
  document.body.append(root);
  return {
    root,
    prompt(type, name) {
      actionMenu.show(type === null ? null : { ref: type, options: [{ id: 'open', label: '打开' }], pick: 0, name });   // 和战局同一套交互菜单
    },
    perf(text) { const p = document.getElementById('perf'); if (p) p.textContent = text; },
  };
}
