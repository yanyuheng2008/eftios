import * as THREE from '../lib/three.module.js';
const q=new THREE.Quaternion();
// 直接在两个连续 Float32 关键帧间采样，按 Three 的 slerp 顺序运算。
// 只落一次最终四元数；极小角仍保留原算法在 slerp 内外的两次归一化。
function sampleRotation(d,i,j,t){
  const x=d[i],y=d[i+1],z=d[i+2],w=d[i+3];
  if(t===0)return q.set(x,y,z,w).normalize();
  let u=d[j],v=d[j+1],r=d[j+2],s=d[j+3];
  let c=w*s+x*u+y*v+z*r;
  if(c<0){c=-c;u=-u;v=-v;r=-r;s=-s;}
  if(c>=1)return q.set(x,y,z,w).normalize();
  const sin2=1-c*c;
  if(sin2<=Number.EPSILON){
    const a=1-t;
    return q.set(a*x+t*u,a*y+t*v,a*z+t*r,a*w+t*s).normalize().normalize();
  }
  const sn=Math.sqrt(sin2),theta=Math.atan2(sn,c);
  const a=Math.sin((1-t)*theta)/sn,b=Math.sin(t*theta)/sn;
  return q.set(x*a+u*b,y*a+v*b,z*a+r*b,w*a+s*b).normalize();
}
const clamp=x=>Math.max(0,Math.min(1,x));
const smooth=(a,b,rate,dt)=>a+(b-a)*-Math.expm1(-rate*dt);
export const WALK_DIRECTIONS=[0,40,90,135,180,225,270,320];
export const CARDINAL_DIRECTIONS=[0,90,180,270];
// UE local +X forward/+Y right becomes Three local +X forward/+Z right.
export function directionalClips(prefix,angle,weight=1){
  const dirs=prefix==='walk_aim'?WALK_DIRECTIONS:CARDINAL_DIRECTIONS;
  angle=(angle%360+360)%360;let i=dirs.findIndex(d=>d>angle);if(i<0)i=dirs.length;
  const a=dirs[i-1],b=i===dirs.length?360:dirs[i],k=(angle-a)/(b-a);
  return [[prefix+'_'+a,weight*(1-k)],[prefix+'_'+(b%360),weight*k]].filter(([,w])=>w>1e-7);
}
export class BodyMotion {
  constructor(meta,buffer){
    this.meta=meta;this.data=new Float32Array(buffer);this.n=meta.bones.length;
    for(const [name,c] of Object.entries(meta.clips))if(c.frames<1||c.offset<0||c.offset+c.frames*this.n*7>this.data.length||!(c.rate>0))throw Error('Invalid body clip '+name);
  }
  static async load(base,stem='bodymotion'){
    const [m,b]=await Promise.all([fetch(base+'/'+stem+'.json'),fetch(base+'/'+stem+'.bin')]);
    if(!m.ok||!b.ok)throw Error('Body motion data missing');
    return new BodyMotion(await m.json(),await b.arrayBuffer());
  }
  apply(character,name,phase,weight,loop=true){
    const clip=this.meta.clips[name];if(!clip)throw Error('Unknown body clip '+name);if(weight<=0)return;
    const t=loop?phase-Math.floor(phase):clamp(phase);
    const f=t*(clip.frames-1),i=Math.floor(f),a=f-i;
    const start=clip.offset+i*this.n*7,next=Math.min(i+1,clip.frames-1)*this.n*7+clip.offset;
    // 最热的一段: 位移直接按分量写 (和 MathUtils.lerp 同一算式, 逐位相同)
    const data=this.data,L=character.L,bones=character.bones,b=1-a,u=1-weight;
    for(let j=0,at=start,to=next;j<this.n;j++,at+=7,to+=7){
      L[j].slerp(sampleRotation(data,at+3,to+3,a),weight);const p=bones[j].position;
      p.x=u*p.x+weight*(data[at]*b+data[to]*a);p.y=u*p.y+weight*(data[at+1]*b+data[to+1]*a);p.z=u*p.z+weight*(data[at+2]*b+data[to+2]*a);
    }
  }
}
// Clip frames are source data. Transition rates and directional blending are port controller parameters.
export class BodyAnimator {
  constructor(bank){this.bank=bank;this.phase=0;this.move=0;this.crouch=0;this.run=0;this.sprint=0;this.angle=0;this.state='ground';this.time=0;this.grounded=true;this.initial=true;}
  update(ch,dt,s){
    const speed=Math.hypot(s.vx||0,s.vz||0),sy=Math.sin(s.yaw||0),cy=Math.cos(s.yaw||0);
    const f=-(s.vx||0)*sy-(s.vz||0)*cy,right=(s.vx||0)*cy-(s.vz||0)*sy;
    const grounded=s.grounded!==false&&!(s.jumpT>=0),sprinting=s.sprint===true;
    const targetAngle=speed>.05?Math.atan2(right,f)*180/Math.PI:this.angle;
    const delta=Math.atan2(Math.sin((targetAngle-this.angle)*Math.PI/180),Math.cos((targetAngle-this.angle)*Math.PI/180))*180/Math.PI;
    this.angle+=delta*(this.turned?-Math.expm1(-12*dt):1);if(speed>.05)this.turned=true;   // 第一次动: 方向直接到位
    this.move=smooth(this.move,clamp(speed/.35),12,dt);
    this.crouch=Number.isFinite(s.stance)?clamp(1-s.stance):smooth(this.crouch,s.crouch?1:0,6,dt);
    this.run=smooth(this.run,clamp((speed-2.2)/.5),10,dt);
    this.sprint=smooth(this.sprint,sprinting&&speed>.1?1:0,5.832,dt);
    if(Number.isFinite(s.phase))this.phase=s.phase;
    else if(grounded)this.phase+=dt/Math.max(.1,s.cycleDuration||1.633333)*clamp(speed/Math.max(.1,s.nominalSpeed||2.2));
    let state=this.state;this.time+=dt;
    if(!grounded&&this.grounded){state=s.jumpKind||(sprinting?'jump_sprint':speed>.5?'jump_move':'jump_idle');}
    else if(grounded&&!this.grounded)state='land_idle';
    else if(!grounded&&this.state.startsWith('jump_')&&this.time>=this.bank.meta.clips[this.state].duration)state='fall_loop';
    else if(grounded&&this.state==='land_idle'&&this.time>=this.bank.meta.clips.land_idle.duration)state='ground';
    if(state!==this.state){
      this.previousP=ch.bones.map(b=>b.position.clone());this.previousQ=ch.L.map(q=>q.clone());
      this.fade=0;this.state=state;this.time=0;
    }
    this.grounded=grounded;
    const c=this.crouch,m=this.move,sp=this.sprint;
    const layers=[['stance_stand_center',(1-c)*(1-m)],['stance_crouch_center',c*(1-m)],
      ...directionalClips('walk_aim',this.angle,m*(1-c)*(1-this.run)*(1-sp)),
      ...directionalClips('run_aim',this.angle,m*(1-c)*this.run*(1-sp)),
      ...directionalClips('crouch_aim',this.angle,m*c)];
    const side=clamp(Math.abs(right)/Math.max(.01,speed));
    const carry=s.melee?'melee':s.pistol?'pistol':'long';
    layers.push([carry,m*(1-c)*sp*(1-side)], [right<0?'sprint_left':'sprint_right',m*(1-c)*sp*side]);
    let total=0;
    for(const [name,w] of layers){if(w<=1e-7)continue;this.bank.apply(ch,name,this.phase,w/(total+w),true);total+=w;}
    this.layers=layers.filter(([,w])=>w>1e-4);
    if(this.state!=='ground'){
      const clip=this.bank.meta.clips[this.state],loop=this.state==='fall_loop';
      // Land recovers the grounded stride progressively; jump/fall cannot wrap into a second takeoff.
      const w=this.state==='land_idle'?1-clamp((this.time/clip.duration-.5)*2):1;
      this.bank.apply(ch,this.state,this.time/clip.duration,w,loop);
      this.layers.push([this.state,w]);
    }
    const proneBank=ch.lib?.proneMotion;
    if(proneBank&&(s.prone||s.poseTransition)){
      const transition=s.poseTransition,clip=transition?.clip;
      if(clip){this.crawl=0;proneBank.apply(ch,clip,transition.phase,1,false);this.layers=[[clip,1]];}
      else{
        const pitch=s.pitch||0,k=Math.min(1,Math.abs(pitch)/(Math.PI/3));
        proneBank.apply(ch,'prone_idle',0,1,false);
        if(k>0)proneBank.apply(ch,pitch>0?'prone_up':'prone_down',0,k,false);
        // 开始爬 / 停下来: 份量约 0.2 秒到位 (原来一帧切过去, 手跳 25 厘米)
        const want=Math.min(1,speed/.12),move=this.crawl=this.crawl===undefined?want:smooth(this.crawl,want,12,dt);
        if(move>.004){const angle=((this.angle%360)+360)%360,f=angle/45,i=Math.floor(f)%8,w=f-Math.floor(f);
          const a=move*(1-w),b=move*w;
          if(a>0)proneBank.apply(ch,'prone_move_'+(i*45),this.phase,a/(1-move+a),true);
          if(b>0)proneBank.apply(ch,'prone_move_'+((i+1)%8*45),this.phase,b,true);
          this.layers=[['prone_move_'+i*45,1-w],['prone_move_'+((i+1)%8*45),w]];
        }else this.layers=[['prone_idle',1-k],[pitch>0?'prone_up':'prone_down',k]];
      }
    }
    if(this.previousP){
      this.fade+=dt;const k=clamp(this.fade/.12),w=k*k*(3-2*k);
      for(let i=0;i<ch.L.length;i++){ch.L[i].slerp(this.previousQ[i],1-w);ch.bones[i].position.lerp(this.previousP[i],1-w);}
      if(k===1)this.previousP=this.previousQ=null;
    }
    ch.motionState=this.state;ch.motionLayers=this.layers;ch.crouchK=c;
  }
}
