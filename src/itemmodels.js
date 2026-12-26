// itemmodels.js - 物品 (SM_Loot) 与原版武器库完整枪模 (SM_<Weapon>) 的按需加载与复用
import * as THREE from '../lib/three.module.js';
import { applyWeaponFinish, weaponFinish } from './weaponFinish.js';
import { parseSMB } from './meshworld.js';
import { ITEMS } from './items.js';
import { BotGuns } from './botguns.js';
import { loadBotKits } from './botkit.js';
import { assemble } from './assembly.js';
import { collimatorMaterial } from './optic.js';
import { PartModels } from './partModels.js';
import { standard, restoreItem, signature } from './itemTree.js';
import { WeaponRig } from './weaponRig.js';
import { touch, lastUse, texUnits, geoBytes, freeGeos } from './assetKeep.js';   // 跨局留着的按字节设上限
const ASTC_FMT = { '4x4': THREE.RGBA_ASTC_4x4_Format, '5x5': THREE.RGBA_ASTC_5x5_Format, '6x6': THREE.RGBA_ASTC_6x6_Format, '8x8': THREE.RGBA_ASTC_8x8_Format }, astcFormat = b => b && ASTC_FMT[b.join('x')] || THREE.RGBA_ASTC_8x8_Format;
// .astc 容器 ('ASTC' u8 块宽 u8 块高 u16 mip 数 u32 宽 u32 高, 每级 u32 宽 高 字节数 + 数据) 填进空壳贴图; 块大小以文件头为准
export function fillASTC(t, buf) {
  const dv = new DataView(buf); if (dv.getUint32(0, true) !== 0x43545341) throw Error('bad .astc'); const nm = dv.getUint16(6, true), mips = []; let o = 16;
  for (let i = 0; i < nm; i++) { const w = dv.getUint32(o, true), h = dv.getUint32(o + 4, true), sz = dv.getUint32(o + 8, true); o += 12; mips.push({ data: new Uint8Array(buf, o, sz), width: w, height: h }); o += sz; }
  t.format = astcFormat([dv.getUint8(4), dv.getUint8(5)]); t.mipmaps = mips; t.image = { width: mips[0].width, height: mips[0].height }; if (nm === 1) t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
}
// 没有 .astc 的: 同一个贴图对象改成普通图片 (还没传过显卡, 可以改)。材质已经拿着它了, 不能换对象
export const fallbackImage = (t, url) => new Promise(done => new THREE.ImageLoader().load(url, img => { t.isCompressedTexture = false; t.format = THREE.RGBAFormat; t.mipmaps = []; t.generateMipmaps = true; t.image = img; t.needsUpdate = true; done(); }, undefined, e => { console.warn('texture', url, e); done(); }));

export class ItemModels {
  // base: assets/items; weaponsBase: assets/weapons (tools/export_weapons.py, 可缺省)
  constructor(base, renderer, weaponsBase = base.replace(/items\/?$/, 'weapons')) {
    this.packs = { items: { base, meta: null }, weapons: { base: weaponsBase, meta: null }, offline: { base: weaponsBase + '/offline', meta: null } };
    this.assemblies=new PartModels(this);
    this.renderer = renderer; this.astc = !!renderer.extensions.get('WEBGL_compressed_texture_astc'); this.geo = new Map(); this.loading = new Map(); this.mats = new Map(); this.tex = new Map(); this.loader = new THREE.TextureLoader();
  }
  get meta() { return this.packs.items.meta; }
  async load() {
    this.packs.items.meta = await (await fetch(`${this.packs.items.base}/items_assets.json`)).json();
    // 收纳箱 / 任务物品 / 部分弹药的定义里没有 mesh 标记, 有离线端网格的在这里补上 (tools/export_offline_items.py --extra)
    for (const d of Object.values(ITEMS)) if (!d.mesh && this.packs.items.meta.meshes[d.id]?.file) d.mesh = true;
    try { const r = await fetch(`${this.packs.weapons.base}/weapons.json`); if (r.ok) this.packs.weapons.meta = await r.json(); } catch (e) { console.warn('weapons pack', e); }
    const offline = await fetch(`${this.packs.offline.base}/manifest.json`);
    if (offline.ok) { const m = await offline.json(); this.packs.offline.meta = { ...m, meshes: m.items }; }
    const rig = await fetch(`${this.packs.offline.base}/partrig.json`).catch(() => null);   // 离线端配件装配数据 (tools/export_part_rig.py)
    if (rig?.ok) this.assemblies.rig = new WeaponRig(await rig.json());
    if (this.packs.offline.meta && this.assemblies.rig) { this.bots = new BotGuns(this); await loadBotKits(); }   // Bot 的配装和它们用的粗模枪
    const grips = await fetch(`${this.packs.weapons.base}/grips.json`);
    if (!grips.ok) throw Error('Missing source weapon grips');
    this.grips = await grips.json();
    return this;
  }
  texture(name, pack = 'items') {
    const key = pack + ':' + name; if (this.tex.has(key)) return touch(this.tex.get(key)); const P = this.packs[pack]; const tm = P.meta.textures[name]; if (!tm) return null; let t, ready;
    if (this.astc && (!tm.raw || tm.fallback === 'jpg')) {   // raw = 离线端枪和配件: 清单里没有块大小 (在 .astc 头里), 也可能还没转 (tools/transcode_guns_astc.py) → 退回 JPG
      t = new THREE.CompressedTexture([], tm.w, tm.h, astcFormat(tm.block), THREE.UnsignedByteType); t.minFilter = THREE.LinearMipmapLinearFilter; const url = `${P.base}/tex/${name}`;
      ready = fetch(url + '.astc').then(r => { if (!r.ok) throw Error('HTTP ' + r.status); return r.arrayBuffer(); }).then(buf => fillASTC(t, buf)).catch(e => tm.raw ? fallbackImage(t, `${url}.${tm.fallback}`) : console.warn('texture', name, e)); }
    else ready = new Promise(done => { t = this.loader.load(`${P.base}/tex/${name}.${tm.fallback}`, done, undefined, done); });
    t.userData.ready = ready;   // 物品图标 (itemicons.js) 等贴图到齐再渲染
    t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; this.tex.set(key, t); return touch(t);
  }
  material(name, pack = 'items') {
    const key = pack + ':' + name; if (this.mats.has(key)) { const o = this.mats.get(key); touch(o); touch(o.map); return o; } const m = this.packs[pack].meta.materials[name] || {}; const tex = m.base ? this.texture(m.base, pack) : null; const mode = m.mode || 'opaque'; let mat;
    if (mode === 'reticle') mat = new THREE.MeshBasicMaterial({ map: tex, color: tex ? 0xffffff : 0xff2a1a, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });   // 红点/全息准星
    else if (mode === 'collimator' && m.mark) mat = collimatorMaterial(new THREE.TextureLoader().load(`${this.packs[pack].base}/optic/${m.mark}`), m);   // PC 离线端红点 / 全息 (optic.js)
    else if (mode === 'glass') mat = new THREE.MeshLambertMaterial({ color: 0x9ab0c0, transparent: true, opacity: 0.22, depthWrite: false });
    else { mat = new THREE.MeshLambertMaterial({ map: tex, color: tex ? 0xffffff : 0x777777 }); if (mode === 'masked') { mat.alphaTest = 0.4; mat.side = THREE.DoubleSide; } }
    if (m.tint && mat.color && mode !== 'reticle' && !(mode === 'glass' && m.shader)) mat.color.setRGB(m.tint[0], m.tint[1], m.tint[2]);   // 原版 Tint (线性), 无贴图的部件即纯色
    if (mode === 'invisible') mat.visible = false;
    applyWeaponFinish(mat,weaponFinish(pack,m));
    mat.name = name; this.mats.set(key, mat); return touch(mat);
  }
  // 返回 Promise<{geo, lods, mats, bbox}>; 有 model 字段的武器用原版武器库整枪, 否则用掉落网格; 同一物品共享几何与材质
  model(input, held = false) {
    if (held === 'bot' && this.bots && input?.id) return this.bots.get(input);   // Bot 手里 / 尸体旁那把改过的枪 (botguns.js)
    const itemKey=input?.id || input;
    const d = ITEMS[itemKey];
    // assembled (AA-12): 整枪网格上焊着的是弹鼓, 不是出厂那只弹匣, 所以每次都按实际配件现拼
    if (d?.piece || d?.assembled || d?.build && input?.mods && !standard(input)) {
      return this.assemblies.get(d.assembled && !input?.mods ? restoreItem({id:itemKey}) : input?.id ? input : {id:itemKey}).catch(e=>{console.warn('assembly',itemKey,e);return null;});
    }
     if (!d || !d.mesh) return Promise.resolve(null);
    const W = this.packs.weapons.meta; const om = (held || d.useOfflineMesh !== false) && d.offlineModel && this.packs.offline.meta?.meshes[d.offlineModel];
    const wm = om || (d.model && W && W.meshes[d.model]);
    // Different card encodings can use the same offline model, never the same key ID.
    const pack = om ? 'offline' : wm ? 'weapons' : 'items'; const id = om ? d.offlineModel : wm ? d.model : d.samePrefab || d.id; const key = pack + ':' + id;
    if (this.geo.has(key)) return Promise.resolve(this.use(this.geo.get(key))); if (this.loading.has(key)) return this.loading.get(key);
    const mm = wm || this.packs.items.meta.meshes[id]; if (!mm || mm.ok === false) return Promise.resolve(null);
    const p = fetch(`${this.packs[pack].base}/meshes/${mm.file || id}.bin`).then(   // file: 离线端预制体网格 pc/<id> (tools/export_offline_items.py)
r => r.arrayBuffer()).then(buf => { const lods = parseSMB(buf); const mats = (mm.mats || []).map(n => this.material(n, pack)); if (!mats.length) mats.push(this.material('', pack)); const rec = (!wm && assemble(itemKey, lods, mats)) || { geo: lods[0], lods, mats, bbox: mm.bbox, full: !!wm, u: wm ? null : mm.u }; if (om) { rec.offline = true; rec.partsFile = om.parts; rec.partsBase = this.packs.offline.base; } rec.gripSource = this.grips.items[d.offlineModel || d.model]; this.geo.set(key, rec); this.loading.delete(key); return this.use(rec); }).catch(e => { console.warn('item model', id, e); this.loading.delete(key); return null; });
    this.loading.set(key, p); return p;
  }
  // 刚用过: 先记模型、再记材质和贴图 (次序有讲究, 见 assetKeep.js)
  use(rec) { if (rec) { touch(rec); for (const m of rec.mats) { touch(m); touch(m.map); } } return rec; }
  // 已经载好的那几份 (不去下载): 掉落 / 拿在手里的整枪、按实际配件拼的 (每个倍镜档位一份)
  loaded(item) { const d = ITEMS[item?.id]; if (!d) return []; const out = ['items:' + d.id, 'offline:' + d.offlineModel, 'weapons:' + d.model].map(k => this.geo.get(k)); if (d.build || d.piece || d.assembled) { const s = signature(item); for (const [k, r] of this.assemblies.ready) if (k === s || k.startsWith(s + '#')) out.push(r); } return out.filter(Boolean); }
  pin(items) { for (const it of items) for (const r of this.loaded(it)) this.use(r); }
  // 放得掉的 (assetKeep.js sweep): 一份模型的网格、一张贴图连同用它的材质
  kept() {
    const out = texUnits(this.tex, this.mats), add = (map, k, r) => { const l = [r.geo, ...(r.lods || [])]; out.push({ at: lastUse(r), bytes: geoBytes(l), drop() { map.delete(k); freeGeos(l); } }); };
    for (const [k, r] of this.geo) if (r) add(this.geo, k, r); for (const [k, r] of this.assemblies.ready) if (r) add(this.assemblies.ready, k, r); freeGeos(this.assemblies.late.splice(0)); return out;
  }
  // 武器持握姿态: 掉落枪模与导出的整枪统一为 立姿、枪口朝 +X、上方 +Y; 绕 Y 转 +90° 即枪口朝 -Z
  static weaponPose(rec) {
    if (rec.pose) return rec.pose; const bb = rec.bbox; const c = [(bb[0] + bb[3]) / 2, (bb[1] + bb[4]) / 2, (bb[2] + bb[5]) / 2];
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    rec.pose = { q, center: c, length: bb[3] - bb[0], height: bb[4] - bb[1], grip: ItemModels.placeGrip(rec.gripSource, c, q) }; return rec.pose;
  }
  static placeGrip(src, c, q) {
    const grip=src ? {source:src.source,pistol:src.pistol} : null;
    if(grip) for(const side of ['R','L']) grip[side]={
      p:new THREE.Vector3(...src[side].p).sub(new THREE.Vector3(...c)).applyQuaternion(q),
      q:q.clone().multiply(new THREE.Quaternion(...src[side].q)),fingers:src[side].fingers};
    return grip;
  }
  // Full-body hands and the offline mesh must come from the same prefab, not a donor weapon.
  // 左手按实际装的护木 / 前握把来 (weaponRig.heldGrip); 没有握点的枪 (手枪等) 用预制体自带的
  heldGrip(input, rec, base) {
    const rig=this.assemblies.rig, key=input?.id || input; if (!rig || !rec.gripSource || !ITEMS[key]?.build) return base.grip;
    const src=rig.heldGrip(input?.mods ? input : restoreItem({id:key}),rec.gripSource); return src===rec.gripSource ? base.grip : ItemModels.placeGrip(src,base.center,base.q);
  }
  createHeld(input, character, lod = 0, held = true) {
    const g=this.create(input,lod,(group,rec,mesh)=>{
      const base=ItemModels.weaponPose(rec), pose={...base,grip:this.heldGrip(input,rec,base)};group.userData.weaponGrip=pose.grip;if(!pose.grip)throw Error('Missing native grip for '+(input?.id||input));mesh.position.set(...pose.center.map(x=>-x));group.quaternion.copy(pose.q);
      if(character.gun.children.includes(group)) character.gunDim={L:pose.length,h:pose.height,pistol:pose.grip?.pistol ?? /pistol/i.test(ITEMS[input?.id||input]?.sub||''),grip:pose.grip};
    },held);
    character.setWeapon(g);return g;
  }
  // 第一人称: 按实际配件装配的枪 (weaponRig.js); modes = {瞄具路由: 倍镜档位}
  createRigged(item, modes, onReady) {
    const g = new THREE.Group(); g.name = 'item:' + item.id;
    g.userData.ready = this.assemblies.get(item, modes).then(rec => { if (!rec) return; const mesh = new THREE.Mesh(rec.geo, rec.mats.length === 1 ? rec.mats[0] : rec.mats); g.add(mesh); g.userData.bbox = rec.bbox; g.userData.lods = rec.lods; g.userData.mesh = mesh; onReady?.(g, rec, mesh); }).catch(e => console.warn('rigged weapon', item.id, e));
    return g;
  }
  // 创建一个可放入场景的 Mesh (异步填充几何); onReady(group, rec, mesh) 可选
  create(itemKey, lod = 0, onReady, held = false) {
    const g = new THREE.Group(); g.name = 'item:' + (itemKey?.id || itemKey);
    g.userData.ready = this.model(itemKey, held).then(rec => { if (!rec) return; const geo = rec.lods[Math.min(lod, rec.lods.length - 1)]; const mesh = new THREE.Mesh(geo, rec.mats.length === 1 ? rec.mats[0] : rec.mats); g.add(mesh); g.userData.bbox = rec.bbox; g.userData.lods = rec.lods; g.userData.mesh = mesh; g.userData.weaponGrip=ItemModels.weaponPose(rec).grip; onReady?.(g, rec, mesh); });
    return g;
  }
}
