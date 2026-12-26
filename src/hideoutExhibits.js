// 地堡内的实物展示。坐标按 scene.json 里三档架面、木板和 StendManiken 底座校准，
// 并非离线端槽位脚本。只读储物实例，借用物品/角色资源；退出时不释放公共材质、几何或贴图。
import * as T from '../lib/three.module.js';
import { AREA, areaLevel } from './hideout.js';
import { stationGrid, fameSlots, pagesFor, loadStationRules } from './hideoutStorage.js';

const PI = Math.PI, axis = new T.Vector3(1,0,0);
const BOARDS = [null, [4.74,1.25,.246], [4.75,1.32,.253], [4.757,1.28,.255]];
const PADS = [null, [[-3.14,.057,3.712, .5]],
  [[-3,.088,4.579,.5],[-3.455,.10,2.321,.75]],
  [[-2.886,.088,4.373,.5],[-3.387,.10,2.259,.75],[-5.445,.088,1.574,1]]];

// 保留原相机方向，按设备留给 3D 的宽度完整展示两面，首列不能跑出左边界。
export function frameBoard(cam, level, w, h, panel) {
  const board=BOARDS[level]; if(!board)return;
  const width=[0,2.57,3.02,3.51][level], free=Math.max(.29*w,w-panel-18);
  const span=Math.abs(cam.position.x-3.056)*2*Math.tan(cam.fov*PI/360);
  const zoom=Math.min(1,free*.90*span/(width*h));
  cam.position.z=board[0];cam.position.y=board[1];
  cam.setViewOffset(w*zoom,h*zoom,(w*zoom-free)*.5,h*(zoom*.5-.46),w,h);
}

export function frameStand(cam,level,index) {
  const at=PADS[level]?.[index];
  if(at)cam.lookAt(at[0],at[1]+1.08,at[2]);
}

// 旋转后的外接盒以实际装配为准，使用网格里保存的格子位置和方向，不用武器出厂尺寸。
export function rackPose(level, face, grid, e, box) {
  const [w,h]=grid.dims(e),[z,y,cell]=BOARDS[level],side=face?-1:1;
  const length=box[3]-box[0],height=box[4]-box[1],thick=box[5]-box[2];
  const scale=Math.min(1,cell*(w-.10)/Math.max(.01,e.rot?height:length),cell*(h-.10)/Math.max(.01,e.rot?length:height));
  const x=3.056+side*(.047+scale*thick*.5);
  const q=new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),-side*PI/2);
  if(e.rot)q.premultiply(new T.Quaternion().setFromAxisAngle(axis,-side*PI/2));
  return {p:new T.Vector3(x,y+cell*(grid.h/2-e.y-h/2),z+side*cell*(grid.w/2-e.x-w/2)),q,scale};
}

// 根据三种柜体可用的实际层板高度排列。大收藏品、徽章和狗牌仍按原槽位过滤。
export function shelfPose(level, index, group, b) {
  const lengths=[0,5,10,8], n=lengths[level], col=index%n;
  const row=Math.floor(index/n), side=level===3 && row>=4;
  const width=[0,.28,.284,.353][level], start=[0,-4.38,-5.17,-5.11][level];
  const y=[[0],[1.67,1.13,.60],[1.75,1.21,.67],[1.67,1.13,.59,.10]][level][row%4];
  const x=side?-1.95:start+width*(col+.5), z=side?9.17+width*(col+.5):12.38;
  const q=new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),side?PI/2:0);
  if(group==='dogtag')q.multiply(new T.Quaternion().setFromAxisAngle(axis,-PI*.39));
  const v=new T.Vector3(b[3]-b[0],b[4]-b[1],b[5]-b[2]);
  const scale=Math.min(1,(width-.016)/Math.max(.01,v.x),.42/Math.max(.01,v.y,v.z));
  const height=group==='dogtag'?Math.abs(v.y*Math.cos(PI*.39))+Math.abs(v.z*Math.sin(PI*.39)):v.y;
  return {p:new T.Vector3(x,y+.006+scale*height*.5,z),q,scale};
}

function applyPose(obj, b, pose) {
  const pivot=new T.Group();
  pivot.add(obj);
  obj.position.set(-(b[3]+b[0])/2,-(b[4]+b[1])/2,-(b[5]+b[2])/2);
  pivot.position.copy(pose.p);pivot.quaternion.copy(pose.q);pivot.scale.setScalar(pose.scale);
  return pivot;
}

function waitMaps(obj) {
  const pending=new Set();
  obj.traverse(o=>{
    if(!o.material)return;
    for(const mat of [].concat(o.material)){
      const ready=mat?.map?.userData?.ready;
      if(ready)pending.add(ready);
    }
  });
  return Promise.allSettled(pending);
}

// 只保留当前会话的姿态。物品取出/架子升级/退出时，即使模型还在加载也不再挂回。
export class HideoutExhibits {
  constructor(hs,opts,redraw) {
    this.hs=hs;this.p=opts.profile;this.items=opts.items;this.chars=opts.chars;
    this.redraw=redraw;this.entries=new Map();this.queue=[];this.inFlight=0;
    this.root=new T.Group();this.root.name='hideout:exhibits';hs.scene.add(this.root);
    this.materials=new Map();
  }
  async walk() {
    try{await loadStationRules();}catch{return;}
    if(this.closed)return;
    for(const ty of [AREA.WEAPON_RACK,AREA.FAME,AREA.GEAR_RACK])this.sync(ty);
  }
  sync(ty) {
    if(this.closed||![AREA.WEAPON_RACK,AREA.FAME,AREA.GEAR_RACK].includes(ty))return;
    const p=this.p,lv=areaLevel(p,ty),n=pagesFor(p,ty),next=new Set();
    const put=(id,key,load)=>{
      const name=ty+':'+id;
      next.add(name);
      const before=this.entries.get(name);
      if(before?.key===key)return;
      if(before)this.remove(before);
      const e={name,ty,key,load};
      this.entries.set(name,e);this.queue.push(e);
    };
    if(ty===AREA.WEAPON_RACK)for(let face=0;face<n;face++){
      const grid=stationGrid(p,ty,face);
      for(const e of grid.items){
        const key=[lv,e.item.uid,e.item.id,e.rot,e.x,e.y].join('/');
        put(face+':'+e.x+','+e.y,key,()=>this.object(e.item,b=>rackPose(lv,face,grid,e,b)));
      }
    }
    if(ty===AREA.FAME && n)fameSlots(p).sort((a,b)=>+(b.group==='dogtag')-+(a.group==='dogtag')).forEach(({id,group,item},i)=>{
      if(item)put(id,[lv,item.uid,item.id].join('/'),()=>this.object(item,b=>shelfPose(lv,i,group,b)));
    });
    if(ty===AREA.GEAR_RACK && this.chars?.pc)for(let i=0;i<n;i++){
      const stand=p.hideout.display.stands[i];
      const slots=stand?.slots || {};
      const sig=Object.keys(slots).filter(k=>slots[k]).sort().map(k=>[k,slots[k].id,slots[k].uid].join(':'));
      put(i,lv+'|'+sig.join('/'),()=>this.mannequin(stand,PADS[lv][i]));
    }
    for(const e of this.entries.values())if(e.ty===ty&&!next.has(e.name))this.remove(e);
    this.pump();
  }
  async object(it,pose) {
    const m=await this.items.model(it);
    if(!m?.bbox||!m.lods?.length)return null;
    const obj=new T.Mesh(m.lods[Math.min(1,m.lods.length-1)],m.mats.length===1?m.mats[0]:m.mats);
    const node=applyPose(obj,m.bbox,pose(m.bbox));
    node.userData.item=it.id;
    return {node};
  }
  async mannequin(stand,pad) {
    if(!pad)return null;
    const parts=this.chars.playerParts(stand,this.p.side);
    if(!parts)return null;
    const c=this.chars.create(parts), [x,y,z,yaw]=pad;
    const slots=stand?.slots||{}, gun=slots.primary||slots.secondary||slots.holster;
    const release=()=>{
      c.skeleton.dispose();
      for(const m of c.meshes)for(const sk of m.skels||[])sk.dispose();
    };
    try{
      const held=gun&&this.items.createHeld(gun,c,1);
      await Promise.all([c.ready,held?.userData.ready]);
      if(this.closed){release();return null;}
      this.neutral??=new T.MeshLambertMaterial({color:0xa9acae});
      // 服装和头部只作为灰色展示模特；装备、装在头盔上的附件与手持武器使用实装。
      for(const {sm} of c.meshes)if(this.chars.meta.meshes[sm.name]?.kind!=='equip')sm.material=this.neutral;
      c.root.position.set(x,y,z);c.root.rotation.y=yaw*PI;
      c.update(1/60,{vx:0,vz:0,yaw:0,phase:0,dist:3,grounded:true,gui:gun?'armed':'unarmed'});
      c.settled=true;
      c.root.userData.equipped=Object.keys(slots).filter(k=>slots[k]);
      return {node:c.root,release};
    }catch(error){release();throw error;}
  }
  // 地堡的旧场景在 Gamma 空间照明。战局装备使用 sRGB 纹理，直接输出线性值会成黑剪影。
  // 仅替换展示网格上的材质引用，保留原贴图引用及异步上传，不改物品库或第一人称共用的材质。
  displayMaterial(source) {
    if(!source?.isMeshLambertMaterial || source===this.neutral || !source.visible)return source;
    if(this.materials.has(source))return this.materials.get(source);
    const mat=source.clone();
    mat.onBeforeCompile=sh=>{
      sh.fragmentShader=sh.fragmentShader
        .replace('#include <opaque_fragment>', 'outgoingLight += diffuseColor.rgb * 0.18;\n#include <opaque_fragment>')
        .replace('#include <colorspace_fragment>', 'gl_FragColor = sRGBTransferOETF(gl_FragColor);');
    };
    this.materials.set(source,mat);
    return mat;
  }
  pump() {
    while(!this.closed&&this.inFlight<3&&this.queue.length){
      const e=this.queue.shift();
      if(this.entries.get(e.name)!==e)continue;
      this.inFlight++;
      this.attach(e).catch(err=>console.warn('hideout exhibit',e.name,err)).finally(()=>{
        this.inFlight--;this.pump();
      });
    }
  }
  async attach(e) {
    const result=await e.load();if(!result)return;
    const {node,release}=result;
    if(this.entries.get(e.name)!==e){release?.();return;}
    node.traverse(o=>{
      if(o.isMesh)o.material=Array.isArray(o.material)?o.material.map(m=>this.displayMaterial(m)):this.displayMaterial(o.material);
    });
    e.node=node;e.release=release;node.name='display:'+e.name;
    this.root.add(node);this.redraw();
    await waitMaps(node);
    if(this.entries.get(e.name)===e){node.userData.ready=true;this.redraw();}
  }
  remove(e) {
    this.entries.delete(e.name);e.node?.removeFromParent();e.release?.();this.redraw();
  }
  dispose() {
    this.closed=true;this.queue.length=0;
    for(const e of this.entries.values())this.remove(e);
    for(const mat of this.materials.values())mat.dispose();
    this.materials.clear();
    this.neutral?.dispose();this.root.removeFromParent();
  }
}
