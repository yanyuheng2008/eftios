// Four digit planes at each exact client StaticDeferredDecal transform.
// Glyph rasterization is a local Canvas fallback, not a claimed source atlas.
// It keeps depth testing and source plane sizes/positions; never a HUD password.
import * as THREE from '../lib/three.module.js';
export class IcebreakerHints {
  constructor(data,group){
    this.root=new THREE.Group();this.root.name='icebreaker-passcode-hints';group.add(this.root);this.entries=[];
    const c=document.createElement('canvas');c.width=1280;c.height=128;
    const ctx=c.getContext('2d');ctx.fillStyle='#172025';ctx.font='bold 108px monospace';ctx.textAlign='center';ctx.textBaseline='middle';
    for(let n=0;n<10;n++)ctx.fillText(String(n),n*128+64,65);
    this.texture=new THREE.CanvasTexture(c);this.texture.colorSpace=THREE.SRGBColorSpace;
    this.material=new THREE.MeshBasicMaterial({map:this.texture,transparent:true,depthWrite:false,depthTest:true,side:THREE.DoubleSide,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1});
    for(const board of data.pinboards||[])for(const [digit,d] of board.digits.entries()){
      const m=d.M, p=[-m[0][3],m[1][3],m[2][3]],x=[-m[0][0],m[1][0],m[2][0]],z=[-m[0][2],m[1][2],m[2][2]],normal=[-m[0][1],m[1][1],m[2][1]];
      const len=Math.hypot(...normal);for(let k=0;k<3;k++)p[k]+=normal[k]/len*.003;
      const vertices=[];for(const [u,v] of [[-.5,-.5],[.5,-.5],[.5,.5],[-.5,.5]])for(let k=0;k<3;k++)vertices.push(p[k]+u*x[k]+v*z[k]);
      const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));geometry.setAttribute('uv',new THREE.Float32BufferAttribute([0,0,.1,0,.1,1,0,1],2));geometry.setIndex([0,1,2,0,2,3]);geometry.computeBoundingSphere();
      const mesh=new THREE.Mesh(geometry,this.material);mesh.name=`icebreaker-hint-${board.id}-${digit}`;mesh.renderOrder=1;mesh.castShadow=false;this.root.add(mesh);
      this.entries.push({id:board.id,digit,mesh});
    }
  }
  update(codes){for(const e of this.entries){const n=Number(codes[e.id]?.[e.digit]);if(!Number.isInteger(n))throw new Error('Missing pinboard digit');const u=n/10,v=(n+1)/10;e.mesh.geometry.attributes.uv.array.set([u,0,v,0,v,1,u,1]);e.mesh.geometry.attributes.uv.needsUpdate=true;}}
  dispose(){for(const e of this.entries)e.mesh.geometry.dispose();this.material.dispose();this.texture.dispose();this.root.removeFromParent();}
}
