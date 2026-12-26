// pcloot.js - 物资刷新照 PC 离线端 (assets/maps/<map>/loot.json 的 tables, tools/install_unity_loot.py)
// 原版 (客户端 resources.assets 的 6 份地点 base Loot 快照) 按容器模板统计:
//   tables.c[模板] = { n: [[顶层件数, 次数]], items: [[本作 key, 次数, 原模板, 是否替代]] }
//   tables.l[刷新点类别] = { items: [...] }     散落物
//   tables.stacks[key] = [[叠放数, 次数]]       弹药 / 钱 / 可叠放物品在原版里出现过的数量
// containers[i].spawn 是“这局抽到该容器”的边际概率，抽中后件数仍可能是 0。可见模型永远可搜。
// containerGroups 只约束同组数量，不再乘一次 spawn。散落点: loose[i].prob = 出现次数 / 6。
import { ITEMS, makeItem } from './items.js';
import { markRaid } from './itemTree.js';

export function weighted(list, rng = Math.random) {
  let s = 0; for (const e of list) s += e[1];
  let r = rng() * s;
  for (const e of list) { r -= e[1]; if (r < 0) return e; }
  return list[list.length - 1];
}
export const spawned = (rec, rng = Math.random) => rec?.spawn == null || rec.spawn >= 1 || rng() < rec.spawn;

// [lo,hi,indices]: inclusive limits for a scene group. Equal-probability groups
// with the original midpoint draw a uniform integer and sample without replacement.
// Mixed groups: random-order systematic sampling preserves every marginal. Jitter
// the total only within both the authored bounds and the available probability
// slack. null limits mean the source snapshots conflict with that group range.
export function selectContainers(loot, rng = Math.random) {
  const rows = loot.containers, selected = new Uint8Array(rows.length);
  selected.fill(2); // ungrouped
  for (const [lo, hi, members] of loot.containerGroups || []) {
    const order = members.slice();
    let mean = 0, slack = 0, uniform = lo != null;
    const target = (lo + hi) / (2 * order.length);
    for (let i = 0; i < order.length; i++) {
      const p = rows[order[i]].spawn;
      mean += p;
      slack += Math.min(p, 1 - p);
      if (Math.abs(p - target) > 1e-9) uniform = false;
      if (i) { const j = Math.floor(rng() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    }
    if (uniform) {
      const n = lo + Math.floor(rng() * (1 + hi - lo));
      for (let i = 0; i < order.length; i++) selected[order[i]] = i < n ? 1 : 0;
      continue;
    }
    const room = lo == null ? 0 : Math.max(0, Math.min(mean - lo, hi - mean, slack));
    const k = room > 0 ? (2 * rng() - 1) * room / slack : 0;
    let offset = rng();
    for (const i of order) {
      const p = rows[i].spawn;
      offset -= p + k * Math.min(p, 1 - p);
      if (offset < 0) { selected[i] = 1; offset += 1; } else selected[i] = 0;
    }
  }
  for (let i = 0; i < rows.length; i++) if (selected[i] === 2) selected[i] = +spawned(rows[i], rng);
  return selected;
}
// Client 1.0.6.5.46221, resources.assets. 每份地点快照中普通保险箱的总数。
// 工厂旧 Id 00160 无法与两个现行 Id 对应。无可靠 Id 的位置等概率、不放回。
// 原始表继续供复核使用，仅为本局替换对应行，组内其余容器仍走原来的抽样。
const SAFE = '578f8782245977354405a1e3';
const safeTemplates = new Set([SAFE, '66acff0a1d8e1083b303f5af', '64d11702dd0cd96ab82c3280']);
const safeDraws = new Map([
  ['factory4_day', [2, [1]]], ['factory4_night', [2, [1]]],
  ['customs', [8, [7]]],
  ['ground_zero', [4, [4,3,4,3,3,2], 'Lootable_00004']],
  ['ground_zero_high', [4, [3,3,2,2,4,3], 'Lootable_00004']],
]);
export function selectRaidContainers(loot, map, rng = Math.random) {
  const plan = safeDraws.get(map);
  // 灯塔 75 个抽屉每份都有 75 条，立交桥 TAR2-2 每份有 74 条、当前场景 72 个。
  // 保留场景实物数量，不再对这些已有空件数分布的容器叠乘 80%。
  const full = map === 'lighthouse' ? '578f87b7245977356274f2cd' :
               map === 'interchange' ? '5ad74cf586f774391278f6f0' : null;
  if (!plan && !full) return selectContainers(loot, rng);
  const rows = loot.containers.slice();
  if (plan) {
    const [size, counts, fixed] = plan, ids = [];
    let pinned = -1;
    rows.forEach((c,i) => {
      if (c.tpl !== SAFE) return;
      if (fixed && c.id === fixed) pinned = i;
      else ids.push(i);
    });
    if (ids.length + (pinned >= 0 ? 1 : 0) !== size || (fixed && pinned < 0)) return selectContainers(loot, rng);
    let n = counts[Math.floor(rng() * counts.length)];
    if (pinned >= 0) { rows[pinned] = {...rows[pinned], spawn:1}; n--; }
    for (let j = 0; j < ids.length; j++) {
      const k = j + Math.floor(rng() * (ids.length - j));
      [ids[j],ids[k]] = [ids[k],ids[j]];
      const i = ids[j];
      rows[i] = {...rows[i], spawn:+(j < n)};
    }
  } else {
    rows.forEach((c,i) => { if (c.tpl === full && c.spawn === 0.8) rows[i] = {...c, spawn:1}; });
  }
  return selectContainers({...loot, containers:rows}, rng);
}
// 黑卡房的墙柜是读卡门后的散落点。46221 的六份快照没有该点的频率。
const OFFICE_DOOR = 'door_Laboratory_Medical_corridor_floor_1_345345';
export function lootDoor(s) {
  return s.behindDoor || (s.id === 'key_5c1d0c5f86f7744bb2683cf0_1' ? OFFICE_DOOR : undefined);
}
// 同一物理点在不同版本的快照中可能使用不同 Id。slotRoll 只关联
// 坐标、姿态、类别都相同且从未同局出现的点。第二列是前面的编号
// 都未抽中时的条件概率，不能直接用边际 prob 再抽一次。
export function selectSpot(s, occupied, rng = Math.random) {
  if (!s.slotRoll) return rng() < s.prob;
  const [group,chance] = s.slotRoll;
  if (occupied.has(group) || rng() >= chance) return false;
  occupied.add(group);
  return true;
}

// 一件物品: 叠放数照原版出现过的数量 (截到本作的堆叠上限); 本作物品库没有这个 key 时返回 null
export function itemFrom(tables, key, rng = Math.random) {
  const d = ITEMS[key]; if (!d) return null;
  const st = tables?.stacks?.[key];
  const count = st?.length && (d.stack > 1 || d.cat === 'money' || d.cat === 'ammo') ? Math.max(1, Math.min(d.stack || Infinity, weighted(st, rng)[0])) : undefined;
  return markRaid(makeItem(key, count));
}
// 只负责已选中的箱子内部。空表与无记录有别：原版零件数必须真空，不能套用旧通用池。
export function rollContainerPC(tables, tpl, rng = Math.random) {
  const t = tables?.c?.[tpl]; if (!t) return null;
  if (!t.items?.length) return [];
  if (t.independent) {
    const hits = [];
    for (const [key, bp] of t.items) if (rng() < bp / 10000 && !ITEMS[key]?.quest) {
      const it = itemFrom(tables, key, rng); if (it) hits.push(it);
    }
    return hits;
  }
  const n = weighted(t.n, rng)[0], out = [];
  for (let i = 0; i < n; i++) { const key = weighted(t.items, rng)[0]; if (ITEMS[key]?.quest) continue; const it = itemFrom(tables, key, rng); if (it) out.push(it); }
  return out;
}
// 只给空保险柜保底。取本柜正权重、非任务物品中单价最低的一种，堆叠仍按原表。
function safeMinimum(tables, pool, rng) {
  let cheapest;
  for (const [key, weight] of pool?.items || []) {
    const d = ITEMS[key];
    if (weight > 0 && d && !d.quest && (!cheapest || d.price < ITEMS[cheapest].price)) cheapest = key;
  }
  return cheapest ? itemFrom(tables, cheapest, rng) : null;
}
// 首次打开缓存整个 Grid，拿完不重抽。码头任务柜、独立池不参与。
export function rollRaidContainer(tables, c, map, rng = Math.random) {
  const items = c.stocked === false ? [] : rollContainerPC(tables, c.tpl, rng) ?? [];
  if (items.length || !safeTemplates.has(c.tpl)) return items;
  const pool = tables?.c?.[c.tpl];
  const it = !pool?.independent && safeMinimum(tables, pool, rng);
  if (it) items.push(it);
  return items;
}

// 先抽旧卡，再按原来的同源互斥规则抽普通物资。移到柜外的卡仍排斥原抽取，
// 但只有门内已经有东西才免保底。补品走相同的坐标、开门限制和拾取流程。
export function rollRaidSpot(tables, s, occupied, loose, rng = Math.random) {
  const wallSafe = s.id === 'labs_office_82' && s.behindDoor === OFFICE_DOOR && s.prob > 0;
  if (wallSafe && loose.some(l => !l.taken && l.behindDoor === OFFICE_DOOR)) return null;
  const blocked = s.skipIf && loose.some(l => s.skipIf.includes(l.addedSpot));
  const hit = !blocked && selectSpot(s, occupied, rng) && rollSpot(tables, s, rng);
  if (!wallSafe || (hit?.item && !ITEMS[hit.item.id]?.quest)) return hit;
  const item = safeMinimum(tables, tables.l[s.cat], rng);
  return item && {item, p:s.p, how:{r:s.r, g:s.g, rr:s.rr}};
}
// 一个散落点刷什么、怎么摆 → {item, p, how: {r, g, rr}}；不受重力的点只刷它自己的物品 (it)，换成替代物时姿态对不上, 改成受重力落下
export function rollSpot(tables, s, rng = Math.random) {
  const own = s.it?.length ? weighted(s.it, rng) : null, item = s.it ? own && itemFrom(tables, own[0], rng) : rollLoosePC(tables, s.cat, rng); if (!item) return null;
  const at = s.gp ? weighted(s.gp.map(g => [g, g.w || 1]), rng)[0] : s;
  return { item, p: at.p, how: own?.[2] ? { rr: 1 } : { r: at.r, g: s.g, rr: s.rr } };
}
export function rollLoosePC(tables, cat, rng = Math.random) {
  const t = tables?.l?.[cat]; if (!t?.items?.length) return null;
  for (let k = 0; k < 4; k++) { const it = itemFrom(tables, weighted(t.items, rng)[0], rng); if (it) return it; }
  return null;
}
