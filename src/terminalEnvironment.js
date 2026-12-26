// The real source room drives the existing indoor/outdoor recording selector.
// This is a documented compatibility projection, not native spatial DSP parity.
const rooms=new WeakMap();
export function terminalListenerRoom(listener){return rooms.get(listener)?.indoor;}
export function setTerminalListenerRoom(listener,owner,value){
  if(!listener||!owner)throw Error('Missing Terminal audio listener owner');
  const previous=rooms.get(listener);
  if(previous&&previous.owner!==owner)throw Error('Terminal audio listener is already owned');
  if(value===null){if(previous?.owner===owner)rooms.delete(listener);return true;}
  if(typeof value.indoor!=='boolean'||!Number.isInteger(value.room))throw Error('Invalid source audio room');
  rooms.set(listener,{...value,owner});return true;
}

// Source topology and every snapshot's volume/mute values are used verbatim.
// Non-volume Unity DSP is deliberately reported, not marked as implemented.
export class TerminalSourceMixer {
  constructor(context,destination,data){
    if(!context?.createGain||!data?.groups?.length)throw Error('Source mixer unavailable');
    this.context=context;this.data=data;this.nodes=new Map();this.overrides=new Map();this.disposed=false;
    for(const g of data.groups){
      if(!Number.isInteger(g.pid)||this.nodes.has(g.pid)||g.solo)throw Error('Unsupported source mixer group');
      this.nodes.set(g.pid,context.createGain());
    }
    for(const g of data.groups){
      const parent=g.parentConstantIndex<0?destination:this.nodes.get(data.groups[g.parentConstantIndex]?.pid);
      if(!parent)throw Error('Missing source mixer parent');this.nodes.get(g.pid).connect(parent);
    }
    try{this.applySnapshot(data.start,0);}catch(error){this.dispose();throw error;}
  }
  applySnapshot(name,duration){
    const snapshot=this.data.snapshots[name];
    if(this.disposed||!snapshot||!Number.isFinite(duration)||duration<0)throw Error('Invalid source snapshot');
    const now=this.context.currentTime;
    const values=this.data.groups.map(g=>{
      const db=this.overrides.get(g.volumeIndex)??snapshot.values[g.volumeIndex];
      if(!Number.isFinite(db))throw Error('Invalid source snapshot volume');
      return g.mute?0:Math.pow(10,db/20);
    });
    for(let i=0;i<this.data.groups.length;i++){
      const g=this.data.groups[i],param=this.nodes.get(g.pid).gain,to=values[i];
      // Unity exposed-parameter overrides outlive snapshot transitions.
      if(this.overrides.has(g.volumeIndex))continue;
      param.cancelScheduledValues(now);param.setValueAtTime(Math.max(0,param.value),now);
      if(duration>0&&to>0&&param.value>0)param.exponentialRampToValueAtTime(to,now+duration);
      else if(duration>0)param.linearRampToValueAtTime(to,now+duration);
      else param.setValueAtTime(to,now);
    }
    this.snapshot=name;return {snapshot:name,groupsApplied:this.nodes.size-this.overrides.size,overridesRetained:this.overrides.size,duration,mode:'source-volume-only',
      unsupportedPitchGroups:this.data.groups.filter(g=>snapshot.values[g.pitchIndex]!==1).map(g=>g.pid)};
  }
  fadeParameter(name,db,duration){
    const index=this.data.exposedParameters[name],group=this.data.groups.find(g=>g.volumeIndex===index);
    if(this.disposed||!group||!Number.isFinite(db)||!Number.isFinite(duration)||duration<0)throw Error('Unsupported source exposed mixer parameter '+name);
    const param=this.nodes.get(group.pid).gain,now=this.context.currentTime,to=group.mute?0:10**(db/20),from=Math.max(0,param.value);
    param.cancelScheduledValues(now);param.setValueAtTime(from,now);
    if(duration>0&&from>0&&to>0)param.exponentialRampToValueAtTime(to,now+duration);
    else if(duration>0)param.linearRampToValueAtTime(to,now+duration);
    else param.setValueAtTime(to,now);
    this.overrides.set(index,db);
    return {parameter:name,parameterIndex:index,group:group.pid,db,duration,fromGain:from,toGain:to,at:now,applied:true,compatibility:true};
  }
  destination(pid){
    const node=this.nodes.get(pid);if(this.disposed||!node)throw Error('Unknown source audio group '+pid);
    let group=this.data.groups.find(g=>g.pid===pid);const seen=new Set();
    while(group){
      if(seen.has(group.pid))throw Error('Cyclic source mixer group');seen.add(group.pid);
      if(Object.values(this.data.snapshots).some(s=>s.values[group.pitchIndex]!==1))throw Error('Unsupported source mixer pitch: '+group.name);
      group=group.parentConstantIndex<0?null:this.data.groups[group.parentConstantIndex];
    }
    return node;
  }
  dispose(){if(this.disposed)return;this.disposed=true;for(const node of this.nodes.values())node.disconnect();this.nodes.clear();}
}

// Source global-event fanout: each existing consumer is attempted. A successful
// fade does not stand in for the actual ExplosionShaker activation consumer.
export class TerminalMixerEvents {
  constructor(contract,mixer,{gameObject,onReceipt}={}){this.rules=contract.mixerEvents||[];this.mixer=mixer;this.gameObject=gameObject;this.onReceipt=onReceipt;this.disposed=false;}
  emit(kind,value){
    if(this.disposed)return false;
    const rules=this.rules.filter(r=>r.kind===kind&&r.value===value);if(!rules.length)return false;
    const actions=[];let complete=true;
    for(const rule of rules)for(const h of rule.handlers){
      if(h.kind==='mixerFade')actions.push({source:h.pid,...this.mixer.fadeParameter(h.parameter,h.db,h.duration)});
      else if(h.kind==='gameObjectState'){
        const applied=this.gameObject?.(h.target,h.active)===true;complete&&=applied;
        actions.push({source:h.pid,kind:h.kind,target:h.target,active:h.active,consumer:h.consumer,applied});
      }else{complete=false;actions.push({source:h.pid,kind:h.kind,applied:false});}
    }
    this.onReceipt?.({kind,value,complete,compatibility:true,actions});return complete;
  }
  signal(row){const call=row?.calls?.length===1&&row.calls[0];return call?.method==='OnSignalEmit'&&call.mode===5&&call.state===2?this.emit('signal',call.stringArgument):false;}
  cutsceneStarted(id){return this.emit('cutsceneStart',id);}
  dispose(){this.disposed=true;}
}

export class TerminalEnvironment {
  constructor(contract,mixer,{audio,listener,allowCompatibility=false,onReceipt}={}){
    if(contract?.schema!==1||contract.scope!=='diagnostic-volume-room-compatibility')throw Error('Invalid Terminal audio contract');
    this.contract=contract;this.mixer=mixer;this.audio=audio;this.listener=listener;
    this.allowed=allowCompatibility;this.onReceipt=onReceipt;this.owner=Symbol('TerminalSourceRoom');this.disposed=false;
  }
  signal(row){
    if(this.disposed||!this.allowed)return false;
    if(row?.calls?.length!==1)return false;
    const call=row.calls[0];
    if(call.method!=='OnSignalEmit'||call.mode!==5||call.state!==2)return false;
    const spec=this.contract.environment.switches.find(s=>s.event===call.stringArgument);
    if(!spec)return false; // The custom-ambient GameObject action is not a no-op.
    if(!this.audio?.terminalEnvironment||!this.listener)return false;
    const env=this.contract.environment,reset=spec.mode===2;
    const normal=this.audio.terminalEnvironment(this.listener,null,this.owner,true);
    const indoor=reset?normal.indoor:spec.mode===0;
    const room=reset?null:(indoor?env.indoor:env.outdoor);
    const applied=this.mixer.applySnapshot(indoor?'Indoor':'Outdoor',env.transition);
    this.audio.terminalEnvironment(this.listener,reset?null:{indoor,room,source:env.rooms[String(room)]},this.owner);
    const receipt={event:spec.event,compatibility:true,room,indoor,...applied,
      customAmbientRequested:spec.customAmbient,customAmbientApplied:false,
      unsupported:this.contract.unsupported};
    this.lastReceipt=receipt;this.onReceipt?.(receipt);return true;
  }
  dispose(){if(this.disposed)return;this.disposed=true;
    if(this.listener)this.audio?.terminalEnvironment?.(this.listener,null,this.owner);}
}
