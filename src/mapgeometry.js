// 地形和建筑共用 SMB 顶点。修复索引时不改原始资源，也不影响物品 / 枪械。
import * as THREE from '../lib/three.module.js';

// 规则地形块 128² 格，顶点在文件中不是按行排列的。粗网格的四边保持
// LOD0 的采样密度，否则相邻地块在不同 LOD 时会露出天空。
function terrainIndices(pos, step) {
  const n=128, row=n+1, ids=new Uint16Array(row*row);
  let x0=Infinity, z0=Infinity, x1=-Infinity, z1=-Infinity;
  for (let i=0;i<pos.length;i+=3) {
    x0=Math.min(x0,pos[i]); x1=Math.max(x1,pos[i]);
    z0=Math.min(z0,pos[i+2]); z1=Math.max(z1,pos[i+2]);
  }
  if (x1<=x0 || z1<=z0) return null;
  ids.fill(65535);
  for (let i=0;i<pos.length;i+=3) {
    const x=n*(pos[i]-x0)/(x1-x0), z=n*(pos[i+2]-z0)/(z1-z0);
    if (Math.abs(x-Math.round(x))>.01 || Math.abs(z-Math.round(z))>.01) return null;
    ids[Math.round(z)*row+Math.round(x)]=i/3;
  }
  if (ids.includes(65535)) return null;
  const out=[];
  for (let z=0;z<n;z+=step) for (let x=0;x<n;x+=step) {
    const a=z*row+x, b=a+row*step, c=b+step, d=a+step;
    if (x>0 && z>0 && x+step<n && z+step<n) {
      out.push(ids[a],ids[b],ids[d],ids[b],ids[c],ids[d]);
      continue;
    }
    const pivot=ids[a+step/2*(row+1)];
    const edge=(start,stride,full)=>{
      const count=full?step:1, inc=full?stride:stride*step;
      for (let j=0;j<count;j++,start+=inc) out.push(pivot,ids[start],ids[start+inc]);
    };
    edge(a,row,x===0); edge(b,1,z+step===n);
    edge(c,-row,x+step===n); edge(d,-1,z===0);
  }
  return new THREE.BufferAttribute(new Uint16Array(out),1);
}

export function stitchTerrain(lods) {
  const fine=lods[0];
  // 已经简化过的地形和有洞的块不补面，沿用精细层的轮廓。
  const regular=fine.index.count===128*128*6 && fine.attributes.position.count>=129*129;
  for (let i=1;i<lods.length;i++) {
    const index=regular && terrainIndices(fine.attributes.position.array,i===1?4:8);
    lods[i].setIndex(index || fine.index);
  }
}

// 半精度 UV 溢出会使整片三角形采样未定义。局部损坏的面用主法线平面
// 投影；不能简单把 Infinity 填为 0，否则相邻的超大 UV 仍然会拖花贴图。
export function repairUV(g) {
  const {uv,position,normal}=g.attributes, a=uv.array;
  let broken=false;
  for (let i=0;i<a.length;i++) if ((a[i]&0x7c00)===0x7c00) { broken=true; break; }
  if (!broken) return 0;
  const bad=new Uint8Array(uv.count), idx=g.index.array;
  for (let i=0;i<idx.length;i+=3) {
    for (let j=i;j<i+3;j++) {
      const t=2*idx[j];
      if ((a[t]&0x7fff)<0x6c00 && (a[t+1]&0x7fff)<0x6c00) continue;
      bad[idx[i]]=bad[idx[i+1]]=bad[idx[i+2]]=1; break;
    }
  }
  let fixed=0;
  for (let k=0;k<bad.length;k++) {
    if (!bad[k] && (a[k*2]&0x7c00)!==0x7c00 && (a[k*2+1]&0x7c00)!==0x7c00) continue;
    const nx=Math.abs(normal.getX(k)), ny=Math.abs(normal.getY(k)), nz=Math.abs(normal.getZ(k));
    const u=nx>ny && nx>nz ? position.getZ(k) : position.getX(k);
    const v=ny>=nx && ny>=nz ? position.getZ(k) : -position.getY(k);
    a[k*2]=THREE.DataUtils.toHalfFloat(u*.5);
    a[k*2+1]=THREE.DataUtils.toHalfFloat(v*.5);
    fixed++;
  }
  return fixed;
}

// 旧的顶点聚类会把薄片和小部件整个压掉；只补缺失的材质组，保留其它组的简化。
export function keepSections(lods, preserve = []) {
  const full=lods[0];
  if(preserve.length){
    const protectedSlots=new Set(preserve);
    for(const g of lods.slice(1)){
      const out=[],groups=[];
      for(const source of full.groups){
        const owner=protectedSlots.has(source.materialIndex)?full:g;
        const s=owner.groups.find(v=>v.materialIndex===source.materialIndex)||source;
        const indices=owner.groups.includes(s)?owner.index.array:full.index.array;
        groups.push({start:out.length,count:s.count,materialIndex:s.materialIndex});
        for(let i=s.start;i<s.start+s.count;i++)out.push(indices[i]);
      }
      g.setIndex(out);g.groups=groups;
    }
  }
  if (full.groups.length<2) return;
  for (let i=1;i<lods.length;i++) {
    const g=lods[i], have=new Set(g.groups.map(s=>s.materialIndex));
    const missing=full.groups.filter(s=>!have.has(s.materialIndex));
    if (!missing.length) continue;
    const data=g.index.array, out=new data.constructor(data.length+missing.reduce((sum,s)=>sum+s.count,0));
    out.set(data); let at=data.length;
    for (const s of missing) {
      out.set(full.index.array.subarray(s.start,s.start+s.count),at);
      g.addGroup(at,s.count,s.materialIndex); at+=s.count;
    }
    g.setIndex(new THREE.BufferAttribute(out,1));
  }
}
