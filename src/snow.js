// 破冰船室外风雪。只提交一批四边形，粒子在世界空间随风漂，转身时不会跟着屏幕转。
import * as THREE from '../lib/three.module.js';
import { MOBILE } from './platform.js';
import { SHIP_KEY } from './shipNight.js';

const UP = {x:0, y:1, z:0};
const vertexShader = `
  attribute vec4 seed;
  uniform float seconds;
  uniform vec3 shipKey;
  uniform float minRadius;
  varying vec2 uvSnow;
  varying vec4 snowColor;
  varying vec2 shape;
  #ifdef SHIP_LIGHTS
    // 借用 LampBricks 的只读索引与亮度，沿用其分块格式。只在顶点取样。
    uniform highp sampler3D sdcBrickIx, sdcBricks;
    uniform vec3 sdcBrO, sdcBrN, sdcBrT, sdcBrK;
    vec3 lamps(vec3 wp) {
      vec3 p=((wp-sdcBrO)*sdcBrK.x).xzy;
      if(any(lessThan(p,vec3(0.)))||any(greaterThanEqual(p,sdcBrN)))return vec3(0.);
      vec4 e=floor(textureLod(sdcBrickIx,(floor(p)+.5)/sdcBrN,0.)*255.+.5);
      if(e.a>27.5 || (e.a>3.5 && e.a<23.5))return vec3(0.);
      float m=mod(e.a,4.);
      vec3 local=fract(p*exp2(-vec3(ceil(m*.5),ceil(m*.5),max(m-1.,0.))));
      vec3 light=textureLod(sdcBricks,(e.xyz*8.+.5+local*7.)/sdcBrT,0.).rgb;
      return min(vec3(1.),light*light*sdcBrK.y*2.);
    }
  #endif
  void main() {
    // 速度与初始位置相互独立，避免一段时间后整片雪聚成平行条纹。
    vec3 rnd=fract(seed.w*vec3(42.83,127.17,503.31));
    float farLayer=step(.66,rnd.z);
    vec3 box=mix(vec3(19.,15.,19.),vec3(34.,21.,34.),farLayer);
    float t = seconds, phase = 6.2831853 * rnd.x;
    // level704 Outdoor_IceBreaker_VFX，主风朝 -Z。周期结束时位移正好为整盒，避免粒子整批跳动。
    float wind = floor((1.8+2.1*rnd.x)*240./box.z)*box.z/240.;
    float fall = floor((.52+1.2*rnd.y)*240./box.y)*box.y/240.;
    float wave = phase + t * (6.2831853 / 240.) * (25. + floor(37. * rnd.y));
    float gust = t * (6.2831853 / 240.) * 27.;
    vec3 p = seed.xyz * box + vec3(.57*sin(wave)+.91*sin(gust), -fall*t+.30*cos(wave), -wind*t+.66*cos(gust));
    vec3 rel = mod(p - cameraPosition, box) - box * .5;
    float d = length(rel);
    vec3 view = mat3(viewMatrix) * rel;
    // 先剔除不会落在屏幕上的实例，再取灯光图集。边缘留出近景拖影的余量。
    vec2 proj=vec2(projectionMatrix[0][0],projectionMatrix[1][1]);
    if (view.z>=0. || d<=.68 || d>=.495*box.z ||
        any(greaterThan((abs(view.xy)-.12)*proj,vec2(-view.z)))) {
      gl_Position=vec4(2.,2.,2.,1.);
      return;
    }
    vec2 drift = (mat3(viewMatrix) * vec3(.68*cos(wave)+.65*cos(gust),-fall-.4*sin(wave),-wind-.46*sin(gust))).xy;
    vec2 q = position.xy;
    float focus = smoothstep(1.,3.8,d);
    float size = seed.w * seed.w;
    float radius = .006+.020*size+minRadius*d+.017*(1.-focus);
    float lens = clamp(1.15/projectionMatrix[1][1],.25,1.);
    view.xy += (q * radius + drift * dot(drift, q) * (.002+.0016*rnd.y))*lens;
    float twist=wave*2.;
    uvSnow=mat2(cos(twist),sin(twist),-sin(twist),cos(twist))*q;
    shape=vec2(focus,rnd.x);
    vec3 light=vec3(0.);
    #ifdef SHIP_LIGHTS
      light=lamps(cameraPosition+rel);
    #endif
    float rim=pow(max(0.,dot(rel/d,shipKey)),6.);
    float fade=(1.-smoothstep(.31,.495,d/box.z))*(1.-smoothstep(.34,.49,abs(rel.y)/box.y));
    float a=(.4+.53*seed.w)*smoothstep(.68,1.9,d)*fade*(.51+.49*focus);
    float lit=dot(light,vec3(.3,.59,.11));
    snowColor=vec4(min(vec3(1.),vec3(.696,.803,.94)+light*.44+rim*.24),
      min(.94,a*(.81+.64*lit+.31*rim)*(.82+.18*cos(wave*2.))*(1.-farLayer*.21)));
    gl_Position = projectionMatrix * vec4(view, 1.);
  }`;
const fragmentShader = `
  varying vec2 uvSnow;
  varying vec2 shape;
  varying vec4 snowColor;
  uniform float outside;
  void main() {
    vec2 p=uvSnow;
    p.y*=1.+shape.x*shape.y*.58;
    float r=dot(p,p);
    float chipped=abs(p.x*(p.x*p.x-3.*p.y*p.y));
    float body=1.-smoothstep(.02,.98,r+shape.x*chipped*.72);
    float a=outside*snowColor.a*body;
    if (a < .006) discard;
    gl_FragColor = vec4(snowColor.rgb, a);
  }`;

export class Snow {
  constructor(tod) {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1,-1,0, 1,-1,0, -1,1,0, 1,1,0], 3));
    g.setIndex([0,1,2, 2,1,3]);
    g.instanceCount = MOBILE ? 2100 : 3400;
    const seeds = new Uint16Array(g.instanceCount * 4);
    // 独立序列，不改变物资与人机的随机数序列。
    let state = 14704;
    for (let i=0; i<seeds.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      seeds[i] = state >>> 16;
    }
    g.setAttribute('seed', new THREE.InstancedBufferAttribute(seeds, 4, true));
    // 触屏低档的内部渲染高度可低至 288，远景小于一个像素会不断闪灭。
    this.uniforms = { seconds:{value:0}, outside:{value:0}, shipKey:{value:new THREE.Vector3(...SHIP_KEY)},
      minRadius:{value:MOBILE ? .0046 : .00195} };
    const field=tod?.indoor?.uniforms;
    const lit=!!field?.sdcBrickIx;
    if(lit)for(const k of ['sdcBrickIx','sdcBricks','sdcBrO','sdcBrN','sdcBrT','sdcBrK'])this.uniforms[k]=field[k];
    const mesh = this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms:this.uniforms, defines:lit ? {SHIP_LIGHTS:1} : {}, vertexShader, fragmentShader, transparent:true, depthWrite:false, toneMapped:false
    }));
    mesh.name = 'icebreaker-snow';
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = 50;
    this.next = 0;
    this.probe = new THREE.Vector3();
  }
  update(dt, eye, cover) {
    if ((this.next -= dt) <= 0) {
      // 甲板上方有缆线、栏杆等细件，取相邻三点多数，避免穿过一根线时雪全停。
      let roof = 0;
      if (cover) for (let i=-1; i<=1; i++) {
        const p = this.probe.set(eye.x + .46*i, eye.y, eye.z + .29*i);
        if (cover.distance(p, UP, 18) < 18) roof++;
      }
      this.target = roof >= 2 ? 0 : 1;
      this.next = .15;
    }
    const {seconds, outside} = this.uniforms;
    seconds.value = (seconds.value + dt) % 240;
    outside.value += (this.target - outside.value) * Math.min(1, dt * 10);
    this.mesh.visible = outside.value > .018;
  }
  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
