// unpack.js - 上线的网格 / 动作 / 碰撞 / 地形是重排过的 (tools/asset_pack.py, 少传三到四成), 取到以后在这里还原成原来的字节, 各个读取的地方不用改。
//   没重排的原样过。中等网格用现有线程池并行拆，大包留给独立 Worker，避免地形/碰撞大包占满池子。
//   格式写在 tools/asset_pack.py 文件头。这个文件页面和 Worker 都用, 不能碰 DOM。
import { pool } from './workpool.js';
const MAGIC = 0x50434453, SIZE = [1, 1, 1, 2, 4, 2, 4, 2], INLINE = 48 * 1024;
const POOL_MIN = 16 * 1024, POOL_MAX = 256 * 1024;
const packed = buf => buf.byteLength > 20 && new DataView(buf).getUint32(0, true) === MAGIC;

export function decode(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), size = dv.getUint32(8, true), ns = dv.getUint32(12, true), ng = dv.getUint32(16, true), out = new ArrayBuffer(size), O = new Uint8Array(out), S = [];
  if (dv.getUint8(4) !== 1) throw Error('重排格式不认识'); let o = 20;
  for (let i = 0; i < ns; i++, o += 16) S.push({ kind: dv.getUint8(o), planes: dv.getUint8(o + 1), k: dv.getInt8(o + 2), cols: dv.getUint32(o + 4, true), rows: dv.getUint32(o + 8, true), param: dv.getUint32(o + 12, true), row: 0, at: 0, parts: [] });
  const ids = o; o += ng + 3 & ~3; const cnt = o; o += ng * 4; for (const s of S) { s.at = o; o += s.rows * s.cols * s.planes; } if (o !== u8.length) throw Error('重排文件不完整');
  // 每个流落在输出里的几段 (行 → 输出位置)
  let w = 0; for (let g = 0; g < ng; g++) { const s = S[u8[ids + g]], n = (u8[cnt + g] | u8[cnt + ng + g] << 8 | u8[cnt + 2 * ng + g] << 16 | u8[cnt + 3 * ng + g] << 24) >>> 0; s.parts.push(w, n); w += n * s.cols * SIZE[s.kind]; } if (w !== size) throw Error('重排文件长度不对');
  for (const s of S) {
    const { kind, planes, cols: C, rows: N, parts } = s, P = parts.length, at = s.at;
    if (kind === 0) { let q = at; for (let i = 0; i < P; i += 2) { O.set(u8.subarray(q, q + parts[i + 1]), parts[i]); q += parts[i + 1]; } continue; }
    if (kind < 3) { for (let c = 0; c < C; c++) { let q = at + c * N, v = 0; for (let i = 0; i < P; i += 2) for (let d = parts[i] + c, e = d + parts[i + 1] * C; d < e; d += C) O[d] = v = kind === 1 ? v + u8[q++] : u8[q++]; } continue; }
    // 先把几个字节面合成一列整数, 再还原 (分开写比一个大循环快一倍多)
    const L = C * N, V = new Int32Array(N), load = q => { let i = 0; if (planes === 1) for (; i < N; i++) { const x = u8[q + i]; V[i] = x >>> 1 ^ -(x & 1); } else if (planes === 2) for (let r = q + L; i < N; i++) { const x = u8[q + i] | u8[r + i] << 8; V[i] = x >>> 1 ^ -(x & 1); }
      else if (planes === 3) for (let r = q + L, t = r + L; i < N; i++) { const x = u8[q + i] | u8[r + i] << 8 | u8[t + i] << 16; V[i] = x >>> 1 ^ -(x & 1); } else for (let r = q + L, t = r + L, f = t + L; i < N; i++) { const x = u8[q + i] | u8[r + i] << 8 | u8[t + i] << 16 | u8[f + i] << 24; V[i] = x >>> 1 ^ -(x & 1); } };
    if (kind === 7) {   // 方格图: 左 + 上 − 左上
      const W = s.param, v = new Uint16Array(N); load(at); for (let i = 0, y = 0; i < N; y++) for (let x = 0; x < W; x++, i++) v[i] = V[i] + (y ? x ? v[i - 1] + v[i - W] - v[i - W - 1] : v[i - W] : x ? v[i - 1] : 0);
      let r = 0; for (let i = 0; i < P; i += 2) for (let n = 0, d = parts[i]; n < parts[i + 1]; n++, d += 2) { O[d] = v[r]; O[d + 1] = v[r++] >> 8; } continue;
    }
    const B = SIZE[kind], k = 2 ** -s.k, A = kind === 4 ? new Float32Array(1) : null, AB = A && new Uint8Array(A.buffer);
    for (let c = 0; c < C; c++) {
      let q = 0, v = 0; load(at + c * N);
      for (let i = 0; i < P; i += 2) {
        const d = parts[i] + c * B, n = parts[i + 1], on = d % B === 0; if (!n) continue; const T = on && (B === 2 ? new Uint16Array(out, d, (n - 1) * C + 1) : kind === 4 ? new Float32Array(out, d, (n - 1) * C + 1) : new Uint32Array(out, d, (n - 1) * C + 1));   // on = 对齐 (现有格式都对齐, 不对齐的走慢路)
        if (kind === 4) { if (on) for (let j = 0, e = q + n; q < e; j += C) { v = v + V[q++] | 0; T[j] = v * k; } else for (let j = 0, w = d; j < n; j++, w += B * C) { v = v + V[q++] | 0; A[0] = v * k; O.set(AB, w); } }
        else if (kind === 3) { if (on) for (let j = 0, e = q + n; q < e; j += C) T[j] = v = v + V[q++] & 65535; else for (let j = 0, w = d; j < n; j++, w += B * C) { v = v + V[q++] & 65535; O[w] = v; O[w + 1] = v >> 8; } }
        else if (on) for (let j = 0, e = q + n; q < e; j++) { const x = v - V[q++]; if (x >= v) v = x + 1; T[j] = x; }   // v = 到目前最大号 + 1
        else for (let j = 0, w = d; j < n; j++, w += B) { const x = v - V[q++]; if (x >= v) v = x + 1; for (let b = 0; b < B; b++) O[w + b] = x >>> 8 * b; }
      }
    }
  }
  return out;
}
const gunzip = async u8 => new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
async function inflate(buf) { const u8 = new Uint8Array(buf); if (!(u8[5] & 1)) return decode(u8); const body = await gunzip(u8.subarray(head(u8))), all = new Uint8Array(head(u8) + body.length); all.set(u8.subarray(0, head(u8))); all.set(body, head(u8)); return decode(all); }
const head = u8 => { const dv = new DataView(u8.buffer, u8.byteOffset), ng = dv.getUint32(16, true); return 20 + 16 * dv.getUint32(12, true) + (ng + 3 & ~3) + 4 * ng; };

let worker = null, dead = !globalThis.Worker || !globalThis.document, proven = false, seq = 0, timer = 0; const jobs = new Map(), KEEP = 8000, LIMIT = 12000;
export const stats = { files: 0, bytes: 0, worker: 0, pooled: 0, ms: 0 };
function stop() {
  clearTimeout(timer);
  if (worker) { worker.onmessage = worker.onerror = worker.onmessageerror = null; worker.terminate(); }
  worker = null; proven = false;
}
function broken(e) {
  e.preventDefault?.(); dead = true; stop(); console.warn('拆包 Worker 用不了, 改在当前线程拆', e.message || '');
  const all = [...jobs.values()]; jobs.clear(); for (const j of all) j.retry(e.message);
}
// 整条队列共用一个计时器。只从开工或最后一次有效回信算起，后续入队不延长。切回前台时让回信再赶一秒。
function watch() {
  clearTimeout(timer);
  if (!jobs.size) { timer = setTimeout(stop, KEEP); return; }
  timer = setTimeout(() => { timer = setTimeout(() => broken(Error('拆包超时')), 1000); }, LIMIT);
}
function open() {
  worker = new Worker(new URL('./unpackWorker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data: m }) => {
    const j = jobs.get(m.id); if (!j) return;
    jobs.delete(m.id); proven = true; watch();
    stats.ms += m.ms || 0; if (m.error) j.no(Error(m.error)); else j.ok(m.out);
  };
  worker.onerror = worker.onmessageerror = broken;
}
function viaWorker(buf) {
  if (!worker) try { open(); } catch (e) { broken(e); return inflate(buf); }
  // 新开的 Worker 回第一件以前都留着原件 (Worker 起不来时要在这边重做); 证明它能用以后直接转过去, 内存里不留两份
  return new Promise((ok, no) => {
    const id = ++seq, keep = !proven;
    const retry = reason => buf.byteLength ? inflate(buf).then(ok, no) : no(Error('拆包 Worker 原件已转移：' + (reason || '线程中途停止')));
    jobs.set(id, { ok, no, retry });
    if (jobs.size === 1) watch();
    try { worker.postMessage({ id, buf }, keep ? [] : [buf]); }
    catch (e) { jobs.delete(id); if (!jobs.size) stop(); retry(e.message); }
  });
}
// 重排过的 → 原来的字节; 别的原样还回去
export async function unpack(buf) {
  if (!packed(buf)) return buf; stats.files++; stats.bytes += buf.byteLength;
  const size = Math.max(buf.byteLength, new DataView(buf).getUint32(8, true));
  // 按还原后的工作量判断。池子只多排两轮，给灯光、贴图等留机会。小包保留原件，线程丢失可原地重做。
  if (size >= POOL_MIN && size <= POOL_MAX && pool.ready && pool.queue.length < pool.max * 2) {
    stats.pooled++;
    return pool.run('unpack', buf, [], () => inflate(buf));
  }
  if (!dead && size > INLINE) { stats.worker++; return viaWorker(buf); }
  return inflate(buf);
}
// 给取到的响应接上: 只有真去读 arrayBuffer() 时才拆
export const PACKED = /\.(?:bin|skb|fpa)$/;
export function unpackResponse(r) { const read = r.arrayBuffer.bind(r); r.arrayBuffer = () => read().then(unpack); return r; }
export const inflateHere = inflate;
