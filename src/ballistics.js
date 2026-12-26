// ballistics.js - 原版 (Tarkov Lite 0.1.256 libUnreal.so) 弹丸物理的移植。纯函数, 米 / 秒, Three.js Y 轴向上。
// 原版单位是 UE 厘米、Z 向上; 下面的阈值都已换成米。逆向细节见 analysis/REPORT.md §7.2。
//   加速度 0x643964c: G1 阻力表 (Factory/Weapons/Data/G1Drag.bin, mach→Cd 线性插值) × 形状系数 + 重力 9.81
//   推进   0x643f390: 每帧 dt≤0.1 s, 子步 ≤5 ms, pos += v·h + a·h²/2, 然后 v += a·h; 飞行 >3 s 或 >1500 m 销毁
//   归零   0x64399cc: 从枪口指向目标点, 5 ms 步模拟、4 次迭代把落点误差加回方向
//   散布   0x6788114: 单位球内均匀取点 · coi · ammo_accuracy_factor, 在 1 m (100 cm) 处偏移
//   霰弹   0x643227c: 第 i 颗半径 sqrt(i/n)·tan(spread_degrees), 方位角 i·2.39996 (黄金角, 第 0 颗正中)
//   动能比 0x6432704: 命中人时伤害 × clamp(|v|²/v0², 0.15, 1)

// Factory/Weapons/Data/G1Drag.bin: 79 对 (mach, Cd)
export const G1 = new Float32Array([0,0.2629,0.05,0.2558,0.1,0.2487,0.15,0.2413,0.2,0.2344,0.25,0.2278,0.3,0.2214,0.35,0.2155,0.4,0.2104,0.45,0.2061,0.5,0.2032,0.55,0.202,0.6,0.2034,0.7,0.2165,0.725,0.223,0.75,0.2313,0.775,0.2417,0.8,0.2546,0.825,0.2706,0.85,0.2901,0.875,0.3136,0.9,0.3415,0.925,0.3734,0.95,0.4084,0.975,0.4448,1,0.4805,1.025,0.5136,1.05,0.5427,1.075,0.5677,1.1,0.5883,1.125,0.6053,1.15,0.6191,1.2,0.6393,1.25,0.6518,1.3,0.6589,1.35,0.6621,1.4,0.6625,1.45,0.6607,1.5,0.6573,1.55,0.6528,1.6,0.6474,1.65,0.6413,1.7,0.6347,1.75,0.628,1.8,0.621,1.85,0.6141,1.9,0.6072,1.95,0.6003,2,0.5934,2.05,0.5867,2.1,0.5804,2.15,0.5743,2.2,0.5685,2.25,0.563,2.3,0.5577,2.35,0.5527,2.4,0.5481,2.45,0.5438,2.5,0.5397,2.6,0.5325,2.7,0.5264,2.8,0.5211,2.9,0.5168,3,0.5133,3.1,0.5105,3.2,0.5084,3.3,0.5067,3.4,0.5054,3.5,0.504,3.6,0.503,3.7,0.5022,3.8,0.5016,3.9,0.501,4,0.5006,4.2,0.4998,4.4,0.4995,4.6,0.4992,4.8,0.499,5,0.4988]);
export const G = 9.81, SUBSTEP = 0.005, MAX_TIME = 3, MAX_DIST = 1500;

// 原版 Cd 查表: 从第 1 对开始找第一个 mach ≤ m_k 的, 在 k-1..k 间插值; 超出表尾取最后一个 Cd
export function g1Cd(mach) {
  const n = G1.length >> 1;
  for (let k = 1; k < n; k++) {
    const m1 = G1[2 * k];
    if (mach <= m1) { const m0 = G1[2 * k - 2], c0 = G1[2 * k - 1], c1 = G1[2 * k + 1]; const t = Math.min(1, Math.max(0, (mach - m0) / (m1 - m0))); return c0 + (c1 - c0) * t; }
  }
  return G1[2 * n - 1];
}

// ammo: {speed m/s, mass kg, diameter m, bc}; 写进 out (m/s²)
export function accel(vx, vy, vz, ammo, out = {}) {
  const v = Math.hypot(vx, vy, vz);
  const d = Math.max(ammo.diameter, 0.001), bc = Math.max(ammo.bc, 0.01), m = Math.max(ammo.mass, 1e-4);
  const form = m * 0.0014223 / (d * d * bc);              // 截面密度 (kg/m² → lb/in²) / bc
  const a = 0.9424778 * d * d * g1Cd(v / 343) * form * v * v / (2 * m);   // 1.2·π/4·d² · Cd · i · v² / 2m
  const k = v > 1e-6 ? a / v : 0;
  out.x = -k * vx; out.y = -G - k * vy; out.z = -k * vz;
  return out;
}

const _a = {};
// 一个子步 (原版 0x643f390): 返回新位置, 不改 b; 速度在调用方确认没撞墙后用 commit 更新
export function stepPosition(b, h) {
  accel(b.v.x, b.v.y, b.v.z, b.ammo, _a);
  const hh = 0.5 * h * h;
  b.a = { x: _a.x, y: _a.y, z: _a.z };
  return { x: b.pos.x + b.v.x * h + _a.x * hh, y: b.pos.y + b.v.y * h + _a.y * hh, z: b.pos.z + b.v.z * h + _a.z * hh };
}
export function commitStep(b, next, h) {
  b.dist += Math.hypot(next.x - b.pos.x, next.y - b.pos.y, next.z - b.pos.z);
  b.pos = next; b.v.x += b.a.x * h; b.v.y += b.a.y * h; b.v.z += b.a.z * h; b.time += h;
}

const norm = (x, y, z) => { const l = Math.hypot(x, y, z); return l > 1e-12 ? { x: x / l, y: y / l, z: z / l } : { x: 1, y: 0, z: 0 }; };

// 归零 (0x64399cc): 枪口 o 到目标 t 的发射方向, 补偿阻力 / 下坠。返回 {dir, time}
export function solveAim(o, t, ammo) {
  const ex = t.x - o.x, ey = t.y - o.y, ez = t.z - o.z, D = Math.hypot(ex, ey, ez);
  const d0 = norm(ex, ey, ez);
  if (D < 0.01 || ammo.speed < 1) return { dir: d0, time: 0 };
  let d = { ...d0 }, time = 0;
  for (let it = 0; it < 4; it++) {
    let px = o.x, py = o.y, pz = o.z, vx = d.x * ammo.speed, vy = d.y * ammo.speed, vz = d.z * ammo.speed, tt = 0, hit = null;
    for (let s = 0; s < 600; s++) {
      accel(vx, vy, vz, ammo, _a);
      const nx = px + vx * SUBSTEP + _a.x * 1.25e-5, ny = py + vy * SUBSTEP + _a.y * 1.25e-5, nz = pz + vz * SUBSTEP + _a.z * 1.25e-5;
      const along = (nx - o.x) * d0.x + (ny - o.y) * d0.y + (nz - o.z) * d0.z;
      if (along >= D) {
        const prev = (px - o.x) * d0.x + (py - o.y) * d0.y + (pz - o.z) * d0.z;
        const k = Math.min(1, Math.max(0, (D - prev) / Math.max(along - prev, 1e-6)));
        hit = { x: px + (nx - px) * k, y: py + (ny - py) * k, z: pz + (nz - pz) * k, k };
        break;
      }
      px = nx; py = ny; pz = nz; vx += _a.x * SUBSTEP; vy += _a.y * SUBSTEP; vz += _a.z * SUBSTEP; tt += SUBSTEP;
    }
    if (!hit) return { dir: d, time: tt };
    time = tt + hit.k * SUBSTEP;
    const rx = t.x - hit.x, ry = t.y - hit.y, rz = t.z - hit.z;
    if (rx * rx + ry * ry + rz * rz < 1e-8) return { dir: d, time };
    d = norm(d.x + rx / D, d.y + ry / D, d.z + rz / D);
  }
  return { dir: d, time };
}

// 散布 (0x6788114): 单位球内均匀点 u·cbrt(r) · coi · accFactor 加到 100·dir 上 (原版 cm, 这里比例不变)
export function coiSpread(dir, coi, accFactor = 1, rnd = Math.random) {
  if (!(coi > 0)) return { ...dir };
  let x, y, z, r2;
  do { x = rnd() * 2 - 1; y = rnd() * 2 - 1; z = rnd() * 2 - 1; r2 = x * x + y * y + z * z; } while (r2 > 1 || r2 < 1e-4);
  const k = Math.cbrt(rnd()) * coi * accFactor / Math.sqrt(r2);
  return norm(dir.x * 100 + x * k, dir.y * 100 + y * k, dir.z * 100 + z * k);
}

// 霰弹 (0x643227c): 原版垂直基底取 |dir| 最大分量以外的轴; 结果只取决于 dir、n、spread
export function pelletDirs(dir, n, spreadDeg) {
  if (!(n > 1)) return [{ ...dir }];
  const t = Math.tan(spreadDeg * Math.PI / 180);
  // 原版: 参考轴 = |dz| 同时大于 |dx| 和 |dy| (UE Z 上) ? X 轴 : Z 轴; 这里 Y 向上, 对应 |dy| 最大时用 X
  const useX = Math.abs(dir.y) > Math.abs(dir.x) && Math.abs(dir.y) > Math.abs(dir.z);
  const ref = useX ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const dot = ref.x * dir.x + ref.y * dir.y + ref.z * dir.z;
  const u = norm(ref.x - dir.x * dot, ref.y - dir.y * dot, ref.z - dir.z * dot);
  const v = { x: dir.y * u.z - dir.z * u.y, y: dir.z * u.x - dir.x * u.z, z: dir.x * u.y - dir.y * u.x };
  const out = [];
  for (let i = 0; i < n; i++) {
    const r = Math.sqrt(i / n) * t, a = i * 2.39996, c = Math.cos(a) * r, s = Math.sin(a) * r;
    out.push(norm(dir.x + u.x * c + v.x * s, dir.y + u.y * c + v.y * s, dir.z + u.z * c + v.z * s));
  }
  return out;
}

export const energyFraction = (v, v0) => Math.min(1, Math.max(0.15, (v.x * v.x + v.y * v.y + v.z * v.z) / Math.max(1e-6, v0 * v0)));

// game/assets/weapons/ballistics.json (tools/export_ballistics.py): 各弹药物品的 PC 离线端模板 + 各枪 coi (默认预设枪管 × 配件精度)
export const BALLISTICS = { ammo: {}, guns: {}, ready: false };
export function loadBallistics(url = './assets/weapons/ballistics.json') {
  return BALLISTICS.promise || (BALLISTICS.promise = fetch(url).then(r => r.ok ? r.json() : null).then(j => {
    if (j) { Object.assign(BALLISTICS.ammo, j.ammo); Object.assign(BALLISTICS.guns, j.guns); BALLISTICS.ready = true; }
    return BALLISTICS;
  }).catch(() => BALLISTICS));
}
// Lite 原版霰弹的散开角 (Loadout M3 spread_degrees): 弹丸排布仍用 Lite 的黄金角 (0x643227c), 离线端的弹丸散布算法没移植
export const PELLET_SPREAD = 1.15;
// 一发的弹药 (字段同 Lite 弹药结构 0x643928c, 米制; 另带 EFT 护甲用的 armorDamage / 出血 delta)。2026-12-21 起所有枪 (含 Lite 原有 29 把)
// 一律用所装弹药物品的离线端模板, coi 取该枪的离线端精度; 数据没载完时退回弹药物品的 dmg / pen + 武器 tune 的弹速 / bc
export function roundFor(def, ammoDef, tune = {}) {
  const A = ammoDef && BALLISTICS.ammo[ammoDef.id];
  const coi = BALLISTICS.guns[def?.id]?.coi ?? (tune.cone || 0.06);
  if (A) return { ...A, spread: A.pellets > 1 ? PELLET_SPREAD : 0, coi };
  return { speed: tune.speed || 880, mass: 0.0035, diameter: 0.0062, bc: tune.bc || 0.25, damage: ammoDef?.dmg ?? 40, penetration: ammoDef?.pen ?? 20,
    armorDamage: 0.3, tracer: !!tune.tracer, pellets: def?.pellets || 1, spread: def?.pellets > 1 ? PELLET_SPREAD : 0, coi, acc: 1, arf: 1 };
}

// 原版弹药: Loadout.json 内联 (speed/mass/diameter/bc/damage/penetration/tracer/pellets/spread_degrees) 或
// EFT 模板 (Kaban 武器表 0x6802b28 同样的换算: InitialSpeed m/s, BulletMassGram/1000, BulletDiameterMilimeters/1000, BallisticCoeficient)
export function ammoFrom(o) {
  if (!o) return null;
  if (o.InitialSpeed !== undefined) return { speed: o.InitialSpeed, mass: (o.BulletMassGram ?? 3) / 1000, diameter: (o.BulletDiameterMilimeters ?? 5.6) / 1000, bc: o.BallisticCoeficient ?? 0.2, damage: o.Damage ?? 40, penetration: o.PenetrationPower ?? 20, tracer: !!o.Tracer, pellets: o.ProjectileCount || 1, spread: 0 };
  return { speed: o.speed ?? 880, mass: o.mass ?? 0.00302, diameter: o.diameter ?? 0.00562, bc: o.bc ?? 0.209, damage: o.damage ?? 0, penetration: o.penetration ?? 0, tracer: o.tracer ?? true, pellets: Math.min(16, Math.max(1, Math.trunc(o.pellets ?? 1))), spread: Math.min(10, Math.max(0, o.spread_degrees ?? o.spread ?? 0)) };
}
