// fxwarm.js - 开火特效先画一遍 (部署界面还盖着的时候), 头一次开枪不卡
//   只编译着色器 (compileAsync) 不够: 一个程序第一次真的画, Three 才逐个参数问显卡 (Safari 里每问一次都要等另一个进程回话), 顶点数据和贴图才上传,
//   苹果显卡还要按「程序 + 顶点格式 + 混合 + 目标格式 + 采样数」现建管线。火焰、火星、烟、余烟、弹道、弹着点、弹孔、血、弹壳平时都不画, 全挤在第一枪那几帧 (2026-12-23 iPad 实测 176 + 82 + 61 + 83 毫秒)
// 做法: 每个特效网格在「这种目标」上还没画过, 就跟着场景正常画的那一遍捎带画一个看不见的 (顶点全叠在一点 / 透明度 0), 画完马上收回。
//   捎带在 scene.onBeforeRender 里, 所以场景的灯数、雾、目标、采样数、视口都和真开火时一样; 不生成粒子、不响、不耗子弹、不碰玩法 (Math.random 只有 Three 给新物体起编号时用到, 本来就没有种子)。
//   画质中途改了 (采样数 / 目标变了)、换枪换弹多了新弹壳: 名单或目标一变, 下一帧自动补画。显卡上下文丢了是整页重载 (ctxguard.js), 会重新走部署
import * as THREE from '../lib/three.module.js';
import { screen } from './upscale.js';
import { feed } from './itemTree.js';
import { AMMO_FOR } from './weapons.js';
import { OpticView } from './optic.js';
import { plainOf } from './meshbatch.js';
import { ScopeWarm } from './scopewarm.js';
import { GearWarm } from './gearwarm.js';
import { settings, PRESETS, pipeConfig } from './settings.js';

const LINES = 12, zero = (g, n) => { for (const k in g.attributes) { const a = g.attributes[k]; a.array.fill(0, 0, n * a.itemSize); a.addUpdateRange?.(0, n * a.itemSize); a.needsUpdate = true; } };
// 现在画到哪种目标: 离屏 (upscale.js 的 sig) / 画布; 别的 (阴影图、小贴图) 不管
export function targetSig(r, pipe = screen) { const rt = r.getRenderTarget(); if (pipe.active) return rt === pipe.rt ? pipe.sig : null; return !rt && !pipe.needed() ? 'canvas' : null; }

export class FxWarm {
  constructor(fx) { this.fx = fx; this.last = new WeakMap(); this.done = { world: null, vm: null }; this.count = { world: -1, vm: -1 }; this.back = []; this.drawn = 0; this.ms = 0; this.armed = null; this.round = null; this.scope = fx.raid?.renderer ? new ScopeWarm(fx.raid) : null; this.gear = this.scope && new GearWarm(fx.raid, m => this.scope.show.push(m)); }
  get ready() { return !!(this.done.world && this.done.vm); }
  // 身上每把枪: 算好火焰节点, 弹匣里每种弹药的弹壳先建好 (连同面前这些人机的)
  arm(all = false) {
    const F = this.fx, R = F.raid, S = F.shells, add = (id, view) => { const k = S.data?.ammo[id] || S.byCal?.[S.type?.[id]]; if (k) { S.kind(k[0]); if (view) S.kind(k[0], true); } };
    for (const w of R.weapons || []) if (w) { F.setFor(w.item); for (const id of new Set([...(feed(w.item)?.rounds || []).map(q => q.id), AMMO_FOR(w.def.ammo)?.id])) add(F.roundId(id), true); }
    if (all) for (const b of R.bots || []) { const w = b.weapon; if (w) { F.setFor(w.key); add(AMMO_FOR(w.ammo)?.id, false); } }
  }
  // [网格, 摆成看不见的一个 (返回怎么还原)]
  list(part) {
    const F = this.fx, b = F.b, I = F.impacts, S = F.shells, B = F.blood, view = part === 'vm', out = []; if (!b) return out;
    const batch = (q, live) => out.push([q.mesh, () => { const g = q.geometry, n = g.instanceCount; for (const k in q.a) { const a = q.a[k]; a.array.fill(0, 0, a.itemSize); a.addUpdateRange(0, a.itemSize); a.needsUpdate = true; } if (live) q.a.iV.array[3] = 1; g.instanceCount = 1; return () => { g.instanceCount = n; }; }]);   // 火星: 寿命不能是 0 (除出来不是数)
    // 预热把顶点压成一个点，但齐次 w 必须为 1。全零矩阵让包围球中心变成 NaN，实战每次开火都拖累整批排序。
    const shells = K => { for (const m of K?.values() || []) out.push([m, () => { m.instanceMatrix.array.fill(0, 0, 15); m.instanceMatrix.array[15] = 1; m.instanceMatrix.addUpdateRange(0, 16); m.instanceMatrix.needsUpdate = true; m.count = 1; return () => { m.count = 0; }; }]); };
    const decals = D => D && out.push([D.mesh, () => { if (D.n) return null; const a = D.geometry.attributes.position; a.array.fill(0, 0, D.V * 3); a.addUpdateRange(0, D.V * 3); a.needsUpdate = true; D.geometry.setDrawRange(0, D.T); return () => D.geometry.setDrawRange(0, 0); }]);
    if (view) { batch(b.jetV); batch(b.fumeV); shells(S.viewKinds); const g = F.ribbon; out.push([F.ribbonMesh, () => { zero(g, 4); g.setDrawRange(0, 6); return null; }]); return out; }
    batch(b.jet); batch(b.fume); batch(b.spark, true); shells(S.data && S.kinds);
    // 弹着点粒子和血雾共用一份顶点: 都已经到寿命, 着色器自己丢掉 (时间要写成现在的, 上次画完就没更新过)
    // 手雷的爆炸 / 烟幕 (throwfx.js) 是另一套同样的
    for (const I of [F.impacts, F.raid?.throws?.fx]) if (I?.data) { const G = I.geometry, dead = () => { const n = G.instanceCount; I.material.uniforms.now.value = I.bloodMat.uniforms.now.value = I.now; if (!n) G.instanceCount = 1; return () => { G.instanceCount = n; }; }; out.push([I.mesh, dead], [I.mist, dead]); decals(I.still); decals(I.moving); }
    if (B.data) { decals(B.still); decals(B.moving); }
    for (const o of F.trailPool(LINES)) out.push([o, () => { o.geometry.attributes.position.array.fill(0); o.geometry.attributes.position.needsUpdate = true; o.material.opacity = 0; F.scene.add(o); return () => F.scene.remove(o); }]);
    return out;
  }
  // 画这一遍之前: 哪些在这种目标上还没画过, 捎带上
  before(r, part) {
    const F = this.fx, R = F.raid, P = this.scope; if (!R || this.back.length) return; if (P && part === 'world' && !r.sdcLens) { P.step(); this.gear.scan(); } const sig = targetSig(r); if (!sig) return; if (P && part === 'vm') this.optic(r, sig);
    if (!F.b) return;
    const w = R.weapon, top = w && feed(w.item)?.rounds?.at(-1)?.id; if (w && (w !== this.armed || top !== this.round)) { this.armed = w; this.round = top; this.arm(); }
    const S = F.shells, n = ((part === 'vm' ? S.viewKinds?.size : S.kinds.size) | 0) + (R.throws?.fx?.data ? .5 : 0); if (this.done[part] === sig && this.count[part] === n) return;
    const t = performance.now(); for (const [m, pose] of this.list(part)) { if (this.last.get(m) === sig) continue; this.last.set(m, sig); if (m.visible && m.parent) continue; const undo = pose(), was = m.isLine ? true : false; m.visible = true; this.drawn++; this.back.push(() => { undo?.(); m.visible = was; }); }
    this.done[part] = sig; this.count[part] = n; this.t = t;
  }
  // 手那一遍: 没画过的枪捎带画一个看不见的; 目标变过 (改画质、开关抗锯齿) 就把镜片、分划、遮罩重画一遍 (缩成一点; 没带倍镜也画, 局里可能捡到), 分划贴图一帧传一张
  optic(r, sig) {
    const P = this.scope, R = this.fx.raid, O = OpticView.live; for (const m of P.show.splice(0)) { m.visible = true; R.vmScene.add(m); this.drawn++; this.back.push(() => { R.vmScene.remove(m); m.skeleton?.dispose(); }); }
    P.upload(); if (!O?.rehearse || P.sig === sig) return; P.sig = sig; const ac = r.autoClear; r.autoClear = false;
    try { O.rehearse(r, R.vmCamera); if (screen.active && (screen.cfg.mode > 0 || screen.cfg.dynamic)) { const rt = r.getRenderTarget(); r.setRenderTarget(null); try { O.rehearse(r, R.vmCamera, true); } finally { r.setRenderTarget(rt); } } } finally { r.autoClear = ac; }   // 画面比屏幕小 (超分、动态分辨率) 时分划画在画布上
  }
  after() { if (!this.back.length) return; for (const f of this.back) f(); this.back.length = 0; this.ms += performance.now() - this.t; }
}

// 部署界面最后几帧 (deploy.js): 手和枪也摆出来画 (战局还停着, 平时这时不画), 特效、别的枪、倍镜的镜片由上面捎带; 手里的枪有倍镜就再真开着镜画 (变倍的两头各一帧)
export async function rehearse(raid) {
  await raid.equip?.warm?.();   // 夜视 / 热成像 / 手电: 数据、贴图、合成的画面着色器 (equipOps.js)
  const r = raid.renderer, W = raid.effects?.warm, P = W?.scope, t = performance.now(), V = raid.vm, was = V?.visible, wait = ms => new Promise(q => setTimeout(q, ms)); W?.arm(true);
  if (P) { let ok = false; Promise.all([P.guns(), W.gear.scan(0, true), raid.throws?.fx?.ready]).then(() => { ok = true; }); while (!ok && performance.now() - t < 4000) { await raid.primer?.warm?.(500, 0); await wait(10); } while (P.upload(true) && performance.now() - t < 1500) await wait(20); }
  const guns = Math.round(performance.now() - t); try { raid.updateViewmodel(0); } catch (e) { console.warn('viewmodel warm', e); }
  raid.renderFrame(); if (V && !W?.done.vm) { V.visible = true; raid.renderFrame(); }
  const s = raid.fpSight, w = raid.weapon; let lens = 0;
  if (P?.scoped && w && s?.kind === 'scope') { const a = raid.aimBlend, z = w.zoomV; try { for (const v of s.fov?.length > 1 ? [0, 1] : [0]) { raid.aimBlend = 1; w.zoomV = v; raid.renderFrame(); lens += +(OpticView.live?.open > 0); } } finally { raid.aimBlend = a; w.zoomV = z; } raid.renderFrame(); }
  if (V) V.visible = was;
  try { await formats(raid, r); } catch (e) { console.warn('format warm', e); }
  try { others(raid, r); } catch (e) { console.warn('preset warm', e); }
  return raid.fxWarm = { drawn: W?.drawn || 0, sig: screen.sig || 'canvas', world: W?.done.world, vm: W?.done.vm, ms: Math.round(performance.now() - t), guns, ...P?.stats, gear: W?.gear?.done, lens };
}
// 地图网格的贴图坐标有两种存法 (半精度 / 单精度), meshworld.prewarm 只画过半精度那种; 苹果的管线认顶点格式, 另一种留到第一次转过去看见才建。每个着色器补画一次 (三点叠在一起, 看不见)
async function formats(raid, r) {
  const W = raid.map?.world, S = raid.scene; if (!W?.meshes || !W.material || !r.properties) return; const seen = new Set(), list = [], base = (color) => { const g = new THREE.BufferGeometry(), a = new THREE.BufferAttribute(new Int8Array([0, 0, 127, 0, 0, 0, 127, 0, 0, 0, 127, 0]), 4, true); g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9), 3)); g.setAttribute('normal', a); g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(6), 2)); if (color) g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(12).fill(255), 4, true)); return g; }, G = [base(false), base(true)];
  const add = (m, inst) => { const P = r.properties.get(m).currentProgram, k = P && P.id + (inst ? 'i' : '') + '|' + m.blending + m.transparent; if (!P || !m.visible || seen.has(k)) return; seen.add(k); const g = G[+!!m.vertexColors], o = inst ? new THREE.InstancedMesh(g, m, 1) : new THREE.Mesh(g, m); o.receiveShadow = true; o.frustumCulled = false; list.push(o); };
  for (const e of W.meshes) if (e.ok && e.n && !e.terrainTile) for (const n of e.md.mats || []) { const m = W.material(n); add(m, true); add(plainOf(m, true), false); }
  const c = raid.camera, p = c.getWorldDirection(new THREE.Vector3()).multiplyScalar(2).add(c.position), H = new THREE.Group(), hid = S.children.filter(o => !o.isLight && o.visible), sh = r.shadowMap.autoUpdate; for (const o of hid) o.visible = false; r.shadowMap.autoUpdate = false; S.add(H);
  try { for (let i = 0; i < list.length; i += 48) { const part = list.slice(i, i + 48); for (const o of part) { o.position.copy(p); H.add(o); } const off = screen.begin(r); try { r.render(S, c); } finally { if (off) screen.end(r); } for (const o of part) H.remove(o); await new Promise(q => setTimeout(q, 0)); } }
  finally { S.remove(H); for (const o of hid) o.visible = true; r.shadowMap.autoUpdate = sh; for (const o of list) if (o.isInstancedMesh) o.dispose(); for (const g of G) g.dispose(); }
}
// 别的画质档要用的着色器也先在后台编 (不等它编完): 最后那几趟 (超分 / 锐化 / 环境遮蔽)、省电档的简化地面和远处树替身。其余材质各档共用一份 (关阴影不换着色器, 见 shadows.js configure)
function others(raid, r) {
  const keep = { ...screen.cfg }, at = screen.at, ao = screen.aoOn; try { for (const p of PRESETS) { screen.at = null; screen.aoOn = false; Object.assign(screen.cfg, pipeConfig({ ...settings, ...p })); screen.warm(r); } } finally { for (const k in screen.cfg) delete screen.cfg[k]; Object.assign(screen.cfg, keep); screen.at = at; screen.aoOn = ao; }
  const M = raid.map?.impostors; if (M?.material && M.group && M.configure) { const c = !!M.cheap; M.configure({ cheap: !c }); r.compile(M.group, raid.camera, raid.scene); M.configure({ cheap: c }); r.compile(M.group, raid.camera, raid.scene); }   // 远处的树替身
  const T = raid.map?.pcTerrain; if (!T?.tier || !T.group || !PRESETS.some(p => p.lodDetail === 0 && p.textures === 0)) return;
  const was = { ...T.tier }, low = was.layers < 4; T.configure(low ? { layers: 4, normals: true } : { layers: 2, normals: false }); r.compile(T.group, raid.camera, raid.scene); T.configure(was); r.compile(T.group, raid.camera, raid.scene);
}
