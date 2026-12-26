// The viewmodel has its own camera, no world-space fog and no valid world
// position for volume lookup. Its LightProbe already follows the world SH,
// interior lamps and power state. Re-use that probe in the *reflected*
// direction, not the diffuse normal. No screen copy, texture or second pass.
import { Vector3 } from '../lib/three.module.js';

// The weapon packs carry the original material names, not specular masks.
// Coefficients are an art direction choice, not extracted surface measurements.
// [reflection, sun lobe, sun sharpness], one shader for all finishes.
const STEEL = [.215,.36,31], ALLOY = [.175,.28,22], DARK = [.115,.15,12];
const WOOD = [.083,.12,10], POLYMER = [.068,.076,8], RUBBER = [.023,.018,5];
export function weaponFinish(pack, record) {
  if (pack!=='weapons' && pack!=='offline') return null;
  if ((record.mode||'opaque')!=='opaque'||!record.base) return null;
  const s=(record.name||record.base).toLowerCase();
  if (/reticle|collimator|_lens|_glass|_mark_|_emiss|scope_glow|cloth|fabric|_strap|_tape|_sling/.test(s)) return null;
  if (/rubber|_pad_|buttpad|_grip_tape/.test(s)) return RUBBER;
  if (/wood|walnut|laminat|bakelite|6p20_sb6|6p20_sb7/.test(s)) return WOOD;
  if (/polymer|plastic|pmag|pistolgrip|foregrip|handguard|stock_|grip_|tactical_|flashlight/.test(s)) return POLYMER;
  if (/^mag_|_mag_|_magazine|_dustcover_poly/.test(s)) return DARK;
  if (/scope|sight|mount|adapter|silencer|muzzle|choke|_rail/.test(s)) return ALLOY;
  return STEEL;
}

const SHINE = `
#if defined( TONE_MAPPING ) && defined( USE_LIGHT_PROBES ) && !defined( USE_FOG )
  {
    vec3 Nw = inverseTransformDirection(normal,viewMatrix);
    vec3 Vw = inverseTransformDirection(geometryViewDir,viewMatrix);
    vec3 Rw = reflect(-Vw,Nw);
    // Suppress grey veiling over shaded metal, retain grazing highlights.
    float edge = clamp(1.0-dot(normal,geometryViewDir),0.0,1.0);
    float fres = .14 + .86*edge*edge*edge;
    float lightness = dot(material.diffuseColor,vec3(.26,.63,.11));
    float mask = .68 + .32*smoothstep(.01,.21,lightness);
    vec3 sky = max(vec3(0.0),shGetIrradianceAt(Rw,lightProbe));
    vec3 avg = max(vec3(0.0),lightProbe[0]*.886227);
    vec3 refl = max(0.075*sky,sky-.68*avg);
    float ridge = smoothstep(.015,.76,Rw.y);
    refl *= .5+.83*ridge;
    // Reflected ceiling strip: directional energy only, no emissive term.
    vec3 axis = vec3(dot(lightProbe[3],vec3(.3,.59,.11)),dot(lightProbe[1],vec3(.3,.59,.11)),dot(lightProbe[2],vec3(.3,.59,.11)));
    float beam = clamp(dot(Rw,axis)/max(length(axis),.001),0.0,1.0);
    beam *= beam; beam *= beam;
    refl += max(vec3(0.0),sky-avg)*beam*1.55;
    // Reflected direct light derives from the actual sun in the viewmodel
    // scene: includes the smoothed glass/door/roof occlusion factor.
    float lobe = exp2((min(dot(Rw,sdcSkyL.xyz),1.0)-1.0)*sdcFinish.z);
    vec3 brdf = vec3(0.0);
    #if NUM_DIR_LIGHTS > 0
      brdf = directionalLights[0].color * (lobe * sdcFinish.y * (.4+.6*fres)*max(0.0,dot(Nw,sdcSkyL.xyz)));
    #endif
    bool gammaSpace = abs(toneMappingExposure)>500.0;
    vec3 bounce = gammaSpace ? sdcFastGam(min(refl,vec3(1.0))) : refl * .72;
    // Gamma maps add to encoded lighting; factories and labs use linear lux.
    vec3 extra = (bounce * sdcFinish.x * fres + brdf) * mask * sdcFx.x;
    reflectedLight.indirectDiffuse += extra/(1.0+extra*(gammaSpace?1.8:.09));
  }
#endif`;

export function applyWeaponFinish(m, finish) {
  if (!finish || !(finish[0] > 0 || finish[1] > 0) || !m.isMeshLambertMaterial ||
      m.transparent || m.toneMapped === false || m.userData.sdcFinish) return m;
  const u = { value:new Vector3(...finish) }, previous=m.onBeforeCompile;
  const key=m.customProgramCacheKey();
  m.userData.sdcFinish=finish.slice();
  m.onBeforeCompile=(shader,r)=>{
    previous?.call(m,shader,r);
    shader.uniforms.sdcFinish=u;
    shader.fragmentShader='uniform vec3 sdcFinish;\n'+shader.fragmentShader.replace('#include <lights_fragment_end>',chunk=>chunk+SHINE);
  };
  m.customProgramCacheKey=()=>key+'|weapon-sh1';
  return m;
}
