// searchhands.js - 打开背包 / 搜东西时第一人称的手。战局运行时由主循环推进，设置暂停时才使用静态底图。
// 离线端 (每把枪的手部控制器 + additional_hands):
//   打开背包 OPEN INVENTORY = <枪>_hands_out (左手离开枪, 右手单手端着、枪侧过 19°) → IN INVENTORY = hands_off (= hands_out 末帧, 停住) → 关 = hands_in
//   左手动作 L ACTIONS START 的枪姿和它只差 4 厘米; 左手另外播 hand_search (5.97 秒, 片段自带循环和首尾融合)
// 所以: 搜索进度在走 → 左手一直循环翻; 搜完 / 暂停 / 关界面 → 0.17 秒收回。在不在搜 = searchsound.js 正在放声音的那个包, 手和声音一定同步。
// 设置暂停时: 拍一张底图 (不带手)，之后只画「底图 + 手和枪」，手不动就不画。普通开包不会走这条支路。
import * as THREE from '../lib/three.module.js';
import { FPAnimator, FPRig } from './fpanim.js';
import { MOBILE } from './settings.js';

export const FRAME = 1000 / 30, SHOT_SCALE = MOBILE ? .5 : 1;   // 界面背后最多 30 帧; 手机上底图半分辨率 (反正隔着 11 像素的模糊)
export const REACH = .35;                                     // 伸手多久以后开界面
const BARE = 'eft/molot_aps_9x18pm';                          // 空手 / 没有原版动作的枪: 借这一族的左臂姿势, 右臂和枪藏到画面外
const OUT = ['hands_out', 'hands_out_new', 'hands_out_pg', 'hands_out_pg1'], IN = ['hands_in', 'hands_in_new', 'hands_in_pg', 'hands_in_pg1'], first = (d, L) => L.find(n => d.clips[n]);

// 世界停住时的底图: 画布是不带透明通道的, 用 blit 拷
class Backdrop {
  capture(R) {
    const r = R.renderer, gl = r.getContext(), st = r.state, W = r.domElement.width, H = r.domElement.height, w = Math.max(2, Math.round(W * SHOT_SCALE)), h = Math.max(2, Math.round(H * SHOT_SCALE));
    if (!this.rt || this.rt.width !== w || this.rt.height !== h) { this.rt?.dispose(); this.rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false }); r.initRenderTarget(this.rt); }
    R.hideView = true; try { R.renderFrame(); } finally { R.hideView = false; }
    r.setRenderTarget(null); st.setScissorTest(false); st.bindFramebuffer(gl.READ_FRAMEBUFFER, null); st.bindFramebuffer(gl.DRAW_FRAMEBUFFER, r.properties.get(this.rt).__webglFramebuffer);
    gl.blitFramebuffer(0, 0, W, H, 0, 0, w, h, gl.COLOR_BUFFER_BIT, SHOT_SCALE === 1 ? gl.NEAREST : gl.LINEAR); st.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null); this.W = W; this.H = H;
  }
  draw(r) {
    if (!this.quad) {
      this.mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, toneMapped: false, uniforms: { t: { value: null } }, vertexShader: 'in vec3 position; out vec2 u; void main(){ u = position.xy * .5 + .5; gl_Position = vec4(position.xy, 0., 1.); }',
        fragmentShader: 'precision highp float; uniform sampler2D t; in vec2 u; out vec4 c; void main(){ c = vec4(texture(t, u).rgb, 1.); }' });
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3)); this.quad = new THREE.Mesh(g, this.mat); this.quad.frustumCulled = false; this.scene = new THREE.Scene(); this.scene.add(this.quad); this.cam = new THREE.Camera();
    }
    this.mat.uniforms.t.value = this.rt.texture; const ac = r.autoClear, sh = r.shadowMap.autoUpdate; r.autoClear = true; r.shadowMap.autoUpdate = false; r.setRenderTarget(null); r.render(this.scene, this.cam); r.autoClear = ac; r.shadowMap.autoUpdate = sh;
  }
  stale(r) { return !this.rt || this.W !== r.domElement.width || this.H !== r.domElement.height; }
  dispose() { this.rt?.dispose(); this.rt = null; if (this.quad) { this.quad.geometry.dispose(); this.mat.dispose(); this.quad = null; } }
}

export class SearchHands {
  constructor(R) { this.R = R; this.shot = new Backdrop(); this.on = false; this.ui = false; this.fpa = null; this.act = null; this.last = 0; this.drawn = 0; }
  // 左手离开枪: held = 直接停在末帧 (界面开着时换了枪)
  hold(held = false) {
    const A = this.R.fpa; this.fpa = A; this.act = null; if (!A) return false;
    const n = first(A.data, OUT); if (!n || A.anim.act && !A.anim.act.soft) return true;   // 换弹做到一半: 不打断, 左手照样叠上去
    const dur = A.anim.dur(n); A.anim.action([{ name: n, at: held ? dur : 0, until: 1e9, fade: held ? 0 : .05 }]); this.act = A.anim.act; this.dur = dur; return true;
  }
  // 按下交互键: 手先伸出去, REACH 秒后开界面。返回 false = 没有手可以动 (数据还没下完), 直接开界面
  reach(cover=false) { const R = this.R; if (!R.hands?.has('hand_search') || !this.start()) return false; if(!cover||!R.hands.play('hand_cover_open'))R.hands.play('hand_search', { loop: true }); return true; }
  start() { this.on = true; if (!this.R.fpa) this.borrow(); return this.hold(); }
  // 界面打开；世界与动作继续由战局主循环推进
  open() { this.ui = true; this.last = 0; this.grace = REACH + .25; if (!this.on) this.start(); this.dirty = true; }
  get searching() { const R = this.R; return !!R.rummage?.search || this.grace > 0 && !!R.searching && !R.searching.done; }
  // 背包开着、战局照常跑: 主循环在更新手之前调一次, 只管左手该翻还是该收、枪该不该端在一边; 动画本身由 raid.updateViewmodel 推进
  live(dt) {
    if (!this.ui) return; const R = this.R, H = R.hands; this.grace -= dt; if (!R.fpa && !this.bareRef) this.borrow();
    if (R.fpa !== this.fpa) this.hold(true); else if (this.fpa && !this.act && !this.fpa.anim.act && !R.weapon?.reloading && !R.switching) this.hold();   // 界面里换了枪 / 开背包时在换弹, 现在换完了
    // 箱盖在动时先播掀盖。搜刮计时和声音照旧，片段结束后再翻，不重复掀盖。
    if (H && H.playing!=='hand_cover_open') { if (this.searching) { if (H.playing !== 'hand_search') H.play('hand_search', { loop: true }); } else if (H.playing === 'hand_search') H.stop(); }
  }
  // 整局暂停 (设置界面盖在上面) 时由主循环每帧调一次
  frame(now) {
    if (!this.ui) return; if (!this.last) this.last = now - FRAME; if (now - this.last < FRAME - 1.5) return;
    const R = this.R, H = R.hands, dt = Math.min(.1, (now - this.last) / 1000); this.last = now; this.grace -= dt;
    if (!R.fpa && !this.bareRef) this.borrow(); if (R.fpa !== this.fpa) { this.hold(true); this.dirty = true; }   // 界面里换了枪
    if (H) { if (this.searching) { if (H.playing !== 'hand_search') H.play('hand_search', { loop: true }); } else if (H.playing) H.stop(); }
    const A = this.fpa, moving = !!H?.busy || this.dirty || !!A && (A.anim.tracks.length > 1 || this.act && A.anim.act === this.act && this.act.track.t < this.dur + .1 || !!A.anim.act && A.anim.act !== this.act && !R.weapon?.reloading);
    if (!moving && !this.shot.stale(R.renderer)) return;
    this.dirty = false; if (R.camQ0) R.camera.quaternion.copy(R.camQ0); const frozen = !!R.weapon?.reloading && !!A?.anim.act && A.anim.act !== this.act; if (frozen) H?.advance(dt); R.updateViewmodel(frozen ? 0 : dt);   // 换弹做到一半: 枪停在那里, 只有左手在动
    if (this.shot.stale(R.renderer)) this.shot.capture(R);
    this.shot.draw(R.renderer); R.drawView(R.renderer); this.drawn++;
  }
  // 界面关了 / 伸手被打断: 左手收回, 重新握住枪。开火、开镜、冲刺会直接打断这段 (离线端要等它做完, 这里不让人干等)
  close() {
    if (!this.on && !this.ui && !this.bareRef) return;
    const R = this.R, A = this.fpa; R.hands?.stop(); this.shot.dispose(); if (this.ui && R.camQ0) R.camera.quaternion.copy(R.camQ0); this.on = this.ui = false; this.fpa = null;
    if (this.bareRef) return this.giveBack();
    if (A && A === R.fpa && this.act && A.anim.act === this.act) { const n = first(A.data, IN); if (n) A.anim.action([{ name: n, fade: .04 }], { cancel: true, exit: .1 }); else A.anim.stopAction(.25); } this.act = null;
  }
  // ---- 空手 / 程序化手臂的枪 ----
  borrow() {
    const R = this.R; if (!R.fp || !R.fpLib || this.loading) return; const d = R.fpLib.peek(BARE);
    if (!d) { this.loading = true; R.fpLib.get(BARE).catch(() => {}).finally(() => { this.loading = false; }); return; }
    const fpa = { data: d, motion: BARE, bare: true, anim: new FPAnimator(d), rig: new FPRig(R.fp, d), right: d.bones.map((b, i) => /^Base_HumanR|^weapon$|^fireport$|^mod_|^aim_camera$/.test(b) ? i : -1).filter(i => i >= 0) };
    this.bareRef = R.fpa = fpa; R.bareHands = { def: {}, item: {}, melee: true, reloading: 0, loaded: 0, kind: () => 'pistol' };
  }
  giveBack() { const R = this.R, B = this.bareRef; this.bareRef = null; R.bareHands = null; this.act = null; if (R.fpa !== B) return; B.rig.reset(); R.fpa = null; R.fpGun.visible = false; R.vmGun.visible = true; if (!R.weapon) R.vm.visible = R.fp.root.visible = false; }
}
// 借来的姿势里右臂和枪挪到画面外 (raid.updateFPA)
export function hideRight(A) { const P = A.anim.P; for (const i of A.right) { P[i * 3 + 1] -= .9; P[i * 3] -= .4; } }
