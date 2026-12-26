// wishlist.js - 愿望单: 标记想要的物品。市场里单独一页看报价, 仓库 / 商人 / 战局里这些东西的格子带记号 (离线端 WishlistGlow / WishlistIcon)。
// 存档 profile.wish = [物品 key…], 空的就不存。main.js 用 bindWish 告诉这里存档在哪、怎么存。
import { ITEMS } from './items.js';
let profile = () => null, changed = () => {}, from = null, set = new Set();
export function bindWish(get, save) { profile = get; changed = save; }
export const wishFrom = list => { const a = Array.isArray(list) ? [...new Set(list)].filter(k => ITEMS[k]) : []; return a.length ? a : undefined; };
function current() { const a = profile()?.wish; if (a !== from) { from = a; set = new Set(a); } return set; }   // 每次改都换新数组, 换存档也认得出
export const isWished = key => current().has(key);
export const wishes = () => [...current()];
export function toggleWish(key) {
  const p = profile(); if (!p || !ITEMS[key]) return false; const on = !isWished(key), a = p.wish || [];
  p.wish = on ? [...a, key] : a.filter(k => k !== key); if (!p.wish.length) delete p.wish; changed(); return on;
}
export const wishLabel = key => isWished(key) ? '从愿望单中移除' : '添加到愿望单';
