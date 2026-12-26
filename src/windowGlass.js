// Active building window controllers use the crosswalk
// emitted by tools/build_window_rows.py; never make lamps, arbitrary glass
// materials or whole doors breakable. One local state per raid.
import { Matrix4, Quaternion, Vector3 } from '../lib/three.module.js';
import { bindVehicleGlass } from './vehicleGlass.js';
import { bindPaneMovement } from './paneMovement.js';
import { bindGlassProxy } from './glassProxy.js';

const LARGE = 'Window_metal_02_225-225_';
const SMALL = 'Window_metal_03_225-115_Glass_Part_';
const suffix = i => '0' + i + '_LOD0';
const wings = [1, 2, 3, 4].map(i => LARGE + 'Glass_' + suffix(i));
const strip = [1, 2, 3].map(i => SMALL + suffix(i));
// Only these two families have a verified alternate mesh for partial breakage.
function safe(md) {
  return md?.ok && md.src === 'pc' && md.mats.length === 1 &&
    md.mats[0].split('#')[0] === 'Reserve_factory_glass' && md.bbox?.length === 6;
}
const axisOf = n => n === 2 ? 0 : 2;
const slots = name => Math.max(1, strip.indexOf(name) + 1);
const close = (a, b) => Math.abs(a - b) < .001;
const samePosition = (a, b) => close(a[0], b[0]) && close(a[1], b[1]) && close(a[2], b[2]);

// Add dormant instances to the existing renderer batches. They inherit the
// source PVS atom and light flag, and never allocate one draw per window.
// Do not alter cells.bin, its original row numbers, or any pre-broken row.
export function windowSlots(w, per, rowCount) {
  const plan = w?.cells?.windows?.[w.mapKey];
  if (!plan || plan.version !== 1 || plan.rows !== rowCount || !plan.groups?.length) return null;
  const meta = w.meta.meshes, ids = new Map(meta.map((md, i) => [md?.name, i]));
  const spare = new Map(), links = new Map();
  const reserve = (id, a, row) => {
    if (!spare.has(id)) spare.set(id, []);
    const refs = spare.get(id), slot = { id, row:row.slice(), sourceOffset:a.byteOffset, index:-1 };
    refs.push(slot);
    return slot;
  };
  const frame = ids.get(LARGE + 'Window_LOD0'), tile = ids.get(strip[0]);
  const p = new Vector3(), q = new Quaternion(), m = new Matrix4();
  // Restore active source panes omitted by the old scene export. The shape
  // and material already exist; append instances without moving any PVS row.
  const scale = new Vector3();
  for (const [id,a,b,c,d,e,f,g,h,i,x,y,z] of plan.extras) {
    if (!meta[id]?.ok || meta[id].src !== 'pc') continue;
    m.set(-a,d,g,x, -b,e,h,y, -c,f,i,z, 0,0,0,1).decompose(p,q,scale);
    const row = new Float32Array(10);
    p.toArray(row); q.toArray(row,3); scale.toArray(row,7);
    reserve(id, {byteOffset:0}, row).intact = true;
  }
  for (const name of [...wings,strip[1],strip[2]]) {
    const id = ids.get(name), md = meta[id];
    if (!safe(md)) continue;
    const wing = wings.indexOf(name), n = slots(name);
    const dest = wing < 0 ? tile : ids.get(LARGE + 'Glass_broken_' + suffix(wing + 1));
    if (!meta[dest]?.ok || meta[dest].mats.length !== 1) continue;
    if (wing < 0 ? !safe(meta[dest]) : (!per[frame] || !meta[dest].mats[0].startsWith('City_broken_glass_atlas_01#'))) continue;
    // Same exact-transform dedupe as MeshWorld; source indices never include
    // the supplementary instances (which are appended after deduplication).
    const seen = new Set();
    const rows = md.layer !== 'Detail' ? per[id] : per[id].filter(a => {
      const key = a.join(',');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const refs = [];
    links.set(id, refs);
    for (const [k, a] of rows.entries()) {
      m.makeRotationFromQuaternion(q.fromArray(a,3));
      m.scale(p.fromArray(a, 7)).setPosition(a[0],a[1],a[2]);
      if (wing >= 0) {
        // Four intact quadrants have their own pivots. Broken variants use
        // the actual window-frame pivot, not the intact pane's centre.
        p.set(0, wing % 2 ? -.5257 : .5253, wing < 2 ? -.5254 : .5257).applyMatrix4(m);
        const pivot = p.toArray(), exact = per[frame].find(f => samePosition(f,pivot));
        if (!exact || per[dest].some(a => samePosition(a,exact))) continue;
        refs[k] = [reserve(dest, a, exact)];
      } else {
        // The two- and three-wide source strips contain separate squares.
        // Keep the original uncut strip until the first hit.
        const axis = axisOf(n), pitch = (md.bbox[axis+3] - md.bbox[axis]) / n;
        refs[k] = Array.from({ length:n }, (_,j) => {
          const r = a.slice();
          p.set(0,0,0).setComponent(axis, (j - (n - 1) / 2) * pitch).applyMatrix4(m).toArray(r);
          return reserve(dest, a, r);
        });
      }
    }
  }
  return { spare, links, plan };
}

// Called only for meshes with supplementary rows, after Detail dedupe.
export function appendSlots(rows, slots) {
  const hidden = new Uint8Array(rows.length + slots.length);
  hidden.fill(1, rows.length);
  const list = rows.slice();
  for (const slot of slots) {
    slot.index = list.length;
    if (slot.intact) hidden[slot.index] = 0;
    // Keep the original byte offset for both PVS maps. This copy is not
    // registered as a source row or considered for collider pairing.
    const row = slot.row;
    // Keep only the two indices past the load. In particular do not hold
    // even one subarray of the entire cells.bin buffer for the whole map.
    row.sourceOffset = slot.sourceOffset;
    slot.row = null;
    list.push(row);
  }
  return { list, hidden };
}

const EMPTY = new Uint16Array(0);
function pick(p, point) {
  if (p.n === 1) return 0;
  const a = p.projection;
  const u = (point.x - p.x) * a.x + (point.y - p.y) * a.y + (point.z - p.z) * a.z;
  return Math.max(0, Math.min(p.n - 1, Math.floor(u + p.n / 2)));
}
function prepareStrip(p, S) {
  const axis = axisOf(p.n), m = p.e.mats, o = p.k * 16 + axis * 4, bb = p.e.md.bbox;
  const step = new Vector3().fromArray(m, o).multiplyScalar((bb[axis+3] - bb[axis]) / p.n);
  if (!(step.lengthSq() > 1e-6)) return false;
  p.step = step;
  p.projection = step.clone().divideScalar(step.lengthSq());
  // Collider axes can be reflected relative to the drawing. Classify face
  // centres in WORLD space, not by the order of the source triangles.
  const f = S.f, start = p.i * 19 + 1, { idx, points } = p.model;
  const bins = new Uint8Array(idx.length / 3), counts = new Uint8Array(p.n);
  for (let t = 0; t < idx.length; t += 3) {
    const c = [0,0,0];
    for (let j=t; j<t+3; ++j) for (let a=0; a<3; a++) c[a] += points[3*idx[j]+a] / 3;
    const at = a => f[start+a+9] + f[start+a]*c[0] + f[start+a+3]*c[1] + f[start+a+6]*c[2];
    const b = pick(p, { x:at(0), y:at(1), z:at(2) });
    counts[b]++; bins[t/3] = 1 << b;
  }
  p.bins = bins;
  return counts.every(c => c === 4);
}

function pairs(w, S) {
  const { plan, links } = w.windowSlots;
  const result = new Map();
  if (!plan || plan.shots !== S.count) return result;
  for (const row of plan.groups) {
    const e = w.meshes[row[0]];
    if (!e?.bounds || !e.ok || e.md.src !== 'pc') continue;
    const bySlot = new Map();
    for (let j = 1; j < row.length; j += 2) {
      const i = row[j], k = row[j+1], m = k*16, o = i*19+10;
      if (k >= e.n || i >= S.count || result.has(i) || e.hidden?.[k]) continue;
      // Stale crosswalk (mixed cache generations): never remove another
      // renderer just because the numeric ids still fit.
      if (Math.abs(e.mats[m+12]-S.f[o])>.002 || Math.abs(e.mats[m+13]-S.f[o+1])>.002 ||
          Math.abs(e.mats[m+14]-S.f[o+2])>.002) continue;
      let p = bySlot.get(k);
      if (p) {
        (p.aliases ||= []).push(i);
      } else {
        const n = slots(e.md.name), parts = links.get(e.id)?.[k];
        const model = S.models[S.ids[i*38]];
        if (!model?.idx.length) continue;
        p = { i, e, k, model, parts, n, x:e.cx[k], y:e.cy[k], z:e.cz[k], mask:0 };
        if (n>1 && (parts?.length !== n || parts.some(q => q.index<0) || !prepareStrip(p,S))) continue;
        bySlot.set(k,p);
      }
      result.set(i,p);
    }
    for (const [id,k,...peers] of plan.twins) if (id===e.id && bySlot.has(k))
      bySlot.get(k).peers = peers.filter(j=>j<e.n && !e.hidden?.[j]);
  }
  return result;
}

export function beginWindowGlass(map) {
  const w = map?.world, S = map?.shotCover;
  if (!w?.windowSlots || !S?.material || !S.physicsLayers) return null;
  if (S.paneOverrides) throw Error('Glass state still attached to the previous raid');
  const panes = pairs(w,S);
  if (!panes.size) return null;
  const restoreWalk = bindPaneMovement(map,panes);
  const restoreProxy = bindGlassProxy(w.mapKey,S,panes);
  const overrides = S.paneOverrides = Object.create(null);
  S.breakablePanes = panes;
  const dirty = new Set(), original = new Map();
  let disposed = false;
  function visibility(e,k,hide) {
    if (!original.has(e)) original.set(e, e.hidden);
    if (original.get(e) === e.hidden) e.hidden = e.hidden?.slice() || new Uint8Array(e.n);
    // The terminal story director owns bit 0 of its own source rows.
    if (w.sourceRows) e.hidden[k] = (e.hidden[k]&1) | (hide ? 2 : 0);
    else e.hidden[k] = +hide;
    dirty.add(e);
  }
  function flush() {
    if (dirty.size) { w.rowsChanged(dirty); dirty.clear(); }
  }
  const vehicle = bindVehicleGlass(w,S,overrides,visibility);
  function isPane(cover,point) {
    if(disposed || !cover || cover.world || cover.index != null)return false;
    return panes.has(cover.instance) || !!vehicle.lookup(cover.instance,point);
  }
  function remove(p, part) {
    const bit = 1 << part;
    if (p.mask & bit) return false;
    p.mask |= bit;
    const m = p.model;
    const idx = p.mask === (1 << p.n) - 1 ? EMPTY : m.idx.filter((_,j) => !(p.bins[Math.floor(j/3)] & p.mask));
    overrides[p.i] = { points:m.points, box:m.box, idx };
    if (p.aliases) for (const i of p.aliases) overrides[i] = overrides[p.i];
    p.updateMovement?.();
    visibility(p.e,p.k,true);
    if (p.peers) for (const k of p.peers) visibility(p.e,k,true);
    p.parts?.forEach((q,j) => visibility(w.meshes[q.id],q.index,p.n > 1 && !!(p.mask & (1<<j))));
    return true;
  }
  function hit(cover, point) {
    if (disposed || !cover || cover.world || cover.index != null) return false;
    const p = panes.get(cover.instance);
    if (!point || !Number.isFinite(point.x+point.y+point.z)) return false;
    const changed = p ? remove(p, pick(p,point)) : vehicle.hit(cover.instance,point);
    flush();
    return changed;
  }
  // Resolve all visibility against the pre-blast geometry. A wall, a closed
  // door or the first sheet shields a second pane from the same shock wave.
  function blast(at, range, cast, fx) {
    if (disposed || !Number.isFinite(range) || range<=0) return 0;
    const found = [], end = new Vector3(), d = new Vector3();
    for (const [id,p] of panes) {
      if (id !== p.i) continue;
      if (p.mask === (1<<p.n)-1 || Math.abs(at.x-p.x)>range+1 ||
          Math.abs(at.y-p.y)>range+1 || Math.abs(at.z-p.z)>range+1) continue;
      for (let j=0;j<p.n;j++) {
        if (p.mask & (1<<j)) continue;
        end.set(p.x,p.y,p.z);
        if (p.step) end.addScaledVector(p.step,j-(p.n-1)/2);
        const distance = d.subVectors(end,at).length();
        if (distance<.0001 || distance>range) continue;
        d.divideScalar(distance);
        const shot = { eft:true, coverHit:null };
        const t = cast(at,d,map,distance+.015,shot), h = shot.coverHit;
        if (!h || h.world || panes.get(h.instance)!==p || !Number.isFinite(t)) continue;
        const point = end.copy(at).addScaledVector(d,t).clone();
        if (pick(p,point) === j) found.push({ p, j, point, normal:h.normal || d.clone().negate() });
      }
    }
    for (const {p,j,point,normal} of found) if (remove(p,j))
      fx?.hit?.({ point, normal, mat:10, pane:true, speed:165, own:false });
    flush();
    return found.length;
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    vehicle.dispose();
    restoreWalk();
    restoreProxy?.();
    if (S.paneOverrides === overrides) delete S.paneOverrides;
    if (S.breakablePanes === panes) delete S.breakablePanes;
    for (const [e,h] of original) {
      if (w.sourceRows) {
        for (let k=0; k<e.n; k++) e.hidden[k] &= 1;
        if (!h && !e.hidden.includes(1)) e.hidden = null;
      } else e.hidden = h;
      dirty.add(e);
    }
    flush();
    panes.clear(); original.clear();
  }
  return { panes, vehicles:vehicle.vehicles, isPane, hit, blast, dispose };
}
