// 516/9441 配电箱。HandlerLamp 9046 打开备用灯，9501 关四组主灯，二者都没有重复切换标志。
// 主灯和备用灯共用一套材质和感光设置，换体积时保持材质引用的 uniform 对象不变。
import {loadLampVolume} from './lampvolume.js';

// 灯管、屏幕也跟随原场景 MeshRenderer 分组。六种共享材质有例外实例，
// 保留这些实例的世界包围盒，即使静态合批后仍能按世界坐标保留其自发光。
function bindEmitters(world, emitters){
  if(!world?.material||!emitters)return ()=>{};
  const dark={value:0},direct=[];
  for(const [name,boxes] of Object.entries(emitters)){
    const m=world.material(name);
    if(!m?.emissive)continue;
    if(!boxes.length){direct.push([m,m.emissiveIntensity]);continue;}
    const prev=m.onBeforeCompile, key=m.customProgramCacheKey.bind(m);
    const v=a=>'vec3('+a.map(x=>x.toFixed(3)).join(',')+')';
    const inside=boxes.map(b=>'all(lessThanEqual(abs(vSdcInPos-'+v(b.slice(0,3))+'),'+v(b.slice(3))+'))').join('||');
    m.customProgramCacheKey=()=>key()+'|lab-panel-'+name;
    m.onBeforeCompile=(shader,renderer)=>{
      prev.call(m,shader,renderer);
      shader.uniforms.sdcPanel=dark;
      shader.fragmentShader='uniform float sdcPanel;\n'+shader.fragmentShader.replace('#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\nif(sdcPanel>0.5&&!('+inside+'))totalEmissiveRadiance=vec3(0.0);');
    };
  }
  return on=>{
    dark.value=on?1:0;
    for(const [m,base] of direct)m.emissiveIntensity=on?0:base;
    world.offEmitters=on?emitters:null;
  };
}

function exchange(live, spare) {
  live.dispose();
  for(const k of ['count','atlas','dirAt','gAt','index','data','texture','indexTexture']){
    const v=live[k];live[k]=spare[k];spare[k]=v;
  }
  // 两份体积的采样网格相同，但合并后的块数、图集尺寸和方向段偏移不同。
  for(const k of ['sdcFIx','sdcFTx','sdcFT','sdcFK']){
    const a=live.uniforms[k],b=spare.uniforms[k];
    const v=a.value;a.value=b.value;b.value=v;
  }
  live.indexTexture.needsUpdate=live.texture.needsUpdate=true;
  live.t=0;live.cur=live.gun=null;
}

export function installLabEmergency(map, cfg, spare){
  const s=map.switches,live=map.bakedLighting,lamps=map.lightingConfig.lamps;
  if(s.emergency)return;
  if(!spare?.field||spare.paired!==live.paired||spare.cell!==live.cell||spare.range!==live.range||
    spare.dims.join()!==live.dims.join()||!spare.origin.equals(live.origin)||
    cfg.id!=='toggle_light_001'||!cfg.lamps.lit.length)throw Error('invalid emergency lighting');
  const [x,y,z]=cfg.p, panel=s.emergency={name:cfg.id,tip:'切换至应急照明',p:cfg.p,x,y,z,box:cfg.box,used:false};
  panel.boxes=map.pick?.s?.find(([p])=>Math.hypot(p[0]-x,p[1]-y,p[2]-z)<.003)?.[1];
  const {usable,use,reset}=s, initial=lamps.lit;
  const emit=bindEmitters(map.world,cfg.emitters);
  const set=on=>{
    exchange(live,spare);panel.used=on;lamps.lit=on?cfg.lamps.lit:initial;
    emit(on);
    map.addGlow?.();
  };
  s.usable=function*(card,raid){yield* usable.call(this,card,raid);if(!panel.used)yield panel;};
  s.use=function(n,raid){
    if(n!==panel)return use.call(this,n,raid);
    if(panel.used)return false;
    set(true);this.beep?.('entity_industrial_button',panel);return true;
  };
  s.reset=function(...args){
    if(panel.used)set(false);
    return reset.apply(this,args);
  };
}

export async function attachLabEmergency(map){
  try{
    const [cfg,spare]=await Promise.all([
      fetch(map.base+'/emergency.json').then(r=>{if(!r.ok)throw Error('emergency HTTP '+r.status);return r.json();}),
      loadLampVolume(map.base,{...map.lightingConfig.lamps,file:'lamps.emergency.bin'}),
    ]);
    installLabEmergency(map,cfg,spare);
  }catch(e){console.warn('lab emergency lighting',e);}
}
