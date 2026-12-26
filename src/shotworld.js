// Ray queries against FSHP/FINS collision geometry. Keep one pair of packed
// buffers per active map. No rendering objects or triangle copies per instance.
//
// 两种包都用这个类 (格式相同: 模型 + 76 字节实例):
// - Lite 的 shapes.bin / instances.bin (map.cover): 实例第二个 u16 = 表面材质号 (脚步声 surfaceAt 用)
// - 离线端碰撞包 (tools/export_unity_colliders.py --cover): 第二个 u16 = Unity 物理层。
//   挡人包 cover_pc.* (map.moveCover, 层 0/8/18/29) 和子弹包 shot_pc.* (map.shotCover, 层 4/11/12/30 + shot_pc_ball.bin 的
//   BallisticCollider 穿透表) 用 ShotWorld.load 读。子弹包的层和穿透规则见 analysis/shot_cover/REPORT.md。
//   门板包 door_pc.* (doors.shot) 同格式, 但矩阵是相对铰链、门关着时的, doorIds[i] = 所属的门: 不走 distance(), doors.js 把射线转进门的坐标后逐个 rayAt()。
// distance() 对每个模型按需建 BVH (离线端 HighPoly 车辆碰撞体一个就有 2 万多面, 逐面扫太慢), 实例的逆矩阵在构造时算好。
import * as THREE from '../lib/three.module.js';

const CELL=10, key=(x,z)=>x*65536+z;
const cell=x=>Math.floor(x/CELL);
const inverse=new THREE.Matrix4(), a=new THREE.Vector3(), b=new THREE.Vector3(), c=new THREE.Vector3();
const bounds=new THREE.Box3();
// 少于这么多三角形的模型直接逐面测; 叶子最多 LEAF 个三角形
const SMALL=24, LEAF=8;
const stack=new Int32Array(128);
// 离线端子弹包里对视线透明的层: TransparentCollider 30 (窗玻璃 / 铁丝网 / 格栅 / 栏杆, 名字就是「透明碰撞体」, 和 12 分开放),
// Water 4。HighPoly 12 里的玻璃多是灯罩 / 电视屏, 照挡。
export const SIGHT_TRANSPARENT=new Set([4,30]);
// shot_pc_ball.bin 的 f32 列 (tools/export_unity_colliders.py 的 BALL_COLUMNS 同名同序) → 实例数组 penLevel / penChance / ricochet / frag / devChance / dev
export const BALL_COLUMNS=['level','chance','ric','frag','devChance','dev'];

// 脚步声地面号 (audio.js step 的 walk0…walk20, 素材 = 离线端 movement 声音库, 见 tools/export_offline_audio.py steps()):
// 0 混凝土 1 金属 2 木 3 水洼 4 碎石 5 矮草 6 土 7 沥青 8 瓷砖 9 塑料 10 薄金属 11 薄木 12 碎玻璃 13 整块玻璃 14 杂物 15 石板 17 沼泽 18 波纹铁皮 19 木 20 雪。
// 离线端 BallisticCollider 材质 (EFT MaterialType, 下标) → 地面号。对照表是按名字配的 (推断): BallisticCollider.SurfaceSound 两图几乎全是 0,
// 非 0 的几百个 (厚木 → 木、薄金属 → 薄金属、玻璃 → 玻璃) 和按材质配的结果一致。没列的 (-1) 用调用方的默认 (地形上 = 土, 否则混凝土)。
export const SURFACE_BY_MATERIAL=[
  -1, 7, 14, 14, 10, 0, 14, -1, 14, 14,   // 0 未知 1 沥青 2 尸体 3 纸板 4 铁丝网 5 混凝土 6 布 7 - 8 废纸 9 软物
  13, 12, 10, 5, 5, 4, 10, 1, 6, 0,       // 10 玻璃 11 碎玻璃 12 格栅 13/14 草 (两图没有) 15 碎石 16 薄金属 17 厚金属 18 泥 (两图没有) 19 ?
  9, 0, 6, 6, 8, 3, 3, 11, 2, -1,         // 20 塑料 21 石头 22 土 23 林地土 (两图没有) 24 瓷砖 25 水 26 水洼 27 薄木 28 厚木 29 -
  9];                                     // 30 橡胶

// 中位数切分的 BVH (按包围盒中心最长轴), 深度优先存: 左孩子 = 节点 + 1, info = [右孩子 | 叶子起点, 叶子三角形数 (0 = 内部节点)]
function buildBVH(points,idx){
  const n=idx.length/3, order=new Uint32Array(n), cen=new Float32Array(n*3), tb=new Float32Array(n*6);
  for(let t=0;t<n;t++){
    order[t]=t;
    const a=idx[t*3]*3,b=idx[t*3+1]*3,c=idx[t*3+2]*3;
    for(let k=0;k<3;k++){
      const va=points[a+k],vb=points[b+k],vc=points[c+k];
      const lo=Math.min(va,vb,vc),hi=Math.max(va,vb,vc);
      tb[t*6+k]=lo;tb[t*6+3+k]=hi;cen[t*3+k]=(lo+hi)*.5;
    }
  }
  const cap=2*n+1, box=new Float32Array(cap*6), info=new Int32Array(cap*2);
  let count=0;
  const select=(lo,hi,k,axis)=>{
    hi--;
    while(hi>lo){
      const pivot=cen[order[(lo+hi)>>1]*3+axis];
      let i=lo,j=hi;
      while(i<=j){
        while(cen[order[i]*3+axis]<pivot)i++;
        while(cen[order[j]*3+axis]>pivot)j--;
        if(i<=j){const s=order[i];order[i]=order[j];order[j]=s;i++;j--;}
      }
      if(k<=j)hi=j;else if(k>=i)lo=i;else break;
    }
  };
  const build=(start,end)=>{
    const node=count++, o=node*6;
    let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
    let cx0=Infinity,cy0=Infinity,cz0=Infinity,cx1=-Infinity,cy1=-Infinity,cz1=-Infinity;
    for(let i=start;i<end;i++){
      const t=order[i],q=t*6,p=t*3;
      if(tb[q]<x0)x0=tb[q]; if(tb[q+1]<y0)y0=tb[q+1]; if(tb[q+2]<z0)z0=tb[q+2];
      if(tb[q+3]>x1)x1=tb[q+3]; if(tb[q+4]>y1)y1=tb[q+4]; if(tb[q+5]>z1)z1=tb[q+5];
      const cx=cen[p],cy=cen[p+1],cz=cen[p+2];
      if(cx<cx0)cx0=cx; if(cx>cx1)cx1=cx; if(cy<cy0)cy0=cy; if(cy>cy1)cy1=cy; if(cz<cz0)cz0=cz; if(cz>cz1)cz1=cz;
    }
    box[o]=x0;box[o+1]=y0;box[o+2]=z0;box[o+3]=x1;box[o+4]=y1;box[o+5]=z1;
    const ex=cx1-cx0,ey=cy1-cy0,ez=cz1-cz0, m=end-start;
    if(m<=LEAF || Math.max(ex,ey,ez)<=0){info[node*2]=start;info[node*2+1]=m;return node;}
    const axis=ex>=ey&&ex>=ez?0:ey>=ez?1:2, mid=(start+end)>>1;
    select(start,end,mid,axis);
    build(start,mid);
    info[node*2]=build(mid,end);info[node*2+1]=0;
    return node;
  };
  build(0,n);
  return {box:box.slice(0,count*6),info:info.slice(0,count*2),order};
}

// 射线在工厂这种多层室内经常只查脚下几十厘米，10m 格子里却挤了几百个实例。
// 对热点格子的 3 轴各分 16 档，首尾两档延至无穷，不能裁掉伸出格子的物体。
// 前缀/后缀的每一位都是原 list 中的下标；筛掉包围盒肯定相离的项后仍按原顺序
// 做 slab、模型和穿透判定。顺序会影响跳过玻璃、重面和穿透掷骰，不能空间重排。
const bin=v=>Math.max(0,Math.min(15,Math.floor(v)));
function rayPage(list,f,x,z){
  const n=(list.length+31)>>>5;
  const p=list.rayPage||(list.rayPage={});
  // 车盖/柜门改变列表时整页失效，字数不变就复用缓冲。
  const bits=p.n===n?p.bits.fill(0):new Uint32Array(96*n);
  const ax=x*CELL-3,az=z*CELL-3;
  let ay=0;
  for(let j=0;j<list.length;j++){
    const k=list[j]*19+13;ay+=f[k+1]+f[k+4];
  }
  ay=Math.floor(.5*ay/list.length)-8;
  for(let j=0;j<list.length;j++){
    const k=list[j]*19+13,w=j>>>5,b=1<<j;
    bits[bin(f[k]-ax)*n+w]|=b; bits[(16+bin(f[k+3]-ax))*n+w]|=b;
    bits[(32+bin(f[k+1]-ay))*n+w]|=b; bits[(48+bin(f[k+4]-ay))*n+w]|=b;
    bits[(64+bin(f[k+2]-az))*n+w]|=b; bits[(80+bin(f[k+5]-az))*n+w]|=b;
  }
  for(let a=0;a<96*n;a+=32*n){
    for(let i=a+n;i<a+16*n;i++)bits[i]|=bits[i-n];
    for(let i=a+31*n-1;i>=a+16*n;i--)bits[i]|=bits[i+n];
  }
  p.n=n;p.bits=bits;p.ax=ax;p.ay=ay;p.az=az;p.dirty=false;
  return p;
}

// 双面 Möller–Trumbore; 方向不归一 (局部空间), t 是世界距离 (≥ 0.1 mm)。没打到返回 Infinity
function triangle(points,ia,ib,ic,ox,oy,oz,dx,dy,dz){
  const ax=points[ia],ay=points[ia+1],az=points[ia+2];
  const e1x=points[ib]-ax,e1y=points[ib+1]-ay,e1z=points[ib+2]-az;
  const e2x=points[ic]-ax,e2y=points[ic+1]-ay,e2z=points[ic+2]-az;
  const px=dy*e2z-dz*e2y,py=dz*e2x-dx*e2z,pz=dx*e2y-dy*e2x;
  const det=e1x*px+e1y*py+e1z*pz;
  if(det===0)return Infinity;
  const inv=1/det, sx=ox-ax,sy=oy-ay,sz=oz-az;
  const u=(sx*px+sy*py+sz*pz)*inv;
  if(u<0||u>1)return Infinity;
  const qx=sy*e1z-sz*e1y,qy=sz*e1x-sx*e1z,qz=sx*e1y-sy*e1x;
  const v=(dx*qx+dy*qy+dz*qz)*inv;
  if(v<0||u+v>1)return Infinity;
  const t=(e2x*qx+e2y*qy+e2z*qz)*inv;
  return t>=.0001 ? t : Infinity;
}

// 模型局部空间的射线: limit 以内最近的交点, 没有返回 Infinity。打到的三角形 (idx 里的起点) 记在 hitTri
let hitTri=-1;
function rayModel(m,ox,oy,oz,dx,dy,dz,limit,ignore){
  const {points,idx}=m;
  let best=limit,found=false;
  if(idx.length<=SMALL*3){
    for(let h=0;h<idx.length;h+=3){
      const t=triangle(points,idx[h]*3,idx[h+1]*3,idx[h+2]*3,ox,oy,oz,dx,dy,dz);
      if(t<=best&&(!ignore||!ignore(t))){best=t;found=true;hitTri=h;}
    }
    return found?best:Infinity;
  }
  const {box,info,order}=m.bvh||(m.bvh=buildBVH(points,idx));
  const ix=1/dx,iy=1/dy,iz=1/dz;
  let sp=0; stack[sp++]=0;
  while(sp){
    const node=stack[--sp], o=node*6;
    let t0=(box[o]-ox)*ix,t1=(box[o+3]-ox)*ix;
    let lo=t0<t1?t0:t1, hi=t0<t1?t1:t0;
    t0=(box[o+1]-oy)*iy;t1=(box[o+4]-oy)*iy;
    lo=Math.max(lo,t0<t1?t0:t1); hi=Math.min(hi,t0<t1?t1:t0);
    t0=(box[o+2]-oz)*iz;t1=(box[o+5]-oz)*iz;
    lo=Math.max(lo,t0<t1?t0:t1); hi=Math.min(hi,t0<t1?t1:t0);
    if(hi<0 || lo>hi || lo>best)continue;   // NaN (射线贴着轴向平面) 不剔除, 保守
    const n=info[node*2+1];
    if(n){
      for(let i=info[node*2],e=i+n;i<e;i++){
        const t3=order[i]*3, t=triangle(points,idx[t3]*3,idx[t3+1]*3,idx[t3+2]*3,ox,oy,oz,dx,dy,dz);
        if(t<=best&&(!ignore||!ignore(t))){best=t;found=true;hitTri=t3;}
      }
    }else{stack[sp++]=info[node*2];stack[sp++]=node+1;}
  }
  return found?best:Infinity;
}

// 身体盒 (轴对齐, 中心 B.c、半长 B.e) 和三角形 (矩阵 M 转进身体坐标) 相不相交: 分离轴, 13 个轴。先试盒子的三个面 (绝大多数在这里就分开了)
const _local=new THREE.Matrix4(),_m=new THREE.Matrix4(),corners=new Float64Array(24),B={cx:0,cy:0,cz:0,ex:0,ey:0,ez:0};
const apart=(p0,p1,p2,r)=>Math.max(-Math.max(p0,p1,p2),Math.min(p0,p1,p2))>r;
function bodyTri(M,points,idx,j){
  const {cx,cy,cz,ex,ey,ez}=B,i0=idx[j]*3,i1=idx[j+1]*3,i2=idx[j+2]*3,ax=points[i0],ay=points[i0+1],az=points[i0+2],bx=points[i1],by=points[i1+1],bz=points[i1+2],dx=points[i2],dy=points[i2+1],dz=points[i2+2];
  const v0x=(M[0]*ax+M[4]*ay+M[8]*az+M[12])-cx,v1x=(M[0]*bx+M[4]*by+M[8]*bz+M[12])-cx,v2x=(M[0]*dx+M[4]*dy+M[8]*dz+M[12])-cx; if(apart(v0x,v1x,v2x,ex))return false;
  const v0z=(M[2]*ax+M[6]*ay+M[10]*az+M[14])-cz,v1z=(M[2]*bx+M[6]*by+M[10]*bz+M[14])-cz,v2z=(M[2]*dx+M[6]*dy+M[10]*dz+M[14])-cz; if(apart(v0z,v1z,v2z,ez))return false;
  const v0y=(M[1]*ax+M[5]*ay+M[9]*az+M[13])-cy,v1y=(M[1]*bx+M[5]*by+M[9]*bz+M[13])-cy,v2y=(M[1]*dx+M[5]*dy+M[9]*dz+M[13])-cy; if(apart(v0y,v1y,v2y,ey))return false;
  for(let k=0;k<3;k++){   // 边 × 盒子的轴
    const fx=k===0?v1x-v0x:k===1?v2x-v1x:v0x-v2x,fy=k===0?v1y-v0y:k===1?v2y-v1y:v0y-v2y,fz=k===0?v1z-v0z:k===1?v2z-v1z:v0z-v2z,Ax=Math.abs(fx),Ay=Math.abs(fy),Az=Math.abs(fz);
    if(apart(v0y*-fz+v0z*fy,v1y*-fz+v1z*fy,v2y*-fz+v2z*fy,ey*Az+ez*Ay))return false;
    if(apart(v0x*fz+v0z*-fx,v1x*fz+v1z*-fx,v2x*fz+v2z*-fx,ex*Az+ez*Ax))return false;
    if(apart(v0x*-fy+v0y*fx,v1x*-fy+v1y*fx,v2x*-fy+v2y*fx,ex*Ay+ey*Ax))return false;
  }
  const f0x=v1x-v0x,f0y=v1y-v0y,f0z=v1z-v0z,f1x=v2x-v1x,f1y=v2y-v1y,f1z=v2z-v1z,nx=f0y*f1z-f0z*f1y,ny=f0z*f1x-f0x*f1z,nz=f0x*f1y-f0y*f1x;
  return !apart(v0x*nx+v0y*ny+v0z*nz,v1x*nx+v1y*ny+v1z*nz,v2x*nx+v2y*ny+v2z*nz,ex*Math.abs(nx)+ey*Math.abs(ny)+ez*Math.abs(nz));
}

export class ShotWorld {
  // 离线端碰撞包 (cover_pc / shot_pc): pc = manifest 里的 {bin, inst, meta, ball?} (install_cover_pc.py 写的 coverPC / coverPCShot)
  static async load(base,pc,get=fetch){
    const read=async name=>{const r=await get(base+'/'+name);if(!r.ok)throw Error(name+' '+r.status);return r;};
    const [meta,shapes,inst,ball]=await Promise.all([read(pc.meta).then(r=>r.json()),read(pc.bin).then(r=>r.arrayBuffer()),
      read(pc.inst).then(r=>r.arrayBuffer()),pc.ball?read(pc.ball).then(r=>r.arrayBuffer()):null]);
    const world=new ShotWorld({shapes:{offsets:meta.offsets},instances:meta.instances,physicsLayers:true,ballistic:meta.ballistic},shapes,inst,ball);
    if(meta.door)world.doorIds=meta.door;   // 门板包
    return world;
  }

  constructor(manifest,shapes,instances,ballistic=null){
    const dv=new DataView(shapes);
    this.models=manifest.shapes.offsets.map(start=>{
      const n=dv.getUint32(start,true), count=dv.getUint32(start+4,true)*3;
      const points=new Float32Array(shapes,start+8,3*n);
      const Index=n<=65535?Uint16Array:Uint32Array;
      const idx=new Index(shapes,start+8+n*12,count);
      return {points,idx,box:new THREE.Box3().setFromArray(points)};
    });
    const {count,stride}=manifest.instances;
    if(stride!==76 || count*stride!==instances.byteLength)throw Error('unexpected instance layout');
    this.count=count;
    this.f=new Float32Array(instances);this.ids=new Uint16Array(instances);
    this.visited=new Uint32Array(count); this.tick=0;
    this.grid=new Map();this.large=[];
    // 实例第二个 u16 是物理层 (离线端包) 还是表面材质号 (Lite)
    this.physicsLayers=!!manifest.physicsLayers;
    this.inv=new Float32Array(count*12);
    for(let i=0;i<count;i++)this.place(i);
    // BallisticCollider 表 (shot_pc_ball.bin): u8 材质 [n] 补齐到 4 字节, 再按 BALL_COLUMNS 每列 f32 [n]
    // (穿透门槛 / 穿透概率 / 跳弹概率 / 碎裂概率 / 弹道偏转概率 / 偏转幅度; 第一版只有前 3 列, 没有的列不建)
    if(ballistic){
      const pad=(4-count%4)%4, cols=(ballistic.byteLength-count-pad)/(4*count);
      if(!(cols===3||cols===BALL_COLUMNS.length))throw Error('unexpected ballistic table');
      this.material=new Uint8Array(ballistic,0,count);
      const col=k=>new Float32Array(ballistic,count+pad+4*count*k,count);
      [this.penLevel,this.penChance,this.ricochet,this.frag,this.devChance,this.dev]=BALL_COLUMNS.map((_,k)=>k<cols?col(k):undefined);
      this.materials=manifest.ballistic?.materials||[];
    }
    // 视线 (map.lineOfSight) / 枪模日照: 离线端子弹包里跳过透明层
    this.sightSkip=this.physicsLayers ? i=>SIGHT_TRANSPARENT.has(this.ids[i*38+1]) : null;
    // 布娃娃 (ragdoll.js): EFT 碰撞矩阵 Deadbody 23 那一行碰 Terrain 11 / HighPoly 12 / TransparentCollider 30, 不碰 Water 4
    this.bodySkip=this.physicsLayers ? i=>this.ids[i*38+1]===4 : null;
  }

  // 按实例 i 现在的矩阵算逆矩阵、世界包围盒, 放进格子
  place(i){
    const k=i*19+13,f=this.f;
    // Some FINS bounds omit protruding collision faces. Recompute a conservative
    // world AABB before binning; the on-disk instance data remains untouched.
    const m=k-12;
    inverse.set(f[m],f[m+3],f[m+6],f[m+9], f[m+1],f[m+4],f[m+7],f[m+10],
                f[m+2],f[m+5],f[m+8],f[m+11],0,0,0,1);
    bounds.copy(this.models[this.ids[i*38]].box).applyMatrix4(inverse).expandByScalar(.001);
    inverse.invert();
    const e=inverse.elements, w=i*12;
    if(!e[15])this.inv[w]=NaN;   // 奇异矩阵: 射线查询跳过 (同原来的 elements[15] 判断)
    else{this.inv[w]=e[0];this.inv[w+1]=e[4];this.inv[w+2]=e[8];this.inv[w+3]=e[12];
      this.inv[w+4]=e[1];this.inv[w+5]=e[5];this.inv[w+6]=e[9];this.inv[w+7]=e[13];
      this.inv[w+8]=e[2];this.inv[w+9]=e[6];this.inv[w+10]=e[10];this.inv[w+11]=e[14];}
    if(bounds.isEmpty())return;
    bounds.min.toArray(f,k);bounds.max.toArray(f,k+3);
    const x0=cell(f[k]),x1=cell(f[k+3]),z0=cell(f[k+2]),z1=cell(f[k+5]);
    if((x1-x0+1)*(z1-z0+1)>500){this.large.push(i);return;}
    for(let x=x0;x<=x1;x++)for(let z=z0;z<=z1;z++){
      const index=key(x,z);
      let list=this.grid.get(index);
      if(!list)this.grid.set(index,list=[]);
      if(list.rayPage)list.rayPage.dirty=true;
      list.push(i);
    }
  }
  // 同地图同网格的门可共用已有形状 (含 BVH)，仅补一个新的铰链空间变换。
  // 只在装门板包时执行。统一扩一次实例表，重算新实例的逆矩阵、包围盒和格子。
  addDoorInstances(records){
    if(!records.length || !this.doorIds || this.doorIds.length!==this.count)return;
    const start=this.count,n=start+records.length;
    const ids=new Uint16Array(n*38);ids.set(this.ids);
    const f=new Float32Array(ids.buffer),inv=new Float32Array(n*12);inv.set(this.inv);
    this.ids=ids;this.f=f;this.inv=inv;this.visited=new Uint32Array(n);this.count=n;
    for(const key of ['material','penLevel','penChance','ricochet','frag','devChance','dev']){
      const old=this[key];if(!old)continue;
      const column=new old.constructor(n);column.set(old);
      for(let j=0;j<records.length;j++)column[start+j]=old[records[j].src];
      this[key]=column;
    }
    for(let j=0;j<records.length;j++){
      const {id,src,matrix}=records[j],i=start+j,e=matrix.elements;
      ids[i*38]=ids[src*38];ids[i*38+1]=ids[src*38+1];
      let k=i*19+1;
      for(let c=0;c<16;c+=4){f[k++]=e[c];f[k++]=e[c+1];f[k++]=e[c+2];}
      this.doorIds.push(id);
      this.place(i);
    }
  }
  // 实例 i 的矩阵 (本地 → 世界, 3×4 按列), 挪动前留底用
  matrixOf(i){return this.f.slice(i*19+1,i*19+13);}
  // 把实例 i 挪到新的位置 (柜门 / 后备箱盖转动, doors.js syncLid): m = matrixOf 那样的 12 个数。查询照旧走格子, 不多花时间
  move(i,m){
    const k=i*19+13,f=this.f,x0=cell(f[k]),x1=cell(f[k+3]),z0=cell(f[k+2]),z1=cell(f[k+5]),drop=l=>{const n=l?l.indexOf(i):-1;if(n>=0){l.splice(n,1);if(l.rayPage)l.rayPage.dirty=true;}};
    if((x1-x0+1)*(z1-z0+1)>500)drop(this.large);
    else for(let x=x0;x<=x1;x++)for(let z=z0;z<=z1;z++)drop(this.grid.get(key(x,z)));
    f.set(m,k-12); this.place(i); this.moves=(this.moves||0)+1;
  }

  // 世界盒 (x0…z1) 里碰到的三角形, 按世界坐标平铺 (每个 9 个数)。ccground.js 算玩家脚下的高度用
  trianglesIn(x0,y0,z0,x1,y1,z1,layers=null){
    const out=[],f=this.f,seen=new Set();
    const scan=list=>{for(const i of list||[]){
      const k=i*19+1; if(f[k+12]>x1||f[k+15]<x0||f[k+14]>z1||f[k+17]<z0||f[k+13]>y1||f[k+16]<y0||seen.has(i))continue; seen.add(i);
      const model=this.paneOverrides?.[i] || this.models[this.ids[i*38]],{points,idx}=model,v=new Float64Array(9),w=i*12,inv=this.inv;
      const add=j=>{
        for(let q=0;q<3;q++){const p=idx[j+q]*3,a=points[p],b=points[p+1],c=points[p+2];for(let r=0;r<3;r++)v[q*3+r]=f[k+r]*a+f[k+3+r]*b+f[k+6+r]*c+f[k+9+r];}
        if(Math.min(v[0],v[3],v[6])>x1||Math.max(v[0],v[3],v[6])<x0||Math.min(v[1],v[4],v[7])>y1||Math.max(v[1],v[4],v[7])<y0||Math.min(v[2],v[5],v[8])>z1||Math.max(v[2],v[5],v[8])<z0)return;
        for(let q=0;q<9;q++)out.push(v[q]);
        if(layers)layers.push(this.ids[i*38+1]&255); // 可选：逐三角形物理层，供散落物区分低模挡人面
      };
      if(idx.length<=SMALL*3||inv[w]!==inv[w]){for(let j=0;j<idx.length;j+=3)add(j);continue;}
      // 大模型: 盒子的 8 个角转进模型空间取包围盒, 只看 BVH 里碰到它的
      const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
      for(let q=0;q<8;q++){const a=q&1?x1:x0,b=q&2?y1:y0,c=q&4?z1:z0;for(let r=0;r<3;r++){const s=inv[w+r*4]*a+inv[w+r*4+1]*b+inv[w+r*4+2]*c+inv[w+r*4+3];if(s<lo[r])lo[r]=s;if(s>hi[r])hi[r]=s;}}
      const {box,info,order}=model.bvh||(model.bvh=buildBVH(points,idx)); let sp=0; stack[sp++]=0;
      while(sp){const node=stack[--sp],o=node*6; if(box[o]>hi[0]||box[o+3]<lo[0]||box[o+1]>hi[1]||box[o+4]<lo[1]||box[o+2]>hi[2]||box[o+5]<lo[2])continue;
        const n=info[node*2+1]; if(n)for(let q=info[node*2],e=q+n;q<e;q++)add(order[q]*3); else{stack[sp++]=info[node*2];stack[sp++]=node+1;}}
    }};
    scan(this.large);
    for(let i=cell(x0);i<=cell(x1);i++)for(let j=cell(z0);j<=cell(z1);j++)scan(this.grid.get(key(i,j)));
    return out;
  }

  layerOf(i){return this.physicsLayers?this.ids[i*38+1]:-1;}

  // 预建 BVH (部署时调, 免得战局里第一次打到大模型 (2 万多面的车) 时卡几毫秒)。budget 毫秒内能建多少建多少, 返回还剩几个没建
  prebuild(budget=Infinity){
    const t0=performance.now();
    let left=0;
    for(const m of this.models){
      if(m.bvh || m.idx.length<=SMALL*3)continue;
      if(performance.now()-t0>budget){left++;continue;}
      m.bvh=buildBVH(m.points,m.idx);
    }
    return left;
  }

  // 子弹会不会穿过实例 i: 原版 BallisticCollider.IsPenetrated (GameAssembly 0x3ea3110, REPORT §7.6) =
  // PenetrationChance ≥ ε 且 穿透力 > PenetrationLevel 且 (弹药 PenetrationChanceObstacle + PenetrationChance) > rand。
  // 没有 BallisticCollider 的 (门槛 1e9) 和 Lite 包都按挡子弹算。raid 的弹丸 (eft) 由 penetration.js 判, 这里给其它调用
  penetrates(i,penetration,roll=Math.random(),penObs=0){
    if(!this.penLevel)return false;
    const ch=this.penChance[i];
    return ch>=1.401298464324817e-45 && penetration>this.penLevel[i] && penObs+ch>roll;
  }
  // 给 distance() 的 skip: 每颗子弹 (shot = raid 的弹丸记录 {ammo:{penetration}} 或弹药本身) 对每个碰撞体只掷一次,
  // 记在 shot.passed (实例 → 穿过与否), 同一颗子弹跨子步再碰到同一个物体结果不变
  shotSkip(shot){
    if(!this.penLevel || !shot)return null;
    // raid 的弹丸 (shot.eft) 的 passed 是命中会话的 Set (已判定穿过的实例), 不归这里写; 那种情况掷骰结果另存
    const pen=shot.ammo?.penetration ?? shot.penetration ?? 0, penObs=shot.ammo?.penObs ?? shot.penObs ?? 0,
      passed=shot.passed instanceof Map ? shot.passed : shot.passed ? (shot.skipRolls||(shot.skipRolls=new Map())) : (shot.passed=new Map());
    return i=>{
      let r=passed.get(i);
      if(r===undefined)passed.set(i,r=this.penetrates(i,pen,Math.random(),penObs));
      return r;
    };
  }

  // Exact triangle/OBB overlap for prone body clearance and standing up under ceilings.
  // 走在台面上 / 跳 / 翻越判定一帧要问几百次: 不新建任何东西, 三角形和身体盒的相交写成直算 (算式和 THREE.Box3.intersectsTriangle 逐项相同, 只把最便宜、最容易排除的三个轴提到前面)。
  // tools/perf_overlap_check.mjs 拿随机位置和原来的写法逐个对过
  overlapsBody(x,y,z,yaw,{back,front,width,height}){
    const X0=-width,Y0=.07,Z0=-front,X1=width,Y1=height,Z1=back; if(X1<X0||Y1<Y0||Z1<Z0)return false;
    const radius=Math.max(back,front)+width,cos=Math.cos(yaw),sin=Math.sin(yaw),tick=this.tick=(this.tick+1)>>>0; if(tick===0)this.visited.fill(0xffffffff);
    _local.set(cos,0,-sin,-cos*x+sin*z,0,1,0,-y,sin,0,cos,-sin*x-cos*z,0,0,0,1);
    const cx=(X0+X1)*.5,cy=(Y0+Y1)*.5,cz=(Z0+Z1)*.5; B.cx=cx;B.cy=cy;B.cz=cz;B.ex=X1-cx;B.ey=Y1-cy;B.ez=Z1-cz;
    // 身体盒 8 个角的世界坐标 (大模型和转了向的模型用来先排除)
    for(let q=0;q<8;q++){const u=q&1?width:-width,v=q&2?back:-front;corners[q*3]=x+cos*u+sin*v;corners[q*3+1]=y+(q&4?height:.07);corners[q*3+2]=z-sin*u+cos*v;}
    const box=[x-radius,x+radius,z-radius,z+radius,y+.07,y+height];
    if(this.bodyScan(this.large,box,tick))return true;
    for(let i=cell(x-radius),i1=cell(x+radius);i<=i1;i++)for(let j=cell(z-radius),j1=cell(z+radius);j<=j1;j++)if(this.bodyScan(this.grid.get(key(i,j)),box,tick))return true;
    return false;
  }
  bodyScan(list,[wx0,wx1,wz0,wz1,wy0,wy1],tick){
    if(!list)return false; const f=this.f,inv=this.inv,visited=this.visited;
    for(let n=0;n<list.length;n++){
      const i=list[n]; if(visited[i]===tick)continue; visited[i]=tick; const k=i*19+1;
      if(f[k+12]>wx1||f[k+15]<wx0||f[k+14]>wz1||f[k+17]<wz0||f[k+13]>wy1||f[k+16]<wy0)continue;
      const model=this.paneOverrides?.[i] || this.models[this.ids[i*38]],{points,idx}=model,w=i*12,ok=inv[w]===inv[w];
      if(!idx.length)continue;
      let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity,e=0;
      if(ok){   // 身体盒转进模型空间的包围盒: 和模型自己的盒子都不沾边就不用看三角形
        for(let q=0;q<24;q+=3){const px=corners[q],h=corners[q+1],pz=corners[q+2],lx=inv[w]*px+inv[w+1]*h+inv[w+2]*pz+inv[w+3],ly=inv[w+4]*px+inv[w+5]*h+inv[w+6]*pz+inv[w+7],lz=inv[w+8]*px+inv[w+9]*h+inv[w+10]*pz+inv[w+11];
          if(lx<x0)x0=lx;if(lx>x1)x1=lx;if(ly<y0)y0=ly;if(ly>y1)y1=ly;if(lz<z0)z0=lz;if(lz>z1)z1=lz;}
        e=1e-4*(1+x1-x0+y1-y0+z1-z0); const {min,max}=model.box; if(min.x>x1+e||max.x<x0-e||min.y>y1+e||max.y<y0-e||min.z>z1+e||max.z<z0-e)continue;
      }
      _m.set(f[k],f[k+3],f[k+6],f[k+9],f[k+1],f[k+4],f[k+7],f[k+10],f[k+2],f[k+5],f[k+8],f[k+11],0,0,0,1).premultiply(_local); const M=_m.elements;
      if(ok && idx.length>SMALL*3){
        const {box:N,info,order}=model.bvh||(model.bvh=buildBVH(points,idx)); let sp=0; stack[sp++]=0;
        while(sp){
          const node=stack[--sp],o=node*6; if(N[o]>x1+e||N[o+3]<x0-e||N[o+1]>y1+e||N[o+4]<y0-e||N[o+2]>z1+e||N[o+5]<z0-e)continue;
          const m=info[node*2+1]; if(m){for(let q=info[node*2],q1=q+m;q<q1;q++)if(bodyTri(M,points,idx,order[q]*3))return true;}else{stack[sp++]=info[node*2];stack[sp++]=node+1;}
        }
      }else for(let j=0;j<idx.length;j+=3)if(bodyTri(M,points,idx,j))return true;
    }
    return false;
  }
  // 仅在导航边界外有同层落脚点时调用。把候选三角形转到行走方向的局部坐标，
  // 对整段角色体积做相交检测；同时检查脚下支撑。细栏杆、门框不会漏在几条射线之间。
  clearWalk(x,y,z,ux,uz,length,endY,terrainHeight,jumpHeight=null) {
    const f=this.f, slope=jumpHeight ? 0 : (endY-y)/length;
    const ex=x+ux*length, ez=z+uz*length;
    const x0=Math.min(x,ex)-.4,x1=Math.max(x,ex)+.4,z0=Math.min(z,ez)-.4,z1=Math.max(z,ez)+.4;
    const y0=Math.min(y,endY)-.38, y1=Math.max(y,endY)+(jumpHeight ? 2.85 : 1.95);
    const body=new THREE.Box3(new THREE.Vector3(-.22,.20,-.25),new THREE.Vector3(length+.22,1.76,.25));
    const tri=new THREE.Triangle(a,b,c);
    const steps=Math.ceil(length/.1), pitch=length/steps, support=new Uint8Array(steps+1);
    // 空中按弧线分段扫过和步行相同宽度的身体。相邻体积重叠，薄墙和低天花板不能穿过。
    // 支撑点只要求落脚端三处齐全，不能要求跨越中的每一步都踩在地上。
    const landing=jumpHeight ? endY-y : 0;
    const sweep=[];
    if(jumpHeight){
      support.fill(7,0,steps);
      for(let i=0;i<steps;i++){
        const d=i*pitch,h0=jumpHeight(d),h1=jumpHeight(d+pitch),mid=jumpHeight(d+pitch*.5);
        sweep.push(new THREE.Box3(new THREE.Vector3(d-.22,Math.min(h0,h1)+.20,-.25),
          new THREE.Vector3(d+pitch+.22,Math.max(h0,h1,mid)+1.77,.25)));
      }
    }
    // 高度场只用在与脚底同高的室外地面；室内和高架必须有实际支撑面。
    if (terrainHeight) for (let i=0;i<=steps;i++) {
      const d=i*pitch;
      for (let j=-1;j<=1;j++) {
        const h=terrainHeight(x+ux*d-uz*j*.16,z+uz*d+ux*j*.16)-y-slope*d;
        if (h>(jumpHeight ? jumpHeight(d)+.2 : .2)) return false;
        if (h>=landing-.25 && h<=landing+.2) support[i]|=1<<(j+1);
      }
    }
    const transform=new THREE.Matrix4();
    const toWalk=new THREE.Matrix4().set(
      ux,0,uz,-ux*x-uz*z,
      -slope*ux,1,-slope*uz,slope*(ux*x+uz*z)-y,
      -uz,0,ux,uz*x-ux*z,
      0,0,0,1);
    const seen=new Set();
    const blocked=list=>{
      if (!list) return false;
      for (const i of list) {
        const k=i*19+1;
        if (f[k+12]>x1 || f[k+15]<x0 || f[k+14]>z1 || f[k+17]<z0 ||
            f[k+13]>y1 || f[k+16]<y0 || seen.has(i)) continue;
        seen.add(i);
        transform.set(f[k],f[k+3],f[k+6],f[k+9],f[k+1],f[k+4],f[k+7],f[k+10],
          f[k+2],f[k+5],f[k+8],f[k+11],0,0,0,1).premultiply(toWalk);
        const model=this.paneOverrides?.[i] || this.models[this.ids[i*38]],{idx,points}=model;
        if(!idx.length)continue;
        // 扫过的身体只有半米宽。大模型复用已有的射线 BVH，把每个节点沿行走
        // 方向和横向投影；整块都落在原三角形测试区外才跳过，跳跃和落脚同理。
        const tree=idx.length>SMALL*3 && (model.bvh ||= buildBVH(points,idx));
        const M=transform.elements;
        let sp=0;stack[sp++]=0;
        while(sp){
          const node=stack[--sp];
          let first=0,last=idx.length/3;
          if(tree){
            const {box,info}=tree,o=node*6;
            const x=(box[o]+box[o+3])*.5,y=(box[o+1]+box[o+4])*.5,z=(box[o+2]+box[o+5])*.5;
            const ex=box[o+3]-x,ey=box[o+4]-y,ez=box[o+5]-z;
            const u=M[0]*x+M[4]*y+M[8]*z+M[12],du=Math.abs(M[0])*ex+Math.abs(M[4])*ey+Math.abs(M[8])*ez;
            if(u-du>length+.22001||u+du<-.22001)continue;
            const v=M[2]*x+M[6]*y+M[10]*z+M[14],dv=Math.abs(M[2])*ex+Math.abs(M[6])*ey+Math.abs(M[10])*ez;
            if(Math.abs(v)>dv+.25001)continue;
            const count=info[node*2+1];
            if(!count){stack[sp++]=info[node*2];stack[sp++]=node+1;continue;}
            first=info[node*2];last=first+count;
          }
          for(let j=first;j<last;j++){
            const t=(tree?tree.order[j]:j)*3;
            a.fromArray(points,idx[t]*3).applyMatrix4(transform);
            b.fromArray(points,idx[t+1]*3).applyMatrix4(transform);
            c.fromArray(points,idx[t+2]*3).applyMatrix4(transform);
            const lo=Math.min(a.x,b.x,c.x), hi=Math.max(a.x,b.x,c.x);
            if (lo>length+.22 || hi<-.22 || Math.min(a.z,b.z,c.z)>.25 || Math.max(a.z,b.z,c.z)<-.25) continue;
            if (jumpHeight) {
              for (let h=0;h<sweep.length;h++) if (sweep[h].intersectsTriangle(tri)) return true;
            } else if (body.intersectsTriangle(tri)) return true;
            if (Math.max(a.y,b.y,c.y)<landing-.25 || Math.min(a.y,b.y,c.y)>landing+.2) continue;
            const bx=b.x-a.x,bz=b.z-a.z,cx=c.x-a.x,cz=c.z-a.z,det=bx*cz-bz*cx;
            if (Math.abs(det)<1e-9) continue;
            const last=Math.min(steps,Math.floor(hi/pitch+1e-6));
            for (let s=Math.max(0,Math.ceil(lo/pitch-1e-6));s<=last;s++) {
              if (support[s]===7) continue;
              for (let j=-1;j<=1;j++) {
                const dx=s*pitch-a.x, dz=j*.16-a.z;
                const u=(dx*cz-dz*cx)/det, v=(bx*dz-bz*dx)/det;
                if (u<-.00001 || v<-.00001 || u+v>1.00001) continue;
                const h=a.y+u*(b.y-a.y)+v*(c.y-a.y);
                if (h>=landing-.25 && h<landing+.2) support[s]|=1<<(j+1);
              }
            }
          }
        }
      }
      return false;
    };
    if (blocked(this.large)) return false;
    for(let i=cell(x0);i<=cell(x1);i++)for(let j=cell(z0);j<=cell(z1);j++){
      if (blocked(this.grid.get(key(i,j)))) return false;
    }
    return support.every(s=>s===7);
  }

  // 脚下的地面号 (脚步声): Lite 包 = 实例的表面材质号; 离线端子弹包 = BallisticCollider 材质查 SURFACE_BY_MATERIAL;
  // 离线端包没有材质表 (挡人包) 时返回 fallback
  surfaceAt(x,y,z,fallback=0) {
    const result = {};
    this.distance({x,y:y+.35,z},{x:0,y:-1,z:0},1.2,result);
    if (result.instance === undefined) return fallback;
    if (this.physicsLayers) {
      const s = this.material ? SURFACE_BY_MATERIAL[this.material[result.instance]] : -1;
      return s >= 0 ? s : fallback;
    }
    return result.surface ?? fallback;
  }

  // 射线和实例 i 的最近交点 (≤ best), 没有返回 Infinity
  rayAt(i,ox,oy,oz,dx,dy,dz,best){
    const inv=this.inv, w=i*12;
    if(inv[w]!==inv[w])return Infinity;
    const proxy=this.glassProxy?.[i];
    // Do not normalise the local direction: t remains a world-space distance
    // even under nonuniform scaling or mirroring.
    return rayModel(this.paneOverrides?.[i] || this.models[this.ids[i*38]],
      inv[w]*ox+inv[w+1]*oy+inv[w+2]*oz+inv[w+3], inv[w+4]*ox+inv[w+5]*oy+inv[w+6]*oz+inv[w+7], inv[w+8]*ox+inv[w+9]*oy+inv[w+10]*oz+inv[w+11],
      inv[w]*dx+inv[w+1]*dy+inv[w+2]*dz, inv[w+4]*dx+inv[w+5]*dy+inv[w+6]*dz, inv[w+8]*dx+inv[w+9]*dy+inv[w+10]*dz, best,
      proxy ? t=>proxy(ox+t*dx,oy+t*dy,oz+t*dz) : null);
  }
  // 刚才 rayAt(i) 打到的那一面写进 detail
  fillDetail(detail,i,dx,dy,dz){
    const inv=this.inv, w=i*12;
    detail.instance=i; detail.surface=this.ids[i*38+1]&255; detail.layer=this.layerOf(i);
    detail.material=this.material?this.material[i]:-1;
    // 命中面的世界法线 (单位, 朝来弹一侧): 局部法线乘逆矩阵的转置
    const {points,idx}=this.paneOverrides?.[i] || this.models[this.ids[i*38]], A=idx[hitTri]*3, B=idx[hitTri+1]*3, C=idx[hitTri+2]*3;
    const e1x=points[B]-points[A],e1y=points[B+1]-points[A+1],e1z=points[B+2]-points[A+2];
    const e2x=points[C]-points[A],e2y=points[C+1]-points[A+1],e2z=points[C+2]-points[A+2];
    const nx=e1y*e2z-e1z*e2y, ny=e1z*e2x-e1x*e2z, nz=e1x*e2y-e1y*e2x;
    const wx=inv[w]*nx+inv[w+4]*ny+inv[w+8]*nz, wy=inv[w+1]*nx+inv[w+5]*ny+inv[w+9]*nz, wz=inv[w+2]*nx+inv[w+6]*ny+inv[w+10]*nz;
    const s=(wx*dx+wy*dy+wz*dz>0?-1:1)/(Math.hypot(wx,wy,wz)||1);
    detail.normal={x:wx*s,y:wy*s,z:wz*s};
  }

  // 从 o 沿单位方向 d 的第一个碰撞面距离 (≤ limit), 没有返回 Infinity。
  // detail: 写 {instance, surface (Lite 表面号 / 离线端包里是物理层), layer, material}。
  // skip(i): 返回 true 的实例当作不存在 (视线跳过透明层 = sightSkip, 子弹穿过的物体 = shotSkip(弹丸)); 只在真打到该实例时才问。
  distance(o,d,limit,detail,skip){
    let closest=Infinity;
    const tick=this.tick=(this.tick+1)>>>0;
    if(tick===0)this.visited.fill(0xffffffff);
    const f=this.f, ox=o.x,oy=o.y,oz=o.z, dx=d.x,dy=d.y,dz=d.z;
    const ix=1/dx,iy=1/dy,iz=1/dz;
    // 先查跨大格子的实例，再依原先的 DDA 顺序逐格走。直接留在同一循环里，
    // 不让每一束视线新建捕获起点、方向和最近命中的闭包。平行轴仍按原先的
    // slab 顺序完整比较（恰好压在边上时 0 * Infinity）。
    const endX=cell(ox+dx*limit),endZ=cell(oz+dz*limit);
    let x=cell(ox),z=cell(oz);
    const sx=Math.sign(dx),sz=Math.sign(dz);
    let tx=sx?((x+(sx>0?1:0))*CELL-ox)/dx:Infinity;
    let tz=sz?((z+(sz>0?1:0))*CELL-oz)/dz:Infinity;
    const stepX=CELL/Math.abs(dx),stepZ=CELL/Math.abs(dz);
    const finite=Number.isFinite(ix)&&Number.isFinite(iy)&&Number.isFinite(iz);
    let list=this.large,best=limit;
    const cells=Math.abs(endX-x)+Math.abs(endZ-z);
    for(let n=Number.isNaN(cells)?0:cells+1;n>=0;n--){
      if(list){
        let bits=null,w=0,mask=0,next=0,hx=0,lx=0,hy=0,ly=0,hz=0,lz=0;
        if(list.length>=96 && list!==this.large && Number.isFinite(best) && best>=0){
          const cached=list.rayPage;
          const p=cached&&!cached.dirty?cached:rayPage(list,f,x,z);
          bits=p.bits;
          // 整段投影（含格子之外）保守向外微扩，最近命中只会越来越近。
          const ax=ox-p.ax,ay=oy-p.ay,az=oz-p.az,ex=ax+dx*best,ey=ay+dy*best,ez=az+dz*best;
          hx=bin(Math.max(ax,ex)+.00001)*p.n; lx=(16+bin(Math.min(ax,ex)-.00001))*p.n;
          hy=(32+bin(Math.max(ay,ey)+.00001))*p.n; ly=(48+bin(Math.min(ay,ey)-.00001))*p.n;
          hz=(64+bin(Math.max(az,ez)+.00001))*p.n; lz=(80+bin(Math.min(az,ez)-.00001))*p.n;
        }
        while(next<list.length){
          let j=next++;
          if(bits){
            if(!mask){
              w=j>>>5;
              mask=bits[hx+w]&bits[lx+w]&bits[hy+w]&bits[ly+w]&bits[hz+w]&bits[lz+w];
              if(!mask){next=j+32;continue;}
            }
            // 依次取最低置位；空字直接跨过 32 个。
            j=(w<<5)+31-Math.clz32(mask&-mask);mask&=mask-1;
            next=mask?j+1:(w+1)<<5;
          }
          const i=list[j];
          if(this.visited[i]===tick)continue;
          this.visited[i]=tick;
          const k=19*i+1;
          // 世界包围盒 (slab)
          let t0=(f[k+12]-ox)*ix,t1=(f[k+15]-ox)*ix;
          let lo=t0<t1?t0:t1, hi=t0<t1?t1:t0;
          if(finite&&(hi<0||lo>best))continue;
          t0=(f[k+13]-oy)*iy;t1=(f[k+16]-oy)*iy;
          lo=Math.max(lo,t0<t1?t0:t1); hi=Math.min(hi,t0<t1?t1:t0);
          if(finite&&(hi<0||lo>hi||lo>best))continue;
          t0=(f[k+14]-oz)*iz;t1=(f[k+17]-oz)*iz;
          lo=Math.max(lo,t0<t1?t0:t1); hi=Math.min(hi,t0<t1?t1:t0);
          if(hi<0 || lo>hi || lo>best)continue;
          const t=this.rayAt(i,ox,oy,oz,dx,dy,dz,best);
          if(t<closest && t<=limit){
            if(skip && skip(i))continue;
            best=closest=t;
            if(detail)this.fillDetail(detail,i,dx,dy,dz);
          }
        }
      }
      if(list!==this.large){
        if((x===endX && z===endZ) || Math.min(tx,tz)>closest)break;
        if(tx<=tz){x+=sx;tx+=stepX;}else{z+=sz;tz+=stepZ;}
      }
      list=this.grid.get(key(x,z));
    }
    return closest;
  }
}
