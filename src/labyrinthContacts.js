// 迷宫的身体接触区。火焰和铁丝按 BodyPartCollider 分段计时、计程，不走尖刺的 HandlerDamage。
// 参数和映射见 analysis/repair_1224/maze/CONTACTS.md。
export const BARBED_LIMIT = .15;
// Local MOVE parameter limits for obstacle contacts. The available scene
// flags establish activation, not the original movement coefficients.
export const OBSTACLE_LIMITS=Object.freeze({spikes:.25,acid:.375});
const FIRE_DAMAGE = 7.5, FIRE_COOLDOWN = .5;

// 场景盒子存中心和三条世界半轴，局部第二轴未必竖直。转换和粗筛边界只算一次。
export function contactBox(b) {
  const axes = [], half = [], extent = [0, 0, 0];
  for (let i = 3; i < 12; i += 3) {
    const len = Math.hypot(b[i], b[i + 1], b[i + 2]);
    if (!(len > 0)) throw new Error('迷宫接触区缺少半轴');
    half.push(len);
    for (let k = 0; k < 3; k++) {
      extent[k] += Math.abs(b[i + k]);
      axes.push(b[i + k] / len);
    }
  }
  return { x: b[0], y: b[1], z: b[2], axes, half, extent };
}

// 线段到 AABB 的距离平方在相邻的过面点之间为二次函数。检查各段的极小值可保留圆角，
// 也能处理头部的球、与某个面平行的骨骼以及两端在外的穿越。以下数组只在本函数内同步使用。
const a = new Float64Array(3), d = new Float64Array(3), cuts = new Float64Array(8);
export function limbTouches(box, limb) {
  const { axes, half } = box, { a: start, b: end, r } = limb;
  const x = start.x - box.x, y = start.y - box.y, z = start.z - box.z;
  const dx = end.x - start.x, dy = end.y - start.y, dz = end.z - start.z;
  let n = 1;
  cuts[0] = 0;
  for (let k = 0; k < 3; k++) {
    const i = k * 3, u = axes[i], v = axes[i + 1], w = axes[i + 2], h = half[k];
    const p = a[k] = u * x + v * y + w * z, q = d[k] = u * dx + v * dy + w * dz;
    if (Math.min(p, p + q) > h + r + 1e-10 || Math.max(p, p + q) < -h - r - 1e-10) return false;
    if (Math.abs(q) < 1e-12) continue;
    for (let side = -1; side <= 1; side += 2) {
      const t = (side * h - p) / q;
      if (t <= 0 || t >= 1) continue;
      let j = n++;
      while (j > 0 && t < cuts[j - 1]) { cuts[j] = cuts[j - 1]; j--; }
      cuts[j] = t;
    }
  }
  cuts[n] = 1;
  for (let j = 0; j < n; j++) {
    const lo = cuts[j], hi = cuts[j + 1], mid = (lo + hi) * .5;
    let A = 0, B = 0, C = 0;
    for (let k = 0; k < 3; k++) {
      const v = a[k] + d[k] * mid;
      if (Math.abs(v) <= half[k]) continue;
      const e = a[k] - Math.sign(v) * half[k];
      A += d[k] * d[k]; B += d[k] * e; C += e * e;
    }
    const t = A ? Math.max(lo, Math.min(hi, -B / A)) : lo;
    if ((A * t + 2 * B) * t + C <= r * r + 1e-10) return true;
  }
  return false;
}

// 只有角色骨架还没载入时，沿用 flight.js 的七部位简化胶囊。
function simpleBody(p, y) {
  const h = p.eyeHeight ? p.eyeHeight() + .14 : p.crouch ? 1.3 : p.height || 1.75;
  const hip = h * .46, shoulder = h - .36, c = Math.cos(p.yaw || 0), s = Math.sin(p.yaw || 0);
  const list = [];
  function add(part, offset, lo, hi, r) {
    const x = p.x + c * offset, z = p.z - s * offset;
    list.push({ part, a: { x, y: y + lo, z }, b: { x, y: y + hi, z }, r });
  }
  add('lleg', -.105, .105, hip - .04, .107);
  add('rleg', .105, .105, hip - .04, .107);
  add('stomach', 0, hip + .05, Math.max(hip + .05, h * .59 - .065), .178);
  add('thorax', 0, Math.min(shoulder, h * .59 + .094), shoulder, .204);
  add('larm', -.244, hip + .07, shoulder, .085);
  add('rarm', .244, hip + .07, shoulder, .085);
  add('head', 0, h - .14, h - .125, .139);
  return list;
}

function bodyVolumes(p, bot, y) {
  if (bot && p.char?.hitVolumes) {
    p.poseNow?.();
    const volumes = p.char.hitVolumes();
    if (volumes?.length) return volumes;
  }
  return p.hitVolumes?.length ? p.hitVolumes : simpleBody(p, y);
}

// 每一段分别保留上次接触位置、未满一点的余数、火焰冷却。离区后停止计时。
function barbed(s, limb) {
  // 取骨段的挂接点。跨帧位移达到半米（包括从另一处铁丝换过来）按源规则清空累计。
  const { x, y, z } = limb.a;
  const step = s.x === undefined ? Infinity : Math.hypot(x - s.x, y - s.y, z - s.z);
  s.x = x; s.y = y; s.z = z;
  if (step >= .5) { s.distance = 0; return 0; }
  s.distance += step * 2;
  if (s.distance < 1) return 0;
  const damage = s.distance;
  s.distance %= 1;
  return damage;
}

export class LabyrinthContacts {
  constructor(rows = []) {
    this.zones = rows.filter(z => z.active && (z.kind === 'BarbedWire' || z.kind === 'FlameDamageTrigger'))
      .map(z => ({ ...contactBox(z.box), barbed: z.kind === 'BarbedWire' }));
    this.obstacles=rows.filter(z=>z.kind==='ObstacleCollider').map(z=>({
      ...contactBox(z.box),id:z.id,active:z.active,wire:z.wire,
      limit:z.wire==null?OBSTACLE_LIMITS.acid:OBSTACLE_LIMITS.spikes
    }));
    this.limited = new Set();
    this.states = new WeakMap();
  }
  clear() {
    for (const p of this.limited) this.release(p);
    this.states = new WeakMap();
  }
  release(p) {
    if (this.limited.delete(p)) p.barbedSpeedLimit = p.obstacleSpeedLimit = null;
  }
  // Movement uses a body capsule. Damage still uses the independent limb
  // boxes below. Only the strictest active movement limit applies.
  obstacleLimit(p,lab) {
    const y=p.y+Math.max(0,p.jumpY||0),h=p.prone?.6:p.crouch?1.3:1.7;
    const r=Math.min(.366,h/2);
    let capsule,limit=Infinity;
    for(const box of this.obstacles){
      if(!box.active||box.wire!=null&&lab.wires?.[box.wire]?.gone!==false)continue;
      if(Math.abs(p.x-box.x)>box.extent[0]+r||Math.abs(p.z-box.z)>box.extent[2]+r||
          y>box.y+box.extent[1]||y+h<box.y-box.extent[1])continue;
      capsule??={a:{x:p.x,y:y+r,z:p.z},b:{x:p.x,y:y+h-r,z:p.z},r};
      if(limbTouches(box,capsule))limit=Math.min(limit,box.limit);
    }
    return Number.isFinite(limit)?limit:null;
  }
  refreshObstacles(lab){
    for(const p of this.limited){
      p.obstacleSpeedLimit=this.obstacleLimit(p,lab);
      if(p.barbedSpeedLimit==null&&p.obstacleSpeedLimit==null)this.release(p);
    }
  }
  update(dt, who, lab) {
    const { p, bot } = who, y = p.y + (p.jumpY || 0);
    let volumes, states, caught = false;
    if (!p.body?.dead && (!bot || p.alive)) for (const z of this.zones) {
      // 先排除远处及上下层，避免每帧给所有视野外 Bot 补算骨架。
      if (Math.abs(p.x - z.x) > z.extent[0] + 2.5 || Math.abs(p.z - z.z) > z.extent[2] + 2.5 ||
          Math.abs(y - z.y) > z.extent[1] + 2.5) continue;
      if (!volumes) {
        volumes = bodyVolumes(p, bot, y);
        states = this.states.get(p);
        if (!states) {
          states = new Array(volumes.length);
          this.states.set(p, states);
        }
      }
      let parts;
      for (let i = 0; i < volumes.length; i++) {
        const limb = volumes[i];
        if (!limbTouches(z, limb)) continue;
        // 骨架加载完成后可能从简化的 7 段切到 11 段。新部位不沿用同一索引上原来的计时。
        if (states[i]?.part !== limb.part) states[i] = { part: limb.part, cooldown: 0, distance: 0 };
        const s = states[i];
        let amount;
        if (z.barbed) {
          caught = true;
          amount = barbed(s, limb);
        } else {
          s.cooldown -= dt;
          if (s.cooldown > 1e-9) continue;
          s.cooldown = FIRE_COOLDOWN;
          amount = FIRE_DAMAGE;
        }
        if (amount > 0) (parts ||= []).push([limb.part, amount]);
      }
      if (parts && !lab.hit(parts, who, z.barbed ? 'Barbed' : 'Flame')) break;
    }
    const obstacle=!p.body.dead&&(!bot||p.alive)?this.obstacleLimit(p,lab):null;
    if ((caught||obstacle!=null) && !p.body.dead) {
      this.limited.add(p);
      p.barbedSpeedLimit = caught ? BARBED_LIMIT : null;
      p.obstacleSpeedLimit = obstacle;
      if (!bot) p.sprint = p.wantSprint = false;
    } else this.release(p);
  }
}
