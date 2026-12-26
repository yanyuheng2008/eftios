// 地图的导航面已经按角色半径收缩。只跨过本步实际经过的相邻导航面；
// 直接用 locate(终点) 会跨窄缝、串楼层，拿脚下第一条边来滑动又会卡在内部拼缝。
import { CC } from './ccground.js';
const EPS = 5e-5; // 米，必须与 pointInPoly 的判定容差相同
export { EPS as NAV_EPS };
const BOUNDS_EPS = EPS * 2;
const PERP_EPS = 2e-5; // 米，相邻面公共边两侧边线的允许偏差（离线端碰撞体生成的导航面含细长三角形）
// 身体净空查询用的碰撞: 渲染离线端场景时 map.moveCover = 离线端挡人碰撞包 (tools/export_unity_colliders.py --cover,
// map.loadCover 读), 否则退回 Lite 的 shapes.bin (map.cover, 子弹 / 视线也用它)
const cov = map => map.moveCover ?? map.cover;

// 尖角的两侧各允许一点误差，交点却可能远在顶点之外。裁段和定位共用端点边界。
export function inNavBounds(nav,p,x,z) {
  const b=nav.bb,i=p*4,e=BOUNDS_EPS;
  return !b || (x>=b[i]-e && x<=b[i+2]+e && z>=b[i+1]-e && z<=b[i+3]+e);
}

// 上一帧已丢失定位时，只在原面边界 2mm 内修正舍入误差。不得换面、换层或穿门。
export function restoreNavEdge(map,p,x,y,z,level) {
  const {vStart,verts:v,low}=map.nav;
  if(p<0 || p+1>=vStart.length || low?.[p]>level)return null;
  const start=vStart[p]*3,end=vStart[p+1]*3;
  let best=.002**2,px,pz;
  for(let i=start;i<end;i+=3){
    const j=i+3<end?i+3:start, u=v[j]-v[i],w=v[j+2]-v[i+2];
    const t=Math.min(1,Math.max(0,((x-v[i])*u+(z-v[i+2])*w)/(u*u+w*w||1)));
    const a=v[i]+u*t,b=v[i+2]+w*t,d=(a-x)**2+(b-z)**2;
    if(d<=best){best=d;px=a;pz=b;}
  }
  if(px===undefined || !map.pointInPoly(p,px,pz) ||
     !(Math.abs(walkHeight(map,p,px,pz)-y)<.5) ||
     map.doors?.blocks?.(x,z,px,pz,y))return null;
  return {x:px,z:pz};
}

// 将 [0,1] 线段裁到一个凸多边形，保留真正的离开边及其方向。
function clip(nav,p,x,z,dx,dz) {
  const {verts:v,vStart,cx,cz}=nav, start=vStart[p]*3, end=vStart[p+1]*3;
  let lo=0, hi=1, tx=0, tz=0, area=false;
  for (let i=start;i<end;i+=3) {
    const j=i+3<end?i+3:start;
    const u=v[j]-v[i], w=v[j+2]-v[i+2];
    const limit=EPS*(Math.abs(u)+Math.abs(w));
    let side=u*(cz[p]-v[i+2])-w*(cx[p]-v[i]);
    // 中心点保存在 Float32；在几微米宽的接缝上可能被舍入到多边形外。
    // 仅在这一侧贴着中心时改用原始顶点相对该边的叉积之和（不必除以点数）。
    if (Math.abs(side) <= limit*2) {
      side=0;
      for(let k=start;k<end;k+=3) side+=u*(v[k+2]-v[i+2])-w*(v[k]-v[i]);
    }
    if (Math.abs(side)<1e-10) continue;
    area=true;
    const sign=side<0?-1:1;
    const a=sign*(u*(z-v[i+2])-w*(x-v[i])), b=sign*(u*dz-w*dx);
    if (a < -limit && a+b < -limit) return null;
    if (a < -limit) lo=Math.max(lo,-a/b);
    if (a+b < -limit) {
      const t=Math.max(0,-a/b);
      if (t<hi) { hi=t; tx=u; tz=w; }
    }
  }
  if (!area) return clipBox(nav,p,x,z,dx,dz,true);
  if (hi<lo-1e-6) return null;
  // 仅当沿边滑行将越过有限端点时再裁一次。不能把包围盒对角线当作墙的方向。
  if (!inNavBounds(nav,p,x+dx*hi,z+dz*hi)) {
    const box=clipBox(nav,p,x,z,dx,dz,false);
    if (!box) return null;
    lo=Math.max(lo,box.lo);
    hi=Math.min(hi,box.hi);
  }
  return hi>=lo-1e-6 ? {poly:p,lo,hi,tx,tz} : null;
}

// 两图中部分块边由三点共线的三角形连接。只接受它们在轴上的有限区间，
// 以便沿缝行走或去往相邻面，不能从这条线垂直走入空地。
function clipBox(nav,p,x,z,dx,dz,seam) {
  const box=nav.bb, i=p*4, e=seam?EPS:BOUNDS_EPS;
  if (seam && box[i]!==box[i+2] && box[i+1]!==box[i+3]) return null;
  let lo=0, hi=1;
  for (let k=0;k<2;k++) {
    const a=k?z:x, b=k?dz:dx, min=box[i+k], max=box[i+k+2];
    if (Math.abs(b)<1e-10) {
      if (a<min-e || a>max+e) return null;
      continue;
    }
    if (a<min-e || a>max+e) lo=Math.max(lo,((b>0?min:max)-a)/b);
    if (a+b<min-e || a+b>max+e) hi=Math.min(hi,Math.max(0,((b>0?max:min)-a)/b));
    if (Math.max(a,a+b)<min-e || Math.min(a,a+b)>max+e) return null;
  }
  return hi>=lo-1e-6 ? {poly:p,lo,hi,tx:box[i+2]-box[i],tz:box[i+3]-box[i+1]} : null;
}

// level: 现在的姿势能去的面 (0 站着 / 1 蹲着 / 2 趴着), 见 map.loadNav 的 low
export function walkSegment(map,poly,x,z,dx,dz,level=0) {
  const nav=map.nav, low=nav.low;
  // 少数导出的三角形三点共线。可以从这条线上走进相邻真面，但不能将其当作无限平面。
  const start=clip(nav,poly,x,z,dx,dz) ?? {poly,lo:0,hi:0,tx:0,tz:0};
  if (start.lo>0) return null;
  if (start.hi===1) return start;
  const todo=[start], eps=EPS/Math.max(EPS,Math.hypot(dx,dz));
  let last=start;
  for (let i=0;i<todo.length;i++) {
    const p=todo[i];
    for (let j=nav.lStart[p.poly];j<nav.lStart[p.poly+1];j++) {
      const q=nav.lnb[j];
      if (low?.[q]>level || todo.some(t=>t.poly===q)) continue;
      const span=clip(nav,q,x,z,dx,dz);
      if (!span || span.hi<p.lo-eps) continue;
      if (span.lo>p.hi+eps) {
        // 几乎平行地斜穿公共边时，两侧边线的 float32 误差（约 1e-5 m）会被放大成很大的参数差。
        // 只对已连接的邻面，按出口边法向放宽 2e-5 m。
        const len=Math.hypot(p.tx,p.tz), perp=len ? Math.abs(dx*p.tz-dz*p.tx)/len : 0;
        if (!(perp>0 && (span.lo-p.hi)*perp<=PERP_EPS)) continue;
      }
      const t=Math.max(span.lo,p.lo), px=x+t*dx, pz=z+t*dz;
      if (Math.abs(map.polyHeight(p.poly,px,pz)-map.polyHeight(q,px,pz))>.42) continue;
      if (span.hi===1) return span;
      if (span.hi>last.hi) last=span;
      todo.push(span);
    }
  }
  return last;
}

// 长坡接平地时，烘焙出的非共面多边形会把坡脚插值到路面上方。
// 只对有明显高差的多边形向下核对，不把上层地板投射到下一层。
function warped(verts,start,end) {
  // Pick the largest fan triangle so a tiny seam cannot make a planar ramp look warped.
  const a=start*3, x=verts[a],y=verts[a+1],z=verts[a+2];
  let area=0,dx=0,dz=0;
  for(let i=a+3;i+3<end*3;i+=3){
    const u=verts[i]-x,v=verts[i+1]-y,w=verts[i+2]-z;
    const r=verts[i+3]-x,s=verts[i+4]-y,t=verts[i+5]-z,det=u*t-r*w;
    if(Math.abs(det)<=area)continue;
    area=Math.abs(det);dx=(v*t-s*w)/det;dz=(u*s-r*v)/det;
  }
  if(area<1e-6)return false;
  for(let i=a+3;i<end*3;i+=3)if(Math.abs(verts[i+1]-y-dx*(verts[i]-x)-dz*(verts[i+2]-z))>.18)return true;
  return false;
}
// 有高度场地形: Lite 的 map.terrain 或离线端 Unity 地形 map.pcTerrain (期 3 的新图没有 Lite 地形)
export const hasTerrain=map=>!!(map.terrain||map.pcTerrain);
// 导航三角形跨过小土坡时会低于真实地形 (森林有 1,000 多平米低 30 cm 以上, 最深 1.2 m, 趴下时镜头钻进地里): 抬到离线端地形表面。
// 高出 1.3 m 以上的是地下室 / 隧道上方的地表, 不管
export function liftToTerrain(map,y,x,z) {
  if(!map.pcTerrain)return y;
  const t=map.terrainHeight(x,z);
  return t>y && t<y+1.3 ? t : y;
}
export const walkHeight=(map,poly,x,z)=>liftToTerrain(map,flatHeight(map,poly,x,z),x,z);
function flatHeight(map,poly,x,z) {
  const y=map.polyHeight(poly,x,z),{vStart,verts}=map.nav;
  const start=vStart[poly],end=vStart[poly+1];
  if(end-start<4 || !cov(map)?.distance)return y;
  let lo=y,hi=y;
  for(let i=start;i<end;i++){
    const h=verts[i*3+1];lo=Math.min(lo,h);hi=Math.max(hi,h);
  }
  if(hi-lo<.45 || y-lo<.10 || !warped(verts,start,end))return y;
  const terrain=hasTerrain(map) ? map.terrainHeight(x,z) : -Infinity;
  const depth=Math.min(1.65,y-lo+.18);
  const hit=cov(map).distance({x,y:y+.12,z},{x:0,y:-1,z:0},depth+.12);
  const surface=Math.max(terrain,y+.12-hit);
  return surface>=y-depth && surface<y-.10 ? surface+.04 : y;
}

// 有些货场和路面被导航烘焙挖掉了一小段。仅允许在同一连通块内、前后有
// 确切落脚点且中间全程有净空和地面的地方补行走段；没有碰撞包时不推测。
const MAX_GAP=1.65;
export function walkGap(map,poly,x,y,z,ux,uz,level=0) {
  if (!cov(map)?.clearWalk) return null;
  const {comp}=map.nav;
  for (let i=1;i<=Math.round(MAX_GAP/.05);i++) {
    const d=i*.05, px=x+ux*d, pz=z+uz*d;
    const next=map.locate(px,pz,y,.42,level);
    if (!next) continue;
    next.y=walkHeight(map,next.poly,px,pz);
    if (comp[next.poly]!==comp[poly] || Math.abs(next.y-y)>.25) return null;
    if (!cov(map).clearWalk(x,y,z,ux,uz,d,next.y,
          hasTerrain(map) ? (x,z)=>map.terrainHeight(x,z) : null)) return null;
    return {poly,x,y,z,ux,uz,length:d,at:0,end:next};
  }
  return null;
}

// 走下落差 (原版玩家能从任何边沿走下去, 导航里上下两层之间没有连接)。站在地上撞到导航边界时,
// 沿行走方向 1.2 m 内找同一连通块、低 0.42–10 m 的落脚面。导航边离真正的边沿还有一个身位 (收缩 0.3 m),
// 下层导航同样离墙脚 0.3 m, 所以先在上层高度走到 fallAt (身体扫掠盒整个越过边沿) 再按当前水平速度平抛;
// 扫过的身体空间查碰撞包 (moveCover, 没有时 Lite 的 cover; 同 jumpGap)。落点支撑用下层导航面的高度 (导航本身就是按地面生成的)。
// 返回的缺口带 air / drop / fallAt, Player.moveGap 在 fallAt 处转成下落 (重力接着算)。
// 离线端落差没有上限, 摔伤由 Player.land 按落差扣腿 (安全高度 3 m); 10 m 只是防导航把楼顶和地面连成一片。
export const DROP_MIN = .42, DROP_MAX = 10;
export function dropGap(map,poly,x,y,z,ux,uz,speed,gravity=9.81,level=0) {
  if (!cov(map)?.clearWalk) return null;
  const {comp,low}=map.nav, v=Math.max(.6,speed);
  for (let i=1;i*.05<=1.2+1e-9;i++) {
    const d=i*.05, px=x+ux*d, pz=z+uz*d;
    if (map.doors?.blocks(px-ux*.05,pz-uz*.05,px,pz,y)) return null;
    // 这一点上同高 (±0.42) 还有导航面: 前面不是落差 (墙或缝), 交给别的逻辑
    if (map.locate(px,pz,y,DROP_MIN,2)) return null;
    let best=null, bestY=-Infinity;
    for (const q of map._cellPolys(px,pz)) {
      if (low?.[q]>level || comp[q]!==comp[poly] || !map.pointInPoly(q,px,pz)) continue;
      const h=map.polyHeight(q,px,pz);
      if (h<y-DROP_MIN && h>=y-DROP_MAX && h>bestY) { bestY=h; best=q; }
    }
    if (best===null) continue;
    // 导航边只是腐蚀后的边界 (离真边沿约 0.3 m, 也可能是栏杆 / 墙前面): 下层导航面伸到上层楼板底下时
    // 不能在这里直接往下落 (会穿过楼板)。按碰撞包往前找真边沿 = 身体中心下方 ±0.35 m 内没有上层地面,
    // 再走到身体扫掠盒后沿 (0.22 m) 也越过边沿才开始下落; 栏杆、连续的楼板会挡住扫掠, 不算落差。
    const edge=dropEdge(map,x,y,z,ux,uz,d);
    if (edge===null) return null;
    const initialY=walkHeight(map,best,px,pz);
    const gap=trajectory(edge+.22,initialY);
    // 斜边上身体盒的后沿已经离地，脚底半球却可能还碰着边。
    // 只有回查过的断口才补试一次，最远到半球后缘，落点和扫掠全部重算。
    if (gap || edge>=d-.05) return gap;
    return trajectory(Math.min(edge+CC.radius,d-.05+.22),initialY);
  }
  return null;

  function trajectory(fallAt,endY) {
    // 边下可能是地坑，前方却是较高的楼板。按最终落点的实际高度缩短
    // 平抛距离，再核对同区、姿态和净空；不能拿坑底的飞行时间穿过楼板。
    const reach=h=>fallAt+v*Math.sqrt(2*Math.max(0,y-h)/gravity);
    let length=Math.min(reach(endY),DROP_REACH), land=null, speed=v;
    for(let retry=0;retry<3;retry++){
      const lx=x+ux*length,lz=z+uz*length;
      let landY=-Infinity;
      land=null;
      for (const q of map._cellPolys(lx,lz)) {
        if (low?.[q]>level || comp[q]!==comp[poly] || !map.pointInPoly(q,lx,lz)) continue;
        const h=map.polyHeight(q,lx,lz);
        if (h<y-DROP_MIN && h>=y-DROP_MAX && h>landY) { landY=h; land=q; }
      }
      if (land===null) return null;
      endY=walkHeight(map,land,lx,lz);
      if (!(endY<y-DROP_MIN)) return null;
      const target=reach(endY);
      if(length<=target+1e-6)break;
      // 目标楼板的小幅高差可能让落点刚好退到窄边（夜工厂栈桥）。
      // 仅允许一个采样格内、速度差不超过 1.5% 的修正，并重扫修正后的整条轨迹。
      if(length-target<=.05 && length-fallAt<=(target-fallAt)*1.015){
        speed=v*(length-fallAt)/(target-fallAt);
        break;
      }
      length=target;land=null;
    }
    if(land===null)return null;
    // 水平段先结束时，最后一段还要把垂直落到地面的身体空间一起扫完。
    const height=s=>s<=fallAt ? 0 : s>=length-1e-7 ? endY-y : Math.max(endY-y,-.5*gravity*((s-fallAt)/speed)**2);
    // 高度场高过上层脚底 0.5 m 的是地下 / 室内上方的地表, 与这次下落无关
    const ground=(gx,gz)=>{const t=hasTerrain(map) ? map.terrainHeight(gx,gz) : -Infinity;return t>endY+.2 && t<y+.5 ? t : endY;};
    if (!cov(map).clearWalk(x,y,z,ux,uz,length,endY,ground,height)) return null;
    return {poly,x,y,z,ux,uz,length,at:0,end:{poly:land,y:endY},air:true,drop:true,fallAt,speed};
  }
}
// 平抛水平距离上限: 冲刺约 6 m/s 从 10 m 落下约 8.6 m。扫掠要一直扫到落地, 否则中间的楼板查不到
const DROP_REACH=9;
// 下层导航面可能比上方的栈桥边缘还远一米。沿连续的空隙回查到真正的
// 脱离点，避免松手时悬停在空中。先找最靠近下层的断口，不能误用之前的缝。
function dropEdge(map,x,y,z,ux,uz,d) {
  const c=cov(map), o={x:0,y:y+.35,z:0}, down={x:0,y:-1,z:0};
  const supported=s=>{
    o.x=x+ux*s; o.z=z+uz*s;
    return c.distance(o,down,.7)<=.7 || hasTerrain(map) && Math.abs(map.terrainHeight(o.x,o.z)-y)<=.35;
  };
  const start=Math.max(0,d-.05);
  for (let s=start;s<=d+.8+1e-9;s+=.05) {
    if (supported(s)) continue;
    if (s===start) while (s>=.05-1e-9 && !supported(s-.05)) s-=.05;
    return Math.max(0,s);
  }
  return null;
}

// 起跳后，烘焙的步行边界不再是无限高的墙。只跨向当前速度和剩余
// 滞空时间能到达的第一个同区落脚点，途中检查整个人体和动态门扇。
export function jumpGap(map,poly,x,y,z,ux,uz,flight) {
  if (!cov(map)?.clearWalk || flight.speed<.1 || flight.lift<.04)return null;
  const {speed,lift,vy,gravity}=flight;
  const height=d=>lift+(vy-.5*gravity*d/speed)*d/speed;
  const reach=Math.min(2.25,speed*(vy+Math.sqrt(vy*vy+2*gravity*(lift+1.2)))/gravity);
  for(let i=1;i*.05<=reach;i++){
    const d=i*.05,px=x+ux*d,pz=z+uz*d;
    if(map.doors?.blocks(px-ux*.05,pz-uz*.05,px,pz,y))return null;
    const next=map.locate(px,pz,y,1.35);
    if(!next)continue;
    if(map.nav.comp[next.poly]!==map.nav.comp[poly])return null;
    next.y=walkHeight(map,next.poly,px,pz);
    const rise=next.y-y;
    if(rise< -1.2 || rise>.85 || height(d)<rise)return null;
    if(!cov(map).clearWalk(x,y,z,ux,uz,d,next.y,
        hasTerrain(map) ? (x,z)=>map.terrainHeight(x,z) : null,height))return null;
    return {poly,x,y,z,ux,uz,length:d,at:0,end:next,air:true};
  }
  return null;
}
