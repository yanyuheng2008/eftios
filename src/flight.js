// Segment-based projectile simulation. All distances in metres; no aim tracking after launch.
import { stepPosition, commitStep, SUBSTEP, MAX_TIME, MAX_DIST } from './ballistics.js';
const G=9.81;
const EPS=1e-7;
const along=(o,d,t)=>({x:o.x+d.x*t,y:o.y+d.y*t,z:o.z+d.z*t});
const unit=(x,y,z)=>{const len=Math.hypot(x,y,z)||1;return {x:x/len,y:y/len,z:z/len};};

export function spreadDir(f,deg,rnd=Math.random) {
  if(!deg)return {...f};
  const a=rnd()*Math.PI*2, radius=Math.sqrt(rnd())*Math.tan(deg*Math.PI/180);
  const u=radius*Math.cos(a),v=radius*Math.sin(a);
  const h=Math.hypot(f.x,f.z), rx=h>EPS?-f.z/h:1, rz=h>EPS?f.x/h:0;
  return unit(f.x+rx*u-rz*f.y*v,f.y+(f.x*rz-f.z*rx)*v,f.z+rz*u+rx*f.y*v);
}

// Ray vs rounded vertical capsule. The result is the first entry, including the
// case where this short segment starts inside, never the far side of the limb.
function capsule(x,y,z,dx,dy,dz,lo,hi,r) {
  const h=Math.max(lo,Math.min(hi,y));
  const c=x*x+z*z-r*r;
  if(c+(y-h)**2<=0)return 0;
  const b=x*dx+z*dz,a=dx*dx+dz*dz,disc=b*b-a*c;
  if(disc<0)return Infinity;
  if(a>1e-12){
    const t=(-b-Math.sqrt(disc))/a;
    if(t>=0 && y+t*dy>=lo && y+t*dy<=hi)return t;
  }
  let best=Infinity;
  for(let i=0;i<2;i++){
    const q=y-(i?hi:lo),p=b+q*dy,det=p*p-c-q*q;
    if(det>=0 && p<=0)best=Math.min(best,Math.max(0,-p-Math.sqrt(det)));
  }
  return best;
}

// Ray against an arbitrary bone capsule; source animation supplies the endpoints.
export function boneCapsule(o,d,a,b,r){
  const ax=b.x-a.x,ay=b.y-a.y,az=b.z-a.z,len=Math.hypot(ax,ay,az);
  const ux=len>EPS?ax/len:0,uy=len>EPS?ay/len:1,uz=len>EPS?az/len:0;
  const x=o.x-a.x,y=o.y-a.y,z=o.z-a.z,along=x*ux+y*uy+z*uz,dy=d.x*ux+d.y*uy+d.z*uz;
  const dot=x*d.x+y*d.y+z*d.z,rr=x*x+y*y+z*z,near=Math.max(0,Math.min(len,along));
  if(rr-2*near*along+near*near<=r*r)return 0;
  const A=1-dy*dy,B=dot-along*dy,C=rr-along*along-r*r,disc=B*B-A*C;let best=Infinity;
  if(A>1e-12&&disc>=0){const t=(-B-Math.sqrt(disc))/A,h=along+t*dy;if(t>=0&&h>=0&&h<=len)best=t;}
  for(let i=0;i<2;i++){const p=i?len:0,D=dot-p*dy,c=rr-2*p*along+p*p-r*r,det=D*D-c;if(det>=0&&D<=0)best=Math.min(best,Math.max(0,-D-Math.sqrt(det)));}
  return best;
}
// No per-target closure on broad-phase misses: the multi-part fallback is only
// needed for the small subset which actually reaches the standing body sphere.
function traceStanding(target,dir,dist,h,x,y,z) {
  let best=null;
  const yaw=target.yaw||0,c=Math.cos(yaw),s=Math.sin(yaw);
  const side=x*c-z*s,depth=x*s+z*c,dx=dir.x*c-dir.z*s,dz=dir.x*s+dir.z*c;
  function check(part,offset,lo,hi,r){
    const hit=capsule(side-offset,y,depth,dx,dir.y,dz,lo,hi,r);
    if(hit<=dist){dist=hit;best={target,part,dist};}
  }
  // Leg, arm, abdomen and chest overlap slightly at the joints. Crouching
  // changes their lengths; the head retains its radius.
  const hip=h*.46, shoulder=h-.36;
  check('lleg',-.105,.105,hip-.04,.107);
  check('rleg', .105,.105,hip-.04,.107);
  check('stomach',0,hip+.05,Math.max(hip+.05,h*.59-.065),.178);
  check('thorax',0,Math.min(shoulder,h*.59+.094),shoulder,.204);
  check('larm',-.244,hip+.07,shoulder,.085);
  check('rarm', .244,hip+.07,shoulder,.085);
  check('head',0,h-.14,h-.125,.139);
  return best;
}

export function traceBody(o,dir,targets,limit=250) {
  let best=null,dist=limit;
  for(const target of targets){
    if(target.alive===false || target.body?.dead)continue;
    const volumes=target.capsules;
    if(volumes?.length){
      // 骨骼可蹲、趴、偏移：直接用每根骨骼两端，不套用站立包围球。
      // 有限、归一化的短线段才做保守粗筛。扩大 1 cm 防止切边舍入，
      // 命中仍按原顺序用同一精确解（同距离按后者），绝不回写姿势。
      const bounds=dist>=0&&dist<=2048&&Math.abs(dir.x*dir.x+dir.y*dir.y+dir.z*dir.z-1)<1e-12;
      const ex=o.x+dir.x*dist,ey=o.y+dir.y*dist,ez=o.z+dir.z*dist;
      const lx=Math.min(o.x,ex)-.01, hx=Math.max(o.x,ex)+.01;
      const ly=Math.min(o.y,ey)-.01, hy=Math.max(o.y,ey)+.01;
      const lz=Math.min(o.z,ez)-.01, hz=Math.max(o.z,ez)+.01;
      for(const volume of volumes){
        const {a,b,r}=volume;
        if(bounds&&r>=0&&(
          Math.min(a.x,b.x)-r>hx||Math.max(a.x,b.x)+r<lx||
          Math.min(a.z,b.z)-r>hz||Math.max(a.z,b.z)+r<lz||
          Math.min(a.y,b.y)-r>hy||Math.max(a.y,b.y)+r<ly))continue;
        const hit=boneCapsule(o,dir,a,b,r);
        if(hit<=dist){dist=hit;best={target,part:volume.part,dist,vol:volume};}
      }
      continue;
    }
    const h=target.height || 1.75, x=o.x-target.x,z=o.z-target.z,y=o.y-target.y;
    const nearest=Math.min(dist,Math.max(0,-x*dir.x-(y-h*.5)*dir.y-z*dir.z));
    if((x+nearest*dir.x)**2+(z+nearest*dir.z)**2+(y+nearest*dir.y-h*.5)**2>(h*.5+.12)**2)continue;
    const hit=traceStanding(target,dir,dist,h,x,y,z);
    if(hit){dist=hit.dist;best=hit;}
  }
  return best;
}

// map.cover returns the first static triangle. Door leaves and terrain are
// sampled independently: a non-walkable opening is not necessarily solid.
// 渲染离线端场景时用 map.shotCover (离线端 HighPoly 12 / TransparentCollider 30 / Water 4 碰撞体, shotworld.js);
// 传了 shot (弹丸记录, 带 ammo.penetration) 就按每个碰撞体的 BallisticCollider 判穿透, 穿过的物体当作不存在 (shotworld.shotSkip)。
// raid 的弹丸 (shot.eft) 且碰撞包带 BallisticCollider 表时改走离线端规则: 查询里不判穿透, 只跳过这颗子弹已经穿过的实例 (shot.passed),
// 打到的碰撞体记进 shot.coverHit = {t, instance, normal}, 由 raid.fly → penetration.collide 决定跳弹 / 打穿 / 碎裂。
// 没有 shotCover 时退回 Lite 的 map.cover, 不判穿透。
// 门板 (doors.shotDistance) 同一套: 有门板碰撞包时打到的门板也记进 coverHit, world = doors.shot、index = 包里的实例号,
// instance 加 DOOR_HIT 和静态实例错开 (shot.passed 用它去重)。
export const DOOR_HIT=0x40000000;
function below(o,d,map,s){return o.y+d.y*s<=map.terrainHeight(o.x+d.x*s,o.z+d.z*s);}
export function coverDistance(o,d,map,limit,shot) {
  const cover=map.shotCover??map.cover, ball=!!(shot?.eft&&cover?.penLevel), info=ball?{}:null;
  let t=cover?.distance(o,d,limit,info,ball?(i=>!!shot.passed?.has(i)):shot?cover.shotSkip?.(shot):null) ?? Infinity;
  if(ball)shot.coverHit=t<=limit&&info.instance!==undefined?{t,instance:info.instance,normal:info.normal||null}:null;
  const D=map.doors, leaf=ball?{}:null, through=!D?.shot?null:ball?(i=>!!shot.passed?.has(DOOR_HIT+i)):shot?D.shot.shotSkip({ammo:shot.ammo,penetration:shot.penetration,passed:shot.doorRolls||=new Map()}):null;
  const door=D?.shotDistance(o,d,Math.min(t,limit),through,leaf) ?? Infinity;
  if(ball&&door<t)shot.coverHit=leaf.instance===undefined?null:{t:door,instance:DOOR_HIT+leaf.instance,index:leaf.instance,world:D.shot,normal:leaf.normal};
  t=Math.min(t,door);
  if(map.terrainHeight && (map.terrain || map.pcTerrain || !map.buildTerrain)){
    const end=Math.min(limit,t), steps=Math.max(1,Math.ceil(end/1.2));
    // Unity 的地形碰撞体是单面的: 从上往下穿才算打到, 从地形面以下出发 (立交桥地下门禁室, 地板比地形低 4 m) 不算
    let above=!below(o,d,map,0);
    for(let i=1;i<=steps;i++) {
      let hi=end*i/steps;
      if(!below(o,d,map,hi)) {above=true;continue;}
      if(!above) continue;
      let lo=end*(i-1)/steps;
      for(let k=0;k<9;k++){const mid=(hi+lo)*.5; if(below(o,d,map,mid))hi=mid;else lo=mid;}
      if(ball&&shot.coverHit&&hi<shot.coverHit.t)shot.coverHit=null;   // 先打到地形
      return hi;
    }
  }
  if(!cover && map.lineOfSight && !map.lineOfSight(o,along(o,d,limit))){
    let lo=0,hi=limit;
    for(let k=0;k<10;k++){const mid=(hi+lo)*.5; if(map.lineOfSight(o,along(o,d,mid)))lo=mid;else hi=mid;}
    return Math.min(t,hi);
  }
  return t<=limit?t:Infinity;
}

export function traceShot(o,d,targets,map,limit=250,shot) {
  return traceSegment(o,d,targets,map,limit,shot,false);
}
// advanceRound 已有本子步下一位置，途中未命中时不用再造一份点和结果对象。
function traceSegment(o,d,targets,map,limit,shot,impactOnly) {
  const hit=traceBody(o,d,targets,limit);
  const dist=hit?.dist??limit;
  const solid=coverDistance(o,d,map,dist,shot);
  if(solid<=dist)return {blocked:true,dist:solid,point:along(o,d,solid)};
  if(!hit&&impactOnly)return null;
  return {...hit,dist,point:along(o,d,dist)};
}

// 原版弹丸推进 (0x643f390, 物理见 ballistics.js): 每帧 dt≤0.1 s, 子步 ≤5 ms, 逐子步射线检测;
// >3 s 或 >1500 m 销毁。b = {pos, v, ammo, time, dist}; 命中返回 traceShot 结果 (+ vel 命中时速度), 销毁返回 {expired}
export function advanceRound(b,dt,targets,map){
  let rest=Math.min(dt,.1);
  while(rest>1e-8){
    if(b.time>(b.maxTime||MAX_TIME) || b.dist>MAX_DIST)return {expired:true,point:b.pos,dist:b.dist};
    const h=rest>SUBSTEP?SUBSTEP:rest, next=stepPosition(b,h);
    const dx=next.x-b.pos.x,dy=next.y-b.pos.y,dz=next.z-b.pos.z,len=Math.hypot(dx,dy,dz);
    if(len>1e-9){
      const hit=traceSegment(b.pos,{x:dx/len,y:dy/len,z:dz/len},targets,map,len,b,true);
      if(hit){
        hit.vel={...b.v};b.dist+=hit.dist;b.pos=hit.point;hit.dist=b.dist;hit.dir={x:dx/len,y:dy/len,z:dz/len};
        if(hit.blocked&&b.coverHit)hit.cover=b.coverHit;   // 打到带 BallisticCollider 的碰撞体 (raid.fly 处理跳弹 / 打穿 / 碎裂)
        return hit;
      }
    }
    commitStep(b,next,h);rest-=h;
  }
  return null;
}

// Tuned linear drag for the game. Closed form integration keeps drop independent
// of frame rate, even when the last frame of a shot is only a few milliseconds.
function drag(tune){return Math.min(2,.056/Math.max(.01,tune.bc));}
function travel(k,time){return -Math.expm1(-k*time)/k;}
export function sightDirection(port,point,tune) {
  const x=point.x-port.x,y=point.y-port.y,z=point.z-port.z;
  const k=drag(tune),length=Math.hypot(x,y,z);
  const time=-Math.log1p(-Math.min(.9,k*length/tune.speed))/k;
  return unit(x,y+G*(time-travel(k,time))/k,z);
}

export function projectile(origin,dir,tune,range=250){
  return {pos:{...origin}, v:{x:dir.x*tune.speed,y:dir.y*tune.speed,z:dir.z*tune.speed},
    k:drag(tune), dist:0, time:0, range};
}

// Sweep every subsegment, so a thin door or a limb cannot be skipped at high speed.
export function advanceShot(b,dt,targets,map){
  while(dt>EPS){
    const step=Math.min(dt,1/60),k=b.k,a=travel(k,step),v=b.v;
    const x=v.x*a,y=v.y*a-G*(step-a)/k,z=v.z*a;
    const len=Math.hypot(x,y,z), segment=Math.min(len,b.range-b.dist);
    const hit=traceShot(b.pos,unit(x,y,z),targets,map,segment);
    b.dist+=hit.dist;b.time+=step*hit.dist/(len||1);b.pos=hit.point;
    if(hit.target || hit.blocked || b.dist>=b.range-EPS || b.time>=2.5){
      hit.dist=b.dist;return hit;
    }
    v.x*=1-k*a;v.z*=1-k*a;v.y=v.y*(1-k*a)-G*a;
    dt-=step;
  }
  return null;
}
