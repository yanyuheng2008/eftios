// perfseg.js - 一帧里每一小步花了多久 / 传了多少字节 (perflog.js 收集; 不引用任何东西, 谁都能 import)
//   用法: seg.start() 之后每做完一步 seg.at(号), 从上一次记号到现在的时间就算在这一步头上。没人收的时候 (on = false) 只有一次判断
export const STEPS = ['输入', '玩家', '人机', '门和地图', '镜头和枪', '可见性', '界面', '姿势和雷达', '解析', '可见集', '放行', '遮挡图', '剔除循环', '挑墙', '合批收尾', '传贴图', '遮挡别的', '画前', '画世界', '曝光读回'];   // 日志按下标存: 只能在末尾加, 不能插中间 (旧日志少后面几项)
export const COUNTS = ['矩阵KB', '索引KB', '几何KB', '贴图KB', '实例', '寻路ms', '寻路次', '寻路面'];
export const seg = {
  on: false, last: 0, v: new Float64Array(STEPS.length), n: new Float64Array(COUNTS.length),
  start() { if (this.on) this.last = performance.now(); },
  at(i) { if (!this.on) return; const t = performance.now(); this.v[i] += t - this.last; this.last = t; },
  add(i, k) { if (this.on) this.n[i] += k; },
  clear() { this.v.fill(0); this.n.fill(0); },
};
// 固定的一小段算术: 同一台机器上应该每次一样久。变长 = 处理器降频 / 被别的抢了, 不是游戏的活变多
const _cal = new Float64Array(256);
export function calibrate(n = 400000) { const a = _cal; let x = 1; const t = performance.now(); for (let i = 0; i < n; i++) { x = x * .999 + a[i & 255]; a[i & 255] = x * .5; } return performance.now() - t + (x > 1e9 ? 1 : 0); }
