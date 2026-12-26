// 海关墙上灯开关。体积中只改变该灯组直接光和来光方向，不动太阳、天空遮挡或总闸。
// tools/bake_room_lights.mjs 按同一套灯源、衰减和场景遮挡离线生成每组的稀疏增量。
const step = [[1,1,1],[2,1,2],[2,2,2],[4,4,4]];
const byte = v => Math.min(255,Math.max(0,Math.round(v)));
const decode = i => i*i;
const lum = (r,g,b) => .299*r+.587*g+.114*b;
const label = n => n.tip=n.on?'关灯':'开灯';

// 在 A(亮度) / B(方向) / C(遮挡梯度) 三段头部各预留一层。
// 原来只有遮挡的块可在开灯后独立发亮，已有灯块的所有采样保持不变。
function reserve(field,extra) {
  const [w,h,H]=field.atlas,[nx,nz]=field.dims, stride=w*h, oldDir=field.dirAt, oldG=field.gAt;
  const add=8*Math.ceil(extra.length*64/stride), shift=add*stride;
  const raw=new ArrayBuffer(60+field.index.length+field.data.length+12*shift);
  const meta=new DataView(raw);
  meta.setUint32(0,0x4c4d4231);
  [...field.dims,field.count+extra.length,w/8,h/8,(oldDir+add)/8,(oldG-oldDir+add)/8,(H-oldG+add)/8]
    .forEach((v,i)=>meta.setUint32(4+i*4,v,true));
  [...field.origin.toArray(),field.cell,field.range].forEach((v,i)=>meta.setFloat32(40+i*4,v,true));
  const ix=new Uint8Array(raw,60,field.index.length), pixels=new Uint8Array(raw,60+field.index.length);
  ix.set(field.index);
  for(let i=0;i<ix.length;i+=4)if(ix[i+3]<28)ix[i+2]+=add/8;
  for(const [i,o] of [0,oldDir,oldG].entries()){
    const end=[oldDir,oldG,H][i];
    pixels.set(field.data.subarray(o*stride*4,end*stride*4),(o+(i+1)*add)*stride*4);
  }
  const dir=(oldDir+add)*stride, grad=(oldG+add*2)*stride;
  const dest = i => (Math.floor(i*64/stride)*8*h+(Math.floor(i*8/w)*8%h))*w+i*8%w;
  const delta = k => ((k>>6)*h+((k>>3)&7))*w+(k&7);
  const src=field.index;
  for(let j=0;j<extra.length;j++){
    const ref=extra[j],a=src[ref+3],type=a>>2,level=a>=28?0:a&3;
    const [dx,dy,dz]=step[level],base=dest(j);
    const origin=((src[ref+2]*8*h+src[ref+1]*8)*w+src[ref]*8);
    for(let k=0;k<512;k++){
      const t=(base+delta(k))*4,o=(origin+delta(k))*4;
      pixels[t+3]=a>=28?byte((a-28)*255/227):field.data[o+(type===5?3:type-1)];
      for(let c=0;c<3;c++){
        pixels[t+dir*4+c]=128;
        pixels[t+grad*4+c]=type===5?field.data[o+c]:128;
      }
    }
    for(let y=0;y<dy;y++)for(let z=0;z<dz;z++)for(let x=0;x<dx;x++){
      const t=ref+4*((y*nz+z)*nx+x);
      if(src[t+3]!==a)throw Error('room light brick overlap');
      ix[t]=base%w/8;ix[t+1]=Math.floor(base/w)%h/8;ix[t+2]=Math.floor(base/stride)/8;ix[t+3]=24+level;
    }
  }
  field.swap(raw);
  return index=>index<0?dest(Math.floor((-1-index)/512))+delta((-1-index)%512):index+shift;
}

export class RoomLights {
  constructor(map,raw) {
    this.map=map;
    const field=map.bakedLighting, dv=new DataView(raw);
    if(dv.getUint32(0)!==0x524c5431)throw Error('invalid room light data');
    const n=dv.getUint32(4,true),meta=JSON.parse(new TextDecoder().decode(new Uint8Array(raw,8,n)));
    if(field.paired||field.dims.join()!==meta.dims.join()||field.atlas.join()!==meta.atlas.join()||
      field.dirAt!==meta.dirAt||field.gAt!==meta.gAt||field.cell!==meta.cell)throw Error('mismatched room light atlas');
    const count=meta.rooms.reduce((sum,r)=>sum+r.count,0);
    if(raw.byteLength!==8+n+10*count)throw Error('truncated room lights');
    this.rooms=meta.rooms;
    this.cells=new Map();
    this.active=new Set();
    const translate=reserve(field,meta.extra);
    const data=this.data=field.data,dir=this.dir=field.dirAt*field.atlas[0]*field.atlas[1]*4;
    this.offsets=new Uint32Array(count);
    this.delta=new Uint8Array(raw,8+n);
    this.rest=new Uint8Array(count*6);
    let j=0;
    for(const room of this.rooms){
      const [x,y,z]=room.p;
      Object.assign(room,{x,y,z,init:room.on,start:j,roomLight:true});
      // 加油站同一面墙两侧的开关仅距 20 厘米，要按导出坐标精确区分交互盒。
      room.boxes=map.pick?.s?.find(([p])=>Math.hypot(p[0]-x,p[1]-y,p[2]-z)<.003)?.[1];
      label(room);
      const cell=(Math.floor(x/4)+32768)*65536+Math.floor(z/4);
      if(!this.cells.has(cell))this.cells.set(cell,[]);
      this.cells.get(cell).push(room);
      for(let k=0;k<room.count;k++,j++){
        const t=this.offsets[j]=4*translate(dv.getInt32(8+n+j*10,true));
        for(let c=0;c<3;c++){this.rest[j*6+c]=data[t+c];this.rest[j*6+c+3]=data[t+dir+c];}
      }
    }
  }
  *near(player){
    if(!player){yield* this.rooms;return;}
    const {x,y,z}=player;
    for(let a=Math.floor((x-2)/4);a<=Math.floor((x+2)/4);a++)for(let b=Math.floor((z-2)/4);b<=Math.floor((z+2)/4);b++){
      const nodes=this.cells.get((a+32768)*65536+b);
      if(nodes)for(const n of nodes)if((n.x-x)**2+(n.z-z)**2<4&&Math.abs(n.y-y)<3)yield n;
    }
  }
  restore(n){
    const {data,dir,offsets,rest}=this;
    for(let j=n.start;j<n.start+n.count;j++){
      const t=offsets[j],k=j*6;
      for(let c=0;c<3;c++){data[t+c]=rest[k+c];data[t+dir+c]=rest[k+3+c];}
    }
  }
  apply(n){
    const {data,dir,offsets,delta}=this, s=n.on?1:-1;
    for(let j=n.start;j<n.start+n.count;j++){
      const t=offsets[j],k=j*10+4;
      const base=lum(decode(data[t]),decode(data[t+1]),decode(data[t+2]));
      const diff=s*lum(decode(delta[k]),decode(delta[k+1]),decode(delta[k+2]));
      for(let c=0;c<3;c++)data[t+c]=byte(Math.sqrt(Math.max(0,decode(data[t+c])+s*decode(delta[k+c]))));
      const after=lum(decode(data[t]),decode(data[t+1]),decode(data[t+2]));
      for(let c=0;c<3;c++)data[t+dir+c]=after?byte(127.5+((data[t+dir+c]-127.5)*base+(delta[k+3+c]-127.5)*diff)/after):128;
    }
  }
  refresh(){
    this.map.bakedLighting.texture.needsUpdate=true;
    this.map.addGlow?.();
  }
  use(n){
    if(!this.rooms.includes(n))return false;
    // 相邻灯组的照明可能重叠。先恢复原始采样，然后按固定顺序重放仍被切换的组。
    for(const r of this.active)this.restore(r);
    n.on=1-n.on;label(n);
    if(n.init===n.on)this.active.delete(n);else this.active.add(n);
    for(const room of this.rooms)if(this.active.has(room))this.apply(room);
    this.refresh();
    return true;
  }
  reset(){
    if(!this.active.size)return;
    for(const r of this.active){this.restore(r);r.on=r.init;label(r);}
    this.active.clear();this.refresh();
  }
}

export async function attachRoomLights(map){
  const s=map.switches;
  if(!s||s.roomLights||!map.bakedLighting?.lamps)return;
  try {
    const res=await fetch(map.base+'/room_lights.bin');
    if(!res.ok)throw Error('room lights HTTP '+res.status);
    let raw=await res.arrayBuffer();
    if(new Uint8Array(raw)[0]===31)raw=await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const lamps=s.roomLights=new RoomLights(map,raw);
    const {usable,use,reset}=s;
    s.usable=function*(card,raid){yield* usable.call(this,card,raid);yield* lamps.near(raid?.player);};
    s.use=function(n,raid){return n?.roomLight?lamps.use(n):use.call(this,n,raid);};
    s.reset=function(...args){lamps.reset();return reset.apply(this,args);};
  }catch(e){console.warn('room lights',e);}
}
