// throwfx.js - 爆炸 / 烟幕 / 闪光的画面。粒子系统和贴图是离线端 effects.bundle 里的 (assets/throwables/throwfx.json + throwfx.webp, tools/export_throwables_assets.py fx),
// 画法借 impacts.js 那一套 (一次绘制, 运动全在顶点着色器里), 照亮四周借 shoteffects.js 的 flashes。
// 和离线端不同: 屏幕扭曲 (冲击波、热浪) 没做; 烟幕的大团直接撒在当前烟幕半径里慢慢飘 (离线端从弹体喷出来再被限速), 手机上减到三分之一团、每团加浓; 白屏的曲线没核到, 按看着对的来。
import * as THREE from '../lib/three.module.js';
import { Impacts } from './impacts.js';
import { MOBILE } from './settings.js';
import { onSphere } from './throwables.js';

const BASE = './assets/throwables/', TAU = Math.PI * 2, V = () => new THREE.Vector3();
let library = null;
export function loadThrowFx() {
  return library ||= Promise.all([fetch(BASE + 'throwfx.json').then(r => { if (!r.ok) throw Error('HTTP ' + r.status); return r.json(); }), new THREE.TextureLoader().loadAsync(BASE + 'throwfx.webp'), new THREE.TextureLoader().loadAsync('./assets/weapons/offline/fx/noise.png')])
    .then(([j, map, noise]) => { map.colorSpace = noise.colorSpace = THREE.NoColorSpace; noise.wrapS = noise.wrapT = THREE.RepeatWrapping; map.needsUpdate = noise.needsUpdate = true; return Object.assign(j, { map, noise }); }).catch(e => { console.warn('throwfx', e); library = null; return null; });
}
// 圆锥 / 球形发射口 → 方向 (Y 朝上)。Unity Cone: 从底圆往外斜, 越靠边越斜
export function shapeDir([type, angle, radius] = [-1, 0, 0], o, off, rnd = Math.random) {
  if (type === 0) { const s = onSphere(rnd); off.set(s.x, s.y, s.z).multiplyScalar(radius * Math.cbrt(rnd())); return o.set(s.x, s.y, s.z); }
  if (type === 4) { const a = rnd() * TAU, r = Math.sqrt(rnd()), t = r * angle * Math.PI / 180; off.set(Math.cos(a) * r * radius, 0, Math.sin(a) * r * radius); return o.set(Math.cos(a) * Math.sin(t), Math.cos(t), Math.sin(a) * Math.sin(t)); }
  off.set(0, 0, 0); return o.set(0, 1, 0);
}
const _d = V(), _o = V(), _p = V();

export class ThrowFx extends Impacts {
  constructor(R) { super(R.effects); this.R = R; this.live = []; this.white = null; this.ready = loadThrowFx().then(j => { if (!j || R.ended) return; this.setup({ systems: j.systems, effects: [], mats: {}, map: j.map, decals: [], spark: {} }, j.noise); this.mesh.name = 'throwfx'; this.sets = j.sets; }); }
  burstSet(name, at) {
    const S = this.sets?.[name]; if (!S || !this.data) return false; const R = this.R, dist = at.distanceTo ? at.distanceTo(R.camera.position) : _p.set(at.x, at.y, at.z).distanceTo(R.camera.position), L = R.effects.ambient?.(_p.set(at.x, at.y + .5, at.z), [0, 0, 0]) || [.5, .5, .5]; let floor;
    for (const e of S.parts) {
      if (e.far && dist > e.far) continue; const s = this.data.systems[e.i]; if (s.bounce && floor === undefined) floor = this.floorBelow(_p.set(at.x, at.y, at.z)); let left = Infinity;
      if (s.mat?.kind === 2 && dist < 14) left = MOBILE ? 6 : 16;   // 大团烟贴着脸时叠太多层
      for (const [t, min, range] of e.burst) { let n = Math.round(min + Math.random() * range), k = 1; if (n > left) { k = n / left; n = left; } for (; n > 0; n--) this.puff(e, at, L, t + e.delay[0] + Math.random() * e.delay[1], k, floor); }
    }
    for (const [r, g, b, range, power, time] of S.lights) R.effects.flashes?.push({ p: V().set(at.x, at.y + .35, at.z), c: [r, g, b, range * (range < 10 ? 2.5 : 1), power, time], t: 0 });
    return true;
  }
  puff(e, at, L, delay = 0, dense = 1, floor) {
    const s = this.data.systems[e.i]; if (e.type !== undefined) { const u = onSphere(); _d.set(u.x, u.y, u.z); if (e.type === 2) { _d.y = Math.abs(_d.y) + .3; _d.normalize(); } else if (e.type === 1) _d.y += 1; _o.set(0, 0, 0); } else shapeDir(e.shape, _d, _o);
    _p.set(at.x + e.at[0] + _o.x, at.y + e.at[1] + _o.y, at.z + e.at[2] + _o.z); if (s.ahead) _p.addScaledVector(_d, s.len * (s.size[0] + s.size[1] / 2));   // 拉长的那几条是往前伸的
    this.emit(e.i, _p, _d, L, dense, delay, floor);
  }
  explosion(spec, at) { const n = spec.sourceFields.ExplosionEffectType; return this.burstSet(this.sets?.[n] ? n : spec.sourceFields.ThrowType === 'flash_grenade' ? 'Flashbang' : 'Grenade_new', at); }
  // 喷烟: field = throwblast.SmokeField 里的那一条, body = 弹体 (还在滚的话烟跟着走)
  smoke(name, field, body, seconds) { const S = this.sets?.[name]; const s = { name, S, field, body, end: this.now + seconds, due: S ? S.parts.map(() => 0) : [], t0: this.now }; this.live.push(s); return s; }
  tick(dt) {
    super.tick(dt); if (!this.data) return;
    for (let i = this.live.length - 1; i >= 0; i--) {
      const s = this.live[i]; s.S ||= this.sets?.[s.name]; if (this.now >= s.end || !s.S) { this.live.splice(i, 1); continue; } const at = s.body.p, age = this.now - s.t0, L = this.R.effects.ambient?.(_p.set(at.x, at.y + 1, at.z), [0, 0, 0]) || [.5, .5, .5];
      s.S.parts.forEach((e, k) => {
        if (age < e.delay[0] || !e.loop && age > e.len) return; const q = this.data.systems[e.i], big = q.size[0] > 5, thin = big && MOBILE ? .35 : 1; s.due[k] = (s.due[k] || 0) + dt * e.rate * thin;
        while (s.due[k] >= 1) {
          s.due[k]--; if (!big) { this.puff(e, at, L); continue; }
          const u = onSphere(), r = Math.max(1, s.field.r) * Math.cbrt(Math.random()) * .75, c = s.field.r > 0 ? s.field.c : at; _p.set(c.x + u.x * r, Math.max(at.y + .4, c.y * .6 + at.y * .4 + u.y * r * .6), c.z + u.z * r); _d.set(u.x, Math.abs(u.y) * .3, u.z).multiplyScalar(.35 / (q.speed[0] + q.speed[1] / 2));
          this.emit(e.i, _p, _d, L, 1 / thin, 0, undefined, .45 + .55 * Math.min(1, s.field.k + .2));
        }
      });
    }
  }
  // 附近爆炸的镜头震动: 强度的公式是离线端的 (throwblast.shake), 抖法没核到, 借受击弹簧 (hiteffects.ShakeSpring) 连着踢几下
  quake(k) { this.shook = { k: Math.max(k, this.shook ? this.shook.k * Math.exp(-this.shook.t * 6) : 0), t: 0 }; }
  tickQuake(dt) { const q = this.shook, S = this.R.hitfx?.state?.shake; if (!q || !S) return; q.t += dt; const a = q.k * Math.exp(-q.t * 6) * 1.6 * Math.min(1, dt * 60); if (q.t > .9) { this.shook = null; return; } S.kick([(Math.random() * 2 - 1) * a, (Math.random() * 2 - 1) * a, (Math.random() * 2 - 1) * a * .6]); }
  // 白屏: r = throwblast.flashAt(); 整屏盖一层白, 先全白再慢慢退
  blind(r) {
    const el = this.white ||= Object.assign(document.createElement('div'), { id: 'throw-white' }); if (!el.parentNode) { el.style.cssText = 'position:fixed;inset:0;pointer-events:none;background:#fff;opacity:0;z-index:4'; document.body.append(el); }
    const T = Math.max(.2, r.white), old = this.flash?.k || 0; this.flash = { t: 0, T, power: Math.max(old, r.power), hold: T * .25 * r.power, k: 1 };
  }
  tickWhite(dt) { const f = this.flash; if (!f) return; f.t += dt; const u = Math.max(0, f.t - f.hold) / Math.max(.01, f.T - f.hold); f.k = f.power * Math.max(0, 1 - u) ** 1.6; this.white.style.opacity = f.k.toFixed(3); if (u >= 1) { this.flash = null; this.white.style.opacity = 0; } }
  dispose() { this.live.length = 0; this.flash = this.shook = null; this.white?.remove(); if (this.data) super.dispose(); }
}
