// Host game integration: observation, aim error and taking a hit are different events.
// Local data cross-checks: bots9/offline-baseline/sources.json and v7/BODY, IMPACT.
// Special roles, mounted weapons and blind fire do not inherit assault's impact rule.
const tuning = {
  easy: [.70, .07, 1.7], normal: [.70, .05, 1.6],
  hard: [.65, .05, 1.5], impossible: [.65, .05, 1.5],
};
export const lineInfantry = b => b.role==='assault' && !b.pmc && !b.boss && !b.marksman && !b.own;
// Local difficulty layer. Precision, tracking turn and acquisition scale
// together, not the gun's rate of fire, the ammo damage or the enemy's loot.
export const normalScale=b=>b.diff==='normal'&&(lineInfantry(b)||b.world?.rules?.difficulty==='Medium') ? .9 : 1;
const limbs=['larm','rarm','lleg','rleg'];
function center(v) {
  return {x:(v.a.x+v.b.x)*.5,y:(v.a.y+v.b.y)*.5,z:(v.a.z+v.b.z)*.5};
}
// Fast path for an unobstructed torso. Reuse the pose volume cache, never assume
// a standing character. No unbounded rays or RNG draws for a hidden target.
export function observeTarget(bot,p,e,cam,d){
  const torso=p.hitVolumes?.find(v=>v.part==='thorax');
  bot.exposedPart=null;
  if(torso && bot.clearTo(e,center(torso))){bot.exposedPart='thorax';return true}
  if(bot.clearTo(e,cam)){bot.exposedPart='head';return true}
  if(!lineInfantry(bot)||!p.hitVolumes||d>160)return false;
  for(let i=0,n=d>90?2:4;i<n;i++){
    const part=limbs[i],v=p.hitVolumes.find(h=>h.part===part);
    if(v&&bot.clearTo(e,center(v))){bot.exposedPart=part;return true}
  }
  return false;
}
export function onContact(bot,p,d){
  if(!lineInfantry(bot)||!p.hitVolumes?.length)return 0;
  const t=bot.world?.t??bot.stateT;
  if(bot.contactTarget!==p){bot.contactTarget=p;bot.firstContact=t;bot.trackedShots=0}
  bot.contactDistance=Math.hypot(d,p.y-bot.y);
  if(bot.sawLast || Math.random()>=.8)return 0;
  return .05*(.8+.4*Math.random());
}
// In the common assault profile type 5 prefers the visible upper torso. A
// head-only peek can alert a bot without switching its aim straight to the head.
export function assaultPoint(bot,p,from,rng=Math.random){
  const d=bot.contactDistance??Math.hypot(from.x-p.x,from.z-p.z);
  const visible=bot.exposedPart;
  const any=(bot.world?.t??bot.stateT)-(bot.firstContact??0)>900;
  let part=visible==='larm'||visible==='rarm'||(visible&&any)?visible:'thorax';
  const v=p.hitVolumes?.find(h=>h.part===part);
  const target=v?center(v):{...p.camPos()};
  if(!v)target.y-=p.prone ? .10 : p.crouch ? .20 : .30;
  bot.aimPart=part;
  // Close quarters still require tracking. Do not snap to the middle of a
  // capsule when crossing the 3 m impact threshold. Ease into a finite
  // lateral error floor while retaining the authored skill and pose terms.
  {
    const floor=bot.diff==='impossible'?5.25:bot.diff==='hard'?5.8:7;
    const range=Math.max(d,floor+.20*d);
    const [power,meter,move]=tuning[bot.diff]||tuning.normal;
    const dyaw=Math.atan2(from.x-target.x,from.z-target.z)-bot.yaw;
    const angle=Math.min(Math.PI/3,Math.abs(Math.atan2(Math.sin(dyaw),Math.cos(dyaw))));
    const hard=bot.hardAim??(bot.hardAim=rng()<.5);
    const w=Math.pow(range+.8,power)*meter*(bot.moving?move:1)*(hard ? .75 : 1);
    // The host's torso capsule is broader than the source marker. Convert the
    // authored cone to our hitbox/skill scale without doubling the base accuracy nerf.
    const scale=({easy:2.6,normal:1.39,hard:1.23,impossible:1.04}[bot.diff]||1.39)*(1+Math.max(0,22-range)*.024)/normalScale(bot);
    const chasing=bot.diff==='hard'||bot.diff==='impossible';
    const targetMotion=p.sprint?(chasing?1.12:1)/.45:p.moving>.3?(chasing?1.05:1)/.75:1;
    const posture=p.crouch?1/.80:1;
    // Calibrate the horizontal error against a torso at range, not just
    // at point blank. Keep the same acquisition, motion and cover rules.
    const distanceK=bot.diff==='normal'?1-.215*Math.min(1,Math.max(0,(d-12)/32)):1;
    const width=w*scale*distanceK*targetMotion*posture+2*d*Math.sin(angle*.5)*.65;
    // Keep the physical gun's dispersion in solveAim / coiSpread. Do not
    // append the old hard-coded sideways miss to a second aim distribution.
    target.x+=(rng()*2-1)*width;
    target.y+=w*(.016*rng()-.015);
    target.z+=(rng()*2-1)*width;
    if((p.prone&&bot.diff==='normal')||(p.crouch&&d<5))clearHeadAxis(from,target,p,.5,target.x-p.x);
  }
  return target;
}
// For roles with distinct presets (guards, player bots, bosses) reduce the
// frequency of aiming at the head rather than changing their bullets or HP.
// A prone player's head may physically occlude a chest target. Aim towards
// the exposed side in that case, BEFORE solving ballistics. Hits remain possible.
export function clearHeadAxis(from,target,p,roll,side){
  if((!p.prone&&!p.crouch) || roll<.018 || roll>.84)return;
  const head=p.hitVolumes?.find(v=>v.part==='head');
  if(!head)return;
  const dx=target.x-from.x,dz=target.z-from.z,l=Math.hypot(dx,dz);
  if(l<.01||(!p.prone&&l>=5))return;
  const x=head.a.x-from.x,z=head.a.z-from.z;
  const along=(dx*x+dz*z)/(l*l);
  if(along<=0||along>=1.05)return;
  const dy=head.a.y-from.y-(target.y-from.y)*along;
  const dist=(x*dz-z*dx)/l,rad=(head.r||.125)+.032;
  if(dy*dy+dist*dist>=rad*rad)return;
  const delta=(Math.sign(-dist)||Math.sign(side)||1)*(rad-Math.abs(dist))/Math.max(.5,along);
  target.x+=delta*dz/l;target.z-=delta*dx/l;
}
export function trackedRound(bot,p){
  if(bot.contactTarget!==p||!Number.isFinite(bot.contactDistance))return null;
  return {target:p, distance:bot.contactDistance, count:++bot.trackedShots, checked:false, blocked:false};
}
export function suppressImpact(batch,player,part){
  const t=batch.tracking;
  if(!t||!batch.enemy||batch.melee||batch.grenade||batch.blast||t.target!==player)return false;
  // One token per trigger. A long-range opening miss also rejects its other pellets.
  if(t.checked)return t.blocked;
  t.checked=true;
  if(t.distance>3&&part==='head')return true;
  if(t.distance>95&&t.count<=2)return t.blocked=true;
  return false;
}
