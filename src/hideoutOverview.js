// bunker_2 的剖视相机。位置取自 scene.areas[*].point（世界坐标），不重新排房间。
// 正交角度、缩放边界和标记避让是本作的适配；区域特写用导出的 VCamera。
import { OrthographicCamera, Vector3 } from '../lib/three.module.js';

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const eye = new Vector3(.48, .78, .62).normalize();
const right = new Vector3(eye.z, 0, -eye.x).normalize();
const up = new Vector3().crossVectors(eye, right);
const center = (lo, hi) => (lo + hi) / 2;

export class HideoutOverview {
  constructor(areas, hasName) {
    this.camera = new OrthographicCamera(-1, 1, 1, -1, .1, 115);
    this.camera.position.copy(eye).multiplyScalar(55);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateMatrixWorld();
    this.points = [];
    for (const [id, a] of Object.entries(areas)) {
      if (!a.point || !hasName(+id)) continue;   // 不给节日占位、武器架反面再放一个按钮
      const v = new Vector3(...a.point);
      this.points.push({ type: +id, u: v.dot(right), v: v.dot(up) });
    }
    const xs = this.points.map(p => p.u), ys = this.points.map(p => p.v);
    this.l = Math.min(...xs) - 2.5; this.r = Math.max(...xs) + 2.5;
    this.b = Math.min(...ys) - 2.2; this.t = Math.max(...ys) + 2.2;
    this.zoom = 1; this.width = this.height = 0; this.revision = 0;
    this.cx = center(this.l, this.r); this.cy = center(this.b, this.t);
    this.focus = new Vector3();
  }
  resize(w, h) {
    if (!w || !h || (w === this.width && h === this.height)) return;
    this.width = w; this.height = h;
    this.size = Math.round(clamp(Math.min(w / 30, h / 17), 30, 54));
    this.sx = w * .50; this.sy = h * .473;
    this.fitScale = Math.min(w * .91 / (this.r - this.l), h * .785 / (this.t - this.b));
    this.update();
  }
  fit() {
    this.zoom = 1; this.cx = center(this.l, this.r); this.cy = center(this.b, this.t);
    this.update();
  }
  // 在缩放中心不漂移的前提下组合双指缩放与平移
  move(factor, x, y, dx = 0, dy = 0) {
    const old = this.scale;
    this.zoom = clamp(this.zoom * factor, 1, 4.5);
    const inv = 1 / (this.fitScale * this.zoom);
    this.cx += (x - this.sx) * (1 / old - inv) - dx * inv;
    this.cy -= (y - this.sy) * (1 / old - inv) - dy * inv;
    this.update();
  }
  update() {
    const cam = this.camera, k = this.scale = this.fitScale * this.zoom;
    const padX = (this.r - this.l) / (2 * this.zoom), padY = (this.t - this.b) / (2 * this.zoom);
    this.cx = clamp(this.cx, this.l + padX, this.r - padX);
    this.cy = clamp(this.cy, this.b + padY, this.t - padY);
    cam.left = this.cx - this.sx / k; cam.right = cam.left + this.width / k;
    cam.top = this.cy + this.sy / k; cam.bottom = cam.top - this.height / k;
    cam.updateProjectionMatrix();
    this.focus.copy(right).multiplyScalar(this.cx).addScaledVector(up, this.cy);
    this.focus.addScaledVector(eye, (1.55 - this.focus.y) / eye.y);
    this.revision++;
    this.onChange?.();
  }
  markers() {
    const dots = this.points.map(p => {
      const u = this.sx + (p.u - this.cx) * this.scale, v = this.sy - (p.v - this.cy) * this.scale;
      return { type: p.type, u, v, x: u, y: v };
    });
    // 在屏幕像素空间只拆开相碰的点；仍以引线指向真实位置。尤其是太阳能/发电机及安保/Scav。
    const gap = this.size + 5;
    for (let n = 0; n < 40; n++) {
      let moved = false;
      for (let i = 1; i < dots.length; i++) for (let j = 0; j < i; j++) {
        const a = dots[i], b = dots[j], dx = a.x - b.x, dy = a.y - b.y;
        if (Math.abs(dx) >= gap || Math.abs(dy) >= gap) continue;
        moved = true;
        if (Math.abs(dx) > Math.abs(dy)) {
          const d = ((dx > 0 ? gap : -gap) - dx) * .501; a.x += d; b.x -= d;
        } else {
          const d = ((dy > 0 ? gap : -gap) - dy) * .501; a.y += d; b.y -= d;
        }
      }
      if (!moved) break;
    }
    return dots;
  }
}

// 一套手势同时支持鼠标、触屏和手写笔。拖图松手不穿透到建筑，双指收回一指不中断。
// 捕获限定在该元素内；面板出现或退出时销毁节点即可清理。
export function mapGestures(node, view) {
  const pts = new Map();
  let drag = false, start;
  const state = () => {
    const [a, b = a] = pts.values();
    return { x: center(a.x, b.x), y: center(a.y, b.y), distance: Math.hypot(a.x - b.x, a.y - b.y) };
  };
  node.addEventListener('touchstart', e => e.stopPropagation(), { passive: true });
  node.addEventListener('wheel', e => {
    e.preventDefault(); view.move(Math.exp(-clamp(e.deltaY, -200, 200) * .002), e.clientX, e.clientY);
  }, { passive: false });
  node.onpointerdown = e => {
    if (e.button !== 0 || pts.size >= 2) return;
    const point = { x: e.clientX, y: e.clientY };
    pts.set(e.pointerId, point);
    if (pts.size === 1) { drag = false; start = point; } else drag = true;
    (e.target.closest('button') || node).setPointerCapture(e.pointerId);
  };
  node.onpointermove = e => {
    if (!pts.has(e.pointerId)) return;
    if (!drag && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 6) return;
    drag = true;
    const prev = state();
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const cur = state();
    view.move(prev.distance > 1 ? cur.distance / prev.distance : 1, prev.x, prev.y, cur.x - prev.x, cur.y - prev.y);
  };
  node.onpointerup = node.onpointercancel = node.onlostpointercapture = e => pts.delete(e.pointerId);
  node.addEventListener('click', e => { if (drag && e.detail !== 0) e.stopPropagation(); }, true);
}
