// 对齐 loot.json 的交互点与地图里的实物。相同模型在不同地图中的编号不同。
import * as THREE from '../lib/three.module.js';

export function linkContainers(world, records) {
  const groups=new Map(), bins=new Map(), key=(x,z)=>Math.floor(x)*10000+Math.floor(z);
  const linked=records.map((r,idx)=>{
    const id=r.type+':'+r.p.join(',');
    if (!groups.has(id)) groups.set(id,[]);
    const c={idx, x:r.p[0], y:r.p[1], z:r.p[2], name:r.name, type:r.type, meshId:null};
    groups.get(id).push(c);
    return c;
  });
  if (!world) return linked;
  for (const e of world.meshes) {
    if (!e.ok || e.kind!=='detail' || e.wsize>5) continue;
    for (let k=0;k<e.n;k++) {
      const o=k*16+12, x=e.mats[o], y=e.mats[o+1], z=e.mats[o+2], h=key(x,z);
      if (!bins.has(h)) bins.set(h,[]);
      bins.get(h).push({e,k,x,y,z});
    }
  }
  for (const rows of groups.values()) {
    const c=rows[0], near=[];
    for (let u=-1;u<=1;u++) for (let v=-1;v<=1;v++) {
      const candidates=bins.get(key(c.x+u,c.z+v));
      if (!candidates) continue;
      for (const obj of candidates) {
        const d=Math.hypot(obj.x-c.x,obj.y-c.y,obj.z-c.z);
        if (d<.8) near.push({...obj,d});
      }
    }
    near.sort((a,b)=>a.d-b.d);
    if (!near.length) continue;
    const drawer=rows.length===4 && c.type==='drawer_metal_looting';
    // 同一文件柜重复四条记录。有的柜子横倒在地，不能假设四个抽屉同 X/Z。
    const first=near[0], axis=new THREE.Vector3();
    if (drawer) axis.fromArray(first.e.mats,first.k*16+8).normalize();
    const stack=drawer?near.filter(a=>{
      if (a.e!==first.e) return false;
      const delta=new THREE.Vector3(a.x-first.x,a.y-first.y,a.z-first.z);
      return delta.cross(axis).length()<.09;
    }).slice(0,rows.length):[];
    if (stack.length===rows.length && drawer) {
      const span=k=>Math.max(...stack.map(a=>a[k]))-Math.min(...stack.map(a=>a[k]));
      const axis=['y','x','z'].sort((a,b)=>span(b)-span(a))[0];
      stack.sort((a,b)=>b[axis]-a[axis]);
    }
    const label=c.name;
    for (const a of near) {
      if (a.d>near[0].d+.12 && !stack.includes(a)) continue;
      // 箱体、盖子和把手一起预载，最低画质也不会几米外才冒出。
      a.e.loot=true;
    }
    rows.forEach((row,j)=>{
      const a=stack.length===rows.length ? stack[j] : near[0], e=a.e;
      row.meshId=e.id;
      if (stack.length===rows.length) {
        row.x=a.x; row.y=a.y; row.z=a.z;
        row.name=label+' · '+(j+1);
        row.cabinet=c.idx;
      } else if (Math.hypot(e.cx[a.k]-c.x,e.cy[a.k]-c.y,e.cz[a.k]-c.z)<.8) {
        row.x=e.cx[a.k]; row.y=e.cy[a.k]; row.z=e.cz[a.k];
      }
    });
  }
  world.configure();
  return linked;
}

// 没有对应实例的补给点（含灰盒模式）使用自绘周转箱。按部件实例化，避免全图逐箱绘制。
export function fallbackCrates(containers, map) {
  const missing=containers.filter(c=>c.meshId==null);
  if (!missing.length) return null;
  const group=new THREE.Group(), box=new THREE.BoxGeometry(), matrix=new THREE.Matrix4();
  group.name='supply-crates';
  const bases=missing.map(c=>{
    const ground=map.terrainHeight(c.x,c.z);
    const y=Math.abs(c.y-ground)<.65 ? ground : c.y;
    c.y=y+.29;
    return y;
  });
  for (const [w,h,d,dx,dy,color] of [[.94,.52,.62,0,.26,0x545942],[.98,.085,.66,0,.55,0x77765b],
    [.07,.61,.68,-.32,.30,0x302f28],[.07,.61,.68,.32,.30,0x302f28],[.22,.09,.64,0,.31,0xb39e65]]) {
    const im=new THREE.InstancedMesh(box,new THREE.MeshLambertMaterial({color}),missing.length);
    im.castShadow=im.receiveShadow=true;
    missing.forEach((c,i)=>im.setMatrixAt(i,matrix.makeScale(w,h,d).setPosition(c.x+dx,bases[i]+dy,c.z)));
    group.add(im);
  }
  return group;
}
