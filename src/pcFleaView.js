// pcFleaView.js - 跳蚤市场界面 (商人页顶部「跳蚤市场」页签)。规则全在 flea.js, 这里只管画和点。
// 尺寸、颜色、图标照离线端 Ragfair Screen / OfferViewList / RagfairOffer / AddOfferWindow (tools/export_pc_flea_ui.py, 节点树在 analysis/flea/pc-ui/layout.json): 左栏 504, 各列 45 / 170 / 伸缩 / 170 / 170 / 190, 挂单窗 1200×970。
// 报价有七八千条: 列表滚到哪建到哪。没做的: 续期、优先展示。
import { ITEMS } from './items.js';
import { toast, fmt } from './ui.js';
import { askAmount, askConfirm } from './splitDialog.js';
import { streamItemIcon, iconNow } from './itemicons.js';
import { itemTint } from './itemColors.js';
import { goodsGrid } from './pcGoodsGrid.js';
import { replenishment, restockText } from './traderStock.js';
import { offerItem, needs } from './trading.js';
import { TRADER_PORTRAITS } from './traderPortraits.js';
import * as F from './flea.js';
import { isWished, toggleWish, wishes } from './wishlist.js';
import { fleaPrices } from './fleaPrices.js';

const TRADERS = new URL('../assets/frontend/traders/', import.meta.url);
const h = (tag, cls = '', text) => { const e = document.createElement(tag); e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const act = (e, cmd, run, label) => { if (e.tagName === 'BUTTON') e.type = 'button'; e.dataset.pcCommand = cmd; if (label) e.setAttribute('aria-label', label); e.onclick = run; return e; };
const btn = (cls, text, cmd, run) => act(h('button', cls, text), cmd, run);
const ROOT_ICON = { '5b5f78dc86f77409407a7f8e': 5620, '5b5f71a686f77447ed5636ab': 5020, '5b47574386f77428ca22b346': 5428, '5b47574386f77428ca22b33f': 5728, '5b47574386f77428ca22b344': 4774, '5b47574386f77428ca22b340': 5597, '5b47574386f77428ca22b33e': 5795, '5b47574386f77428ca22b342': 5586 };   // 分类图标和商人货架同一套
const BATCH = 24, short = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'm' : n >= 1e5 ? Math.round(n / 1000) + 'k' : fmt(n);

// ctx: { profile, save, signal, tile 格子底图, openInfo(item) }
export function createFlea(ctx) {
  const { profile: p, save, signal, market } = ctx, root = h('div', 'fl-root'), items = new Map(); let ready = false, page = 'browse', cat = null, sel = null, query = '', win = null;
  const open = new Set(), sort = { by: 'price', dir: 1 }, hide = { trader: false, barter: false, worn: false };
  const tabs = h('div', 'fl-tabs'), opts = h('div', 'fl-opts'), top = h('div', 'fl-top'), body = h('div', 'fl-body'), cats = h('div', 'fl-cats'), offers = h('div', 'fl-offers'), head = h('div', 'fl-head'), list = h('div', 'fl-list'), tree = h('div', 'fl-tree');
  list.dataset.pcScroll = 'flea-list'; tree.dataset.pcScroll = 'flea-tree';
  const search = h('label', 'fl-search'), box = h('input'); box.type = 'search'; box.placeholder = '输入物品名称'; box.setAttribute('aria-label', '搜索物品'); search.append(box); let typing = 0; box.oninput = () => { clearTimeout(typing); typing = setTimeout(() => { query = box.value.trim().toLowerCase(); drawTree(); drawList(); }, 150); };
  cats.append(search, tree); offers.append(head, list); body.append(cats, offers); root.append(tabs, opts, top, body);
  const busy = h('p', 'fl-empty', '正在加载…'); list.append(busy);

  // ---------- 数据 ----------
  const itemOf = o => { let it = items.get(o.id); if (!it) items.set(o.id, it = o.kind === 'trader' ? offerItem(o, 1) : o.kind === 'remote' ? o.item : F.offerSample(o)); return it; };
  const nameOf = o => { const d = ITEMS[o.key]; return d.name + (o.tree && !Object.keys(o.tree).length ? '（裸枪身）' : '') + (o.count > 1 && o.kind === 'trader' ? ' ×' + o.count : ''); };
  const worth = o => o.barter ? o.barter.reduce((s, [k, n]) => s + (ITEMS[k.split('|')[0]]?.price || 0) * n, 0) : o.pack ? o.price / o.left : o.price;
  const pass = o => !(hide.trader && o.kind === 'trader' || hide.barter && o.barter || hide.worn && o.dur != null);
  let supplyAt=Infinity;
  const rebuild = () => {
    cat = F.catalog(p, market?.offers, market?.stock);
    supplyAt=Math.min(...Object.keys(p.career?.dealers||{}).filter(id=>id!=='fence').map(id=>replenishment(p,id)));
  };
  const pathOf = id => { const out = [], C = F.fleaData()?.cats; while (id && C?.[id]) { out.unshift(C[id][0]); id = C[id][1]; } return out.join(' > '); };
  function within(id) { const C = F.fleaData().cats; return key => { let c = F.categoryId(key); while (c) { if (c === id) return true; c = C[c]?.[1]; } return false; }; }

  // ---------- 顶栏 ----------
  function drawTop() {
    const s = p.flea, n = (s?.offers.length || 0) + (market?.reserved ?? s?.reserved ?? 0), max = ready ? F.maxOffers(p) : 0, isOpen = ready && F.isOpen(p);
    tabs.replaceChildren(...[['browse', '浏览'], ['wish', '愿望单'], ['mine', '我的报价']].map(([k, t]) => { const b = btn('fl-tab', t, 'flea-' + k, () => { if (page !== k) { page = k; sel = null; draw(); } }); b.setAttribute('aria-pressed', String(page === k)); if (k === 'mine') b.append(h('i', '', n + '/' + max)); if (k === 'wish') b.append(h('i', '', wishes().length)); return b; }));
    opts.replaceChildren(...(page !== 'mine' ? [['trader', '去除商人报价单'], ['barter', '去除交换品报价单'], ['worn', '只看全新的']] : []).map(([k, t]) => { const b = btn('fl-check', t, 'flea-hide-' + k, () => { hide[k] = !hide[k]; drawTop(); drawTree(); drawList(); }); b.setAttribute('role', 'checkbox'); b.setAttribute('aria-checked', String(hide[k])); return b; }));
    const add = btn('fl-btn', '+ 新报价单', 'flea-add', () => isOpen ? openAdd() : toast(ready ? lockText() : '正在加载…')); if (!isOpen || n >= max) add.setAttribute('aria-disabled', 'true'); if (isOpen && n >= max) add.onclick = () => toast('已达最大报价数量');
    if (!market && !p._sdcOwner) { add.textContent = '+ 模拟报价单'; add.title = '游客市场仅在本机模拟，不与玩家交易'; }
    const rep = h('span', 'fl-rep', (Math.abs(s?.rating || 0) < .005 ? 0 : s.rating).toFixed(2)); rep.title = '跳蚤市场信誉：卖出越多越高，能同时挂的报价单也越多'; top.replaceChildren(add, rep, h('span', 'fl-money', fmt(p.money)));
  }
  const lockText = () => `发起交易单，查询和购买其他玩家商品的功能将在 ${F.fleaData().cfg.minUserLevel} 级解锁。`;

  // ---------- 左栏分类 ----------
  function drawTree() {
    if (!cat || page === 'mine') return; const at = tree.scrollTop, C = F.fleaData().cats, count = new Map(), leaf = new Map(), found = []; let all = 0; const wishing = page === 'wish';
    if (wishing) for (const key of wishes()) if (!query || (ITEMS[key].name + ' ' + (ITEMS[key].short || '')).toLowerCase().includes(query)) { const n = (cat.get(key) || []).reduce((s, o) => s + pass(o), 0); found.push([key, n]); all += n; }
    if (!wishing) for (const [key, rows] of cat) {
      const n = rows.reduce((s, o) => s + pass(o), 0); if (!n) continue; const id = F.categoryId(key); all += n; if (!id) continue; let c = id; while (c) { count.set(c, (count.get(c) || 0) + n); c = C[c]?.[1]; }
      if (leaf.has(id)) leaf.get(id).push([key, n]); else leaf.set(id, [[key, n]]); if (query && (ITEMS[key].name + ' ' + (ITEMS[key].short || '')).toLowerCase().includes(query)) found.push([key, n]);
    }
    const out = [], byName = (a, b) => ITEMS[a[0]].name.localeCompare(ITEMS[b[0]].name, 'zh-CN');
    const line = (depth, name, n, on, cmd, run, icon, mark) => { const b = btn('fl-cat', '', cmd, run); b.style.paddingLeft = 12 + depth * 18 + 'px'; b.setAttribute('aria-pressed', String(on)); b.append(h('u', mark ? 'fl-' + mark : '')); const i = h('b'); if (icon) i.style.backgroundImage = `url("${icon}")`; b.append(i, h('span', '', name), h('em', '', '(' + n + ')')); out.push(b); return b; };
    const item = (depth, [key, n]) => { const lv = F.itemLevel(key), b = line(depth, ITEMS[key].name, n, sel?.key === key, 'flea-item', () => { sel = { key }; drawTree(); drawList(); }); b.dataset.item = key; if (lv) b.append(h('s', '', lv + ' 级')); if (wishing || isWished(key)) b.append(star(key, 'var')); };
    if (wishing) { found.sort(byName); line(0, '全部愿望单', all, !sel, 'flea-all', () => { sel = null; drawTree(); drawList(); }); for (const f of found) item(0, f); if (!found.length) out.push(h('p', 'fl-empty', '愿望单是空的。在市场、商人、仓库或战局里点「添加到愿望单」，东西就会出现在这里。')); }
    else if (query) { found.sort(byName); for (const f of found.slice(0, 200)) item(0, f); if (!found.length) out.push(h('p', 'fl-empty', '找不到匹配请求')); }
    else {
      line(0, '全部报价', all, !sel, 'flea-all', () => { sel = null; drawTree(); drawList(); });
      const walk = (parent, depth) => { for (const [id, c] of Object.entries(C).filter(([id, c]) => (c[1] || '') === parent && count.get(id)).sort((a, b) => a[1][2] - b[1][2])) {
        const on = open.has(id), b = line(depth, c[0], count.get(id), sel?.cat === id, 'flea-cat', () => { if (sel?.cat === id && on) open.delete(id); else open.add(id); sel = { cat: id }; drawTree(); drawList(); }, depth ? '' : new URL('pc-ui/sprites/resources.assets_' + (ROOT_ICON[id] || 5795) + '.png', TRADERS).href, on ? 'up' : 'down'); b.dataset.cat = id;
        if (on) { walk(id, depth + 1); for (const f of (leaf.get(id) || []).sort(byName)) item(depth + 1, f); }
      } }; walk('', 0);
    }
    tree.replaceChildren(...out); tree.scrollTop = at;
  }

  // 星标: 左栏的星标在按钮里面, 用普通标签; 点它不触发外面那个按钮
  function star(key, tag = 'button') { const on = isWished(key), e = h(tag, 'fl-star'), t = on ? '从愿望单中移除' : '添加到愿望单'; act(e, 'flea-star', ev => { ev.stopPropagation(); const now = toggleWish(key); toast(now ? '已添加到愿望单' : '已从愿望单中移除'); wish(); }, t); e.title = t; e.setAttribute('role', 'button'); e.setAttribute('aria-pressed', String(on)); return e; }
  // 愿望单变了: 顶上的数、左栏、星标跟着变; 在愿望单页里移除的, 报价也收走。浏览页的列表不重排, 滚到哪还在哪
  function wish() { if (!ready) return; if (page === 'wish' && sel?.key && !isWished(sel.key)) sel = null; drawTop(); drawTree(); if (page === 'wish') return drawList(); for (const e of list.querySelectorAll('.fl-row[data-offer]')) e.querySelector('.fl-star')?.replaceWith(star(e.dataset.item)); }

  // ---------- 右边列表 ----------
  let feed = null; list.addEventListener('scroll', () => feed?.(), { passive: true });
  function drawHead() {
    head.replaceChildren(...[['', ''], ['who', page === 'mine' ? '状态' : '商人（按评价）'], ['name', '报价'], ['price', '价格'], ['', page === 'mine' ? '行情' : '到期时间'], ['', '']].map(([k, t]) => { const c = k && page !== 'mine' ? btn('fl-col', t, 'flea-sort-' + k, () => { if (sort.by === k) sort.dir *= -1; else { sort.by = k; sort.dir = 1; } drawHead(); drawList(); }) : h('span', 'fl-col', t); if (k && sort.by === k && page !== 'mine') c.append(h('u', sort.dir > 0 ? 'fl-up' : 'fl-down')); return c; }));
  }
  function icon(it, id) { const e = h('div', 'fl-art pc-item-source'); e.dataset.cell = 'flea:' + id; e.style.backgroundColor = itemTint(ITEMS[it.id]); e.title = '查看详情'; e.onclick = () => ctx.openInfo(it); const show = url => { const i = h('img'); i.src = url; i.alt = ''; i.draggable = false; e.querySelector('img,.pc-spinner')?.remove(); e.prepend(i); }, hit = iconNow(it); if (hit) show(hit); else { e.append(h('span', 'pc-spinner small')); streamItemIcon(e, it, show, { signal }); } return e; }
  const price = (n, note) => { const c = h('div', 'fl-price'); c.append(h('strong', '', fmt(n)), h('small', '', note)); return c; };
  function countdown(el) {
    const seconds = Math.max(0, Math.ceil((Number(el.dataset.until) - market.now()) / 1000));
    const two = x => String(x).padStart(2, '0');
    el.textContent = seconds ? two(Math.floor(seconds / 3600)) + ':' + two(Math.floor(seconds / 60) % 60) + ':' + two(seconds % 60) : '已到期';
    if (!seconds) { const button = el.closest('.fl-row')?.querySelector('.fl-go button'); if (button) button.disabled = true; }
  }
  function timed(el, o) {
    if (o.kind==='trader' && o.restockAt){el.dataset.resupply=String(o.restockAt);el.textContent='补货 '+restockText(o.restockAt);}
    else if (o.expires && market) { el.dataset.until = o.expires; countdown(el); }
    return el;
  }
  function row(o) {
    const e = h('article', 'fl-row'), d = ITEMS[o.key], it = itemOf(o), trader = o.kind === 'trader'; e.dataset.offer = o.id; e.dataset.kind = o.kind; e.dataset.item = o.key;
    const who = h('div', 'fl-who'); if (trader) { const f = TRADER_PORTRAITS[o.trader]?.file, i = h('img'); i.src = new URL(f || 'ui/default_avatar.png', TRADERS).href; i.alt = ''; who.append(i, h('span', '', o.seller)); } else who.append(h('span', '', o.seller), h('small', '', (o.kind === 'remote' ? '玩家 · ' : '') + o.rating.toFixed(2)));
    const what = h('div', 'fl-what'), text = h('div'), left = trader ? '限购剩余：'+fmt(o.left)+' 份'+(o.count>1?' · 每份 '+o.count+' 件':'') : o.left === Infinity ? '' : '数量：' + fmt(o.left); text.append(h('strong', '', nameOf(o)), h('span', '', [left, d.dur ? '耐久 ' + (o.dur ?? d.dur) + '/' + d.dur : ''].filter(Boolean).join('　')), h('small', '', F.fleaData() ? pathOf(F.categoryId(o.key)) : '')); what.append(icon(it, o.id), text, star(o.key));
    let cost; if (o.barter) { cost = h('div', 'fl-price fl-barter'); cost.append(h('span', '', o.barter.map(([k, n]) => (ITEMS[k.split('|')[0]].short || ITEMS[k.split('|')[0]].name) + ' ×' + n).join('、')), h('small', '', '（大约 ₽ ' + short(worth(o)) + '）')); cost.title = o.barter.map(([k, n]) => ITEMS[k.split('|')[0]].name + ' ×' + n).join('、'); } else cost = price(o.price, o.pack ? '每包（' + o.left + ' 件物品）' : '每件物品');
    const end = h('div', 'fl-end', trader ? '长期有效' : '本局结束后'), go = h('div', 'fl-go'), b = btn('fl-btn', trader&&!o.left?'已售罄':o.locked ? o.locked + ' 级解锁' : '购买', 'flea-buy', () => purchase(o)); if(trader&&!o.left)b.disabled=true; if (o.locked||trader&&!o.left) b.setAttribute('aria-disabled', 'true'); go.append(b);
    e.append(h('div', o.barter ? 'fl-kind fl-swap' : 'fl-kind'), who, what, cost, timed(end, o), go); return e;
  }
  let scrollTarget = 0;
  function fill(rows, make, tail) { let i = 0; list.replaceChildren(); list.scrollTop = 0; feed = () => { while (i < rows.length && Math.max(scrollTarget, list.scrollTop) + list.clientHeight * 2 > list.scrollHeight - 200) { const f = document.createDocumentFragment(); for (const end = Math.min(rows.length, i + BATCH); i < end; i++) f.append(make(rows[i])); list.append(f); if (!list.clientHeight) break; } if (i >= rows.length && tail) { list.append(tail); tail = null; } }; feed(); }
  function drawList() {
    if (ctx.buildQuote) return ctx.buildQuote(sort);
    drawHead(); if (!cat) return; items.clear(); if (page === 'mine') return drawMine();
     const hit = sel?.key ? k => k === sel.key : sel?.cat ? within(sel.cat) : () => true, rows = []; for (const [k, v] of cat) if (hit(k) && (!query || (ITEMS[k].name + ' ' + (ITEMS[k].short || '')).toLowerCase().includes(query)) && (page !== 'wish' || isWished(k))) for (const o of v) if (pass(o)) rows.push(o);
    const val = sort.by === 'price' ? worth : sort.by === 'who' ? o => o.kind === 'trader' ? 1e6 : o.rating : null; rows.sort((a, b) => sort.dir * (val ? val(a) - val(b) : ITEMS[a.key].name.localeCompare(ITEMS[b.key].name, 'zh-CN')) || worth(a) - worth(b));
    fill(rows, row); if (!rows.length) list.append(h('p', 'fl-empty', page !== 'wish' ? '找不到匹配请求' : wishes().length ? '愿望单里的东西现在没人卖。' : '愿望单是空的')); if (!F.isOpen(p)) list.prepend(h('p', 'fl-note', lockText() + '现在只能看到商人的报价单。'));
  }
  function drawMine() {
    const s = p.flea, rows = [...(market?.mine || []), ...(s?.offers || [])], log = h('section', 'fl-log');
    if (s?.log.length) { log.append(h('h3', '', '最近卖出')); for (const l of s.log) log.append(h('p', '', `${ITEMS[l.key]?.name || '物品'} ×${l.n}　+₽ ${fmt(l.sum)}`)); }
    fill(rows, o => {
      const remote = o.kind === 'remote', e = h('article', 'fl-row'), it = remote ? o.item : o.grid.items[0].item, left = F.leftOf(o), d = ITEMS[o.key]; e.dataset.mine = o.id; e.dataset.item = o.key; e.dataset.kind = remote ? 'remote' : 'local'; items.set('mine' + o.id, it);
      const what = h('div', 'fl-what'), text = h('div'), who = h('div', 'fl-who'), age = remote ? 0 : s.round - o.round; who.append(h('span', '', remote ? '玩家挂单' : age ? '已挂 ' + age + ' 局' : '刚挂上')); text.append(h('strong', '', d.name), h('span', '', '还剩 ' + left + ' / ' + o.count + (o.sold ? '，已卖出 ' + o.sold : '')), h('small', '', remote ? o.seller : '打完一局看结果')); what.append(icon(it, 'mine' + o.id), text);
      const go = h('div', 'fl-go'); go.append(btn('fl-btn', '移除', 'flea-remove', () => takeDown(o))); e.append(h('div', 'fl-kind'), who, what, price(o.price, o.pack ? '每包（' + o.count + ' 件物品）' : '每件物品'), timed(h('div', 'fl-end', remote ? '出售中' : F.outlook(o.price / Math.max(1, o.market * (o.pack ? o.count : 1)))), o), go); return e;
    }, log);
    if (!rows.length) list.prepend(h('p', 'fl-empty', F.isOpen(p) ? '你还没有报价单。点右上角「+ 新报价单」，把仓库里的东西挂出去卖。' : lockText()));
  }
  function draw() { root.dataset.page = page; drawTop(); drawTree(); drawList(); }

  // ---------- 买 / 撤 ----------
  let dealing = false;
  const once = async run => {
    if (dealing) return;
    dealing = true;
    try { await run(); } catch (err) { if (!signal.aborted) toast(err.message); }
    finally { dealing = false; }
  };
  async function confirmTrade(run) {
    const surface = root.closest('#overlay') || root, wasInert = surface.inert;
    surface.inert = true;
    try { return await run(); } finally { surface.inert = wasInert; }
  }
  const purchase = o => once(async () => {
    if (o.kind==='trader'&&!o.left) return toast('已售罄，请等待补货');
    if (o.locked) return toast('这件物品要 ' + o.locked + ' 级才能交易'); if (!F.fleaData()) return;
    if (o.barter && needs(p, o).some(r => r.have < r.need)) return toast('仓库里没有足够的交换物品'); if (!o.barter && p.money < o.price) return toast('你没有足够的金钱完成这笔交易');
    if ((o.kind === 'remote' || o.kind === 'stock') && !market.member(p)) return toast('请登录账号再交易。');
    if (o.kind === 'remote' && o.pack) {
      if (!await askConfirm(`你确定要花 ₽ ${fmt(o.price)} 购买 ${ITEMS[o.key].name} ×${fmt(o.left)}（整包）吗？`, { title: '物品购买' }) || signal.aborted) return;
      return buyRemote(o, o.left);
    }
    const max = Math.min(o.left, o.max || 9999, o.barter ? Math.min(...needs(p, o).map(r => Math.floor(r.have / r.need))) : Math.floor(p.money / o.price)), name = ITEMS[o.key].name, d = ITEMS[o.key]; let n = 1;
    if (max > 1) n = await askAmount({ title: '购买数量', max, value: d.cat === 'ammo' ? Math.min(max, d.stack) : 1, note: o.barter ? null : k => '合计 ₽ ' + fmt(o.price * k) });
    else if (!await askConfirm(o.barter ? `你确定要用 ${o.barter.map(([k, c]) => ITEMS[k.split('|')[0]].name + ' ×' + c).join('、')} 换 ${name} 吗？` : `你确定你要花 ₽ ${fmt(o.price)} 购买 ${name} (1) 吗？`, { title: '物品购买' })) return;
     if (!n || signal.aborted) return;
    if (o.kind === 'remote' || o.kind === 'stock') return buyRemote(o, n);
    if (o.kind === 'player' && market && !market.offline) return toast('市场已联网，请重新确认报价。');
    const r = F.buy(p, o, n); if (!r.ok) { rebuild(); draw(); return toast(r.error); } save(); toast(`你已经购买了 ${name}${n > 1 ? ' ×' + n : ''}。请检查你的仓库！`);
    // The feed may have replaced catalog objects while the confirmation dialog was open.
    refresh();
  });
  async function buyRemote(o, n) {
    const result = await confirmTrade(() => market.buy(o, n));
    if (signal.aborted) return;
    toast(result.inMail ? '购买成功，仓库放不下的物品已发到消息。' : `你已经购买了 ${ITEMS[o.key].name} ×${n}。请检查你的仓库！`);
    refresh();
  }
  const takeDown = o => once(async () => {
    if (!await askConfirm('你确定要移除你的报价吗？手续费不退，市场信誉会降一点，物品会发到「消息」里。', { title: '移除报价' }) || signal.aborted) return;
    if (o.kind === 'remote') await confirmTrade(() => market.cancel(o));
    else {
      const r = F.removeOffer(p, o.id);
      if (!r.ok) return toast(r.error);
      save();
    }
    if (!signal.aborted) { toast('报价已移除，物品随 Ragman 的来信退回，到「消息」里收取。'); drawTop(); drawList(); }
  });

  // ---------- 新报价单 ----------
  function openAdd() {
    const shared = market && !market.offline;
    if (shared && !market.member(p)) return toast('请登录账号再挂单。');
    if (shared && !market.available) return toast('正在同步市场，请稍后再试。');
    closeAdd(); const stop = new AbortController(), shade = h('div', 'fl-shade'), w = h('section', 'fl-win'), cap = h('header', 'fl-cap', '新报价单'), left = h('div', 'fl-stash'), right = h('div', 'fl-form'); w.setAttribute('role', 'dialog'); w.setAttribute('aria-label', '新报价单');
    let chosen = [], ask = 0, pack = false, auto = true; cap.append(btn('fl-x', '', 'flea-close', closeAdd)); cap.lastChild.setAttribute('aria-label', '关闭');
    const autoBtn = btn('fl-check', '自动选择同类物品', 'flea-auto', () => { auto = !auto; autoBtn.setAttribute('aria-checked', String(auto)); }); autoBtn.setAttribute('role', 'checkbox'); autoBtn.setAttribute('aria-checked', 'true');
    const bar = h('div', 'fl-bar'), gridHost = h('div', 'fl-grid'); bar.append(h('span', '', '点仓库里的东西放进报价单'), autoBtn); left.append(bar, gridHost); w.append(cap, left, right); shade.append(w); root.append(shade); win = { el: shade, stop };
    const cells = () => p.stash.items.map(e => { const [cw, ch] = p.stash.dims(e), d = ITEMS[e.item.id], why = F.whyNot(p, e.item), m = why ? 0 : F.marketOf(e.item); return { id: 'own' + e.item.uid, item: e.item, x: e.x, y: e.y, w: cw, h: ch, price: why ? '—' : cw < 2 ? short(m) : fmt(m), note: cw > 1 ? d.short : '', count: e.item.count > 1 ? fmt(e.item.count) : '', title: d.name + (why ? ' · ' + why : ' · 市价约 ₽ ' + fmt(m)), dim: !!why, why, chosen: chosen.includes(e.item) }; });
    const g = goodsGrid(gridHost, 'flea-stash', p.stash.w, { kind: 'pc-owned', tile: ctx.tile, signal: stop.signal, onPick(c) {
      if (c.dim) return toast(c.why); const same = chosen[0]?.id === c.item.id;
      if (chosen.includes(c.item)) chosen = chosen.filter(x => x !== c.item); else if (same) chosen.push(c.item); else { chosen = auto ? F.similar(p, c.item) : [c.item]; ask = Math.max(1, Math.round(F.quote(p, chosen, 1, false).market)); pack = false; }
      g.mark(x => chosen.includes(x.item)); form();
    } }); g.set(cells(), p.stash.h, false);
    function form() {
      right.replaceChildren(); if (!chosen.length) { right.append(h('p', 'fl-empty', '未选择物品')); return; }
      const it = chosen[0], d = ITEMS[it.id], rows = (cat.get(it.id) || []).filter(o => !o.barter && !o.tree).map(o => o.pack ? o.price / o.left : o.price), pv = h('div', 'fl-preview'), q0 = F.quote(p, chosen, ask, false), many = q0.count > 1;
      const art = icon(it, 'pick'), info = h('div', 'fl-prices'); items.set('pick', it); art.classList.add('fl-big'); pv.append(h('strong', '', d.name), h('em', '', 'x' + fmt(q0.count)), art, info);
       const lo = Math.min(...rows), hi = Math.max(...rows), mid = rows.reduce((s, x) => s + x, 0) / rows.length, live = F.marketQuote(it.id);
       const prices = live.usable && (live.referenceOnly || live.via === 'cache') ?
          [['市价', live.price], ...(rows.length ? [['最低价', lo], ['最高价', hi]] : [])] : live.usable ? [['最低价', live.price], ...(live.avg24hPrice ? [['24h均价', live.avg24hPrice]] : [])] : rows.length ? [['最低价', lo], ['平均估价', mid], ['最高价', hi]] : [['市价', q0.market]];
       info.append(...prices.map(([t, v]) => { const s = h('p', '', t + '　'); s.append(h('b', '', '₽ ' + fmt(v))); return s; }));
      const want = h('div', 'fl-want'), unit = h('small'), field = h('label', 'fl-field'), input = h('input'); input.inputMode = 'numeric'; input.type = 'text'; input.maxLength = 9; input.value = ask; input.setAttribute('aria-label', '要价（卢布）'); field.append(input);
      const set = v => { ask = Math.max(0, Math.min(999999999, Math.round(v) || 0)); input.value = ask || ''; sums(); }, scale = () => pack ? q0.count : 1, quick = h('div', 'fl-quick'); input.oninput = () => { const v = input.value.replace(/\D/g, ''); if (v !== input.value) input.value = v; ask = +v || 0; sums(); }; input.onfocus = () => input.select();
      quick.append(btn('', '−5%', 'flea-less', () => set(ask * .95)), btn('', '市价', 'flea-market', () => set(q0.market * scale())), btn('', '比最低价便宜', 'flea-under', () => set((rows.length ? lo : q0.market) * .99 * scale())), btn('', '+5%', 'flea-more', () => set(ask * 1.05)));
      want.append(h('h3', '', '要求'), unit, field, quick); const whole = btn('fl-check', '作为整体交易', 'flea-pack', () => { const k = q0.count; pack = !pack; set(pack ? ask * k : ask / k); }); whole.setAttribute('role', 'checkbox');
      const res = h('dl', 'fl-sums'), place = btn('fl-btn fl-place', '提交报价单', 'flea-place', () => once(submit)); right.append(pv, want); if (many) right.append(whole); right.append(res, place);
      function sums() { const q = F.quote(p, chosen, ask, pack); unit.textContent = pack ? '（全部物品）' : '（每一件物品）'; whole.setAttribute('aria-checked', String(pack)); res.replaceChildren(...[shared ? ['挂单时长', '12 小时'] : ['能不能卖掉', ask ? F.outlook(q.ratio) : '—'], ['全卖掉收入', '₽ ' + fmt(q.total)], ['费用（现在就扣，不退）', '₽ ' + fmt(q.fee), q.fee > p.money ? 'bad' : ''], ['到手', '₽ ' + fmt(q.total - q.fee), q.total < q.fee ? 'bad' : '']].flatMap(([a, b, c]) => [h('dt', '', a), h('dd', c || '', b)])); place.setAttribute('aria-disabled', String(!ask || q.fee > p.money)); }
      async function submit() {
        const q = F.quote(p, chosen, ask, pack); if (rows.length && q.ratio && q.total / q.count < lo * .5 && !await askConfirm('你的价格远低于现在的最低价。你确定吗？')) return; if (rows.length && q.total / q.count > hi * 2 && !await askConfirm('你的价格远高于现在的最高价，很可能卖不掉。你确定吗？')) return; if (stop.signal.aborted) return;
        if (shared) {
          if (!market.available || market.offline) return toast('网络已断开，请联网后再提交。');
          await confirmTrade(() => market.sell(chosen, ask, pack));
        } else {
          // Never turn a failed network submit into a local listing or publish an old local offer.
          if (market && !market.offline) return toast('市场已联网，请重新打开报价单。');
          if (p._sdcOwner && (!await askConfirm('这张报价只在本机模拟成交，确定提交吗？') || stop.signal.aborted)) return;
          const r = F.addOffer(p, chosen, ask, pack); if (!r.ok) return toast(r.error); save();
        }
        if (signal.aborted) return;
        closeAdd(); page = 'mine'; draw(); toast(shared ? '报价单已提交。' : '报价单已提交，打完一局回来看结果。');
      }
      sums();
    }
    win.selected = () => chosen[0]?.id;
    win.keepPreview = () => { if (chosen[0]) items.set('pick', chosen[0]); };
    win.refresh = () => { const input = right.querySelector('input'), focused = input && document.activeElement === input, start = input?.selectionStart, end = input?.selectionEnd; g.set(cells(), p.stash.h, false); form(); if (focused) { const next = right.querySelector('input'); next?.focus(); next?.setSelectionRange(start, end); } }; form();
  }
  function closeAdd() { if (!win) return false; win.stop.abort(); win.el.remove(); win = null; return true; }

  function refresh(keys) {
    if (!ready || signal.aborted) return;
    const changed = keys instanceof Set ? keys : null;
    scrollTarget = list.scrollTop;
    try {
      rebuild();
      // A supply delta for an unrelated item must not reset a search, scroll or price input.
      if (!changed) draw();
      else if (page !== 'mine') {
        drawTree();
        if (!sel?.key || changed.has(sel.key)) drawList();
      }
      if (!changed || page !== 'mine' && (!sel?.key || changed.has(sel.key))) list.scrollTop = scrollTarget;
    } finally { scrollTarget = 0; }
    if (!changed || changed.has(win?.selected?.())) win?.refresh?.();
    else win?.keepPreview?.();
  }
  let detach = null, clock = null;
  const watch = () => {
    if (ready && !signal.aborted && root.isConnected && clock==null) {
      detach = market?.watch(refresh);
      clock = setInterval(() => {
        if(document.hidden)return;
        const now=Date.now();
        if(now>=supplyAt)refresh();
        if(market?.available)for (const el of list.querySelectorAll('[data-until]')) countdown(el);
        for (const el of list.querySelectorAll('[data-resupply]'))el.textContent='补货 '+restockText(+el.dataset.resupply,now);
      }, 1000);
    }
  };
  const pause = () => { detach?.(); detach = null; clearInterval(clock); clock = null; };
  // A preset supplies its own confirmed offers and checkout. Reuse the same
  // market screen and row renderer without loading a second offer book.
  if (ctx.buildQuote) return {root,tabs,opts,top,body,cats,offers,head,list,tree,box,row,drawHead,countdown};
  const unsubscribe = fleaPrices.subscribe(() => refresh());
  signal.addEventListener('abort', () => { pause(); unsubscribe(); if (!fleaPrices.listeners.size) fleaPrices.stop(); }, { once: true });
  Promise.all([F.loadFlea(), fleaPrices.restore()]).then(() => { if (signal.aborted) return; ready = true; rebuild(); draw(); fleaPrices.start(); watch(); }).catch(e => { console.error(e); busy.textContent = e.message; });
  signal.addEventListener('abort', closeAdd); drawTop(); drawHead();
  return { pause, mount(stage) { stage.append(root); feed?.(); watch(); }, refresh() { if (ready) { rebuild(); draw(); } }, wish, item: cell => items.get(cell.slice(5)) || null, escape: closeAdd };
}
