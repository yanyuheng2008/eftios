// terrainmesh.js - 地形块按起伏省三角形: 平的地方一大块一个三角形, 坡和坎照旧细。顶点还是原来那些, 只换索引 (直角二分三角网, RTIN)
//   以前每块都是整齐的格子, 87 米见方一块最细要 3.3 万个三角形, 立交桥一眼 68 万, 占了三分之一。凹凸的明暗来自法线图, 和三角形多少无关, 变的只有轮廓
//   一个顶点能不能省: 省掉以后地面高度差多少, 离得越远放得越宽 (不到一个像素)。往上顶出来的卡得很紧 (UP): 路面、贴花只比地面高几厘米, 地面高出来就把它们盖住了; 往下陷的看不出
//   四条边上的顶点一个不省, 和邻块接边 (Chunk.snap) 照旧, 没有裂缝
const UP = .001, FLOOR = .001, STRICT = 3, topo = new Map();   // 高低差 1 毫米以内的一律省; 再大的按像素算 (脚边也不超过一个像素, 不然走着走着地面会微微一动)。高出来的比低下去的严 STRICT 倍
// n×n 个顶点 (n = 2 的幂 + 1) 的二分三角形表: 每个三角形长边两端的格位置, 由粗到细
function topology(n) {
  let t = topo.get(n); if (t) return t; const s = n - 1, num = s * s * 2 - 2, C = new Uint8Array(num * 4);
  for (let i = 0; i < num; i++) { let id = i + 2, ax = 0, ay = 0, bx = 0, by = 0, cx = 0, cy = 0; if (id & 1) bx = by = cx = s; else ax = ay = cy = s; while ((id >>= 1) > 1) { const mx = ax + bx >> 1, my = ay + by >> 1; if (id & 1) { bx = ax; by = ay; ax = cx; ay = cy; } else { ax = bx; ay = by; bx = cx; by = cy; } cx = mx; cy = my; } C[i * 4] = ax; C[i * 4 + 1] = ay; C[i * 4 + 2] = bx; C[i * 4 + 3] = by; }
  topo.set(n, t = { C, num, parents: num - s * s, need: new Uint8Array(n * n), out: new Uint16Array(s * s * 6) }); return t;
}
// y(i, j) 从 pos (这一级的顶点数组, 一行 n 个, j 行) 里取; cx/cy/cz = 镜头; k = 一米远一米高占几个像素 ÷ 允许几个像素。返回新索引 (正面朝上, 和 pcterrain.gridIndex 同向)
export function adaptIndex(pos, n, cx, cy, cz, k) {
  const { C, num, parents, need, out } = topology(n), s = n - 1; need.fill(0);
  for (let i = num - 1; i >= 0; i--) {
    const q = i * 4, ax = C[q], ay = C[q + 1], bx = C[q + 2], by = C[q + 3], mx = ax + bx >> 1, my = ay + by >> 1, m = my * n + mx; if (need[m]) continue; let hit = mx === 0 || my === 0 || mx === s || my === s;
    if (!hit && i < parents) { const x = mx + my - ay, y = my + ax - mx; hit = need[(ay + y >> 1) * n + (ax + x >> 1)] || need[(by + y >> 1) * n + (bx + x >> 1)]; }
    if (!hit) { const p = m * 3, d = (pos[(ay * n + ax) * 3 + 1] + pos[(by * n + bx) * 3 + 1]) * .5 - pos[p + 1];   // > 0 = 省掉以后高出来
      if (d > UP || d < -FLOOR) { const x = pos[p] - cx, y = pos[p + 1] - cy, z = pos[p + 2] - cz, e = d > 0 ? d * STRICT : d; hit = e * e * k * k > x * x + y * y + z * z; } }
    if (hit) need[m] = 1;
  }
  let o = 0; const tri = (ax, ay, bx, by, cx, cy) => { const mx = ax + bx >> 1, my = ay + by >> 1; if (Math.abs(ax - cx) + Math.abs(ay - cy) > 1 && need[my * n + mx]) { tri(cx, cy, ax, ay, mx, my); tri(bx, by, cx, cy, mx, my); } else { out[o] = ay * n + ax; out[o + 1] = cy * n + cx; out[o + 2] = by * n + bx; o += 3; } };
  tri(0, 0, s, s, s, 0); tri(s, s, 0, 0, 0, s); return out.slice(0, o);
}
