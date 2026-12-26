import * as THREE from '../lib/three.module.js';
import {pcRecord} from './pcmaterials.js';
import {terminalJSON} from './terminalAssets.js';
import {TerminalCasterBounds} from './terminalBounds.js';
import {TerminalActivation} from './terminalActivation.js';

// Exact source axes: Unity -> map coordinates is X reflection. Cinematic rigs
// must not use the unrelated gameplay character rig's (z,y,x) conversion.
export function terminalMatrix(value) {
  const out = new THREE.Matrix4();
  out.set(...Array.from({length:16},(_,i)=>value['e'+(i>>2)+(i&3)]));
  const C = new THREE.Matrix4().makeScale(-1,1,1);
  return C.clone().multiply(out).multiply(C);
}

export function terminalNodes(source) {
  const group = new THREE.Group(), nodes = new Map(); group.name='TerminalSourceCinematic';
  for (const [key,row] of Object.entries(source)) {
    const node=new THREE.Bone();node.name=row.name;node.userData.terminalNode=Number(key);
    const p=row.m_LocalPosition,q=row.m_LocalRotation,s=row.m_LocalScale;
    node.position.set(-p.x,p.y,p.z);node.quaternion.set(q.x,-q.y,-q.z,q.w).normalize();node.scale.set(s.x,s.y,s.z);
    node.visible=row.active!==false;nodes.set(Number(key),node);
  }
  for(const [key,row] of Object.entries(source)) {
    const parent=nodes.get(row.m_Father.m_PathID);
    (parent||group).add(nodes.get(Number(key)));
  }
  group.updateMatrixWorld(true);
  return {group,nodes};
}

const flat = a=>a.flat();
const mirrored = a=>new Float32Array(a.flatMap(v=>[-v[0],v[1],v[2]]));
export function terminalSkinAttributes(source) {
  const indices=[],weights=[];
  if(source.skinIndex.length!==source.position.length||source.skinWeight.length!==source.position.length)throw Error('Terminal skin/vertex count mismatch');
  for(let i=0;i<source.position.length;i++) {
    const a=source.skinIndex[i],b=source.skinWeight[i];
    // Native meshes 400, 401 and 410 use two channels, not four. Flattening them
    // directly into a vec4 pairs different vertices and corrupts the palette.
    if(a.length!==b.length||a.length<1||a.length>4)throw Error('Unsupported Terminal skin channel count');
    for(let k=0;k<4;k++) {
      const weight=b[k]??0,index=a[k]??0;
      if(!Number.isFinite(weight)||weight<0||!Number.isInteger(index)||index<0||index>65535)throw Error('Invalid Terminal skin channel');
      indices.push(weight===0?0:index);weights.push(weight);
    }
  }
  return {indices,weights};
}
export function terminalGeometry(source) {
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.BufferAttribute(mirrored(source.position),3));
  if(source.normal)g.setAttribute('normal',new THREE.BufferAttribute(mirrored(source.normal),3));
  if(source.uv)g.setAttribute('uv',new THREE.Float32BufferAttribute(flat(source.uv),2));
  const index=source.index.slice();for(let i=0;i<index.length;i+=3)[index[i+1],index[i+2]]=[index[i+2],index[i+1]];
  g.setIndex(index);for(const part of source.groups)g.addGroup(part.start,part.count,part.materialIndex);
  if(source.skinIndex && source.skinWeight) {
    const skin=terminalSkinAttributes(source);
    g.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(skin.indices,4));
    g.setAttribute('skinWeight',new THREE.Float32BufferAttribute(skin.weights,4));
  }
  if(!source.normal)g.computeVertexNormals();
  const shape=source.shapes;
  g.userData.terminalMorph=new Map();
  if(shape.channels.length) {
    g.morphTargetsRelative=true;g.morphAttributes.position=[];g.morphAttributes.normal=[];
    for(const channel of shape.channels) {
      // Multiple in-between frames need source weight interpolation, rather
      // than being silently collapsed to a different facial expression.
      if(channel.frameCount!==1)throw Error('Unsupported Terminal in-between morph: '+channel.name);
      const frame=shape.shapes[channel.frameIndex],position=new Float32Array(source.position.length*3),normal=new Float32Array(position.length);
      for(let i=frame.firstVertex;i<frame.firstVertex+frame.vertexCount;i++) {
        const v=shape.vertices[i],at=v.index*3;
        position.set([-v.vertex.x,v.vertex.y,v.vertex.z],at);
        normal.set([-v.normal.x,v.normal.y,v.normal.z],at);
      }
      const id=g.morphAttributes.position.length;
      const p=new THREE.BufferAttribute(position,3),n=new THREE.BufferAttribute(normal,3);p.name=n.name=channel.name;
      g.morphAttributes.position.push(p);g.morphAttributes.normal.push(n);
      g.userData.terminalMorph.set(channel.nameHash>>>0,{id,fullWeight:shape.fullWeights[channel.frameIndex]});
    }
  }
  g.computeBoundingBox();g.computeBoundingSphere();return g;
}

export function terminalSkeleton(row, data, nodes) {
  // Actual client renderers can serialize an extra unused bone after the
  // mesh's palette (Intro head 8622: 6 references, 5 bind poses). Only discard
  // unaddressed suffix slots; every positively weighted index must resolve.
  const count=Math.min(row.bones.length,data.bindPoses.length);
  for(let i=0;i<data.skinIndex.length;i++)for(let k=0;k<4;k++)
    if(data.skinWeight[i][k]>0&&(data.skinIndex[i][k]<0||data.skinIndex[i][k]>=count))throw Error('Missing weighted Terminal bone: '+row.pid);
  const bones=row.bones.slice(0,count).map(p=>nodes.get(p.m_PathID));
  if(bones.some(b=>!b))throw Error('Missing actual Terminal skin bone transform: '+row.pid);
  return new THREE.Skeleton(bones,data.bindPoses.slice(0,count).map(terminalMatrix));
}

export function terminalRendererFlags(mesh,row) {
  if(![0,1,2,3].includes(row.castShadows))throw Error('Missing actual Terminal renderer shadow mode');
  mesh.castShadow=row.castShadows!==0;mesh.receiveShadow=row.receiveShadows===true;
  mesh.userData.terminalShadowOnly=row.castShadows===3;
  // The custom shadow pass draws its registered casters directly, independent
  // of main-camera layers. ShadowsOnly remains available there, not deleted.
  mesh.layers.set(row.castShadows===3?31:0);
}

export function terminalSourceDepthMaterial(row,record,material) {
  // Unity's dedicated "shadow" shader has no color pass. pcRecord correctly
  // marks it invisible for the world color renderer, but a real ShadowsOnly
  // renderer still needs an opaque depth pass. Keep that pass on layer 31;
  // never make the shared invisible color material visible.
  if(row.castShadows!==3||record.unity.shader!=='shadow')return material;
  if(record.mode!=='invisible'||Object.keys(record.unity.tex||{}).length)throw Error('Unsupported textured Terminal shadow-only shader');
  const depth=new THREE.MeshDepthMaterial({depthPacking:THREE.BasicDepthPacking,side:THREE.DoubleSide,colorWrite:false});
  depth.name=material.name+' [source shadow pass]';depth.userData.terminalNativeShadowShader=true;return depth;
}

export function terminalUnityEuler(v,order=4) {
  // Animation binding customType is Unity's RotationOrder enum. The ordinary
  // Transform.eulerAngles/Timeline offset convention is ZXY (4), but imported
  // generic clip curves in this Intro explicitly carry XYZ (0).
  const axes=['XYZ','XZY','YZX','YXZ','ZXY','ZYX'][order];
  if(!axes)throw Error('Unsupported Terminal Euler rotation order');
  const q=new THREE.Quaternion();
  for(const key of axes) {
    const axis='XYZ'.indexOf(key);
    const n=new THREE.Vector3();n.setComponent(axis,1);
    q.premultiply(new THREE.Quaternion().setFromAxisAngle(n,v[axis]*Math.PI/180));
  }
  return q;
}

function transformValue(binding,values,playable) {
  let v=[...values];
  if(binding.typeID===4&&binding.path==='Root_Joint'&&playable?.removeStartOffset&&playable.startRoot) {
    const root=playable.startRoot,inv=new THREE.Quaternion(...root.rotation).invert();
    if(binding.attribute===1)v=new THREE.Vector3(...v).sub(new THREE.Vector3(...root.position)).applyQuaternion(inv).toArray();
    else if(binding.attribute===2)v=new THREE.Quaternion(...v).premultiply(inv).toArray();
  }
  const isRoot=binding.path===''||binding.path==='Root_Joint';
  const offset=isRoot&&playable?terminalUnityEuler(playable.euler||[0,0,0]):null;
  if(binding.typeID===4&&binding.attribute===1){
    if(offset)v=new THREE.Vector3(...v).applyQuaternion(offset).add(new THREE.Vector3(...(playable.position||[0,0,0]))).toArray();
    return [-v[0],v[1],v[2]];
  }
  if(binding.typeID===4&&[2,4].includes(binding.attribute)) {
    const q=binding.attribute===2?new THREE.Quaternion(...v):terminalUnityEuler(v,binding.customType);
    if(offset)q.premultiply(offset);
    return [q.x,-q.y,-q.z,q.w];
  }
  return v;
}

export class TerminalScene {
  constructor({scene,baseURL,bakedLighting,hideWorldRows,restoreWorldRows,signal,fade}) {
    this.scene=scene;this.baseURL=baseURL;this.bakedLighting=bakedLighting;
    this.hideWorldRows=hideWorldRows;this.restoreWorldRows=restoreWorldRows;this.onSignal=signal;this.fade=fade;
    this.materials=new Map();this.materialVariants=new Set();this.textures=new Map();this.textureVariants=new Set();this.meshes=new Map();this.geometries=new Map();this.disposed=false;
  }

  async texture(name,normal=false) {
    if(!name)return null;
    const key=name+':'+normal;if(this.textures.has(key))return this.textures.get(key);
    const meta=this.document.textures[name];if(!meta?.fallback)throw Error('Missing actual Terminal texture: '+name);
    const r=await fetch(this.baseURL+'tex/'+encodeURIComponent(name)+'.'+meta.fallback);
    if(!r.ok)throw Error('Missing Terminal texture bytes: '+name);
    const bitmap=await createImageBitmap(await r.blob(),{premultiplyAlpha:'none',colorSpaceConversion:'none'});
    const texture=new THREE.Texture(bitmap);texture.flipY=false;texture.colorSpace=normal?THREE.NoColorSpace:THREE.SRGBColorSpace;
    texture.wrapS=texture.wrapT=THREE.RepeatWrapping;texture.needsUpdate=true;this.textures.set(key,texture);return texture;
  }

  async material(name) {
    if(this.materials.has(name))return this.materials.get(name);
    const source=this.document.materials[name];if(!source)throw Error('Missing Terminal source material: '+name);
    const m=pcRecord(source.unity,this.document.textures);
    // Specialized multi-layer or water shaders require their dedicated renderer.
    if(m.layers||m.fogSheet||m.water)throw Error('Unimplemented Terminal cinematic material: '+name);
    const material=new THREE.MeshLambertMaterial({map:await this.texture(m.base),normalMap:await this.texture(m.normal,true)});
    material.name=name;if(m.tint)material.color.setRGB(...m.tint.slice(0,3));
    if(m.mode==='masked'||m.mode==='foliage'){material.alphaTest=m.cutoff??.45;material.side=THREE.DoubleSide;}
    if(m.mode==='translucent'||m.mode==='glass'){material.transparent=true;material.opacity=m.opacity??1;material.depthWrite=false;}
    if(m.mode==='invisible')material.visible=false;
    if(m.double)material.side=THREE.DoubleSide;
    for(const [slot,uv] of [['map',m.uv],['normalMap',m.nuv||m.uv]])if(material[slot]&&uv){material[slot]=material[slot].clone();this.textureVariants.add(material[slot]);material[slot].repeat.set(uv[0],uv[1]);material[slot].offset.set(uv[2],uv[3]);material[slot].needsUpdate=true;}
    if(m.emissive)material.emissive.setRGB(...m.emissive.slice(0,3));
    this.bakedLighting?.apply(material);this.materials.set(name,material);return material;
  }

  async prepare(manifest) {
    if(!manifest.source?.sceneSHA256)throw Error('Missing Terminal source-scene fingerprint');
    this.document=await terminalJSON(this.baseURL+'scene.json',manifest.source.sceneSHA256);
    if(this.document.blockers?.length)throw Error('Terminal source-render export incomplete');
    const built=terminalNodes(this.document.nodes);this.group=built.group;this.nodes=built.nodes;
    this.basePose=new Map([...this.nodes].map(([id,n])=>[id,{position:n.position.toArray(),rotation:n.quaternion.toArray(),scale:n.scale.toArray()}]));
    this.skinGroup=new THREE.Group();this.group.add(this.skinGroup);
    for(const row of this.document.renderers) {
      // Preserve source LOD0 selection for cinematic validation. More distant
      // LOD levels remain exported and must be budgeted before final delivery.
      if(row.lod&&row.lod[1]>0)continue;
      const source=this.document.meshes[row.mesh];
      if(!this.geometries.has(row.mesh)) {
        const data=await terminalJSON(this.baseURL+source.file,source.sha256);
        this.geometries.set(row.mesh,{geometry:terminalGeometry(data),data});
      }
      const {geometry,data}=this.geometries.get(row.mesh),mats=[];
      for(const name of row.materials){const original=await this.material(name),material=terminalSourceDepthMaterial(row,this.document.materials[name],original);if(material!==original)this.materialVariants.add(material);mats.push(material);}
      let mesh;
      if(row.kind==='SkinnedMeshRenderer') {
        mesh=new THREE.SkinnedMesh(geometry,mats);
        // Unity's palette is boneWorld * sourceBindPose. Identity detached mesh
        // avoids applying the renderer's world transform a second time.
        mesh.bindMode=THREE.DetachedBindMode;
        mesh.bind(terminalSkeleton(row,data,this.nodes),new THREE.Matrix4());
        this.skinGroup.add(mesh);
      } else {mesh=new THREE.Mesh(geometry,mats);this.nodes.get(row.node).add(mesh);}
      mesh.name='TerminalRenderer:'+row.pid;mesh.frustumCulled=false;mesh.userData.sourceRow=row;
      terminalRendererFlags(mesh,row);
      mesh.userData.sdcExternalShadowCaster=true;mesh.userData.terminalBounds=new TerminalCasterBounds(mesh);
      if(mesh.morphTargetInfluences)row.blendShapeWeights.forEach((v,i)=>mesh.morphTargetInfluences[i]=v/100);
      this.meshes.set(row.pid,mesh);
    }
    if(this.disposed){this.dispose();return {complete:false};}
    if(this.hideWorldRows?.(this.document.takeoverWorldRows,this.document.worldRowsIdentity)!==true)throw Error('Exact Terminal static-instance takeover unavailable');
    this.activation = new TerminalActivation(manifest.activations, this.nodes);
    this.scene.add(this.group);this.group.updateMatrixWorld(true);
    this.updateVisibility();
    return {complete:true,sourceSHA:manifest.source.sha256};
  }

  attachCamera({node,fov,near,far},aspect) {
    const parent=this.nodes.get(node);if(!parent)throw Error('Actual Terminal cinematic camera binding missing');
    this.camera=new THREE.PerspectiveCamera(fov,aspect,near,far);
    this.camera.rotation.y=Math.PI;parent.add(this.camera);this.cameraNode=node;
    this.group.updateMatrixWorld(true);return this.camera;
  }

  applyFrame(frame) {
    if(this.disposed||!this.nodes)return {complete:false,tracks:0};
    if(this.activation && !this.activation.apply(frame.time))return {complete:false,tracks:0};
    // Tracks can override disjoint facial/body channels; every actual output is
    // resolved by full source path, never by a guessed short bone name.
    for(const output of frame.outputs) {
      const properties=new Map();
      for(const layer of output.layers) {
        const bindings=Array.isArray(output.bindings)?output.bindings:output.bindings[layer.source];
        if(!bindings)throw Error('Missing Terminal animation binding table');
        let offset=0;
        for(const binding of bindings) {
          const width=binding.typeID===4?({1:3,2:4,3:3,4:3}[binding.attribute]||1):1;
          const values=layer.values.subarray(offset,offset+width);offset+=width;
          if(binding.ignore==='absent-source-node'||binding.ignore==='duplicate-generic-root')continue;
          if(binding.ignore==='source-root-motion-disabled'){
            if(binding.typeID!==95||binding.path!==''||binding.attribute<7||binding.attribute>13||
               !binding.animator||!this.nodes.has(binding.node))throw Error('Invalid disabled Animator motion channel');
            continue;
          }
          if(!this.nodes.has(binding.node))throw Error('Unresolved Terminal curve target');
          const attribute=binding.typeID===4&&binding.attribute===4?2:binding.attribute;
          const key=binding.node+':'+binding.typeID+':'+attribute;
          const row=properties.get(key)||{binding:{...binding,attribute},samples:[]};
          row.samples.push({value:transformValue(binding,values,layer.playable),weight:layer.weight});properties.set(key,row);
        }
        if(offset!==layer.values.length)throw Error('Terminal animation binding/curve width mismatch');
      }
      for(const {binding,samples} of properties.values()) {
        const node=this.nodes.get(binding.node),sum=samples.reduce((s,r)=>s+r.weight,0);
        if(!sum)continue;
        let value;
        if(binding.typeID===4&&binding.attribute===2) {
          const ref=new THREE.Quaternion(...samples[0].value);const q=new THREE.Vector4(0,0,0,0);
          for(const s of samples){const x=new THREE.Quaternion(...s.value),sign=ref.dot(x)<0?-1:1;q.addScaledVector(new THREE.Vector4(x.x,x.y,x.z,x.w),s.weight*sign);}
          q.normalize();value=q.toArray();
        } else value=samples[0].value.map((_,i)=>samples.reduce((s,r)=>s+r.value[i]*r.weight,0)/sum);
        if(binding.typeID===4) {
          if(binding.attribute===1)node.position.fromArray(value);
          else if(binding.attribute===2)node.quaternion.fromArray(value).normalize();
          else if(binding.attribute===3)node.scale.fromArray(value);
          else throw Error('Unsupported Terminal Transform property');
        } else if(binding.typeID===137) {
          let found=false;
          for(const mesh of this.meshes.values())if(mesh.userData.sourceRow.node===binding.node) {
            const morph=mesh.geometry.userData.terminalMorph.get(binding.attribute>>>0);
            if(!morph)throw Error('Missing Terminal facial blend shape');
            mesh.morphTargetInfluences[morph.id]=value[0]/morph.fullWeight;found=true;
          }
          if(!found&&!binding.inactiveLOD)throw Error('Unrendered Terminal facial target');
        } else if(binding.typeID===25&&binding.attribute===3305885265) {
          let found=false;for(const mesh of this.meshes.values())if(mesh.userData.sourceRow.node===binding.node){mesh.userData.sourceRow.enabled=value[0]>.5;found=true;}
          if(!found)throw Error('Missing Terminal renderer-enabled target');
        } else if(binding.typeID===20&&binding.attribute===3138646591&&binding.node===this.cameraNode) {
          this.camera.fov=value[0];this.camera.updateProjectionMatrix();
        } else if(binding.typeID===114&&binding.attribute===304273561) {
          if(this.fade?.(Math.max(0,Math.min(1,value[0])))!==true)throw Error('Missing actual Terminal fade target');
        } else throw Error('Unsupported Terminal animated component: '+binding.typeID+':'+binding.attribute);
      }
    }
    this.group.updateMatrixWorld(true);this.updateVisibility();
    return {complete:true,tracks:frame.outputs.length};
  }

  updateVisibility() {
    for(const mesh of this.meshes.values()) {
      const row=mesh.userData.sourceRow;let visible=row.enabled;
      for(let n=this.nodes.get(row.node);n&&visible;n=n.parent)visible=n.visible;
      mesh.visible=visible;
    }
  }

  signal(row){return this.onSignal?.(row)===true;}
  completeOutputs(){this.activation?.stop();this.updateVisibility();return !this.disposed;}
  shadowCasters(){
    if(this.disposed)return [];
    return [...this.meshes.values()].filter(mesh=>mesh.castShadow&&mesh.visible).map(mesh=>({mesh,bounds:mesh.userData.terminalBounds.worldBounds()}));
  }
  dispose(){
    this.disposed=true;this.activation?.stop();this.group?.removeFromParent();this.restoreWorldRows?.();
    for(const {geometry} of this.geometries.values())geometry.dispose();
    for(const mesh of this.meshes.values())mesh.skeleton?.dispose();
    for(const mat of this.materials.values())mat.dispose();
    for(const mat of this.materialVariants)mat.dispose();this.materialVariants.clear();
    for(const tex of this.textureVariants)tex.dispose();this.textureVariants.clear();
    for(const tex of this.textures.values()){tex.image?.close?.();tex.dispose();}
    this.geometries.clear();this.materials.clear();this.textures.clear();this.meshes.clear();
  }
}
