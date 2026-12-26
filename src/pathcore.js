// pathcore.js - 导航网格上的 A* (map.findCorridor 用)。不引用任何东西, 以后要搬进 Worker 也能直接用
//   以前每次新建两个 Map、一个 Set、每个候选一个小数组, 搜满 6000 个多边形要产生几兆垃圾; 这里复用定长数组。
//   slot: 多边形 → 这一次搜索里的编号 (稀疏集: poly[slot[p]] === p 且 slot[p] < cnt 才算见过, 不用每次清空), 每个多边形只占 4 字节
export class PathCore {
  constructor(nav) { this.nav = nav; this.slot = new Uint32Array(nav.n); this.cnt = 0; this.room(8192); this.hk = new Float64Array(8192); this.hv = new Int32Array(8192); this.hn = 0; }
  room(n) { const o = this, grow = (T, k) => { const a = new T(n); if (o[k]) a.set(o[k]); o[k] = a; }; grow(Int32Array, 'poly'); grow(Float64Array, 'g'); grow(Int32Array, 'came'); grow(Int32Array, 'link'); grow(Uint8Array, 'shut'); }
  // p 在这次搜索里的编号, 没见过就新开一个 (g = 无穷大)
  at(p) { let s = this.slot[p]; if (s < this.cnt && this.poly[s] === p) return s; if (this.cnt === this.poly.length) this.room(this.cnt * 2); s = this.cnt++; this.slot[p] = s; this.poly[s] = p; this.g[s] = Infinity; this.shut[s] = 0; return s; }
  push(v, k) { if (this.hn === this.hk.length) { const a = new Float64Array(this.hn * 2), b = new Int32Array(this.hn * 2); a.set(this.hk); b.set(this.hv); this.hk = a; this.hv = b; } const { hk, hv } = this; let i = this.hn++; while (i) { const p = i - 1 >> 1; if (hk[p] <= k) break; hk[i] = hk[p]; hv[i] = hv[p]; i = p; } hk[i] = k; hv[i] = v; }
  pop() { const { hk, hv } = this, r = hv[0], n = --this.hn, k = hk[n], v = hv[n]; let i = 0; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && hk[c + 1] < hk[c]) c++; if (hk[c] >= k) break; hk[i] = hk[c]; hv[i] = hv[c]; i = c; } hk[i] = k; hv[i] = v; return r; }
  // 展开一个多边形。单独一个函数: 每次搜索调几千次, Safari 才会把它编成快代码
  open(c, tx, tz, bar, floor) {
    const { cx, cz, lStart, lnb, lpt, low } = this.nav, cur = this.poly[c], gc = this.g[c], ax = cx[cur], az = cz[cur];
    for (let l = lStart[cur], e = lStart[cur + 1]; l < e; l++) {
      const nb = lnb[l]; if (bar && bar[nb] || low && low[nb]) continue;
      const s = this.at(nb); if (this.shut[s]) continue;
      const px = lpt[l * 3], pz = lpt[l * 3 + 2], bx = cx[nb], bz = cz[nb];
      const ng = gc + Math.hypot(ax - px, az - pz) + Math.hypot(px - bx, pz - bz);
      if (ng < this.g[s]) {
        this.g[s] = ng; this.came[s] = c; this.link[s] = l;
        this.push(s, ng + this.estimate(nb, tx, tz, floor));
      }
    }
  }
  // 追击需要绕远时优先向目标楼层扩展。高差 1 m 折合约 6 m 绕行，启发项权重 2。
  // 只调整候选顺序，经过哪些门、能不能走、实际路程代价仍由原来的网格决定。
  estimate(p, tx, tz, floor) {
    const { cx, cy, cz } = this.nav, d = Math.hypot(cx[p] - tx, cz[p] - tz);
    return floor === undefined ? d : 2 * (d + 6 * Math.abs(cy[p] - floor));
  }
  // 超长绕行（灯塔海湾等）：同一起点、同一目标下次重试时从上次的候选继续。
  // 每张图只留最近一条，最多 4 轮。只存碰过的多边形，不复制整图的 slot 表。
  pause(start, goal, to, bar, near, nd, round) {
    if (round >= 4 || this.cnt > 32768 || this.hn > 8192) return;
    const s = this.saved ??= {};
    Object.assign(s, { start, goal, x: to.x, y: to.y, z: to.z, bar, near, nd, round, cnt: this.cnt, hn: this.hn });
    for (const k of ['poly', 'g', 'came', 'link', 'shut', 'hk', 'hv']) {
      const n = k === 'hk' || k === 'hv' ? this.hn : this.cnt;
      if (!s[k] || s[k].length < n) s[k] = new this[k].constructor(2 ** Math.ceil(Math.log2(n)));
      s[k].set(this[k].subarray(0, n));
    }
  }
  resume(start, goal, to, bar) {
    const s = this.saved;
    if (!s?.round || s.start !== start || s.goal !== goal || s.x !== to.x || s.y !== to.y || s.z !== to.z || s.bar !== bar) return null;
    // 期间门可能重新上锁，不能沿用经过新障碍的搜索树。
    if (bar) for (let i = 1; i < s.cnt; i++) if (bar[s.poly[i]]) { s.round = 0; return null; }
    this.cnt = s.cnt; this.hn = s.hn;
    for (const k of ['poly', 'g', 'came', 'link', 'shut']) this[k].set(s[k].subarray(0, s.cnt));
    this.hk.set(s.hk.subarray(0, s.hn)); this.hv.set(s.hv.subarray(0, s.hn));
    for (let i = 0; i < s.cnt; i++) this.slot[this.poly[i]] = i;
    return s;
  }
  corridor(start, goal, to, maxIter, partial = false, bar = null, pursue = false) {
    const { cx, cy, cz } = this.nav, tx = to.x, tz = to.z;
    const retry = pursue && Number.isFinite(to.y) ? this.resume(start, goal, to, bar) : null;
    const round = (retry?.round || 0) + 1, s0 = 0;
    let near = retry?.near ?? s0, nd = retry?.nd ?? Infinity, it = 0, hit = -1;
    if (retry) retry.round = 0;
    else {
      this.cnt = this.hn = 0; this.at(start); this.g[s0] = 0;
      this.push(s0, Math.hypot(cx[start] - tx, cz[start] - tz));
    }
    const turn = pursue && !retry && Number.isFinite(to.y) ? Math.floor(maxIter / 2) : -1;
    let floor = retry ? to.y : undefined;
    while (this.hn && it < maxIter) {
      // 前半段照常搜。还没找到就把剩余候选按新估价重排一次，沿用已走过的路径和总步数上限。
      if (it === turn) {
        floor = to.y; this.hn = 0;
        for (let i = 0; i < this.cnt; i++) if (!this.shut[i]) this.push(i, this.g[i] + this.estimate(this.poly[i], tx, tz, floor));
        if (!this.hn) break;
      }
      it++;
      const c = this.pop(), cur = this.poly[c]; if (cur === goal) break; if (this.shut[c]) continue;
      this.shut[c] = 1;
      if (partial) {
        // 隔层临时终点不是到达。额外绕行 10 m 至少应换来 1 m 的接近，
        // 否则先在近端续搜，别为贴近楼上目标的投影跑进另一间楼下房间。
        const h = Math.abs(cy[cur] - to.y);
        const d = Math.hypot(cx[cur] - tx, cz[cur] - tz) + 2 * h + (pursue && h > 2 ? this.g[c] * .1 : 0);
        if (d < nd) { nd = d; near = c; }
      }
      this.open(c, tx, tz, bar, floor);
    }
    this.it = it; { const s = this.slot[goal]; if (goal !== start && s < this.cnt && this.poly[s] === goal && this.g[s] < Infinity) hit = s; }
    if (hit < 0 && pursue && this.hn && floor !== undefined) this.pause(start, goal, to, bar, near, nd, round);
    const end = hit >= 0 ? hit : partial && near !== s0 ? near : -1; if (end < 0) return null; const out = []; if (end !== hit) out.end = this.poly[end]; for (let c = end; c !== s0; c = this.came[c]) out.push([this.poly[this.came[c]], this.link[c]]); return out.reverse();
  }
}
