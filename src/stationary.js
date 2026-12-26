// stationary.js - 固定武器: NSV「Utes」重机枪 / AGS-30 榴弹发射器 (离线端 EFT.Interactive.StationaryWeapon)
// 数据: maps/<图>/stationary.json (tools/export_stationary.py: 转轴、转角范围、枪口、眼睛的位置都是场景里的字段)。会转的部分是 doors.json 里 ctl.gun 的 Slider。
// 规则: 站到枪后面按交互上枪, 枪跟着视线转 (水平 ±20–40°, 俯仰按每门自己的范围), 按住开火连发; 再按交互或跳 / 蹲就下来。打空就没了 (一条弹链 100 发 / 一个弹鼓 30 发, 离线端也是一箱)。
// 数值: 射速 / 散布 / 弹药 = 离线端 TestItemTemplates (127x108 B-32、30x29 VOG-30)。
// 取舍: 上枪没有手的动作 (画面里只有枪); 供弹带不画 (离线端靠物理算, 场景里存的是叠在一起的一坨); 榴弹的引信、爆炸、破片和手持榴弹发射器同一套 (ammoBlast.js, 2026-12-23)。人机不会用。
import * as THREE from '../lib/three.module.js';
import { gunshotHeard } from './hearing.js';
import { blastSpec } from './ammoBlast.js';
import { GUNS } from './posts.js';   // 枪声 (和人机上枪用同一份)
const NEAR = 1.5, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const _d = new THREE.Vector3(), _q = new THREE.Quaternion(), UP = new THREE.Vector3(0, 1, 0);
const KIND = {
  utes: { name: 'NSV「Utes」重机枪', rpm: 650, rounds: 100, coi: .15, kick: .0045, hear: 280, round: { speed: 818, mass: .0483, diameter: .01301, bc: .623, damage: 182, penetration: 88, armorDamage: .88, tracer: true, pellets: 1, spread: 0, acc: 1, arf: 1, frag: .17, ric: .38, penObs: .75, coi: .15 } },
  ags: { name: 'AGS-30 自动榴弹发射器', rpm: 425, rounds: 30, coi: 1, kick: .006, hear: 280, round: { speed: 185, mass: .28, diameter: .03, bc: .316, damage: 199, penetration: 1, armorDamage: .95, tracer: false, pellets: 1, spread: 0, acc: 1, arf: 1, penObs: 0, coi: 1 }, boom: { arm: .1, life: 40, strength: 100, min: 4, max: 10, frags: 15, frag: '63b35f281745dd52341e5da7' /* VOG-30 自己的 shrapnel_vog30 数值和 F-1 的逐项相同 */, contusion: [1.5, 5, 9], wear: [1, 5, 25] } },
};

export const vogBlast = () => blastSpec('vog30', KIND.ags.boom, 'VOG-30');
export async function loadStationary(map) {
  const doors = map.doors; if (!doors?.list.some(d => d.slide?.ctl.gun !== undefined)) return null;
  try { const r = await fetch(`${map.base}/stationary.json`); return r.ok ? new Stationary(await r.json(), doors) : null; } catch (e) { console.warn('stationary', e); return null; }
}

export class Stationary {
  constructor(data, doors) {
    const by = new Map(); for (const d of doors.list) if (d.slide?.ctl.gun !== undefined) by.set(d.id, d); this.doors = doors; this.using = null;
    this.guns = data.guns.map(g => {
      const w = new THREE.Vector3(...g.dir), o = { ...g, K: KIND[g.kind], x: g.at[0], y: g.at[1], z: g.at[2], yaw0: Math.atan2(-w.x, -w.z), pitch0: Math.asin(w.y), mid: g.yaw[0], span: g.yaw[1], down: g.pitch[0], up: g.pitch[1], body: by.get(g.body), base: by.get(g.base), pv: new THREE.Vector3(...g.pivot) };
      o.eye0 = new THREE.Vector3(...g.eye).sub(o.pv); o.muz0 = new THREE.Vector3(...g.muzzle).sub(o.pv); o.tip = '操作' + o.K.name;
      for (const id of g.hide || []) { const d = by.get(id); if (d) { d.ensure = d.apply = d.animate = () => {}; } }
      for (const d of [o.body, o.base]) if (d) { d.apply = () => {}; d.animate = () => {}; d.rel = d.home.clone().sub(o.pv); }
      return o;
    });
    this.reset();
  }
  reset() { this.using = null; this.next = 0; for (const g of this.guns) { g.bot = null; g.left = g.K.rounds; g.yaw = g.yaw0; g.pitch = 0; this.pose(g); } }
  // 枪身 = 绕转轴先俯仰再水平; 转台只转水平。相对场景姿势转过来
  turn(g, pitch, out) { return out.setFromAxisAngle(UP, g.yaw - g.yaw0).multiply(new THREE.Quaternion().setFromAxisAngle(_d.set(Math.cos(g.yaw0), 0, -Math.sin(g.yaw0)), pitch - g.pitch0)); }
  pose(g) {
    if (g.body) { this.turn(g, g.pitch, _q); this.put(g, g.body, _q); } if (g.base) { _q.setFromAxisAngle(UP, g.yaw - g.yaw0); this.put(g, g.base, _q); } this.doors._grid = null;
  }
  put(g, d, q) {   // 画面和挡子弹一起: 门的那套是「绕轴转 open」
    d.o.copy(d.rel).applyQuaternion(q).add(g.pv); d.pivot.position.copy(d.o); d.pivot.quaternion.copy(q); d.lib.turned?.add(d);
    const w = Math.min(1, Math.abs(q.w)), k = q.w < 0 ? -1 : 1, s = Math.sqrt(1 - w * w); d.axis.set(...(s > 1e-6 ? [q.x * k / s, q.y * k / s, q.z * k / s] : [0, 1, 0])); d.open = 2 * Math.acos(w); d.k = d.target = 1;
  }
  // 站在枪后、朝着枪: 可以上
  near(p) {
    if (this.using || !p.grounded || p.prone || p.free && !p.stood) return null; let best = null, bd = NEAR;
    for (const g of this.guns) { if (g.bot?.alive) continue;   /* 敌人正守着 (posts.js), 死了才能接着用 */ const d = Math.hypot(g.op[0] - p.x, g.op[2] - p.z), f = (g.x - p.x) * -Math.sin(p.yaw) + (g.z - p.z) * -Math.cos(p.yaw); if (d < bd && f > 0 && Math.abs(g.op[1] - .6 - p.y) < 1.5) { bd = d; best = g; } }
    return best;
  }
  enter(g, raid) {
    this.using = g; const p = raid.player; g.back = { yaw: p.yaw, pitch: p.pitch }; p.yaw = g.yaw; p.pitch = g.pitch; p.vx = p.vz = 0; p.aim = false; raid.weapon?.resetTrigger(); raid.audio.doorCue?.('kord_charge', .8); raid.hud.message(`${g.K.name} · 剩 ${g.left} 发，再按交互离开`, 3);
  }
  leave() { this.using = null; }
  defOf(g) { return this.defs?.[g.kind] || (this.defs ||= Object.fromEntries(Object.values(GUNS).map(d => [d.key, d])))[g.kind]; }
  // 每帧: 限住转角, 枪跟着视线
  steer(raid) {
    const g = this.using, p = raid.player; if (!g) return; if (p.body.dead || raid.ended) return this.leave();
    const c = g.mid; p.yaw = c + clamp(wrap(p.yaw - c), -g.span, g.span); p.pitch = clamp(p.pitch, -g.down, g.up); g.yaw = p.yaw; g.pitch = p.pitch; this.pose(g);
  }
  eye(g, out) { this.turn(g, g.pitch, _q); return out.copy(g.eye0).applyQuaternion(_q).add(g.pv); }
  // 开火: 返回这一帧打了没有
  fire(raid, held, dt) {
    const g = this.using; if (!g) return false; const t = raid.t; if (!held) { this.next = Math.max(this.next, t); return false; } if (t < this.next) return false;
    if (g.left <= 0) { if (this.dry !== g || t > this.dryT) { this.dry = g; this.dryT = t + .6; raid.audio.doorCue?.('kord_hammer', .6); raid.hud.message('打空了', 1.5); } return false; }
    this.next = Math.max(this.next, t - dt) + 60 / g.K.rpm; g.left--; this.turn(g, g.pitch, _q); const from = g.muz0.clone().applyQuaternion(_q).add(g.pv), K = g.K, dir = new THREE.Vector3(-Math.sin(g.yaw) * Math.cos(g.pitch), Math.sin(g.pitch), -Math.cos(g.yaw) * Math.cos(g.pitch));
    const s = K.coi * .000291 * 1.2, a = Math.random() * 6.283, r = Math.sqrt(Math.random()) * s * 1.7; const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize(), up = side.clone().cross(dir); dir.addScaledVector(side, Math.cos(a) * r).addScaledVector(up, Math.sin(a) * r).normalize();   // 散布: MOA → 弧度
    const batch = { ammo: null, round: K.round, skill: 'LMG', aimed: true, weapon: null, def: { name: K.name, key: g.kind, mounted: true }, blast: K.boom ? vogBlast() : null }; raid.log.shots++;
    raid.launchRound(from, dir, K.round, batch, K.round.tracer && g.left % 4 === 0); raid.audio.shot(this.defOf(g), null, raid.player);
    if (!(t < raid.gunHeardT)) { raid.gunHeardT = t + 1; gunshotHeard(raid.bots, from, false); raid.talk?.shot(from, dir, false); }
    const p = raid.player; p.pitch += K.kick * (.6 + Math.random() * .8); p.yaw += (Math.random() - .5) * K.kick; this.shake = 1; this.flash(raid, from); return true;
  }
  // 枪口的闪光: 一个加亮的小圆面, 亮 40 毫秒
  flash(raid, at, size = .42, life = .04) {
    const m = new THREE.Mesh(Stationary.disc ||= glow(), new THREE.MeshBasicMaterial({ color: 0xffc98a, vertexColors: true, transparent: true, opacity: .85, blending: THREE.AdditiveBlending, depthWrite: false })); m.position.copy(at); m.quaternion.copy(raid.camera.quaternion); m.scale.setScalar(size); raid.scene.add(m); (this.lit ||= []).push({ m, t: life, life, size });
  }
  tick(raid, dt) {
    if (this.lit?.length) this.lit = this.lit.filter(f => { f.t -= dt; const k = Math.max(0, f.t / f.life); f.m.material.opacity = .85 * k; f.m.scale.setScalar(f.size * (1.4 - .4 * k)); if (f.t > 0) return true; raid.scene.remove(f.m); f.m.material.dispose(); return false; });
    this.shake = Math.max(0, (this.shake || 0) - dt * 14);
  }
}
// 中间亮、边上暗到没有的圆面 (加亮混合)
function glow() { const g = new THREE.CircleGeometry(1, 20), n = g.attributes.position.count, c = new Float32Array(n * 3); c.fill(1, 0, 3); g.setAttribute('color', new THREE.BufferAttribute(c, 3)); return g; }
