// Five stripped receivers in the item pack. Original replacement furniture built in
// millimetres in the measured mount frame (+X forward, +Y up, +Z right).
import * as THREE from '../lib/three.module.js';
import { FITS } from './weapondata.js';

// Receiver registration, local sight height, rear sight X, front sight X and
// the translation to the closest available hand animation (measured in idle).
const registration = {
  pm:      [[506,-99,-2.4], 32,438,575,  [9,0,0]],
  mp443:   [[512,-101,0],  40,429,598,   [0,0,0]],
  mp153:   [[537,-35,11.6],67,480,1120,  [23,0,0]],
  saiga12: [[541,-71,9.4], 48,445,682,   [0,0,0]],
  sv98:    [[765,-60,18.8],63,451,1124,  [-9,-7,0]],
};
const steel=0x464b51, dark=0x262a2e, rail=0x676a69, rubber=0x191c20, polymer=0x353a3e;
const v3 = xyz => new THREE.Vector3(...xyz).multiplyScalar(.001);

export function mountFor(key, offline = null) {
  // hand: 左手对到所装护木 / 前握把的 L 标记 (fpanim.leftHandRetarget); fpParts: 按本族 PC 离线端动作骨骼的部件表 (tools/export_offline_fp_parts.py)
  if (offline) return { key, motion:offline.motion, pose:new THREE.Vector3(...offline.pose),
    port:new THREE.Vector3(...offline.port), mag:new THREE.Vector3(...offline.mag), aim:offline.aim, hand:offline.hand || null,
    fpParts:offline.fpParts || null, sight:offline.sight || null };
  const f=FITS[key];
  if (!f) return null;
  const [,height,,,offset]=registration[key], pose=v3(offset);
  // The donor weapon bone is -64.5 / -90 / 91 mm behind the eye at idle.
  const eye=(key==='pm' || key==='mp443') ? 0 : key==='mp153' ? -.13 : -.055;
  return {key,motion:f.motion, pose, port:v3(f.muzzle), mag:v3(f.mag),
    aim:{kind:'iron', off:[eye-pose.x, .09-.001*height-pose.y, -.091-pose.z]}};
}

function furniture(key, f) {
  const [,height,rear,front]=registration[key];
  // Pack the details together: 1 static, 1 magazine and 1 slide draw range.
  const layers=[[],[],[]];
  const add=(g,color,x,y,z,part=0)=>{
    g.translate(x,y,z);
    const flat=g.index ? g.toNonIndexed() : g;
    layers[part].push([flat.attributes.position.array, flat.attributes.normal.array, new THREE.Color(color)]);
  };
  function box(x,y,z,l,h,w,c,part=0) {
    add(new THREE.BoxGeometry(l,h,w),c,x,y,z,part);
  }
  function plate(outline,width,c,part=0,side=0,bevel=1.2) {
    const s=new THREE.Shape(outline.map(p=>new THREE.Vector2(...p)));
    const g=new THREE.ExtrudeGeometry(s,{depth:width-2*bevel,bevelThickness:bevel,
      bevelSize:bevel,bevelSegments:2,steps:1});
    add(g,c,0,0,side-width/2+bevel,part);
  }
  function tube(start,end,y,r,c,z=0) {
    const g=new THREE.CylinderGeometry(r,r,end-start,16,1,false);
    add(g.rotateZ(-Math.PI/2),c,(start+end)/2,y,z);
  }
  function stud(x,y,z,r,part=0) {
    add(new THREE.CylinderGeometry(r,r,2,10).rotateX(Math.PI/2),rail,x,y,z,part);
  }
  function ribs(from,to,step,y,w,c) {
    for(let x=from;x<to;x+=step)box(x,y,0,3,18,w,c);
  }
  if (key==='pm' || key==='mp443') {
    const small=key==='pm', x=f.mag[0], grip=small?0x563a32:polymer;
    const bottom=small?-98:-100;
    plate([[x-30,-12],[x+21,-14],[x+6,bottom+3],[x-38,bottom+3],[x-42,-83]],small?29:33,grip);
    for(const sign of [-1,1]){
      const side=sign*(small?15:17);
      plate([[x-23,-23],[x+11,-23],[x,-88],[x-30,-88]],2,small?0x412820:dark,0,side,.45);
      for(let j=0;j<12;j++)box(x-8-j*.9,-29-j*4.7,side*1.06,25,1.1,1.5,grip);
      stud(x-14,-52,side*1.1,3.6);
    }
    box(x-13,-62,0,32,75,18,dark,1);
    box(x-14,bottom,0,46,5,29,rubber,1);
    if (small) {
      plate([[422,-1],[422,16],[430,23],[575,23],[585,19],[585,2],[532,2],[526,-4]],23,steel,2);
      for(let i=0;i<9;i++)box(437+i*3.5,10,0,1.6,18,24,dark,2);
      box(515,22,0,29,3,14,dark,2);
      tube(567,590,14,7,steel);tube(589,591,14,4,rubber);
    }
  }
  if(key==='saiga12'){
    const x=f.pistol_grip[0];
    plate([[x-36,-28],[x+4,-36],[x-12,-131],[x-45,-132],[x-51,-121]],33,polymer);
    for(let j=0;j<10;j++)box(x-20-1.5*j,-65-5*j,0,35,2,34,dark);
    const a=f.stock[0];
    plate([[a,-2],[a,-37],[92,-73],[7,-99],[-19,-98],[-19,-7],[12,0]],37,polymer);
    box(-19,-54,0,13,96,41,rubber);
    // The receiver has a raised rear hinge. Leave its cutout uncovered.
    tube(260,435,13,16,steel);
    box(352,9,0,190,11,34,steel);
    for (let x=286;x<=400;x+=48)tube(x,x+3,13,16.8,dark);
    for(const s of [-1,1])stud(252,0,s*20,5);
    plate([[482,-22],[488,-36],[652,-34],[667,-17],[651,-7],[486,-5]],48,polymer);
    plate([[497,8],[512,24],[635,24],[649,12]],38,dark);
    ribs(516,647,10,-23,49,dark);
    plate([[402,-19],[476,-16],[481,-100],[501,-190],[424,-200],[405,-123]],33,dark,1);
    for(let i=0;i<4;i++)box(421+13*i,-98,0,4,119,36,steel,1);
    box(463,-196,0,79,8,36,rubber,1);
    tube(868,898,-2,14,steel);tube(897,900,-2,10,rubber);
  }
  if(key==='mp153'){
    const [start,y]=f.barrel, end=f.muzzle[0];
    tube(start,end,y,12,steel);tube(end-3,end+1,y,9,rubber);
    box((start+end)/2,y+16,0,end-start,4,8,steel);
    for(let x=start+18;x<end;x+=72)box(x,y+13,0,9,5,7,dark);
    plate([[490,20],[746,20],[761,9],[742,-16],[492,-17]],47,polymer);
    ribs(528,717,11,0,48,dark);
    plate([[286,34],[266,39],[198,15],[94,15],[4,9],[-15,1],[-15,-102],[0,-113],
      [111,-61],[187,-24],[235,-6],[283,-7]],39,polymer);
    plate([[221,-5],[243,10],[286,-2],[276,-99],[266,-116],[227,-115],[213,-101]],35,polymer);
    for(let j=0;j<11;j++)box(246-j*.3,-36-j*6.5,0,49,2,36,dark);
    plate([[55,-6],[192,0],[214,-12],[167,-21],[45,-40]],41,dark);
    box(211,-49,0,7,28,32,rubber);
    box(-17,-54,0,14,111,43,rubber);stud(262,12,20,4);
    tube(790,823,10,15,dark);
  }
  if(key==='sv98'){
    const wood=0x465040, shade=0x31392f;
    plate([[-8,-11],[98,-9],[197,-28],[272,-24],[348,-14],[705,-9],
      [713,-29],[667,-42],[380,-58],[299,-59],[195,-60],[-8,-115]],42,wood);
    plate([[312,-30],[375,-28],[351,-130],[307,-133]],34,shade);
    plate([[494,-7],[700,9],[733,-2],[716,-27],[508,-41]],45,wood);
    for(const s of [-1,1])stud(368,-34,s*21,5);
    plate([[30,4],[63,20],[186,19],[195,-25],[30,-33]],40,shade);
    box(-13,-66,0,15,110,47,rubber);
    for(let i=0;i<7;i++)box(539+i*22,-27,0,12,7,43,shade);
    plate([[439,-3],[539,-3],[548,-111],[448,-115]],26,dark,1);
    for(let i=0;i<4;i++)box(460+i*21,-75,0,5,70,29,steel,1);
    box(497,-114,0,106,8,31,rubber,1);
    box(454,47,0,178,8,22,dark);
    for(let i=0;i<17;i++)box(374+i*10,52,0,5,3,22,steel);
    tube(1152,1194,25,16,steel);tube(1193,1196,25,10,rubber);
  }
  // Rear notch stays open. Thin front post with a small luminous insert.
  const slide=(key==='pm'||key==='mp443')?2:0;
  box(rear,height-10,0,15,10,20,dark,slide);
  for(const sign of [-1,1]){
    box(rear,height-3,sign*6,9,8,7,steel,slide);
    box(rear-4.6,height-2,sign*5.5,1,1.8,1.8,0xcfd5b9,slide);
  }
  box(front,height-9,0,6,17,2.8,dark,slide);
  box(front-3.1,height-1.5,0,1,1.9,1.9,0xeac065,slide);
  return layers;
}

// Vertex runs [start,end) on the project's indexed loot meshes. Whole connected
// components (including coincident UV seams) move rigidly, never partial triangles.
// PM has a newly built slide. The other four contain the following islands.
const moving={
  mp443:[9654,87,447,453,460,1052,1820,3367,4153,5828,6621,7276,7769,8356,8478,
    8645,8696,8785,8798,8834,8843,9486,9558],
  mp153:[4209,3,18,118,142,634,806,1510,1650,1957,2048,2342,2391,2442,2568,3496,3504,3549,3569],
  sv98:[18132,12207,18132],
  saiga12:[21706,0,18,24,112,124,140,144,152,156,168,172,180,184,196,200,208,212,216,220,232,
    236,240,340,847,949,1040,1076,1094,1108,1126,1152,1180,1186,1194,1491,1860,1980,2099,
    2112,2185,2193,2239,2555,2837,2849,2929,2938,2944,3044,3092,5386,5393,5406,5445],
};

export function assemble(key,lods,mats) {
  const f=FITS[key];
  if(!f)return null;
  const base=lods[0], origin=v3(registration[key][0]), layers=furniture(key,f);
  const count=base.attributes.position.count;
  const n=count+layers.flat().reduce((a,[p])=>a+p.length/3,0);
  const pos=new Float32Array(3*n), norm=new Float32Array(3*n), colors=new Float32Array(3*n);
  const uv=new Uint16Array(2*n), part=new Uint8Array(n);
  const mask=moving[key];
  if(mask?.[0]===count)for(let i=1;i<mask.length;i+=2)part.fill(2,mask[i],mask[i+1]);
  else if(mask)console.warn('receiver changed; check part ranges',key);
  uv.set(base.attributes.uv.array);
  const vec=new THREE.Vector3();
  for(let i=0;i<count;i++){
    vec.fromBufferAttribute(base.attributes.position,i).add(origin).toArray(pos,i*3);
    vec.fromBufferAttribute(base.attributes.normal,i).toArray(norm,i*3);
  }
  let j=count;
  for(const [slot,list] of layers.entries()){
    for(const [p,normal,color] of list){
      for(let i=0;i<p.length;i++)pos[j*3+i]=p[i]*.001;
      norm.set(normal,j*3);part.fill(slot,j,j+p.length/3);
      for(let i=0;i<p.length;i+=3)color.toArray(colors,3*j+i);
      j+=p.length/3;
    }
  }
  const attributes={
    position:new THREE.BufferAttribute(pos,3),normal:new THREE.BufferAttribute(norm,3),
    uv:new THREE.Float16BufferAttribute(uv,2), color:new THREE.BufferAttribute(colors,3)};
  const extra=mats.push(new THREE.MeshLambertMaterial({vertexColors:true}))-1;
  const result=lods.map(src=>{
    const g=new THREE.BufferGeometry();
    for(const [name,a] of Object.entries(attributes))g.setAttribute(name,a);
    const m=src.index.count, idx=n>65535?new Uint32Array(m+n-count):new Uint16Array(m+n-count);
    idx.set(src.index.array);
    for(let i=count;i<n;i++)idx[m+i-count]=i;
    g.setIndex(new THREE.BufferAttribute(idx,1));
    for(const group of src.groups)g.addGroup(group.start,group.count,group.materialIndex);
    if(!src.groups.length)g.addGroup(0,m,0);
    g.addGroup(m,n-count,extra);
    g.computeBoundingBox(); g.computeBoundingSphere();
    return g;
  });
  const geo=result[0],box=geo.boundingBox;
  return {geo,lods:result,mats,bbox:[...box.min.toArray(),...box.max.toArray()],full:true,
    part, mount:mountFor(key)};
}

// Reuse the existing part evaluator, including action timing, magazine visibility,
// and last-round catch state on the weapon. Retarget only the moving rigid pieces.
export class MountedParts {
  constructor(mount,donor) {
    this.donor=donor;
    const {pose,port,motion}=mount;
    this.into=new THREE.Matrix4().makeTranslation(pose.x,pose.y,pose.z);
    this.back=this.into.clone().invert();
    this.M=[new THREE.Matrix4(),new THREE.Matrix4(),new THREE.Matrix4()];
    this.bolt=donor.names.indexOf(motion==='G18C'?'mod_reciever':
      motion==='DVL10'?'weapon_slide1':'weapon_bolt');
    this.axis=motion==='DVL10'?port.y:0;
    this.stroke=mount.key==='pm' ? .72 : mount.key==='mp443' ? .88 : 1;
  }
  get caught(){return this.donor.caught;}
  fired(t,rpm,empty){this.donor.fired(t,rpm,empty);}
  update(P,Q,state){
    const parts=this.donor.update(P,Q,state);
    const mag=parts[this.donor.magIdx];
    if(mag)this.M[1].multiplyMatrices(this.back,mag).multiply(this.into);
    const e=parts[this.bolt]?.elements;
    if(e){
      // Keep linear slides on the receiver rails. The bolt-action handle also
      // unlocks around the replacement barrel's axis rather than the donor's.
      const a=this.axis?Math.atan2(e[6],e[5]):0;
      this.M[2].makeRotationX(a).setPosition(e[12]*this.stroke,
        this.axis*(1-Math.cos(a)),-this.axis*Math.sin(a));
    }
    return this.M;
  }
}
