// Some background blocks include a second, combined glass surface at the
// playable pane. At that point the real pane handles the hit, intact or broken.
// Test each proxy triangle hit separately so the far side can still stop a ray.
import {Vector3, Triangle, Box3, Matrix4} from '../lib/three.module.js';
import {glassProxyRows} from './glassProxyRows.js';

export function bindGlassProxy(key,S,panes) {
  const rows=glassProxyRows[key];
  if(!rows || rows[0]!==S.count)return;
  const raw=new Uint32Array(S.f.buffer,S.f.byteOffset,S.f.length);
  let hash=0;
  for(let j=2;j<rows.length;j++){
    const i=rows[j];
    if(S.material[i]!==10 || panes.has(i))return;
    for(let k=0;k<13;k++)hash=(Math.imul(hash,31)+raw[i*19+k])|0;
  }
  if((hash>>>0)!==rows[1])return;

  const bins=new Map(),matrix=new Matrix4(),box=new Box3(),f=S.f;
  const cell=x=>Math.floor(x/3), id=(x,z)=>x*65536+z;
  for(const [i,p]of panes){
    if(i!==p.i)continue;
    const o=i*19+1;
    matrix.set(f[o],f[o+3],f[o+6],f[o+9], f[o+1],f[o+4],f[o+7],f[o+10],
               f[o+2],f[o+5],f[o+8],f[o+11],0,0,0,1);
    box.copy(p.model.box).applyMatrix4(matrix).expandByScalar(.025);
    for(let x=cell(box.min.x);x<=cell(box.max.x);x++)for(let z=cell(box.min.z);z<=cell(box.max.z);z++){
      const k=id(x,z);
      if(!bins.has(k))bins.set(k,[]);
      bins.get(k).push(p);
    }
  }
  const v=new Vector3(),near=new Vector3(),t=new Triangle(),a=S.inv;
  const covered=(x,y,z)=>{
    const list=bins.get(id(cell(x),cell(z)));
    if(!list)return false;
    for(const p of list){
      const m=p.i*12;
      v.set(a[m]*x+a[m+1]*y+a[m+2]*z+a[m+3],
            a[m+4]*x+a[m+5]*y+a[m+6]*z+a[m+7],
            a[m+8]*x+a[m+9]*y+a[m+10]*z+a[m+11]);
      const {idx,points,box}=p.model;
      if(box.distanceToPoint(v)>.025)continue;
      for(let j=0;j<idx.length;j+=3){
        t.a.fromArray(points,idx[j]*3);t.b.fromArray(points,idx[j+1]*3);t.c.fromArray(points,idx[j+2]*3);
        if(!t.containsPoint(v))continue;
        // Measure in world units even when source meshes carry a local scale.
        t.closestPointToPoint(v,near).sub(v);
        const o=p.i*19+1,{x:dx,y:dy,z:dz}=near;
        if(Math.hypot(f[o]*dx+f[o+3]*dy+f[o+6]*dz,f[o+1]*dx+f[o+4]*dy+f[o+7]*dz,f[o+2]*dx+f[o+5]*dy+f[o+8]*dz)<.025)return true;
      }
    }
    return false;
  };
  const filters=S.glassProxy=Object.create(null);
  for(let j=2;j<rows.length;j++)filters[rows[j]]=covered;
  return ()=>{if(S.glassProxy===filters)delete S.glassProxy;};
}
