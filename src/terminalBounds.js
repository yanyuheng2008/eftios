import * as THREE from '../lib/three.module.js';

// Conservative source-skin bounds without per-frame vertex scans. A skinned
// point is a non-negative weighted sum of bone-transformed source points.
// Each bone-local box contains all points influenced by that bone. Morph-delta
// interval sums contain the actual current morph deformation, including
// negative weights. The union contains the convex combination; scaling by the
// source sum-weight interval handles unnormalized palettes as well.
export class TerminalCasterBounds {
  constructor(mesh) {
    this.mesh=mesh;this.bounds=new THREE.Box3();this.matrix=new THREE.Matrix4();
    if(!mesh.isSkinnedMesh){mesh.geometry.computeBoundingBox();this.local=mesh.geometry.boundingBox.clone();return;}
    const g=mesh.geometry,p=g.attributes.position,indices=g.attributes.skinIndex,weights=g.attributes.skinWeight;
    const skeleton=mesh.skeleton,morphs=g.morphAttributes.position||[];
    if(!p||indices?.count!==p.count||weights?.count!==p.count||indices.itemSize!==4||weights.itemSize!==4)throw Error('Invalid Terminal bound skin attributes');
    if(morphs.some(a=>a.count!==p.count))throw Error('Invalid Terminal bound morph attributes');
    this.records=skeleton.bones.map((bone,i)=>{
      if(!bone||!skeleton.boneInverses[i])throw Error('Missing Terminal bound bone');
      const local=skeleton.boneInverses[i].clone().multiply(mesh.bindMatrix);
      return {bone,local,linear:new THREE.Matrix3().setFromMatrix4(local),base:new THREE.Box3(),box:new THREE.Box3(),
        deltaMin:new Float64Array(morphs.length*3),deltaMax:new Float64Array(morphs.length*3)};
    });
    this.minWeight=Infinity;this.maxWeight=-Infinity;
    const position=new THREE.Vector3(),target=new THREE.Vector3(),delta=new THREE.Vector3();
    for(let i=0;i<p.count;i++) {
      position.fromBufferAttribute(p,i);let sum=0;
      for(let k=0;k<4;k++){
        const weight=weights.array[i*4+k],index=indices.array[i*4+k];
        if(!Number.isFinite(weight)||weight<0)throw Error('Negative or invalid Terminal bound skin weight');
        sum+=weight;if(weight===0)continue;
        const r=this.records[index];if(!r)throw Error('Unresolved Terminal bound skin index');
        r.base.expandByPoint(target.copy(position).applyMatrix4(r.local));
        for(let m=0;m<morphs.length;m++){
          delta.fromBufferAttribute(morphs[m],i);if(!g.morphTargetsRelative)delta.sub(position);
          delta.applyMatrix3(r.linear);
          for(let axis=0;axis<3;axis++){
            const value=delta.getComponent(axis),at=m*3+axis;
            r.deltaMin[at]=Math.min(r.deltaMin[at],value);r.deltaMax[at]=Math.max(r.deltaMax[at],value);
          }
        }
      }
      this.minWeight=Math.min(this.minWeight,sum);this.maxWeight=Math.max(this.maxWeight,sum);
    }
    if(!Number.isFinite(this.minWeight))throw Error('Empty Terminal caster geometry');
    this.records=this.records.filter(r=>!r.base.isEmpty());
  }

  worldBounds() {
    const mesh=this.mesh,B=this.bounds;
    if(this.local)return B.copy(this.local).applyMatrix4(mesh.matrixWorld);
    B.makeEmpty();
    for(const r of this.records){
      r.box.copy(r.base);
      for(let m=0;m<r.deltaMin.length/3;m++){
        const weight=mesh.morphTargetInfluences?.[m]??0;
        if(!Number.isFinite(weight))throw Error('Invalid current Terminal morph weight');
        if(weight===0)continue;
        for(let axis=0;axis<3;axis++){
          const a=r.deltaMin[m*3+axis]*weight,b=r.deltaMax[m*3+axis]*weight;
          r.box.min.setComponent(axis,r.box.min.getComponent(axis)+Math.min(a,b));
          r.box.max.setComponent(axis,r.box.max.getComponent(axis)+Math.max(a,b));
        }
      }
      // bindMatrixInverse acts on each homogeneous bone point before summing.
      // This preserves its translation even when weights do not sum to one.
      this.matrix.copy(mesh.bindMatrixInverse).multiply(r.bone.matrixWorld);
      B.union(r.box.applyMatrix4(this.matrix));
    }
    if(B.isEmpty())B.set(new THREE.Vector3(),new THREE.Vector3());
    else for(let axis=0;axis<3;axis++){
      const a=B.min.getComponent(axis),b=B.max.getComponent(axis),lo=this.minWeight,hi=this.maxWeight;
      B.min.setComponent(axis,Math.min(a*lo,a*hi,b*lo,b*hi));
      B.max.setComponent(axis,Math.max(a*lo,a*hi,b*lo,b*hi));
    }
    return B.applyMatrix4(mesh.matrixWorld);
  }
}
