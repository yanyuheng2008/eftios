// mail.js - 「消息」的规则和存档 (不碰界面, node 里也能跑)。界面 mailView.js, 依据和取舍全文 analysis/messenger/REPORT.md
// 照离线端: 消息类型和附件标题 (GameAssembly 0x23d6e90 / 0xb9da80)、跳蚤的钱和退货走附件、任务的开始 / 完成 / 失败各来一封信、领取时放不下的留在信里。
// 存期: 离线端每封信自带 maxStorageTime (0x22a17c0), 数值由服务器给。本作一律 30 天 (用户 2026-12-22 定), 从来信算起; 过期的领不了, 信里显示「已失效」(0x1dc5310)。
//   东西不真删: 设备时间调错过又调回来还能领。带任务物品的信不过期, 不然那个任务再也做不完。
// 存档: profile.mail = {seq, box: {对话: {seen 看到第几封, pin 置顶, list: [信]}}}, 第一封信来了才建, 没有信的旧档一个字都不变。
//   信 = {i 编号, t 时间, k 种类, q 任务 | a 参数 | x 文字, rub 没领的卢布, grid 没领的物品, had 带过附件}。文字不存, 显示时按种类现查 (textOf)。
import { ITEMS } from './items.js';
import { restoreItem } from './itemTree.js';
import { bySize } from './inventory.js';
import { SortingTable } from './stash.js';

export const LIFE = 30 * 864e5;
const KEEP = 60, COLS = 10;   // 每个对话最多留这么多封 (还有附件能领的不算, 不删); 收取界面左边的格子宽 10 格
function trim(b) {
  let extra = b.list.length - KEEP;
  if (extra > 0) b.list = b.list.filter(m => extra <= 0 || pending(m) || !extra--);
}
export const SYSTEM = 'system';
// 离线端 EMessageType: 4 跳蚤 / 7 系统 / 10 任务开始 / 11 任务失败 / 12 任务完成 / 13 带物品。label = 附件条上的标题
export const KINDS = {
  start: { type: 10, label: '任务开始', task: true }, fail: { type: 11, label: '任务失败', task: true }, done: { type: 12, label: '任务奖励', task: true },
  bought: { type: 13, label: '待领取包裹' }, sold: { type: 4, label: '待领取包裹' }, back: { type: 13, label: '待领取包裹' },
  edition: { type: 13, label: '待领取包裹' }, kept: { type: 13, label: '待领取包裹' }, reward: { type: 13, label: '待领取包裹' }, sys: { type: 7, label: '待领取包裹' },
};
const num = v => Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
const parcel = items => { const g = new SortingTable(COLS, 1); for (const it of [...items].sort(bySize)) if (!g.add(it)) throw Error('附件放不进去：' + it.id); return g; };

export function mailFrom(o) {
  if (!o || typeof o !== 'object' || !o.box) return undefined;
  const out = { seq: num(o.seq), box: {} };
  for (const [id, b] of Object.entries(o.box)) {
    const list = (Array.isArray(b?.list) ? b.list : []).filter(m => KINDS[m?.k] && num(m.i)).map(m => {
      const r = { i: num(m.i), t: num(m.t), k: m.k }; if (typeof m.q === 'string') r.q = m.q; if (Array.isArray(m.a)) r.a = m.a; if (typeof m.x === 'string') r.x = m.x; 
      const rows = (m.grid?.items || []).filter(e => ITEMS[e?.item?.id]); if (rows.length) r.grid = m.grid.arrange ? parcel(rows.map(e => restoreItem(e.item))) : new SortingTable(m.grid.w || COLS, m.grid.h || 1).restore(rows); if (num(m.rub)) r.rub = num(m.rub); if (m.had) r.had = 1; return r;   // 顺序和 post() 写的一样, 读一次再存一个字不变
    });
    if (list.length) out.box[id] = { seen: num(b.seen), list, ...(b.pin ? { pin: 1 } : {}) };
    for (const m of list) out.seq = Math.max(out.seq, m.i);
  }
  return out;
}

// ---------- 来信 ----------
export const onMail = new Set();   // 有新信 / 看过了 / 领了东西: f({post: 信, from: 对话} | {}) (界面刷新角标、放提示音)
let quiet = 0; const tell = e => { if (!quiet) for (const f of [...onMail]) f(e); };
// from: 商人 id 或 SYSTEM; msg: {k, q, a, x}; 附件: {items, rub}
export function post(p, from, msg, { items = [], rub = 0 } = {}, now = Date.now()) {
  const s = p.mail ??= { seq: 0, box: {} }, b = s.box[from] ??= { seen: 0, list: [] }, m = { i: ++s.seq, t: now, ...msg };
  if (items.length) m.grid = parcel(items); if (num(rub)) m.rub = num(rub); if (m.grid || m.rub) m.had = 1;
  b.list.push(m); trim(b);
  tell({ post: m, from }); return m;
}

// 只追加本次云端交易的来信，保留界面正在引用的旧信与附件对象。
export function receiveMarketMail(p, raw) {
  if (!raw || raw.seq <= (p.mail?.seq || 0)) return [];
  const s = p.mail ??= { seq: 0, box: {} }, from = 'ragman';
  const list = (raw.box[from]?.list || []).filter(m => m.i > s.seq);
  if (!list.length) return [];
  const incoming = mailFrom({ seq: raw.seq, box: { [from]: { list } } }).box[from].list;
  const b = s.box[from] ??= { seen: 0, list: [] };
  b.list.push(...incoming); s.seq = raw.seq; trim(b);
  for (const m of incoming) if (m.k !== 'bought') tell({ post: m, from });
  return incoming;
}
// ---------- 看 ----------
const holds = m => !!(m.rub || m.grid?.items.length);
export const timeLeft = m => m.grid?.items.some(e => ITEMS[e.item.id]?.quest) ? Infinity : m.t + LIFE - Date.now();
export const expired = m => holds(m) && timeLeft(m) <= 0;   // 没领就过期了
export const pending = m => holds(m) && timeLeft(m) > 0;   // 还有东西没领、也没过期
const boxes = p => Object.entries(p?.mail?.box || {});
export const dialogs = p => boxes(p).map(([id, b]) => ({ id, pin: !!b.pin, last: b.list.at(-1), fresh: b.list.filter(m => m.i > b.seen).length, clips: b.list.filter(pending).length, count: b.list.length })).sort((a, b) => b.pin - a.pin || b.last.i - a.last.i);
export const messages = (p, id) => p?.mail?.box[id]?.list || [];
// 任务栏角标: 没看过几封 / 几封还有附件没领
export function unread(p) { let fresh = 0, clips = 0; for (const [, b] of boxes(p)) for (const m of b.list) { if (m.i > b.seen) fresh++; if (pending(m)) clips++; } return { fresh, clips }; }
export function read(p, id) { const b = p?.mail?.box[id], last = b?.list.at(-1)?.i || 0; if (!b || b.seen >= last) return false; b.seen = last; tell({}); return true; }
export function pin(p, id) { const b = p?.mail?.box[id]; if (!b) return false; if (b.pin) delete b.pin; else b.pin = 1; tell({}); return true; }
// 删对话: 还有附件没领就不让删, 免得误删丢东西
export function removeDialog(p, id) { const b = p?.mail?.box[id]; if (!b || b.list.some(pending)) return false; delete p.mail.box[id]; tell({}); return true; }

// ---------- 领 ----------
const isQuest = it => !!ITEMS[it.id]?.quest;
function shelve(p, it) { const rows = (p.quests ??= {}).items ??= [], n = it.count || 1, r = rows.find(x => x.id === it.id); if (r) r.n += n; else rows.push({ id: it.id, n }); }   // 任务物品进任务物品专用仓库
function settle(m) { if (m.grid && !m.grid.items.length) delete m.grid; if (!m.rub) delete m.rub; }
// 从一封信里拿一件。放得进仓库才拿走, 放不进原样留着
export function takeItem(p, m, it) {
  if (!m.grid?.entry(it) || expired(m)) return false;
  if (isQuest(it)) { if (!m.grid.remove(it)) return false; shelve(p, it); } else if (!m.grid.transfer(it, p.stash)) return false;
  settle(m); tell({}); return true;
}
export function takeMoney(p, m) { if (!m.rub || expired(m) || !Number.isSafeInteger(p.money + m.rub) || p.money + m.rub > 2e9) return 0; const n = m.rub; p.money += n; delete m.rub; tell({}); return n; }   // 2e9: 和服务器收存档的上限一致 (tools/accounts.py)
// 一封或几封全领: 大件先放。返回 {moved 件数, rub, quest 任务物品件数, left 放不下留在信里的件数, kept 太多没领的卢布}
export function takeAll(p, list) {
  list = list.filter(pending);
  const r = { moved: 0, rub: 0, quest: 0, left: 0, kept: 0 };
  quiet++; try {
  for (const m of list) { r.rub += takeMoney(p, m); r.kept += m.rub || 0; }
  const rows = list.flatMap(m => (m.grid?.items || []).map(e => [m, e.item])).sort((a, b) => bySize(a[1], b[1]));
  for (const [m, it] of rows) { const q = isQuest(it); if (takeItem(p, m, it)) { r.moved++; if (q) r.quest++; } else r.left++; }
  } finally { quiet--; }
  tell({}); return r;
}

// ---------- 文字 ----------
let words = {}, tasks = {}, loading = null;   // words: assets/quests/mail.json {任务: [完成, 失败]}
export const setWords = w => { words = w; };
export const bindTasks = byId => { tasks = byId; };   // quests.js 的 QUEST_DATA.byId
export const loadWords = () => loading ??= fetch(new URL('../assets/quests/mail.json', import.meta.url)).then(r => { if (!r.ok) throw Error(r.status); return r.json(); }).then(setWords).catch(e => { loading = null; console.warn('mail', e); });
const plain = s => String(s || '').replace(/<[^>]+>/g, '').replace(/\\n/g, '\n').trim(), chinese = s => (s.match(/[\u4e00-\u9fff]/g) || []).length >= s.length * .15 && !!s;
export const taskName = m => tasks[m.q]?.name || '';
export function textOf(m) {
  const t = tasks[m.q], name = t?.name || '任务';
  switch (m.k) {
    case 'start': { const s = plain(t?.desc); return chinese(s) ? s : `「${name}」就交给你了，要做的事都写在任务里。`; }   // 离线端: 任务没有单独的开场信, 用任务描述
    case 'done': return words[m.q]?.[0] || `「${name}」办得不错，这是说好的报酬。`;
    case 'fail': return words[m.q]?.[1] || `「${name}」没办成，这件事就到此为止了。`;
    case 'sold': { const d = ITEMS[m.a?.[0]]; return `你的 ${d?.name || '物品'} x${m.a?.[1] || 1} 已被 ${m.a?.[2] || '其他玩家'} 购买。`; }   // 5bdabfb886f7743e152e867e 0
    case 'bought': return `你从 ${m.a?.[2] || '其他玩家'} 购买了 ${ITEMS[m.a?.[0]]?.name || '物品'} ×${m.a?.[1] || 1}。`;
    case 'back': return '你的物品未能售出。';   // 5bdabfe486f7743e1665df6e 0
    case 'edition': return '你的游戏版本已经升级！\n感谢您支持我们的项目，额外装备已经发送给您！';   // 5d7133aa86f7745201428fb4 0
    case 'kept': return '转生时保存的物品。';   // 676ae11cf444b79e7306745f 0, 官方没译
    case 'reward': return '转生奖励。';   // 676bc75c4859905179061aff 0, 官方没译
    default: return plain(m.x);
  }
}
