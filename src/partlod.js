// partlod.js - 一把枪几十个配件, 每个配件一种材质 = 一次绘制 (RPK-16 一把 33 次)。离得远时小配件只占一两个像素, 不画它们
//   同一份顶点 / 索引, 只是绘制段 (geometry.groups) 少几段; 不改网格本身。给散落在地上的和人机手里的枪用 (raid.js cullLoose, 每 0.3 秒)
import * as THREE from '../lib/three.module.js';
const STEP = [0, .015, .022, .032, .046, .066, .095, .14], info = new WeakMap();
function parts(geo) {
  let I = info.get(geo); if (I) return I; const P = geo.attributes.position, ix = geo.index, r = [];
  for (const g of geo.groups) {   // 每段的大小: 包围盒对角线的一半 (顶点多的抽着看)
    let a = Infinity, b = Infinity, c = Infinity, d = -Infinity, e = -Infinity, f = -Infinity; const n = Math.min(g.count, (ix ? ix.count : P.count) - g.start), step = Math.max(1, Math.floor(n / 600));
    for (let i = 0; i < n; i += step) { const v = ix ? ix.getX(g.start + i) : g.start + i, x = P.getX(v), y = P.getY(v), z = P.getZ(v); if (x < a) a = x; if (y < b) b = y; if (z < c) c = z; if (x > d) d = x; if (y > e) e = y; if (z > f) f = z; }
    r.push(n > 0 ? Math.hypot(d - a, e - b, f - c) / 2 : 0);
  }
  info.set(geo, I = { r, top: Math.max(0, ...r), made: new Map() }); return I;
}
// 半径小于 min 米的段不画的那一份几何; 一段都不用省就是原来那份
export function partGeometry(geo, min) {
  if (!(geo.groups?.length > 3)) return geo; let k = 0; while (k + 1 < STEP.length && STEP[k + 1] <= min) k++; if (!k) return geo;
  const I = parts(geo); let v = I.made.get(k); if (v) return v; const lo = Math.min(STEP[k], I.top), keep = geo.groups.filter((_, i) => I.r[i] >= lo);
  if (keep.length === geo.groups.length) v = geo; else { v = new THREE.BufferGeometry(); v.name = geo.name; for (const [n, a] of Object.entries(geo.attributes)) v.setAttribute(n, a); v.setIndex(geo.index); for (const g of keep) v.addGroup(g.start, g.count, g.materialIndex); if (!geo.boundingSphere) geo.computeBoundingSphere(); v.boundingSphere = geo.boundingSphere; v.boundingBox = geo.boundingBox; }   // 单独 dispose 它会把共用的顶点一起删掉, 只能和原来那份一起放
  I.made.set(k, v); return v;
}
// 从这份分出来过的几份 (和它共用顶点)。整份都不要了时一起还显存 (assetKeep.js freeGeos)
export const variantsOf = geo => [...(info.get(geo)?.made.values() || [])].filter(v => v !== geo);
// mesh = 静态的枪; k = 1 米外 1 米有多少像素, d = 离多远。别处换了整枪的 LOD (mesh.geometry 变了) 就以新的为准
export function trimParts(mesh, k, d, px = 1.2) {
  if (!mesh?.isMesh || mesh.isSkinnedMesh || !Array.isArray(mesh.material)) return; const u = mesh.userData; if (mesh.geometry !== u.sdcPart) u.sdcFull = mesh.geometry;
  const g = partGeometry(u.sdcFull, px * d / Math.max(1, k)); if (mesh.geometry !== g) mesh.geometry = g; u.sdcPart = g;
}
