// items.js - 物品目录 (运行时从 assets/items/itemdb.json 载入; 名称/类别/价格源自 SPT 数据, 玩法数值为本项目设定) 与掉落表
import { CASES, GRID_SIZES } from './storageData.js';
import { restoreItem, markRaid, partValue } from './itemTree.js';
import { applySizes } from './itemSize.js';
import { THROWABLE_ITEMS } from './throwablesData.js';
import { applyGearMounts, outfit, bare } from './gearMods.js';
export const ITEMS = {};          // key -> 定义 (key: 精选物品用短名如 ak74n, 其余用模板 id)
export const BY_ID = {};          // 模板 id -> 定义
// PvE Icebreaker accessKeys. The older offline special-slot allow-list
// predates this item. It occupies one special slot, or 2×2 in the stash.
export const SUDAK_TUDAK='6a8c4c7999baf8bd5802f7fe';
// 门锁、读卡器和详情窗共用同一计数。模板 uses 是上限，实例 used 是已用次数。
// 仅旧实例没有 used 时才读旧的剩余值，不能用它覆盖已落盘的消耗。
export function keyRemaining(item) {
  const max = ITEMS[item?.id]?.uses;
  if (!(max > 0)) return Infinity;
  const left = Number.isInteger(item.used) ? max - item.used : Number.isInteger(item.uses) ? item.uses : max;
  return Math.max(0, Math.min(max, left));
}
export const LOOT_TABLES = {};    // 表名 -> [[key, 权重], ...]
export let CONTAINER_LOOT = {};
export const LOOSE_LOOT = {
  loot_canned_food_drink: 'food', loot_mix_food_med_ammo: 'mixed', loot_food: 'food', fast_food: 'food', loot_mods: 'mods', loot_tool: 'tools',
  loot_med: 'med', loot_electron: 'tech', loot_ammo: 'ammo', loot_closh: 'junk', loot_shelter_building_items: 'tools', loot_money: 'money',
  LootGarbage: 'junk', loot_small_jeverly_money: 'valuables', loot_oli: 'tools', loot_fast_food: 'food', food_zone: 'food', loot_tushenka: 'food',
  loot_drink: 'food', arm_cloth_head: 'gear', loot_housestuff: 'junk', loot_electron_sup: 'tech', loot_food_zone: 'food', loot_food_simple: 'food',
  loot_building: 'tools', loot_ammo_rare: 'ammo', Loot: 'mixed', Tools: 'tools', ammomod: 'ammo', loot_shelter_electr: 'tech', Smalltools: 'tools', info: 'valuables',
  loot_mod_common: 'mods', loot_med11: 'med', food_drink_drugs: 'food', ammobox: 'ammo', loot_mod: 'mods', loot_buhlo: 'food', fuel: 'tools', jew: 'valuables', loot_house: 'junk', GunrackSpawn: 'weapons',
};

import { tubes, launcherExclusions } from './underbarrelData.js';
import { G as gen1, gun as aa12, parts as aa12Parts } from './aa12Gen1Data.js';
export function addWorkbench(db,index) {
  // 兼容表在文件里按内容去重 (mounts.<槽>.allow = lists 的下标), 这里换回数组
  for(const row of [...Object.values(index.weapons),...Object.values(index.parts)]) for(const m of Object.values(row.mounts || {})) if(typeof m.allow==='number') m.allow=index.lists[m.allow];
  for(const [key,fields] of Object.entries(index.weapons)) if(db[key]) Object.assign(db[key],fields);
  Object.assign(db,index.parts);
  // Keep the original factory price and the existing magazine records. Only
  // this receiver moves from a fixed body to the three-slot Gen 1 layout.
  if(db.aa12?.id===gen1&&index.weapons.aa12&&db[aa12.build.mod_magazine[0]]){
    Object.assign(db.aa12,structuredClone(aa12));
    Object.assign(db,structuredClone(aa12Parts));
    // 46221 两代共用这两组候选。二代保留自己的机匣、瞄具槽和出厂装配。
    const second=db['67124dcfa3541f2a1f0e788b'];
    for(const name of ['mod_stock','mod_barrel']){
      const mount=second?.mounts?.[name],allow=aa12.mounts[name].allow;
      if(mount&&allow.every(id=>db[id]?.piece))
        second.mounts={...second.mounts,[name]:{...mount,allow:allow.slice()}};
    }
  }
  for (const [id,t] of Object.entries(tubes)) {
    const row=db[id];
    if (!row) continue;
    // Keep the existing economy category and sources. The loose part uses its own rig mesh.
    Object.assign(row,{piece:[id],tube:t,stats:t.stats,raid:false,conflicts:t.conflicts});
    for (const key of t.hosts) if (db[key]?.mounts) {
      const slots=Object.entries(db[key].mounts).filter(([k])=>k!=='mod_launcher');
      slots.splice(t.positions[key],0,['mod_launcher',{allow:[id]}]);
      db[key].mounts=Object.fromEntries(slots);
    }
  }
  // ConflictingItems is directional. Only add exclusions present on the host itself.
  for(const [key,launcher] of launcherExclusions) {
    const host=db[key];
    if(host && db[launcher]?.tube && !host.conflicts?.includes(launcher))
      host.conflicts=[...(host.conflicts || []),launcher];
  }
  for(const [key,v] of Object.entries(index.ergoPenalty || {})) if(db[key]) db[key].ergoPenalty=v;   // 护甲类对持枪人机工效的惩罚 (%), 离线端 weaponErgonomicPenalty
  return db;
}
export async function loadItemDB(url = './assets/items/itemdb.json') {
  const response = await fetch(url);
  if (!response.ok) throw Error(`服务器返回 HTTP ${response.status}，请重试。`);
  const db = await response.json();
  let zh = {}, zhFull = {};
  if (!/^(data:|blob:)/.test(String(url))) {
    const base = new URL(url, globalThis.location?.href || import.meta.url);
    const offline = await fetch(new URL('../weapons/offline/catalog.json', base));
    if (offline.ok) {
      const catalog = await offline.json();
      for (const [key, row] of Object.entries(catalog.items)) db[key] = { ...db[key], ...row };
      const index = await fetch(new URL('../weapons/offline/workbench.json',base));
      if (!index.ok) throw Error('武器装配目录加载失败');
      addWorkbench(db,await index.json());
    }
    zh = await fetch(new URL('names_zh.json', base)).then(r => r.ok ? r.json() : {}).catch(() => ({}));
    zhFull = await fetch(new URL('names_zh_full.json', base)).then(r => r.ok ? r.json() : {}).catch(() => ({}));
  }
  for (const [key,row] of Object.entries(THROWABLE_ITEMS)) db[key]={...db[key],...row};
  for (const [key,row] of Object.entries(CASES)) db[key]={...row};
  for (const [key,dims] of Object.entries(GRID_SIZES)) if (db[key]) Object.assign(db[key],dims);
  // 中文短名 (tools/build_zh_short_names.py: 官方短名里的英文型号 + 中文类名), 英文原名留在 shortEn; 收纳箱也在内, 所以放在 CASES 之后
  for (const [key, short] of Object.entries(zh)) if (db[key]) { db[key].shortEn ??= db[key].short; db[key].short = short; }
  for (const [key, name] of Object.entries(zhFull)) if (db[key]) { db[key].nameEn ??= db[key].name; db[key].name = name; }   // 官方全称也是英文的, 手工译名
  applyGearMounts(db);   // 护甲的插板槽、头盔的附件槽 (gearMods.js)
  applySizes(db);   // 枪和配件占几格、进哪个枪槽 (离线端)
  for (const k in ITEMS) delete ITEMS[k];
  for (const k in BY_ID) delete BY_ID[k];
  for (const [key, d] of Object.entries(db)) { d.key = key; if (d.cat === 'weapon') d.dur ??= 100; ITEMS[key] = d; BY_ID[d.id] = d; }   // 枪的耐久: 离线端模板全是 100, 打一发掉一点 (malfunction.shotWear)
  buildTables();
  return ITEMS;
}
// 权重: 越贵越少见
const wgt = (d, k = 1) => Math.max(0.2, k * 120 / Math.sqrt(Math.max(50, d.price)));
// 专属首领物品不能由通用科技箱、衣服、保险箱或 PMC 的通用额外掉落生成。
const ENCOUNTER_LOOT = new Set(['69bb3f7df94327bc0f0230c9','675aaae1dcf102478202c537']);
function buildTables() {
  const T = LOOT_TABLES; for (const k in T) delete T[k];
  // Some later items are only sourced by a specific encounter. A broad fallback
  // category on a generic container must not silently create a second source.
  const all = Object.values(ITEMS).filter(d => !d.noContainerFallback && !d.quest && !ENCOUNTER_LOOT.has(d.id));
  T.med = all.filter(d => d.cat === 'med').map(d => [d.key, wgt(d)]);
  T.food = all.filter(d => d.cat === 'food').map(d => [d.key, wgt(d)]);
  T.ammo = all.filter(d => d.cat === 'ammo').map(d => [d.key, 10]);
  T.tech = all.filter(d => ['Electronics', 'Energy elements', 'Info items'].includes(d.sub)).map(d => [d.key, wgt(d)]);
  T.tools = all.filter(d => ['Tools', 'Building materials', 'Household materials', 'Flammable materials'].includes(d.sub)).map(d => [d.key, wgt(d)]);
  T.valuables = all.filter(d => ['Valuables', 'Medical supplies'].includes(d.sub)).map(d => [d.key, wgt(d, 0.8)]).concat([['dollar', 12], ['euro', 6]]);
  T.money = [['rouble', 70], ['dollar', 10], ['euro', 5]];
  T.weapons = all.filter(d => d.cat === 'weapon').map(d => [d.key, wgt(d)]);
  T.weapons.push(...all.filter(d => d.cat === 'knife' && d.loot).map(d => [d.key, wgt(d)]));   // 模板 RarityPvE 能刷的几把刀
  T.mods = all.filter(d=>d.piece&&!d.tube).map(d=>[d.key,wgt(d)]);
  T.gear = all.filter(d => ['armor', 'helmet', 'backpack', 'rig', 'headset', 'face', 'eyewear'].includes(d.cat)).map(d => [d.key, wgt(d)]);
  T.junk = all.filter(d => ['Others', 'Household materials'].includes(d.sub) || d.key === 'tape' || d.key === 'crackers').map(d => [d.key, 10]);
  T.keys = all.filter(d => d.cat === 'key').map(d => [d.key, 1]);
  for (const k of Object.keys(T)) if (!T[k].length) T[k] = [['tape', 1]];
  CONTAINER_LOOT = {
    drawer_metal_looting: { tables: [['money', 3], ['junk', 3], ['tools', 2], ['med', 1], ['valuables', 1], ['keys', 0.3]], n: [1, 3], time: 3, label: '抽屉' },
    drawer_wood_looting:  { tables: [['money', 3], ['junk', 3], ['tools', 2], ['valuables', 1], ['keys', 0.3]], n: [1, 3], time: 3, label: '抽屉' },
    sportbag_looting:     { tables: [['med', 2], ['food', 3], ['junk', 2], ['gear', 1], ['ammo', 1]], n: [1, 4], time: 4, label: '旅行包' },
    cashregister_looting: { tables: [['money', 10], ['valuables', 1]], n: [1, 2], time: 2.5, label: '收银机' },
    woodbox_looting:      { tables: [['weapons', 4], ['ammo', 6], ['gear', 2], ['mods', 3]], n: [1, 3], time: 5, label: '武器箱' },
    industrialbox_looting:{ tables: [['tools', 6], ['tech', 2], ['junk', 2]], n: [1, 4], time: 4, label: '工具箱' },
    techno_box_looting_01:{ tables: [['tech', 8], ['tools', 1]], n: [1, 3], time: 4, label: '电脑机箱' },
    jacket_looting:       { tables: [['money', 4], ['junk', 3], ['med', 1], ['valuables', 1], ['keys', 0.5]], n: [1, 2], time: 2, label: '夹克' },
    safe_looting:         { tables: [['money', 5], ['valuables', 5], ['keys', 1]], n: [2, 4], time: 6, label: '保险箱' },
    looting_body_extended:{ tables: [['ammo', 3], ['med', 3], ['food', 2], ['junk', 2]], n: [1, 3], time: 4, label: '尸体' },
  };
}
export function pickWeighted(list, rng = Math.random) { let s = 0; for (const e of list) s += e[1]; let r = rng() * s; for (const e of list) { r -= e[1]; if (r <= 0) return e[0]; } return list[list.length - 1][0]; }
export function rollTable(name, rng = Math.random) {
  if (name === 'mixed') name = pickWeighted([['food', 3], ['med', 2], ['ammo', 2]], rng);
  const id = pickWeighted(LOOT_TABLES[name] || LOOT_TABLES.junk, rng);
  return markRaid(makeItem(id));
}
let uid = 1;
// 读档时先保留所有旧编号，再修复早期存档中的重号。交易界面和局内新拾取判定都依赖 uid。
// 这里只扫描刚解析的存档，在迁移、补发配件等可能造出新物品的操作之前调用。
export function restoreItemUids(profile) {
  const seen = new Set(), conflicts = [];
  function visit(entry) {
    if (!entry || typeof entry !== 'object') return;
    if (typeof entry.id === 'string' && Object.hasOwn(entry, 'uid')) {
      const n = entry.uid;
      // 为后续发放留出安全整数空间，异常编号不能把计数器推到精度上限。
      if (!Number.isSafeInteger(n) || n < 1 || n >= 2 ** 52 || seen.has(n)) conflicts.push(entry);
      else { seen.add(n); uid = Math.max(uid, n + 1); }
    }
    for (const child of Object.values(entry)) visit(child);
  }
  visit(profile);
  for (const item of conflicts) item.uid = uid++;
  return conflicts.length;
}
export function makeItem(id, count) {
  const d = ITEMS[id]; if (!d) throw new Error('unknown item ' + id); const it = { uid: uid++, id, count: 1 };
  // Same-version M3_default preset 62975de85c32d414f8797433 explicitly starts in single/pump mode.
  if (id === 'm3') it.fireMode = 1;
  if (d.cat === 'ammo') it.count = count ?? Math.min(d.stack, Math.max(5, Math.round(d.stack * (0.2 + Math.random() * 0.8))));
  else if (d.cat === 'money') it.count = count ?? (id === 'rouble' ? Math.round((2000 + Math.random() * 28000) / 100) * 100 : id === 'dollar' || id === 'euro' ? Math.round(20 + Math.random() * 300) : 1);
  // 46221 rshg2_std: one fixed chambered cartridge, no detachable or internal magazine.
  else if (id === '676bf44c5539167c3603e869') {
    it.loaded = 0;
    it.patron_in_weapon = makeItem('67446fdd752be02c220f27b3', 1);
  }
  else if (d.cat === 'weapon') it.loaded = Math.round(d.mag * Math.random());
  else if (['armor', 'helmet', 'face', 'eyewear', 'rig'].includes(d.cat) && d.dur > 0) it.dur = Math.round(d.dur * (0.3 + Math.random() * 0.7));   // rig: 离线端带插板的胸挂 (tools/apply_offline_items.py)
  else if (d.gearPart && d.dur > 0) it.dur = Math.round(d.dur * (0.3 + Math.random() * 0.7));
  if (d.gear) outfit(it, it.dur !== undefined && d.dur ? it.dur / d.dur : 0.3 + Math.random() * 0.7);   // 插板和护甲一样新旧
  if (count !== undefined) it.count = count;
  return restoreItem(it);
}
export function itemValue(it) { const d = ITEMS[it.id]; if (d.gear) return bare(d, x => x.price) * (it.dur !== undefined ? 0.4 + 0.6 * it.dur / d.dur : 1) + Object.values(it.mods || {}).reduce((n, c) => n + itemValue(c), 0); return d.build || d.piece ? partValue(it) : d.cat === 'money' ? it.count * d.price : d.price * (it.count || 1) * (it.dur !== undefined ? 0.4 + 0.6 * it.dur / d.dur : 1); }
export function rollContainer(type) {
  const c = CONTAINER_LOOT[type] || CONTAINER_LOOT.drawer_metal_looting; const n = c.n[0] + Math.floor(Math.random() * (c.n[1] - c.n[0] + 1)); const out = [];
  for (let i = 0; i < n; i++) { if (Math.random() < 0.3) continue; out.push(rollTable(pickWeighted(c.tables))); }
  return out;
}
// 兼容旧存档: 不存在的 key 映射
export const LEGACY = { bp_small: 'rig_scav', bp_med: 'bp_berkut', bp_big: 'bp_berkut', rig_s: 'rig_scav', rig_m: 'rig_blackrock', armor4: 'armor6b13', armor5: 'armor6b13', ssh68: 'untar', juice: 'cola', chocolate: 'crackers', battery: 'wires', powerbank: 'wires', cpu: 'gpu', ssd: 'gpu', phone: 'wires', gold: 'bitcoin', lion: 'tushonka', cigs: 'tape', lighter: 'tape', toolkit: 'bolts', gaspipe: 'nuts', paint: 'nuts', keycard: 'rouble' };
