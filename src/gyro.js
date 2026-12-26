// gyro.js - 陀螺仪转视角 (手机 / 平板)。input.js 每帧 take() 拿这一帧该转多少弧度 (现实里转几度就给几度), 灵敏度和倍镜由 raid.js 乘。
//   传感器和画面频率不一：按采样时刻积分，上一段沿用上一次的转速，再有限外推到当前帧；持续出帧时若连续掉采样，只把缺失的角度分几帧追上，避免消息排队造成一顿一冲。
//   左右转 = 绕屏幕竖轴的转动 + 按重力算出来的水平转身, 竖着、斜着、躺着拿都顺手, 过了水平也不会反。
//   rotationRate 的 alpha / beta / gamma 是哪根轴, 标准和文档互相矛盾、各浏览器可能不同: 拿重力方向的变化核对两种说法, 认准为止。
//   手抖: 每秒不到 1.2 度的转动按比例压小, 再快的一点不动。零漂: 放稳不动半秒以上才慢慢校正。
//   事件里只做加减乘, 不新建对象。
const RAD = Math.PI / 180, SOFT = 1.2 * RAD, STILL = 4 * RAD, APPLE = /Macintosh|iPhone|iPad|iPod/.test(globalThis.navigator?.userAgent || '');
// 屏幕转了几度 (90 = 逆时针)。iPhone / iPad 的 screen.orientation.angle 和别家正好相反 (横屏 90 ↔ 270, WebKit 254863; 用户 2026-12-23 真机「反了」), window.orientation 才对; 安卓反过来只认前者 (横着出厂的平板 window.orientation 靠不住)
export function spinAngle(apple = APPLE, scr = globalThis.screen?.orientation?.angle, win = globalThis.orientation) {
  const n = apple ? (Number.isFinite(win) ? win : Number.isFinite(scr) ? -scr : 0) : (Number.isFinite(scr) ? scr : Number.isFinite(win) ? win : 0); return n * RAD;
}
export const GYRO_GAIN = 2;   // 灵敏度 100% = 现实转 1 度、视角转 2 度 (手机没法像真枪那样大幅度转)
// 几倍的镜用哪一档灵敏度 (设置 → 触控)。mag = 0 不开镜, 1 = 机瞄 / 红点 / 全息。倍镜本来就按倍率变慢, 各档在这之上再乘
export const gyroStep = mag => !mag ? 'gyroSensitivity' : mag < 1.5 ? 'gyroAds' : mag < 2.9 ? 'gyro2' : mag < 4.9 ? 'gyro4' : mag < 8.05 ? 'gyro8' : 'gyro9';
export class Gyro {
  constructor() { this.v = [0, 0, 0]; this.g = [0, 0, 0]; this.g0 = [0, 0, 0]; this.bias = [0, 0, 0]; this.mean = [0, 0, 0]; this.err = [0, 0]; this.pa = [0, 0, 0]; this.pb = [0, 0, 0]; this.lead = 0; this.hot = false; this.jit = 1; this.seen = 0; this.order = 0; this.flip = APPLE ? -1 : 1; this.events = 0; this.angle = 0; this.reset(); }
  reset() {
    this.sx = this.sy = this.ox = this.oy = this.wx = this.wy = 0;
    this.lastTake = this.received = this.at = this.stamp = this.offset = 0;
    this.live = false; this.gap = 1 / 60; this.calm = 0; this.hasG = false; this.limit = .028;
    this.clearRecovery();
  }
  clearRecovery() {
    this.pendingTo = this.catchUp = this.remaining = this.debtX = this.debtY = 0;
  }
  // e = devicemotion 事件, now = 收到的时刻 (毫秒)
  event(e, now = performance.now()) {
    const r = e.rotationRate; if (!r || !Number.isFinite(r.alpha) || !Number.isFinite(r.beta) || !Number.isFinite(r.gamma)) return;
    // 回调可能晚一帧，也可能一帧送来两条；积分和外推必须用同一个时钟。
    const stamp = Number.isFinite(e.timeStamp) && e.timeStamp > 0 ? e.timeStamp : now;
    const lastX = this.wx, lastY = this.wy;
    let dt = (stamp - this.stamp) * .001;
    if (this.live && dt < 0 && dt > -.25) return; // 乱序样本不倒拨时钟
    if (!this.live || dt < 0 || dt >= .25) {
      // 恢复前已经显示过的预测不回滚；不跨后台、时钟跳变补角度。
      this.clearRecovery();
      this.sx = this.ox; this.sy = this.oy; this.hasG = false; this.calm = 0;
      this.offset = Math.abs(now - stamp) > 1000 ? now - stamp : 0;
      const ms = e.interval;
      this.gap = ms > 0 && ms < 100 ? Math.max(.004, Math.min(.05, ms > 1 ? ms * .001 : ms)) : 1 / 60;
      dt = 0;
    } else {
      // 用回调到达时间判别断流：浏览器有时一批送来多个间隔正常的旧样本。
      // 画面本身停了就一次补齐；只有画面一直在动、预测已经用完时才需要平摊。
      const silence = (now - this.received) * .001;
      if (silence > Math.max(.055, this.gap * 3.2) && this.lastTake > this.received &&
          (now - this.lastTake) * .001 < silence * .6) {
        this.catchUp = Math.min(.12, Math.max(.05, silence * .75));
        this.pendingTo = now + 18;
      }
      if (dt > .004 && dt < .05) this.gap += (dt - this.gap) * .1;
    }
    this.received = now; this.live = true; this.stamp = stamp; this.at = Math.min(now, stamp + this.offset); this.events++;
    const a = r.alpha * RAD, b = r.beta * RAD, c = r.gamma * RAD, v = this.v; if (this.order === 0) { v[0] = a; v[1] = b; v[2] = c; } else { v[0] = b; v[1] = c; v[2] = a; }
    this.gravity(e, dt, a, b, c); this.drift(dt); this.solve();
    // 正常采样：不拿新读数倒改已经外推过的上一帧。真的丢过一串采样时，
    // 中间的手势未知，用两端的中值，避免急停/换向后还按旧方向补满整段。
    const mid = dt > Math.max(.045, this.gap * 2.6) ? dt * .5 : 0;
    this.sx += lastX * dt + (this.wx - lastX) * mid;
    this.sy += lastY * dt + (this.wy - lastY) * mid;
  }
  gravity(e, dt, a, b, c) {
    const q = e.accelerationIncludingGravity, l = e.acceleration, g = this.g, p = this.g0; if (!q || !Number.isFinite(q.x) || !Number.isFinite(q.y) || !Number.isFinite(q.z)) return;
    const k = this.hasG ? .35 : 1, s = this.flip; p[0] = g[0]; p[1] = g[1]; p[2] = g[2];
    // 重力在设备坐标里的变化 = 重力 × 转速; 两种轴序各算一遍 (过同样的低通, 滞后才对得上), 累计误差小的对。要连着占优才换, 看够了就定死
    if (this.hasG && this.seen < 600) {
      const A = this.pa, B = this.pb, q = dt * .35, hot = a * a + b * b + c * c > .25;
      A[0] += (g[1] * c - g[2] * b) * q - A[0] * .35; A[1] += (g[2] * a - g[0] * c) * q - A[1] * .35; A[2] += (g[0] * b - g[1] * a) * q - A[2] * .35;
      B[0] += (g[1] * a - g[2] * c) * q - B[0] * .35; B[1] += (g[2] * b - g[0] * a) * q - B[1] * .35; B[2] += (g[0] * c - g[1] * b) * q - B[2] * .35; this.hot = hot;
    }
    g[0] += ((q.x - (l?.x || 0)) * s - g[0]) * k; g[1] += ((q.y - (l?.y || 0)) * s - g[1]) * k; g[2] += ((q.z - (l?.z || 0)) * s - g[2]) * k;
    if (this.hasG && dt && this.seen < 600 && this.hot) {
      const A = this.pa, B = this.pb, x = g[0] - p[0], y = g[1] - p[1], z = g[2] - p[2], E = this.err; E[0] = E[0] * .98 + (x - A[0]) ** 2 + (y - A[1]) ** 2 + (z - A[2]) ** 2; E[1] = E[1] * .98 + (x - B[0]) ** 2 + (y - B[1]) ** 2 + (z - B[2]) ** 2;
      this.seen++; this.lead = E[this.order] > E[1 - this.order] * 2.5 ? this.lead + 1 : 0; if (this.seen > 20 && this.lead > 15) { this.order = 1 - this.order; this.lead = 0; }
    }
    this.hasG = true;
  }
  drift(dt) {
    const v = this.v, m = this.mean, b = this.bias, d = Math.abs(v[0] - m[0]) + Math.abs(v[1] - m[1]) + Math.abs(v[2] - m[2]);
    for (let i = 0; i < 3; i++) m[i] += (v[i] - m[i]) * .1;
    this.jit += (d - this.jit) * .1; const p = this.g0, g = this.g, sway = Math.abs(g[0] - p[0]) + Math.abs(g[1] - p[1]) + Math.abs(g[2] - p[2]);
    this.calm = this.jit < .35 * RAD && sway < .03 && Math.abs(v[0]) < STILL && Math.abs(v[1]) < STILL && Math.abs(v[2]) < STILL ? this.calm + dt : 0;   // 手里拿着总有抖动, 到不了这么稳: 不会把慢慢跟枪学成零漂
    const k = this.calm > .5 ? Math.min(1, dt * 2) : 0; for (let i = 0; i < 3; i++) { b[i] += (m[i] - b[i]) * k; v[i] -= b[i]; }
  }
  // 设备轴 → 屏幕轴 (angle = 屏幕转了几度) → 视角的左右 / 上下转速
  solve() {
    const v = this.v, g = this.g, s = Math.sin(this.angle), c = Math.cos(this.angle), rx = v[0] * c - v[1] * s, ry = v[0] * s + v[1] * c, rz = v[2]; let yaw = ry;
    if (this.hasG) {
      const n = Math.hypot(g[0], g[1], g[2]); if (n > 4) { const w = ry + rz * g[2] / n, m = Math.hypot(ry, rz); yaw = w > m ? m : w < -m ? -m : w; }   // 竖着拿 = 绕屏幕竖轴; 越躺平, 在水平面里转也越算; 躺着举过头顶不会反向
    }
    const m = Math.hypot(yaw, rx), k = m < SOFT ? m / SOFT : 1; this.wx = -yaw * k; this.wy = -rx * k;   // 和手指拖动同号: x 正 = 往右, y 正 = 往下
    // 慢转时多覆盖一次漏报；额外外推受 50 ms / 2.9° 双限，甩枪沿用原上限。
    this.limit = Math.max(Math.min(.04, this.gap * 1.7), Math.min(.05, 2.9 * RAD / Math.max(m, SOFT)));
  }
  // 这一帧转多少 → out.x / out.y (弧度)
  take(out, now = performance.now()) {
    if (!this.live) { out.x = out.y = 0; return out; }
    const age = (now - this.at) * .001, f = Math.max(0, Math.min(age, this.limit));
    const step = this.lastTake ? Math.max(0, Math.min(.1, (now - this.lastTake) * .001)) : this.gap; this.lastTake = now;
    let x = this.sx + this.wx * f, y = this.sy + this.wy * f;
    if (this.catchUp) {
      // 分批补发有时横跨两帧。只收到旧读数时至多等 18 ms，避免先倒退再追上。
      if (now < this.pendingTo && age > Math.max(.03, this.gap * 1.8)) {
        out.x = out.y = 0; return out;
      }
      // 只记恢复瞬间还没显示的角度。此后的新输入直接生效，不把匀速转身永久滤成慢半拍。
      this.debtX = x - this.ox; this.debtY = y - this.oy;
      this.remaining = this.catchUp; this.catchUp = 0;
    }
    if (this.remaining > 0) {
      const rest = Math.max(0, this.remaining - step), ratio = rest / this.remaining;
      this.remaining = rest;
      this.debtX *= ratio; this.debtY *= ratio;
      x -= this.debtX; y -= this.debtY;
    }
    if (age >= .25) this.live = false;
    out.x = x - this.ox; out.y = y - this.oy; this.ox = x; this.oy = y; return out;
  }
}
// ---------- 权限 (iPhone / iPad 每次打开网页都要在点击里再要一次; 上次同意过的不再弹窗) ----------
const Motion = () => globalThis.DeviceMotionEvent; let asked = null;
export const gyroHere = () => !!Motion() && globalThis.isSecureContext !== false;
export function askGyro() {
  if (!gyroHere()) return Promise.resolve(false); if (!Motion().requestPermission) return Promise.resolve(true);
  return asked ||= Motion().requestPermission().then(s => s === 'granted', () => false).then(ok => { if (!ok) asked = null; return ok; });
}
export function armGyro(on) {   // 开着陀螺仪刷新网页后: 第一次点屏幕时要权限。on() 说现在开没开
  if (!globalThis.document || !Motion()?.requestPermission) return; let tries = 0;
  const tap = () => { if (asked || !on()) return; if (tries++ > 1) return document.removeEventListener('click', tap, true); void askGyro(); }; document.addEventListener('click', tap, true);
}
