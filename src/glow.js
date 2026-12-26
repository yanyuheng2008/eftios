// glow.js - 灯具光晕 (光影第三版)。离线端靠泛光 (UltimateBloom) 让灯管、吸顶灯发亮并晕开; 全屏泛光要多几趟, 手机上贵 → 这里只给真有灯具的地方画一片光晕, 全图一次绘制。
// 灯具从地图包里认: 网格用了 Emissive 着色器的材质, 名字不是屏幕 / 招牌 / 贴花; 位置和长短取包围盒。灭着的灯 (那里灯光体积是黑的) 不画。
// 每片是朝镜头的胶囊形 (灯管是长条), 深度往镜头拉一点, 不会被天花板齐齐切掉; 太近、太远都淡出。颜色直接加在显示值上 (不进色调曲线, 不影响自动曝光的反查)。
import * as THREE from '../lib/three.module.js';
import { skyUniforms } from './lightingpipe.js';
import { LAMP_BOX } from './lampBoxes.js';   // 网格里真正发光的那一块 (tools/build_lamp_boxes.py): 路灯的灯杆和灯头是同一个网格, 按整个包围盒摆会让整根柱子发光
const NOT = /monitor|screen|display|decal|lcd|sign|star|server|cord|holder|fence|candle|button|panel|exit|atm|vending|fridge|arcade|poster|letter|logo|aquarium/i, FIRE = /fire|stones_pack/i;
// lit = 真正亮着的光源位置 (lighting.json 的 lamps.lit, tools/build_lit_lamps.mjs; 没有就照旧只看灯光体积): 灯具旁边没有光源 = 关着的, 不映在地上; 自己也不发光的连光晕都不画
//   (2026-12-23 用户实玩实验室: 走廊地上凭空几条白光, 头上的灯是灭的 / 被管道和横梁挡着)
export function findLamps(world, mats, sample, lit = null) {
  const near = lit && ((x, y, z, r) => { r *= r; for (let i = 0; i < lit.length; i += 3) if ((lit[i] - x) ** 2 + (lit[i + 1] - y) ** 2 + (lit[i + 2] - z) ** 2 < r) return true; return false; }), out = [], grid = new Map(), v = new THREE.Vector3(), M = new THREE.Matrix4(), a = new THREE.Vector3();
  for (const e of world.meshes) {
    const md = e.md; let bb = md.bbox; if (!bb || !e.n || NOT.test(md.name)) continue; let u = null; for (const m of md.mats || []) { const x = mats[m]?.unity; if (/Emissive/.test(x?.shader || '') && !NOT.test(m)) { u = x; const q = LAMP_BOX[`${md.name}|${[0, 1, 2].map(k => Math.floor((bb[k + 3] - bb[k]) * 100 + .5)).join('x')}|${m.replace(/#\d+$/, '')}`]; if (q !== undefined) bb = q; if (FIRE.test(m)) u = { ...x, fire: true }; break; } } if (!u || !bb) continue;
    const size = [bb[3] - bb[0], bb[4] - bb[1], bb[5] - bb[2]], long = size.indexOf(Math.max(...size)), L = size[long], rest = Math.max(...size.filter((_, i) => i !== long)); if (L > 4 || L < .03) continue; if (/searchlight/i.test(md.name) && L > 1.2) continue;   // 带支架的探照灯: 包围盒中心在灯杆上, 光晕会落到地上
    const c = u.colors?._EmissiveColor || [1, 1, 1], p = Math.min(6, u.floats?._EmissionPower ?? 1), tube = L > rest * 2.5 && L > .6;
    for (let k = 0; k < e.n; k++) {
      M.fromArray(e.mats, k * 16); v.set((bb[0] + bb[3]) / 2, (bb[1] + bb[4]) / 2, (bb[2] + bb[5]) / 2).applyMatrix4(M); if (u.fire) v.y += (Math.abs(M.elements[1]) * size[0] + Math.abs(M.elements[5]) * size[1] + Math.abs(M.elements[9]) * size[2]) / 2;   /* 火苗在顶上 (网格的上方向不一定是 y) */ const key = [v.x, v.y, v.z].map(x => Math.round(x / .7)).join(); if (grid.has(key)) continue;   // 灯罩 / 灯管 / 玻璃是分开的件, 只留一片
      if (world.offEmitters && md.mats.some(m => world.offEmitters[m]?.every(b => Math.abs(v.x-b[0])>b[3] || Math.abs(v.y-b[1])>b[4] || Math.abs(v.z-b[2])>b[5]))) continue;
      const on = !near || !!u.fire || near(v.x, v.y, v.z, /searchlight/i.test(md.name) ? 2 : 1); if (!on && (u.floats?._EmissionPower ?? 1) * (u.floats?._EmissionVisibility ?? 1) < .8) continue;   // 探照灯的光源摆在灯头前面将近两米
      let s = null, open = false; if (sample) { let S = [0, 0, 0]; for (const [dy, dx] of [[-.7, 0], [0, .7], [0, -.7]]) { const t = sample(v.x + dx, v.y + dy, v.z), q = t.S; if (dy === -.7) open = t.shade < .45; if (q[0] + q[1] + q[2] > S[0] + S[1] + S[2]) S = q; } s = S; if (S[0] + S[1] + S[2] < .25 && !u.fire) continue; }
      grid.set(key, 1); a.set(0, 0, 0); if (tube) { a.setComponent(long, L * .46); a.transformDirection(M).multiplyScalar(L * .46); }
      // 颜色: 材质的发光色和旁边灯光的颜色各一半
      const t = s ? Math.max(...s, 1e-3) : 1, col = c.slice(0, 3).map((x, i) => x * .5 + (s ? s[i] / t : 1) * .5), g = Math.min(1, .35 + p * .09) * (u.fire ? 1.2 : 1); out.push({ open, on, name: md.name, p: [v.x, v.y, v.z], a: [a.x, a.y, a.z], r: u.fire ? 1.5 : tube ? .85 : .55 + Math.min(.7, L * .7), c: col.map(x => x * g) });
    }
  }
  return out;
}
// 倒影: 灯在光滑地面上的镜像。反射点 = 镜头到「地面下的灯」连线和地面的交点, 随镜头走; 轮着用碰撞核: 那里是不是同一层的光滑地面 (地毯、土不反)、从那里看不看得见灯 (横梁、管道、墙挡着就没有), 不是就淡掉
// 片平铺在地上 (以前竖着朝镜头: 下半截插进地里被齐齐切掉, 露一条硬边; 上半截会爬到门和墙上)。离灯 5 米起变淡、10 米没有: 离线端实验室面光源的照射盒半宽就是 5–10 米
const SHINE = { 0: .55, 1: .8, 2: .5, 3: 1, 8: 1, 9: .6, 10: .7, 13: 1, 15: .9 };   // 脚步声地面号 → 多亮 (shotworld.js 的表: 0 混凝土 1 金属 2 木 3 水洼 8 瓷砖 9 塑料 15 石板)
export class LampGlow {
  constructor(lamps, cover, doors = null) {
    const n = lamps.length, g = new THREE.InstancedBufferGeometry(), two = (k, w, d) => { const b = new Float32Array(n * w * 2); lamps.forEach((l, i) => { b.set(k(l), i * w); b.set(k(l), (n + i) * w); }); const a = new THREE.InstancedBufferAttribute(b, w); if (d) a.setUsage(THREE.DynamicDrawUsage); return a; };
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]);
    this.lamps = lamps; this.cover = cover; this.doors = doors; for (const l of lamps) { l.fy = NaN; l.top = 9999; l.v = l.t = 0; if (cover) { const u = cover.distance({ x: l.p[0], y: l.p[1] - .1, z: l.p[2] }, { x: 0, y: 1, z: 0 }, 1.6, null, cover.sightSkip); if (Number.isFinite(u)) l.top = l.p[1] - .1 + u; const t = cover.distance({ x: l.p[0], y: l.p[1] - .35, z: l.p[2] }, { x: 0, y: -1, z: 0 }, 9, null, cover.sightSkip); if (Number.isFinite(t) && t > 1 && l.on !== false) l.fy = l.p[1] - .35 - t; } }
    g.setAttribute('gPos', two(l => [...l.p, l.open ? -l.r : l.r], 4)); g.setAttribute('gAxis', two(l => l.a, 3)); g.setAttribute('gCol', two(l => l.c, 3)); const f = this.mir = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 2); f.setUsage(THREE.DynamicDrawUsage); g.setAttribute('gMir', f); g.instanceCount = n * 2;
    lamps.forEach((l, i) => { f.setXY(i, l.top, .8); f.setXY(n + i, Number.isFinite(l.fy) ? l.fy : -9999, 0); });   // gMir: x = 地面高 (−9999 没有); 前一半 (光晕本身) 是头顶楼板的高度: 镜头在楼板上面就不画, 不然楼下的灯会从地板里透上来, y = 可见度
    this.material = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, fog: false, uniforms: this.uniforms = { gain: { value: 1 }, half0: { value: n }, day: skyUniforms.sdcLampDay },
      vertexShader: `uniform float day; attribute vec4 gPos; attribute vec3 gAxis, gCol; attribute vec2 gMir; uniform int half0; varying vec2 vQ; varying vec2 vH; varying vec3 vC;
        void main() {
          bool mir = gl_InstanceID >= half0; vec3 c = gPos.xyz, ax0 = gAxis; float r = abs(gPos.w), k = gMir.y * (gPos.w < 0.0 ? day : 1.0);   /* 负半径 = 室外的灯, 白天淡 */ vH.y = mir ? 1.0 : 0.0;
          if (mir) { c.y = 2.0 * gMir.x - c.y; ax0.y = -ax0.y; }
          vec3 d = c - cameraPosition; float D = length(d); d /= max(D, 1e-3); k *= smoothstep(0.7, 2.2, D) * (1.0 - smoothstep(38.0, 60.0, D)); float s = 1.0;
          if (mir) { s = (cameraPosition.y - gMir.x) / max(1e-3, cameraPosition.y - c.y); if (s <= 0.02 || s >= 0.98) k = 0.0; float g = 1.0 + d.y; k *= 0.25 + 0.75 * g * g * g; k *= 1.0 - smoothstep(5.0, 10.0, length(gPos.xz - cameraPosition.xz) * (1.0 - s)); c = cameraPosition + d * D * s; ax0 *= s; r *= s * 1.15; }   // 越斜越亮 (菲涅尔)
          else { r *= 0.8 + min(D, 30.0) * 0.035;   // 远处稍大一点, 不然只剩一个点
            if (cameraPosition.y > gMir.x) k = 0.0; }
          vec3 ax = ax0 - d * dot(ax0, d); float h = length(ax); vec3 x = h > 0.02 ? ax / h : normalize(cross(d, vec3(0.0, 1.0, 0.0)) + vec3(1e-4)), y = cross(x, d);
          if (mir) { x = normalize(cross(d, vec3(0.0, 1.0, 0.0))); y = cross(x, d); vec2 e = vec2(abs(dot(ax, x)), abs(dot(ax, y))); vH.x = 0.0; vQ = position.xy;   // 粗糙地面: 倒影顺着视线拉长 (看上去和以前一样长, 最多到镜头脚下的六成)
            vec3 fw = vec3(-x.z, 0.0, x.x); if (dot(fw, d) < 0.0) fw = -fw; float reach = length((c - cameraPosition).xz);
            c += x * position.x * (r * 0.42 + e.x) + fw * position.y * min((r * 1.5 + e.y) / max(-d.y, 0.05), min(3.0, reach * 0.6)); vec3 q = cameraPosition - c; float ql = length(q); c += q / max(ql, 1e-3) * min(0.12, 0.012 + 0.006 * ql); }   // 沿视线朝镜头挪一点, 不和地面抢深度
          else { vH.x = h / r; vQ = vec2(position.x * (1.0 + vH.x), position.y); c += (x * vQ.x + y * vQ.y) * r - d * min(D * 0.3, 0.32) + d * (h > 0.02 ? dot(ax0, d) * sign(position.x) * min(1.0 + r / h, 2.0) : 0.0); }   /* 顺着灯管的真实走向斜过去, 不然近的那半截落到墙后面, 墙上一条直线切掉 (光影丙) */
          vC = gCol * k; gl_Position = k > 0.003 ? projectionMatrix * viewMatrix * vec4(c, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
        }`,
      fragmentShader: `uniform float gain; varying vec2 vQ; varying vec2 vH; varying vec3 vC; void main() { float k = max(0.0, 1.0 - length(vec2(max(abs(vQ.x) - vH.x, 0.0), vQ.y))); k = vH.y > 0.5 ? k * k * 0.55 : k * k * (0.30 + 0.70 * k * k * k); gl_FragColor = vec4(vC * k * gain, 1.0); }` });
    this.mesh = new THREE.Mesh(g, this.material); this.mesh.frustumCulled = false; this.mesh.renderOrder = 50; this.mesh.name = 'lamp-glow'; this.count = n; this.at = 0; this.last = 0;
    // 两条射线均同步返回，不让每帧、每盏灯的起点/方向成为临时对象。
    this.rayOrigin = new THREE.Vector3(); this.rayDirection = new THREE.Vector3();
    this.mesh.onBeforeRender = (r, s, cam) => this.update(cam);
  }
  // 倒影核对: 一帧最多打 12 条射线, 轮着来。地面对得上的再从那里朝灯打一条看有没有挡住
  update(cam) {
    const now = performance.now(), dt = Math.min(.1, (now - this.last) / 1000), L = this.lamps, n = L.length, e = cam.matrixWorld.elements, x = e[12], y = e[13], z = e[14]; if (dt < .012 || !this.cover) return; this.last = now; let rays = 12, dirty = false;
    const o = this.rayOrigin, v = this.rayDirection, mix = Math.min(1, dt * 7);
    for (let j = 0; j < n && rays > 0; j++) {
      const l = L[this.at = (this.at + 1) % n]; if (!Number.isFinite(l.fy)) continue;
      const h = y - l.fy, dx = l.p[0] - x, dz = l.p[2] - z;
      if (h < .2 || h > 4.5 || Math.abs(dx) > 30 || Math.abs(dz) > 30) { l.t = 0; continue; }
      const d = Math.hypot(dx, dz), s = h / (h + l.p[1] - l.fy);
      if (d > 30 || d * (1 - s) > 10) { l.t = 0; continue; }
      const px = x + dx * s, pz = z + dz * s;
      o.x = px; o.y = l.fy + .6; o.z = pz;
      v.x = 0; v.y = -1; v.z = 0; rays--;
      const t = this.cover.distance(o, v, .8, null, this.cover.sightSkip);
      l.t = Number.isFinite(t) && Math.abs(t - .6) < .07 ? SHINE[this.cover.surfaceAt(px, l.fy, pz, 0)] ?? 0 : 0;
      if (!l.t) continue;
      const ax = l.p[0] - px, ay = l.p[1] - l.fy - .05, az = l.p[2] - pz, m = Math.hypot(ax, ay, az); rays--;
      if (m > .6) {
        o.x = px; o.y = l.fy + .05; o.z = pz;
        v.x = ax / m; v.y = ay / m; v.z = az / m;
        // 门板单独判定，否则关门后地面会漏光。
        const D = this.doors?.();
        if (Number.isFinite(this.cover.distance(o, v, m - .45, null, this.cover.sightSkip)) || D?.shotDistance && Number.isFinite(D.shotDistance(o, v, m - .45))) l.t = 0;
      }
    }
    for (let i = 0; i < n; i++) {
      const l = L[i], value = l.v + (l.t - l.v) * mix;
      if (Math.abs(value - l.v) > .002) { l.v = value; this.mir.setY(n + i, value); dirty = true; }
    }
    if (dirty) this.mir.needsUpdate = true;
  }
  dispose() { this.mesh.removeFromParent(); this.mesh.geometry.dispose(); this.material.dispose(); }
}
