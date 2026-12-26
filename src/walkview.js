// 站立走路的眼位变化。玩家 MOVE 八向的 24 个片段与已加载的 pcMotion 同名且同 ID；
// 只取身体相机骨相对本圈平均的上下、左右，不改眼高基准、前移、枪或朝向。
import { evalTree } from './pcmotion.js';

export class WalkView {
  constructor(bank) {
    this.bank = bank;
    this.eye = bank.meta.bones.indexOf('Camera_animated_3rd');
    this.weights = new Map();
    this.means = new Map();
    this.up = this.right = this.amount = this.mix = 0;
  }
  sample(phase, x, z, speed) {
    const { bank, eye, weights } = this, { data, meta, n } = bank;
    const m = Math.max(Math.abs(x), Math.abs(z));
    if (eye < 0 || !meta.states?.MOVE || !m) return false;
    weights.clear();
    evalTree(meta.states.MOVE.tree, { Direct_X:x/m, Direct_Y:z/m, Speed:speed, Level:1 }, weights);
    const stride = n * 7;
    let up = 0, right = 0;
    for (const [name, w] of weights) {
      const c = meta.clips[name];
      if (!c || c.frames < 2) return false;
      const count = c.frames - 1, start = c.offset + eye * 7;
      let avg = this.means.get(name);
      if (!avg) {
        let y = 0, z = 0;
        for (let i = 0, j = start; i < count; i++, j += stride) { y += data[j+1]; z += data[j+2]; }
        this.means.set(name, avg = [y/count, z/count]);
      }
      const f = (phase - Math.floor(phase)) * count, i = Math.floor(f), k = f - i, j = start + i * stride;
      up += w * (data[j+1] * (1-k) + data[j+stride+1] * k - avg[0]);
      right += w * (data[j+2] * (1-k) + data[j+stride+2] * k - avg[1]);
    }
    this.up = up; this.right = right;
    return weights.size > 0;
  }
  update(p, ads, dt) {
    const clock = p.walkClock, k = -Math.expm1(-dt * 14);
    // 蹲姿部分片段不同，开镜还有单独跟随；未确认的路径仍用原曲线。
    const stand = !p.crouch && !p.prone && !p.poseTransition && !p.poseEye && !p.sprint && p.grounded;
    const active = stand && clock && this.sample(p.gait / 2, p.inp.x, p.inp.z, clock.S);
    this.mix += ((stand && (!clock || active) ? 1 - ads : 0) - this.mix) * k;
    this.amount += ((active ? clock.ratio : 0) - this.amount) * k;
  }
}
