// Explicit dynamic casters owned by cutscenes/other non-Bot systems.
// Providers return current world-space bounds, not guessed character radii.
// No GPU work, geometry mutation, visibility changes, or Bot quota consumption.
export class ExternalShadowCasters {
  constructor() { this.providers = new Map(); }
  add(owner, provider) {
    if (!(typeof owner === 'symbol' || owner && (typeof owner === 'object' || typeof owner === 'function'))) throw new TypeError('External shadow owner must be a unique token');
    if (typeof provider !== 'function') throw new TypeError('External shadow provider must be a function');
    this.providers.set(owner, provider); return true;
  }
  remove(owner) { return this.providers.delete(owner); }
  clear() { this.providers.clear(); }
  collect(L, shadows, out, solidMaterial, hasHoles) {
    if (!this.providers.size) return 0;
    const start = out.length, seen = new Set(out.map(q => q[0]));
    try {
      for (const provider of this.providers.values()) {
        const records = provider();
        if (!Array.isArray(records) || records.length > 4096) throw new TypeError('External shadows require a bounded array of caster records');
        for (const record of records) {
          const m = record?.mesh;
          if (!m?.isMesh) throw new TypeError('External shadow caster must be an actual Mesh');
          if (seen.has(m) || !m.castShadow) continue;
          if (!m.userData.sdcExternalShadowCaster) throw new TypeError('External caster must be excluded from the static shadow cache');
          let visible = true;
          for (let p = m; p; p = p.parent) if (!p.visible) { visible = false; break; }
          if (!visible) continue;
          const B = record.bounds;
          if (!B?.isBox3 || ![B.min.x,B.min.y,B.min.z,B.max.x,B.max.y,B.max.z].every(Number.isFinite) || B.isEmpty()) throw new TypeError('External shadow caster needs finite current world bounds');
          const x=(B.min.x+B.max.x)*.5, y=(B.min.y+B.max.y)*.5, z=(B.min.z+B.max.z)*.5;
          const hx=(B.max.x-B.min.x)*.5, hy=(B.max.y-B.min.y)*.5, hz=(B.max.z-B.min.z)*.5;
          const r=shadows.right,u=shadows.up,d=shadows.dir;
          const sx=r.x*x+r.y*y+r.z*z,rx=Math.abs(r.x)*hx+Math.abs(r.y)*hy+Math.abs(r.z)*hz;
          const sy=u.x*x+u.y*y+u.z*z,ry=Math.abs(u.x)*hx+Math.abs(u.y)*hy+Math.abs(u.z)*hz;
          const sz=d.x*x+d.y*y+d.z*z,rz=Math.abs(d.x)*hx+Math.abs(d.y)*hy+Math.abs(d.z)*hz;
          if (Math.abs(sx-L.cx)>L.half+rx || Math.abs(sy-L.cy)>L.half+ry || sz+rz<L.bot || sz-rz>L.top) continue;
          const put=(material,group=null) => {
            if (!material || !solidMaterial(material)) return;
            const depth=hasHoles(material)?shadows.holedMat(material,m.isInstancedMesh?1:0):m.isSkinnedMesh?shadows.mats.skin:m.isInstancedMesh?shadows.mats.inst:shadows.mats.mesh;
            out.push([m,depth,group]);
          };
          if (Array.isArray(m.material)) {
            for (const group of m.geometry.groups) {
              if (!Number.isInteger(group.materialIndex) || !m.material[group.materialIndex]) throw new TypeError('External shadow material group has no source material');
              put(m.material[group.materialIndex],group);
            }
          } else put(m.material);
          seen.add(m);
        }
      }
    } catch(error) { out.length=start; throw error; }
    return out.length-start;
  }
}
