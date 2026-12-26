// fpanim.js - 原版第一人称手臂 + 枪动作 (FPA1, tools/export_fpanim.py) 的加载 / 采样 / 交叉淡化 / 状态机, 以及套到第一人称身体骨骼
// 数据 (REPORT §7): 每把枪 50 骨 (双臂 42 + Camera_animated weapon aim_camera fireport mod_magazine weapon_bolt mod_charge weapon_selector)
//   + 该枪活动部件里在动作中会动的骨骼 (FPParts, tools/export_weapon_parts.py),
//   已是人物 SKB 模型空间 (前 +X 上 +Y 右 +Z, 米), 原点 = 镜头。Character.inner 绕 Y 转 +90° 后模型 +X → 相机 -Z, 所以 fp.root 直接放在 vmCamera 原点。
// 核对结论 (2026-12-19, REPORT §7.1): Camera_animated / Weapon_root 在通用动作 (eft_sprint_* / eft_jump_*) 里和预制体根刚性相连 (整个手臂根在动),
//   原版代码也不按名字引用 Camera_animated, 不用。原版第一人称每帧 (0x67821d4): 基础姿势 (待机/动作) + 冲刺层:
//   eft_sprint_loop 按冲刺相位采样, 左右移动再按 |横移| 混 eft_sprint_left/right, 以 smoothstep(冲刺混合) 叠上去, 冲刺混合 += (目标-当前)·min(5.832·dt,1);
//   有动作 (换弹等) 时不叠冲刺层。sprint_in / sprint_out 原版这里没用 (开头/结尾是 29 把枪共用的「枪口朝上」过渡)。
//   开火动作只动枪机和扳机指 (手臂 <0.5 mm), 后坐仍是程序化; 没有开镜动作: 开镜 = 整个手臂 + 枪平移一个每把枪固定的偏移 × 开镜混合
//   (原版 0x65c3498 在装枪时按待机第 0 帧算好, 武器 tick 0x67821d4 每帧加上; 偏移由 tools/export_fpanim.py 的 aim_info 照原版算进 fpanim.json, 见 FPRig.apply)。
import * as THREE from '../lib/three.module.js';
import { CARRY } from './sprintcarry.js';
import { emptyRoute, m3Semi } from './emptyRoutes.js';
import { m3Modes } from './m3Modes.js';

const PS = 1 / 16384, QS = 1 / 32767;
export const FPA_CFG = {
  fade: 0.2,          // 默认交叉淡化 (秒)
  sprintRate: 5.832,  // 冲刺混合速率 (原版 0x67821d4)
  fireUntil: 0.145,   // 非栓动枪单次开火的最长播放时间；采样完整的归一化动作
};
const smoothstep = (x) => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);

// ---------- 数据 ----------
export class FPAData {
  constructor(buf) {
    const dv = new DataView(buf); if (dv.getUint32(0, true) !== 0x31415046) throw new Error('not FPA1');
    const nb = dv.getUint32(8, true), nc = dv.getUint32(12, true), td = new TextDecoder(); let o = 16;
    const str = () => { const n = dv.getUint8(o); const s = td.decode(new Uint8Array(buf, o + 1, n)); o += 1 + n; return s; };
    this.nb = nb; this.bones = []; for (let i = 0; i < nb; i++) this.bones.push(str());
    this.index = Object.fromEntries(this.bones.map((b, i) => [b, i])); this.clips = {};
    for (let i = 0; i < nc; i++) {
      const name = str(), nf = dv.getUint32(o, true), rate = dv.getFloat32(o + 4, true), off = dv.getUint32(o + 8, true); o += 12;
      this.clips[name] = { name, nf, rate, dur: nf > 1 ? (nf - 1) / rate : 0, data: new Int16Array(buf, off, nf * nb * 7) };
    }
  }
  // 第 t 秒 (loop 取模, 否则夹到首末帧) 的姿势写进 P (nb×3), Q (nb×4); 帧间位置线性、四元数 nlerp (相邻帧已统一半球)
  sample(c, t, loop, P, Q) {
    const nb = this.nb, d = c.data, nf = c.nf; let f = t * c.rate;
    if (loop && nf > 1) { f %= nf - 1; if (f < 0) f += nf - 1; }
    f = Math.max(0, Math.min(nf - 1, f)); const i0 = Math.floor(f), i1 = Math.min(nf - 1, i0 + 1), a = f - i0, b = 1 - a;
    for (let k = 0, o0 = i0 * nb * 7, o1 = i1 * nb * 7; k < nb; k++, o0 += 7, o1 += 7) {
      P[k * 3] = (d[o0] * b + d[o1] * a) * PS; P[k * 3 + 1] = (d[o0 + 1] * b + d[o1 + 1] * a) * PS; P[k * 3 + 2] = (d[o0 + 2] * b + d[o1 + 2] * a) * PS;
      const x = d[o0 + 3] * b + d[o1 + 3] * a, y = d[o0 + 4] * b + d[o1 + 4] * a, z = d[o0 + 5] * b + d[o1 + 5] * a, w = d[o0 + 6] * b + d[o1 + 6] * a;
      // FPA1 输入是 int16 的线性插值，平方和有界。避免每根骨骼调用四参数 hypot。
      const l = 1 / (Math.sqrt(x*x + y*y + z*z + w*w) || 1); Q[k * 4] = x * l; Q[k * 4 + 1] = y * l; Q[k * 4 + 2] = z * l; Q[k * 4 + 3] = w * l;
    }
  }
}

// 按 fpanim.json 懒加载; 枪名 = itemdb 的 model 字段 (= weapons 包网格名)
export class FPAnimLib {
  constructor(base = './assets/fpanim') { this.base = base; this.cache = new Map(); this.done = new Map(); this.idx = null; this.json = null; }
  peek(model) { return this.done.get(model) || null; }   // 已下完的同步取 (切枪时不用等 Promise 回调, 不会闪一帧程序化手臂)
  aim(model) { return this.json?.weapons?.[model]?.aim || null; }   // 开镜偏移 (动作数据下完时索引一定已经到了)
  info(model) { return this.json?.weapons?.[model] || null; }       // {clips, aim, layers (ActionLayers), reload (换弹队列)}
  // PC 离线端 (EFT) 每把枪的状态机路线 (tools/export_offline_fpanim.py → fpanim.json guns[物品 key]): {fam, routes, actions, magHide, prefab, boltCatch…}
  gun(key, mode = 5) { return (key === 'm3' && (mode === 1 ? this.m3Pump : this.m3)) || (key && this.json?.guns?.[key]) || (key==='aa12' && this.json?.guns?.['lite:AA12']) || null; }
  index() { return this.idx || (this.idx = fetch(`${this.base}/fpanim.json`).then(r => r.ok ? r.json() : null).then(j => (this.json = j)).catch(e => { console.warn('fpanim index', e); return null; })); }
  async has(model) { const i = await this.index(); return !!(model && i?.weapons?.[model]); }
  async get(model) {
    if (!model) return null; const i = await this.index(); const w = i?.weapons?.[model]; if (!w) return null;
    if (!this.cache.has(model)) this.cache.set(model, fetch(`${this.base}/${w.file}`).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(async b => {
        const d = new FPAData(b), g = i.guns?.m3;
        // 优先使用本族补齐的原片段；旧资产仍可回退到逐帧核对过的本枪旧库。不改其他枪。
        if (model === g?.fam && !g.actions.fire.steps.length) {
          const own = d.clips.m3s90_sa_fire && d.clips.m3s90_sa_chamber_check ? null : await this.get('M3');
          const actions = { ...g.actions }, routes = { ...g.routes };
          if (d.clips.m3s90_sa_fire || linkClip(d, own, 'fire', 'm3s90_sa_fire', 1)) actions.fire = m3Semi.fire;
          if (d.clips.m3s90_sa_chamber_check || linkClip(d, own, 'check_chamber', 'm3s90_sa_chamber_check', 2)) actions.chamber = m3Semi.chamber;
          for (const [k, r] of Object.entries(m3Semi)) {
            if (/^(malf|repair)/.test(k) && !actions[k]?.steps.length && r.steps.every(s => d.clips[s.n])) actions[k] = r;
          }
          for (const k of ['fresh','last','partial','fresh1','last1','partial1']) if (m3Semi[k].steps.every(s => d.clips[s.n])) routes[k] = m3Semi[k];
          this.m3 = { ...g, actions, routes };
          // All mode-dependent actions (including misfire repair) come from the same controller.
          if (Object.values(m3Modes).every(m => [...Object.values(m.actions), ...Object.values(m.routes)].every(r => r.steps.every(s => d.clips[s.n])))) {
            this.m3 = { ...g, actions: { ...actions, ...m3Modes[5].actions, fire: m3Semi.fire }, routes: m3Modes[5].routes };
            this.m3Pump = { ...g, boltCatch: false, actions: { ...actions, ...m3Modes[1].actions }, routes: m3Modes[1].routes };
          }
        } else if (model === i.guns?.avt40?.fam && !d.clips.avt40_charge_0) {
          linkClip(d, await this.get('AVT40'), 'reload_charge_0', 'avt40_charge_0', 1.6333);
        }
        this.done.set(model, d); return d;
      }).catch(e => { console.warn('fpanim', model, e); this.cache.delete(model); return null; }));
    return this.cache.get(model);
  }
}

// analysis/offline_fpanim/lite_verify.json: M3 与 AVT40 本枪旧片段的掌/枪位置差 ≤ 0.002 mm。
// FPA 存模型空间姿势，不能直接拼不同骨架的帧。按同名骨重排；旧版没有的挂点和不同的瞄准/枪口点
// 保持本版相对 weapon 的绑定，不把缺骨的占位坐标带入新骨架。只在首次加载对应动作族时执行。
function linkClip(dst, src, from, name, duration) {
  const c = src?.clips[from];
  if (!c || Math.abs(c.dur - duration) > 1e-3 || !dst.clips.idle_armed) return false;
  const data = new Int16Array(c.nf * dst.nb * 7), rest = dst.clips.idle_armed.data;
  const read = (a, i) => ({ p:new THREE.Vector3().fromArray(a,i).multiplyScalar(PS),
    q:new THREE.Quaternion().fromArray(a,i+3).normalize() });
  const base = read(rest, dst.index.weapon*7), spare = tf();
  for (let i=0; i<dst.nb; i++) {
    const bone=dst.bones[i], k=src.index[bone];
    const rigid = k == null || bone === 'aim_camera' || bone === 'fireport';
    const local = rigid && tfRel(base,read(rest,i*7),tf());
    for (let f=0; f<c.nf; f++) {
      const o=(f*dst.nb+i)*7, a=f*src.nb*7;
      if (!rigid) data.set(c.data.subarray(a+k*7,a+k*7+7),o);
      else if (bone==='camera_anim') data.set(rest.subarray(i*7,i*7+7),o);
      else {
        tfMul(read(c.data,a+src.index.weapon*7),local,spare);
        const {p,q}=spare;
        data.set([p.x/PS,p.y/PS,p.z/PS,q.x/QS,q.y/QS,q.z/QS,q.w/QS].map(Math.round),o);
      }
    }
  }
  dst.clips[name] = { ...c, name, data }; return true;
}

export function blendInto(P, Q, P2, Q2, w) {
  if (w >= 1) { P.set(P2); Q.set(Q2); return; } if (w <= 0) return; const u = 1 - w;
  for (let i = 0; i < P.length; i++) P[i] = P[i] * u + P2[i] * w;
  for (let k = 0; k < Q.length; k += 4) {
    const s = Q[k] * Q2[k] + Q[k + 1] * Q2[k + 1] + Q[k + 2] * Q2[k + 2] + Q[k + 3] * Q2[k + 3] < 0 ? -w : w;
    const x = Q[k] * u + Q2[k] * s, y = Q[k + 1] * u + Q2[k + 1] * s, z = Q[k + 2] * u + Q2[k + 2] * s, q = Q[k + 3] * u + Q2[k + 3] * s, l = 1 / (Math.sqrt(x*x + y*y + z*z + q*q) || 1);
    Q[k] = x * l; Q[k + 1] = y * l; Q[k + 2] = z * l; Q[k + 3] = q * l;
  }
}

// ---------- 冲刺姿势的俯仰处理 + 低头手掌 IK (原版 0x651bca8, REPORT §7.1「冲刺低头」) ----------
// 在 UE 动作空间 (镜头为原点, X 前 Y 右 Z 上, 厘米, FAKP 原始四元数) 里照原版逐步算; 用 unicorn 跑原函数生成的
// tools/fixtures/sprint_ik.json 校验 (tools/gen_sprint_ik_fixture.py, test_fpanim.mjs)。
//   1) T = 绕 (−5,−4,−4) cm 转 FRotator(−俯仰) (冲刺姿势不跟镜头俯仰转)。
//   2) 俯仰 ≤ −32° (非副武器): w = smoothstep((−32−俯仰)/40) (≤ −72° 为 1)。两掌距 12→33 cm 时「双手持枪」h 1→0;
//      左掌 −Y 方向的 (俯仰, 偏航) 夹到 (≤18°, ≥ −36·(1−h)), 差值按 0.85·w 球面插值, 绕左掌转 (先于 T)。全部骨骼 ×T。
//   3) 俯仰 ≤ −20° (≤ −45° 满, 非副武器): 右掌前伸 10→25 cm 渐入, 把右掌拉回 x ≤ 26、推到 y ≥ 9; 左掌 (有 2 时) 拉到 y ≤ −13 等, 整体平移;
//      右肩移向 (−18+11hw, 19+2hw, −12hw)、肘部目标 (8hw, 42−4hw, …) 做两骨 IK (0x678e9c8); 最后前臂绕掌按 0.27·w 转向掌心方向 (0x651cc28)。
const D2R = Math.PI / 180, ss01 = (x) => x * x * (3 - 2 * x);
const v3 = () => [0, 0, 0];
const qmul = (a, b, o = [0, 0, 0, 0]) => { const ax = a[0], ay = a[1], az = a[2], aw = a[3], bx = b[0], by = b[1], bz = b[2], bw = b[3];
  o[0] = aw * bx + ax * bw + ay * bz - az * by; o[1] = aw * by - ax * bz + ay * bw + az * bx; o[2] = aw * bz + ax * by - ay * bx + az * bw; o[3] = aw * bw - ax * bx - ay * by - az * bz; return o; };
const qrot = (q, v, o = v3()) => { const x = q[0], y = q[1], z = q[2], w = q[3], tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  o[0] = v[0] + w * tx + (y * tz - z * ty); o[1] = v[1] + w * ty + (z * tx - x * tz); o[2] = v[2] + w * tz + (x * ty - y * tx); return o; };
const qnorm = (q) => { const l = Math.hypot(q[0], q[1], q[2], q[3]); if (l < 1e-8) { q[0] = q[1] = q[2] = 0; q[3] = 1; } else { q[0] /= l; q[1] /= l; q[2] /= l; q[3] /= l; } return q; };
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], len = (a) => Math.sqrt(dot(a, a));
const snorm = (v) => { const s = dot(v, v); if (s === 1) return v; if (s < 1e-8) return [0, 0, 0]; const k = 1 / Math.sqrt(s); return [v[0] * k, v[1] * k, v[2] * k]; };   // FVector::GetSafeNormal
function rotQ(p, y, r) {   // FRotator(俯仰, 偏航, 滚转 度).Quaternion()
  const sp = Math.sin(p * D2R / 2), cp = Math.cos(p * D2R / 2), sy = Math.sin(y * D2R / 2), cy = Math.cos(y * D2R / 2), sr = Math.sin(r * D2R / 2), cr = Math.cos(r * D2R / 2);
  return [cr * sp * sy - sr * cp * cy, -cr * sp * cy - sr * cp * sy, cr * cp * sy - sr * sp * cy, cr * cp * cy + sr * sp * sy];
}
function findBetween(a, b) {   // FQuat::FindBetweenVectors
  const n = Math.sqrt(dot(a, a) * dot(b, b)), w = n + dot(a, b);
  const q = w >= 1e-6 * n ? [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0], w] : Math.abs(a[0]) > Math.abs(a[2]) ? [-a[1], a[0], 0, 0] : [0, -a[2], a[1], 0];
  return qnorm(q);
}
function slerpId(q, t) {   // FQuat::Slerp(Identity, q, t)
  const raw = q[3], c = Math.abs(raw); let s0, s1;
  if (c < 0.9999) { const om = Math.acos(c), inv = 1 / Math.sin(om); s0 = Math.sin((1 - t) * om) * inv; s1 = Math.sin(t * om) * inv; } else { s0 = 1 - t; s1 = t; }
  if (raw < 0) s1 = -s1; return qnorm([s1 * q[0], s1 * q[1], s1 * q[2], s0 + s1 * q[3]]);
}
const ARM_R = ['Base_HumanRCollarbone', 'Base_HumanRUpperarm', 'Base_HumanRForearm1', 'Base_HumanRForearm2', 'Base_HumanRForearm3', 'Base_HumanRPalm'];
// 两骨 IK (0x678e9c8): 根 S 朝目标 T 超出臂长部分整体平移, 肘在 (S→T) 与极点 J 的平面里按余弦定理; 上臂 / 前臂三段按 FindBetween 转
function armIK(p, q, I, S, J, T) {
  const U = p[I[1]], F = p[I[2]], Pa = p[I[5]], L1 = len(sub(F, U)), L2 = len(sub(Pa, F)); if (L1 < 0.01 || L2 < 0.01) return;
  const d = sub(T, S), D = len(d); if (D < 0.01) return;
  const Dc = Math.max(Math.abs(L1 - L2) + 0.001, Math.min(D, (L1 + L2) * 0.999)), dir = [d[0] / D, d[1] / D, d[2] / D];
  const S2 = [S[0] + dir[0] * (D - Dc), S[1] + dir[1] * (D - Dc), S[2] + dir[2] * (D - Dc)];
  let pv = sub(J, S2); { const k = dot(dir, pv); pv = snorm([pv[0] - dir[0] * k, pv[1] - dir[1] * k, pv[2] - dir[2] * k]); }
  if (Math.abs(pv[0]) <= 1e-4 && Math.abs(pv[1]) <= 1e-4 && Math.abs(pv[2]) <= 1e-4) {
    const ax = Math.abs(dir[2]) > Math.abs(dir[0]) && Math.abs(dir[2]) > Math.abs(dir[1]) ? [1, 0, 0] : [0, 0, 1], k = dot(dir, ax);
    pv = snorm([ax[0] - dir[0] * k, ax[1] - dir[1] * k, ax[2] - dir[2] * k]);
  }
  const a = (L1 * L1 - L2 * L2 + Dc * Dc) / (2 * Dc), h = Math.sqrt(Math.max(L1 * L1 - a * a, 0));
  const E = [S2[0] + dir[0] * a + pv[0] * h, S2[1] + dir[1] * a + pv[1] * h, S2[2] + dir[2] * a + pv[2] * h];
  const r2 = findBetween(snorm(sub(Pa, F)), snorm(sub(T, E))), r1 = findBetween(snorm(sub(F, U)), snorm(sub(E, S2))), fN = snorm(sub(T, E)), F0 = F.slice();
  q[I[1]] = qmul(r1, q[I[1]]); p[I[1]] = S2;
  for (const j of [I[2], I[3], I[4]]) { const l = len(sub(F0, p[j])); p[j] = [E[0] + fN[0] * l, E[1] + fN[1] * l, E[2] + fN[2] * l]; q[j] = qmul(r2, q[j]); }
}
// 前臂三段绕掌转 r, 上臂从原位朝新肘部 (保持长度), 锁骨跟着平移 (0x651cc28)
function chainRotate(p, q, I, r, P) {
  const F = p[I[2]], Pa = p[I[5]], U = p[I[1]], F2 = qrot(r, sub(F, Pa)); F2[0] += Pa[0]; F2[1] += Pa[1]; F2[2] += Pa[2];
  const b = sub(U, F), lb = len(b), c = sub(P, F2), cs = dot(c, c);
  const cn = cs === 1 ? c : cs < 1e-8 ? snorm(b) : [c[0] / Math.sqrt(cs), c[1] / Math.sqrt(cs), c[2] / Math.sqrt(cs)];
  const U2 = [F2[0] + cn[0] * lb, F2[1] + cn[1] * lb, F2[2] + cn[2] * lb], C = p[I[0]];
  p[I[0]] = [C[0] + U2[0] - U[0], C[1] + U2[1] - U[1], C[2] + U2[2] - U[2]];
  q[I[1]] = qnorm(qmul(findBetween(sub(F, U), sub(F2, U2)), q[I[1]])); p[I[1]] = U2;
  for (const j of [I[2], I[3], I[4]]) { const t = qrot(r, sub(p[j], Pa)); p[j] = [Pa[0] + t[0], Pa[1] + t[1], Pa[2] + t[2]]; q[j] = qnorm(qmul(r, q[j])); }
}
// UE 空间版 (p: [[x,y,z] 厘米], q: [[x,y,z,w]], ix: 骨骼名 → 下标); 测试直接用
export function sprintPitchIKUE(ix, p, q, pitchDeg, sidearm = false, dbg = null) {
  let pd = pitchDeg % 360; if (pd < 0) pd += 360; if (pd > 180) pd -= 360;
  let Tr = rotQ(-pd, 0, 0), Tt = sub(qrot(Tr, [5, 4, 4]), [5, 4, 4]);
  const w = !sidearm && pd <= -32 ? (pd <= -72 ? 1 : ss01((-32 - pd) / 40)) : 0, L = ix.Base_HumanLPalm, R = ix.Base_HumanRPalm;
  let hands = 0, left = false;
  if (w > 0 && L != null && R != null) {
    const dist = len(sub(p[R], p[L])); hands = 1 - (dist < 12 ? 0 : dist >= 33 ? 1 : ss01((dist - 12) / 21));
    const v = qrot(q[L], [0, 1, 0]), dr = [-v[0], -v[1], -v[2]], pit = Math.atan2(dr[2], Math.hypot(dr[0], dr[1])) / D2R, yaw = Math.atan2(dr[1], dr[0]) / D2R;
    const qo = rotQ(pit, yaw, 0), r = slerpId(qmul(rotQ(Math.min(pit, 18), Math.max(yaw, -36 * (1 - hands)), 0), [-qo[0], -qo[1], -qo[2], qo[3]]), 0.85 * w);
    const Lp = p[L], rl = sub(Lp, qrot(r, Lp)), t = qrot(Tr, rl);   // 先绕左掌转 r, 再 T
    Tt = [t[0] + Tt[0], t[1] + Tt[1], t[2] + Tt[2]]; Tr = qmul(Tr, r); left = true;
  }
  // 游戏内包装给每根骨骼独立的临时槽。qrot/qmul 先读完输入，输出可复用；
  // 独立 UE 接口仍创建结果，不改调用者保留的子数组，也允许输入共享同一骨位。
  const reuse = p === _ikp;
  for (let i = 0; i < p.length; i++) {
    const t = qrot(Tr, p[i], reuse ? p[i] : undefined);
    t[0] += Tt[0]; t[1] += Tt[1]; t[2] += Tt[2]; p[i] = t;
    q[i] = qmul(Tr, q[i], reuse ? q[i] : undefined);
  }
  if (dbg) dbg.afterT = p.map(v => v.slice());
  if (sidearm || pd > -20) return;
  const s8 = pd <= -45 ? 1 : ss01((-20 - pd) / 25), I = ARM_R.map(n => ix[n]); if (I.some(i => i == null)) return;
  const Pa = p[I[5]], k = s8 * (Pa[0] < 10 ? 0 : Pa[0] >= 25 ? 1 : ss01((Pa[0] - 10) / 15));
  let dx = (Pa[0] >= 26 ? 26 - Pa[0] : 0) * k, dy = (Pa[1] <= 9 ? 9 - Pa[1] : 0) * k, dz = 0;
  if (left) {
    const Ly = dy + p[L][1], Lz = dz + p[L][2], a = Math.min(-13 - Ly, 0), b = 0.8 * (-3 - Ly), c = 0.8 * (4 - Lz);
    dy += w * (a + hands * (b - a)); dz += w * hands * c;
  }
  for (let i = 0; i < p.length; i++) { const v = p[i]; v[0] += dx; v[1] += dy; v[2] += dz; }
  const hw = hands * w, U = p[I[1]], S = [U[0] + s8 * (-18 + 11 * hw - U[0]), U[1] + s8 * (19 + 2 * hw - U[1]), U[2] + s8 * (-12 * hw - U[2])], C = p[I[0]];
  p[I[0]] = [C[0] + S[0] - U[0], C[1] + S[1] - U[1], C[2] + S[2] - U[2]];
  const F1 = p[I[2]], zt = F1[2] + 18 + hw * (-39 - (F1[2] + 18)), J = [F1[0] + s8 * (8 * hw - F1[0]), F1[1] + s8 * (42 - 4 * hw - F1[1]), F1[2] + s8 * (zt - F1[2])];
  if (dbg) dbg.preIK = { p: p.map(v => v.slice()), S, J, T: p[I[5]].slice() };
  armIK(p, q, I, S, J, p[I[5]].slice());
  if (dbg) dbg.postIK = p.map(v => v.slice());
  if (w > 0) {
    const u = snorm(sub(p[I[5]], p[I[2]])), v = qrot(q[I[5]], [0, 1, 0]), wv = [-v[0], -v[1], -v[2]], kk = dot(u, wv);
    const a = 0.27 * w * (1 - (kk < 0.28 ? 0 : kk >= 0.65 ? 1 : ss01((kk - 0.28) / 0.37)));
    if (dbg) dbg.chain = { kk, a };
    if (a > 0) chainRotate(p, q, I, slerpId(findBetween(u, wv), a), p[I[1]].slice());
  }
}
// PC 离线端: 左手摆到所装配件的 GripPose (EFT HandPoser + 左手 IK; tools/export_offline_fp_parts.py)。动作是同族通用的 (AK 族同一套), 换护木 / 前握把后手掌位置、朝向、手指都由配件定。
// hand = {palm: [p, q], fingers: {Digit11..53: [p, q]}} (weapon 骨骼局部, SKB)。权重: 左掌离待机位置 3 cm 内 (握着枪) = 1, 8 cm 外 (换弹 / 检视时手已离开) = 0;
// 手臂用同一个两骨 IK (肩不动、肘保持在原来的平面), 手指只换局部旋转 (GripPose 的手带缩放, 位置不用)。返回权重。
const ARM_L = ['Base_HumanLCollarbone', 'Base_HumanLUpperarm', 'Base_HumanLForearm1', 'Base_HumanLForearm2', 'Base_HumanLForearm3', 'Base_HumanLPalm'];
const _lh = new WeakMap(), _gripTip = new THREE.Vector3(), _gq = new THREE.Quaternion(), _gv = new THREE.Vector3(), _gw = new THREE.Vector3(), _g1 = new THREE.Quaternion(), _g2 = new THREE.Quaternion(), _g3 = new THREE.Quaternion();
const rdq = (Q, i, q) => q.set(Q[i * 4], Q[i * 4 + 1], Q[i * 4 + 2], Q[i * 4 + 3]), rdp = (P, i, v) => v.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
const wrq = (Q, i, q) => { Q[i * 4] = q.x; Q[i * 4 + 1] = q.y; Q[i * 4 + 2] = q.z; Q[i * 4 + 3] = q.w; }, wrp = (P, i, v) => { P[i * 3] = v.x; P[i * 3 + 1] = v.y; P[i * 3 + 2] = v.z; };
function leftHand(data) {   // 骨骼序号 + 待机左掌在 weapon 局部的位置
  let c = _lh.get(data); if (c) return c; const ix = data.index, I = ARM_L.map(n => ix[n]), w = ix.weapon; c = { I, w, rest: null, f: [], p: I.map(v3), q: I.map(() => [0, 0, 0, 1]) };
  for (let a = 1; a <= 5; a++) for (let b = 1; b <= 3; b++) { const i = ix[`Base_HumanLDigit${a}${b}`]; if (i !== undefined) c.f.push({ i, lp: new THREE.Vector3(), lq: new THREE.Quaternion(), name: `Digit${a}${b}`, par: b === 1 ? I[5] : ix[`Base_HumanLDigit${a}${b - 1}`], pn: b === 1 ? null : `Digit${a}${b - 1}` }); }
  if (w !== undefined && !I.some(i => i === undefined) && data.clips.idle_armed) { const P = new Float32Array(data.nb * 3), Q = new Float32Array(data.nb * 4); data.sample(data.clips.idle_armed, 0, false, P, Q); c.rest = rdp(P, I[5], new THREE.Vector3()).sub(rdp(P, w, _gw)).applyQuaternion(rdq(Q, w, _gq).invert()); }
  _lh.set(data, c); return c;
}
export function leftHandRetarget(data, P, Q, hand) {
  const c = leftHand(data), I = c.I, w = c.w, pa = I[5]; if (!hand?.palm || !c.rest) return 0;
  rdq(Q, w, _gq); const d = rdp(P, pa, _gv).sub(rdp(P, w, _gw)).applyQuaternion(_g1.copy(_gq).invert()).distanceTo(c.rest);
  const k = d <= 0.03 ? 1 : d >= 0.08 ? 0 : 1 - smoothstep((d - 0.03) / 0.05); if (k <= 0) return 0;
  const T = hand.palm, t = _gripTip.set(T[0], T[1], T[2]).applyQuaternion(_gq).add(_gw), from = rdp(P, pa, _gv); t.lerpVectors(from, t, k);
  // 手指先记下相对父骨骼的局部变换 (掌还没动)
  for (const f of c.f) {
    const pq = rdq(Q, f.par, _g2).invert();
    f.lq.copy(pq).multiply(rdq(Q, f.i, _g1));
    rdp(P, f.i, f.lp).sub(rdp(P, f.par, _gv)).applyQuaternion(pq);
  }
  const { p, q } = c;
  for (let j = 0; j < I.length; j++) {
    const i = I[j], v = p[j];
    v[0] = P[i * 3] * 100; v[1] = P[i * 3 + 1] * 100; v[2] = P[i * 3 + 2] * 100;
    rdq(Q, i, _g1).toArray(q[j]);
  }
  armIK(p, q, [0, 1, 2, 3, 4, 5], p[1].slice(), p[2].slice(), [t.x * 100, t.y * 100, t.z * 100]);   // 用原来的掌长算, 再把掌放到 t
  for (let j = 1; j <= 4; j++) { const i = I[j]; P[i * 3] = p[j][0] / 100; P[i * 3 + 1] = p[j][1] / 100; P[i * 3 + 2] = p[j][2] / 100; Q[i * 4] = q[j][0]; Q[i * 4 + 1] = q[j][1]; Q[i * 4 + 2] = q[j][2]; Q[i * 4 + 3] = q[j][3]; }
  _g2.set(T[3], T[4], T[5], T[6]).premultiply(_gq); wrq(Q, pa, rdq(Q, pa, _g1).slerp(_g2, k)); wrp(P, pa, t);
  for (const f of c.f) {
    const { lp, lq } = f;
    const g = hand.fingers?.[f.name], gp = f.pn ? hand.fingers?.[f.pn] : T;
    if (g && gp) lq.slerp(_g2.set(gp[3], gp[4], gp[5], gp[6]).invert().multiply(_g3.set(g[3], g[4], g[5], g[6])), k);
    rdq(Q, f.par, _g1); wrp(P, f.i, lp.applyQuaternion(_g1).add(rdp(P, f.par, _gv))); wrq(Q, f.i, _g2.copy(_g1).multiply(lq));
  }
  return k;
}
// SKB 模型空间 (P 米 (x 前, y 上, z 右), Q) ↔ UE: p = (x, z, y)·100, q = (−qx, −qz, −qy, qw)
const _ikp = [], _ikq = [];
export function sprintPitchIK(ix, P, Q, pitchRad, sidearm = false) {
  const n = P.length / 3; _ikp.length = _ikq.length = n;
  for (let i = 0; i < n; i++) {
    const p = _ikp[i] ||= v3(), q = _ikq[i] ||= [0, 0, 0, 1];
    p[0] = P[i * 3] * 100; p[1] = P[i * 3 + 2] * 100; p[2] = P[i * 3 + 1] * 100;
    q[0] = -Q[i * 4]; q[1] = -Q[i * 4 + 2]; q[2] = -Q[i * 4 + 1]; q[3] = Q[i * 4 + 3];
  }
  sprintPitchIKUE(ix, _ikp, _ikq, pitchRad / D2R, sidearm);
  const kc = ix.camera_anim;   // 动画镜头通道是给世界镜头的转动, 不是手臂骨骼: 跟着转会把视角的俯仰抵消掉 (冲刺时抬头 / 低头画面不动、歪斜)
  for (let i = 0; i < n; i++) { if (i === kc) continue; const p = _ikp[i], q = _ikq[i]; P[i * 3] = p[0] / 100; P[i * 3 + 1] = p[2] / 100; P[i * 3 + 2] = p[1] / 100; Q[i * 4] = -q[0]; Q[i * 4 + 1] = -q[2]; Q[i * 4 + 2] = -q[1]; Q[i * 4 + 3] = q[3]; }
}

const _w0p = new THREE.Vector3(), _w1p = new THREE.Vector3(), _cp = new THREE.Vector3(), _cv = new THREE.Vector3(), _w0q = new THREE.Quaternion(), _w1q = new THREE.Quaternion(), _cq = new THREE.Quaternion(), _cr = new THREE.Quaternion();
const boneAt = (P, Q, k, p, q) => { p.fromArray(P, k * 3); q.fromArray(Q, k * 4); };
// ---------- 播放 + 状态机 ----------
// 轨道叠加式交叉淡化: 新轨道权重 0→1 (fade 秒), 满了就丢掉更早的轨道; 所有轨道的时间都在走。
// 基础姿态 (loco): idle 待机 / air 起跳→下落 / land 落地; 冲刺是叠在上面的一层 (sprintW)。
// 动作 (act): 换弹 / 切枪 / 开火 / 检视…… 一串动作依次播, 期间不响应姿态变化; soft 的 (开火) 遇到起跳就让路, cancel 的 (检视) 遇到冲刺/跳/开火/开镜就取消; 再加 run = 冲刺和起跳不打断 (离线端持枪操作里没有一处看冲刺 / 起跳)。
// 边冲刺边换弹 / 检查 (carry): 双手照常做动作, 不叠冲刺姿势, 枪根按 35% 跟着身体走 (sprintcarry.js)。
// Model-space lerps cut the chord across a rotating grip. Keep exactly the
// original weapon, camera, phase and translation tracks. Blend the two palm
// frames and their digits in weapon space, then solve the elbows to the palms.
const ga=new THREE.Quaternion(),gb=new THREE.Quaternion(),gm=new THREE.Quaternion();
const pa=new THREE.Vector3(),pb=new THREE.Vector3(),pm=new THREE.Vector3(),pv=new THREE.Vector3(),pt=new THREE.Vector3();
const qa=new THREE.Quaternion(),qb=new THREE.Quaternion();
function weaponParts(a){
  return a.graspParts ??= a.d.bones.flatMap((n,i)=>n.startsWith('Base_Human') ||
    /^(weapon|aim_camera|fireport|Camera_animated|camera_anim|lhand_helper)$/.test(n) ? [] : [i]);
}
// 跳起和着地期间，模型空间的相邻帧插值会让长枪、弹链等配件在转动时缩进。
// 只对移动底层复用本枪待机的局部装配。进出动作前就处理，换弹、拉栓等轨道仍可独立混合。
function sampleTrack(a,tr,P,Q){
  const d=a.d, w=d.index.weapon;
  d.sample(tr.c,tr.t,tr.loop,P,Q);
  if(!a.graspBlend || w==null || !/^(jump_(idle|move|sprint)|fall_loop|land_idle|patrol(_in|_out)?)$/.test(tr.name) || !d.clips.idle_armed)return;
  if(!a.restParts){
    const pos=new Float32Array(P.length), rot=new Float32Array(Q.length);
    d.sample(d.clips.idle_armed,0,false,pos,rot);
    rdp(pos,w,pa);rdq(rot,w,ga).normalize().invert();
    a.restParts=weaponParts(a).map(i=>({
      i,p:rdp(pos,i,new THREE.Vector3()).sub(pa).applyQuaternion(ga),
      q:rdq(rot,i,new THREE.Quaternion()).premultiply(ga).normalize()
    }));
  }
  rdp(P,w,pa);rdq(Q,w,ga).normalize();
  for(const {i,p,q} of a.restParts){
    wrp(P,i,pv.copy(p).applyQuaternion(ga).add(pa));
    wrq(Q,i,qa.multiplyQuaternions(ga,q));
  }
}
function blendGrasp(a,P,Q,B,R,t,sprint=false){
  const ix=a.d.index,w=ix.weapon;
  if(!a.graspBlend||w==null||t<=0||(!sprint&&t>=1))return blendInto(P,Q,B,R,t);
  if(!a.graspBones){
    a.graspBones=[ARM_L,ARM_R].map((arm,k)=>{
      const I=arm.map(n=>ix[n]),bones=[I[5]];
      if(I.some(i=>i==null))return null;
      for(let i=1;i<=5;i++)for(let j=1;j<=3;j++){
        const n=ix['Base_Human'+(k?'R':'L')+'Digit'+i+j];if(n!=null)bones.push(n);
      }
      return {I,bones,p:I.map(()=>[0,0,0]),q:I.map(()=>[0,0,0,1])};
    });
    // 枪身和配件必须使用同一套枪根空间。只列枪机、弹匣等少数骨名会漏掉
    // MP5 的 mod_reciever / mod_charge，冲刺过渡时机匣就和枪机分离。
    // 双臂由下方 IK 处理，镜头、瞄线、枪口和枪根继续走原始轨道。
    weaponParts(a);
    a.fromP=P.slice();a.fromQ=Q.slice();
  }
  const A=a.fromP,H=a.fromQ;A.set(P);H.set(Q);
  blendInto(P,Q,B,R,t);
  rdp(A,w,pa);rdp(B,w,pb);rdp(P,w,pm);
  rdq(Q,w,gm).normalize();
  ga.copy(gm).multiply(rdq(H,w,qa).normalize().invert());
  gb.copy(gm).multiply(rdq(R,w,qa).normalize().invert());
  const relative=i=>{
      rdp(A,i,pv).sub(pa).applyQuaternion(ga);
      rdp(B,i,pt).sub(pb).applyQuaternion(gb);
      wrp(P,i,pv.lerp(pt,t).add(pm));
      rdq(H,i,qa).premultiply(ga);rdq(R,i,qb).premultiply(gb);
      wrq(Q,i,qa.slerp(qb,t).normalize());
  };
  // 冲刺只改变持枪姿势。直接搬运原动作中的零件，避开冲刺帧间采样、
  // 斜跑混合造成的弦差，也保留换弹中的弹匣和卡壳时的枪机位置。
  for(const i of a.graspParts){
    if(!sprint){relative(i);continue;}
    wrp(P,i,rdp(A,i,pv).sub(pa).applyQuaternion(ga).add(pm));
    wrq(Q,i,rdq(H,i,qa).premultiply(ga).normalize());
  }
  for(const hand of a.graspBones){
    if(!hand)continue;
    const {I,bones,p,q}=hand;
    for(const i of bones)relative(i);
    for(let j=0;j<I.length;j++){rdp(P,I[j],pv).toArray(p[j]);rdq(Q,I[j],qa).toArray(q[j]);}
    armIK(p,q,[0,1,2,3,4,5],p[1].slice(),p[2].slice(),p[5].slice());
    for(let j=1;j<=4;j++){P.set(p[j],I[j]*3);Q.set(q[j],I[j]*4);}
  }
}

export class FPAnimator {
  constructor(data, cfg = FPA_CFG) {
    this.d = data; this.cfg = cfg; const nb = data.nb;
    this.P = new Float32Array(nb * 3); this.Q = new Float32Array(nb * 4); this.tP = new Float32Array(nb * 3); this.tQ = new Float32Array(nb * 4);
    this.sP = new Float32Array(nb * 3); this.sQ = new Float32Array(nb * 4);
    this.tracks = []; this.act = null; this.loco = 'idle'; this.sub = null; this.sprintK = 0; this.sprintMask = 1; this.sprintW = 0; this.carry = false; this.carryW = 0;
    this.play('idle_armed', { loop: true, fade: 0 }); this.evaluate();
  }
  has(n) { return !!this.d.clips[n] || !!this.alias?.[n]; }
  dur(n) { const a = this.alias?.[n]; return a ? a.secs : this.d.clips[n]?.dur || 0; }
  // PC 离线端的枪: 原来按 Lite 动作名调用的操作 (切枪 / 检视 / 查弹 / 查膛 / 切模式 / 开火 / 空枪 / 拉栓) 换成 EFT 状态机路线
  // (tools/export_offline_fpanim.py 模拟 Animator 得到的状态序列: 片段 + 速度 + 起点 + 退出时刻 + 过渡时长)
  // 故障时待机换成 EFT 故障状态的姿势 (卡壳 / 供弹失败时枪机不在位); null = 正常待机
  setIdle(clip, fade = 0.2) { this.idleClip = clip || null; if (!this.act && this.loco === 'idle') this.toLoco('idle', fade); }
  // 先选本枪/本匣的路线，只有同型号存在明确状态分支才换片段。
  operationStep(base,selected) {
    const steps=this.alias?.[base]?.steps,clip=this.d.clips[selected];
    if(base===selected||!clip||steps?.length!==1||!steps[0].snd?.length||this.alias?.[selected])return selected;
    const source=this.d.clips[steps[0].name];
    if(!(source?.dur>0))return selected;
    // Keep this weapon's cues on a matching alternate. Never write into index data.
    const snd=steps[0].snd.map(([t,...rest])=>[t*clip.dur/source.dur,...rest]);
    return {name:selected,snd};
  }
  operationClip(op,empty,folded,spec) {
    const clips=this.d.clips,route=this.alias?.[op]?.steps;
    if(op==='look'&&folded&&clips.look_folded)return 'look_folded';
    if(route?.length>1)return op;
    if(spec?.caught&&/^firemode_[01]$/.test(op)&&clips[op+'_catch'])return op+'_catch';
    if(op==='look'&&spec?.fore&&clips.look_foregrip)return 'look_foregrip';
    if(op==='check_0'){
      const fab=(route?.[0]?.name||op)+'_fab';
      if(spec?.fab&&clips[fab])return fab;
      if(empty&&spec?.caught&&clips.check_catch)return 'check_catch';
    }
    if(op==='check_chamber'){
      if(empty&&spec?.caught){
        if(clips.check_chamber_catch)return 'check_chamber_catch';
        if(clips.chamber_check_catch)return 'chamber_check_catch';
      }
      if(spec?.noMag&&clips.check_chamber_nomag)return 'check_chamber_nomag';
      if(spec?.optic&&clips.check_chamber_sight)return 'check_chamber_sight';
      if(spec?.receiver&&!spec.irons&&!spec.optic&&clips.check_chamber_no_sight)return 'check_chamber_no_sight';
    }
    if(!empty)return op;
    const n=route?.[0]?.name||op;
    if(op==='check_chamber'){
      if(n==='check_chamber_1'&&clips.check_chamber_empty_pg)return 'check_chamber_empty_pg';
      if(clips.check_chamber_empty)return 'check_chamber_empty';
      if(n==='mag_check'&&this.gun?.mode==='OnlyBarrel'&&clips.check_empty)return 'check_empty';
    }
    if(op==='check_0'){
      const match=/^check_(\d+)$/.exec(n);
      if(match){
        if(clips[n+'_empty'])return n+'_empty';
        if(clips['check_empty_'+match[1]])return 'check_empty_'+match[1];
      }
      if(clips.check_empty&&/^mag_check/.test(n))return 'check_empty';
    }
    return op;
  }
  setRoutes(gun) {
    const A = gun?.actions; this.alias = {}; this.gun = gun || null; if (!A) return;
    const map = { switch_hands_in: 'draw', draw_arm:'drawArm', switch_hands_out: 'holster', look: 'look', check_0: 'check', check_chamber: 'chamber', firemode_0: 'firemode0', firemode_1: 'firemode1', fire_dry: 'dry',
      jam_look: 'jamLook', malf1: 'malf1', malf2: 'malf2', malf3: 'malf3', malf4: 'malf4', malf5: 'malf5', repair1: 'repair1', repair2: 'repair2', repair3: 'repair3', repair4: 'repair4', repair5: 'repair5' };
    for (const [n, k] of Object.entries(map)) { const r = A[k]; if (r?.steps?.length && r.steps.every(s => this.d.clips[s.n])) this.alias[n] = { steps: r.steps.map(routeStep), secs: r.secs, exit: r.exit }; }
    const f = A.fire?.steps;
    if (f?.length && this.d.clips[f[0].n]) {
      this.fireClip = f[0].n; this.fireSpeed = f[0].sp;
      if (!this.d.clips.fire) this.alias.fire = { steps: [routeStep(f[0])], secs: (f[0].until - f[0].at) / (f[0].sp || 1) };
      // 栓动 / 泵动: EFT 的 FIRE 状态后接拉栓状态 (同一条路线), 原来调用 rechamber 的地方用后半段
      if (f.length > 1 && f.slice(1).every(s => this.d.clips[s.n])) { const rest = f.slice(1).map(routeStep); this.alias.rechamber = { steps: rest, secs: rest.reduce((a, s) => a + (s.until - (s.at || 0)) / (s.speed || 1), 0) }; }
    }
  }
  get cur() { return this.tracks[this.tracks.length - 1]; }
  get busy() { return !!this.act && !this.act.soft && !this.act.aim; }   // 换弹/切枪/检视: 不能开镜
  get curAct() {
    const A = this.act; if (!A || !A.track) return null;
    const step = A.seq[A.i], cur = { name: step.name, t: A.track.t, dur: A.track.c.dur, tag: A.tag };
    if (step.beforeMag) cur.beforeMag = true;
    return cur;
  }
  get state() { return this.act ? 'act:' + this.act.seq[this.act.i].name : this.loco + (this.sub ? ':' + this.sub : ''); }
  play(name, o = {}) {
    const c = this.d.clips[name]; if (!c) return null; const fade = o.fade ?? this.cfg.fade;
    const tr = { c, name, t: o.at || 0, speed: o.speed ?? 1, loop: !!o.loop, w: fade > 0 ? 0 : 1, fade };
    if (tr.w >= 1) this.tracks.length = 0; this.tracks.push(tr);
    if (this.tracks.length > 5) this.tracks.splice(0, this.tracks.length - 5);
    return tr;
  }
  advance(dt) {
    const T = this.tracks; for (const tr of T) { tr.t += dt * tr.speed; if (tr.w < 1) tr.w = Math.min(1, tr.w + dt / Math.max(1e-3, tr.fade)); }
    for (let i = T.length - 1; i > 0; i--) if (T[i].w >= 1) { T.splice(0, i); break; }
  }
  evaluate() {
    const T = this.tracks; if (!T.length) return;
    sampleTrack(this,T[0],this.P,this.Q);
    for (let i = 1; i < T.length; i++) { sampleTrack(this,T[i],this.tP,this.tQ); blendGrasp(this,this.P, this.Q, this.tP, this.tQ, T[i].w); }
  }
  // ---- 动作 ----
  // seq: 动作名或 {name, at, until, fade}; 返回总时长 (秒)。o: {onDone, soft, cancel, run(冲刺 / 起跳不打断), aim(开镜时也能播), speed(整串快慢), fade(进入), exit(结束后淡回姿态)}
  action(seq, o = {}) {
    // 别名 (EFT 路线) 展开: 字符串 → 整条路线; 对象 {name, until…} → 路线第一步 (覆盖给定的字段)
    let exit = null; const ex = [];
    for (const x of seq.filter(Boolean)) {
      // 字符串 (raid 的操作名: look / check_0 / switch_hands_in …) 优先走 EFT 路线 (按弹匣编号选分支、带速度与退出时刻); 对象 (路线自身的步骤) 只在没有同名片段时才展开
      const n = typeof x === 'string' ? x : x.name, a = (typeof x === 'string' || !this.d.clips[n]) && this.alias?.[n];
      if (!a) { ex.push(typeof x === 'string' ? { name: x } : x); continue; }
      if (typeof x === 'string') { ex.push(...a.steps); if (a.exit != null) exit = a.exit; }
      else ex.push({ ...a.steps[0], ...x, name: a.steps[0].name });
    }
    let steps = ex.filter(x => this.d.clips[x.name]); if (o.speed && o.speed !== 1) steps = steps.map(x => ({ ...x, speed: (x.speed || 1) * o.speed }));   // 路线的步骤是共用的, 调速要用副本
    if (!steps.length) { o.onDone?.(); return 0; }
    const prev = this.act; if (prev && prev.onCancel) prev.onCancel();
    this.act = { seq: steps, i: 0, onDone: o.onDone, onCancel: o.onCancel, soft: !!o.soft, cancel: !!o.cancel, run: !!o.run, aim: !!o.aim, fade: o.fade ?? 0.15, exit: o.exit ?? exit ?? 0.2, tag: o.tag || null };
    this.step(true);
    return steps.reduce((a, x) => a + ((x.until ?? this.dur(x.name)) - (x.at || 0)) / (x.speed || 1), 0);
  }
  // 每一步: 片段从 at 起以 speed 播到 until (片段秒, 循环状态可超过时长), fade = 进入这一步的过渡 (EFT 路线自带; 没给时第一步 A.fade, 其余 0.08)
  step(first) { const A = this.act, x = A.seq[A.i]; A.track = this.play(x.name, { at: x.at || 0, fade: x.fade ?? (first ? A.fade : 0.08), speed: x.speed ?? 1, loop: !!x.loop }); A.end = x.until ?? A.track.c.dur; }
  stopAction(fade = 0.2, s) { const A = this.act; if (!A) return; this.act = null; A.onCancel?.(); this.toLoco(this.want(s), fade, s); }
  // Some one-second clips only start moving the slide 40% of the way in.
  // Fit the whole stroke into a firing cycle; leave at least one visible frame
  // near peak travel at a 20 Hz simulation rate.
  fire(rpm=600) {
    if ((this.act && !this.act.soft) || (this.loco!=='idle' && this.loco!=='land')) return;
    if (this.gun?.actions?.fire === m3Semi.fire) {
      this.action(m3Semi.fire.steps.map(routeStep), {soft:true, exit:m3Semi.fire.exit}); return;
    }
    const clip=this.fireClip||'fire', duration=this.d.clips[clip]?.dur||0;
    if(!duration)return;
    const cycle=Math.max(.09,Math.min(this.cfg.fireUntil,60/Math.max(1,rpm)));
    this.action([{name:clip}],{soft:true,fade:.018,exit:.05});
    this.act.track.speed=duration/cycle;
  }
  get canPatrol() { return !!(this.d.clips.patrol_in&&this.d.clips.patrol&&this.d.clips.patrol_out); }
  togglePatrol() {
    if(!this.canPatrol||this.act||this.loco!=='idle'||this.idleClip&&!this.patrol)return false;
    this.patrol=!this.patrol;
    this.idleClip=this.patrol?'patrol':null;
    this.action([this.patrol?'patrol_in':'patrol_out'],{soft:true,tag:'patrol',fade:.08,exit:.08});
    return true;
  }
  endPatrol(s) {
    if(!this.patrol&&this.act?.tag!=='patrol')return;
    this.patrol=false;
    if(this.idleClip==='patrol')this.idleClip=null;
    if(this.act?.tag==='patrol')this.stopAction(.12,s);
    else if(!this.act&&this.loco==='idle')this.toLoco('idle',.12,s);
  }
  fireDry(disarmed=false,caught=false) { if (this.act) return; if (this.loco !== 'idle') return;
    const clip=caught&&this.has('fire_catch')?'fire_catch':disarmed&&this.has('fire_dry_disarmed')?'fire_dry_disarmed':'fire_dry';
    this.action([clip], { soft: true, fade: 0.04, exit: 0.1 }); }
  // ---- 基础姿态 (idle 待机 / air 起跳→下落 / land 落地); 冲刺是叠加层, 见 update ----
  want(s) { return !s || s.grounded ? 'idle' : 'air'; }
  toLoco(state, fade, s) {
    this.loco = state; this.sub = null;
    if (state === 'idle') this.play(this.idleClip && this.d.clips[this.idleClip] ? this.idleClip : 'idle_armed', { loop: true, fade });
    else if (state === 'air') {
      const n = s?.jumpKind; if (n && this.play(this.has(n) ? n : 'jump_idle', { fade })) this.sub = 'jump'; else { this.play('fall_loop', { loop: true, fade }); this.sub = 'fall'; }
    }
    else if (state === 'land') { if (!this.play('land_idle', { fade })) return this.toLoco('idle', 0.2, s); }
  }
  // s: {grounded (原地起跳预备期间 = false), sprint, strafe (-1..1, 负 = 左), phase (冲刺相位 0..1, = 步态相位), jumpKind ('jump_idle'|'jump_move'|'jump_sprint'), cancel (开火/开镜等打断检视)}
  update(dt, s) {
    if(s.sprint||!s.grounded||s.cancel||s.interact||this.act&&this.act.tag!=='patrol')this.endPatrol(s);
    const C = this.cfg, want = this.want(s), A = this.act;
    if (this.passed) this.passed.length = 0;
    if (A) {
      if (A.cancel && (s.cancel || !A.run && (want !== 'idle' || s.sprint))) { this.advance(dt); this.stopAction(0.2, s); }
      else if (A.soft && want !== 'idle') { this.advance(dt); this.act = null; this.toLoco(want, 0.15, s); }
      else {
        // 按真实秒切分这一帧。各轨道（包括淡出的旧片段）分别按自己的速度走，淡入按真实时间走。
        let left = dt;
        for (;;) {
          const toEnd = A.track.speed > 0 ? Math.max(0, (A.end - A.track.t) / A.track.speed) : Infinity;
          if (toEnd > left + 1e-8) { this.advance(left); break; }
          this.advance(Math.min(left, toEnd)); left = Math.max(0, left - toEnd);
          // 一帧内开始又结束的段，帧末 animCues 看不到，暂存到这帧结算。换弹已有独立声音队列。
          if (A.tag !== 'reload' && this.cued !== A.track && A.seq[A.i].snd?.length)
            (this.passed ||= []).push({ track:A.track, seq:A.seq, i:A.i, end:A.end, exit:A.exit });
          if (++A.i >= A.seq.length) { this.act = null; this.toLoco(want, A.exit, s); this.advance(left); A.onDone?.(); break; }
          this.step(false);
        }
      }
    } else {
      this.advance(dt);
      const L = this.loco, cur = this.cur;
      if (L === 'idle') { if (want === 'air') this.toLoco('air', 0.1, s); }
      else if (L === 'air') {
        if (want !== 'air') this.toLoco('land', 0.08, s);
        else if (this.sub === 'jump' && cur.t >= cur.c.dur - 0.15) { this.play('fall_loop', { loop: true, fade: 0.15 }); this.sub = 'fall'; }
      }
      else if (L === 'land') { if (want === 'air') this.toLoco('air', 0.1, s); else if (cur.t >= cur.c.dur - 0.1) this.toLoco('idle', 0.2, s); }
    }
    // 冲刺层 (原版): 权重 smoothstep(冲刺混合); 换弹/切枪等动作期间不叠 (0.15 s 淡出; 换弹和检查类照离线端的过渡时长)
    const rate=s?.cancel && !s?.sprint ? 16 : C.sprintRate;
    this.sprintK += ((s?.sprint ? 1 : 0) - this.sprintK) * -Math.expm1(-rate*dt);
    const on = !!this.act && !this.act.soft; if (on) this.carry = this.act.run || this.act.tag === 'reload'; else if (this.sprintMask >= 1) this.carry = false;
    this.sprintMask = on ? Math.max(0, this.sprintMask - dt / (this.carry ? CARRY.enter : 0.15)) : Math.min(1, this.sprintMask + dt / (this.carry ? CARRY.leave : 0.15));
    this.sprintW = smoothstep(this.sprintK) * this.sprintMask; const cw = this.carry ? CARRY.weight * smoothstep(this.sprintK) * (1 - this.sprintMask) : 0, cr = CARRY.weight * dt / 0.15; this.carryW = Math.max(this.carryW - cr, Math.min(this.carryW + cr, cw));   // 中途被切枪顶掉时也不跳
    this.evaluate();
    const sc = this.d.clips.sprint_loop;
    if ((this.sprintW > 1e-3 || this.carryW > 1e-3) && sc) {
      const ph = (s?.phase || 0) % 1; this.d.sample(sc, ph * sc.dur, true, this.sP, this.sQ); const kw = this.d.index.weapon, carry = this.carryW > 1e-3 && kw >= 0; if (carry) boneAt(this.sP, this.sQ, kw, _w0p, _w0q);
      const st = s?.strafe || 0, side = this.d.clips[st < 0 ? 'sprint_left' : 'sprint_right'];
      if (Math.abs(st) > 1e-3 && side) { this.d.sample(side, ph * side.dur, true, this.tP, this.tQ); blendInto(this.sP, this.sQ, this.tP, this.tQ, Math.min(1, Math.abs(st))); }
      // 原版 0x651bca8: 冲刺姿势绕 (−5,−4,−4) cm 转 −镜头俯仰 (保持水平, 平视时枪在视野下方之外、低头才看得到), 低头时手掌 IK (见 sprintPitchIK)
      sprintPitchIK(this.d.index, this.sP, this.sQ, s?.pitch || 0, !!s?.sidearm);
      if (carry) this.carryPose(ph, kw);
      blendGrasp(this,this.P, this.Q, this.sP, this.sQ, this.sprintW, true);
    }
  }
  // 整个动作姿势 (枪 + 双手) 跟着枪根挪: 枪根 = 平时的位置 → 身体带着的位置, 走 carryW。身体带着的位置和冲刺姿势一样, 左右跑要偏、抬头低头要保持水平 (照冲刺姿势里枪骨骼的变化搬过来)
  carryPose(ph, kw) {
    const n = CARRY.pts.length - 1, f = ph * 2 % 1 * n, i = Math.min(n - 1, Math.floor(f)), a = CARRY.pts[i], b = CARRY.pts[i + 1], k = f - i, r = CARRY.root, w = this.carryW;
    _cp.set(a[0], a[1], a[2]).lerp(_cv.set(b[0], b[1], b[2]), k); _cq.set(a[3], a[4], a[5], a[6]).slerp(_cr.set(b[3], b[4], b[5], b[6]), k);
    boneAt(this.sP, this.sQ, kw, _w1p, _w1q); _cr.copy(_w1q).multiply(_w0q.invert()); _cp.sub(_w0p).applyQuaternion(_cr).add(_w1p); _cq.premultiply(_cr);
    _cv.set(r[0], r[1], r[2]); _cr.set(r[3], r[4], r[5], r[6]); _cp.lerp(_cv, 1 - w); _cq.slerp(_cr, 1 - w).multiply(_cr.invert()); _cp.sub(_cv.applyQuaternion(_cq));
    const P = this.P, Q = this.Q, cam = this.d.index.camera_anim;
    for (let j = 0; j < P.length / 3; j++) { if (j === cam) continue; boneAt(P, Q, j, _cv, _cr); _cv.applyQuaternion(_cq).add(_cp).toArray(P, j * 3); _cr.premultiply(_cq).toArray(Q, j * 4); }
  }
}

// 换弹动作序列 (原版动作名, REPORT §7): 弹匣枪 mag_out_0 → mag_in_0 → 空仓再 reload_catch_0 (有空仓挂机) / reload_charge_0 (拉机柄);
// 逐发装填 (栓动/霰弹, 没有 mag_out_0): reload_start → (空仓且有 reload_first: reload_first 先上一发) → mag_in_0 × 剩余发数 → (有 rechamber 且没有 reload_first, 即栓动: rechamber 合枪机)
export function reloadSeq(anim, rounds, empty) {
  if (anim.has('mag_out_0')) return ['mag_out_0', 'mag_in_0', empty ? ['reload_catch_0', 'reload_charge_0'].find(n => anim.has(n)) : null].filter(Boolean);
  if (!anim.has('mag_in_0')) return [];
  const first = empty && anim.has('reload_first'), seq = ['reload_start'];
  if (first) seq.push('reload_first');
  for (let i = first ? 1 : 0; i < rounds; i++) seq.push('mag_in_0');
  if (anim.has('rechamber') && !anim.has('reload_first')) seq.push('rechamber');
  return seq;
}

// EFT 路线的一步 (tools/export_offline_fpanim.py route_of: {n, sp, at, until, fade, loop, cyc, rounds, snd}) → FPAnimator.action 的步骤
export function routeStep(s) { return { name: s.n, speed: s.sp || 1, at: s.at || 0, until: s.until, fade: s.fade, loop: !!s.loop, snd: s.snd, st: s.st }; }

// 弹匣种类决定动作 (tools/export_mag_anims.py): 离线端弹匣模板的 magAnimationIndex = Animator 参数 RelTypeOld / RelTypeNew, 长弹匣、弹鼓的取出 / 装上 / 检查各有一套片段。
// oldMag / newMag = 弹匣模板 id。换弹 = 旧弹匣的取出段 + 新弹匣的装上段。返回换好 routes / actions 的枪记录 (和出厂弹匣一样就是原来那份)
// 逐发装填的枪 (SKS / 莫辛 / SVT / M700 / AXMC) 装着外置弹匣时编号带 x (参数 IsExternalMag): 换弹匣就整只换; loose = 没有备用弹匣、往里压散弹, 照旧一发一发压 (出厂是固定弹仓的枪 extOnly 除外)
export function gunWithMags(lib, gun, oldMag, newMag = oldMag, loose = false) {
  if (!gun) return gun; const J = lib.json, tube = gun.mode === 'InternalMagazine';
  const ix = id => !id ? null : (tube && !J?.magFixed?.includes(id) && !(loose && !gun.extOnly) ? 'x' : '') + (J?.magIndex?.[id] ?? 0), n = ix(newMag) ?? ix(oldMag) ?? String(gun.magIndex);
  // 没装匣 ≠ 装着空匣。不能把它缓存为同型号换匣；缺少完整片段时保留原路线。
  if (!oldMag && newMag && !loose) {
    const base = gunWithMags(lib, gun, newMag);
    // Mk47、NL545 的 1 号只改查匣；换匣仍走默认编号。
    return { ...base, vacantIndex: gun.mags?.[n]?.routes?.fresh ? n : String(gun.magIndex) };
  }
  if (!gun.mags) return gun;
  const o = ix(oldMag) ?? n, a = gun.mags[o], b = gun.mags[n];
  if (!a && !b) return gun; const memo = lib.magMemo ||= new Map(), key = gun.tid + ':' + o + ':' + n; if (memo.has(key)) return memo.get(key);
  const ext = n[0] === 'x', routes = {}, IN = s => s.st === 'RELOAD IN';
  for (const k in ext ? b?.routes || gun.routes : gun.routes) {
    const r1 = a?.routes?.[k] || gun.routes[k], r2 = b?.routes?.[k] || gun.routes[k], c1 = r1.steps?.findIndex(IN) ?? -1, c2 = r2.steps?.findIndex(IN) ?? -1;
    routes[k] = r1 === r2 || c1 < 0 || c2 < 0 ? { ...gun.routes[k], ...r2 } : { ...r2, steps: [...r1.steps.slice(0, c1), ...r2.steps.slice(c2)] };
  }
  const out = { ...gun, routes, actions: { ...gun.actions, ...a?.actions } }; memo.set(key, out); return out;
}

// PC 离线端 (EFT) 换弹: 按 Animator 状态机模拟出的路线 (fpanim.json guns[key].routes; REPORT §7.4):
//   膛内有弹 → partial, 空仓且挂机 → last, 空仓 → fresh (逐发装填的枪 got = 1 时用 partial1 / fresh1, 只有一发时 EFT 走的状态不同);
//   循环状态 (逐发装填, 一圈装一发) 按 got 调圈数: 模拟时装了 reserve 发, 圈数 cyc → cyc + (got − reserve), 退出时刻跟着顺延整圈。
// → {steps, exit}; 路线缺 / 有动作不存在 → null (调用方退回 reloadQueue)。
export function reloadRoute(anim, gun, got, loaded, caught = false) {
  const R = gun?.routes; if (!R) return null; const C = loaded > 0;
  let r = R[C ? 'partial' : caught && R.last ? 'last' : 'fresh'];
  const single = C ? R.partial1 : caught && R.last1 ? R.last1 : R.fresh1;
  if (got <= 1 && single) r = single;
  const last = !C && caught;
  const vacant = gun.vacantIndex != null && (emptyRoute(gun, gun.vacantIndex, C ? 'partial' : last ? 'last' : 'fresh')
    || (last && !gun.boltCatch && emptyRoute(gun, gun.vacantIndex, 'fresh')));
  if (vacant) {
    // Lite AA12 用同长度的 action_end（与 guncues.js 相同映射）。
    if (!gun.tid && !anim.d.clips.reload_end_idle && anim.d.clips.action_end)
      vacant.steps = vacant.steps.map(s => s.n === 'reload_end_idle' ? { ...s, n: 'action_end' } : s);
    if (vacant.steps.every(s => anim.d.clips[s.n])) r = vacant;
  }
  if (!r?.steps?.length || r.steps.some(s => !anim.d.clips[s.n])) return null;
  const show = r === vacant ? r.steps.findIndex(s => s.ev?.some(e => e[1] === 'MagShow')) : -1;
  const steps = r.steps.map((s, i) => {
    const x = routeStep(s);
    if (i < show) x.beforeMag = true;   // 起手即可换网格，但直到插匣片段的 MagShow 才能看见新匣
    if (s.loop && s.rounds) {
      const dur = anim.d.clips[s.n].dur, cyc = Math.max(1, (s.cyc || 1) + (got - (r.reserve || 0)));
      x.until = s.until + (cyc - (s.cyc || 1)) * dur; x.cyc = cyc;
    }
    return x;
  });
  // 空仓挂机换弹: 套筒 / 枪机一直挂在后面, 到 OffBoltCatch 事件那一刻才放 (Catch 层)。先开栓的路线 (有 OnBoltCatch 的栓动枪) 照旧
  let off = null; if ((r === R.last || r === vacant && last) && !r.steps.some(s => s.ev?.some(e => e[1] === 'OnBoltCatch'))) r.steps.forEach((s, i) => { for (const e of s.ev || []) if (e[1] === 'OffBoltCatch') off = { t: e[0], n: s.n, later: r.steps.slice(i + 1).map(x => x.n) }; });
  return { steps, exit: r.exit ?? 0.2, off };
}

// 原版换弹队列 (0x678ac30, REPORT §7.1「换弹队列」)。R = fpanim.json weapons[W].reload {type, bolt, routes}; got = 这次装进的发数; loaded = 换弹前剩余; caught = 空仓挂机中。
// 这里没有单独的膛: 膛内有弹 C = loaded > 0。
//   有路线 (ReloadRoutes.json, 9 把): C ? partial : caught ? last : fresh; 逐发枪 (type 1) 的 mag_in_0 重复 min(容量−弹仓, 备弹−!C) 次 (= got − !C)。
//   type 1 (tube) 无路线: reload_start, (!C: reload_first), mag_in_0 × (got − !C), action_end
//   type 3 (internal 无弹匣选项, MOSIN): reload_start, mag_in_0 × got, action_end
//   type 0 (弹匣): (!C 且有 empty_reload_start ? empty_reload_start : reload_start) (有才加), mag_out_0, mag_in_0,
//     栓动 (bolt_action): action_end (有) 或 (!C 且有 grip_return) grip_return;
//     !C: 有 reload_catch_0 ? (挂机中 ? reload_catch_0 : 有 reload_charge_0 ? reload_charge_0 : reload_catch_0) : reload_charge_0;
//     C 且非栓动: action_end (有才加)。
//   type 2 (cylinder: RSH12 / MGL 转轮, 原版 wheel_* / mgl_*) 没复刻, 用旧的 reloadSeq。队列里有不存在的动作时原版不换弹, 这里退回 reloadSeq。
export function reloadQueue(anim, R, got, loaded, caught = false) {
  const t = R?.type ?? 0, C = loaded > 0, has = (n) => anim.has(n), q = [], rep = (n, k) => { for (let i = 0; i < k; i++) q.push(n); };
  if (t === 2 || !R) return reloadSeq(anim, got, !C);
  if (R.routes) {
    for (const c of R.routes[C ? 'partial' : caught ? 'last' : 'fresh'] || []) if (t === 1 && c === 'mag_in_0') rep(c, Math.max(0, got - (C ? 0 : 1))); else q.push(c);
  } else if (t === 1) { q.push('reload_start'); if (!C) q.push('reload_first'); rep('mag_in_0', Math.max(0, got - (C ? 0 : 1))); q.push('action_end'); }
  else if (t === 3) { q.push('reload_start'); rep('mag_in_0', got); q.push('action_end'); }
  else {
    const st = !C && has('empty_reload_start') ? 'empty_reload_start' : 'reload_start'; if (has(st)) q.push(st);
    q.push('mag_out_0', 'mag_in_0');
    if (R.bolt) { if (has('action_end')) q.push('action_end'); else if (!C && has('grip_return')) q.push('grip_return'); }
    if (!C) q.push(has('reload_catch_0') ? (caught ? 'reload_catch_0' : has('reload_charge_0') ? 'reload_charge_0' : 'reload_catch_0') : 'reload_charge_0');
    else if (!R.bolt && has('action_end')) q.push('action_end');
  }
  if (q.some(n => !has(n))) { console.warn('reloadQueue: 缺动作', q.filter(n => !has(n))); return reloadSeq(anim, got, !C); }
  return q;
}

// ---------- 枪的活动部件 (弹匣 / 枪机 / 快慢机 / 击锤 / 扳机…; 原版 REPORT §7.1「活动部件」) ----------
// 原版第一人称枪是骨骼网格 SK_<W>_Hands/_View, 武器 tick 每帧把动作的全部骨骼姿势写进去 (0x6794278); 枪身部件按骨骼刚性蒙皮。
// 这里: 枪模顶点标了部件序号 (weapons.json parts + parts/<W>.bin, tools/export_weapon_parts.py), 部件矩阵 (枪模系) =
//   GUN_FIX⁻¹ × R_k × bind_k⁻¹ × GUN_FIX, R_k = 部件相对 weapon 的当前变换 (动作 + 覆盖), bind_k = 绑定姿势相对 weapon。
// 覆盖 (都是父骨骼空间的局部变换, 子骨骼跟着走):
//   快慢机 (0x6791fb4 / 0x6794278): weapon_selector 不在播 firemode_0/1 时用 全自动 ? firemode_0 末帧 : firemode_1 末帧 的局部变换
//     (切换 0x678bcc0: [0x12fa] = 全自动标志, 默认 = Loadout automatic; 切到全自动播 firemode_0, 切到单发播 firemode_1, 没有就 firemode_0);
//   空仓挂机 (ActionLayers joints, 0x63fe4b0, 起点见 fired / jointTime); 弹匣隐藏 (0x63fe304): 换弹中 mag_out_0 ≥ hide×时长 / mag_in_0 < show×时长 → mod_magazine 缩放 0。
const _pp = new THREE.Vector3(), _pq = new THREE.Quaternion(), _one = new THREE.Vector3(1, 1, 1), _pm = new THREE.Matrix4();
const GUN_FIX_M = new THREE.Matrix4().makeRotationZ(-Math.PI / 2), GUN_FIX_IM = GUN_FIX_M.clone().invert();   // = 下面 FPRig 的 GUN_FIX
const tf = () => ({ p: new THREE.Vector3(), q: new THREE.Quaternion() });
const tfMul = (a, b, o) => { _pp.copy(b.p).applyQuaternion(a.q).add(a.p); o.q.multiplyQuaternions(a.q, b.q); o.p.copy(_pp); return o; };          // o = a × b
const tfRel = (a, b, o) => { _pq.copy(a.q).invert(); o.p.copy(b.p).sub(a.p).applyQuaternion(_pq); o.q.multiplyQuaternions(_pq, b.q); return o; };  // o = a⁻¹ × b
export class FPParts {
  // parts: weapons.json meshes[W].parts; data: FPAData; layers: fpanim.json weapons[W].layers; hold: 存空仓挂机状态的对象 (WeaponState, 换枪再换回来还在)
  constructor(parts, data, layers = null, hold = {}) {
    const n = this.n = parts.bones.length; this.names = parts.bones; this.par = parts.parent; this.L = layers; this.hold = hold; this.magIdx = parts.mag;
    // 计算顺序: 先父后子 (部件表按顶点出现顺序排, 父骨骼可能在后面; 按下标算会拿到父骨骼上一帧的值 → RPD 弹链一节节散开)
    this.ord = []; { const seen = new Uint8Array(n); seen[0] = 1; const visit = (i) => { if (seen[i]) return; seen[i] = 1; visit(this.par[i]); this.ord.push(i); }; for (let i = 1; i < n; i++) visit(i); }
    this.k = parts.bones.map((b, i) => i && parts.anim[i] && data.index[b] !== undefined ? data.index[b] : -1); this.kw = data.index.weapon;
    // 共用的动作族有些槽位位置属于别的枪。仅让确认过的固定件跟随本枪装配挂点。
    const key = hold?.item?.id;
    const fixed = name => { const i = parts.bones.indexOf(name); if (i > 0) this.k[i] = -1; };
    this.fixedTube = key === 'mp153' || key === 'm3' || key === '606dae0ab0e443224b421bb7' || key === '67c6de3ce39861860909e8e5';
    if (this.fixedTube) fixed('mod_magazine');   // MP-153、MP-155、MXLR 动作的空槽位于枪根，M3 检视时管仓也会偏移
    if (key === '628b5638ad252a16da6dd245' || key === '628b9c37a733087d0d7fe84b' || key === '628a60ae6b1d481ff772e9c8') fixed('mod_stock'); // AK-545 长短型、RD-704
    if (key === 'm3') { fixed('mod_stock_position'); fixed('mod_pistol_grip'); }
    const pq = (a) => ({ p: new THREE.Vector3(a[0], a[1], a[2]), q: new THREE.Quaternion(a[3], a[4], a[5], a[6]).normalize() });
    this.local = parts.local.map(pq);
    this.post = parts.bind.map(a => { const t = pq(a); return new THREE.Matrix4().compose(t.p, t.q, _one).invert().multiply(GUN_FIX_M); });   // bind⁻¹ × GUN_FIX
    this.F = Array.from({ length: n }, tf); this.R = Array.from({ length: n }, tf); this.Lc = tf(); this.W = tf(); this.hid = new Uint8Array(n); this.ov = new Array(n).fill(null);
    this.M = Array.from({ length: n }, () => new THREE.Matrix4());
    // MDR .308 与 5.56 共用待机、移动片段，弹匣井相差约 65 mm。查匣和换匣另有 .308 专用片段。
    this.mdrMag = key === 'mdr762' && this.magIdx > 0;
    // 空仓挂机关节
    this.joints = [];
    for (const [name, keys] of Object.entries(layers?.joints || {})) { const i = parts.bones.indexOf(name); if (i > 0) this.joints.push({ i, keys: keys.map(pq), o: tf() }); }
    // PC 离线端 Catch 层 (EFT 空仓挂机时枪机 / 挂机柄的姿势): 挂机片段末帧里相对待机首帧动了的部件, 挂机时用它覆盖 (局部变换)
    this.catchL = null; const cc = layers?.catchClip && data.clips[layers.catchClip];
    if (cc && data.clips.idle_armed) {
      const P = new Float32Array(data.nb * 3), Q = new Float32Array(data.nb * 4), base = [];
      data.sample(data.clips.idle_armed, 0, false, P, Q); this.fakp(P, Q); for (let i = 0; i < n; i++) base.push({ p: this.F[i].p.clone(), q: this.F[i].q.clone() });
      data.sample(cc, cc.dur, false, P, Q); this.fakp(P, Q); this.catchL = [];
      for (let i = 1; i < n; i++) if (this.F[i].p.distanceTo(base[i].p) > 2e-4 || 2 * Math.acos(Math.min(1, Math.abs(this.F[i].q.dot(base[i].q)))) > 0.005) this.catchL.push([i, tfRel(this.F[this.par[i]], this.F[i], tf())]);
    }
    // 片段末帧里各部件相对父骨骼的局部变换
    const endLocal = (name, at = 1) => { const c = data.clips[name]; if (!c) return null; const P = new Float32Array(data.nb * 3), Q = new Float32Array(data.nb * 4); data.sample(c, c.dur * at, false, P, Q); this.fakp(P, Q); return this.F.map((f, i) => i ? tfRel(this.F[this.par[i]], f, tf()) : null); };
    const differ = (A, B) => { const o = []; if (A && B) for (let i = 1; i < n; i++) if (this.k[i] >= 0 && (A[i].p.distanceTo(B[i].p) > 2e-4 || 2 * Math.acos(Math.min(1, Math.abs(A[i].q.dot(B[i].q)))) > 0.01)) o.push(i); return o; };
    // 快慢机两档 (Lite 0x6791fb4 / EFT Selector 层): firemode_0 (全自动) / firemode_1 (单发) 末帧里 weapon_selector 的局部变换;
    // EFT 每把枪的片段名 / 骨骼名不同 (layers.sel), 取两档末帧不一样的部件
    this.sel = parts.bones.indexOf('weapon_selector'); this.selL = null;
    const sc = layers?.sel, s0 = sc ? sc['0'] : 'firemode_0', s1 = sc ? sc['1'] : 'firemode_1';
    if (s0 && s1 && data.clips[s0] && data.clips[s1]) {
      const A = endLocal(s0), B = endLocal(s1), ix = sc ? differ(A, B) : this.sel > 0 && this.k[this.sel] >= 0 ? [this.sel] : [];
      if (ix.length) this.selL = [ix.map(i => [i, A[i]]), ix.map(i => [i, B[i]])];
    }
    // 击锤 (EFT Hammer 层): 空枪扣过扳机后 (Armed 为假) 用 DISARMED 片段的姿势, 上弹后恢复
    this.hamL = null; if (layers?.disarmed && data.clips.idle_armed) { const A = endLocal(layers.disarmed), ix = differ(A, endLocal('idle_armed', 0)); if (ix.length) this.hamL = ix.map(i => [i, A[i]]); }
  }
  // F_k = 动作隐含的部件变换 (相对 weapon): 在动作里的骨骼取动作, 其余 = 父 × 绑定局部
  fakp(P, Q) {
    const W = this.W, kw = this.kw; W.p.set(P[kw * 3], P[kw * 3 + 1], P[kw * 3 + 2]); W.q.set(Q[kw * 4], Q[kw * 4 + 1], Q[kw * 4 + 2], Q[kw * 4 + 3]);
    const F = this.F; F[0].p.set(0, 0, 0); F[0].q.identity();
    for (const i of this.ord) {
      const k = this.k[i];
      if (k >= 0) { this.Lc.p.set(P[k * 3], P[k * 3 + 1], P[k * 3 + 2]); this.Lc.q.set(Q[k * 4], Q[k * 4 + 1], Q[k * 4 + 2], Q[k * 4 + 3]); tfRel(W, this.Lc, F[i]); }
      else tfMul(F[this.par[i]], this.local[i], F[i]);
    }
  }
  // 打完一发 (开火 0x6788114): 模式 last 且膛内没弹了 → 挂机起点 = 开火时刻 + 60/射速 × trigger
  fired(clock, rpm, empty) { const L = this.L; if (L?.mode === 1 && empty) this.hold.boltCatch = clock + 60 / Math.max(1, rpm) * (L.trigger || 0); }
  get caught() { return this.L?.mode === 1 && (this.hold.boltCatch ?? -1) >= 0; }
  // 关节动画时刻 (秒, <0 = 不覆盖), 原版 0x63fe4b0
  jointTime(s) {
    const L = this.L; if (!L?.mode || !this.joints.length) return -1; const A = s.act, tn = A ? A.t / Math.max(A.dur, 1e-8) : 0, h = this.hold;
    if (L.mode === 1) {
      if ((h.boltCatch ?? -1) < 0) return -1;
      if (s.loaded > 0 && !s.reload) { h.boltCatch = -1; return -1; }   // 膛内有弹
      if (s.reload && A && (A.name === 'reload_catch_0' || A.name === 'reload_first') && tn >= L.release) { h.boltCatch = -1; return -1; }
      const d = s.clock - h.boltCatch; return d >= 0 ? d : -1;
    }
    if (!s.reload || !A || (L.mode !== 2 && !s.reload.empty)) return -1;
    if (A.name === (L.mode === 4 ? 'empty_reload_start' : 'reload_start')) return tn < L.trigger ? -1 : (tn - L.trigger) * A.dur;
    if (A.name === 'mag_in_0' || A.name === 'mag_out_0') return 1;
    if (A.name === (L.mode === 2 ? 'action_end' : L.mode === 4 ? 'reload_catch_0' : 'reload_charge_0')) return tn < L.release ? 1 : -1;
    return -1;
  }
  magHidden(s) {
    const L = this.L, A = s.act; if (!L || this.magIdx <= 0 || this.fixedTube || !s.reload || !A) return false;
    if (A.beforeMag) return true;
    // PC 离线端: EFT 事件 MagHide (卸下的弹匣收起) / MagShow (新弹匣拿出) 换成 片段 → [[从, 到] 片段秒] 区间 (fpanim.json guns[key].magHide)
    if (L.magHide) { const iv = L.magHide[A.name]; return !!iv && iv.some(([a, b]) => A.t >= a && A.t < b); }
    if (L.hide == null) return false;
    return (A.name === 'mag_out_0' && A.t >= L.hide * A.dur) || (A.name === 'mag_in_0' && A.t < L.show * A.dur);
  }
  // P/Q: 动作姿势 (FPAnimator.P/Q); s: {act: FPAnimator.curAct, reload: 换弹中 ? {empty} : null, single, loaded, clock}
  update(P, Q, s) {
    const n = this.n, ov = this.ov; ov.fill(null); this.fakp(P, Q);
    // off (raid.beginReload 给的): 挂机状态留到放套筒那一刻; 换弹中途被打断、枪里又有弹了也放掉
    if (this.off) { const o = this.off, a = s.act; if (!s.reload && s.loaded > 0 || s.reload && a && (a.name === o.n && a.t >= o.t || o.later.includes(a.name))) { this.off = null; this.hold.boltCatch = -1; } else if (!s.reload) this.off = null; }
    else if (this.L?.eft && s.reload) this.hold.boltCatch = -1;   // PC 离线端: 换弹路线已按「挂机中」选过 (reloadRoute), 开始换弹就松开
    if (this.hold.disarmed) { if (s.loaded > 0) this.hold.disarmed = false; else if (this.hamL && !s.act) for (const [i, l] of this.hamL) ov[i] = l; }
    if (this.selL && !(s.act && /firemode_[01](?:_catch)?$/.test(s.act.name))) for (const [i, l] of this.selL[s.single ? 1 : 0]) ov[i] = l;   // [0x12fa] 全自动 ? firemode_0 末帧 : firemode_1 末帧
    if (this.catchL && this.L.mode === 1 && (this.hold.boltCatch ?? -1) >= 0 && s.clock >= this.hold.boltCatch && (!s.reload || this.off)) for (const [i, l] of this.catchL) ov[i] = l;
    const jt = this.jointTime(s);
    if (jt >= 0) for (const j of this.joints) {
      const K = j.keys, f = Math.min(jt * (this.L.fps || 30), K.length - 1), i0 = Math.floor(f), i1 = Math.min(K.length - 1, i0 + 1), a = f - i0;
      j.o.p.lerpVectors(K[i0].p, K[i1].p, a); j.o.q.copy(K[i0].q).slerp(K[i1].q, a); ov[j.i] = j.o;
    }
    if (this.mdrMag && !/(?:^|_)(?:mag_(?:in|out)_|check_(?:all|\d))/.test(s.act?.name)) ov[this.magIdx] = this.local[this.magIdx];
    const hideMag = this.magHidden(s); this.hidMag = hideMag;
    const F = this.F, R = this.R, hid = this.hid; R[0].p.set(0, 0, 0); R[0].q.identity(); hid[0] = 0; this.M[0].identity();
    for (const i of this.ord) {
      const p = this.par[i], l = ov[i] || (this.k[i] >= 0 ? tfRel(F[p], F[i], this.Lc) : this.local[i]);
      tfMul(R[p], l, R[i]); hid[i] = hid[p] || (hideMag && i === this.magIdx) ? 1 : 0;
      if (hid[i]) this.M[i].makeScale(0, 0, 0);
      else this.M[i].multiplyMatrices(GUN_FIX_IM, _pm.compose(R[i].p, R[i].q, _one)).multiply(this.post[i]);
    }
    return this.M;
  }
}

// ---------- 套到第一人称身体 (characters.js 的 Character, fp:true) ----------
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _t = new THREE.Vector3();
const _rq = new THREE.Quaternion(), _qi = new THREE.Quaternion(), _rqd = new THREE.Quaternion(), _zero = new THREE.Vector3();
const GUN_FIX = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2);   // 枪模朝向 = weapon 骨骼 × 绕 z -90°
const WQ_REF_INV = new THREE.Quaternion(0, 0, Math.SQRT1_2, Math.SQRT1_2).invert();
// ---------- PC 离线端第一人称: 胸腔缩放 + 开镜镜头位置 + 动画镜头 (GameAssembly 反汇编, REPORT §7.5「开镜」) ----------
// Player 每帧 (0x18e5b80): Ribcage.localScale = (1, 1, S), S = 1 − 0.35·clamp01((设置 FOV − 50)/25) (0x4030540), 腰射 / 开镜都一样 (只有进站立武器一类状态时临时回到 1)。
// 手臂、枪、镜头都挂在胸腔下 → 相对镜头的「前后」整体乘 S (FOV 越大压得越短, 免得广角把手和枪尾拉近放大)。
export const ribcageScale = (fov) => 1 - 0.35 * Math.min(1, Math.max(0, (fov - 50) / 25));
const CAM_Z = 0.05;        // HandsContainer.CameraOffset.z (playersuperior PlayerSpring): 腰射镜头在胸腔局部的前后位置
const FOV_COMP = 0.075;    // CheckCurrentAimingPlane 0x3617cf0: 红点 / 机瞄 _fovCompensatoryDistance = 0.075·(1 − S)
// 开镜镜头 z (ProceduralWeaponAnimation.CalculateCameraPosition 0x30c7fb0) = S·(枪根 + 瞄准平面深度) + _fovCompensatoryDistance; 倍镜的补偿 = DistanceToCamera·(S − 1)。
// → FPRig 用的「全部骨骼前后平移」(胸腔局部米, 之后再乘 S)。S = 1 时就是 aim.off[0]。
export function aimForward(aim, S = 1) {
  const o = aim.off[0], comp = aim.kind === 'scope' ? (aim.eye_cm || 0) / 100 : -FOV_COMP;
  return S * o + (1 - S) * (CAM_Z + comp);
}
// 用 Lite 网格的枪 (没有离线整枪瞄准点): 上下 / 左右仍用 Lite 的瞄具位置, 前后换成 EFT 的瞄准平面深度 (Weapon_root_anim 待机在镜头后 6.452 cm, 各族相同); 倍镜不动
export const offlineAim = (a, gun) => a && gun?.prefab && !(a.eye_cm && a.kind !== 'collimator') ? { ...a, off: [0.0645194 - gun.prefab.aimPlane, a.off[1], a.off[2]] } : a;
const CAM_REF = new THREE.Quaternion(0, 0, Math.SQRT1_2, Math.SQRT1_2), CAM_REF_INV = CAM_REF.clone().invert();   // Camera_animated 待机朝向 (各族相同, SKB)
// 开镜 / 关镜 / 换瞄具的快慢 (ProceduralWeaponAnimation.LerpCamera 0x1b713f0, 参数 = playersuperior 预制体): 镜头每帧朝目标走 (目标 − 现在) × dt × 速率, 三个方向各走各的
//   上下左右: 开 = CameraSmoothTime 8 × 开镜速度 (0x1d5f9d0; 枪越重、人机工效越低越慢), 关 = CameraSmoothOut 6, 和枪无关
//   前后: 开 = 8, 不看枪; 关 = 8 × 6 (几乎马上退回去)。转正 (斜装瞄具, 0x3673770): 开关都是 8 × 开镜速度
export const AIM_RATE = { on: 8, off: 6, depth: 8, depthOff: 48, roll: 8, tilt: 5 };   // tilt: 机瞄瞄线的俯仰 (0x2aede40), 开关都是 5
export const lerpK = (rate, dt) => 1 - Math.pow(1 - Math.min(.999, rate / 60), dt * 60);   // Unity 的逐帧 lerp 在 60 帧下的走法, 换成和帧率无关的
// 本项目三款手枪的手套接触修正；用枪局部坐标，镜头和枪械动作不变。
// 拟合的是现有手套蒙皮，不是新增动作。依次：左/右掌平移 mm，右腕、拇指到小指各前两节的旋转向量 °。
const SIDEARM_FIT = {
  pm: [[16,-8,-3],[3.5,-5.5,1],[-1.5,1,-1],[-4.5,9,4],[0.5,-5.5,3.5],[8,-6,4.5],[5,9,-3],[-5.5,-9.5,0.5],[0,-4.5,-0.5],[1,-5.5,-1],[0,-4.5,0],[-1,-3,0],[-1,-4,0]],
  mp443: [[9,-5,-3],[0,-4,5],[0,-2,0],[-7.5,8,0],[2,8.5,5.5],[-3.5,7,3],[3.5,-1,1.5],[-3,-8,-1],[-1.5,-6,0],[-2,-6,-1],[-2,-4,0],[1,-4,0],[0,-2,0]],
  g18c: [[14,-9,-0.5],[-4.5,-3,4],[2.5,-0.5,0],[-5.5,8.5,3.5],[8,4.5,-6],[-9.5,2.5,1.5],[5.5,-2.5,6.5],[-3.5,-9.5,4],[1,-10,4],[-0.5,-9.5,2.5],[-2,-10,4],[-3.5,-9.5,0],[-2,-8.5,0]],
};
function sidearmFit(data, key) {
  const spec=SIDEARM_FIT[key], w=data.index.weapon;
  if(!spec || w==null || !data.clips.idle_armed)return null;
  const P=new Float32Array(data.nb*3), Q=new Float32Array(data.nb*4);
  data.sample(data.clips.idle_armed,0,false,P,Q);
  const hands=[];
  for(const [s,arm,offset] of [['L',ARM_L,0],['R',ARM_R,1]]){
    const I=arm.map(n=>data.index[n]);
    if(I.some(i=>i==null))return null;
    const rest=rdp(P,I[5],new THREE.Vector3()).sub(rdp(P,w,_gw)).applyQuaternion(rdq(Q,w,_gq).invert());
    const joints=[];
    function joint(i,parent,rot){
      const v=new THREE.Vector3(...(rot||[0,0,0])),angle=v.length()*D2R;
      const j={i,parent,local:new THREE.Quaternion().setFromAxisAngle(v.normalize(),angle),rot:new THREE.Quaternion(),shift:new THREE.Vector3()};
      joints.push(j);return j;
    }
    const palm=joint(I[5],null,s==='R'&&spec[2]);
    for(let a=1;a<=5;a++){
      let prev=palm;
      for(let b=1;b<=3;b++){
        const i=data.index['Base_Human'+s+'Digit'+a+b];if(i==null)return null;
        prev=joint(i,prev,s==='R'&&b<3&&spec[2*a+b]);
      }
    }
    hands.push({I,rest,joints,move:new THREE.Vector3(...spec[offset]).multiplyScalar(.001)});
  }
  return {hands,P,Q,w};
}
function fitSidearm(fit,P,Q){
  const {hands,w}=fit;
  fit.P.set(P);fit.Q.set(Q);
  rdq(Q,w,_gq);rdp(P,w,_gw);_g1.copy(_gq).invert();
  for(const {I,rest,joints,move} of hands){
    // 各手独立松开；离开握位后完全交还给原片段（换匣、拉套筒、交互）。
    const dist=rdp(P,I[5],_gv).sub(_gw).applyQuaternion(_g1).distanceTo(rest);
    if(dist>=.04)continue;
    const k=1-THREE.MathUtils.smoothstep(dist,.006,.04);
    _g2.copy(_gq).multiply(GUN_FIX);_g3.copy(_g2).invert();
    for(const j of joints){
      const {i,parent,rot,shift}=j;
      rot.identity().slerp(j.local,k).premultiply(_g2).multiply(_g3);
      const old=rdp(P,i,_gv);
      if(parent){
        shift.copy(old).applyQuaternion(parent.rot).add(parent.shift);
        rot.premultiply(parent.rot);
      }else shift.copy(move).multiplyScalar(k).applyQuaternion(_g2).add(old);
      wrp(fit.P,i,shift);
      shift.sub(old.applyQuaternion(rot));
      wrq(fit.Q,i,rdq(Q,i,_gqTemp).premultiply(rot));
    }
    const p=I.map(i=>[P[i*3],P[i*3+1],P[i*3+2]]),q=I.map(i=>[Q[i*4],Q[i*4+1],Q[i*4+2],Q[i*4+3]]);
    armIK(p,q,[0,1,2,3,4,5],p[1].slice(),p[2].slice(),rdp(fit.P,I[5],_gv).toArray());
    for(let i=1;i<=4;i++){fit.P.set(p[i],I[i]*3);fit.Q.set(q[i],I[i]*4);}
  }
}
const _gqTemp=new THREE.Quaternion();
// Local glove pressure maps. 3 little-endian blocks (+3 optional for patrol): vertexCount u16,
// recordCount u16, then (vertex | rightBit, dx, dy, dz), 0.01 mm in bind space.
// Sparse displacements were solved against this weapon's assembled idle triangles.
// No shared character buffers are edited. Each hand releases its own pressure.
const gloveNames=['usec_hands_skin','bear_hands_skin','wild_body_1_firsthands'];
const contactCache=new Map();
function readContact(id){
  if(!contactCache.has(id)){
    const p=fetch('./assets/grip8/'+encodeURIComponent(id)+'.bin').then(r=>r.ok?r.arrayBuffer():null).then(buf=>{
      if(!buf||buf.byteLength%2)return null;
      const raw=new Int16Array(buf),parts=[];let off=0;
      for(let i=0;i<6&&off<raw.length;i++){
        const count=raw[off++],end=off+1+raw[off]*4;off++;
        if(!count||end>raw.length||end<off)return null;
        parts.push({count,records:raw.subarray(off,end)});off=end;
      }
      return off===raw.length&&(parts.length===3||parts.length===6)?parts:null;
    }).catch(()=>null);
    contactCache.set(id,p);
    if(contactCache.size>12)contactCache.delete(contactCache.keys().next().value);
  }
  return contactCache.get(id);
}
function palmPosition(P,Q,i,w){
  return rdp(P,i,new THREE.Vector3()).sub(rdp(P,w,_gw)).applyQuaternion(rdq(Q,w,_gq).invert());
}
// 消除握住时手腕、指根相对枪柄的漂移。各指分开松开，扳机指保留关节屈伸。
function heldPalms(data,P,Q,w){
  return [ARM_L,ARM_R].map((arm,k)=>{
    const I=arm.map(n=>data.index[n]),palm=I[5];
    if(I.some(i=>i==null))return null;
    const bones=[palm];
    for(let a=1;a<=5;a++)for(let b=1;b<=3;b++){
      const i=data.index['Base_Human'+(k?'R':'L')+'Digit'+a+b];
      if(i!=null)bones.push(i);
    }
    const rel=rdq(Q,w,new THREE.Quaternion()).invert().multiply(rdq(Q,palm,_g1)).normalize();
    const joints=bones.map((i,j)=>{
      const parent=j&&(j-1)%3?bones[j-1]:palm;
      return {i,parent,pos:palmPosition(P,Q,i,w),q:rdq(Q,w,new THREE.Quaternion()).invert().multiply(rdq(Q,i,_g1)).normalize(),
        local:rdq(Q,parent,new THREE.Quaternion()).invert().multiply(rdq(Q,i,_g1)).normalize()};
    });
    return {I,palm,joints,rel};
  });
}
const _target=new THREE.Vector3(),_origin=new THREE.Vector3();
function stabilizeGrip(d,P,Q,fit){
  d.P.set(P);d.Q.set(Q);
  for(let k=0;k<2;k++){
    const h=d.hold[k];if(!h)continue;
    const {I,palm,joints,rel}=h;
    rdq(Q,d.w,_gq).normalize();
    _target.copy(d.rest[k]).applyQuaternion(_gq).add(rdp(P,d.w,_gw));
    rdp(P,palm,_origin);
    // During low carry, the rifle's support hand belongs on its own assembled
    // fore-end, not on the generic weapon family's bare reference grip.
    const pin=d.runGrip||(k===0?(d.lowGrip||0):0);
    if(!d.pistol&&!pin)continue;
    const dist=_origin.distanceTo(_target);if(!pin&&dist>=.04)continue;
    const from=rdq(Q,palm,_g1).normalize(),to=_g2.copy(_gq).multiply(rel);
    const hold=(1-THREE.MathUtils.smoothstep(dist,.014,.04))*(1-THREE.MathUtils.smoothstep(from.angleTo(to),.25,.7));
    const a=d.runGrip?Math.max(d.runGrip,hold):pin||hold;
    if(!a)continue;
    _target.lerp(_origin,1-a);
    let weight=a;
    for(let j=0;j<joints.length;j++){
      const {i,pos,q,parent,local}=joints[j];
      const target=_origin.copy(pos).applyQuaternion(_gq).add(_gw);
      const old=rdp(P,i,_gv);
      if(j&&(j-1)%3===0)weight=a;
      if(j&&(!pin||d.runGrip))weight*=1-(1-(d.runGrip||0))*THREE.MathUtils.smoothstep(old.distanceTo(target),.012,.028);
      wrp(d.P,i,old.lerp(target,weight));
      const dest=_g2.copy(_gq).multiply(q);
      if(k===1&&(j===5||j===6)){
        const bend=rdq(Q,parent,_g3).invert().multiply(rdq(Q,i,_g1)).normalize();
        if(d.runGrip)bend.slerp(local,d.runGrip);
        if(local.angleTo(bend)>.01)dest.multiply(_g1.copy(local).invert().multiply(bend));
      }
      wrq(d.Q,i,rdq(Q,i,_gqTemp).slerp(dest,weight));
    }
    if(fit)continue; // 有单枪拟合的在最终掌位统一求肘
    const p=I.map(i=>[P[i*3],P[i*3+1],P[i*3+2]]),q=I.map(i=>[Q[i*4],Q[i*4+1],Q[i*4+2],Q[i*4+3]]);
    armIK(p,q,[0,1,2,3,4,5],p[1].slice(),p[2].slice(),_target.toArray());
    for(let j=1;j<=4;j++){d.P.set(p[j],I[j]*3);d.Q.set(q[j],I[j]*4);}
  }
}
function contactReady(rig,data,id,hand,pistol,custom){
  const w=data.index.weapon,indices=[data.index.Base_HumanLPalm,data.index.Base_HumanRPalm];
  if(w==null||indices.some(i=>i==null)||!data.clips.idle_armed)return;
  const P=new Float32Array(data.nb*3),Q=new Float32Array(data.nb*4);
  data.sample(data.clips.idle_armed,0,false,P,Q);
  if(hand)leftHandRetarget(data,P,Q,hand);
  const rest=indices.map(i=>palmPosition(P,Q,i,w));
  return Promise.all([custom?null:readContact(id),rig.ch.ready]).then(([maps])=>{
    if(rig.released)return;
    const sm=rig.ch.meshes.find(o=>gloveNames.includes(o.sm.name))?.sm;
    if(!sm)return;
    const block=maps?.[gloveNames.indexOf(sm.name)],geo=sm.geometry;
    if(block&&block.count!==geo.attributes.position.count)return;
    const clone=geo.clone();sm.geometry=clone;
    rig.contact={w,indices,rest,sm,geo,clone,custom:custom||!block,records:block?.records||[],l:-1,r:-1};
    Object.assign(rig.contact,{pistol,hold:heldPalms(data,P,Q,w),P,Q});
    const low=maps?.[3+gloveNames.indexOf(sm.name)];
    const d=rig.contact;
    if(pistol&&block&&d.hold?.every(Boolean)&&low?.count===block.count&&low.records.length&&data.clips.patrol){
      // 低姿是另一种握法。用真实骨骼位置识别，检视/离手时不沿用。
      const p=P.slice(),q=Q.slice();
      data.sample(data.clips.patrol,0,false,p,q);
      if(hand)leftHandRetarget(data,p,q,hand);
      stabilizeGrip(d,p,q,rig.fit);
      const points=d.hold.flatMap(h=>h.joints.filter((_,i)=>i%3===0).map(j=>({
        i:j.i,pos:palmPosition(d.P,d.Q,j.i,w),rest:j.pos
      })));
      const span=Math.max(...points.map(t=>t.pos.distanceTo(t.rest)));
      if(span>.002)d.low={points,range:Math.min(.045,span*.9),records:low.records};
    }
    rig.corrected=sm.name;
  });
}
function releaseContact(rig){
  rig.released=true;
  const d=rig.contact;if(!d)return;
  d.job?.terminate();d.job=d.pass=null;
  if(d.sm.geometry===d.clone)d.sm.geometry=d.geo;
  d.clone.dispose();rig.contact=null;
}
function applyContact(d,P,Q){
  rdq(Q,d.w,_gq).invert();rdp(P,d.w,_gw);
  const amount=i=>1-THREE.MathUtils.smoothstep(rdp(P,d.indices[i],_gv).sub(_gw).applyQuaternion(_gq).distanceTo(d.rest[i]),.006,.04);
  const l=amount(0),r=amount(1);
  let low=0;
  if(d.low){
    let dist=0;
    for(const t of d.low.points)dist=Math.max(dist,rdp(P,t.i,_gv).sub(_gw).applyQuaternion(_gq).distanceTo(t.pos));
    low=1-THREE.MathUtils.smoothstep(dist,d.low.range*.12,d.low.range);
  }
  if(l===d.l&&r===d.r&&low===d.lowWeight)return;
  const a=d.geo.attributes.position.array,b=d.pressed||d.clone.attributes.position,rec=d.records;
  const other=d.low?.records;
  if(d.lowWeight)for(let j=0;j<other.length;j+=4){
    const v=(other[j]&32767)*3;
    b.array[v]=a[v];b.array[v+1]=a[v+1];b.array[v+2]=a[v+2];
  }
  for(let j=0;j<rec.length;j+=4){
    const v=(rec[j]&32767)*3,f=(rec[j]<0?r:l)*.00001;
    b.array[v]=a[v]+f*rec[j+1];b.array[v+1]=a[v+1]+f*rec[j+2];b.array[v+2]=a[v+2]+f*rec[j+3];
  }
  if(low)for(let j=0;j<other.length;j+=4){
    const v=(other[j]&32767)*3,f=low*.00001;
    b.array[v]+=f*other[j+1];b.array[v+1]+=f*other[j+2];b.array[v+2]+=f*other[j+3];
  }
  b.needsUpdate=true;d.l=l;d.r=r;d.lowWeight=low;
}
// Evaluate in the gun's local frame. Hands never inherit an elbow adjustment.
const armAxis=new THREE.Vector3(),armPivot=new THREE.Vector3(),armEnd=new THREE.Vector3(),armElbow=new THREE.Vector3();
const elbowQ=new THREE.Quaternion(),linePoint=new THREE.Vector3(),testPoint=new THREE.Vector3();
function clearStock(d,P,Q,k){
  const I=d.hold[1]?.I;
  if(!I||k<.001)return;
  const xyz=rdp(P,d.w,_gw),gun=rdq(Q,d.w,_gq).multiply(GUN_FIX).normalize(),inv=_g1.copy(gun).invert();
  const local=(i,v)=>rdp(P,i,v).sub(xyz).applyQuaternion(inv);
  const S=local(I[1],armPivot),J=local(I[2],armElbow),T=local(I[5],armEnd);
  const axis=armAxis.subVectors(T,S).normalize();
  // A stock sits behind the grip. Test the upper arm and the forearm as
  // capsules against the stock, preserving the two segment lengths.
  function cost(angle){
    const A=testPoint.subVectors(J,S).applyAxisAngle(axis,angle).add(S);
    let sum=0;
    for(let i=1;i<16;i++){
      const b=i<=8;
      const p=b?linePoint.lerpVectors(S,A,i/8):linePoint.lerpVectors(A,T,(i-8)/8);
      const x=Math.max(0,p.x-T.x+.04,-p.x-.015),y=Math.max(0,p.y-.008,-.087-p.y);
      const depth=Math.max(0,(b?.084:.075)-Math.sqrt(x*x+y*y+p.z*p.z));
      sum+=depth*depth;
    }
    return sum;
  }
  const base=cost(0);if(base<1e-6)return;
  // Bias toward the original bend plane; retain the same swivel side through a stride.
  let score=base,angle=0;
  for(let j=1;j<=18;j++)for(let sign of [1,-1]){
    const a=.05*j*sign,v=cost(a)+.00012*a*a+(testPoint.z<0?.00022:0);
    if(v<score){angle=a;score=v;}
  }
  if(!angle)return;
  const q=elbowQ.setFromAxisAngle(axis.applyQuaternion(gun),angle*k*THREE.MathUtils.smoothstep(base,.000001,.00025));
  rdp(P,I[1],S);
  for(let j=1;j<=4;j++){
    const i=I[j];
    wrp(P,i,rdp(P,i,_gv).sub(S).applyQuaternion(q).add(S));
    wrq(Q,i,rdq(Q,i,_g2).premultiply(q));
  }
}
function gripLayer(d,P,Q,rig){
  const a=rig.animator;
  let low=0;
  if(a)for(const tr of a.tracks)low+=(Number(tr.name==='patrol'||tr.name==='patrol_in'||tr.name==='patrol_out')-low)*tr.w;
  const sprint=a?.sprintW||0;
  d.lowGrip=d.pistol?0:low*(1-sprint);
  // Entering/leaving a run from a two-handed ready stance is not a release.
  // Never hold the support hand down during a simultaneous reload or gesture.
  d.runGrip=d.pistol&&a?.cur?.name==='idle_armed'&&a.tracks.length===1&&!a.act&&!a.handOverlay8?
    THREE.MathUtils.smoothstep(sprint,.001,.06):0;
  if(d.pistol||d.lowGrip>0)stabilizeGrip(d,P,Q,rig.fit);
  else {d.P.set(P);d.Q.set(Q)}
  if(!d.pistol)clearStock(d,d.P,d.Q,sprint);
}
import { makeClearance, GripPass } from './gripfield8.js';
import { MOBILE } from './platform.js';
// Build contact fields off the render thread; keep at most the current gun's job.
// Worker output has no reference to scene objects or material buffers.
function prepareFields(d,skin){
  d.job?.terminate();d.job=d.pass=null;d.skin=skin;d.solve=null;
  const g=skin.geometry,a=d.geo.attributes,b=g.attributes;
  if(!b.skinIndex||!a.skinIndex||!a.skinWeight||typeof Worker==='undefined')return;
  let job;
  try{job=d.job=new Worker(new URL('./gripfield8.js',import.meta.url),{type:'module'});}
  catch{return;}
  const h={bind:a.position.array,idx:a.skinIndex.array,w:a.skinWeight.array,names:d.sm.skeleton.bones.map(x=>x.name)};
  const tri=g=>g.index?.array||Uint32Array.from({length:g.attributes.position.count},(_,i)=>i);
  const mesh={idx:b.skinIndex.array,bind:b.position.array,tri:tri(g)};
  const hand={bind:a.position.array,tri:tri(d.geo),sides:new Uint8Array(a.position.count)};
  h.groups=new Array(hand.sides.length);
  for(let j=0;j<h.groups.length;j++){
    const u=j*4;let i=u;
    for(let k=u+1;k<u+4;k++)if(h.w[k]>h.w[i])i=k;
    h.groups[j]=h.names[h.idx[i]];hand.sides[j]=h.groups[j].includes('HumanL')?1:2;
  }
  const done=()=>{job.terminate();if(d.job===job)d.job=null;};
  job.onerror=job.onmessageerror=()=>{
    // A lost worker must not leave a deformed glove frozen on the weapon.
    if(d.job===job&&d.pass){
      d.pass=null;d.l=-1;
      const attr=d.clone.attributes.position;
      attr.array.set(d.pressed.array);attr.needsUpdate=true;d.pressed=null;
    }
    done();
  };
  job.onmessage=({data})=>{
    if(d.job!==job||d.skin!==skin)return done();
    if(data?.live)d.pass=new GripPass(job,a.position.array.length);
    else {
      done();if(!data?.fields?.length)return;
      d.solve=makeClearance(h,null,data);
    }
    d.H=new Float32Array(h.names.length*16);d.G=new Float32Array(skin.skeleton.bones.length*16);
    d.pressed={array:d.clone.attributes.position.array.slice()};d.l=-1;d.moved=false;d.prevH=d.prevG=null;
  };
  job.postMessage({hand,mesh,live:MOBILE?h:null});
}
const _handPose=new THREE.Matrix4(),_gunInv=new THREE.Matrix4();
function finishGrip(rig,A,gun){
  const d=rig.contact;if(!d||!A.skin||!A.bones||!gun)return;
  if(d.skin!==A.skin){
    if(d.pressed){d.clone.attributes.position.array.set(d.pressed.array);d.clone.attributes.position.needsUpdate=true;d.pressed=null;d.l=-1;}
    prepareFields(d,A.skin);
  }
  if(!d.solve&&!d.pass)return;
  const a=rig.animator,attr=d.clone.attributes.position,input=d.pressed.array;
  // Follow the actual animation blend, including the outgoing track after a cancel.
  // Non-standard magazines have aliases which need not resemble the action's name.
  let weight=0;
  if(a){
    if(a.act?.track&&/^(?:reload|inspect|checkmag|checkchamber|checkmode|patrol)$/.test(a.act.tag))a.act.track.contact8=true;
    for(const t of a.tracks){
      const active=t.contact8||/^(?:patrol|(?:43_)?look|mag_check|(?:43_)?check|chamber_check|firemode_check|jam_look|reload|hands_(?:in|out)_half|mag_(?:in|out)|charge|catch_end|idle_to_mag|ammo_in)/.test(t.name);
      weight+=((active?1:0)-weight)*t.w;
    }
    weight=Math.max(weight,a.sprintW||0,a.carryW||0);
  }
  // A custom assembly has no precomputed contact map. Keep solving it at rest.
  const blend=d.custom?1:THREE.MathUtils.smoothstep(weight,.001,.24);
  if(!blend){
    d.pass?.clear();
    if(d.moved||d.pressed.needsUpdate){attr.array.set(input);attr.needsUpdate=true;d.pressed.needsUpdate=false;d.moved=false;}
    d.blend=0;return;
  }
  _gunInv.compose(gun.position,gun.quaternion,_one).invert();
  const S=d.sm.skeleton;
  for(let i=0;i<S.bones.length;i++)_handPose.compose(rig.mp[i],rig.mq[i],_one).premultiply(_gunInv).multiply(S.boneInverses[i]).toArray(d.H,i*16);
  for(let i=0;i<A.bones.length;i++)_handPose.copy(A.bones[i].matrixWorld).multiply(A.skin.skeleton.boneInverses[i]).toArray(d.G,i*16);
  if(!d.prevH){d.prevH=d.H.slice();d.prevG=d.G.slice();}
  const same=samePose(d.H,d.prevH)&&samePose(d.G,d.prevG);
  if(d.pass){
    d.pass.apply(d,attr,blend,a?.act||!!a?.handOverlay8,same);
    return;
  }
  if(d.moved&&d.blend===blend&&!d.pressed.needsUpdate&&same)return;
  d.prevH.set(d.H);d.prevG.set(d.G);
  d.peak=d.solve(d.H,d.G,input,attr.array);
  if(blend<1)for(let i=0;i<input.length;i++)attr.array[i]=input[i]+blend*(attr.array[i]-input[i]);
  d.blend=blend;d.pressed.needsUpdate=false;d.moved=true;attr.needsUpdate=true;
}
function samePose(a,b){
  for(let i=0;i<a.length;i++)if(Math.abs(a[i]-b[i])>.000005)return false;
  return true;
}

export class FPRig {
  finishGrip(A,gun){finishGrip(this,A,gun);}
  fitGlove(data,id,hand,pistol,custom){ return this.contactReady=contactReady(this,data,id,hand,pistol,custom); }
  // aim: fpanim.json 的 weapons[W].aim ({off: [x, y, z] SKB 米, kind, pt, …}); 没有时开镜退化成把瞄准骨骼平移到镜头原点
  constructor(ch, data, aim = null, key = null) {
    this.fit=key && sidearmFit(data,key);
    this.aim = aim; this.aimT = 1; this.aimFrom = null; this.S = 1; this.cam = null; this.camQ = new THREE.Quaternion(); this.camOn = false;   // S: 胸腔缩放 (raid 设); camQ: 动画镜头的转动 (Three 镜头局部)
    const lib = ch.lib, n = lib.names.length; this.ch = ch; this.lib = lib;
    this.src = new Int16Array(n).fill(-1); data.bones.forEach((b, k) => { const i = lib.index[b]; if (i !== undefined) this.src[i] = k; });
    const I = data.index; this.k = { weapon: I.weapon, aim: I.aim_camera, fire: I.fireport, mag: I.mod_magazine, cam: I.camera_anim };
    this.LC = lib.index.Base_HumanLCollarbone; this.RC = lib.index.Base_HumanRCollarbone; this.kl = this.src[this.LC]; this.kr = this.src[this.RC];
    this.bindLR = lib.Pb[this.RC].clone().sub(lib.Pb[this.LC]).normalize();
    this.mq = Array.from({ length: n }, () => new THREE.Quaternion()); this.mp = Array.from({ length: n }, () => new THREE.Vector3());
    this.P2 = new Float32Array(data.nb * 3); this.Q2 = new Float32Array(data.nb * 4);
    this.wp = new THREE.Vector3(); this.wq = new THREE.Quaternion();   // 当前枪 (weapon 骨骼) 的模型空间变换
    this.aimP = new THREE.Vector3(); this.wRel = new THREE.Quaternion();
    ch.bones.forEach(b => b.scale.set(1, 1, 1));   // 绑定缩放 1±1e-5 逐级累积会让指尖朝向差 0.3°; 动作数据没有缩放
  }
  // 换瞄具 / 换配件: 开镜偏移从当前的平滑过渡过去 (EFT 的镜头目标也是逐帧逼近)
  setAim(aim, now = false) { this.aimFrom = now || this.cam ? null : this.aimNow(); this.aim = aim; this.aimT = this.aimFrom ? 0 : 1; }
  tickAim(dt) { if (this.aimT < 1) this.aimT = Math.min(1, this.aimT + dt / 0.25); }
  // 镜头现在在哪 (胸腔空间, 换瞄具 / 换枪都从现在的位置接着走)。on: 开着镜; speed: 开镜速度
  tickCam(dt, on, speed = 1) {
    const T = this.aim?.off ? this.aimNow() : null; if (on && !T) { this.cam = null; return; }   // 没有瞄准点的枪走 apply 里的老办法
    const c = this.cam ||= { x: 0, y: 0, z: 0, r: 0, p: null, t: 0, tp: null }, yz = lerpK(on ? AIM_RATE.on * speed : AIM_RATE.off, dt), x = lerpK(on ? AIM_RATE.depth : AIM_RATE.depthOff, dt), r = lerpK(AIM_RATE.roll * speed, dt);
    c.x += ((on ? T.x : 0) - c.x) * x; c.y += ((on ? T.y : 0) - c.y) * yz; c.z += ((on ? T.z : 0) - c.z) * yz; c.r += ((on ? T.r : 0) - c.r) * r; c.p = T?.p || c.p; c.t += ((on ? T.t : 0) - c.t) * lerpK(AIM_RATE.tilt, dt); c.tp = T?.tp || c.tp;
  }
  // 直接摆到开镜的 k 处 (测试 / 拍图从外面改了 raid.aimBlend 时)
  snapCam(k) { const T = this.aim?.off ? this.aimNow() : null; this.cam = T ? { x: T.x * k, y: T.y * k, z: T.z * k, r: T.r * k, p: T.p, t: T.t * k, tp: T.tp } : null; }
  // 眼睛离瞄具 aim 的视线多近 (1 = 正对着, 0 = 离开 span 米)
  sightK(aim, span) { const o = aim?.off, c = this.cam; return !o || !c || !(span > .003) ? null : Math.max(0, 1 - Math.hypot(c.y - o[1], c.z - o[2]) / span); }
  aimNow() {   // {x, y, z 平移, r 绕枪管转正 (弧度), p 转动点, t 机瞄瞄线的俯仰, tp 它的转动点} | null
    const a = this.aim, o = a?.off; if (!o) return null; const n = { x: aimForward(a, this.S), y: o[1], z: o[2], r: a.roll || 0, p: a.pivot || this.aimFrom?.p || null, t: a.tilt || 0, tp: a.tiltAt || this.aimFrom?.tp || null }, f = this.aimFrom;
    if (this.aimT < 1 && f) { const k = smoothstep(this.aimT); for (const c of ['x', 'y', 'z', 'r', 't']) n[c] = f[c] + (n[c] - f[c]) * k; }
    return n;
  }
  // P/Q: 动作模型空间; aimK: 开镜混合 0..1
  // 开镜 (原版): 全部骨骼 (手臂 + 枪) 平移 aim.off × aimK, 不旋转。aim.off 是装枪时按待机第 0 帧算好的常量 (0x65c3498, export_fpanim.aim_info):
  //   y/z 把瞄准点 (红点 / 全息 = reticle_bone ⊗ reticle_local_cm, 机瞄 = iron_aim_camera, 倍镜 = 镜片中心, DVL10 = 配件瞄具 aim) 移到视线上
  //   (AK-74N 高 0.6 cm); x: 红点 = 镜头前 collimator_eye_relief_cm, 机瞄 = weapon 根在镜头后 aim_plane_depth_cm, 倍镜 = 镜片中心在镜头前
  //   min(scope_eye_relief_cm, 镜片直径/2/0.189179), 其它不动。所以呼吸 / 开火动作里枪的晃动在开镜时照样看得见 (原版如此)。
  // rec: 原版后坐 (recoil.js poseRecoil, raid.tickRecoil) {q, t}: 全部骨骼 X → q·X + t (本模型空间), 在开镜平移之前 (武器 tick 0x6785050 起: 绕转动中心转, 再平移)
  apply(P, Q, aimK = 0, gun = null, flash = null, rec = null) {
    const d=this.contact;
    if(d){
      if(d.hold){gripLayer(d,P,Q,this);P=d.P;Q=d.Q;}
      applyContact(d,P,Q);
    }
    if(this.fit){fitSidearm(this.fit,P,Q);P=this.fit.P;Q=this.fit.Q;}
    const lib = this.lib, par = lib.parent, B = this.ch.bones, n = B.length, src = this.src;
    // 动画镜头 (EFT LerpCamera 0x1b713f0: 镜头 localRotation = Camera_animated): 数据里手和枪已换到「镜头不动」的空间, camera_anim = C_ref⁻¹·C(t) →
    // 镜头转动 D = C(t)·C_ref⁻¹ 交给世界镜头 (camQ)。这里先把姿势转回胸腔空间 (X = D·X', 缩放 / 后坐在这个空间做), raid 再给 fp.root 补 D⁻¹ (检视 / 换弹 / 抽枪最多约 10°, 只有转动没有平移)
    const kc = this.k.cam; this.camOn = false;
    if (kc !== undefined && Math.abs(Q[kc * 4 + 3]) < 0.9999999) {
      _qi.set(Q[kc * 4], Q[kc * 4 + 1], Q[kc * 4 + 2], Q[kc * 4 + 3]).premultiply(CAM_REF).multiply(CAM_REF_INV);
      this.camQ.set(_qi.z, _qi.y, -_qi.x, _qi.w); this.camOn = true;   // SKB (前, 上, 右) → Three 镜头局部 (右, 上, 后)
    }
    this.ch.inner.scale.x = this.S;   // 胸腔缩放: 模型 +X = 前; 原点 = 镜头
    if (rec || this.camOn) {
      const P3 = this.P3 || (this.P3 = new Float32Array(this.P2.length)), Q3 = this.Q3 || (this.Q3 = new Float32Array(this.Q2.length)), rt = rec ? rec.t : _zero;
      const rq = this.camOn ? (rec ? _rqd.multiplyQuaternions(rec.q, _qi) : _rqd.copy(_qi)) : rec.q;
      for (let i = 0, j = 0; i < P.length; i += 3, j += 4) {
        _a.set(P[i], P[i + 1], P[i + 2]).applyQuaternion(rq).add(rt); P3[i] = _a.x; P3[i + 1] = _a.y; P3[i + 2] = _a.z;
        _qi.set(Q[j], Q[j + 1], Q[j + 2], Q[j + 3]).premultiply(rq); Q3[j] = _qi.x; Q3[j + 1] = _qi.y; Q3[j + 2] = _qi.z; Q3[j + 3] = _qi.w;
      }
      P = P3; Q = Q3;
    }
    const cam = this.cam, still = cam ? Math.abs(cam.x) + Math.abs(cam.y) + Math.abs(cam.z) + Math.abs(cam.r) + Math.abs(cam.t) < 1e-6 : aimK <= 1e-4; if (cam) aimK = 1; this.tiltNow = 0;   // cam 里已经是走到一半的位置; tiltNow: 这一帧枪为机瞄转过了多少 (raid.gunSight 用)
    if (!still) {
      let ox, oy, oz; const a = cam || this.aimNow();
      if (a) {
        ox = a.x; oy = a.y; oz = a.z;
        const rl = a.r && a.p, tl = a.t && a.tp;
        if (rl || tl) {   // 斜装瞄具: 整把枪和手绕枪管转正 (EFT 0x1ba9bf0), 平移量是转完以后的; 机瞄: 再绕瞄准点压平瞄线。从斜装瞄具换到机瞄时转正角是慢慢退掉的 (永远不到 0), 两个要一起算
          const P4 = this.P4 || (this.P4 = new Float32Array(this.P2.length)), Q4 = this.Q4 || (this.Q4 = new Float32Array(this.Q2.length)), at = rl ? a.p : a.tp; _rqd.setFromAxisAngle(_a.set(1, 0, 0), rl ? a.r * aimK : 0); _b.set(at[0], at[1], at[2]);
          if (tl) { this.tiltNow = a.t * aimK; _qi.setFromAxisAngle(_a.set(0, 0, 1), -this.tiltNow); _rqd.premultiply(_qi); _b.sub(_a.set(tl[0], tl[1], tl[2])).applyQuaternion(_qi).add(_a); }
          for (let i = 0, j = 0; i < P.length; i += 3, j += 4) {
            _a.set(P[i] - at[0], P[i + 1] - at[1], P[i + 2] - at[2]).applyQuaternion(_rqd); P4[i] = _a.x + _b.x; P4[i + 1] = _a.y + _b.y; P4[i + 2] = _a.z + _b.z;
            _qi.set(Q[j], Q[j + 1], Q[j + 2], Q[j + 3]).premultiply(_rqd); Q4[j] = _qi.x; Q4[j + 1] = _qi.y; Q4[j + 2] = _qi.z; Q4[j + 3] = _qi.w;
          }
          P = P4; Q = Q4;
        }
      } else { const k = this.k.aim; ox = -P[k * 3]; oy = -P[k * 3 + 1]; oz = -P[k * 3 + 2]; }
      ox *= aimK; oy *= aimK; oz *= aimK; const P2 = this.P2;
      for (let i = 0; i < P.length; i += 3) { P2[i] = P[i] + ox; P2[i + 1] = P[i + 1] + oy; P2[i + 2] = P[i + 2] + oz; }
      P = P2;
    }
    // 骨架根: 绕最小角度转, 让绑定姿势的两锁骨根落到动作里的锁骨位置 (躯干/头/腿已在蒙皮里塌缩到 Spine3, 这样塌缩点和肩部混合权重的顶点都贴着锁骨)
    const kl = this.kl, kr = this.kr; _a.set(P[kl * 3], P[kl * 3 + 1], P[kl * 3 + 2]); _b.set(P[kr * 3], P[kr * 3 + 1], P[kr * 3 + 2]).sub(_a).normalize();
    _rq.setFromUnitVectors(this.bindLR, _b); _t.copy(lib.Pb[this.LC]).applyQuaternion(_rq); _t.subVectors(_a, _t);
    for (let i = 0; i < n; i++) {
      const k = src[i], p = par[i], mq = this.mq[i], mp = this.mp[i], bone = B[i];
      if (p < 0) { bone.quaternion.copy(_rq).multiply(lib.bindQ[i]); bone.position.copy(lib.bindT[i]).applyQuaternion(_rq).add(_t); mq.copy(bone.quaternion); mp.copy(bone.position); }
      else if (k >= 0) {   // 有动作的骨骼: 局部 = 父骨骼模型变换⁻¹ × 动作模型变换
        mq.set(Q[k * 4], Q[k * 4 + 1], Q[k * 4 + 2], Q[k * 4 + 3]); mp.set(P[k * 3], P[k * 3 + 1], P[k * 3 + 2]);
        _qi.copy(this.mq[p]).invert(); bone.quaternion.copy(_qi).multiply(mq); bone.position.copy(mp).sub(this.mp[p]).applyQuaternion(_qi);
      }
      else { mq.copy(this.mq[p]).multiply(bone.quaternion); mp.copy(bone.position).applyQuaternion(this.mq[p]).add(this.mp[p]); }
    }
    const w = this.k.weapon; this.wp.set(P[w * 3], P[w * 3 + 1], P[w * 3 + 2]); this.wq.set(Q[w * 4], Q[w * 4 + 1], Q[w * 4 + 2], Q[w * 4 + 3]);
    // 原版射击方向 (0x6789f24) 用: 瞄准骨骼当前位置 (含开镜平移) + weapon 骨骼相对参考姿势 (idle 第 0 帧, 29 把同为 SKB (0,0,√½,√½)) 的转动
    const a = this.k.aim; this.aimP.set(P[a * 3], P[a * 3 + 1], P[a * 3 + 2]); this.wRel.copy(this.wq).multiply(WQ_REF_INV);
    // PC 离线端整枪: 瞄准点 = 所装瞄具的 mod_aim_camera (weapon 骨骼局部 SKB 米, tools/export_offline_fp_parts.py), 不用动作骨架自带的瞄准骨骼
    const sl = this.aim?.local; if (sl) this.aimP.set(sl[0], sl[1], sl[2]).applyQuaternion(this.wq).add(this.wp);
    if (gun) { gun.position.copy(this.wp); gun.quaternion.copy(this.wq).multiply(GUN_FIX); }
    if (flash) { const f = this.k.fire; flash.position.set(P[f * 3], P[f * 3 + 1], P[f * 3 + 2]); }
  }
  // 换回程序化手臂前: 骨骼恢复绑定姿势
  reset() { releaseContact(this); const lib = this.lib; this.ch.inner.scale.x = 1; this.ch.bones.forEach((b, i) => { b.position.copy(lib.bindT[i]); b.quaternion.copy(lib.bindQ[i]); b.scale.copy(lib.bindS[i]); }); }
}
