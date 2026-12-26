// 只在开局散落物都已摆好后执行。保留原抽签、重力落位和旋转；位置没有把握时不挪。
import { Box3, Vector3, Triangle, Ray } from '../lib/three.module.js';
import { surfaceBelow } from './lootplace.js';

const LIMIT = .30, GAP = .001, EPS = .00025; // 米：最多在附近找 30 cm，留 1 mm 间隙，共面误差 0.25 mm
const V = (x,y,z) => new Vector3(x,y,z);
const dirs = Array.from({length:64}, (_,i) => V(Math.cos(i*Math.PI/32),0,Math.sin(i*Math.PI/32)));
const bbox = (mesh) => {
  const g = mesh.geometry;
  if (!g.boundingBox) g.computeBoundingBox();
  return g.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
};
function body(l) {
  const mesh = l.mesh?.userData?.mesh || l.mesh?.children[0];
  if (!mesh?.geometry?.attributes.position) return null;
  return { l, mesh, box:bbox(mesh) };
}
// 粗筛通过后才读取实际绘制的顶点和索引，不能把另一档 LOD 的顶点也算在内。
function points(b) {
  if (b.v) return b.v;
  const g=b.mesh.geometry, a=g.attributes.position, ix=g.index?.array, p=[], v=[];
  for (let i=0;i<(ix?.length??a.count);i++) {
    const k=ix?ix[i]:i;
    if (!p[k]) { p[k]=V().fromBufferAttribute(a,k).applyMatrix4(b.mesh.matrixWorld); v.push(p[k]); }
  }
  b.p=p; b.box.setFromPoints(v);
  return b.v=v;
}
function faces(b, clip) {
  const g=b.mesh.geometry, ix=g.index?.array, list=[], at=i=>b.p[ix?ix[i]:i];
  const {min,max}=clip;
  for (let i=0;i<(ix?.length??g.attributes.position.count);i+=3) {
    const p=at(i),q=at(i+1),r=at(i+2);
    if (Math.min(p.x,q.x,r.x)>max.x || Math.max(p.x,q.x,r.x)<min.x ||
        Math.min(p.y,q.y,r.y)>max.y || Math.max(p.y,q.y,r.y)<min.y ||
        Math.min(p.z,q.z,r.z)>max.z || Math.max(p.z,q.z,r.z)<min.z) continue;
    const t=[p,q,r]; list.push({t,box:new Box3().setFromPoints(t)});
  }
  return list;
}
// 仅算边穿过三角形内部；包围盒相交、共面、边缘贴住都不是挪动理由。
function crosses(a,b) {
  if (!a.box.intersectsBox(b.box)) return false;
  points(a); points(b);
  const clip=a.box.clone().intersect(b.box), size=clip.getSize(V());
  if (Math.min(size.x,size.y,size.z)<.00001) return false;
  const ray=new Ray(), hit=V(), weights=V();
  function cuts({t},{t:f}) {
    for (let i=0;i<3;i++) {
      const u=t[i],v=t[(i+1)%3],len=u.distanceTo(v);
      ray.origin.copy(u); ray.direction.subVectors(v,u).normalize();
      if (!ray.intersectTriangle(f[0],f[1],f[2],false,hit)) continue;
      const d=u.distanceTo(hit);
      if (d>.00001 && d<len-.00001 && Triangle.getBarycoord(hit,...f,weights) &&
          Math.min(weights.x,weights.y,weights.z)>1e-7) return true;
    }
    return false;
  }
  const A=faces(a,clip), B=faces(b,clip);
  // 局部网格仅存共同包围盒内的三角形，避免复杂枪模逐面对乘。
  const ix=v=>Math.max(0,Math.min(15,Math.floor(v*16)));
  const visit=(box,fn)=>{
    const u=box.min.clone().sub(clip.min).divide(size),v=box.max.clone().sub(clip.min).divide(size);
    for(let x=ix(u.x);x<=ix(v.x);x++) for(let y=ix(u.y);y<=ix(v.y);y++)
      for(let z=ix(u.z);z<=ix(v.z);z++) if(fn(x*256+y*16+z)) return true;
  };
  const cells=[];
  for(const x of A) visit(x.box,i=>{(cells[i]??=[]).push(x);});
  for(const y of B) if(visit(y.box,i=>{
    for(const x of cells[i]||[]) if(x.last!==y){
      x.last=y;
      if(x.box.intersectsBox(y.box)&&(cuts(x,y)||cuts(y,x))) return true;
    }
  })) return true;
  return false;
}
// 按离支撑面的高度分层，避免上方的枪托或哑铃宽边把实际只擦到一点的物品推远。
// 横移与支撑面平行，各顶点的相对高度不变；跨层三角形按边与分层平面的交点计入。
function bands(b,level,count) {
  points(b);
  const g=b.mesh.geometry, ix=g.index?.array, at=i=>b.p[ix?ix[i]:i];
  const groups=Array.from({length:count},()=>[]);
  const put=(p,h)=>{
    for(let i=Math.max(0,Math.floor(h-.01));i<=Math.min(count-1,Math.floor(h+.01));i++) groups[i].push(p);
  };
  const heights=new Float64Array(g.attributes.position.count);
  for(let i=0;i<b.p.length;i++) if(b.p[i]) { const p=b.p[i],h=level(p); heights[i]=h; put(p,h); }
  for(let i=0;i<(ix?.length??g.attributes.position.count);i+=3) for(let j=0;j<3;j++) {
    const u=i+j,v=i+(j+1)%3,x=heights[ix?ix[u]:u],y=heights[ix?ix[v]:v];
    if(x===y || Math.max(x,y)<=0 || Math.min(x,y)>=count) continue;
    const stop=Math.min(count,Math.max(x,y));
    for(let k=Math.max(0,Math.floor(Math.min(x,y))+1);k<stop;k++) put(at(u).clone().lerp(at(v),(k-x)/(y-x)),k);
  }
  return groups.map(group=>group.length?dirs.map(n=>{
    let max=-Infinity; for (const p of group) max=Math.max(max,p.dot(n));
    return max;
  }):null);
}
function candidates(near,{level,own}) {
  const out=[], pairs=[], N=own.length;
  for(const b of near) {
    const other=bands(b,level,N);
    for(let i=0;i<N;i++) if(own[i]&&other[i]) pairs.push([own[i],other[i]]);
  }
  for (const n of dirs) {
    // 沿该方向扫过每件相邻物的禁入区间；从零开始取最近的可行距离。
    const blocks=[];
    for (const [A,B] of pairs) {
      let enter=-Infinity, exit=Infinity;
      for (let j=0;j<dirs.length;j++) {
        const speed=n.dot(dirs[j]), gap=B[j]+A[(j+32)%64]+GAP;
        if (speed>1e-9) exit=Math.min(exit,gap/speed);
        else if (speed< -1e-9) enter=Math.max(enter,gap/speed);
        else if (gap<0) { exit=-Infinity; break; }
      }
      if (exit>0 && enter<exit) blocks.push([enter,exit]);
    }
    let d=0;
    for (const [lo,hi] of blocks.sort((u,v)=>u[0]-v[0])) if (lo<=d) d=Math.max(d,hi);
    if (d>0 && d<=LIMIT) out.push(n.clone().multiplyScalar(d));
  }
  return out.sort((u,v)=>u.lengthSq()-v.lengthSq());
}

const side=([x,z],[u,v],[a,b])=>(u-x)*(b-z)-(v-z)*(a-x);
function hull(pts) {
  pts.sort((p,q)=>p[0]-q[0]||p[1]-q[1]);
  const half=points=>{
    const h=[];
    for(const p of points){
      while(h.length>1&&side(h[h.length-2],h[h.length-1],p)<=0) h.pop();
      h.push(p);
    }
    h.pop(); return h;
  };
  return half(pts).concat(half(pts.reverse()));
}
// 用原支撑面共面的三角形逐片剪掉重心及底部接触点扫过的凸包。
// 这样不会从桌沿移到另一张同高度的桌子，也不靠只测重心猜测物品是否悬空。
function covered(foot,d,floor) {
  let left=[hull(foot.concat(foot.map(([x,z])=>[x+d.x,z+d.z])))];
  for (const tri of floor) {
    const next=[], sign=Math.sign(side(...tri));
    if (!sign) continue;
    for (let poly of left) {
      for (let i=0;i<3&&poly.length>=3;i++) {
        const inside=[], outside=[], dist=P=>sign*side(tri[i],tri[(i+1)%3],P)+1e-10;
        let A=poly.at(-1), da=dist(A);
        for (const B of poly) {
          const db=dist(B);
          if ((da<0)!==(db<0)) {
            const k=da/(da-db), C=[A[0]+k*(B[0]-A[0]),A[1]+k*(B[1]-A[1])];
            inside.push(C); outside.push(C);
          }
          (db<0?outside:inside).push(B); A=B; da=db;
        }
        if (outside.length>=3) next.push(outside);
        poly=inside;
      }
    }
    if (!next.length) return true;
    if (next.length>256) return false;
    left=next;
  }
  return false;
}

// 剪出环境三角形在这层的部分，不能拿斜墙上方的挑檐当成脚边的障碍。
function clipY(poly,y,sign) {
  const out=[];
  let prev=poly.at(-1);
  for (const v of poly) {
    if ((prev.y-y)*(v.y-y)<0) out.push(prev.clone().lerp(v,(y-prev.y)/(v.y-prev.y)));
    if ((v.y-y)*sign>=0) out.push(v);
    prev=v;
  }
  return out;
}
// 离线地形的高度来自单独的格网，不一定收在碰撞包里。只接受同一块无洞、
// 覆盖整段扫掠范围且所有相关顶点均共面的格子。每格两片线性三角形 (pcterrain.js)。
function terrainPlane(tiles,{min,max},height) {
  for(const {cell,cellZ,pos,res,H,holes} of tiles||[]) {
    if(!H||!(cell>0&&cellZ>0)) continue;
    const i0=Math.floor((-max.x-pos[0])/cell),i1=Math.floor((-min.x-pos[0])/cell);
    const j0=Math.floor((min.z-pos[2])/cellZ),j1=Math.floor((max.z-pos[2])/cellZ);
    if(i0<0||j0<0||i1>=res-1||j1>=res-1) continue;
    for(let i=i0;i<=i1+1;i++) for(let j=j0;j<=j1+1;j++) {
      if(i<=i1&&j<=j1&&holes?.[j*(res-1)+i]===0) return false;
      if(!(Math.abs(H[j*res+i]-height(-pos[0]-i*cell,pos[2]+j*cellZ))<=EPS)) return false;
    }
    return true;
  }
  return false;
}
function support(map,a,row) {
  const {l,box}=a, S=map.shotCover, M=map.moveCover;
  if (!l.grounded || !S?.trianglesIn || !M?.trianglesIn) {row.keep='未落地或缺碰撞';return null;}
  const detail={}, y=surfaceBelow(map,l.x,l.z,l.y+.025,.06,detail), n=detail.normal;
  if (!Number.isFinite(y)||!n||n.y<.995) {row.keep='中心无可靠平面';return null;}
  const slope=(x,z)=>-(n.x*x+n.z*z)/n.y, height=(x,z)=>y+slope(x-l.x,z-l.z);
  let low=Infinity, high=-Infinity;
  const base=[[l.x-GAP,l.z-GAP],[l.x+GAP,l.z-GAP],[l.x,l.z+GAP]];
  for (const p of points(a)) {
    const dy=p.y-height(p.x,p.z); low=Math.min(low,dy); high=Math.max(high,dy);
    if (dy<.002) base.push([p.x,p.z]);
  }
  if (Math.abs(low)>EPS) {row.keep='底部不共面';return null;}
  const foot=hull(base);
  const count=Math.min(8,Math.max(1,Math.ceil(high/.04))), step=(high+2*GAP)/count;
  const level=p=>(p.y-height(p.x,p.z)+GAP)/step;
  const own=bands(a,level,count);
  const floor=[], solidFloor=[], walls=[], area=box.clone().expandByScalar(LIMIT+.005);
  let duplicateAtOrigin=false;
  for (const w of [S,M]) {
    const layers=[], vs=w.trianglesIn(...area.min.toArray(),...area.max.toArray(),layers);
    for (let i=0;i<vs.length;i+=9) {
      const tri=[0,3,6].map(j=>V().fromArray(vs,i+j));
      for (const p of tri) p.y-=height(p.x,p.z);
      const layer=layers[i/9];
      if (tri.every(p=>Math.abs(p.y)<=EPS)) {
        const patch=tri.map(p=>[p.x,p.z]);
        floor.push(patch);
        if(w===M ? layer===0 : [0,11,12,30].includes(layer)) solidFloor.push(patch);
      }
      else if (tri.some(p=>p.y>EPS)) {
        const bounds=new Triangle(...tri);
        // 同一台面上有时叠着高模(物资)与略高的低模(挡人)。低模 18 不参与落物，
        // 只标记几乎平行且贴近原支撑面的重复片。垂直面、上层板和门仍全部检查。
        const proxy=w===M && layer===18 && tri.every(p=>Math.abs(p.y)<.012)
          && Math.abs(bounds.getNormal(V()).y)>.9999;
        if (proxy) {
          const patch=tri.map(p=>[p.x,p.z]), sign=Math.sign(side(...patch));
          if (sign && patch.every((p,k)=>sign*side(p,patch[(k+1)%3],[l.x,l.z])>=-1e-10))
            duplicateAtOrigin=true;
        }
        for (let k=0;k<count;k++) {
          if (!own[k]) continue;
          const poly=clipY(clipY(tri,Math.max(EPS,k*step-GAP),1),(k+1)*step-GAP,-1);
          if (!poly.length) continue;
          const gaps=dirs.map((n,i)=>Math.min(...poly.map(p=>n.dot(p)))-own[k][i]);
          walls.push({bounds,gaps,proxy});
        }
      }
    }
  }
  const reject=why=>{(row.blocked??={})[why]=(row.blocked[why]||0)+1;return false;};
  const safe=(d,retry=false)=>{
    d.y=slope(d.x,d.z);
    const swept=box.clone().union(box.clone().translate(d));
    for (const door of map.doors?.list||[]) {
      if (!door.o || door.o.y+door.ymin>swept.max.y || door.o.y+door.ymax<swept.min.y) continue;
      const r=Math.max(door.shotR||0,door.leaf?.length()||0)+(door.travel||0)+.05;
      if (swept.distanceToPoint(V(door.o.x,swept.min.y,door.o.z))<r) return reject('门');
    }
    swept.min.y=EPS; swept.max.y=high+GAP;
    // 地表以上扫过的体积用物体水平投影包围，避免斜放长物的空角误挡。
    if (walls.some(({bounds,gaps,proxy})=>!(retry&&duplicateAtOrigin&&proxy) && swept.intersectsTriangle(bounds) && !dirs.some((axis,i)=>
        gaps[i]>Math.max(0,axis.dot(d))+GAP))) return reject('障碍');
    if (!covered(foot,d,retry?solidFloor:floor) &&
        !(retry && terrainPlane(map.pcTerrain?.tiles,swept,height))) return reject('支撑不连续');
    if (map.pcTerrain||map.terrain) {
      const {min:p,max:q}=swept;
      for(let x=p.x;x<=q.x+.02;x+=.02) for(let z=p.z;z<=q.z+.02;z+=.02)
        if (map.terrainHeight(x,z)>height(x,z)+EPS) return reject('地形');
    }
    return true;
  };
  const terrain=map.pcTerrain?.tiles && Math.abs(map.terrainHeight(l.x,l.z)-y)<EPS;
  return {safe,level,own,proxy:duplicateAtOrigin,terrain};
}

// 触发只认本批抽中的旧点。任务物品、后来丢弃的物品只作障碍。
export function separateAdded(map,batch,all=batch) {
  const active=all.filter(l=>!l.taken), bodies=active.map(body), initial=new Set(batch), report=[];
  for (const a of bodies) {
    if (!a?.l.addedSpot || !initial.has(a.l)) continue;
    const close=a.box.clone().expandByScalar(LIMIT+GAP);
    const near=bodies.filter(b=>b&&b!==a&&close.intersectsBox(b.box));
    if (!near.some(b=>initial.has(b.l)&&!b.l.addedSpot&&crosses(a,b))) continue;
    const row={id:a.l.addedSpot}; report.push(row);
    if (bodies.includes(null)) { row.keep='缺模型'; continue; }
    const plane=support(map,a,row);
    if (!plane) continue;
    const options=candidates(near,plane);
    let d=options.find(v=>plane.safe(v));
    // 首轮已找到的位置原样保留。仅在确认挡人代理重复或原地为真实地形时复查。
    if(!d && ((plane.proxy && row.blocked?.障碍)||(plane.terrain&&row.blocked?.支撑不连续))) {
      d=options.find(v=>plane.safe(v,true));
      if(d) row.rule=plane.terrain?'共面地形':'低模重复面';
    }
    if (!d) { row.keep=row.blocked?'无安全位':'超出就近范围'; continue; }
    const l=a.l;
    l.mesh.position.add(d); l.mesh.updateWorldMatrix(true,true);
    l.x+=d.x; l.y+=d.y; l.z+=d.z;
    l.boxes=null; // 异步落位前可能已计算过拾取盒，挪动后需要按新矩阵重算
    row.delta=d.toArray();
    Object.assign(a,body(l),{v:null,p:null});
  }
  return report;
}
export async function settleAdded(raid) {
  const loose=raid.loose, batch=loose.slice();
  try {
    await Promise.all(batch.map(async l=>{ await l.mesh?.userData.ready; await l.placement; }));
    if (raid.ended||raid.loose!==loose) return [];
    return separateAdded(raid.map,batch,loose);
  } catch(e) { console.warn('散落物避让跳过',e); return []; }
}
