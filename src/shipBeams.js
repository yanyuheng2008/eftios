// 破冰船室外局部散射。level703 打开且挂有 VolumetricLight 的灯中，
// 只取朝向开阔甲板的八盏。船首和船桥各有同坐标的普通照明，勿重复加光。
import * as THREE from '../lib/three.module.js';

// 烘焙模式下 GameMap 不保留实时灯列表，下面保留 lights.json 里的灯具参数。
// 末两项是灯罩出口偏移和雾的横向半径上限，单位米。
const HEADS = [
  // 38969、38782 停机坪
  [{p:[-4.1,21.27,-49.17],d:[0,.666,-.746],c:[1,.986,.902],lm:617.5,r:5,a:120},.10,1.42],
  [{p:[3.15,21.27,-49.17],d:[0,.666,-.746],c:[1,.986,.902],lm:617.5,r:5,a:120},.10,1.65],
  // 38936 后甲板上方
  [{p:[-.02,27.56,-38.4],d:[0,-1.366,-.62],c:[.902,1,.976],lm:1343.1,r:7.25,a:100},.10,1.72],
  // 38973、38795 船桥朝船首的暖色投光灯
  [{p:[-6.34,38.95,45],d:[-.2,-.146,.969],c:[1,.86,.6],lm:2223,r:12,a:95},.36,2.75],
  [{p:[5.5,38.95,44.98],d:[.326,-.146,.934],c:[1,.86,.6],lm:2223,r:12,a:95},.36,2.75],
  // 38897、38724 船首作业灯
  [{p:[-.67,25.89,77.04],d:[-.758,-1.116,-.655],c:[1,.918,.7],lm:1296.8,r:7,a:85},.10,1.85],
  [{p:[.6,25.89,76.82],d:[.779,-1.116,-.63],c:[1,.918,.7],lm:432.2,r:7,a:85},.10,1.85],
  // 39132 船首朝海面的窄束灯
  [{p:[.07,33.4,78.89],d:[.332,-.016,1.463],c:[.8,.971,1],lm:1852.5,r:15,a:60},.16,2.25]
];

// 沿光轴放置重叠的雾团。中心和深度固定在世界里，按视线与光轴夹角
// 压低轴向叠加，避免正看时一团白。近眼淡出，穿过灯下不会铺满镜头。
const vertexShader = `
  attribute vec4 centerRadius;
  attribute vec4 axisHead;
  attribute vec4 tintGain;
  varying vec2 vQ;
  varying vec4 vLight;
  void main() {
    vec3 rel = centerRadius.xyz - cameraPosition;
    float d = length(rel);
    float front = -dot(rel, axisHead.xyz) / max(d, .001);
    float k = smoothstep(.55, 1.85, d) * (1. - smoothstep(52., 72., d));
    float scatter = (1. - .68 * pow(abs(clamp(front,-1.,1.)), 4.))
                    * (.76 + .24 * smoothstep(-.8,.6,front));
    float halo = smoothstep(-.35,.65,front);
    vQ = position.xy;
    vLight = vec4(tintGain.rgb * (k * tintGain.a * mix(scatter, halo, axisHead.w)), axisHead.w);
    vec3 v = mat3(viewMatrix) * rel;
    v.xy += vQ * min(centerRadius.w, d * .38);
    gl_Position = projectionMatrix * vec4(v, 1.);
  }`;
const fragmentShader = `
  varying vec2 vQ;
  varying vec4 vLight;
  void main() {
    float r2 = dot(vQ,vQ);
    float w = max(0., 1. - r2);
    // 消掉切边，灯头有一个小亮芯，外部连续地融入薄雾。
    float soft = w*w*w;
    float core = soft / (1. + 34. * r2);
    gl_FragColor = vec4(vLight.rgb * mix(soft, core, vLight.a), 1.);
  }`;

function scatterGeometry(map) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute([-1,-1,0, 1,-1,0, -1,1,0, 1,1,0],3));
  geometry.setIndex([0,1,2, 2,1,3]);
  const centers = [], axes = [], tints = [];
  const cover = map.shotCover || map.moveCover || map.cover;
  const p = new THREE.Vector3(), dir = new THREE.Vector3();
  const baked = !map.lights?.length && (map.bakedLighting?.lamps || map.tod?.indoor?.lamps);
  for (const [source,offset,width] of HEADS) {
    const {p:[x,y,z],r:range} = source;
    const light = baked ? source : map.lights?.find(l => l.r === range && l.p &&
      Math.abs(l.p[0]-x)<.012 && Math.abs(l.p[1]-y)<.012 && Math.abs(l.p[2]-z)<.012);
    if (!light?.d || !light.c || !(light.lm>0) || light.on === false || light.on === 0 || light.enabled === false) continue;
    dir.fromArray(light.d).normalize(); // 部分灯的方向向量带有父级缩放
    if (!dir.lengthSq()) continue;
    p.fromArray(light.p).addScaledVector(dir,offset);
    // 灯固定在船上，仅在创建时从灯罩出口检查一次静态甲板与舱壁。
    const hit = cover?.distance?.(p,dir,range,undefined,cover.sightSkip) ?? Infinity;
    const length = Math.min(range-offset,hit-.08);
    if (length < .55) continue;
    const gain = Math.min(1.18,Math.sqrt(light.lm/1350));
    const add = (d,r,k,head) => {
      centers.push(p.x+dir.x*d,p.y+dir.y*d,p.z+dir.z*d,r);
      axes.push(dir.x,dir.y,dir.z,head);
      tints.push(light.c[0],light.c[1],light.c[2],k*gain);
    };
    add(0,.75,.39,1);
    // 灯口密、远处疏。只画中心最亮的一小段雾，外沿由场景原有灯光体积负责。
    const spread = Math.tan(light.a*Math.PI/360)*.44;
    const count = 12;
    for (let j=0;j<count;j++) {
      const u = (j+.5)/count, d = length*u*u, t = d/length;
      const radius = Math.min(.26+spread*d,width,.78*(length-d));
      const step = 2*u*length/count;
      add(d,radius,.148*(1-t)*(1-t)*Math.min(1,step/radius),0);
    }
  }
  geometry.setAttribute('centerRadius',new THREE.InstancedBufferAttribute(new Float32Array(centers),4));
  geometry.setAttribute('axisHead',new THREE.InstancedBufferAttribute(new Float32Array(axes),4));
  geometry.setAttribute('tintGain',new THREE.InstancedBufferAttribute(new Float32Array(tints),4));
  geometry.instanceCount = centers.length/4;
  return geometry;
}

export class ShipBeams {
  constructor(map) {
    const geometry = scatterGeometry(map);
    const mesh = this.mesh = new THREE.Mesh(geometry,new THREE.ShaderMaterial({
      vertexShader,fragmentShader,transparent:true,blending:THREE.AdditiveBlending,
      depthTest:true,depthWrite:false,toneMapped:false,fog:false
    }));
    mesh.name = 'icebreaker-deck-beams';
    mesh.matrixAutoUpdate = false;
    mesh.frustumCulled = false;
    mesh.renderOrder = 48;
    mesh.visible = geometry.instanceCount>0;
  }

  update(dt,eye) {
    // 甲板灯隔窗仍可见，和室外飘雪开关相互独立。由正常深度测试处理视线遮挡。
    const mesh = this.mesh;
    if (!mesh || !eye) return;
    const c = mesh.geometry.attributes.centerRadius.array;
    mesh.visible = false;
    for (let i=0;i<c.length;i+=4) {
      if ((c[i]-eye.x)**2+(c[i+1]-eye.y)**2+(c[i+2]-eye.z)**2<72*72) {
        mesh.visible = true;
        break;
      }
    }
  }

  dispose() {
    const mesh = this.mesh;
    if (!mesh) return;
    mesh.removeFromParent();
    mesh.geometry.dispose();
    mesh.material.dispose();
    this.mesh = null;
  }
}
