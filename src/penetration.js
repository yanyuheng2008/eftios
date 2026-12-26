// penetration.js - 子弹打到碰撞体以后怎么变 (跳弹 / 打穿 / 碎裂), 照 PC 离线端 EFT 1.0.6.5 GameAssembly.dll。纯函数。
// 逆向细节见 analysis/REPORT.md §7.5。地址是 RVA:
//   弹丸命中处理      0x8fe970   先问碰撞体要不要跳弹, 不跳再问能不能打穿, 打穿后先判碎裂, 不碎才生成「穿过去」的新弹丸
//   跳弹判定          0x3a47310  BallisticCollider: RicochetChance ≥ ε, 来向与法线夹角 ∈ (42.5°, 80°), 弹药 RicochetChance > 0,
//                                概率 (1 − |d·n|) × (弹药 RicochetChance + 碰撞体 RicochetChance)
//   跳弹新弹丸        0x38da430  方向 = d − 2(d·n)n + 随机向量 × TrajectoryDeviation, 速度 × 0.7,
//                                伤害 / 穿透 × min(1, 两个 RicochetChance 之和) × 0.5, 三个弹药概率 × 0.2, 穿透余量回到 1, 跳弹代数 + 1
//   打穿判定          0x3ea3110  PenetrationChance ≥ ε 且 穿透力 > PenetrationLevel 且 (弹药 PenetrationChanceObstacle + PenetrationChance) > rand
//   打穿新弹丸        0x31b9080  掷 rand < TrajectoryDeviationChance 时方向 + 随机向量 × TrajectoryDeviation, 起点 = 命中点 + 方向 × 2 mm,
//                                穿透余量 − 0.08 (余量 < ε 的子弹打穿后就没了)。打的是身体碰撞体 (BodyPartCollider, 有 penetrationDamageMod) 时才衰减:
//                                伤害 / 穿透 × clamp01((穿透 − PenetrationLevel)/100 + penetrationDamageMod + 弹药 PenetrationDamageMod),
//                                速度 × (0.8 + 0.2·c), 三个弹药概率 × (0.2 + 0.8·c), c = clamp01(PenetrationChance); 障碍物 (BallisticCollider) 三个系数都是 1
//   碎裂判定          0x92b580   碰撞体 FragmentationChance ≥ ε 且 弹药 FragmentationChance ≥ ε 且 两者之和 > rand
//   碎片              0x2745e80  原弹丸停下, 碎成 N = Min + |xorshift| % (Max − Min) 片 (0x37a9f70, 不含 Max), 每片方向 = d + 随机向量 × TrajectoryDeviation,
//                                伤害 / 穿透 = 0.5 × 原值 ÷ MaxFragmentsCount (身体碰撞体另乘上面那个 clamp01), 速度 × min(1, 0.7 / Max),
//                                打穿 / 跳弹概率 × 0.2, 碎裂概率 0, 穿透余量 1
// 弹丸记录 b (raid.launchRound): {pos, v, ammo: 弹药, life 穿透余量 (默认 1), rico 跳弹代数, passed: Set(已穿过的碰撞体实例)}
// 弹药 (ballistics.roundFor): damage, penetration, penObs (PenetrationChanceObstacle), penDmgMod (PenetrationDamageMod), ricochet (RicochetChance),
//   frag (FragmentationChance), fragMin / fragMax (Min / MaxFragmentsCount)
// 碰撞体 c: {level, chance, ric, frag, devChance, dev, dmgMod?} (dmgMod 只有身体碰撞体有)

export const EPS = 1.401298464324817e-45;   // float.Epsilon (代码里比较用的常量)
export const LIFE_STEP = 0.08, MAX_RICOCHETS = 2;

const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const unit = a => { const l = Math.hypot(a.x, a.y, a.z); return l > 1e-5 ? { x: a.x / l, y: a.y / l, z: a.z / l } : null; };
// 单位球内均匀随机向量 (原版 0x19a7c0 用弹丸自己的随机数; 分布按 insideUnitSphere 推断)
export function randInBall(rnd = Math.random) {
  for (;;) { const x = rnd() * 2 - 1, y = rnd() * 2 - 1, z = rnd() * 2 - 1; if (x * x + y * y + z * z <= 1) return { x, y, z }; }
}
const add = (a, b, k = 1) => ({ x: a.x + b.x * k, y: a.y + b.y * k, z: a.z + b.z * k });

// 跳弹概率 (0x3a47310)。d: 子弹方向 (单位), n: 命中面法线 (单位, 朝外)
export function ricochetChance(c, ammo, d, n) {
  if (!(c.ric >= EPS) || !((ammo.ricochet || 0) > 0)) return 0;
  const dn = dot(d, n), angle = Math.acos(Math.max(-1, Math.min(1, -dn))) * 180 / Math.PI;
  if (!(angle > 42.5 && angle < 80)) return 0;
  return (1 - Math.abs(dn)) * ((ammo.ricochet || 0) + c.ric);
}
// 能不能打穿 (0x3ea3110)
export const penetrates = (c, ammo, rnd = Math.random) =>
  c.chance >= EPS && ammo.penetration > c.level && (ammo.penObs || 0) + c.chance > rnd();
// 打穿后的衰减系数 (0x31b9080); 障碍物 (没有 dmgMod) 全是 1
export function penetrationFactors(c, ammo) {
  if (c.dmgMod === undefined) return { dmg: 1, speed: 1, chance: 1 };
  const ch = c.chance < 0 ? -1 : c.chance > 1 ? 2 : c.chance;
  return {
    dmg: clamp01((ammo.penetration - c.level) / 100 + c.dmgMod + (ammo.penDmgMod || 0)),
    speed: ch < 0 ? 0.8 : ch > 1 ? 1 : 0.2 * ch + 0.8,
    chance: (ch < 0 ? 0 : ch > 1 ? 1 : ch) * 0.8 + 0.2,
  };
}

// 一颗弹丸打到碰撞体 c (0x8fe970 的流程)。hit: {point, normal, dir (单位), speed}; b: 弹丸记录。
// 返回 {action: 'ricochet' | 'penetrate' | 'fragment' | 'stop', children: [{pos, dir, speed, ammo, life, rico}]}
export function collide(b, c, hit, rnd = Math.random) {
  const a = b.ammo, d = hit.dir, n = hit.normal || { x: -d.x, y: -d.y, z: -d.z };
  const life = b.life ?? 1, rico = b.rico || 0;
  // 跳弹 (每条弹道最多跳 2 次, 之后直接走打穿判定)
  if (rico < MAX_RICOCHETS) {
    const p = ricochetChance(c, a, d, n);
    if (p > 0 && p > rnd()) {
      const dn = dot(d, n), r = add(d, n, -2 * dn), k = Math.min(1, c.ric + (a.ricochet || 0));
      const dir = unit(add(r, randInBall(rnd), c.dev || 0)) || r;
      return { action: 'ricochet', children: [{ pos: add(hit.point, dir, 0.002), dir, speed: hit.speed * 0.7, life: 1, rico: rico + 1,
        ammo: { ...a, damage: a.damage * k * 0.5, penetration: a.penetration * k * 0.5, penObs: (a.penObs || 0) * 0.2, ricochet: (a.ricochet || 0) * 0.2, frag: (a.frag || 0) * 0.2 } }] };
    }
  }
  if (!penetrates(c, a, rnd)) return { action: 'stop', children: [] };
  const f = penetrationFactors(c, a);
  // 碎裂 (0x92b580 / 0x2745e80)
  if ((c.frag || 0) >= EPS && (a.frag || 0) >= EPS && (a.frag + c.frag) > rnd()) {
    const lo = a.fragMin | 0, hi = a.fragMax | 0, range = hi - lo;
    const count = range > 0 ? lo + Math.floor(rnd() * range) : lo, per = Math.max(1, hi);
    const children = [];
    for (let i = 0; i < count; i++) {
      const dir = unit(add(d, randInBall(rnd), c.dev || 0)) || d;
      children.push({ pos: add(hit.point, dir, 0.002), dir, speed: hit.speed * Math.min(1, 0.7 / per), life: 1, rico,
        ammo: { ...a, damage: f.dmg * a.damage * 0.5 / per, penetration: f.dmg * a.penetration * 0.5 / per, penObs: (a.penObs || 0) * 0.2, ricochet: (a.ricochet || 0) * 0.2, frag: 0, fragMin: 0, fragMax: 0, fragment: true } });
    }
    return { action: 'fragment', children };
  }
  if (!(life >= EPS)) return { action: 'stop', children: [] };
  let dir = d;
  if ((c.devChance || 0) > rnd()) dir = unit(add(d, randInBall(rnd), c.dev || 0)) || d;
  return { action: 'penetrate', children: [{ pos: add(hit.point, dir, 0.002), dir, speed: hit.speed * f.speed, life: life - LIFE_STEP, rico,
    ammo: f.dmg === 1 && f.chance === 1 ? a : { ...a, damage: a.damage * f.dmg, penetration: a.penetration * f.dmg, penObs: (a.penObs || 0) * f.chance, ricochet: (a.ricochet || 0) * f.chance, frag: (a.frag || 0) * f.chance } }] };
}
