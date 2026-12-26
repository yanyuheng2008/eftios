// magload.js - 战局里压弹 / 退弹一发一发来, 照离线端 (依据和地址全在 analysis/magload/REPORT.md)。仓库里仍是点一下就好 (用户同意的例外)。
//   每发秒数 = (100 − 弹匣训练% + 弹匣 LoadUnloadModifier) ÷ 100 × 0.85 (退弹 0.3)
//   弹匣训练精英: 压弹时从第三发起每发再快 1%, 最快到四成; 退弹没有这条
//   同一时间只有一个: 开始压 / 退 / 检查另一个弹匣, 前一个就停。关背包就停, 已经压进去 / 退出来的算数。
// 每次只搬一发。退弹时来源可以是搜出的容器或尸体，搬之前重新验证来源及目标。
import { ITEMS, makeItem } from './items.js';
import { MAG, capacity, feed, ammoType, appendRounds } from './itemTree.js';
import { BASE, LOOSE, MODS } from './magloadData.js';
import { fitsSlot } from './workshop.js';
import { lootAmmoAccess } from './ammoPack.js';

const ELITE = 51, PER_LEVEL = .6, FLOOR = .4, CEIL = 10;   // 每级 0.6%: 原版 MagDrillsLoadSpeed / UnloadSpeed
export const TEXT = { attached: '不能向已安装的弹匣内装弹', none: '找不到合适的弹匣', empty: '无已载弹的弹匣', full: '弹匣已满', ammo: '您没有任何匹配的弹药' };   // 离线端原文 (ch.json)

// 这种子弹装不装得进: 弹匣里已有弹就只认同口径
export function fitsRound(mag, d) {
  const f = feed(mag), now = ammoType(mag);
  return d?.cat === 'ammo' && !!f && (now ? d.type === now : (ITEMS[f.id]?.types || [ITEMS[mag.id]?.ammo]).includes(d.type));
}
export function roundTime(kind, mag, level = 0) {
  return Math.max(.01, (100 - PER_LEVEL * level + (MODS[ITEMS[feed(mag)?.id]?.id] || 0)) / 100 * BASE[kind]);
}
// 枪上装的是能拆下来的弹匣
export const removableMag = gun => { const m = ITEMS[gun?.id]?.mounts?.[MAG] && gun.mods?.[MAG]; return m && !ITEMS[m.id].internal ? m : null; };
// 按换弹键能不能直接往里压散弹: 固定弹仓 / 管式 / 转轮 / 直接上膛的能; 可拆弹匣只有 M700、SVT 这几把能
export function looseReload(gun) {
  const d = ITEMS[gun?.id]; if (!d || !capacity(gun)) return false;
  return !d.mounts?.[MAG] || !!ITEMS[gun.mods?.[MAG]?.id]?.internal || LOOSE.includes(d.id);
}
const magSocket = gun => { const slot = ITEMS[gun?.id]?.mounts?.[MAG]; return slot && !ITEMS[gun.mods?.[MAG]?.id]?.internal ? { name: MAG, owner: gun, slot, child: gun.mods?.[MAG] } : null; };
// 仍按战局拆装规则先卸可拆弹匣。优先留在原箱 / 已搜开的敌方格子；只有放不下时才用随身格。
export function detachLootMag(workshop, other, grid, gun) {
  const at=magSocket(gun);
  if (!at?.child || !lootAmmoAccess(workshop,other,grid,gun) || workshop.busy(at.child) || workshop.blocked(at)) return false;
  const destinations=grid.worn ? other.openGrids() : [grid];
  const row=grid.worn ? {item:gun,slot:grid.worn} : {item:gun,grid};
  return workshop.rework(row,[...destinations,...workshop.loadout.grids()],[gun],{
    edit:()=>{delete gun.mods[MAG];},
    put:()=>destinations.some(g=>g.add(at.child)) || !!workshop.loadout.add(at.child)
  });
}
export function spareMags(gun, loadout) {
  const socket = magSocket(gun); if (!socket) return [];
  return [...loadout.walk()].filter(({ item, grid }) => ITEMS[item.id].cat === 'magazine' && !ITEMS[item.id].internal && grid?.canMove(item) && fitsSlot(gun, socket, item)).map(r => r.item);
}
// 按了换弹键但换不了: 为什么, 该怎么办
export function reloadHint(w, loadout) {
  const gun = w.item, ammo = loadout.ammoCount(ITEMS[gun.id].ammo) > 0; if (!magSocket(gun)) return capacity(gun) ? TEXT.ammo : '请先装入兼容弹匣';
  const spare = spareMags(gun, loadout); if (spare.some(m => m.loaded > (gun.loaded || 0))) return '备用弹匣和枪上的配件冲突，装不上';   // 放不下旧弹匣不会到这里: 旧的丢脚下, 照样换 (weapons.startReload)
  if (spare.some(m => m.loaded)) return '没有更满的备用弹匣';
  if (spare.length) return TEXT.empty + (ammo ? '，先在背包里给弹匣装弹' : '');
  return TEXT.none + (ammo && gun.mods?.[MAG] ? '，可以在背包里卸除弹匣再装弹' : '');
}
// 出战前: 带了散弹、却没有一只压满的备用弹匣的枪 (这些枪在战局里要先压弹才能换弹)
export const needMags = loadout => loadout.guns.filter(gun => magSocket(gun) && !looseReload(gun) && loadout.ammoCount(ITEMS[gun.id].ammo) > 0 && !spareMags(gun, loadout).some(m => m.loaded >= capacity(m)));
export function sortieHint(loadout) {
  const list = needMags(loadout).map(gun => (ITEMS[gun.id].short || ITEMS[gun.id].name).trim()); if (!list.length) return '';
  return '「' + list.join('」「') + '」没有压满的备用弹匣，战局里压弹要花时间';
}

export class MagLoad {
  // workshop: 查东西还在不在自己手里; level: 弹匣训练等级; onStep(一发搬完, {fresh: 格子有增减, 要重画}); onEnd({kind, mag, n, why})
  constructor(workshop, { level = () => 0, onStep = null, onEnd = null, other = null } = {}) { Object.assign(this, { workshop, level, onStep, onEnd, other }); this.job = null; }
  get mag() { return this.job?.mag || null; }
  get progress() { const j = this.job; return j ? Math.min(1, (j.n + Math.min(1, j.t / j.wait)) / Math.max(1, j.total)) : 0; }
  // 够得着的、现在能拿走的子弹堆。only.item = 只用拖过来的那一堆 (可能在箱子 / 尸体里), only.key = 只用这一种
  *stacks(mag, only) {
    const ok = (g, it) => !!g?.entry(it) && g.canMove(it) && it.count > 0 && fitsRound(mag, ITEMS[it.id]);
    if (only?.item) { const g = [only.grid, ...this.workshop.inputs()].find(g => g?.entry(only.item)); if (ok(g, only.item)) yield [g, only.item]; return; }
    for (const g of this.workshop.inputs()) for (const { item } of g.items) if ((!only?.key || item.id === only.key) && ok(g, item)) yield [g, item];
  }
  room(mag) { return capacity(mag) - (mag.loaded || 0); }
  source(kind,mag,only) {
    if (!only?.source) return this.workshop.owned(mag);
    if (kind==='unload' && lootAmmoAccess(this.workshop,this.other,only.source,mag)) return {grid:only.source,loot:true};
    return null;
  }
  // 能不能开始: 返回空字符串 = 能, 否则是原因
  why(kind, mag, only = null) {
    if (!feed(mag)?.rounds || !this.source(kind,mag,only)) return '物品正在使用';
    if (removableMag(mag)) return TEXT.attached + '，先卸除弹匣';
    if (kind === 'unload') return mag.loaded ? '' : '弹匣是空的';
    return this.room(mag) <= 0 ? TEXT.full : this.stacks(mag, only).next().done ? TEXT.ammo : '';
  }
  start(kind, mag, only = null) {
    const why = this.why(kind, mag, only); if (why) return why; this.stop('replaced');
    const level = this.level() || 0, first = roundTime(kind, mag, level); let have = 0; if (kind === 'load') for (const [, it] of this.stacks(mag, only)) have += it.count;
    this.job = { kind, mag, only, n: 0, total: kind === 'load' ? Math.min(have, this.room(mag)) : mag.loaded, first, wait: first, next: first, t: 0, fast: kind === 'load' && level >= ELITE }; return '';
  }
  stop(why = 'stopped') { const j = this.job; if (!j) return; this.job = null; this.onEnd?.({ kind: j.kind, mag: j.mag, n: j.n, why }); }
  advance(dt) {
    let j = this.job; if (!j || !(dt > 0)) return; j.t += dt;
    while (this.job === j && j.t >= j.wait) {
      j.t -= j.wait; j.wait = j.next; if (j.fast) j.next = Math.min(CEIL, Math.max(j.first * FLOOR, j.next - j.first * BASE.progress / 100));   // 离线端先开始数下一发、再减时间, 所以头两发一样长
      const r = this.step(j); if (typeof r === 'string') return this.stop(r);
      j.n++; this.workshop.onAmmo?.(j.kind === 'load' ? 'loaded' : 'unloaded', 1); this.onStep?.({ ...r, kind: j.kind, mag: j.mag, n: j.n });
      if (this.job === j && (j.kind === 'load' ? this.room(j.mag) <= 0 : !j.mag.loaded)) return this.stop('done');
    }
  }
  step({ kind, mag, only }) {
    const row = this.source(kind,mag,only); if (!row || removableMag(mag)) return 'gone';
    if (kind === 'load') {
      if (this.room(mag) <= 0) return 'done'; const at = this.stacks(mag, only).next().value; if (!at) return 'ammo'; const [g, it] = at;
      if (it.count > 1) it.count--; else if (!g.remove(it)) return 'ammo';
      appendRounds(mag, [{ id: it.id, count: 1, ...(it.foundInRaid && { foundInRaid: true }) }]); return { id: it.id, stack: it, fresh: !g.entry(it) };
    }
    const f = feed(mag), top = f.rounds.at(-1); if (!top) return 'done'; const it = makeItem(top.id, 1); if (top.foundInRaid) it.foundInRaid = true;
    const grids = row.loot ? this.workshop.loadout.grids() : this.workshop.outputs(row.grid);
    if (!(row.loot ? this.workshop.loadout.add(it) : grids.some(g => g.add(it)))) return 'space';
    if (--top.count <= 0) f.rounds.pop(); return { id: it.id, stack: null, fresh: grids.some(g => g.entry(it)) };   // 没有新占一格 = 并进了原来那堆
  }
}
