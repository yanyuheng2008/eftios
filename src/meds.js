// meds.js - 药品 / 饮食的使用，照 PC 离线端物品模板 (TestItemTemplates) 的字段 + TestGlobals 的 Health.Effects.Stimulator.Buffs。
// 数据：物品库条目的 med 字段 (物品库按离线端返工后会附上) → 没有就查 assets/items/meds.json (tools/export_health_data.py)。
// 见 PLAN.md「玩家移动 / 体力 / 负重、生命系统、药效照离线端」第三块。用一次 = medUseTime / foodUseTime 秒后 applyMedUse()。
import { ITEMS } from './items.js';
import { PARTS } from './player.js';

export const MEDS = { items: {}, buffs: {}, ready: false };
export function setMeds(doc) { MEDS.items = doc?.items || {}; MEDS.buffs = doc?.buffs || {}; MEDS.ready = true; }
export function loadMeds(url = './assets/items/meds.json') {
  if (MEDS.ready || MEDS.loading) return MEDS.loading;
  return MEDS.loading = fetch(url).then(r => r.ok ? r.json() : null).then(d => { if (d) setMeds(d); }).catch(() => {});
}
const PARENT = { '5448f39d4bdc2d0a728b4568': 'medkit', '5448f3ac4bdc2dce718b4569': 'medical', '5448f3a14bdc2d27728b4569': 'drug',
  '5448f3a64bdc2d60728b456a': 'stim', '5448e8d04bdc2ddf718b4569': 'food', '5448e8d64bdc2dce718b4568': 'drink' };
const SURGERY_PARTS = ['stomach', 'larm', 'rarm', 'lleg', 'rleg'];   // 头 / 胸损毁即死亡
// 模板字段：物品库的 med 字段 (apply_offline_items.py 附的，同一份客户端模板) 优先，缺的字段 (如 parent) 从 meds.json 补
export function medData(key) {
  const d = ITEMS[key]; if (!d) return null;
  const a = MEDS.items[d.id], b = d.med;
  return a && b ? { ...a, ...b } : (b ?? a ?? null);
}
// 类别：模板 _parent → 没有就按字段推断 (饮食有 foodUseTime；医疗包有 hpResourceRate；有增益表 = 兴奋剂；只止痛 = 药)
export function medKind(m) {
  if (!m) return null;
  if (PARENT[m.parent]) return PARENT[m.parent];
  if (m.foodUseTime != null) return m.effects_health?.Hydration?.value > (m.effects_health?.Energy?.value || 0) ? 'drink' : 'food';
  if (m.hpResourceRate > 0) return 'medkit';
  if (m.StimulatorBuffs) return 'stim';
  const D = m.effects_damage || {};
  return D.Pain?.duration > 0 && !D.LightBleeding && !D.HeavyBleeding && !D.Fracture && !D.DestroyedPart ? 'drug' : 'medical';
}
export const isFood = m => { const k = medKind(m); return k === 'food' || k === 'drink'; };
export function useTime(m) { return (isFood(m) ? m.foodUseTime : m.medUseTime) ?? 2; }
// 从拿出来到生效要多久 (离线端 0xcaf1e0): 准备延迟 (TestGlobals Health.Effects.MedEffect 的 *StartDelay) + 用时。
// 要治的部位掉血不到 10 点快 1.2 倍; 手术看手术技能 (surgery = 用时系数); 吃剩一半的只用一半时间。speed = 手术包动画的播放速度 (UseTimeMultiplier 0x22d73d0)
export const START_DELAY = { medkit: 2, drink: 2, food: 1 };
export const INTERRUPT = 2;   // ItemsCommonSettings.ItemRemoveAfterInterruptionTime: 用时过了这么久再停, 按次数的药扣一次
export function medSeconds(m, { body = null, part = null, item = null, firstAid = 1, surgery = 1 } = {}) {
  const delay = START_DELAY[medKind(m)] || 0; if (isFood(m)) return { delay, work: useTime(m) * resourceOf(item, m), speed: 1 };
  const minor = !!body && body.max[part || 'head'] - body.hp[part || 'head'] < 10, cut = !!m.effects_damage?.DestroyedPart && !!part && body?.hp[part] <= 0;
  return { delay, work: useTime(m) / (minor ? 1.2 : 1) * (cut ? surgery : firstAid), speed: (cut ? 1 / surgery : 1) + (minor ? .2 : 0) };
}
// 资源：医疗包 = HP 总量；次数类 = 次数；MaxHpResource 0 = 一次性；饮食一次吃完
export function maxResource(m) { return isFood(m) ? 1 : Math.max(1, m.MaxHpResource || 0); }
export function resourceOf(item, m) { return item?.res ?? maxResource(m); }
const dmgFx = m => m.effects_damage || {};
// 这一次处理哪个部位 (没有可处理的返回 null)。顺序：重出血 → 轻出血 → 骨折 → 损毁 (手术) → 掉血最多的部位 (医疗包)
// only = 只看这一个部位 (健康页把药拖到部位上)：没有能处理的就返回 null
export function medTarget(body, m, res = maxResource(m), only = null, pending = null) {
  const D = dmgFx(m), kind = medKind(m), here = p => (only == null || p === only) && (!pending || pending.has(p));
  for (const type of ['HeavyBleeding', 'LightBleeding']) {
    if (!D[type] || (kind === 'medkit' && res < (D[type].cost || 0))) continue;
    const e = body.effects.find(x => x.type === type && here(x.part)); if (e) return e.part;
  }
  if (D.Fracture && !(kind === 'medkit' && res < (D.Fracture.cost || 0))) { const p = PARTS.find(q => here(q) && body.fracture[q] && body.hp[q] > 0); if (p) return p; }
  if (D.DestroyedPart) { const p = SURGERY_PARTS.find(q => here(q) && body.hp[q] <= 0); if (p) return p; }
  if (kind === 'medkit' && m.hpResourceRate > 0) {
    let best = null, bv = 1; for (const p of PARTS) { const v = body.hp[p] / body.max[p]; if (here(p) && body.hp[p] > 0 && v < bv - 1e-9) { bv = v; best = p; } }
    return best;
  }
  return null;
}
// 现在用这件有没有意义：处理部位的医疗品要有目标；止痛 / 兴奋剂 / 饮食随时能用
export function canUse(body, m, item, only = null) {
  if (!m) return false;
  const k = medKind(m);
  if (k === 'drug' || k === 'stim' || isFood(m)) return true;
  return medTarget(body, m, resourceOf(item, m), only) != null;
}
// 正在用的这一件 (离线端的治疗效果, 每 0.4 秒一跳 0x3e96160): 边用边回血、边喝边补水, 剩余量同时减。止血 / 接骨 / 手术 / 止痛 / 兴奋剂要用完才生效 (applyMedUse)
// 和离线端不同的一处: 离线端先回血再止血, 药不够时血止不住; 这里先给止血接骨留够量 (cureCost), 总量和一次性结算完全一样
const TICK = .4, cureCost = (b, m, part, res) => { let left = res; for (const type of ['HeavyBleeding', 'LightBleeding', 'Fracture']) { const c = dmgFx(m)[type]?.cost || 0; if (c && c <= left && (type === 'Fracture' ? b.fracture[part] : b.hasEffect(type, part))) left -= c; } return res - left; };
export class MedRun {
  // delay / work: medSeconds; part: 治哪里; food: 代谢技能饮食增益倍率
  constructor(player, item, m, { delay = 0, work = 1, part = null, food = 1 } = {}) {
    Object.assign(this, { player, item, m, delay, work, part, food, kind: medKind(m), k: 0, healed: 0, hydration: 0, energy: 0 }); this.res0 = this.res = resourceOf(item, m); this.share = isFood(m) ? this.res0 : 1;   // 喝剩一半的水只补一半
    if (this.kind !== 'medkit' && this.kind !== 'medical') this.part = null;
  }
  // t = 从拿到手上算起的秒数
  advance(t) { this.to(Math.min(this.work, Math.floor((t - this.delay) / TICK + 1e-6) * TICK) / Math.max(this.work, 1e-6)); }
  // 走到第几成 (0 – 1)
  to(k) {
    const d = k - this.k, { player, item, m, part } = this, b = player.body, H = m.effects_health || {}; if (!(d > 1e-9)) return; this.k = k;
    if (this.kind === 'medkit' && part && m.hpResourceRate > 0 && b.hp[part] > 0) { const h = b.heal(part, Math.min(m.hpResourceRate * d, Math.max(0, this.res - cureCost(b, m, part, this.res)))); this.healed += h; this.res -= h; }
    for (const [key, field] of [['hydration', 'Hydration'], ['energy', 'Energy']]) { const v = (H[field]?.value || 0) * this.share * d, was = player[key]; if (v) { player[key] = Math.max(0, Math.min(key === 'energy' ? player.maxEnergy ?? 100 : 100, was + v * (v > 0 ? this.food : 1))); this[key] += player[key] - was; } }
    if (isFood(m)) this.res = this.res0 * (1 - k); if (item && this.res !== this.res0) item.res = Math.round(this.res * 1e4) / 1e4;
  }
}
// 用完一次 (时长到点后调用)。player: Player；item: 物品实例 (剩余量存 item.res)；opts: {run 正在用的 MedRun (没有 = 一次结算), part 指定部位, painkiller 免疫技能止痛时长倍率, food 代谢技能饮食增益倍率, rnd}
// 返回 {kind, part, healed, cured, hydration, energy, surgery, consumed}
export function applyMedUse(player, item, m, opts = {}) {
  const b = player.body, kind = medKind(m), D = dmgFx(m), rnd = opts.rnd || Math.random;
  const run = opts.run || new MedRun(player, item, m, { food: opts.food || 1, part: medTarget(b, m, resourceOf(item, m), opts.part ?? null) }); run.to(1);
  const part = run.part, out = { kind, part, healed: run.healed, cured: 0, hydration: run.hydration, energy: run.energy, surgery: false, consumed: false }; let res = kind === 'medkit' ? run.res : run.res0 - 1;
  if (part) {
    for (const type of ['HeavyBleeding', 'LightBleeding']) {
      if (!D[type] || !b.hasEffect(type, part)) continue;
      const cost = kind === 'medkit' ? D[type].cost || 0 : 0;
      if (res < cost) continue;
      b.removeEffect(type, part); out.cured++; res -= cost;
    }
    if (D.Fracture && b.fracture[part] && b.hp[part] > 0) {
      const cost = kind === 'medkit' ? D.Fracture.cost || 0 : 0;
      if (res >= cost) { delete b.fracture[part]; out.cured++; res -= cost; }
    }
    if (D.DestroyedPart && b.hp[part] <= 0 && SURGERY_PARTS.includes(part)) {
      const P = D.DestroyedPart, cut = (P.healthPenaltyMin + (P.healthPenaltyMax - P.healthPenaltyMin) * rnd()) / 100;
      b.max[part] = Math.max(1, Math.round(b.max[part] * (1 - cut))); b.hp[part] = 1; delete b.fracture[part]; out.surgery = true; out.cured++;
    }
  }
  // 止痛 (Pain.duration；免疫技能延长)、增益表
  if (D.Pain?.duration > 0) b.analgesia = Math.max(b.analgesia || 0, D.Pain.duration * (opts.painkiller || 1));
  if (D.Intoxication) out.cured += b.removeEffect('Intoxication');   // 解毒 (迷宫的绊网 / 尖刺 / 酸液, labyrinth.js): 离线端只有全氟碳 (Perfotoran)
  if (m.StimulatorBuffs && MEDS.buffs[m.StimulatorBuffs]) player.addBuffs(MEDS.buffs[m.StimulatorBuffs], rnd);
  out.consumed = res <= 1e-6;
  if (item && !out.consumed) item.res = Math.round(res * 1000) / 1000;
  return out;
}
// 用到一半停下 (离线端 0x30fccd0): t = 从拿到手上算起的秒数, delay / work 见 medSeconds; run = 正在用的 MedRun (没有就从头补算到 t)
// 准备延迟里停: 什么都不扣。医疗包: 已经回的血算数、扣一样多 (止血接骨要用完才生效)。按次数的 / 一次性的: 过了 2 秒扣一次, 没有效果。
// 饮食: 按比例吃进去; 剩余量按上限取整 → 上限 1 的 (罐头、易拉罐) 开了就没了; 不到 2 秒的把加的能量水分退掉
export function stopMedUse(player, item, m, { t = 0, delay = 0, work = 1, part = null, food = 1, run = null } = {}) {
  run ||= new MedRun(player, item, m, { delay, work, part, food }); run.advance(t); const kind = run.kind, s = run.k * run.work, out = { kind, part: run.part, healed: run.healed, hydration: 0, energy: 0, consumed: false }; if (!(s > 0)) return out;
  if (s > INTERRUPT) { out.hydration = run.hydration; out.energy = run.energy; } else for (const key of ['hydration', 'energy']) player[key] = Math.max(0, Math.min(key === 'energy' ? player.maxEnergy ?? 100 : 100, player[key] - run[key]));
  const max = Math.max(1, m.MaxResource || 1), res = isFood(m) ? Math.floor(run.res * max + 1e-6) / max : kind === 'medkit' ? Math.floor(run.res + 1e-6) : run.res0 - (s > INTERRUPT ? 1 : 0);
  out.consumed = res <= 1e-6; if (item && !out.consumed && res !== resourceOf(item, m)) item.res = Math.round(res * 1000) / 1000; return out;
}
// 格子右下角 (离线端 0xc62de0): 药和上限大于 1 的食物写「剩余/上限」; 一次性的不写
export function medCount(item) {
  const m = medData(item?.id); if (!m) return ''; const food = isFood(m), max = food ? m.MaxResource : m.MaxHpResource; return max > (food ? 1 : 0) ? Math.round(resourceOf(item, m) * (food ? max : 1)) + '/' + max : '';
}
// ---------- 随身药 (触屏「医疗」键 / 环形圈 / V 键, 本项目的便捷功能, 原版没有) ----------
// 只认战术胸挂和口袋里直接放着的 (背包、安全箱、小盒子里的都不算), 吃喝不算
export function handyMeds(loadout) {
  const out = [];
  for (const g of [loadout?.rigGrid, loadout?.pockets]) for (const {item} of g?.items || []) {
    if (ITEMS[item.id]?.cat !== 'med' || g.canMove?.(item) === false) continue;
    const m = medData(item.id);
    if (m && !isFood(m)) out.push(item);
  }
  return out;
}
export const CRITICAL = { part: .5, total: .45 };   // 头或胸低于一半、或全身低于 45% = 有生命危险
export const critical = b => ['head', 'thorax'].some(p => b.hp[p] < b.max[p] * CRITICAL.part) || b.total() < b.totalMax() * CRITICAL.total;
const row = it => ({ it, m: medData(it.id) }), isKit = r => medKind(r.m) === 'medkit', cures = (r, t) => !!dmgFx(r.m)[t], left = r => resourceOf(r.it, r.m);
// 没受伤时哪件最要紧: 能止大出血的医疗包 → 医疗包 → 止大出血 → 止小出血 → 手术包 → 夹板 → 止痛 → 其它
const rank = r => medKind(r.m) === 'stim' ? 8 : isKit(r) ? cures(r, 'HeavyBleeding') ? 0 : 1 : cures(r, 'HeavyBleeding') ? 2 : cures(r, 'LightBleeding') ? 3 : cures(r, 'DestroyedPart') ? 4 : cures(r, 'Fracture') ? 5 : dmgFx(r.m).Pain?.duration > 0 ? 6 : 7;
// 按保命的先后挑一件: 大出血 → 头胸或全身血量危险 → 小出血 → 坏掉的肢体 → 骨折 → 疼 → 掉血。
// 返回 {item, why}: why = 现在要治什么; 空 = 身上没什么可治 (item 仍给最保命的那件, 图标用)。一件药都没有 → null; 要治的没药 → 往下找下一样
export function bestMed(body, items) {
  const rows = items.map(row).filter(r => r.m); if (!rows.length) return null;
  const can = r => medTarget(body, r.m, left(r)) != null, first = (want, prefer) => rows.filter(want).sort((a, c) => prefer(a) - prefer(c))[0]?.it, by = t => first(r => cures(r, t) && medKind(r.m) !== 'stim' && can(r), r => (isKit(r) ? 1e6 : 0) + left(r)), heal = () => first(r => isKit(r) && r.m.hpResourceRate > 0 && can(r), r => -left(r));
  const steps = [[() => body.hasEffect('HeavyBleeding'), '止大出血', () => by('HeavyBleeding')], [() => critical(body), '保命', heal], [() => body.hasEffect('LightBleeding'), '止小出血', () => by('LightBleeding')],
    [() => SURGERY_PARTS.some(p => body.hp[p] <= 0), '手术', () => by('DestroyedPart')], [() => PARTS.some(p => body.fracture[p] && body.hp[p] > 0), '接骨折', () => by('Fracture')],
    [() => body.inPain?.(), '止痛', () => first(r => dmgFx(r.m).Pain?.duration > 0, r => medKind(r.m) === 'stim' ? 1e6 : left(r))], [() => PARTS.some(p => body.hp[p] > 0 && body.hp[p] < body.max[p]), '回血', heal]];
  for (const [need, why, pick] of steps) if (need()) { const item = pick(); if (item) return { item, why }; }
  return { item: [...rows].sort((a, c) => rank(a) - rank(c) || left(c) - left(a))[0].it, why: '' };
}
export function pickMed(body, items) { const r = bestMed(body, items); return r?.why ? r.item : null; }
// 剩余量: 医疗包写剩多少点 (几个加起来), 能用几次的写次数, 一次性的写件数; 「×」后面 = 还能用几次
export function medAmount(items) {
  const rows = items.map(row).filter(r => r.m); if (!rows.length) return ''; const sum = Math.round(rows.reduce((n, r) => n + left(r), 0));
  return isKit(rows[0]) ? (rows.length > 1 ? rows.length + '个 ' : '') + sum : '×' + sum;
}
// 环形圈的格子: 同一种合并, 用的时候先用剩得最少的那件; 顺序 = 要紧的在前
export function medStacks(items) {
  const by = new Map(); for (const it of items) { if (!by.has(it.id)) by.set(it.id, []); by.get(it.id).push(it); }
  return [...by.values()].map(list => { const rows = list.map(row).sort((a, c) => left(a) - left(c)); return { item: rows[0].it, items: list, amount: medAmount(list), rank: rank(rows[0]) }; }).sort((a, c) => a.rank - c.rank);
}
// 选中时写的两行: 治什么、几秒 (急救 / 手术技能改用时)
export function medLabel(item, bonuses = {}) {
  const m = medData(item.id), D = dmgFx(m), k = medKind(m), out = []; if (D.HeavyBleeding) out.push('大出血'); if (D.LightBleeding) out.push('小出血'); if (D.Fracture) out.push('骨折'); if (D.DestroyedPart) out.push('坏掉的肢体'); if (k === 'medkit') out.push('回血'); if (D.Pain?.duration > 0) out.push(`止痛 ${D.Pain.duration} 秒`); if (k === 'stim') out.push('兴奋剂');
  const s = (START_DELAY[k] || 0) + useTime(m) * (D.DestroyedPart && k !== 'medkit' ? bonuses.surgery || 1 : bonuses.firstAid || 1); return { cures: out.join(' · ') || ITEMS[item.id].name, secs: '用时 ' + (s < 10 ? s.toFixed(1).replace(/\.0$/, '') : Math.round(s)) + ' 秒' };
}
