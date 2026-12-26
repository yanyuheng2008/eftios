// itemInfoRows.js - 物品详情窗里写什么 (只算内容, 不碰界面)。
// 条目、顺序、什么时候不写: PC 离线端各类物品构造函数里加属性的代码 (GameAssembly.dll, 地址表见 analysis/stash_offline/REPORT.md)。
// 规则: 值是 0 的不写 (0x15f2e30); 改善写蓝、变差写红 (tone 1 / -1), 后坐 / 精度 / 发热 / 耐久损耗是越小越好。
// 模板数值、说明和类别在 assets/items/iteminfo.json (tools/export_item_info.py), 第一次打开详情窗时才载入。
import { ITEMS, keyRemaining } from './items.js';
import { capacity, feed, ammoType, sockets, mounted, hasChamber, chamberRound } from './itemTree.js';
import { gunStats, RANGES } from './gunstats.js';
import { itemWeight, loadWeights } from './weight.js';
import { loadBallistics } from './ballistics.js';
import { magAmount, magCheck } from './magcheck.js';
import { medData, useTime, isFood, resourceOf, MEDS, loadMeds } from './meds.js';
import { buffText, buffGood } from './healthModel.js';
import { SKILL_LIST } from './progressionData.js';
import { armorClass, durability, gearSlotName, isPlate, WORN_PLATE } from './gearMods.js';

export const INFO = { items: {}, types: [], zones: {}, mats: {}, cal: {}, malfMax: .5, ready: false };
export function setItemInfo(doc) { if (doc) Object.assign(INFO, doc, { ready: true }); return INFO; }
export const loadItemInfo = (url = './assets/items/iteminfo.json') => INFO.promise ||= fetch(url).then(r => r.ok ? r.json() : Promise.reject(Error('物品说明载入失败'))).then(setItemInfo).catch(e => { INFO.promise = null; console.warn(e); return INFO; });
// 大厅里重量 / 弹道 / 药品表平时进战局才载, 详情窗要用就一起载
export const loadInfo = () => Promise.all([loadItemInfo(), loadWeights(), loadBallistics(), loadMeds()]);
export const infoOf = item => { const d = ITEMS[item?.id]; return INFO.items[d?.id] || INFO.items[d?.key] || {}; };
export const describeItem = item => infoOf(item).d || ITEMS[item.id].desc || '';
export const typeOf = item => INFO.types[infoOf(item).t] || '';

// 槽位名: 官方中文 (ch.json MOD_*), 本地化里没有的按同一叫法补
const SLOTS = { magazine: '弹匣', stock: '枪托', pistol_grip: '握把', pistolgrip: '握把', barrel: '枪管', muzzle: '膛口', handguard: '护木', gas_block: '导气箍', reciever: '机匣',
  sight_rear: '照门', sight_front: '准星', scope: '瞄准镜', foregrip: '前握把', mount: '基座', bipod: '两脚架', charge: '拉机柄', tactical: '战术配件', trigger: '扳机', hammer: '击锤', catch: '卡笋', stock_axis: '枪托转轴', launcher: '榴弹发射器' };
export const slotKey = slot => slot.replace(/^mod_/, '').replace(/_akms$/, '').replace(/_\d+$/, '');
export const slotLabel = slot => SLOTS[slotKey(slot)] || gearSlotName(slot) || slotKey(slot);

const FIRE = { single: '单发', fullauto: '全自动', burst: '三连发', doubleaction: '双动式', doublet: '双发', semiauto: '半自动' };
const PLATES = { front_plate: '前插板', back_plate: '后插板', left_side_plate: '左插板', right_side_plate: '右插板' };
const TYPE = { Light: '轻型', Heavy: '重型' }, RICO = ['低', '中等', '高'];
const CURES = { LightBleeding: '止住多处轻微出血', HeavyBleeding: '止住多处大出血', Fracture: '移除骨折状态', Contusion: '移除脑震荡状态', Pain: '移除疼痛状态', Intoxication: '移除毒性状态', RadExposure: '移除辐射暴露状态', DestroyedPart: '修复损毁的部位' };
const trim = (v, n = 1) => String(+(+v).toFixed(n)), pct = (v, n = 1) => trim(v * 100, n) + '%', signed = v => (v > 0 ? '+' : '') + trim(v, 2), secs = v => trim(v, 2) + ' 秒';
export const kg = v => trim(v, v < 1 ? 3 : 2) + ' 千克';
const clamp01 = v => Math.min(1, Math.max(0, v));

// 弹匣故障率: 按全部弹匣里最大的那个分六档 (0x13a3890: 0, <1/6, <2/6, <4/6, <5/6, 其余)
export function malfText(v, max = INFO.malfMax) {
  const NAMES = ['无', '很低', '低', '中等', '高', '很高'];
  return NAMES[!(v > 0) ? 0 : v < max / 6 ? 1 : v < max * 2 / 6 ? 2 : v < max * 4 / 6 ? 3 : v < max * 5 / 6 ? 4 : 5];
}
const caliber = code => INFO.cal[code] || '';
const nameOfCal = (type, code) => caliber(code) || Object.values(ITEMS).find(d => d.cat === 'ammo' && d.type === type)?.name.split(' ')[0] || type || '—';

// 枪的六条属性条 [图标, 名称, 值, 显示, 从, 到, 越小越好] (构造函数 0x409d1a0 的顺序: 人机工效 / 精准度 / 瞄准射程 / 垂直后坐 / 水平后坐 / 膛口初速)
function gunBars(item) {
  const s = gunStats(item), b = gunStats({ id: item.id, mods: {} }); if (!s) return [];
  const row = (icon, name, v, base, show, [a, z], less = false) => {
    const at = x => clamp01((x - a) / (z - a)), good = less ? v <= base : v >= base;
    return { icon, name, value: show(v), at: at(v), base: at(base), tone: at(v) === at(base) ? 0 : good ? 1 : -1 };
  };
  return [row('Ergonomics', '人机工效', s.ergo, b.ergo, v => trim(v), RANGES.ergo), row('CenterOfImpact', '精准度', s.moa, s.moaBase, v => v.toFixed(2) + ' MOA', RANGES.moa, true),
    row('SightingRange', '瞄准射程', s.sight, b.sight, v => trim(v, 0), RANGES.sight), row('Recoil_Up', '垂直后坐力', s.up, b.up, v => trim(v, 0), RANGES.up, true),
    row('Recoil_Back', '水平后坐力', s.back, b.back, v => trim(v, 0), RANGES.back, true), row('Velocity', '膛口初速', s.velocity, b.velocity, v => trim(v, 0) + ' 米/秒', RANGES.velocity)];
}

// 一件物品的全部条目: { bars 属性条, rows 两列小格, wide 占满一行的小格 }
export function infoRows(item) {
  const d = ITEMS[item.id], a = infoOf(item).a || {}, z = infoOf(item).z, bars = [], rows = [], wide = [];
  const add = (icon, name, value, tone = 0) => rows.push({ icon, name, value: String(value), tone }), sign = (v, less) => Math.sign(less ? -v : v);
  // 装备拖累 (0x30819e0): 移动 / 转向 / 人机, 都是百分比
  const burden = () => { if (a.move) add('changeMovementSpeed', '移动速度影响', a.move + '%', sign(a.move)); if (a.turn) add('changeTurningSpeed', '转向速度影响', a.turn + '%', sign(a.turn)); if (a.ergo) add('Ergonomics', '人机工效', a.ergo + '%', sign(a.ergo)); };
  const whole = durability(item);   // 护甲: 软甲 + 装着的插板合计
  if (whole ? whole.max : item.dur !== undefined || d.dur > 0 && d.cat !== 'weapon') { const now = whole ? whole.cur : Math.round((item.dur ?? d.dur) * 10) / 10, max = whole ? whole.max : d.dur; bars.push({ icon: 'Durability', name: '耐久度', value: now + '/' + max, at: clamp01(now / max), base: clamp01(now / max), tone: 0, dur: true }); }

  if (d.cat === 'weapon') {
    bars.push(...gunBars(item));
    const round = ITEMS[feed(item)?.rounds?.at(-1)?.id];
    add('weapFireType', '开火模式', (a.fire || [d.auto ? 'fullauto' : 'single']).map(f => FIRE[f] || f).join('、'));
    add('ammoCaliber', '口径', nameOfCal(d.ammo, a.cal));
    add('bFirerate', '射速', (a.rpm || d.rpm || '—') + ' 发/分'); if (a.dist) add('bEffDist', '有效射程', a.dist + ' 米');
    if (capacity(item)) add('icon_info_magsize', '弹匣余量', magAmount(item) + (round && seen(item) ? ' ' + (round.short || round.name) : ''));
    if (hasChamber(item)) {
      const c=ITEMS[chamberRound(item)?.id];
      add('ammoCaliber','枪膛', c ? '1/1 '+(c.short || c.name) : '空膛');
    }
  } else if (d.cat === 'ammo') {   // 0x12870e0
    if (d.dmg) add('icon_info_max_ammo_damage', '威力', (a.pellets ? a.pellets + ' × ' : '') + d.dmg);
    if (d.pen) add('icon_info_ammo_penetration_power', '穿透力', d.pen);
    add('icon_info_caliber', '口径', nameOfCal(d.type, a.cal));
    if (a.pellets) add('icon_info_ammo_projectile_count', '弹片数量', a.pellets);
    if (a.speed) add('icon_info_bulletspeed', '子弹初速', a.speed + ' 米/秒');
    if (a.acc) add('icon_info_centerofimpact', '精准度', a.acc + '%', sign(a.acc)); if (a.recoil) add('Recoil_Back', '后坐力', a.recoil, sign(a.recoil, true));
    if (a.light) add('icon_info_bloodloss', '造成轻微出血的概率', signed(a.light * 100) + '%'); if (a.heavy) add('icon_info_bloodloss', '造成大出血的概率', signed(a.heavy * 100) + '%');
  } else if (d.pack) {   // 弹药包: 里面是什么、几发
    const r = ITEMS[d.pack[0]]; add('icon_info_magsize', '弹药数量', d.pack[1]); if (r) { add('icon_info_caliber', '口径', nameOfCal(r.type, infoOf({ id: r.key }).a?.cal)); wide.push({ icon: 'icon_info_caliber', name: '里面的弹药', value: r.name + ' ×' + d.pack[1] }); }
  } else if (d.cat === 'mod' || d.cat === 'magazine') {   // 0x586b00, 弹匣再加 0x27f2a00
    if (a.raid !== undefined) add('icon_info_raidmoddable', '可以在战局中改装', a.raid ? '是' : '否');
    if (a.dist) add('icon_info_distance', '有效射程', a.dist); if (a.loud) add('icon_info_loudness', '开火声音', a.loud);
    if (a.acc) add('Accuracy', '精准度', a.acc + '%', sign(a.acc)); if (a.recoil) add('Recoil_Back', '后坐力', a.recoil + '%', sign(a.recoil, true));
    if (a.ergo) add('Ergonomics', '人机工效', a.ergo, sign(a.ergo)); if (a.vel) add('Velocity', '膛口初速', a.vel + '%', sign(a.vel)); if (a.sight) add('SightingRange', '瞄准射程', a.sight);
    if (a.burn) add('icon_info_fragile', '耐久损耗', pct(a.burn), sign(a.burn, true)); if (a.heat) add('icon_info_heating', '发热', pct(a.heat), sign(a.heat, true)); if (a.cool) add('icon_info_cooling', '冷却', pct(a.cool), sign(a.cool));
    if (a.coi) add('CenterOfImpact', '基础精准度', trim(a.coi * 100 / 2.9089, 2) + ' MOA');
    if (a.zoom) add('OpticCrate', '瞄具放大', a.zoom.map(v => trim(v)).join(' / ') + '×');
    if (d.cat === 'magazine') {
      add('icon_info_magsize', '最大数量', d.mag);
      if (a.load) add('icon_info_usetime', '装卸速度修正', signed(a.load) + '%', sign(a.load, true)); if (a.check) add('icon_info_usetime', '检查速度修正', signed(a.check) + '%', sign(a.check, true));
      if (a.malf) add('icon_info_status', '无法上弹几率', malfText(a.malf));
      add('icon_info_magsize', '现在装着', magAmount(item));
      const types = d.types || []; if (types.length) wide.push({ icon: 'ammoCaliber', name: '可用口径', value: types.map(t => nameOfCal(t)).join('、') });
      if (seen(item) && item.rounds?.length) wide.push({ icon: 'icon_info_caliber', name: '弹药（最上面的先打）', value: item.rounds.slice().reverse().map(r => (ITEMS[r.id].short || ITEMS[r.id].name) + ' ×' + r.count).join('、') });
    }
  } else if (d.cat === 'knife') {   // 0x23f6e40
    if (a.radius) add('icon_info_distance', '攻击半径', a.radius + ' 米'); if (a.slash) add('icon_info_damage', '挥砍伤害', a.slash); if (a.stab) add('icon_info_damage', '刺击伤害', a.stab);
  } else if (d.cat === 'grenade') {   // 0x25c5170: 爆炸延迟 / (接触引信、+0x164 两项官方中文里没有名字, 不写) / 爆炸半径 (值按最小半径判, 0 的不写) / 破片总计
    if (a.fuse) add('icon_info_usetime', '爆炸延迟', secs(a.fuse)); if (a.near) add('icon_info_distance', '爆炸半径', trim(a.near) + ' - ' + trim(a.far) + ' 米'); if (a.frag) add('icon_info_ammo_projectile_count', '破片总计', a.frag);
  } else if (d.cat === 'med' || d.cat === 'food') meds(item, d, a, add, wide);
  else if (d.cat === 'key') { if (d.uses) add('key_uses', '剩余次数', keyRemaining(item) + '/' + d.uses); else add('key_uses', '剩余次数', '不限');
    for (const [map, n] of Object.entries(infoOf(item).k || {})) add('keys', '能开的门', map + ' ' + n + ' 扇'); }
  else if (item.dogtag) { const t = item.dogtag; add('icon_info_nickname', '昵称', t.name); add('icon_info_faction', '阵营', t.side); add('icon_info_lvl', '等级', t.level); }

  if (z) {   // 护甲 0x33c2290 / 0x37531a0: 部位 / 跳弹 / 等级 / 材质 / 类型; 固定的软甲写在这里, 能拆的插板另成一行
    const soft = z.filter(r => !r.k), zones = [...new Set(soft.flatMap(r => r.z))].map(k => INFO.zones[k] || k);
    if (zones.length) wide.push({ icon: 'armorZone', name: '防护区域', value: zones.join('、') });
    if (infoOf(item).r !== undefined) add('ricochet', '跳弹概率', RICO[infoOf(item).r]);
    const main = soft[0] || !d.gear && z[0];
    // 与物品格统一显示已装组件的最高标称等级，同时明确各插板的方向和剩余耐久。
    const rating = whole ? armorClass(item) : main?.c;
    if (rating) add('armorClass', '防弹级别', rating);
    if (whole) {
      const softLevels = [...new Set(soft.map(s => s.c).filter(Boolean))].sort((a,b) => a-b);
      if (softLevels.length) add('armorClass', '软甲级别', softLevels.join(' / '));
      for (const slot of Object.keys(d.mounts).filter(isPlate)) {
        const part = item.mods[slot], def = ITEMS[part?.id];
        const state = !def ? '空' : part.dur === 0 ? '已损毁' : def.cls + '级 · ' + (part.dur ?? def.dur) + '/' + def.dur;
        add('armorClass', gearSlotName(slot) || slot, state);
      }
    }
    if (main) { add('armorMaterial', '装备材质', INFO.mats[main.m] || main.m); if (TYPE[main.t]) add('ArmorType', '护甲类型', TYPE[main.t]); }
  }
  if (['armor', 'helmet', 'face', 'eyewear', 'rig', 'backpack', 'headset'].includes(d.cat)) burden();
  if (a.blind) add('BlindnessProtection', '防闪光眼部防护', pct(a.blind));
  if (d.gw) add('icon_info_containerparams', '容器大小', (d.parts ? d.parts.reduce((n, p) => n + p[2] * p[3], 0) : d.gw * d.gh) + ' 格');
  if (d.cat === 'money' || d.stack > 1) add(d.cat === 'money' ? 'icon_info_moneysum' : 'icon_info_magsize', d.cat === 'money' ? '数量' : '一组数量', item.count > 1 || d.cat === 'money' ? (item.count || 1) + '/' + d.stack : d.stack);
  return { bars, rows, wide };
}
// 弹匣里的明细只有知道的时候才写: 战局里捡来的要先检查过
const seen = item => !magCheck() || magCheck().checked(item);

function meds(item, d, a, add, wide) {   // 用时 0xb76e50, 次数 0x31d8fd0, 水分 / 能量 / 兴奋剂效果 0x18f9b50
  const m = medData(item.id) || d.med; if (!m) return; const food = isFood(m);
  add('icon_info_usetime', food ? '食物使用时间' : '治疗耗时', secs(useTime(m)));
  if (m.MaxHpResource > 1) add('hpResource', 'HP回复量', trim(resourceOf(item, m), 0) + '/' + m.MaxHpResource);
  for (const [k, icon, name] of [['Hydration', 'icon_info_hydration', '水分'], ['Energy', 'icon_info_energy', '能量']]) { const v = m.effects_health?.[k]?.value; if (v) add(icon, name, signed(v), Math.sign(v)); }
  for (const [k, e] of Object.entries(m.effects_damage || {})) wide.push({ icon: k === 'Pain' || k === 'Contusion' ? 'icon_info_pain' : 'icon_info_removeblodloss', name: CURES[k] || k,
    value: [e.cost > 0 ? '消耗 ' + e.cost : '', e.duration > 0 ? '持续 ' + e.duration + ' 秒' : ''].filter(Boolean).join('，') });
  for (const b of MEDS.buffs[m.StimulatorBuffs] || []) {
    const x = { type: b.BuffType, value: b.Value, skill: b.SkillName }, name = buffText(x, id => SKILL_LIST.find(s => s.id === id)?.name || { Memory: '记忆力' }[id] || id);
    wide.push({ icon: 'icon_info_pain', name, tone: buffGood(x) ? 1 : -1, value: [b.Chance < 1 ? pct(b.Chance, 0) + ' 几率' : '', b.Delay > 1 ? '延迟 ' + b.Delay + ' 秒' : '', b.Duration > 0 ? '持续 ' + b.Duration + ' 秒' : ''].filter(Boolean).join('，') });
  }
}

// 下面那排槽位: 枪和配件列出全部槽 (装着的能点开), 护甲列出插板
export function infoSlots(item) {
  const d = ITEMS[item.id], plates = (infoOf(item).z || []).filter(r => r.k);
  if (d.gear) return [...sockets(item)].map(s => ({ label: slotLabel(s.name), key: slotKey(s.name), child: s.child, gear: s, plateSlot: isPlate(s.name), depth: s.path.length, hint: '空' }));   // 能拆装的插板 / 头盔附件
  if (plates.length) return plates.map(r => ({ label: PLATES[r.k] || '插板', plate: r, text: r.c + ' 级', hint: (INFO.mats[r.m] || r.m) + ' · 耐久 ' + r.d }));
  if (!d.mounts) return [];
  return [...sockets(item)].filter(s => s.name !== 'patron_in_weapon').map(s => ({ label: slotLabel(s.name), key: slotKey(s.name), child: s.child, required: !!s.slot.required, depth: s.path.length }));
}
// 「与以下物品兼容」(0x37fc460 等): 手上现有的东西里哪些能和它配。返回定义, 不重复
export function compatible(item, owned) {
  const d = ITEMS[item.id], out = new Map(), fits = (host, id) => Object.values(host.mounts || {}).some(m => m.allow?.includes(id));
  for (const it of owned) {
    const q = ITEMS[it.id]; if (!q || q === d || out.has(q)) continue;
    const ok = d.cat === 'ammo' ? q.cat === 'weapon' && q.ammo === d.type || q.cat === 'magazine' && q.types?.includes(d.type)
      : q.cat === 'ammo' ? d.cat === 'weapon' ? d.ammo === q.type : d.cat === 'magazine' && !!d.types?.includes(q.type) : fits(q, d.key) || fits(d, q.key);
    if (ok) out.set(q, it);
  }
  return [...out.values()];
}
export const totalWeight = item => {
  let w = itemWeight(item) || infoOf(item).w || 0;
  const m = feed(item); if (m?.rounds?.length && !seen(item)) w -= itemWeight(m) - itemWeight({ ...m, rounds: [] });   // 没检查过的弹匣按空的算, 不然能从重量反推还剩几发
  const walk = g => { for (const { item: it } of g?.items || []) if (!g.hidden?.(it)) { w += itemWeight(it); walk(it.contents); } };
  walk(item.contents); return w;
};
export const partCount = item => [...mounted(item)].length;
