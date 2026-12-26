// torch.js - 手电光 / 激光 / 夜视补光画到世界上。照 PC 离线端的 Light (Spot + cookie) 和 LaserBeam (着色器 Custom/LaserBeam、Custom/LaserPoint 反汇编)
// 灯不用 THREE.SpotLight (数量一变全部材质要重编, 室外那套光照也不认): 和枪口火光 (shoteffects.js) 同一个办法, 着色器块 aomap_fragment 前面补一段,
//   位置方向颜色和枪口火光放在同一个 uniform 数组里 (sdcShot 的尾巴), 没开灯时每个像素只多一次比较。衰减 1 / (1 + 25 u²), 光斑亮度 = cookie 贴图按半径取的 16 个值 (不占贴图槽)
// 没有影子: 灯就在眼睛旁边, 照得到的地方几乎都看得见 (离线端有影子, 强度 0.5)。别人的手电没做。
import * as THREE from '../lib/three.module.js';
import { EQUIP } from './equipData.js';
import { shotBlock, TORCH_AT } from './shoteffects.js';
export const TORCH = { lights: 2, laser: 4 };   // 同时照亮的灯 / 画出来的激光最多几个
const O = TORCH_AT * 4, torchV = shotBlock.subarray(O, O + 24), torchK = shotBlock.subarray(O + 24, O + 56), torchM = shotBlock.subarray(O + 56, O + 60);   // 每盏 [位置 xyz, 射程] [方向 xyz, 1/tan 半角] [颜色 rgb × 强度, 第几张光斑]; torchK: 两张光斑 × 16; torchM: 夜视补光 rgb, 有没有
let patched = false;
export function installTorch() {
  if (patched) return; patched = true; const C = THREE.ShaderChunk;
  C.lights_pars_begin += `
#define SDC_TORCH
#define sdcTorchM sdcShot[ ${TORCH_AT + 14} ]
vec3 sdcTorGam( vec3 c ) { c = max( c, vec3( 0.0 ) ); return mix( c * 12.92, 1.055 * pow( c, vec3( 0.4166667 ) ) - 0.055, step( vec3( 0.0031308 ), c ) ); }
float sdcTorAt( int i ) { return sdcShot[ ${TORCH_AT + 6} + i / 4 ][ i - ( i / 4 ) * 4 ]; }
float sdcTorSpot( float r, float k ) { if ( r >= 1.0 ) return 0.0; float x = max( r * 16.0 - 0.5, 0.0 ); int a = int( x ), o = k > 0.5 ? 16 : 0; return mix( sdcTorAt( o + a ), a < 15 ? sdcTorAt( o + a + 1 ) : 0.0, fract( x ) ); }`;
  C.aomap_fragment = `#ifdef SDC_TORCH
if ( sdcTorchM.w > 0.0 ) {
  vec3 sdcTE = sdcTorchM.rgb;
  for ( int i = 0; i < ${TORCH.lights}; i ++ ) {
    vec4 sdcTP = sdcShot[ ${TORCH_AT} + i * 3 ]; if ( sdcTP.w <= 0.0 ) break; vec4 sdcTD = sdcShot[ ${TORCH_AT + 1} + i * 3 ], sdcTC = sdcShot[ ${TORCH_AT + 2} + i * 3 ];
    vec3 sdcTL = ( viewMatrix * vec4( sdcTP.xyz, 1.0 ) ).xyz + vViewPosition; float sdcTN = max( length( sdcTL ), 1e-3 ), sdcTU = sdcTN / sdcTP.w;
    if ( sdcTU < 1.0 ) {
      vec3 sdcTA = ( viewMatrix * vec4( sdcTD.xyz, 0.0 ) ).xyz; float sdcTZ = dot( -sdcTL, sdcTA );
      if ( sdcTZ > 0.0 ) sdcTE += sdcTC.rgb * ( sdcTorSpot( length( sdcTL + sdcTA * sdcTZ ) / sdcTZ * sdcTD.w, sdcTC.w ) * ( 1.0 - smoothstep( 0.8, 1.0, sdcTU ) ) / ( 1.0 + 25.0 * sdcTU * sdcTU ) * max( dot( normal, sdcTL / sdcTN ), 0.0 ) );
    }
  }
  if ( sdcTorchM.w < 1.5 ) reflectedLight.directDiffuse += sdcTorGam( material.diffuseColor ) * sdcTE;
  else {
    vec3 sdcTB = material.diffuseColor * ( RECIPROCAL_PI * ( sdcTorchM.w - 2.0 ) ) + 1e-5, sdcTR = max( reflectedLight.directDiffuse + reflectedLight.indirectDiffuse, vec3( 0.0 ) );
    reflectedLight.directDiffuse += sdcTB * pow( pow( sdcTR / sdcTB, vec3( 0.4545455 ) ) + sdcTE, vec3( 2.2 ) ) - sdcTR;
  }
}
#endif
` + C.aomap_fragment;
}
installTorch();

const _v = new THREE.Vector3(), _d = new THREE.Vector3(), _c = new THREE.Vector3(), _x = new THREE.Vector3(), _q = new THREE.Quaternion(), Z = new THREE.Vector3(0, 0, 1);
// 激光点: 着色器 Custom/LaserPoint — 贴图 × 颜色 × 噪点, 叠加; 近处 PointSizeClose, 100 米处 PointSizeFar。光束 Custom/LaserBeam: 细线, 亮度 = (噪点)³, 平时几乎看不见, 夜视里 × IkFactor 80
const dotMat = () => new THREE.ShaderMaterial({ transparent: true, depthWrite: false, toneMapped: false, fog: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -40, uniforms: { col: { value: new THREE.Color() } },
  vertexShader: 'varying vec2 vU; void main(){ vU = uv * 2. - 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
  fragmentShader: 'uniform vec3 col; varying vec2 vU; void main(){ float r = dot(vU, vU); if (r > 1.) discard; float core = exp(-r * 14.), halo = exp(-r * 3.) * .42 * (1. - r); gl_FragColor = vec4(col * (core + halo) + vec3(core * core) * .55 * max(col.r, max(col.g, col.b)), 1.); }' });
const beamMat = () => new THREE.ShaderMaterial({ transparent: true, depthWrite: false, toneMapped: false, fog: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { col: { value: new THREE.Color() }, a: { value: new THREE.Vector3() }, b: { value: new THREE.Vector3() }, w: { value: .002 }, t: { value: 0 }, k: { value: 1 } },
  vertexShader: `uniform vec3 a, b; uniform float w; varying vec2 vU; varying vec3 vP; void main(){ vec3 p = mix(a, b, position.y), s = normalize(cross(b - a, cameraPosition - p)); float px = -(viewMatrix * vec4(p, 1.)).z * .0012; p += s * position.x * max(w, px); vP = p; vU = vec2(position.x, position.y * length(b - a)); gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }`,
  fragmentShader: `uniform vec3 col; uniform float t, k; varying vec2 vU; varying vec3 vP;
    float h(vec3 p){ return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
    float n(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(mix(h(i), h(i + vec3(1,0,0)), f.x), mix(h(i + vec3(0,1,0)), h(i + vec3(1,1,0)), f.x), f.y), mix(mix(h(i + vec3(0,0,1)), h(i + vec3(1,0,1)), f.x), mix(h(i + vec3(0,1,1)), h(i + vec3(1,1,1)), f.x), f.y), f.z); }
    void main(){ float d = n(vP * 1.6 + vec3(0., -t * .5, 0.)) * .7 + n(vP * 6.3 + vec3(t * .2)) * .4; gl_FragColor = vec4(min(col * d * d * d * k, vec3(.9)) * (1. - vU.x * vU.x) * smoothstep(.1, .5, vU.y), 1.); }` });

export class Torch {
  constructor(scene) {
    this.scene = scene; this.dots = []; this.beams = []; this.on = false; const g = new THREE.PlaneGeometry(2, 2), q = new THREE.BufferGeometry(); q.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0]), 3)); q.setIndex([0, 1, 2, 2, 1, 3]);
    for (let i = 0; i < TORCH.laser; i++) { const d = new THREE.Mesh(g, dotMat()), b = new THREE.Mesh(q, beamMat()); for (const m of [d, b]) { m.visible = false; m.frustumCulled = false; m.renderOrder = 30; m.name = 'laser'; scene.add(m); } b.matrixAutoUpdate = false; this.dots.push(d); this.beams.push(b); }
    Object.values(EQUIP.cookies).slice(0, 2).forEach((c, k) => c.p.forEach((v, i) => { torchK[k * 16 + i] = v; }));
  }
  // list: tacdevice.emitters(); toWorld(点, 方向): 枪模系 → 世界; hit(起点, 方向, 多远) → {t, n} | null; nv: 夜视补光 [r, g, b] | null; mode: 1 = 室外 (Gamma 相加), 2 + 照度单位 = 工厂 (同 shoteffects.js 的 sdcShotM)
  update({ lights, lasers }, { place, hit, eye, night, nv, mode = 1, t = 0, k: dim = 1 }) {
    torchV.fill(0); let k = 0;
    if (lights.length > TORCH.lights) lights = [...lights].sort((a, b) => b.l.i * b.l.r - a.l.i * a.l.r);   // 满改枪上能同时亮好几个: 只留最亮的几盏
    for (const e of lights) { if (k >= TORCH.lights) break; if (!place(e, _v, _d)) continue; const l = e.l, o = k++ * 12, tan = Math.tan(l.a * Math.PI / 360); torchV.set([_v.x, _v.y, _v.z, l.r, _d.x, _d.y, _d.z, 1 / tan, l.c[0] * l.i * dim, l.c[1] * l.i * dim, l.c[2] * l.i * dim, +(l.k === '1')], o); }
    this.mode = mode; this.nv = nv; torchM[0] = nv?.[0] || 0; torchM[1] = nv?.[1] || 0; torchM[2] = nv?.[2] || 0; torchM[3] = k || nv ? mode : 0; this.lit = k > 0; this.on = !!(k || lasers.length || nv); let n = 0;
    for (const e of lasers) {
      if (n >= TORCH.laser) break; if (!place(e, _v, _d)) continue; const l = e.l, h = hit(_v, _d, l.max), far = h ? h.t : l.max, D = this.dots[n], B = this.beams[n]; n++;
      const pc = l.mat?.point?.c || [6.4, .74, .74], top = Math.max(...pc.slice(0, 3)), gain = night ? 1.6 : 1; D.visible = !!h; B.visible = true;
      _c.copy(_v).addScaledVector(_d, far); B.material.uniforms.a.value.copy(_v); B.material.uniforms.b.value.copy(_c); B.material.uniforms.w.value = l.w; B.material.uniforms.t.value = t; B.material.uniforms.k.value = (l.mat?.beam?.[night ? 'IkFactor' : 'Factor'] ?? 1) * .35; B.material.uniforms.col.value.setRGB(...l.c);
      if (h) { _x.subVectors(eye, _c); const see = _x.length(), pull = Math.min(.3, see * .03); _x.divideScalar(see || 1); D.quaternion.copy(_q.setFromUnitVectors(Z, _x)); D.position.copy(_c).addScaledVector(_x, pull); D.scale.setScalar(Math.max((l.near + (l.far - l.near) * Math.min(1, far / l.max)) / 2, see * .006) * (1 - pull / (see || 1))); D.material.uniforms.col.value.setRGB(pc[0] / top * gain, pc[1] / top * gain, pc[2] / top * gain); }   // 朝着眼睛摆, 往回挪一点: 子弹碰撞面和看见的面差几厘米, 贴着放会被挡掉
    }
    for (let i = n; i < TORCH.laser; i++) this.dots[i].visible = this.beams[i].visible = false;
  }
  // 只给接下来这一遍画的补光 (夜视瞄具的镜内); null = 按头上戴的
  fill(extra) { const v = extra || this.nv; torchM[0] = v?.[0] || 0; torchM[1] = v?.[1] || 0; torchM[2] = v?.[2] || 0; torchM[3] = v || this.lit ? this.mode || 1 : 0; }
  // 全摆成看不见的一个点, 跟着这一遍捎带画过; 返回怎么还原
  blank() {
    const all = [...this.dots.slice(0, 1), ...this.beams.slice(0, 1)], was = all.map(m => m.visible); for (const [i, m] of all.entries()) if (!was[i]) { m.visible = true; if (!i) { m.scale.setScalar(0); m.updateMatrixWorld(true); } else { m.material.uniforms.a.value.set(0, 0, 0); m.material.uniforms.b.value.set(0, 0, 0); } }
    return () => all.forEach((m, i) => { m.visible = was[i]; });
  }
  off() { this.nv = null; this.lit = false; torchV.fill(0); torchM.fill(0); this.on = false; for (const m of [...this.dots, ...this.beams]) m.visible = false; }
  dispose() { this.off(); for (const m of [...this.dots, ...this.beams]) { this.scene.remove(m); m.material.dispose(); } this.dots[0].geometry.dispose(); this.beams[0].geometry.dispose(); }
}
