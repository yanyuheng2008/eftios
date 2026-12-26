// Custom/Billboard_FogSheet_Simple, source sharedassets13.assets #2841.
// Source pass: SrcAlpha/OneMinusSrcAlpha, ZWrite Off, Cull Off. Texture RED
// controls opacity; RGB is NOT albedo. Disassembly: analysis/map_port_1224/
// icebreaker/black_probe/Custom_Billboard_FogSheet_Simple_2841.txt.
import * as THREE from '../lib/three.module.js';

export function fogSheetRecord(u) {
  const f=u.floats||{},c=u.colors||{},n=c._NoiseScale||[1,1],p=c._GradientPivot||[0,0];
  return {color:c._Color||[1,1,1,1],intensity:f._DiffuseIntensity??1,
    fade:[f._DistanceFadingAlphaMax??1,f._DistanceFadingAlphaMultiplier??1,f._DistanceFadingAlphaStartOffset??0],
    noise:Math.max(1e-6,f._NoiseForce??1),power:f._DiffusePower??1,
    radial:f._RadialPower??0,radius:Math.max(1e-6,f._RadiusMultiplier??1),
    pivot:p.slice(0,2),noiseScale:n.slice(0,2),scale:f._DiffuseScale??1,
    offset:[f._UVOffsetX??0,f._UVOffsetY??0],scroll:[f._ScrollXSpeed??0,f._ScrollYSpeed??0],
    worldOffset:f._WorldPositionOffsetAmount??0,
    angle:[f._AngleFadeStrengthFront??0,f._AngleFadeStrengthBack??0]};
}

// Scalar reference for source-pass regression tests. Distance is mesh-local.
export function fogSheetAlpha(p,red,localDistance,uv,frontAngle=Math.PI/2,backAngle=Math.PI/2) {
  const d=Math.min(p.fade[0],Math.max(0,p.fade[1]*localDistance*.1+p.fade[2]));
  if(d<=0)return 0;
  const r=Math.max(0,1-Math.min(1,Math.hypot(uv[0]-p.pivot[0],uv[1]-p.pivot[1])/p.radius));
  const radial=p.radial===0?1:r**(p.radial/d);
  const angle=(a,k)=>k===0?1:Math.min(1,Math.max(0,a)**k);
  return Math.max(0,red/p.noise*radial*p.color[3])**p.power*d*angle(frontAngle,p.angle[0])*angle(backAngle,p.angle[1]);
}

export function fogSheetMaterial(world,name,record) {
  const p=record.fogSheet,mat=new THREE.MeshBasicMaterial({transparent:true,depthWrite:false,
    side:THREE.DoubleSide,forceSinglePass:true,fog:false});
  mat.name=name;mat.color.setRGB(...p.color.slice(0,3).map(v=>v*p.intensity));
  mat.map=world.stream.bind(mat,'map',record.base,record.uv);
  mat.userData.fogSheet=true;
  const U={sdcFogFade:{value:new THREE.Vector3(...p.fade)},sdcFogMask:{value:new THREE.Vector4(p.noise,p.power,p.radial,p.radius)},
    sdcFogPivot:{value:new THREE.Vector2(...p.pivot)},sdcFogNoiseScale:{value:new THREE.Vector2(...p.noiseScale)},
    sdcFogOffset:{value:new THREE.Vector2(...p.offset)},sdcFogScroll:{value:new THREE.Vector2(...p.scroll)},
    sdcFogAngle:{value:new THREE.Vector2(...p.angle)},sdcFogScale:{value:p.scale},sdcFogWorldOffset:{value:p.worldOffset},
    sdcFogAlpha:{value:p.color[3]},sdcFogTime:{value:0}};
  mat.onBeforeRender=()=>{U.sdcFogTime.value=(performance.now()/1000-(world.clock0||0))/20;}; // Unity _Time.x
  mat.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,U);
    shader.vertexShader=shader.vertexShader.replace('#include <common>',`#include <common>
      varying vec2 vSdcFogUV; varying vec2 vSdcFogWorldXY;
      varying float vSdcFogDist; varying vec2 vSdcFogAngle;`)
      .replace('#include <project_vertex>',`#include <project_vertex>
      mat4 sdcFW=modelMatrix;
      #ifdef USE_INSTANCING
        sdcFW=modelMatrix*instanceMatrix;
      #endif
      vec3 sdcFP=(sdcFW*vec4(transformed,1.0)).xyz;
      vec3 sdcFD=cameraPosition-sdcFP;
      // Exported instance matrices are rotation * diagonal scale (no shear).
      vec3 sdcFL=vec3(dot(sdcFD,sdcFW[0].xyz)/max(1e-10,dot(sdcFW[0].xyz,sdcFW[0].xyz)),
        dot(sdcFD,sdcFW[1].xyz)/max(1e-10,dot(sdcFW[1].xyz,sdcFW[1].xyz)),
        dot(sdcFD,sdcFW[2].xyz)/max(1e-10,dot(sdcFW[2].xyz,sdcFW[2].xyz)));
      vSdcFogDist=length(sdcFL)*.1;
      vec2 sdcFN=sdcFW[2].xz,sdcFC=cameraPosition.xz-sdcFW[3].xz;
      float sdcFA=clamp(dot(sdcFN,sdcFC)/max(1e-10,length(sdcFN)*length(sdcFC)),-1.0,1.0);
      vSdcFogAngle=vec2(acos(sdcFA),acos(-sdcFA));
      vSdcFogWorldXY=vec2(-sdcFP.x,sdcFP.y); // source Unity x is reflected
      #ifdef USE_MAP
        vSdcFogUV=vec2(1.0)-vMapUv;
      #else
        vSdcFogUV=vec2(0.0);
      #endif`);
    shader.fragmentShader=shader.fragmentShader.replace('#include <common>',`#include <common>
      varying vec2 vSdcFogUV; varying vec2 vSdcFogWorldXY;
      varying float vSdcFogDist; varying vec2 vSdcFogAngle;
      uniform vec3 sdcFogFade; uniform vec4 sdcFogMask;
      uniform vec2 sdcFogPivot,sdcFogNoiseScale,sdcFogOffset,sdcFogScroll,sdcFogAngle;
      uniform float sdcFogScale,sdcFogWorldOffset,sdcFogAlpha,sdcFogTime;`)
      .replace('#include <map_fragment>',`
      float sdcFR=0.0;
      #ifdef USE_MAP
        vec2 sdcFU=((vSdcFogUV+vSdcFogWorldXY*sdcFogWorldOffset*.01+sdcFogOffset)*sdcFogScale+sdcFogScroll*sdcFogTime)*sdcFogNoiseScale;
        // Restore the encoded red mask after the stream's sRGB GPU decode.
        sdcFR=sRGBTransferOETF(texture2D(map,sdcFU)).r;
      #endif
      float sdcFD=min(sdcFogFade.x,max(0.0,sdcFogFade.y*vSdcFogDist+sdcFogFade.z));
      float sdcFB=max(0.0,1.0-clamp(length(vSdcFogUV-sdcFogPivot)/sdcFogMask.w,0.0,1.0));
      float sdcFRad=sdcFogMask.z==0.0?1.0:pow(sdcFB,sdcFogMask.z/max(sdcFD,1e-6));
      float sdcFA=sdcFogAngle.x==0.0?1.0:min(1.0,pow(max(0.0,vSdcFogAngle.x),sdcFogAngle.x));
      float sdcFBack=sdcFogAngle.y==0.0?1.0:min(1.0,pow(max(0.0,vSdcFogAngle.y),sdcFogAngle.y));
      diffuseColor.a*=pow(max(0.0,sdcFR/sdcFogMask.x*sdcFRad*sdcFogAlpha),sdcFogMask.y)*sdcFD*sdcFA*sdcFBack;`);
  };
  mat.customProgramCacheKey=()=> 'sdc-fogsheet-source-v1';
  return mat;
}
