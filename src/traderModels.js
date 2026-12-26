// PC Unity prefab preview. Geometry is baked from serialized source bone transforms.
import * as THREE from '../lib/three.module.js';
const BASE=new URL('../assets/frontend/traders/pc-models/',import.meta.url);
// Show only the character in previews; keep all cutscene props and LODs in the export.
const BODY_MESHES = {
 prapor:['Trader_Prapor_top_lod0','Trader_Prapor_pants_lod0','Head_FacialAnim'],
 therapist:['Trader_Elvira_top_lod_0','Trader_Elvira_pants_lod0','Trader_Elvira_head_lod0','Trader_Elvira_hair_lod0'],
 fence:['Top_Fence','Pants_Fence','Mask_Fence_Morphed','Head_Fence'],
 skier:['Trader_Skier_Top_lod0','Trader_Skier_Pants_lod0','Trader_Skier_Hat_lod0','Head_FacialAnim'],
 mechanic:['Top_Mechanic_LOD0','Pants_Mechanic_LOD0','Glasses_Rayban_Trader_Mechanic_LOD0','Head_FacialAnim'],
 ragman:['Top_Ragman','Pants_Ragman','Head_Ragman','Hair_Ragman'],
 jaeger:['Top_Jaeger_LOD0','Pants_Jaeger_LOD0','Hat_Jaeger_LOD0','Head_FacialAnim','CR_Umka_Jaeger_LOD0']
};
// 手机安装包里的清单是 tools/slim_assets.py 另出的: 贴图带 astc 字段 (块大小), 已经上下翻转好 (压缩贴图不能让显卡翻); 电脑读原来的 PNG
const ASTC={'5x5':THREE.RGBA_ASTC_5x5_Format,'6x6':THREE.RGBA_ASTC_6x6_Format};
async function loadTexture(meta){
 const url=new URL(meta.file,BASE).href;if(!meta.astc)return new THREE.TextureLoader().loadAsync(url);
 const r=await fetch(url);if(!r.ok)throw new Error('商人贴图缺失: '+meta.name);const buf=await r.arrayBuffer(),dv=new DataView(buf),mips=[];
 for(let i=0,o=16,n=dv.getUint16(6,true);i<n;i++){const width=dv.getUint32(o,true),height=dv.getUint32(o+4,true),size=dv.getUint32(o+8,true);mips.push({data:new Uint8Array(buf,o+12,size),width,height});o+=12+size;}
 const t=new THREE.CompressedTexture(mips,mips[0].width,mips[0].height,ASTC[meta.astc.join('x')],THREE.UnsignedByteType);
 t.minFilter=THREE.LinearMipmapLinearFilter;t.magFilter=THREE.LinearFilter;t.needsUpdate=true;return t;
}
let sourcePromise;
export function loadTraderModels(){return sourcePromise??=fetch(new URL('models.json',BASE)).then(r=>{if(!r.ok)throw new Error('PC 商人模型清单缺失');return r.json();}).catch(e=>{sourcePromise=null;throw e;});}
export async function createTraderModel(id,{signal}={}){
 const source=await loadTraderModels(),record=source.traders[id];if(!record)throw new Error('PC 资源中未定位到该商人模型');
 signal?.throwIfAborted();
 const root=new THREE.Group(),textures=new Map(),materials=new Map(),geometries=new Set();root.name=id;
 const body=new Set(BODY_MESHES[id]);
 const material=async key=>{
  if(materials.has(key))return materials.get(key);
  const pending=(async()=>{const d=source.materials[key],main=d.textures._MainTex;let map=null;
   if(main){if(!textures.has(main.key))textures.set(main.key,loadTexture(source.textures[main.key]));map=await textures.get(main.key);map.colorSpace=THREE.SRGBColorSpace;map.wrapS=map.wrapT=THREE.RepeatWrapping;map.anisotropy=4;}
   const hair=/hair/i.test(d.name),glass=/glass/i.test(d.name);
   return new THREE.MeshStandardMaterial({map,color:map?0xffffff:0x777772,roughness:.79,metalness:0,side:hair?THREE.DoubleSide:THREE.FrontSide,alphaTest:hair?(d.floats._Cutoff??.5):0,transparent:glass,opacity:glass?.26:1,depthWrite:!glass});
  })();materials.set(key,pending);return pending;
 };
 try{
  for(const mesh of record.meshes){
   signal?.throwIfAborted();
   if(!mesh.enabled||!mesh.active||!body.has(mesh.name))continue;
   const response=await fetch(new URL(mesh.file,BASE),{signal});if(!response.ok)throw new Error('模型网格缺失: '+mesh.name);
   const buffer=await response.arrayBuffer();if(buffer.byteLength<12)throw new Error('商人网格头不完整');const v=new DataView(buffer);if(v.getUint32(0,true)!==0x314d5254)throw new Error('商人网格格式错误');
   const nv=v.getUint32(4,true),ni=v.getUint32(8,true);if(buffer.byteLength!==12+nv*32+ni*4)throw new Error('商人网格长度错误');
   const g=new THREE.BufferGeometry();geometries.add(g);let off=12;
   for(const [name,size] of [['position',3],['normal',3],['uv',2]]){g.setAttribute(name,new THREE.BufferAttribute(new Float32Array(buffer,off,nv*size),size));off+=nv*size*4;}
   g.setIndex(new THREE.BufferAttribute(new Uint32Array(buffer,off,ni),1));
   const mats=await Promise.all(mesh.groups.map(x=>material(x.material)));mesh.groups.forEach((x,i)=>g.addGroup(x.start,x.count,i));
   signal?.throwIfAborted();
   const node=new THREE.Mesh(g,mats);node.name=mesh.name;root.add(node);
  }
  if(root.children.length!==body.size)throw new Error('PC 商人人物网格不完整: '+id);
  root.updateMatrixWorld(true);return root;
 }catch(e){geometries.forEach(g=>g.dispose());const ms=await Promise.allSettled(materials.values()),ts=await Promise.allSettled(textures.values());for(const r of [...ms,...ts])if(r.status==='fulfilled')r.value.dispose();throw e;}
}
export function disposeTraderModel(root){
 const materials=new Set(),textures=new Set();root.traverse(n=>{n.geometry?.dispose();for(const m of [].concat(n.material||[])){materials.add(m);if(m.map)textures.add(m.map);}});
 materials.forEach(m=>m.dispose());textures.forEach(t=>t.dispose());
}
// A separate, on-demand canvas. Closing it releases GPU memory and listeners.
export async function showTraderModel(host,id,{signal}={}){
 // Create a WebGL context only after the mesh is ready and the panel is still open.
 const root=await createTraderModel(id,{signal});
 if(signal?.aborted||!host.isConnected){disposeTraderModel(root);return {close(){}};}
 let renderer,observer,closed=false,rotation=0;
 const close=()=>{if(closed)return;closed=true;signal?.removeEventListener('abort',close);observer?.disconnect();disposeTraderModel(root);if(renderer){renderer.dispose();renderer.forceContextLoss();renderer.domElement.remove();}};
 signal?.addEventListener('abort',close,{once:true});
 try{
  renderer=new THREE.WebGLRenderer({alpha:true,antialias:true});renderer.setPixelRatio(Math.min(devicePixelRatio,2));
  renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.1;
  const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(32,1,.01,100);
  scene.add(new THREE.HemisphereLight(0xe6ebee,0x3d3830,2.4));
  const key=new THREE.DirectionalLight(0xffe8ce,3.0);key.position.set(-3,4,5);scene.add(key);
  const fill=new THREE.DirectionalLight(0xb8d1df,1.4);fill.position.set(4,2,-2);scene.add(fill);
  host.append(renderer.domElement);scene.add(root);
  const box=new THREE.Box3().setFromObject(root),size=box.getSize(new THREE.Vector3()),center=box.getCenter(new THREE.Vector3());
  root.position.sub(new THREE.Vector3(center.x,box.min.y,center.z));
  const draw=()=>{
   if(closed)return;const w=Math.max(1,host.clientWidth),h=Math.max(1,host.clientHeight);renderer.setSize(w,h,false);camera.aspect=w/h;
   const distance=Math.max(size.y,size.x/camera.aspect)/(2*Math.tan(THREE.MathUtils.degToRad(camera.fov/2)))*1.12+size.z*.5;
   camera.position.set(0,size.y*.54,distance);camera.lookAt(0,size.y*.5,0);camera.updateProjectionMatrix();root.rotation.y=rotation;renderer.render(scene,camera);
  };
  observer=new ResizeObserver(draw);observer.observe(host);draw();
  return {close,rotate:delta=>{rotation+=delta;draw();},root,renderer,camera,scene,draw};
 }catch(e){close();throw e;}
}
