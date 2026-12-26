// sightControls.js - 倍镜键 (开镜键左边): 键上写现在的倍率, 点一下 = 下一档, 按住 = 旁边弹出竖条, 上下滑选倍率; 枪上不止一个瞄具时竖条旁列出来, 滑过去就换。
// 枪上装了能变倍的镜子或不止一个瞄具才出现, 单个红点不显示; 开镜前后都能调。手指由 input.js 管 (kind 'scope', input.slide), 真正换档走 raid.zoomTo。
// 键鼠照旧: 滚轮或 +/− 调倍率, X 切换瞄具。
import { BY_ID } from './items.js';

const cot = d => 1 / Math.tan(d * Math.PI / 360), clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const magText = m => +(+m).toFixed(1) + '×';
// 无级变倍: 缩放量 z (0–1, 视场线性) ↔ 倍率 (按视场正切比)
export function magAt(S, z) { const a = cot(S.fov[0]), b = cot(S.fov[1]); return S.lo + (S.hi - S.lo) * (b > a ? clamp((cot(S.fov[0] + (S.fov[1] - S.fov[0]) * z) - a) / (b - a), 0, 1) : 0); }
export function zAt(S, mag) { const a = cot(S.fov[0]), b = cot(S.fov[1]), c = a + (b - a) * clamp((mag - S.lo) / (S.hi - S.lo), 0, 1), f = Math.atan(1 / c) * 360 / Math.PI; return clamp((f - S.fov[0]) / (S.fov[1] - S.fov[0]), 0, 1); }
// 点一下跳的几档: 从最低起翻倍, 离最高太近的不要, 最后一定是最高
export function gears(lo, hi) { const out = [lo]; for (let v = lo * 2; v < hi * .8; v *= 2) out.push(v); if (hi > lo) out.push(hi); return out; }
// 现在这个瞄具能怎么调: {smooth, lo, hi, fov, stops, now} / {stops, modes, now}; 只有一个倍率 = stops 只有一项
export function zoomSpec(sight, zoom = 0, lite = null) {
  const Z = Array.isArray(sight?.zoom) ? sight.zoom : lite?.mag || [], lo = Math.min(...Z), hi = Math.max(...Z), fov = sight ? sight.kind === 'scope' && sight.fov?.length > 1 && sight.fov : lite?.fov;
  if (fov && hi > lo) { const S = { smooth: true, lo, hi, fov, stops: gears(lo, hi) }; S.now = magAt(S, zoom); return S; }
  const stops = [...new Set(Z)].sort((a, b) => a - b); return { stops: stops.length && sight?.modes > 1 ? stops : [Z[0] || 1], modes: Z, mode: sight?.mode || 0, now: Z[Math.min(sight?.mode || 0, Z.length - 1)] || 1 };
}
// 分档的镜子要调到某个倍率: 倍率相同的几档 (分划不同) 里挑离现在最近的
export const modeFor = (S, mag) => S.modes.map((m, i) => [Math.abs(m - mag), Math.abs(i - S.mode), i]).sort((a, b) => a[0] - b[0] || a[1] - b[1])[0]?.[2] ?? 0;
export function sightState(raid) {
  const w = raid.weapon, A = raid.fpa; if (!w || !A || A.melee || A.weapon !== w || raid.switching || raid.player.body.dead) return null;
  const S = zoomSpec(raid.fpSight, w.zoom || 0, raid.liteScope), list = A.mount?.sightCount > 1 ? A.mount.sights || [] : []; return S.stops.length > 1 || list.length > 1 ? { S, list, at: A.mount?.sightIndex || 0 } : null;
}
// 换瞄具: 每个瞄具各记各的倍率 (离线端存在 SightComponent.ScopeZoomValue, +0x3c), 切到侧镜再切回来还是原来的倍数
export function pickSight(w, from, to) { const Z = w.sight.zooms ||= {}; Z[from] = w.zoom || 0; w.sight.index = to; w.zoom = Z[to] || 0; }
const setMag = (raid, S, mag) => S.smooth ? raid.zoomTo({ z: zAt(S, mag) }) : raid.zoomTo({ mode: modeFor(S, mag) });
// 点一下: 下一档, 到顶回到最低; 镜子只有一个倍率时换下一个瞄具
export function nextSight(raid) {
  const X = sightState(raid); if (!X) return false; const { S, list, at } = X; if (S.stops.length < 2) return raid.zoomTo({ sight: (at + 1) % list.length });
  return setMag(raid, S, S.stops.find(m => m > S.now + .05) ?? S.stops[0]);
}
const nameOf = s => s.kind === 'iron' ? '机瞄' : s.kind === 'dot' ? '红点' : (BY_ID[s.tid]?.short || '瞄具').replace(/(瞄准镜|反射镜|瞄具)$/, '') || '瞄具', rangeOf = s => { const z = [...new Set(s.zoom || [1])], a = Math.min(...z), b = Math.max(...z); return a === b ? magText(a) : `${+a.toFixed(1)}–${magText(b)}`; };

let bar = null;   // 开着的竖条 {root, track, fill, thumb, cells, H, y0, t0, sig}
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const place = S => S.smooth ? Math.log(S.now / S.lo) / Math.log(S.hi / S.lo) : S.stops.length > 1 ? S.stops.indexOf(S.now) / (S.stops.length - 1) : 0;
function build(raid, X, y) {
  const root = document.getElementById('scopebar'), zone = document.getElementById('battle-zone'), key = document.getElementById('scopeb'), many = X.S.stops.length > 1, H = Math.round(Math.min(zone.clientHeight * .44, 210));
  const cells = X.list.length > 1 ? X.list.map((s, i) => { const c = el('div', 'sb-sight' + (i === X.at ? ' on' : '')); c.append(el('b', '', nameOf(s)), el('small', '', rangeOf(s))); return c; }) : [], col = el('div', 'sb-sights'), track = el('div', 'sb-track'), fill = el('i'), thumb = el('b');
  col.append(...cells); col.hidden = !cells.length; track.append(fill, ...X.S.stops.map((m, i) => { const u = el('u', '', magText(m)); u.style.bottom = (X.S.smooth ? Math.log(m / X.S.lo) / Math.log(X.S.hi / X.S.lo) : i / (X.S.stops.length - 1)) * 100 + '%'; return u; }), thumb); track.hidden = !many && !X.list.some(s => new Set(s.zoom).size > 1); track.classList.toggle('off', !many); track.style.height = H + 'px';
  root.replaceChildren(col, track); root.hidden = false; root.style.right = Math.round(zone.clientWidth - key.offsetLeft + 12) + 'px'; root.style.top = Math.round(clamp(key.offsetTop + key.offsetHeight / 2, H / 2 + 12, zone.clientHeight - H / 2 - 12)) + 'px';
  bar = { root, track, fill, thumb, cells, H, over: -1, overAt: 0, y0: y, t0: many ? place(X.S) : 0, at: X.at };
}
function paint(X) { const t = place(X.S); bar.fill.style.height = bar.thumb.style.bottom = (t * 100).toFixed(1) + '%'; const s = magText(X.S.now); if (bar.thumb.textContent !== s) bar.thumb.textContent = s; }
export function closeSights() { if (!bar) return; bar.root.hidden = true; bar.root.replaceChildren(); bar = null; }
export function openSights(raid) { const X = sightState(raid), p = raid.input.slide; if (!X || !p) return false; build(raid, X, p.y); paint(X); return true; }
// 每帧: 竖条跟着手指。手指在瞄具那一列上 = 换瞄具; 在别处 = 上下滑多少就调多少 (从按下时的倍率起算, 不会跳)
export function sightFrame(raid) {
  if (!bar) return; const p = raid.input.slide, X = p && sightState(raid); if (!X) { const k = bar.over; closeSights(); if (!p && k >= 0) raid.zoomTo({ sight: k }); return; }   // 在瞄具上松手 = 就它
  const over = bar.cells.findIndex(c => { const r = c.getBoundingClientRect(); return p.x <= r.right + 4 && p.x >= r.left - 40 && p.y >= r.top - 2 && p.y <= r.bottom + 2; });
  if (over !== bar.over) { bar.over = over; bar.overAt = performance.now(); bar.cells.forEach((c, i) => c.classList.toggle('hover', i === over)); }
  if (over >= 0) {   // 停一下才换, 斜着滑过去时不会顺路换上别的
    bar.y0 = null; if (over === X.at || performance.now() - bar.overAt < 120 || !raid.zoomTo({ sight: over })) return; const Y = sightState(raid); if (!Y) return closeSights(); build(raid, Y, p.y); paint(Y); bar.y0 = null; bar.over = over; return;
  }
  if (X.S.stops.length < 2) return; if (bar.y0 == null) { bar.y0 = p.y; bar.t0 = place(X.S); }
  const t = clamp(bar.t0 + (bar.y0 - p.y) / bar.H, 0, 1), mag = X.S.smooth ? X.S.lo * (X.S.hi / X.S.lo) ** t : X.S.stops[Math.round(t * (X.S.stops.length - 1))];
  if (Math.abs(mag - X.S.now) > .02) { setMag(raid, X.S, mag); const Y = sightState(raid); if (Y) paint(Y); }
}
let last = '';
export function updateSightControls(raid) {
  const key = document.getElementById('scopeb'); if (!key) return; const X = sightState(raid), sig = X ? magText(X.S.now) + '|' + (X.list.length > 1 ? `${X.at + 1}/${X.list.length}` : '') : '';
  if (sig === last && key.hidden === !X) return; last = sig; key.hidden = !X; if (!X) return; const [a, b] = sig.split('|'); key.querySelector('b').textContent = a; key.querySelector('small').textContent = b ? '瞄具 ' + b : ''; key.setAttribute('aria-label', `倍镜 ${a}，点一下下一档，按住滑动选`);
}
