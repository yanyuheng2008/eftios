import {TerminalTimeline,parseTerminalCurve,terminalClipTime,sampleTerminalCurve} from './terminalTimeline.js';
import {TerminalAudio} from './terminalAudio.js';
import {TerminalEnvironment,TerminalSourceMixer,TerminalMixerEvents} from './terminalEnvironment.js';
import {TerminalShaker} from './terminalShaker.js';
import {TerminalScene} from './terminalScene.js';
import {terminalBytes,terminalInflate,terminalJSON} from './terminalAssets.js';

export async function loadTerminalIntro(url,{sha256,nativeSourceURL}={}) {
  const base=new URL('.',url).href,manifest=await terminalJSON(url,sha256);
  if(nativeSourceURL)await terminalBytes(nativeSourceURL,manifest.source.sha256);
  manifest.curves={};
  for(const [id,row] of Object.entries(manifest.curveIndex)) {
    const bytes=await terminalBytes(new URL(row.url,base).href,row.sha256);
    if(bytes.byteLength!==row.bytes)throw Error('Terminal curve stored-size mismatch: '+id);
    const decoded=await terminalInflate(bytes);
    if(decoded.byteLength!==row.decodedBytes)throw Error('Terminal curve decoded-size mismatch: '+id);
    manifest.curves[id]=parseTerminalCurve(decoded);
  }
  manifest.audio=manifest.audio.map(row=>({...row,url:new URL(row.url,base).href}));
  if(manifest.audioContract)manifest.audioContractData=await terminalJSON(new URL(manifest.audioContract.url,base).href,manifest.audioContract.sha256);
  if(manifest.shaker){
    const data=manifest.shakerData=await terminalJSON(new URL(manifest.shaker.url,base).href,manifest.shaker.sha256);
    for(const clip of Object.values(data.clips))clip.url=new URL(clip.url,base).href;
  }
  return {manifest,baseURL:manifest.scenePath?new URL(manifest.scenePath,base).href:base};
}

export function terminalRowTakeover(world,shadows,owner,onReset) {
  if(typeof shadows?.reset!=='function')throw Error('Terminal static shadow invalidation unavailable');
  let acquired=false;
  const reset=phase=>{
    const cachedBefore=[!!shadows.live?.[1],!!shadows.live?.[2]];
    shadows.reset();
    onReset?.({phase,cachedBefore,cachedAfter:[!!shadows.live?.[1],!!shadows.live?.[2]]});
  };
  return {
    hide(ids,identity){const ok=world.setHiddenRows(owner,ids,identity);if(ok){acquired=true;reset('takeover');}return ok;},
    restore(){if(!acquired)return true;const ok=world.restoreHiddenRows(owner);if(ok){acquired=false;reset('restore');}return ok;},
    acquired:()=>acquired,
  };
}

// Explicit callbacks keep class methods bound. The owner token lives as long as
// this one scene, so cancellation cannot restore another system's hidden rows.
export function terminalIntroHost({manifest,baseURL,world,scene,bakedLighting,shadows,audioContext,audioDestination,
  aspect=1,signal,fade,onStarted,onCompleted,onBlocked,onPrepared,onStaticShadowReset,
  audioEngine,listener,allowAudioCompatibility=false,onEnvironmentReceipt,onMixerEventReceipt,onSignal,
  readCamera,shakeCamera,onShakerReceipt}) {
  if(allowAudioCompatibility&&manifest.missionCallbacksAuthorized!==false)throw Error('Compatibility audio is diagnostic-only');
  const contract=manifest.audioContractData;
  const mixer=allowAudioCompatibility?new TerminalSourceMixer(audioContext,audioDestination,contract?.mixer):null;
  const environment=mixer?new TerminalEnvironment(contract,mixer,{audio:audioEngine,listener,allowCompatibility:true,onReceipt:onEnvironmentReceipt}):null;
  const route=mixer?track=>{const row=contract.routing[String(manifest.audioContract.sourceAudio)]?.tracks[track.name];
    if(!row||!row.group||row.unresolved)throw Error('Unresolved source track routing '+track.name);
    return {destination:mixer.destination(row.group),gain:row.gain};}:null;
  const owner=Symbol('TerminalIntroRows'),audio=new TerminalAudio(audioContext,audioDestination,route);
  const shaker=mixer&&manifest.shakerData?new TerminalShaker(manifest.shakerData,{
    context:audioContext,mixer,audio,camera:readCamera,shake:shakeCamera,
    indoor:()=>audioEngine.terminalEnvironment(listener,null,owner,true).indoor,onReceipt:onShakerReceipt
  }):null;
  const mixerEvents=mixer?new TerminalMixerEvents(contract,mixer,{
    gameObject:(id,active)=>shaker?.setActive(id,active)===true,onReceipt:onMixerEventReceipt
  }):null;
  const takeover=terminalRowTakeover(world,shadows,owner,onStaticShadowReset);
  let castersAcquired=false;
  const source=new TerminalScene({scene,baseURL,bakedLighting,signal:row=>{onSignal?.(row);return environment?.signal(row)===true||mixerEvents?.signal(row)===true||signal?.(row)===true;},fade,
    hideWorldRows:(ids,identity)=>takeover.hide(ids,identity),restoreWorldRows:()=>takeover.restore()});
  const dispose=()=>{if(castersAcquired){shadows.removeExternalCasters(owner);castersAcquired=false;}shaker?.dispose();audio.dispose();environment?.dispose();mixerEvents?.dispose();mixer?.dispose();source.dispose();};
  const host={
    async prepare(m) {
      try {
        const ready=await source.prepare(m);
        if(shadows?.addExternalCasters?.(owner,()=>source.shadowCasters())!==true)throw Error('Terminal actual dynamic-shadow provider unavailable');
        castersAcquired=true;
        source.attachCamera(m.camera,aspect);
        if(!await audio.prepare(m.audio))throw Error('Terminal original audio preparation cancelled');
        if(shaker&&!await shaker.prepare())throw Error('Terminal shaker preparation cancelled');
        // Apply genuine source t=0 pose before taking the audio clock, avoiding
        // a visible bind pose or advancing content during GPU warm-up.
        const outputs=m.tracks.map(track=>({track:track.id,bindings:track.bindings,layers:track.clips.flatMap(row=>{
          const native=m.curves[row.source],active=terminalClipTime(row,0,native);
          return active&&active.weight>0?[{source:row.source,values:sampleTerminalCurve(native,active.time),weight:active.weight,time:active.time,playable:row.playable}]:[];
        })}));
        const applied=source.applyFrame({id:m.id,sequence:0,time:0,outputs});
        if(!applied.complete)throw Error('Terminal source opening pose failed');
        await onPrepared?.(source);
        return ready;
      } catch(error){dispose();throw error;}
    },
    startAudio:tracks=>{if(mixerEvents&&mixerEvents.cutsceneStarted(manifest.id)!==true)throw Error('Unimplemented source cutscene-start mixer event');return audio.start(tracks);},applyFrame:frame=>source.applyFrame(frame),signal:row=>source.signal(row),
    completeOutputs:()=>source.completeOutputs()&&(!shaker||shaker.event('cutsceneEnd',manifest.id)),
    onStarted,onCompleted,onBlocked,
    dispose
  };
  return {player:new TerminalTimeline(manifest,host),host,source,audio,mixer,environment,mixerEvents,shaker,owner,isAcquired:takeover.acquired,isShadowAcquired:()=>castersAcquired};
}
