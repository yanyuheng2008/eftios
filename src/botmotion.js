// botmotion.js - PC 离线端原版第三人称 Bot 动画层 (BaseBotAnimController / Player_anim_controller GUI 层), 叠在 Lite 移动动作上。
// 数据: assets/characters/botmotion.{json,bin} (tools/export_botmotion.py), 布局与 bodymotion 相同 (79 骨局部 t+q, 米)。
// 原版控制器结构见 analysis/body_anim/controllers/basebot.json:
//   (Base Layer 的移动 / 转身 / 跳跃在 pcmotion.js)
//   L5 Additive_Aiming  Aiming 2D 简单方向混合: DeltaRotation x ∈ {−45, 0, 45}, Aim_angle y ∈ {−90 (top), 0, 90 (down)}
//   L7 Additive_FullBody Breath (idle_breathe_additive, 状态速度 1.5)
//   L2 UtilityOperation Idle_Reload_Utility (idle_to_reload_Utility_Additive, 状态速度 0.5)
//   GUI 层 GUI_IDLE: UI_WeaponType −1/2 → inv_idle_hands_down, 0/1 → inv_idle
// Unity 叠加层的参考帧 = 片段第 0 帧 (原版导入设置默认; 导出时核对过 8 个瞄准片段第 0 帧与 idle_aim 逐骨 0.0000°)。
// 叠加按父骨空间: L = (clip(t) × clip(0)⁻¹)^w × L, 位移 += (clip(t) − clip(0))·w。
import * as THREE from '../lib/three.module.js';
const clamp01 = x => x < 0 ? 0 : x > 1 ? 1 : x;
const _q = new THREE.Quaternion(), _r = new THREE.Quaternion(), _d = new THREE.Quaternion(), _i = new THREE.Quaternion();
const AIM_DIRS = { c: [0, 0], top: [0, -90], down: [0, 90], left: [-45, 0], right: [45, 0], top_l: [-45, -90], top_r: [45, -90], down_l: [-45, 90], down_r: [45, 90] };
export const BOT_CFG = {
  breathSpeed: 1.5,   // 原版 Breath 状态速度
  reloadSpeed: 0.5,   // 原版 Idle_Reload_Utility 状态速度
};

import { writeAimGrid } from './aimGrid.js';
// 诊断视图与实际应用的瞄准层共用九向权重。
export function aimWeights(deltaRotDeg, aimAngleDeg) {
  const weights = writeAimGrid(new Float64Array(9), deltaRotDeg, aimAngleDeg);
  return AIM_NAMES.map((name,i)=>[name,weights[i]]).filter(([,w])=>w>1e-6);
}

const AIM_NAMES = ['top_l', 'top', 'top_r', 'left', 'c', 'right', 'down_l', 'down', 'down_r'];   // 顺序同 aimWeights

export class BotMotionLayers {
  constructor(bank) {
    this.bank = bank; this.n = bank.n; this.turnW = 0; this.turnPhase = 0; this.turnDir = 1; this.breath = Math.random(); this.reloadW = 0; this.reloadT = 0; this.lastYaw = null; this.gui = 0;
    // 静态叠加片段 (5 帧, 末帧 = 偏移姿势): 预先算 末帧 × 首帧⁻¹
    this.delta = {};
    for (const [k, c] of Object.entries(bank.meta.clips)) if (c.kind === 'additive' && c.frames <= 8) this.delta[k] = this.deltaAt(c, c.frames - 1);
    this.aim = AIM_NAMES.map(d => d === 'c' ? null : [this.delta['aim_' + d], this.delta['aim_low_' + d]]); this.aimW = new Float64Array(9); this.whole = [];
  }
  // 这一帧用到的层和权重 (只有测试 / 调试读, 读的时候才拼): whole = 整姿覆盖的那几种
  get layers() { return this.whole || [...AIM_NAMES.map((d, i) => ['aim_' + d, this.aimW[i]]).filter(([, w]) => w > 1e-6), ['breathe', 1], ...(this.reloadW > 0 ? [['reload_body', this.reloadW]] : [])]; }
  deltaAt(c, f) {
    const d = this.bank.data, n = this.n, o0 = c.offset, o1 = c.offset + f * n * 7, out = new Float32Array(n * 7);
    for (let j = 0; j < n; j++) {
      const a = o0 + j * 7, b = o1 + j * 7; _q.fromArray(d, a + 3); _r.fromArray(d, b + 3); _d.copy(_r).multiply(_q.invert());
      if (_d.w < 0) { _d.x = -_d.x; _d.y = -_d.y; _d.z = -_d.z; _d.w = -_d.w; }
      out[j * 7] = d[b] - d[a]; out[j * 7 + 1] = d[b + 1] - d[a + 1]; out[j * 7 + 2] = d[b + 2] - d[a + 2]; _d.toArray(out, j * 7 + 3);
    }
    return out;
  }
  // 叠加一份 (位移, 四元数) 差值, 权重 w
  addDelta(ch, D, w) {
    if (w <= 1e-5) return;
    for (let j = 0; j < this.n; j++) {
      const o = j * 7; _d.fromArray(D, o + 3); if (_d.w > 0.999999) { if (!D[o] && !D[o + 1] && !D[o + 2]) continue; }
      _i.identity().slerp(_d, w); ch.L[j].premultiply(_i).normalize();
      const p = ch.bones[j].position; p.x += D[o] * w; p.y += D[o + 1] * w; p.z += D[o + 2] * w;
    }
  }
  // 循环叠加片段在 t 秒 (呼吸)
  addClip(ch, key, t, w) {
    const c = this.bank.meta.clips[key]; if (!c || w <= 1e-5) return;
    const d = this.bank.data, n = this.n, f = (t * c.rate) % (c.frames - 1), i = Math.floor(f), a = f - i, i1 = Math.min(c.frames - 1, i + 1);
    for (let j = 0; j < n; j++) {
      const z = c.offset + j * 7, A = c.offset + (i * n + j) * 7, B = c.offset + (i1 * n + j) * 7;
      _q.fromArray(d, A + 3); _r.fromArray(d, B + 3); _q.slerp(_r, a); _r.fromArray(d, z + 3); _d.copy(_q).multiply(_r.invert());
      if (_d.w > 0.9999999) continue;
      _i.identity().slerp(_d, w); ch.L[j].premultiply(_i).normalize();
    }
  }
  // s: 与 Character.update 相同的状态; 在 BodyAnimator (Lite 移动) 之后、武器握持 IK 之前调用
  update(ch, dt, s) {
    const M = this.bank, low = clamp01(ch.crouchK ?? 0), stand = 1 - low;
    if (s.gui && M.meta.clips.gui_idle) {
      // 菜单 / 部署界面人物: 原版 GUI 层整姿覆盖 (不叠呼吸 / 瞄准)
      this.gui += dt; const key = s.gui === 'unarmed' ? 'gui_idle_unarmed' : 'gui_idle', c = M.meta.clips[key];
      M.apply(ch, key, this.gui / c.duration, 1, true); this.whole = [[key, 1]]; return;
    }
    // 原地转身 (Base Layer Turn_*_90_Aim) 在 pcmotion.js 的状态机里 (原版: DeltaRotation 超过 ±45° 才转, 根运动转过身体)
    // 趴姿没有这几层: 0.15 秒淡出 / 淡入, 不一帧拿掉
    const low1 = s.prone || s.poseTransition, on = this.on = Math.max(0, Math.min(1, (this.on ?? (low1 ? 0 : 1)) + (low1 ? -dt : dt) / .15)); if (!(on > 0)) { this.whole = []; return; } this.whole = null;
    // ---- Additive_Aiming: Aim_angle = −俯仰 (度, 上为负), DeltaRotation = 上身相对身体的偏航 (Bot 正对目标 → 0)
    // 权重和 aimWeights 同一算式, 写进固定数组, 不新建
    const W = writeAimGrid(this.aimW, s.deltaRotation || 0, -(s.pitch || 0) * 180 / Math.PI);
    for (let i=0; i<9; i++) {
      const w = W[i];
      if (!(w > 1e-6) || i === 4) continue; const D = this.aim[i];
      if (stand > 1e-3) this.addDelta(ch, D[0], w * stand * on);
      if (low > 1e-3) this.addDelta(ch, D[1], w * low * on);
    }
    // ---- UtilityOperation Idle_Reload_Utility: 换弹期间上身前压 (状态速度 0.5 → 0.27 s 到位)
    if (s.reloading) { this.reloadT += dt; this.reloadW = clamp01(this.reloadT * BOT_CFG.reloadSpeed / 0.1333); }
    else { this.reloadT = 0; this.reloadW = Math.max(0, this.reloadW - dt / 0.2); }
    if (this.reloadW > 0) { this.addDelta(ch, this.delta.reload_body, this.reloadW * stand * on); this.addDelta(ch, this.delta.reload_body_low, this.reloadW * low * on); }
    // ---- Additive_FullBody Breath (循环, 速度 1.5)
    this.breath += dt * BOT_CFG.breathSpeed;
    this.addClip(ch, 'breathe', this.breath, stand * on); this.addClip(ch, 'breathe_low', this.breath, low * on);
  }
}
