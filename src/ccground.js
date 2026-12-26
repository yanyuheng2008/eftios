// ccground.js - 玩家站在哪个高度: 照离线端角色控制器 (Unity CharacterController) 贴着挡人碰撞面走, 不再贴导航网格。
// 离线端 (analysis/stairs/REPORT.md): 预制体 CharacterControllerSpawner 半径 0.366、台阶 0.2、坡度上限 50°、皮肤 0.1 (0x19d7c50 设进控制器);
// 楼梯碰撞体 (LowPolyCollider 层 18) 几乎都是一整块斜坡, 有的坡脚 / 坡顶带 0.2 m 左右的唇口; 控制器顺着坡面走、靠台阶高度跨上唇口,
// 镜头挂在身体上, 中间没有任何平滑。导航网格的细节高度和斜坡差 ±0.2 m (楼梯脚下提前抬起、竖直速度一顿一顿), 所以改量真实碰撞面。
// 胶囊底部是半球: 身体高度 = 半球从上往下放、第一次碰到碰撞面时的高度 —— 坡上比中心点高 r(1/cosθ − 1), 唇口 / 轨道边上半球滚过去。
// 半球和三角形的接触 (面 / 边 / 角) 直接解出来, 不抽样。第一版是中心 + 8 方向 × 4 圈射线, 工厂行车轨道这种几厘米宽的东西时有时无,
// 走着一上一下 (2026-12-22 用户: 「跟塞弹簧一样」, analysis/ccbounce/REPORT.md)。
export const CC = { radius: .366, skin: .1, step: .2, slope: 50 };
// PhysX 的控制器按 半径 + 皮肤 碰撞 (0.466); 胶囊底 = 中心 0.91 − 高 1.6 / 2 = 0.11, 加皮肤后正好落在脚底 (差 1 cm, 不计)
const R = CC.radius + CC.skin, DOWN = { x: 0, y: -1, z: 0 }, O = { x: 0, y: 0, z: 0 }, RINGS = [.11, .22, .33, .44], DIRS = 8;
const WALK = Math.cos(CC.slope * Math.PI / 180), PAD = .5, FAT = .6;   // 附近三角形一次多取 PAD 米, 走出去再重取
// 地形采样的半径、朝向和半球高度固定。保持原有先方向后半径的顺序及加减顺序。
const DX = [], DZ = [], DH = [];
for (let k = 0; k < DIRS; k++) for (const d of RINGS) {
  DX.push(Math.sin(k * Math.PI / 4) * d); DZ.push(Math.cos(k * Math.PI / 4) * d); DH.push(Math.sqrt(R * R - d * d));
}
// 跟随碰撞包回收，切图到下一次站稳之前，也不让脚下采样留住上一张图。
const near = new WeakMap();
function gather(map, x, z, y) {
  const M = map.moveCover, ver = M.moves || 0;
  let N = near.get(M);
  if (!N) {
    N = { x: NaN, z: NaN, y: NaN, ver: -1, t: new Float64Array(0), n: 0 };
    near.set(M, N);
  }
  if (N.ver === ver && Math.abs(x - N.x) <= PAD && Math.abs(z - N.z) <= PAD && Math.abs(y - N.y) <= FAT - .35) return N;
  const e = R + PAD + .01, raw = M.trianglesIn(x - e, y - FAT, z - e, x + e, y + FAT, z + e), n = raw.length / 9; if (N.t.length < n * 13) N.t = new Float64Array(n * 26); const t = N.t; let c = 0;
  for (let i = 0; i < n; i++) {
    const s = i * 9, o = c * 13; for (let k = 0; k < 9; k++) t[o + k] = raw[s + k];
    const ux = t[o + 3] - t[o], uy = t[o + 4] - t[o + 1], uz = t[o + 5] - t[o + 2], vx = t[o + 6] - t[o], vy = t[o + 7] - t[o + 1], vz = t[o + 8] - t[o + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz); if (!(l > 1e-10)) continue;
    const g = ny < 0 ? -l : l; t[o + 9] = nx / g; t[o + 10] = ny / g; t[o + 11] = nz / g; t[o + 12] = Math.max(t[o + 1], t[o + 4], t[o + 7]); c++;
  }
  N.ver = ver; N.x = x; N.z = z; N.y = y; N.n = c; return N;
}
// 点到三角形的距离² (只用来问「接触点是不是贴在一面高墙上」)
function dist2(t, o, px, py, pz) {
  const nx = t[o + 9], ny = t[o + 10], nz = t[o + 11], h = (px - t[o]) * nx + (py - t[o + 1]) * ny + (pz - t[o + 2]) * nz; if (h * h > .0016) return 1;
  let inside = 0, best = 1;
  for (let k = 0; k < 9; k += 3) {
    const a = o + k, b = o + (k + 3) % 9, ex = t[b] - t[a], ey = t[b + 1] - t[a + 1], ez = t[b + 2] - t[a + 2], qx = px - t[a], qy = py - t[a + 1], qz = pz - t[a + 2];
    inside += ((ey * qz - ez * qy) * nx + (ez * qx - ex * qz) * ny + (ex * qy - ey * qx) * nz) >= 0 ? 1 : -1;
    const s = Math.max(0, Math.min(1, (qx * ex + qy * ey + qz * ez) / (ex * ex + ey * ey + ez * ez || 1))), dx = qx - ex * s, dy = qy - ey * s, dz = qz - ez * s; best = Math.min(best, dx * dx + dy * dy + dz * dz);
  }
  return Math.abs(inside) === 3 ? h * h : best;
}
// 接触点贴着高出台阶的陡面 = 墙中间的网格线, 控制器在那里是被墙挡住, 不是踩上去
function onWall(N, hi, px, py, pz) { const t = N.t; for (let i = 0, o = 0; i < N.n; i++, o += 13) if (t[o + 12] > hi && t[o + 10] < WALK && dist2(t, o, px, py, pz) < .0009) return true; return false; }
// map.moveCover = 挡人碰撞包 (ShotWorld)。navY = 导航面高度 (只用来定量的窗口)。返回 null = 脚下半径以内量不到, 照旧用导航。
// feet = 上一帧站的高度: 台阶高度从脚底算起, 已经踩上去的东西不会因为导航高低起伏又变成「太高」(不给就只按导航算)
export function ccGround(map, x, z, navY, feet = navY) {
  const M = map.moveCover; if (!M?.distance || !M.trianglesIn) return null;
  // 中心点往下打一条: 射线从台阶高度上面一点打起, 车底 / 管道下面趴着时不会打到头顶的东西
  const on = Math.max(navY, Math.min(feet, navY + .25)), top = on + CC.step + .07, lo = navY - .3;
  // 石堆上导航包住了凸起，中心射线刚越过旧窗口时，脚底仍可能踩在
  // 同一块石面上。只沿上一步的接触高度多查一个台阶，不向下层吸附。
  const bottom = Math.min(lo, Math.max(navY - .55, feet - CC.step));
  O.x = x; O.y = top; O.z = z;
  const r = M.distance(O, DOWN, top - bottom); let h0 = r <= top - bottom ? top - r : -Infinity;
  const ter = map.pcTerrain ? map.terrainHeight(x, z) : -Infinity;
  if (ter > h0 && ter <= top) h0 = ter;
  // 灯塔缓坡上导航会高出地表 0.4 m。脚还踩在连续地表时保留这个支撑点，
  // 也别让横跨采样盒的大三角形把脚吸到地下另一层。
  const continuous = Math.abs(h0 - feet) <= CC.step && h0 >= navY - .55;
  if ((h0 < lo && !continuous) || h0 > on + CC.step + .05) h0 = -Infinity;
  const hi = Math.max(h0, on) + CC.step + .05, N = gather(map, x, z, navY), t = N.t; let best = h0;
  for (let i = 0, o = 0; i < N.n; i++, o += 13) {
    const ny = t[o + 10], ymax = t[o + 12]; if (ymax <= best || ymax < lo) continue; const flat = ny >= WALK; if (!flat && ymax > hi) continue;
    if (flat) {   // 面: 半球碰在 (x, z) 往坡上偏 R·n 的那一点
      const nx = t[o + 9], nz = t[o + 11], px = x - R * nx, pz = z - R * nz; let s = 0;
      for (let k = 0; k < 9; k += 3) { const a = o + k, b = o + (k + 3) % 9, c = (t[b] - t[a]) * (pz - t[a + 2]) - (t[b + 2] - t[a + 2]) * (px - t[a]); s += c > 1e-9 ? 1 : c < -1e-9 ? -1 : 0; if (c < 1e-9 && c > -1e-9) s += s >= 0 ? 1 : -1; }
      if (Math.abs(s) === 3) { const c = t[o + 1] - (nx * (x - t[o]) + nz * (z - t[o + 2])) / ny + R / ny - R; if (c >= lo && c > best && c <= hi) best = c; continue; }
    }
    for (let k = 0; k < 9; k += 3) {   // 边: 高度 + √(q² − s²) 沿边是上凸的, 顶点有解析解; 夹到两端就是角
      let a = o + k, b = o + (k + 3) % 9;
      // 线段两端都在足底半球投影的同一侧之外，不会碰到圆边。留 1 mm 给舍入。
      if (t[a] > x + R + .001 && t[b] > x + R + .001 || t[a] < x - R - .001 && t[b] < x - R - .001 ||
          t[a + 2] > z + R + .001 && t[b + 2] > z + R + .001 || t[a + 2] < z - R - .001 && t[b + 2] < z - R - .001) continue;
      const ex = t[b] - t[a], ez = t[b + 2] - t[a + 2], L = Math.hypot(ex, ez); let px, py, pz, d2;
      if (L < 1e-5) { if (t[b + 1] > t[a + 1]) a = b; px = t[a]; py = t[a + 1]; pz = t[a + 2]; }
      else {
        const ux = ex / L, uz = ez / L, m = (t[b + 1] - t[a + 1]) / L, s0 = (x - t[a]) * ux + (z - t[a + 2]) * uz, e = (x - t[a]) * uz - (z - t[a + 2]) * ux, q2 = R * R - e * e; if (q2 <= 0) continue;
        const s = Math.max(0, Math.min(L, s0 + m * Math.sqrt(q2 / (1 + m * m)))); px = t[a] + ux * s; py = t[a + 1] + m * s; pz = t[a + 2] + uz * s;
      }
      if (py <= best || py > hi || py < lo) continue; d2 = (px - x) ** 2 + (pz - z) ** 2; if (d2 >= R * R) continue;
      const c = py + Math.sqrt(R * R - d2) - R; if (c > best && !onWall(N, hi, px, py, pz)) best = c;
    }
  }
  // 地形不在碰撞包里: 起伏平缓, 仍按圈取点
  if (map.pcTerrain) for (let k = 0; k < DX.length; k++) { const g = map.terrainHeight(x + DX[k], z + DZ[k]); if (g > best && g >= lo && g <= hi) { const c = g + DH[k] - R; if (c > best) best = c; } }
  return best === -Infinity ? null : best;
}
