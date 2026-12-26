// wounds.js - 人物材质上的弹孔层 (离线端 p0/Reflective/Bumped Specular SMap_Decal 的 _DecalsTex): 贴图由 blood.js 画
import * as THREE from '../lib/three.module.js';

// ---- 人物材质上的弹孔层: 没中过枪的人用同一张 1×1 透明图, 所以打中时不用换着色器 ----
const blank = new THREE.DataTexture(new Uint8Array(4), 1, 1); blank.needsUpdate = true;
const layers = new WeakMap();   // 材质 → uniform (不放 userData: 克隆材质会把它序列化)
export function woundLayer(m) {
  const u = { value: blank }; layers.set(m, u);
  m.onBeforeCompile = s => { s.uniforms.sdcWound = u; s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\n#ifdef USE_MAP\nuniform sampler2D sdcWound;\n#endif')
    .replace('#include <map_fragment>', '#include <map_fragment>\n#ifdef USE_MAP\n{ vec4 w = texture2D( sdcWound, vMapUv ); diffuseColor.rgb = mix( diffuseColor.rgb, pow( w.rgb, vec3( 2.2 ) ), w.a ); }\n#endif'); };
  m.customProgramCacheKey = () => 'sdc-wound'; return m;
}
export const woundTexture = m => layers.get(m)?.value;
export const setWound = (m, t = blank) => { const u = layers.get(m); if (u) u.value = t; };
