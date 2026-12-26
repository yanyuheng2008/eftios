// blood.js - 打中人以后留下的血, 照 PC 离线端。规则出处 (反汇编地址、着色器公式) 见 analysis/hitfeel/REPORT.md; 贴图 tools/export_blood_fx.py
//   身后的墙 (0x245f3a0): 子弹没被护甲挡下时, 从命中点沿弹道再探 5 米, 打到的面贴一块 45–63 厘米的血迹
//   滴在地上 (0x123f7f0): 身上有出血的人每隔 1–3 秒往脚下滴一摊, 60–120 厘米
//   身上的弹孔 (0x19d3e20 / 0x16ab070, Decal/TexDecals): 顺着弹道把 10–12 厘米见方的贴图投到衣服上, 画进这件衣服自己的 256² 贴图, 材质里再盖上去; 皮肉 / 护甲胸挂 / 背包三种图
// 空中的血雾和血花还是 impacts.js 的粒子, 只是改用正片叠底单独画一次
import * as THREE from '../lib/three.module.js';
import { Decals, holeMaterial, probe, IMPACT } from './impacts.js';
import { MOBILE } from './settings.js';
import { woundLayer, woundTexture, setWound } from './wounds.js';

export const BLOOD = { behind: 5, drop: 10, every: [1, 3], depth: .1, max: 120, perFrame: 4, cells: 4, chest: .95,
  wall: { size: [.225, .31667], uv: [0, 0, .5, 1 / 3] }, floor: { size: [.3, .6], uv: [0, 1 / 3, 1, 2 / 3] },   // 半边长 (米); 图集里的位置 (左下角起)
  wound: { size: 256, half: [.05, .06], depth: .4, facing: .1, pool: MOBILE ? 24 : 64, perFrame: MOBILE ? 8 : 16 } };
const TAU = Math.PI * 2, UP = new THREE.Vector3(0, 1, 0), X = new THREE.Vector3(1, 0, 0), _q = new THREE.Vector3(), _x = new THREE.Vector3(), _y = new THREE.Vector3(), _s = new THREE.Quaternion();
const between = ([a, b], rnd = Math.random) => a + rnd() * (b - a);

// 哪件衣服用哪张图 (贴花类型 2 / 1 / 0): 上衣裤子头 = 血, 护甲胸挂 = 金属弹孔, 背包 = 破洞; 头盔眼镜耳机不画
export const woundKind = info => !info || info.fp ? -1 : info.kind === 'body' || info.kind === 'feet' || info.kind === 'head' ? 0 : info.slot === 'armor' || info.slot === 'rig' ? 1 : info.slot === 'backpack' ? 2 : -1;
// 打中的部位不可能碰到的件不画 (少画几次); 不知道部位就都画
export function woundSkips(info, part) { if (!part) return false; const leg = /leg/.test(part); if (part === 'head') return info.kind !== 'head' && info.kind !== 'body'; if (info.kind === 'head') return true; if (info.kind === 'feet') return !leg && part !== 'stomach'; return leg && info.kind !== 'body'; }

function paintMaterial(map) {
  return new THREE.ShaderMaterial({ side: THREE.DoubleSide, depthTest: false, depthWrite: false, toneMapped: false, fog: false, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.SrcAlphaFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    uniforms: { map: { value: map }, at: { value: new THREE.Vector3() }, up: { value: new THREE.Vector3(0, 0, 1) }, right: { value: new THREE.Vector3(1, 0, 0) }, fwd: { value: new THREE.Vector3(0, 1, 0) }, box: { value: new THREE.Vector3(.05, .4, 0) } },
    vertexShader: `#include <common>
      #include <skinning_pars_vertex>
      varying vec3 vP, vN;
      void main() {
        #include <beginnormal_vertex>
        #include <skinbase_vertex>
        #include <skinnormal_vertex>
        #include <begin_vertex>
        #include <skinning_vertex>
        vP = (modelMatrix * vec4(transformed, 1.0)).xyz; vN = mat3(modelMatrix) * objectNormal; gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
      }`,
    // 原版两步: 先画到空贴图 (颜色 × a, 透明 × a), 再按 lerp(旧, 新, 新.a) 合进去。这里一步写成同样的结果
    fragmentShader: `uniform sampler2D map; uniform vec3 at, up, right, fwd, box; varying vec3 vP, vN;
      void main() {
        if (dot(normalize(vN), up) < ${BLOOD.wound.facing}) discard; vec3 d = at - vP; vec2 e = vec2(dot(d, right), dot(d, fwd)); if (abs(dot(d, up)) > box.y || abs(e.x) > box.x || abs(e.y) > box.x) discard;
        vec4 t = texture2D(map, vec2((clamp(e.x / box.x * 0.5 + 0.5, 0.01, 0.99) + box.z) / 3.0, e.y / box.x * 0.5 + 0.5)); gl_FragColor = vec4(t.rgb * t.a, t.a * t.a);
      }` });
}

export class Blood {
  constructor(effects) { this.fx = effects; this.used = 0; this.painted = 0; this.queue = []; this.later = []; this.pool = []; this.owner = new Map(); this.next = new WeakMap(); this.stats = { wall: 0, floor: 0, wounds: 0, rays: 0 }; }
  setup(data) {
    this.data = data; this.material = holeMaterial(data.blood, data.bloodN); this.fx.raid?.map?.bakedLighting?.apply(this.material);
    this.still = new Decals(BLOOD.max, this.material, null, BLOOD.cells); this.moving = new Decals(24, this.material, null, BLOOD.cells); this.still.mesh.name = this.moving.mesh.name = 'bloodmarks'; this.fx.scene.add(this.still.mesh, this.moving.mesh);
    const r = this.fx.raid?.renderer; if (r?.initTexture) for (const t of [data.blood, data.bloodN, data.wound]) if (t?.image) r.initTexture(t);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9), 3)); const z = [0, 0, 127, 0], one = [255, 0, 0, 0];   // 顶点格式和真人物网格一样 (characters.js): 不一样的话预热画的不是同一条管线
    g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array([...z, ...z, ...z]), 4, true)); g.setAttribute('uv', new THREE.Float16BufferAttribute(new Uint16Array(6), 2)); g.setAttribute('skinIndex', new THREE.Uint8BufferAttribute(new Uint8Array(12), 4)); g.setAttribute('skinWeight', new THREE.Uint8BufferAttribute(new Uint8Array([...one, ...one, ...one]), 4, true));
    this.stub = { g, skel: new THREE.Skeleton([new THREE.Bone()]) }; this.paintMat = paintMaterial(data.wound); const m = this.brush = new THREE.SkinnedMesh(g, this.paintMat); m.bind(this.stub.skel, new THREE.Matrix4()); m.frustumCulled = false; m.matrixAutoUpdate = m.matrixWorldAutoUpdate = false; m.updateMatrixWorld = () => {};
    this.scene = new THREE.Scene(); this.scene.matrixWorldAutoUpdate = false; this.scene.add(m); this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }
  // 开局预热 (deploy.js): 画弹孔的着色器和头几张 256² 贴图
  warm(r = this.fx.raid?.renderer) { if (!this.brush || !r) return; while (this.pool.length < 6) this.pool.push(this.target()); const was = r.getRenderTarget(), ac = r.autoClear; for (const t of this.pool) { r.setRenderTarget(t.rt); r.clear(); } r.autoClear = false; r.render(this.scene, this.camera); r.autoClear = ac; r.setRenderTarget(was); }
  target() { const rt = new THREE.WebGLRenderTarget(BLOOD.wound.size, BLOOD.wound.size, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter }); rt.texture.name = 'wound'; return { rt, sm: null, mats: null, base: null }; }
  // 打中一次。char 人物, p 命中点, d 弹道方向, flesh 没被护甲挡下, part 部位, blade 刀
  hit(char, p, d, { flesh = true, part = null, blade = false } = {}) {
    if (!this.data) return; const l = Math.hypot(d.x, d.y, d.z) || 1, dir = { x: d.x / l, y: d.y / l, z: d.z / l };
    if (flesh && !blade) this.behind(p, dir); if (char?.meshes) this.wound(char, p, dir, part);
  }
  far(p) { const c = this.fx.raid.camera.position; return (p.x - c.x) ** 2 + (p.y - c.y) ** 2 + (p.z - c.z) ** 2 > IMPACT.near ** 2; }
  behind(p, v) { if (!this.data || this.far(p)) return; if (this.used >= BLOOD.perFrame) { if (this.later.length < 24) this.later.push([{ ...p }, v]); return; }   // 霰弹一次好几颗: 一帧最多贴 4 块, 剩下的顺延
    const l = Math.hypot(v.x, v.y, v.z) || 1, d = { x: v.x / l, y: v.y / l, z: v.z / l }; this.stats.rays++; const h = probe(this.fx.raid.map, p, d, BLOOD.behind); if (h && this.splat(BLOOD.wall, { x: p.x + d.x * h.t, y: p.y + d.y * h.t, z: p.z + d.z * h.t }, h.n, h.door)) this.stats.wall++; }
  drip(o) { if (this.far(o)) return; this.stats.rays++; const p = { x: o.x, y: o.y + BLOOD.chest, z: o.z }, h = probe(this.fx.raid.map, p, { x: 0, y: -1, z: 0 }, BLOOD.drop); if (h && this.splat(BLOOD.floor, { x: p.x, y: p.y - h.t, z: p.z }, h.n, h.door)) this.stats.floor++; }
  // 贴一块: 5×5 个点各探一下表面 (四个角都在同一平面上就不用探中间), 落空的格子不画。原版是投影贴花, 上下各 10 厘米以内的面才有
  splat(K, p, nn, doorId) {
    if (this.used >= BLOOD.perFrame) return false; this.used++; const map = this.fx.raid.map, N = BLOOD.cells, V = N + 1, n = new THREE.Vector3(nn.x, nn.y, nn.z), half = between(K.size), door = doorId === undefined ? null : map.doors?.list.find(q => q.id === doorId);
    const x = _x.crossVectors(Math.abs(n.y) > .999 ? X : UP, n).normalize().applyAxisAngle(n, Math.random() * TAU), y = _y.crossVectors(n, x), d = { x: -n.x, y: -n.y, z: -n.z }, ground = n.y > .5 && map.terrainHeight && Math.abs(map.terrainHeight(p.x, p.z) - p.y) < .05, H = BLOOD.depth;
    const c = new THREE.Vector3(p.x, p.y, p.z).addScaledVector(n, .004), off = new Array(V * V), corner = [0, N, V * N, V * V - 1];
    const look = k => { const u = (k % V) / N * 2 - 1, v = Math.floor(k / V) / N * 2 - 1, q = new THREE.Vector3().addScaledVector(x, u * half).addScaledVector(y, v * half); if (ground) { q.y = map.terrainHeight(c.x + q.x, c.z + q.z) + .012 - c.y; return q; }
      this.stats.rays++; const h = probe(map, { x: p.x + q.x + n.x * H, y: p.y + q.y + n.y * H, z: p.z + q.z + n.z * H }, d, H * 2, false); return h && h.n.x * n.x + h.n.y * n.y + h.n.z * n.z > .5 ? q.addScaledVector(n, H - h.t) : null; };
    for (const k of corner) off[k] = look(k); const flat = !ground && corner.every(k => off[k] && Math.abs(off[k].dot(n)) < .006);
    for (let k = 0; k < off.length; k++) if (!corner.includes(k)) off[k] = flat ? new THREE.Vector3().addScaledVector(x, ((k % V) / N * 2 - 1) * half).addScaledVector(y, (Math.floor(k / V) / N * 2 - 1) * half) : look(k);
    const cells = []; for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const a = j * V + i; cells.push(!!(off[a] && off[a + 1] && off[a + V] && off[a + V + 1])); } if (!cells.some(Boolean)) return false;
    const [ux, uy, uw, uh] = K.uv, tx = Math.floor(Math.random() * 2), ty = Math.floor(Math.random() * 2), uv = off.map((_, k) => [ux + (tx + (k % V) / N) * uw / 2, uy + (ty + Math.floor(k / V) / N) * uh / 2]), q = off.map(o => o || new THREE.Vector3());
    if (door) { const R = _s.setFromAxisAngle(_q.copy(door.axis), -door.open * door.k), m = n.clone().applyQuaternion(R); c.sub(_q.copy(door.o)).applyQuaternion(R); q.forEach(o => o.applyQuaternion(R)); this.moving.add(c, m, q, uv, door, cells); this.moving.follow(); } else this.still.add(c, n, q, uv, null, cells); return true;
  }
  wound(char, p, dir, part) { const M = char.lib?.meta?.meshes; for (const { sm } of char.meshes) { const info = M?.[sm.name], kind = woundKind(info); if (kind < 0 || !sm.visible || woundSkips(info, part)) continue; const job = { char, sm, kind, p: { ...p }, dir }; this.painted < BLOOD.wound.perFrame ? this.paint(job) : this.queue.length < 64 && this.queue.push(job); } }
  // 一件衣服的弹孔贴图: 第一次中枪时领一张, 用完了收回最早的
  layer(sm) {
    let t = this.owner.get(sm); if (t) return t; const mats = [].concat(sm.material); if (!mats.some(m => m.map)) return null; const r = this.fx.raid.renderer;
    t = this.pool.find(q => !q.sm); if (!t && this.pool.length < BLOOD.wound.pool) this.pool.push(t = this.target()); if (!t) { t = this.pool.shift(); this.pool.push(t); this.release(t); }
    t.sm = sm; t.base = sm.material; const V = this.fx.raid.volume?.(); t.mats = mats.map(m => { if (!m.map) return m; const c = woundLayer(m.clone()); V?.apply(c);   /* 克隆不带灯光体积那段补丁: 不接上就换了一套着色器, 打中人那一帧现编 230 毫秒, 中枪的人在屋里也不吃灯光 */ setWound(c, t.rt.texture); return c; }); sm.material = Array.isArray(sm.material) ? t.mats : t.mats[0]; this.owner.set(sm, t); r.setRenderTarget(t.rt); r.setClearColor(0, 0); r.clear(); return t;
  }
  release(t) { if (!t.sm) return; this.owner.delete(t.sm); t.sm.material = t.base; for (const m of t.mats) if (woundTexture(m) === t.rt.texture) { setWound(m); m.dispose(); } t.sm = t.mats = t.base = null; }
  paint({ sm, kind, p, dir }) {
    const r = this.fx.raid.renderer; if (!r?.setRenderTarget || !sm.parent) return; this.painted++; const was = r.getRenderTarget(), ac = r.autoClear, col = r.getClearColor(new THREE.Color()), al = r.getClearAlpha(), t = this.layer(sm); if (!t) return;
    const b = this.brush, U = this.paintMat.uniforms, up = U.up.value.set(-dir.x, -dir.y, -dir.z); U.right.value.crossVectors(Math.abs(up.y) > .99 ? X : UP, up).normalize().applyAxisAngle(up, Math.random() * TAU); U.fwd.value.crossVectors(up, U.right.value); U.at.value.set(p.x, p.y, p.z); U.box.value.set(between(BLOOD.wound.half), BLOOD.wound.depth, kind);
    b.geometry = sm.geometry; b.skeleton = sm.skeleton; b.bindMatrix.copy(sm.bindMatrix); b.bindMatrixInverse.copy(sm.bindMatrixInverse); b.matrixWorld.copy(sm.matrixWorld);
    r.setRenderTarget(t.rt); r.autoClear = false; r.render(this.scene, this.camera); r.autoClear = ac; r.setClearColor(col, al); r.setRenderTarget(was); b.geometry = this.stub.g; b.skeleton = this.stub.skel; this.stats.wounds++;
  }
  tick(dt) {
    this.used = this.painted = 0; if (!this.data) return; this.moving.follow(); while (this.later.length && this.used < BLOOD.perFrame) { const n = this.used; this.behind(...this.later.shift()); if (this.used === n) this.used++; } while (this.queue.length && this.painted < BLOOD.wound.perFrame / 2) this.paint(this.queue.shift());
    const R = this.fx.raid, now = this.fx.now, bleed = (o, b) => { if (!b || b.dead || !Object.keys(b.bleed || {}).length) return this.next.delete(o); if (now < (this.next.get(o) ?? 0)) return; this.next.set(o, now + between(BLOOD.every)); this.drip(o); };
    if (dt > 0) { for (const b of R.bots || []) if (b.alive) bleed(b, b.body); if (R.player) bleed(R.player, R.player.body); }
  }
  dispose() { if (!this.data) return; for (const t of this.pool) { this.release(t); t.rt.dispose(); } this.pool.length = this.queue.length = this.later.length = 0; this.still.dispose(); this.moving.dispose(); this.material.dispose(); this.paintMat.dispose(); this.stub.g.dispose(); this.data = null; }
}
