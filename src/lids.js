// lids.js - 容器盖子 / 抽屉开合 (PC 离线端 LootableContainer = WorldInteractiveObject: 盖子绕 DoorAxis 从 CloseAngle 转到 OpenAngle,
// 抽屉 / 盒盖的本地位置从 ClosedPosition 移到 OpenPosition; OpenSound / ShutSound / SqueakSound)
// 数据: assets/maps/<map>/loot.json 的 containers[i].lid (tools/install_unity_loot.py):
//   s / c / o = 场景保存时 / 关 / 开 时这块的世界矩阵 (本项目坐标, 行优先), parts [{n 网格名, t 场景里的位置}], snd, roll [开, 吱呀, 关 听距]。
// 做法: 盖子 / 抽屉本来就是地图里的静态实例 (离线端地图包按 Unity 场景原样摆), 按网格名 + 位置 (2 cm 内) 找到它们,
//   开合时把实例矩阵换成 M(k)·s⁻¹·原矩阵 (M(k) 在 c 和 o 之间插值), 经 world.setInstanceMatrix 写进 e.mats (meshworld 每帧从 e.mats
//   拷可见实例的矩阵, 块 B 约定保持), 不用拆网格。Lite 地图网格名不同, 找不到实例 → 那张图不动 (只有离线端地图包有开盖)。
// 开合时长: 原版由交互动作驱动 (IL2CPP 代码里, 字段没有), 这里取 0.5 s; 打开后一直开着 (原版搜过的容器也保持打开)。
import * as THREE from '../lib/three.module.js';

export const LID_TIME = 0.5;
const _m = new THREE.Matrix4(), _w = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3();

export class Lids {
  constructor(world, records = []) {
    this.list = new Map(); this.audio = null; this.listener = null; this.matched = 0; this.missing = 0; this.world = world;
    if (!world?.meshes) return;
    const byName = new Map();
    // 镜像摆放的实例用网格的镜像副本, 名字多一个 _m (tools/export_pc_map.py), 按原名归在一起
    for (const e of world.meshes) { let n = e.md?.name; if (!n || !e.mats || !e.n) continue; if (n.endsWith('_m') && !byName.has(n)) n = n.slice(0, -2); if (!byName.has(n)) byName.set(n, []); byName.get(n).push(e); }
    records.forEach((r, idx) => {
      const L = r.lid; if (!L) return;
      const parts = [];
      for (const p of L.parts) {
        let best = null, bd = 0.02;
        for (const e of byName.get(p.n) || []) for (let k = 0; k < e.n; k++) {
          const o = k * 16, d = Math.hypot(e.mats[o + 12] - p.t[0], e.mats[o + 13] - p.t[1], e.mats[o + 14] - p.t[2]);
          if (d < bd) { bd = d; best = { e, k }; }
        }
        if (best && !parts.some((x) => x.e === best.e && x.k === best.k)) parts.push({ ...best, w0: new THREE.Matrix4().fromArray(best.e.mats, best.k * 16) });
      }
      if (!parts.length) { this.missing++; return; }
      this.matched++;
      const sInv = new THREE.Matrix4().set(...L.s).invert();
      const pc = new THREE.Vector3(), qc = new THREE.Quaternion(), sc = new THREE.Vector3(), po = new THREE.Vector3(), qo = new THREE.Quaternion(), so = new THREE.Vector3();
      new THREE.Matrix4().set(...L.c).decompose(pc, qc, sc); new THREE.Matrix4().set(...L.o).decompose(po, qo, so);
      this.list.set(idx, { idx, parts, sInv, pc, qc, sc, po, qo, so, k: 0, target: 0, snd: L.snd || null, roll: L.roll || null, pos: new THREE.Vector3(L.s[3], L.s[7], L.s[11]) });
    });
    this.reset();
  }
  // 开局全部关上 (场景里有的是开着保存的)
  reset() { for (const l of this.list.values()) { l.k = l.target = 0; this.apply(l); } }
  has(idx) { return this.list.has(idx); }
  // 掀盖绕横轴转。排除纯平移抽屉，以及沿竖轴转的侧门。
  hinged(idx) {
    const l=this.list.get(idx);if(!l)return false;
    const q=l.qo.clone().multiply(l.qc.clone().invert());
    return q.x*q.x+q.z*q.z>1e-5;
  }
  isOpen(idx) { return (this.list.get(idx)?.target ?? 0) > 0.5; }
  open(idx) { const l = this.list.get(idx); if (!l || l.target === 1) return false; l.target = 1; this.sound(l, 'open'); return true; }
  close(idx) { const l = this.list.get(idx); if (!l || l.target === 0) return false; l.target = 0; this.sound(l, 'close'); return true; }
  update(dt, cam) {
    if (cam) this.listener = cam;
    for (const l of this.list.values()) {
      if (l.k === l.target) continue;
      const step = dt / LID_TIME; l.k = l.target > l.k ? Math.min(l.target, l.k + step) : Math.max(l.target, l.k - step);
      this.apply(l);
      if (l.k === 0 && l.target === 0) this.sound(l, 'shut');
    }
  }
  // M(k) = 关 / 开插值 (平移线性、旋转球面插值, 单轴转动时等于按比例转角); 实例矩阵 = M(k)·s⁻¹·原矩阵
  apply(l) {
    const e = smooth(l.k);
    _p.lerpVectors(l.pc, l.po, e); _q.slerpQuaternions(l.qc, l.qo, e); _s.lerpVectors(l.sc, l.so, e);
    _m.compose(_p, _q, _s).multiply(l.sInv);
    if (l.carrier) { _m.premultiply(l.carrier); l.onPose?.(_m); }
    // 块 B 的正式接口 world.setInstanceMatrix(meshId, k, m) (meshworld.js); 没有时直接写 e.mats
    const w = this.world;
    for (const p of l.parts) { _w.multiplyMatrices(_m, p.w0); if (!(w?.setInstanceMatrix && p.e.id != null && w.setInstanceMatrix(p.e.id, p.k, _w))) _w.toArray(p.e.mats, p.k * 16); }
  }
  // 开 = OpenSound + SqueakSound (同一组只放一次), 关 = SqueakSound, 关到底 = ShutSound; 按听距线性衰减 (audio.doorCue, doors 组)
  sound(l, kind) {
    const a = this.audio, s = l.snd; if (!a?.doorCue || !s) return;
    const c = this.listener, dist = c ? Math.hypot(l.pos.x - c.x, l.pos.y - c.y, l.pos.z - c.z) : 0;
    const pick = (list, roll) => { if (!list?.length) return; const g = Math.max(0, 1 - dist / (roll || 35)); if (g > 0) a.doorCue(list[Math.floor(Math.random() * list.length)], g); };
    if (kind === 'shut') { pick(s.shut, l.roll?.[2]); return; }
    if (kind === 'open') pick(s.open, l.roll?.[0]);
    if (!(kind === 'open' && s.open && s.squeak?.join() === s.open.join())) pick(s.squeak, l.roll?.[1]);
  }
}
const smooth = (x) => x * x * (3 - 2 * x);
