// mechs.js - 实验室和储备站的机关 (离线端 Switch / ExfiltrationDoor / InteractiveProxy / AutoDoorSound / InteractiveSubscriber)
// 数据: switches.json 里 mech: 1 的那种 (tools/export_unity_mechs.py, 格式和离线端字段写在那里); 会动的部件是 slidedoor.js。
// 规则 (离线端场景里连好的线):
//   * 开关按下去要走完自己的时长 (电梯 25–35 秒, 卷帘门 60 秒, 水位 120 秒), 走完才算「打开」, 这时才改撤离点状态、带动下一个开关。
//   * 机库 / 停车场: 控制台打开大门 → 广播 + 卷帘门升起 → 撤离点生效。停车场另有一个钮能提前关掉广播 (广播一响掠夺者就来)。
//   * 三部电梯: 接通电源 → 按呼叫钮 → 等电梯到 (门自己开) → 进轿厢按楼层钮 → 关门、倒数几秒后离开。
//     主电梯和医疗区电梯走了 30 秒后可以再叫, 货梯只能用一次。
//   * 水闸: 打开水泵 → 等 2 分钟水位降下去 → 才能走。
//   * 储备站人防门: 合电闸 → 全图警报、撤离点开放, 一共开放 240 秒后断电关门。D-2: 总闸 → 开门按钮通电 → 卷帘门 40 秒横着开完 (时长在导出时已除以 1.5, 离线端的开关按 1.5 倍速走)。
//   * 门禁门只能在读卡器上刷卡; 塑料推拉门有人靠近自己开。
// 撤离点状态: 1 不存在 2 条件没满足 3 倒数 4 可以走 6 等人按楼层钮 (离线端 EExfiltrationStatus)
// 取舍: 单机没有别的玩家, 倒数到了只看玩家在不在轿厢里; 灯和警灯没做; 机库 / 停车场这局没开 (地点 base 60%) 时控制台照样能开门, 但撤离点不生效 (离线端那段判定在 IL2CPP 代码里, 没核到)。
import * as THREE from '../lib/three.module.js';
import { Switches, LOCKED, SHUT, OPEN } from './switches.js';
import { mechanismDoor } from './hearing.js';
import { ITEMS } from './items.js';
import { usableKey, spendKey } from './keyUsage.js';
// 撤离点的 hint 每次现算。取值函数全游戏只有这一个: 浏览器把它记在「这种形状的对象」上, 以前每个撤离点各写一个, 里面又连着战局和地图,
//   结果换了图、开了新局, 老的整张图 (几百兆) 和整局都放不掉 (2026-12-23 堆快照)
const HINT = { configurable: true, enumerable: true, get() { return this.hintNow(); } };
export const liveHint = (e, f) => { e.hintNow = f; Object.defineProperty(e, 'hint', HINT); };
export const BUSY = 8, EX = { none: 1, need: 2, count: 3, go: 4, wait: 6 };
const lerp = (a, b, k) => a + (b - a) * k, smooth = p => p * p * (3 - 2 * p);
const inBox = (b, x, y, z) => { const dx = x - b[0], dy = y - b[1], dz = z - b[2]; for (let i = 3; i < 12; i += 3) { const l = b[i] ** 2 + b[i + 1] ** 2 + b[i + 2] ** 2 || 1e-9; if (Math.abs(dx * b[i] + dy * b[i + 1] + dz * b[i + 2]) > l) return false; } return true; };

export class Mechs extends Switches {
  constructor(data, world = null, doors = null) {
    super({ nodes: data.nodes, alarms: [], doors: {}, readers: [], exits: [] }, world, doors);
    this.data = data; this.time = 0; this.fired = new Map(); this.card = data.card || {}; const by = new Map(); for (const d of doors?.list || []) if (d.id) by.set(d.id, d);
    for (const r of data.readers) { const d = by.get(r.door); if (!d) continue; const R = { ...r, door: d, x: r.p[0], y: r.p[1], z: r.p[2], boxes: r.bx ? [r.bx] : undefined }; d.reader ||= R; this.readers.push(R); }
    // Laboratory_DesignMain 516: 9226 → open_door → 9109 (once) → 9110.
    // 这扇门没有卡片模板，读卡器模型不能替代隔壁配电柜。交互盒来自 pick.json。
    const relay = by.get('door_Vendors_Temp_00012');
    if (relay?.lockedInit && !relay.key && data.readers.some(r => r.door === relay.id)) {
      relay.panelHint = '使用旁边配电室的开关打开门';
      this.panel = { name: 'open_door', tip: '打开门', p: [112.411, 1.063, -435.429],
        x: 112.411, y: 1.063, z: -435.429, relay };
    }
    this.slides = (doors?.list || []).filter(d => d.segs); this.byNode = new Map(); this.byExit = new Map();
    for (const d of this.slides) { const c = d.slide.ctl, put = (M, k) => M.has(k) ? M.get(k).push(d) : M.set(k, [d]); if (c.node !== undefined) put(this.byNode, c.node); else if (c.exit) put(this.byExit, c.exit); }
    this.autos = data.auto.map(a => ({ ...a, on: false, leaves: a.doors.map(id => by.get(id)).filter(Boolean), hold: 0 }));
    if (doors) doors.onAuto = d => { const a = this.autos[d.slide.ctl.auto]; if (!a) return false; a.hold = 1; return true; };   // Bot 走到感应门前 (还没进感应区也开)
    if (data.water && world?.group) this.water = pool(data.water, world);
    this.sounds = data.sounds.map(s => ({ ...s, voice: null, on: false, at: 0, gain: 0 })); this.xf = new Map(data.xf.map(x => [x.name, { ...x, st: EX.need, left: 0 }]));
    // 广播片段共用了机库的参考点，不是距机库 50 米以内才听得到的点声源。
    // 仍跟随原节点和状态位（包括停车场禁播），不改变机关、撤离或增援触发。
    const groups = new Map();
    this.localSounds = this.sounds.filter(s => {
      if (s.loop || !s.cue.startsWith('announcer_')) return true;
      const key = s.node + ':' + s.mask;
      if (!groups.has(key)) groups.set(key, { node: s.node, mask: s.mask, parts: [], on: false });
      groups.get(key).parts.push(s);
      return false;
    });
    this.broadcasts = [...groups.values()];
    for (const b of this.broadcasts) b.parts.sort((a,b) => a.delay[0] - b.delay[0]);
    this.paUntil = 0;
  }
  reset(audio = this.audio) {
    super.reset(audio); this.time = 0; this.fired.clear(); for (const n of this.nodes) { n.op = null; n.wait = 0; }
    for (const x of this.xf.values()) { x.st = EX.need; x.left = 0; } for (const a of this.autos) { a.on = false; a.hold = 0; } for (const s of this.sounds) { s.on = false; s.at = 0; } this.train?.reset();
  }
  // 撤离点挂上状态: power() = 现在能不能走, hint = 还差哪一步, time = 倒数几秒, inside(p) = 人在不在撤离区里
  linkExits(list, exits = [], bag = null, climb = null) {
    this.mine = [];
    for (const e of list || []) {
      let x = this.xf.get(e.id) || null, bd = 6; if (!x) for (const q of this.xf.values()) { const d = Math.hypot(q.p[0] - e.x, (q.p[1] - e.y) * .5, q.p[2] - e.z); if (d < bd) { bd = d; x = q; } } if (!x) continue;
      const base = exits.find(q => q.name === x.name) || {}; x.time = base.time || 8; x.manual = base.type === 'Manual'; e.mech = x.name; e.time = x.time; this.mine.push(e);
      // 第一个盒子是撤离区本体 (轿厢里 / 卷帘门外的车道), 第二个是门前的等候区, 站那儿只有提示
      if (x.bx) { e.inside = p => inBox(x.bx[0], p.x, p.y + .9, p.z); e.near = p => x.bx.some(b => inBox(b, p.x, p.y + .9, p.z)); }
      if (!e.open) x.st = EX.none;
      if (x.nodes.length) { e.power = () => x.st === EX.go || x.st === EX.count; liveHint(e, () => this.hintOf(x)); }
      else if (bag && base.req === 'Empty') { x.st = EX.go; e.power = () => !bag(); e.hint = '你的背包太大'; }   // 通风井: 背着背包钻不过去 (EXFIL_tip_backpack)
      else if (climb && base.req === 'Reference') { x.st = EX.go; e.power = () => !climb(); liveHint(e, () => climb() || ''); }   // 储备站峭壁: 要冰镐和伞绳、不能穿护甲
      else if (base.req === 'Train' && this.train) { const T = this.train; T.plan(base); T.exit = e; x.st = EX.go; e.power = () => T.leaving; e.time = base.time || 5; liveHint(e, () => T.hint()); }   // 装甲列车 (train.js)
    }
    return list;
  }
  // 现在差哪一步: 从撤离点往回找第一个还没打开的开关
  hintOf(x) {
    if (x.st === EX.wait) return '按下所需楼层按钮'; if (x.st === EX.none) return '这部电梯已经开走了';
    const chain = [], up = n => { if (!n || chain.includes(n)) return; for (const q of this.nodes) if (q.ops.some(([t, o]) => t === n.id && (o === 0 || o === 2)) && q.name.split('/')[0] === n.name.split('/')[0] && !/reset|floor/.test(q.name)) up(q); chain.push(n); };
    up(this.nodes.find(n => n.exit === x.name && (n.set === EX.wait || n.set === EX.go))); const n = chain.find(n => n.state !== OPEN); return n?.tip2 || n?.tip || '现在不能从这里撤离';
  }
  *usable(card = () => null) {
    if (this.panel?.relay.locked) yield this.panel;
    for (const n of this.nodes) if (n.box && n.state === SHUT && !n.op) yield n;
    for (const r of this.readers) if (r.door.locked && r.door.key) { r.tip = '刷卡'; yield r; }
  }
  swipe(r, card = () => null, raid = null) {
    const res = super.swipe(r, card, raid); this.beep(res.ok ? this.card.ok : this.card.no, r); if (res.ok) this.beep(this.card.unlock, r); return res;
  }
  beep(cue, p, max = 35, vol = 1) { const c = this.listener, g = c ? Math.max(0, 1 - Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z) / max) * vol : vol; if (cue && g > 0) this.audio?.doorCue?.(cue, g); }
  use(n, raid = null) {
    if (this.panel && n === this.panel) {
      const d = n.relay;
      if (!d.locked || d.key || d.noPower) return false;
      d.locked = false;
      if (d.target < .5) this.toggleLinkedDoor(d, raid);
      this.beep('entity_industrial_button', n);
      return true;
    }
    if (!n.box || n.state !== SHUT || n.op) return false; this.lids.open(n.id); this.cue(n);
    if (n.delay > 0) { n.op = { to: OPEN, t: n.delay, pre: true }; return true; } this.operate(n.id, 0, raid); return true;
  }
  operate(id, op, raid = null) {
    const n = this.nodes[id];
    if (op === 2) { if (n.state === LOCKED) n.state = SHUT; return; }
    if (op === 4) { n.op = null; n.state = LOCKED; return; }
    const to = op === 1 ? SHUT : OPEN; if (n.state === LOCKED || n.state === to || n.state === BUSY && n.op?.to === to) return;
    n.state = BUSY; n.op = { to, t: n.dur || 0 };
    // 只在实体闸门确实开始开启时上报。排水面也用 Slider，但不是门。
    for (const d of this.byNode.get(id) || []) {
      if (d.drive(to === OPEN) && to === OPEN && d.slide.solid) mechanismDoor(raid, d.home);
    }
    // 外侧节点实际驱动 slide_buffer_gate；内侧只是延迟转发。自动关门也走这里。
    if (n.key === 'outside_buffer_trigger')
      this.beep(to === OPEN ? 'keeper_roller_shutter_door_open' : 'keeper_roller_shutter_door_close', n, to === OPEN ? 35 : 50);
  }
  finish(n, raid) {
    const op = n.op; n.op = null; if (op.pre) { this.operate(n.id, 0, raid); return; }
    n.state = op.to; if (op.to !== OPEN) { this.lids.close(n.id); return; } if (n.hold) n.shutAt = this.time + n.hold;   // 开几秒自己关 (灯塔顶层的缓冲门)
    if (n.key) this.fired.set(n.key, this.time);
    const x = n.exit && this.xf.get(n.exit);
    if (x && (n.need?.length ? n.need.includes(x.st) : x.st !== EX.none)) this.setExit(x, n.set);
    for (const [t, o] of n.ops) this.operate(t, o, raid);
  }
  setExit(x, st) { x.st = st; if (st === EX.count) x.left = x.time + .4; for (const d of this.byExit.get(x.name) || []) if (d.drive(st === EX.wait) && d.snd) { const c = d.snd[st === EX.wait ? 'open' : 'squeak']?.[0]; if (c) this.later(c, d, d.segs[0].delay); } }
  later(cue, d, t) { (this.queue ||= []).push({ cue, p: { x: d.home.x, y: d.home.y + 1, z: d.home.z }, t }); }
  update(dt, listener, yaw = 0, raid = null) {
    this.listener = listener; this.time += dt; this.lids.update(dt, listener);
    for (const n of this.nodes) { if (n.op && (n.op.t -= dt) <= 0) this.finish(n, raid); if (n.shutAt && this.time >= n.shutAt) { n.shutAt = 0; if (n.state === OPEN) this.operate(n.id, 1); } }
    for (const x of this.xf.values()) if (x.st === EX.count && (x.left -= dt) <= 0) x.st = EX.none;   // 电梯开走了
    if (this.water) { const n = this.nodes[this.data.water.node], w = this.water, k = n.op ? smooth(1 - Math.min(1, n.op.t / n.dur)) : n.state === OPEN ? 1 : 0; if (k !== w.k) { w.k = k; w.position.fromArray(this.data.water.p).addScaledVector(w.to, k); w.updateMatrix(); w.matrixWorldNeedsUpdate = true; } }
    if (this.queue?.length) this.queue = this.queue.filter(q => (q.t -= dt) > 0 || (this.beep(q.cue, q.p, 50), false));
    if (raid && !raid.ended) for (const e of this.mine || []) { const x = this.xf.get(e.mech); if (x.st === EX.count && e.inside?.(raid.player)) raid.extractT = Math.max(raid.extractT || 0, x.time + .4 - x.left - dt); }   // 电梯按楼层钮起算, 不从站进去那刻起算 (中途挪一步不会错过)
    this.train?.update(dt, this.time, listener, yaw, raid, this.audio);
    if (raid) this.senses(dt, raid); this.voices(dt, listener, yaw);
  }
  // 感应门: 有活人站在触发盒里就开, 都走开才关
  senses(dt, raid) {
    const p = raid.player;
    for (const a of this.autos) {
      a.hold = Math.max(0, a.hold - dt); const near = b => Math.abs(b.x - a.box[0]) < 4 && Math.abs(b.z - a.box[2]) < 4 && inBox(a.box, b.x, b.y + .9, b.z);
      const on = a.hold > 0 || !p.body.dead && near(p) || raid.bots.some(b => b.alive && near(b)); if (on === a.on) continue;
      a.on = on; for (const d of a.leaves) d.drive(on); this.beep(a.snd[on ? 0 : 1], { x: a.p[0], y: a.p[1] + 1, z: a.p[2] }, a.max, a.vol);
    }
  }
  // 首次解码可能晚于拉闸。等整句齐备后再排入音频时钟，超时或静音不追播。
  broadcast() {
    for (const b of this.broadcasts) {
      const on = !!(this.nodes[b.node].state & b.mask);
      if (on !== b.on) {
        b.on = on;
        if (!on) { b.playing?.stop(); b.playing = null; b.retry = null; continue; }
        b.retry = this.time;
        b.expires = this.time + 12;
      }
      if (b.playing && this.audio?.ctx?.currentTime >= b.playing.end) b.playing = null;
      if (!on || b.retry == null || this.time < b.retry) continue;
      if (this.time > b.expires) { b.retry = null; continue; }
      const line = this.audio?.announce?.(b.parts, this.paUntil);
      if (line == null) { b.retry = this.time + .2; continue; }
      b.retry = null;
      if (line) { this.paUntil = line.end + .2; b.playing = line; }
    }
  }
  // 跟着开关状态的声音: 状态对上以后等 delay 秒; 循环的一直放到状态变掉 (淡入淡出), 一次性的放一遍, delay 是一段范围的 (警报) 隔一会儿放一遍
  voices(dt, L, yaw) {
    if (this.broadcasts.length) this.broadcast();
    for (const s of this.localSounds) {
      const n = this.nodes[s.node], on = !!(n.state & s.mask), gap = s.loop && s.delay[1] > s.delay[0], wait = () => s.delay[0] + Math.random() * (s.delay[1] - s.delay[0]);
      if (on !== s.on) { s.on = on; s.at = on ? this.time + (gap ? 0 : wait()) : Infinity; }
      let p = s.p; if (s.to) { const k = n.op ? smooth(1 - Math.min(1, n.op.t / n.dur)) : n.state === OPEN ? 1 : 0, u = n.op?.to === SHUT ? 1 - k : k; p = [lerp(s.p[0], s.to[0], u), lerp(s.p[1], s.to[1], u), lerp(s.p[2], s.to[2], u)]; }
      const dx = p[0] - L.x, dz = p[2] - L.z, d = Math.hypot(dx, p[1] - L.y, dz), g = Math.max(0, 1 - d / s.max) * s.vol;
      if (!s.loop || gap) { if (on && this.time >= s.at) { s.at = gap ? this.time + s.sec + wait() : Infinity; if (g > 0) this.beep(s.cue, { x: p[0], y: p[1], z: p[2] }, s.max, s.vol); } continue; }
      const want = on && this.time >= s.at ? 1 : 0, f = s.fade[want ? 0 : 1]; s.gain = f > 0 ? Math.max(0, Math.min(1, s.gain + (want ? dt : -dt) / f)) : want;
      if (s.gain * g <= 0) { s.voice?.stop(); s.voice = null; continue; }
      s.voice ||= this.audio?.loop?.('doors', s.cue) || null; s.voice?.set(s.gain * g, .87 * (dx * Math.cos(yaw) - dz * Math.sin(yaw)) / Math.max(1, d));
    }
  }
  stop() {
    super.stop(); this.train?.hush(); this.train?.releaseCargo?.();
    for (const s of this.sounds || []) { s.voice?.stop(); s.voice = null; s.gain = 0; }
    for (const b of this.broadcasts || []) { b.playing?.stop(); b.playing = null; b.on = false; b.retry = null; }
    this.paUntil = 0; this.queue = [];
  }
}
// 排水池的水面: 一块平面跟着水位开关往下走。颜色和反射照材质 Wastewater (FX/SimpleWater4: _BaseColor / _ReflectionColor / 菲涅耳), 波纹借用离线端水面的法线图。迷宫的酸池 (labyrinth.js) 也用它, 换个颜色。
// 取舍: 没有折射和倒影, 反射用当地的灯光亮度代替
export function pool(w, world) {
  const u = new THREE.Vector3(...w.u), v = new THREE.Vector3(...w.v), g = new THREE.BufferGeometry(), P = [], I = [0, 1, 2, 2, 1, 3], tex = new THREE.TextureLoader().load(`${world.base}/../_shared/water/fine.png`);
  for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) P.push(u.x * a + v.x * b, u.y * a + v.y * b, u.z * a + v.z * b);
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3)); g.setIndex(I);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.colorSpace = THREE.NoColorSpace; const time = { value: 0 };
  const m = new THREE.MeshLambertMaterial({ color: new THREE.Color().setRGB(...(w.color || [.0956, .0956, .052]), THREE.SRGBColorSpace), ...(w.glow && { emissive: new THREE.Color().setRGB(...w.glow, THREE.SRGBColorSpace) }), transparent: true, opacity: .88, side: THREE.DoubleSide, forceSinglePass: true }); m.name = 'Wastewater'; m.userData.water = true;
  m.customProgramCacheKey = () => 'labpool';
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, { pTex: { value: tex }, pTime: time }); sh.vertexShader = 'varying vec3 vPool;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvPool = (modelMatrix * vec4(position, 1.0)).xyz;');
    sh.fragmentShader = 'varying vec3 vPool; uniform sampler2D pTex; uniform float pTime;\n' + sh.fragmentShader
      .replace('#include <normal_fragment_maps>', `vec2 pS = (texture2D(pTex, vPool.xz * .21 + pTime * vec2(.011, .017)).xy + texture2D(pTex, vPool.zx * .37 - pTime * vec2(.013, .009)).xy - 1.0) * .18; vec3 pN = normalize(vec3(-pS.x, 1.0, pS.y)); normal = normalize(mat3(viewMatrix) * pN);`)
      .replace('#include <opaque_fragment>', `float pF = .02 + .81 * pow(1.0 - clamp(dot(pN, normalize(cameraPosition - vPool)), 0.0, 1.0), 1.79 * 2.0); outgoingLight += reflectedLight.indirectDiffuse / max(diffuseColor.rgb, vec3(.002)) * pF * .18; diffuseColor.a = max(diffuseColor.a, pF);\n#include <opaque_fragment>`);
  };
  if (world.bakedLighting) world.bakedLighting.apply(m);
  const o = new THREE.Mesh(g, m); o.name = 'labpool'; o.to = new THREE.Vector3(...w.to); o.k = 0; o.position.fromArray(w.p); o.matrixAutoUpdate = false; o.updateMatrix(); o.castShadow = o.receiveShadow = false;
  m.onBeforeRender = () => { time.value = performance.now() / 1000 % 3600; if (!m.userData.sdcBakedLighting && world.bakedLighting) { world.bakedLighting.apply(m); m.needsUpdate = true; } };
  world.group.add(o); return o;
}
// 储备站峭壁斜坡 (地点 base: PassageRequirement Reference): 身上要有红色冰镐和伞绳, 不能穿护甲 → 还差什么 (都齐了 = null)
const AXE = '5c0126f40db834002a125382', ROPE = '5c12688486f77426843c7d32';
export function climbGap(loadout) {
  const all = Array.from(loadout.walk(true), e => ITEMS[e.item.id]?.id), S = loadout.slots;
  if (!all.includes(AXE)) return `你需要 ${ITEMS[AXE]?.name || 'Red Rebel冰镐'} 才能从这里撤离`; if (!all.includes(ROPE)) return `你需要 ${ITEMS[ROPE]?.name || '伞绳'} 才能从这里撤离`;
  return S.armor ? '穿着护甲时你无法攀爬' : null;   // 离线端 0x2bb9c30: 只看胸甲槽, 装甲胸挂不算
}
// 进图要刷的门禁卡 (地点 base 的 AccessKeys, 一次性的): 先找身上的, 再找仓库里的 → {item, from}
export function accessCard(profile, keys) {
  if (!keys?.length) return null;
  for (const root of [profile.loadout, profile.stash]) {
    for (const {item, grid, locked} of root?.walk(true) || []) {
      // 仓库、整理台、卡盒是不同的 Grid。始终在找到卡的那一格扣除。
      if (!locked && keys.some(id => usableKey(item, id))) return { item, from: grid || root };
    }
  }
  return null;
}
export function spendCard(profile, keys) { const c = accessCard(profile, keys); return !!c && spendKey(c.from, c.item) !== null; }
