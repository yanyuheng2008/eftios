// doors.js - 原版门 / 柜门 / 门禁门: 绕铰链开关 (动画), 锁门, 关着的门阻挡玩家, 机器人路过时开门
// 数据: assets/maps/<map>/doors.json (tools/install_unity_doors.py, PC 离线端场景的 Door / Trunk / KeycardDoor / DoorSwitch):
//   o 铰链点, axis 铰链轴, open 关→开角 (弧度), init 初始打开 (_doorState 4), locked (_doorState 1), key 钥匙 / 门禁卡模板 id,
//   h 门把手 (相对铰链, 关着), snd {open, squeak, shut: 音频组 doors 的 cue}, roll [开, 吱呀, 关 听距米],
//   parts [{m 网格 id, t, q, s}] (相对铰链点; 地图还是 Lite 网格, 部件取 Lite 同一扇门), src 'lite' = PC 场景里没有、Lite 地图里有的门。
// parts 为空的 (PC 有、Lite 地图没有网格) 先不建, 等换成离线端地图网格。
// 挡子弹 / 视线: 离线端门板自己的碰撞体 (assets/maps/<map>/door_pc.*, tools/install_cover_pc.py --doors; map.loadShotCover → attachShot),
//   跟着门转, 玻璃 / 透明层看得穿, 铁栅从缝里看得穿, 打穿不打穿按 BallisticCollider (penetration.js)。没有这个包 (画 Lite 地图、还没导出的图) 时整扇当实心板。
// 挡人 / 挡尸体 / Bot 走路: 一律整扇门板 (blockingLeaf / panelDistance)。锁着的门对 Bot 就是墙 (doornav.js)。
import { plainOf } from './meshbatch.js';
import * as THREE from '../lib/three.module.js';
import { parseSMB } from './meshworld.js';
const VIS = 70, LOAD = 90;             // 可见/预载距离 (米)
export const OPEN_AT = .85;                 // 开到这么大门洞就算通了 (Bot 不再当它挡路); 门扇本身照样是一块板
export const LEAF_R = .24;                  // 开着的门扇: 人离板中线至少这么远 (门洞窄, 比贴墙的 .3 小一点)
export const KICK_TIME = .5;           // 踹开的门扇 0.5 s 匀速甩到底 (离线端 Door 的踹门曲线 0 → 1)
const _v = new THREE.Vector3(), _q = new THREE.Quaternion();
const CELL = 4, NONE = [], cellKey = (i, j) => (i + 32768) * 65536 + j + 32768, matrices = THREE.Object3D.prototype.updateMatrixWorld;   // near() 的格子边长 (米)

// 极少数单片门只登记了画面，没有登记门板碰撞。只在同图至少两扇
// 完全相同的网格能给出一致的局部形状、材质和物理层时复用，不猜尺寸。
// 多片门、容器、其他门型和不一致的样本仍走实心板回退。
function shareDoorShapes(list, world, by) {
  if (!world?.addDoorInstances || !world.doorIds) return;
  const missing = list.filter(d => d.src==='pc' && d.cls==='Door' && d.solid && d.parts?.length===1 && !by.has(d.id));
  if (!missing.length) return;
  const part = p => new THREE.Matrix4().compose(new THREE.Vector3(...p.t),new THREE.Quaternion(...p.q),new THREE.Vector3(...p.s));
  const local = (d,i) => {
    const f=world.matrixOf(i);
    return part(d.parts[0]).invert().multiply(new THREE.Matrix4().set(
      f[0],f[3],f[6],f[9],f[1],f[4],f[7],f[10],f[2],f[5],f[8],f[11],0,0,0,1));
  };
  const keys = ['material','penLevel','penChance','ricochet','frag','devChance','dev'];
  const records=[];
  for (const d of missing) {
    const p=d.parts[0], peers=list.filter(a => a.src==='pc' && a.cls===d.cls && a.parts?.length===1 && a.parts[0].m===p.m && by.has(a.id));
    if (peers.length<2) continue;
    const indices=by.get(peers[0].id), shapes=indices.map(i=>local(peers[0],i));
    const matches=peers.slice(1).every(a=>{
      const other=by.get(a.id);
      return other.length===indices.length && other.every((j,k)=>{
        const i=indices[k];
        return world.ids[i*38]===world.ids[j*38] && world.layerOf(i)===world.layerOf(j)
          && keys.every(key=>world[key]?.[i]===world[key]?.[j])
          && local(a,j).elements.every((x,t)=>Math.abs(x-shapes[k].elements[t])<1e-4);
      });
    });
    const m=part(p);
    if (!matches || !(Math.abs(m.determinant())>1e-8)) continue;
    for (let k=0;k<indices.length;k++) records.push({id:d.id,src:indices[k],matrix:shapes[k].premultiply(m)});
  }
  const start=world.count;
  world.addDoorInstances(records);
  for(let i=start;i<world.count;i++){
    const id=world.doorIds[i];
    if(!by.has(id))by.set(id,[]);
    by.get(id).push(i);
  }
}

// 近处的弹道查询远多于长射线。按起点格预列 16m 内能扫到的门，
// 顺序与 list 相同，确保遇到可穿透材质时 skip / 随机数的调用次序不变。
const SHORT = 16;
function shortList(grid,x,z,h,max) {
  if (!grid.short || !(max>=0 && h*max*max<=SHORT*SHORT)) return null;
  return grid.short.get(cellKey(Math.floor(x/SHORT),Math.floor(z/SHORT))) || NONE;
}
export class Doors {
  constructor() { this.list = []; this.group = new THREE.Group(); this.group.name = 'doors'; this.geo = new Map(); this.visT = 0; this.turned = new Set(); this.skip = null; this.stuck = [];
    // 几百扇门绝大多数时候不动: 场景每帧重算矩阵时整组跳过, 只重算转过的 / 刚载到网格的 (turned, 由 Door.apply 和 ensure 登记)
    this.group.updateMatrixWorld = () => { const T = this.turned; if (!T.size) return; this.group.updateWorldMatrix(true, false); for (const d of T) matrices.call(d.pivot, true); T.clear(); };
  }
  // 找附近的门不扫全表: 每扇门按铰链位置登记到 4 米内碰得到的每个格子, 格子里保持原来的先后 (取「第一扇」的结果和扫全表一样)。
  // 铰链不会动, 门表换了或者加了门才重建。ox / oz / r2 = 铰链位置和门扇能扫到的半径², 给子弹 / 视线先排除用
  index() {
    const L = this.list, cells = new Map(), n = L.length, G = { list: L, n, cells, ox: new Float64Array(n), oz: new Float64Array(n), r2: new Float64Array(n) }, P = CELL + .01;
    L.forEach((d, k) => {
      const { x, z } = d.o, r = Math.max(d.shotR || 0, d.leaf ? d.leaf.length() : Infinity) + (d.travel || 0) + .01; G.ox[k] = x; G.oz[k] = z; G.r2[k] = r * r;
      for (let i = Math.floor((x - P) / CELL); i <= Math.floor((x + P) / CELL); i++) for (let j = Math.floor((z - P) / CELL); j <= Math.floor((z + P) / CELL); j++) { const c = cellKey(i, j), a = cells.get(c); if (a) a.push(d); else cells.set(c, [d]); }
    });
    if (n>=32) {
      const short=new Map();
      for(let k=0;k<n;k++){
        const x=G.ox[k],z=G.oz[k],r=SHORT+Math.sqrt(G.r2[k])+.001;
        if(!(r<=SHORT*4))return this._grid=G;  // 未知半径或超长滑门：仍遍历完整表
        for(let i=Math.floor((x-r)/SHORT);i<=Math.floor((x+r)/SHORT);i++)for(let j=Math.floor((z-r)/SHORT);j<=Math.floor((z+r)/SHORT);j++){
          const key=cellKey(i,j),q=short.get(key);
          if(q)q.push(k);else short.set(key,[k]);
        }
      }
      G.short=short;
    }
    return this._grid = G;
  }
  get grid() { const G = this._grid; return G && G.list === this.list && G.n === this.list.length ? G : this.index(); }
  near(x, z) { return this.grid.cells.get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL))) || NONE; }
  async load(base, world) {
    this.world = world; let arr = [];
    try { const r = await fetch(`${base}/doors.json`); if (r.ok) arr = await r.json(); } catch (e) { console.warn('doors', e); }
    // 渲染离线端地图包 (assets/maps_pc, tools/export_pc_map.py) 时, src 'lite' 的门 (PC 场景里没有) 不画, 否则会悬在离线端场景里
    this.noMesh = 0; this.liteSkipped = 0; const pcRender = /\/maps_pc\//.test(String(base));
    // 离线端地图包: pcParts = 块 B 导出的 PC 门网格 (包内网格号, meshes.json doorMeshes), 有就用它, 不用借 Lite 门网格
    const { SlideDoor } = arr.some(d => d.slide) ? await import('./slidedoor.js') : {};   // 滑动的 (实验室的卷帘门 / 电梯门 / 感应门)
    for (let d of arr) { if (pcRender && d.src === 'lite') { this.liteSkipped++; continue; } if (pcRender && d.pcParts?.length) d = { ...d, parts: d.pcParts }; if (!d.parts?.length) { this.noMesh++; continue; } const door = d.slide ? new SlideDoor(d, this) : new Door(d, this); this.list.push(door); this.group.add(door.pivot); if (door.blocks) this.list.push(...door.blocks); }
    console.log(`doors: ${this.list.length} (no mesh yet: ${this.noMesh})`); return this;
  }
  // 原版开合声 (WorldInteractiveObject): 开 = OpenSound + SqueakSound, 关 = SqueakSound, 关到底 = ShutSound; 各自按听距衰减。
  // raid 设 this.audio; 没有原版声音的门 (src lite) 用通用开 / 关门声。
  sound(d, kind) {
    const a = this.audio, l = this.listener; if (!a) return;
    const dist = l ? Math.hypot(d.o.x - l.x, d.o.y - l.y, d.o.z - l.z) : 0;
    if (kind === 'kick' || kind === 'kickfail') { const ok = kind === 'kick', cue = d.br && (ok ? d.br.open : d.br.hit), g = Math.max(0, 1 - dist / (d.br?.roll?.[ok ? 1 : 0] || 40)); if (cue && g > 0) a.doorCue?.(cue, g); return; }
    if (!d.snd) { if (kind !== 'shut') a.door?.(kind === 'open', dist); return; }
    const pick = (list, roll) => { if (!list?.length) return; const g = Math.max(0, 1 - dist / (roll || 35)); if (g > 0) a.doorCue?.(list[Math.floor(Math.random() * list.length)], g); };
    if (kind === 'shut') { pick(d.snd.shut, d.roll?.[2]); return; }
    if (kind === 'open') pick(d.snd.open, d.roll?.[0]);
    // 有的门开门声和吱呀声是同一组, 开门时不叠两遍
    if (!(kind === 'open' && d.snd.open && d.snd.squeak?.join() === d.snd.open.join())) pick(d.snd.squeak, d.roll?.[1]);
  }
  geometry(id) {
    if (this.geo.has(id)) return this.geo.get(id);
    const p = fetch(this.world.meshURL?.(id) ?? `${this.world.base}/meshes/${id}.bin`).then(r => r.arrayBuffer()).then(buf => parseSMB(buf)[0]).catch(e => { console.warn('door mesh', id, e); return null; });
    this.geo.set(id, p); return p;
  }
  reset() { const nav = this.nav; this.nav = null; for (const d of this.list) { d.kicking = false; d.k = d.target = d.init ? 1 : 0; d.locked = d.lockedInit; d.apply(); } this.nav = nav; nav?.rebuild(); }   // nav: doornav.js (锁着的门对 Bot = 墙)
  // body: 会被门扇推开的玩家 (翻越 / 踹门 / 死了时不传, 门照常转)
  update(dt, cam, body = null) {
    this.listener = cam;
    for (const d of this.list) if (d.k !== d.target && !(body && this.sweep(d, body, dt))) d.animate(dt);
    this.visT -= dt; if (this.visT > 0) return; this.visT = 0.3;
    // 距离随「场景视距」缩放 (settings.applyVideo 写 this.view); 已显示的门超出 1.1× 才隐藏, 免得在边界来回闪
    const v = this.view || 1, vis = VIS * v, load = LOAD * v;
    for (const d of this.list) { const dist = Math.hypot(d.o.x - cam.x, d.o.y - cam.y, d.o.z - cam.z); if (dist < load) d.ensure(); d.pivot.visible = dist < (d.pivot.visible ? vis * 1.1 : vis); }
  }
  // 玩家 (x, z, 脚高 y) 附近可交互的门: 返回 {door, d}
  nearest(x, y, z, fx, fz, maxD = 2.0) {
    let best = null, bd = maxD;
    for (const d of this.list) { const h = d.handle(_v); const dx = h.x - x, dz = h.z - z; const dist = Math.hypot(dx, dz); if (dist > bd || Math.abs(d.o.y + d.ymin - y) > 2.2) continue;
      if (dist > 1.0 && (dx * fx + dz * fz) / (dist || 1) < 0.4) continue; bd = dist; best = d; }
    return best;
  }
  // 柜门 / 后备箱盖 (Trunk) 的碰撞焊在静态的子弹碰撞包里 (map.shotCover)。按 pick.json 的 l (tools/export_pick_boxes.py) 认出来, 门转它也转:
  // 子弹、视线、收枪、布娃娃、脚步、伸手查的是同一份, 都跟着对。lidOf: 实例号 → 门
  attachLids(world, l) {
    this.lidOf=new Map(); if(!world?.move||!l)return; if(l.n!==world.count){console.warn('柜门碰撞对不上, 先重跑 tools/export_pick_boxes.py',l.n,world.count);return;}
    for(const d of this.list){
      const r=l.of[d.id]; if(!r)continue; const [k0,...I]=r;
      d.lid={world,k0,k:k0,parts:I.map(i=>({i,m:world.matrixOf(i)}))}; for(const i of I)this.lidOf.set(i,d); d.syncLid();
    }
  }
  // 门板碰撞包 (ShotWorld, 矩阵相对铰链、门关着时): 按门 id 分到各扇门
  attachShot(world) {
    this.shot=world||null; this._grid=null; const by=new Map(); (world?.doorIds||[]).forEach((id,i)=>{const a=by.get(id);if(a)a.push(i);else by.set(id,[i]);});
    shareDoorShapes(this.list,world,by);
    for(const door of this.list){
      const parts=door.src==='lite'||door.cls==='Trunk'?null:by.get(door.id); door.shotParts=parts||null; if(!parts)continue;
      let r=0,lo=Infinity,hi=-Infinity; const f=world.f;
      for(const i of parts){const k=i*19+13;for(const x of [f[k],f[k+3]])for(const z of [f[k+2],f[k+5]])r=Math.max(r,Math.hypot(x,z));lo=Math.min(lo,f[k+1]);hi=Math.max(hi,f[k+4]);}
      if(Math.abs(door.axis.y)<.9){r=Math.hypot(r,Math.max(Math.abs(lo),Math.abs(hi)));lo=-r;hi=r;}   // 平放在地上的门 (铰链轴水平): 掀起来以后范围会变, 按球算
      door.shotR=r;door.shotY=[lo,hi];
    }
    // 铁栅 / 桁架门: 关着时三成以上的地方看得穿 (每扇打 7×7 条射线)
    this.bars=world?this.list.filter(d=>d.solid&&d.shotParts?.length&&this._clear(d)>.3):[];
    return this;
  }
  _clear(door) {
    const W=this.shot,l=Math.hypot(door.leaf.x,door.leaf.z),nx=-door.leaf.z/l,nz=door.leaf.x/l,parts=door.shotParts.filter(i=>!W.sightSkip(i)); let n=0;
    for(let i=1;i<8;i++)for(let j=1;j<8;j++){const u=i/8+.013,y=door.ymin+(door.ymax-door.ymin)*(j/8+.013);
      if(!parts.some(p=>W.rayAt(p,door.leaf.x*u+nx*.5,y,door.leaf.z*u+nz*.5,-nx,0,-nz,1)<1))n++;}
    return n/49;
  }
  // 视线 a→b 隔着铁栅 / 桁架门吗 (Bot.canSee)
  barsBetween(a,b) {
    return !!this.bars?.some(d=>{const e=d.leafWorld(),y=Math.max(a.y,b.y);return y>d.o.y+d.ymin&&Math.min(a.y,b.y)<d.o.y+d.ymax&&crosses(a.x,a.z,b.x,b.z,d.o.x,d.o.z,e.x,e.z);});
  }
  get sightSkip(){return this.shot?.sightSkip||null;}
  // 子弹 / 视线碰到门板的距离 (门按当前开合角度)。skip(i) / detail 同 ShotWorld.distance, i 是门板包 this.shot 里的实例号;
  // 打到的是没有碰撞包的实心板时 detail.instance = undefined
  shotDistance(o,d,max,skip=null,detail=null) {
    let best=Infinity; const W=this.shot, h=d.x*d.x+d.z*d.z, {list,ox,oz,r2}=this.grid, inv=h>1e-12?1/h:0;
    const near=shortList(this.grid,o.x,o.z,h,max);
    for(let j=0,n=(near||list).length;j<n;j++) {
      const k=near?near[j]:j;
      if(away(o.x-ox[k],o.z-oz[k],d,inv,max,r2[k]))continue; const door=list[k]; if(door===this.skip)continue;
      const parts=door.shotParts;
      if(!parts){ if(!door.solid)continue; const t=this.panel(door,o,d,max,best); if(t<best){best=t;if(detail)detail.instance=undefined;} continue; }
      const x=o.x-door.o.x,y=o.y-door.o.y,z=o.z-door.o.z,R=door.shotR;
      // 铰链竖轴到射线的水平距离、射线这一段的高度范围: 够不着的先跳过
      const far=Math.min(max,best), s=h>1e-12?Math.max(0,Math.min(far,-(x*d.x+z*d.z)/h)):0, cx=x+d.x*s,cz=z+d.z*s;
      if(cx*cx+cz*cz>R*R)continue;
      const y1=y+d.y*far; if(Math.min(y,y1)>door.shotY[1]||Math.max(y,y1)<door.shotY[0])continue;
      // 射线转到门关着时的坐标 (绕铰链轴转 −open·k)
      const ax=door.axis,a=-door.open*door.k,c=Math.cos(a),sn=Math.sin(a);
      const u=(ax.x*x+ax.y*y+ax.z*z)*(1-c),v=(ax.x*d.x+ax.y*d.y+ax.z*d.z)*(1-c);
      const px=x*c+(ax.y*z-ax.z*y)*sn+ax.x*u,py=y*c+(ax.z*x-ax.x*z)*sn+ax.y*u,pz=z*c+(ax.x*y-ax.y*x)*sn+ax.z*u;
      const dx=d.x*c+(ax.y*d.z-ax.z*d.y)*sn+ax.x*v,dy=d.y*c+(ax.z*d.x-ax.x*d.z)*sn+ax.y*v,dz=d.z*c+(ax.x*d.y-ax.y*d.x)*sn+ax.z*v;
      for(let q=0;q<parts.length;q++){
        const i=parts[q],t=W.rayAt(i,px,py,pz,dx,dy,dz,Math.min(max,best));
        if(!(t<best)||t>max||skip&&skip(i))continue;
        best=t;
        if(detail){
          W.fillDetail(detail,i,dx,dy,dz);
          const n=detail.normal,nx=n.x,ny=n.y,nz=n.z,dot=(ax.x*nx+ax.y*ny+ax.z*nz)*(1-c);
          n.x=nx*c+(ax.y*nz-ax.z*ny)*(-sn)+ax.x*dot;
          n.y=ny*c+(ax.z*nx-ax.x*nz)*(-sn)+ax.y*dot;
          n.z=nz*c+(ax.x*ny-ax.y*nx)*(-sn)+ax.z*dot;
        }
      }
    }
    return best;
  }
  // 整扇门板 (不管材质、栏杆缝): 尸体撞门用
  panelDistance(o,d,max) {
    let best=Infinity; const h=d.x*d.x+d.z*d.z, {list,ox,oz,r2}=this.grid, inv=h>1e-12?1/h:0;
    const near=shortList(this.grid,o.x,o.z,h,max);
    for(let j=0,n=(near||list).length;j<n;j++) {const k=near?near[j]:j; if(away(o.x-ox[k],o.z-oz[k],d,inv,max,r2[k]))continue; const door=list[k]; if(door.solid&&door!==this.skip)best=Math.min(best,this.panel(door,o,d,max,best)); }
    return best;
  }
  // Test the actual rotating leaf, even while opening. Do not reuse the player radius.
  panel(door,o,d,max,best) {
    const x=door.o.x-o.x,z=door.o.z-o.z;
    if(Math.abs(x)>max+4 || Math.abs(z)>max+4)return Infinity;
    const end=door.leafWorld(),ex=end.x-door.o.x,ez=end.z-door.o.z;
    const den=d.x*ez-d.z*ex;
    if(Math.abs(den)<1e-9)return Infinity;
    const t=(x*ez-z*ex)/den, u=(x*d.z-z*d.x)/den;
    if(t<0 || t>max || t>=best || u<0 || u>1)return Infinity;
    const y=o.y+t*d.y-door.o.y;
    return y>=door.ymin && y<=door.ymax ? t : Infinity;
  }
  // 从 (x0,z0) 移到 (x1,z1) 是否被关着的门挡住 (半径 r)
  // 落脚点的静态检查。blockingLeaf 允许已经夹在门里的人往外走，无法判断原地是否重叠。
  overlapsLeaf(x, z, y, r = .3) {
    for (const d of this.near(x, z)) {
      if (!d.solid || d === this.skip || y < d.o.y + d.ymin - (d.k > OPEN_AT ? 1.2 : .6) || y > d.o.y + d.ymax) continue;
      const a = d.leafWorld();
      if (segDist(x, z, d.o.x, d.o.z, a.x, a.z) < (d.k > OPEN_AT ? Math.min(r, LEAF_R) : r)) return true;
    }
    return false;
  }
  blocks(...args) { return !!this.blockingLeaf(...args); }
  blockingLeaf(x0, z0, x1, z1, y, r = .3) {
    for (const d of this.near(x1, z1)) { if (!d.solid || d === this.skip || Math.abs(d.o.x - x1) > 3 || Math.abs(d.o.z - z1) > 3) continue; const rr = d.k > OPEN_AT ? Math.min(r, LEAF_R) : r;   // 开着的门扇按实际位置挡
      if (y < d.o.y + d.ymin - (d.k > OPEN_AT ? 1.2 : .6) || y > d.o.y + d.ymax) continue;   // 门甩到台阶上空时, 站在低处的人头和身子照样撞得到
      const a = d.leafWorld(); const d1 = segDist(x1, z1, d.o.x, d.o.z, a.x, a.z); if (d1 >= rr) continue;
      const d0 = segDist(x0, z0, d.o.x, d.o.z, a.x, a.z); if (d.k > OPEN_AT && d0 < LEAF_R * .5) continue;   // 门扇甩过来已经陷在里面了: 往哪边都放行, 免得夹在墙龛里出不来
      if (d1 < d0-1e-7 || crosses(x0, z0, x1, z1, d.o.x, d.o.z, a.x, a.z)) {
        const dx=a.x-d.o.x, dz=a.z-d.o.z;
        // 门框和门扇末端的碰撞是圆头。沿圆的切向绕过端点，避免仍按整扇门的方向推回。
        const t=((x0-d.o.x)*dx+(z0-d.o.z)*dz)/(dx*dx+dz*dz || 1);
        if (t<0 || t>1) {
          const end=t<0?d.o:a;
          return {dx:end.z-z0,dz:x0-end.x};
        }
        return {dx,dz};
      }
    }
    return null;
  }
  // 机器人 (ai.js): 线段 (x0,z0)→(x1,z1) 穿过的那扇还挡着的门 (开到 85% 以上门洞就通了, 不算; 绕开着的门扇走在 ai.js leafSlide)
  crossed(x0, z0, x1, z1, y) {
    for (const d of this.near(x0, z0)) {
      if (!d.solid || d === this.skip || d.k > OPEN_AT || Math.abs(d.o.x - x0) > 4 || Math.abs(d.o.z - z0) > 4 || y < d.o.y + d.ymin - 0.6 || y > d.o.y + d.ymax) continue;
      const a = d.leafWorld(); if (crosses(x0, z0, x1, z1, d.o.x, d.o.z, a.x, a.z)) return d;
    }
    return null;
  }
}
// 开着的门扇 (x, z) 附近的那扇: 离中线 r 米以内, 或 (x0,z0)→(x,z) 穿过去。返回 {d, tx, tz 从铰链指向门扇外沿的单位方向, side}
Doors.prototype.openLeaf = function (x0, z0, x, z, y, r = LEAF_R) {
  for (const d of this.near(x, z)) {
    if (!d.solid || d === this.skip || d.k <= OPEN_AT || Math.abs(d.o.x - x) > 3 || Math.abs(d.o.z - z) > 3 || y < d.o.y + d.ymin - 1.2 || y > d.o.y + d.ymax) continue;
    const a = d.leafWorld(), d1 = segDist(x, z, d.o.x, d.o.z, a.x, a.z); if (d1 >= r && !crosses(x0, z0, x, z, d.o.x, d.o.z, a.x, a.z)) continue;
    if (d1 >= segDist(x0, z0, d.o.x, d.o.z, a.x, a.z) - 1e-7 && !crosses(x0, z0, x, z, d.o.x, d.o.z, a.x, a.z)) continue;
    const l = Math.hypot(a.x - d.o.x, a.z - d.o.z) || 1, tx = (a.x - d.o.x) / l, tz = (a.z - d.o.z) / l; return { d, l, tx, tz, u: (x0 - d.o.x) * tx + (z0 - d.o.z) * tz, side: Math.sign((x0 - d.o.x) * -tz + (z0 - d.o.z) * tx) || 1 };
  }
  return null;
};
// 正在转的门扇扫到玩家: 把人往前推 (垂直门板, 或从门扇外沿让出去, 哪个近用哪个); 背后是墙推不动, 门就停在原处等人让开。
// 返回 true = 这一帧门转不动。用户 2026-12-22 定: 转动中的门也要有碰撞 (以前门扇从身上扫过去)
Doors.prototype.sweep = function (d, p, dt) {
  if (!d.solid || d.slide || Math.abs(d.o.x - p.x) > 3 || Math.abs(d.o.z - p.z) > 3 || p.y < d.o.y + d.ymin - 1.2 || p.y > d.o.y + d.ymax) return false;
  const k0 = d.k, ox = d.o.x, oz = d.o.z, a = d.leafWorld(), ax = a.x - ox, az = a.z - oz, l = Math.hypot(ax, az) || 1;
  d.k = d.next(dt); const b = d.leafWorld(), ex = (b.x - ox) / l, ez = (b.z - oz) / l; d.k = k0;
  const go = Math.sign(ex * -az + ez * ax) || 1, t0 = ((p.x - ox) * -az + (p.z - oz) * ax) / l;   // go: 门扇往哪一侧转; t0: 人在哪一侧
  if (t0 * go < -.02) return false;   // 门正离开人
  const u = () => (p.x - ox) * ex + (p.z - oz) * ez, t = () => ((p.x - ox) * -ez + (p.z - oz) * ex) * go, off = () => { const s = u(), c = Math.max(0, Math.min(l, s)); return s <= 0 || t() <= 0 && s <= l ? -Math.abs(t()) : Math.hypot(s - c, t()); };
  if (u() <= 0 || off() >= LEAF_R) return false;
  const side = LEAF_R - t(), out = l + LEAF_R - u(), ways = [[side, -ez * go, ex * go], [out, ex, ez]].sort((q, r) => q[0] - r[0]), skip = this.skip; this.skip = d;   // skip: 推的时候当这扇门不在
  try {
    for (const [s, x, z] of ways) {
      const was = off(), S = [p.x, p.y, p.z, p.poly, p.gap, p.free, p.floorY, p.settle]; p.moveStep(x * s, z * s);
      if (u() <= 0 || off() >= LEAF_R - .04) return false; if (off() > was + 1e-3) continue;
      [p.x, p.y, p.z, p.poly, p.gap, p.free, p.floorY, p.settle] = S;   // 没推出去就不挪, 免得来回抖
    }
  } finally { this.skip = skip; }
  return off() < LEAF_R * .5;   // 背后没处退 (小隔间、墙角): 准许贴近到 0.12 米, 不然人在厕所里关不上门; 再近门就停住
};
// 门停下来以后人还陷在门扇里 (镜头会穿板) 就慢慢挪出去: 先往原来那一侧, 走不动再往另一侧
Doors.prototype.settle = function (p, dt) {
  for (const d of this.near(p.x, p.z)) {
    if (!d.solid || d.k !== d.target || Math.abs(d.o.x - p.x) > 2.5 || Math.abs(d.o.z - p.z) > 2.5 || p.y < d.o.y + d.ymin - 1.2 || p.y > d.o.y + d.ymax) continue;
    const a = d.leafWorld(), ax = a.x, az = a.z, gap = LEAF_R - .02 - segDist(p.x, p.z, d.o.x, d.o.z, ax, az); if (gap <= 0) continue;
    const l = Math.hypot(ax - d.o.x, az - d.o.z) || 1, nx = -(az - d.o.z) / l, nz = (ax - d.o.x) / l, s = Math.sign((p.x - d.o.x) * nx + (p.z - d.o.z) * nz) || 1, st = Math.min(gap, 1.2 * dt), x = p.x, z = p.z;
    p.moveStep(nx * s * st, nz * s * st); if (gap > LEAF_R * .5 - .02 && Math.hypot(p.x - x, p.z - z) < st * .3) d.stuckSide = -s; if (d.stuckSide) { if (!(this.stuck ||= []).includes(d)) this.stuck.push(d); this.skip = d; p.moveStep(nx * d.stuckSide * st, nz * d.stuckSide * st); this.skip = null; }   // skip: 往另一侧挪的时候当这扇门不在
    return true;
  }
  if (this.stuck?.length) { for (const d of this.stuck) d.stuckSide = 0; this.stuck.length = 0; }
  return false;
};
// 从铰链看过去射线起点在 (x, z): 射线 max 米以内离铰链最近也超过半径 (r2 = 半径²) = 不可能碰到这扇门。inv = 1 / 方向水平分量²
function away(x, z, d, inv, max, r2) { const s = Math.max(0, Math.min(max, -(x * d.x + z * d.z) * inv)), a = x + d.x * s, b = z + d.z * s; return a * a + b * b > r2; }
function segDist(px, pz, ax, az, bx, bz) { const dx = bx - ax, dz = bz - az; const l2 = dx * dx + dz * dz || 1e-9; let t = ((px - ax) * dx + (pz - az) * dz) / l2; t = Math.max(0, Math.min(1, t)); return Math.hypot(px - ax - t * dx, pz - az - t * dz); }
function crosses(ax, az, bx, bz, cx, cz, dx, dz) { const o = (px, pz, qx, qz, rx, rz) => Math.sign((qx - px) * (rz - pz) - (qz - pz) * (rx - px)); return o(ax, az, bx, bz, cx, cz) !== o(ax, az, bx, bz, dx, dz) && o(cx, cz, dx, dz, ax, az) !== o(cx, cz, dx, dz, bx, bz); }

// 船舱等厚门上，手轮和铰链能突出二三十厘米。直接连到最远角会把
// 挡人线斜拉到门外。只在能辨认出整块竖直门板、偏差超过身体半宽时，
// 将端点投回门板的宽度方向。碰撞网格、支点、开合角和门锁不变。
function alignThickLeaf(d, meta) {
  const leaf=d.leaf, span=leaf.length(), height=d.ymax-d.ymin;
  let best=0,px=0,pz=0;
  for (const p of d.parts) {
    const b=meta[p.m]?.bbox;
    if (!b) continue;
    const x=Math.abs((b[3]-b[0])*p.s[0]),y=Math.abs((b[4]-b[1])*p.s[1]),z=Math.abs((b[5]-b[2])*p.s[2]);
    const depth=Math.min(x,y,z),up=Math.max(x,y,z),width=x+y+z-depth-up;
    if (depth<.25 || depth>width*.5 || up<height*.8 || width<span*.8 || width>span*1.2 || up*width<=best) continue;
    const i=x===up?0:y===up?1:2, j=x===depth?0:y===depth?1:2;
    _q.set(...p.q);
    if (Math.abs(_v.set(0,0,0).setComponent(i,1).applyQuaternion(_q).y)*up<height*.8) continue;
    const dir=_v.set(0,0,0).setComponent(3-i-j,1).applyQuaternion(_q);
    if (Math.abs(dir.y)>.02) continue;
    dir.y=0; dir.normalize();
    const length=leaf.dot(dir);
    if (Math.abs(length)<span*.92 || Math.abs(leaf.x*dir.z-leaf.z*dir.x)<.2) continue;
    best=up*width;
    px=dir.x*length;pz=dir.z*length;
  }
  if (best) leaf.set(px,0,pz);
}

export class Door {
  constructor(d, lib) {
    this.lib = lib; this.id = d.id; this.cls = d.cls; this.o = new THREE.Vector3(...d.o); this.axis = new THREE.Vector3(...d.axis).normalize(); this.open = d.open; this.init = d.init; this._locked = this.lockedInit = !!d.locked; this.key = d.key; this.parts = d.parts;
    this.snd = d.snd || null; this.roll = d.roll || null; this.h = d.h ? new THREE.Vector3(...d.h) : null; this.src = d.src || 'pc'; this.br = d.br || null; this.kicking = false;   // br: 踹门 (tools/door_breach.py)
    this.pivot = new THREE.Group(); this.pivot.position.copy(this.o); this.pivot.name = 'door:' + d.id; this.pivot.visible = false; this.k = this.target = d.init ? 1 : 0; this.loaded = false;
    // 门板范围: 由各部件网格包围盒 (meshes.json) 变换到铰链空间, 取离铰链轴最远的水平点
    const meta = lib.world.meta.meshes; const m = new THREE.Matrix4(); let far = 0; this.leaf = new THREE.Vector3(); this.ymin = Infinity; this.ymax = -Infinity;
    for (const p of d.parts) { const bb = meta[p.m]?.bbox; if (!bb) continue; m.compose(_v.set(...p.t), _q.set(...p.q), new THREE.Vector3(...p.s));
      for (let i = 0; i < 8; i++) { const c = new THREE.Vector3(i & 1 ? bb[3] : bb[0], i & 2 ? bb[4] : bb[1], i & 4 ? bb[5] : bb[2]).applyMatrix4(m);
        this.ymin = Math.min(this.ymin, c.y); this.ymax = Math.max(this.ymax, c.y); const along = c.dot(this.axis); const r = c.clone().addScaledVector(this.axis, -along); r.y = 0; if (r.length() > far) { far = r.length(); this.leaf.copy(r); } } }
    if (!isFinite(this.ymin)) { this.ymin = 0; this.ymax = 2; }
    this.solid = this.cls !== 'Trunk' && Math.abs(this.axis.y) > 0.9 && far > 0.45 && this.ymax - this.ymin > 1.2;   // 只有立着的大门 (门 / 门禁门) 挡人
    if (this.solid) alignThickLeaf(this, meta);
    this.apply();
  }
  // 开锁 (raid.interact 用钥匙) / 重新锁上时通知 Bot 导航
  get locked() { return this._locked; }
  // 受供电控制的门 (switches.js 挂上 powered / onOpen / reader): 没通电时开锁和开关都不行; KIBA 店外门打开时触发警报; 有 reader 的只能在读卡器上刷卡开锁
  get noPower() { return !!this.powered && !this.powered(); }
  set locked(v) { v = !!v; if (v === this._locked) return; this._locked = v; if (v) this.lib.nav?.rebuild(); else this.lib.nav?.unlock(this); }
  ensure() {
    if (this.loaded) return; this.loaded = true; const world = this.lib.world;
    for (const p of this.parts) this.lib.geometry(p.m).then(geo => { if (!geo) return; const mats = (world.meta.meshes[p.m].mats || []).map(n => world.material(n)); if (!mats.length) mats.push(world.material('')); world.useTextures?.('door:' + p.m, p.m);   // 流式贴图 (texstream.js): 门不在 meshworld 的实例循环里
      const own = mats.map(plainOf), mesh = new THREE.Mesh(geo, own.length === 1 ? own[0] : own);   // 普通网格用材质的影子, 不和实例化网格抢 (meshbatch.js plainOf)
      mesh.castShadow=this.solid && mats.some(m=>m.visible && !m.transparent);
      mesh.receiveShadow=true; mesh.position.set(...p.t); mesh.quaternion.set(...p.q); mesh.scale.set(...p.s); this.pivot.add(mesh); this.lib.turned?.add(this); });
  }
  apply() { this.pivot.quaternion.setFromAxisAngle(this.axis, this.open * this.k); this.lib.turned?.add(this); if (this.lid) this.syncLid(); }
  // 盖子的碰撞转到现在的开合 (每次都从场景保存时的矩阵算, 不累积误差)
  syncLid() {
    const L = this.lid; if (L.k === this.k) return; L.k = this.k;
    const q = _q.setFromAxisAngle(this.axis, this.open * (this.k - L.k0)), o = this.o, out = new Float32Array(12);
    for (const { i, m } of L.parts) {
      if (this.k === L.k0) { L.world.move(i, m); continue; }
      for (let c = 0; c < 12; c += 3) { _v.set(m[c], m[c + 1], m[c + 2]); if (c === 9) _v.sub(o); _v.applyQuaternion(q); if (c === 9) _v.add(o); out[c] = _v.x; out[c + 1] = _v.y; out[c + 2] = _v.z; }
      L.world.move(i, out);
    }
  }
  next(dt) { const sp = this.kicking ? 1 / KICK_TIME : this.cls !== 'Trunk' ? 1.6 : 2.4; return this.target > this.k ? Math.min(this.target, this.k + dt * sp) : Math.max(this.target, this.k - dt * sp); }   // 下一帧转到哪
  animate(dt) { this.k = this.next(dt); this.apply(); if (this.k === 0 && this.target === 0) this.lib.sound(this, 'shut'); }
  // ---- 踹门 (离线端 Door.CanBeBreached + 站位, analysis/vault/RULES.md) ----
  // 关着的普通门都能踹; 返回 0 = 站的角度不对 (几乎和门板平行), 1 = 踹得到但踹不开, 2 = 踹得开。
  // 踹得开 = 场景里标了能踹开, 而且人站在门扇会背着他甩开的那一侧。锁没锁、有没有钥匙都不影响
  get kickable() { return !!this.br && this.solid && this.target < .5 && this.k < .05; }
  breach(px, pz) {
    if (!this.kickable) return 0;
    const l = Math.hypot(this.leaf.x, this.leaf.z) || 1, lx = this.leaf.x / l, lz = this.leaf.z / l, h = this.h && Math.hypot(this.h.x, this.h.z) > .3 ? this.h : null;
    const tx = this.o.x + (h ? h.x : lx * l * .75) - px, tz = this.o.z + (h ? h.z : lz * l * .75) - pz, d = Math.hypot(tx, tz) || 1; if (Math.abs(tx * lx + tz * lz) / d >= .8) return 0;
    const s = Math.sign(this.open) * this.axis.y, mx = s * lz, mz = -s * lx;   // 门扇开始转的方向 = 轴 × 门板
    return this.br.can && (px - this.o.x) * mx + (pz - this.o.z) * mz < 0 ? 2 : 1;
  }
  kick(ok) {
    if (!this.kickable) return false; this.lib.sound(this, ok ? 'kick' : 'kickfail'); if (!ok) return false;
    this.locked = false; this.kicking = true; this.target = 1; this.onOpen?.(); return true;
  }
  toggle() { this.kicking = false; if (this.locked || this.noPower) return false; this.target = this.target > 0.5 ? 0 : 1; this.lib.sound(this, this.target ? 'open' : 'close'); if (this.target) this.onOpen?.(); return true; }
  leafWorld() { return _v.copy(this.leaf).applyAxisAngle(this.axis, this.open * this.k).add(this.o); }
  // 开 / 关门时的左手动作 (PC 离线端 additional_hands 的 {rot_,}{push,pull}_hinge_{left,right}, handsanim.js)。
  // 原版按门的 Snap 字段和站位在 IL2CPP 代码里挑, 拿不到; 这里按几何: 门板朝离开玩家的方向转 = push, 否则 pull;
  // 铰链在视线左边 = hinge_left; 开门 (要转把手) 用 rot_ 版, 关门用普通版。调用前 toggle() 已改好 target。
  handsClip(px, pz, fx, fz) {
    const opening = this.target > 0.5, k0 = this.k, k1 = Math.max(0, Math.min(1, k0 + (opening ? 0.15 : -0.15)));
    const mid = (k) => _v.copy(this.leaf).multiplyScalar(0.5).applyAxisAngle(this.axis, this.open * k).add(this.o);
    const a = mid(k0), ax = a.x, az = a.z, b = mid(k1), push = (b.x - ax) * (ax - px) + (b.z - az) * (az - pz) > 0;
    const hx = this.o.x - px, hz = this.o.z - pz, left = fz * hx - fx * hz > 0;
    return `${opening ? 'rot_' : ''}${push ? 'push' : 'pull'}_hinge_${left ? 'left' : 'right'}`;
  }
  // 把手: 原版 _handle 对象的位置 (没有的门按门板 3/4 处)
  handle(out) { return (this.h ? out.copy(this.h) : out.copy(this.leaf).multiplyScalar(0.75)).applyAxisAngle(this.axis, this.open * this.k).add(this.o); }
  label() { if (this.noPower) return '没有电'; const n = this.cls === 'Door' || this.cls === 'DoorSwitch' ? '门' : this.cls === 'KeycardDoor' ? '门禁门' : '柜门'; return this.locked ? `${n} (锁住了)` : this.target > 0.5 ? `关${n}` : `开${n}`; }
}
