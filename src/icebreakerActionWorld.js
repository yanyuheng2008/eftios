import * as THREE from '../lib/three.module.js';
import { IcebreakerAnimator } from './icebreakerAnimator.js';

const GONE=new THREE.Matrix4().makeTranslation(0,-400,0);
const keyOf=r=>JSON.stringify(r),below=(a,b)=>a===b||a.startsWith(b+'/');
// Bounded source-instance ownership. A shared mesh/material is never hidden
// globally. Collider deltas follow exactly the same source transform as mesh.
export class IcebreakerActionWorld {
  constructor(data,world,map=null){
    this.data=data;this.world=world;this.map=map;this.parts=new Map();this.cols=new Map();this.groups=new Map();this.lost=[];
    this.animators=(data.animations?.controllers||[]).map(d=>new IcebreakerAnimator(d));
    this.byName=new Map();for(const e of world?.meshes||[]){const name=e.md?.name?.replace(/_m$/,'');if(!name||!e.mats)continue;const list=this.byName.get(name)||[];list.push(e);this.byName.set(name,list);}
    const part=r=>{
      const key=keyOf(r);if(this.parts.has(key))return this.parts.get(key);
      let found=null,best=.02;
      for(const e of this.byName.get(r[0])||[])for(let k=0;k<e.n;k++){
        const at=k*16,d=Math.hypot(e.mats[at+12]-r[1],e.mats[at+13]-r[2],e.mats[at+14]-r[3]);
        if(d<best){best=d;found={e,k};}
      }
      if(!found){this.lost.push(r);return null;}
      // Different source ancestors can refer to the same actual renderer.
      const prior=[...this.parts.values()].find(p=>p.e===found.e&&p.k===found.k);if(prior){this.parts.set(key,prior);return prior;}
      const p={...found,rest:new THREE.Matrix4().fromArray(found.e.mats,found.k*16),groups:new Set(),owner:null,materialOwner:null,last:null};this.parts.set(key,p);return p;
    };
    const col=r=>{const key=keyOf(r);if(!this.cols.has(key))this.cols.set(key,{source:r,groups:new Set(),owner:null,matches:null,last:null});return this.cols.get(key);};
    for(const g of data.geometry||[]){
      this.groups.set(g.go,{...g,active:g.active,initialActive:g.active});
      for(const r of g.insts){const p=part(r);if(p)p.groups.add(g.go);}
      for(const r of g.cols)col(r).groups.add(g.go);
    }
    for(const a of this.animators)for(const b of a.data.bound){
      const t=a.data.transforms.find(t=>t.tr===b.tr),owner={animator:a,tr:b.tr,depth:b.path.split('/').length,inv:new THREE.Matrix4().set(...t.world).invert()};
      for(const r of b.insts){const p=part(r);if(!p)continue;if(!p.owner||owner.depth>p.owner.depth)p.owner=owner;if(a.data.materials?.[b.tr])p.materialOwner=owner;}
      for(const r of b.cols){const c=col(r);if(!c.owner||owner.depth>c.owner.depth)c.owner=owner;}
    }
    this.uniqueParts=[...new Set(this.parts.values())];this.reset();
  }
  reset(){
    for(const a of this.animators)a.reset();
    for(const g of this.groups.values())g.active=g.initialActive!==false;
    for(const h of this.data.objects||[])if(h.flags[1])for(const [fid,id] of h.objects){if(fid!==0)throw Error('External source GO not resolved');const g=this.groups.get(id);if(!g)throw Error('Missing source GO target');g.active=!h.flags[0];}
    this.apply();
  }
  objects(h){for(const [fid,id] of h.objects){const g=fid===0&&this.groups.get(id);if(!g)throw Error('Missing source GO target');g.active=!!h.flags[0];}this.apply();}
  active(go,path){for(const g of this.groups.values())if((g.go===go||below(path||'',g.path))&&!g.active)return false;return true;}
  event(e){for(const a of this.animators)a.event(e.name,e.time);this.apply();}
  update(time,map){if(map)this.map=map;for(const a of this.animators)a.advanceTo(time);this.apply();}
  delta(p){const D=p.owner?p.owner.animator.worlds.get(p.owner.tr).clone().multiply(p.owner.inv):new THREE.Matrix4();if([...p.groups].some(id=>!this.groups.get(id).active))D.premultiply(GONE);return D;}
  matchColliders(c){
    const M=this.map;if(!M?.moveCover?.move||!M.shotCover?.move)return null;
    if(c.matches)return c.matches;c.matches=[];
    const [layer,x,y,z,y0,y1]=c.source;
    for(const W of [M.moveCover,M.shotCover]){
      let best=null,distance=.06;
      for(let i=0;i<W.count;i++){
        const k=i*19,f=W.f;if(W.ids[i*38+1]!==layer||Math.abs(f[k+10]-x)>.02||Math.abs(f[k+11]-y)>.02||Math.abs(f[k+12]-z)>.02)continue;
        const d=Math.max(Math.abs(f[k+14]-y0),Math.abs(f[k+17]-y1));if(d<distance){best=i;distance=d;}
      }
      if(best!==null)c.matches.push({world:W,index:best,rest:W.matrixOf(best)});
    }
    return c.matches;
  }
  ownMaterial(p){
    if(p.mesh||!p.materialOwner)return;
    const W=this.world,g=W?.geo?.get(p.e.id);if(!g?.lods?.[0])return;
    const materials=[];p.materialKeys=[];p.textureBindings=[];p.streamEntries=new Set();
    for(const [i,name] of p.e.md.mats.entries()){
      const key='icebreaker-animated-'+p.e.id+'-'+p.k+'-'+i;
      W.mats[key]=W.mats[name];const m=W.material(key);p.materialKeys.push(key);materials.push(m);
      for(const en of W.stream.matList(m)){
        p.streamEntries.add(en);
        for(const b of en.binds)if(b.mat===m&&b.slot==='map'){
          b.uv=[1,1,0,0];b.uvk=key;m.map=en.state===4?W.stream.variant(en,b.uvk,b.uv):W.stream.proxy(en,b.uvk,b.uv);p.textureBindings.push(b);
        }
      }
    }
    // Only two source snow renderers need per-instance material curves. Own
    // cloned geometry avoids a streamed world's later unload invalidating it.
    p.mesh=new THREE.Mesh(g.lods[0].clone(),materials.length===1?materials[0]:materials);p.mesh.name='IcebreakerAnimated:'+p.e.md.name;
    p.mesh.matrixAutoUpdate=false;p.mesh.castShadow=!!g.ims?.[0]?.castShadow;p.mesh.receiveShadow=true;
    W.group.add(p.mesh);W.stream.use(p.mesh,[...p.streamEntries]);
  }
  apply(){
    let changed=false;
    for(const p of this.uniqueParts){
      this.ownMaterial(p);const D=this.delta(p),m=D.clone().multiply(p.rest);
      if(p.mesh){
        const active=[...p.groups].every(id=>this.groups.get(id).active);p.mesh.visible=active;p.mesh.matrix.copy(m);p.mesh.matrixWorldNeedsUpdate=true;
        const values=p.materialOwner.animator.pose.materials[p.materialOwner.tr];
        for(const mat of [].concat(p.mesh.material)){
          const cutoff=values._Cutoff;if(cutoff!==undefined&&mat.alphaTest!==cutoff){if((mat.alphaTest>0)!==(cutoff>0))mat.needsUpdate=true;mat.alphaTest=cutoff;}
          if(mat.map&&values._MainTex_ST){const u=values._MainTex_ST;mat.map.repeat.set(u[0],u[1]);mat.map.offset.set(u[2],u[3]);}
        }
        for(const b of p.textureBindings)if(values._MainTex_ST)b.uv.splice(0,4,...values._MainTex_ST);
        m.premultiply(GONE);p.e.lastUsed=this.world.t;
      }
      if(!p.last||!p.last.equals(m)){this.world?.setInstanceMatrix(p.e.id,p.k,m);p.last=m.clone();changed=true;}
    }
    // Match every source collider before moving any: overlapping parent/child
    // records must not be searched after their first transform has changed.
    for(const c of this.cols.values())this.matchColliders(c);
    for(const c of this.cols.values()){
      const D=this.delta(c);if(c.last?.equals(D)&&c.matches)continue;
      if(!c.matches)continue;
      for(const q of c.matches){const out=new Float32Array(12),v=new THREE.Vector3();for(let k=0;k<12;k+=3){v.fromArray(q.rest,k);if(k===9)v.applyMatrix4(D);else {const e=D.elements,x=v.x,y=v.y,z=v.z;v.set(e[0]*x+e[4]*y+e[8]*z,e[1]*x+e[5]*y+e[9]*z,e[2]*x+e[6]*y+e[10]*z);}v.toArray(out,k);}q.world.move(q.index,out);}
      c.last=D.clone();changed=true;
    }
    if(changed){this.map?.vaultSpots?.clear();this.map?.vaultNarrow?.clear();this.map?.vaultExit?.clear();}
  }
  attachRaid(raid){
    const shadows=raid?.lighting?.shadows;if(!shadows||this.shadows===shadows)return;
    this.detachRaid();this.shadowOwner=Symbol('icebreaker-snow');this.shadows=shadows;
    shadows.addExternalCasters?.(this.shadowOwner,()=>this.shadowCasters());
  }
  detachRaid(){if(this.shadows&&this.shadowOwner)this.shadows.removeExternalCasters?.(this.shadowOwner);this.shadows=null;this.shadowOwner=null;}
  shadowCasters(){return this.uniqueParts.filter(p=>p.mesh?.visible&&p.mesh.castShadow).map(p=>{
    const mesh=p.mesh;mesh.userData.sdcExternalShadowCaster=true;mesh.updateMatrixWorld(true);if(!mesh.geometry.boundingBox)mesh.geometry.computeBoundingBox();
    return {mesh,bounds:mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld)};
  });}
  stats(){return {instances:this.uniqueParts.length,missingInstances:this.lost,colliders:this.cols.size,matchedMove:[...this.cols.values()].filter(c=>c.matches?.some(q=>q.world===this.map?.moveCover)).length,matchedShot:[...this.cols.values()].filter(c=>c.matches?.some(q=>q.world===this.map?.shotCover)).length,materialInstances:this.uniqueParts.filter(p=>p.mesh).length};}
  dispose(){
    this.detachRaid();
    for(const p of this.uniqueParts){this.world?.setInstanceMatrix(p.e.id,p.k,p.rest);if(!p.mesh)continue;
      p.mesh.removeFromParent();p.mesh.geometry.dispose();this.world.stream.unuse(p.mesh,[...p.streamEntries]);
      const ms=new Set([].concat(p.mesh.material));for(const en of p.streamEntries)en.binds=en.binds.filter(b=>!ms.has(b.mat));
      for(const m of ms)m.dispose();for(const key of p.materialKeys){this.world.materials.delete(key);delete this.world.mats[key];}
    }
    for(const c of this.cols.values())for(const q of c.matches||[])q.world.move(q.index,q.rest);
  }
}
