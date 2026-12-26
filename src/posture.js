// APK 0.1.256: 0x670da74 / 0x670dcdc; SourceStance.bin 0x670dfdc.
import { coverDistance } from './flight.js';
export const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const f=Math.fround,step=1/60;
const TILT={step:f(.22),max:f(.6),back:f(.6)};   // 离线端空载值 (InertiaTiltCurve / TiltInertiaMaxSpeed / InertiaBackwardCoef), 随负重变 (inertia.js params.tilt)
function tick(s,target,brace,mode,k=TILT){
  const cur=s[1],oldBrace=s[4];
  s[7]=f(f(s[7]+f(f(s[6]-f(cur*oldBrace))*f(-.05)))*.5);s[6]=f(s[6]+s[7]);
  const diff=f(brace-oldBrace);s[4]=f(diff*diff)<f(1e-8)?brace:f(oldBrace+clamp(diff,f(-1/12),f(1/12)));
  if(mode===2){s[1]=target;return;}
  const gap=f(Math.abs(cur-target));if(gap<=f(1e-8))return;
  if(mode===1){s[3]=0;s[1]=gap>f(.001)?f(cur+f(f(target-cur)*f(1/6))):target;s[2]=target;return;}
  let speed=s[3],prior=s[2];
  if(prior!==target){
    if(Math.abs(speed)>k.step)speed=f(speed+(speed<0?k.step:-k.step));
    else {speed=0;s[2]=prior=target;}
  }else{
    let braking=0;
    for(let v=speed;v>0;v=f(v-k.step))braking=f(braking+f(f(v*25)*f(step)));
    let remain=f(f(gap-braking)+f(.1));
    const acc=target===0?(f(cur*remain)<0?k.back:-k.back):(remain<0?-1:1);
    speed=clamp(f(speed+f(acc*k.step)),-k.max,k.max);
  }
  s[3]=speed;const delta=f(f(speed*(prior<0?-25:25))*f(step));
  if(gap>Math.abs(delta))s[1]=clamp(f(cur+delta),-5,5);else{s[1]=target;s[3]=0;}
}
export class LeanState {
  constructor(){this.state=new Float32Array(10);this.k=TILT;this.reset();}
  tune(t){this.k={step:f(t.step),max:f(t.max),back:f(t.back)};}
  reset(){this.state.fill(0);this.state[4]=this.state[5]=1;this.time=0;}
  update(target,dt,brace=1,mode=0){
    const s=this.state;target=f(clamp(target,-5,5));brace=f(brace);dt=f(clamp(dt,0,1/12));
    if(target===0&&s[1]===0&&Math.abs(s[6])<f(.0001)&&Math.abs(s[7])<f(.0001)){this.reset();return 0;}
    this.time+=dt;while(this.time+1e-8>=step){tick(s,target,brace,mode,this.k);this.time=Math.max(0,this.time-step);}
    s[0]=s[1];s[8]=s[6];s[5]=s[4];
    if(this.time>1e-8){const next=s.slice();tick(next,target,brace,mode,this.k);const k=f(this.time/step);
      s[0]=f(s[1]+f(f(next[1]-s[1])*k));s[8]=f(s[6]+f(f(next[6]-s[6])*k));s[5]=f(s[4]+f(f(next[4]-s[4])*k));}
    if(mode===2)s[0]=target;return s[0];
  }
  get roll(){return this.state[0]*this.state[5];}
}
export class StanceView {
  constructor(buffer){const d=new DataView(buffer);if(d.getUint32(0,true)!==0x54534645||d.getUint32(4,true)!==2||d.getUint32(8,true)!==21||d.getUint32(12,true)!==21||d.getUint32(16,true)!==13||buffer.byteLength!==321068)throw Error('Invalid APK stance table');this.data=new Float32Array(buffer,20);}
  static async load(base){const r=await fetch(base+'/stance.bin');if(!r.ok)throw Error('APK stance table missing');return new StanceView(await r.arrayBuffer());}
  sample(stance,lean,pitch,out=new Float32Array(14)){
    const x=clamp(stance*20,0,20),y=clamp((lean+5)*2,0,20),z=clamp((pitch+90)/15,0,12),a=[Math.floor(x),Math.floor(y),Math.floor(z)],k=[x-a[0],y-a[1],z-a[2]];out.fill(0);
    for(let iz=0;iz<2;iz++)for(let ix=0;ix<2;ix++)for(let iy=0;iy<2;iy++){
      const w=(iz?k[2]:1-k[2])*(ix?k[0]:1-k[0])*(iy?k[1]:1-k[1]);if(!w)continue;
      const at=((Math.min(12,a[2]+iz)*21+Math.min(20,a[0]+ix))*21+Math.min(20,a[1]+iy))*14;
      for(let j=0;j<14;j++)out[j]+=this.data[at+j]*w;
    }
    const n=Math.hypot(out[10],out[11],out[12],out[13]);if(n>1e-8)for(let j=10;j<14;j++)out[j]/=n;else out[13]=1;
    return out;
  }
}
// Sweep the eye and its near-plane margin along the complete lean displacement.
export function leanClearance(map,origin,offset,yaw){
  const length=Math.hypot(offset.x,offset.y,offset.z);if(length<1e-6)return 1;
  const dir={x:offset.x/length,y:offset.y/length,z:offset.z/length},c=Math.cos(yaw),s=Math.sin(yaw);let fraction=1;
  for(const [side,up] of [[0,0],[-.075,0],[.075,0],[0,-.075],[0,.075]]){
    const p={x:origin.x+c*side,y:origin.y+up,z:origin.z-s*side};
    const hit=coverDistance(p,dir,map,length+.04);if(Number.isFinite(hit))fraction=Math.min(fraction,Math.max(0,(hit-.04)/length));
  }return fraction;
}
// Speeds from original prone root travel / 1.6s, in m/s; animation phase is distance driven.
export const PRONE_SPEEDS=[.5,Math.SQRT2*.2875,.25,Math.SQRT2*.2815104127,.4,Math.SQRT2*.25,.25,Math.SQRT2*.2875];
export function proneGait(mx,mz){const angle=(Math.atan2(mx,mz)*180/Math.PI+360)%360,f=angle/45,i=Math.floor(f),k=f-i;return {v:PRONE_SPEEDS[i]*(1-k)+PRONE_SPEEDS[(i+1)%8]*k,T:1.6};}

// Emit source events crossed in (from, to], including wraps; never re-fire an event at the boundary.
export function motionEvents(clip,from,to,loop=true){
  if(!clip?.events?.length||!(to>from))return [];
  const result=[],duration=clip.duration;
  for(let cycle=loop?Math.floor(from):0;cycle<=(loop?Math.floor(to):0);cycle++)for(const e of clip.events){
    const at=cycle+e.time/duration;
    if(at>from+1e-9&&at<=to+1e-9)result.push({...e,phase:at});
  }
  return result.sort((a,b)=>a.phase-b.phase);
}
