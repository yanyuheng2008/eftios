// hazards.js - 雷区 / 定向雷 (MON-50) / 边界狙击手 / 榴弹爆炸。数据: maps/<图>/hazards.json (tools/export_hazards.py), 规则照 PC 离线端反汇编 (地址写在那个工具的文件头, 全文 analysis/lighthouse/HAZARDS.md)
//  * 雷区 Minefield: 踏进去当场炸一次 (首爆: 随机几个部位各 dmg1); 以后每秒看一次, 还在区里、又离上次爆炸挪开了 move 里抽的那几米, 就再炸 (再爆: 每个部位各 dmg2, 基本必死)。
//    边界不是直线: 本地坐标加 cos((x+z)·频率)·幅度 的波纹, 四边再往里缩 inset 米。站着的人在 dmgR 内按距离吃一部分, stunR 内震荡。
//  * 边界狙击 SniperFiringZone: 每 every 秒一枪。第一枪 hitFirst 的概率打中; 之后在区里 hitIn、在外圈 hitEdge。区里打胸, 外圈打四肢 / 腹; 在区里连着超过 head 枪以后打头。先响枪, 子弹约 2 秒后到。
//  * MON-50: 走进它前面的三个触发盒就炸, 朝前 ±half 度、range 米内挨破片 (near 米内躲不掉), 用掉就没了。
// 取舍: 只有玩家会触发 (离线端机器人按导航绕开雷区); 灯塔岛的 MON-50 在玩家带着数字解码器时不炸 (离线端由商人的服务端状态关掉)。
import * as THREE from '../lib/three.module.js';
import { ITEMS } from './items.js';
import { muzzleOf } from './posts.js';
import { blastHeard } from './hearing.js';

export const DSP = ['62e910aaf957f2915e0a5e36'];   // 数字安全 DSP 无线电收发器
const PARTS = ['thorax', 'stomach', 'larm', 'rarm', 'lleg', 'rleg', 'head'], NAME = { mine: '地雷', mon: '定向雷', sniper: '狙击手', vog: '榴弹' };
const TYPE = { mine: 'Landmine', mon: 'GrenadeFragment', sniper: 'Sniper', vog: 'Explosion' };
// 点在盒子里的位置 (−1…1 三个分量), 不在盒子里返回 null。盒子 = [中心, 三条半轴]
export function boxAt(b, x, y, z) {
  const dx = x - b[0], dy = y - b[1], dz = z - b[2], out = [0, 0, 0];
  for (let i = 0; i < 3; i++) { const k = 3 + i * 3, l = b[k] ** 2 + b[k + 1] ** 2 + b[k + 2] ** 2; if (!(l > 0)) return null; const t = (dx * b[k] + dy * b[k + 1] + dz * b[k + 2]) / l; if (t < -1 || t > 1) return null; out[i] = t; }
  return out;
}
// 0x3ee08a0: 离四边还剩几米 (世界尺度) 都不小于 inset 才算在区里
export function inZone(r, x, y, z) {
  const u = boxAt(r.box, x, y, z); if (!u) return false; const [ex, , ez] = r.ext, [f, a] = r.wave || [0, 0], I = r.inset, B = r.box;
  const sx = Math.hypot(B[3], B[4], B[5]) / ex, sz = Math.hypot(B[9], B[10], B[11]) / ez, lx = u[0] * ex, lz = u[2] * ez, w = Math.cos((lx + lz) * f) * a, X = lx + w, Z = lz + w;
  return (X + ex) * sx >= I[0] && (ex - X) * sx >= I[1] && (Z + ez) * sz >= I[2] && (ez - Z) * sz >= I[3];
}
const pick = (rng, [a, b]) => a + rng() * (b - a);

export class Hazards {
  constructor(raid, data, rng = Math.random) {
    this.raid = raid; this.data = data; this.rng = rng; this.t = 0; this.mine = null; this.snipe = null; this.used = new Set(); this.shots = []; this.puffs = []; this.log = [];
    this.trig = []; for (const m of data?.directional || []) for (const b of m.trig) this.trig.push({ m, b, r: Math.hypot(b[3], b[5]) + Math.hypot(b[9], b[11]) });
  }
  get player() { return this.raid.player; }
  // 带没带数字解码器 (灯塔岛: 有它 Zryachiy 不打、岛上的定向雷不炸)
  get cleared() { if ((this.dspT ?? -9) < this.t - 1) { this.dspT = this.t; this.dspOn = !!this.raid.loadout?.allItems?.().some(i => DSP.includes(ITEMS[i.id]?.id)); } return this.dspOn; }
  update(dt) {
    this.t += dt; const p = this.player, dead = p.body.dead; this.fx(dt);
    for (let i = this.shots.length - 1; i >= 0; i--) { const s = this.shots[i]; if ((s.t -= dt) <= 0) { this.shots.splice(i, 1); s.run(); } }
    if (dead || !this.data) return;
    this.stepMine(p); this.stepMon(p); this.stepSniper(dt, p);
  }
  stepMine(p) {
    const m = this.mine;
    if (!m) { const z = (this.data.mines || []).find(z => Math.hypot(p.x - z.box[0], p.z - z.box[2]) < 260 && inZone(z, p.x, p.y + .3, p.z)); if (z) this.mine = { z, next: this.t + 1, at: null }, this.blow(this.mine, true); return; }
    if (this.t < m.next) return; m.next = this.t + 1;
    if (!boxAt(m.z.box, p.x, p.y + .3, p.z)) { this.mine = null; return; }
    if (inZone(m.z, p.x, p.y + .3, p.z) && Math.hypot(p.x - m.at.x, p.y - m.at.y, p.z - m.at.z) >= m.far) this.blow(m, false);
  }
  blow(m, first) {
    const p = this.player, z = m.z, list = first ? z.parts1 : z.parts2; m.at = { x: p.x, y: p.y, z: p.z }; m.far = pick(this.rng, z.move);
    const n = first ? Math.min(list.length, 2 + (this.rng() * Math.max(0, list.length - 2) | 0)) : list.length;
    const parts = list.slice().sort(() => this.rng() - .5).slice(0, n); this.boom('mine', m.at, 1); this.stun(z.stun[0], 1);
    for (const part of parts) this.hurt(part, first ? z.dmg1 : z.dmg2, 'mine', { wound: /leg/.test(part) ? 4 | (first ? 1 : 2) : first ? 1 : 2 });
    this.splash(m.at, z.dmgR, z.dmg1, 'mine'); this.log.push({ t: this.t, kind: 'mine', first, parts });
  }
  stepMon(p) {
    for (const { m, b, r } of this.trig) {
      if (this.used.has(m) || Math.abs(p.x - b[0]) > r + .5 || Math.abs(p.z - b[2]) > r + .5 || Math.abs(p.y - b[1]) > 4 || !(boxAt(b, p.x, p.y + .1, p.z) || boxAt(b, p.x, p.y + .9, p.z))) continue;
      if (/LHZONE/.test(m.path) && this.cleared) continue;
      this.used.add(m); const at = { x: m.p[0], y: m.p[1] + .3, z: m.p[2] }; this.boom('mine', at, .8); const dx = p.x - at.x, dz = p.z - at.z, d = Math.hypot(dx, dz), cos = d > .3 ? (dx * m.dir[0] + dz * m.dir[2]) / d : 1;
      this.log.push({ t: this.t, kind: 'mon', d }); if (d > m.range || cos < Math.cos(m.half * Math.PI / 180) || !this.clear(at, { x: p.x, y: p.y + .8, z: p.z })) continue;
      const k = d <= m.near ? 1 : 1 - (d - m.near) / Math.max(.1, m.range - m.near) * .8, hits = Math.max(1, Math.round(m.frags * .06 * k)); this.stun(3, k);   // 100 片撒在 120° 的扇面里, 人挡住的约 6%
      for (let i = 0; i < hits && !p.body.dead; i++) this.hurt(PARTS[Math.min(6, this.rng() * 7 | 0)], 70 * k, 'mon', { wound: this.rng() < .5 ? 1 : 2 });
    }
  }
  // 报复区 (海岸线终点站大门, SniperFireTargetManager): 先闯进警戒区 GuardedZone (arm) 上了名单才打, 离开全部报复区就忘掉
  revenge(p) {
    const L = this.data.snipers?.filter(z => z.arm); if (!L?.length) return; if (L.some(z => z.arm.some(b => boxAt(b, p.x, p.y + .9, p.z)))) this.wanted = true; else if (this.wanted && !L.some(z => boxAt(z.box, p.x, p.y + .9, p.z))) this.wanted = false;
  }
  // 撤离圈压着狙击区边的 (立交桥发电站的车): 站在圈里不挨枪, 不然没法撤
  get safe() { const p = this.player; return (this.data.safe || []).some(P => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) if (P[i][1] > p.z !== P[j][1] > p.z && p.x < (P[j][0] - P[i][0]) * (p.z - P[i][1]) / (P[j][1] - P[i][1]) + P[i][0]) c = !c; return c; }); }
  stepSniper(dt, p) {
    if (this.data.safe && this.safe) { this.snipe = null; return; }
    this.revenge(p); let s = this.snipe;
    const immune = z => !!this.raid.map.switches?.sniperImmune?.(z,p);
    const z = s?.z && !immune(s.z) && boxAt(s.z.box, p.x, p.y + .9, p.z) ? s.z : (this.data.snipers || []).find(z => !immune(z) && (!z.arm || this.wanted) && boxAt(z.box, p.x, p.y + .9, p.z));
    if (!z) { this.snipe = null; return; } if (s?.z !== z) s = this.snipe = { z, t: 0, n: 0, first: true };
    if ((s.t -= dt) > 0) return; s.t = z.every; const inn = inZone({ ...z, wave: null }, p.x, p.y + .9, p.z), hit = this.rng() <= (s.first ? z.hitFirst : inn ? z.hitIn : z.hitEdge); s.first = false; s.n = inn ? s.n + 1 : 0;
    const from = z.from || [z.box[0], z.box[1] + 30, z.box[2]], src = { x: from[0], y: from[1], z: from[2], map: this.raid.map }, head = s.n > z.head;
    this.shots.push({ t: 1.4, run: () => this.raid.audio.shot(ITEMS.sv98 || ITEMS.mosin, src, this.player) });
    this.shots.push({ t: 2, run: () => { this.log.push({ t: this.t, kind: 'sniper', hit, inn, head }); const L = head ? ['head'] : inn ? z.partsIn : z.partsEdge, q = this.player; if (!hit || q.body.dead) { this.near(q, src); return; } this.hurt(L[Math.min(L.length - 1, this.rng() * L.length | 0)], head ? 400 : 75, 'sniper', { wound: this.rng() < .5 ? 1 : 0, src }); } });
  }
  // 没打中: 子弹落在脚边, 溅一下土
  near(p, src) { const a = this.rng() * 6.28, r = .7 + this.rng() * 1.2, x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r, l = this.raid.map.locate(x, z, p.y, 2); this.dust({ x, y: l?.y ?? p.y, z }, .35); }
  clear(a, b) { return this.raid.map.lineOfSight ? this.raid.map.lineOfSight(a, b) : true; }
  // 榴弹 (AGS-30 VOG-30): t 秒后落地, near 米内满伤, 到 far 米降到 0; 隔着墙不算
  grenade(at, t, { near = 4, far = 10, dmg = 100, by = null } = {}) {
    this.shots.push({ t, run: () => {
      this.boom('vog', at, .7); const p = this.player, d = Math.hypot(p.x - at.x, p.y + .9 - at.y, p.z - at.z); this.log.push({ t: this.t, kind: 'vog', d });
      if (d < far && !p.body.dead && this.clear({ ...at, y: at.y + .4 }, { x: p.x, y: p.y + .9, z: p.z })) { const k = d <= near ? 1 : 1 - (d - near) / (far - near), n = 1 + Math.round(3 * k); this.stun(5 * k, k); for (let i = 0; i < n && !p.body.dead; i++) this.hurt(PARTS[Math.min(5, this.rng() * 6 | 0)], dmg * k / 2, 'vog', { by, wound: this.rng() < .4 * k ? 2 : 1 }); }
      this.splash(at, far, dmg, 'vog', by);
    } });
  }
  // 旁边的机器人
  splash(at, r, dmg, kind, by = null) { for (const b of this.raid.bots) { if (!b.alive || b === by || by && b.group === by.group) continue; const d = Math.hypot(b.x - at.x, b.y - at.y, b.z - at.z); if (d >= r) continue; for (const part of ['lleg', 'rleg', 'stomach']) b.body.damage(part, dmg * (1 - d / r)); if (b.body.dead) b.die(); } }
  stun(sec, k) { const p = this.player; if (sec > 0) (p.buffs ??= []).push({ type: 'Contusion', value: 0, delay: 0, left: Math.max(1, sec) }); this.raid.kickCamera?.(k); }
  hurt(part, dmg, kind, { wound = 0, src = null, by = null } = {}) {
    const R = this.raid, b = R.player.body; if (b.dead || !(dmg > 0)) return; b.shot(part, dmg, dmg, this.rng, wound); const dir = src && { x: R.player.x - src.x, y: R.player.y - src.y, z: R.player.z - src.z };
    R.hurtBy = { type: TYPE[kind], name: by ? null : NAME[kind], bot: by, weapon: null, part, dist: src ? Math.hypot(dir.x, dir.y, dir.z) : 0, dir, fatal: b.dead }; R.log.hurt += dmg;
    R.hitfx?.hit({ part, dmg, absorbed: 0, painkiller: b.analgesia > 0 }); R.audio.hurt({ armor: false, part, damage: dmg, dead: b.dead, critical: b.total() / b.totalMax() < .2 });
  }
  // 声音按距离三层混 (离线端 landmineBank: 10–30 米近转远, 60–200 米远转很远, 听距 1000 米)
  boom(kind, at, size) {
    const A = this.raid.audio, L = this.player, d = Math.hypot(at.x - L.x, at.y - L.y, at.z - L.z), r = (a, b) => Math.max(0, Math.min(1, (d - a) / (b - a))), n = r(10, 30), f = r(60, 200), src = { ...at, map: this.raid.map };
    blastHeard(this.raid, at);
    for (const [cue, k] of [[kind, 1 - n], [kind + 'Far', n * (1 - f)], [kind + 'Distant', f]]) if (k > .01) A?.impact?.(cue, src, L, k, 'blast');
    this.dust(at, size);
  }
  // 固定机枪的枪口 (枪座上方, 朝目标前伸一米), 顺带闪一下
  muzzle(bot) { const g = bot.post.gun, k = 1.1, m = muzzleOf(bot), o = m ? { x: m.x, y: m.y, z: m.z } : { x: g.p[0] - Math.sin(bot.yaw) * k, y: g.p[1] + .15, z: g.p[2] - Math.cos(bot.yaw) * k }; (this.cloud ||= new Cloud(this.raid.scene)).list.push({ ...o, vx: 0, vy: 0, vz: 0, r: .3 + this.rng() * .15, g: 0, t: 0, life: .045, c: [1, .8, .45], o: 1 }); return o; }
  dust(at, size) { (this.cloud ||= new Cloud(this.raid.scene)).add(at, size); }
  fx(dt) { this.cloud?.tick(dt, this.raid.camera); }
  warm() { if (this.data && !this.raid.audio.recordings?.ready?.('blast')) void this.raid.audio.recordings?.load?.('blast'); }
  dispose() { this.cloud?.dispose(); this.cloud = null; this.shots.length = 0; }
}

// 爆炸的土和烟: 一次绘制, 软圆点贴片; 前几十毫秒带一团火光
const VERT = `attribute vec4 a; attribute vec4 b; varying vec2 vUv; varying vec4 vC; void main(){ vUv = position.xy; vC = b; vec4 p = viewMatrix * vec4(a.xyz, 1.0); p.xy += position.xy * a.w; gl_Position = projectionMatrix * p; }`;
const FRAG = `varying vec2 vUv; varying vec4 vC; void main(){ float d = dot(vUv, vUv) * 4.0; if (d > 1.0) discard; float s = (1.0 - d) * (1.0 - d); gl_FragColor = vec4(vC.rgb, vC.a * s); }`;
class Cloud {
  constructor(scene, max = 160) {
    const g = this.geometry = new THREE.InstancedBufferGeometry(), q = new THREE.PlaneGeometry(1, 1); g.index = q.index; g.setAttribute('position', q.attributes.position); this.max = max; this.list = [];
    this.a = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4); this.b = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4); g.setAttribute('a', this.a); g.setAttribute('b', this.b); g.instanceCount = 0;
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, toneMapped: false })); this.mesh.frustumCulled = false; this.mesh.visible = false; this.mesh.renderOrder = 4; this.mesh.name = 'blast'; scene.add(this.mesh);
  }
  add(at, size) {
    const n = Math.round(10 + 26 * size), R = Math.random; if (size > .5) this.list.push({ x: at.x, y: at.y + .5, z: at.z, vx: 0, vy: 0, vz: 0, r: 3.2 * size, g: 0, t: 0, life: .09, c: [1, .72, .34], o: 1 });
    for (let i = 0; i < n && this.list.length < this.max; i++) { const a = R() * 6.28, s = R() * 2.6 * size, k = .16 + R() * .14; this.list.push({ x: at.x, y: at.y + .1, z: at.z, vx: Math.cos(a) * s, vy: (1.5 + R() * 5) * size, vz: Math.sin(a) * s, r: (.5 + R() * .9) * size + .15, g: 1.3 * size, t: 0, life: .9 + R() * 2.2 * size, c: [k * 1.12, k, k * .85], o: .5 }); }
  }
  tick(dt) {
    const L = this.list; if (!L.length) { this.mesh.visible = false; return; } let n = 0;
    for (let i = L.length - 1; i >= 0; i--) { const p = L[i]; if ((p.t += dt) >= p.life) { L.splice(i, 1); continue; } const d = Math.exp(-dt * 1.9); p.vx *= d; p.vz *= d; p.vy = p.vy * d - dt * 1.1; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.r += p.g * dt; }
    for (const p of L) { const k = 1 - p.t / p.life; this.a.setXYZW(n, p.x, p.y, p.z, p.r * 2); this.b.setXYZW(n++, p.c[0], p.c[1], p.c[2], p.o * k); }
    this.geometry.instanceCount = n; this.mesh.visible = n > 0; this.a.needsUpdate = this.b.needsUpdate = true;
  }
  dispose() { this.mesh.parent?.remove(this.mesh); this.geometry.dispose(); this.mesh.material.dispose(); }
}
