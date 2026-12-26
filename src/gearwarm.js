// gearwarm.js - 刀、身上的药和吃喝、手雷: 第一次拿到手上不现编着色器 (fxwarm.js 带着跑)
//   iPad 实验室开局 0.8 秒卡 219 毫秒, 编的就是刺刀 (2026-12-23)。做法和 scopewarm.js 备枪一样: 用平时那份网格和材质, 传贴图 / 网格, 按手那个场景在后台编好, 再跟着手那一遍画一个看不见的
import * as THREE from '../lib/three.module.js';

export class GearWarm {
  constructor(raid, show) { this.raid = raid; this.show = show; this.seen = new Set(); this.next = 0; this.busy = null; this.done = 0; }
  // 身上有没有没备过的 (每 2 秒看一眼; 进局时叫一次等它做完)
  scan(now = performance.now(), all = false) {
    const R = this.raid; if (!all && (now < this.next || this.busy || R.inUI)) return this.busy; this.next = now + 2000; const L = [], add = (k, f) => { if (!this.seen.has(k)) { this.seen.add(k); L.push([k, f]); } };
    const knife = R.melee?.item; if (knife) add('knife:' + knife.id, () => this.knife(knife));
    for (const it of R.loadout?.allItems?.() || []) { if (R.throws?.hand?.spec?.(it)) add('throw:' + it.id, () => this.skinned(R.throws.hand, it)); else if (R.use?.spec?.(it)) add('use:' + it.id, () => this.skinned(R.use, it)); }
    if (!L.length) return null; return this.busy = (async () => { for (const [k, f] of L) { if (R.ended) return; try { if (await f() === false) this.seen.delete(k); else this.done++; } catch (e) { console.warn('gear warm', k, e); } } })().finally(() => { this.busy = null; });
  }
  async knife(it) { const R = this.raid; if (!R.items?.create) return; let mesh = null; const g = R.items.create(it, 0, (q, rec, m) => { mesh = m; }); await g.userData.ready; if (!mesh) return false; mesh.matrixAutoUpdate = false; mesh.matrix.makeScale(0, 0, 0); await this.ready(mesh, g); }
  // 药 / 吃喝 (useitems.js)、手雷 (throwhands.js): 蒙皮网格, 骨头全缩成零
  async skinned(H, it) {
    const rec = await H.fetch(it); if (!rec || this.raid.ended) return false; const { geo, mats } = rec, n = 1 + (geo.attributes.skinIndex?.array.reduce((a, b) => Math.max(a, b), 0) || 0), bones = Array.from({ length: n }, () => { const b = new THREE.Bone(); b.matrixAutoUpdate = false; b.matrixWorld.makeScale(0, 0, 0); return b; });
    const sm = new THREE.SkinnedMesh(geo, mats.length === 1 ? mats[0] : mats); sm.bindMode = 'detached'; sm.name = 'warm:' + it.id; sm.bind(new THREE.Skeleton(bones, bones.map(() => new THREE.Matrix4())), new THREE.Matrix4()); const g = new THREE.Group(); g.add(sm); await this.ready(sm, g);
  }
  async ready(mesh, g) {
    const R = this.raid, P = R.primer; mesh.frustumCulled = false; for (const m of [].concat(mesh.material)) P?.mats?.set(m, m.version);   // 材质按手的场景编, 不让 primer 按世界场景再编一份
    await Promise.all([R.renderer.compileAsync?.(mesh, R.vmCamera, R.vmScene), P && new Promise(q => { P.add(g, 70, q); setTimeout(q, 6000); })]); if (R.ended) return; g.remove(mesh); mesh.visible = false; this.show(mesh);
  }
}
