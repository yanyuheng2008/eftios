// freelook.js - 自由查看 (小眼睛 / 鼠标中键): 按住时转的是头, 身体朝向、移动方向、枪口都不动; 松手后镜头转回枪的方向
// 照 PC 离线端 Player.Look 0x402a950 (analysis/freelook/REPORT.md)。角度单位: 度; h 往右为正, v 往下为正 (和离线端 HeadRotation 一样)
//   左右 ±40、上 50、下 20 = EFTHardSettings +0x348 / +0x350; 开镜时左右 ×0.7 (+0x358); 头偏到边上时往下看不了那么多: v × (1 − (h / 上限)²)
//   冲刺中、镜头已经低过 50° 时不能再往下; 松手: 每帧 h, v × (1 − 15·dt), 小于 0.01° 归零
// 镜头 = 身体的镜头 × 头 (右乘, 离线端 PWA 0x1b71a8a); 手和枪挂在镜头上, 所以反过来补一个逆变换, 它们就留在身体朝向上
import * as THREE from '../lib/three.module.js';

export const LOOK = { side: 40, up: 50, down: 20, aim: .7, back: 15, eps: .01, steep: 50 };
const D = 180 / Math.PI, clamp = (v, a, b) => v < a ? a : v > b ? b : v;

export class FreeLook {
  constructor() {
    this.h = this.v = this.pitch = 0;   // pitch = 实际用的上下角 (v 按左右偏了多少收过)
    this.on = false;                    // 正在用头看 (离线端 MouseLookControl): 按住而且动过
    this.side = LOOK.side; this.wide = 0;   // 现在的左右上限; wide 0..1: 不用画中画的倍镜要先退出放大 (raid.js)
    this.q = new THREE.Quaternion(); this.inv = new THREE.Quaternion(); this.euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this.kept = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3(), new THREE.Quaternion()]; this.held = null; this.heldVm = null;
  }
  get active() { return this.h !== 0 || this.v !== 0; }
  // 每帧一次。dx 往右、dy 往下 (弧度); p = 玩家 (身体的 pitch, 弧度, 往上为正), 写回 p.headYaw / p.headPitch (头相对身体, 弧度)
  tick(dt, hold, dx, dy, aiming, p) {
    if (!hold) this.on = false; else if (dx || dy) this.on = true;
    // 开镜上限从 40 收到 28: 离线端一帧夹过去, 这里按回正的速度收, 镜头不跳
    const k = Math.min(1, LOOK.back * dt), side = LOOK.side * (aiming ? LOOK.aim : 1); this.side = Math.abs(this.h) > side ? Math.max(side, this.side + (side - this.side) * k) : side;
    const down = p.sprint && -(p.pitch + p.headPitch) * D >= LOOK.steep ? Math.max(0, this.v + (0 - this.v) * k) : LOOK.down;
    if (this.on) { this.h = clamp(this.h + dx * D, -this.side, this.side); this.v = clamp(this.v + dy * D, -LOOK.up, down); }
    else if (this.active) { this.h = Math.abs(this.h) > LOOK.eps ? this.h * (1 - k) : 0; this.v = Math.abs(this.v) > LOOK.eps ? this.v * (1 - k) : 0; }
    this.wide += ((this.on ? 1 : 0) - this.wide) * k; if (!this.on && this.wide < .002) this.wide = 0;
    this.solve(p);
  }
  solve(p) {
    if (!this.active) { if (this.pitch || p.headYaw || p.headPitch) { this.pitch = p.headYaw = p.headPitch = 0; this.q.identity(); this.inv.identity(); } return; }
    const r = this.h / this.side; this.pitch = this.v > 0 ? this.v * (1 - Math.min(1, r * r)) : this.v;
    const yaw = this.h / D, down = this.pitch / D; this.q.setFromEuler(this.euler.set(-down, -yaw, 0)); this.inv.copy(this.q).invert();
    // 头真正看着的方向 (身体低着头 / 仰着头时, 左右转是绕着镜头自己的竖轴)
    const x = Math.sin(yaw) * Math.cos(down), y = -Math.sin(down), z = -Math.cos(yaw) * Math.cos(down), c = Math.cos(p.pitch), s = Math.sin(p.pitch), Y = y * c - z * s, Z = y * s + z * c;
    p.headYaw = Math.atan2(-x, -Z); p.headPitch = Math.asin(clamp(Y, -1, 1)) - p.pitch;
  }
  // 这一帧身体的镜头、手和枪都摆好、子弹也打完以后: 镜头转到头的方向, 手和枪 (挂在手部镜头上) 留在原处
  apply(camera, hands, vm) {
    if (!this.active) return; const K = this.kept; camera.quaternion.multiply(this.q);
    if (hands) { K[0].copy(hands.position); K[1].copy(hands.quaternion); hands.position.applyQuaternion(this.inv); hands.quaternion.premultiply(this.inv); } this.held = hands;
    if (vm) { K[2].copy(vm.position); K[3].copy(vm.quaternion); vm.position.applyQuaternion(this.inv); vm.quaternion.premultiply(this.inv); } this.heldVm = vm;
  }
  // 下一帧镜头重新按身体摆之前: 手和枪先放回去 (手电、手雷出手点这些在摆手之前就要用它们的位置)
  restore() {
    const K = this.kept; if (this.held) { this.held.position.copy(K[0]); this.held.quaternion.copy(K[1]); this.held = null; } if (this.heldVm) { this.heldVm.position.copy(K[2]); this.heldVm.quaternion.copy(K[3]); this.heldVm = null; }
  }
  reset(p) { this.on = false; this.h = this.v = this.wide = 0; this.solve(p); }
}
// 眼睛看着的方向 (按交互键、闪光弹晃不晃眼都按它; 没转头时 = p.forward())
export function sightDir(p) { if (!p.headYaw && !p.headPitch) return p.forward(); const yaw = p.yaw + p.headYaw, a = p.pitch + p.headPitch, c = Math.cos(a); return { x: -Math.sin(yaw) * c, y: Math.sin(a), z: -Math.cos(yaw) * c }; }
