// primer.js - 人机和地上的东西第一次露面之前, 把贴图、网格、着色器一点一点先备好。以前是第一次画到时整套一起传, 那一帧一两百毫秒
//   人机: 从刷出来到备好之前, 不画也不动 (看不见的人不能先开枪), 备好那一刻一起恢复; 开局就在场的在部署界面里备完 (warm)
//   网格以前没管: Three 一把人放进视锥 (隔着墙也算) 就整份传, 转个身十几个人一两百份网格挤在一两帧 (2026-12-23 iPad: 新几何 54 + 89 + 30 + 13)
//   将要刷的人: 外观先抽好排队、枪先载好 (botstock.js), 到点直接用
import * as THREE from '../lib/three.module.js';
import { budget } from './framebudget.js';
import { seg } from './perfseg.js';
import { screen } from './upscale.js';
import { targetSig } from './fxwarm.js';   // 画到哪种目标: 和开火特效的热身同一个判断
import { BotStock } from './botstock.js';
const SLOTS = ['map', 'normalMap', 'emissiveMap', 'alphaMap', 'specularMap', 'aoMap'], ready = (t) => t.isCompressedTexture || t.isDataTexture ? !!t.mipmaps?.[0]?.data || !!t.image?.data : !!(t.image?.complete ?? t.image?.width);
const WAIT = 6000, SHOW = 1, LOD_AT = [24, 62];   // 最多等几毫秒; 一帧最多放几个人出来; 走到这么近 (米) 就先传更细那级网格 (characters.js 在 14 / 38 米换)
const texBytes = (t) => { const m = t.image || {}; return t.isDataTexture ? t.image.data?.byteLength || 0 : (m.width || 256) * (m.height || 256) * (t.isCompressedTexture ? 1 : 4); };
const geoBytes = (g) => { let n = g.index?.array.byteLength || 0; for (const k in g.attributes) n += g.attributes[k].array?.byteLength || 0; return n; };
const held = function () { this.px = this.x; this.pz = this.z; };   // 没备好的人: 站着, 不想事
const idle = () => {};

export class Primer {
  constructor(renderer, raid = null) { this.r = renderer; this.raid = raid; this.done = new WeakSet(); this.mats = new WeakMap(); this.jobs = []; this.t = 0; this.seen = new WeakSet(); this.sig = null; this.stats = { textures: 0, geometries: 0, materials: 0, bots: 0, late: 0, maxMs: 0 }; this.stock = raid?.chars ? new BotStock(raid, this) : null; }
  // 一个东西要备的: 贴图 (含骨骼矩阵那张小贴图)、网格 (现在这一级)、材质
  units(root) {
    const out = [], once = (o, kind, x) => { if (o && !this.done.has(o)) { this.done.add(o); out.push([kind, o, x]); } };
    root.traverse(o => {
      if (!o.isMesh || !o.geometry) return; const ms = [].concat(o.material);
      for (const m of ms) if (m) for (const s of SLOTS) if (m[s]?.isTexture) once(m[s], 'tex');
      if (o.isSkinnedMesh && o.skeleton && !o.skeleton.boneTexture && o.skeleton.computeBoneTexture) { o.skeleton.computeBoneTexture(); once(o.skeleton.boneTexture, 'tex'); }
      once(o.geometry, 'geo'); if (this.raid && ms.some(m => m && this.mats.get(m) !== m.version)) out.push(['mat', o]);
    }); return out;
  }
  // 登记一个东西: root 场景节点, near 离多远 (近的先), show(是否备好) 备好时叫一次。同一个东西登记两次只排一次
  add(root, near, show) {
    const j = this.jobs.find(j => j.root === root); if (j) { if (show) { const f = j.show; j.show = f ? () => { f(); show(); } : show; } return; }
    this.jobs.push({ root, near, list: null, since: performance.now(), show });
  }
  // 新来的人机: 先收着
  scan() {
    const R = this.raid, eye = R?.camera.position; if (!R?.bots) return;
    for (const b of R.bots) {
      if (this.seen.has(b) || !b.char) continue; this.seen.add(b); const ch = b.char; b.primed = 1; ch.inner.visible = false; if (b.alive && !Object.hasOwn(b, 'update')) b.update = held;
      this.stats.bots++; const d = Math.hypot(b.x - eye.x, b.z - eye.z), t0 = performance.now(), gun = ch.gun?.children[0]?.userData?.ready, job = { root: ch.root, near: d, bot: b, list: null, since: t0, wait: true, show: () => this.free(b) };
      this.jobs.push(job); Promise.allSettled([ch.ready, gun]).then(() => { ch.setLOD?.(d); R.litModel?.(ch.root); job.wait = false; });
    }
  }
  free(b) { b.primed = 2; b.char.inner.visible = true; if (Object.hasOwn(b, 'update') && b.update === held) delete b.update; }
  // 一份网格真传上显卡: Three 只有真画时才传索引, 所以挂在小场景里画三个顶点 (4×4 的离屏目标, 什么也不写)
  upload(geo) {
    const r = this.r, H = this.H ||= (() => { const scene = new THREE.Scene(), mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ colorWrite: false, depthTest: false, depthWrite: false })); mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; scene.add(mesh); return { scene, mesh, cam: new THREE.PerspectiveCamera(), rt: new THREE.WebGLRenderTarget(4, 4, { depthBuffer: false }) }; })();
    const was = r.getRenderTarget(), sh = r.shadowMap.autoUpdate, nu = r.shadowMap.needsUpdate, d = geo.drawRange, s = d.start, c = d.count; H.mesh.geometry = geo; r.shadowMap.autoUpdate = r.shadowMap.needsUpdate = false; d.start = 0; d.count = 3; r.setRenderTarget(H.rt);
    try { r.render(H.scene, H.cam); } finally { d.start = s; d.count = c; r.setRenderTarget(was); r.shadowMap.autoUpdate = sh; r.shadowMap.needsUpdate = nu; }
  }
  // 材质的程序先取好 (部署时都编过, 这里只是让这个材质认领, 一个一两毫秒)
  program(o) { const R = this.raid; this.r.compile({ traverse: f => f(o), traverseVisible: idle }, R.camera, R.scene); for (const m of [].concat(o.material)) if (m) this.mats.set(m, m.version); }
  // 做一件, 返回字节; 还没到齐返回 -1
  unit(u) {
    const [kind, o] = u; if (kind === 'tex') { if (!ready(o)) return -1; this.r.initTexture(o); this.stats.textures++; const b = texBytes(o); seg.add(3, b / 1024); return b; }
    if (kind === 'geo') { this.upload(o); this.stats.geometries++; const b = geoBytes(o); seg.add(2, b / 1024); return b; }
    if ([].concat(o.material).some(m => m && this.mats.get(m) !== m.version)) { this.program(o); this.stats.materials++; } return 0;
  }
  // 每帧一次 (画世界之前): 按上传余量做, 至少一件
  step() {
    this.scan(); this.proxies(); this.closer(); this.stock?.step(); if (!this.jobs.length) return;
    if (++this.t % 20 === 1) this.jobs.sort((a, b) => a.near - b.near); let n = 0, out = 0; const now = performance.now(), t0 = now;
    for (let i = 0, look = 0; i < this.jobs.length && look < 6 && (!n || budget.left);) {
      const j = this.jobs[i], late = now - j.since > WAIT; if (j.wait && !late) { i++; continue; } look++; j.list ||= this.units(j.root); let wait = false, big = false;
      while (j.list.length && !big && (!n || budget.left)) {
        const k = j.list.findIndex(u => u[0] !== 'tex' || ready(u[1])); if (k < 0) { wait = true; break; }
        const u = j.list.splice(k, 1)[0], end = budget.clock(), b = this.unit(u); end(); budget.spend(b, u[0] === 'mat' || b < 65536 ? 1 : u[0] === 'geo' ? 2 : 3); n++; big = b > 1e6;   // 大于 1 MB 的一件就够这一帧了
      }
      if (!j.list.length || late) { if (j.bot) { if (out >= SHOW) { i++; continue; } out++; if (j.list.length) this.stats.late++; } this.jobs.splice(i, 1); j.show?.(); if (big) break; } else { i++; if (big) break; }
    }
    this.stats.maxMs = Math.max(this.stats.maxMs, performance.now() - t0);
  }
  // 人走近了, 下一级更细的网格先传 (不然换级那一帧八九件一起传); 每半秒看一次
  closer() {
    const R = this.raid, eye = R?.camera.position; if (!R?.bots || (this.nearT = (this.nearT || 0) - 1) > 0) return; this.nearT = 30;
    for (const b of R.bots) { const ch = b.char; if (!b.alive || b.primed !== 2 || !(ch.lod > 0)) continue; const l = ch.lod - 1; if (Math.hypot(b.x - eye.x, b.z - eye.z) > LOD_AT[l]) continue;
      const geos = ch.meshes.map(m => m.lods[Math.min(l, m.lods.length - 1)]).filter(g => !this.done.has(g)); if (geos.length) this.add({ traverse: f => geos.forEach(g => f({ isMesh: true, geometry: g, material: [] })) }, 200 + l); }
  }
  // 代用品 (deploy.js botWarmScene: 人和枪的每种材质 × 顶点格式): 部署最后那一帧 (fxwarm.js rehearse) 跟着场景真画一遍, 顶点叠在一点看不见。
  //   抗锯齿 / 超分改了、换了一种目标就再画一遍, 判断和 fxwarm.js 一样 (targetSig)
  stage(scene, depth) { this.ghosts = { scene, depth, on: false }; this.sig = null; scene.traverse(o => { if (o.isMesh) o.onBeforeRender = r => { this.sig = targetSig(r) || this.sig; }; }); }
  proxies() {
    const G = this.ghosts, R = this.raid; if (!G) return; if (G.on) { G.on = false; G.scene.removeFromParent(); }
    if (this.sig && this.sig === (screen.needed() ? screen.sig : 'canvas')) return; G.on = true; R.scene.add(G.scene);
    const S = R.lighting?.shadows; if (S?.on && G.depth?.children.length) { const e = R.camera.position; S.dynBox ||= S.box(e.x, e.y, e.z, 1); G.depth.updateMatrixWorld(); for (const o of G.depth.children) if (o.isMesh) S.dyn.push([o, o.material]); }
  }
  // 部署界面: 在场的人机一次备完 (最多等 limit 毫秒); 将要刷的顺带, 最多为它们多等 extra 毫秒, 剩下的进局后分帧做。中间让出几次好让进度条动
  async warm(limit = 5000, extra = 1500) {
    const t0 = performance.now(), nap = () => new Promise(q => setTimeout(q, 0)); this.scan(); this.stock?.fill(true); let last = performance.now();
    while (performance.now() - t0 < limit) {
      let left = 0, now = 0; for (const j of [...this.jobs]) {
        if (j.wait) { left++; now++; continue; } j.list ||= this.units(j.root);
        j.list = j.list.filter(u => { if (performance.now() - last > 30) return true; return this.unit(u) < 0; }); if (j.list.length) { left++; if (j.near < 1e4) now++; continue; }
        this.jobs.splice(this.jobs.indexOf(j), 1); j.show?.();
      }
      if (!now && (!left && !this.stock?.loading || performance.now() - t0 > extra)) break; await nap(); last = performance.now();
    }
    this.stats.warmMs = Math.round(performance.now() - t0); this.stats.warmLeft = this.jobs.length;
  }
  dispose() { this.stock?.dispose(); this.H?.rt.dispose(); this.H?.mesh.material.dispose(); this.ghosts?.scene.removeFromParent(); this.jobs.length = 0; }
}
