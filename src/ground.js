import * as THREE from '../lib/three.module.js';

// 地面材质之外必占的片元采样器: 底色 map + 太阳阴影图 + 烘焙光照体积
export const GROUND_RESERVED_SAMPLERS = 3;
import { styleUniforms } from './lightingpipe.js';

// 只在 Lambert 的法线阶段混合地皮，保留引擎的实例变换、光源、阴影、雾及颜色空间处理。
// 权重 RGBA 每通道是一层；按编号寻址，不能把缺少的 04 后面的层全部前移。
export function groundMaterial(world,id,name) {
  const map = world.texture(name);
  if (!map) return null;
  map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
  const mat = new THREE.MeshLambertMaterial({map});
  mat.name = 'ground_'+id;
  const textures = {}, weights = [], layers = [], sums = [];
  const params=world.surfaces?.ground?.[id] || {normalStrength:.72,detailMeters:3};
  const {details=[],weights:names=[]} = world.cells;
  function bind(key,asset,wrap) {
    const t=world.texture(asset);
    if (!t) return false;
    t.wrapS=t.wrapT=wrap;
    t.colorSpace=THREE.NoColorSpace;
    if (t.version>0) t.needsUpdate=true;
    textures[key]={value:t};
    return true;
  }
  // 两图最多 3 幅权重、10 层细节。片元采样器上限 (iPhone = 16) 要留给底色、日影和烘焙光照体积 (bakedlighting.js 一张 3D 图),
  // 超了整块地面着色器编译失败 → 手机上地面直接不画; 所以细节层数按设备上限截断, 宁可少一层细节。
  const maxTex = world.renderer?.capabilities?.maxTextures || 16;
  const nW = [0,1,2].filter(i=>names.includes('T_Weights_'+id+'_'+i)).length;
  const maxLayers = Math.max(0, Math.min(11, maxTex - GROUND_RESERVED_SAMPLERS - nW));
  for (let i=0;i<3;i++) {
    const w='T_Weights_'+id+'_'+i;
    if (!names.includes(w) || !bind('weight'+i,w,THREE.ClampToEdgeWrapping)) continue;
    sums.push('dot(w'+i+', vec4(1.0))');
    weights.push('vec4 w'+i+' = texture2D(weight'+i+', vMapUv);');
    for (let j=0;j<4;j++) {
      const k=i*4+j, asset='T_Detail_'+String(k).padStart(2,'0');
      if (!details.includes(asset) || layers.length>=maxLayers || !bind('detail'+k,asset,THREE.RepeatWrapping)) continue;
      layers.push('w'+i+'.'+'rgba'[j]+' * (texture2D(detail'+k+', detailUv).rgb - vec3(0.5))');
    }
  }
  if (!layers.length) return mat;
  const uniforms=Object.keys(textures).map(key=>'uniform sampler2D '+key+';').join('\n');
  mat.customProgramCacheKey=()=>mat.name+':'+Object.keys(textures).join(',');
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms,textures); sh.uniforms.sdcGroundNormal = styleUniforms.groundNormal;
    sh.vertexShader='varying vec2 detailUv;\n'+sh.vertexShader.replace('#include <project_vertex>',`
      #include <project_vertex>
      vec4 tilePos = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        tilePos = instanceMatrix * tilePos;
      #endif
      detailUv = (modelMatrix * tilePos).xz / ${Number(params.detailMeters).toFixed(6)};`);
    sh.fragmentShader=uniforms+'\nuniform float sdcGroundNormal;\nvarying vec2 detailUv;\n'+sh.fragmentShader.replace('#include <normal_fragment_maps>',`
      ${weights.join('\n')}
      float coverage = ${sums.join(' + ')};
      vec3 detail = (${layers.join(' +\n')}) / max(coverage, 0.001);
      // R 是细节明暗，GB 是以 0.5 为中心的双轴扰动。无权重时保持原色、原法线。
      // Packed R is centered at 0.5: restore multiplicative detail.
      // 柔和风格 (sdcGroundNormal < 1) 同时减弱细节明暗和凹凸, 原版 = 1
      diffuseColor.rgb *= max(0.0, 1.0 + 2.0 * detail.r * (0.5 + 0.5 * sdcGroundNormal));
      vec3 tilt = mat3(viewMatrix) * vec3(detail.g, 0., detail.b);
      normal = normalize(normal + ${Number(params.normalStrength*2).toFixed(6)} * sdcGroundNormal * (tilt - normal * dot(normal, tilt)));`);
  };
  return mat;
}
