// scope.js - 原版倍镜开镜画面 (SPEAR / M1AX / AXMC, 设置「关 全屏放大」= 默认模式), 逆向见 analysis/REPORT.md §7.1「倍镜」
//
// 原版 (libUnreal.so):
//   * 开 / 关 (武器 tick 0x67821d4 → 0x664df40): 开镜混合 ≥ 0.58 打开 (关镜时等世界 / 第一人称 FOV 差 ≤ 0.5° 或混合 ≤ 0.1 才关);
//     打开时整把枪的 M_SourceWeaponOpaque 材质换成 M_MobileScopeOpenHousing 动态实例 (0x664e504), 镜片 / 隐形两个材质段隐藏 (scopes.json hide)。
//   * 开孔 (0x664f528 每帧写 Custom Primitive Data 3..15): 镜片中心 C、右 R、下 D (镜头空间), R/D 乘 0.94·半径·fade,
//     fade = smoothstep((开镜混合 − 0.79) / 0.16)。着色器把视线穿过这个圆的枪身像素剔掉 —— 这里在 Lambert 片元里做同样的射线-圆盘判断。
//   * 分划 + 遮罩 (SFactoryMobileScope 绘制 0x6650ba4, 开镜混合 ≥ 0.95、冲刺混合 ≤ 0.065、没有动作): 屏幕空间自定义顶点,
//     透明度 smoothstep((混合 − 0.95) / 0.04)。全屏模式镜片圆取 0.9 倍半径 (64 段扇形), 贴 T_ScopeReticle_<枪>:
//     分划中心 = 倍镜光轴 (R×D) 方向在世界相机里的投影, 边长 = 0.54·屏高·clamp(k·倍率/最低倍率, 0.7, 2) (k = 最低倍率>1 ? 0.85 : 0.2),
//     随镜片在屏幕上的「右」方向旋转; 外圈 1.0333–1.1778 倍画 T_ScopeMask 环 (纹理半径 0.4387→0.5)。
import * as THREE from '../lib/three.module.js';

const SEG = 64, MASK_IN = 1.0333333, MASK_OUT = 1.1777778;
const sstep = (x) => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
const _m = new THREE.Matrix4(), _n = new THREE.Matrix3(), _v = new THREE.Vector3(), _w = new THREE.Vector4(), _sz = new THREE.Vector2();

export class ScopeView {
  constructor(base = './assets/weapons') {
    this.base = base; this.meta = null; this.tex = new Map(); this.open = false; this.fade = 0; this.alpha = 0;
    this.ready = fetch(`${base}/scopes.json`).then(r => r.ok ? r.json() : null).then(m => (this.meta = m)).catch(() => null);
    // 开孔: 所有打过补丁的枪模材质共用这组 uniform, 只在画第一人称时打开
    this.U = { uScopeOn: { value: 0 }, uScopeC: { value: new THREE.Vector3() }, uScopeR: { value: new THREE.Vector3() }, uScopeD: { value: new THREE.Vector3() } };
    this.C = new THREE.Vector3(); this.R = new THREE.Vector3(); this.D = new THREE.Vector3();
    // 分划 / 遮罩: 直接写裁剪空间坐标 (Camera 的投影矩阵是单位阵)
    this.scene = new THREE.Scene(); this.cam = new THREE.Camera();
    const mk = (nv, idx) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nv * 3), 3)); g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(nv * 2), 2)); g.setIndex(idx); return g; };
    const fan = [], ring = [];
    for (let i = 0; i < SEG; i++) { const j = (i + 1) % SEG; fan.push(0, 1 + i, 1 + j); ring.push(2 * i, 2 * i + 1, 2 * j, 2 * j, 2 * i + 1, 2 * j + 1); }
    const mat = () => new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });   // 屏幕 y 向下取角度, 绕序随镜像变
    this.fan = new THREE.Mesh(mk(SEG + 1, fan), mat()); this.ring = new THREE.Mesh(mk(SEG * 2, ring), mat()); this.ring.renderOrder = 1;
    for (const m of [this.fan, this.ring]) { m.frustumCulled = false; this.scene.add(m); }
  }
  get(model) { return this.meta?.scopes?.[model] || null; }
  texture(name) {
    if (this.tex.has(name)) return this.tex.get(name);
    const t = new THREE.TextureLoader().load(`${this.base}/scope/${name}.png`, () => { t.userData.ok = true; });
    // 原版贴图只有 1 级 mip (未压缩 B8G8R8A8): 深色线 + 半透明浅色描边, 生成 mip 会把 1–2 像素宽的深色线均成浅色, 所以同原版只用双线性
    t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; this.tex.set(name, t); return t;
  }
  // 枪模材质打补丁 (原版开镜时整把枪的不透明材质都换成开孔材质); 材质按名字全局共用, 只在 uScopeOn = 1 时生效
  patch(mesh, sc) {
    if (!mesh || !sc) return; const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]; this.hidden = [];
    for (const m of mats) {
      if (sc.hide.includes(m.name)) { this.hidden.push(m); continue; }
      if (m.userData.scopePatched || !m.isMeshLambertMaterial || m.transparent || !m.visible) continue;
      m.userData.scopePatched = true; const U = this.U;
      m.onBeforeCompile = (s) => {
        Object.assign(s.uniforms, U);
        s.fragmentShader = 'uniform float uScopeOn;\nuniform vec3 uScopeC;\nuniform vec3 uScopeR;\nuniform vec3 uScopeD;\n' + s.fragmentShader.replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
	if ( uScopeOn > 0.5 ) {   // 视线 (镜头 → 本像素) 与镜片圆盘相交且圆盘在本像素之前 → 剔除 (M_MobileScopeOpenHousing)
		vec3 sP = - vViewPosition; vec3 sN = cross( uScopeR, uScopeD ); float sDn = dot( sP, sN );
		if ( abs( sDn ) > 1e-12 ) { float sT = dot( uScopeC, sN ) / sDn;
			if ( sT > 0.0 && sT <= 1.0005 ) { vec3 sH = sP * sT - uScopeC; float sA = dot( sH, uScopeR ) / dot( uScopeR, uScopeR ), sB = dot( sH, uScopeD ) / dot( uScopeD, uScopeD );
				if ( sA * sA + sB * sB < 1.0 ) discard; } } }`);
      };
      m.customProgramCacheKey = () => 'sdc-scope-aperture'; m.needsUpdate = true;
    }
  }
  // 每帧 (第一人称渲染前): gun = 枪模 Object3D (枪模系: 枪口 +X、上 +Y, 米), vmCam = 画手臂/枪的相机, cam = 世界相机
  // st: {sc, aim 开镜混合, sprint 冲刺混合 (未 smoothstep), busy 有动作, open (FOV 未收回), zoom 当前倍率, W, H}
  update(gun, vmCam, cam, st) {
    const sc = st.sc; this.U.uScopeOn.value = 0; this.alpha = 0;
    // 开 / 关 (0x67821d4): ≥0.58 开; 关镜过程中 FOV 还没收回 (差 >0.5°) 且混合 >0.1 时保持
    this.open = !!sc && (st.aim >= 0.58 || (st.aim > 0.1 && this.open && st.fovGap > 0.5));
    if (!this.open || !gun) { this.fade = 0; return; }
    gun.updateWorldMatrix(true, false); vmCam.updateMatrixWorld(); _m.multiplyMatrices(vmCam.matrixWorldInverse, gun.matrixWorld); _n.setFromMatrix4(_m);
    this.C.fromArray(sc.center).applyMatrix4(_m); this.R.fromArray(sc.right).applyMatrix3(_n); this.D.fromArray(sc.down).applyMatrix3(_n);
    const r = sc.radius; this.fade = sstep((st.aim - 0.79) / 0.16);
    if (this.fade > 0) { const k = r * 0.94 * this.fade; this.U.uScopeC.value.copy(this.C); this.U.uScopeR.value.copy(this.R).multiplyScalar(k); this.U.uScopeD.value.copy(this.D).multiplyScalar(k); this.U.uScopeOn.value = 1; }
    // 分划 / 遮罩
    if (st.aim < 0.95 || st.sprint > 0.065 || st.busy || this.C.z > -0.001) return;
    this.alpha = st.aim >= 0.99 ? 1 : sstep((st.aim - 0.95) / 0.04);
    const W = st.W, H = st.H, proj = (cm, v) => { _w.set(v.x, v.y, v.z, 1).applyMatrix4(cm.projectionMatrix); return [(_w.x / _w.w + 1) * 0.5 * W, (1 - _w.y / _w.w) * 0.5 * H]; };   // → 像素 (y 向下, 同 Slate)
    const R9 = this.R.clone().multiplyScalar(r * 0.9), D9 = this.D.clone().multiplyScalar(r * 0.9);
    const pc = proj(vmCam, this.C), pr = proj(vmCam, _v.copy(this.C).add(R9));
    let ux = pr[0] - pc[0], uy = pr[1] - pc[1]; const ul = Math.hypot(ux, uy) || 1; ux /= ul; uy /= ul;
    const axis = _v.crossVectors(this.R, this.D).normalize().multiplyScalar(10), pa = proj(cam, axis);   // 光轴 10 m 处 (原版 镜头位置 + 方向×1000 cm)
    const lo = sc.mag[0], kk = lo > 1 ? 0.85 : 0.2, size = 0.54 * H * Math.min(2, Math.max(0.7, kk * st.zoom / lo)), inv = 1 / size;
    const uvOf = (p) => { const dx = p[0] - pa[0], dy = p[1] - pa[1]; return [(dx * ux + dy * uy) * inv + 0.5, (dy * ux - dx * uy) * inv + 0.5]; };
    const toNdc = (p, a, i) => { a[i] = p[0] / W * 2 - 1; a[i + 1] = 1 - p[1] / H * 2; a[i + 2] = 0; };
    const fp = this.fan.geometry.attributes.position.array, fu = this.fan.geometry.attributes.uv.array, rp = this.ring.geometry.attributes.position.array, ru = this.ring.geometry.attributes.uv.array;
    toNdc(pc, fp, 0); [fu[0], fu[1]] = uvOf(pc);
    const ruv = 0.5 * MASK_IN / MASK_OUT;
    for (let i = 0; i < SEG; i++) {
      const a = i * Math.PI * 2 / SEG, c = Math.cos(a), s = Math.sin(a);
      const p = proj(vmCam, _v.copy(this.C).addScaledVector(R9, c).addScaledVector(D9, s)); toNdc(p, fp, 3 + i * 3); const uv = uvOf(p); fu[2 + i * 2] = uv[0]; fu[3 + i * 2] = uv[1];
      const pi = proj(vmCam, _v.copy(this.C).addScaledVector(R9, c * MASK_IN).addScaledVector(D9, s * MASK_IN)), po = proj(vmCam, _v.copy(this.C).addScaledVector(R9, c * MASK_OUT).addScaledVector(D9, s * MASK_OUT));
      toNdc(pi, rp, i * 6); toNdc(po, rp, i * 6 + 3); ru[i * 4] = 0.5 + c * ruv; ru[i * 4 + 1] = 0.5 + s * ruv; ru[i * 4 + 2] = 0.5 + c * 0.5; ru[i * 4 + 3] = 0.5 + s * 0.5;
    }
    for (const m of [this.fan, this.ring]) { m.geometry.attributes.position.needsUpdate = true; m.geometry.attributes.uv.needsUpdate = true; }
    const rt = this.texture(sc.reticle), mt = this.texture(this.meta.mask);
    for (const [m, t] of [[this.fan.material, rt], [this.ring.material, mt]]) if (m.map !== t) { m.map = t; m.needsUpdate = true; }
    this.fan.material.opacity = this.ring.material.opacity = this.alpha;
    this.fan.visible = !!rt.userData.ok; this.ring.visible = !!mt.userData.ok;
    this.info = { size, center: pa, lens: pc, lensPx: ul / 0.9 };
  }
  // 第一人称渲染前后调用: 开孔 uniform 只在画手臂/枪时打开, 隐藏镜片材质段
  begin() { if (!this.open) return; for (const m of this.hidden || []) { m.userData.vis = m.visible; m.visible = false; } }
  end(renderer) {
    if (!this.open) return; for (const m of this.hidden || []) m.visible = m.userData.vis ?? true; this.U.uScopeOn.value = 0;
    if (this.alpha > 0 && (this.fan.visible || this.ring.visible)) renderer.render(this.scene, this.cam);
  }
}
