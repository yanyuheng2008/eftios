// jobs.js - 线程池里跑的活 (workpool.js 起的 Worker 的入口)。算法都是原模块里的同一份, 不另写
//   用到的代码先载齐了才报「好了」(up): 网慢时主线程照常自己做, 不会有活卡在等代码上; 有一个载不到就报 down, 池子当它没起来
//   收 { id, kind, data } → 回 { id, out, ms } 或 { id, error }; out 里的缓冲整块转回去, 不复制
import { speed } from './workpool.js';
import { inflateHere } from './unpack.js';
let loot = null; const buffers = o => { const s = new Set(), go = v => { if (!v || typeof v !== 'object') return; if (v instanceof ArrayBuffer) s.add(v); else if (ArrayBuffer.isView(v)) s.add(v.buffer); else for (const k in v) go(v[k]); }; go(o); return [...s]; };
let tex, lamps, terrain, lootjob; const load = async () => { [tex, lamps, terrain, lootjob] = await Promise.all([import('./texstream.js'), import('./lampbricks.js'), import('./pcterrain.js'), import('./lootjob.js')]); };
export const JOBS = {
  speed: ms => speed(ms),
  unpack: buf => inflateHere(buf),
  dxt: d => tex.readDxt(d.buf ?? d, d.edge),
  bricks: buf => lamps.unpackBricks(buf),
  terrain: tiles => terrain.PcTerrain.shape(tiles),
  trees: d => lootjob.modelTrees(d),
  // 散落物摆放: 借走的线程里留着碰撞包和地形高度 (lootjob.js)
  lootOpen: d => { loot = new lootjob.LootTable(d); return loot.count; },
  lootMesh: d => loot.mesh(d), lootPlace: d => loot.place(d), lootTrees: d => loot.trees(d),
};
if (typeof document === 'undefined' && typeof postMessage === 'function') {
  globalThis.onmessage = async e => { const { id, kind, data } = e.data, t = performance.now(); try { const out = await JOBS[kind](data); postMessage({ id, out, ms: performance.now() - t }, buffers(out)); } catch (err) { postMessage({ id, error: String(err?.stack || err).slice(0, 400) }); } };
  load().then(() => postMessage({ up: true }), e => postMessage({ down: '代码没载到: ' + String(e?.message || e).slice(0, 200) }));
}
