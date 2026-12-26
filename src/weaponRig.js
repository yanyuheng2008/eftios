// weaponRig.js - 照 PC 离线端 (EFT) 把物品树装成枪: 每个配件的位置 / 会动的骨骼 / 瞄准点 / 左手握点 / 枪口点, 都按实际装的配件算
// 数据: assets/weapons/offline/partrig.json (tools/export_part_rig.py, 每个模板一份「插槽局部」数据)。规则来自 GameAssembly.dll 反汇编 (REPORT §7.7):
//   瞄具 (ProceduralWeaponAnimation.FindAimTransforms 0x1dbff70): 所有带瞄具组件的配件按模板 id 排序, 每个 mod_aim_camera 一条; 偏转 (绕枪管) ≥ 55° 的不要;
//     机瞄件只有装在别的瞄具 (ACOG 顶上那种) 上时才算, 除非没有一个「正着的」瞄具; 一条都没有时用枪上任意 mod_aim_camera, 再没有用 aim_camera。默认用第 0 条, 玩家可以切换。
//   机瞄折叠 (AutoFoldableSight): 有正着的瞄具 → 显示折叠件 (Mode 1), 否则展开件 (Mode 0)。
//   瞄准平面 (0x6e9bd0 / 0x3617cf0 / 0x30c7fb0): 倍镜 = 镜头就在 mod_aim_camera 上 (镜片离眼睛正好 OpticSight.DistanceToCamera), 但不超过 WeaponPrefab.FarPlane;
//     红点 / 机瞄 = DefaultAimPlane, 枪上还装着倍镜时不能比倍镜的平面更靠前。偏转的瞄具 (0x1ba9bf0) 开镜时整把枪绕枪管转正。
//   左手 (0x40480f0): 整把枪里所有 GripPose, 下挂武器型 (2) 优先, 其次层级最深的, 同深度取先遇到的 → 前握把 > 护木 > 枪身。
import * as THREE from '../lib/three.module.js';
import { ITEMS } from './items.js';
import { rig as aa12Rig, presets as aa12Presets } from './aa12Gen1Data.js';

const ALIAS = { mod_pistolgrip: 'mod_pistol_grip', mod_mount_000: 'mod_mount' };
const NOT_BONE = new Set(['weapon', 'aim_camera', 'fireport', 'Camera_animated', 'camera_anim']);
const STRAIGHT = 15, MAX_ROLL = 55;   // 度: 正 / 斜的界线 (EFTHardSettings +0x254, 数值读不到; 现有瞄具只有 0° 和 ≥ 30° 两类, 取哪个都一样), 55 是代码里的常数
const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), ONE = new THREE.Vector3(1, 1, 1), GRIP_AXES = new THREE.Quaternion(0, 0, -Math.SQRT1_2, -Math.SQRT1_2);
export const matOf = (t, o = new THREE.Matrix4()) => t.length === 7 ? o.compose(_p.set(t[0], t[1], t[2]), _q.set(t[3], t[4], t[5], t[6]), ONE)
  : o.set(t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7], t[8], t[9], t[10], t[11], 0, 0, 0, 1);
// 枪模系 (+X 前 +Y 上 +Z 右) 的变换 → weapon 骨骼局部 SKB [p, q] (= 绕 z −90°)
export function skbOf(M) { M.decompose(_p, _q, _s); return [_p.y, -_p.x, _p.z, _q.y, -_q.x, _q.z, _q.w]; }
const relSkb = (a, b) => {   // a⁻¹ × b
  const qa = new THREE.Quaternion(a[3], a[4], a[5], a[6]).invert(), p = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).applyQuaternion(qa), q = qa.multiply(new THREE.Quaternion(b[3], b[4], b[5], b[6]));
  return [p.x, p.y, p.z, q.x, q.y, q.z, q.w];
};
const ueRot = (q, v) => new THREE.Vector3(...v).applyQuaternion(new THREE.Quaternion(...q));

export class WeaponRig {
  constructor(json) {
    // 模型表和道具表可能并行加载。仅在两款配套弹匣均可用时合入一代的节点，原表数据优先。
    this.parts = json.parts[aa12Presets.stock[1]] && json.parts[aa12Presets.drum[1]]
      ? { ...aa12Rig, ...json.parts } : json.parts;
  }
  // 物品 key → 模板数据 (补容量的弹匣 mag_<枪>_<发数> 用它参照的那只)
  tpl(id) { const d = ITEMS[id], model=d?.offlineModel||d?.aa12Rig; return this.parts[model] ? model : this.parts[id] ? id : this.parts[d?.piece?.[2]] ? d.piece[2] : null; }
  has(item) { return !!this.nodes(item); }
  // 物品树 → 前序节点 [{item, tid, rec, M (枪模系), parent, slot, route, bone: [节点, 骨骼] | null, depth}]; 有配件没有数据时返回 null (用旧的拼法)
  nodes(item) {
    const out = [], add = (it, parent, slot, route) => {
      const tid = this.tpl(it.id), rec = tid && this.parts[tid]; if (!rec) return false;
      const n = { item: it, tid, rec, parent, slot, route, i: out.length, bone: null, depth: 0, M: new THREE.Matrix4() };
      if (parent) {
        const s = parent.rec.s[slot] || parent.rec.s[ALIAS[slot]]; if (!s) { console.warn('没有挂点', parent.rec.n, slot); return false; }
        n.M.multiplyMatrices(parent.M, matOf(s[0])); n.bone = s[1] >= 0 ? [parent, s[1]] : parent.bone; n.depth = parent.depth + s[2] + 1;
      }
      out.push(n);
      for (const [name, child] of Object.entries(it.mods || {})) if (!add(child, n, name, route ? route + '/' + name : name)) return false;
      return true;
    };
    return add(item, null, null, '') ? out : null;
  }
  // 全部瞄准点 (按 EFT 顺序) + 有没有正着的瞄具 (决定机瞄折叠)
  sights(nodes, tube = false) {
    const all = [], isSight = (n) => !!n?.rec.k, onSight = (n) => isSight(n.parent) && n.parent.rec.k !== 'iron';   // 照门座上的照门 (RPK-16 / AK-12) 不算「装在瞄具上」—— EFT 那个类型判断认不出是哪一类, 这是取舍
    const entries = (n) => {   // 一个瞄具的瞄准点: 档位 (ScopePrefabCache) 按 ModesCount 依次分给各瞄准点
      const R = n.rec, modes = R.modes || [], infos = R.m || []; let o = 0;
      return (R.a || []).map(([t, , name], i) => {
        const M = new THREE.Matrix4().multiplyMatrices(n.M, matOf(t)), cnt = modes[i] || 1, mine = infos.slice(o, o + cnt); o += cnt;
        // 层级顺序和 ModesCount 顺序对不上时 (档位指定了自己的瞄准点) 以档位为准
        const own = infos.filter(m => m.kind === 'scope' && m.a === i), list = own.length ? infos.filter(m => m.kind !== 'scope' || m.a === i).slice(0, Math.max(cnt, own.length)) : mine.filter(m => m.kind !== 'scope'), red = !list.length && infos.some(m => m.also);
        return { node: n, i, name, M, roll: rollOf(M), modes: list, red };
      });
    };
    if (tube) {
      const n=nodes.find(n=>n.slot==='mod_launcher' && n.tid===tube);
      if (n) return {list:entries(n).filter(e=>e.name==='mod_aim_camera'),straight:false};
    }
    nodes=nodes.filter(n=>n.slot!=='mod_launcher');
    const S = nodes.filter(isSight).sort((a, b) => a.tid < b.tid ? -1 : a.tid > b.tid ? 1 : 0); let straight = false;
    for (const n of S) { if (n.rec.k === 'iron' && !onSight(n)) continue; for (const e of entries(n)) if (Math.abs(e.roll) < MAX_ROLL) { all.push(e); if (Math.abs(e.roll) < STRAIGHT) straight = true; } }
    if (!straight) for (const n of S) if (n.rec.k === 'iron' && !onSight(n)) { const e = entries(n)[0]; if (e && Math.abs(e.roll) < MAX_ROLL) all.push(e); }
    if (!all.length) for (const n of nodes) { const e = entries(n)[0]; if (e && Math.abs(e.roll) < MAX_ROLL) { all.push(e); break; } }
    if (!all.length && nodes[0].rec.ac) { const M = matOf(nodes[0].rec.ac[0]); all.push({ node: nodes[0], i: 0, name: 'aim_camera', M, roll: 0, modes: [] }); }
    return { list: all, straight };
  }
  // 要显示的变体: 倍镜档位 m<k> (modes[route] = 当前档, 默认 0), 机瞄折叠 f0 / f1
  variants(nodes, straight, modes = null) { return nodes.map(n => { const s = new Set(['', straight ? 'f1' : 'f0', 'm' + (modes?.[n.route] || 0)]); return s; }); }
  // 有没有需要按装配改变外观的件 (可折叠机瞄 / 多档瞄具)
  // RPK-16 出厂整枪缺少 6L20 的弹匣蒙皮，沿用改枪装配的独立网格和骨骼。
  dynamic(nodes) { return nodes[0]?.item?.id === 'rpk16' || nodes.some(n => n.rec.mesh?.sec.some(s => s[3])); }

  // 左手: {palm, fingers} (weapon 骨骼局部 SKB) | null
  hand(nodes) {
    const best = this.gripOf(nodes); if (!best) return null;
    const f = {}; for (const [k, t] of Object.entries(best.fingers)) f[k] = skbOf(new THREE.Matrix4().multiplyMatrices(best.n.M, matOf(t)));
    return { palm: skbOf(new THREE.Matrix4().multiplyMatrices(best.n.M, matOf(best.palm))), fingers: f, src: best.n.tid };
  }
  // 全身持枪 (部署界面 / 选角色 / 人机) 的左手, 和第一人称同一个握点; base = grips.json 那一条 (枪预制体自带的手, 只对得上预制体上的护木), 换掉它的 L
  // 两份数据的手骨坐标差一个固定旋转 GRIP_AXES (出厂 MP5 的握点两边都有, 换过去 0.0°)。手指位置沿用 base 的 (GripPose 的手带缩放)
  heldGrip(item, base) {
    const nodes = base?.L && this.nodes(item), best = nodes && this.gripOf(nodes); if (!best) return base;
    const at = t => new THREE.Matrix4().multiplyMatrices(best.n.M, matOf(t)), rot = m => { m.decompose(_p, _q, _s); return _q.clone(); }, inv = GRIP_AXES.clone().invert(), palm = at(best.palm), fingers = {};
    const q = rot(palm), p = _p.toArray(), turn = { '': q };
    for (const [k, v] of Object.entries(base.L.fingers)) {
      const n = k.replace('Base_HumanL', ''), up = n.endsWith('1') ? '' : n.slice(0, -1) + (n.at(-1) - 1), t = best.fingers[n]; if (!t || !turn[up]) { fingers[k] = v; continue; }
      turn[n] = rot(at(t)); fingers[k] = { p: v.p, q: inv.clone().multiply(turn[up].clone().invert()).multiply(turn[n]).multiply(GRIP_AXES).toArray() };
    }
    return { ...base, L: { p, q: q.clone().multiply(GRIP_AXES).toArray(), fingers }, leftFrom: best.n.tid };
  }
  gripOf(nodes) {
    let best = null;
    for (const n of nodes) for (const [type, depth, , palm, fingers] of n.rec.g || []) {
      if (type !== 0 && type !== 2) continue; const d = n.depth + depth, u = type === 2;
      if (!best || (u && !best.u) || (u === best.u && d > best.d)) best = { n, d, u, palm, fingers };
    }
    return best;
  }
  // 枪口点 (枪模系): 最前面的 muzzleflash_000 (制退器 / 消音器 / 枪管自带), 没有就用 fireport
  port(nodes) {
    // The grenade tube has its own fireport. Never move the rifle muzzle onto it.
    if (nodes.length>1) nodes=nodes.filter(n=>n.slot!=='mod_launcher');
    let far = null, own = null;
    for (const n of nodes) for (const [k, t] of [['mf', n.rec.mf], ['f', n.rec.f]]) if (t) { const v = new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().multiplyMatrices(n.M, matOf(t[0]))); if (k === 'f') { if (!own || v.x > own.x) own = v; } else if (!far || v.x > far.x) far = v; }
    // 没有火光点的末端件 (螺纹保护帽 / 转接头) 也算进枪管长度
    const p = far && (!own || far.x > own.x) ? far : own; if (!p) return null;
    for (const n of nodes) if (/muzzle/.test(n.slot || '') && n.rec.mesh) { const b = n.rec.mesh.bbox, v = new THREE.Vector3(b[3], 0, 0).applyMatrix4(n.M); if (v.x > p.x + 0.002 && Math.hypot(v.y - p.y, v.z - p.z) < 0.03) p.x = v.x; }
    return p;
  }

  // 每个顶点挂的骨骼 + FPParts 要的部件表。names: 本族动作 (.fpa) 的骨骼名; 顶点顺序 = 节点前序 × 各件 mesh.v
  parts4(nodes, names) {
    const has = names instanceof Set ? names : new Set(names), taken = new Map(), ids = new Map(), bones = ['weapon'], par = [-1], bind = [[0, 0, 0, 0, 0, 0, 1]];
    const live = (n, b) => {   // 最近的「动作里会动」的骨骼 → {n, b} | null (= weapon)
      while (n) {
        while (b >= 0) { const name = n.rec.b[b][0]; if (has.has(name) && !NOT_BONE.has(name)) { const o = taken.get(name); if (!o) taken.set(name, n.i + ':' + b); if (!o || o === n.i + ':' + b) return { n, b }; } b = n.rec.b[b][1]; }
        const up = n.bone; if (!up) return null; n = up[0]; b = up[1];
      }
      return null;
    };
    for (const n of nodes) n.rec.b.forEach((_, i) => live(n, i));   // 名字先到先得 (前序)
    const idOf = (n, b) => {
      const L = live(n, b); if (!L) return 0; const key = L.n.i + ':' + L.b; if (ids.has(key)) return ids.get(key);
      const [name, up, t] = L.n.rec.b[L.b], p = up >= 0 ? idOf(L.n, up) : L.n.bone ? idOf(...L.n.bone) : 0, id = bones.length;
      ids.set(key, id); bones.push(name); par.push(p); bind.push(skbOf(new THREE.Matrix4().multiplyMatrices(L.n.M, matOf(t)))); return id;
    };
    const runs = []; let nv = 0;
    for (const n of nodes) for (const [c, b] of n.rec.mesh?.v || []) { runs.push([c, idOf(n, b)]); nv += c; }
    if (has.has('mod_magazine') && !bones.includes('mod_magazine')) for (const n of nodes) { const i = n.rec.b.findIndex(b => b[0] === 'mod_magazine'); if (i >= 0) { idOf(n, i); break; } }
    const index = new Uint8Array(nv); let o = 0; for (const [c, b] of runs) { index.fill(b, o, o + c); o += c; }
    return { bones, parent: par, bind, local: bind.map((b, i) => i ? relSkb(bind[par[i]], b) : b), anim: bones.map((_, i) => i ? 1 : 0), mag: bones.indexOf('mod_magazine'), index };
  }

  // 机瞄的瞄线: 整把枪里层级最深的照门点 mod_align_rear 和准星点 mod_align_front (partrig 的 al, tools/export_iron_align.py)。两点缺一就是 null, 照瞄准骨骼原来的位置。
  // 离线端 0x1c36c10 / 0x3e93750: 镜头上下挪到瞄线在瞄准骨骼那个前后位置的高度, 枪再转过瞄线的俯仰角 → 照门和准星叠在屏幕正中 (UZI PRO / UMP 45 的瞄准骨骼本来高出三厘米)
  ironLine(nodes, x) {
    const best = {}; for (const n of nodes) for (const k of ['r', 'f']) { const a = n.rec.al?.[k]; if (!a) continue; const d = n.depth + a[3]; if (best[k] && d <= best[k].d) continue; best[k] = { d, p: new THREE.Vector3(a[0], a[1], a[2]).applyMatrix4(n.M) }; }
    const { r, f } = best; if (!r || !f) return null; const run = f.p.x - r.p.x; if (!(run > .02)) return null; const k = (f.p.y - r.p.y) / run; return { y: r.p.y + k * (x - r.p.x), tilt: Math.atan(k) };
  }
  // 开镜偏移 (fpanim.FPRig 的 aim): fam = fpanim.json weapons['eft/…'] (idleUE 待机首帧), prefab = guns[key].prefab
  aim(e, mode, fam, prefab, list, nodes = null) {
    const W = fam?.idleUE?.weapon; if (!W || !prefab) return null; const R = fam.idleUE.Weapon_root_anim;
    const at = (g) => { const v = ueRot(W.slice(3), [g.y, g.z, -g.x].map(x => x * 100)); return v.add(new THREE.Vector3(W[0], W[1], W[2])); };   // 枪模系 → SKB (gy, −gx, gz) → UE (x, z, y)·100 = (gy, gz, −gx)
    const g = new THREE.Vector3().setFromMatrixPosition(e.M), scope = mode?.kind === 'scope', iron = nodes && !mode && !e.red && !(Math.abs(e.roll) >= STRAIGHT) && e.node.rec.k !== 'collimator' && e.node.rec.k !== 'scope' ? this.ironLine(nodes, g.x) : null; if (iron) g.y = iron.y; const A = at(g), eyeAt = scope && mode.d > 0.01;   // DistanceToCamera = 0 的 (Torrey Pines T12 热像反射式): 像红点一样用机瞄平面
    const plane = (d) => R ? ueRot(R.slice(3), [0, 0, -d * 100]).x + R[0] : A.x;   // 镜头在 Weapon_root_anim 前方 d 米处时的前后坐标
    // 倍镜平面: 枪上所有倍镜的瞄准骨骼里最靠后的 (枪模系 x), 不超过 FarPlane
    let near = Infinity; for (const s of list) if (s.modes.some(m => m.kind === 'scope' && m.d > 0.01)) near = Math.min(near, s.M.elements[12]);
    const limit = Number.isFinite(near) ? at(new THREE.Vector3(Math.min(prefab.farPlane ?? 0.35, near), 0, 0)).x : Infinity;
    const cam = Math.min(plane(eyeAt ? prefab.farPlane ?? 0.35 : prefab.aimPlane), limit), eye = eyeAt ? (mode.d || 0) + Math.max(0, near - (prefab.farPlane ?? 0.35)) : 0;
    const out = { kind: scope ? 'scope' : mode?.kind === 'collimator' || e.node.rec.k === 'collimator' || e.red ? 'collimator' : 'iron', off: [-cam / 100, -A.z / 100, -A.y / 100], pt: [A.x / 100, A.z / 100, A.y / 100],
      local: [g.y, -g.x, g.z], sightTpl: e.node.tid, ...(scope ? { eye_cm: eye * 100 } : {}) }; if (iron && Math.abs(iron.tilt) > 1e-5) { out.tilt = iron.tilt; out.tiltAt = out.pt; }
    if (Math.abs(e.roll) >= STRAIGHT) {   // 斜的瞄具: 整把枪绕过 weapon 原点、沿枪管的轴转正, 再平移
      out.roll = e.roll * Math.PI / 180; out.pivot = [W[0] / 100, W[2] / 100, W[1] / 100];
      const y = out.pt[1] - out.pivot[1], z = out.pt[2] - out.pivot[2], c = Math.cos(out.roll), s = Math.sin(out.roll);
      out.off[1] = -(out.pivot[1] + y * c - z * s); out.off[2] = -(out.pivot[2] + y * s + z * c);   // 绕 +X (前) 转 roll
    }
    return out;
  }
  // 当前瞄具给 optic.js / raid 用的描述
  sight(e, mode) {
    const R = e.node.rec, fwd = new THREE.Vector3(1, 0, 0).transformDirection(e.node.M), up = new THREE.Vector3(0, 1, 0).transformDirection(e.node.M);
    const L = mode?.lens && { ...mode.lens, c: new THREE.Vector3(...mode.lens.c).applyMatrix4(e.node.M).toArray(), f: fwd.toArray(), u: up.toArray() };
    const kind = mode?.kind === 'scope' ? 'scope' : mode?.kind === 'collimator' || (R.k === 'collimator' && !mode) ? 'collimator' : 'iron', k = e.modes.indexOf(mode), S = R.sens?.[Math.min(e.i, (R.sens?.length || 1) - 1)];
    const smooth = mode?.fov?.length > 1;
    return { tpl: e.node.tid, kind, local: null, distance: mode?.d, fov: mode?.fov, lens: L || undefined, route: e.node.route, zoom: R.zoom?.[e.i], modes: e.modes.length, mode: k,
      sens: Array.isArray(S) ? smooth ? S : [S[Math.max(0, Math.min(S.length - 1, k))]] : S, nv: mode?.nv };
  }
  // 没在用的倍镜的镜片 (涂黑, 不然看得穿镜筒)
  idleLenses(list, e, state) {
    const out = []; for (const s of list) { if (s === e) continue; const m = s.modes[Math.min(state.modes?.[s.node.route] || 0, Math.max(0, s.modes.length - 1))]; if (m?.kind === 'scope' && m.lens && !(s.node === e?.node && s.i === e.i)) { const q = this.sight(s, m); out.push({ ...q.lens, fov: q.fov }); } } return out;
  }
  // 一把枪的第一人称装配: {pose, port, mag, hand, fpParts, sights: [{aim, sight, route, modes}], index}
  mount(item, motion, fam, prefab, names, state = {}) {
    const nodes = this.nodes(item); if (!nodes) return null; const S = this.sights(nodes,state.tube), list = S.list;
    const idx = list.length ? ((state.index || 0) % list.length + list.length) % list.length : 0, e = list[idx], mode = e && (e.modes[Math.min(state.modes?.[e.node.route] || 0, Math.max(0, e.modes.length - 1))] || null);
    const aim = e && this.aim(e, mode, fam, prefab, list, state.tube?null:nodes), sight = e && this.sight(e, mode); if (sight && aim) sight.local = aim.local;
    const m = nodes[0].rec.s.mod_magazine?.[0] || [0.4, 0, 0];
    return { nodes, motion, pose: new THREE.Vector3(), port: this.port(nodes) || new THREE.Vector3(0.6, 0, 0), mag: new THREE.Vector3(m[0], m[1], m[2]), aim, hand: this.hand(nodes), sight, lenses: this.idleLenses(list, e, state), sightCount: list.length, sights: list.map(s => ({ tid: s.node.tid, at: s.i, zoom: s.node.rec.zoom?.[s.i], kind: s.modes[0]?.kind || (s.red ? 'dot' : s.node.rec.k === 'collimator' ? 'collimator' : 'iron') })), sightIndex: idx, sightTid: e?.node.tid || null, sightAt: e?.i || 0, straight: S.straight,
      fpParts: names ? this.parts4(nodes, names) : null };
  }
}
// 瞄准点绕枪管的偏转 (度): 瞄准相机的「上」相对枪的「上」, 从射手方向看顺时针为正 (枪要转多少才正 = 这个值取反的反向, 见 aim)
export function rollOf(M) {
  // 瞄准相机在 Unity 里 +Z 朝前、+Y 朝上; 枪模系 = C·U·C⁻¹ → 局部轴: Unity X → 枪模 Z, Unity Y → 枪模 −X, Unity Z → 枪模 Y。相机的上 (Unity +Y) = 枪模局部 −X
  const e = M.elements, ux = -e[0], uy = -e[1], uz = -e[2]; void ux;
  return Math.atan2(uz, uy) * 180 / Math.PI * -1;
}
