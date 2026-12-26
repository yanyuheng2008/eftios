// handsanim.js - 原版第一人称左手交互动作 (搜容器 / 摸尸 / 拾取 / 丢弃 / 用钥匙 / 开门)
// 数据: game/assets/fpanim/hands.fpa (tools/export_loot_hands.py, 原版 OBB Loot/Data/LootHands.bin + Factory/Data/DoorHands.bin),
// 21 根左臂骨骼, 坐标空间与枪动作 .fpa 相同 (SKB 模型空间, 以镜头为原点)。
// 原版 (libUnreal.so 0x65245ac, 第一人称 tick 0x6792b74 调用): 一次只播一个, t = 现在 - 开始,
//   权重 = smoothstep(t / 0.18) × smoothstep((时长 - t) / 0.17), > 1e-4 时把左臂换成这个动作 (右手和枪不动)。
// 原版没有「提前收手」: 联机里界面不暂停, hand_search 6 s 播完就淡出。单机打开搜刮界面会暂停战局,
// 所以关界面时调 stop() 从当前时刻起按同样的 0.17 s 淡出 (本项目的适配)。
// 没做: hand_take / hand_drop_stuff 的左掌两骨 IK 拉到物品位置 (原版 18%–46% 时 IK 权重 0→1 / 30%–65% 时 1→0)。
import { FPAData } from './fpanim.js';

export const HAND_FADE_IN = 0.18, HAND_FADE_OUT = 0.17;   // 原版 0x65246f4 / 0x6524758
const smooth = (x) => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);

export class HandLayer {
  constructor(base = './assets/fpanim', file = 'hands.fpa') { this.base = base; this.file = file; this.data = null; this.cur = null; this.w = 0; this.map = null; this.mapFor = null; }
  load() {
    if (this.data || this.loading) return this.loading;
    this.loading = fetch(`${this.base}/${this.file}`).then((r) => r.ok ? r.arrayBuffer() : null).then((b) => {
      if (!b) return;
      this.data = new FPAData(b); const n = this.data.nb;
      this.P = new Float32Array(n * 3); this.Q = new Float32Array(n * 4);
    }).catch((e) => console.warn('hands.fpa unavailable', e));
    return this.loading;
  }
  has(name) { return !!this.data?.clips[name]; }
  get busy() { return !!this.cur; }
  get name() { return this.cur?.c.name || null; }
  // 新动作直接替换当前的 (原版 0x65252dc 只记一个编号和开始时刻)
  // loop: 一直循环到 stop() (离线端 hand_search 片段自带循环标记)
  play(name, { loop = false } = {}) { const c = this.data?.clips[name]; if (!c) return false; this.cur = { c, t: 0, stop: null, loop }; this.w = 0; return true; }
  get playing() { return this.cur && this.cur.stop === null ? this.cur.c.name : null; }   // 正在播、没在收手的那段
  stop() { if (this.cur && this.cur.stop === null) this.cur.stop = this.cur.t; }
  cancel() { this.cur = null; this.w = 0; }
  // 推进并返回当前权重
  advance(dt) {
    const A = this.cur; if (!A) return 0;
    A.t += dt;
    const { c, t, stop, loop } = A;
    if (!loop && t >= c.dur || (stop !== null && t >= stop + HAND_FADE_OUT)) { this.cur = null; this.w = 0; return 0; }
    let w = smooth(t / HAND_FADE_IN) * (loop ? 1 : smooth((c.dur - t) / HAND_FADE_OUT));
    if (stop !== null) w *= smooth((stop + HAND_FADE_OUT - t) / HAND_FADE_OUT);
    return (this.w = w);
  }
  // anim: FPAnimator (P/Q 是按 anim.d 骨骼表的模型空间姿势, 之后交给 FPRig.apply); 左臂按权重插值过去
  apply(anim, dt) {
    const w = this.advance(dt); if (w <= 1e-4 || !this.data || !anim?.d) return w;
    const d = anim.d;
    if (this.mapFor !== d) { this.map = this.data.bones.map((b) => d.index[b] ?? -1); this.mapFor = d; }
    this.data.sample(this.cur.c, this.cur.t, !!this.cur.loop, this.P, this.Q);
    const P = anim.P, Q = anim.Q, hp = this.P, hq = this.Q, b = 1 - w;
    for (let k = 0; k < this.map.length; k++) {
      const j = this.map[k]; if (j < 0) continue;
      for (let a = 0; a < 3; a++) P[j * 3 + a] = P[j * 3 + a] * b + hp[k * 3 + a] * w;
      const s = (Q[j * 4] * hq[k * 4] + Q[j * 4 + 1] * hq[k * 4 + 1] + Q[j * 4 + 2] * hq[k * 4 + 2] + Q[j * 4 + 3] * hq[k * 4 + 3]) < 0 ? -w : w;
      const x = Q[j * 4] * b + hq[k * 4] * s, y = Q[j * 4 + 1] * b + hq[k * 4 + 1] * s, z = Q[j * 4 + 2] * b + hq[k * 4 + 2] * s, q = Q[j * 4 + 3] * b + hq[k * 4 + 3] * s;
      const l = 1 / (Math.hypot(x, y, z, q) || 1);
      Q[j * 4] = x * l; Q[j * 4 + 1] = y * l; Q[j * 4 + 2] = z * l; Q[j * 4 + 3] = q * l;
    }
    return w;
  }
}

// 翻越 / 攀爬时的双臂 (tools/export_vault.py, 离线端全身动作里的两条胳膊, 相对镜头): 撑着台面的手留在台面上, 枪跟着右手走。
// 只有要用手的高度 (> 0.65 m) 才有; 不用手的翻越枪照常端着。
export class VaultArms {
  constructor(base = './assets/fpanim') { this.base = base; this.data = null; this.clips = null; this.mapFor = null; }
  load() {
    return this.loading ||= Promise.all([fetch(`${this.base}/vault.json`).then((r) => r.ok ? r.json() : null), fetch(`${this.base}/vault.fpa`).then((r) => r.ok ? r.arrayBuffer() : null)]).then(([j, b]) => {
      this.clips = j?.clips || null; if (!b) return; this.data = new FPAData(b); this.P = new Float32Array(this.data.nb * 3); this.Q = new Float32Array(this.data.nb * 4);
    }).catch((e) => console.warn('vault animation unavailable', e));
  }
  // T: vault.js 的 Traversal。pitch: 视角俯仰 (手要留在台面上, 不跟着抬头低头走)。返回权重
  apply(anim, T, pitch = 0) {
    const c = T?.v.hands && this.data?.clips[T.clip], d = anim?.d; if (!c || !d) return 0;
    const s = T.t * T.dur, w = smooth(s / 0.14) * smooth((T.exit * T.dur - s) / 0.2); if (w <= 1e-3) return 0;
    if (this.mapFor !== d) { this.map = this.data.bones.map((b) => d.index[b] ?? -1); this.rest = d.bones.map((b, i) => /^Base_Human|^Camera|^camera_anim/.test(b) ? -1 : i).filter((i) => i >= 0); this.palm = d.index.Base_HumanRPalm ?? -1; this.mapFor = d; }
    const { P: hp, Q: hq } = this, P = anim.P, Q = anim.Q, b = 1 - w; this.data.sample(c, T.t * c.dur, false, hp, hq);
    // 绕右轴 (+Z) 转 −pitch
    const cs = Math.cos(-pitch), sn = Math.sin(-pitch), hs = Math.sin(-pitch / 2), hc = Math.cos(-pitch / 2), j0 = this.palm, old = j0 < 0 ? null : [P[j0 * 3], P[j0 * 3 + 1], P[j0 * 3 + 2], Q[j0 * 4], Q[j0 * 4 + 1], Q[j0 * 4 + 2], Q[j0 * 4 + 3]];
    const mix = (j, x, y, z, qx, qy, qz, qw) => {
      P[j * 3] = P[j * 3] * b + x * w; P[j * 3 + 1] = P[j * 3 + 1] * b + y * w; P[j * 3 + 2] = P[j * 3 + 2] * b + z * w;
      const f = Q[j * 4] * qx + Q[j * 4 + 1] * qy + Q[j * 4 + 2] * qz + Q[j * 4 + 3] * qw < 0 ? -w : w, a0 = Q[j * 4] * b + qx * f, a1 = Q[j * 4 + 1] * b + qy * f, a2 = Q[j * 4 + 2] * b + qz * f, a3 = Q[j * 4 + 3] * b + qw * f, l = 1 / (Math.hypot(a0, a1, a2, a3) || 1);
      Q[j * 4] = a0 * l; Q[j * 4 + 1] = a1 * l; Q[j * 4 + 2] = a2 * l; Q[j * 4 + 3] = a3 * l;
    };
    let palmMoved = false;
    for (let k = 0; k < this.map.length; k++) {
      const j = this.map[k]; if (j < 0) continue; const x = hp[k * 3], y = hp[k * 3 + 1], X = hq[k * 4], Y = hq[k * 4 + 1], Z = hq[k * 4 + 2], W = hq[k * 4 + 3];
      if (j === j0) palmMoved = true;
      mix(j, x * cs - y * sn, x * sn + y * cs, hp[k * 3 + 2], hc * X - hs * Y, hc * Y + hs * X, hc * Z + hs * W, hc * W - hs * Z);
    }
    if (old && palmMoved) {
      // 右掌已按 w 混合。以实际掌心的前后变换带动整枪，零件逐根再混合会沿弦线错开。
      const [ox, oy, oz, a, e, i, r] = old;
      const nx=P[3*j0], ny=P[3*j0+1], nz=P[3*j0+2], A=Q[4*j0], E=Q[4*j0+1], I=Q[4*j0+2], R=Q[4*j0+3];
      const dx = -R * a + A * r - E * i + I * e, dy = -R * e + A * i + E * r - I * a, dz = -R * i - A * e + E * a + I * r, dw = R * r + A * a + E * e + I * i;
      for (const j of this.rest) {
        const vx = P[j * 3] - ox, vy = P[j * 3 + 1] - oy, vz = P[j * 3 + 2] - oz, tx = 2 * (dy * vz - dz * vy), ty = 2 * (dz * vx - dx * vz), tz = 2 * (dx * vy - dy * vx), X = Q[j * 4], Y = Q[j * 4 + 1], Z = Q[j * 4 + 2], W = Q[j * 4 + 3];
        P[j*3]   = nx + vx + dw * tx + dy * tz - dz * ty;
        P[j*3+1] = ny + vy + dw * ty + dz * tx - dx * tz;
        P[j*3+2] = nz + vz + dw * tz + dx * ty - dy * tx;
        Q[j*4]   = dw * X + dx * W + dy * Z - dz * Y;
        Q[j*4+1] = dw * Y - dx * Z + dy * W + dz * X;
        Q[j*4+2] = dw * Z + dx * Y - dy * X + dz * W;
        Q[j*4+3] = dw * W - dx * X - dy * Y - dz * Z;
      }
    }
    return w;
  }
}
