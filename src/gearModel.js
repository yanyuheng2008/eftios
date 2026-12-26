// gearModel.js - 装了附件的头盔: 把附件模型挂到头盔上, 合成一份给图标 / 详情窗 / 拆装界面 / 掉在地上用。
// 挂点 = 头盔预制体的槽位节点 (gearMountsData.js at, 物品根坐标); 各模型的 u = 网格坐标 → 自己的物品根坐标 (tools/export_offline_items.py), 所以 附件顶点 → 头盔网格 = u头盔⁻¹ · 挂点 · u附件。
// 插板装在护甲里面看不见, 护甲照旧用原来那份模型。
import * as THREE from '../lib/three.module.js';
import { ITEMS } from './items.js';
import { signature } from './itemTree.js';
import { loadIconPivots, iconPivot } from './iconPivots.js';

const pose = a => a ? new THREE.Matrix4().compose(new THREE.Vector3(a[4], a[5], a[6]), new THREE.Quaternion(a[0], a[1], a[2], a[3]).normalize(), new THREE.Vector3(1, 1, 1)) : null;
// 看得见的附件: 挂得上去的那几件
export const shown = item => { const d = ITEMS[item?.id]; return d?.at ? Object.entries(item.mods || {}).filter(([slot]) => d.at[slot]) : []; };
export const gearLook = item => ITEMS[item.id]?.gear ? shown(item).length ? signature(item) : item.id : null;   // 图标键: 只看得见的才换图

function merge(list) {
  let nv = 0, ni = 0; for (const { geo } of list) { nv += geo.attributes.position.count; ni += geo.index.count; }
  const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), idx = new Uint32Array(ni), out = new THREE.BufferGeometry(), mats = [], ranges = []; let v = 0, i = 0; const p = new THREE.Vector3(), N = new THREE.Matrix3();
  for (const { geo, mats: own, m, route } of list) {
    const a = geo.attributes, n = a.position.count, base = mats.length, from = i; N.getNormalMatrix(m);
    for (let k = 0; k < n; k++) {
      p.fromBufferAttribute(a.position, k).applyMatrix4(m).toArray(pos, (v + k) * 3); if (a.normal) p.fromBufferAttribute(a.normal, k).applyMatrix3(N).normalize().toArray(nor, (v + k) * 3);
      if (a.uv) { uv[(v + k) * 2] = a.uv.getX(k); uv[(v + k) * 2 + 1] = a.uv.getY(k); }
    }
    for (const g of geo.groups.length ? geo.groups : [{ start: 0, count: geo.index.count, materialIndex: 0 }]) { out.addGroup(i, g.count, base + (g.materialIndex || 0)); for (let k = 0; k < g.count; k++) idx[i++] = geo.index.getX(g.start + k) + v; }
    mats.push(...own); v += n; if (route) ranges.push({ route, start: from, count: i - from });
  }
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); out.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); out.setIndex(new THREE.BufferAttribute(idx, 1)); out.computeBoundingBox(); out.computeBoundingSphere();
  return { geo: out, mats, ranges };
}
async function build(item, plain) {
  const host = await plain(item), U = pose(host?.u); if (!host || !U) return host; const inv = U.clone().invert(), at = ITEMS[item.id].at, list = [{ geo: host.geo, mats: host.mats, m: new THREE.Matrix4() }], anchors = new Map();
  for (const slot in at) { const p = new THREE.Vector3(...at[slot].slice(4)).applyMatrix4(inv); if (ITEMS[item.id].mounts[slot]) anchors.set(slot, p.toArray()); }
  for (const [slot, part] of shown(item)) { const rec = await (ITEMS[part.id].at ? build(part, plain) : plain(part)), u = pose(rec?.u); if (rec && u) list.push({ geo: rec.geo, mats: rec.mats, m: inv.clone().multiply(pose(at[slot])).multiply(u), route: slot }); }
  const { geo, mats, ranges } = merge(list), b = geo.boundingBox; return { ...host, geo, lods: [geo], mats, ranges, anchors, bbox: [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z] };
}
const kept = new Map(), KEEP = 12;
// 包住 ItemModels.model: 传进来的是装了附件的头盔就给合成的 (itemicons.js initIcons 调一次)
export function hookGear(models) {
  if (!models || models.gearHooked) return; models.gearHooked = true; const base = models.model.bind(models), plain = it => base(it.id);
  models.model = (input, held) => {
    if (!shown(input).length) return base(input, held); const key = signature(input); let job = kept.get(key);
    if (job) kept.delete(key); else job = build(input, plain).catch(e => { console.warn('gear model', key, e); kept.delete(key); return base(input.id); });
    kept.set(key, job); if (kept.size > KEEP) kept.delete(kept.keys().next().value); return job;
  };
}
// 拆装界面: 没装附件的也要有挂点和高亮分段; 转成图标那个角度 (拆装界面开头转着 180°, 见 workbenchView angle), 插板的点放在前后左右
let last = null; const FACE = { front_plate: [0, .08, -.45], back_plate: [0, .08, .45], left_side_plate: [-.45, -.1, 0], right_side_plate: [.45, -.1, 0] };
export async function gearBench(models, item) {
  const d = ITEMS[item.id], [src] = await Promise.all([d.at ? build(item, it => models.model(it.id)) : models.model(item.id), loadIconPivots()]); if (!src) return null;
  const pv = iconPivot(d.id), m = new THREE.Matrix4().makeRotationY(-Math.PI).multiply(new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion(...(pv?.q || [0, 0, 0, 1])))), geo = src.geo.clone().applyMatrix4(m), anchors = new Map(); last?.dispose(); last = geo; geo.computeBoundingBox();
  for (const [slot, p] of src.anchors || []) anchors.set(slot, new THREE.Vector3(...p).applyMatrix4(m).toArray());
  const c = geo.boundingBox.getCenter(new THREE.Vector3()), z = geo.boundingBox.getSize(new THREE.Vector3()); for (const slot in d.mounts) { const f = FACE[slot.toLowerCase()]; if (f && !anchors.has(slot)) anchors.set(slot, [c.x + f[0] * z.x, c.y + f[1] * z.y, c.z + f[2] * z.z]); }
  return { ranges: [], ...src, geo, lods: [geo], anchors };
}

// ---------- 戴在头上 ----------
// 人物的装备是按网格名字挂的 (characters.js)。附件没有单独的穿戴网格, 用地上那份: 物品根坐标 (x 取反) → 骨架坐标 = (z, y, −x) 再挪到头骨位置 (和 tools/export_pc_characters.py rigid_part 摆头盔的办法相同)
const WORN = 'gear@';
export const wornParts = (lib, helmet) => lib?.gearWorn ? shown(helmet).map(([slot, part]) => {
  const name = WORN + helmet.id + '@' + slot + '@' + part.id; lib.meta.meshes[name] ??= { kind: 'equip', slot: 'helmet', item: part.id, pc: true, rigid: true, mats: lib.gearWorn.packs.items.meta.meshes[ITEMS[part.id].id]?.mats?.map(m => WORN + m) || [] }; return name;
}) : [];
export function placeWorn(geo, host, slot, u, head, bone) {
  const m = new THREE.Matrix4().makeTranslation(head).multiply(new THREE.Matrix4().set(0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1)).multiply(slot ? pose(ITEMS[host].at[slot]) : new THREE.Matrix4()).multiply(pose(u)), n = geo.attributes.position.count, out = new THREE.BufferGeometry(), N = new THREE.Matrix3().getNormalMatrix(m), pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), si = new Uint8Array(n * 4), sw = new Uint8Array(n * 4), p = new THREE.Vector3();
  for (let k = 0; k < n; k++) { p.fromBufferAttribute(geo.attributes.position, k).applyMatrix4(m).toArray(pos, k * 3); p.fromBufferAttribute(geo.attributes.normal, k).applyMatrix3(N).normalize().toArray(nor, k * 3); si[k * 4] = bone; sw[k * 4] = 255; }
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); out.setAttribute('uv', geo.attributes.uv); out.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4)); out.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4, true)); out.setIndex(geo.index); for (const g of geo.groups) out.addGroup(g.start, g.count, g.materialIndex);
  out.computeBoundingBox(); out.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, .9, 0), 1.3); return out;
}
// chars = Characters, items = ItemModels (main.js 载完两边以后调一次)
export function hookWorn(chars, items) {
  if (!chars?.meta || !items?.packs?.items?.meta || chars.gearWorn) return; chars.gearWorn = items; const geometry = chars.geometry.bind(chars), material = chars.material.bind(chars), bone = chars.index.Base_HumanHead;
  chars.material = name => name?.startsWith(WORN) ? items.material(name.slice(WORN.length)) : material(name);
  chars.geometry = name => {
    if (!name?.startsWith(WORN) || chars.geo.has(name)) return geometry(name); const [, host, slot, part] = name.split('@');
    const job = items.model(part).then(rec => { if (!rec?.u) return null; const lods = rec.lods.map(g => placeWorn(g, host, slot, rec.u, chars.Pb[bone], bone)), b = lods[0].boundingBox; return { lods, bbox: [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z] }; }).catch(e => { console.warn('gear worn', name, e); return null; }); chars.geo.set(name, job); return job;
  };
}
