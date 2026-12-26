// 迷宫局内反馈。屏幕边界来自当前地图实例，污染层和喷口由同一组伤害盒驱动。
// 颜色、污斑和碎裂纹理为本地画法，不消耗任务、伤害或战利品的随机数。
import * as T from '../lib/three.module.js';

const point = new T.Vector3();
const vertexShader = `
  varying vec2 vUv;
  void main(){
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
  }`;
const brokenFragment = `
  varying vec2 vUv;
  uniform vec2 impact;
  uniform float flash;
  void main(){
    vec2 p = (vUv - impact) * vec2(1.7,1.);
    float d = length(p);
    float a = atan(p.y,p.x);
    float wav = .26 * sin(d*39. + a*7.) + .2 * sin(d*98. - a*12.);
    float rays = abs(sin(a*6. + .82*sin(a*5.) + wav)) * d;
    float crack = 1.-smoothstep(.001,.003+fwidth(d)*2.,rays);
    float rings = abs(sin(32.*d+sin(a*4.)+.5*wav));
    float web = (1.-smoothstep(.04,.12,rings))*(1.-smoothstep(.12,.27,d));
    float stripe=1.-smoothstep(.001,.004,abs(p.x));
    vec3 glass = mix(vec3(.009,.014,.021),vec3(.044,.062,.074),vUv.y);
    glass += vec3(.24,.32,.35) * (crack+.6*web)*(1.-smoothstep(.16,.85,d));
    glass += vec3(.35,.56,.42)*stripe*(.1+flash);
    glass += vec3(.9,.93,1.)*flash*(.15+exp(-12.*d));
    gl_FragColor = vec4(glass,1.);
  }`;

// 这些屏幕均为局部 XZ 平面的矩形，朝向负 Y。角度、尺寸各异，不能共用世界包围盒。
export class MonitorWall {
  constructor(world) {
    this.screens = [];
    this.group = world.group;
    this.recent = [];
    for (const mesh of world.meshes || []) {
      if (!/^(?:Labyrinth_)?camera_screen_\d+_LOD0(?:_m)?$/.test(mesh.md?.name)) continue;
      const b = mesh.md.bbox;
      if (!b || !mesh.mats) continue;
      for (let k = 0; k < mesh.n; k++) {
        const m = new T.Matrix4().fromArray(mesh.mats, 16 * k);
        const center = new T.Vector3((b[0]+b[3])*.5, (b[1]+b[4])*.5, (b[2]+b[5])*.5).applyMatrix4(m);
        const u = new T.Vector3().setFromMatrixColumn(m, 0), v = new T.Vector3().setFromMatrixColumn(m, 2);
        const width = (b[3]-b[0])*u.length(), height = (b[5]-b[2])*v.length();
        if (!(width > 0 && height > 0)) continue;
        const normal = new T.Vector3().crossVectors(u.normalize(),v.normalize()).normalize();
        this.screens.push({ center, u, v, normal, width, height, broken: false });
      }
    }
  }

  // 只检查弹道已经确认的首次实体碰撞点，墙后的延长线、背板、外框不触发。
  strike(hit) {
    if (!hit?.blocked || !hit.point || !hit.dir) return false;
    for (const s of this.screens) {
      if (s.broken || s.normal.dot(hit.dir) >= 0) continue;
      point.subVectors(hit.point, s.center);
      // 立面实测误差 < 0.01 mm，斜放小屏 0.152 mm，给单精度碰撞留 1 mm。
      if (Math.abs(point.dot(s.normal)) > .001) continue;
      const x = point.dot(s.u)/s.width + .5, y = point.dot(s.v)/s.height + .5;
      if (x < 0 || x > 1 || y < 0 || y > 1) continue;
      if (!s.overlay) {
        this.panel ??= new T.PlaneGeometry();
        const material = new T.ShaderMaterial({ vertexShader, fragmentShader: brokenFragment,
          uniforms: { impact: { value: new T.Vector2() }, flash: { value: 0 } }, toneMapped: false });
        const obj = s.overlay = new T.Mesh(this.panel, material);
        obj.name = 'laby-broken-screen';
        obj.matrixAutoUpdate = false;
        obj.matrix.makeBasis(s.u,s.v,s.normal).scale(new T.Vector3(s.width,s.height,1))
          .setPosition(point.copy(s.center).addScaledVector(s.normal,.0015));
        obj.matrixWorldNeedsUpdate = true;
        this.group.add(obj);
      }
      s.broken = s.overlay.visible = true;
      const uniforms = s.overlay.material.uniforms;
      uniforms.impact.value.set(x,y);
      uniforms.flash.value = 1;
      this.recent.push(uniforms.flash);
      return true;
    }
    return false;
  }

  update(dt) {
    for (let i = this.recent.length-1; i >= 0; i--) {
      const u = this.recent[i];
      u.value = Math.max(0, u.value - dt*5);
      if (!u.value) this.recent.splice(i,1);
    }
  }

  reset() {
    this.recent.length = 0;
    for (const s of this.screens) {
      s.broken = false;
      if (s.overlay) s.overlay.visible = false;
    }
  }
}

// 两个水面都保留原来的法线和反射。污染层在水面局部坐标系中跟着水位走。
// 分区按地面的两根半轴投影。伤害判断仍由 Labyrinth.scan 负责并计入玩家碰撞半径。
export function hazardFootprint(zone) {
  const b = zone.box, axes = [3,6,9].filter(i => Math.hypot(b[i],b[i+2]) > 1e-5);
  if (axes.length !== 2) throw new Error('迷宫水面触发盒不是水平面');
  const [x,y] = axes;
  return { center: new T.Vector2(b[0], b[2]),
    axes: new T.Vector4(b[x],b[x+2],b[y],b[y+2]) };
}
const filmVertex = `
  varying vec2 p;
  void main() {
    vec4 world = modelMatrix * vec4(position,1.);
    p = world.xz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }`;
const filmFragment = `
  varying vec2 p;
  uniform vec2 shallowOrigin, deepOrigin;
  uniform vec4 shallowAxes, deepAxes;
  uniform float clock;
  float box(vec2 center, vec4 ab) {
    vec2 d = p - center;
    vec2 q = vec2(dot(d,ab.xy)/dot(ab.xy,ab.xy),dot(d,ab.zw)/dot(ab.zw,ab.zw));
    return 1. - smoothstep(.78,1.,max(abs(q.x),abs(q.y)));
  }
  float hash(vec2 q){
    vec3 a = fract(q.xyx*vec3(.1031,.1030,.0973));
    a += dot(a,a.yzx+33.33);
    return fract((a.x+a.y)*a.z);
  }
  float noise(vec2 q){
    vec2 i=floor(q), f=fract(q);
    f = f*f*(3.-2.*f);
    return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),
               mix(hash(i+vec2(0.,1.)),hash(i+1.),f.x),f.y);
  }
  void main() {
    float deep = box(deepOrigin,deepAxes);
    float level = max(box(shallowOrigin,shallowAxes)*.65,deep);
    if (level <= .001) discard;
    float t = clock;
    vec2 q = p + .12 * vec2(sin(t*.48+p.y*3.1),cos(t*.37-p.x*2.3));
    float n = .52*noise(q*1.7 + vec2(0.,t*.055)) + .31*noise(q*5. - t*.06) + .17*noise(q*21.);
    float scum = smoothstep(.38,.72,n);
    float foam = 1.-smoothstep(.0,.039,abs(n-.61));
    vec2 uv = q*2.8;
    float h = hash(floor(uv));
    float phase = fract(t*.56+h*5.);
    float bubble = (1.-smoothstep(.012,.033,abs(length(fract(uv)-.5)-phase*.23))) * (1.-phase)*step(.78,h);
    vec3 color = mix(vec3(.19,.31,.10),vec3(.53,.67,.18),scum);
    color += vec3(.31,.32,.13)*foam + vec3(.45,.52,.25)*bubble;
    gl_FragColor = vec4(color,clamp((.16+.5*scum+.28*foam+.58*bubble)*level,0.,.87));
  }`;

export function pollutionLayer(water, {zones,damage}) {
  const group = water.src.move ? 'Water' : 'Lifting_grate';
  const entries = zones.filter(z => z.grp === group && z.type === 0);
  const variant = suffix => entries.find(z => damage.some(d => d.on === z.on && d.name.endsWith(suffix)));
  const soft = variant('_soft'), deep = variant('_deadly');
  if (!soft || !deep) return null;
  const a = hazardFootprint(soft), b = hazardFootprint(deep);
  const mat = new T.ShaderMaterial({
    vertexShader: filmVertex, fragmentShader: filmFragment, transparent:true, depthWrite:false,
    side:T.DoubleSide, forceSinglePass:true, toneMapped:false,
    uniforms: { clock:{value:0}, shallowOrigin:{value:a.center}, shallowAxes:{value:a.axes},
      deepOrigin:{value:b.center}, deepAxes:{value:b.axes} }
  });
  const layer = new T.Mesh(water.geometry,mat);
  layer.name = 'laby-film-' + group;
  layer.position.y = .003;
  layer.renderOrder = 2;
  water.add(layer);
  return { layer, events:[soft.on,deep.on] };
}

export function jetSources(data) {
  // 每个喷口按 XZ 最近匹配进区盒，不假设软、硬区域的导出顺序。
  function zoneAt(p, group) {
    let best = null, bestDistance = Infinity;
    for (const z of data.zones) {
      if (z.grp !== group || z.type !== 0 || !data.damage.some(d=>d.on===z.on)) continue;
      const b = z.box, dist = (p[0]-b[0])**2+(p[2]-b[2])**2;
      if (dist >= bestDistance) continue;
      const extent = i => Math.abs(b[i+3])+Math.abs(b[i+6])+Math.abs(b[i+9]);
      best = { event:z.on, center:b.slice(0,3), half:[extent(0),extent(1),extent(2)] };
      bestDistance = dist;
    }
    return best;
  }
  return {
    steam: data.steam.p.map(p => zoneAt(p,'Valve')),
    fire: data.fire.p.map(p => zoneAt(p,'Flametrap')),
    // 第五个火焰接触是场景下方的死亡面，不能在地面出现喷火效果。
    barrels: (data.contacts || []).filter(o => o.kind==='FlameDamageTrigger' && o.active
      && Math.abs(o.box[3]) < 1 && Math.abs(o.box[11]) < 1).map(o=>o.box.slice(0,3))
  };
}
