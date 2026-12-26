// softocc.js - 逐帧的遮挡判断: 挑出眼前最大的一批墙面 / 地板三角形, 在处理器上画进一张 256×160 的小深度图, 东西的包围盒整个在它后面就不提交绘制
//   离线端自带的可见集 (occlusion.js) 是「站在这个 4 米格子里往任何方向可能看见什么」, 面前就是一堵墙时照样放行几百件 (立交桥店铺里 900 多次绘制, 眼前只有一块布和货架)。
//   只会少剔、不会错剔: 用的是正在画的那一级网格的真三角形、当帧的相机; 只认不镂空、不透明、朝着镜头的面; 深度取格子里最远的; 盒子外扩一格。比小图一格 (约 5 个像素) 还细的缝后面的静物可能不画, 人物另外放宽。
//   localStorage.sdc_softocc = '0' 关掉对照; 运行中 sdc.map.world.soft.on = false
const W = 256, H = 160, T = 8, TW = W / T, TH = H / T, NEAR = .06, MAXT = 900;
export class SoftOcc {
  constructor() {
    this.on = globalThis.localStorage?.getItem('sdc_softocc') !== '0'; this.buf = new Float32Array(W * H); this.lo = new Float32Array(TW * TH); this.vp = new Float64Array(16); this.b = new Float64Array(7);
    this.tri = new Float32Array(MAXT * 9); this.two = new Uint8Array(MAXT); this.n = 0; this.job = { list: null, q: 0, n: 0, total: 0, ex: 0, ey: 0, ez: 0 }; this.picking = false; this.live = false; this.covered = false; this.fresh = true; this.stats = { tris: 0, cover: 0, tested: 0, hidden: 0 };
  }
  // 这一帧: vp = 投影 × 视图 (列主序)。画好小深度图, 遮住的面积太少就不启用
  begin(vp) {
    this.live = false; this.stats.tested = this.stats.hidden = 0; if (!this.on || !this.n) { this.fresh = true; return false; }
    if (!this.fresh) { const m = this.vp; let i = 0; while (i < 16 && m[i] === vp[i]) i++; if (i === 16) return this.live = this.covered; }   // 站着不动: 上一帧那张还能用
    this.fresh = false; this.vp.set(vp); this.buf.fill(0); const t = this.tri; let drawn = 0;
    for (let i = 0; i < this.n; i++) if (this.raster(t, i * 9, this.two[i])) drawn++;
    // 反深度图里 0 只代表空洞。一个空洞就确定了整块最小值；
    // 其余位置在真正查询时再按盒子范围检查，不必预扫另一遍求最大值。
    const { buf, lo } = this;
    let cover = 0;
    for (let ty = 0, q = 0; ty < TH; ty++) for (let tx = 0; tx < TW; tx++, q++) {
      let min = Infinity;
      for (let y = 0; y < T && min; y++) {
        const start = (ty * T + y) * W + tx * T;
        for (let o = start, end = start + T; o < end; o++) {
          const v = buf[o];
          if (v < min) min = v;
        }
      }
      lo[q] = min;
      if (min > 0) cover++;
    }
    this.stats.tris = drawn; this.stats.cover = cover / (TW * TH); return this.live = this.covered = cover > TW * TH * .04;
  }
  raster(t, o, two) {
    const m = this.vp, X = _x, Y = _y, Q = _q; let n = 0, behind = 0;
    for (let i = 0; i < 3; i++) { const x = t[o + i * 3], y = t[o + i * 3 + 1], z = t[o + i * 3 + 2]; _cx[i] = m[0] * x + m[4] * y + m[8] * z + m[12]; _cy[i] = m[1] * x + m[5] * y + m[9] * z + m[13]; _cw[i] = m[3] * x + m[7] * y + m[11] * z + m[15]; if (_cw[i] < NEAR) behind++; }
    if (behind === 3) return false;
    // 三个顶点都在同一侧界外时，近平面裁出的多边形也不可能落到视窗内。
    if (_cx[0] < -_cw[0] && _cx[1] < -_cw[1] && _cx[2] < -_cw[2] ||
        _cx[0] >  _cw[0] && _cx[1] >  _cw[1] && _cx[2] >  _cw[2] ||
        _cy[0] < -_cw[0] && _cy[1] < -_cw[1] && _cy[2] < -_cw[2] ||
        _cy[0] >  _cw[0] && _cy[1] >  _cw[1] && _cy[2] >  _cw[2]) return false;
    if (behind === 0) {
      for (let i = 0; i < 3; i++) {
        const q = 1 / _cw[i]; X[i] = (_cx[i] * q * .5 + .5) * W; Y[i] = (_cy[i] * q * .5 + .5) * H; Q[i] = q;
      }
      return this.fill(1, 2, two);
    }
    for (let i = 0; i < 3; i++) {   // 近平面裁剪: 贴着墙站时最要紧的就是这几面
      const j = (i + 1) % 3, a = _cw[i], b = _cw[j]; if (a >= NEAR) { const q = 1 / a; X[n] = (_cx[i] * q * .5 + .5) * W; Y[n] = (_cy[i] * q * .5 + .5) * H; Q[n++] = q; }
      if (a >= NEAR !== b >= NEAR) { const k = (NEAR - a) / (b - a), q = 1 / NEAR; X[n] = ((_cx[i] + (_cx[j] - _cx[i]) * k) * q * .5 + .5) * W; Y[n] = ((_cy[i] + (_cy[j] - _cy[i]) * k) * q * .5 + .5) * H; Q[n++] = q; }
    }
    let hit = false; for (let i = 2; i < n; i++) hit = this.fill(i - 1, i, two) || hit; return hit;
  }
  // 三个角在 _x / _y / _q 里的 0、i、j 号 (传号不传数: 小数当参数传, 没被内联时每个都要装箱成一个小对象)
  fill(i, j, two) {
    const ax = _x[0], ay = _y[0], aq = _q[0], bx = _x[i], by = _y[i], bq = _q[i], cx = _x[j], cy = _y[j], cq = _q[j];
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay); if (!(two ? Math.abs(area) > .5 : area > .5)) return false;   // 背面不画 = 挡不住
    const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - .5)), y1 = Math.min(H - 1, Math.floor(Math.max(ay, by, cy) - .5)); if (y0 > y1) return false;
    // 1/w 在屏幕上是平面: q = A·x + B·y + C, 取格子里最远的那个角
    const A = ((bq - aq) * (cy - ay) - (cq - aq) * (by - ay)) / area, B = ((cq - aq) * (bx - ax) - (bq - aq) * (cx - ax)) / area, C = aq - A * ax - B * ay - (Math.abs(A) + Math.abs(B)) * .5, buf = this.buf, floor = Math.min(aq, bq, cq); let hit = false;
    for (let y = y0; y <= y1; y++) {
      const py = y + .5; let l = Infinity, r = -Infinity;
      if (ay <= py !== by <= py) { const x = ax + (bx - ax) * (py - ay) / (by - ay); if (x < l) l = x; if (x > r) r = x; }
      if (by <= py !== cy <= py) { const x = bx + (cx - bx) * (py - by) / (cy - by); if (x < l) l = x; if (x > r) r = x; }
      if (cy <= py !== ay <= py) { const x = cx + (ax - cx) * (py - cy) / (ay - cy); if (x < l) l = x; if (x > r) r = x; }
      const x0 = Math.max(0, Math.ceil(l - .5)), x1 = Math.min(W - 1, Math.floor(r - .5)); if (x0 > x1) continue; hit = true; let v = A * (x0 + .5) + B * py + C, o = y * W + x0;
      for (const e = y * W + x1; o <= e; o++, v += A) { const w = v > floor * .5 ? v : floor * .5; if (w > buf[o]) buf[o] = w; }
    }
    return hit;
  }
  // 世界坐标的盒子 (中心 + 半边长) 是不是整个被挡住。slack: 盒子前移的比例 (离墙太近的不算在后面)
  hidden(x, y, z, hx, hy, hz, slack = .012) { if (!this.live) return false; const b = this.b; b[0] = x; b[1] = y; b[2] = z; b[3] = hx; b[4] = hy; b[5] = hz; b[6] = slack; return this.probe(); }
  // 盒子已经写在 this.b 里 [中心, 半边长, slack] (每帧上千次的地方直接写进去再叫它, 不用传七个小数)
  probe() {
    if (!this.live) return false; const B = this.b, x = B[0], y = B[1], z = B[2], hx = B[3], hy = B[4], hz = B[5], slack = B[6]; this.stats.tested++; const m = this.vp; let l = Infinity, r = -Infinity, b = Infinity, t = -Infinity;
    const cx = m[0] * x + m[4] * y + m[8] * z + m[12], cy = m[1] * x + m[5] * y + m[9] * z + m[13], cw = m[3] * x + m[7] * y + m[11] * z + m[15], ax = m[0] * hx, ay = m[1] * hx, aw = m[3] * hx, bx = m[4] * hy, by = m[5] * hy, bw = m[7] * hy, dx = m[8] * hz, dy = m[9] * hz, dw = m[11] * hz;
    const near = cw - Math.abs(aw) - Math.abs(bw) - Math.abs(dw);
    if (near < NEAR) return false;
    const q = 1 / near * (1 + slack) + 1e-5, { lo, buf } = this;
    // 当盒子完全在近裁面前方时，中心点的投影必在原来的八角包围矩形内。
    // 只用它快速放行没遮住的物体。挡住中心仍需下方完整判断，不能据此剔除。
    const mx = Math.floor((cx / cw * .5 + .5) * W), my = Math.floor((cy / cw * .5 + .5) * H);
    if (mx >= 0 && mx < W && my >= 0 && my < H && buf[my * W + mx] < q) return false;
    for (let i = 0; i < 4; i++) {
      const u = i & 1 ? 1 : -1, v = i & 2 ? 1 : -1;
      const vx = cx + u * ax + v * bx, vy = cy + u * ay + v * by, vw = cw + u * aw + v * bw;
      const km = 1 / (vw - dw), kp = 1 / (vw + dw);
      const xm = (vx - dx) * km, xp = (vx + dx) * kp, ym = (vy - dy) * km, yp = (vy + dy) * kp;
      l = Math.min(l, xm, xp); r = Math.max(r, xm, xp);
      b = Math.min(b, ym, yp); t = Math.max(t, ym, yp);
    }
    const x0 = Math.max(0, Math.floor((l * .5 + .5) * W - 1)), x1 = Math.min(W - 1, Math.floor((r * .5 + .5) * W + 1)), y0 = Math.max(0, Math.floor((b * .5 + .5) * H - 1)), y1 = Math.min(H - 1, Math.floor((t * .5 + .5) * H + 1)); if (x0 > x1 || y0 > y1) return false;
    for (let ty = y0 >> 3; ty <= y1 >> 3; ty++) for (let tx = x0 >> 3; tx <= x1 >> 3; tx++) {
      const i = ty * TW + tx; if (lo[i] >= q) continue;
      const a = Math.max(x0, tx * T), c = Math.min(x1, tx * T + T - 1), d = Math.min(y1, ty * T + T - 1); for (let yy = Math.max(y0, ty * T); yy <= d; yy++) for (let o = yy * W + a, e = yy * W + c; o <= e; o++) if (buf[o] < q) return false;
    }
    this.stats.hidden++; return true;
  }
  // ---------- 挑遮挡面 ----------
  // list = [三角形表 {p, two}, 实例矩阵数组, 实例号, …] 三个一组排开 (这一帧正在画的大件), eye = 相机位置。按「朝着眼睛的面积 ÷ 距离²」取最大的一批
  //   全程不新建对象: 以前每个三角形一个小数组, 一次两三 MB, 安卓上隔几秒就要停下来回收 (一次 50 – 90 毫秒)
  choose(list, ex, ey, ez) { this.pickStart(list, ex, ey, ez); while (!this.pickStep(Infinity)); }
  // 分几帧挑: pickStart 记下清单和眼睛位置, 之后每帧 pickStep(最多几个三角形), 返回 true = 挑完换上。没挑完之前照用上一批 (都是世界坐标的真三角形, 换了位置也不会错挡)
  pickStart(list, ex, ey, ez) { const J = this.job; J.list = list; J.q = J.n = J.total = 0; J.ex = ex; J.ey = ey; J.ez = ez; for (let q = 0; q < list.length; q += 3) J.total += list[q].two.length; this.picking = true; }
  pickDrop() { if (this.picking) { this.picking = false; this.job.list.length = 0; this.job.list = null; } }
  pickStep(most) {
    if (!this.picking) return true; const J = this.job, L = J.list; let left = most;
    while (J.q < L.length && left > 0) { const o = L[J.q]; this.pickOne(o, L[J.q + 1], L[J.q + 2] * 16, J); J.q += 3; left -= o.two.length; }
    if (J.q < L.length) return false;
    let n = J.n; if (n > MAXT) n = this.trim(n); this.n = n; this.fresh = true; const t = this.tri; for (let k = 0, e = n * 9; k < e; k++) t[k] = W9[k]; for (let k = 0; k < n; k++) this.two[k] = TW2[k];
    this.pickDrop(); return true;
  }
  // 一个实例: 单独一个小函数、每个实例调一次, 和 meshworld.cullPick 同一个道理 (一帧只进一次的大循环 Safari 编不成快代码)
  pickOne(o, M, i, J) {
    const ex = J.ex, ey = J.ey, ez = J.ez; let n = J.n;
    const a = M[i], b = M[i + 1], c = M[i + 2], d = M[i + 4], e = M[i + 5], f = M[i + 6], g = M[i + 8], h = M[i + 9], j = M[i + 10], tx = M[i + 12], ty = M[i + 13], tz = M[i + 14], P = o.p, T = o.two, flip = a * (e * j - f * h) - d * (b * j - c * h) + g * (b * f - c * e) < 0;   // 镜像摆放: 正反面对调
      for (let k = 0; k < T.length; k++) {
        if (n === POOL) n = this.trim(n); const w = n * 9;   // 池子满了先筛一遍; 直接算进池子里 (32 位, 和以前一样), 不要的下一个盖掉
        for (let v = 0; v < 3; v++) { const s = k * 9 + (flip ? 2 - v : v) * 3, x = P[s], y = P[s + 1], z = P[s + 2]; W9[w + v * 3] = a * x + d * y + g * z + tx; W9[w + v * 3 + 1] = b * x + e * y + h * z + ty; W9[w + v * 3 + 2] = c * x + f * y + j * z + tz; }
        const x0 = W9[w], y0 = W9[w + 1], z0 = W9[w + 2], x1 = W9[w + 3], y1 = W9[w + 4], z1 = W9[w + 5], x2 = W9[w + 6], y2 = W9[w + 7], z2 = W9[w + 8];
        const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0, vx = x2 - x0, vy = y2 - y0, vz = z2 - z0, nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, face = nx * (ex - x0) + ny * (ey - y0) + nz * (ez - z0); if (!T[k] && face <= 0) continue;
        // 离三角形最近大约多远: 顶点和重心里最近的
        let near = (x0 - ex) * (x0 - ex) + (y0 - ey) * (y0 - ey) + (z0 - ez) * (z0 - ez), r = (x1 - ex) * (x1 - ex) + (y1 - ey) * (y1 - ey) + (z1 - ez) * (z1 - ez); if (r < near) near = r; r = (x2 - ex) * (x2 - ex) + (y2 - ey) * (y2 - ey) + (z2 - ez) * (z2 - ez); if (r < near) near = r;
        const mx = (x0 + x1 + x2) / 3 - ex, my = (y0 + y1 + y2) / 3 - ey, mz = (z0 + z1 + z2) / 3 - ez; r = mx * mx + my * my + mz * mz; if (r < near) near = r; if (near < 1) near = 1;
        const score = (face < 0 ? -face : face) / 2 / (near * Math.sqrt(near)); if (score > .0012) { SC[n] = score; TW2[n++] = T[k]; }
      }
    J.n = n;
  }
  // 池子里只留分数最高的 MAXT 个 (顺序不重要: 画深度图和先后无关)。返回剩几个
  trim(n) {
    let lo = 0, hi = 0; for (let k = 0; k < n; k++) if (SC[k] > hi) hi = SC[k];   // 二分找门槛分: 比它高的刚好不超过 MAXT 个
    for (let r = 0; r < 60; r++) { const mid = lo > 0 && hi / lo > 4 ? Math.sqrt(lo * hi) : (lo + hi) / 2; let c = 0; for (let k = 0; k < n; k++) if (SC[k] > mid) c++; if (c > MAXT) lo = mid; else { hi = mid; if (c === MAXT) break; } }
    let m = 0; for (let k = 0; k < n; k++) if (SC[k] > hi) { if (m !== k) { SC[m] = SC[k]; TW2[m] = TW2[k]; for (let v = 0; v < 9; v++) W9[m * 9 + v] = W9[k * 9 + v]; } m++; } return m;
  }
}
const POOL = 6000, W9 = new Float32Array(POOL * 9), SC = new Float64Array(POOL), TW2 = new Uint8Array(POOL);
const _x = new Float64Array(8), _y = new Float64Array(8), _q = new Float64Array(8), _cx = new Float64Array(3), _cy = new Float64Array(3), _cw = new Float64Array(3);

// 一级网格里能当遮挡面的三角形: 不透明、不镂空、面积 (乘实例缩放 k 后) 够大的, 最多取最大的 160 个。solid(材质号) → 0 不行 / 1 单面 / 2 双面
export function occluderTris(geo, k, solid, min = .3) {
  const P = geo.attributes.position.array, ix = geo.index.array, L = [], K = k * k;
  // 转头第一次看到高模时可能扫过几万块小三角形。先用叉积的平方排除
  // 明显太小的；阈值附近和排序仍走原式，避免改变同面积三角形的顺序。
  const cutoff = min > 0 && K > 0 ? (min * 2 / K) ** 2 * (1 - 1e-10) : 0;
  for (const g of geo.groups.length ? geo.groups : [{ start: 0, count: ix.length, materialIndex: 0 }]) {
    const s = solid(g.materialIndex); if (!s) continue;
    for (let i = g.start, e = g.start + g.count; i + 2 < e; i += 3) {
      const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      if (x * x + y * y + z * z < cutoff) continue;
      const S = Math.hypot(x, y, z) / 2 * K;
      if (S >= min) L.push([S, a, b, c, s === 2 ? 1 : 0]);
    }
  }
  if (!L.length) return null; if (L.length > 160) { L.sort((a, b) => b[0] - a[0]); L.length = 160; }
  const p = new Float32Array(L.length * 9), two = new Uint8Array(L.length); L.forEach((t, i) => { for (let v = 0; v < 3; v++) for (let c = 0; c < 3; c++) p[i * 9 + v * 3 + c] = P[t[v + 1] + c]; two[i] = t[4]; }); return { p, two };
}
