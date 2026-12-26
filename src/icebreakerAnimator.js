// Two source AnimatorController graphs, not guessed hatch angles or resampled
// clips. Streamed cubic / dense / constant sampling is shared with Timeline.
import * as THREE from '../lib/three.module.js';
import { sampleTerminalCurve } from './terminalTimeline.js';
import { terminalUnityEuler } from './terminalScene.js';

const poseOf=t=>({p:new THREE.Vector3(...t.p),q:new THREE.Quaternion(...t.q).normalize(),s:new THREE.Vector3(...t.s)});
const compose=p=>new THREE.Matrix4().compose(p.p,p.q,p.s);
export class IcebreakerAnimator {
  constructor(data){
    this.data=data;this.rest=new Map(data.transforms.map(t=>[t.tr,poseOf(t)]));
    const root=data.transforms.find(t=>t.tr===data.root);
    this.outside=new THREE.Matrix4().set(...root.world).multiply(compose(this.rest.get(root.tr)).invert());
    this.reset();
  }
  reset(){this.time=0;this.state=this.data.initialState;this.stateTime=0;this.params={...this.data.parameters};this.blend=null;this.log=[];this.renderPose();}
  duration(index=this.state){const s=this.data.states[index],c=this.data.clips[s.clip];return c?c.stop-c.start:0;}
  eligible(t){return t.conditions.every(c=>this.params[c.parameter]===c.value);}
  transition(){
    if(this.blend)return false;
    const s=this.data.states[this.state],t=s.transitions.find(t=>this.eligible(t)&&(!t.hasExit||this.stateTime+1e-9>=t.exit*this.duration()));
    if(!t)return false;
    const duration=t.fixed?t.duration:t.duration*this.duration();
    this.blend=duration>0?{state:this.state,time:this.stateTime,elapsed:0,duration}:null;
    this.log.push({time:this.time,from:this.state,to:t.to,duration});this.state=t.to;this.stateTime=0;return true;
  }
  advanceTo(time){
    if(!Number.isFinite(time)||time<this.time-1e-8)throw Error('Invalid source Animator clock');
    let remaining=Math.max(0,time-this.time),guard=0;
    while(true){
      if(++guard>1000)throw Error('Source Animator transition loop');
      if(this.transition())continue;
      if(remaining<=1e-10)break;
      let step=remaining;
      if(this.blend)step=Math.min(step,this.blend.duration-this.blend.elapsed);
      else for(const t of this.data.states[this.state].transitions)if(t.hasExit&&this.eligible(t)){
        const wait=t.exit*this.duration()-this.stateTime;if(wait>1e-9)step=Math.min(step,wait);
      }
      this.time+=step;this.stateTime+=step;remaining-=step;
      if(this.blend){this.blend.elapsed+=step;this.blend.time+=step;if(this.blend.elapsed>=this.blend.duration-1e-9)this.blend=null;}
    }
    this.time=time;this.renderPose();return this;
  }
  event(name,time=this.time){
    this.advanceTo(time);let matched=false;
    for(const h of this.data.handlers)if(h.event===name){this.params[h.parameter]=h.value;matched=true;}
    if(matched)this.advanceTo(time);return matched;
  }
  evaluate(index,time){
    const nodes=new Map(this.data.transforms.map(t=>[t.tr,poseOf(t)])),materials=structuredClone(this.data.materials||{});
    const state=this.data.states[index],clip=this.data.clips[state.clip];
    if(clip){
      const span=clip.stop-clip.start,local=state.loop&&span>0?time%span:Math.min(span,Math.max(0,time));
      const values=sampleTerminalCurve(clip,clip.start+local*state.speed);
      for(const b of clip.bindings){
        const v=Array.from(values.subarray(b.offset,b.offset+b.width));
        if(b.type===4){
          const p=nodes.get(b.tr);if(!p)throw Error('Missing source animated transform');
          if(b.attribute===1)p.p.set(-v[0],v[1],v[2]);
          else if(b.attribute===3)p.s.fromArray(v);
          else {const q=b.attribute===2?new THREE.Quaternion(...v):terminalUnityEuler(v,b.customType);p.q.set(q.x,-q.y,-q.z,q.w).normalize();}
        }else if(b.type===23){
          if(b.component===null)materials[b.tr][b.property]=v[0];else materials[b.tr][b.property][b.component]=v[0];
        }else throw Error('Unsupported source animation binding');
      }
    }
    return {nodes,materials};
  }
  renderPose(){
    const pose=this.evaluate(this.state,this.stateTime);
    if(this.blend){
      const from=this.evaluate(this.blend.state,this.blend.time),u=this.blend.elapsed/this.blend.duration;
      for(const [id,p] of pose.nodes){const a=from.nodes.get(id);p.p.lerpVectors(a.p,p.p,u);p.q.slerpQuaternions(a.q,p.q,u);p.s.lerpVectors(a.s,p.s,u);}
      for(const [id,props] of Object.entries(pose.materials))for(const [key,value] of Object.entries(props)){
        const a=from.materials[id][key];props[key]=Array.isArray(value)?value.map((v,i)=>a[i]+(v-a[i])*u):a+(value-a)*u;
      }
    }
    this.pose=pose;this.worlds=new Map();
    for(const t of this.data.transforms){
      const parent=t.tr===this.data.root?this.outside:this.worlds.get(t.parent);
      if(!parent)throw Error('Missing source Animator parent');
      this.worlds.set(t.tr,parent.clone().multiply(compose(pose.nodes.get(t.tr))));
    }
  }
}
