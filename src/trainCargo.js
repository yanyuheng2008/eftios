// The source places these containers under SBG_DesignStuff/OO/LOOTABLE.
// Both transforms in Trailer_0 space have translation (-1.3265,1.5442,7.958)
// and the same rotation. Scope the moving-platform binding to those two IDs.
import { Matrix4, Vector3 } from '../lib/three.module.js';

const entries = {
  container_Reserve_Base_DesignStuff_00365: {
    base:[-486.186,-22.026,-444.111],
    body:[[0,924,16],[1,10,0],[1,1374,30]], lid:[[0,1478,31],[1,1103,24]]
  },
  container_Lighthouse_DesignStuff_00004: {
    base:[53.602,11.589,-1402.761],
    body:[[0,4406,1257],[1,5398,1795],[1,6118,1826]], lid:[[0,4744,1275],[1,5979,1819]]
  }
};
const at=(m,o,p)=>Math.hypot(m[o]-p[0],m[o+1]-p[1],m[o+2]-p[2])<.02;
const vec=new Vector3(), mat=new Matrix4();
const hidden=new Matrix4().makeTranslation(0,-500,0);

function colliders(map,entries,pos) {
  const result=[];
  for (const [shot,i,shape] of entries) {
    const w=shot?map.shotCover:map.moveCover;
    if (w?.ids?.[i*38]!==shape || w.ids[i*38+1] !== (shot?12:18)) continue;
    const m=w.matrixOf(i);
    if (!at(m,9,pos)) continue;
    const initial=new Matrix4();
    for(let j=0;j<12;j++) initial.elements[Math.floor(j/3)*4+j%3]=m[j];
    result.push({w,i,m,initial});
  }
  return result;
}
function move(parts,pose) {
  for (const {w,i,initial} of parts) {
    const a=mat.multiplyMatrices(pose,initial).elements;
    w.move(i,[a[0],a[1],a[2],a[4],a[5],a[6],a[8],a[9],a[10],a[12],a[13],a[14]]);
  }
}
function renderer(e,k) {
  const center=new Vector3(e.cx[k],e.cy[k],e.cz[k]);
  const original=new Matrix4().fromArray(e.mats,16*k), agg=e.agg;
  return {e,k,original,center,agg};
}
function center(part,pose) {
  const {e,k}=part;
  vec.copy(part.center).applyMatrix4(pose);
  e.cx[k]=vec.x; e.cy[k]=vec.y; e.cz[k]=vec.z;
  // The static aggregate bounds don't include the station.
  e.agg=null;
}

export function trainCargo(train,map,containers) {
  const car=train.cars.find(c=>c.id==='train_Trailer_0');
  if (!car?.door?.home || !map.loot?.containers || !map.pick?.byId) return null;
  const c=containers.find(c=>entries[map.loot.containers[c.idx]?.id]);
  if (!c) return null;
  const src=map.loot.containers[c.idx], def=entries[src.id], pick=map.pick.byId.get(src.id);
  if (!pick?.[1]?.length) return null;
  const source=new Vector3(...src.p);
  const relative=new Matrix4().makeTranslation(-car.door.home.x,-car.door.home.y,-car.door.home.z);
  const pose=new Matrix4(), boxes=pick[1].map(b=>b.slice());
  const body=colliders(map,def.body,def.base), lidParts=colliders(map,def.lid,src.p);
  const bottom=[], top=[], world=map.world, lid=map.lids?.list.get(c.idx);
  for (const e of world?.meshes||[]) {
    if (e.md?.name!=='scontainer_ammo_grenade_01_LOD0') continue;
    for(let k=0;k<e.n;k++) if(at(e.mats,k*16+12,def.base)) bottom.push(renderer(e,k));
  }
  if(lid) for(const p of lid.parts) top.push(renderer(p.e,p.k));
  let solid=false, last='';
  if(lid) {
    lid.carrier=pose;
    lid.onPose=m=>{ if(solid) move(lidParts,m); };
  }
  c.boxes=boxes;
  function update(raid) {
    const visible=train.root.visible && (!train.world || train.ready);
    const next=!!(visible && train.solid && train.state==='stop');
    c.trainUnavailable=!next;
    if(solid&&!next) {
      if(c.items && raid?.looting===c.items) raid.closeKit?.();
      if(raid?.lootReach?.target.ref===c) {
        raid.lootReach=null;
        raid.kitHands?.close();
      }
    }
    const state=next?'stop':visible?'moving':'hidden';
    if(state===last && state!=='moving') return;
    if(next!==solid || !last) {
      if(!next) { move(body,hidden); move(lidParts,hidden); }
    }
    solid=next;
    last=state;
    if(visible) pose.multiplyMatrices(car.group.matrixWorld,relative);
    else pose.copy(hidden);
    vec.copy(source).applyMatrix4(pose);
    c.x=vec.x; c.y=vec.y; c.z=vec.z;
    for(let j=0;j<boxes.length;j++) {
      const b=pick[1][j];
      vec.fromArray(b).applyMatrix4(pose).toArray(boxes[j],0);
      for(let k=3;k<12;k+=3) vec.fromArray(b,k).applyQuaternion(car.q).toArray(boxes[j],k);
    }
    for(const part of bottom) {
      center(part,pose);
      world.setInstanceMatrix(part.e.id,part.k,mat.multiplyMatrices(pose,part.original));
    }
    if(solid) move(body,pose);
    if(lid) {
      for(const part of top) center(part,pose);
      lid.pos.copy(source).applyMatrix4(pose);
      map.lids.apply(lid);
    } else if(solid) move(lidParts,pose);
  }
  function release() {
    c.trainUnavailable=true;
    if(lid) {
      delete lid.carrier; delete lid.onPose;
      lid.pos.copy(source);
      lid.k=lid.target=0;
      map.lids.apply(lid);
    }
    for(const {w,i,m} of [...body,...lidParts]) w.move(i,m);
    for(const part of [...bottom,...top]) {
      const {e,k,center,original,agg}=part;
      e.agg=agg; e.cx[k]=center.x; e.cy[k]=center.y; e.cz[k]=center.z;
      world.setInstanceMatrix(e.id,k,original);
    }
  }
  update();
  return {update,release};
}
