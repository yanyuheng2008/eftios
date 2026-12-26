// The movement pack and ballistic pack number their instances independently.
// Only dedicated pane blockers are linked. Frames and vehicle shells stay solid.
import { paneRows, paneChecks } from './paneRows.js';

const empty = new Uint16Array(0);
export function bindPaneMovement(map, panes) {
  const M = map.moveCover, S = map.shotCover, rows = paneRows[map.world?.mapKey];
  if (!rows || !M || !S || M === S || M.paneOverrides) return () => {};
  const linked = new Map();
  const words = w => new Uint32Array(w.f.buffer,w.f.byteOffset,w.f.length);
  const shot = words(S), move = words(M);
  let s = 0, m = 0, check = 0;
  for (let j = 0; j < rows.length; j += 2) {
    s += rows[j]; m += rows[j+1];
    if (m >= M.count || s >= S.count || M.ids[m*38+1] !== 18) return () => {};
    for (let i=0; i<13; i++) check = Math.imul(check,31) + shot[s*19+i] | 0;
    for (let i=0; i<13; i++) check = Math.imul(check,31) + move[m*19+i] | 0;
    const p = panes.get(s);
    if (!p || p.vehicle || p.n !== 1) continue;
    if (!linked.has(p)) linked.set(p, []);
    linked.get(p).push(m);
  }
  // Mixed cache generations must not open unrelated geometry.
  if ((check >>> 0) !== paneChecks[map.world.mapKey]) return () => {};
  const overrides = M.paneOverrides = Object.create(null);
  for (const [p, ids] of linked) p.updateMovement = () => {
    if (p.mask !== 1 || M.paneOverrides !== overrides) return;
    for (const i of ids) {
      const model = M.models[M.ids[i*38]];
      overrides[i] = { points:model.points, box:model.box, idx:empty };
    }
    M.moves = (M.moves || 0) + 1;
    map.vaultNarrow?.clear();
  };
  return () => {
    for (const p of linked.keys()) delete p.updateMovement;
    if (M.paneOverrides === overrides) {
      delete M.paneOverrides;
      M.moves = (M.moves || 0) + 1;
      map.vaultNarrow?.clear();
    }
  };
}
