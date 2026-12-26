// unpackWorker.js - 在另一条线程里还原重排过的素材 (unpack.js)
import { inflateHere } from './unpack.js';
onmessage = async ({ data: { id, buf } }) => { const t = performance.now(); try { const out = await inflateHere(buf); postMessage({ id, out, ms: performance.now() - t }, [out]); } catch (e) { postMessage({ id, error: String(e?.message || e) }); } };
