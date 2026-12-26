// lootjob.js - 开局几百件散落物怎么摆 (lootplace.js: 翻到站稳 + 几十上百条射线贴着面放) 在后台线程算。联想 Y700 储备站开局这一段在主线程上要 0.9 秒, 连着卡
//   LootPlacer 主线程这头 (raid.placeLoose 用); LootTable 线程里那头。两边调的是同一个 placeOn, 数据是同一份碰撞包的拷贝, 结果逐位一样
//   只管开局这一批: 最后一件摆完 1.5 秒后线程关掉、内存还掉; 以后丢出来的东西照旧当场算。线程不可用时 make() 返回 null
import * as THREE from '../lib/three.module.js';
import { placeOn } from './lootplace.js';
import { ShotWorld } from './shotworld.js';
import { fieldHeight } from './pcterrain.js';
import { pool } from './workpool.js';
const KEEP = 1500, BIG = 1500, ROOM = 12e6;   // 顺手把大模型 (面数超过 BIG) 和摆放时用到的射线加速树带回主线程, 最多 ROOM 字节: 免得战局里第一次打到 / 看到那台车时现建卡一下
const pack = w => ({ shapes: w.models[0].points.buffer, offsets: w.models.map(m => m.points.byteOffset - 8), inst: w.f.buffer, count: w.count });
const unpack = d => d && new ShotWorld({ shapes: { offsets: d.offsets }, instances: { count: d.count, stride: 76 }, physicsLayers: true }, d.shapes, d.inst);

const prebuild = models => ShotWorld.prototype.prebuild.call({ models });
// 一个碰撞包的全部射线加速树在后台建 (挡人包, map.loadMoveCover; 平板上约 0.07 秒)。没到之前谁要用就当场建自己那一个, 和以前一样
export function buildTrees(world, from = pool) {
  const local = () => { world.prebuild(); return null; }; if (!from.ready || !world.models.length) return local(); const d = pack(world);
  return from.run('trees', { shapes: d.shapes, offsets: d.offsets }, [], local).then(T => { for (const [i, b] of T || []) world.models[i].bvh ||= b; });
}
export const modelTrees = d => { const w = unpack({ ...d, inst: new ArrayBuffer(0), count: 0 }); w.prebuild(); return w.models.flatMap((m, i) => m.bvh ? [[i, m.bvh]] : []); };

export class LootPlacer {
  static make(map, from = pool) {
    const S = map.shotCover, T = map.pcTerrain; if (!S?.physicsLayers || !S.models.length || map.terrain && !T || map.moveCover && !map.moveCover.models.length) return null;   // 只有离线端碰撞包的图; Lite 地形的不管
    const h = from.hold(); return h && new LootPlacer(map, h);
  }
  constructor(map, held) {
    this.map = map; this.h = held; this.ok = true; this.sent = new WeakMap(); this.n = 0; this.left = 0; this.stats = { placed: 0, local: 0, trees: 0 }; const T = map.pcTerrain, t0 = performance.now();
    // 复制过去 (主线程自己还要用)
    this.open = held.call('lootOpen', { shot: pack(map.shotCover), move: map.moveCover ? pack(map.moveCover) : null, field: T ? T.tiles.map(t => ({ res: t.res, pos: t.pos, cell: t.cell, cellZ: t.cellZ, H: t.H, holes: t.holes })) : null }).catch(e => this.lose(e)); this.stats.sendMs = +(performance.now() - t0).toFixed(1); this.idle();
  }
  lose(e) { if (this.ok) console.warn('loot worker', e?.message || e); this.ok = false; this.h.close(); }
  // → Promise<placeOn 的结果>。中途线程没了: 剩下的一件一件隔开做 (line), 不挤在同一帧里
  async place(geo, u, spot) {
    const local = () => { this.stats.local++; return placeOn(this.map, geo, u, spot); }; if (!this.ok) return local(); this.left++; clearTimeout(this.timer);
    try {
      let id = this.sent.get(geo); if (id === undefined) { this.sent.set(geo, id = ++this.n); const at = geo.attributes.position.array; let p = this.sent.get(at); const pos = p === undefined ? at : null; if (p === undefined) this.sent.set(at, p = id); this.h.call('lootMesh', { id, p, pos, index: geo.index?.array || null }).catch(e => this.lose(e)); }
      const r = await this.h.call('lootPlace', { id, u, spot }); this.stats.placed++; return { ...r, q: new THREE.Quaternion(...r.q), p: new THREE.Vector3(...r.p) };
    } catch (e) { this.lose(e); await (this.line = (this.line || Promise.resolve()).then(() => new Promise(r => setTimeout(r)))); return local(); } finally { this.left--; this.idle(); }
  }
  idle() { clearTimeout(this.timer); if (!this.left && this.ok) this.timer = setTimeout(() => this.close(), this.stats.placed ? KEEP : 20000); }
  async close() {
    if (!this.ok || this.left) return; this.ok = false;
    try { const T = await this.h.call('lootTrees', { big: BIG, room: ROOM }); for (const k of ['shot', 'move']) { const W = k === 'shot' ? this.map.shotCover : this.map.moveCover; for (const [i, bvh] of T[k]) if (W?.models[i] && !W.models[i].bvh) { W.models[i].bvh = bvh; this.stats.trees++; } } } catch (e) { console.warn('loot worker', e.message); } this.h.close(); this.done = true;
  }
}
export class LootTable {
  constructor(d) { const F = d.field; this.count = d.shot.count; this.geo = new Map(); this.pos = new Map(); this.map = { shotCover: unpack(d.shot), moveCover: unpack(d.move), pcTerrain: !!F, terrainHeight: F ? (x, z) => fieldHeight(F, x, z) : null }; }
  mesh({ id, p, pos, index }) { if (pos) this.pos.set(p, pos); this.geo.set(id, { userData: {}, attributes: { position: { array: this.pos.get(p) } }, index: index && { array: index } }); }
  place({ id, u, spot }) { const r = placeOn(this.map, this.geo.get(id), u, spot); return { q: r.q.toArray(), p: r.p.toArray(), x: r.x, y: r.y, z: r.z, grounded: r.grounded }; }
  trees({ big, room }) { const out = { shot: [], move: [] }; let n = 0; for (const [k, W] of [['move', this.map.moveCover], ['shot', this.map.shotCover]]) if (W) { const L = W.models.map((m, i) => [i, m]).filter(([, m]) => m.idx.length / 3 > big || m.bvh).sort((a, b) => b[1].idx.length - a[1].idx.length); for (const [i, m] of L) { if (n > room) break; prebuild([m]); n += m.bvh.box.byteLength + m.bvh.info.byteLength + m.bvh.order.byteLength; out[k].push([i, m.bvh]); } } return out; }
}
