// doornav.js - 锁着的门在 Bot 的导航里就是墙。
// 依据 (PC 离线端场景数据, analysis/door_block/REPORT.md): 没锁的门每扇都有 NavMeshDoorLink, 锁着的一扇都没有; 离线端烘好的 NavMeshData 里
// 锁着的门洞也没有导航面 (海关 / 立交桥 / 工厂 90 扇全是)。所以离线端 Bot 不开锁着的门、也不从那里过。
// 我们的导航网格是给玩家烘的 (门洞都通), 所以这里把压着锁门门板的多边形临时当成不通: map.findCorridor 跳过它们,
// 被锁门隔开的房间各自一个区号 (zone)。和离线端不同的一处: 玩家用钥匙开锁以后, 这扇门马上变通 (离线端的网格是烘死的, 开锁后 Bot 仍不走)。
const SIDE = 0.15;   // 门板两端各放宽一点 (导航边离门框还有一个身位)

// 压着门板 (关着的位置) 的导航多边形
export function leafPolys(map, door) {
  const { vStart, verts: v } = map.nav, k = door.k; door.k = 0; const e = door.leafWorld(), lx = e.x - door.o.x, lz = e.z - door.o.z; door.k = k;
  const L = Math.hypot(lx, lz); if (!(L > 0)) return [];
  const ux = lx / L, uz = lz / L, y = door.o.y + door.ymin, near = new Set(), out = [];
  for (let s = -SIDE; s <= L + SIDE; s += .1) for (const p of map._cellPolys(door.o.x + ux * s, door.o.z + uz * s)) near.add(p);
  for (const p of near) {
    const a = vStart[p], b = vStart[p + 1]; let y0 = Infinity, y1 = -Infinity, lo = Infinity, hi = -Infinity, sl = Infinity, sh = -Infinity;
    const st = i => { const x = v[i * 3] - door.o.x, z = v[i * 3 + 2] - door.o.z; return [x * ux + z * uz, z * ux - x * uz]; };   // 沿门板 s, 离门板面 t
    for (let i = a; i < b; i++) {
      const [s1, t1] = st(i), [s2, t2] = st(i + 1 < b ? i + 1 : a); lo = Math.min(lo, t1); hi = Math.max(hi, t1); y0 = Math.min(y0, v[i * 3 + 1]); y1 = Math.max(y1, v[i * 3 + 1]);
      if (Math.abs(t1) <= .02) { sl = Math.min(sl, s1); sh = Math.max(sh, s1); }
      if ((t1 < 0) !== (t2 < 0)) { const s = s1 + (s2 - s1) * t1 / (t1 - t2); sl = Math.min(sl, s); sh = Math.max(sh, s); }
    }
    if (y1 < y - .6 || y0 > y + 1.5 || hi < -.02 || lo > .02 || sh < -SIDE || sl > L + SIDE) continue;
    out.push(p);
  }
  return out;
}

export class DoorNav {
  constructor(map, doors) { this.map = map; this.doors = doors; this.polys = new Map(); this.bar = new Uint8Array(map.nav.n); this.zone = new Int32Array(map.nav.n); this.rebuild(); }
  // 每局开始 (doors.reset) 重算: 锁着的门压着的多边形 → 不通, 再给剩下的分区
  rebuild() {
    const { n, lStart, lnb, low } = this.map.nav, bar = low ? (this.bar.set(low), this.bar) : this.bar.fill(0), zone = this.zone.fill(-1); this.parent = []; const st = [];
    for (const d of this.doors.list) { if (!d.solid || !d.locked) continue; let a = this.polys.get(d); if (!a) this.polys.set(d, a = leafPolys(this.map, d)); for (const p of a) bar[p]++; }
    for (let s = 0; s < n; s++) {
      if (zone[s] >= 0 || bar[s]) continue; const c = this.parent.length; this.parent.push(c); zone[s] = c; st.push(s);
      while (st.length) { const p = st.pop(); for (let l = lStart[p]; l < lStart[p + 1]; l++) { const q = lnb[l]; if (zone[q] < 0 && !bar[q]) { zone[q] = c; st.push(q); } } }
    }
  }
  _find(c) { const P = this.parent; while (P[c] !== c) c = P[c] = P[P[c]]; return c; }
  // 多边形所在的区; 压着锁门的 = -1
  zoneOf(p) { const c = p >= 0 ? this.zone[p] : -1; return c === undefined || c < 0 ? -1 : this._find(c); }
  // 两处走不走得到 (站在锁门底下的按能走算, 交给寻路)
  joined(a, b) { const x = this.zoneOf(a), y = this.zoneOf(b); return x < 0 || y < 0 ? y >= 0 || !this.bar[b] : x === y; }
  // 开锁: 门洞的多边形恢复通行, 两边的区并起来
  unlock(d) {
    const { lStart, lnb } = this.map.nav, a = this.polys.get(d); if (!a) return;
    for (const p of a) if (this.bar[p] && !--this.bar[p]) { const c = this.parent.length; this.parent.push(c); this.zone[p] = c; }
    for (const p of a) if (!this.bar[p]) for (let l = lStart[p]; l < lStart[p + 1]; l++) { const q = this.zoneOf(lnb[l]), c = this.zoneOf(p); if (q >= 0 && q !== c) this.parent[Math.max(q, c)] = Math.min(q, c); }
  }
}
