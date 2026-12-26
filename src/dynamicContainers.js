// Only scene-owned removable containers participate. The stock draw belongs to
// pcloot.js, and an empty roll in a container that did spawn is still searchable.
import { containerIndex } from './dynamicContainerIndex.js';

const active = new WeakMap();
const HIDE = 4; // 1: scripted WorldRows, 2: glass
function lootStamp(list) {
  let h = 0;
  for (const c of list) {
    const key = c.id + '|' + c.tpl + ';';
    for (let i = 0; i < key.length; i++) h = (Math.imul(h, 31) + key.charCodeAt(i)) | 0;
  }
  return h >>> 0;
}

// Check the instance identity AND original transform. Other map systems can
// move unrelated objects, so don't compare the entire mutable collision pack.
function matchesCover(w, data, j) {
  if (!w?.move || !w.matrixOf || w.count !== data.counts[j] || w.f?.length !== w.count * 19) return false;
  const u = new Uint32Array(w.f.buffer, w.f.byteOffset, w.f.length);
  let h = 0;
  for (const row of data.rows) {
    for (const i of row[j + 2]) {
      if (i >= w.count) return false;
      const end = i * 19 + 13;
      for (let p = end - 13; p < end; p++) h = (Math.imul(h, 31) + u[p]) | 0;
    }
  }
  return (h >>> 0) === data.stamps[j];
}

export function restoreDynamicContainers(m) {
  const state = active.get(m);
  if (!state) return;
  active.delete(m);
  for (const [w, i, matrix] of state.moved) w.move(i, matrix);
  const touched = new Set();
  for (const [e, k] of state.masked) {
    e.hidden[k] &= ~HIDE;
    touched.add(e);
  }
  if (touched.size) state.world.rowsChanged(touched);
}

export function applyDynamicContainers(m, stock) {
  restoreDynamicContainers(m);
  const hidden = new Set(), world = m.world;
  const data = containerIndex[world?.mapKey];
  if (!stock || !data || !world.rowsChanged || world.containerHash !== data.hash ||
      world.containerRows !== data.size || stock.length !== m.loot.containers.length ||
      lootStamp(m.loot.containers) !== data.loot || !matchesCover(m.moveCover, data, 0) ||
      !matchesCover(m.shotCover, data, 1)) return hidden;

  // Validate the whole map before changing anything. Streets has coincident
  // Detail rows merged by MeshWorld. A single stocked owner keeps the part.
  const parts = new Map();
  for (const [i, pairs] of data.rows) {
    if (i >= stock.length) return new Set();
    if (!stock[i]) hidden.add(i);
    for (let p = 0; p < pairs.length; p += 2) {
      const e = world.meshes[pairs[p]], k = pairs[p + 1];
      if (!e?.ok || !e.bounds || k >= e.n || world.geo?.get(e.id)?.fims) return new Set();
      if (!parts.has(e)) parts.set(e, new Map());
      const slots = parts.get(e);
      slots.set(k, !!stock[i] || !!slots.get(k));
    }
  }
  if (!hidden.size) return hidden;

  const moved = [], masked = [], touched = new Set();
  active.set(m, { world, moved, masked });
  function remove(w, indices) {
    for (const i of indices) {
      const matrix = w.matrixOf(i), below = matrix.slice();
      moved.push([w, i, matrix]);
      below[10] -= 10000; // ShotWorld.move also updates spatial queries and worker copies.
      w.move(i, below);
    }
  }
  try {
    for (const [i, , body, shot] of data.rows) {
      if (!hidden.has(i)) continue;
      remove(m.moveCover, body);
      remove(m.shotCover, shot);
    }
    for (const [e, slots] of parts) for (const [k, keep] of slots) {
      if (keep) continue;
      e.hidden ??= new Uint8Array(e.n);
      e.hidden[k] |= HIDE;
      masked.push([e, k]);
      touched.add(e);
    }
    if (touched.size) world.rowsChanged(touched);
  } catch (err) {
    restoreDynamicContainers(m);
    console.warn('动态容器复位', err);
    hidden.clear();
  }
  return hidden;
}
