// rain.js - 雨: 跟着镜头走的一盒雨丝, 一次绘制 (位置在顶点着色器里算, 每帧只改几个数)。头顶有东西挡着就淡掉
import * as THREE from '../lib/three.module.js';
import { MOBILE } from './platform.js';
const BOX = [13, 9, 13];
export class Rain {
  // k = 0–1 (小雨 … 倾盆大雨)
  constructor(k) {
    this.k = k; this.cover = 1; this.next = 0; const n = Math.round((MOBILE ? 1500 : 2600) * (.35 + k * .65)), g = new THREE.InstancedBufferGeometry(), s = new Float32Array(n * 4); for (let i = 0; i < s.length; i++) s[i] = Math.random();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0]), 3)); g.setIndex([0, 1, 2, 2, 1, 3]); g.setAttribute('seed', new THREE.InstancedBufferAttribute(s, 4)); g.instanceCount = n;
    this.u = { uT: { value: 0 }, uEye: { value: new THREE.Vector3() }, uA: { value: 0 }, uC: { value: new THREE.Color(.7, .74, .78) }, uK: { value: k } };
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: this.u, transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, vertexShader: `attribute vec4 seed; uniform float uT, uK; uniform vec3 uEye; varying float vA; varying vec2 vQ;
      const vec3 B = vec3(${BOX.map(v => v.toFixed(1)).join(', ')});
      void main(){ float sp = 8.5 + seed.w * 3.; vec3 p = seed.xyz * B; p.y -= uT * sp; p.x += uT * .8; p = mod(p - uEye, B) - B * .5; p.y += 2.; p += uEye;
        vec3 v = vec3(.8 / sp, -1., 0.), toEye = uEye - p; float d = length(toEye); vec3 side = normalize(cross(v, toEye)); float w = .0034 * max(1., d * .5), len = .34 + uK * .4;
        p += side * position.x * w - v * position.y * len; vQ = position.xy; vA = smoothstep(.5, 1.6, d) * (1. - smoothstep(4.5, 6.6, d)); gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }`,
      fragmentShader: 'uniform float uA; uniform vec3 uC; varying float vA; varying vec2 vQ; void main(){ float a = uA * vA * (1. - abs(vQ.x)) * sin(vQ.y * 3.1416); if (a < .004) discard; gl_FragColor = vec4(uC, a); }' }));
    this.mesh.name = 'rain'; this.mesh.frustumCulled = false; this.mesh.renderOrder = 50; this.mesh.matrixAutoUpdate = false;
  }
  // eye = 镜头, roof(eye) = 头顶有没有遮挡, light = 天色亮度 0–1
  update(dt, eye, roof, light = 1) {
    if ((this.next -= dt) <= 0) { this.next = .35; this.want = roof(eye) ? 0 : 1; } this.cover += ((this.want ?? 1) - this.cover) * Math.min(1, dt * 4); const u = this.u; u.uT.value = (u.uT.value + dt) % 1000; u.uEye.value.copy(eye); u.uA.value = (.42 + this.k * .3) * this.cover; u.uC.value.setRGB(.9 * light, .94 * light, .98 * light); this.mesh.visible = this.cover > .02;
  }
  dispose() { this.mesh.parent?.remove(this.mesh); this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
}
