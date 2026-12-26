// botguns.js - Bot 手里那把改过的枪的模型。每件用粗模 (assets/weapons/offline/botguns, tools/build_bot_parts.py), 按离线端挂点拼成一份:
//   近处 (14 米内): 约 8 毫米一格、面积大的 8 种材质用贴图 (最长边 256), 小零件用顶点颜色, 一共画 9 次以内; 远处: 约 18 毫米一格、颜色存在顶点上, 整把枪只画一次。玩家自己拿的枪不走这里 (partModels.js 的细模)
//   以前: 每把枪原厂细模 4–5 万顶点 + 十来张 512 未压缩贴图
import * as THREE from '../lib/three.module.js';
import { signature } from './itemTree.js';
import { touch, texUnits, freeGeos } from './assetKeep.js';
const FMT = THREE.RGBA_ASTC_8x8_Format, SKIP = new Set(['collimator', 'invisible', 'reticle']), TOP = 8;   // 近处最多几张贴图: 面积最大的几种材质, 其余小零件也用顶点颜色合成一次画

export class BotGuns {
  constructor(models) { this.M = models; this.base = models.packs.offline.base; this.parts = new Map(); this.recs = new Map(); this.mats = new Map(); this.tex = new Map(); this.far = new THREE.MeshLambertMaterial({ vertexColors: true }); this.far.name = 'botgun-far'; }
  part(tid) {
    if (this.parts.has(tid)) return this.parts.get(tid);
    const p = fetch(`${this.base}/botguns/mesh/${tid}.bin`).then(r => { if (!r.ok) throw Error('missing bot part ' + tid); return r.arrayBuffer(); }).then(buf => {
      const dv = new DataView(buf), n = dv.getUint32(4, true), h = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, n))); let o = 8 + n; const at = (T, c) => { const a = new T(buf, o, c); o += c * T.BYTES_PER_ELEMENT; o += -o & 3; return a; };
      return { ...h, pos: at(Uint16Array, h.n * 3), nrm: at(Int8Array, h.n * 3), uv: at(Uint16Array, h.n * 2), col: at(Uint8Array, h.n * 3), idx: at(Uint16Array, h.i), pos2: at(Uint16Array, h.n2 * 3), nrm2: at(Int8Array, h.n2 * 3), col2: at(Uint8Array, h.n2 * 3), idx2: at(Uint16Array, h.i2) };
    }).catch(e => { this.parts.delete(tid); throw e; });
    this.parts.set(tid, p); return p;
  }
  texture(name) {
    if (this.tex.has(name)) return touch(this.tex.get(name)); const M = this.M; let t, ready; const url = `${this.base}/botguns/tex/${name}`;
    if (M.astc) { t = new THREE.CompressedTexture([], 4, 4, FMT, THREE.UnsignedByteType); t.minFilter = THREE.LinearMipmapLinearFilter;
      ready = fetch(url + '.astc').then(r => { if (!r.ok) throw Error(r.status); return r.arrayBuffer(); }).then(buf => { const dv = new DataView(buf), mips = []; let o = 16; for (let i = dv.getUint16(6, true); i > 0; i--) { const w = dv.getUint32(o, true), h = dv.getUint32(o + 4, true), sz = dv.getUint32(o + 8, true); o += 12; mips.push({ data: new Uint8Array(buf, o, sz), width: w, height: h }); o += sz; } t.mipmaps = mips; t.image = { width: mips[0].width, height: mips[0].height }; t.needsUpdate = true; }).catch(e => console.warn('bot texture', name, e)); }
    else ready = new Promise(done => { t = M.loader.load(url + '.jpg', done, undefined, done); });
    t.userData.ready = ready; t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; this.tex.set(name, t); return touch(t);
  }
  material(name) {
    if (this.mats.has(name)) { const o = this.mats.get(name); touch(o.map); return o; } const m = this.M.packs.offline.meta.materials[name] || {}; let mat;
    if (m.mode === 'glass') mat = new THREE.MeshLambertMaterial({ color: 0x9ab0c0, transparent: true, opacity: .22, depthWrite: false });
    else { const tex = m.base && this.M.packs.offline.meta.textures[m.base] ? this.texture(m.base) : null; mat = new THREE.MeshLambertMaterial({ map: tex, color: tex ? 0xffffff : 0x777777 }); if (m.tint) mat.color.setRGB(m.tint[0], m.tint[1], m.tint[2]); }
    mat.name = name; this.mats.set(name, mat); return mat;
  }
  get(item) {
    const key = signature(item); if (this.recs.has(key)) return this.recs.get(key);
    const p = this.build(item).catch(e => { console.warn('bot gun', item.id, e); this.recs.delete(key); return this.M.model({ id: item.id }, true); });   // 粗模缺了: 退回原厂整枪
    this.recs.set(key, p); return p;
  }
  async build(item) {
    const rig = this.M.assemblies.rig, nodes = rig?.nodes(item); if (!nodes) throw Error('没有装配数据');
    const show = rig.variants(nodes, rig.sights(nodes).straight), on = nodes.map((n, i) => ({ n, show: show[i] })).filter(x => x.n.rec.mesh), P = await Promise.all(on.map(x => this.part(x.n.tid))), sum = k => P.reduce((s, p) => s + p[k], 0);
    const nv = sum('n'), nf = sum('n2'), pos = new Float32Array(nv * 3), nrm = new Int8Array(nv * 4), uv = new Uint16Array(nv * 2), col = new Uint16Array(nv * 4), pos2 = new Float32Array(nf * 3), nrm2 = new Int8Array(nf * 4), col2 = new Uint16Array(nf * 4), byMat = new Map(), area = new Map(), idx2 = [], runs = new Map(), Mt = this.M.packs.offline.meta.materials;
    let o = 0, f = 0; for (let k = 0; k < P.length; k++) {
      const p = P[k], { n, show } = on[k], e = n.M.elements; put(p.pos, p.nrm, pos, nrm, o, e, p.n, p.b); put(p.pos2, p.nrm2, pos2, nrm2, f, e, p.n2, p.b); uv.set(p.uv, o * 2); paint(p.col, col, o); paint(p.col2, col2, f); runs.set(n.i, p.v);
      for (const [mi, a, c, v, cm] of p.s) { const name = n.rec.mesh.mats[mi]; if (!show.has(v) || SKIP.has(Mt[name]?.mode)) continue; let l = byMat.get(name); if (!l) byMat.set(name, l = []); area.set(name, (area.get(name) || 0) + cm); for (let i = a; i < a + c; i++) l.push(p.idx[i] + o); }
      for (const [a, c, v] of p.s2) if (show.has(v)) for (let i = a; i < a + c; i++) idx2.push(p.idx2[i] + f);
      o += p.n; f += p.n2;
    }
    const near = new THREE.BufferGeometry(), index = [], mats = [], rest = [], big = new Set([...area].filter(([n]) => Mt[n]?.mode !== 'glass').sort((a, b) => b[1] - a[1]).slice(0, TOP).map(x => x[0])); for (const [name, l] of byMat) { if (!big.has(name) && Mt[name]?.mode !== 'glass') { for (const i of l) rest.push(i); continue; } near.addGroup(index.length, l.length, mats.length); mats.push(this.material(name)); for (const i of l) index.push(i); }
    if (rest.length) { near.addGroup(index.length, rest.length, mats.length); for (const i of rest) index.push(i); }   // 用的是最后那种材质 (this.far)
    near.setAttribute('position', new THREE.BufferAttribute(pos, 3)); near.setAttribute('normal', new THREE.BufferAttribute(nrm, 4, true)); near.setAttribute('uv', new THREE.Float16BufferAttribute(uv, 2)); near.setAttribute('color', new THREE.BufferAttribute(col, 4, true)); near.setIndex(new THREE.BufferAttribute(nv > 65535 ? new Uint32Array(index) : new Uint16Array(index), 1));
    const far = new THREE.BufferGeometry(); far.setAttribute('position', new THREE.BufferAttribute(pos2, 3)); far.setAttribute('normal', new THREE.BufferAttribute(nrm2, 4, true)); far.setAttribute('color', new THREE.BufferAttribute(col2, 4, true)); far.setIndex(new THREE.BufferAttribute(new Uint16Array(idx2), 1)); far.addGroup(0, idx2.length, mats.length); mats.push(this.far);
    // 包围盒只算画出来的 (折起来的机瞄不算)
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (const i of index) for (let j = 0; j < 3; j++) { const x = pos[i * 3 + j]; if (x < lo[j]) lo[j] = x; if (x > hi[j]) hi[j] = x; }
    const box = new THREE.Box3(new THREE.Vector3(...lo), new THREE.Vector3(...hi)); for (const g of [near, far]) { g.boundingBox = box; g.boundingSphere = box.getBoundingSphere(new THREE.Sphere()); }
    // 换弹动画按部件动: 顶点挂在哪根骨骼 (weaponRig.parts4), 顶点数换成粗模的
    const fpParts = names => { const q = rig.parts4(nodes.map(n => ({ ...n, rec: n.rec.mesh ? { ...n.rec, mesh: { ...n.rec.mesh, v: runs.get(n.i) || [] } } : n.rec })).map((n, _, all) => relink(n, all)), names), si = new Uint8Array(nv * 4), sw = new Uint8Array(nv * 4); for (let i = 0; i < nv; i++) { si[i * 4] = q.index[i]; sw[i * 4] = 255; } const had = near.attributes.skinIndex?.array; if (had?.every((v, i) => v === si[i])) return q;   /* 预载时和真拿到手时各要一次: 一样就不换, 换了要重传, 旧的那份还没人还 */ near.setAttribute('skinIndex', new THREE.Uint8BufferAttribute(si, 4)); near.setAttribute('skinWeight', new THREE.Uint8BufferAttribute(sw, 4, true)); return q; };
    return { geo: near, lods: [near, near, far], mats, bbox: [...lo, ...hi], gripSource: this.M.grips?.items[nodes[0].tid], full: true, offline: true, bot: true, fpParts };
  }
  // 一局结束: 网格都放掉; 贴图留着下局用, 总量由 assetKeep.js 管
  clear() { for (const p of this.recs.values()) p.then(r => { if (r?.bot) freeGeos(r.lods); }); this.recs.clear(); this.parts.clear(); }
  kept() { return texUnits(this.tex, this.mats); }
}
// 复制出来的节点互相指向 (parent / bone 指的是原节点)
const relink = (n, all) => { if (n.parent) n.parent = all[n.parent.i]; if (n.bone) n.bone = [all[n.bone[0].i], n.bone[1]]; return n; };
const paint = (c, out, o) => { for (let i = 0, q = o * 4; i < c.length; i += 3, q += 4) { out[q] = LIN[c[i]]; out[q + 1] = LIN[c[i + 1]]; out[q + 2] = LIN[c[i + 2]]; out[q + 3] = 65535; } };
// 顶点和法线乘上挂点变换 (法线: 挂点都是转动 + 平移, 个别镜像件也对)
function put(p, n, P, N, o, e, c, B) {
  const det = e[0] * (e[5] * e[10] - e[6] * e[9]) - e[4] * (e[1] * e[10] - e[2] * e[9]) + e[8] * (e[1] * e[6] - e[2] * e[5]), s = Math.cbrt(Math.abs(det)) || 1, kx = (B[3] - B[0]) / 65535, ky = (B[4] - B[1]) / 65535, kz = (B[5] - B[2]) / 65535;
  for (let i = 0; i < c; i++) { const a = i * 3, b = (o + i) * 3, x = B[0] + p[a] * kx, y = B[1] + p[a + 1] * ky, z = B[2] + p[a + 2] * kz; P[b] = e[0] * x + e[4] * y + e[8] * z + e[12]; P[b + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]; P[b + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    const r = (o + i) * 4, u = n[a], v = n[a + 1], w = n[a + 2]; N[r] = lim((e[0] * u + e[4] * v + e[8] * w) / s); N[r + 1] = lim((e[1] * u + e[5] * v + e[9] * w) / s); N[r + 2] = lim((e[2] * u + e[6] * v + e[10] * w) / s); }
}
const LIN = new Uint16Array(256).map((_, i) => { const c = i / 255; return Math.round((c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4) * 65535); });   // 颜色存的是 sRGB 8 位, 顶点色按线性用
const lim = x => x > 127 ? 127 : x < -127 ? -127 : Math.round(x);
