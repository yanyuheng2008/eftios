// Loot is decided once with the loadout, never in an AI tick or by opening a corpse.
import { ITEMS, makeItem } from './items.js';
import { containerGrid, pocketGrid } from './inventory.js';
import { CARGO_KEYS, CARGO_RATES, SCAV_BAGS } from './botCargoData.js';

const preferred = new WeakMap();
export const cargoSlot = item => preferred.get(item);
function draw(list, weight) {
  let a = 0, b = list.length / 2;
  while (a < b) {
    const i = (a + b) >>> 1;
    if (weight < list[i * 2 + 1]) b = i;
    else a = i + 1;
  }
  return list[a * 2];
}
function available(key) { return !!ITEMS[key] && !ITEMS[key].quest; }

// mobs.items is a set of individual frequencies, NOT a weighted choice of one item.
// The fixed boss-specific rolls are reserved at build time even when they miss.
export function makeCargo(role, slots = {}, rng = Math.random) {
  const out = [], rates = CARGO_RATES[role];
  if (rates) {
    for (let i = 0; i < rates.length; i += 2) {
      if (rng() >= rates[i + 1] / 10000) continue;
      const key = CARGO_KEYS[rates[i]];
      if (available(key)) out.push(makeItem(key));
    }
    return out;
  }
  const bags = SCAV_BAGS[role];
  if (!bags) return out;
  for (const slot in bags) {
    // Never fabricate a backpack, tactical vest or a secure container.
    const pack = slot === 'pockets' ? pocketGrid('scav') :
      slots[slot] && containerGrid({id: slots[slot].id}, false);
    if (!pack) continue;
    const [counts, pool, total] = bags[slot];
    const n = draw(counts, rng() * counts[counts.length - 1]);
    for (let j = 0; j < n; j++) {
      const key = CARGO_KEYS[draw(pool, rng() * total)];
      if (!available(key)) continue;
      const item = makeItem(key);
      if (pack.add(item)) preferred.set(item, slot);
    }
    for (const {item} of pack.items) out.push(item);
  }
  return out;
}
