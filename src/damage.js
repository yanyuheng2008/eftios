// damage.js - 一颗子弹打到人身上怎么扣血。纯函数。
// 运行时用下半部分的 EFT 规则 (PC 离线端 1.0.6.5, 2026-12-21 起; 见 analysis/REPORT.md §7.4):
//   碰撞体 / 插板 = playersuperior.bundle 的 BodyPartCollider, 护甲组件 = TestItemTemplates (内置软甲 + 默认插板 + 头盔护甲),
//   有效护甲 / 穿透概率 / 跳弹 / 钝伤 / 耐久 = GameAssembly.dll 反汇编 (0x3e78c90 / 0x348e4b0 / 0x35350c0 / 0x1365c90 / 0x4036d70 / 0x2d05b20),
//   溢出系数 / 伤口概率 = TestGlobals (公式写明来源, 见各函数注释)。数据 tools/export_armor_eft.py → assets/items/armor_eft.json。
// 上半部分是 Lite (Tarkov Lite 0.1.256 libUnreal.so) 的旧规则, 只留作参考 (tools/test_ballistics.mjs 对拍), 逆向细节 REPORT §7.2:
//   部位 (骨名 0x65aafac): 0 头 1 胸 2 腹 3 左臂 4 右臂 5 左腿 6 右腿 (EFT 顺序)
//   头部细分区 0x6551634、插板方向 0x6551584、护甲 0x64033f0 / 0x65ab2d8、伤口 0x655133c、扣血与溢出 0x6550f34
export const PART_INDEX = { head: 0, thorax: 1, stomach: 2, larm: 3, rarm: 4, lleg: 5, rleg: 6 };
export const PART_KEYS = ['head', 'thorax', 'stomach', 'larm', 'rarm', 'lleg', 'rleg'];
// 原版玩家默认最大血量 (0xca7268); Bot 由 BotProfiles.json health 覆盖 (0x64ab218)
export const DEFAULT_MAX = [35, 85, 70, 60, 60, 65, 65];

// ---------------- Lite 参考 (运行时不用) ----------------
// 护甲减伤 (0x64033f0 / 0x65ab2d8 同一公式): cls≥1 且当前耐久≥1 才生效
// 返回 {dmg, cur}: dmg × (0.12 + 0.88·clamp((pen − 10·cls·clamp(cur/max, 0.25, 1) + 15) / 25, 0.05, 1)), 耐久 − max(0.22·pen, 3)
export function armorHit(dmg, pen, cls, cur, max) {
  if (!(cls >= 1) || !(cur >= 1)) return { dmg, cur };
  const k = Math.min(1, Math.max(0.25, cur / Math.max(1, max)));
  const f = Math.min(1, Math.max(0.05, (pen - 10 * cls * k + 15) / 25));
  return { dmg: dmg * (f * 0.88 + 0.12), cur: Math.max(0, cur - Math.max(pen * 0.22, 3)) };
}
// 0x65ab2d8 (旧表护甲, 浮点耐久, cls>0 即判): 与 armorHit 的区别只是 cls / 耐久的判定阈值是 >0
export function armorHitLegacy(dmg, pen, cls, cur, max) {
  if (!(cls > 0) || !(cur > 0)) return { dmg, cur };
  const k = Math.min(1, Math.max(0.25, cur / Math.max(1, max)));
  const f = Math.min(1, Math.max(0.05, (pen - 10 * cls * k + 15) / 25));
  return { dmg: dmg * (f * 0.88 + 0.12), cur: Math.max(0, cur - Math.max(pen * 0.22, 3)) };
}

// Lite 部位扣血 (0x6550f34): 头 / 胸不外溢; 其余溢出 ×(臂 0.7 / 腿 1 / 腹 1.5) ×0.7, 按存活部位最大血量比例分摊
export function applyPartDamageLite(hp, max, part, dmg) {
  if (!(part >= 0 && part <= 6) || !(dmg > 0) || !isFinite(dmg)) return;
  const before = hp[part], over = dmg - before;
  hp[part] = dmg > before ? 0 : before - dmg;
  if (part < 2 || !(over > 0)) return;
  const spill = over * (part === 2 ? 1.5 : part < 5 ? 0.7 : 1);
  let sum = 0;
  for (let i = 0; i < 7; i++) if (hp[i] > 0) sum += max[i];
  if (!(sum > 0)) return;
  const k = spill * 0.7 / sum;
  for (let i = 0; i < 7; i++) if (hp[i] > 0) hp[i] = Math.max(0, hp[i] - k * max[i]);
}
// 0x6550eec: 头和胸都 >0 时返回总血量, 否则 0 (死亡)
export const aliveTotal = hp => (hp[0] > 0 && hp[1] > 0) ? hp.reduce((a, b) => a + b, 0) : 0;

// Lite 伤口 (0x655133c): 返回位 1 轻出血 / 2 重出血 / 4 骨折。
// player.js 的 Body.shot 没收到 EFT 伤口 (hit.wounds) 时才用它 (旧调用方); EFT 规则见下 eftWounds
export function woundRoll(part, raw, final, rnd = Math.random, force = false, noBleed = false) {
  let w = 0;
  if (final >= 15 && raw * 0.35 <= final && !noBleed && (force || rnd() < 0.25)) w = final >= 45 ? 2 : 1;
  if (part >= 3 && final >= 25 && rnd() < 0.18) w |= 4;
  return w;
}

// 头部细分区 (0x6551634)。toShooter: 指向射手的单位向量, 已转到角色局部 (x 前, y 右, z 上);
// dz: 命中点比头骨 (Base_HumanHead) 高多少 (米); neck: 命中的不是头骨 (颈部)
export function headZone(toShooter, dz, neck = false) {
  if (neck) return toShooter.x > 0 ? 'NeckFront' : 'NeckBack';
  const cm = dz * 100;
  if (toShooter.z > 0.55 || cm > 9 || Math.abs(cm) > 32) return 'ParietalHead';
  if (toShooter.x < -0.55) return 'BackHead';
  if (Math.abs(toShooter.y) > 0.74) return 'Ears';
  return cm < 2 ? 'Jaw' : 'Eyes';
}
// 插板槽 (0x6551584): 0 前 1 后 2 / 3 侧 (同一局部坐标)
export function plateSlot(toShooter) {
  const ax = Math.abs(toShooter.x), ay = Math.abs(toShooter.y);
  return ax >= ay ? (toShooter.x < 0 ? 1 : 0) : (toShooter.y < 0 ? 2 : 3);
}

// 原版 Factory/Loot/Data/ArmorEquipment.json (game/assets/items/armor_equipment.json): 按模板 id 的 kind/class/hp/zones/slots
export const ARMOR = { items: {}, ready: false };
export function loadArmor(url = './assets/items/armor_equipment.json') {
  return ARMOR.promise || (ARMOR.promise = fetch(url).then(r => r.ok ? r.json() : null).then(j => { if (j) { ARMOR.items = j.items || {}; ARMOR.ready = true; } return ARMOR; }).catch(() => ARMOR));
}
// 原版表里没有的物品 (本项目从 SPT 补的) 按槽位给原版同类最常见的覆盖区: 头盔 BackHead/Ears/ParietalHead (19 件),
// 面罩 Eyes/HeadCommon/Jaw, 眼镜 Eyes, 胸甲 / 胸挂 = body (原版胸甲不分区, 只管胸腹)
const SYNTH_ZONES = { helmet: ['BackHead', 'Ears', 'ParietalHead'], face: ['Eyes', 'HeadCommon', 'Jaw'], eyewear: ['Eyes'] };
export function armorEntry(def, slot) {
  const E = ARMOR.items[def?.id];
  if (E) return E;
  if (!(def?.cls > 0)) return null;
  if (slot === 'armor' || slot === 'rig') return { kind: 'body', class: def.cls, hp: def.dur || 50 };
  const zones = SYNTH_ZONES[slot]; if (!zones) return null;
  return { kind: slot === 'helmet' ? 'helmet' : slot, class: def.cls, hp: def.dur || 30, zones };
}

// ArmorEquipment.json 的 kind / slots 名到插板槽号
const PLATE_SLOT = { front_plate: 0, back_plate: 1, left_side_plate: 2, right_side_plate: 3 };

// 一次命中 (0x65aa9d8 的有装备分支)。gear: [{id(模板), dmgMain(本体已损耗), dmgVisor, plates:{slot: {id, dmg}}}…]
// table: ArmorEquipment.json 的 items。返回 {dmg, absorbed, armor: 命中并生效的装备(或 null)}; 会就地改装备损耗
export function protect(table, gear, part, zone, slot, dmg, pen) {
  const E = id => table?.[id];
  if (part === 0) {
    // 0x64013b0: 覆盖该区且未坏的最高等级装备 (面罩区按面罩等级)
    let best = null, bestCls = 0, visor = false;
    for (const g of gear) {
      const e = E(g.id); if (!e) continue;
      if (e.visor_zones?.includes(zone)) {
        if ((e.visor_class || 0) > bestCls && (g.dmgVisor || 0) < (e.visor_hp || 0)) { best = g; bestCls = e.visor_class; visor = true; }
      } else if ((e.class || 0) > bestCls && (g.dmgMain || 0) < (e.hp || 0) && e.zones?.includes(zone)) { best = g; bestCls = e.class; visor = false; }
    }
    if (!best) return { dmg, absorbed: 0, armor: null };
    return wear(table, best, visor ? 'visor' : null, dmg, pen);
  }
  if (part !== 1 && part !== 2) return { dmg, absorbed: 0, armor: null };
  const body = gear.find(g => { const e = E(g.id); return e && (e.kind === 'body' || e.kind === 'rig'); });
  if (!body) return { dmg, absorbed: 0, armor: null };
  return wear(table, body, slot, dmg, pen);
}
// 0x64033f0: 面罩区 → 只算面罩; 否则 对应槽插板 → 本体
function wear(table, g, slot, dmg, pen) {
  const e = table[g.id], raw = dmg;
  if (slot === 'visor') {
    const max = e.visor_hp || 0, cur = Math.max(max - (g.dmgVisor || 0), 0);
    const r = armorHit(dmg, pen, e.visor_class || 0, cur, max);
    g.dmgVisor = max - Math.round(r.cur);
    return { dmg: r.dmg, absorbed: Math.max(0, raw - r.dmg), armor: g };
  }
  if (slot !== null && g.plates) for (const [name, p] of Object.entries(g.plates)) {
    if (PLATE_SLOT[name] !== slot || !p) continue;
    const pe = table[p.id]; if (!pe) continue;
    const max = pe.hp || 0, cur = Math.max(max - (p.dmg || 0), 0);
    const r = armorHit(dmg, pen, pe.class || 0, cur, max); dmg = r.dmg; p.dmg = max - Math.round(r.cur);
  }
  const max = e.hp || 0;
  if (max) { const cur = Math.max(max - (g.dmgMain || 0), 0); const r = armorHit(dmg, pen, e.class || 0, cur, max); dmg = r.dmg; g.dmgMain = max - Math.round(r.cur); }
  return { dmg, absorbed: Math.max(0, raw - dmg), armor: g };
}

// ======================= EFT (PC 离线端 1.0.6.5) — 运行时规则 =======================
const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
const V = a => Array.isArray(a) ? { x: a[0], y: a[1], z: a[2] } : a;
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const mul = (a, k) => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const unit = a => { const l = Math.hypot(a.x, a.y, a.z); return l > 1e-12 ? mul(a, 1 / l) : { x: 0, y: 1, z: 0 }; };

// armor_eft.json (tools/export_armor_eft.py)。G0 = 同一份 TestGlobals 的数值, 数据没载完时用
const G0 = {
  res: [1, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
  mat: { Aluminium: 0.45, Aramid: 0.1875, ArmoredSteel: 0.525, Ceramic: 0.6, Combined: 0.375, Glass: 0.6, Titan: 0.4125, UHMWPE: 0.3375 },
  bluntSoft: 0.6, over: { hands: 0.7, legs: 1, stomach: 1.5 },
  fx: { light: { K: 0.5, B: -0.125, T: 0.35, fn: 'Linear' }, heavy: { K: 0.45, B: -0.17, T: 0.5, fn: 'Linear' }, fracture: { K: 0.3, B: 0.05, T: 0.3, fn: 'SquareRoot' } },
  pen: {},
};
export const EFT = { ready: false, g: G0, bones: null, colliders: [], items: {} };
export function setEFT(j) {
  if (!j) return EFT;
  EFT.g = { ...G0, ...j.globals }; EFT.items = j.items || {};
  EFT.bones = Object.fromEntries(Object.entries(j.bones || {}).map(([k, v]) => [k, V(v)]));
  EFT.colliders = (j.colliders || []).map(c => ({ ...c, shapes: c.shapes.map(s => ({ ...s, c: s.c && V(s.c), a: s.a && V(s.a), b: s.b && V(s.b), ax: s.ax?.map(V) })) }));
  EFT.ready = true; return EFT;
}
export function loadEFT(url = './assets/items/armor_eft.json') {
  return EFT.promise || (EFT.promise = fetch(url).then(r => r.ok ? r.json() : null).then(setEFT).catch(() => EFT));
}

// 有效护甲 (GameAssembly 0x3e78c90): d = 耐久 / 最大 × 100, E = (121 − 5000 / (45 + 2d)) × 抗性 × 0.01 (抗性 = TestGlobals armor.class[等级]),
// k = clamp(穿透 / (E + 12), 0.6, 1) 是被击穿时伤害 / 穿透的保留系数
export function eftArmorStats(cur, max, cls, pen, G = EFT.g) {
  const d = cur / Math.max(max, 1e-6) * 100, res = G.res[cls] ?? cls * 10;
  const E = (121 - 5000 / (45 + d * 2)) * res * 0.01;
  return { E, res, k: clamp(pen / (E + 12), 0.6, 1) };
}
// 穿透概率 % (0x348e4b0)
export function eftPenChance(E, pen) {
  if (E >= pen + 15) return 0;
  if (E >= pen) return 0.4 * (E - pen - 15) ** 2;
  if (pen - 15 >= E) return 100;
  return 100 + pen / (0.9 * E - pen);
}
// 跳弹概率 (0x35350c0): RicochetParams (x, y, z), 来向与命中面法线夹角 > z 度才可能; 90° 时 x, z 度时 y, 之间线性
export function eftRicochetChance(rico, angle) {
  const [x, y, z] = rico || [0, 0, 0];
  if (!(x > 0) || !(angle > z)) return 0;
  const t = z === 90 ? 0 : clamp((angle - 90) / (z - 90), 0, 1);
  return x + (y - x) * t;
}
// 护甲组件是否罩住这个命中 (0x2d05b20): 插板碰撞体 → 只看 armorPlateColliders; 身体碰撞体 → 只看 armorColliders
export const eftCovers = (c, col, plate) => plate ? c.plates.includes(plate) : c.cols.includes(col);

// 单件护甲吃一发 (ArmorComponent.ApplyDamage 0x1365c90)。di = {damage, pen, armorDamage} 就地改; 返回掉的耐久
//   耐久 ≤ 0: 不起作用。有跳弹 (哪件都算): 伤害 / 穿透 / 护甲伤害 ×0.5。
//   挡住 / 跳弹的这件 (钝伤): 伤害 × clamp(1 − 0.03·(E − 穿透), 0.2, 1) × BluntThroughput (插板槽 bluntDamageReduceFromSoftArmor → 再 × 0.6);
//                             掉耐久 = 护甲伤害 × 穿透 × clamp(穿透 / 抗性, 0.6, 1.1) × 材质 Destructibility
//   被击穿: (插板碰撞体事件) 伤害清零; 伤害、穿透 × k; 掉耐久 = 护甲伤害 × 新穿透 × clamp(原穿透 / 抗性, 0.5, 0.9) × Destructibility
//   掉耐久至少 1。没做: 重甲技能减钝伤、轻甲技能减近战 (本作技能系统没接这两项)
export function eftApplyDamage(a, di, blocked, deflected, plateEvent, G = EFT.g) {
  const c = a.c, cur = a.st.cur;
  if (!(cur > 0)) return 0;
  if (deflected) { di.damage *= 0.5; di.armorDamage *= 0.5; di.pen *= 0.5; }
  const S = eftArmorStats(cur, c.max, c.cls, di.pen, G), destr = G.mat[c.mat] ?? 0.5;
  let loss;
  if (a === blocked || a === deflected) {
    loss = di.armorDamage * di.pen * clamp(di.pen / S.res, 0.6, 1.1) * destr;
    di.damage *= clamp(1 - 0.03 * (S.E - di.pen), 0.2, 1) * c.bt * (c.soft ? G.bluntSoft : 1);
  } else {
    const kk = clamp(di.pen / S.res, 0.5, 0.9);
    if (plateEvent) di.damage = 0;
    di.damage *= S.k; di.pen *= S.k;
    loss = di.armorDamage * di.pen * kk * destr;
  }
  loss = Math.max(1, loss);
  a.st.cur = Math.max(0, cur - loss);
  return loss;
}

// 一个命中事件过身上的护甲。armors: [{c: 组件, st: {cur}}] 按 EFT 装备顺序 (eftGear); ev: {col, plate, angle (度)}; shot: {damage, pen, armorDamage}
//   先判挡 / 跳弹 (0x35350c0, 用子弹本身的穿透): 罩住的逐件 — 能跳弹且掷中 → 跳弹并停止判定; 还没被挡且耐久 > 0 → rnd·100 > 穿透概率 就是这件挡住
//   再逐件扣 (Player.ProceedDamageThroughArmors 0x4036d70): 挡住 / 跳弹的那件之后罩住的每件只再 × 自己的 BluntThroughput
// 返回 {damage, pen, blocked, deflected, hits:[{a, loss}], stop}
export function eftArmorEvent(armors, ev, shot, rnd = Math.random, G = EFT.g) {
  // 损毁的组件既不能跳弹，也不能参与被前一层挡住后的钝伤折减。
  const cov = armors.filter(a => a.st.cur > 0 && eftCovers(a.c, ev.col, ev.plate));
  let blocked = null, deflected = null;
  for (const a of cov) {
    const [x, , z] = a.c.rico || [0, 0, 0];
    if (x > 0 && (ev.angle ?? 0) > z && eftRicochetChance(a.c.rico, ev.angle) > rnd()) { deflected = a; break; }
    if (!blocked) {
      const S = eftArmorStats(a.st.cur, a.c.max, a.c.cls, shot.pen, G);
      if (rnd() * 100 > eftPenChance(S.E, shot.pen)) blocked = a;
    }
  }
  const di = { damage: shot.damage, pen: shot.pen, armorDamage: shot.armorDamage ?? 0 }, hits = [];
  let after = false;
  for (const a of cov) {
    if (after) { di.damage *= a.c.bt; continue; }
    hits.push({ a, loss: eftApplyDamage(a, di, blocked, deflected, !!ev.plate, G) });
    after = a === blocked || a === deflected;
  }
  return { damage: di.damage, pen: di.pen, blocked, deflected, hits, stop: !!(blocked || deflected) };
}

// ---- 命中碰撞体 (playersuperior.bundle, 站姿本体坐标 x 右 y 上 z 前) ----
function rayShape(s, o, d) {
  if (s.shape === 'sphere') {
    const oc = sub(o, s.c), b = dot(oc, d), c = dot(oc, oc) - s.r * s.r, h = b * b - c;
    if (h < 0) return null;
    const t = c <= 0 ? 0 : -b - Math.sqrt(h); if (t < 0) return null;
    return { t, n: unit(sub(add(o, mul(d, t)), s.c)) };
  }
  if (s.shape === 'box') {
    const rel = sub(o, s.c); let t0 = -Infinity, t1 = Infinity, n = null;
    for (let i = 0; i < 3; i++) {
      const a = s.ax[i], oi = dot(rel, a), di = dot(d, a), h = s.h[i];
      if (Math.abs(di) < 1e-12) { if (Math.abs(oi) > h) return null; continue; }
      const ta = (-h - oi) / di, tb = (h - oi) / di, near = Math.min(ta, tb), far = Math.max(ta, tb);
      if (near > t0) { t0 = near; n = mul(a, di > 0 ? -1 : 1); }
      t1 = Math.min(t1, far); if (t0 > t1) return null;
    }
    if (t1 < 0) return null;
    return t0 >= 0 ? { t: t0, n } : { t: 0, n: mul(d, -1) };
  }
  // capsule (Inigo Quilez 的射线-胶囊求交), 法线 = 命中点离轴线最近点的方向
  const ba = sub(s.b, s.a), oa = sub(o, s.a), baba = dot(ba, ba);
  if (baba < 1e-12) return rayShape({ shape: 'sphere', c: s.a, r: s.r }, o, d);
  const bard = dot(ba, d), baoa = dot(ba, oa), rdoa = dot(d, oa), oaoa = dot(oa, oa);
  const A = baba - bard * bard, B = baba * rdoa - baoa * bard, C = baba * oaoa - baoa * baoa - s.r * s.r * baba;
  let t = null;
  if (A > 1e-12) {
    const h = B * B - A * C;
    if (h >= 0) {
      const tt = (-B - Math.sqrt(h)) / A, y = baoa + tt * bard;
      if (y > 0 && y < baba && tt >= 0) t = tt;
    }
  }
  if (t === null) {
    for (const e of [s.a, s.b]) { const r = rayShape({ shape: 'sphere', c: e, r: s.r }, o, d); if (r && (t === null || r.t < t)) t = r.t; }
    if (t === null) return null;
  }
  const p = add(o, mul(d, t)), u = clamp(dot(sub(p, s.a), ba) / baba, 0, 1);
  return { t, n: unit(sub(p, add(s.a, mul(ba, u)))) };
}
function shapeDist(s, p) {
  if (s.shape === 'sphere') return Math.hypot(p.x - s.c.x, p.y - s.c.y, p.z - s.c.z) - s.r;
  if (s.shape === 'box') { const rel = sub(p, s.c); let q = 0; for (let i = 0; i < 3; i++) { const e = Math.abs(dot(rel, s.ax[i])) - s.h[i]; if (e > 0) q += e * e; } return Math.sqrt(q); }
  const ba = sub(s.b, s.a), u = clamp(dot(sub(p, s.a), ba) / Math.max(dot(ba, ba), 1e-12), 0, 1), q = sub(p, add(s.a, mul(ba, u)));
  return Math.hypot(q.x, q.y, q.z) - s.r;
}
const TORSO = new Set(['thorax', 'stomach']), NECK = new Set(['NeckFront', 'NeckBack']);
// 本项目命中体积 (characters.hitVolumes: 头 = 球心, 胸 = Spine2→颈, 腹 = 骨盆→Spine2) → EFT 本体坐标。yaw: 被击者朝向 (前 = (−sin, −cos))。
// 头: 我们的球心对到 EFT 头骨 + 6 cm (同 hitVolumes 的做法); 躯干: 沿骨骼轴的比例对到 EFT 同名骨骼, 离轴的偏移按被击者朝向拆成 右 / 前。
// 返回 {o, d, p}: 射线起点 (命中点往回 0.6 m)、单位方向、映射后的命中点
export function eftLocal(part, vol, point, dir, yaw, B = EFT.bones) {
  const s = Math.sin(yaw || 0), c = Math.cos(yaw || 0);
  const L = v => ({ x: v.x * c - v.z * s, y: v.y, z: -v.x * s - v.z * c });
  let p;
  if (part === 'head') {
    const ce = add(B.head, mul(unit(sub(B.head, B.neck)), 0.06));
    p = add(ce, L(sub(point, vol.a)));
  } else {
    const [A, Bb] = part === 'stomach' ? [B.pelvis, B.spine2] : [B.spine2, B.neck];
    const ab = sub(vol.b, vol.a), u = dot(sub(point, vol.a), ab) / Math.max(dot(ab, ab), 1e-9);
    p = add(add(A, mul(sub(Bb, A), u)), L(sub(point, add(vol.a, mul(ab, u)))));
  }
  const d = unit(L(dir));
  return { o: sub(p, mul(d, 0.6)), d, p };
}
// The reference rig stands upright. A ray remapped from a prone chest can
// pass through its reference head even if the actual head is off the ray.
// Allow the overlapping rear skull/neck only within the real pose's head
// sphere, along the contact segment through the current torso capsule.
export function overlapsPoseHead(capsules, point, dir, radius) {
  const h = capsules?.find(v => v.part === 'head');
  if (!h?.a || !(h.r > 0) || !(radius > 0)) return true;
  const x = h.a.x - point.x, y = h.a.y - point.y, z = h.a.z - point.z;
  const along = clamp(x * dir.x + y * dir.y + z * dir.z, 0, radius * 2);
  return (x - along * dir.x) ** 2 + (y - along * dir.y) ** 2 + (z - along * dir.z) ** 2 <= h.r * h.r;
}
// 这一发在 EFT 碰撞体上的命中事件 (按射线先后): 先碰到已装插板的插板碰撞体 → 插板事件; 然后第一个身体碰撞体 → 身体事件。
// 头: 头部碰撞体 + 颈 (EFT 的颈属于胸); 躯干: 胸 / 腹全部碰撞体 (含颈、腋下) + 头部碰撞体 (本项目胸胶囊顶端半球高出颈 0.18 m,
// 从背后平射后脑会先碰到它) + 已装插板。plates: 已装插板的碰撞体名 Set。
// 射线没碰到任何身体碰撞体 (本项目胶囊比 EFT 碰撞体胖) → 插板自己标的碰撞体, 否则同一部位里离命中点最近的那个。
// 返回 [{part, col, plate?, angle}], angle = 来向与命中面法线夹角 (度, 跳弹用)
export function eftEvents(part, loc, plates = new Set(), C = EFT.colliders, allowHead = true) {
  const cand = C.filter(k => k.plate ? plates.has(k.plate) && TORSO.has(k.part) && TORSO.has(part)
    : part === 'head' ? k.part === 'head' || NECK.has(k.col) : TORSO.has(k.part) || (allowHead && k.part === 'head'));
  const hits = [];
  for (const k of cand) {
    let best = null;
    for (const s of k.shapes) { const h = rayShape(s, loc.o, loc.d); if (h && (!best || h.t < best.t)) best = h; }
    if (best) hits.push({ k, ...best });
  }
  hits.sort((a, b) => a.t - b.t);
  const ang = n => Math.acos(clamp(-dot(loc.d, n), -1, 1)) * 180 / Math.PI;
  const out = [];
  const body = hits.find(h => !h.k.plate), plate = hits.find(h => h.k.plate && (!body || h.t <= body.t));
  if (plate) out.push({ part: plate.k.part, col: plate.k.col, plate: plate.k.plate, angle: ang(plate.n) });
  if (body) out.push({ part: body.k.part, col: body.k.col, angle: ang(body.n) });
  else if (plate) out.push({ part: plate.k.part, col: plate.k.col, angle: ang(plate.n) });
  else {
    let near = null, nd = Infinity;
    for (const k of cand) if (!k.plate && (part === 'head') === (k.part === 'head')) for (const s of k.shapes) { const q = shapeDist(s, loc.p); if (q < nd) { nd = q; near = k; } }
    if (near) out.push({ part: near.part, col: near.col, angle: 0 });
  }
  return out;
}
// 四肢: 本项目每段胶囊直接对到 EFT 的上臂 / 前臂 / 大腿 / 小腿碰撞体 (hitVolumes 上臂 r .075 / 前臂 .065, 大腿 .105 / 小腿 .082)
export function eftLimbCollider(part, vol) {
  const side = part[0] === 'l' ? 'Left' : 'Right', arm = part.endsWith('arm');
  const upper = !vol || vol.r >= (arm ? 0.07 : 0.09);
  return side + (arm ? (upper ? 'UpperArm' : 'Forearm') : (upper ? 'Thigh' : 'Calf'));
}

// 身上装备 → 护甲组件 (顺序 = EFT 装备槽顺序 TacticalVest, ArmorVest, Eyewear, FaceCover, Headwear; 同一件内 = 物品本身, 然后模板槽位顺序)。
// 每件装备的组件耐久存在 it.armor[组件键]; 第一次用时按 it.dur / 物品库 dur 的比例给满。defOf(it) → 物品库定义 (要有模板 id)
export const EFT_SLOT_ORDER = ['rig', 'armor', 'eyewear', 'face', 'helmet'];
// 能拆的插板 / 头盔附件 (def.mounts, gearMods.js): 按实际装着的那件算, 耐久记在它自己身上; 插板槽都排在软甲前面。装甲板只管槽位限定的那几块碰撞体, 钝伤也按槽位再打折。没有 it.mods 的 (测试、旧数据) 照旧用默认插板
function childArmor(it, def, defOf, armors, slot) {
  for (const [name, m] of Object.entries(def?.mounts || {})) {
    const child = it.mods?.[name], cd = child && defOf(child), own = cd && EFT.items[cd.id]; if (!child) continue; childArmor(child, cd, defOf, armors, slot); if (!own?.length) continue;
    const comps = own.map(c => ({ ...c, slot: name, cols: m.cols ? c.cols.filter(x => m.cols.includes(x)) : c.cols, plates: m.plates ? c.plates.filter(x => m.plates.includes(x)) : c.plates, soft: m.soft, removable: true })).filter(c => c.cols.length || c.plates.length);
    armors.push(...worn(child, cd, comps, slot));
  }
}
function worn(it, def, comps, slot) {
  const frac = it.dur !== undefined && def?.dur > 0 ? clamp(it.dur / def.dur, 0, 1) : 1;
  if (it.armor && it.armorDur !== it.dur) it.armor = null;   // 总耐久在别处被改过 (修理、作弊、旧档): 组件按新比例重给
  it.armor ||= {};
  return comps.map(c => {
    // 旧档的总耐久可能已舍入为零，但仍留下百分位的组件余量。
    if (it.dur === 0) it.armor[c.key] = 0;
    else if (!(it.armor[c.key] >= 0)) it.armor[c.key] = Math.round(c.max * frac * 100) / 100;
    return { c, st: { cur: it.armor[c.key] }, it, def, slot };
  });
}
export function eftGear(slots, defOf = it => it.def) {
  const armors = [];
  for (const slot of EFT_SLOT_ORDER) {
    const it = slots?.[slot]; if (!it) continue;
    const def = defOf(it) || it.def; let comps = EFT.items[def?.id || it.id];
    if (it.mods && def?.mounts) { childArmor(it, def, defOf, armors, slot); comps = comps?.filter(c => !c.removable); }
    if (comps?.length) armors.push(...worn(it, def, comps, slot));
  }
  return armors;
}
// 把组件耐久写回物品; it.dur (界面 / 价格用的总耐久, 物品库量程) = 物品库 dur × Σ当前 / Σ最大
export function eftWearBack(armors) {
  const per = new Map();
  for (const a of armors) {
    // 玩家每发从物品重建，Bot 连续使用缓存。统一下一发读取的组件精度。
    a.st.cur = Math.round(a.st.cur * 100) / 100;
    a.it.armor[a.c.key] = a.st.cur;
    const s = per.get(a.it) || { cur: 0, max: 0, def: a.def }; s.cur += a.st.cur; s.max += a.c.max; per.set(a.it, s);
  }
  for (const [it, s] of per) {
    if (it.dur !== undefined && s.def?.dur > 0 && s.max > 0) it.dur = Math.round(s.def.dur * s.cur / s.max * 10) / 10;
    it.armorDur = it.dur;
  }
  // 只在整件物品归零时同步损毁该件的组件，不影响其他独立插板。
  for (const a of armors) if (a.it.dur === 0) a.st.cur = a.it.armor[a.c.key] = 0;
}
export const eftPlateSet = armors => new Set(armors.flatMap(a => a.st.cur > 0 ? a.c.plates : []));

// 部位扣血 (EFT): 头 / 胸不外溢 (归零即死); 其余部位已损毁时整发、刚被打穿时超出的部分 × 溢出系数 (TestGlobals HandsOverdamage 0.7 /
// LegsOverdamage 1 / StomachOverdamage 1.5), 平均分给其余所有未损毁部位。
// 来源: 系数取自离线端; 「平均分给其余未损毁部位」是 EFT 社区 (EFT Wiki「Health」) 写的规则, GameAssembly 里这段没找到 (系数从配置读, 没有常量可搜)
export function applyPartDamage(hp, max, part, dmg, over = EFT.g.over) {
  if (!(part >= 0 && part <= 6) || !(dmg > 0) || !isFinite(dmg)) return;
  const before = hp[part];
  let spill;
  if (before > 0) { hp[part] = Math.max(0, before - dmg); spill = dmg - before; } else spill = dmg;
  if (part < 2 || !(spill > 0)) return;
  const k = part === 2 ? over.stomach : part < 5 ? over.hands : over.legs;
  const alive = []; for (let i = 0; i < 7; i++) if (i !== part && hp[i] > 0) alive.push(i);
  if (!alive.length) return;
  const each = spill * k / alive.length;
  for (const i of alive) hp[i] = Math.max(0, hp[i] - each);
}

// 伤口 (EFT): x = 本次最终伤害 / 该部位最大血量; x ≥ 阈值时 概率 = K·x + B (Linear) 或 K·√x + B (SquareRoot) (TestGlobals Health.Effects:
// LightBleeding / HeavyBleeding.Probability、Fracture.BulletHitProbability), 出血再加弹药 Light / HeavyBleedingDelta; 先掷重出血, 没中再掷轻出血;
// 骨折只算四肢; 钝伤 (被护甲挡住 / 跳弹) 不出血不骨折。返回位 1 轻出血 / 2 重出血 / 4 骨折。
// 来源: 曲线与系数取自离线端; 「x = 伤害 / 部位最大血量」「过阈值才加弹药 delta」「钝伤不出伤口」是按社区整理的 EFT 规则, 求值代码在 GameAssembly 里没定位到
export function eftWounds(part, final, maxHp, ammo = {}, blunt = false, rnd = Math.random, G = EFT.g) {
  if (blunt || !(final > 0) || !(maxHp > 0)) return 0;
  const x = final / maxHp, f = p => !p || x < p.T ? null : (p.fn === 'SquareRoot' ? p.K * Math.sqrt(x) : p.K * x) + p.B;
  let w = 0;
  const hv = f(G.fx.heavy), lt = f(G.fx.light);
  if (hv !== null && rnd() < hv + (ammo.heavyBleed || 0)) w = 2;
  else if (lt !== null && rnd() < lt + (ammo.lightBleed || 0)) w = 1;
  const fr = part >= 3 ? f(G.fx.fracture) : null;
  if (fr !== null && rnd() < fr) w |= 4;
  return w;
}
// 部位碰撞体当作 BallisticCollider 给 penetration.collide 用: 门槛 / 概率 / 伤害系数 = TestGlobals BodyPartColliderSettings
// (躯干 100 / 0 / 0 → 不会被打穿), 偏转 = playersuperior.bundle 的 TrajectoryDeviationChance / TrajectoryDeviation; 身体不跳弹 (跳弹走护甲)、不碎裂 (预制体 FragmentationChance 0)。
// 打穿判定和穿过去的子弹怎么衰减见 penetration.js (离线端 0x3ea3110 / 0x31b9080)
export function eftBodyCollider(col, G = EFT.g, C = EFT.colliders) {
  const s = G.pen?.[col]; if (!s) return null;
  const k = C.find(x => x.col === col && !x.plate);
  return { level: s[1], chance: s[0], dmgMod: s[2], ric: 0, frag: 0, devChance: k?.dev?.[0] || 0, dev: k?.dev?.[1] || 0 };
}
