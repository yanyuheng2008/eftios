// Exact cells.bin row ownership for dynamic cutscene takeover. Not PVS atoms.
// No transforms or LOD state are changed. A source duplicate must be selected
// with all of its aliases, otherwise the whole request is rejected atomically.
export class WorldRows {
  constructor(rows, hash, byteOffset = 0) {
    if (!Number.isInteger(rows) || rows < 0) throw Error('Invalid world row count');
    this.identity = Object.freeze({ rows, hash }); this.byteOffset = byteOffset;
    this.mesh = new Int32Array(rows).fill(-1); this.instance = new Int32Array(rows).fill(-1);
    this.owners = new Map(); this.refs = new Map();
  }
  bind(mesh, original, kept) {
    const index = original.length === kept.length ? null : new Map(kept.map((a, k) => [a.join(','), k]));
    for (let k = 0; k < original.length; k++) {
      const a = original[k], row = (a.byteOffset - this.byteOffset - 4) / 44;
      const instance = index ? index.get(a.join(',')) : k;
      if (!Number.isInteger(row) || row < 0 || row >= this.mesh.length || instance === undefined) throw Error('Invalid world row binding');
      this.mesh[row] = mesh; this.instance[row] = instance;
    }
  }
  set(owner, rows, identity, entry, changed = () => {}) {
    if (!owner || identity?.rows !== this.identity.rows || identity?.hash !== this.identity.hash || !Array.isArray(rows) || !rows.length) return false;
    const unique = new Set(rows), selected = new Map();
    for (const row of unique) {
      if (!Number.isInteger(row) || row < 0 || row >= this.mesh.length || this.mesh[row] < 0) return false;
      const mesh = this.mesh[row], k = this.instance[row], key = mesh * 4294967296 + k;
      const hit = selected.get(key);
      if (hit) hit.aliases++;
      else { const e = entry(mesh); if (!e || !e.bounds || k >= e.n) return false; selected.set(key, { e, k, aliases: 1, total: 0 }); }
    }
    for (let row = 0; row < this.mesh.length; row++) {
      const hit = selected.get(this.mesh[row] * 4294967296 + this.instance[row]); if (hit) hit.total++;
    }
    for (const hit of selected.values()) if (hit.aliases !== hit.total) return false;
    // Complete validation precedes any modification, including owner replacement.
    const old = this.owners.get(owner) || new Map(), touched = new Set();
    for (const [key, hit] of old) if (!selected.has(key)) this.adjust(key, hit, -1, touched);
    for (const [key, hit] of selected) if (!old.has(key)) this.adjust(key, hit, 1, touched);
    this.owners.set(owner, selected); if (touched.size) changed(touched); return true;
  }
  adjust(key, hit, delta, touched) {
    const n = (this.refs.get(key) || 0) + delta;
    if (n) this.refs.set(key, n); else this.refs.delete(key);
    const hidden = hit.e.hidden ||= new Uint8Array(hit.e.n);
    hidden[hit.k] = (hidden[hit.k] & ~1) | (n ? 1 : 0); touched.add(hit.e);
  }
  restore(owner, changed = () => {}) {
    const rows = this.owners.get(owner); if (!rows) return false;
    const touched = new Set(); for (const [key, hit] of rows) this.adjust(key, hit, -1, touched);
    this.owners.delete(owner); if (touched.size) changed(touched); return true;
  }
  clear(changed) { for (const owner of this.owners.keys()) this.restore(owner, changed); }
}
