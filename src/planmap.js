// planmap.js - 俯视平面图: 地图页 (raidMapView.js) 和左上角雷达 (hud.js) 共用一份底图。
// 数据 = game/assets/planmaps/<图>/ (tools/export_plan_maps.py 从离线端场景生成): plan.json + 按楼层、按缩放级别切好的 512 像素图块。
//   Plan      读数据、按需载图块 (最近用过的留在内存)、判断玩家在哪一层、把任意范围画到画布上
//   PlanView  能拖动 / 缩放 / 切楼层 / 打标记的大地图 (战局里和局外都用)
//   Radar     圆形雷达: 底图只在走远了才重画一次, 平时每帧只转一下 (CSS transform), 上面一层小画布画撤离点 / 任务点 / 北
// 图上右 = +x, 下 = +z, 上 = 正北 (−z), 和离线端 LevelSettings.NorthDirection 一致。
import { readSafe, writeSafe } from './saveStore.js';
const ROOT = './assets/planmaps/', FONT = 'Bender,"Microsoft YaHei","PingFang SC",sans-serif';
const RADAR_TILES = 16, VIEW_TILES = 64;   // 内存里最多留几块 (一块约 1 MB): 平时只有雷达在用, 打开大地图时放宽, 关掉就收回
const plans = new Map();
const DIR = { factory4_night: 'factory4_day', ground_zero_high: 'ground_zero' };   // 日夜共用一份
export const planDir = map => DIR[map] || map;
// 一张图的平面图, 没有数据的图返回 null
export function loadPlan(map) {
  const dir = planDir(map); if (!plans.has(dir)) plans.set(dir, fetch(ROOT + dir + '/plan.json').then(r => r.ok ? r.json() : null).then(j => j && new Plan(ROOT + dir + '/', j)).catch(() => null)); return plans.get(dir);
}

export class Plan {
  constructor(base, j, { max = RADAR_TILES, image = null } = {}) {
    Object.assign(this, { base, ppm: j.ppm, tile: j.tile, box: j.box, size: j.size, levels: j.levels, labels: j.labels || [], max }); this.image = image || loadImage; this.tiles = new Map(); this.listeners = new Set(); this.clock = 0; this.since = 0;
    this.floors = j.floors.map(f => ({ k: f.k, name: f.name, has: f.tiles ? f.tiles.map(l => new Set(l.map(([x, y]) => x + '_' + y))) : null })); this.floorBy = new Map(this.floors.map(f => [f.k, f]));
    this.regions = (j.regions || []).map(r => ({ b: r.b, m: Uint8Array.from(atob(r.m), c => c.charCodeAt(0)), f: r.f, u: !!r.u }));
  }
  get w() { return this.box[2] - this.box[0]; } get h() { return this.box[3] - this.box[1]; }
  // 在哪栋楼里 (没有分层的地方 = null)
  regionAt(x, z) {
    for (const r of this.regions) { const [x0, z0, w, h] = r.b, i = Math.floor(x - x0), j = Math.floor(z - z0); if (i < 0 || j < 0 || i >= w || j >= h) continue; const n = j * w + i; if (r.m[n >> 3] >> (n & 7) & 1) return r; }
    return null;
  }
  // 站在这个位置和高度是第几层: 这栋楼里脚下最近的那一层 (楼梯上走到离上一层 1 米以内才算上一层)
  floorAt(x, y, z) {
    const r = this.regionAt(x, z); if (!r) return 0;
    if (r.u) return y < r.f[0][1] + 2.5 ? r.f[0][0] : 0;   // 山洞 / 地堡: 头顶是山, 站在山上不算
    let k = r.f[0][0]; for (const [f, h] of r.f) if (y > h - 1) k = f; return k;
  }
  onload(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  // 图块: 没载过就开始载, 返回已经能画的图 (没好 = null)
  get(k, z, i, j) {
    const f = this.floorBy.get(k); if (!f || i < 0 || j < 0 || i * this.tile >= this.size[0] >> z || j * this.tile >= this.size[1] >> z || f.has && !f.has[z]?.has(i + '_' + j)) return undefined;
    const id = 'f' + k + '/' + z + '_' + i + '_' + j; let t = this.tiles.get(id);
    if (!t) { t = { img: null, used: 0, keep: z === this.levels - 1 }; this.tiles.set(id, t); this.image(this.base + id + '.webp').then(img => { if (this.tiles.get(id) !== t) return img.close?.(); t.img = img; this.trim(); for (const fn of this.listeners) fn(); }, () => { t.bad = true; }); this.trim(); }
    t.used = ++this.clock; return t.img;
  }
  // 超出上限就放掉最久没用的; 最近一次画面用到的不放 (大屏一屏的块可能就比上限多)
  trim() {
    if (this.tiles.size <= this.max) return;
    const old = [...this.tiles].filter(([, t]) => !t.keep && t.img && t.used <= this.since).sort((a, b) => a[1].used - b[1].used); for (const [id, t] of old.slice(0, this.tiles.size - this.max)) { this.tiles.delete(id); t.img.close?.(); }
  }
  // 把一层画到画布: (cx, cz) 对着画布 (w, h) 的中心, s = 每米多少画布像素。没载好的块先用更糊的一级顶上
  layer(c, k, cx, cz, s, w, h) {
    const T = this.tile, best = Math.max(0, Math.min(this.levels - 1, Math.floor(Math.log2(this.ppm / s) + .35)));
    for (let z = this.levels - 1; z >= best; z--) {
      if (z !== best && z !== this.levels - 1 && this.ready(k, best, cx, cz, s, w, h)) continue;
      const m = T * (1 << z) / this.ppm, x0 = cx - w / 2 / s, z0 = cz - h / 2 / s, a = this.range(z, cx, cz, s, w, h);
      for (let j = a[1]; j <= a[3]; j++) for (let i = a[0]; i <= a[2]; i++) {
        let img; if (z === best || z === this.levels - 1) img = this.get(k, z, i, j); else img = this.tiles.get('f' + k + '/' + z + '_' + i + '_' + j)?.img;
        if (!img) continue; const X = (this.box[0] + i * m - x0) * s, Y = (this.box[1] + j * m - z0) * s, n = m * s; c.drawImage(img, X, Y, n * img.width / T + (k ? 0 : .6), n * img.height / T + (k ? 0 : .6));
      }
    }
  }
  range(z, cx, cz, s, w, h) { const m = this.tile * (1 << z) / this.ppm, f = v => Math.floor(v / m); return [Math.max(0, f(cx - w / 2 / s - this.box[0])), Math.max(0, f(cz - h / 2 / s - this.box[1])), f(cx + w / 2 / s - this.box[0]), f(cz + h / 2 / s - this.box[1])]; }
  ready(k, z, ...v) { const a = this.range(z, ...v); for (let j = a[1]; j <= a[3]; j++) for (let i = a[0]; i <= a[2]; i++) if (this.get(k, z, i, j) === null) return false; return true; }
  // 整幅: 地面层打底; 看别的层时地面压暗, 那一层盖在上面
  draw(c, k, cx, cz, s, w, h, dim = .6) {
    this.since = this.clock;
    c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'medium'; c.fillStyle = '#12150f'; c.fillRect(0, 0, w, h); this.layer(c, 0, cx, cz, s, w, h);
    if (k && this.floorBy.has(k)) { c.fillStyle = 'rgba(12,14,11,' + dim + ')'; c.fillRect(0, 0, w, h); this.layer(c, k, cx, cz, s, w, h); }
  }
  drop() { for (const [id, t] of [...this.tiles]) if (!t.keep) { this.tiles.delete(id); t.img?.close?.(); } }
}
async function loadImage(url) {
  const r = await fetch(url); if (!r.ok) throw Error(url + ' HTTP ' + r.status); const b = await r.blob();
  if (globalThis.createImageBitmap) return createImageBitmap(b);
  const i = new Image(); i.src = URL.createObjectURL(b); await i.decode(); URL.revokeObjectURL(i.src); return i;
}

// ---- 自己打的标记: 按图存在本机, 局外先标好、进局也看得到
const MARK_KEY = 'sdc_planmarks', MAX_MARKS = 12, readMarks = () => { try { return readSafe(MARK_KEY).value || {}; } catch { return {}; } };
export function planMarks(map) {
  const id = planDir(map), all = readMarks();
  const list = (Array.isArray(all[id]) ? all[id] : []).filter(m => Array.isArray(m) && m.length >= 2 && m.every(Number.isFinite)).slice(0, MAX_MARKS);
  const save = () => { try { const a = readMarks(); a[id] = list; writeSafe(MARK_KEY, JSON.stringify(a)); } catch { } };
  return { list, add(x, z) { if (list.length >= MAX_MARKS) list.shift(); list.push([Math.round(x * 10) / 10, Math.round(z * 10) / 10]); save(); }, remove(i) { list.splice(i, 1); save(); } };
}

// 本局任务还没做完的目标在这张图上的位置: 到达 / 放置 / 标记 / 找任务物品 (物品只标可能的刷新点)
export function questPoints(quests) {
  const out = []; if (!quests) return out;
  if (quests.cases) out.push(...quests.cases.points());
  for (const [t, o] of quests.objectives(['visit', 'plantItem', 'plantQuestItem', 'mark', 'findQuestItem', 'shoot'])) {
    for (const z of o.zones || []) if (z.m === quests.map && z.c) out.push({ x: z.c[0], z: z.c[2], name: t.name, text: o.text || '' });
    if (o.type === 'findQuestItem') for (const s of o.spawns || []) if (s.m === quests.map) for (const p of s.p) out.push({ x: p[0], z: p[2], name: t.name, text: o.text || '', maybe: true });
  }
  return out;
}

// ---- 图标 (大地图和雷达同一套): r = 半径
// exit / cond 和 raidinfo.js 的 beamColor (光柱) 同色
export const COLORS = { exit: '#55ff77', cond: '#f2c14b', quest: '#ffd65c', mark: '#5cc8ff', bot: '#ff5a3a', me: '#ffffff', scav: '#9db8ff' };
const disc = (c, x, y, r, col) => { c.beginPath(); c.arc(x, y, r, 0, 7); c.fillStyle = '#0a0c09d0'; c.fill(); c.beginPath(); c.arc(x, y, r - r * .16, 0, 7); c.fillStyle = col; c.fill(); };
export function icon(c, kind, x, y, r, col = COLORS[kind], text = '') {
  if (kind === 'exit') {   // 圆底 + 往外走的箭头
    disc(c, x, y, r, col); c.strokeStyle = '#0d1a10'; c.lineWidth = r * .26; c.lineCap = 'round'; c.lineJoin = 'round'; c.beginPath(); c.moveTo(x - r * .45, y); c.lineTo(x + r * .42, y); c.moveTo(x + r * .05, y - r * .38); c.lineTo(x + r * .45, y); c.lineTo(x + r * .05, y + r * .38); c.stroke();
  } else if (kind === 'quest') { c.beginPath(); c.moveTo(x, y - r); c.lineTo(x + r, y); c.lineTo(x, y + r); c.lineTo(x - r, y); c.closePath(); c.fillStyle = col; c.strokeStyle = '#0a0c09d0'; c.lineWidth = r * .32; c.lineJoin = 'round'; c.stroke(); c.fill(); c.fillStyle = '#2a2108'; c.fillRect(x - r * .12, y - r * .5, r * .24, r * .58); c.fillRect(x - r * .12, y + r * .24, r * .24, r * .24);
  } else if (kind === 'mark') { c.beginPath(); c.arc(x, y - r * .9, r * .8, Math.PI * .85, Math.PI * 2.15); c.lineTo(x, y + r * .7); c.closePath(); c.fillStyle = col; c.strokeStyle = '#0a0c09d0'; c.lineWidth = r * .32; c.lineJoin = 'round'; c.stroke(); c.fill(); if (text) { c.fillStyle = '#06202e'; c.font = '700 ' + r * 1.15 + 'px ' + FONT; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(text, x, y - r * .85); c.textAlign = 'left'; }
  } else if (kind === 'bot') disc(c, x, y, r, col);
}
const cones = new WeakMap();   // 视野扇形的渐变: 每张画布记住上次那个大小的, 不用每次画都新建
const coneFill = (c, cone) => { let g = cones.get(c); if (g?.cone !== cone) { g = c.createRadialGradient(0, 0, 0, 0, 0, cone); g.addColorStop(0, 'rgba(255,244,200,.42)'); g.addColorStop(1, 'rgba(255,244,200,0)'); g.cone = cone; cones.set(c, g); } return g; };
// 自己: 朝上的箭头 + 视野扇形; yaw = 玩家朝向 (0 = 正北, 往左转为正)
export function drawMe(c, x, y, r, yaw, cone = 0, head = 0) {   // head = 按着小眼睛时头偏了多少: 箭头是身体, 扇形是眼睛
  c.save(); c.translate(x, y); c.rotate(-yaw);
  if (cone) { c.fillStyle = coneFill(c, cone); c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, cone, -Math.PI / 2 - .62 - head, -Math.PI / 2 + .62 - head); c.closePath(); c.fill(); }
  c.beginPath(); c.moveTo(0, -r); c.lineTo(-r * .74, r * .78); c.lineTo(0, r * .4); c.lineTo(r * .74, r * .78); c.closePath(); c.lineJoin = 'round'; c.strokeStyle = '#0b0d0ae6'; c.lineWidth = r * .42; c.stroke(); c.fillStyle = COLORS.me; c.fill(); c.restore();
}

const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const button = (cls, text, label, fn) => { const b = make('button', cls, text); b.type = 'button'; if (label) b.setAttribute('aria-label', label); b.onclick = e => { e.stopPropagation(); fn(b); }; return b; };
const LAYERS = [['exit', '撤离点'], ['quest', '任务点'], ['name', '地名'], ['mark', '我的标记']], shown = { exit: true, quest: true, name: true, mark: true };   // 图例开关, 一次游戏内记住
const SHOW_AT = [0, 1.25, 2.6];   // 地名分级: 每米多少 CSS 像素以上才显示

// 大地图。wrap = 放它的框 (要有大小); data = {plan, map, me: 玩家 {x, y, z, yaw} (实时读) | null, exits: () => [{x, z, name, col}], quests: [{x, z, name, maybe}]}
// ui = 文字和图标的放大倍数 (手机小屏), scale = () => 框被 CSS 放大了多少 (拖动要换算)
export class PlanView {
  constructor(wrap, { plan, map, me = null, exits = () => [], quests = [], ui = () => 1, scale = () => 1, layers = LAYERS.map(l => l[0]) }) {
    Object.assign(this, { wrap, plan, me, exits, quests, ui, scale, marks: planMarks(map), cam: { x: me ? me.x : (plan.box[0] + plan.box[2]) / 2, z: me ? me.z : (plan.box[1] + plan.box[3]) / 2, k: 0 }, auto: !!me, follow: !!me, floor: me ? plan.floorAt(me.x, me.y, me.z) : 0, raf: 0, closed: false });
    if (!plan.floorBy.has(this.floor)) this.floor = 0; plan.max = VIEW_TILES;
    this.canvas = make('canvas', 'pm-canvas'); this.canvas.setAttribute('role', 'img'); this.canvas.setAttribute('aria-label', '平面地图'); wrap.classList.add('pm'); wrap.append(this.canvas);
    this.legend = make('div', 'pm-legend');
    for (const [id, label] of LAYERS) { if (!layers.includes(id)) continue; const b = button('', '', '', () => { shown[id] = !shown[id]; b.setAttribute('aria-pressed', String(shown[id])); this.refresh(); }); b.dataset.layer = id; b.append(make('i', 'pm-dot ' + id), document.createTextNode(label)); b.setAttribute('aria-pressed', String(shown[id])); this.legend.append(b); }
    this.floorBar = make('div', 'pm-floors');
    if (plan.floors.length > 1) for (const f of [...plan.floors].sort((a, b) => b.k - a.k)) { const b = button('', f.name, '看' + f.name, () => { this.floor = f.k; this.auto = false; this.marksFloors(); this.refresh(); }); b.dataset.floor = f.k; this.floorBar.append(b); }
    wrap.append(this.legend, this.floorBar); this.marksFloors();
    this.off = plan.onload(() => this.refresh()); this.watch = new ResizeObserver(() => this.refresh()); this.watch.observe(wrap); this.input(); this.refresh();
    if (me) { let seen = '', n = 0; this.timer = setInterval(() => { const k = [me.x, me.y, me.z].map(v => Math.round(v * 10)) + ',' + Math.round((me.yaw + (me.headYaw || 0)) * 40); if (k === seen && ++n % 10) return; seen = k; this.track(); }, 100); }   // 开着地图战局不暂停: 跟着动; 撤离点开没开一秒看一次
  }
  // 自己动了: 镜头没被拖开过就跟着走, 楼层没手动换过就跟着换
  track() { const m = this.me; if (this.follow) { this.cam.x = m.x; this.cam.z = m.z; } if (this.auto) { const k = this.plan.floorAt(m.x, m.y, m.z); if (this.plan.floorBy.has(k)) this.floor = k; } this.marksFloors(); this.refresh(); }
  marksFloors() { const mine = this.me ? this.plan.floorAt(this.me.x, this.me.y, this.me.z) : null; for (const b of this.floorBar.children) { const k = Number(b.dataset.floor); b.setAttribute('aria-pressed', String(k === this.floor)); b.classList.toggle('me', k === mine); } }
  size() {
    const w = Math.max(1, this.wrap.clientWidth), h = Math.max(1, this.wrap.clientHeight), dpr = Math.min(2, (globalThis.devicePixelRatio || 1) * Math.max(1, Math.min(1.5, this.scale()))), W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; }
    this.kmin = Math.min(w / this.plan.w, h / this.plan.h); this.kmax = Math.max(this.kmin * 2, this.plan.ppm * 1.5);
    if (!this.cam.k) this.cam.k = this.me ? Math.max(this.kmin * 1.6, Math.min(2.6, this.kmin * 4)) : this.kmin;
    this.cam.k = Math.max(this.kmin, Math.min(this.kmax, this.cam.k));
    for (const [a, i, L] of [['x', 0, w], ['z', 1, h]]) { const lo = this.plan.box[i], hi = this.plan.box[i + 2], half = L / 2 / this.cam.k; this.cam[a] = hi - lo <= half * 2 ? (lo + hi) / 2 : Math.max(lo + half, Math.min(hi - half, this.cam[a])); }
    return { w, h, dpr };
  }
  refresh() { if (!this.raf && !this.closed) this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); }); }
  zoom(f, px, py) {   // px / py = 框内 CSS 像素, 缩放时这一点不动
    const { w, h } = this.size(), k0 = this.cam.k, k = Math.max(this.kmin, Math.min(this.kmax, k0 * f)); if (k === k0) return; if (px !== undefined) this.follow = false; const dx = (px ?? w / 2) - w / 2, dy = (py ?? h / 2) - h / 2; this.cam.x += dx / k0 - dx / k; this.cam.z += dy / k0 - dy / k; this.cam.k = k; this.refresh();
  }
  center() { if (!this.me) return; this.follow = this.auto = true; this.track(); }
  at(e) { const r = this.canvas.getBoundingClientRect(), s = r.width / this.wrap.clientWidth || 1; return [(e.clientX - r.left) / s, (e.clientY - r.top) / s]; }
  input() {
    const c = this.canvas, pts = new Map(); let tap = null, pinch = null;
    c.addEventListener('pointerdown', e => { if (e.button > 0) return; e.preventDefault(); try { c.setPointerCapture(e.pointerId); } catch { } const p = this.at(e); pts.set(e.pointerId, p); tap = pts.size === 1 ? { p, t: e.timeStamp } : null; pinch = null; });
    c.addEventListener('pointermove', e => {
      const p0 = pts.get(e.pointerId); if (!p0) return; const p = this.at(e); if (tap && Math.hypot(p[0] - tap.p[0], p[1] - tap.p[1]) > 7) tap = null; pts.set(e.pointerId, p);
      if (pts.size === 1) { if (tap) { pts.set(e.pointerId, p0); return; } this.follow = false; this.cam.x -= (p[0] - p0[0]) / this.cam.k; this.cam.z -= (p[1] - p0[1]) / this.cam.k; this.refresh(); }
      else if (pts.size === 2) { const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]), m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; if (pinch) { this.follow = false; this.cam.x -= (m[0] - pinch.m[0]) / this.cam.k; this.cam.z -= (m[1] - pinch.m[1]) / this.cam.k; this.zoom(d / pinch.d, m[0], m[1]); this.refresh(); } pinch = { d, m }; }
    });
    const up = e => { if (tap && pts.size === 1 && e.type === 'pointerup' && e.timeStamp - tap.t < 500) this.tap(tap.p); tap = null; pinch = null; pts.delete(e.pointerId); };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    this.wrap.addEventListener('wheel', e => { e.preventDefault(); const p = this.at(e); this.zoom(Math.exp(-Math.max(-240, Math.min(240, e.deltaY)) * .0016), p[0], p[1]); }, { passive: false });
  }
  // 点一下空地 = 放标记, 点在标记上 = 删掉
  tap([px, py]) {
    if (!shown.mark) return; const { w, h } = this.size(), k = this.cam.k, x = this.cam.x + (px - w / 2) / k, z = this.cam.z + (py - h / 2) / k, u = this.ui(); let best = -1, far = 22 * u;
    this.marks.list.forEach((m, i) => { const d = Math.hypot((m[0] - x) * k, (m[1] - z) * k - 9 * u); if (d < far) { far = d; best = i; } }); if (best >= 0) this.marks.remove(best); else this.marks.add(x, z); this.refresh();
  }
  paint() {
    if (this.closed || !this.canvas.isConnected || !this.wrap.clientWidth) return; const { w, h, dpr } = this.size(), c = this.canvas.getContext('2d'), { x, z, k } = this.cam, u = this.ui();
    c.setTransform(1, 0, 0, 1, 0, 0); this.plan.draw(c, this.floor, x, z, k * dpr, this.canvas.width, this.canvas.height); c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const X = v => w / 2 + (v - x) * k, Z = v => h / 2 + (v - z) * k, boxes = [], free = b => b[0] > -40 && b[2] < w + 40 && !boxes.some(q => b[0] < q[2] && b[2] > q[0] && b[1] < q[3] && b[3] > q[1]);
    c.textBaseline = 'middle'; c.lineJoin = 'round';
    const text = (t, px, py, size, col, weight = 600, must = false) => { c.font = weight + ' ' + size + 'px ' + FONT; const tw = c.measureText(t).width, b = [px - tw / 2 - 3, py - size * .62, px + tw / 2 + 3, py + size * .62]; if (!must && !free(b)) return false; boxes.push(b); c.textAlign = 'center'; c.strokeStyle = 'rgba(8,10,7,.86)'; c.lineWidth = Math.max(3, size * .3); c.strokeText(t, px, py); c.fillStyle = col; c.fillText(t, px, py); c.textAlign = 'left'; return true; };
    const inside = (px, py, m = 30) => px > -m && py > -m && px < w + m && py < h + m, later = [];
    if (this.me && inside(X(this.me.x), Z(this.me.z))) boxes.push([X(this.me.x) - 12 * u, Z(this.me.z) - 12 * u, X(this.me.x) + 12 * u, Z(this.me.z) + 12 * u]);
    if (shown.quest) { const said = new Set(); for (const q of this.quests) { const px = X(q.x), py = Z(q.z); if (!inside(px, py)) continue; c.globalAlpha = q.maybe ? .55 : 1; icon(c, 'quest', px, py, 7.5 * u); c.globalAlpha = 1; boxes.push([px - 7 * u, py - 7 * u, px + 7 * u, py + 7 * u]); if (!said.has(q.name)) { said.add(q.name); later.push([q.name, px, py + 16 * u, 12 * u, '#ffe28a']); } } }
    const names = new Set(); if (shown.exit) for (const e of this.exits()) { names.add(e.name); const px = X(e.x), py = Z(e.z); if (!inside(px, py)) continue; icon(c, 'exit', px, py, 9.5 * u, e.col); boxes.push([px - 9 * u, py - 9 * u, px + 9 * u, py + 9 * u]); later.unshift([e.name, px, py + 18 * u, 13 * u, e.col]); }
    for (const [t, px, py, s, col] of later) text(t, px, py, s, col) || text(t, px, py - (py - 0 > 0 ? 34 * u : 0), s, col);
    if (shown.name) for (const l of [...this.plan.labels].sort((a, b) => a.r - b.r)) { if (k < SHOW_AT[l.r] * (this.plan.w < 260 ? 3 : 1) || l.k !== undefined && l.k !== this.floor || names.has(l.t)) continue; const px = X(l.x), py = Z(l.z); if (inside(px, py, 60)) text(l.t, px, py, (l.r ? 12.5 : 15.5) * u, l.r ? '#e4e2d6' : '#ffffff', l.r ? 500 : 700); }
    if (shown.mark) this.marks.list.forEach((m, i) => { const px = X(m[0]), py = Z(m[1]); if (inside(px, py)) icon(c, 'mark', px, py - 5 * u, 9 * u, COLORS.mark, String(i + 1)); });
    if (this.me) drawMe(c, X(this.me.x), Z(this.me.z), 11 * u, this.me.yaw, 74 * u, this.me.headYaw);
    this.ruler(c, w, h, k, u);
  }
  // 右下角比例尺 + 右上角的北
  ruler(c, w, h, k, u) {
    const m = [5, 10, 20, 50, 100, 200, 500].find(v => v * k > 56 * u) || 500, L = m * k, x = w - 14 * u - L, y = h - 14 * u; c.strokeStyle = 'rgba(8,10,7,.8)'; c.lineWidth = 4 * u; c.lineCap = 'butt'; const line = () => { c.beginPath(); c.moveTo(x, y - 5 * u); c.lineTo(x, y); c.lineTo(x + L, y); c.lineTo(x + L, y - 5 * u); c.stroke(); }; line(); c.strokeStyle = '#e9e7da'; c.lineWidth = 1.6 * u; line();
    c.font = '600 ' + 11 * u + 'px ' + FONT; c.textAlign = 'center'; c.strokeStyle = 'rgba(8,10,7,.85)'; c.lineWidth = 3 * u; c.strokeText(m + ' 米', x + L / 2, y - 10 * u); c.fillStyle = '#e9e7da'; c.fillText(m + ' 米', x + L / 2, y - 10 * u); c.textAlign = 'left';
  }
  close() { this.closed = true; clearInterval(this.timer); cancelAnimationFrame(this.raf); this.watch.disconnect(); this.off(); this.plan.max = RADAR_TILES; this.plan.drop(); }
}

// ---- 雷达。el = 圆框 (#minimap); 里面自己放两张画布
export class Radar {
  constructor(el) {
    this.el = el; el.replaceChildren(); this.clip = make('div', 'rd-clip'); this.base = make('canvas', 'rd-base'); this.top = make('canvas', 'rd-top'); this.tag = make('span', 'rd-floor'); this.clip.append(this.base); el.append(this.clip, this.top, this.tag);
    this.d = 0; this.at = null; this.last = false; this.drawn = [0, 0, 0, 0, 0]; this.turn = [NaN, 0, 0]; this.paintedAt = 0; this.plan = null; this.range = 60; this.north = false; this.reset();
  }
  reset() { this.off?.(); this.off = null; this.plan = null; this.map = null; this.at = null; this.last = false; this.k = 0; this.tag.hidden = true; }
  use(map) { if (this.map === map) return; this.reset(); this.map = map; loadPlan(map).then(p => { if (this.map !== map || !p) return; this.plan = p; this.off = p.onload(() => { this.dirty = true; }); this.marks = null; }); }
  // 大小变了 (布局 / 旋转屏幕) 才重配画布
  resize(px) { this.d = px; if (!px) return; this.el.style.setProperty('--rd-d', px + 'px'); this.dpr = Math.min(2, globalThis.devicePixelRatio || 1); const n = Math.round(px * this.dpr), b = Math.round(px * PATCH * this.dpr); if (this.top.width !== n) this.top.width = this.top.height = n; if (this.base.width !== b) this.base.width = this.base.height = b; this.base.style.width = this.base.style.height = px * PATCH + 'px'; this.at = null; this.last = false; }
  // 每帧: 底图只改 transform (便宜, 跟着镜头每帧转); 上层小画布 (图标 / 数字 / 自己) 有变化才重画, 而且每秒最多 30 次, 没变化时 0.25 秒看一次 (撤离点开没开)。last = false: 这次一定画
  update(p, { exits, quests, bots = [], marks }) {
    if (!this.plan || !this.d) return; const plan = this.plan, s = this.d / 2 / this.range, k = plan.floorAt(p.x, p.y, p.z), at = this.at, slack = (this.d * (PATCH - 1) / 2 - 2) / s;
    if (k !== this.k || !at || Math.max(Math.abs(p.x - at[0]), Math.abs(p.z - at[1])) > slack || at[2] !== s) { this.k = k; this.at = [p.x, p.z, s]; this.paintBase(); this.last = false; this.tag.hidden = !k; if (k) this.tag.textContent = plan.floorBy.get(k)?.name || ''; }
    else if (this.dirty) this.paintBase();
    const rot = this.north ? 0 : p.yaw, dx = (this.at[0] - p.x) * s, dy = (this.at[1] - p.z) * s, a = Math.round(rot * 400), b = Math.round(dx * 4), e = Math.round(dy * 4), y = this.north ? Math.round(p.yaw * 200) : 0, T = this.turn, D = this.drawn;
    if (!this.last || a !== T[0] || b !== T[1] || e !== T[2]) { this.base.style.transform = 'rotate(' + rot.toFixed(4) + 'rad) translate(' + dx.toFixed(2) + 'px,' + dy.toFixed(2) + 'px)'; T[0] = a; T[1] = b; T[2] = e; }
    let h = bots.length + Math.round((p.headYaw || 0) * 60) * 101; for (const q of bots) h = Math.imul(h, 31) + Math.round(q.x * s * 2) * 7 + Math.round(q.z * s * 2) | 0;   // 标记出来的 Bot 挪了半个像素才算变
    const age = performance.now() - this.paintedAt, same = a === D[0] && b === D[1] && e === D[2] && y === D[3] && h === D[4]; if (this.last && age < (same ? 250 : TOP_EVERY)) return;
    this.last = true; this.paintedAt += age; D[0] = a; D[1] = b; D[2] = e; D[3] = y; D[4] = h; this.paintTop(p, rot, s, exits, quests, bots, marks);
  }
  paintBase() { this.dirty = false; const c = this.base.getContext('2d'), n = this.base.width; this.plan.draw(c, this.k, this.at[0], this.at[1], this.at[2] * this.dpr, n, n, .5); }
  paintTop(p, rot, s, exits = [], quests = [], bots = [], marks = []) {
    const c = this.top.getContext('2d'), R = this.d / 2, u = Math.max(.8, Math.min(1.35, this.d / 132)), cos = Math.cos(rot), sin = Math.sin(rot), rim = R - 9 * u; c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); c.clearRect(0, 0, this.d, this.d); c.translate(R, R);
    const to = (x, z) => { const a = (x - p.x) * s, b = (z - p.z) * s; return [a * cos - b * sin, a * sin + b * cos]; };
    for (const b of bots) { const q = to(b.x, b.z); if (Math.hypot(...q) < R - 3) icon(c, 'bot', q[0], q[1], 3.6 * u); }
    const edge = [], solid = [];   // solid = 圈里已经画了东西的地方, 数字要让开
    const put = (kind, x, z, r, col, d) => { const q = to(x, z), l = Math.hypot(...q); if (l <= rim) { icon(c, kind, q[0], q[1], r, col); solid.push([q[0] - r, q[1] - r, q[0] + r, q[1] + r]); } else edge.push({ kind, a: Math.atan2(q[1], q[0]), d, col }); };
    marks.forEach(m => put('mark', m[0], m[1], 5 * u, COLORS.mark, Math.hypot(m[0] - p.x, m[1] - p.z)));
    let q0 = null; for (const q of quests) { const d = Math.hypot(q.x - p.x, q.z - p.z); if (d * s <= rim) put('quest', q.x, q.z, 5 * u, COLORS.quest, d); else if (!q.maybe && (!q0 || d < q0[0])) q0 = [d, q]; } if (q0) put('quest', q0[1].x, q0[1].z, 5 * u, COLORS.quest, q0[0]);   // 范围外的任务点只指最近的一个
    for (const e of exits) put('exit', e.x, e.z, 6 * u, e.col, Math.hypot(e.x - p.x, e.z - p.z));
    // 出了范围的贴在圈边: 小三角指方向, 旁边写距离 (edgeLayout 管合并和错开)
    const L = edgeLayout(edge, R, u, rot - Math.PI / 2, solid); c.font = '700 ' + 9.5 * u + 'px ' + FONT; c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round'; c.strokeStyle = '#0a0c09e0';
    c.beginPath(); c.arc(L.north.x, L.north.y, 7.4 * u, 0, 7); c.fillStyle = '#10130fdd'; c.fill(); c.fillStyle = '#ff7a5c'; c.fillText('北', L.north.x, L.north.y + .5);
    for (const m of L.marks) { const e = R - 2 * u; c.save(); c.rotate(m.a); c.translate(e, 0); c.beginPath(); c.moveTo(0, 0); c.lineTo(-8 * u, -5.2 * u); c.lineTo(-8 * u, 5.2 * u); c.closePath(); c.lineWidth = 2.4 * u; c.stroke(); c.fillStyle = m.col; c.fill(); c.restore(); }
    for (const m of L.marks) if (m.text) { c.lineWidth = 3 * u; c.strokeText(m.text, m.x, m.y); c.fillStyle = m.col; c.fillText(m.text, m.x, m.y); }
    drawMe(c, 0, 0, 7.6 * u, this.north ? p.yaw : 0, R * .82, p.headYaw); c.textAlign = 'left';
  }
}
// 雷达圈边的排布 (圆心为原点): 方向差不多的同色箭头合成一个、指最近的那个; 不同色的挪开一点; 最近的四个写距离, 数字之间、数字和箭头 / 图标 / 北都不叠, 实在放不下就不写
export function edgeLayout(edge, R, u, northA, solid = []) {
  const gap = 12.5 * u / (R - 6 * u), turn = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b)), marks = [];
  for (const e of [...edge].sort((a, b) => a.d - b.d)) {
    if (marks.some(m => m.col === e.col && m.kind === e.kind && Math.abs(turn(e.a, m.a)) < gap * 1.25)) continue;
    let a = e.a; for (let k = 0; k < 3; k++) { const m = marks.find(m => Math.abs(turn(a, m.a)) < gap); if (!m) break; a = m.a + (turn(a, m.a) < 0 ? -1.02 : 1.02) * gap; } if (marks.some(m => Math.abs(turn(a, m.a)) < gap)) continue;
    marks.push({ kind: e.kind, col: e.col, a, d: e.d, text: '', x: 0, y: 0 });
  }
  const box = (x, y, w, h) => [x - w / 2, y - h / 2, x + w / 2, y + h / 2], taken = [...solid, box(0, 0, 18 * u, 20 * u), ...marks.map(m => box(Math.cos(m.a) * (R - 7 * u), Math.sin(m.a) * (R - 7 * u), 11 * u, 11 * u))], free = b => !taken.some(q => b[0] < q[2] && b[2] > q[0] && b[1] < q[3] && b[3] > q[1]);
  let nr = R - 8 * u; if (marks.some(m => Math.abs(turn(northA, m.a)) < gap)) nr = R - 21 * u; const north = { x: Math.cos(northA) * nr, y: Math.sin(northA) * nr }; taken.push(box(north.x, north.y, 14 * u, 14 * u));
  for (const m of marks.slice(0, 4)) {
    const text = String(Math.round(m.d)), w = (text.length * 6 + 3) * u, h = 10.5 * u, x = Math.cos(m.a);
    for (const [l, side] of [[19, 0], [19, .16], [19, -.16], [28, 0], [28, .2], [28, -.2]]) { const a = m.a + side, r = R - l * u - Math.abs(x) * (w / 2 - 6 * u), px = Math.cos(a) * r, py = Math.sin(a) * r, b = box(px, py, w, h); if (!free(b)) continue; taken.push(b); Object.assign(m, { text, x: px, y: py }); break; }
  }
  return { marks, north };
}
const TOP_EVERY = 1000 / 30 - 3;   // 毫秒: 雷达上层两次重画至少隔这么久 (减 3 是给帧间隔的抖动留的, 60 / 120 帧时正好每秒 30 次)
const PATCH = 1.7;   // 底图画布边长 = 雷达直径的多少倍: 走出 0.35 个直径才要重画
