// scopewarm.js - 第一次开镜 (镜内放大) 和第一次拿出另一把枪不卡 (fxwarm.js 带着跑)
//   卡在哪 (2026-12-23 iPad 日志): 1) 开倍镜时主画面视场从 75° 收到 35°, 全图 (连身后的) 贴图都按大一倍多要, 六十到一百四十张一起换细一级, 每帧传一两张, 连着两秒只有 24 帧;  2) 换出没画过的枪, 着色器现编 291 毫秒
//   所以: 开倍镜时镜片外面的东西照没开镜的清楚程度要 (hold);  端着带倍镜的枪站稳时, 就按镜里的倍率把准星附近那一小片的贴图一点一点先要好 (peek);  身上每把枪的贴图 / 网格 / 着色器空闲时先备好 (guns);  分划贴图先传上去 (marks)
import * as THREE from '../lib/three.module.js';
import { settings } from './settings.js';
import { OpticView, opticFov } from './optic.js';
import { mountFor } from './assembly.js';

export const PEEK = { steady: .012, wait: 12, work: 1500, meshes: 300, calm: 6, rush: 40, wide: 1.25, frac: .95 };   // steady: 一帧转不到多少弧度算站稳; wait: 稳几帧才开始; work / meshes: 一帧最多看几个实例 / 网格; calm / rush: 一轮最多多要几个网格 (平时 / 正在开镜); wide: 比镜里宽一点; frac: 镜内画面占屏幕高度的比例 (没开过镜时先猜, 开过就用量到的)
const DEG = Math.PI / 360, _d = new THREE.Vector3(), scoped = s => s?.kind === 'scope' && !!s.lens?.img;

// 镜里看得见的网格 → 离多近 (平方)。cone: [{t 半视角正切, k 距离折算}…], 一次看一段, 看完返回 true。J = {i, x, y, z, d 朝向, cones, hit: Map}
export function peekSome(W, J, seen, work = PEEK.work, meshes = PEEK.meshes) {
  const M = W.meshes, { x: px, y: py, z: pz, d, cones } = J;
  for (; J.i < M.length && work > 0 && meshes > 0; J.i++, meshes--) {
    const e = M[J.i]; if (!e.ok || !e.na || !e.act || !e.bounds || !e.tex?.length || e.kind === 'grass') continue; const b = e.bounds, atom = seen && e.atom; let best = Infinity; work -= e.na;
    for (let q = 0; q < e.na; q++) {
      const k = e.act[q]; if (atom && !seen[atom[k]]) continue; const i = k * 3, x = e.cx[k] - px, y = e.cy[k] - py, z = e.cz[k] - pz, r = Math.hypot(b[i], b[i + 1], b[i + 2]), c = x * d.x + y * d.y + z * d.z; if (c < -r) continue;
      const side = Math.sqrt(Math.max(0, x * x + y * y + z * z - c * c)) - r, near = Math.max(Math.abs(x) - b[i], 0) ** 2 + Math.max(Math.abs(y) - b[i + 1], 0) ** 2 + Math.max(Math.abs(z) - b[i + 2], 0) ** 2;
      for (const o of cones) if (side <= Math.max(c, r) * o.t && near * o.k < best) best = near * o.k;
    }
    if (best < Infinity) J.hit.set(e.id, best);
  }
  return J.i >= M.length;
}
// 这一轮给出去的名单: 以前要过的照给 (不然又降回去), 新的一轮只加几个, 近的先
export function serve(hit, had, more) {
  const out = new Map(), fresh = []; for (const [id, d] of hit) had.has(id) ? out.set(id, d) : fresh.push([id, d]);
  fresh.sort((a, b) => a[1] - b[1]); for (const [id, d] of fresh.slice(0, more)) { out.set(id, d); had.add(id); } return { out, left: Math.max(0, fresh.length - more) };
}

export class ScopeWarm {
  constructor(raid) { this.raid = raid; this.list = null; this.known = new WeakMap(); this.show = []; this.sent = new WeakSet(); this.scoped = false; this.sig = null; this.still = 0; this.dir = new THREE.Vector3(); this.had = new Set(); this.frac = new WeakMap(); this.stats = { guns: 0, marks: 0, rounds: 0, asked: 0 }; }
  // 身上还没画过的枪: 照 raid.refreshViewmodel 的办法拼好同一份网格和材质 (库里有缓存, 真拿出来时用的就是它), 传贴图 / 网格, 后台编着色器, 最后跟着手那一遍画一个看不见的
  guns() {
    const R = this.raid; if (R.weapons === this.list) return this.busy; this.list = R.weapons; this.scoped = false; const jobs = [];
    for (const w of R.weapons || []) if (w) { const key = JSON.stringify(w.item.mods || 0) + '|' + JSON.stringify(w.sight?.modes || 0), old = this.known.get(w); if (old?.key === key) { this.scoped ||= old.scope; continue; } const o = { key, scope: false }; this.known.set(w, o); jobs.push(this.gun(w, o).catch(e => console.warn('gun warm', w.item.id, e))); }
    return this.busy = Promise.all(jobs);
  }
  async gun(w, o) {
    const R = this.raid, d = w.def, I = R.items, lib = R.fpLib; if (!I?.createRigged || !lib || !R.vmScene) return; const lite = d.useOfflineMesh === false && !w.custom && d.offlineMount?.sight?.kind !== 'scope'; let mount = mountFor(w.item.id, lite ? null : d.offlineMount);
    const motion = d.motion || d.model || mount?.motion, data = motion && await lib.get(motion); if (!data || R.ended) return; if (!lite) mount = R.rigMount(w, motion, data) || mount; if (!mount) return;
    this.marks(mount, o); const pm = mount.fpParts ? { ...mount.fpParts, fp: true } : { bones: ['receiver', 'magazine', 'slide'] };
    let rec = null, mesh = null; const got = (g, r, m) => { rec = r; mesh = m; }, g = mount.nodes && !mount.baked ? I.createRigged(w.item, w.sight?.modes, got) : I.create(w.item, 0, got, d.useOfflineMesh === false); await g.userData.ready; if (!mesh || R.ended) return;
    const r = await R.fpSkin(g, rec, mesh, pm); if (!r || R.ended) return; const sm = r.sm, mats = [].concat(sm.material);
    for (const m of mats) R.primer?.mats?.set(m, m.version);   // 材质不用 primer 编: 它按世界场景的灯编, 枪在手的场景里画
    await Promise.all([R.renderer.compileAsync?.(sm, R.vmCamera, R.vmScene), R.primer && new Promise(q => { R.primer.add(g, 60, q); setTimeout(q, 8000); })]); if (R.ended) return;
    for (const b of r.bones) b.matrixWorld.makeScale(0, 0, 0); sm.visible = false; this.show.push(sm); this.stats.guns++;
  }
  // 这把枪上每只倍镜的分划贴图 (变倍的低 / 中 / 高三张) 先下好
  marks(mount, o) { const O = OpticView.live, L = [...(mount.lenses || []), ...(scoped(mount.sight) ? [mount.sight.lens] : [])]; if (!L.length) return; o.scope = this.scoped = true; for (const l of L) if (l.ret) for (const q of l.ret) O?.texture(q[0], true); else O?.texture(l.mark); }
  // 下好的分划贴图传上显卡, 一次一张; all = 全部。返回还没下好的张数
  upload(all = false) { const O = OpticView.live; let wait = 0; if (!O || !this.scoped) return 0; for (const t of O.tex.values()) { if (this.sent.has(t)) continue; if (!(t.image?.complete && t.image.width)) { wait++; continue; } this.sent.add(t); this.raid.renderer.initTexture(t); this.stats.marks++; if (!all) break; } return wait; }
  // 每帧一次 (画世界之前)
  step() { this.guns(); this.hold(); this.peek(); }
  // 开倍镜: 眼睛看的是镜里 (镜里的另按镜内倍率要), 外面那一圈不跟着视场变窄再换细一级。只管下一轮要贴图, 模型和剔除不变; 红点、机瞄照旧
  hold() { const R = this.raid, W = R.map?.world; if (!W?.pxPerM) return; if (R.aimBlend > .02 || R.aiming) { if (this.base && scoped(R.fpSight) && settings.pip !== false) W.pxPerM = Math.min(W.pxPerM, this.base); } else this.base = W.pxPerM; }
  peek() {
    const R = this.raid, O = OpticView.live, W = R.map?.world, s = R.fpSight, w = R.weapon, now = performance.now(), px = R.renderer.domElement?.height; if (!W?.meshes || !px) return;
    if (!w || !scoped(s) || settings.pip === false || R.inUI) { this.job = this.map = null; this.had.clear(); this.of = null; return; }
    if (O?.open > 0) { this.job = this.map = null; if (O.open === 1 && W.lensPx) this.frac.set(s.lens, W.lensPx * Math.tan(O.cam.fov * DEG) / (px / 2)); return; }   // 镜子开着: meshworld.cull 自己按镜内的相机要
    const cam = R.camera, f = cam.getWorldDirection(_d), turn = f.distanceTo(this.dir); this.dir.copy(f); this.still = turn < PEEK.steady ? this.still + 1 : 0;
    const zoom = w.zoom || 0, tag = w.item.id + '|' + zoom; if (this.of !== s || this.tag !== tag) { this.of = s; this.tag = tag; this.had.clear(); this.job = this.map = null; this.calm = false; }
    const rush = !!R.aiming; if (this.map && now - this.at < 1500) { W.lensD = this.map; W.lensT = now; W.lensPx = this.px; }   // 名单留着, 下一轮刷新 (meshworld.updateSome) 照它要贴图
    if (!this.job) {
      if (!rush && (this.still < PEEK.wait || R.player?.sprint)) return; const t = z => Math.tan(opticFov(s, z) * DEG), t0 = t(zoom), t1 = s.fov.length > 1 ? Math.min(t(0), t(1)) : t0, p = cam.position;
      // 先要眼下这一倍的; 都有了再把最高倍的也备上。距离按「最高倍有多少像素」折算, 两头用同一个 lensPx
      this.px = px / 2 * (this.frac.get(s.lens) || PEEK.frac) / t1; this.job = { i: 0, x: p.x, y: p.y, z: p.z, d: f.clone(), hit: new Map(), cones: [{ t: t0 * PEEK.wide, k: (t0 / t1) ** 2 }, ...(this.calm && t1 < t0 ? [{ t: t1 * PEEK.wide, k: 1 }] : [])] };
    }
    const J = this.job; if (peekSome(W, J, W.occl?.look?.(J.x, J.y, J.z), rush ? PEEK.work * 3 : PEEK.work, rush ? 1e9 : PEEK.meshes)) { const n = this.had.size, { out, left } = serve(J.hit, this.had, rush ? PEEK.rush : PEEK.calm); this.map = out; this.at = now; this.calm = !left; this.job = null; this.stats.rounds++; this.stats.asked += this.had.size - n; if (this.had.size > 4000) this.had.clear(); }
  }
}
