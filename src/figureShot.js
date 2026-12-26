// figureShot.js - 界面里的人物照: 等贴图真到齐 → 离屏渲染一张 → 存成 canvas (选阵营 / 选角色 / 总览 / 成就 / 结算 = launcher.renderFigure, 部署界面 = deploy.renderPlayer)
// 手机的 ASTC 贴图是先建空壳再补数据: 空壳没有 mipmaps, 但 image 已经写好宽高。以前拿宽高当「到齐」, 一载好模型就拍了唯一一张, 贴图全空 = 人物全黑 (任务 42)
import * as THREE from '../lib/three.module.js';
import { perflog } from './perflog.js';

export function textureReady(t) {
  if (t.isCompressedTexture) return t.mipmaps.length > 0;
  if (t.mipmaps?.length || t.isDataTexture) return true;
  const i = t.image; return !!i && !!(i.naturalWidth || i.width) && i.complete !== false;
}
const each = (root, f) => root.traverse(o => { for (const m of [].concat(o.material || [])) if (m.map) f(m); });
export function missingTextures(root) { let n = 0; each(root, m => { if (!textureReady(m.map)) n++; }); return n; }
// 等贴图到齐; 超时或 stop() 说不用等了就返回 false
export async function waitTextures(root, ms, stop = () => false) {
  const end = performance.now() + ms;
  while (missingTextures(root)) { if (performance.now() > end || stop()) return false; await new Promise(r => setTimeout(r, 100)); }
  return true;
}

// 人物有多宽多高: 小图先画一遍量不透明的范围。单位 = 画面半高 (竖直 ±1), x = 0 是人物脚下的中心
export function measure(renderer, scene, cam) {
  const h = 160, A = 4, w = h * A, c = cam.clone(); c.aspect = A; c.updateProjectionMatrix();
  const px = pixels(renderer, scene, c, w, h); let l = w, r = -1, b = h, t = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (px[(y * w + x) * 4 + 3] > 40) { if (x < l) l = x; if (x > r) r = x; if (y < b) b = y; if (y > t) t = y; }
  if (r < 0) return null; let tip = 0; const from = Math.round(r - (r - l) * .12);   // tip: 最右边那一截 (枪口) 最低到哪
  find: for (; tip < h; tip++) for (let x = from; x <= r; x++) if (px[(tip * w + x) * 4 + 3] > 40) break find;
  return { l: (l / w * 2 - 1) * A, r: ((r + 1) / w * 2 - 1) * A, b: b / h * 2 - 1, t: (t + 1) / h * 2 - 1, tip: tip / h * 2 - 1 };
}
// 取景: 身体中线放在画布宽度的 at 处, 整个人连枪都留在画布里 (枪太长就整体缩小), 头顶高度不变。aspect = 画布宽 / 高
// floor = [x, y]: 画布宽度 x 以右的下面有字, 枪口伸过去时要高过 y (从下往上 0–1)
export function frame(box, aspect, { at = .4, left = .03, right = .03, top = .94, floor = null } = {}) {
  if (!box) return { z: 1, x: 0, y: 0 };
  const lo = -aspect + left, hi = aspect - right, y = Math.min(box.t, top), place = z => Math.min(hi - z * box.r, Math.max(lo - z * box.l, aspect * (at * 2 - 1)));
  let z = Math.min(1, (hi - lo) / (box.r - box.l));
  if (floor && z * box.r + place(z) > aspect * (floor[0] * 2 - 1)) z = Math.min(z, (y - (floor[1] * 2 - 1)) / (box.t - box.tip));
  return { z, x: place(z), y: y - z * box.t };
}
export function applyFrame(cam, f, aspect) {
  cam.projectionMatrix.premultiply(new THREE.Matrix4().makeScale(f.z, f.z, 1).setPosition(f.x / aspect, f.y, 0)); cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
}

function pixels(renderer, scene, cam, w, h) {
  const rt = new THREE.WebGLRenderTarget(w, h); rt.texture.colorSpace = THREE.SRGBColorSpace;
  const prev = renderer.getRenderTarget(), cc = renderer.getClearColor(new THREE.Color()), ca = renderer.getClearAlpha(), px = new Uint8Array(w * h * 4);
  try { renderer.setRenderTarget(rt); renderer.setClearColor(0, 0); renderer.clear(); renderer.render(scene, cam); renderer.readRenderTargetPixels(rt, 0, 0, w, h, px); }
  finally { renderer.setRenderTarget(prev); renderer.setClearColor(cc, ca); rt.dispose(); }
  return px;
}
let grey = null, id = '';
// 画一张 W×H 的人物照 (2 倍超采样)。还没到的贴图用灰的顶上, 不会黑成剪影
export function snapshot(renderer, scene, cam, W, H, who = '') {
  const SS = 2, w = W * SS, h = H * SS, lent = []; let px;
  if (!grey) { grey = new THREE.DataTexture(new Uint8Array([96, 96, 90, 255]), 1, 1); grey.colorSpace = THREE.SRGBColorSpace; grey.needsUpdate = true; }
  each(scene, m => { if (!textureReady(m.map)) { lent.push([m, m.map]); m.map = grey; } });
  try { px = pixels(renderer, scene, cam, w, h); } finally { for (const [m, t] of lent) m.map = t; }
  const tmp = document.createElement('canvas'); tmp.width = w; tmp.height = h; tmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.buffer), w, h), 0, 0);
  const out = document.createElement('canvas'); out.width = W; out.height = H; const c = out.getContext('2d'); c.imageSmoothingQuality = 'high'; c.scale(1, -1); c.drawImage(tmp, 0, -H, W, H);
  report(renderer, px, who, lent.length, W, H); return out;
}
// 真机上还是黑的话要能查: 亮度、缺几张贴图记进性能日志 (tools/perf_live.mjs), 只有自己的服务器收
function report(renderer, px, who, missing, w, h) {
  if (!perflog.on) return; let n = 0, s = 0, b = 0;
  for (let i = 0; i < px.length; i += 4 * 97) if (px[i + 3] > 127) { const v = (px[i] + px[i + 1] + px[i + 2]) / 3; n++; s += v; if (v > 16) b++; }
  const row = { k: 'fig', at: new Date().toISOString(), who, lum: n ? +(s / n).toFixed(1) : 0, bright: n ? +(b / n).toFixed(2) : 0, solid: n, missing, w, h, ua: navigator.userAgent, gl: renderer.getContext().getError(), astc: !!renderer.extensions.has('WEBGL_compressed_texture_astc') };
  id ||= perflog.id || Array.from(crypto.getRandomValues(new Uint8Array(6)), v => v.toString(16).padStart(2, '0')).join('');
  fetch('__perf?id=' + (perflog.id || id), { method: 'POST', body: JSON.stringify(row) + '\n', headers: { 'content-type': 'text/plain' } }).catch(() => {});
}
