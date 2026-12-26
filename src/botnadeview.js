// botnadeview.js - 人机掏雷、拔销、投掷的第三人称动作, 和手里那颗雷。动作 = 离线端 Bot 动画控制器 Weapon 层真正播的四段 (tools/export_bot_nade_anims.py → characters/nade.{bin,json}):
//   idle_weapon_out 收枪 → idle_weapon_in 掏雷 → nade_start (fire_start) 拔销、手往后引 → nade_throw (fire_1) 甩出去 → idle_weapon_in 枪拿回来
// 时刻跟着 botnade.js 的 windOf (拔销 / 出手 / 手空出来); 雷的模型 = 丢出去那颗同一份, 挂在右手掌骨下 (json 的 hold)。
import * as THREE from '../lib/three.module.js';
const IN = .12, OUT = .2, FADE = .15, clamp = v => v < 0 ? 0 : v > 1 ? 1 : v, PIN = .3205, FLY = .4836, HIDE = .72, SHOW = .3;   // 控制器事件: 拔销在 fire_start 的 0.24, 出手在 fire_1 的 0.537; 枪在收枪动作走到七成时离手 (手垂到腰边), 拿回来时三成 (掏的那下)

export function poseAt(w, t) {   // → { clip, u 0..1, gun 枪在手里, nade 雷在手里 }
  const start = w.pin - PIN, go = w.fire - FLY, back = w.fire + .9 - FLY, S = w.stow;
  if (t < S) return { clip: 'idle_weapon_out', u: t / S, gun: t / S < HIDE, nade: false, hand: clamp((HIDE - .05 - t / S) / .4) };   // hand: 左手扶枪的程度, 随收枪松开、拿回来时再扶上
  if (t < start) { const u = Math.min(1, (t - S) / 1); return { clip: 'idle_weapon_in', u, gun: false, nade: u > SHOW }; }
  if (t < go) return { clip: 'nade_start', u: (t - start) / (go - start), gun: false, nade: true };
  if (t < back) return { clip: 'nade_throw', u: (t - go) / .9, gun: false, nade: t < w.fire };
  const u = Math.min(1, (t - back) / 1); return { clip: 'idle_weapon_in', u, gun: u > SHOW, nade: false, hand: clamp((u - SHOW - .05) / .4) };
}

export class NadeView {
  constructor(bot) { this.b = bot; this.act = { clip: null, t: 0, w: 0, from: null, ft: 0, k: 1, hand: 1 }; this.model = null; this.id = null; }
  // 每帧 (ai.js animate): op = 正在扔的那一颗 (没有 = null)。返回给 characters.js 的 s.action
  pose(op, dt) {
    const A = this.act, ch = this.b.char; if (!ch?.lib.nade) return null;
    if (!op) { if (this.id || this.gun === false) this.hold(null, true); if (!(A.w > 0)) { A.clip = A.from = null; return null; } A.hand = 1; A.w = Math.max(0, A.w - dt / OUT); return A.w > 0 ? A : null; }   // 扔到一半去躲雷 / 做完了: 淡出
    const p = poseAt(op.w, op.t), end = op.w.done - op.t; if (p.clip !== A.clip) { A.from = A.w > 0 ? A.clip : null; A.ft = A.t; A.k = 0; } A.k = Math.min(1, A.k + dt / FADE); if (A.k >= 1) A.from = null; A.clip = p.clip; A.t = p.u; A.hand = p.hand ?? 1; A.w = Math.min(1, op.t / IN, end / OUT); this.hold(p.nade ? op.id : null, p.gun); return A;
  }
  hold(id, gun) {
    const ch = this.b.char; if (gun !== this.gun) { this.gun = gun; if (!ch.dead) ch.gun.visible = gun; } if (id === this.id) return; this.id = id; this.model?.removeFromParent(); if (!id) return;
    const h = ch.lib.nade.meta.hold[id], items = this.b.world?.items; if (!h || !items) return; if (this.model?.userData.nade !== id) { const g = this.model = new THREE.Group(); g.userData.nade = id; g.position.fromArray(h.p); g.quaternion.fromArray(h.q); g.add(items.create(id, 1)); }
    ch.bones[ch.lib.index.Base_HumanRPalm].add(this.model);
  }
  die() { this.model?.removeFromParent(); this.id = null; this.gun = undefined; this.act.w = 0; this.act.clip = this.act.from = null; }
}
