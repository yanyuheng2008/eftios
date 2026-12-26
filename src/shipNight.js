// 破冰船 23 时。离线表里的太阳、月亮都在地平线下，采用云层透光作为美术补光。
// 船体、投影、雾和天空共用同一方向。天空直接用已有的 cloudmap，额外的纹理只用一张 128×128 单通道噪声。
import * as THREE from '../lib/three.module.js';
export const SHIP_KEY = new THREE.Vector3(.36,.35,-.86).normalize().toArray();

export function shipStyle(st, soft) {
  return {...st, ambient:st.ambient*.77, lampDay:.74, lamp:soft?1.05:1,
    haze:1, shadowRadius:soft?2.6:1, shadowIntensity:.94, night:.94,
    middle:soft ? .315 : .12, limit:soft ? 4.7 : 3};
}

export function driftMap() {
  let s=707;
  const a=new Uint8Array(128*128);
  for(let i=0;i<a.length;i++) {
    s=(Math.imul(s,1664525)+1013904223)>>>0;
    a[i]=s>>>24;
  }
  const t=new THREE.DataTexture(a,128,128,THREE.RedFormat);
  t.magFilter=THREE.LinearFilter;t.minFilter=THREE.LinearMipmapLinearFilter;
  t.wrapS=t.wrapT=THREE.RepeatWrapping;t.generateMipmaps=true;t.needsUpdate=true;
  return t;
}

const horizonGLSL=`
  vec3 shipHorizon(float forward){
    return vec3(.20,.285,.36)+vec3(.085,.086,.10)*forward;
  }
  float shipExposure(float e){return .73+.14*clamp(e*.45,.3,1.75);}
`;

// 船外 Snow_terrain_LOD0 是一张 600×700 的平面，边缘离玩家至少 245m。
// 雪堆与它共用材质，用高度区分，保留甲板上的积雪。雾色在显示空间与天空衔接。
export function shipSnowHorizon(mat) {
  const prev=mat.onBeforeCompile,key=mat.customProgramCacheKey.bind(mat);
  mat.onBeforeCompile=(sh,r)=>{
    prev.call(mat,sh,r);
    sh.fragmentShader=horizonGLSL+sh.fragmentShader.replace('#include <fog_fragment>',`
      #include <fog_fragment>
      #if defined(USE_FOG) && defined(TONE_MAPPING)
        if(abs(toneMappingExposure)>1000. && cameraPosition.y+vSdcFogRel.y<10.) {
          float dist=length(vSdcFogRel);
          float forward=pow(max(0.,dot(vSdcFogRel/max(dist,.01),sdcFogDir)),9.);
          vec3 tint=shipHorizon(forward)*shipExposure(abs(toneMappingExposure)-1000.);
          gl_FragColor.rgb=mix(gl_FragColor.rgb,tint,smoothstep(24.,206.,dist));
        }
      #endif
    `);
  };
  mat.customProgramCacheKey=()=>key()+'|ship-snow-horizon';
}

// 低云、远层云和云缝透光。都沿 -Z 漂动，近层更快，仰视时避开经纬图顶点的拉伸。
export const shipSkyFragment=`
  ${horizonGLSL}
  uniform sampler2D cloudMap, drift;
  uniform float exposure, seconds;
  uniform vec3 shipKey;
  varying vec3 vDir;
  float noiseAt(vec2 p) {return texture2D(drift,p).r;}
  void main() {
    vec3 d=normalize(vDir);
    float h=max(0.,d.y);
    vec2 uv=vec2(atan(-d.x,d.z)*.15915494+.5,asin(min(h,1.))*.63662);
    vec2 wind=vec2(0., seconds/1024.);
    vec2 plane=d.xz/(h+.17);
    vec2 p=plane*vec2(.024,.014)+wind;
    float vapor=noiseAt(p)*.50+noiseAt(p*2.12+wind)*.29+noiseAt(p*5.31)*.15+noiseAt(p*12.22)*.06;
    vec3 atlas=texture2D(cloudMap,uv+vec2(.009*(vapor-.5),0.)).rgb;
    float broad=mix(dot(atlas,vec3(.5,.72,.55)),.48,smoothstep(.76,1.,h));
    float mass=clamp(.66*broad+.8*vapor-.22,0.,1.);
    float cloud=smoothstep(.34,.78,mass);
    float mu=max(0.,dot(d,shipKey));
    float forward=pow(mu,9.);
    float rim=pow(mu,44.);
    vec3 horizon=shipHorizon(forward);
    vec3 base=mix(vec3(.087,.156,.245),vec3(.013,.029,.073),smoothstep(.0,.78,h));
    vec3 billow=mix(vec3(.155,.228,.313),vec3(.026,.048,.088),cloud);
    billow+=vec3(.048,.062,.077)*(vapor-.43);
    vec3 col=mix(base,billow,smoothstep(.23,.60,mass));
    col+=vec3(.27,.36,.44)*(.62*forward+.79*rim)*max(.08,1.-cloud*.97);
    float veil=1.-smoothstep(.2,.75,mass);
    col+=vec3(.72,.81,.91)*veil*(.40*pow(mu,310.)+.76*smoothstep(.99976,.99989,mu));
    float haze=exp(-h*(6.+3.*vapor));
    col=mix(col,horizon,haze);
    col*=shipExposure(exposure);
    col+=(fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.00584))))-.5)/255.;
    gl_FragColor=vec4(col,1.);
  }`;

