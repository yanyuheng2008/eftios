// itemicons.js - 背包格子里的物品实物图：用原版 SM_Loot / 武器库整枪模型离屏渲染，按物品缓存为 blob URL。
// 独立的小 WebGL 画布；可见商品优先，单件完成立即显示。
import * as THREE from '../lib/three.module.js';
import { ITEMS } from './items.js';
import { signature, standard } from './itemTree.js';
import { inspectRounds } from './roundModels.js';
import { gearLook, gearBench, hookGear } from './gearModel.js';
import { hookLens } from './lens.js';
import { sizeOf } from './itemSize.js';
import { loadIconPivots, iconPivot } from './iconPivots.js';
import { watchPrograms } from './assetKeep.js';
import { openIcons, readIcons, saveIcon, clearStore, digest } from './iconStore.js';
export const iconKey = it => {
  const id = it?.id || it;
  // 旧 AA-12 缩略图带着 Lite 固定镜和沙色枪托，三槽版单独换缓存键。
  if (id === 'aa12' && ITEMS[id]?.aa12Rig && (!it?.id || standard(it))) return id + '|gen1-3';
  return it?.id ? gearLook(it) ?? (standard(it) ? it.id : signature(it)) : it;
};

const PX = 96;                       // 每格像素，约等于手机 3 倍屏上 32pt 的格子
let models = null, gl = null, scene = null, cam = null, chain = Promise.resolve();
const done = new Map(), pending = new Map(), prepared = new Set();
const requests = []; const MAX_ICON_LOADS = 4; let activeLoads = 0;
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const yieldTask = () => new Promise(r => { const ch = new MessageChannel(); ch.port1.onmessage = () => { ch.port1.close(); ch.port2.close(); r(); }; ch.port2.postMessage(0); });

// 画图标占主线程的时间按帧控制: 一帧里画满 SLICE 毫秒就等下一帧画完再接着画, 滚动和点按不会被挡住。页面在后台时不等帧 (requestAnimationFrame 停着)
const SLICE = 6; let sliceEnd = 0;
const paint = () => new Promise(r => { let t = 0, id = 0; const go = () => { clearTimeout(t); cancelAnimationFrame(id); r(); }; id = requestAnimationFrame(go); t = setTimeout(go, 60); });
async function slot() { if (!document.hidden && performance.now() > sliceEnd) { await paint(); await yieldTask(); sliceEnd = performance.now() + SLICE; } else await yieldTask(); }
// 趁空闲先画的 (商人页还没看到的货): 没有人在等图标时才画, 一次最多两件
const idle = []; const IDLE_LOADS = 2, IDLE_READS = 8; let hold = 0, holdTimer = 0, idling = 0;
export function holdIdleIcons(ms = 250) { hold = Math.max(hold, performance.now() + ms); }   // 正在滚动 / 铺货架: 后台先停一停
export function warmIcons(items, { signal, first = false } = {}) {
  const rows = items.filter(it => it && !done.has(iconKey(it))).map(item => ({ item, signal })); if (!rows.length) return;
  restoreIcons(items).then(() => { if (first) idle.unshift(...rows); else idle.push(...rows); pumpIcons(); });
}

// 预先画好的图标 (tools/bake_icons.cjs 用这个文件同一套画法画的, 随包带): 有就直接读图片, 不载模型。文件名 = digest(图标键)
let baked = null, bakedReady = null; const BAKED = './assets/items/icons/';
const DRAWN = '#2';   // 枪的格数照离线端改过 (2026-12-22): 图的宽高比变了, 换一批名字, 旧图和浏览器里存的都不再用
export const bakedName = key => digest(ITEMS[key.split('|')[0]]?.cat === 'weapon' ? key + DRAWN : ITEMS[key]?.samePrefab || key);
const loadBaked = () => bakedReady ??= fetch(BAKED + 'index.json').then(r => r.ok ? r.json() : { files: [] }).then(d => { baked ??= new Set(d.files); }).catch(() => { baked ??= new Set(); });
async function readBaked(key) {
  if (!baked) await loadBaked(); const name = bakedName(key); if (!baked.has(name)) return null;
  try { const url = BAKED + name + '.webp', img = new Image(); img.src = url; await img.decode(); return url; } catch { baked.delete(name); return null; }
}
export function initIcons(itemModels) { models = itemModels; hookGear(models); hookLens(models); if (globalThis.document) loadBaked(); const m = itemModels?.packs?.items?.meta; if (m && globalThis.indexedDB) openIcons(digest(JSON.stringify(m.meshes || {}) + DRAWN)); }
// 上次存过的图标一次取回来 (几毫秒一批), 剩下的才现画
const asked = new Set();
export async function restoreIcons(items) {
  const keys = [...new Set(items.filter(Boolean).map(iconKey))].filter(k => !done.has(k) && !asked.has(k) && !baked?.has(bakedName(k))); if (!keys.length || !globalThis.indexedDB) return;
  for (const k of keys) asked.add(k);
  for (const [k, blob] of await readIcons(keys)) if (!done.has(k)) { done.set(k, URL.createObjectURL(blob)); prepared.add(k); }
}
// 已渲染好的图标 (同步取，重绘时不闪)；未渲染或无模型返回 null
export const iconNow = key => done.get(iconKey(key)) || null;
// 释放全部图标 (调参或内存紧张时)
export function clearIcons() { baked = new Set(); for (const url of done.values()) if (url?.startsWith('blob:')) URL.revokeObjectURL(url); done.clear(); prepared.clear(); asked.clear(); clearStore(); }
export function itemIcon(item,{isCurrent=()=>true,priority=()=>false}={}) {
  const key=iconKey(item);
  if (done.has(key)) return Promise.resolve(done.get(key));
  let job=pending.get(key);
  if (!job && (!baked || baked.has(bakedName(key)))) {   // 有画好的: 不进排队 (那是给现画限流的)
    const wait=readBaked(key).then(url=>{pending.delete(key);if(!url)return itemIcon(item,{isCurrent,priority});done.set(key,url);prepared.add(key);return url;});
    pending.set(key,{promise:wait,consumers:[]});return wait;
  }
  if (!job) {
    let resolve;const promise=new Promise(r=>{resolve=r;});
    job={key,item,promise,resolve,consumers:[]};pending.set(key,job);requests.push(job);
  }
  job.consumers.push({isCurrent,priority});queueMicrotask(pumpIcons);return job.promise;
}
function pumpIcons(){
  // Discard detached views before issuing model requests. Shared items keep live consumers.
  for(let i=requests.length-1;i>=0;i--){const job=requests[i];job.consumers=job.consumers.filter(c=>c.isCurrent());if(!job.consumers.length){requests.splice(i,1);pending.delete(job.key);job.resolve(null);}}
  while(activeLoads<MAX_ICON_LOADS&&requests.length){
    const visible=requests.findIndex(job=>job.consumers.some(c=>c.priority()));
    const job=requests.splice(visible<0?0:visible,1)[0];activeLoads++;
    make(job.item,job.key).then(async url=>{if(url){const image=new Image();image.src=url;await image.decode();}return url;}).catch(e=>{console.warn('item icon',job.key,e);return null;}).then(url=>{
      done.set(job.key,url);prepared.add(job.key);pending.delete(job.key);job.resolve(url);
    }).finally(()=>{activeLoads--;pumpIcons();});
  }
  while(!requests.length&&idle.length&&idling<IDLE_READS){
    const rest=hold-performance.now();if(rest>0){holdTimer||=setTimeout(()=>{holdTimer=0;pumpIcons();},rest+20);return;}
    const {item,signal}=idle[0],key=iconKey(item);if(signal?.aborted||done.has(key)||pending.has(key)){idle.shift();continue;}
    if(!baked?.has(bakedName(key))&&(activeLoads>=IDLE_LOADS||idling>=IDLE_LOADS))return;   // 要现画的一次最多两件, 有画好的可以多读几张
    idle.shift();idling++;itemIcon(item,{isCurrent:()=>!signal?.aborted}).finally(()=>{idling--;pumpIcons();});
  }
}
// A placeholder belongs to this item only; completion never hides or rebuilds its page.
export function streamItemIcon(host,item,show,{signal}={}){
  const current=()=>host.isConnected&&!signal?.aborted;
  const visible=()=>{const r=host.getBoundingClientRect();if(!r.width||!r.height)return false;const clip=host.closest('.pc-grid-scroll,.kit-scroll,.wbm-grid')?.getBoundingClientRect();return r.bottom>Math.max(0,clip?.top||0)&&r.top<Math.min(innerHeight,clip?.bottom??innerHeight)&&r.right>Math.max(0,clip?.left||0)&&r.left<Math.min(innerWidth,clip?.right??innerWidth);};
  const hit=iconNow(item);host.dataset.iconState=hit?'ready':'loading';host.setAttribute('aria-busy',String(!hit));
  if(hit){show(hit);return;}
  itemIcon(item,{isCurrent:current,priority:visible}).then(url=>{if(!current())return;host.dataset.iconState=url?'ready':'missing';host.setAttribute('aria-busy','false');if(url)show(url);else{const placeholder=host.querySelector('.pc-art-placeholder');if(placeholder){placeholder.textContent='—';placeholder.title='图标不可用';}}});
}

async function make(key, id) {
  const def = ITEMS[key.id || key]; if (!models || !def?.mesh) return null;
  const [w, h] = key.id ? sizeOf(key) : [def.w, def.h], d = w === def.w && h === def.h ? def : { ...def, w, h };   // 这一件现在的大小 (改过的枪和出厂的不一样)
  await restoreIcons([key]); if (done.has(id)) return done.get(id);
  const rec = await models.model(key); if (!rec) return null;
  await Promise.all([...rec.mats.flatMap(m => [m.map?.userData.ready, m.envMap?.userData.ready]), loadIconPivots()]);
  // 逐个渲染并让出主线程 (MessageChannel 不受后台定时器节流)，首次编译着色器时不卡住界面
  const job = chain.then(() => prepare(rec)).then(slot).then(() => draw(d, rec, id));
  chain = job.catch(() => {});
  return job;
}

// 新材质的着色器让显卡驱动在后台编, 新贴图单独占一段时间上传: 都挤在画那一下会卡一帧
const compiled = new Set(), sent = new WeakSet(), kindOf = m => [m.type, !!m.map, m.alphaTest > 0, m.transparent, m.side, m.blending, m.toneMapped, m.customProgramCacheKey?.()].join();
// 换图时 (main.js dropMap) 物品材质要 dispose, 这边画图标的程序会跟着删。和灯光无关的多记一次引用留下来; 名单清空, 删掉的下次还是在后台编, 不在战局里现编 (一把卡 50–110 毫秒)
export function keepPrograms() { for (const p of gl?.info.programs || []) if (!p.sdcPin && !/#\d/.test(p.cacheKey)) { p.sdcPin = true; p.usedTimes++; } compiled.clear(); }
async function prepare(rec) {
  if (!gl) { await slot(); setup(); }
  for (const m of rec.mats) if (m.map && !sent.has(m.map)) { sent.add(m.map); await slot(); gl.initTexture(m.map); }
  if (rec.mats.every(m => compiled.has(kindOf(m)))) return; for (const m of rec.mats) compiled.add(kindOf(m));   // 同一类材质共用一份着色器, 只编一次
  await slot(); await gl.compileAsync(new THREE.Mesh(rec.geo, rec.mats.length === 1 ? rec.mats[0] : rec.mats), cam, scene);
}

function setup() {
  gl = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), alpha: true, antialias: true, powerPreference: 'low-power' });
  gl.setClearColor(0x000000, 0); watchPrograms(gl);
  scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xfffdf6, 0x5d5a55, 1.9));
  const key = new THREE.DirectionalLight(0xffffff, 2.3); key.position.set(-1.4, 2.2, 2.6); scene.add(key);
  const rim = new THREE.DirectionalLight(0xdfe6ff, 0.9); rim.position.set(2.2, 0.6, -1.5); scene.add(rim);
  cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100); cam.position.set(0, 0, 50);
}

// 原版图标 (PreviewPivot.Icon): 物品按 q 旋转; 取景用旋转后本地包围盒 8 角的外框 (= Unity Renderer.bounds) × boundsScale,
// 透视相机 fov 15° (垂直) 沿 -Z 看, 按格子宽高比让外框刚好放下; offset 是原版的取景平移 (米)。
const pcam = new THREE.PerspectiveCamera(15, 1, 0.001, 100);
// 视角、朝向照原版, 大小按实际模型收: 照原版倍率拍, 一半以上的物品会顶出格子被切掉 (用户: 「图标缩小点 格子都显示不全了」)。
// 用顶点算画面上的外框, 超出就缩小并挪回来, 每边至少留 MARGIN 格。太小的放大到 FILL: 原版取景倍率 >1 的 (几个弹匣是 2 倍、斧头帽子耳机 1.3 倍)
// 照拍只占格子一两成 (用户 2026-12-22: 弹匣显示异常); 本来就够大的不动。
const FILL = .72, MARGIN = .1, _fit = new THREE.Matrix4(), _pt = new THREE.Vector3();
function fitCell(camera, geo, q, d) {
  camera.updateMatrixWorld(true);
  const pos = geo.attributes.position, step = Math.max(1, Math.floor(pos.count / 6000)); let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < pos.count; i += step) { _pt.fromBufferAttribute(pos, i).applyQuaternion(q).project(camera); x0 = Math.min(x0, _pt.x); x1 = Math.max(x1, _pt.x); y0 = Math.min(y0, _pt.y); y1 = Math.max(y1, _pt.y); }
  if (!(x1 > x0 && y1 > y0)) return;
  const mx = 1 - 2 * MARGIN / d.w, my = 1 - 2 * MARGIN / d.h, fill = Math.max((x1 - x0) / (2 * mx), (y1 - y0) / (2 * my)), k = fill > 1 ? 1 / fill : Math.max(1, FILL / fill), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, hx = (x1 - x0) / 2 * k, hy = (y1 - y0) / 2 * k;
  const tx = Math.min(mx - hx, Math.max(hx - mx, cx)) - cx * k, ty = Math.min(my - hy, Math.max(hy - my, cy)) - cy * k;
  if (k === 1 && !tx && !ty) return;
  camera.projectionMatrix.premultiply(_fit.set(k, 0, 0, tx, 0, k, 0, ty, 0, 0, 1, 0, 0, 0, 0, 1)); camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}
function drawPivot(d, rec, pv, id) {
  const W = d.w * PX, H = d.h * PX, q = new THREE.Quaternion(...pv.q), bb = rec.bbox;
  const lo = V(Infinity, Infinity, Infinity), hi = V(-Infinity, -Infinity, -Infinity), p = V(0, 0, 0);
  for (const x of [bb[0], bb[3]]) for (const y of [bb[1], bb[4]]) for (const z of [bb[2], bb[5]]) { p.set(x, y, z).applyQuaternion(q); lo.min(p); hi.max(p); }
  const c = lo.clone().add(hi).multiplyScalar(0.5), half = hi.clone().sub(lo).multiplyScalar(0.5 * pv.boundsScale), aspect = W / H;
  if (!(half.x > 0 && half.y > 0)) return null;
  let camera = pcam;
  if (pv.ortho) {
    const h = Math.max(half.y, half.x / aspect);
    Object.assign(cam, { left: -h * aspect, right: h * aspect, top: h, bottom: -h }); cam.position.set(c.x - pv.offset[0], c.y - pv.offset[1], c.z + half.z + 1); camera = cam;
  } else {
    const t = Math.tan(THREE.MathUtils.degToRad(pv.fov || 15) / 2), dist = Math.max(half.y / t, half.x / (t * aspect)) + half.z;
    Object.assign(pcam, { fov: pv.fov || 15, aspect, near: Math.max(dist - half.z * 3, dist * 0.05), far: dist + half.z * 3 + 1 });
    pcam.position.set(c.x - pv.offset[0], c.y - pv.offset[1], c.z + dist);
  }
  camera.updateProjectionMatrix(); fitCell(camera, rec.geo, q, d);
  const mesh = new THREE.Mesh(rec.geo, rec.mats.length === 1 ? rec.mats[0] : rec.mats); mesh.quaternion.copy(q);
  scene.add(mesh); const out = shoot(camera, W, H); scene.remove(mesh);
  if (camera === cam) cam.position.set(0, 0, 50);
  return keep(out, id, rec);
}

// 选视角：枪统一侧视、枪口朝左；其它物品在三个轴向视图和格内旋转里挑最能填满格子的，再给一点 3/4 俯角。
function orient(d, rec) {
  const angles=models?.meta?.meshes?.[d.id]?.previewEuler;
  if(angles)return new THREE.Quaternion().setFromEuler(new THREE.Euler(...angles));
  if (d.cat === 'weapon') return new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), Math.PI);
  const bb = rec.bbox, corners = [];
  for (const x of [bb[0], bb[3]]) for (const y of [bb[1], bb[4]]) for (const z of [bb[2], bb[5]]) corners.push(V(x, y, z));
  const e = new THREE.Euler(), p = new THREE.Vector3(); let best = null;
  for (const [view, base] of [[0, [0, 0, 0]], [1, [0, Math.PI / 2, 0]], [2, [Math.PI / 2, 0, 0]]]) {
    for (const roll of [0, Math.PI / 2, Math.PI / 4, -Math.PI / 4]) {
      const q = new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), roll).multiply(new THREE.Quaternion().setFromEuler(e.set(...base)));
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const c of corners) { p.copy(c).applyQuaternion(q); x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
      const w = Math.max(x1 - x0, 1e-4), h = Math.max(y1 - y0, 1e-4), s = Math.min(d.w / w, d.h / h);
      let score = s * s * w * h / (d.w * d.h);
      if (view === 2) score *= 0.9;                                   // 俯视最后考虑
      if (roll) score *= Math.abs(roll) < 1 ? 0.72 : 0.97;           // 斜放只给细长物品 (子弹、钥匙)
      if (!best || score > best.score) best = { score, q };
    }
  }
  return new THREE.Quaternion().setFromEuler(e.set(0.36, -0.48, 0)).multiply(best.q);
}

// 画布只增不减, 小图画在左下角一块: 每件都改画布尺寸要重新分配显存
function shoot(camera, W, H) {
  const c = gl.domElement; if (c.width < W || c.height < H) gl.setSize(Math.max(c.width, W), Math.max(c.height, H), false);
  gl.setViewport(0, 0, W, H); gl.render(scene, camera);
  const out = document.createElement('canvas'); out.width = W; out.height = H; out.getContext('2d').drawImage(c, 0, c.height - H, W, H, 0, 0, W, H); return out;
}
// 显存里只留最近画过的一批模型和贴图; 别处还在用的话下次画会自动重新上传
const recent = new Map(), KEEP = 60;
function keep(out, id, rec) {
  for (const x of [rec.geo, ...rec.mats.map(m => m.map)]) if (x) { recent.delete(x); recent.set(x, 1); }
  while (recent.size > KEEP) { const [x] = recent.keys(); recent.delete(x); x.dispose(); }
  return new Promise(res => out.toBlob(b => { if (b && id) saveIcon(id, b); res(b ? URL.createObjectURL(b) : null); }, 'image/png'));
}
function draw(d, rec, id) {
  if (!gl) setup();
  // 掉落网格 (SM_Loot) 与离线整枪里切出的配件 / 弹匣 (d.piece) 有原版图标视角时照原版拍; 整枪 / 补件枪 / 没有记录的物品走下面的自动选视角
  const pv = previewPivot(d,rec);
  if (pv) return drawPivot(d, rec, pv, id);
  const W = d.w * PX, H = d.h * PX, q = orient(d, rec);
  // 用实际顶点算投影外框，比包围盒贴合
  const pos = rec.geo.attributes.position, step = Math.max(1, Math.floor(pos.count / 4000)), v = new THREE.Vector3();
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < pos.count; i += step) { v.fromBufferAttribute(pos, i).applyQuaternion(q); x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y); }
  if (!(x1 > x0 && y1 > y0)) return null;
  const s = Math.min(W / (x1 - x0), H / (y1 - y0)) * (d.cat === 'weapon' ? 0.94 : 0.8), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  Object.assign(cam, { left: cx - W / 2 / s, right: cx + W / 2 / s, top: cy + H / 2 / s, bottom: cy - H / 2 / s }); cam.updateProjectionMatrix();
  const mesh = new THREE.Mesh(rec.geo, rec.mats.length === 1 ? rec.mats[0] : rec.mats); mesh.quaternion.copy(q);
  scene.add(mesh); const out = shoot(cam, W, H); scene.remove(mesh);
  return keep(out, id, rec);
}

// The workbench reuses the icon renderer, leaving the running raid's GL state untouched.
export async function benchModel(item) {
  if (!models) return null;
  const rec=await (ITEMS[item.id].gear ? gearBench(models,item) : models.assemblies.get(item));
  if (rec) await Promise.all(rec.mats.map(m=>m.map?.userData.ready));
  return rec;
}
// 各装配槽在合成模型里的位置 (route -> [x,y,z]): 离线端整枪清单里的挂点, 偏移算法与 partModels.build 相同; 没有挂点的用已装部件的包围盒中心
export function benchAnchors(item,rec) {
  const out=new Map(rec?.anchors || []), meshes=models?.packs.offline?.meta?.meshes || {};
  const walk=(it,parent,name,preset,route)=>{
    const d=ITEMS[it.id], local=preset && preset[0]===it.id && preset[1]>=0;
    const [id,index]=d.build ? [d.offlineModel || d.model,0] : local ? [parent.id,preset[1]] : d.piece;
    const row=meshes[id], own=row?.anchors?.[row.components?.[index]?.slot] || [0,0,0];
    let offset=parent?.offset || [0,0,0];
    if (parent && !local && row) {
      const dest=parent.row?.anchors?.[name] || parent.row?.anchors?.[name.replace('pistolgrip','pistol_grip')] || own;
      offset=dest.map((v,j)=>v-own[j]+offset[j]);
    }
    const node={id,row,offset}, tree=d.build || (local && preset[2]);
    for (const slot of Object.keys(d.mounts || {})) {
      const path=route?route+'/'+slot:slot, a=row?.anchors?.[slot] || row?.anchors?.[slot.replace('pistolgrip','pistol_grip')], child=it.mods?.[slot];
      if (a) out.set(path,a.map((v,j)=>v+offset[j]));
      if (child) walk(child,node,slot,tree?.[slot],path);
    }
  };
  if (!rec?.anchors) walk(item,null,'',null,'');   // partModels 按离线端完整变换拼装时自带挂点 (含空槽); 下面的算法只给没有单件网格的旧路径用
  const pos=rec?.geo.attributes.position, idx=rec?.geo.index, centers=new Map();
  for (const r of rec?.ranges || []) if (r.route && r.count) {
    const lo=[Infinity,Infinity,Infinity], hi=[-Infinity,-Infinity,-Infinity];
    for (let i=r.start;i<r.start+r.count;i+=3) {const v=idx.getX(i),p=[pos.getX(v),pos.getY(v),pos.getZ(v)];p.forEach((n,j)=>{lo[j]=Math.min(lo[j],n);hi[j]=Math.max(hi[j],n);});}
    centers.set(r.route,lo.map((v,j)=>(v+hi[j])/2));if (!out.has(r.route)) out.set(r.route,centers.get(r.route));
  }
  return {anchors:out,centers};
}
// ---------- 改装界面的枪: 照离线端 level44「Weapon Modding Screen / Preview Panel」----------
// Weapon Camera: 透视, 垂直 FOV 22°, 只清深度 (背景透出后面的环境)。Lights: 6 盏方向光 + 3 盏点光, 位置以枪的中心为原点 (米), 不跟着枪转。
// [强度, 颜色, Unity 位置, Unity 四元数 (方向光) | 范围 (点光)]。Unity 强度按伽马空间存: 线性强度 = 强度^2.2; three 的漫反射多除一个 π, 乘回来
const BENCH_DIR=[[.8,[1,1,1],[.5184,-.1089,-.0537,.8465]],[.55,[1,.989,.95],[.0981,.2076,.0146,.9732]],[.699,[.85,.946,1],[.068,-.7349,.1432,.6594]],
  [.8,[1,1,1],[.0902,.5822,-.0592,.8059]],[.5,[1,1,1],[-.9436,.0196,-.1534,-.2927]],[.6,[.992,.992,.992],[.9483,-.0293,-.052,-.3118]]];
const BENCH_POINT=[[1.62,[.271,.458,1],[.175,-.221,-.027],1.8],[2.5,[1,.864,.583],[-.418,.123,.366],2.123],[5,[1,.992,.98],[-.048,-.437,.183],1.5]];
export const BENCH_FOV=22, BENCH_GAIN=2.4;   // BENCH_GAIN: 离线端另有自动曝光和色调映射, 数值没核实, 按画面定的整体倍数
let benchScene=null, benchCam=null;
// 只有带 BENCH_LIGHT 的材质走 Unity 的点光衰减, 别处的着色器不变
const ATT='float getDistanceAttenuation( const in float lightDistance, const in float cutoffDistance, const in float decayExponent ) {';
THREE.ShaderChunk.lights_pars_begin=THREE.ShaderChunk.lights_pars_begin.replace(ATT,ATT+'\n#ifdef BENCH_LIGHT\nfloat benchD = lightDistance / cutoffDistance; return 1.0 / ( 1.0 + 25.0 * benchD * benchD );\n#endif\n');
const benchLit=rec=>{for (const m of rec.mats) if ((m.isMeshLambertMaterial || m.isMeshPhongMaterial) && !m.defines?.BENCH_LIGHT) {m.defines={...m.defines,BENCH_LIGHT:''};m.needsUpdate=true;}};
function setupBench() {
  benchScene=new THREE.Scene();benchCam=new THREE.PerspectiveCamera(BENCH_FOV,1,.05,60);
  const lin=c=>new THREE.Color().setRGB(...c.map(v=>v**2.2),THREE.LinearSRGBColorSpace);
  for (const [i,c,q] of BENCH_DIR) {
    const l=new THREE.DirectionalLight(lin(c),BENCH_GAIN*Math.PI*i**2.2), d=V(0,0,1).applyQuaternion(new THREE.Quaternion(...q));   // Unity 灯沿 +Z 照; 左手系换右手系 = z 取反
    l.position.set(-d.x,-d.y,d.z);benchScene.add(l);
  }
  // 点光: 按 Unity 的衰减 1/(1+25(d/范围)²) 算 (benchLit)。原来用 范围²/25/d² 近似, 离灯 10 厘米的弹匣和握把亮了十几倍, 发灰发蓝像半透明 (2026-12-22 用户)
  for (const [i,c,p,r] of BENCH_POINT) {const l=new THREE.PointLight(lin(c),BENCH_GAIN*Math.PI*i**2.2,r,2);l.position.set(p[0],p[1],-p[2]);benchScene.add(l);}
  benchScene.add(new THREE.HemisphereLight(0xdfe6ee,0x5a5e64,2.1));   // 环境光: 离线端来自菜单环境的反射探针, 数值没导, 按画面定
}
// view: {res 每个 CSS 像素画几个像素, fit [枪最多占画布宽 / 高的比例], dy 枪中心相对画布中心下移的比例}。返回把模型点投到画布 CSS 像素的函数
export function drawBench(canvas,rec,angle,tilt,zoom,selected,view={}) {
  if (!gl) setup();if (!benchScene) setupBench();
  const scale=view.res || Math.min(devicePixelRatio||1,2), w=Math.round(canvas.clientWidth*scale),h=Math.round(canvas.clientHeight*scale), fit=view.fit || [.8,.8];
  if (!w || !h) return;
  const ctx=canvas.getContext('2d');
  if (canvas.width!==w || canvas.height!==h) {canvas.width=w;canvas.height=h;}
  ctx.clearRect(0,0,w,h);
  if (!rec) return;
  const box=rec.geo.boundingBox, sz=box.getSize(V()), center=box.getCenter(V());
  const long=Math.max(sz.x,sz.z), half=Math.max(sz.y/fit[1],long*h/w/fit[0],.045)*.5/zoom, dist=half/Math.tan(BENCH_FOV*Math.PI/360)+sz.z/2, dy=view.dy || 0, C=benchCam;
  C.aspect=w/h;C.near=Math.max(.02,dist-long);C.far=dist+long*2;C.position.set(0,0,dist);C.updateProjectionMatrix();
  C.projectionMatrix.elements[9]=2*dy;C.projectionMatrixInverse.copy(C.projectionMatrix).invert();C.updateMatrixWorld();   // 平移画面, 不改透视
  const group=new THREE.Group(), mesh=new THREE.Mesh(rec.geo,rec.mats.length===1?rec.mats[0]:rec.mats);
  mesh.position.copy(center).negate();group.rotation.set(tilt,angle,0,'XYZ');group.add(mesh);
  benchLit(rec);const range=rec.ranges.find(r=>r.route===selected && r.count);
  let tint;
  if (range) {
    const layer=new THREE.BufferGeometry();layer.setAttribute('position',rec.geo.attributes.position);layer.setIndex(rec.geo.index);
    layer.setDrawRange(range.start,range.count);
    tint=new THREE.Mesh(layer,new THREE.MeshBasicMaterial({color:0xefd29b,transparent:true,opacity:.33,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1}));
    tint.position.copy(mesh.position);group.add(tint);
  }
  benchScene.add(group);gl.setSize(w,h,false);gl.render(benchScene,C);benchScene.remove(group);
  ctx.drawImage(gl.domElement,0,0,w,h);
  if(tint){tint.geometry.deleteAttribute('position');tint.geometry.setIndex(null);tint.geometry.dispose();tint.material.dispose();}
  const M=new THREE.Matrix4().makeRotationFromEuler(group.rotation), PV=new THREE.Matrix4().multiplyMatrices(C.projectionMatrix,C.matrixWorldInverse), p=V(), cw=canvas.clientWidth, ch=canvas.clientHeight;
  return q=>{p.set(...q).sub(center).applyMatrix4(M).applyMatrix4(PV);return [(p.x+1)*.5*cw,(1-p.y)*.5*ch];};
}

// ---------- 物品详情窗里能转的模型 (itemInfo.js): 同一个小渲染器和改装界面的灯, 只在转动时画, 不碰战局的画面 ----------
function previewPivot(d,rec) {
  return !models?.meta?.meshes?.[d.id]?.previewEuler && d.cat !== 'weapon' &&
    (d.piece ? rec.offline : !rec.offline && !rec.full) && iconPivot(d.id);
}
export async function itemModel(item) {
  const d=ITEMS[item.id];if (!models || !d) return null;
  const rec=await models.model(item);if (!rec) return null;
  const rounds = await inspectRounds(models,item);
  await Promise.all([...rec.mats.map(m=>m.map?.userData.ready),...rounds.flatMap(a=>a.rec.mats.map(m=>m.map?.userData.ready)),loadIconPivots()]);
  if (!gl) setup();if (!benchScene) setupBench();
  for (const part of new Set([rec,...rounds.map(r=>r.rec)])) {
    benchLit(part);
    for (const m of part.mats) if (m.map && !sent.has(m.map)) {sent.add(m.map);await slot();gl.initTexture(m.map);}   // 贴图分开上传、着色器后台编, 战局里打开时不卡帧
  }
  await slot();await gl.compileAsync(new THREE.Mesh(rec.geo,rec.mats.length===1?rec.mats[0]:rec.mats),benchCam,benchScene);
  const pv=previewPivot(d,rec), q=pv?new THREE.Quaternion(...pv.q):orient(d,rec);
  const pos=rec.geo.attributes.position, step=Math.max(1,Math.floor(pos.count/6000)), lo=V(Infinity,Infinity,Infinity), hi=V(-Infinity,-Infinity,-Infinity), p=V();
  for (let i=0;i<pos.count;i+=step) {p.fromBufferAttribute(pos,i).applyQuaternion(q);lo.min(p);hi.max(p);}
  return {rec,q,gun:d.cat==='weapon',rounds,size:hi.clone().sub(lo),center:hi.add(lo).multiplyScalar(.5)};
}
export function drawItemView(canvas,view,yaw=0,pitch=0,zoom=1) {
  const scale=Math.min(devicePixelRatio||1,2), w=Math.round(canvas.clientWidth*scale), h=Math.round(canvas.clientHeight*scale);if (!w || !h || !view) return;
  const {rec,q,size:sz,center}=view, half=Math.max(sz.y/.78,sz.x*h/w/.84,1e-3)*.5/zoom, r=sz.length()/2, dist=half/Math.tan(BENCH_FOV*Math.PI/360)+sz.z/2, C=benchCam;
  C.aspect=w/h;C.near=Math.max(dist*.02,dist-r*1.6);C.far=dist+r*3;C.position.set(0,0,dist);C.updateProjectionMatrix();C.updateMatrixWorld();
  const group=new THREE.Group(), mesh=new THREE.Mesh(rec.geo,rec.mats.length===1?rec.mats[0]:rec.mats);
  mesh.quaternion.copy(q);mesh.position.copy(center).negate();group.rotation.set(pitch,yaw,0,'XYZ');group.add(mesh);
  for (const round of view.rounds || []) mesh.add(round.mesh);
  // 三盏点光是照着整枪摆的, 单件小东西摆在正中间会偏蓝、底边过亮: 压到三成 (按画面定)。只改亮度不改盏数, 着色器不用重编
  const lamps=view.gun?[]:benchScene.children.filter(l=>l.isPointLight), was=lamps.map(l=>l.intensity);lamps.forEach(l=>{l.intensity*=.3;});
  benchScene.add(group);gl.setSize(w,h,false);gl.render(benchScene,C);benchScene.remove(group);lamps.forEach((l,i)=>{l.intensity=was[i];});
  if (canvas.width!==w || canvas.height!==h) {canvas.width=w;canvas.height=h;}
  const ctx=canvas.getContext('2d');ctx.clearRect(0,0,w,h);ctx.drawImage(gl.domElement,0,0,w,h);
}
export const iconsReady=items=>items.every(it=>!it||prepared.has(iconKey(it)));

// Bounded loading keeps decoded models and GPU work under control on mobile.
export async function prepareItemIcons(items,{signal,onProgress=()=>{},concurrency=4}={}){
 if(!Number.isInteger(concurrency)||concurrency<1)throw new RangeError('concurrency must be a positive integer');
 const unique=new Map();for(const it of items)if(it)unique.set(iconKey(it),it);
 const queue=[...unique.values()];let cursor=0,completed=0;const missing=[];
 signal?.throwIfAborted();onProgress(0,queue.length);
 await Promise.all(Array.from({length:Math.min(concurrency,queue.length)},async()=>{
  while(cursor<queue.length){signal?.throwIfAborted();const item=queue[cursor++],url=await itemIcon(item);signal?.throwIfAborted();
   if(url&&!prepared.has(iconKey(item))){const image=new Image();image.src=url;await image.decode();}else if(!url)missing.push(item.id||item);
    signal?.throwIfAborted();prepared.add(iconKey(item));
   onProgress(++completed,queue.length);
  }
 }));return {total:queue.length,missing};
}
