import * as THREE from '../lib/three.module.js';
import { exposureUniform } from './lightingpipe.js';

// Lite 的 FIBL 辐照度体积 (tools/export_lighting.py -> lighting.bin, MLT2):
//   头 'MLT2' u32 nx ny nz, f32 原点[3] 格距[3] (Three 轴, 米; 原点 = 第一个采样点), 之后两个 RGBA8 体积 (按源 UE X/Y/Z 排布):
//   A = Irradiance (RGB 开方存, A 天空可见度), B = Transport (RGB×2-1 主方向, UE 轴)
// 着色照原版 FFactoryMobileIrradiancePS (SPIR-V, analysis/lighting_restore/lite/shaders/) 的白天 BakedDaylight 分支
// (FIBL v2 → ReflectedSunLux = 0, IndoorLighting = 0)。它在打完光的画面 (UE PreExposure 空间) 上做:
//   occ = 1 - smoothstep(.12, .83, A.a);  irrD = A.rgb² · clamp(1 + 1.5·dot(N, T), .18, 2)
//   C += albedo · fade·occ·clamp(1 - 2·lum(C), 0, 1) · min(irrD, .4)
//   C *= mix(1, mix(1 - .27·occ + min(2.2·irrD, .55), 1 - .12·occ, occ), fade);  fade = 体积边缘 0.5 格起 ×0.48 渐入
export class BakedLighting {
  constructor(buffer) {
    const view=new DataView(buffer),magic=String.fromCharCode(...new Uint8Array(buffer,0,4));
    const nx=view.getUint32(4,true),ny=view.getUint32(8,true),nz=view.getUint32(12,true),n=nx*ny*nz;
    if(magic!=='MLT2'||buffer.byteLength!==40+n*8)throw Error('Invalid baked map lighting (MLT2 expected)');
    this.dims=[nx,ny,nz];
    this.origin=new THREE.Vector3(view.getFloat32(16,true),view.getFloat32(20,true),view.getFloat32(24,true));
    this.cell=new THREE.Vector3(view.getFloat32(28,true),view.getFloat32(32,true),view.getFloat32(36,true));
    // 纹理坐标 = (源 X, 源 Y, 源 Z) = (Three x, Three z, Three y): 体积尺寸也按这个顺序
    this.inverseSpacing=new THREE.Vector3(1/this.cell.x,1/this.cell.z,1/this.cell.y);
    this.inverseDimensions=new THREE.Vector3(1/nx,1/ny,1/nz);
    // 两个体积沿 Z 叠成一张 nx×ny×2nz 的 3D 贴图 (文件里本来就是一前一后连着): 只占一个采样器。
    // 海关地面 = 底色 + 3 权重 + 10 细节 + 日影 + 本体积 = 16, 正好是 iPhone (Apple GPU) 的片元采样器上限
    const tex=offset=>{
      const t=new THREE.Data3DTexture(new Uint8Array(buffer,offset,n*8),nx,ny,nz*2);
      Object.assign(t,{format:THREE.RGBAFormat,type:THREE.UnsignedByteType,unpackAlignment:1,
        minFilter:THREE.LinearFilter,magFilter:THREE.LinearFilter,wrapS:THREE.ClampToEdgeWrapping,
        wrapT:THREE.ClampToEdgeWrapping,wrapR:THREE.ClampToEdgeWrapping,generateMipmaps:false,flipY:false});
      t.needsUpdate=true;return t;
    };
    this.volume=tex(40); this.irradiance=this.transport=this.volume;
    this.texture=this.volume;   // 旧接口 (测试 / 调试读能量用)
    this.uniforms={
      sdcVolume:{value:this.volume},
      sdcGridOrigin:{value:this.origin},sdcInvSpacing:{value:this.inverseSpacing},sdcInvDims:{value:this.inverseDimensions},
      sdcExposure:exposureUniform,sdcBakedOn:{value:1}
    };
  }

  apply(material) {
    if(!material.isMeshLambertMaterial||material.userData.sdcBakedLighting)return material;
    const previous=material.onBeforeCompile,key=material.customProgramCacheKey.bind(material),uniforms=this.uniforms;
    material.onBeforeCompile=(shader,renderer)=>{
      previous?.(shader,renderer);
      Object.assign(shader.uniforms,uniforms);
      shader.vertexShader=shader.vertexShader
        .replace('#include <common>','#include <common>\nvarying vec3 vSdcWorldPos;\nvarying vec3 vSdcWorldNormal;')
        .replace('#include <worldpos_vertex>',`#include <worldpos_vertex>
          vec4 sdcWorld = vec4(transformed,1.0);
          #ifdef USE_BATCHING
            sdcWorld = batchingMatrix * sdcWorld;
          #endif
          #ifdef USE_INSTANCING
            sdcWorld = instanceMatrix * sdcWorld;
          #endif
          vSdcWorldPos = (modelMatrix * sdcWorld).xyz;
          vSdcWorldNormal = normalize(inverseTransformDirection(transformedNormal, viewMatrix));`);
      shader.fragmentShader=`uniform highp sampler3D sdcVolume;
        uniform vec3 sdcGridOrigin;
        uniform vec3 sdcInvSpacing;
        uniform vec3 sdcInvDims;
        uniform float sdcExposure;
        uniform float sdcBakedOn;
        varying vec3 vSdcWorldPos;
        varying vec3 vSdcWorldNormal;
        \n`+shader.fragmentShader.replace('#include <lights_fragment_end>',`#include <lights_fragment_end>
          if (sdcBakedOn > 0.5) {
            vec3 sdcRel = vSdcWorldPos - sdcGridOrigin;
            vec3 sdcCell = vec3(sdcRel.x, sdcRel.z, sdcRel.y) * sdcInvSpacing + 0.5;
            vec3 sdcUVW = sdcCell * sdcInvDims;
            vec3 sdcEdge = min(sdcUVW, 1.0 - sdcUVW) / sdcInvDims;
            float sdcFade = clamp((min(sdcEdge.x, min(sdcEdge.y, sdcEdge.z)) - 0.5) * 0.48, 0.0, 1.0);
            if (sdcFade > 0.0) {
              // 上半 (r 0–0.5) = Irradiance, 下半 (0.5–1) = Transport; Z 夹在各自半边的首末格中心, 线性过滤不会串到另一半
              vec3 sdcA = vec3(sdcUVW.xy, clamp(sdcUVW.z, 0.5 * sdcInvDims.z, 1.0 - 0.5 * sdcInvDims.z) * 0.5);
              vec4 sdcIrr = texture(sdcVolume, sdcA);
              vec3 sdcT = texture(sdcVolume, sdcA + vec3(0.0, 0.0, 0.5)).rgb * 2.0 - 1.0;
              vec3 sdcN = normalize(gl_FrontFacing ? vSdcWorldNormal : -vSdcWorldNormal);
              float sdcD = dot(sdcN, vec3(sdcT.x, sdcT.z, sdcT.y));
              vec3 sdcIrrD = sdcIrr.rgb * sdcIrr.rgb * clamp(1.0 + 1.5 * sdcD, 0.18, 2.0);
              float sdcOcc = 1.0 - smoothstep(0.12, 0.83, sdcIrr.a);
              vec3 sdcLit = (reflectedLight.directDiffuse + reflectedLight.indirectDiffuse) * sdcExposure;
              float sdcLum = dot(max(sdcLit, vec3(0.0)), vec3(0.2126, 0.7152, 0.0722));
              float sdcK = sdcFade * sdcOcc * clamp(1.0 - 2.0 * sdcLum, 0.0, 1.0);
              vec3 sdcAdd = diffuseColor.rgb * sdcK * min(sdcIrrD, vec3(0.4)) / max(sdcExposure, 1e-12);
              vec3 sdcBase = vec3(1.0 - 0.27 * sdcOcc) + min(2.2 * sdcIrrD, vec3(0.55));
              vec3 sdcMul = mix(vec3(1.0), mix(sdcBase, vec3(1.0 - 0.12 * sdcOcc), sdcOcc), sdcFade);
              reflectedLight.directDiffuse *= sdcMul;
              reflectedLight.indirectDiffuse = (reflectedLight.indirectDiffuse + sdcAdd) * sdcMul;
            }
          }`);
    };
    material.customProgramCacheKey=()=>key()+'|sdc-fibl-v2';
    material.userData.sdcBakedLighting=true;
    return material;
  }

  dispose() { this.volume.dispose(); }
}

export async function loadBakedLighting(base) {
  const response=await fetch(base+'/lighting.bin');
  if(!response.ok)throw Error('lighting HTTP '+response.status);
  return new BakedLighting(await response.arrayBuffer());
}
