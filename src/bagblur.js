// bagblur.js - 开着背包时战局照常跑, 背后的画面要一直更新。以前靠 CSS 的 backdrop-filter 模糊: 画面停着时只算一次, 一动起来系统每帧都要对全屏重算, 平板吃不消。
// 改成在画布里自己糊: 画完一帧后逐级缩小一半 (每级 = 2×2 平均), 再用 9 点帐篷滤镜放大盖回去。和离线端一样是「缩小再放大」(analysis/bag_swap/REPORT.md), 整套约等于半次全屏贴图。
//   整局只建一次 (开局第一帧先画一遍把着色器编好), 关背包不销毁: 以前每次开箱子都现场编着色器, iPad 上那一帧 60 – 300 毫秒
import * as THREE from '../lib/three.module.js';
export class BagBlur {
  draw(r) {
    const gl = r.getContext(), st = r.state, W = r.domElement.width, H = r.domElement.height;
    if (this.seen !== W + '/' + H + '/' + innerWidth) { this.seen = W + '/' + H + '/' + innerWidth; this.want = W / Math.max(1, r.domElement.clientWidth || W) > 1.4 ? 4 : 3; }   // 高分屏多缩一级, 糊的程度看着一样。尺寸变了才量: 界面开着时 DOM 一直在变, 每帧读 clientWidth 会逼浏览器当场排一次版
    const n = this.want;
    if (this.W !== W || this.H !== H || this.n !== n) { this.dispose(); this.W = W; this.H = H; this.n = n; this.L = Array.from({ length: n }, (_, i) => { const t = new THREE.WebGLRenderTarget(Math.max(1, W >> i + 1), Math.max(1, H >> i + 1), { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false }); r.initRenderTarget(t); return t; }); }
    const fb = t => r.properties.get(t).__webglFramebuffer; r.setRenderTarget(null); st.setScissorTest(false); let src = null, w = W, h = H;
    for (const t of this.L) { st.bindFramebuffer(gl.READ_FRAMEBUFFER, src); st.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fb(t)); gl.blitFramebuffer(0, 0, w, h, 0, 0, t.width, t.height, gl.COLOR_BUFFER_BIT, gl.LINEAR); src = fb(t); w = t.width; h = t.height; }
    st.bindFramebuffer(gl.READ_FRAMEBUFFER, null); st.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    if (!this.quad) {
      this.mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, toneMapped: false, uniforms: { t: { value: null }, s: { value: new THREE.Vector2() } }, vertexShader: 'in vec3 position; out vec2 u; void main(){ u = position.xy * .5 + .5; gl_Position = vec4(position.xy, 0., 1.); }',
        fragmentShader: 'precision highp float; uniform sampler2D t; uniform vec2 s; in vec2 u; out vec4 c; void main(){ vec3 a = texture(t, u).rgb * 4.; a += (texture(t, u + vec2(s.x, 0.)).rgb + texture(t, u - vec2(s.x, 0.)).rgb + texture(t, u + vec2(0., s.y)).rgb + texture(t, u - vec2(0., s.y)).rgb) * 2.; a += texture(t, u + s).rgb + texture(t, u - s).rgb + texture(t, u + vec2(s.x, -s.y)).rgb + texture(t, u + vec2(-s.x, s.y)).rgb; c = vec4(a / 16., 1.); }' });
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3)); this.quad = new THREE.Mesh(g, this.mat); this.quad.frustumCulled = false; this.scene = new THREE.Scene(); this.scene.add(this.quad); this.cam = new THREE.Camera();
    }
    const last = this.L.at(-1), ac = r.autoClear, sh = r.shadowMap.autoUpdate; this.mat.uniforms.t.value = last.texture; this.mat.uniforms.s.value.set(1 / last.width, 1 / last.height); r.autoClear = false; r.shadowMap.autoUpdate = false; r.render(this.scene, this.cam); r.autoClear = ac; r.shadowMap.autoUpdate = sh;
  }
  dispose() { this.L?.forEach(t => t.dispose()); this.L = null; this.W = 0; if (this.quad) { this.quad.geometry.dispose(); this.mat.dispose(); this.quad = null; } }
}
