// 手动脱困只挪到同层、能从当前位置直达的落脚点。战局中的次数和使用条件由调用方管理。
import { walkHeight, walkSegment, hasTerrain } from './navwalk.js';
import { groundAt, canStand } from './vault.js';

const directions = Array.from({ length: 16 }, (_, i) => {
  const a = i * Math.PI / 8;
  return [Math.cos(a), Math.sin(a)];
});
const room = { back: .33, front: .33, width: .33, height: 1.76 };

// 门即使刚转过角度也要用当前整扇板检查。blocks 允许从重叠处往外走，单靠它会漏掉另一侧。
function doorsClear(doors, x, y, z, dx, dy, dz) {
  if (!doors) return true;
  const len = Math.hypot(dx, dy, dz);
  const d = { x: dx / len, y: dy / len, z: dz / len };
  if (doors.panelDistance({ x, y: y + .9, z }, d, len) <= len) return false;
  const n = Math.ceil(len / .15);
  for (let i = 1; i <= n; i++) {
    const t = i / n, s = (i - 1) / n;
    if (doors.blocks(x + s * dx, z + s * dz, x + t * dx, z + t * dz, y + t * dy)) return false;
  }
  return true;
}

// 落脚点周围需要多个仍能走的方向。用连续导航面和实际扫掠同时排除窄台、悬空面与夹角。
function openFloor(map, cover, terrain, x, y, z, poly) {
  let exits = 0;
  for (let i = 0; i < directions.length; i += 2) {
    const [u, w] = directions[i], dx = u * .55, dz = w * .55;
    const step = walkSegment(map, poly, x, z, dx, dz);
    if (!step || step.hi !== 1 || map.nav.comp[step.poly] !== map.nav.main) continue;
    const end = walkHeight(map, step.poly, x + dx, z + dz);
    if (Math.abs(end - y) > .22 || !doorsClear(map.doors, x, y, z, dx, end - y, dz)) continue;
    if (cover.clearWalk(x, y, z, u, w, .55, end, terrain) && ++exits >= 3) return true;
  }
  return false;
}

function place(p, x, y, z, poly) {
  p.x = x; p.y = p.floorY = y; p.z = z; p.poly = poly;
  p.safe = { x, y, z, poly, yaw: p.yaw };
  p.free = p.walked = p.settle = p.plumb = p.sliding = p.sprint = p.wantSprint = false;
  p.pushing = p.jumped = false;
  p.lastNav = p.seam = p.stood = p.pen = p.stray = p.slideFrom = p.gap = p.blockedGap = p.noLedge = null;
  p.air = p.airFrom = p.walkClock = p.search = p.trapAt = null;
  p.vx = p.vy = p.vz = p.speedNow = p.moving = p.bumpT = p.stuckT = p.jumpY = p.jumpFrom = 0;
  p.jumpT = -1; p.ccX = NaN; p.landK = p.landA = 0;
  Object.assign(p.inp, { x: 0, z: 0, vx: 0, vz: 0, lx: 0, lz: 0, pause: 0 });
  p.glide.clear(p.yaw);
  p.resetLean();
  return true;
}

// 平地上的导航缝隙会一直保留到人走出去，停在缝上也需要能脱困。下落和跳跃过缝仍须落地。
export function readyToMove(p) {
  const g = p?.gap;
  return !!p?.grounded && !p.body.dead && !p.vault && !p.poseTransition && !(p.jumpT >= 0) &&
    (!g || (!g.air && !g.drop && g.length > 0 && Math.abs(g.end?.y - g.y) <= .3));
}

// accept(x, y, z) 是战局附加的落点过滤条件，可能调用多次。返回 false 时保持玩家原状。
export function moveToSafety(p, accept = () => true) {
  if (!readyToMove(p)) return false;
  const map = p.map, cover = map.moveCover ?? map.cover;
  const y0 = p.free ? p.floorY : p.y;
  if (!map.nav?.comp || !cover?.clearWalk || !Number.isFinite(p.x + p.y + y0 + p.z + p.yaw)) return false;
  const terrain = hasTerrain(map) ? (x, z) => {
    const h = map.terrainHeight(x, z);
    return h > y0 + 1.8 ? -Infinity : h;  // 地下室上方地形不能充当脚下支撑
  } : null;
  const check = (x, z, walked = false) => {
    const dx = x - p.x, dz = z - p.z, r = Math.hypot(dx, dz);
    if (!(r >= .5 && r <= 3)) return false;
    const q = map.locate(x, z, y0, .4);
    if (!q || map.nav.comp[q.poly] !== map.nav.main || map.nav.low?.[q.poly] > 0) return false;
    const nav = walkHeight(map, q.poly, x, z);
    const y = groundAt(map, x, z, nav + .18, .4), dy = y - y0;
    if (!Number.isFinite(y) || Math.abs(dy) > .3 || Math.abs(y - p.y) > .3 ||
        r * r + Math.max(dy * dy, (y - p.y) ** 2) > 9 || !accept(x, y, z)) return false;
    if (map.doors?.overlapsLeaf(x, z, y, .36) || cover.overlapsBody(x, y, z, p.yaw, room)) return false;
    if (p.prone) {
      if (!p.postureClear.call({ map, y }, true, false, x, z, p.yaw)) return false;
      if (!doorsClear(map.doors, x + sx * 1.05, y, z + sz * 1.05, -sx * 1.77, 0, -sz * 1.77)) return false;
    }
    if (!doorsClear(map.doors, p.x, y0, p.z, dx, dy, dz)) return false;
    const u = dx / r, w = dz / r;
    if (walked) {
      // 弯缝中沿实际步行路线退出后仍要检查直线，避免隔着转角移动到墙的另一边。
      if (cover.overlapsBody(p.x, y0 + .2, p.z, Math.atan2(-u, -w),
          { back: 0, front: r, width: .08, height: 1.52 })) return false;
    } else if (!cover.clearWalk(p.x, y0, p.z, u, w, r, y, terrain)) {
      // 起点身体已擦入墙角，完整扫掠也会把向外走挡住。只给第一小步留出后侧净空，
      // 正面仍按实体宽度扫过，验过脚下支撑才接上普通步行。
      if (canStand(map, p.x, y0, p.z, p.yaw) === 2 ||
          cover.overlapsBody(p.x, y0, p.z, Math.atan2(-u, -w), { back: 0, front: .3, width: .2, height: 1.72 })) return false;
      const start = groundAt(map, p.x + .15 * u, p.z + .15 * w, y0 + .16, .32);
      if (!Number.isFinite(start) || !cover.clearWalk(p.x + .3 * u, y0, p.z + .3 * w, u, w, r - .3, y, terrain)) return false;
    }
    return openFloor(map, cover, terrain, x, y, z, q.poly) && place(p, x, y, z, q.poly);
  };
  const sx = Math.sin(p.yaw), sz = Math.cos(p.yaw);
  for (const point of [p.safe, p.lastNav]) {
    if (point && Math.abs(point.y - y0) <= .3 && check(point.x, point.z)) return true;
  }
  // 有界近邻搜索，先沿后退方向找。不铺图、不保留战局缓存。
  for (const r of [.75, 1.25, 1.9, 2.5, 2.98]) for (const [u, w] of directions) {
    if (check(p.x + r * (sx * u + sz * w), p.z + r * (sz * u - sx * w))) return true;
  }
  // 已经走入同层弯缝时，直线扫掠可能总擦到轮胎等弧边。按真实移动规则试退至多三米。
  // 只运行位移，不运行角色帧更新、生命、音效或自动翻越，且全程要求脚下有地。
  if (p.free && p.walked && p.lastNav && Math.abs(p.lastNav.y - y0) <= .3) {
    const q = Object.assign(Object.create(p), { sliding: false, slideFrom: null, blockedGap: null, sim: true });
    for (let i = 0; i < 60; i++) {
      const x = q.x, z = q.z;
      q.tryMove(.05 * sx, .05 * sz);
      if (!q.grounded || q.gap?.drop || Math.hypot(q.x - x, q.z - z) < 1e-6) break;
      const y = groundAt(map, q.x, q.z, y0 + .25, .5);
      if (!Number.isFinite(y) || canStand(map, q.x, y, q.z, q.yaw) !== 2) break;
      if (!q.gap && !q.free && check(q.x, q.z, true)) return true;
    }
  }
  return false;
}
