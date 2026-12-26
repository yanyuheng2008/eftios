// useitems.js - 用药 / 吃喝的第一人称: 枪 (刀) 先收走 → 手里拿着那件东西照离线端的动画状态机做动作 → 收起 → 枪拿回来。
// 规则照 PC 离线端 (反汇编, analysis/use_items/NOTES.md): 动作不拉伸, 循环「使用」片段直到治疗效果结束 (raid.medT), 再置 Active = 假走收起动作, 动画事件 WeapOut 才换回枪;
// 医疗包接着治下一处 = NextLimb, 每处换一种动作 (AnimationVariant: 绷带 / 注射器); 中途停下 = Active 置假, 按控制器里的 BREAK (拿出动作倒放) 收回去。
// 数据 = assets/useitems/use.json (tools/export_use_items.py):
//   items[模板 id] = {ctrl, fam, var 变体数, bones [[骨骼, 顶点 → 骨骼局部 3×4]…], mats, snd {事件: 声音}}; ctrls[ctrl] = {d 起始状态, s [{n, c 片段, sp 速度, lp 循环, sk 速度乘 UseTimeMultiplier, tr, ev}…]}
//   动作 assets/fpanim/use/<fam>.fpa: 双臂 + weapon + 物品骨骼 + 「s:骨骼」(位置 = 缩放, 缩到 0 就是藏起来); 网格 assets/useitems/<id>.bin。
import * as THREE from '../lib/three.module.js';
import { ITEMS } from './items.js';
import { FPAnimator, FPRig, FPAData, blendInto } from './fpanim.js';

const ok = ([k, mode, th], P) => { const v = +(P[k] ?? 0); return mode === 1 ? v !== 0 : mode === 2 ? v === 0 : mode === 3 ? v > th : mode === 4 ? v < th : mode === 6 ? v === th : mode === 7 ? v !== th : false; };
// Unity Animator 一层的解释器。dur(片段) 秒; on.enter({clip, at, speed, loop, fade}) 换片段; on.event(名字, 参数)
// 每个状态的进度 n 从 0 走到 1 (倒放的也是, 片段时刻 = 1 − n); 有退出时刻的过渡只在走到那一刻时看一次条件, 循环状态每圈看一次; 没有退出时刻的随时看
export class Machine {
  constructor(def, dur, on, P = {}) { this.S = def.s; this.dur = dur; this.on = on; this.P = { Active: true, NextLimb: false, AnimationVariant: 0, UseTimeMultiplier: 1, ...P }; this.done = false; this.tail = null; this.enter(def.d, 0, 0); }
  get state() { return this.S[this.cur].n; }
  enter(i, off, fade) {
    const s = this.S[i], d = s.c ? this.dur(s.c) : 0, k = s.sp * (s.sk ? this.P.UseTimeMultiplier : 1); this.cur = i; this.n = this.seen = off; this.fresh = true; this.age = 0; this.lock = fade;
    this.len = d > 0 && k ? d / Math.abs(k) : 1;   // 没有片段的状态按 1 秒算 (Unity 的惯例)
    if (s.c) this.on.enter?.({ clip: s.c, at: (k < 0 ? 1 - off : off) * d, speed: k, loop: !!s.lp && k > 0, fade });
  }
  fire(s, from, to, first, quiet) { for (const [t, fn, p] of s.ev) { const lo = s.lp ? Math.floor(from) : 0; for (let c = lo; c <= (s.lp ? to : 0); c++) if ((c + t > from || first && c + t === from) && c + t <= to) { if (!quiet || fn === 'Sound') this.on.event?.(fn, p); if (this.done) return; } } }
  update(dt) {
    const T = this.tail; if (T) { const to = Math.min(T.n + dt / T.len, T.end); this.fire(T.s, T.n, to, false, true); T.n = to; if ((T.left -= dt) <= 0) this.tail = null; }   // 过渡里还没走完的上一个状态: 只放声音
    for (let k = 0; k < 6 && !this.done; k++) {
      const s = this.S[this.cur], from = this.n, to = from + dt / this.len, seen = this.seen; let hit = null, at = to;
      const free = (this.lock = Math.max(0, this.lock - dt)) <= 0;   // 还在混合进这个状态时不会再往外走 (Unity 默认不打断), 混合完再补看
      if (free) for (const t of s.tr) {   // 先出现的过渡优先; 退出时刻早的先到
        let when; if (t[1] == null) when = from; else { const e = t[1], c = s.lp && e < 1 ? Math.floor(seen - e + 1e-9) + 1 + e : e; if (c <= seen + 1e-9 || c > to + 1e-9) continue; when = Math.max(from, c); }
        if (t[5].every(c => ok(c, this.P)) && (!hit || when < at - 1e-9)) { hit = t; at = when; }
      }
      this.fire(s, from, hit ? at : to, this.fresh); if (this.done) return; this.fresh = false; this.n = hit ? at : to; if (free) this.seen = this.n; this.age += (this.n - from) * this.len;
      if (!hit) break;
      dt -= (at - from) * this.len; const fade = hit[3] ? hit[2] : hit[2] * this.len; if (fade > 0) this.tail = { s, n: at, len: this.len, left: fade, end: Math.floor(at + 1e-9) + .99999 };
      this.enter(hit[0], hit[4], fade);
    }
    // 保险: 收起动作早就放完了、控制器里又没有出口
    if (!this.done && !this.P.Active && this.age > this.len + 1.5) { this.done = true; this.on.event?.('WeapOut'); }
  }
}

class UseData {
  constructor() { this.json = null; this.fpa = new Map(); this.mesh = new Map(); }
  load() { return this.p ||= fetch('./assets/useitems/use.json').then(r => r.ok ? r.json() : null).then(j => this.json = j).catch(e => { console.warn('useitems', e); return null; }); }
  spec(def) { const r = this.json?.items?.[def?.id]; return r?.fam ? r : null; }
  async clips(fam) {
    if (!this.fpa.has(fam)) this.fpa.set(fam, fetch('./assets/fpanim/' + this.json.fams[fam].file).then(r => { if (!r.ok) throw Error(r.status); return r.arrayBuffer(); }).then(b => new FPAData(b)).catch(e => { console.warn('useitems clips', fam, e); this.fpa.delete(fam); return null; }));
    return this.fpa.get(fam);
  }
  async geo(id) {
    if (!this.mesh.has(id)) this.mesh.set(id, fetch(`./assets/useitems/${id}.bin`).then(r => { if (!r.ok) throw Error(r.status); return r.arrayBuffer(); }).then(parseUIM).catch(e => { console.warn('useitems mesh', id, e); this.mesh.delete(id); return null; }));
    return this.mesh.get(id);
  }
}
export const useData = new UseData();
export function parseUIM(buf) {
  const dv = new DataView(buf); if (dv.getUint32(0, true) !== 0x314d4955) throw Error('not UIM1'); const nv = dv.getUint32(4, true), ni = dv.getUint32(8, true), ng = dv.getUint32(12, true), g = new THREE.BufferGeometry(); let o = 16;
  for (let i = 0; i < ng; i++, o += 12) g.addGroup(dv.getUint32(o + 4, true), dv.getUint32(o + 8, true), dv.getUint32(o, true));
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buf, o, nv * 3), 3)); o += nv * 12;
  const n4 = new Int8Array(buf, o, nv * 4), n3 = new Int8Array(nv * 3); for (let i = 0; i < nv; i++) { n3[i * 3] = n4[i * 4]; n3[i * 3 + 1] = n4[i * 4 + 1]; n3[i * 3 + 2] = n4[i * 4 + 2]; } g.setAttribute('normal', new THREE.BufferAttribute(n3, 3, true)); o += nv * 4;
  g.setAttribute('uv', new THREE.Float16BufferAttribute(new Uint16Array(buf, o, nv * 2), 2)); o += nv * 4;
  g.setAttribute('skinIndex', new THREE.Uint8BufferAttribute(new Uint8Array(buf, o, nv * 4), 4)); o += nv * 4; g.setAttribute('skinWeight', new THREE.Uint8BufferAttribute(new Uint8Array(buf, o, nv * 4), 4, true)); o += nv * 4;
  g.setIndex(new THREE.BufferAttribute(new Uint16Array(buf, o, ni), 1)); return g;
}

// 离线端 p0/Reflective/Bumped Specular SMap 的反射: 底图透明通道 (存成 64–255) = 反射强度, 反射图 _Cube × _ReflectColor。塑料瓶、玻璃瓶、罐子都是不透明的, 亮面全靠它。
// 反射的亮度跟着场景 (光照探头 + 太阳), 反射强的地方底色相应变暗; 2.2 / .25 / .35 这几个数是照画面定的 (离线端的着色器只有编译后的)
const cubes = new Map();
function cube(name) {
  if (cubes.has(name)) return cubes.get(name); const t = new THREE.CubeTexture(Array.from({ length: 6 }, () => { const c = document.createElement('canvas'); c.width = c.height = 64; return c; })); t.colorSpace = THREE.SRGBColorSpace; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; cubes.set(name, t);
  t.userData.ready = new Promise(done => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => { t.image.forEach((c, i) => c.getContext('2d').drawImage(im, i * 64, 0, 64, 64, 0, 0, 64, 64)); t.needsUpdate = true; done(); }; im.onerror = done; im.src = `./assets/useitems/cube/${name}.jpg`; }); return t;
}
export function dress(mat, rec) {
  if (!rec?.cube || !mat.map || mat.userData.use) return mat; mat.userData.use = true; if (rec.srcColor) mat.color.setRGB(...rec.srcColor);   // 离线端 _Color
  const u = { uUseCube: { value: cube(rec.cube) }, uUseRefl: { value: new THREE.Color().setRGB(...rec.refl) } };
  mat.onBeforeCompile = s => { Object.assign(s.uniforms, u); s.fragmentShader = 'uniform samplerCube uUseCube;\nuniform vec3 uUseRefl;\n' + s.fragmentShader.replace('#include <opaque_fragment>', `{
    float useK = clamp((texture2D(map, vMapUv).a - .251) / .749, 0., 1.); vec3 useV = normalize(vViewPosition), useR = reflect(-useV, normal), useW = inverseTransformDirection(useR, viewMatrix);
    vec3 useE = ambientLightColor; float useS = 0.;
    #if defined(USE_LIGHT_PROBES)
      useE += shGetIrradianceAt(useW, lightProbe);
    #endif
    #if NUM_DIR_LIGHTS > 0
      useE += directionalLights[0].color * .35; useS = pow(max(dot(useR, directionalLights[0].direction), 0.), 40.);
    #endif
    float useF = .55 + .45 * pow(1. - max(dot(useV, normal), 0.), 3.); vec3 useC = textureCube(uUseCube, vec3(-useW.x, useW.yz), 1.).rgb;
    outgoingLight = outgoingLight * (1. - .25 * useK) + useE * RECIPROCAL_PI * uUseRefl * useK * useF * useC * 2.2;
    #if NUM_DIR_LIGHTS > 0
      outgoingLight += directionalLights[0].color * RECIPROCAL_PI * useS * useK * .35;
    #endif
  }
  #include <opaque_fragment>`); };
  mat.customProgramCacheKey = () => 'sdc-use-item'; mat.needsUpdate = true; return mat;
}

// 手术包: 抬头 / 低头时混进另外两版动作 (控制器参数 Aim_angle −90 / 0 / 90 的一维混合), 包跟着视线走。s.cv = [抬头版, 低头版]; look() = 抬头 1 … 低头 −1
export function aimed(data, states, look) {
  const alt = {}; for (const s of states) if (s.cv) alt[s.c] = s.cv.map(n => data.clips[n]); if (!Object.keys(alt).length) return data;
  const d = Object.create(data), P2 = new Float32Array(data.nb * 3), Q2 = new Float32Array(data.nb * 4);
  d.sample = (c, t, loop, P, Q) => { data.sample(c, t, loop, P, Q); const w = look(), v = alt[c.name]?.[w > 0 ? 0 : 1], k = Math.min(1, Math.abs(w)); if (v && k > 1e-3) { data.sample(v, t, loop, P2, Q2); blendInto(P, Q, P2, Q2, k); } }; return d;
}

const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _wp = new THREE.Vector3(), _wi = new THREE.Quaternion(), _s = new THREE.Vector3(1, 1, 1);
export class UseItems {
  constructor(R) { this.R = R; this.phase = null; this.item = null; this.m = null; this.log = { done: 0, stopped: 0 }; useData.load().then(j => { if (j && R.items) R.items.packs.use = { base: './assets/useitems', meta: j }; this.preload(); }); }
  get active() { return this.phase === 'hold'; }                 // 手里拿着药 (枪不在手上)
  get busy() { return !!this.phase; }
  get waiting() { return !!this.next || this.phase === 'wait' || this.phase === 'stow' || this.phase === 'hold' && !this.m; }   // 还没拿到手上: 用药的计时等着
  get hands() { return this.active ? this._h ||= { item: {}, def: {}, melee: true, use: true, reloading: 0, loaded: 0, auto: false, kind: () => 'pistol', stats: () => null, resetTrigger() {} } : null; }
  spec(it) { return this.R.fp && this.R.items?.packs.use ? useData.spec(ITEMS[it?.id]) : null; }
  // 身上带的药和吃的先载好 (模型、动作、贴图、声音), 用的时候不等
  async preload(list = this.R.loadout.allItems()) { const seen = new Set(); for (const it of list) { if (seen.has(it.id) || this.R.ended) continue; seen.add(it.id); if (this.spec(it)) await this.fetch(it).then(r => r && this.compile(r)).catch(() => {}); } }
  // 着色器先编好: 同一种材质 (带不带贴图 / 镂空) 只编一次
  async compile({ geo, mats }) {
    const R = this.R, fresh = mats.filter(m => { const k = [!!m.map, !!m.userData.use, m.alphaTest, m.side, m.transparent].join(); return !(this.warmed ||= new Set()).has(k) && this.warmed.add(k); }); if (!fresh.length || !R.vmScene) return;
    const sm = new THREE.SkinnedMesh(geo, mats.length === 1 ? mats[0] : mats); sm.bind(new THREE.Skeleton([new THREE.Bone()], [new THREE.Matrix4()]), new THREE.Matrix4()); await R.renderer.compileAsync?.(sm, R.vmCamera, R.vmScene); sm.skeleton.dispose();
  }
  async fetch(it) {
    const s = this.spec(it), id = ITEMS[it.id].id; for (const c of new Set(Object.values(s.snd || {}))) this.R.audio.recordings?.warm('use', c);
    const [data, geo] = await Promise.all([useData.clips(s.fam), useData.geo(id)]); if (!data || !geo) return null;
    const mats = s.mats.map(n => dress(this.R.items.material(n || '', 'use'), useData.json.materials[n])); await Promise.race([Promise.all(mats.map(m => m.map?.userData.ready)), new Promise(r => setTimeout(r, 1500))]); return { data, geo, mats };
  }
  sound(ev) { const cue = this.s?.snd?.[ev]; if (cue) this.R.audio.impact?.(cue, this.R.player, this.R.player, 1, 'use'); }

  // 开始用一件 (raid.useItem 已经判断过能用)。返回 false = 没有动作数据, 只走计时
  begin(it, { speed = 1 } = {}) {
    const R = this.R, s = this.spec(it); if (!s) return false;
    if (this.keep(it)) {   // 医疗包接着治下一处
      this.count++; Object.assign(this.m.P, { AnimationVariant: this.variant(), UseTimeMultiplier: speed, NextLimb: true, Active: true }); return true;
    }
    if (this.phase) { this.next = { it, speed }; return true; }   // 上一件还在收: 收完接着用这件, 计时等着
    this.item = it; this.s = s; this.speed = speed; this.stopping = false; this.count = Math.floor(Math.random() * Math.max(1, s.var)); this.back = { idx: R.weaponIdx, melee: !!R.melee?.active }; this.to = null; this.ready = this.fetch(it); this.phase = 'wait'; this.tryStow(); return true;
  }
  keep(it) { return this.active && !!this.m && this.item === it && !this.stopping; }   // 手里正拿着这件、还没开始收
  variant() { return this.s.var > 0 ? this.count % this.s.var : 0; }
  // 等换弹 / 换枪做完再收枪
  tryStow() {
    const R = this.R, A = R.fpa, M = R.melee; if (R.weapon?.reloading > 0 || R.switching || M?.loading || M?.active && M.op && M.op.kind !== 'look') return;
    R.weapon?.resetTrigger(); R.fireRequest = 0; R.wop = null; this.phase = 'stow'; const go = () => { if (this.phase === 'stow') { R.switching = null; this.raise(); } };
    if (M?.active) { if (!M.stow(go)) go(); }
    else if (A && R.weapon && A.anim.has('switch_hands_out')) { R.switching = { use: true }; A.anim.action(['switch_hands_out'], { fade: .1, onDone: go }); }
    else go();
  }
  async raise() {
    const R = this.R, M = R.melee, token = this.token = {}; if (M?.active) { M.active = false; M.op = M.loading = M.model = null; }
    this.t0 = performance.now(); this.phase = 'hold'; this.m = null; R.switching = null; R.refreshViewmodel(); R.hudT = 0;
    const rec = await this.ready; if (this.token !== token || this.phase !== 'hold') return; if (R.ended || !R.fp) return this.drop();
    if (!rec) { this.s = null; this.phase = null; this.restore(); return; }   // 载不到: 枪拿回来, 计时照走
    this.stats = { ms: performance.now() - this.t0 }; const { geo, mats } = rec, ctrl = useData.json.ctrls[this.s.ctrl], data = aimed(rec.data, ctrl.s, () => R.player.pitch / (Math.PI / 2)), anim = new FPAnimator(data), rig = new FPRig(R.fp, data, null); rig.k.aim = rig.k.fire = rig.k.mag = rig.k.weapon;
    const sm = new THREE.SkinnedMesh(geo, mats.length === 1 ? mats[0] : mats); sm.bindMode = 'detached'; sm.frustumCulled = false; sm.name = 'use:' + this.item.id;
    this.bones = this.s.bones.map(() => { const b = new THREE.Bone(); b.matrixAutoUpdate = false; return b; }); sm.bind(new THREE.Skeleton(this.bones, this.bones.map(() => new THREE.Matrix4())), new THREE.Matrix4());
    this.src = this.s.bones.map(([n, m]) => ({ k: data.index[n], s: data.index['s:' + n], w: n === 'weapon', m: new THREE.Matrix4().set(...m, 0, 0, 0, 1) }));
    for (const c of [...R.fpGun.children]) R.fpGun.remove(c); R.fpGun.add(sm);
    R.fpa = { data, anim, rig, use: true, model: 'use', motion: 'use', weapon: this.hands, hand: null, mount: null, sight: null, layers: null, gun: null, info: null, skin: sm };
    let first = true;
    this.m = new Machine(ctrl, c => anim.dur(c), {
      enter: e => { anim.action([{ name: e.clip, at: e.at, speed: e.speed, loop: e.loop, until: 1e9, fade: first ? 0 : e.fade }], { tag: 'use' }); if (anim.act?.track) { anim.act.track.loop = e.loop; } first = false; },
      event: (fn, p) => { if (fn === 'Sound') this.sound(p); else if (fn === 'OutUse' || fn === 'IdleStart') this.m && (this.m.P.NextLimb = false); else if (fn === 'WeapOut') this.over = true; }
    }, { AnimationVariant: this.variant(), UseTimeMultiplier: this.speed });
    this.over = false; anim.evaluate(); if (!(R.medT > 0)) this.m.P.Active = false;   // 还没拿到手上就取消了
  }
  // 用完 / 效果到点 (raid.tickMed): 没有下一处了就收起
  finish() { if (!this.phase) return; if (this.m) this.m.P.Active = this.m.P.NextLimb = false; this.stopping = true; this.log.done++; }
  // 中途停下。to: 停下后拿哪把枪 / 'knife'
  cancel(to = null) {
    if (!this.phase) return; if (to != null) this.to = to; this.stopping = true; this.log.stopped++;
    if (this.phase === 'wait') { this.phase = null; this.item = null; return; }
    if (this.phase === 'stow') { const M = this.R.melee; if (M?.op?.then) M.op = M.op.then = null, M.active = false; return this.restore(); }
    if (this.m) this.m.P.Active = this.m.P.NextLimb = false;
  }
  restore() {
    const H = this.R.throws?.hand; if (H?.phase === 'wait' && this === this.R.use) { H.back = this.back || H.back; this.phase = this.item = this.m = this.s = this.next = this.bones = this.token = null; this.R.switching = null; return; }   // 等着拿手雷 (throwhands.js): 不掏枪, 直接让过去
    const R = this.R, M = R.melee, knife = this.to === 'knife' || this.to == null && this.back?.melee; let idx = typeof this.to === 'number' ? this.to : this.back?.idx ?? 0; this.item = this.m = this.s = this.next = null; this.phase = null; this.bones = null; this.token = null; R.switching = null;
    if (!R.weapons[idx]) idx = R.weapons.findIndex(Boolean); if (idx >= 0) R.weaponIdx = idx;
    if (knife && M?.item && !M.active) { M.back = Math.max(0, idx); R.refreshViewmodel(); M.raise('draw'); return; }
    if (idx < 0) { R.refreshViewmodel(); return; }
    R.input.latchedAim = false; R.switching = { to: idx, in: true }; R.refreshViewmodel(true); R.hudT = 0;
  }
  drop() { if (!this.phase) return; this.phase = this.next = null; this.item = this.m = this.s = null; this.token = null; this.R.switching = null; }   // 死了 / 战局结束
  update(dt) {
    const R = this.R; if (!this.phase) return; if (R.player.body.dead) return this.drop();
    if (this.phase === 'wait') return this.tryStow();
    if (this.phase === 'stow') { if (R.melee?.active ? !R.melee.op?.then : !R.switching?.use) { R.switching = null; this.raise(); } return; }   // 收枪 / 收刀被打断 (背包里换了枪)
    if (this.m && R.fpa?.use) { this.m.update(dt); if (this.over && (this.next || !(R.medT > 0))) { this.over = false; const n = this.next, b = this.back; if (n) { this.next = this.phase = this.item = this.m = null; this.begin(n.it, n); this.back = b; } else this.restore(); } }
    else if (this.m) { this.m = null; this.restore(); }   // 手里的东西被别的界面换掉了
  }
  // 物品的骨骼 (rig.apply 之后调): fpGun 摆在 weapon 骨骼上, 各骨骼用动作里相对 weapon 的变换
  pose(A) {
    const P = A.anim.P, Q = A.anim.Q, kw = A.data.index.weapon, G = this.R.fpGun; G.quaternion.copy(A.rig.wq); if (!this.bones || A.weapon !== this._h) return;
    _wp.fromArray(P, kw * 3); _wi.fromArray(Q, kw * 4).invert();
    this.src.forEach((b, i) => {
      const M = this.bones[i].matrixWorld; if (b.w) { M.copy(b.m); return; }
      _p.fromArray(P, b.k * 3).sub(_wp).applyQuaternion(_wi); _q.fromArray(Q, b.k * 4).premultiply(_wi); if (b.s !== undefined) _s.fromArray(P, b.s * 3); else _s.set(1, 1, 1);
      M.compose(_p, _q, _s).multiply(b.m);
    });
  }
}
