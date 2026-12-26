// The existing mod owns one round. Switching weapons, opening the bag and
// restoring a save must not invent a round or touch the rifle magazine.
import * as THREE from '../lib/three.module.js';
import { ITEMS } from './items.js';
import { sockets, mounted } from './itemTree.js';
import { BALLISTICS, roundFor, solveAim, coiSpread, pelletDirs } from './ballistics.js';
import { blastSpec, warmBlast } from './ammoBlast.js';
import { traceShot } from './flight.js';
import { gunshotHeard, GUNSHOT_EVERY } from './hearing.js';

export function fitted(w) {
  if (!w?.item?.mods || w.missing) return null;
  for (const s of sockets(w.item)) {
    const part=s.child;
    if (s.name!=='mod_launcher' || !part || !s.slot.allow.includes(part.id)) continue;
    const t=ITEMS[part.id]?.tube;
    if (t && t.hosts.includes(s.owner.id) && ![w.item,...mounted(w.item)].some(it=>t.conflicts.includes(it.id))) return part;
  }
  return null;
}
export function toggleTube(R,w) {
  if (!w || w.reloading || w.cooldown || w.malf || R.switching || R.wop || R.player.vault || R.doorActs?.busy ||
      R.use?.busy || R.throws?.busy || R.searching || R.medT>0 || R.fpa?.anim.busy) return false;
  const it=w.tube?null:fitted(w);
  if (!w.tube && !it) return false;
  w.cooldown=ITEMS[(it||w.tube).id].tube.timing[it?'into':'out'];
  w.tube=it;
  if (R.fpa?.rig) R.reRig();
  w.resetTrigger(); R.fireRequest=R.hudT=0;
  if (it) warmBlast(R,true);
  R.hud.message(it?ITEMS[it.id].short+(it.rounds?.length?' · 已装弹':' · 请装弹'):w.def.short,2);
  return true;
}
function ready(R,w) {
  return w?.tube && R.weapon===w && !w.malf && !w.reloading && !R.inUI && !R.ended &&
    !R.switching && !R.player.body.dead && !R.player.vault && !R.doorActs?.busy &&
    !R.throws?.busy && !R.use?.busy && !R.melee?.active && !R.wop && !R.searching &&
    !(R.medT>0) && !R.fpa?.anim.busy && fitted(w)===w.tube;
}
export function loadTube(R,w) {
  if (!ready(R,w) || w.cooldown || w.tube.rounds?.length) return false;
  const it=w.tube,d=ITEMS[it.id], valid=d.tube.ammo;
  // Grid.takeAmmo uses the project's internal calibre keys. Fail closed if a
  // future import adds a different round of that calibre outside the chamber filter.
  const type=Object.values(ITEMS).find(a=>valid.includes(a.id))?.type;
  if (!type || Object.values(ITEMS).some(a=>a.cat==='ammo' && a.type===type && !valid.includes(a.id))) return false;
  const stacks=[];
  if (!R.loadout.takeAmmo(type,1,stacks)) { R.hud.message('没有适用的榴弹',2); return false; }
  it.rounds=stacks;
  w.reloadTotal=w.reloading=d.tube.timing.load;
  w.resetTrigger(); R.hudT=R.fireRequest=0; R.hud.message(d.short+' · 装填中',w.reloading);
  return true;
}
export function fireTube(R,w) {
  if (!ready(R,w) || w.cooldown || R.t<w.tubeNext) return false;
  const it=w.tube,d=ITEMS[it.id],t=d.tube,stack=it.rounds?.[0],ammo=ITEMS[stack?.id];
  if (!stack) { R.hud.message('请先装填榴弹',2); return false; }
  if (it.rounds.length!==1 || stack.count!==1 || !t.ammo.includes(ammo?.id) || !BALLISTICS.ammo[ammo.id]) return false;
  // Reuse the very same coordinate frame as Raid.updateViewmodel, but take
  // the separate muzzle on this attachment, not the rifle's flash position.
  const m=R.fpa?.mount, node=m?.nodes?.find(n=>n.slot==='mod_launcher' && n.tid===d.id);
  const local=node && R.items?.assemblies?.rig?.port([node]);
  if (!local || !R.fpGun?.parent) return false;
  R.vmCamera.quaternion.copy(R.camera.quaternion);
  const eye=R.camera.position.clone(),axis=R.camera.getWorldDirection(new THREE.Vector3());
  const port=R.fpGun.parent.localToWorld(local.add(m.pose).applyQuaternion(R.fpGun.quaternion).add(R.fpGun.position)).add(eye);
  const toward=port.clone().sub(eye),reach=toward.length();
  const round=roundFor(d,ammo,{cone:t.coi});
  const batch={ammo,round,skill:'Launcher',aimed:R.aimBlend>=.6,weapon:it,def:{...d,sub:'grenadeLauncher'},blast:round.boom?blastSpec(ammo.id,round.boom):null};
  it.rounds.pop(); w.cooldown=t.timing.fire; w.tubeNext=R.t+60/t.rpm; w.resetTrigger(); R.hudT=0;
  R.log.shots++; if(batch.aimed) R.log.aimShots++;
  if (!(R.t<R.gunHeardT)) { R.gunHeardT=R.t+GUNSHOT_EVERY; gunshotHeard(R.bots,eye,false); R.talk?.shot(eye,axis,false); }
  const near=traceShot(eye,toward.normalize(),R.bots,R.map,reach);
  if (near.blocked) { R.effects.impactNear(eye,toward,reach,round); return true; }
  if (near.target) {
    near.dir=toward.clone(); near.vel=null;
    for (let i=0;i<round.pellets && near.target.alive;i++) R.resolveHit(batch,near);
    return true;
  }
  const target=eye.clone().addScaledVector(axis,t.zero);
  const dir=coiSpread(solveAim(port,target,round).dir,round.coi,round.acc);
  pelletDirs(dir,round.pellets,round.spread).forEach((v,i)=>R.launchRound(port,v,round,batch,i===0 && round.tracer));
  return true;
}
