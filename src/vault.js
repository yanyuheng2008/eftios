// vault.js - 翻越 / 攀爬 (离线端 config.VaultingSettings + PlayerAnimController 的 Vaulting 状态机, analysis/vault/RULES.md)
// 三块: ① detect 看玩家正前方能不能翻、怎么翻; ② Traversal 按离线端片段推进身体和镜头; ③ 台面上怎么走 (freeStep):
// 箱顶、矮墙这类台面大多窄于导航的收缩半径, 导航里没有或只是孤岛, 所以离开主连通块后直接用挡人碰撞包走, 踩回主连通块再交还导航。
// 不出界 / 不卡死靠 spot(): 能站的只有 主块附近 | navgen 留下的孤岛 (≤300 m²、贴着主块) | 本来就放不下导航的小台面 (≤6 m²) 和窄走道;
// 地图外面成片的地面不属于任何一种, 翻不过去也走不上去。落到非主块的地方高差不超过 1.25 m, 保证还能爬回来。
import { walkHeight, walkSegment, hasTerrain } from './navwalk.js';
import { CC, ccGround } from './ccground.js';

// 离线端 TestGlobals.config.VaultingSettings (tools/test_vault.mjs 逐项对照)
export const VAULTING = {
  GridSettings: { GridSizeY: 1.8, GridSizeZ: 2, SteppingLengthZ: 0.1 },
  VaultingInputTime: 0.6,
  Climb: { MinHeight: 0.25, MaxHeight: 1.31, MinLength: 0, MaxLength: 10, MinDistantToInteract: 0.5, MaxWithoutHandHeight: 0.65, MaxOneHandHeight: 1.2, SpeedRange: { x: 1.1, y: 0.8 },
    Auto: { MinHeight: 0.25, MaxHeight: 0.41, MinLength: 0.41, MaxLength: 10, MinDistantToInteract: 0.41 } },
  Vault: { MinHeight: 0.25, MaxHeight: 1.1, MinLength: 0, MaxLength: 0.41, MinDistantToInteract: 0.5, MaxWithoutHandHeight: 0.65, SpeedRange: { x: 1.25, y: 0.9 },
    Auto: { MinHeight: 0.25, MaxHeight: 0.41, MinLength: 0, MaxLength: 0.41, MinDistantToInteract: 0.41 } },
};
// config.Stamina.{Vault,Climb}*Consumption: x 不超重 → y 临界超重 (同 Stamina 里其它 x / y 对); Legs 扣腿部体力, 用手的再从手臂体力扣 OneHand / TwoHands (按字段名推断)
export const VAULT_STAMINA = {
  VaultLegs: { x: 5, y: 20 }, VaultOneHand: { x: 5, y: 16 }, ClimbLegs: { x: 0, y: 20 }, ClimbOneHand: { x: 8, y: 20 }, ClimbTwoHands: { x: 12, y: 25 },
};
// PlayerAnimController Base Layer.Vaulting 三个状态的混合树: [VaultingHeight 阈值, 片段, 时长倍率], 退出时间 (归一化) 站着 / 走着, 事件时刻 (AnimationEventsStateBehaviour)
const tree = (ks, dur) => ks.map(([h, clip, d]) => ({ h, clip, k: d ?? dur }));
export const STATES = {
  vault: { tree: tree([[.2, 'Jump_over_20'], [.5, 'Jump_over_50'], [.6, 'Jump_over_60'], [.7, 'Jump_over_70'], [.8, 'Jump_over_80'], [.9, 'Jump_over_90'], [1, 'Jump_over_100']], 5 / 6),
    exit: [.65, .6], blend: .2, events: [[.1, 'start'], [.15, 'grab'], [.3, 'slide'], [.55, 'end']] },
  sprint: { tree: tree([[.2, 'Jump_over_sprint_30', 1], [.3, 'Jump_over_sprint_30', 1], [.4, 'Jump_over_sprint_40', 1], [.5, 'Jump_over_sprint_50', 1], [.6, 'Jump_over_sprint_60', 1], [.699, 'Jump_over_sprint_69', 1],
    [.7, 'Sprint_Vault_70'], [.8, 'Sprint_Vault_80'], [.9, 'Sprint_Vault_90'], [1, 'Sprint_Vault_100'], [1.1, 'Sprint_Vault_110']], 5 / 6),
    exit: [.9, .82], blend: .1, events: [[.05, 'start'], [.1, 'grab'], [.2, 'slide'], [.55, 'end']] },
  climb: { tree: tree([[.2, 'Climb_on_20', 2 / 3], [.3, 'Climb_on_30', 2 / 3], [.4, 'Climb_on_40', 2 / 3], [.5, 'Climb_on_50', 2 / 3], [.6, 'Climb_on_60', 2 / 3], [.7, 'Climb_on_70'], [.8, 'Climb_on_80'], [.9, 'Climb_on_90'],
    [1, 'Climb_on_100'], [1.1, 'Climb_on_110'], [1.2, 'Climb_on_120', 5 / 6], [1.3, 'Climb_on_130', 5 / 6]], 5 / 7),
    exit: [.75, .78], blend: .15, events: [[.25, 'grab'], [.3, 'start'], [.35, 'slide'], [.5, 'end']] },
};
// 原片段时长 (秒); 有 assets/fpanim/vault.json 时用那边的 (同值)
const DUR = { Jump_over_20: 1.4, Jump_over_50: 1.4, Jump_over_60: 1.4, Jump_over_70: 2, Jump_over_80: 2, Jump_over_90: 2.039, Jump_over_100: 2, Climb_on_120: 2.5, Climb_on_130: 2.5 };
export const clipDuration = (name, clips) => clips?.[name]?.dur ?? DUR[name] ?? (name.startsWith('Jump_over_sprint') ? .7667 : name.startsWith('Sprint_Vault') ? 1.2 : +name.slice(9) <= 60 ? 1.4 : 2.1333);

const lerp = (a, b, t) => a + (b - a) * t;
const lerpV = (v, t) => v.x + (v.y - v.x) * Math.max(0, Math.min(1, t));
const cov = map => map.moveCover ?? map.cover;
// 离线端按 0.1 m 一格量高度和厚度 (GridSettings.SteppingLength*), 上限 1.31 / 1.1 / 0.41 都是「刚过整格」的数: 1.39 m 量出来是 1.3, 能爬
const grid = v => Math.floor(v * 10 + 1e-6) / 10;
const STEP = .3;            // 台面上直接迈过的台阶 (和导航的步高一样)
const HALF = .2;            // 身体半宽 (查碰撞; 同 clearWalk 的 .22 / .25 量级)
const STAND = 1.72, CROUCH = 1.3, PRONE = .82;   // 离线端胶囊占的高度 (analysis/air_walls/low/CAPSULE.md): 站 1.70 / 蹲 1.30 / 趴 0.82
const BACK = 1.25;          // 落到非主块时允许的高差: 还爬得回来 (MaxHeight 1.31 留一点余量)
const DOWN = { x: 0, y: -1, z: 0 };

// (x, z) 处从 top 往下 depth 以内最高的面; 没有 = −Infinity。地形高过 top 的是地表 (人在地下), 不算
export function groundAt(map, x, z, top, depth) {
  const d = cov(map).distance({ x, y: top, z }, DOWN, depth), y = d <= depth ? top - d : -Infinity;
  const t = hasTerrain(map) ? map.terrainHeight(x, z) : -Infinity;
  return t <= top && t >= top - depth && t > y ? t : y;
}
// 身体盒从脚面上 0.27 m 起 (overlapsBody 自己留 0.07): 更低的是迈得过去的台阶和斜面
const LEG = .2;
const blocked = (map, x, y, z, yaw, height, half = HALF) => cov(map).overlapsBody(x, y + LEG, z, yaw, { back: half, front: half, width: half, height: height - LEG });
const tallOf = p => p.prone ? PRONE : p.crouch ? CROUCH : STAND;
export const canStand = (map, x, y, z, yaw) => !Number.isFinite(y) ? 0 : !blocked(map, x, y, z, yaw, STAND) ? 2 : !blocked(map, x, y, z, yaw, CROUCH) ? 1 : 0;   // 2 站得下, 1 只能蹲

// ---- 能站的地方 ----
const RING = [[0, 0]]; for (const r of [.25, .45]) for (let a = 0; a < 8; a++) RING.push([Math.cos(a * Math.PI / 4) * r, Math.sin(a * Math.PI / 4) * r]);
function navNear(map, x, y, z) {
  const N = map.nav; let island = null; if (!N?.comp) return null;
  for (const [dx, dz] of RING) for (const q of map._cellPolys(x + dx, z + dz)) {
    if (!map.pointInPoly(q, x + dx, z + dz) || Math.abs(map.polyHeight(q, x + dx, z + dz) - y) > .35) continue;
    if (N.comp[q] === N.main) return 'main'; island = 'island';
  }
  return island;
}
export const onMain = (map, x, y, z, level = 2) => { const N = map.nav; for (const q of map._cellPolys(x, z)) if (N.comp?.[q] === N.main && !(N.low?.[q] > level) && map.pointInPoly(q, x, z) && Math.abs(map.polyHeight(q, x, z) - y) < .3) return true; return false; };
const navUnder = (map, x, y, z) => { const N = map.nav; let r = null; for (const q of map._cellPolys(x, z)) if (map.pointInPoly(q, x, z) && Math.abs(map.polyHeight(q, x, z) - y) < .3) { if (N.comp?.[q] === N.main) return 'near'; r = 'island'; } return r; };
// 没有导航的面: 从这里按 0.2 m 格子铺开, 6 m² 以内到头 = 真是小台面; 铺得更大却没有导航的是地图外面 (navgen 剪掉的) 或太陡的坡
const CELL = .2, SMALL = 150, LIMIT = 700;   // 6 m² 以内不问形状; 更大的 (起重机边的长走道、墙头) 要窄到处处放不下导航, 铺到 28 m² 还是窄的就算
const nkey = (x, y, z) => Math.round(x / CELL) + ',' + Math.round(y / .4) + ',' + Math.round(z / CELL);
function narrow(map, x, y, z) {
  const M = map.vaultNarrow ??= new Map(), hit = M.get(nkey(x, y, z)); if (hit !== undefined) return hit;
  const seen = new Set(['0,0']), todo = [[0, 0, y, -1]];
  const done = ok => { if (M.size > 60000) M.clear(); for (const [a, b, h] of todo) { const k = nkey(x + a * CELL, h, z + b * CELL); if (!M.has(k)) M.set(k, ok); } return ok; };   // 整片同一个结论
  // 有没有一处 1 m 见方全是平的 (缩掉 0.3 m 还剩得下): 那里本该有导航
  let from = 0; const wide = () => { for (; from < todo.length - 40; from++) { const [a, b] = todo[from]; let n = 0; for (let u = -2; u <= 2; u++) for (let v = -2; v <= 2; v++) n += flat.has((a + u) + ',' + (b + v)); if (n === 25) return true; } return false; };
  const flat = new Set(['0,0']);
  for (let i = 0; i < todo.length; i++) {
    // 铺到了主块上 = 一步一步 (≤ 0.3 m) 走得回去: 碎石堆、托盘、斜靠的板子。只把走回去的那条路记成能站, 所以离主块最多 28 m² 铺开的距离, 伸不到地图外面
    // 先铺到箱顶 / 车斗这类孤岛的: 和站在那个孤岛上一样算 (回不回得来查 isles 表)
    const nav = i ? navUnder(map, x + todo[i][0] * CELL, todo[i][2], z + todo[i][1] * CELL) : null;
    if (nav) { for (let k = i; k >= 0; k = todo[k][3]) M.set(nkey(x + todo[k][0] * CELL, todo[k][2], z + todo[k][1] * CELL), nav); return nav; }
    if (todo.length > SMALL && wide()) return done(false); if (todo.length > LIMIT) return done(true);   // 铺了 28 m² 还没有一处 1 m 见方: 长墙头、路缘石、管道
    const [a, b, h] = todo[i];
    for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const u = a + da, v = b + db, k = u + ',' + v; if (seen.has(k)) continue; seen.add(k);
      const g = groundAt(map, x + u * CELL, z + v * CELL, h + STEP, 2 * STEP); if (g === -Infinity) continue;
      if (blocked(map, x + u * CELL, g, z + v * CELL, 0, CROUCH, .1)) continue;
      todo.push([u, v, g, i]); flat.add(k);
    }
  }
  return done(true);
}
// 'main' 主块附近 | 'near' 走得回主块的碎石堆 / 斜面 | 'island' navgen 孤岛 | 'narrow' 小台面 | null 不许站。结果按 0.2 m 格缓存
export function spot(map, x, y, z) {
  if (!Number.isFinite(y)) return null; if (map.trainFloor?.(x, y, z)) return 'near';   // 停着的列车车厢里 (train.js)
  // 斜墙两边可能落入同一缓存格。只认墙内地面，走、跳、松手贴墙挤开都用同一个判定。
  if (railGround(map, x, y, z)) return 'near';
  const C = map.vaultSpots ??= new Map(), k = Math.round(x * 5) + ',' + Math.round(y * 5) + ',' + Math.round(z * 5);
  let s = C.get(k); if (s === undefined) { s = navNear(map, x, y, z) ?? (k => k === true ? 'narrow' : k || null)(narrow(map, x, y, z)); if (C.size > 20000) C.clear(); C.set(k, s); }
  return s;
}

// ---- 判定 ----
// 正前方一列按 0.1 m 步长量高度 (离线端网格 GridSizeZ 2 m、GridSizeY 1.8 m、GridSizeX 0 = 只看正中一列), 找第一个障碍: 起点距离、高度、厚度
export function obstacle(map, x, y, z, ux, uz, reach = 1.6) {
  const G = VAULTING.GridSettings, st = G.SteppingLengthZ, n = Math.round(G.GridSizeZ / st), at = d => groundAt(map, x + ux * d, z + uz * d, y + G.GridSizeY, G.GridSizeY + 1.2) - y;
  const h = [0]; let i0 = -1;
  for (let i = 1; i <= n; i++) {
    h[i] = at(i * st);
    if (i0 < 0) { if (i * st > reach) return null; const b = Math.max(h[i - 1], i > 1 ? h[i - 2] : 0); if (h[i] - Math.min(b, h[i - 1] === -Infinity ? b : h[i - 1]) >= .2 && h[i] >= VAULTING.Climb.MinHeight - .02) i0 = i; }
  }
  if (i0 < 0) return null;
  let lo = (i0 - 1) * st, hi = i0 * st; for (let k = 0; k < 4; k++) { const m = (lo + hi) / 2; if (at(m) >= h[i0] - .15) hi = m; else lo = m; }
  // 顶面: 还没站得下 (0.3 m) 就又高起来的算同一个障碍; 掉下去 0.25 m 以上 = 到头
  let H = h[i0], from = i0, end = -1, j = i0 + 1;
  for (; j <= n; j++) {
    if (h[j] > H + .12) { if ((j - from) * st < .3) { H = h[j]; from = j; continue; } break; }
    if (h[j] < H - .25) { end = j; break; }
  }
  let length = Infinity; if (end > 0) { let a = (end - 1) * st, b = end * st; for (let k = 0; k < 4; k++) { const m = (a + b) / 2; if (at(m) >= H - .25) a = m; else b = m; } length = b - hi; }
  return { edge: hi, height: H, length, rise: (from - i0) * st };
}
// 沿直线把身体盒扫过去 (半宽 HALF, 高 height), 碰到东西 = false
function sweep(map, x, y, z, ux, uz, a, b, yaw, height) {
  const n = Math.max(1, Math.ceil((b - a) / .15));
  for (let i = 0; i <= n; i++) { const d = lerp(a, b, i / n); if (blocked(map, x + ux * d, y, z + uz * d, yaw, height)) return false; }
  return true;
}
const doorway = (map, x, y, z, ux, uz, d) => { for (let s = 0; s < d; s += .1) if (map.doors?.blocks?.(x + ux * s, z + uz * s, x + ux * (s + .1), z + uz * (s + .1), y)) return true; return false; };

// 玩家 p 现在按跳跃 (auto = 走着碰到就自动过的矮障碍) 能做什么 → null | {kind, height, length, edge, dist 落点距离, y 落点地面, crouch 落地只能蹲着, hands 0 / 1 / 2, …}
export function detect(map, p, auto = false, back = true) {
  if (!cov(map)?.overlapsBody || !p.grounded || p.prone || p.poseTransition || p.body?.dead || p.gap) return null;
  const { x, z, yaw } = p, g0 = p.free ? p.floorY : groundAt(map, x, z, p.y + .25, .5), y = Math.abs(g0 - p.y) < .2 || p.free ? g0 : p.y, ux = -Math.sin(yaw), uz = -Math.cos(yaw), V = VAULTING.Vault, C = VAULTING.Climb, rv = auto ? V.Auto : V, rc = auto ? C.Auto : C;
  const slack = .06;   // 导航离墙 0.3 m 再加体素 0.05: 离线端的胶囊能贴得更近一点
  const o = obstacle(map, x, y, z, ux, uz, rv.MinDistantToInteract + slack); if (!o || o.edge > rv.MinDistantToInteract + slack) return null;
  const H = o.height, Hq = grid(H), Lq = grid(o.length); if (Hq > C.MaxHeight || Hq < C.MinHeight) return null;
  // 走得过去的 (台阶、缓坡) 不用翻
  if (H < .45 && !p.free && p.poly >= 0 && walkSegment(map, p.poly, x, z, ux * (o.edge + .35), uz * (o.edge + .35), p.level)?.hi === 1) return null;
  const top = y + H;
  const lift = sweepUp(map, x, y, z, yaw, H);
  // 翻过去: 薄 (≤0.41 m)、高 ≤1.1 m, 后面站得下
  if (lift && Hq <= rv.MaxHeight && Lq <= rv.MaxLength) for (const e of [.45, .35, .6]) {
    const d = o.edge + o.length + e, lx = x + ux * d, lz = z + uz * d, f = groundAt(map, lx, lz, top + .1, 10.5); if (f === -Infinity || f > top - .2) continue;
    const kind = spot(map, lx, f, lz); if (!kind || kind !== 'main' && kind !== 'near' && !back && top - f > BACK) continue;
    const pose = canStand(map, lx, f, lz, yaw); if (!pose || doorway(map, x, y, z, ux, uz, d)) continue;
    if (!sweep(map, x, top, z, ux, uz, 0, d, yaw, Math.max(.75, 1.72 - H))) continue;
    if (top - f > 1 && !clearShaft(map, lx, f, lz, yaw, top)) continue;
    if (kind !== 'main' && kind !== 'near' && back && !(top - f <= BACK && canReturn(map, p, lx, f, lz, yaw, pose)) && !exitOK(map, p, lx, f, lz, pose === 1)) continue;
    return { kind: 'vault', height: H, length: o.length, edge: o.edge, dist: d, y: f, crouch: pose === 1, hands: H > V.MaxWithoutHandHeight ? 1 : 0, ux, uz, spot: kind };
  }
  // 爬上去
  if (Hq <= rc.MaxHeight && Lq >= rc.MinLength - .01) for (const e of [.35, .45, .28, .2, .12]) {
    const d = o.edge + o.rise + e, lx = x + ux * d, lz = z + uz * d, f = groundAt(map, lx, lz, top + .25, .6); if (Math.abs(f - top) > .22 || grid(f - y) > C.MaxHeight || f - y < .2) continue;
    const kind = spot(map, lx, f, lz); if (!kind) continue;
    const pose = canStand(map, lx, f, lz, yaw); if (!pose || doorway(map, x, y, z, ux, uz, d)) continue;
    if (!lift && !p.crouch || !sweep(map, x, Math.max(top, f) + .02, z, ux, uz, 0, d, yaw, CROUCH - .1)) continue;
    if (kind !== 'main' && kind !== 'near' && back && !canReturn(map, p, lx, f, lz, yaw, pose) && !exitOK(map, p, lx, f, lz, pose === 1)) continue;
    return { kind: 'climb', height: f - y, length: o.length, edge: o.edge, dist: d, y: f, crouch: pose === 1, hands: H > C.MaxOneHandHeight ? 2 : H > C.MaxWithoutHandHeight ? 1 : 0, ux, uz, spot: kind };
  }
  return null;
}
// 从 (x, f, z) 转身能翻回高度 y0 附近吗 (落到主块以外之前先问一遍, 保证不会下去就上不来)
function canBack(map, x, f, z, yaw, y0, x0, z0) {
  const r = detect(map, { x, y: f, z, floorY: f, yaw: yaw + Math.PI, free: true, grounded: true, poly: -1 }, false, false);
  return !!r && Math.abs(r.y - y0) <= STEP + .02 && Math.hypot(x + r.ux * r.dist - x0, z + r.uz * r.dist - z0) < .9;
}
// 翻到主块以外的落点之前: 转身走回去 (下台阶、从边上下去) 或翻回去, 要能回到起点附近。按落点 + 起点缓存
function canReturn(map, p, x, f, z, yaw, pose) {
  const y0 = p.free ? p.floorY : p.y, C = map.vaultReturn ??= new Map(), k = [x, f, z, p.x, p.z].map(v => Math.round(v * 5)).join(); let ok = C.get(k); if (ok !== undefined) return ok;
  ok = canBack(map, x, f, z, yaw, y0, p.x, p.z);
  // 走回去: 先转身直走, 不行再试别的方向 (台子背后是缝、旁边是平地的很常见)。踩回主块、或回到起点附近都算
  if (!ok && p.moveStep) for (const d of [0, .785, -.785, 1.57, -1.57, 2.36, -2.36, 3.14]) {
    const w = yaw + Math.PI + d, q = Object.assign(Object.create(Object.getPrototypeOf(p)), p); Object.assign(q, { x, y: f, z, floorY: f, yaw: w, free: true, walked: false, lastNav: null, poly: -1, gap: null, noLedge: null, settle: false, crouch: pose === 1, jumpY: 0, vy: 0, vx: -Math.sin(w) * 2, vz: -Math.cos(w) * 2 });
    for (let i = 0; i < 26 && !ok; i++) {
      const moved = q.moveStep(q.vx * .05, q.vz * .05); q.jumpY = q.vy = 0;
      ok = !q.free || !q.gap && (onMain(map, q.x, q.floorY, q.z) || Math.abs(q.floorY - y0) < STEP + .02 && Math.hypot(q.x - p.x, q.z - p.z) < .7); if (!moved) break;
    }
    if (ok) break;
  }
  if (C.size > 5000) C.clear(); C.set(k, ok); return ok;
}
// 起身: 原地往上抬 H, 头顶得是空的
function sweepUp(map, x, y, z, yaw, H) { for (const k of [.5, 1]) if (blocked(map, x, y + H * k, z, yaw, CROUCH - .1, .16)) return false; return true; }
// 落点上方一直到障碍顶都是空的 (翻过去以后要掉下去)
function clearShaft(map, x, y0, z, yaw, y1) { for (let h = y0 + 1; h < y1; h += 1) if (blocked(map, x, h, z, yaw, 1.1)) return false; return true; }

// ---- 体力 ----
export function cost(v, over) {
  const S = VAULT_STAMINA, one = v.kind === 'climb' ? (v.hands === 2 ? S.ClimbTwoHands : S.ClimbOneHand) : S.VaultOneHand;
  return { legs: lerpV(v.kind === 'climb' ? S.ClimbLegs : S.VaultLegs, over), hands: v.hands ? lerpV(one, over) : 0 };
}
// 按高度挑混合树里的片段 (相邻两档只播近的那个, 时长按两档插值)
export function pick(state, height, clips) {
  const T = STATES[state].tree, h = Math.max(T[0].h, Math.min(T[T.length - 1].h, height)); let i = 0; while (i < T.length - 2 && T[i + 1].h < h) i++;
  const a = T[i], b = T[i + 1], k = (h - a.h) / (b.h - a.h), len = c => clipDuration(c.clip, clips) * c.k;
  return { clip: (k < .5 ? a : b).clip, dur: lerp(len(a), len(b), k) };
}

// 一次翻越: t 归一化时间; 位置沿 (起点 → 落点) 走片段根节点的轨迹, 镜头加片段里头部相对身体的位移。到退出时间交还控制
export class Traversal {
  constructor(p, v, clips) {
    const st = this.state = v.kind === 'climb' ? 'climb' : p.sprint ? 'sprint' : 'vault', S = STATES[st], R = (v.kind === 'climb' ? VAULTING.Climb : VAULTING.Vault).SpeedRange, { clip, dur } = pick(st, v.height, clips);
    this.v = v; this.x = p.x; this.y = p.y; this.z = p.z; this.poly = p.poly; this.clip = clip; this.data = clips?.[clip] || null; this.speed = lerpV(R, p.load?.over || 0);
    this.dur = dur / this.speed; this.exit = S.exit[p.moving > .1 ? 1 : 0]; this.t = 0; this.events = S.events; this.sprint = p.sprint; this.speed0 = Math.hypot(p.vx, p.vz); this.cam = { f: 0, u: 0, r: 0 };
  }
  // 归一化时间 t 处 [前进比例, 抬升比例, 头前, 头上, 头右]; 在退出时间到头
  sample(t) {
    const D = this.data, e = this.exit, k = Math.max(0, Math.min(1, t / e));
    let fwd, up, cam = [0, 0, 0];
    if (D) {
      const at = q => { const s = Math.max(0, Math.min(1, q)) * (D.fwd.length - 1), i = Math.min(D.fwd.length - 2, Math.floor(s)), w = s - i; return a => a[i] + (a[i + 1] - a[i]) * w; };
      const g = at(t), z = at(e); fwd = g(D.fwd) / Math.max(1e-3, z(D.fwd)); up = this.state === 'climb' ? g(D.up) / Math.max(1e-3, z(D.up)) : 0;
      const f = 1 - Math.max(0, (k - .75) / .25); cam = [g(D.hf) * f, g(D.hu) * f, g(D.hr) * f];   // 收尾前把镜头偏移收回到 0
    } else { const s = k * k * (3 - 2 * k); fwd = Math.max(0, (s - .25) / .75); up = Math.min(1, s * 1.5); cam = [0, -.25 * Math.sin(Math.PI * k), 0]; }
    if (this.state === 'climb') { const a = Math.max(0, (this.v.edge - .05) / this.v.dist); fwd = Math.min(fwd, a + (1 - a) * Math.max(0, Math.min(1, (up - .5) / .48))); }   // 没抬够高之前不能钻进障碍里; 抬过一半起逐渐放开 (原来抬到 98% 一帧放开, 往前窜 0.3 米)
    return { fwd: Math.max(0, Math.min(1, fwd)), up: Math.max(0, Math.min(1, up)), cam };
  }
  // → true = 结束。每帧把身体放到轨迹上
  step(p, dt, audio) {
    const t0 = this.t; this.t = Math.min(this.exit, t0 + dt / this.dur);
    for (const [at, ev] of this.events) if (at > t0 && at <= this.t || t0 === 0 && at === 0) audio?.vault?.(this.state, ev, p);
    const { v } = this, s = this.sample(this.t), d = v.dist * s.fwd; p.x = this.x + v.ux * d; p.z = this.z + v.uz * d;
    if (v.kind === 'climb') p.y = this.y + (v.y - this.y) * s.up;
    else p.y = this.y + Math.max(0, v.y - this.y) * s.fwd * s.fwd * (3 - 2 * s.fwd);   // 翻过去: 身体高度不变 (片段里根节点也不动, 抬腿过去), 落差结束后按下落走; 对面地面更高时边走边抬, 不在最后一帧跳上去
    this.cam.f = s.cam[0]; this.cam.u = s.cam[1]; this.cam.r = s.cam[2]; p.speedNow = dt > 0 ? v.dist * (s.fwd - this.sample(t0).fwd) / dt : 0;
    return this.t >= this.exit - 1e-6;
  }
}

// ---- 台面上走 ----
const turns = angles => angles.flatMap(a => [a, -a]).map(a => [Math.cos(a * Math.PI / 180), Math.sin(a * Math.PI / 180)]);
const TURN = turns([15, 30, 45, 60, 75]), TANGENT = turns([83, 87, 89]);
// 踩到主连通块上了就交还给导航
export function toNav(map, p) {
  if (!p.free || p.gap || !p.grounded) return false; const N = map.nav; if (!N?.comp) return false;
  for (const q of map._cellPolys(p.x, p.z)) if (N.comp[q] === N.main && !(N.low?.[q] > p.level) && map.pointInPoly(q, p.x, p.z) && Math.abs(walkHeight(map, q, p.x, p.z) - p.floorY) < .2) { p.poly = q; p.free = false; return true; }
  return false;
}
// 离线算好的表 (tools/navgen/isles.mjs → isles.json): 这里的孤岛回不回得到主块。不在孤岛上 / 没有表 = null
function isleOK(map, x, y, z) {
  const T = map.isles, N = map.nav; if (!T) return null; let r = null;
  for (const [dx, dz] of RING) for (const q of map._cellPolys(x + dx, z + dz)) { const c = N.comp[q]; if (c === N.main || !map.pointInPoly(q, x + dx, z + dz) || Math.abs(map.polyHeight(q, x + dx, z + dz) - y) > .35) continue; if (T[c >> 3] >> (c & 7) & 1) return true; r = false; }
  return r;
}
// 落到主块以外、又爬不回来的地方 (例如从桥架下到起重机驾驶室): 从落点出发另有路回主块就行 (查表)。没有表的图才分几帧现搜 (每次 3 ms), 没搜完先当不行, 按落点缓存
function exitOK(map, p, x, f, z, crouch) {
  const isle = isleOK(map, x, f, z); if (isle !== null) return isle; if (p.sim || map.isles) return false; /* 有表的图只认表, 不在战局里现搜 */ const C = map.vaultExit ??= new Map(), k = Math.round(x * 3) + ',' + Math.round(f * 3) + ',' + Math.round(z * 3); let r = C.get(k); if (typeof r === 'boolean') return r;
  if (!r) { const q = Object.assign(Object.create(Object.getPrototypeOf(p)), p); Object.assign(q, { x, z, y: f, floorY: f, free: true, poly: -1, gap: null, vault: null, jumpY: 0, vy: 0, stood: { x, z }, crouch }); C.set(k, r = escapeRoute(q, 150)); }
  const t = performance.now(), b = map.vaultBudget ?? 3; do { const s = r.next(); if (s.done) { C.set(k, !!s.value); return !!s.value; } } while (performance.now() - t < b); return false;
}
// 走一小步 (≤0.12 m)。返回有没有动
// 站在导航边上往 (ux, uz) 再走: 导航在碎石堆、台沿、斜靠的板子、床脚和矮顶边上比离线端的胶囊停得早。
// 前面 0.5 m 按现在的姿势放得下、一步不超过 0.3 m、是准许站的地方, 就离开导航按碰撞走 (踩回主块自动交还)。空中碰到导航边: 照样按碰撞飞, 落得到台子上
export function leaveNav(map, p, x, z, y, ux, uz) {
  if (!map.moveCover?.overlapsBody || !map.nav?.comp) return false;   // 只认离线端的挡人碰撞, Lite 的碰撞包和画面对不上
  // 铁路口从主块平接到缓坡，起跳经过切边时仍按下方连续地面和净空检查，空中的身体由 tryFree 检查。
  if (p.jumpY > 0 && !railGround(map, x, y, z)) {   // 前面 0.3–0.6 m 有比现在这块地高、又没高过脚的台子才算
    const feet = p.y + p.jumpY; for (const d of [.3, .45, .6]) { const u = x + ux * d, w = z + uz * d, g = groundAt(map, u, w, feet + .1, feet + .1 - y); if (g > y + .15 && !blocked(map, u, feet, w, p.yaw, tallOf(p)) && canStand(map, u, g, w, p.yaw) && spot(map, u, g, w)) { p.floorY = p.y; return true; } }
    // 往下跳到别的导航块上 (主块 / 走得回去的 / 孤岛表说回得来的): 照原版落下去。原来只认高的台子, 跳到下面别的孤岛会悬在边上 (2026-12-22 立交桥电梯井「往下跳踩在空气墙上」)
    for (const d of [.3, .45, .6]) { const u = x + ux * d, w = z + uz * d, g = groundAt(map, u, w, feet + .1, 10.5); if (g > -Infinity && g < y - STEP && !blocked(map, u, feet, w, p.yaw, tallOf(p)) && canStand(map, u, g, w, p.yaw) && landOK(map, p, u, g, w)) { p.floorY = p.y; return true; } }
    return false;
  }
  let f = y; const tall = tallOf(p); for (const d of [.12, .24, .36, .48]) {
    const u = x + ux * d, w = z + uz * d, g = groundAt(map, u, w, f + STEP, 2 * STEP);
    // 列车停站时 (train.js): 站台和车厢之间的空当, 离线端胶囊掉不进去的就迈过去 (tryFree 里同一条规矩)
    if (g === -Infinity && map.trainFloor && !holeFits(map, x, z, ux, uz, y + STEP) && [.5, .7, .9, 1.1, 1.3].some(e => { const a = x + ux * e, b = z + uz * e, h = groundAt(map, a, b, y + STEP, 2 * STEP); return h > -Infinity && map.trainFloor(a, h, b); })) { p.floorY = y; return true; }
    if (g === -Infinity) return dropAhead(map, p, x, z, y, ux, uz, d, f);   // 前面断了: 下面有准许落的地方就离开导航, 交给 ledge 从边上下去
    if (blocked(map, u, g, w, p.yaw, tall) || pinched(map, u, g, w, ux, uz, tall) || g > f + .02 && steep(map, u, g, w)) return false; f = g;
  }
  if (!inRange(map, x + ux * .48, z + uz * .48, f) || map.doors?.blocks?.(x, z, x + ux * .48, z + uz * .48, y)) return false;
  // 导航边界可能落在石头里面。脚底半球还压着凸沿时，不能在换到
  // 自由行走的第一小步把身体放到更低的导航面，再由脱困逻辑推回。
  const depth = p.y - y;
  p.floorY = p.grounded && !p.prone && p.ccGround !== false && depth > CC.step &&
    depth <= STEP + .02 && blocked(map, x, y, z, p.yaw, tall)
    ? supportedFloor(map, x, z, y, p.y, p.yaw, tall) : y;
  return true;
}
// 落点准不准: 主块、走得回主块的碎石堆 / 斜面, 或孤岛表说回得来的孤岛。回不来的坑照旧不让下 (免得困死)
const landOK = (map, p, x, f, z) => { const s = spot(map, x, f, z); return s === 'main' || s === 'near' || !!s && exitOK(map, p, x, f, z, false); };
// 站在导航边上往外走、前面 d 处地面断了: 原来一律挡住 (走下落差 dropGap 只许落回同一块导航), 落到别的孤岛 / 一层层的托盘上就成了空气墙。
// 下面 0.3–0.5 m 外有准许落的地方, 就离开导航按碰撞走, 走到边上由 ledge 照原版落下去
function dropAhead(map, p, x, z, y, ux, uz, d, f) {
  if (!p.grounded || p.prone || p.sliding || !inRange(map, x + ux * d, z + uz * d)) return false;
  for (const e of [d + .3, d + .5]) { const u = x + ux * e, w = z + uz * e, g = groundAt(map, u, w, f - STEP, 10.5); if (g > -Infinity && canStand(map, u, g, w, p.yaw) && landOK(map, p, u, g, w)) { p.floorY = y; return true; } }
  return false;
}
// 前面这个空当放得下离线端的胶囊吗: 往前 0.15–0.75 m、左右 ±0.4 m 找一个圆心, 半径 0.33 的圆里 (圆心 + 8 个点) 都没有台阶高度 (top 往下 0.6 m) 的地面 = 放得下, 是个掉得进去的洞
const RING8 = Array.from({ length: 8 }, (_, k) => [Math.cos(k * Math.PI / 4) * .33, Math.sin(k * Math.PI / 4) * .33]);
function holeFits(map, x, z, u, w, top) {
  for (const s of [.15, .3, .45, .6, .75]) for (const o of [0, .2, -.2, .4, -.4]) { const cx = x + u * s - w * o, cz = z + w * s + u * o; if (groundAt(map, cx, cz, top, 2 * STEP) > -Infinity) continue; if (RING8.every(([a, b]) => groundAt(map, cx + a, cz + b, top, 2 * STEP) === -Infinity)) return true; }
  return false;
}
// 导航生成范围以内 (边上导航是齐齐切断的, 外面还有地面, 不能从那里走出去)
// 海关铁路口导航在 z=-305.9 截断。只补两侧实墙围成的三角形内、与地形同高的范围。
function railGround(map, x, y, z) {
  if (z > -305.89 || z < -312.7 || x < -187 || x > -174 || map.manifest?.name !== 'Customs' || !map.pcTerrain) return false;
  const d = -305.8 - z;
  return d < Math.min((x + 187) * 1.26, (-173.2 - x) * .799) && Math.abs(map.terrainHeight(x,z) - y) < .2;
}
const inRange = (map, x, z, y) => { const B = map.manifest?.nav?.bbox; return !B || x > B[0] && x < B[3] && z > B[2] && z < B[5] || railGround(map, x, y, z); };
// 两边都贴着东西 = 比 0.6 m 还窄的缝 (导航按半径 0.3 收缩, 离线端胶囊半径 0.366): 身体盒 (半宽 0.2) 挤得过去也不让过, 不然会钻进围起来的死角
const pinched = (map, x, y, z, ux, uz, tall) => { const yaw = Math.atan2(-ux, -uz); return [.11, -.11].every(s => blocked(map, x + uz * s, y, z - ux * s, yaw, tall)); };
// 比离线端的坡度上限 (50°) 陡: 前后左右 6 cm 的高差, 两边都在往同一头升才算坡 (单边高起来的是台阶)
const TAN = Math.tan(50 * Math.PI / 180) * .06;
function steep(map, x, y, z) {
  const h = (u, w) => { const g = groundAt(map, x + u, z + w, y + .25, .5); return g === -Infinity ? y : g - y; };
  for (const [u, w] of [[.06, 0], [0, .06], [.042, .042], [.042, -.042]]) { const a = h(u, w), b = -h(-u, -w); if (a * b > 0 && Math.min(Math.abs(a), Math.abs(b)) > TAN) return true; }
  return false;
}
export function freeStep(map, p, dx, dz, startY = p.floorY) {
  const len = Math.hypot(dx, dz); if (len < 1e-7) return false;
  if (tryFree(map, p, dx, dz, false, startY)) return true;
  for (const [c, s] of TURN) if (tryFree(map, p, c * (dx * c - dz * s), c * (dz * c + dx * s), p.walked, startY)) return true;
  // 贴着弧边退回时，75° 的投影仍可能顶在凸角上。只给已走入窄缝、正往入口退的玩家补试近切线小步。
  const L = p.lastNav;
  if (p.walked && p.grounded && !p.sliding && L && Math.abs(L.y - p.floorY) < .04
      && dx * (L.x - p.x) + dz * (L.z - p.z) > .7 * len * Math.hypot(L.x - p.x, L.z - p.z)
      && pinched(map, p.x, p.floorY, p.z, dx / len, dz / len, tallOf(p))) {
    for (const [c, s] of TANGENT) if (tryFree(map, p, c * (dx * c - dz * s), c * (dz * c + dx * s), true, startY)) return true;
  }
  return false;
}
const lip = (map, x, z, feet) => groundAt(map, x, z, feet + LEG + .08, LEG - .02) > feet + .1;
// 只在碰撞面确实托住脚、身体净空也足够时沿用支撑。既不能凭空
// 抬高脚面，也不能借斜面的交点误差爬上超过步高的障碍。
function supportedFloor(map, x, z, floor, from, yaw, tall, actual = from) {
  const support = ccGround(map, x, z, floor, from);
  if (support === null) return floor;
  const h = Math.min(support, from);
  if (h > floor && support <= from + CC.step + .002 && !blocked(map, x, h, z, yaw, tall)) return h;
  // 连续两次跨沿时，上一小步的中心射线可能已经比实际脚底低很多。
  // 只在身体中心会嵌入时，从真实脚高再试一次，仍需新的支撑和净空。
  if (actual - from > CC.skin && actual - from <= STEP + .02 &&
      support > from && blocked(map, x, floor, z, yaw, tall, .08))
    return supportedFloor(map, x, z, floor, actual, yaw, tall);
  return floor;
}
function tryFree(map, p, dx, dz, slide = false, startY = p.floorY) {
  const x = p.x + dx, z = p.z + dz, air = p.jumpY, y0 = p.floorY, feet = (air > 0 ? p.y : y0) + air, tall = tallOf(p), yaw = p.yaw;
  if (map.doors?.blocks?.(p.x, p.z, x, z, feet)) return false;
  let f = groundAt(map, x, z, feet + (air > 0 ? .1 : STEP), 10.5); if (f === -Infinity) return false;
  // 空中: 前面台子的顶面比脚高 0.1–0.28 m 时, 量地面 (脚上 0.1 m) 和身体盒 (脚上 0.27 m 起) 都碰不到它, 身体中心会钻进箱子里再落下去卡住
  // (2026-12-23 实验室 148.7, 4.1, −399.5)。离线端胶囊底的半球会顶在边上滑开, 这里当挡住; 已经在里面的让出来
  if (air > 0 && lip(map, x, z, feet) && !lip(map, p.x, p.z, feet)) return false;
  let drop = feet - f;
  const bridging = air <= 0 && drop > STEP + .02;
  // 脚下只是一道缝 (立交桥电梯井: 桥头和箱顶之间 5 cm、另一处 0.45 m): 离线端胶囊 (直径 0.73) 掉不进去的缝就当没有, 往前 0.6 m 内找台阶高度的地面接着走。
  // 掉得进去的洞 (工厂椽子之间 1.2 × 0.9 m) 照旧交给 ledge 往下落
  if (bridging) {
    let wedged = false;
    const l = Math.hypot(dx, dz), u = dx / l, w = dz / l;
    if (!holeFits(map, x, z, u, w, feet + STEP)) for (const s of [.08, .14, .2, .3, .4, .5, .6]) {
      const g = groundAt(map, x + u * s, z + w * s, feet + STEP, 2 * STEP);
      if (g === -Infinity) continue;
      // 连续借用更低的支撑，可能让脚底降到一步爬不回的位置。身体中心会嵌入时，继续找对岸支撑。
      if (p.walked && feet - g > .08 && p.lastNav?.y - g > STEP + .02 && blocked(map, x, g, z, yaw, tall, .08)) {
        wedged = true;
        continue;
      }
      f = g;
      drop = feet - f;
      break;
    }
    if (wedged && drop > STEP + .02) return false;
  }
  if (air <= 0 && drop < -.02 && steep(map, x, f, z)) return false;
  // 从边上下去: 走到边外、贴着边的身体放得下为止再落 (复用走下落差的缺口: moveGap 推进, 过了 fallAt 转成下落)
  if (air <= 0 && drop > STEP + .02) return !slide && ledge(map, p, dx, dz);   // 从导航上走出来的, 沿边滑的时候不往下跳 (也省得每帧朝 10 个方向找落点)
  if (blocked(map, x, Math.max(f, feet), z, yaw, tall)) {
    // 起步时就和东西重叠 (贴着刚下来的台子、落在缝里): 准许往外挪, 但身体中心部分必须是空的
    if (!blocked(map, p.x, feet, p.z, yaw, tall) || blocked(map, x, Math.max(f, feet), z, yaw, tall, .08)) return false;
  }
  const len = Math.hypot(dx, dz), ux = dx / len, uz = dz / len;
  if (pinched(map, x, Math.max(f, feet), z, ux, uz, tall)) {
    // 不走入新的窄缝；已经在里面的（例如翻越后）仍能走出去。
    if (!pinched(map, p.x, feet, p.z, ux, uz, tall)) return false;
    // 工厂低梁：坡上只升几毫米，回头按较高脚面检测就会顶住旧位置。
    // 进入前用同一高度复查退路，保留原有净空，不在退出时忽略顶板。
    if (air <= 0 && p.walked && f > feet && f - feet < .005 &&
        blocked(map, p.x, f, p.z, yaw, tall) && !blocked(map, p.x, feet, p.z, yaw, tall) &&
        !blocked(map, x, f, z, yaw, tall)) return false;
  }
  // 从主块一步一步 (≤ 0.3 m) 走出来的: 离出发点 3 m 以内不用再查是不是准许站的面 (铺面要几十毫秒), 再远照查
  const L = p.lastNav, strolled = air <= 0 && L && (x - L.x) ** 2 + (z - L.z) ** 2 < 9 && Math.abs(drop) <= STEP + .02 && Math.abs(f - L.y) < 1.5 && inRange(map, x, z, f);
  // 退回时两片地面只差几毫米，按较高脚面通过的盒角在落脚后仍可能嵌进凸沿。
  if (strolled && p.walked && drop > 0 && drop < .02 && Math.abs(L.y - y0) < .04 && dx * (L.x - p.x) + dz * (L.z - p.z) > 0 &&
      blocked(map, x, f, z, yaw, tall) && !blocked(map, p.x, feet, p.z, yaw, tall)) {
    if (pinched(map, p.x, feet, p.z, ux, uz, tall)) return false;
  }
  if (!strolled && !allowed(map, x, f, z, y0)) return false;
  // 沿凸沿侧滑的投影很短，也要按投影后的实际距离检查 50° 坡限，
  // 不能借几厘米的下坡挤进无法原路退出的斜缝。
  if (strolled && p.walked && !bridging && slide && f - L.y > CC.skin &&
      drop > .02 && drop > 1.19 * len && steep(map, x, f, z)) return false;
  // 已经下到一步退不回的深度，继续走会嵌进岩壁时，检查整段下落轨迹。
  // 比较当前脚面而非待走的低点，避免在仍能退出的石头边缘提前封住退路。
  if (air <= 0 && L && p.walked && !bridging && drop > 1.19 * len && L.y - feet > STEP &&
      blocked(map, x, f, z, yaw, tall, .08) && steep(map, x, f, z))
    return !slide && ledge(map, p, dx, dz);
  // 凸起背面若落脚后会嵌进过陡的坡，沿边滑动。攀上台面后的切向小步也会逐渐滑进斜面。
  if (strolled && !bridging && f > L.y &&
      (p.walked ? drop > .02 : L.climb && drop > 0 && dx * (p.x - L.x) + dz * (p.z - L.z) > 0) &&
      blocked(map, x, f, z, yaw, tall) && steep(map, x, f, z)) return false;
  // 下面是站不下人的缝就不进去 (刚离开台边时身体还压着边, 往前 0.45 m 以内站得下也算)
  const onFoot = air <= 0 && !p.prone && p.ccGround !== false;
  // 小步下坡时单步落差可能只有几毫米，但中心射线已经比脚底低了
  // 半级台阶。只处理近处的身体中心嵌入、窄缝侧滑或连续陡面。
  // 普通斜坡仍按中心射线走，避免一直被身后的凸沿托住。
  const depth = p.y - f;
  const sinking = onFoot && (p.walked
    ? strolled && drop > 0 && drop <= .08 && depth > STEP / 2 && depth <= STEP + .02 &&
      (blocked(map, x, f, z, yaw, tall, .08) ||
       slide && depth <= CC.step && pinched(map, x, feet, z, ux, uz, tall) ||
       !slide && p.y - feet > STEP / 2 && feet > L.y && drop > 1.19 * len && depth > CC.step &&
       steep(map, x, f, z) && steep(map, p.x, feet, p.z))
    : drop >= 0 && depth > CC.step);
  if ((drop > .08 || sinking) && !canStand(map, x, f, z, yaw)) {
    if (drop > .08) {
      const l = Math.hypot(dx, dz), ok = [.25, .45].some(s => { const u = x + dx / l * s, w = z + dz / l * s, g = groundAt(map, u, w, feet + .1, 10.5); return g > -Infinity && allowed(map, u, g, w, y0) && canStand(map, u, g, w, yaw); });
      if (!ok) return false;
    }
    // 跨过碎石边缘：中心射线已落在低处，脚底半球还在上面。
    // 保留原来的前方落脚点检查；最多维持原高度，不借此爬高。
    // 按射线低点硬放会嵌进石头，下一帧 settle 又把人往后推。
    if (onFoot && drop <= STEP + .02) {
      const from = sinking && drop <= .08 ? p.y : feet;
      f = supportedFloor(map, x, z, f, from, yaw, tall, p.walked ? p.y : from);
    }
  }
  // 沿陡面斜下（行进方向 30°–50°）时，射线可能已低于脚底半球。
  // 只在脚还没完全离开上一级时复核支撑。已下到下一层或走缓坡，
  // 仍按原射线走，以免被身后的边沿绊住。
  if (onFoot && strolled && p.walked && !bridging && drop < .08 && drop > len / Math.sqrt(3) && drop <= 1.19 * len &&
      L.y - p.y <= STEP && L.y - f > CC.radius && p.y - f > CC.step &&
      blocked(map, x, f, z, yaw, tall) && steep(map, x, f, z))
    f = supportedFloor(map, x, z, f, p.y, yaw, tall);
  // 贴下小台阶后若仍会撞进陡壁，让 freeStep 尝试沿边走。已经嵌入
  // 的仍允许往外走；超过身体盒离地间隙的落差继续使用前方落脚点判定。
  const descent = y0 - f;
  if (strolled && p.walked && !bridging && f < L.y &&
      descent > .08 && descent <= LEG + .07 && descent > 1.19 * len &&
      blocked(map, x, f, z, yaw, tall, .08) && !blocked(map, p.x, feet, p.z, yaw, tall, .08) &&
      steep(map, x, f, z)) return false;
  if (air > 0 && y0 - f > STEP && spot(map, x, f, z) !== 'main' && !landOK(map, p, x, f, z)) {   // 下面是回得来的地方就照原版落下去, 回不来的坑才要求爬得回原处
    const l = Math.hypot(dx, dz), u = x + dx / l * .3, w = z + dz / l * .3, g = groundAt(map, u, w, feet + .1, 10.5); if (!(g > -Infinity) || Math.abs(g - f) > STEP || !canBack(map, u, g, w, Math.atan2(-dx, -dz), y0, p.stood?.x ?? p.x, p.stood?.z ?? p.z)) return false;
  }
  // When an approach already climbed part of a step, stop on that edge only
  // if committing the new floor now would exceed the full step height.
  if (air <= 0 && f - startY > STEP + .02) return true;
  // 快速下落时，空中的身体能过不代表落地后能站。只拦从安全处
  // 进入障碍的水平分量，让 freeStep 贴边滑动，已在障碍中的仍能退出。
  if (air > 0 && p.vy < -3 && feet - Math.min(f, y0) < 4.5 &&
      !canStand(map, x, f, z, yaw) && canStand(map, p.x, y0, p.z, yaw)) {
    // 窄沿可以飞越；较远的探点只认边沿下方的空地。探点不用于移动。
    let clear = false;
    for (const d of [.18, STEP]) {
      const u = x + d * ux, w = z + d * uz, g = groundAt(map, u, w, feet + .1, 10.5);
      if (g > -Infinity && (d < STEP || g < y0 - STEP) && canStand(map, u, g, w, yaw) &&
          allowed(map, u, g, w, y0) && !blocked(map, u, feet, w, yaw, tall)) {
        clear = true;
        break;
      }
    }
    if (!clear) return false;
  }
  if (air > 0) p.walked = false;
  if (air > 0) { p.jumpY = Math.max(1e-6, air + p.y - f); p.y = f; }   // 地面上 p.y 由 player.update 平滑跟上 floorY (镜头不抖)
  if (f < y0 - .1 || air > 0) p.settle = true;
  p.floorY = f; p.x = x; p.z = z; if (air <= 0) p.stood = { x, z }; return true;
}
// 松手后的滑行 (p.slideFrom = 松手处) 停在高处不下去, 是本作有意的取舍 (离线端会滑下去, analysis/inertia/REPORT.md §4)。一步 ≤ 0.3 m 地顺着近乎竖直的面照样能溜下去
// (海关 0.7 m 里降了 1.5 m), 所以从松手处算起比「一级台阶 + 50° 坡」(离线端控制器的坡度上限) 更陡就不走
export const tooSteep = (p, x, f, z) => !!p.slideFrom && f > -Infinity && p.slideFrom.y - f > STEP + 1.19 * Math.hypot(x - p.slideFrom.x, z - p.slideFrom.z);
// 刚从台边下来, 身体半边还蹭着台子: 往最近的空处挤开 (角色控制器的脱离), 2 m/s
export function settle(map, p, dt) {
  const y = p.floorY, tall = tallOf(p); if (!p.settle || !p.grounded || p.gap) return;
  if (!blocked(map, p.x, y, p.z, p.yaw, tall)) { p.settle = false; return; }
  // 连续推杆走不动时优先向前或侧方脱离，确实没有路才往回退。
  // 两轮查的是同一组候选点，净空、视线、门和坡度限制完全相同。
  const pushing = p.walked && p.pushing && p.stuckT > .1 && Math.hypot(p.vx, p.vz) > .03;
  for (let pass = 0; pass < (pushing ? 2 : 1); pass++) for (const r of [.06, .12, .2, .3, .45]) for (let a = 0; a < 12; a++) {
    const ux = Math.cos(a * Math.PI / 6), uz = Math.sin(a * Math.PI / 6);
    if (pushing && (ux * p.vx + uz * p.vz < 0) !== (pass === 1)) continue;
    const x = p.x + ux * r, z = p.z + uz * r, f = groundAt(map, x, z, y + .1, .35);
    if (f === -Infinity || blocked(map, x, f, z, p.yaw, tall) || !allowed(map, x, f, z, y) || !seen(map, p.x, y, p.z, x, f, z) || map.doors?.blocks?.(p.x, p.z, x, z, y)) continue;   // 不能往薄墙那一边挤
    const s = Math.min(r, 2 * dt), g = groundAt(map, p.x + ux * s, p.z + uz * s, y + .1, .1 + STEP); if (tooSteep(p, p.x + ux * s, g, p.z + uz * s)) break;
    p.x += ux * s; p.z += uz * s; if (g > -Infinity) p.floorY = g; return;
  }
  p.settle = false;
}
// 中间有没有隔着墙: 膝盖和胸口两条线
const seen = (map, x, y, z, u, f, w) => { const dx = u - x, dz = w - z, l = Math.hypot(dx, dz) || 1, t = Math.max(y, f); return [.45, 1.1].every(h => cov(map).distance({ x, y: t + h, z }, { x: dx / l, y: 0, z: dz / l }, l) >= l); };
// 兜底: 身体嵌在缝里、推着走 1 秒也没动 → 放到 1.4 m 内最近的、站得下的地方, 再没有就回到离开导航之前的位置
export function rescue(map, p) {
  const y = p.floorY, tall = tallOf(p); if (!blocked(map, p.x, y, p.z, p.yaw, tall)) return false;
  p.rescues = (p.rescues || 0) + 1; let best = null, bd = 9;
  if (p.rescues % 3) for (let r = .4; r <= 1.41 && !best; r += .1)   // 第三次还在这附近卡: 直接回到翻越之前的位置
    for (let a = 0; a < 16; a++) {
    const x = p.x + Math.cos(a * Math.PI / 8) * r, z = p.z + Math.sin(a * Math.PI / 8) * r, f = groundAt(map, x, z, y + 1.3, 2.6), d = r + Math.abs(f - y);
    if (f === -Infinity || d >= bd || !canStand(map, x, f, z, p.yaw) || !spot(map, x, f, z) || !seen(map, p.x, y, p.z, x, f, z)
      || map.doors?.overlapsLeaf?.(x, z, f) || acrossDoor(map, p, x, f, z)) continue; best = { x, z, f }; bd = d;
  }
  if (best) { p.x = best.x; p.z = best.z; p.floorY = best.f; p.crouch ||= canStand(map, best.x, best.f, best.z, p.yaw) === 1; return true; }
  const L = p.lastNav;
  return !!L && clearReturn(map, L.x, L.y, L.z, p.yaw) && !acrossDoor(map, p, L.x, L.y, L.z) && putBack(p, L);
}
// 应急挪位是一整步，起终点都没压门板也可能跨过它。按门现在的角度再查一次。
function acrossDoor(map, p, x, f, z) {
  if (!map.doors?.panelDistance) return false;
  const floor = p.free ? p.floorY : p.y;
  const dx = x - p.x, dz = z - p.z, dy = f - floor, l = Math.hypot(dx, dy, dz);
  if (l < 1e-6) return false;
  const u = { x: dx / l, y: dy / l, z: dz / l };
  return map.doors.panelDistance({ x: p.x, y: floor + .9, z: p.z }, u, l) < l;
}
// 放回一个自己站过的主块位置 (不会到没去过的地方, 当不了穿墙用)
function putBack(p, L) {
  if (!L) return false; p.x = L.x; p.z = L.z; p.y = p.floorY = L.y; p.poly = L.poly; p.free = false; p.gap = p.blockedGap = p.noLedge = p.air = null; p.settle = false; p.jumpY = p.vy = p.vx = p.vz = 0; p.ccX = NaN; p.glide?.clear?.(p.yaw); return true;
}
// 从 p0 出发能不能回到主连通块: 每步朝 16 个方向各试「走 0.7 秒」和「按跳跃 / 翻越再往前」, 广度优先。
// 生成器: 每试一次 yield 一次, 调用方自己控制每帧跑多久; 最后 return true (有路) / false (搜完都没有)
export function* escapeRoute(p0, limit = 600, strict = false, deep = false) {   // strict: 搜到上限也不算有路; deep: 踩到只能蹲 / 趴的面不算出来 (脱困用)
  const nop = () => {}, clone = p => { const q = Object.assign(Object.create(Object.getPrototypeOf(p0)), p); q.inp = { x: 0, z: 0, vx: 0, vz: 0, lx: 0, lz: 0, pause: 0 }; q.updateVitals = q.updatePosture = q.land = nop;
    q.vault = q.gap = q.blockedGap = q.noLedge = q.trapAt = q.landLimit = q.air = q.search = null; q.vx = q.vz = q.vy = q.jumpY = q.stuckT = q.freeT = q.bumpT = 0; q.jumpT = -1; q.lastNav = null; q.sim = true; q.walked = false; return q; };
  const key = p => Math.round(p.x / .35) + ',' + Math.round(p.floorY / .4) + ',' + Math.round(p.z / .35), seen = new Set([key(p0)]), todo = [clone(p0)];
  // 同高度的主块就在身边时再试蹲行和助跑跳。深坑、远离导航的位置不扩大搜索量。
  const nearExit = deep && p0.safe && Math.hypot(p0.safe.x - p0.x, p0.safe.z - p0.z) <= PEN.nook
    && Math.abs(p0.safe.y - (p0.free ? p0.floorY : p0.y)) < STEP;
  const actions = nearExit ? ['walk', 'jump', 'crouch', 'sprint'] : ['walk', 'jump'];
  for (let i = 0; i < todo.length; i++) {
    if (i >= limit) return !strict;   // 地方很大, 不算困住
    for (let a = 0; a < 16; a++) for (const action of actions) {
      const q = clone(todo[i]), sprint = action === 'sprint';
      q.yaw = a * Math.PI / 8;
      const y = q.free ? q.floorY : q.y, fit = canStand(p0.map, q.x, y, q.z, q.yaw);
      q.crouch = fit === 1 || action === 'crouch';
      q.prone = !q.crouch && fit === 0 && !blocked(p0.map, q.x, y, q.z, q.yaw, PRONE);
      q.stamina = q.maxStamina; q.handStamina = q.maxHandStamina;
      const at = sprint ? 21 : action === 'jump' ? 0 : -1;
      for (let k = 0; k < (at >= 0 ? 110 + at : 42); k++) {
        if (k === at) q.jump(null);
        q.stamina = q.maxStamina; q.update(1 / 60, { mx: 0, mz: k < (sprint ? 81 : 60) ? 1 : 0, sprint }, null);
        if (!q.vault && (deep ? !q.free && safeAt(q) || q.free && q.grounded && onMain(q.map, q.x, q.floorY, q.z, 0) : !q.free || q.grounded && onMain(q.map, q.x, q.floorY, q.z))) return true;
        if (deep && k % 8 === 7) yield todo.length;
      }
      if (!q.vault && !q.gap && q.grounded) { if (isleOK(q.map, q.x, q.floorY, q.z)) return true; /* 走到确认能回主块的孤岛上也算 */ const k = key(q); if (!seen.has(k)) { seen.add(k); todo.push(q); } }
      yield todo.length;
    }
  }
  return false;
}
// 困住的保险 (player.update 每帧调)。原来的三道 (6 秒没走出 0.9 m、12 秒直接挪、25 秒后搜路) 在海关地下室全没起作用 (2026-12-23 线上玩家,
// analysis/traps/REPORT.md): 走出去的 (walked) 不算、一蹭到只能蹲的主块面就清零、搜到 600 步当成「地方很大」, 放回的又是坑底那个位置。
// 现在: 记住上一次站在站得直的主块上的位置 (safe); 之后一直没回去过、推着走却出不了 7 m, 才算困。撞着东西推的时间 (bump) 够 3 秒先搜路, 搜完确认没路就放回 safe;
// 有路或仍在搜时不因小范围计时就挪人。一直碰壁走不出去的仍有跨台面和长计时兜底。
export const PEN = { r: 7, push: 8, bump: 3, slowPush: 20, slowBump: 7, isle: 3, nook: 1.5, fast: .4, stray: 3.75 };   // nook / fast: 连 1.5 m 都没挪出去的 (夹在缝里、箱子油桶围出来的一两平米), 时间按 0.4 倍: 没路 3 秒多、有路但找不到 8 秒 (2026-12-23 调快, analysis/barreltrap/REPORT.md)   // stray: 坑比 7 m 大的 (灯塔海边礁石 31 × 6 m), 换了地方不清零的总时间, 按 3.75 倍 (推满 75 秒, 和调快以前一样: 大地方不急, 免得误放)
const safeAt = p => p.poly >= 0 && !p.free && p.map.nav.comp[p.poly] === p.map.nav.main && !(p.map.nav.low?.[p.poly] > 0);
// 主块的边缘偶尔悬空，门板还会转动。只保留自己走过且有地、有净空的位置，放回之前再查一次。
function clearReturn(map, x, y, z, yaw) {
  if (!Number.isFinite(x + y + z)) return false;
  const f = groundAt(map, x, z, y + .3, .8);
  return canStand(map, x, f, z, yaw) === 2 && !map.doors?.overlapsLeaf?.(x, z, f);
}
export function watch(map, p, dt, pushing, budget = 2) {
  if (!map.nav?.comp || p.sim) return false;
  // 跨台面保留一次挣脱的累计时间。松杆守点或暂停后取消，不把断断续续的走动拼成一次。
  if (p.stray) {
    if (!pushing) {
      if ((p.stray.pause += dt) > .45) p.pen = p.stray = null;
    } else {
      p.stray.pause = 0;
      p.stray.elapsed += dt;
    }
  }
  if (p.gap || p.vault || !p.grounded) return false;
  // 铁路口两墙间能直接退回主块，顶着墙不应触发搜路和回传。保留进来前的 safe，嵌墙仍走原来的脱困流程。
  if (p.free && railGround(map, p.x, p.floorY, p.z)) {
    if (!blocked(map, p.x, p.floorY, p.z, p.yaw, tallOf(p))) {
      p.pen = p.stray = null;
      return false;
    }
    p.settle = true;   // 停住转身时盒角会擦进斜墙，松杆时也要按原净空、隔墙检查逐步退开
  }
  if (safeAt(p)) {
    if (p.pen || p.stray) p.pen = p.stray = null;
    const S = p.safe;
    if (S && p.poly === S.poly && (S.x - p.x) ** 2 + (S.z - p.z) ** 2 + (S.y - p.y) ** 2 < .04) return false;
    if (clearReturn(map, p.x, p.y, p.z, p.yaw)) {
      const s = p.safe ??= {};
      s.x = p.x; s.y = p.y; s.z = p.z; s.poly = p.poly; s.yaw = p.yaw;
    }
    return false;
  }
  if (!pushing) return false;
  if (!p.safe) return false; const y = p.free ? p.floorY : p.y; let A = p.pen;
  if (!A || Math.hypot(A.x - p.x, A.z - p.z) > PEN.r || Math.abs(A.y - y) > 2.5) A = p.pen = { x: p.x, y, z: p.z, push: 0, bump: 0, run: null, way: false, k: 1, far: 0 }, isleOK(map, p.x, y, p.z) === true && (A.way = true, A.k = PEN.isle);   // way: 已知有路; k: 时间倍数
  const B = p.stray ??= { push: 0, bump: 0, held: 0, blocked: 0, elapsed: dt, hits: 0, pause: 0, x: p.x, z: p.z, fromX: p.x, fromZ: p.z };
  // 迷宫有相连的独立台面。换了台面仍在附近反复碰壁时，保留短计时。
  if ((p.x - B.x) ** 2 + (p.z - B.z) ** 2 > (PEN.r * 2) ** 2) {
    B.x = p.x; B.z = p.z; B.held = B.blocked = 0;
  }
  B.held += dt;
  A.push += dt; B.push += dt;
  const hitting = p.speedNow < .35 * Math.hypot(p.vx, p.vz);
  if (hitting) {
    A.bump += dt; B.bump += dt; B.blocked += dt; B.hits += dt;
  } else {
    A.bump = Math.max(0, A.bump - dt * .2); B.bump = Math.max(0, B.bump - dt * .2);
  }
  const dropped = p.safe.y - y > BACK;
  if (B.held >= 30 && B.blocked >= 6 && B.blocked >= B.held * .15 && (dropped || A.push >= PEN.push)) return free(p);
  // 海边礁石可能从一处深坑走到下一处。远离入口时须仍在爬不回的下方、
  // 累计碰壁更久、又在当前区域持续尝试且此刻正撞住；正常沿途移动不触发。
  if (B.elapsed > PEN.slowPush * PEN.stray && B.hits >= PEN.bump) {
    const close = (B.fromX - p.x) ** 2 + (B.fromZ - p.z) ** 2 < (PEN.r * 5) ** 2;
    if (close || dropped && hitting && B.hits >= PEN.slowBump && B.held >= PEN.push) return free(p);
  }
  if (A.far < PEN.nook) A.far = Math.max(A.far, Math.hypot(A.x - p.x, A.z - p.z)); const k = A.k === 1 && A.far < PEN.nook ? PEN.fast : A.k;
  // 低于来路超过能爬回去的高度时保留旧兜底，避免沿崖底越走越远。
  if (dropped && A.push > PEN.slowPush * k && A.bump > PEN.slowBump * k) return free(p);
  if (B.push > PEN.slowPush * PEN.stray * Math.min(A.k, 2) && B.bump > PEN.slowBump * PEN.stray * Math.min(A.k, 2)) return free(p);
  if (A.way || A.push < PEN.push * k || A.bump < PEN.bump * k) return false;
  if (!A.run) {
    A.startX = p.x; A.startY = y; A.startZ = p.z;
    A.run = escapeRoute(p, 400, false, true);
  }
  const t = performance.now();
  do {
    const r = A.run.next();
    if (r.done) {
      A.run = null;
      // 搜路分多帧完成，已经走出原搜索格时，“无路”不是当前位置的结论。
      if (r.value) { A.way = true; return false; }
      if (Math.hypot(p.x - A.startX, p.z - A.startZ) > .35 || Math.abs(y - A.startY) > .4) {
        if (A.retried) {
          if (A.far < PEN.nook) return free(p); // 在同一小缝两个位置都找不到路
          A.way = true;   // 已经走开，交给长计时
        }
        A.retried = true;
        return false;
      }
      return free(p);
    }
  } while (performance.now() - t < budget);
  return false;
}
function free(p) {
  const S = p.safe;
  // 站过的落脚点仍然空着，途中也可能有刚关上的门。长计时回退和短距离挪位一样重新验门。
  if (!S || !clearReturn(p.map, S.x, S.y, S.z, S.yaw ?? 0) || acrossDoor(p.map, p, S.x, S.y, S.z)) return false;
  p.pen = p.stray = null;
  p.rescues = (p.rescues || 0) + 1;
  p.freed = (p.freed || 0) + 1;
  return putBack(p, S);
}
const allowed = (map, x, f, z, from) => { const s = spot(map, x, f, z); return !!s && (s === 'main' || from - f <= BACK); };
// 从台沿直落到窄缝前，找另一侧胶囊会先接触的低台面。若两沿间距
// 小于导航直径，脚不应穿过它落到夹缝底。只加一个候选，仍须通过原有
// 的落点、回程、净空、门和轨迹检查。宽洞、平地、上行均不作此处理。
function rimAfterGap(map, x, y, z, ux, uz, start, floor) {
  const at = d => groundAt(map, x + ux * d, z + uz * d, y + .1, 10.5);
  let lo = start;
  for (let i = 1; i <= 6; i++) {
    let hi = Math.min(.6, start + .06 * i), f = at(hi);
    if (f > floor + STEP) {
      if (f >= y - STEP) return 0;
      for (let k = 0; k < 5; k++) { const mid = (lo + hi) / 2; if (at(mid) > floor + STEP) hi = mid; else lo = mid; }
      return hi - start;
    }
    if (hi === .6 || !Number.isFinite(f) || Math.abs(f - floor) > STEP) break;
    lo = hi;
  }
  return 0;
}
// 水平和终点竖井都空，也可能在平抛中段穿过一层楼板。沿脚底抛物线
// 分段检查（每段下落误差不超过 4 mm），擦到落点最后几厘米由贴地处理。
function clearFall(map, x, y, z, ux, uz, edge, far, speed) {
  if (far <= 0) return true;
  const n = Math.max(1, Math.ceil(far / (speed * .05))), dx = far / n;
  for (let i = 0; i < n; i++) {
    const s = edge + i * dx, t = i * dx / speed, dt = dx / speed;
    const h = y - 4.905 * t * t, dy = -9.81 * (t + dt * .5) * dt;
    const l = Math.hypot(dx, dy), o = { x: x + ux * s, y: h + .05, z: z + uz * s };
    if (cov(map).distance(o, { x: ux * dx / l, y: dy / l, z: uz * dx / l }, l) < l) return false;
  }
  return true;
}
function ledge(map, p, dx, dz) {
  const no = p.noLedge, len = Math.hypot(dx, dz), ux = dx / len, uz = dz / len, { x, z, yaw } = p, y = p.floorY; if (no && Math.hypot(no.x - x, no.z - z) < .04 && no.ux * ux + no.uz * uz > .99) return false;
  const v = Math.max(.6, Math.hypot(p.vx, p.vz)); let wait = false;
  for (const fallAt of [.26, .34, .45]) {
    if (blocked(map, x + ux * fallAt, y, z + uz * fallAt, yaw, p.crouch ? CROUCH : STAND)) return false;   // 边外有栏杆 / 墙
    const f0 = groundAt(map, x + ux * fallAt, z + uz * fallAt, y + .1, 10.5); if (f0 === -Infinity) return false; if (y - f0 <= STEP) continue;
    const t = Math.sqrt(2 * (y - f0) / 9.81);
    for (const option of [v * t, v * t * .5, .12, null, 0]) {
      let far = option;
      if (option === null) {
        if (y - f0 > BACK || spot(map, x + ux * fallAt, f0, z + uz * fallAt) !== 'narrow') continue;
        far = rimAfterGap(map, x, y, z, ux, uz, fallAt, f0);
        if (!far || far > v * t) continue;
      }
      const L = fallAt + far, lx = x + ux * L, lz = z + uz * L, f = groundAt(map, lx, lz, y + .1, 10.5); if (f === -Infinity || Math.abs(f - f0) > .6 && f > f0) continue;
      // 落点比边下地面高时，不能沿用下层的飞行时间；继续试较近的落脚点。
      if (y - f <= STEP || far > v * Math.sqrt(2 * (y - f) / 9.81) + 1e-6) continue;
      const s = spot(map, lx, f, lz); if (!s || !canStand(map, lx, f, lz, yaw) || doorway(map, x, y, z, ux, uz, L)) continue;
      if (option === null && (steep(map, lx, f, lz) || acrossDoor(map, p, lx, f, lz) || map.doors?.overlapsLeaf?.(lx, lz, f))) continue;
      if (!clearShaft(map, lx, f, lz, yaw, y) || !sweep(map, x, y, z, ux, uz, fallAt, L, yaw, CROUCH)) continue;
      if (!clearFall(map, x, y, z, ux, uz, fallAt, far, v)) continue;
      if (s !== 'main' && s !== 'near' && !(y - f <= BACK && canBack(map, lx, f, lz, Math.atan2(-ux, -uz), y, x, z)) && !exitOK(map, p, lx, f, lz, false)) { wait ||= !p.sim && typeof map.vaultExit?.get(Math.round(lx * 3) + ',' + Math.round(f * 3) + ',' + Math.round(lz * 3)) === 'object'; continue; }
      p.walked = false; p.gap = { poly: -1, x, y, z, ux, uz, length: L, at: 0, end: { poly: -1, y: f }, air: true, drop: true, fallAt, free: true, speed: v };
      return p.moveGap(dx, dz);
    }
  }
  if (!wait) p.noLedge = { x, z, ux, uz };
  return false;
}
