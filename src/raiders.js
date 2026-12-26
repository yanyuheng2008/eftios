// raiders.js - 实验室的掠夺者 (离线端 WildSpawnType.pmcBot)。数据: spawns.json 的 raiders (地点 base 的 BossLocationSpawn, tools/export_spawns.py)
// 每一条: 开局掷一次骰 (BossChance), 中了就等时机, 在写定的区域刷「1 个 + 护卫」一组 (护卫人数从 BossEscortAmount 里抽一个)。
//   没有 trigger: 到 time 秒刷。 有 trigger (interactObject): 那个开关走完后再等 delay 秒刷 (接通电梯电源、打开大门、大门的广播)。
// 开关与正时间计时器共用同一次申请。实验室人数在准备时确定，等空位和落点时保留整组。
import { navPoint } from './spawns.js';
const cap = v => v > 0 ? v : Infinity;

export class Raiders {
  constructor(data, map, list, rng = Math.random, { k = 1, amount = 'AsOnline' } = {}) {
    this.data = data; this.map = map; this.rng = rng; this.n = 0;
    this.labs = data.director.location === 'labs';
    const factor = this.labs ? (amount === 'Horde' ? 1.6 : 1) : Math.min(1.6, Math.max(1, k));
    this.max = Math.ceil(cap(data.director.botMax) * factor);
    this.wait = list.filter(r => rng() < r.chance * (this.labs ? 1 : Math.min(1.5, k))).map(r => {
      const amounts = String(r.escortAmount ?? '0').split(',').map(Number).filter(n => n >= 0);
      if (!this.labs) return { ...r, amounts };
      const lo = Math.min(...amounts), hi = Math.max(...amounts);
      const fixed = { Low: lo, Medium: Math.trunc((hi-lo)/2), High: hi, Horde: hi };
      // 同在线保留原表权重（1/2/3 可重复），不要再乘普通 Scav 档位。
      const escorts = fixed[amount] ?? amounts[Math.min(amounts.length-1, Math.floor(rng()*amounts.length))] ?? 0;
      return { ...r, amounts:[escorts], count: 1 + escorts };
    });
  }
  // t: 战局秒数; clock: 机关那边的钟 (fired 记的是它); 返回 null 或 {role, zone, at, count, yaw, group}
  tick(t, { player, bots, exits = [], fired = null, clock = t }) {
    const alive = bots.filter(b => b.alive && !b.pmc).length;
    for (const r of this.wait) {
      const f = r.trigger ? fired?.get(r.trigger) : undefined;
      if (this.labs) {
        // 两个时钟的时间原点可能不同，只各自比较经过时间。第一次唤醒后不再重置。
        if (r.why == null) {
          if (f !== undefined) { r.why = r.trigger; r.atClock = f; }
          else if (r.time > 0 && t > r.time) { r.why = r.time; r.atClock = clock; }
          else continue;
        }
        if (r.delay > 1 && clock <= r.atClock + r.delay) continue;
      } else if (!(f !== undefined && clock >= f + r.delay || r.time >= 0 && t >= r.time)) continue;
      const count = r.count ?? 1 + (r.amounts.length ? r.amounts[Math.min(r.amounts.length - 1, this.rng() * r.amounts.length | 0)] : 0);
      if (alive + count > this.max) continue;
      const at = this.point(r, player, exits); if (!at) continue;
      this.wait.splice(this.wait.indexOf(r), 1); return { role: r.role, escort: r.escort, zone: at.zone, at, count, yaw: at.yaw, group: 'raider' + this.n++, why: r.why ?? (f !== undefined ? r.trigger : r.time) };
    }
    return null;
  }
  point(r, p, exits) {
    const D = this.data.director, out = [];
    for (const zone of r.zones) for (const s of r.points[zone]?.length ? r.points[zone] : this.data.botZones[zone] || []) {
      const l = navPoint(this.map, s); if (!l || Math.hypot(l.x - p.x, l.z - p.z) < D.minDist || exits.some(e => Math.hypot(e.x - l.x, e.z - l.z) < D.exitDist && Math.abs(e.y - l.y) < 5)) continue;
      out.push({ ...l, yaw: s[3], zone });
    }
    return out.length ? out[Math.min(out.length - 1, this.rng() * out.length | 0)] : null;
  }
}
