// Vehicle glass can share one ballistic collider with the headlights and mirrors.
// Each entry stores the verified ranges of *both* layers of one window. A hit
// outside those faces remains an ordinary material impact. No changes to hulls.
import {Mesh,Triangle,Vector3} from '../lib/three.module.js';
import {vehiclePaneRanges} from './vehiclePaneRanges.js';

const names = new Set(Object.keys(vehiclePaneRanges).map(key=>key.split('|')[0]));
const origin = (x,y,z) => Math.round(x)+','+Math.round(y)+','+Math.round(z);
function stamp({idx,points}) {
  // Production shape packs quantize coordinates, preserving the triangle order.
  let v=points.length;
  for(const x of idx)v=(Math.imul(v,31)+x)|0;
  return v>>>0;
}
function sameTransform(e,k,f,o) {
  for(let j=0;j<12;j++) {
    const x=f[o+j], v=e.mats[16*k+j+Math.floor(j/3)];
    if(Math.abs(v-(j<3?-x:x))>.002)return false;
  }
  return true;
}
function cut(idx,ranges) {
  const mask=new Uint8Array(idx.length/3);
  for(const a of ranges)for(let j=0;j<a.length;j+=2)mask.fill(1,a[j],a[j+1]);
  return idx.filter((_,j)=>!mask[Math.floor(j/3)]);
}
const point=new Vector3(),closest=new Vector3(),tri=new Triangle();
function partAt(S,i,pointWorld,model,panels) {
  const a=S.inv,m=i*12,{x,y,z}=pointWorld;
  point.set(a[m]*x+a[m+1]*y+a[m+2]*z+a[m+3],
            a[m+4]*x+a[m+5]*y+a[m+6]*z+a[m+7],
            a[m+8]*x+a[m+9]*y+a[m+10]*z+a[m+11]);
  const {idx,points}=model;
  let nearest=null,distance=.003**2;
  for(const [visual,faces] of panels)for(let j=0;j<faces.length;j+=2) {
    for(let t=3*faces[j];t<3*faces[j+1];t+=3) {
      tri.a.fromArray(points,3*idx[t]);tri.b.fromArray(points,3*idx[t+1]);tri.c.fromArray(points,3*idx[t+2]);
      const d=tri.closestPointToPoint(point,closest).distanceToSquared(point);
      if(d<distance){nearest=visual;distance=d;}
    }
  }
  return nearest;
}

function clearMesh(row) {
  if(row.mesh){row.mesh.removeFromParent();row.mesh.geometry.dispose();row.mesh=null;}
}
function refresh(w,row,g) {
  clearMesh(row);
  const {e,k}=row;
  if(!g || !row.broken.size || !w.group || e.hidden?.[k]===3)return;
  const source=g.lods[0], indices=cut(source.index.array,row.broken.values());
  if(!indices.length)return;
  // Only damaged multi-pane instances need a separate draw. Share the existing
  // material, own the small geometry so stream unload can dispose it safely.
  const geo=source.clone();
  geo.setIndex(new source.index.constructor(indices,1));
  geo.clearGroups();
  const mesh=row.mesh=new Mesh(geo,g.ims[0].material);
  mesh.name=e.md.name+'_remaining';
  mesh.matrixAutoUpdate=false;
  mesh.matrix.fromArray(e.mats,16*k);
  mesh.matrixWorldNeedsUpdate=true;
  w.group.add(mesh);
}

export function bindVehicleGlass(w,S,overrides,visibility) {
  const at=new Map(),vehicles=new Map(),hashes=new Map(),changed=new Map();
  for(const e of w.meshes) {
    if(!e?.ok||!e.n||e.md.src!=='pc'||e.md.layer!=='Detail'||!names.has(e.md.name)||e.md.mats.length!==1)continue;
    for(let k=0;k<e.n;k++) {
      if(e.hidden?.[k])continue;
      const b=k*16+12,key=origin(e.mats[b],e.mats[b+1],e.mats[b+2]);
      if(!at.has(key))at.set(key,[]);
      at.get(key).push({e,k,links:[],broken:new Map()});
    }
  }
  if(at.size)for(let i=0;i<S.count;i++) {
    if(S.material[i]!==10)continue;
    const o=i*19+10, rows=at.get(origin(S.f[o],S.f[o+1],S.f[o+2]));
    if(!rows)continue;
    for(const row of rows) {
      const {e,k}=row;
      if(!sameTransform(e,k,S.f,i*19+1))continue;
      const model=S.models[S.ids[i*38]];
      if(!model?.idx.length)continue;
      if(!hashes.has(model))hashes.set(model,stamp(model));
      // Some maps reuse a topology with different pane order (e.g. Paz).
      const id=[e.md.name,e.md.lods[0],hashes.get(model)].join('|');
      const panels=vehiclePaneRanges[id] || vehiclePaneRanges[id+'|'+w.mapKey+'|'+S.ids[i*38]];
      if(!panels)continue;
      const link={i,model,panels,row};
      row.links.push(link);
      if(!vehicles.has(i))vehicles.set(i,[]);
      vehicles.get(i).push(link);
    }
  }
  function lookup(i,p) {
    const links=vehicles.get(i);
    if(!links||!p)return null;
    for(const {row,panels,model} of links) {
      const visual=partAt(S,i,p,model,panels);
      if(visual&&!row.broken.has(visual.join(',')))return {row,visual};
    }
    return null;
  }
  function hit(i,point) {
    const entry=lookup(i,point);
    if(!entry)return false;
    const {row,visual}=entry,{e,k}=row;
    row.broken.set(visual.join(','),visual);
    for(const link of row.links) {
      const {model,panels}=link;
      const remove=panels.filter(([v])=>row.broken.has(v.join(','))).map(([,c])=>c);
      if(remove.length)overrides[link.i]={points:model.points,box:model.box,idx:cut(model.idx,remove)};
    }
    visibility(e,k,true);
    if(!changed.has(e)) {
      const pending=new Set();
      changed.set(e,pending);
      e.vehicleGlassChanged=g=>{for(const r of pending)refresh(w,r,g);};
    }
    changed.get(e).add(row);
    refresh(w,row,w.geo?.get(e.id));
    return true;
  }
  function dispose() {
    for(const [e,rows] of changed) {
      for(const row of rows)clearMesh(row);
      delete e.vehicleGlassChanged;
    }
    changed.clear();vehicles.clear();
  }
  return {vehicles,lookup,hit,dispose};
}
