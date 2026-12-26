// equipTouch.js - 触屏的三个装备键: 屏息 (开着镜才有)、手电 / 激光 (手里的枪装了才有)、夜视 / 热成像 / 面罩 (头上戴了能翻的才有)。身上没有就不显示。
// 手指由 input.js 管: 屏息 = 按住, 点一下 = 锁住, 再点一下松开; 手电 = 点一下开关, 按住换档; 夜视 = 点一下。位置大小隐藏在 layout.js, 图标在 index.html
import { KIND } from './equipKeys.js';
const q = id => globalThis.document?.getElementById?.(id) || null, ICON = { night: '#i-nvg', thermal: '#i-thermal', shield: '#i-visor' };
let keys = null, sign = '';
export function updateEquipKeys(ops) {
  if (!ops) { sign = ''; if (keys) for (const b of keys) if (b) { b.hidden = true; b.classList.remove('active'); } keys = null; return; }
  if (!keys) { keys = ['breathb', 'tacb', 'nvgb'].map(q); sign = ''; } const [B, T, N] = keys; if (!B || !T || !N || globalThis.document.body.classList.contains('nottouch')) return;
  const s = ops.menuState(), ox = Math.round(s.oxygen * 40), now = [s.breath, s.holding, ox, s.devices, s.lit, s.what, s.gear, s.down].join(); if (now === sign) return; sign = now;
  B.hidden = !s.breath; B.classList.toggle('active', !!s.holding); B.style.setProperty('--air', ox / 40); B.classList.toggle('low', s.oxygen < .15); B.setAttribute('aria-label', `屏息，按住有效，点一下锁住，氧气 ${Math.round(s.oxygen * 100)}%`);
  T.hidden = !s.devices; if (s.devices) { const laser = /激光/.test(s.what) && !/手电|红外灯/.test(s.what), ir = /红外/.test(s.what); T.classList.toggle('active', s.lit); T.querySelector('use').setAttribute('href', laser ? '#i-laser' : '#i-torch'); T.querySelector('span').textContent = laser ? '激光' : '手电'; T.querySelector('output').textContent = ir ? 'IR' : ''; T.setAttribute('aria-label', `战术设备：${s.what}，${s.lit ? '开着' : '关着'}，点一下开关，按住换档`); }
  N.hidden = !s.gear; if (s.gear) { N.classList.toggle('active', s.down); N.querySelector('use').setAttribute('href', ICON[s.gear]); N.querySelector('span').textContent = { night: '夜视', thermal: '热成像', shield: '面罩' }[s.gear]; N.setAttribute('aria-label', (s.down ? '掀起' : '放下') + KIND[s.gear]); }
}
