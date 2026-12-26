// deathcam.js - 玩家死亡瞬间，照 PC 离线端 (EFT)。每个数的来源地址和取舍: analysis/result_screen/REPORT.md
//   黑屏  PreloaderUI.StartBlackScreenShow(1, 1) (0x3fcdbc0 / 协程 0x1928350): 死亡那一刻起透明度每秒 +1，1 秒全黑
//   合眼  相机组件 DeathFade (0x3059690 / 0x3a88920 + 着色器 p0/DeathFade): 2 秒内按 t² 压暗，第 1.8 秒起 0.25 秒椭圆合眼
//   面板  BattleUIPanelDeath (0x39b4300 / 0x36e1800): 等 1 秒，再以每秒 0.8 淡入「名字 + 行动中阵亡 + 战局用时」
//   结束  LocalGame.Stop(…, Killed, null, 5): 5 秒后进结算。单机不加等待: 面板出来后点一下 / 按键就走
//   镜头  挂在布娃娃的头骨上跟着倒下 (ragdoll.js 的原版布娃娃)；手里的枪掉到地上
//   声音  死亡心跳 fp_death_heartbeat (resources.assets #4152)；战局声音跟黑屏一起收
// 上半部分是纯函数 (tools/test_deathcam.mjs)，下半部分碰 DOM / Three。raid.js 只在死亡那几行调用 DeathCam。
import { decodeClip } from './offlineaudio.js';
import * as THREE from '../lib/three.module.js';

export const DEATH = {
  black: 1,
  color: { time: 2, div: 1.5 }, eye: { delay: 1.8, time: .25, value: .5, axis: 1.04, dim: .4, inner: .2 },   // _A = 1.04；着色器里 (0.4 − V)、(e + 0.2)
  panel: { delay: 1, speed: .8 }, stop: 5, skipAfter: 1.25,
};
const clamp01 = v => Math.max(0, Math.min(1, v));
// 死后 t 秒: black 黑屏透明度；color DeathColorFade 混黑系数；eye DeathFade._Value (0 = 还没合眼，.5 = 全闭)；panel 面板透明度
export function deathAt(t) {
  const c = clamp01(t / DEATH.color.time), e = clamp01((t - DEATH.eye.delay) / DEATH.eye.time);
  return { black: clamp01(t / DEATH.black), color: c * c / DEATH.color.div, eye: e * e * DEATH.eye.value, panel: clamp01((t - DEATH.panel.delay) * DEATH.panel.speed) };
}
// DeathFade 着色器在归一化椭圆距离平方 e 处剩下的亮度 (0..1)
export function eyeLight(eye, e) { return eye <= 0 ? 1 : e >= 1 ? 0 : clamp01(1 - (e + DEATH.eye.inner)) * Math.max(0, DEATH.eye.dim - eye); }

// 死因: 中弹 → 击杀者；流血 → 最后打中我的人；其余只有伤害类型 (ch.json DamageType_*)
export function deathCause(raid) {
  const p = raid.player, h = raid.hurtBy || null, eff = p.body.effects || [], has = t => eff.some(e => e.type === t);
  const by = h && (h.bot || !h.type) ? { name: h.bot?.name || 'Scav', side: h.bot?.pmc ? h.bot.side : 'SCAV', boss: !!h.bot?.boss, role: h.bot?.role || null, level: h.bot?.level || null, weapon: h.weapon?.short || h.weapon?.name || null, part: h.part, dist: h.dist } : null;   // 自己的手雷 / 地雷炸出来的血流死了: 没有击杀者, 别写成 Scav
  if (h?.type && h.fatal) return { type: h.type, by: h.bot ? by : null, part: h.part };   // 地雷 / 破片 / 狙击手 / 榴弹 (hazards.js)
  if (h && h.fatal) return { type: h.melee ? 'Melee' : 'Bullet', by };
  if (raid.fell) return { type: 'Fall', by: null, part: 'lleg' };
  if (has('HeavyBleeding')) return { type: 'HeavyBleeding', by };
  if (has('LightBleeding')) return { type: 'LightBleeding', by };
  if (p.hydration <= 0) return { type: 'Dehydration', by: null };
  if (p.energy <= 0) return { type: 'Exhaustion', by: null };
  return { type: 'Undefined', by };
}

// ---------------- 黑幕 (原版 PreloaderUI 的黑色 Image，盖在一切界面上；死亡、撤离、失踪共用) ----------------
let veil = null;
export const blackScreen = {
  get el() {
    if (!veil) { veil = document.createElement('div'); veil.id = 'blackscreen'; veil.setAttribute('aria-hidden', 'true'); veil.hidden = true; }
    if (!veil.isConnected) document.body.append(veil);
    return veil;
  },
  set(alpha, background) { const e = this.el; e.hidden = !(alpha > 0); e.style.opacity = String(alpha); e.style.background = background || '#000'; },
  // FadeBlackScreen: 线性，sec 秒内到 alpha；页面在后台时 rAF 不走，用定时器兜底，不会卡在黑屏
  to(alpha, sec = 1) {
    const from = veil && !veil.hidden ? +veil.style.opacity || 0 : 0, t0 = performance.now(), token = this.token = {};
    return new Promise(done => {
      const step = () => {
        if (this.token !== token) return done();
        const k = clamp01((performance.now() - t0) / 1000 / Math.max(1e-3, sec)); this.set(from + (alpha - from) * k);
        if (k >= 1) { clearInterval(timer); done(); return; }
        requestAnimationFrame(step);
      };
      const timer = setInterval(() => { if (this.token !== token || performance.now() - t0 > sec * 1000 + 200) { clearInterval(timer); if (this.token === token) this.set(alpha); done(); } }, 250);
      requestAnimationFrame(step);
    });
  },
};

// ---------------- 声音 ----------------
let heart = null;
const heartbeat = ctx => heart ??= decodeClip(ctx, new URL('../assets/frontend/result/fp_death_heartbeat.m4a', import.meta.url)).catch(e => { heart = null; console.warn(e); return null; });
function deathSound(audio) {
  const c = audio?.ctx, g = audio?.master?.gain; if (!c || !g) return () => {};
  const base = () => (audio.levels?.master ?? 60) / 100, own = c.createGain(); let src = null, over = false;
  g.cancelScheduledValues(c.currentTime); g.setValueAtTime(g.value, c.currentTime); g.linearRampToValueAtTime(0, c.currentTime + DEATH.black);
  own.gain.value = base(); own.connect(c.destination);   // 心跳不经过战局总音量，不会跟着一起收掉
  heartbeat(c).then(buf => { if (!buf || over) return; src = c.createBufferSource(); src.buffer = buf; src.connect(own); src.start(); });
  return () => {
    if (over) return; over = true; const t = c.currentTime;
    g.cancelScheduledValues(t); g.setValueAtTime(base(), t);
    own.gain.setValueAtTime(own.gain.value, t); own.gain.linearRampToValueAtTime(0, t + 1);
    setTimeout(() => { try { src?.stop(); } catch { /* 已经播完 */ } own.disconnect(); }, 1200);
  };
}

const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), HEADWEAR = new Set(['helmet', 'face', 'eyewear', 'headset']);
export class DeathCam {
  constructor(raid) {
    this.raid = raid; this.t = 0; this.skip = false; this.cause = deathCause(raid);
    this.used = Math.max(0, raid.raidTime - raid.time);   // 战局用时停在死亡那一刻
    // 开着的背包 / 地图 / 搜刮 / 用药先收掉，不然会盖在黑屏上、或者留下关不掉的界面
    raid.closeKit?.(); raid.closeMap?.(); raid.input.setEnabled(false); raid.searching = null; raid.medT = 0; raid.lootReach = null; raid.hands?.stop?.();
    raid.audio.stopGuns?.(); raid.hud.show(false);
    this.quiet = deathSound(raid.audio);
    try { this.spawnBody(); } catch (e) { console.warn('death body', e); this.body = null; }
    try { this.dropGun(); } catch (e) { console.warn('death gun', e); this.gun = null; }
    this.cam0 = { p: raid.camera.position.clone(), q: raid.camera.quaternion.clone(), y: raid.player.y };
    const go = e => { if (this.t < DEATH.skipAfter) return; if (e.type === 'keydown' && !['Enter', 'Escape', ' '].includes(e.key)) return; e.preventDefault(); this.skip = true; };
    addEventListener('pointerdown', go, true); addEventListener('keydown', go, true);
    this.unbind = () => { removeEventListener('pointerdown', go, true); removeEventListener('keydown', go, true); };
    import('./resultView.js').then(m => m.deathPanel({ status: 'kia', seconds: this.used })).then(p => { if (this.over) p?.remove(); else this.panel = p; }).catch(e => console.warn('death panel', e));
  }
  // 玩家自己的第三人称身体: 姿势接低头看得到的那副骨架 (同一帧、同一套骨骼)，再交给原版布娃娃。头和头上的装备不画 (镜头就在头里)
  spawnBody() {
    const r = this.raid, p = r.player, C = r.chars, bv = r.bodyView; if (!C?.ragdoll || !bv) return;
    const M = C.meta.meshes, parts = (C.playerParts?.(r.loadout, r.side, r.playerLook) || []).filter(n => M[n] && M[n].kind !== 'head' && !(M[n].kind === 'equip' && HEADWEAR.has(M[n].slot)));
    const ch = C.create(parts); ch.root.position.copy(bv.root.position); ch.root.rotation.y = bv.root.rotation.y;
    bv.bones.forEach((b, i) => { ch.bones[i].position.copy(b.position); ch.bones[i].quaternion.copy(b.quaternion); ch.L[i].copy(bv.L[i]); ch.W[i].copy(bv.W[i]); ch.P[i].copy(bv.P[i]); });
    r.scene.add(ch.root); ch.root.updateMatrixWorld(true); bv.root.visible = false;
    const h = r.hurtBy, dir = h?.fatal && h.dir ? new THREE.Vector3(h.dir.x, h.dir.y, h.dir.z).normalize() : null;
    const bone = { head: 'Base_HumanHead', thorax: 'Base_HumanSpine3', stomach: 'Base_HumanSpine2', larm: 'Base_HumanLUpperarm', rarm: 'Base_HumanRUpperarm', lleg: 'Base_HumanLThigh1', rleg: 'Base_HumanRThigh1' }[h?.part] || 'Base_HumanSpine3';
    ch.die({ map: r.map, y: p.y, velocity: new THREE.Vector3(p.vx || 0, p.vy || 0, p.vz || 0), impulse: dir && { dir, bone } });
    this.body = ch; this.head = ch.bones[ch.lib.index.Base_HumanHead];
    this.head.matrixWorld.decompose(_p, _q, _s); const inv = _q.clone().invert(), cam = r.camera;
    // 镜头相对头骨的位置 / 朝向按死亡这一帧固定下来，之后跟着头骨走 (差得离谱时夹到 0.3 米)
    this.off = cam.position.clone().sub(_p).clampLength(0, .3).applyQuaternion(inv); this.rel = inv.multiply(cam.quaternion);
  }
  // 手里的枪掉到地上: 落点和朝向用地上物资的 placeLoose (raid.js)，从手里的高度自由落下
  dropGun() {
    const r = this.raid, p = r.player, w = r.weapon; if (!w?.item || !r.placeLoose) return;
    const l = r.placeLoose({ x: p.x - Math.sin(p.yaw) * .45, y: p.y, z: p.z - Math.cos(p.yaw) * .45, item: w.item, taken: false }, { lay: 1, yaw: p.yaw + 1.2 });
    r.loose?.push(l);
    this.gun = { l, y: r.camera.position.y - .35, q: r.camera.quaternion.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)), rest: null };
  }
  // 返回 true = 该结束战局了
  update(dt) {
    this.t += dt; const s = deathAt(this.t);
    this.body?.update(dt, { dist: 0, vx: 0, vz: 0, yaw: this.body.root.rotation.y });
    const g = this.gun, m = g?.l.mesh;
    if (m?.visible) {
      g.rest ||= { y: m.position.y, q: m.quaternion.clone() };
      const y = g.y - 4.905 * this.t * this.t, k = clamp01((g.y - Math.max(y, g.rest.y)) / Math.max(.05, g.y - g.rest.y));
      m.position.y = Math.max(y, g.rest.y); m.quaternion.slerpQuaternions(g.q, g.rest.q, k);
    }
    this.paint(s); if (this.panel) this.panel.opacity = s.panel;
    return this.t >= DEATH.stop || this.skip;
  }
  // 镜头: 每帧在 raid.js 摆完活人镜头之后覆盖
  view() {
    const cam = this.raid.camera;
    if (this.body) {
      this.head.updateWorldMatrix(true, false); this.head.matrixWorld.decompose(_p, _q, _s);
      cam.position.copy(this.off).applyQuaternion(_q).add(_p); cam.quaternion.copy(_q).multiply(this.rel);
      const g = this.body.ragdoll?.groundAt(cam.position.x, cam.position.y + .4, cam.position.z);
      if (Number.isFinite(g)) cam.position.y = Math.max(cam.position.y, g + .12);   // 头贴地时镜头不钻进地面
    } else {   // 没有人物资源: 只把镜头放倒
      const k = clamp01(this.t / .8), q = _q.setFromAxisAngle(_p.set(0, 0, 1), .9 * k * k);
      cam.position.set(this.cam0.p.x, Math.max(this.cam0.y + .2, this.cam0.p.y - 4.905 * this.t * this.t), this.cam0.p.z); cam.quaternion.copy(this.cam0.q).multiply(q);
    }
  }
  paint({ black, color, eye }) {
    const left = (1 - black) * (1 - color);
    if (!(eye > 0) || left <= 0) return blackScreen.set(1 - left);
    const w = innerWidth, h = innerHeight, stops = [0, .15, .3, .5, .65, .8, 1].map(e => `rgba(0,0,0,${(1 - left * eyeLight(eye, e)).toFixed(3)}) ${(Math.sqrt(e) * 100).toFixed(1)}%`);
    blackScreen.set(1, `radial-gradient(ellipse ${(DEATH.eye.axis * w).toFixed(1)}px ${Math.max(1, (.5 - eye) * h).toFixed(1)}px at 50% 50%, ${stops.join(',')}, #000 100%)`);
  }
  // raid.end() 调用: 黑幕留着 (结算界面出来以后再淡掉)，其它都收干净
  dispose() {
    if (this.over) return; this.over = true; this.unbind(); this.quiet(); this.panel?.remove(); this.panel = null; blackScreen.set(1);
    if (this.body) { this.body.root.removeFromParent(); this.body.skeleton.dispose(); }
  }
}
