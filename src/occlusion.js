// occlusion.js - 室内遮挡剔除: 读离线端烘好的可见集 (maps_pc/<包>/vis.bin + vis/, tools/export_pc_culling.py 从原版 Perfect Culling 数据换算)
//   相机在哪个格子 → 哪些实例可能看得见。meshworld.cull() 的主画面多一个条件: seen[这个实例的原子号]; 固定太阳的图另外记着哪些投影件照不到太阳, 阴影通道不画它们 (影子不变)。
//   宁可多画: 相机不在有数据的格子里 / 没进可见集的实例 (原子 0) / 盖子这类会动的实例 → 一直画。没有 vis.bin 的图照旧。
//   大图的数据有几十 MB, 所以按 48 米一块存成 vis/<i>_<j>.bin, 只留相机周围的块; 还没载到的块 = 全部可见。
//   localStorage.sdc_occl = '0' 关掉对照; 运行中 sdc.map.world.occl.on = false 也行。
// vis.bin (小端, 说明在 analysis/pc_maps/FORMAT.md): 'VIS2' u32 头长 JSON 头; u16 (头里 wide 时 u32) × rows 行→原子; [u8×rows 照得到太阳]

// 一段位流里的每个原子号: seen 翻一次 (集合存的是和参照集合的差异)。编码见 tools/cull_bits.mjs encodeSet: 低位在前, 2 位类 + 数值, 存和上一个号的差; 段末补 1 = 没读全的类 3, 停
const WIDTH = [0, 3, 6, 16], BASE = [1, 2, 10, 74];
export function toggleSet(b, at, end, seen) {
  let acc = 0, bits = 0, cur = 0;
  for (;;) {
    while (bits <= 24 && at < end) { acc |= b[at++] << bits; bits += 8; }
    const c = acc & 3, w = WIDTH[c]; if (bits < w + 2) return;
    const x = (acc >>> 2) & ((1 << w) - 1); acc = w + 2 < 32 ? acc >>> w + 2 : 0; bits -= w + 2;
    if (x === 65535) cur += 65535; else { cur += BASE[c] + x; seen[cur] ^= 1; }
  }
}

// cells.bin 的指纹 (和导出器里的 checksum 同一个算法): 地图包重导过、行号变了, 旧的 vis.bin 不能用
export function rowsHash(u32) { let h = 0; for (let i = 0; i < u32.length; i++) h = (h + Math.imul(u32[i], 2 * i + 1)) | 0; return h >>> 0; }

// 一块 (vis/<i>_<j>.bin): u32 格数, 集合数, 位流字节数, 0; u32×2×格数 块内格子号, 集合号; u32×(集合数+1) 位流偏移; i32×集合数 参照集合; 位流
class Tile {
  constructor(buf, cells) {
    const [n, m] = new Uint32Array(buf, 0, 4), c = new Uint32Array(buf, 16, n * 2); let o = 16 + n * 8;
    this.off = new Uint32Array(buf, o, m + 1); o += (m + 1) * 4; this.ref = new Int32Array(buf, o, m); o += m * 4; this.bits = new Uint8Array(buf, o); this.bytes = buf.byteLength;
    this.grid = (m < 32768 ? new Int16Array(cells) : new Int32Array(cells)).fill(-1); for (let i = 0; i < n; i++) this.grid[c[i * 2]] = c[i * 2 + 1];
  }
}

export class VisSet {
  // buf = vis.bin; fetchTile(i, j) → 那一块的 ArrayBuffer (Promise)
  constructor(buf, fetchTile) {
    const dv = new DataView(buf); if (dv.getUint32(0, true) !== 0x32534956) throw Error('vis.bin: 不是 VIS2');
    const hl = dv.getUint32(4, true), h = this.info = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl))); let o = 8 + hl;
    this.atom = h.wide ? new Uint32Array(buf, o, h.rows) : new Uint16Array(buf, o, h.rows); o += h.rows * (h.wide ? 4 : 2) + 3 & ~3; this.lit = h.sun ? new Uint8Array(buf, o, h.rows) : null; this.bytes = buf.byteLength;
    this.fetchTile = fetchTile; this.nt = Math.ceil(h.dim[0] / h.tile); this.tiles = new Map(h.tiles.map(([i, j]) => [i + j * this.nt, null])); this.centre = null;   // 块号 → null 没载 / Promise 在载 / Tile
    this.seen = new Uint8Array(h.atoms).fill(1); this.cur = null; this.set = -1; this.on = globalThis.localStorage?.getItem('sdc_occl') !== '0'; this.moves = 0;
  }
  // 没有文件 / 和 cells.bin 对不上 → null (全部照画)
  static async load(base, ib) {
    const v = await VisSet.open(base);
    if (v.info.rows !== ib.length / 11 || v.info.hash !== rowsHash(new Uint32Array(ib.buffer, ib.byteOffset, ib.length))) { console.warn('vis.bin 和 cells.bin 对不上 (重导过地图包? 要重跑 tools/export_pc_culling.py), 不做遮挡剔除'); return null; }
    return v;
  }
  static async open(base) { const get = async (f) => { const r = await fetch(`${base}/${f}`); if (!r.ok) throw Error(`${f} ${r.status}`); return r.arrayBuffer(); }; return new VisSet(await get('vis.bin'), (i, j) => get(`vis/${i}_${j}.bin`)); }
  need(i, j) {
    const k = i + j * this.nt; if (i < 0 || i >= this.nt || this.tiles.get(k) !== null) return;   // 图外 / 没有这块 / 已经有了
    const { dim, tile } = this.info, cells = Math.min(tile, dim[0] - i * tile) * dim[1] * Math.min(tile, dim[2] - j * tile);
    const p = this.fetchTile(i, j).then((b) => { if (this.tiles.get(k) === p) this.tiles.set(k, new Tile(b, cells)); }).catch((e) => { console.warn('vis 块读取失败', i, j, e); if (this.tiles.get(k) === p) { this.tiles.set(k, null); this.retry = performance.now() + 5000; } });
    this.tiles.set(k, p);
  }
  // 相机所在块和周围一圈载进来, 两圈以外的放掉
  around(ci, cj) {
    const c = ci + cj * 1e4; if (this.centre === c && !(this.retry && performance.now() > this.retry)) return; this.centre = c; this.retry = 0;
    for (const [k, t] of this.tiles) if (t && Math.max(Math.abs(k % this.nt - ci), Math.abs(Math.floor(k / this.nt) - cj)) > 2) this.tiles.set(k, null);
    this.need(ci, cj); for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) this.need(ci + i, cj + j);
  }
  // 相机位置 → { t: 块, s: 集合号 }; null = 没有数据, 或那块还没载到
  at(x, y, z) {
    const { origin: o, cell: c, dim: d, tile: T } = this.info, i = Math.floor((x - o[0]) / c[0]), j = Math.floor((y - o[1]) / c[1]), k = Math.floor((z - o[2]) / c[2]); if (i < 0 || j < 0 || k < 0 || i >= d[0] || j >= d[1] || k >= d[2]) return null;
    const ti = Math.floor(i / T), tk = Math.floor(k / T); this.around(ti, tk); const t = this.tiles.get(ti + tk * this.nt); if (!(t instanceof Tile)) return null;
    const s = t.grid[i - ti * T + Math.min(T, d[0] - ti * T) * (j + d[1] * (k - tk * T))]; return s < 0 ? null : { t, s };
  }
  // 部署时先把出生点周围的块等齐
  async ready(x, y, z) { this.at(x, y, z); await Promise.all([...this.tiles.values()].filter((t) => t && !(t instanceof Tile))); }
  // 每帧裁剪前调: 换了格子才重新展开。返回 seen 表, 或 null (这一帧全部可见)
  look(x, y, z) {
    const h = this.on ? this.at(x, y, z) : null; if (!h) return null; const { t, s } = h;
    if (s !== this.set || t !== this.cur) { this.seen.fill(0); this.seen[0] = 1; for (let q = s; q >= 0; q = t.ref[q]) toggleSet(t.bits, t.off[q], t.off[q + 1], this.seen); this.set = s; this.cur = t; this.moves++; }
    return this.seen;
  }
  // 固定太阳的图: 照不到太阳的投影件可以不进阴影图。太阳方向和离线算的不一致 (换了光照) 就不用。position / target = 平行光
  sunOk(sun) {
    const s = this.info.sun; if (!this.on || !s) return false; const a = sun.position, b = sun.target.position, x = a.x - b.x, y = a.y - b.y, z = a.z - b.z;
    return x * s[0] + y * s[1] + z * s[2] > 0.99999 * Math.hypot(x, y, z) * Math.hypot(s[0], s[1], s[2]);
  }
  stats() {
    let n = -1, b = this.bytes, l = 0; for (const v of this.seen) n += v; for (const t of this.tiles.values()) if (t instanceof Tile) { b += t.bytes + t.grid.byteLength; l++; }
    return { on: this.on, set: this.set, visible: n, atoms: this.info.atoms - 1, moves: this.moves, tiles: l, mb: +(b / 1e6).toFixed(2) };
  }
}
