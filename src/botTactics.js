// 46221 normal_assault_BotGlobalSettings (analysis/eft_locations):
// Mind.DIST_TO_STOP_RUN_ENEMY, DOG_FIGHT_IN/OUT, COVER_SECONDS_AFTER_LOSE_VISION,
// TIME_TO_FIND_ENEMY, SDIST_TO_DELIVER_INFO_WHEN_ENEMY (按距离平方解释);
// Cover.MIN_DIST_TO_ENEMY, HIDE_TO_COVER_TIME, CHANGE_RUN_TO_COVER_SEC.
// 编组分工、候选点和每帧预算是本作实现。只接收目击/听到的位置快照。
const STOP = 15, CLOSE = 3, OUT = 6, MIN_COVER = 9, HIDE = 1.5, RELOCATE = 5;
export const LOST_HOLD = 10, SEARCH_TIME = 22;
const fixed = b => b.post || b.stationary || b.own || b.marksman;
const busy = b => b.nade?.run || b.nade?.op || b.melee?.on || b.kickOp;
const active = (b, o) => o !== b && o.alive && !o.body?.dead && o.group === b.group &&
  (o.x-b.x)**2 + (o.y-b.y)**2 + (o.z-b.z)**2 <= 2500;
const walking = b => b.path && b.pathI < b.path.length;
const sideOf = b => (b.id & 1) ? 1 : -1;

// 查点中声源明显换位时先停下来。等约一拍再按最新消息寻路，连发枪声不会逐发跑 A*。
export function rememberTip(b, p) {
  const q = b.pathDst;
  if (b.state === 'search' && b.tactics?.check && (!b.lastSeen ||
      Math.hypot(p.x-b.lastSeen.x, p.z-b.lastSeen.z) > 3)) b.tactics.check = 0;
  if (b.state === 'search' && !busy(b) && !b.tactics?.move && walking(b) && q &&
      ((p.x-q.x)**2 + (p.z-q.z)**2 > 9 || Math.abs(p.y-q.y) > 2)) {
    b.path = null;
    b.pathWait = Math.max(b.pathWait || 0, .3);
  }
  b.lastSeen = { ...p };
}

// 只有亲眼看见且已敌对的人能报点。队友仍须通过自己的视野和敌我检查才能开火。
export function reportContact(b) {
  const now = b.world.t ?? b.stateT;
  if (b.group == null || !b.world.bots || busy(b) || now < b.reportAt) return;
  b.reportAt = now + 1;
  for (const o of b.world.bots) {
    if (!active(b, o) || fixed(o) || o.state === 'combat' || busy(o) ||
        b.world.botnades?.deaf?.(o) || b.world.hostile?.(o, false) === false) continue;
    if (o.state !== 'search') {
      o.state = 'search'; o.path = null; o.watchT = 0; o.tactics = null;
    }
    o.stateT = 0;
    rememberTip(o, b.lastSeen);
  }
}

// 选出仍能开火的掩护者，按相对位置分开两翼。换弹、阵亡后重新分工。
// 只有听声或失去视野时，选一人查点，余下成员从原位警戒。
function assign(b, s) {
  let anchor = null, scout = null, left = null, right = null, count = 0, engaged = false;
  const p = b.lastSeen;
  if (b.group != null && b.world.bots) {
    for (const o of b.world.bots) {
      if ((o !== b && !active(b, o)) || !o.lastSeen || o.state === 'patrol') continue;
      count++;
      // 射手换弹、丢失视野或投雷时仍在交战，不能派没见过敌人的队友冲进火线。
      if (o.state === 'combat') engaged = true;
      if (busy(o)) continue;
      if (o.state === 'combat' && o.sawLast && o.reload <= 0 && o.loaded > 0 &&
          (!anchor || o.id < anchor.id)) anchor = o;
      if (!fixed(o) && o.state === 'search' && (!scout || o.id < scout.id)) scout = o;
    }
  }
  s.role = 'solo'; s.side = s.soloSide ?? sideOf(b);
  if (count <= 1) return;
  if (!anchor) { s.role = !engaged && scout === b ? 'scout' : 'guard'; return; }
  s.role = 'guard';
  if (anchor === b) return;
  const dx = p.x - anchor.x, dz = p.z - anchor.z;
  let lo = Infinity, hi = -Infinity;
  for (const o of b.world.bots) {
    if (o === anchor || (o !== b && !active(b, o)) || fixed(o) || o.state === 'patrol' ||
        !o.lastSeen || busy(o)) continue;
    const side = (o.z - anchor.z) * dx - (o.x - anchor.x) * dz;
    if (side < lo || side === lo && o.id < left.id) { left = o; lo = side; }
    if (side > hi || side === hi && o.id > right.id) { right = o; hi = side; }
  }
  if (b !== left && b !== right) return;
  s.side = left === right ? Math.sign(lo) || sideOf(b) : b === left ? -1 : 1;
  const spread = Math.abs(b === left ? lo : hi) / (Math.hypot(dx, dz) || 1);
  if (spread < 9) s.role = 'wing';
}

// 短距离换位和查点共用预算。不同组同时接敌也只在全场每帧安排两次规划。
function slot(world) {
  if (!Number.isFinite(world.t)) return true;
  if (world.tacticTick !== world.t) { world.tacticTick = world.t; world.tacticCount = 0; }
  return world.tacticCount++ < 2;
}

export function investigate(b, p) {
  if (!b.pathWait && slot(b.world)) b.setPathTo(p, true);
}

function available(b, q) {
  if (b.map.doorNav && !b.map.doorNav.joined(b.poly, q.poly)) return false;
  if (b.group != null && b.world.bots) for (const o of b.world.bots) {
    if (!active(b, o)) continue;
    const dst = walking(o) && o.pathDst || o;
    if ((dst.x-q.x)**2 + (dst.z-q.z)**2 < 2.25 && Math.abs(dst.y-q.y) < 2) return false;
  }
  return true;
}

// 每次只给一个落点跑 A*。拒绝不连通、绕远或必须贴脸穿过目标的路线。
function route(b, s, goal, move) {
  const p = b.lastSeen;
  const path = b.map.findPath(b.pos(), goal, 600, false);
  if (!path?.length) return false;
  let len = 0, x = b.x, z = b.z;
  const min = Math.max(0, Math.min(MIN_COVER, Math.hypot(p.x-x, p.z-z) - .35));
  for (const [nx, , nz] of path) {
    const dx = nx-x, dz = nz-z;
    const t = Math.min(1, Math.max(0, ((p.x-x)*dx + (p.z-z)*dz)/(dx*dx+dz*dz || 1)));
    if ((x+t*dx-p.x)**2 + (z+t*dz-p.z)**2 < min*min) return false;
    len += Math.hypot(dx, dz); x = nx; z = nz;
  }
  if (len > Math.hypot(goal.x-b.x, goal.z-b.z)*1.6 + 1 || len < .6) return false;
  b.path = path; b.pathI = 0; b.pathDst = goal;
  s.move = move; s.goal = goal;
  return true;
}

// 局部坐标为 [横向, 向前]。受击优先选蹲低后能挡住视线的位置，空地则向斜后方退。
const shelter = [[2,-1], [-2,-1], [3.6,0], [-3.6,0], [1,-3], [-1,-3]];
const withdraw = [[1.6,-3.5], [-1.6,-3.5], [0,-3], [2,-1], [-2,-1]];
const flank = [[5,3], [4,1], [3,0], [2.5,4], [2,-1], [1.5,4], [.75,4], [1,-2]];
function plan(b, s, d, mode) {
  const m = b.map, p = b.lastSeen;
  if (!m.locate || !m.findPath || !m.lineOfSight) return false;
  const dx = d > .01 ? (p.x-b.x)/d : -Math.sin(b.yaw);
  const dz = d > .01 ? (p.z-b.z)/d : -Math.cos(b.yaw);
  const threat = { x:p.x, y:p.y+1.4, z:p.z };
  const points = mode === 'cover' ? shelter : mode === 'retreat' ? withdraw : flank;
  let fallback;
  // 能站但走不过去的点，下一轮从后一个候选开始，不在同一帧连跑 A*。
  const start = s.failedMode === mode ? s.retry : 0;
  for (let i = 0; i < points.length; i++) {
    const index = (start + i) % points.length;
    const [lateral, forward] = points[index];
    const side = lateral*s.side, step = forward > 0 ? Math.min(forward, Math.max(0, d-STOP-1)) : forward;
    const x = b.x + dx*step - dz*side, z = b.z + dz*step + dx*side;
    const floor = m.locate(x,z,b.y,1.2);
    if (!floor || Math.abs(floor.y-b.y) > 1.2) continue;
    const q = { x, y:floor.y, z, poly:floor.poly };
    if (!available(b, q)) continue;
    if (mode !== 'retreat') {
      const exposed = m.lineOfSight({x,y:q.y+(mode === 'cover' ? 1.1 : 1.6),z}, threat);
      if (mode === 'cover') {
        if (step < 0) fallback ??= q;
        if (exposed || Math.hypot(x-p.x,z-p.z) < MIN_COVER) continue;
      } else if (!exposed) continue;
    }
    if (!route(b, s, q, mode)) {
      s.failedMode = mode; s.retry = index + 1;
      return false;
    }
    s.failedMode = null;
    if (mode === 'cover') s.peek = b.pos();
    return true;
  }
  return !!fallback && route(b, s, fallback, 'retreat');
}

function orders(b, dt) {
  const s = b.tactics ??= { age:0, next:0, shift:.8+(b.id%5 || 0)*.15, cover:0,
    move:null, close:false, hidden:0 };
  s.age += dt;
  if (s.age >= s.next) {
    assign(b, s);
    s.next = s.age + .55 + (b.id%4 || 0)*.05;
  }
  return s;
}

function stop(b, s) {
  b.path = null; s.move = s.goal = s.peek = null; s.hidden = 0;
}

// 被打中、换弹先于侧移。到达掩体后蹲住，换好弹再回到有过射界的点。
// 队友仍有射界时，可以绕过遮挡完成已计划的短侧移。全队丢失目标就停下。
export function combatMove(b, dt, speed, sees) {
  const p = b.lastSeen;
  if (!p || fixed(b) || b.kickOp) return;
  const s = orders(b, dt), t = s.age, d = Math.hypot(p.x-b.x, p.z-b.z);
  const pressure = b.underFireT > 0 || b.reload > 0;
  if (s.move && s.goal !== b.pathDst) stop(b, s);
  if (s.move === 'flank' && (!sees && (s.role !== 'wing' || b.seenT > 3) ||
      pressure || d < STOP || s.role === 'guard')) stop(b, s);
  if (s.move === 'peek' && (pressure || d < MIN_COVER)) stop(b, s);
  if (s.move && !walking(b)) {
    const reached = s.move === 'cover' && Math.hypot(b.x-s.goal.x,b.z-s.goal.z) < .8;
    s.move = null; b.path = null;
    if (reached) s.hidden = t + HIDE;
    else s.peek = null;
  }
  if (s.hidden) {
    if (t < s.hidden || b.reload > 0) { b.crouch = true; b.crouchT = .3; return; }
    b.crouch = false; b.crouchT = 2;
    if (!sees && d >= MIN_COVER && s.peek && available(b, s.peek)) {
      if (!slot(b.world)) return;
      route(b, s, s.peek, 'peek');
    }
    s.hidden = 0; s.peek = null; s.shift = t + RELOCATE;
  }
  s.close = sees && d < (s.close ? OUT : CLOSE);
  if (s.close && s.move && s.move !== 'retreat') stop(b, s);
  if (!s.move && sees && (s.close ? t >= (s.retreat || 0) : pressure && t >= s.cover)) {
    if (!slot(b.world)) return;
    const mode = s.close ? 'retreat' : 'cover';
    const moved = plan(b, s, d, mode);
    if (s.close) s.retreat = t + 1;
    else s.cover = t + RELOCATE;
    s.shift = t + RELOCATE;
    if (!moved && !s.close) { b.crouch = true; b.crouchT = HIDE; }
  } else if (!s.move && sees && !pressure && d > STOP && t >= s.shift &&
             (s.role === 'wing' || s.role === 'solo' && (!s.shifted || d > 32))) {
    if (!slot(b.world)) return;
    if (plan(b, s, d, 'flank')) s.shifted = true;
    else if (s.role === 'solo') s.soloSide = -s.side;
    s.shift = t + RELOCATE;
  }
  if (s.move && walking(b)) b.followPath(dt, speed * (s.move === 'cover' ? 1 : .72), false);
}

// 听声或丢失目标。无人掩护时沿用原来的跨层/锁门搜索；有射手时在侧面找射界。
// 返回 true 表示已处理本帧，guard 不参与原来那条直冲声源的寻路。
export function searchTeam(b, dt, speed) {
  if (!b.lastSeen || b.group == null || !b.world.bots || fixed(b)) return false;
  const s = orders(b, dt), p = b.lastSeen;
  if (s.assigned !== s.role) { stop(b, s); s.assigned = s.role; s.check = 0; }
  const d = Math.hypot(p.x-b.x,p.z-b.z);
  if (s.role === 'solo' || s.role === 'scout') {
    // 同层接近声源时停步听一次，再慢慢查最后几米。独行者没有队友掩护，停得更久。
    // 各自保留原路线，不为停步多跑一次寻路。其他楼层仍按原来的门和楼梯路径搜索。
    const sameFloor = Math.abs(p.y-b.y) <= 2;
    if (sameFloor && d <= CLOSE) {
      b.path = null;
      if (s.role === 'solo') b.lastSeen = null;
    } else {
      const near = sameFloor && d <= MIN_COVER;
      if (near && !s.check) s.check = s.age + (s.role === 'solo' ? HIDE : .7) + (b.id%4 || 0)*.2;
      if (!near || s.age >= s.check) {
        if (!walking(b)) investigate(b, p);
        if (walking(b)) b.followPath(dt, speed * (near ? .5 : .8));
        return true;
      }
    }
  } else if (s.role === 'wing' && d > STOP) {
    if (!walking(b) && s.age >= s.shift && slot(b.world)) {
      plan(b, s, d, 'flank'); s.shift = s.age + RELOCATE;
    }
    if (walking(b)) b.followPath(dt, speed * .72, false);
  } else b.path = null;
  const sweep = s.role === 'wing' ? 0 : Math.sin(s.age*1.3) * Math.PI/4;
  const delta = Math.atan2(b.x-p.x, b.z-p.z) + sweep - b.yaw;
  b.yaw += Math.atan2(Math.sin(delta), Math.cos(delta)) * Math.min(1, dt*4);
  return true;
}
