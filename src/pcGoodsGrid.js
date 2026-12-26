// pcGoodsGrid.js - 商人页两边的物品格子 (货架 / 仓库 / 出售台)。和离线端 GridViewMagnifier 一样只给看得见的那几行建格子, 滚出去的拆掉。
// 每格 5–7 个节点 (原来照整个 trading_layout 预制体搭要 81 个), 位置、贴图、字号仍取自那个预制体。
import { iconNow, streamItemIcon, holdIdleIcons } from './itemicons.js';
import { isWished } from './wishlist.js';
export const CELL = 63;
const SPARE = 4;   // 上下各多建几行, 快速滑动时不露空
const SPREAD = 220;   // 换一批货时从左上角往下铺开, 共用这么多毫秒。离线端是一帧放一件 (0x2c33780), 一百件要 1.7 秒, 太久

// 从上往下、从左往右找第一个放得下的位置。同一种尺寸记住上次找到哪一行, 几百件也只要一两毫秒
export function pack(rows, columns = 10) {
  const taken = [], from = new Map(), out = [];
  const free = (x, y, w, h) => { for (let r = y; r < y + h; r++) { const row = taken[r]; if (row) for (let c = x; c < x + w; c++) if (row[c]) return false; } return true; };
  for (const { w: ow, h, ...row } of rows) {
    const w = Math.min(ow, columns), size = w + 'x' + h; let y = from.get(size) || 0, x = 0;
    search: for (;; y++) for (x = 0; x + w <= columns; x++) if (free(x, y, w, h)) break search;
    from.set(size, y);
    for (let r = y; r < y + h; r++) { const line = taken[r] ??= new Uint8Array(columns); line.fill(1, x, x + w); }
    out.push({ ...row, x, y, w, h });
  }
  return out;
}
export const rowsOf = cells => cells.reduce((n, c) => Math.max(n, c.y + c.h), 0);

const span = (cls, text) => { const e = document.createElement('span'); e.className = cls; if (text !== undefined) e.textContent = text; return e; };
// cells: [{id, item, x, y, w, h, price 文字, note 右上角小字, count 右下角数字, icon 价格前的分类图标 (换物时代替 ₽), title, dim 变淡, chosen}]
// kind: pc-offer 货架 / pc-owned 自己的。onPick(cell)
export function goodsGrid(host, key, columns, { kind, tile, minRows = 12, signal, onPick }) {
  const scroll = document.createElement('div'), grid = document.createElement('div');
  scroll.className = 'pc-grid-scroll pc-goods'; scroll.dataset.pcScroll = key; grid.className = 'pc-item-grid'; grid.style.width = columns * CELL + 'px'; grid.style.backgroundImage = 'url("' + tile + '")';
  scroll.append(grid); host.append(scroll);
  let cells = [], live = new Map(), top = -1, end = -1, spread = null;
  function build(c) {
    const e = document.createElement('div'); e.className = 'pc-node pc-action pc-item-source ' + kind + (isWished(c.item.id) ? ' wished' : '') + (c.dim ? ' pc-item-faint' : '') + (c.icon ? ' pc-barter' : '');
    e.style.cssText = 'left:' + c.x * CELL + 'px;top:' + c.y * CELL + 'px;width:' + c.w * CELL + 'px;height:' + c.h * CELL + 'px';
    e.dataset.item = c.item.id; e.dataset.cell = c.id; e.title = c.title; e.tabIndex = 0; e.setAttribute('role', 'button'); e.setAttribute('aria-label', c.title); e.setAttribute('aria-pressed', String(!!c.chosen));
    const art = span('pc-cell-art'), price = span('pc-cell-price'), cur = span('pc-cell-cur', c.icon ? '' : '₽'); if (c.icon) cur.style.backgroundImage = 'url("' + c.icon + '")'; price.append(cur, span('pc-cell-num', c.price)); if (c.note) price.append(span('pc-cell-note', c.note));
    e.append(art, price); if (c.count) e.append(span('pc-cell-count', c.count));
    const show = url => { const img = document.createElement('img'); img.src = url; img.alt = ''; img.draggable = false; art.replaceChildren(img); };
    const hit = iconNow(c.item); if (hit) { art.dataset.iconState = 'ready'; show(hit); } else art.append(span('pc-spinner small'));
    return { e, art: hit ? null : art, show };
  }
  function drop(id) { live.get(id)?.remove(); live.delete(id); }
  function update(force) {
    const view = scroll.clientHeight || 740, a = Math.max(0, Math.floor(scroll.scrollTop / CELL) - SPARE), b = Math.ceil((scroll.scrollTop + view) / CELL) + SPARE;
    if (!force && a === top && b === end) return; top = a; end = b;
    const want = new Map(); for (const c of cells) if (c.y < b && c.y + c.h > a) want.set(c.id, c);
    for (const id of [...live.keys()]) if (!want.has(id)) drop(id);
    const missing = [...want.values()].filter(c => !live.has(c.id)); if (!spread) return place(missing);
    // 铺开: 从左上角起每帧放一批; 中途滚动或又换了一批就重新算
    missing.sort((p, q) => p.y - q.y || p.x - q.x); const mine = spread, all = missing.length, start = performance.now(); holdIdleIcons(SPREAD + 100);
    const step = () => { if (spread !== mine || signal?.aborted) return; const due = Math.ceil(all * Math.min(1, (performance.now() - start + 16) / SPREAD)); place(missing.splice(0, due - (all - missing.length))); if (missing.length) requestAnimationFrame(step); else spread = null; }; step();
  }
  function place(list) {
    const add = document.createDocumentFragment(), wait = [];
    for (const c of list) if (!live.has(c.id)) { const r = build(c); live.set(c.id, r.e); add.append(r.e); if (r.art) wait.push([r, c]); }
    grid.append(add);
    for (const [r, c] of wait) streamItemIcon(r.art, c.item, r.show, { signal });   // 要先进页面: 图标队列靠它在不在画面里排先后
  }
  const hit = t => { const e = t.closest?.('.pc-item-source'); return e && grid.contains(e) ? cells.find(c => c.id === e.dataset.cell) : null; };
  scroll.addEventListener('scroll', () => { holdIdleIcons(); if (spread) { spread = null; update(true); } else update(); }, { passive: true });
  grid.addEventListener('click', e => { const c = hit(e.target); if (c) onPick(c); });
  grid.addEventListener('keydown', e => { if (e.key !== 'Enter' && e.key !== ' ') return; const c = hit(e.target); if (c) { e.preventDefault(); e.stopPropagation(); onPick(c); } });
  return {
    el: scroll,
    // 换一批货: 没变的格子留着。fresh = 换了商人或筛选: 回到顶上, 从左上角铺开
    set(next, rows = 0, fresh = false) {
      const old = new Map(cells.map(c => [c.id, c])); cells = next;
      for (const c of next) { const o = old.get(c.id); if (o && (o.x !== c.x || o.y !== c.y || o.w !== c.w || o.item !== c.item || o.price !== c.price || o.count !== c.count || o.dim !== c.dim || o.title !== c.title)) drop(c.id); }
      grid.style.height = Math.max(minRows, rows, rowsOf(next)) * CELL + 'px'; if (fresh) { scroll.scrollTop = 0; for (const id of [...live.keys()]) drop(id); } spread = fresh && !document.hidden ? {} : null; update(true); this.mark();
    },
    // 只改选中的样子
    mark(chosen) { if (chosen) for (const c of cells) c.chosen = chosen(c); for (const c of cells) { const e = live.get(c.id); if (e) { const on = String(!!c.chosen); if (e.getAttribute('aria-pressed') !== on) e.setAttribute('aria-pressed', on); e.classList.toggle('wished', isWished(c.item.id)); } } },
    reset() { spread = null; for (const id of [...live.keys()]) drop(id); top = end = -1; }
  };
}
