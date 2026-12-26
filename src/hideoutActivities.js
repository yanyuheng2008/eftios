// 保留本地数据明确给出的配方、档位、时长和计量单位。快照没有官方服务器
// 的随机选池、整套修复公式和缩圈曲线，以下三项为本作实现，不将其当作原版掉率。
import { AREA, HIDEOUT, areaLevel, hideoutState, tick, vitals, bonusSum, slotItems,
  hmZoneBoost, nextLevel, haveCount } from './hideout.js';
import { stationRules, stationGrid, canOffer, validOfferingGroup, failed, movable, ownerOf } from './hideoutStorage.js';
import { ITEMS, BY_ID, makeItem, itemValue } from './items.js';
import { markRaid } from './itemTree.js';
import { transaction } from './inventory.js';
import { skillLevel, train } from './progression.js';

const choose = (list, rng) => list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
const signature = ids => ids.slice().sort().join('/');

// 仪式圈：供品可以逐件取回，确认后一次性消耗。奖品只生成一次，不随刷新/读档重掷。
export function ritualQuote(p) {
  const grid = stationGrid(p, AREA.CULTIST), c = stationRules()?.ritual;
  if (!grid || !c) return failed('仪式圈尚未建造');
  const ritual = p.hideout.ritual;
  if (ritual.job) return failed('已有进行中的仪式');
  const items = grid.items.map(e => e.item);
  if (!items.length || items.length > 5 || items.some(it => !canOffer(it) || !grid.canMove(it)))
    return failed('请放入 1 至 5 件可供奉的单件物品');
  if (!validOfferingGroup(ritual, items))
    return failed('该供品仅限未使用的完整专属组合，不能混放或用于随机仪式');
  const key = signature(items.map(it => ITEMS[it.id].id));
  // 有三组相同的供品对应多种礼物。选池按组合，不把后列的分支覆盖掉。
  const all = c.directRewards.filter(r => signature(r.requiredItems) === key && (r.repeatable || !ritual.used.includes(key)));
  const matches = all.filter(r => r.reward.every(k => BY_ID[k])), match = matches[0];
  if (all.length && !match) return failed('本地缺少该组合的专属奖励，未消耗供品');
  const values = items.map(it => Math.max(1, Math.floor(itemValue(it)))), value = values.reduce((a,b) => a+b,0);
  const duration = match?.craftTimeSeconds ?? c.craftTimeThresholds.find(r => value >= r.min && value <= r.max)?.craftTimeSeconds;
  if (!duration) return failed('没有匹配此价值的仪式档位');
  return { ok: true, key, value, seconds: duration, match, matches, high: values.some(n => n >= c.highValueThresholdRub) };
}
function rollGifts(p, q, rng) {
  const c = stationRules().ritual;
  if (q.match) {
    const selected = choose(q.matches,rng);
    return { seconds: selected.craftTimeSeconds, rewards: selected.reward };
  }
  const boost = slotItems(p, AREA.CULTIST).some(Boolean) ? (1 + hmZoneBoost(p)) * HIDEOUT.settings.cultistAmuletBonusPercent / 100 : 0;
  const { min, max } = c.rewardPriceMultiplierMinMax;
  let budget = Math.floor(q.value * (min + (max-min)*rng()) * (1+boost)), seconds = q.seconds;
  const pool = Object.values(ITEMS).filter(d => d.price > 0 && d.price <= budget && !d.noPool && !d.noRandomSupply && !d.quest &&
    d.sub !== 'Dogtags' && !['money','quest','case'].includes(d.cat) && c.filter.has(d.id));
  const rewards = [];
  if (q.high && q.value >= c.hideoutCraftSacrificeThresholdRub && rng() < c.bonusChanceMultiplier) {
    const wanted = new Set();
    for (const area of HIDEOUT.areas) for (const r of nextLevel(p,area.type)?.req.items || []) {
      if (haveCount(p,r) < r.n) wanted.add(r.tpl);
    }
    const missing = pool.filter(d => wanted.has(d.id));
    if (missing.length) {
      const d = choose(missing,rng);
      rewards.push(d.id); budget -= d.price; seconds = c.hideoutTaskRewardTimeSeconds;
    }
  }
  while (rewards.length < c.maxRewardItemCount && budget > 0) {
    const fits = pool.filter(d => d.price <= budget);
    if (!fits.length) break;
    // 预算内挑几次，保留最接近预算的礼物。此分布不是原服概率。
    let best = choose(fits,rng);
    for (let i=1; i<c.maxAttemptsToPickRewardsWithinBudget; i++) {
      const d = choose(fits,rng); if (d.price > best.price) best = d;
    }
    rewards.push(best.id); budget -= best.price;
  }
  return { seconds, rewards };
}
export function startRitual(p, now = Date.now(), rng = Math.random) {
  const q = ritualQuote(p); if (!q.ok) return q;
  const { seconds, rewards } = rollGifts(p,q,rng);
  if (!rewards?.length || rewards.some(k => !BY_ID[k])) return failed('没有匹配的礼物，未消耗供品');
  const items = rewards.map(k => markRaid(makeItem(BY_ID[k].key,1)));
  const ritual = p.hideout.ritual;
  ritual.job = { start: now, end: now + seconds*1000, delivered: false, items };
  if (q.match && !q.match.repeatable) ritual.used.push(q.key);
  ritual.grid.items.length = 0;
  return { ok: true, seconds };
}
// 离开再回来才能收到礼物。切换面板、按秒刷新、读生产列表不会提前投递。
export function onEnterBunker(p, now = Date.now()) {
  const job = hideoutState(p).ritual?.job;
  if (!job || job.delivered || now < job.end) return false;
  job.delivered = true; return true;
}
export function collectRitual(p, now = Date.now()) {
  const ritual = hideoutState(p).ritual, job = ritual?.job;
  if (!job || now < job.end || !job.delivered) return failed('请等待仪式结束并重新进入藏身处');
  if (!job.items.length || job.items.some(it => !ITEMS[it.id])) return failed('礼物暂不可用，已保留');
  if (!transaction([p.stash], () => job.items.every(it => p.stash.add(it)))) return failed('仓库空间不足，礼物已保留');
  ritual.job = null;
  return { ok: true, items: job.items };
}

// 健身房：不向界面传送可重领的奖励。每次按下立即消耗体征、写技能，
// 第一组动作后记录本轮疲劳。中途离开或读旧的界面引用不能再次结算。
const active = new WeakMap();
export function gymStatus(p, now = Date.now()) {
  const q = stationRules()?.gym;
  if (!q || areaLevel(p,q.area) < q.areaLevel) return failed('健身房尚未建造');
  if (active.has(p)) return failed('正在训练');
  if (p.hideout.gym.until > now) return { ...failed('肌肉酸痛'), until: p.hideout.gym.until };
  const v = vitals(p), need = q.requirements.find(r => r.type === 'Health');
  if (v.energy < need.energy || v.hydration < need.hydration) return failed('能量和水分均需达到 ' + need.energy);
  if (v.hp.larm <= 0 || v.hp.rarm <= 0 || v.fracture?.larm || v.fracture?.rarm) return failed('手臂受伤，暂时无法训练');
  return { ok: true };
}
export function startWorkout(p, now = Date.now()) {
  tick(p,now);
  const status = gymStatus(p,now); if (!status.ok) return status;
  const session = { index: 0, hits: 0, points: {}, ended: false };
  active.set(p,session);
  return { ok: true, session };
}
export function endWorkout(p, session) {
  if (!session || active.get(p)!==session) return false;
  session.ended = true; active.delete(p); return true;
}
// progress = 剩余半径比。X 是目标半径，Y 是允许的半径误差。UI 和判定共用同一刻度。
export function workoutRing(index, elapsed) {
  const e = stationRules().gym.quickTimeEvents[index]; if (!e) return null;
  const t = (elapsed-e.startDelay) * e.speed, { x, y } = e.successRange;
  return { radius: Math.max(0,Math.min(1,1-t)), center:x, band:y,
    waiting:t<0, expired:t>1+1e-8, hit:t>=0 && t<=1+1e-8 && Math.abs(1-t-x)<=y, rest:e.endDelay };
}
export function attemptRep(p, session, index, elapsed, now = Date.now(), rng = Math.random) {
  if (!session || active.get(p)!==session || index!==session.index || !Number.isFinite(elapsed)) return failed('本次动作已结束');
  const ring = workoutRing(index,elapsed);
  if (!ring || ring.waiting) return failed('尚未开始');
  const q = stationRules().gym, result = q.results, g = p.hideout.gym, v = vitals(p);
  const effect = ring.hit ? result.singleSuccessEffect : result.singleFailEffect;
  v.energy = Math.max(0,v.energy+effect.energy); v.hydration = Math.max(0,v.hydration+effect.hydration);
  const rewards = effect.rewardsRange, total = rewards.reduce((n,r)=>n+r.weight,0);
  let weight = rng()*total;
  const reward = rewards.find(r=>(weight-=r.weight)<0) || rewards.at(-1);
  let points = 0;
  if (reward.type === 'Skill') {
    const id=reward.skillId, skill=skillLevel(p.career,id);
    points = reward.levelMultipliers.filter(q=>skill>=q.level).at(-1).multiplier;
    const before = p.career.skills[id] || 0;
    train(p.career,id,points);
    points = (p.career.skills[id] || 0) - before;
    session.points[id] = (session.points[id] || 0) + points;
  }
  session.index++; if (ring.hit) session.hits++;
  g.reps = session.index; g.hits = session.hits;
  g.injury = reward.type === 'GymArmTrauma';
  g.until = now + result.finishEffect.rewardsRange.find(r=>r.type==='MusclePain').time * 1000;
  if (reward.result === 'Exit' || session.index >= q.quickTimeEvents.length || !v.energy || !v.hydration) endWorkout(p,session);
  return { ok:true, hit:ring.hit, ended:session.ended, injury:g.injury, skill:reward.skillId, points };
}

// 卫生间 / 工作台：耗用对应套件，不折现、不调用商人的付费维修。遵守现有耐久上限。
const armorPart = d => d.gear || d.gearPart || ['helmet','armor','rig','face','eyewear'].includes(d.cat);
export function repairOptions(p, ty) {
  const gun = ty===AREA.WORKBENCH;
  if (!areaLevel(p,ty) || !stationRules() || !gun && ty!==AREA.LAVATORY) return null;
  const cfg = stationRules().kits[gun?'Firearms':'Armor'], rows = [], kits = [];
  const boost = bonusSum(p,gun?'RepairWeaponBonus':'RepairArmorBonus');
  for (const e of p.stash.walk()) {
    if (!movable(e)) continue;
    const it=e.item, d=ITEMS[it.id]; if (!d) continue;
    if (d.id===cfg.tpl) { kits.push({ item:it, left:Math.max(0,Math.min(cfg.capacity,it.res??cfg.capacity)) }); continue; }
    if (gun ? d.cat!=='weapon' : !armorPart(d)) continue;
    const damaged=[];
    for (const x of [it,...(!gun && d.gear ? Object.values(it.mods||{}) : [])]) {
      const max = Math.min(ITEMS[x?.id]?.dur || 0, x?.durMax ?? Infinity);
      if (max>0 && x.dur>=0 && x.dur<max) damaged.push({ item:x, max });
    }
    if (!damaged.length) continue;
    const amount = damaged.reduce((s,v)=>s+v.max-v.item.dur,0);
    rows.push({ item:it, damaged, amount, cost:Math.max(1,Math.ceil(amount/(cfg.quality*(1+boost)))) });
  }
  return { kits, rows, boost, cfg };
}
export function repairWithKit(p, ty, it, now = Date.now()) {
  tick(p,now);
  const o = repairOptions(p,ty), row = o?.rows.find(r=>r.item===it);
  if (!row) return failed('物品未损坏、已锁定或区域未开放');
  const kit = o.kits.filter(k=>k.left>=row.cost).sort((a,b)=>a.left-b.left)[0];
  if (!kit) return failed('缺少剩余点数足够的维修套件');
  if (!ownerOf(p,it) || !ownerOf(p,kit.item)) return failed('物品已移动');
  kit.item.res = kit.left - row.cost;
  for (const part of row.damaged) {
    part.item.dur = part.max;
    delete part.item.armor; delete part.item.armorDur;
  }
  return { ok:true, cost:row.cost };
}
