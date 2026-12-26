// Assemble a new mesh from indexed ranges in the project's baked weapon pack.
// The original meshes stay immutable and can still be used by other instances and bots.
import * as THREE from '../lib/three.module.js';
import { parseSMB } from './meshworld.js';
import { ITEMS } from './items.js';
import { MAG, signature } from './itemTree.js';
import { matOf } from './weaponRig.js';
const zero=[0,0,0];
// signature sorts slots. Assembly and parts4 both append vertices in insertion
// order, so reattaching the same magazine can require a different skin layout.
const slotOrder=item=>Object.entries(item.mods||{}).map(([slot,child])=>[slot,slotOrder(child)]);
const cache=(map,key,value,limit,evict)=>{
  map.set(key,value);
  if (map.size>limit) {const first=map.keys().next().value;evict?.(map.get(first));map.delete(first);}
  return value;
};
const bytes=async url=>{
  const r=await fetch(url);
  if (!r.ok) throw Error('missing model '+url);
  return r.arrayBuffer();
};
const MOVING=new Set(['weapon_bolt','weapon_slide','weapon_slide1','mod_reciever','mod_charge']);
export class PartModels {
  // rig: weaponRig.WeaponRig (partrig.json, ItemModels.load 里设); 有它时按离线端的完整变换摆放, 每件用自己的网格 mods/<模板 id>.bin
  constructor(models) {this.models=models;this.rig=null;this.sources=new Map();this.pieces=new Map();this.ready=new Map();this.loading=new Map();this.late=[];}   // late: 局里挤掉的, 回大厅再连同分出来的几份一起还 (assetKeep.js freeGeos)
  used(r) {return this.models.use?.(r) ?? r;}   // 记一下刚用过 (itemmodels.js)
  piece(tid) {
    if (this.pieces.has(tid)) return this.pieces.get(tid);
    const url=this.models.packs.offline.base+'/mods/'+tid+'.bin';
    const p=bytes(url).then(b=>parseSMB(b)[0]).catch(e=>{this.pieces.delete(tid);throw e;});
    return cache(this.pieces,tid,p,64);
  }
  source(id) {
    if (this.sources.has(id)) return this.sources.get(id);
    const pack=id==='AA12'?'weapons':'offline';
    const {base,meta}=this.models.packs[pack], row=meta.meshes[id];
    const file=pack==='weapons'?row.parts.file:row.parts;
    const p=Promise.all([bytes(base+'/meshes/'+id+'.bin'),bytes(base+'/'+file)]).then(([buf,bones])=>{
      const geo=parseSMB(buf)[0], part=new Uint8Array(bones,8);
      if (geo.attributes.position.count!==part.length) throw Error('bad vertex groups '+id);
      return {geo,part,pack,row,id};
    }).catch(e=>{this.sources.delete(id);throw e;});
    return cache(this.sources,id,p,12);
  }
  // modes: {瞄具路由: 倍镜档位} (第一人称切档位时换掉的件), 默认都是第 0 档
  get(item,modes=null) {
    const on=Object.entries(modes||{}).filter(([,k])=>k).sort();
    const key=signature(item)+'#'+JSON.stringify([slotOrder(item),on]);
    if (this.ready.has(key)) {const r=this.ready.get(key);this.ready.delete(key);this.ready.set(key,r);return Promise.resolve(this.used(r));}   // 刚用过的排到最后, 挤的是最久没用的
    if (this.loading.has(key)) return this.loading.get(key);
    const nodes=this.rig?.nodes(item);
    const promise=(nodes ? this.assemble(item,nodes,modes) : this.build(item)).then(rec=>cache(this.ready,key,this.used(rec),40,r=>{if(r){r.geo.dispose();this.late.push(r.geo);}}))
      .finally(()=>this.loading.delete(key));
    this.loading.set(key,promise);return promise;
  }
  // 离线端装配: 每个节点 (weaponRig.nodes) 的网格 × 节点变换。顶点全留 (顺序 = 节点前序, 第一人称蒙皮按它对), 不显示的变体 (折叠机瞄 / 其它档位) 只去掉三角形
  async assemble(item,nodes,modes) {
    const {straight}=this.rig.sights(nodes), show=this.rig.variants(nodes,straight,modes), meshed=nodes.filter(n=>n.rec.mesh);
    const geos=await Promise.all(meshed.map(n=>this.piece(n.tid)));
    const nv=meshed.reduce((a,n)=>a+n.rec.mesh.nv,0), pos=new Float32Array(nv*3), nrm=new Int8Array(nv*4), uv=new Uint16Array(nv*2), part=new Uint8Array(nv);
    const geo=new THREE.BufferGeometry(), index=[], mats=[], ranges=[], v=new THREE.Vector3(), N=new THREE.Matrix3(); let o=0;
    const group=new Map();   // 旧的三组刚体 (1 弹匣 2 枪机 / 滑套): 没有动作族部件表时用
    const groupOf=(n,b)=>{for(;b>=0;b=n.rec.b[b][1]){const name=n.rec.b[b][0];if(name===MAG)return 1;if(MOVING.has(name))return 2;}return n.slot===MAG?1:n.parent?group.get(n):0;};
    for (const n of nodes) group.set(n,!n.parent?0:n.slot===MAG?1:(()=>{const [p,b]=n.bone||[];return p?groupOf(p,b):group.get(n.parent);})());
    for (const [k,n] of meshed.entries()) {
      const g=geos[k], M=n.M, R=n.rec.mesh, E=N.getNormalMatrix(M).elements, a=g.attributes, start=index.length;
      if (a.position.count!==R.nv) throw Error('单件网格和 partrig.json 对不上: '+n.rec.n);
      for (let i=0;i<R.nv;i++) {
        v.fromBufferAttribute(a.position,i).applyMatrix4(M).toArray(pos,(o+i)*3);
        const q=a.normal.array, x=q[i*4],y=q[i*4+1],z=q[i*4+2], X=E[0]*x+E[3]*y+E[6]*z,Y=E[1]*x+E[4]*y+E[7]*z,Z=E[2]*x+E[5]*y+E[8]*z, l=127/(Math.hypot(X,Y,Z)||1);
        nrm[(o+i)*4]=X*l;nrm[(o+i)*4+1]=Y*l;nrm[(o+i)*4+2]=Z*l;
      }
      uv.set(a.uv.array,o*2);
      let c=o; for (const [count,b] of R.v) {part.fill(groupOf(n,b),c,c+count);c+=count;}
      for (const [mi,from,count,variant] of R.sec) {
        if (!show[n.i].has(variant)) continue;
        const at=index.length, src=g.index.array; for (let j=from;j<from+count;j++) index.push(src[j]+o);
        let mat=this.models.material(R.mats[mi],'offline');
        if (mat.uniforms?.uLens) {   // 红点 / 全息: 准星跟着这件瞄具自己的朝向和镜片中心 (同一材质可能装了两个)
          const L=(n.rec.m||[]).find((m,i)=>m.kind==='collimator' && (!variant||variant==='m'+i))?.lens; const tex=mat.uniforms.uMark.value;mat=mat.clone();mat.uniforms.uMark.value=tex;mat.name=R.mats[mi];mat.userData.placed=true;
          if (L) mat.uniforms.uLens.value.set(...L.c).applyMatrix4(M);
          mat.uniforms.uRight.value.set(0,0,1).transformDirection(M);mat.uniforms.uUp.value.set(0,1,0).transformDirection(M);
        }
        if (!mats.includes(mat)) mats.push(mat); const last=geo.groups.at(-1), m=mats.indexOf(mat);
        if (last && last.materialIndex===m && last.start+last.count===at) last.count+=count; else geo.addGroup(at,count,m);
      }
      ranges.push({route:n.route,start,count:index.length-start}); o+=R.nv;
    }
    if (!index.length) return null;
    geo.setAttribute('position',new THREE.BufferAttribute(pos,3));geo.setAttribute('normal',new THREE.BufferAttribute(nrm,4,true));geo.setAttribute('uv',new THREE.Float16BufferAttribute(uv,2));
    geo.setIndex(new THREE.BufferAttribute(nv>65535?new Uint32Array(index):new Uint16Array(index),1));
    const box=new THREE.Box3(), lo=[Infinity,Infinity,Infinity], hi=[-Infinity,-Infinity,-Infinity];   // 只算显示出来的三角形
    for (const i of index) for (let j=0;j<3;j++) {const x=pos[i*3+j];if(x<lo[j])lo[j]=x;if(x>hi[j])hi[j]=x;}
    box.min.set(...lo);box.max.set(...hi);geo.boundingBox=box;geo.boundingSphere=box.getBoundingSphere(new THREE.Sphere());
    const anchors=new Map();
    for (const n of nodes) for (const [slot,[t]] of Object.entries(n.rec.s)) {const p=v.setFromMatrixPosition(new THREE.Matrix4().multiplyMatrices(n.M,matOf(t))).toArray();anchors.set((n.route?n.route+'/':'')+slot,p);}
    const alias={mod_pistol_grip:'mod_pistolgrip',mod_mount:'mod_mount_000'};   // 模板插槽名和预制体挂点名对不上的两个
    for (const [r,p] of [...anchors]) {const s=r.split('/'), q=alias[s.at(-1)];if (q) {s[s.length-1]=q;if (!anchors.has(s.join('/'))) anchors.set(s.join('/'),p);}}
    const gun=this.models.packs.offline.meta?.meshes?.[nodes[0].tid];
    return {gripSource:gun && this.models.grips?.items[nodes[0].tid],geo,mats,bbox:[...lo,...hi],lods:[geo],part,full:true,offline:true,rigged:true,ranges,anchors};
  }
  async build(item) {
    // Snapshot the routes synchronously so an edit during a network request cannot corrupt the cache.
    const specs=[];
    const collect=(it,parent=null,name='',preset=null,route='')=>{
      const d=ITEMS[it.id], local=preset && preset[0]===it.id && preset[1]>=0;
      const single=parent && this.rig && !d.build && !local && d.piece.length===1 && this.rig.parts[d.piece[0]];   // 有单件网格的弹匣装在 Lite 整枪 (AA-12) 上
      if (single?.mesh) {specs.push({id:d.piece[0],rec:single,d,parent,name,route});return;}
      const [id,index,fit]=d.build ? [d.offlineModel || d.model,0] : local ? [parent.id,preset[1],d.piece[2]] : d.piece;
      const spec={id,index,fit,d,parent,name,route,local};specs.push(spec);
      const tree=d.build || (local && preset[2]);
      for (const [slot,child] of Object.entries(it.mods || {})) collect(child,spec,slot,tree?.[slot],route?route+'/'+slot:slot);
    };
    collect(item);
    const sources=await Promise.all(specs.map(s=>s.rec ? this.piece(s.id) : this.source(s.id)));
    const positions=[],normals=[],uv=[],bones=[],indices=[],mats=[],ranges=[];
    const geo=new THREE.BufferGeometry();
    const mount=new THREE.Matrix4(), turn=new THREE.Quaternion(), at=new THREE.Vector3(), one=new THREE.Vector3(1,1,1);
    for (const [si,spec] of specs.entries()) {
      if (spec.rec) {   // 挂点 = 枪身骨骼的绑定姿势 (weapons.json parts.bind, 骨骼系绕 z 转 90° 才是枪模系); 和离线端 AA-12 预制体的 mod_magazine 是同一个变换
        const g=sources[si].attributes, {mats:names,sec}=spec.rec.mesh, bone=spec.parent.row.parts?.bones.indexOf(spec.name) ?? -1, b=spec.parent.row.parts?.bind[bone], base=bones.length, first=indices.length;
        if (!b) throw Error('枪身没有挂点 '+spec.name);
        mount.compose(at.set(-b[1],b[0],b[2]),turn.set(-b[4],b[3],b[5],b[6]),one);
        for (let i=0;i<g.position.count;i++) {
          positions.push(...at.fromBufferAttribute(g.position,i).applyMatrix4(mount).toArray());
          normals.push(...at.fromArray(g.normal.array,i*4).applyQuaternion(turn).toArray().map(Math.round),0);
          uv.push(g.uv.array[i*2],g.uv.array[i*2+1]);bones.push(bone);
        }
        for (const [mi,from,count,variant] of sec) {
          if (variant) continue;
          const start=indices.length, src=sources[si].index.array, mat=this.models.material(names[mi],'offline');
          for (let j=from;j<from+count;j++) indices.push(src[j]+base);
          if (!mats.includes(mat)) mats.push(mat);
          geo.addGroup(start,count,mats.indexOf(mat));
        }
        ranges.push({route:spec.route,start:first,count:indices.length-first});continue;
      }
      const source=sources[si], {geo:g,part,pack,row,id}=source, {index,d,parent,name,fit,route}=spec;
      spec.row=row;
      const aa=id==='AA12', component=row.components?.[index];
      const own=row.anchors?.[component?.slot] || zero;
      let offset=parent?.offset || zero;
      if (parent && !spec.local && !aa) {
        const dest=parent.row.anchors?.[name] || parent.row.anchors?.[name.replace('pistolgrip','pistol_grip')] || own;
        offset=dest.map((v,j)=>v-own[j]+offset[j]);
      }
      spec.offset=offset;
      const lengthScale=fit ? Math.min(1.36,Math.max(.66,Math.sqrt(d.mag/(ITEMS[fit]?.mag || d.mag)))) : 1;
      const lower=component?.vertexStart || 0, upper=lower+(component?.vertexCount ?? part.length);
      const {position:p,normal:n,uv:t}=g.attributes;
      const map=new Int32Array(upper-lower).fill(-1),start=indices.length;
      for (let i=lower;i<upper;i++) {
        if (aa && (part[i]>=1 && part[i]<=3)!==!!index) continue;
        map[i-lower]=bones.length;
        positions.push(p.getX(i)+offset[0],(p.getY(i)-own[1])*lengthScale+own[1]+offset[1],p.getZ(i)+offset[2]);
        normals.push(...n.array.subarray(i*4,i*4+4));uv.push(t.array[i*2],t.array[i*2+1]);
        bones.push(aa ? part[i] : name===MAG?1:part[i]);
      }
      const idx=g.index.array;
      for (const group of g.groups) {
        const from=indices.length;
        for (let j=group.start,end=j+group.count;j<end;j+=3) {
          const a=map[idx[j]-lower],b=map[idx[j+1]-lower],c=map[idx[j+2]-lower];
          if (a>=0 && b>=0 && c>=0) indices.push(a,b,c);
        }
        if (indices.length===from) continue;
        const mat=this.models.material(row.mats[group.materialIndex],pack);
        if (!mats.includes(mat)) mats.push(mat);
        geo.addGroup(from,indices.length-from,mats.indexOf(mat));
      }
      ranges.push({route,start,count:indices.length-start});
    }
    if (!indices.length) return null;
    geo.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    geo.setAttribute('normal',new THREE.Int8BufferAttribute(normals,4,true));
    geo.setAttribute('uv',new THREE.Float16BufferAttribute(new Uint16Array(uv),2));
    geo.setIndex(indices);geo.computeBoundingBox();
    const bbox=[...geo.boundingBox.min,...geo.boundingBox.max];
    return {gripSource:this.models.grips?.items[specs[0].id],geo,mats,bbox,lods:[geo],part:new Uint8Array(bones),full:true,offline:specs[0].id!=='AA12',ranges};
  }
}
