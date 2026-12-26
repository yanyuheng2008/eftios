// breath.js - 屏息。照 PC 离线端 Physical.HoldBreath (GameAssembly 0x27cd4a0) 和三个体力池 (每帧 0x357a8b0), 出处 analysis/roadmap/fill/equip_ops.md
//   开始: 腿部体力 < 15 或氧气 ≤ 15 → 屏不住 (0x3c03150 / 0x1642990); 松手随时停
//   屏着: 只扣氧气, 每秒 BaseHoldBreathConsumption 4 × lerp(HoldBreathStaminaMultiplier 2 → 1, 腿部体力占比) (0x1289070): 腿部体力满 4 点, 空了 8 点。不扣手臂体力 —— 开镜本身照旧扣
//   氧气扣到 0 → 自己松开。松开后等 (1 − 氧气 / 上限) 秒才开始恢复, 每秒 OxygenRestoration 4; 上限 OxygenCapacity 350
//   氧气 < 15 时枪抖得厉害 (0x243c170), 晃动交给 IdleSway 的 oxygen / hold (屏着 × 0.15, 呼吸停在那一刻)
export const BREATH = { capacity: 350, restore: 4, drain: 4, mult: [2, 1], min: 15 };   // TestGlobals config.Stamina
const lerp = (a, b, t) => a + (b - a) * Math.min(1, Math.max(0, t));
export class Breath {
  // skill: 耐力技能 (屏息时间 / 恢复呼吸): 用时系数和恢复系数, 1 = 没加成
  constructor(cfg = BREATH) { this.cfg = cfg; this.oxygen = cfg.capacity; this.holding = false; this.wait = 0; this.held = 0; this.spent = false; }
  get level() { return this.oxygen / this.cfg.capacity; }
  can(stamina) { return stamina >= this.cfg.min && this.oxygen > this.cfg.min; }
  // want: 屏息键按着而且开着镜; stamina / max: 腿部体力。返回 'start' / 'stop' / 'spent' (憋不住了) / ''
  tick(dt, want, stamina, max, { hold = 1, restore = 1 } = {}) {
    const C = this.cfg, was = this.holding; if (!want) this.spent = false;
    if (this.holding) { if (!want) this.holding = false; } else if (want && !this.spent && this.can(stamina)) this.holding = true;
    if (this.holding) {
      this.held += dt; this.oxygen -= C.drain * lerp(C.mult[0], C.mult[1], stamina / Math.max(1, max)) / hold * dt;
      if (this.oxygen <= 0) { this.oxygen = 0; this.holding = false; this.spent = true; }   // 憋完要松开键再按
    }
    if (this.holding) return was ? '' : 'start';
    if (was) { this.held = 0; this.wait = 1 - this.level; return this.spent ? 'spent' : 'stop'; }
    if ((this.wait -= dt) <= 0) this.oxygen = Math.min(C.capacity, this.oxygen + C.restore * restore * dt); return '';
  }
}
