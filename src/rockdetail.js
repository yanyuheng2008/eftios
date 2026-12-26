// rockdetail.js - 大岩山的细节层 (离线端 ANGRYMESH/PBR Rocks/PBR BlendTopDetail, 像素着色器反汇编: analysis/lighthouse/sh/)
// 只用在没有底色图的材质 (Lighthouse_Mountain_01 / 02 / 04, 灯塔和储备站): 原版底色 = 灰 0.5 × _BaseColor, 纹理全靠岩纹细节; 有底色图的岩石照旧。
//   底色 (gamma) = 叠加 (Overlay) 岩纹 _DetailAlbedo · _DetailUVScale, 按 _DetailAlbedoIntensity 混; 法线 = 大法线 · _BaseNormalIntensity + 岩纹法线 · _DetailNormalMapIntensity
//   苔藓 = 朝上程度 (大法线 · _BaseNormalPower 的世界 y + _TopOffset) ^ (1 + 19 · _TopContrast) × _TopIntensity × (1 − 噪声 A); 漫反射再 × 0.779 (0.221 镜面)
import * as THREE from '../lib/three.module.js';
export function rockRecord(u, texmeta) {
  const t = u.tex || {}, f = u.floats || {}, c = u.colors || {}, has = n => t[n] && texmeta?.[t[n].t] ? t[n].t : null;
  if (!/^ANGRYMESH\/PBR Rocks/.test(u.shader || '') || has('_BaseAlbedoASmoothness') || !has('_DetailAlbedo') || !has('_BaseNormalMap')) return null;
  return { det: has('_DetailAlbedo'), detN: has('_DetailNormalMap'), top: has('_TopAlbedoASmoothness'), topN: has('_TopNormalMap'), base: c._BaseColor || [1, 1, 1, 1], topCol: c._TopColor || [1, 1, 1, 1],
    uv: [f._DetailUVScale ?? 1, f._DetailNormalUVScale ?? 1, f._TopUVScale ?? 1, f._TopNoiseUVScale ?? 1], k: [f._DetailAlbedoIntensity ?? 1, f._DetailNormalMapIntensity ?? 1, f._BaseNormalIntensity ?? 1, f._BaseNormalPower ?? 1], t: [f._TopOffset ?? 0, f._TopContrast ?? 0, f._TopIntensity ?? 0, f._TopNormalIntensity ?? 1] };
}
// 这个材质另外要的贴图: [名字, 是不是法线, uv 倍率] (meshworld 预排贴图等级用)
export const rockTextures = r => [[r.det, false, r.uv[0]], [r.detN, true, r.uv[1]], [r.top, false, r.uv[2]], [r.topN, true, r.uv[2]]].filter(x => x[0]);
export function rockDetail(world, mat, m) {
  const r = m.rock, u = { rkUv: { value: new THREE.Vector4(...r.uv) }, rkK: { value: new THREE.Vector4(...r.k) }, rkT: { value: new THREE.Vector4(...r.t) }, rkBase: { value: new THREE.Vector3(...r.base).multiplyScalar(.5) }, rkTop: { value: new THREE.Vector3(...r.topCol) } };
  const names = [r.det, r.detN, r.top, r.topN], on = names.map(Boolean), ra = [m.normal, r.detN, r.topN].map(n => !!(n && world.pcAstc && world.texmeta[n]?.astc?.nm === 'ra'));
  names.forEach((n, i) => { if (n) { const s = u['rkMap' + i] = { value: null }; s.value = world.stream.bind(s, 'value', n, null, i % 2 === 1); } });
  const prev = mat.onBeforeCompile, key = mat.customProgramCacheKey.bind(mat), N = (t, k) => `rkN(${t}${ra[k] ? '.raaa' : ''}, ${ra[k] ? '1.0' : '0.0'})`;
  mat.onBeforeCompile = (sh, gl) => {
    prev?.(sh, gl); Object.assign(sh.uniforms, u);
    sh.fragmentShader = `uniform vec4 rkUv, rkK, rkT; uniform vec3 rkBase, rkTop; ${on.map((o, i) => o ? `uniform sampler2D rkMap${i};` : '').join(' ')}
vec3 rkG(vec3 c) { return mix(1.055 * pow(max(c, vec3(0.0)), vec3(0.41666)) - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308)))); }
vec3 rkL(vec3 c) { return mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, vec3(lessThanEqual(c, vec3(0.04045)))); }
vec2 rkN(vec4 p, float ra) { return (ra > 0.5 ? p.xy : vec2(p.x * p.w, p.y)) * 2.0 - 1.0; }
vec3 rkZ(vec2 n) { return vec3(n, sqrt(max(0.0, 1.0 - dot(n, n)))); }
` + sh.fragmentShader.replace('#include <map_fragment>', '').replace('#include <normal_fragment_maps>', THREE.ShaderChunk.normal_fragment_maps.replace('vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;', `
  vec2 rkU = vNormalMapUv; vec3 rkA = rkZ(${N('texture2D(normalMap, rkU, sdcMip[2])', 0)} * rkK.z), rkC = rkBase, rkD = rkG(texture2D(rkMap0, rkU * rkUv.x, sdcMip[2]).rgb);
  vec3 rkO = mix(2.0 * rkC * rkD, 1.0 - 2.0 * (1.0 - rkC) * (1.0 - rkD), step(vec3(0.5), rkC)); rkC = mix(rkC, clamp(rkO, 0.0, 1.0), rkK.x);
  vec3 rkE = ${on[1] ? `rkZ(${N('texture2D(rkMap1, rkU * rkUv.y, sdcMip[2])', 1)} * rkK.y)` : 'vec3(0.0, 0.0, 1.0)'}, rkF = normalize(vec3(rkE.xy + rkA.xy, rkE.z * rkA.z));
  float rkUp = clamp(dot((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz, normalize(tbn * vec3(rkA.xy * rkK.w, rkA.z * rkK.w))), 0.0, 1.0), rkM = clamp(pow(max(rkUp + rkT.x, 0.0), 1.0 + 19.0 * rkT.y) * rkT.z, 0.0, 1.0) * (1.0 - texture2D(rkMap0, rkU * rkUv.w, sdcMip[2]).a);
  ${on[2] ? 'rkC = mix(rkC, rkG(texture2D(rkMap2, rkU * rkUv.z, sdcMip[2]).rgb) * rkTop, rkM);' : ''} ${on[3] ? `vec3 rkH = rkZ(${N('texture2D(rkMap3, rkU * rkUv.z, sdcMip[2])', 2)} * rkT.w); rkF = normalize(mix(rkF, normalize(vec3(rkH.xy + rkA.xy * 0.5, rkH.z)), rkM));` : ''}
  diffuseColor.rgb *= rkL(rkC * 0.779); vec3 mapN = rkF;`));
  };
  mat.customProgramCacheKey = () => key() + `|sdc-rock-${on.map(Number).join('')}${ra.map(Number).join('')}`;
}
