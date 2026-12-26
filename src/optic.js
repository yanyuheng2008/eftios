// optic.js - PC 离线端 (EFT) 倍镜的画中画: 主画面 FOV 35, 只有镜片里放大。参数与贴法照着色器 CW FX/OpticSight 反汇编 (REPORT §7.5「倍镜 / 红点」)
//
// EFT: 光学镜头 (optic_camera, 视场 = ScopeCameraData / ScopeSmoothCameraData) 画到贴图, 贴在镜片前方 img[0] 米处一块平面上 (半边 = 镜片半径 × img[1]),
//   用镜片当模板裁掉; 分划 _MarkTex 在同一平面; 靠眼睛一侧 mask[0] 米处有出瞳遮罩 (MaskWindow, 半径 = 镜片半径 × mask[1]) → 眼睛偏了会露黑边。
// 这里不用离屏贴图: 先把放大的世界直接画进镜片所在的屏幕方块 (视口 = 那块平面的投影), 写一片最近深度的镜片圆盘, 再画主世界 (圆盘内被深度挡住),
//   画手和枪之前先写真实位置的镜片深度 (镜筒里面、镜片后面的枪身都被挡住), 最后叠分划和黑边。色调映射 / 曝光与主画面一致, 不占额外显存。
import * as THREE from '../lib/three.module.js';
import { screen } from './upscale.js';

const _v = new THREE.Vector3(), _m = new THREE.Matrix4(), _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3(), _f = new THREE.Vector3(), _u = new THREE.Vector3(), _r = new THREE.Vector3(), _g3 = new THREE.Matrix3(), _sz = new THREE.Vector2(), _b = new THREE.Color(), _mv = new THREE.Matrix4(), _g = new THREE.Matrix4(), _vp = new THREE.Matrix4(), _k = new THREE.PerspectiveCamera(), _c4 = new THREE.Vector4(), _v2 = new THREE.Vector2();
const PUPIL = .5;   // 没开镜时出瞳最多偏到哪 (出瞳半径的倍数)
const sstep = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
export const opticFov = (s, zoom = 0) => s.fov.length > 1 ? s.fov[0] + (s.fov[1] - s.fov[0]) * zoom : s.fov[0];
// 瞄准灵敏度: 模板 AimSensitivity (机瞄 0.65 当 1; 可变倍率 [高倍, 低倍] 按缩放档插值)
export const opticSens = (s, zoom = 0) => { const a = s.sens; return a?.length ? (a.length > 1 ? a[a.length - 1] + (a[0] - a[a.length - 1]) * zoom : a[0]) / 0.65 : 1; };

export class OpticView {
  constructor(base = './assets/weapons/offline') {
    this.base = base; this.tex = new Map(); this.cam = new THREE.PerspectiveCamera(10, 1, 0.08, 900); this.open = 0; this.spec = null;
    const geo = new THREE.CircleGeometry(1, 48);
    const near = new THREE.ShaderMaterial({ side: THREE.DoubleSide, colorWrite: false, uniforms: { uRev: THREE.sdcHook.reversed }, vertexShader: 'uniform float uRev; void main(){ vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.); p.z = uRev > .5 ? p.w : -p.w; gl_Position = p; }', fragmentShader: 'void main(){ gl_FragColor = vec4(0.); }', depthFunc: THREE.AlwaysDepth });
    // 开着环境遮蔽时画手之前不清深度 (upscale.js hands), near 写的 0 会把镜片这一块的分划和黑边全挡住, 开满那一刻才蹦出来 → 画手前把圆盘里的深度推到最远
    const far = near.clone(); far.uniforms.uRev = THREE.sdcHook.reversed; far.vertexShader = near.vertexShader.replace('p.w : -p.w', '0. : p.w * .99999');
    // 离线端镜片网格是平的, 和镜筒里封口的面同一平面 → 往眼睛方向偏一点深度, 不然会闪碎片
    const real = new THREE.ShaderMaterial({ side: THREE.DoubleSide, colorWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -16, vertexShader: 'void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }', fragmentShader: 'void main(){ gl_FragColor = vec4(0.); }' });
    // 分划 + 遮罩: vP = 镜片上的点 (镜头空间)。uX / uY / uF: 镜片右 / 上 / 前 (镜头空间, 单位长), uC 中心
    const over = this.overMat = new THREE.ShaderMaterial({ side: THREE.DoubleSide, transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -32,
      uniforms: { uOpen: { value: 0 }, uMark: { value: null }, uHas: { value: 0 }, uC: { value: new THREE.Vector3() }, uX: { value: new THREE.Vector3(1, 0, 0) }, uY: { value: new THREE.Vector3(0, 1, 0) }, uF: { value: new THREE.Vector3(0, 0, -1) },
        uImg: { value: new THREE.Vector2(0.15, 0.04) }, uMask: { value: new THREE.Vector2(0.04, 0.01) }, uMarkK: { value: 1 }, uMark2: { value: null }, uCrop: { value: 0 }, uMix: { value: 0 }, uPart: { value: 0 },
        uPic: { value: 0 }, uDark: { value: 0 }, uTex: { value: null }, uLim: { value: 1e3 }, uView: { value: new THREE.Vector4() }, uDir: { value: new THREE.Matrix4() }, uSize: { value: new THREE.Vector4(1, 1, 0, 0) }, uAll: { value: new THREE.Vector2(1, 1) } },   // 线条分划 (uHas = 2): uMark 盖住整个画面, uMark2 = 下一级, 只盖正中 1/uCrop, 按 uMix 叠过去 (lines)
      vertexShader: 'varying vec3 vP; varying vec4 vQ; void main(){ vec4 p = modelViewMatrix * vec4(position,1.); vP = p.xyz; gl_Position = vQ = projectionMatrix * p; }',
      // 没开镜时从目镜看进去 (settings.lens; uPic = 1): 和真倍镜一样, 是放大后的画面, 只有出瞳那一圈看得见, 外面是黑影; 眼睛偏了黑影往一边压。
      //   放大的画面从已经画好的主画面里取 (uTex), 不另画世界; 镜片上每一点看向哪和画中画用同一套投影 (uView / uDir), 所以开镜接上画中画时画面不会跳。uLim: 眼睛偏得再多, 出瞳最多挪这么远 (真倍镜偏到这个角度已经全黑)
      fragmentShader: `varying vec3 vP; varying vec4 vQ; uniform float uOpen, uHas, uMarkK, uCrop, uMix, uPart, uPic, uLim, uDark; uniform sampler2D uTex; uniform vec4 uView, uSize; uniform vec2 uAll; uniform mat4 uDir;
        vec3 at(vec2 p){ vec2 f = fract(p - .5), g = 1. - f; ivec2 i = ivec2(floor(p - .5)), m = ivec2(uSize.xy) - 1; vec2 w[4]; w[0] = g*g*g/6.; w[1] = (4. - 6.*f*f + 3.*f*f*f)/6.; w[2] = (4. - 6.*g*g + 3.*g*g*g)/6.; w[3] = f*f*f/6.;
          vec3 c = vec3(0.); for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) c += texelFetch(uTex, clamp(i + ivec2(x - 1, y - 1), ivec2(0), m), 0).rgb * w[x].x * w[y].y; return c; } uniform sampler2D uMark, uMark2; uniform vec3 uC, uX, uY, uF; uniform vec2 uImg, uMask;
        vec2 onPlane(vec3 vP, float d){ vec3 n = cross(uX, uY); vec3 c = uC + uF * d; vec3 h = vP * (dot(c, n) / dot(vP, n)) - c; return vec2(dot(h, uX) / dot(uX, uX), dot(h, uY) / dot(uY, uY)); }
        void main(){
          vec2 q = onPlane(vP, uImg.x) / uImg.y, m = onPlane(vP, -uMask.x) / uMask.y; if (uLim < 99.) { vec2 e = onPlane(uC, -uMask.x) / uMask.y; float l = length(e); if (l > uLim) m += e * (uLim / l - 1.); e = onPlane(uC, uImg.x) / uImg.y; l = length(e); if (l > uLim * .5) q += e * (uLim * .5 / l - 1.); }
          float black = smoothstep(.45, .97, length(m)); if (uPic < .5) black = max(black, smoothstep(.98, 1., max(abs(q.x), abs(q.y))));
          vec2 uv = q / uMarkK * .5 + .5; vec4 t1 = texture2D(uMark, uv, -.5), t2 = texture2D(uMark2, (uv - .5) * uCrop + .5, -.5); float mk = uHas > .5 && all(greaterThan(uv, vec2(0.))) && all(lessThan(uv, vec2(1.))) ? (uHas > 1.5 ? t1.r : t1.a) : 0.;
          if (uCrop > 1.) { vec2 e = abs(uv - .5) * uCrop * 2.; mk = mix(mk, t2.r, uMix * (1. - smoothstep(.9, .99, max(e.x, e.y)))); }
          if (uPart > .5) { if (uPart < 1.5) mk = 0.; else black = 0.; }   // 超分时分两次: 1 = 只画黑边, 2 = 只画分划 (见 mark)
          if (uPic > .5) {   // 主画面存的已经是显示值, 直接写出去
            vec4 h = uDir * vec4((vQ.xy / vQ.w - uView.xy) / uView.zw, -1., 0.); vec2 px = (h.xy / h.w * .5 + .5) * uAll - uSize.zw; vec2 o = abs(h.xy / h.w); black = max(black, h.w <= 0. ? 1. : smoothstep(.96, 1., max(o.x, o.y)));
            black = max(black, uDark); vec3 c = at(px) * .92 + vec3(.012, .02, .024); gl_FragColor = vec4(mix(c, vec3(.03), max(black, mk)), 1.); return; }
          gl_FragColor = vec4(vec3(.004), 1. - (1. - max(black, mk)) * uOpen);
          #include <colorspace_fragment>
        }` });
    this.realMat = real; this.glass = false;   // glass = settings.lens
    const mk = (mat) => { const s = new THREE.Scene(), m = new THREE.Mesh(geo, mat); m.matrixAutoUpdate = false; m.frustumCulled = false; s.add(m); s.matrixWorldAutoUpdate = false; return { s, m }; };
    this.near = mk(near); this.far = mk(far); this.real = mk(real); this.over = mk(over);
    // 枪上别的倍镜 (没在用): 镜片涂黑
    const black = new THREE.MeshBasicMaterial({ color: 0x010101, side: THREE.DoubleSide, toneMapped: false, fog: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -16 });
    this.idle = mk(black); this.idle.m.visible = false; this.idleGeo = geo; this.idleMat = black; OpticView.live = this;
  }
  // 部署界面里先画一遍 (fxwarm.js): 镜片深度、分划和黑边、没在用的镜片。缩成一点, 看不见
  rehearse(r, vmCam, markOnly = false) {
    for (const o of markOnly ? [this.over] : [this.far, this.near, this.real, this.over, this.idle]) { const m = o.m, v = m.visible; _g.copy(m.matrixWorld); m.matrixWorld.makeScale(0, 0, 0); m.visible = true; const k = o.s.children.filter(c => c !== m && c.visible); for (const c of k) c.visible = false; try { r.render(o.s, vmCam); } finally { m.matrixWorld.copy(_g); m.visible = v; for (const c of k) c.visible = true; } }
  }
  texture(name, line = false) {   // line: 线条分划 (tools/fix_scopes.py), 单通道, 带 mip (粗细按网格画的, 缩小时变淡但不会断)
    if (!name) return null; if (this.tex.has(name)) return this.tex.get(name);
    if (line) { const t = new THREE.TextureLoader().load(`${this.base}/optic/${name}`); t.format = THREE.RedFormat; t.minFilter = THREE.LinearMipmapLinearFilter; this.tex.set(name, t); return t; }
    const t = new THREE.TextureLoader().load(`${this.base}/optic/${name}`); t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; this.tex.set(name, t); return t;   // 细线分划不做 mip (会糊没)
  }
  // 线条分划: 角大小固定, 跟景物一起放大 (离线端 Custom/Crossfair 用镜内相机自己的投影)。三张图各盖住低 / 中 / 高倍时的整个画面: 用刚好盖得住的那张, 正中叠上更细的下一张
  lines(U, ret, fov) {
    const h = Math.tan(fov * Math.PI / 360); let i = ret.length - 1; while (i && ret[i][1] < h * .999) i--; const a = ret[i], b = ret[i + 1];
    U.uHas.value = 2; U.uMark.value = this.texture(a[0], true); U.uMark2.value = this.texture((b || a)[0], true); U.uMarkK.value = a[1] / h; U.uCrop.value = b ? a[1] / b[1] : 0; U.uMix.value = b ? Math.min(1, Math.log(a[1] / h) / Math.log(a[1] / b[1])) : 0;
  }
  // 一只镜片的位置和参数 → 着色器 (update 当前瞄具, setIdle 没在用的)
  place(mat, L, gun, vmCam, fov) {
    _f.set(...(L.f || [1, 0, 0])); _u.set(...(L.u || [0, 1, 0])); _r.crossVectors(_f, _u);   // 瞄具自己的前 / 上 / 右 (枪模系)
    _m.makeBasis(_x.copy(_r).multiplyScalar(L.r), _y.copy(_u).multiplyScalar(L.r), _z.copy(_f).negate()).setPosition(L.c[0], L.c[1], L.c[2]).premultiply(gun.matrixWorld);   // 单位圆 → 枪模系: x → 右 (+Z), y → 上 (+Y)
    mat.uniforms.uTex.value = null;   // 上一帧的主画面不能一直绑着: 换抗锯齿后要往它上面画, 会变成边读边写
    const U = mat.uniforms, mv = _mv.multiplyMatrices(vmCam.matrixWorldInverse, _m), g = _g.multiplyMatrices(vmCam.matrixWorldInverse, gun.matrixWorld);
    U.uC.value.setFromMatrixPosition(mv); U.uX.value.setFromMatrixColumn(mv, 0).divideScalar(L.r); U.uY.value.setFromMatrixColumn(mv, 1).divideScalar(L.r); U.uF.value.copy(_f).applyMatrix3(_g3.setFromMatrix4(g)).normalize();   // 着色器把前向轴缩回和右轴一样长 (顶点程序开头的 |c0|/|c1|), 画面 / 遮罩的距离不受胸腔缩放影响
    U.uImg.value.set(L.img[0], L.img[1] * L.r); U.uMask.value.set(L.mask[0], L.mask[1] * L.r);
    if (L.ret) this.lines(U, L.ret, fov); else { const t = this.texture(L.mark); U.uMark.value = U.uMark2.value = t; U.uHas.value = t ? 1 : 0; U.uCrop.value = 0; U.uMarkK.value = L.markHalf || 1; }   // 贴图分划: 贴满画面, 大小不随倍率变
    return U;
  }
  // 画面平面在屏幕上的位置 → uView (中心, 半宽半高; −1..1), 光轴方向的相机 k
  aimAt(U, k, L, fov, gun, vmCam, cam) {
    const P = vmCam.projectionMatrix.elements, c = _v.copy(U.uC.value).addScaledVector(U.uF.value, L.img[0]), h = L.img[1] * L.r;
    U.uView.value.set((P[0] * c.x + P[8] * c.z) / -c.z, (P[5] * c.y + P[9] * c.z) / -c.z, P[0] * h / -c.z, P[5] * h / -c.z);
    // 眼睛偏得多时画面平面会滑出镜片, 露出笔直的边 → 和出瞳一样限制它离镜片中心多远 (着色器里的 q 同样处理, 分划跟着走)
    const v = U.uView.value, C = U.uC.value, ex = ((P[0] * C.x + P[8] * C.z) / -C.z - v.x) / v.z, ey = ((P[5] * C.y + P[9] * C.z) / -C.z - v.y) / v.w, l = Math.hypot(ex, ey), m = U.uLim.value * .5; if (l > m) { v.x += ex * (1 - m / l) * v.z; v.y += ey * (1 - m / l) * v.w; }
    // 光轴 = 瞄具的朝向; 上方 = 眼睛的上方, 不是枪的上方: 离线端光学相机跟枪一起歪, 但贴图也贴在一起歪的镜片上, 两下抵消, 镜里的景物始终是正的 (探头时枪歪十几度, 只有分划跟着歪)
    _x.set(...(L.f || [1, 0, 0])).transformDirection(gun.matrixWorld); _y.setFromMatrixColumn(cam.matrixWorld, 1); _z.crossVectors(_x, _y).normalize(); _y.crossVectors(_z, _x);
    k.quaternion.setFromRotationMatrix(_m.makeBasis(_z, _y, _x.negate())); k.position.copy(cam.position); k.fov = fov;
    if (this.glass) { const t = Math.tan(fov * Math.PI / 360); U.uDir.value.makeRotationFromQuaternion(k.quaternion).scale(_v.set(t, t, 1)); }   // 镜片上一点 → 世界方向; picture() 再乘主画面的相机
  }
  // 每帧: sight = catalog offlineMount.sight; gun = 枪模 Object3D (枪模系 +X 前 +Y 上 +Z 右), vmCam 手和枪的相机, cam 世界相机, aim 开镜混合
  update(sight, gun, vmCam, cam, aim, zoom = 0, ads = aim) {
    const L = sight?.kind === 'scope' && sight.lens?.img ? sight.lens : null; this.spec = L; this.open = 0; this.vmc = vmCam; this.wc = cam; this.ads = ads; if (!gun) return;
    gun.updateWorldMatrix(true, false); vmCam.updateMatrixWorld(); if (!L) return;
    const fov = opticFov(sight, zoom), U = this.place(this.overMat, L, gun, vmCam, fov), C = U.uC.value; for (const o of [this.near, this.far, this.real, this.over]) { o.m.matrix.copy(_m); o.m.matrixWorld.copy(_m); }
    if (L.ret) for (const q of L.ret) this.texture(q[0], true);   // 三张都先下好, 变倍途中不缺
    this.open = C.z < -0.01 ? sstep(this.glass && !this.flat ? 0.1 : 0.55, 0.95, aim) : 0; const lens = this.glass && C.z < -0.01; U.uOpen.value = this.glass && !this.flat && this.open ? 1 : this.open; U.uPic.value = lens && !this.open ? 1 : 0; U.uLim.value = lens && this.open < 1 ? PUPIL / (1 - this.open ** 4) : 1e3;   // 快对正时才放开, 不然半路上有一小段全黑
   
    if (!this.open && !lens) return; const k = this.cam; this.aimAt(U, k, L, fov, gun, vmCam, cam); if (!this.open) return;
    const P = vmCam.projectionMatrix.elements, v = U.uView.value;
    const lx = (P[0] * C.x + P[8] * C.z) / -C.z, ly = (P[5] * C.y + P[9] * C.z) / -C.z, lr = L.r * 1.05 / -C.z;
    // 画面平面比镜片大一圈 (多数镜子只露出四成面积): 视口和投影都收到镜片外框, 框外的东西不提交。画出来的像素位置和不收时一样
    const w = P[0] * lr, h = P[5] * lr, sx = v.z / w, sy = v.w / h; this.view = [(lx - w + 1) / 2, (ly - h + 1) / 2, w, h];   // 视口 (像素比例 0..1, 左下原点)
    k.near = cam.near; k.far = cam.far; k.userData.sdcLens = h; k.updateProjectionMatrix(); const Q = k.projectionMatrix.elements; Q[0] *= sx; Q[5] *= sy; Q[8] = (lx - v.x) / w; Q[9] = (ly - v.y) / h; k.projectionMatrixInverse.copy(k.projectionMatrix).invert(); k.updateMatrixWorld(true);
  }
  // lenses: 枪上没在用的倍镜镜片 [{c, r, f, u, img, mask, fov}] (枪模系)
  setIdle(lenses, gun) {
    const L = lenses || [], S = this.idle.s; while (S.children.length < L.length) { const m = new THREE.Mesh(this.idleGeo, this.idleMat); m.matrixAutoUpdate = false; m.frustumCulled = false; S.add(m); } for (const l of L) if (l.ret) this.texture(l.ret[0][0], true); else this.texture(l.mark);   // 顺便把分划贴图先下好, 切过去时不闪
    this.idleN = gun ? L.length : 0; const sp = this.spec; if (!this.idleN) return;
    S.children.forEach((m, i) => {
      const l = L[i]; m.visible = i < L.length && !(sp && Math.hypot(l.c[0] - sp.c[0], l.c[1] - sp.c[1], l.c[2] - sp.c[2]) < .002); if (!m.visible) return;   // 刚换走、镜内画面还没收完的那只由 update 画
      const g = m.userData.glass ||= this.overMat.clone(), U = this.place(g, l, gun, this.vmc, l.fov ? l.fov[0] : 6); m.matrix.copy(_m); m.matrixWorld.copy(_m); m.userData.pic = this.glass && !!l.img && U.uC.value.z < -.01;
      if (m.userData.pic) { U.uPic.value = 1; U.uLim.value = PUPIL; U.uDark.value = sstep(.05, .3, this.ads);   // 正用着别的瞄具: 眼睛早就偏出这只镜子了, 全黑
        this.aimAt(U, _k, l, l.fov ? l.fov[0] : 6, gun, this.vmc, this.wc); }
    });
  }
  // 镜片里的画面从哪取: 画布 / 普通目标 → 手还没画上去, 把画面中间一块拷出来 (GPU 内部拷贝); 开着多重采样 → 拷不了, 用上一帧解析好的主画面 (按上一帧的镜头方向对准), 不打断这一遍渲染
  picture(r) {
    const list = this.idle.s.children.filter((m, i) => i < this.idleN && m.visible && m.userData.pic).map(m => m.userData.glass); if (this.spec && this.overMat.uniforms.uPic.value) list.push(this.overMat); if (!list.length) return;
    const ms = screen.active && screen.ms && screen.rt === screen.ms.rt, W = screen.active ? screen.w : r.domElement.width, H = screen.active ? screen.h : r.domElement.height; let tex, vp, all, x = 0, y = 0;
    if (ms) { tex = screen.targets.scene?.texture; vp = this.lastVP; all = this.lastWH; if (!vp) { for (const m of list) m.uniforms.uLim.value = 0, m.uniforms.uAll.value.set(0, 0); vp = _vp.copy(this.worldVP); all = [1, 1]; } }
    else {
      const n = Math.min(512, W, H);
      if (!this.shot || this.shot.image.width !== n || this.shotRT !== screen.active) {
        this.shot?.dispose();
        this.shotRT = screen.active;
        const t = this.shot = new THREE.FramebufferTexture(n, n);
        // 离屏主画面仍为 RGBA；仅无 alpha 的画布需要 RGB。RGBFormat
        // 单独使用会让 texStorage2D 收到无尺寸格式，必须显式选 RGB8。
        if (!screen.active && r.getContextAttributes()?.alpha === false) {
          t.format = THREE.RGBFormat;
          t.internalFormat = 'RGB8';
        }
        t.minFilter = t.magFilter = THREE.NearestFilter;
      }
      vp = this.worldVP; all = [W, H]; const c = _c4.set(0, 0, -1, 0).applyMatrix4(list[list.length - 1].uniforms.uDir.value).applyMatrix4(vp), at = (a, s) => Math.round(Math.min(s - n, Math.max(0, (c.w > 0 ? a / c.w * .5 + .5 : .5) * s - n / 2)));
      x = at(c.x, W); y = at(c.y, H); r.copyFramebufferToTexture(this.shot, _v2.set(x, y)); tex = this.shot;
    }
    for (const m of list) { const U = m.uniforms; U.uTex.value = tex; U.uDir.value.premultiply(vp); U.uAll.value.set(all[0], all[1]); U.uSize.value.set(ms ? all[0] : this.shot.image.width, ms ? all[1] : this.shot.image.height, x, y); }
  }
  // 设置里关掉「镜内放大」(flat): 不单独画镜里那一遍, 整个画面一起放大。就是把镜内相机的画面往外延伸到全屏, 镜片里看到的、分划指的地方和画中画一模一样
  wide(cam) {
    const W = this.wideCam ||= new THREE.PerspectiveCamera(), v = this.view, e = this.open, P = cam.projectionMatrix.elements, Q = this.cam.projectionMatrix.elements, mix = (a, b) => Math.exp(Math.log(a) * (1 - e) + Math.log(b) * e);
    W.position.copy(cam.position); W.quaternion.copy(cam.quaternion).slerp(this.cam.quaternion, e); W.near = cam.near; W.far = cam.far; W.aspect = cam.aspect;
    const M = W.projectionMatrix.copy(cam.projectionMatrix).elements; M[0] = mix(P[0], Q[0] * v[2]); M[5] = mix(P[5], Q[5] * v[3]); M[8] = P[8] + (Q[8] * v[2] - 2 * v[0] - v[2] + 1) * e; M[9] = P[9] + (Q[9] * v[3] - 2 * v[1] - v[3] + 1) * e;
    W.fov = 2 * Math.atan(1 / M[5]) * 180 / Math.PI; W.projectionMatrixInverse.copy(W.projectionMatrix).invert(); W.updateMatrixWorld(true); return W;
  }
  // 视口落在整像素上 (引擎会四舍五入, 不对齐的话镜内画面和分划差不到半个像素), 投影跟着换算
  snap(W, H) {
    const v = this.view, Q = this.cam.projectionMatrix.elements, x = Math.floor(v[0] * W), y = Math.floor(v[1] * H), w = Math.ceil((v[0] + v[2]) * W) - x, h = Math.ceil((v[1] + v[3]) * H) - y, n = [x / W, y / H, w / W, h / H];
    const kx = v[2] / n[2], ky = v[3] / n[3]; Q[0] *= kx; Q[5] *= ky; Q[8] = Q[8] * kx - (2 * v[0] + v[2] - 2 * n[0] - n[2]) / n[2]; Q[9] = Q[9] * ky - (2 * v[1] + v[3] - 2 * n[1] - n[3]) / n[3]; this.view = n; this.cam.projectionMatrixInverse.copy(this.cam.projectionMatrix).invert();
  }
  // 主世界: draw(camera) 画一遍世界。没开镜时直接画
  world(r, scene, cam, vmCam, sky, draw) {
    if (this.glass) { const n = this.worldWH || []; if (this.worldVP) { (this.lastVP ||= new THREE.Matrix4()).copy(this.worldVP); this.lastWH = n; } cam.updateMatrixWorld(); (this.worldVP ||= new THREE.Matrix4()).multiplyMatrices(cam.projectionMatrix, _g.copy(cam.matrixWorld).invert()); this.worldWH = screen.active ? [screen.w, screen.h] : [1, 1]; } else this.worldVP = this.lastVP = null;
    if (!this.open) { draw(cam, false); return; } if (this.flat) { draw(this.wide(cam), false); return; }
    const S = r.getSize(_sz), bg = scene.background, ac = r.autoClear, sh = r.shadowMap.autoUpdate, box = (a) => [a[0] * S.x, a[1] * S.y, a[2] * S.x, a[3] * S.y];
    this.snap(screen.active ? screen.w : r.domElement.width, screen.active ? screen.h : r.domElement.height);
    const skies = []; sky?.traverse?.(o => { if (o.material && !o.material.depthTest) { skies.push(o.material); } });
    try {
      r.setClearColor(bg?.isColor ? bg : _b.set(0)); r.autoClear = false; r.clear(); scene.background = null;
      r.setViewport(...box(this.view)); r.setScissor(...box(this.view)); r.setScissorTest(true); r.sdcLens = true; try { draw(this.cam, true); } finally { r.sdcLens = false; }
      r.setScissorTest(false); r.setViewport(0, 0, S.x, S.y);
      r.clearDepth(); r.render(this.near.s, vmCam);
      for (const m of skies) m.depthTest = true;   // 天空本来不测深度, 会盖掉镜片里的画面
      r.shadowMap.autoUpdate = false; scene.matrixWorldAutoUpdate = false; draw(cam, false);   // 两遍之间没有东西动过, 矩阵不用再算
    } finally { scene.matrixWorldAutoUpdate = true; for (const m of skies) m.depthTest = false; r.setScissorTest(false); r.setViewport(0, 0, S.x, S.y); scene.background = bg; r.autoClear = ac; r.shadowMap.autoUpdate = sh; }
  }
  // 手和枪: 前面写镜片深度, 后面叠分划 / 黑边 (没开镜时镜片是黑的 = EFT 的 BackLens)
  before(r, vmCam) { if (this.glass) this.picture(r); if (this.spec && this.open && !this.flat) r.render(this.far.s, vmCam); if (this.spec) r.render(this.real.s, vmCam); if (this.idleN) r.render(this.idle.s, vmCam); }   // 先写正在用的那只的深度: 不然装在它前面的另一只倍镜会在镜里画出一个黑圆
  after(r, vmCam) {
    this.overMat.uniforms.uPart.value = this.split && this.open === 1 ? 1 : 0; const I = this.glass && this.idleN ? this.idle.s.children.filter((m, i) => i < this.idleN && m.visible && m.userData.pic) : [];
    if (I.length) { const off = this.idle.s.children.filter(m => m.visible && !I.includes(m)); for (const m of off) m.visible = false; for (const m of I) m.material = m.userData.glass; r.render(this.idle.s, vmCam); for (const m of I) m.material = this.idleMat; for (const m of off) m.visible = true; }
    if (this.spec) r.render(this.over.s, vmCam);
  }
  // 开着超分 (split) 时: 放大完以后按画布原生分辨率单独画分划, 细线和数字不糊。只在完全开镜时用, 这时镜片前面没有别的东西挡
  mark(r, vmCam) {
    if (!this.spec || !this.split || this.open !== 1) return; const ac = r.autoClear; r.autoClear = false; this.overMat.uniforms.uPart.value = 2;
    r.clearDepth(); r.render(this.over.s, vmCam); r.autoClear = ac; this.overMat.uniforms.uPart.value = 0;
  }
}

// 红点 / 全息准星 (CW FX/Collimator): 贴图盖住镜片平面上 span 米, 随眼睛平移 (准星在无穷远), 加色 × _Color / 1.3
export function collimatorMaterial(tex, m) {
  const mat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
    uniforms: { uMark: { value: tex }, uCol: { value: new THREE.Color().setRGB(...(m.color || [1, 0.07, 0.07])) }, uSpan: { value: m.span || 0.013333 }, uScale: { value: m.markScale || 1 }, uLens: { value: new THREE.Vector3() }, uRight: { value: new THREE.Vector3(0, 0, 1) }, uUp: { value: new THREE.Vector3(0, 1, 0) } },   // uRight / uUp: 瞄具自己的右 / 上 (枪模系; 侧装、斜装的件不同)
    vertexShader: `#include <skinning_pars_vertex>
      varying vec3 vP; varying vec3 vX, vY, vC; uniform vec3 uLens, uRight, uUp;
      void main(){
        #include <skinbase_vertex>
        #include <begin_vertex>
        #include <skinning_vertex>
        #include <project_vertex>
        vP = mvPosition.xyz; vX = mat3(modelViewMatrix) * uRight; vY = mat3(modelViewMatrix) * uUp; vC = (modelViewMatrix * vec4(uLens, 1.)).xyz; }`,
    fragmentShader: `varying vec3 vP, vX, vY, vC; uniform sampler2D uMark; uniform vec3 uCol; uniform float uSpan, uScale;
      void main(){ vec3 d = uScale == 1. ? vP : (vP - vC) / uScale + vC; vec2 uv = .5 + vec2(dot(d, normalize(vX)), dot(d, normalize(vY))) / uSpan;
        if (any(lessThan(uv, vec2(0.))) || any(greaterThan(uv, vec2(1.)))) discard;
        gl_FragColor = vec4(uCol / 1.3 * texture2D(uMark, uv).a, 1.);
        #include <colorspace_fragment>
      }` });
  return mat;
}
