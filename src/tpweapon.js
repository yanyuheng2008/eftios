// tpweapon.js - 第三人称 (Bot) 武器动作: 换弹 / 开火时身体上的双手和枪按原版动作走。
// 来源 (2026-12-21 起以离线端为准):
//   1) PC 离线端 weapons/animations/simple_animations.bundle 的 <前缀>_<动作>_simple.generated —— EFT 给其他玩家 / Bot 用的精简手部骨架
//      (两条手臂锁骨→手掌 + Weapon_root, 没有手指), tools/export_tpweapon.py → assets/weapons/tpanim.{json,bin}, 32 把里 30 把有;
//   2) 离线端没有的枪 (HK416、SV98) 用这把枪的 Lite 第一人称原版动作 (.fpa, FAKP) 补。
// 做法 (本项目): 以 idle_armed 第 0 帧为参照, 原版动作里 枪(t) 相对 枪(0) 的变化 D(t) 叠到身体动作给出的持枪姿势上
//   (换到枪组系用 B = 原生右手握点 × idle 右手⁻¹, 不需要每把枪的轴向常数); 双手 = 原生握点 (grips.json) × 手相对 idle 握点的变化;
//   手指: .fpa 有就用, 离线端精简骨架没有手指, 保持原生握点的手指。动作队列: 离线端按 EFT 通用顺序 (fpanim.reloadSeq), Lite 按其换弹队列;
//   总时长缩放到 Bot 的换弹秒数。
//   没有离线端第三人称片段的枪 (158 把里 128 把) 按离线端状态机的换弹路线 (fpanim.json guns[key].routes, 和玩家自己换弹同一条) 播 —— 2026-12-23 以前只认 mag_out_0 / mag_in_0 这几个名字, 泵动 / 转轮 / 机枪 / 一半冲锋枪的 Bot 换弹时手不动。
// 枪上的部件 (弹匣 / 枪机 / 拉机柄 / 快慢机, TPGunParts): 离线端第一人称导出 (assets/fpanim/eft/<族>.fpa + 物品 offlineMount.fpParts + fpanim.json
//   guns[key].magHide, 第一人称会话的数据, 只读) 里同名片段按同一归一化时刻采样, 交给 fpanim.FPParts 算部件矩阵, 枪模临时换成按部件刚性蒙皮的
//   LOD0 (同 raid.js fpSkin)。离线端第一人称与第三人称 simple 片段时长相同、左手相对枪差 ≤0.9 cm, 弹匣离枪后离左掌恒定 22 cm → 弹匣跟着左手走,
//   卸下的旧匣 / 新匣出现按原版 MagHide / MagShow 区间显隐。
import * as THREE from '../lib/three.module.js';
import { FPAnimLib, FPAData, FPA_CFG, FPParts, reloadQueue, reloadSeq, reloadRoute, gunWithMags } from './fpanim.js';
import { mountFor } from './assembly.js';
import { ITEMS } from './items.js';

// 动作先读 bot/ 里的小份 (只有换弹 / 开火的片段和枪、手的骨骼, tools/build_bot_anims.mjs; 一份 0.2 MB 左右, 第一人称的整份 2 MB), 没有再读整份
class BotAnims extends FPAnimLib {
  async get(model) {
    const w = (await this.index())?.weapons?.[model]; if (this.cache.has(model)) { const p = this.cache.get(model); this.cache.delete(model); this.cache.set(model, p); } if (!w || this.cache.has(model)) return super.get(model);   // 刚用过的排到最后
    this.cache.set(model, fetch(`${this.base}/bot/${w.file.split('/').pop()}`).then(r => { if (!r.ok) throw Error(r.status); return r.arrayBuffer(); }).then(b => { const d = new FPAData(b); this.done.set(model, d); return d; }).catch(() => { this.cache.delete(model); return super.get(model); }));
    return this.cache.get(model);
  }
}
const lib = new BotAnims('./assets/fpanim');
// 一局结束 (main.js): 动作文件只留最近用的几份 (一份 0.2–2 MB), 不然见过的枪越来越多, 全都留着
export function trimBotAnims(keep = 24) { for (const k of lib.cache.keys()) { if (lib.cache.size <= keep) break; lib.cache.delete(k); lib.done.delete(k); } }
let tpIdx = null;
export function tpIndex() {
  return tpIdx ||= Promise.all([fetch('./assets/weapons/tpanim.json').then(r => r.ok ? r.json() : null), fetch('./assets/weapons/tpanim.bin').then(r => r.ok ? r.arrayBuffer() : null)])
    .then(([meta, buf]) => meta && buf ? { meta, data: new Float32Array(buf) } : null).catch(() => null);
}
const GUN_FIX = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2);
const FADE = 0.15;
const tf = () => ({ p: new THREE.Vector3(), q: new THREE.Quaternion() });
const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _b = tf(), _bi = tf(), _t = tf();
// 只在 apply 同步计算期间使用。结果逐分量拷回每个持枪者各自的 f.p / f.q。
const _finger = tf(), _baseFinger = tf();
const mul = (a, b, o) => { _p.copy(b.p).applyQuaternion(a.q).add(a.p); o.q.multiplyQuaternions(a.q, b.q); o.p.copy(_p); return o; };     // o = a × b
const rel = (a, b, o) => { _q.copy(a.q).invert(); o.p.copy(b.p).sub(a.p).applyQuaternion(_q); o.q.multiplyQuaternions(_q, b.q); return o; };   // o = a⁻¹ × b
const inv = (a, o) => { o.q.copy(a.q).invert(); o.p.copy(a.p).negate().applyQuaternion(o.q); return o; };

export function motionModel(def) { return def?.motion || def?.model || (def?.key ? mountFor(def.key)?.motion : null) || null; }

// ---- 数据源: 每个都给 clips{name:{dur}}、has(n)、pose(clip, t, G, H) ----
class PCSource {   // 离线端第三人称: 每帧 [Weapon_root, 右掌, 左掌] × (t, q)
  constructor(rec, data) {
    this.kind = 'pc'; this.rec = rec; this.data = data; this.clips = {};
    for (const [n, c] of Object.entries(rec.clips)) this.clips[n] = { ...c, name: n, dur: c.frames > 1 ? (c.frames - 1) / c.rate : 0 };
  }
  has(n) { return !!this.clips[n]; }
  pose(c, t, G, H) {
    const d = this.data, f = Math.max(0, Math.min(c.frames - 1, t * c.rate)), i0 = Math.floor(f), i1 = Math.min(c.frames - 1, i0 + 1), a = f - i0;
    const put = (k, o) => { const A = c.offset + i0 * 21 + k * 7, B = c.offset + i1 * 21 + k * 7;
      o.p.set(d[A] + (d[B] - d[A]) * a, d[A + 1] + (d[B + 1] - d[A + 1]) * a, d[A + 2] + (d[B + 2] - d[A + 2]) * a);
      o.q.set(d[A + 3], d[A + 4], d[A + 5], d[A + 6]); _q2.set(d[B + 3], d[B + 4], d[B + 5], d[B + 6]); o.q.slerp(_q2, a).normalize(); };
    put(0, G); put(1, H.R); put(2, H.L);
  }
}
class FPASource {   // Lite 第一人称 .fpa (SKB 模型空间, 镜头原点); 枪系 = weapon 骨骼 × 绕 z −90°
  constructor(d) {
    this.kind = 'fpa'; this.d = d; this.clips = d.clips; this.P = new Float32Array(d.nb * 3); this.Q = new Float32Array(d.nb * 4); this.fingers = { R: [], L: [] };
    for (const side of ['R', 'L']) for (let f = 1; f <= 5; f++) for (let j = 1; j <= 3; j++) {
      const name = `Base_Human${side}Digit${f}${j}`, parent = j === 1 ? `Base_Human${side}Palm` : `Base_Human${side}Digit${f}${j - 1}`;
      if (d.index[name] !== undefined && d.index[parent] !== undefined) this.fingers[side].push([name, d.index[name], d.index[parent]]);
    }
  }
  has(n) { return !!this.d.clips[n]; }
  pose(c, t, G, H) {
    const d = this.d, P = this.P, Q = this.Q; d.sample(c, t > c.dur && c.dur > 0 ? t % c.dur : t, false, P, Q);   // 逐发装填的循环段
    const at = (i, o) => { o.p.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); o.q.set(Q[i * 4], Q[i * 4 + 1], Q[i * 4 + 2], Q[i * 4 + 3]); return o; };
    at(d.index.weapon, G); G.q.multiply(GUN_FIX); at(d.index.Base_HumanRPalm, H.R); at(d.index.Base_HumanLPalm, H.L);
  }
}

// 第三人称枪上的部件动作。items: ItemModels (取 Bot 手里那把枪的几何记录); mount 不给时按物品的 offlineMount
export class TPGunParts {
  // held: Bot 手里那把改过的枪 (botkit.js): 部件表按它实际的配件现算, 网格用 botguns.js 拼好的那份
  constructor(key, items, mount = null, held = null) {
    const d = ITEMS[key]; this.key = key; this.held = held && items?.bots ? held : null; this.items = items; this.offlineModel = d?.offlineModel || null;
    mount ||= d?.offlineMount ? mountFor(key, d.offlineMount) : null; this.pm = mount?.fpParts || null; this.motion = mount?.motion || null;
    this.sm = null; this.static = null; this.on = false; this.clock = 0;
    if (this.held) this.motion ||= d?.motion || null;
    this.ready = (this.held || this.pm) && this.motion ? Promise.all([lib.get(this.motion), lib.index(), this.held && items.bots.get(held)]).then(([data, , rec]) => {
      if (!data || data.index.weapon === undefined) return null; if (this.held) { if (rec?.fpParts) { this.rec = rec; this.pm = rec.fpParts(Object.keys(data.index)); } else if (!this.pm) return null; }
      const gun = lib.gun(key); this.own = new Set(Object.values(gun?.routes || {}).flatMap(r => (r.steps || []).map(s => s.n)));   // 出厂弹匣的换弹片段; 文件里还有别种弹匣的 (export_mag_anims.py)
      const layers = gun ? { eft: true, magHide: gun.magHide, mode: 0, trigger: 0, release: 1 } : null;   // 挂机不跟踪 (Bot 换弹按空仓走)
      this.data = data; this.parts = new FPParts(this.pm, data, layers, {}); this.P = new Float32Array(data.nb * 3); this.Q = new Float32Array(data.nb * 4);
      return this;
    }).catch(e => { console.warn('tp gun parts', key, e); return null; }) : Promise.resolve(null);
  }
  // 刷人之前先载好: 这把枪的动作文件和部件表 (botstock.js)
  static async preload(key, items, held = null) {
    const g = new TPGunParts(key, items, null, held); if (g.held) { await Promise.all([g.ready, tpIndex()]); return; }
    const rec = items?.geo?.get('offline:' + g.offlineModel); await Promise.all([g.ready, tpIndex(), g.pm && rec?.geo && rec.partsBase ? TPGunParts.parts(rec, g.pm.file) : null]);
  }
  // 每个顶点属于哪个部件 (同一把枪共用一份)
  static parts(rec, file) {
    const geo = rec.geo;
    return rec.fpPartsP ||= fetch(`${rec.partsBase}/${file}`).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }).then(buf => {
      const idx = new Uint8Array(buf, 8, new DataView(buf).getUint32(4, true)), nv = idx.length; if (nv !== geo.attributes.position.count) throw new Error('weapon part count mismatch');
      const si = new Uint8Array(nv * 4), sw = new Uint8Array(nv * 4); for (let i = 0; i < nv; i++) { si[i * 4] = idx[i]; sw[i * 4] = 255; }
      geo.setAttribute('skinIndex', new THREE.Uint8BufferAttribute(si, 4)); geo.setAttribute('skinWeight', new THREE.Uint8BufferAttribute(sw, 4, true)); return true;
    });
  }
  // 部件矩阵: act = {name, t, dur} (第三人称片段时间); 没有同名第一人称片段 → null
  matrices(act) {
    const name = act && this.fpName(act.name, act.dur), fc = name && this.data.clips[name]; if (!fc || !this.parts) return null;
    const t = fc.dur * Math.min(1, Math.max(0, act.dur > 0 ? act.t / act.dur : 0)); this.data.sample(fc, t, false, this.P, this.Q);
    return this.parts.update(this.P, this.Q, { act: { name, t, dur: fc.dur }, reload: { empty: true }, single: false, loaded: 0, clock: this.clock });
  }
  // 第三人称片段名 → 第一人称片段名: 同名优先; 否则同前缀换序号且时长相同 (≤1 帧) 的那个 (SPEAR: 第三人称 mag_out_0 / mag_in_0 = 第一人称 mag_out_3 / mag_in_3)
  fpName(n, dur) {
    const C = this.data?.clips; if (!C) return null; const other = C[n] && this.own?.size && !this.own.has(n) && /^mag_(in|out)_\d+$/.test(n); if (C[n] && !other) return n;
    const memo = this.alias ||= {}; if (n in memo) return memo[n];
    const base = n.replace(/_\d+$/, ''); let hit = null;
    if (base !== n) for (const k of Object.keys(C)) if (k.replace(/_\d+$/, '') === base && k !== base && /_\d+$/.test(k) && Math.abs(C[k].dur - dur) <= 0.04 && (!other || this.own.has(k))) { hit = k; break; }
    return memo[n] = hit || (other ? n : null);
  }
  // 枪组里那把静态网格 → 同几何 LOD0 的刚性蒙皮网格 (部件序号 = parts/<id>.fp.bin, 每顶点一个; 与 raid.js fpSkin 共用 rec.fpPartsP)
  skin(gun) {
    if (this.sm || this.skinning || !this.items) return; const g = gun.children[0], m = g?.children.find(c => c.isMesh && !c.isSkinnedMesh);
    const rec = m && (this.rec || this.items.geo?.get('offline:' + this.offlineModel)); if (!rec?.geo || !this.rec && !rec.partsBase) return;
    const geo = rec.geo; this.skinning = true;
    (this.rec ? Promise.resolve() : TPGunParts.parts(rec, this.pm.file)).then(() => {
      if (m.parent !== g) return;
      const sm = new THREE.SkinnedMesh(geo, m.material); sm.bindMode = 'detached'; sm.frustumCulled = false; sm.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1); sm.name = m.name + '_tpparts';   // 包围球只用来排先后; 不给的话 Three 会把几万个顶点逐个蒙皮算一遍 (15 毫秒)
      sm.position.copy(m.position); sm.quaternion.copy(m.quaternion); sm.scale.copy(m.scale); sm.castShadow = m.castShadow; sm.receiveShadow = m.receiveShadow; sm.visible = false;
      const bones = this.pm.bones.map(() => { const b = new THREE.Bone(); b.matrixAutoUpdate = false; return b; });
      sm.bind(new THREE.Skeleton(bones, bones.map(() => new THREE.Matrix4())), new THREE.Matrix4());
      g.add(sm); this.sm = sm; this.bones = bones; this.static = m;
    }).catch(e => console.warn('tp gun parts skin', this.key, e));
  }
  // 每帧: act = 正在播的第三人称换弹片段 {name, t, dur}, 不在换弹 = null → 换回静态 LOD 网格
  update(gun, act, dt) {
    this.clock += dt; if (!this.parts) return; if (gun) this.skin(gun);
    const M = this.sm && act ? this.matrices(act) : null;
    if (M) for (let i = 0; i < this.bones.length; i++) this.bones[i].matrixWorld.copy(M[i]);
    const on = !!M; if (on !== this.on && this.sm) { this.on = on; this.sm.visible = on; if (this.static) this.static.visible = !on; }
  }
  dispose() { this.sm?.skeleton.dispose(); this.sm?.removeFromParent(); if (this.static) this.static.visible = true; this.sm = null; }
}

const SEAM = .12, put = (a, b) => { b.p.copy(a.p); b.q.copy(a.q); }, _mq = new THREE.Quaternion();
const mixTo = (from, to, k) => { to.p.lerp(from.p, 1 - k); to.q.copy(_mq.copy(from.q).slerp(to.q, k)); };   // to = from → to 走 k
export class TPWeapon {
  // weapon: itemdb 条目 (有 key → 先找离线端); 也可以直接给 Lite 动作名 (字符串, 只走 .fpa)。items: ItemModels, 给了才做枪上部件动作 (弹匣跟手)
  constructor(weapon, items = null) {
    this.def = typeof weapon === 'object' ? weapon : null; this.model = typeof weapon === 'string' ? weapon : motionModel(weapon); this.key = this.def?.key || null;
    this.items = items; this.gunParts = items && this.key ? new TPGunParts(this.key, items, null, this.def?.held) : null;
    this.src = null; this.act = null; this.w = 0;
    this.ready = (async () => {
      const idx = this.key ? await tpIndex() : null, rec = idx?.meta.weapons[this.key];
      if (rec?.clips.idle_armed && (!this.model || reloadSeq({ has: n => !!rec.clips[n] }, 5, true).length)) this.setSource(new PCSource(rec, idx.data));   // 精简片段里没有换弹那几段的 (M3 / KS-23M / RSh-12 / PKM…) 用第一人称的
      else if (this.model) { const d = await lib.get(this.model); if (d && ['weapon', 'Base_HumanRPalm', 'Base_HumanLPalm'].every(b => d.index[b] !== undefined)) this.setSource(new FPASource(d)); }
      return this;
    })();
  }
  get data() { return this.src; }   // 兼容旧测试
  // 离线端换弹路线 (空仓): 步骤 [{name, at, until, speed, loop, snd}] | null (动作还没下完)。枪上装的是别种弹匣时走那种的 (弹鼓 / 长弹匣)
  route(got) {
    const d = this.src?.d || this.gunParts?.data, g = this.key && lib.gun(this.key); if (!d || !g) return null; const mag = this.def?.held?.mods?.mod_magazine, id = mag && (ITEMS[mag.id]?.id || mag.id);
    return reloadRoute({ d, has: n => !!d.clips[n] }, mag ? gunWithMags(lib, g, id) : g, got, 0);
  }
  // 换弹要几秒 (路线按原速走完); 没有路线 = 0
  reloadSec(got) { return this.route(got)?.steps.reduce((a, s) => a + (s.until - s.at) / s.speed, 0) || 0; }
  // guncues.reloadCues 要的样子: 每一下声音照路线里的时刻
  cueAnim(got) { const r = this.route(got), d = this.src?.d || this.gunParts?.data; return r && r.steps.some(s => s.snd) ? { act: { tag: 'reload', seq: r.steps, exit: r.exit }, d, dur: n => d.clips[n]?.dur || 0 } : null; }
  setSource(s) {
    const idle = s.clips.idle_armed || Object.values(s.clips)[0]; if (!idle) return;
    this.G0 = tf(); this.H0 = { R: tf(), L: tf() }; this.R0 = { R: tf(), L: tf() };
    s.pose(idle, 0, this.G0, this.H0); for (const k of ['R', 'L']) rel(this.G0, this.H0[k], this.R0[k]);
    this.G = tf(); this.H = { R: tf(), L: tf() }; this.D = tf(); this.Rh = { R: tf(), L: tf() }; this.dH = { R: tf(), L: tf() };
    this.G.p.copy(this.G0.p); this.G.q.copy(this.G0.q); for (const k of ['R', 'L']) { this.H[k].p.copy(this.H0[k].p); this.H[k].q.copy(this.H0[k].q); }
    this.grip = { R: { p: new THREE.Vector3(), q: new THREE.Quaternion(), fingers: {} }, L: { p: new THREE.Vector3(), q: new THREE.Quaternion(), fingers: {} } };
    if (s.fingers) for (const k of ['R', 'L']) for (const [name] of s.fingers[k]) this.grip[k].fingers[name] = { p: [0, 0, 0], q: [0, 0, 0, 1] };
    this.src = s;
  }
  get source() { return this.src?.kind || null; }
  get active() { return !!this.src && (this.act || this.w > 1e-3); }
  get busy() { return this.act?.kind === 'reload' || this.pending?.kind === 'reload'; }
  // 换弹: 总时长缩放到 total 秒 (Bot 的原版第三人称换弹秒数)。数据还没下完时先记下, 到了再从已过去的时刻接着播
  reload(total, loaded = 0, got = 30) {
    const s = this.src; if (!s) { this.pending = { kind: 'reload', total, loaded, got, t: 0 }; return true; }
    const r = s.kind === 'fpa' && loaded <= 0 && this.route(got);
    if (r) { const natural = r.steps.reduce((a, x) => a + (x.until - x.at) / x.speed, 0); this.act = { kind: 'reload', seq: r.steps.map(x => s.clips[x.name]), steps: r.steps, i: 0, t: r.steps[0].at, scale: natural > 0 && total > 0 ? natural / total : 1, total }; return true; }
    const names = s.kind === 'pc' ? reloadSeq(s, got, loaded <= 0) : reloadQueue(s, lib.info(this.model)?.reload, got, loaded, false);
    const seq = names.map(n => s.clips[n]).filter(Boolean); if (!seq.length) return false;
    const natural = seq.reduce((a, c) => a + c.dur, 0); this.act = { kind: 'reload', seq, i: 0, t: 0, scale: natural > 0 && total > 0 ? natural / total : 1, total };
    return true;
  }
  fire() {
    const C = this.src?.clips, c = C?.fire || C?.[lib.gun(this.key)?.actions?.fire?.steps[0]?.n]; if (!c || this.act?.kind === 'reload') return;
    this.act = { kind: 'fire', seq: [c], i: 0, t: 0, scale: 1, until: Math.min(c.dur, FPA_CFG.fireUntil) };
  }
  cancel() { this.act = null; this.pending = null; this.gunParts?.update(null, null, 0); }
  // 枪上部件 (弹匣 / 枪机): gun = Character.gun; 只在换弹时换成蒙皮网格
  updateParts(gun, dt) {
    const P = this.gunParts; if (!P || !gun) return; const A = this.act, c = A?.kind === 'reload' ? A.seq[A.i] : null;
    P.update(gun, c ? { name: c.name, t: A.steps && A.t > c.dur ? A.t % c.dur : A.t, dur: c.dur } : null, dt);
  }
  update(dt) {
    const pend = this.pending;
    if (pend) {
      pend.t += dt;
      if (pend.t >= pend.total) this.pending = null;
      else if (this.src) { this.pending = null; if (this.reload(pend.total, pend.loaded, pend.got)) this.act.t = Math.max(0, pend.t - dt) * this.act.scale; }   // 下面照常再推进 dt
    }
    const A = this.act;
    if (A) {
      const S = A.steps, end = () => S ? S[A.i].until : A.until ?? A.seq[A.i].dur; A.t += dt * A.scale * (S ? S[A.i].speed : 1);   // 路线: 每步有自己的起点、终点和倍速
      while (A && A.t >= end()) { const over = A.t - end(); A.i++; A.t = S && S[A.i] ? S[A.i].at + over / S[A.i - 1].speed * S[A.i].speed : over; A.until = undefined; if (A.i >= A.seq.length) { this.act = null; break; } }
    }
    this.w = this.act ? Math.min(1, this.w + dt / FADE) : Math.max(0, this.w - dt / FADE); this.fk = Math.min(1, (this.fk ?? 1) + dt / SEAM);
  }
  // 把当前动作套到身体的持枪姿势上: gun = Character.gun (已由身体动作摆好), native = 原生握点 (枪组系)。返回本帧握点 (枪组系)
  apply(gun, native) {
    const s = this.src; if (!s) return native;
    const A = this.act, w = this.w;
    if (A) {   // 动作结束后保持最后一帧, 只按权重淡出 (不跳回 idle)
      // 换片段: 两段接不上时 (空仓换弹装上弹匣 → 拉机柄, 差 8–27 厘米) 从上一段最后的样子淡过来; 接得上的照原样, 免得手和弹匣错开
      const c = A.seq[A.i], F = this.from ||= { G: tf(), R: tf(), L: tf() }, seam = this.clip && c !== this.clip && w > .01;
      if (seam) { put(this.G, F.G); put(this.H.R, F.R); put(this.H.L, F.L); } s.pose(c, A.t, this.G, this.H); this.clip = c;
      if (seam) this.fk = Math.max(this.G.p.distanceTo(F.G.p), this.H.R.p.distanceTo(F.R.p), this.H.L.p.distanceTo(F.L.p)) > .04 ? 0 : 1;
      const k = this.fk ?? 1; if (k < 1) { const e = k * k * (3 - 2 * k); mixTo(F.G, this.G, e); mixTo(F.R, this.H.R, e); mixTo(F.L, this.H.L, e); }
    } else this.clip = null;
    rel(this.G0, this.G, this.D);                                   // D = G0⁻¹ G(t) (原版枪系)
    this.D.p.multiplyScalar(w); _q.identity(); this.D.q.copy(_q.slerp(this.D.q, w));
    // 原版枪系 → 枪组系: B = 原生右手握点 × idle 右手⁻¹ (Lite 枪的原生握点就是同一 .fpa 的 idle 帧, B 正好 = 网格系→枪组系)
    inv(this.R0.R, _bi); mul(native.R, _bi, _b); inv(_b, _bi);
    mul(_b, this.D, _t); mul(_t, _bi, _t);                          // B D B⁻¹ (枪组系)
    _p.copy(_t.p).applyQuaternion(gun.quaternion); gun.position.add(_p); gun.quaternion.multiply(_t.q);
    for (const k of ['R', 'L']) {
      rel(this.G, this.H[k], this.Rh[k]); rel(this.R0[k], this.Rh[k], this.dH[k]);   // 手相对 idle 握点的变化 (手自己的坐标系)
      const dh = this.dH[k]; dh.p.multiplyScalar(w); _q.identity(); dh.q.copy(_q.slerp(dh.q, w));
      const n = native[k], o = this.grip[k];
      o.p.copy(dh.p).applyQuaternion(n.q).add(n.p); o.q.multiplyQuaternions(n.q, dh.q);
      if (!s.fingers) { o.fingers = n.fingers || {}; continue; }   // 离线端精简骨架没有手指: 保持原生握点
      // 手指: 第一人称局部变换 (= grips.json 的同一算法), 与原生握点按权重混合
      const P = s.P, Q = s.Q;
      const chain = s.fingers[k], lp = _finger.p, lq = _finger.q;
      for (let finger = 0; finger < chain.length; finger++) {
        const entry = chain[finger], name = entry[0], i = entry[1], pi = entry[2];
        const f = o.fingers[name], nf = n.fingers?.[name];
        _q.fromArray(Q, pi * 4).invert();
        lp.set(P[i * 3] - P[pi * 3], P[i * 3 + 1] - P[pi * 3 + 1], P[i * 3 + 2] - P[pi * 3 + 2]).applyQuaternion(_q);
        lq.multiplyQuaternions(_q, _q2.fromArray(Q, i * 4));
        if (nf) { lq.copy(_baseFinger.q.fromArray(nf.q).slerp(lq, w)); lp.lerp(_baseFinger.p.fromArray(nf.p), 1 - w); }
        lp.toArray(f.p); lq.toArray(f.q);
      }
    }
    return this.grip;
  }
}
