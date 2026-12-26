// Compatibility adapter for level628 GO179. The signal enables listeners only.
// Cutscene-end / start filters own the two groups of one-shot players. All
// voices are pre-existing, decoded samples supplied by the source contract.
import {terminalMix} from './terminalTimeline.js';

const matches=(rule,kind,value)=>rule.kind===kind&&rule.value===value;
const finiteVec=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));
const pair=v=>Array.isArray(v)&&v.length===2&&v.every(Number.isFinite)&&v[1]>=v[0];
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const spread=(x,d)=>Number.isFinite(x)&&Number.isFinite(d)&&d>=0&&x>d;
const validCurve=c=>Array.isArray(c?.keys)&&c.keys.length>0&&c.keys.every((k,i)=>
  Array.isArray(k)&&k.length===7&&k.every(Number.isFinite)&&k[4]===0&&(!i||k[0]>c.keys[i-1][0]));

export class TerminalShaker {
  constructor(data,{context,mixer,audio,camera,indoor,shake,random=Math.random,onReceipt}={}){
    this.data=data;this.context=context;this.mixer=mixer;this.audio=audio;
    this.camera=camera;this.indoor=indoor;this.shake=shake;this.random=random;this.onReceipt=onReceipt;
    this.armed=false;this.ready=false;this.disposed=false;
    this.active=new Map();this.groups=new Set();this.voices=new Set();
  }

  async prepare(){
    const d=this.data,r=d?.reaction;
    if(this.disposed||d?.schema!==1||d.scope!=='terminal-shaker-compatibility'||d.missionCallbacksAuthorized!==false||
       d.target!==179||d.provider!==35182||d.level!==628||r?.filter!==35180||r.pid!==35181||
       typeof this.shake!=='function'||typeof this.camera!=='function'||typeof this.indoor!=='function')
      throw Error('Incomplete Terminal shaker consumers');
    const context=this.context;
    if(!context?.createBufferSource||!context.createGain||!context.createStereoPanner)
      throw Error('Terminal shaker WebAudio unavailable');
    const ids=new Set();
    if(d.players?.length!==3||d.controllers?.length!==2||r.bank!==290||r.destination!==6027||
       !pair(r.count)||!r.count.every(Number.isInteger)||r.count[0]<1||r.count[1]>8||
       !pair(r.delay)||r.delay[0]<0||r.pan?.length!==4||
       !r.pan.every((v,i)=>Number.isFinite(v)&&Math.abs(v)<=1&&(!i||v>=r.pan[i-1])))
      throw Error('Invalid Terminal shaker rules');
    const first=d.controllers.find(c=>c.pid===35369),second=d.controllers.find(c=>c.pid===35107);
    if(!first||!second||first.group!==35111||second.group!==35094||
       !matches(first.start,'cutsceneEnd','Final_trkv_1')||!matches(first.stop,'cutsceneStart','Final_trkv_2')||
       !matches(second.start,'cutsceneEnd','Final_trkv_2')||!matches(second.stop,'interactiveTrigger','Mortar_Crane_Play'))
      throw Error('Invalid Terminal shaker controllers');
    this.mixer.destination(r.destination);
    for(const p of d.players){
      const group=d.controllers.find(g=>g.pid===p.controller);
      if(!group?.members?.includes(p.pid)||group.group!==p.group||group.mixer!==p.destination||
         ![35163,35185,35115].includes(p.pid)||ids.has(p.pid)||!finiteVec(p.position)||
         p.radius!==100||p.maxDistance!==500||p.delay!==({35163:10,35185:38,35115:2})[p.pid]||
         p.controller!==(p.pid===35115?35107:35369)||!digest(p.sourceSHA256)||
         !spread(p.gain,p.gainSpread)||!pair(p.pitch)||p.pitch[0]<=0||p.bank!==292||
         !validCurve(p.attenuation)||!validCurve(p.emission))
        throw Error('Unbound Terminal one-shot player');
      ids.add(p.pid);
      this.mixer.destination(p.destination);
      // Validate weighted keys and both source curves before GO179 can arm.
      terminalMix(p.attenuation,0);terminalMix(p.emission,0);
    }
    const clips=[];
    for(const key of [292,r.bank]){
      const bank=d.banks?.[key];
      if(!bank||bank.pid!==key||!digest(bank.sha256)||!spread(bank.volume,bank.volumeSpread)||
         !spread(bank.pitch,bank.pitchSpread)||bank.clips?.length!==(key===292?1:5)||new Set(bank.clips).size!==bank.clips.length)
        throw Error('Missing Terminal shaker bank '+key);
      for(const id of bank.clips){
        const clip=d.clips?.[id];
        if(!clip?.url||!digest(clip.sha256)||!digest(clip.sourceSHA256)||!Number.isFinite(clip.seconds)||!(clip.seconds>0))
          throw Error('Missing Terminal shaker recording '+id);
        clips.push(clip);
      }
    }
    if(new Set(clips.map(c=>c.url)).size!==6)throw Error('Duplicate Terminal shaker recording');
    if(!await this.audio.prepare(clips)||this.disposed)return false;
    for(const c of clips){
      const b=this.audio.buffers.get(c.url);
      if(!b||!Number.isFinite(b.duration)||Math.abs(b.duration-c.seconds)>.02)throw Error('Terminal shaker clip duration mismatch');
    }
    this.ready=true;
    return true;
  }

  setActive(target,value){
    if(this.disposed||!this.ready||target!==this.data.target||typeof value!=='boolean')return false;
    if(value&&this.context.state!=='running')return false;
    if(!value)this.stopAll();
    this.armed=value;
    this.onReceipt?.({kind:'shaker',active:value,provider:this.data.provider,players:this.data.players.map(p=>p.pid),at:this.context.currentTime});
    return true;
  }

  event(kind,value){
    if(!this.armed||this.disposed)return false;
    const at=this.context.currentTime;
    let matched=false;
    for(const controller of this.data.controllers){
      if(matches(controller.stop,kind,value)){
        matched=true;this.stopGroup(controller.pid);
        this.onReceipt?.({kind:'stopGroup',controller:controller.pid,at});
      }
      if(matches(controller.start,kind,value)){
        matched=true;
        if(this.groups.has(controller.pid))continue;
        this.groups.add(controller.pid);
        for(const player of this.data.players)if(player.controller===controller.pid){
          const due=at+player.delay;
          this.active.set(player.pid,{player,due});
          this.onReceipt?.({kind:'schedule',controller:controller.pid,player:player.pid,at,due});
        }
      }
    }
    return matched;
  }

  update(){
    if(!this.armed||this.disposed||this.context.state!=='running')return 0;
    const now=this.context.currentTime;
    let count=0;
    for(const [id,{player,due}] of this.active)if(now>=due){
      this.active.delete(id);
      try {this.emit(player,now,due);count++;}
      catch(error){this.stopAll();this.armed=false;throw error;}
    }
    return count;
  }

  range(lo,hi){return lo+(hi-lo)*this.random();}

  voice(controller,bankID,destination,at,gain,pan,pitch){
    const bank=this.data.banks[bankID];
    const clip=bank.clips[Math.floor(this.random()*bank.clips.length)];
    const buffer=this.audio.buffers.get(this.data.clips[clip].url);
    if(!buffer)throw Error('Terminal shaker recording no longer available');
    const c=this.context,source=c.createBufferSource(),volume=c.createGain(),stereo=c.createStereoPanner();
    const row={controller,source,release:()=>{
      if(!this.voices.delete(row))return;
      source.onended=null;source.disconnect();volume.disconnect();stereo.disconnect();
    }};
    this.voices.add(row);
    try{
      source.buffer=buffer;source.playbackRate.value=pitch;
      volume.gain.value=Math.max(0,gain);stereo.pan.value=clamp(pan,-1,1);
      source.connect(volume);volume.connect(stereo);stereo.connect(this.mixer.destination(destination));
      source.onended=row.release;
      source.start(at);
    }catch(error){row.release();throw error;}
    return {clip,at,destination};
  }

  emit(p,at,due){
    const {position,right}=this.camera()||{},indoor=this.indoor();
    if(!finiteVec(position)||!finiteVec(right)||typeof indoor!=='boolean')throw Error('Terminal shaker has no live listener');
    const delta=p.position.map((x,i)=>x-position[i]),distance=Math.hypot(...delta);
    const pan=delta.reduce((s,v,i)=>s+v*right[i],0)/Math.max(distance,1e-6);
    const gain=(p.gain+this.range(-p.gainSpread,p.gainSpread))*terminalMix(p.attenuation,clamp(distance/p.maxDistance,0,1));
    const explosion=this.voice(p.controller,p.bank,p.destination,at,gain,pan,this.range(...p.pitch));
    const strength=clamp(1-distance/p.radius,0,1);
    const reaction=this.data.reaction,debris=[];
    if(strength>0){
      if(this.shake(strength,{player:p.pid,distance,at})!==true)throw Error('Terminal camera shake not consumed');
      if(indoor){
        const [lo,hi]=reaction.count, [left,a,b,rightEdge]=reaction.pan;
        const count=Math.floor(this.range(lo,hi+1));
        const bank=this.data.banks[reaction.bank];
        for(let i=0;i<count;i++){
          const pan=this.random()<.5?this.range(left,a):this.range(b,rightEdge);
          const pitch=bank.pitch+this.range(-bank.pitchSpread,bank.pitchSpread);
          const gain=(bank.volume+this.range(-bank.volumeSpread,bank.volumeSpread))/count;
          debris.push(this.voice(p.controller,reaction.bank,reaction.destination,at+this.range(...reaction.delay),gain,pan,pitch));
        }
      }
    }
    this.onReceipt?.({kind:'oneShot',at,due,player:p.pid,distance,indoor,strength,explosion,debris,compatibility:true});
  }

  stopGroup(controller){
    this.groups.delete(controller);
    for(const [id,row] of this.active)if(row.player.controller===controller)this.active.delete(id);
    for(const row of this.voices)if(row.controller===controller){try{row.source.stop();}catch{}row.release();}
  }
  stopAll(){for(const id of this.groups)this.stopGroup(id);this.active.clear();}
  dispose(){this.stopAll();this.disposed=true;this.armed=false;this.ready=false;}
}
