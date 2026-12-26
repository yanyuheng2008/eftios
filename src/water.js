import * as THREE from '../lib/three.module.js';

// WCB1: magic[4], u32 faceSize, six DX/UE +X,-X,+Y,-Y,+Z,-Z RGBA16F faces.
export function parseWaterCube(buffer) {
  const view=new DataView(buffer),size=view.getUint32(4,true);
  if(view.getUint32(0,true)!==0x31424357 || !size || buffer.byteLength!==8+size*size*48)
    throw Error('Invalid WCB1 water probe');
  const images=[];
  for(let i=0;i<6;i++){
    const data=new Uint16Array(buffer,8+i*size*size*8,size*size*4);
    images.push(new THREE.DataTexture(data,size,size,THREE.RGBAFormat,THREE.HalfFloatType));
  }
  const cube=new THREE.CubeTexture(images);
  Object.assign(cube,{type:THREE.HalfFloatType,format:THREE.RGBAFormat,
    colorSpace:THREE.LinearSRGBColorSpace,minFilter:THREE.LinearFilter,magFilter:THREE.LinearFilter,
    generateMipmaps:false,flipY:false});
  cube.needsUpdate=true;return cube;
}

export async function loadWater(world) {
  const config=world.surfaces?.water;
  if(!config)return null;
  const probes=await Promise.all(config.probes.map(async file=>{
    const response=await fetch(world.base+'/'+file);
    if(!response.ok)throw Error('Water probe HTTP '+response.status);
    return parseWaterCube(await response.arrayBuffer());
  }));
  return {config,probes,time:{value:0}};
}

export function waterMaterial(world) {
  const {config,probes,time}=world.water;
  const normal=world.texture(config.normal);
  if(!normal)throw Error('Missing source river normal '+config.normal);
  normal.colorSpace=THREE.NoColorSpace;
  if(normal.version>0)normal.needsUpdate=true;
  const color=new THREE.Color().setRGB(...config.color).multiplyScalar(.12);
  const mat=new THREE.MeshPhongMaterial({color,specular:new THREE.Color().setRGB(...config.specular),
    shininess:96,side:THREE.DoubleSide});
  mat.name=config.material;
  mat.userData.water={source:config.parent,normal:config.normal,probes:config.probes};
  mat.onBeforeRender=()=>{time.value=performance.now()/1000-world.clock0;};
  mat.customProgramCacheKey=()=> 'source-river-v1';
  mat.onBeforeCompile=sh=>{
    Object.assign(sh.uniforms,{
      riverNormal:{value:normal},riverNorth:{value:probes[0]},riverSouth:{value:probes[1]},
      riverExposure:{value:config.probeExposure},riverTime:time,riverMeters:{value:config.rippleMeters},
      riverFlow:{value:new THREE.Vector2(...config.flowMetersPerSecond)},
      riverTint:{value:new THREE.Color().setRGB(...config.reflectionTint)}
    });
    sh.vertexShader='varying vec3 vRiverWorld;\n'+sh.vertexShader.replace('#include <project_vertex>',
      `#include <project_vertex>
       vec4 riverPos=vec4(transformed,1.0);
       #ifdef USE_INSTANCING
         riverPos=instanceMatrix*riverPos;
       #endif
       vRiverWorld=(modelMatrix*riverPos).xyz;`);
    sh.fragmentShader=`varying vec3 vRiverWorld;
      uniform sampler2D riverNormal;
      uniform samplerCube riverNorth;
      uniform samplerCube riverSouth;
      uniform float riverExposure;
      uniform float riverTime;
      uniform float riverMeters;
      uniform vec2 riverFlow;
      uniform vec3 riverTint;
      `+sh.fragmentShader
      .replace('#include <normal_fragment_maps>',`
        vec2 riverUV=vRiverWorld.xz/riverMeters;
        vec2 travel=riverFlow*riverTime/riverMeters;
        vec2 waveA=texture2D(riverNormal,riverUV+travel).ag*2.0-1.0;
        vec2 waveB=texture2D(riverNormal,riverUV*1.37-travel.yx).ag*2.0-1.0;
        vec2 ripple=(waveA+waveB)*0.38;
        vec3 riverTilt=mat3(viewMatrix)*vec3(ripple.x,0.0,ripple.y);
        normal=normalize(normal+riverTilt-normal*dot(normal,riverTilt));`)
      .replace('#include <opaque_fragment>',`
        vec3 riverN=inverseTransformDirection(normal,viewMatrix);
        vec3 riverV=normalize(cameraPosition-vRiverWorld);
        vec3 riverR=reflect(-riverV,riverN);
        // Three X/Y/Z -> source UE X/Y/Z (source Z is up).
        vec3 probeDirection=riverR.xzy;
        vec3 reflected=mix(textureCube(riverNorth,probeDirection).rgb,
          textureCube(riverSouth,probeDirection).rgb,smoothstep(-240.0,160.0,vRiverWorld.z));
        // 原版探针是物理亮度 (cd/m²): 与场景一起走自动曝光和 UE 色调映射 (lightingpipe.js), 不再单独压缩
        float fresnel=0.02037+0.97963*pow(1.0-clamp(dot(riverN,riverV),0.0,1.0),5.0);
        #ifdef SDC_GAMMA_OUT
          // 离线端光照 (todlight.js) 在 gamma 空间合成: 探针 cd/m² 按天空亮度折成 gamma 值
          if (abs(toneMappingExposure)>500.0) reflected=sdcTodGam(reflected*2.2e-4);
        #endif
        outgoingLight=mix(outgoingLight,reflected*riverTint,clamp(0.25+0.75*fresnel,0.0,1.0));
        #include <opaque_fragment>`);
  };
  return mat;
}
