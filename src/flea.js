import { cashTransaction } from './cashBalance.js';
// flea.js - 跳蚤市场的规则 (不碰界面, node 里也能跑)。依据和取舍全文: analysis/flea/REPORT.md
// 照离线端: 手续费公式 (GameAssembly 0x35844b0)、基准价折算 (0x138d990)、禁售、挂单数和信誉涨跌。开放及单件等级统一提前 10 级。
// 联网用同服库存与真人报价 (playerMarket.js)，无网才用本机货源。服务器挂单绝不进本地结算。
// 存档: profile.flea = {round, rating, seq, offers:[…], taken:{报价: 已买件数}, log:[…]}。第一次用到才建, 没用过的旧档一个字都不变。
import { ITEMS, makeItem, itemValue } from './items.js';
import { chamberRound, mounted } from './itemTree.js';
import { renew, bare } from './gearMods.js';
import { canDiscard, transaction } from './inventory.js';
import { SortingTable } from './stash.js';
import { levelInfo } from './progression.js';
import { bonusSum } from './hideout.js';
import { shelf, buy as buyFromTrader, DEALERS } from './trading.js';
import { post } from './mail.js';
import { fleaPrices } from './fleaPrices.js';

let D = null, loading = null;
export const setFlea = d => { D = d; return d; };
export const loadFlea = () => loading ??= fetch(new URL('../assets/items/flea.json', import.meta.url)).then(r => { if (!r.ok) throw Error('跳蚤市场数据加载失败'); return r.json(); }).then(setFlea).catch(e => { loading = null; throw e; });
export const fleaData = () => D;
// flea.json 的单件等级保留原始值。市场从 15 级提前至 5 级，单件门槛同幅度提前，前端和服务端规则生成器共用。
function tradeLevel(row) {
  const original = row?.[3] || 0;
  if (!original || row[2]) return original;  // 无单独限制和禁售品保持原值
  return Math.max(D.cfg.minUserLevel, original - 10);
}
export const itemLevel = key => tradeLevel(D.items[key]);
// {cat 分类, ref 市价, ban 禁售, level 等级门槛, mod 手续费系数, rc 每点耐久的维修价, res 用量上限}
const rule = key => { const r = D.items[key]; return r && { cat: r[0], ref: r[1], ban: !!r[2], level: tradeLevel(r), mod: r[4] || 1, rc: r[5] || 0, res: r[6] || 0 }; };
export const categoryId = key => D.items[key]?.[0];

const LOG = 30, num = (v, d = 0) => Number.isFinite(v) ? v : d;
export function fleaFrom(o) {
  if (!o || typeof o !== 'object') return undefined;
  const offers = (Array.isArray(o.offers) ? o.offers : []).map(x => { const grid = new SortingTable(x.grid?.w, x.grid?.h).restore((x.grid?.items || []).filter(e => ITEMS[e.item?.id])); return { ...x, grid }; }).filter(x => ITEMS[x.key] && x.grid.items.length && x.price > 0);
  return { ...(Number.isSafeInteger(o.reserved) && o.reserved > 0 ? { reserved: o.reserved } : {}), round: num(o.round), rating: num(o.rating), seq: num(o.seq), offers, taken: { ...o.taken }, log: (Array.isArray(o.log) ? o.log : []).slice(0, LOG) };
}
export const fleaOf = p => p.flea ??= { round: 0, rating: 0, seq: 0, offers: [], taken: {}, log: [] };
const peek = p => p.flea || { round: 0, rating: 0, offers: [], taken: {}, log: [] };   // 只看不建
export const levelOf = p => levelInfo(p.career?.xp || 0).level;
export const isOpen = p => levelOf(p) >= D.cfg.minUserLevel;
// 同时能挂几单: 看信誉。本作一律最高档版本, 用 countForSpecialEditions
export function maxOffers(p) { const r = peek(p).rating, s = D.cfg.slots.find(([a, b]) => r >= a && r < b) || D.cfg.slots.at(r < 0 ? 0 : -1); return s[3]; }

// ---------- 一件东西值多少 ----------
function* pieces(item) {
  for (const m of [item, ...mounted(item)]) {
    yield [m, m.count || 1];
    const round=chamberRound(m);
    if (round) yield [round,1];
    for (const r of m.rounds || []) yield [r, r.count || 1];
  }
}
// 剩余状况的折算 (0x138d990): 耐久 = 价 × 当前上限 / 原上限 − 维修单价 × 缺的点数; 医疗食物 = 价 × (0.9 × 剩余 + 0.1); 狗牌 × 等级
function wear(item, price) {
  const d = ITEMS[item.id], r = rule(item.id); let v = price;
  if (d.dur > 0 && item.dur !== undefined) { const cap = Math.min(d.dur, item.durMax ?? d.dur); v = Math.max(price * .01, price * cap / d.dur - ((d.gear ? d.repairCost : r?.rc) || 0) * Math.max(0, cap - item.dur)); }
  if ((d.cat === 'med' || d.cat === 'food') && item.res !== undefined) v = v * .9 * Math.min(1, item.res / (r?.res || 1)) + v * .1;
  return v * (item.dogtag?.level || 1);
}
const own = d => d.basePrice ?? d.price;
export const baseOf = item => { let s = 0; for (const [x, n] of pieces(item)) if (ITEMS[x.id]) s += wear(x, bare(ITEMS[x.id], own)) * n; return s; };   // 手续费用的基准价 (手册价)
export const marketQuote = key => fleaPrices.quote(ITEMS[key]?.id); // Match BSG template ID, never translated names.
const reference = d => { const q = marketQuote(d.key); return q.usable ? q.price : rule(d.key)?.ref ?? own(d); };
export const marketOf = item => { let s = 0; for (const [x, n] of pieces(item)) if (ITEMS[x.id]) s += wear(x, bare(ITEMS[x.id], reference)) * n; return s; };   // 当前参考估值；不改手续费基准或已挂订单

// ---------- 手续费 ----------
// base = 基准价总和, ask = 要价总和。标得比基准价高或低都会多收
export function rawFee(base, ask) {
  if (!(base > 0) || !(ask > 0)) return 0;
  let a = Math.log10(base / ask), b = Math.log10(ask / base); if (ask < base) a = a ** 1.08; else b = b ** 1.08;
  return base * D.cfg.communityItemTax / 100 * 4 ** a + ask * D.cfg.communityRequirementTax / 100 * 4 ** b;
}
export function feeFor(p, items, price, pack) {
  const n = items.reduce((s, it) => s + (it.count || 1), 0), base = items.reduce((s, it) => s + baseOf(it), 0);
  return Math.ceil(rawFee(base, price * (pack ? 1 : n)) * (rule(items[0]?.id)?.mod || 1) * Math.max(0, 1 + (p.hideout ? bonusSum(p, 'RagfairCommission') : 0)));
}

// ---------- 别的玩家的货 ----------
const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
const rng = seed => () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const HEAD = ['Kolya', 'Sanya', 'Vepr', 'Bober', 'Raven', 'Ghost', 'Lynx', 'Nord', 'Tundra', 'Zavod', 'Kedr', 'Baikal', 'Moroz', 'Frost', 'Drift', 'Viper', 'Mako', 'Onyx', 'Cobalt', 'Rook', 'Hatchet', 'Pilgrim', 'Nomad', 'Sable', 'Quarry'], TAIL = ['', '_77', '_ru', '47', '_x', '1988', '_pmc', '02', '_tk', 'ov', '_13', 'ich'];
const stock = new Map();   // 物品 → [全新样品, 商人估价]。只缓存装配树；行情与过期状态每次重算。
function fresh(key) {
  if (stock.for !== D) { stock.clear(); stock.for = D; }
  let v = stock.get(key); if (!v) { const it = sample(key, null, 1); stock.set(key, v = [it, itemValue(it)]); } return [marketOf(v[0]), v[1]];
}
function sample(key, dur, count) {
  const d = ITEMS[key], it = makeItem(key, d.stack ? count : undefined);
  if (d.cat === 'weapon') it.loaded = 0; return renew(it, d.dur && dur != null ? dur / d.dur : 1);
}
// 某件东西这一局有哪几条玩家挂单。只跟「存档 + 局数 + 物品」有关 (没用过市场的存档没有 round, 靠总局数换货), 关了再开还是这些; 买掉的件数记在 taken
export function market(p, key) {
  const r = rule(key), d = ITEMS[key], s = peek(p); if (!r || r.ban || !d || d.quest) return [];   // 任务物品不上架
  const rnd = rng(hash(key + '|' + s.round + '|' + (p.stats?.raids || 0) + '|' + (p.created || 0))); if (rnd() < .1 && !marketQuote(key).usable) return [];   // 离线模拟缺货；联网有报价就展示
  const [full, worth] = fresh(key), live = marketQuote(key), direct = live.usable && live.via !== 'cache', part = !!d.piece, bulk = d.cat === 'ammo', small = ['barter', 'med', 'food'].includes(d.cat), rows = [], n = 1 + Math.floor(rnd() * (part ? 2 : 5));
  let k = .92 + rnd() * .2;   // 这一局的行情
  for (let i = 0; i < n; i++) {
    const worn = d.dur > 0 && rnd() < .45, dur = worn ? Math.round(d.dur * (.6 + .4 * rnd())) : null, count = bulk ? Math.ceil(d.stack * (.3 + rnd() * 3)) : small ? 1 + Math.floor(rnd() * 5) : part ? 1 + Math.floor(rnd() * 2) : 1;
    const it = worn ? sample(key, dur, 1) : null, unit = it ? marketOf(it) : full, floor = (it ? itemValue(it) : worth) * .7;   // 不低于商人收购价, 不然倒手就赚
    const price = Math.max(1, Math.ceil(direct ? (it ? wear(it, live.price) : live.price) : Math.max(unit * k, floor))), id = key + '#' + i, left = count - (s.taken[id] || 0), who = Math.floor(rnd() * HEAD.length * TAIL.length), rep = Math.round(rnd() ** 3 * 9000) / 100;
    k += rnd() * .14; if (left > 0) rows.push({ id, kind: 'player', key, price, left, dur, seller: HEAD[who % HEAD.length] + TAIL[Math.floor(who / HEAD.length)], rating: rep, locked: r.level > levelOf(p) ? r.level : 0 });
  }
  return rows;
}
// Only the display name and rating are derived here. Price, quantity and lifetime all come from the server.
export function stockOffer(p, slot, key, generation, price, left, dur, expires) {
  const id = 's' + slot + '-' + generation, rnd = rng(hash(id + '|' + key));
  const name = Math.floor(rnd() * HEAD.length * TAIL.length), lv = itemLevel(key);
  return { kind: 'stock', id, slot, key, price, left, dur, expires, pack: false,
    seller: HEAD[name % HEAD.length] + TAIL[Math.floor(name / HEAD.length)],
    rating: Math.round(rnd() ** 3 * 9000) / 100, locked: lv > levelOf(p) ? lv : 0 };
}
// 商人的报价也列在跳蚤市场里 (离线端一样; Fence 不列)
function traderRows(p) { const out = []; for (const id of Object.keys(DEALERS)) if (id !== 'fence') for (const q of shelf(p, id)) out.push({ id: q.id, kind: 'trader', key: q.key, price: q.price, barter: q.barter, trader: id, seller: DEALERS[id].name, max: q.max, count: q.count, tree: q.tree, def: q.def, left: q.left, restockAt: q.restockAt, locked: 0 }); return out; }
// 全部报价, 按物品分好: Map(物品 key → [报价])。不到开放等级只有商人的
export function catalog(p, shared = [], stockRows = null) {
  const map = new Map(), add = o => { const a = map.get(o.key); if (a) a.push(o); else map.set(o.key, [o]); };
  for (const o of traderRows(p)) add(o);
  if (isOpen(p)) {
    for (const o of shared) if (o.kind === 'remote' && ITEMS[o.key] && rule(o.key) && !rule(o.key).ban && !ITEMS[o.key].quest) add(o);
    if (stockRows != null) {
      for (const o of stockRows) if (o.kind === 'stock' && ITEMS[o.key] && rule(o.key) && !rule(o.key).ban && !ITEMS[o.key].quest) add(o);
    } else {
      for (const key of Object.keys(D.items)) for (const o of market(p, key)) add(o);
    }
  }
  return map;
}
// 报价画出来 / 买到手的那件
export const offerSample = (o, count = 1) => sample(o.key, o.dur, count);

const failed = error => ({ ok: false, error });
export function buy(p, o, n = 1) {
  if (o.kind === 'remote' || o.kind === 'stock') return failed('玩家报价请联网确认。');
  if (!Number.isInteger(n) || n < 1) return failed('数量无效');
  if (o.kind === 'trader') return buyFromTrader(p, o.trader, o.id, n);
  if (!isOpen(p)) return failed(`发起交易单，查询和购买其他玩家商品的功能将在 ${D.cfg.minUserLevel} 级解锁。`);
  const now = market(p, o.key).find(x => x.id === o.id && x.price === o.price), d = ITEMS[o.key];
  if (!now) return failed('报价已变化或售出，请刷新后重新确认'); if (now.locked) return failed('这件物品要 ' + now.locked + ' 级才能交易'); if (n > now.left) return failed('只剩 ' + now.left + ' 件');
  const total = now.price * n; if (!Number.isSafeInteger(total) || p.money < total) return failed('你没有足够的金钱完成这笔交易');
  const ok = cashTransaction(p,[p.stash], () => { p.money -= total; for (let left = n; left > 0;) { const c = d.stack ? Math.min(d.stack, left) : 1; if (!p.stash.add(sample(o.key, o.dur, c))) return false; left -= c; } return true; });
  if (!ok) return failed('仓库空间不足，未扣款');
  const s = fleaOf(p); s.taken[o.id] = (s.taken[o.id] || 0) + n; return { ok: true, total };
}

// ---------- 自己挂单 ----------
// 能不能挂: 返回原因, 能挂是 ''
export function whyNot(p, item) {
  const r = rule(item?.id), d = ITEMS[item?.id], e = p.stash.entry(item);
  if (!e) return '物品已移动'; if (!isOpen(p)) return `发起交易单，查询和购买其他玩家商品的功能将在 ${D.cfg.minUserLevel} 级解锁。`;
  if (!p.stash.canMove(item)) return '已锁定'; if (!d || !r || r.ban || d.quest) return '该物品不能在跳蚤市场上出售。';
  if (r.level > levelOf(p)) return '这件物品要 ' + r.level + ' 级才能交易'; if (!canDiscard(item)) return '你无法在跳蚤市场上出售未清空的容器';
  if (D.cfg.isOnlyFoundInRaidAllowed && !item.foundInRaid) return '您不可出售非在战局中找到的物品';
  for (const [x] of pieces(item)) if (x !== item && rule(x.id)?.ban) return `无法出售包含 "${ITEMS[x.id].short || ITEMS[x.id].name}" 的物品`;
  return '';
}
// 仓库里和它一样、能一起挂的 (自动选择同类)
export const similar = (p, item) => p.stash.items.map(e => e.item).filter(it => it.id === item.id && !whyNot(p, it));
// 一个买家愿不愿意按这个价买: 标市价 86%, 1.2 倍 65%, 1.5 倍 17%, 2 倍以上基本没人要
export const chance = x => .95 / (1 + Math.exp((x - 1.3) / .13));
export function outlook(x) { const c = chance(x); return c > .7 ? '很快能卖掉' : c > .4 ? '一两局能卖掉' : c > .12 ? '不太好卖' : '几乎卖不掉'; }
export function quote(p, items, price, pack) {
  const count = items.reduce((s, it) => s + (it.count || 1), 0), value = items.reduce((s, it) => s + marketOf(it), 0), total = price * (pack ? 1 : count);
  return { count, market: count ? value / count : 0, total, fee: price > 0 && count ? feeFor(p, items, price, pack) : 0, ratio: value ? total / value : 0 };
}
export function addOffer(p, items, price, pack = false) {
  if (!items.length || new Set(items).size !== items.length) return failed('未选择物品'); if (items.some(it => it.id !== items[0].id)) return failed('一张报价单只能放同一种物品');
  for (const it of items) { const w = whyNot(p, it); if (w) return failed(w); }
  if (!Number.isSafeInteger(price) || price < 1 || price > 999999999) return failed('请先填价格');
  const s = fleaOf(p); if (s.offers.length + (s.reserved || 0) >= maxOffers(p)) return failed('已达最大报价数量');
  const q = quote(p, items, price, pack); if (!Number.isSafeInteger(q.total)) return failed('价格太高了'); if (p.money < q.fee) return failed('手续费不够：要 ₽ ' + q.fee.toLocaleString('en-US'));
  const grid = new SortingTable();
  if (!transaction([p.stash, grid], () => items.every(it => p.stash.remove(it) && grid.add(it)))) return failed('物品无法移出');
  p.money -= q.fee; const o = { id: ++s.seq, key: items[0].id, grid, count: q.count, sold: 0, price, pack: !!pack, market: q.market, fee: q.fee, round: s.round }; s.offers.push(o); return { ok: true, offer: o };
}
const rate = (p, sum, up) => { const c = D?.cfg || CFG, s = p.flea, cap = Math.min(sum, up ? c.maxSumForIncreaseRatingPerOneSale : c.maxSumForDecreaseRatingPerOneSale); s.rating = Math.round((s.rating + (up ? cap / c.ratingSumForIncrease * c.ratingIncreaseCount : -cap / c.ratingSumForDecrease * c.ratingDecreaseCount)) * 1e4) / 1e4; };
const CFG = { ratingSumForIncrease: 100000, ratingIncreaseCount: .02, ratingSumForDecrease: 100000, ratingDecreaseCount: .03, maxSumForIncreaseRatingPerOneSale: 50000000, maxSumForDecreaseRatingPerOneSale: 30000000 };   // 打完一局结算时市场数据可能还没载
export const leftOf = o => o.count - o.sold;
// 撤单: 东西随 Ragman 的来信退回来 (离线端「你的物品未能售出」), 手续费不退, 信誉按没卖掉的金额往下掉
export function removeOffer(p, id) {
  const s = fleaOf(p), i = s.offers.findIndex(o => o.id === id); if (i < 0) return failed('交易单已售出');
  const [o] = s.offers.splice(i, 1), items = o.grid.items.map(e => e.item); post(p, 'ragman', { k: 'back', a: [o.key, leftOf(o)] }, { items }); rate(p, o.price * (o.pack ? 1 : leftOf(o)), false); return { ok: true, count: items.length };
}
function take(grid, n) { for (const e of [...grid.items]) { if (!n) break; const c = e.item.count || 1; if (c > n) { e.item.count = c - n; n = 0; } else { grid.remove(e.item); n -= c; } } }
const buyerName = seed => { const h = hash(seed) % (HEAD.length * TAIL.length); return HEAD[h % HEAD.length] + TAIL[Math.floor(h / HEAD.length)]; };
// 打完一局: 来几个买家, 各自看价钱买一点; 然后换一批货。钱照离线端随 Ragman 的来信寄来 (EMessageType 4), 到消息里领。返回要告诉玩家的话
export function settleFlea(p, random = Math.random) {
  const s = p.flea; if (!s) return []; const notes = [];
  for (const o of [...s.offers]) {
    const d = ITEMS[o.key], left = leftOf(o), c = chance(o.price / Math.max(1, o.market * (o.pack ? o.count : 1))); let n = 0;
    if (o.pack) n = random() < c ? left : 0;
    else for (let b = 2 + Math.floor(random() * 3); b > 0 && n < left; b--) if (random() < c) n += Math.min(left - n, d.stack ? Math.ceil(d.stack * (.3 + random() * .9)) : 1 + Math.floor(random() * 2));
    if (!n) continue; const sum = o.pack ? o.price : o.price * n; if (!Number.isSafeInteger(sum)) continue;
    post(p, 'ragman', { k: 'sold', a: [o.key, n, buyerName(o.id + '|' + s.round + '|' + (p.created || 0))] }, { rub: sum }); o.sold += n; take(o.grid, n); rate(p, sum, true); s.log.unshift({ key: o.key, n, sum, round: s.round }); if (o.sold >= o.count) s.offers.splice(s.offers.indexOf(o), 1);
    notes.push(`跳蚤市场：${d.short || d.name} 卖出 ${n} 件，收入 ₽ ${sum.toLocaleString('en-US')}`);
  }
  s.log.length = Math.min(s.log.length, LOG); s.round++; s.taken = {}; return notes;
}
