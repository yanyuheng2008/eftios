// exitreq.js - 有条件的撤离点 (离线端 ExfiltrationRequirement): 付费车 TransferItem、和 Scav 协同 ScavCooperation
// 数据: quests/extracts.json 里 on: 1 的那几条 (tools/build_quests.py OPEN_EXITS), pay = [物品模板, 数量]、flags 含 coop。
// 规则 (地点 base 的 exits):
//   * 付费车: 人站在车旁, 身上带够现金 → 「移交 卢布 (5,000)」→ 车等 ExfiltrationTime 秒 (SharedTimer, 60 秒) 才开;
//     开的时候人在车旁就走, 不在就把人落下, 这个撤离点没了。钱从身上扣, 仓库 / 账户里的不算, 付了不退。
//   * 交一件东西就能走 (Individual + TransferItem, 迷宫「阿里阿德涅之线」): 交了以后这个点一直能用, 每次照常站满 ExfiltrationTime 秒; 东西不退。
//   * 协同: 撤离区里要同时有 PMC 和 Scav 两边的人 (活着的)。
// 取舍: 单机没有别的玩家, 协同认的是 Bot: PMC 局 = 有活的 Scav (不算首领一伙) 站在区里, Scav 局 = 有活的 PMC 站在区里。
import { ITEMS } from './items.js';
import { Flares } from './flare.js';
import { liteExit } from './spawns.js';
import { climbGap, liveHint } from './mechs.js';
const inPoly = (P, x, z) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) if ((P[i][1] > z) !== (P[j][1] > z) && x < (P[j][0] - P[i][0]) * (z - P[i][1]) / (P[j][1] - P[i][1]) + P[i][0]) c = !c; return c; };
// 人在不在触发区里 (离线端是盒子; 脚底往上 0.9 米那一点, 上下放宽半米)
export const inZone = (e, p) => inPoly(e.zone.poly, p.x, p.z) && p.y + .9 > e.zone.y0 - .5 && p.y + .9 < e.zone.y1 + .5;
const nameOf = tpl => Object.entries(ITEMS).find(([k, d]) => (d.id || k) === tpl)?.[0];
export const cashOf = (loadout, key) => loadout.allItems().reduce((s, it) => s + (it.id === key ? it.count || 1 : 0), 0);
// Personal extraction time belongs to one uninterrupted stay. Vehicle
// timers remain authoritative and are applied in ExitReqs.update().
export function stepExtraction(raid,exit,dt){
  if(!exit||raid.player.body.dead){
    raid.countingExit=null;raid.extractT=0;return false;
  }
  if(raid.countingExit&&raid.countingExit!==exit&&
      !raid.exitReqs?.list?.some(r=>r.e===exit&&r.paid&&!r.solo))raid.extractT=0;
  raid.countingExit=exit;
  raid.extractT+=dt;
  return raid.extractT+1e-9>=(exit.time??8);
}
// 从身上扣 n 个: 先扣小堆
export function takeCash(loadout, key, n) {
  if (cashOf(loadout, key) < n) return false;
  for (const it of loadout.allItems().filter(it => it.id === key).sort((a, b) => (a.count || 1) - (b.count || 1))) { const k = Math.min(n, it.count || 1); n -= k; if (k >= (it.count || 1)) loadout.remove(it); else it.count -= k; if (!n) break; }
  return true;
}
export class ExitReqs {
  constructor(raid, list) {
    this.raid = raid; this.list = []; this.flares = new Flares(raid);
    for (const e of list || []) {
      if (e.zone) e.near = p => inZone(e, p); if (e.waitT) e.time = e.waitT;
      // 攀岩者之路 (PassageRequirement Reference: 冰镐 + 伞绳、不能穿护甲)。有机关表的图 (储备站) 由 mechs.linkExits 接, 没有的 (海岸线) 在这里接
      if (!e.power && liteExit(raid.map?.spawns, e)?.req === 'Reference') { e.power = () => !climbGap(raid.loadout); liveHint(e, () => climbGap(raid.loadout) || ''); }
      const coop = e.flags?.includes('coop'); if (!e.pay && !coop) continue;
      // Payment/cooperation is an additional requirement, never a replacement
      // for a source event gate (e.g. the Icebreaker helicopter arriving).
      const sourcePower = e.power?.bind(e), hint = Object.getOwnPropertyDescriptor(e,'hint'), hintNow = e.hintNow;
      const sourceHint = () => typeof hintNow === 'function' ? hintNow.call(e) : hint?.get ? hint.get.call(e) : hint?.value || '';
      const r = { e, paid: false, left: 0, coop, solo: e.individualTransfer === true || !!e.flags?.includes('secret') }; this.list.push(r);
      if (e.pay) {
        r.key = nameOf(e.pay[0]); r.n = e.pay[1]; r.tip = `移交 ${ITEMS[r.key]?.name || '物品'} (${r.n.toLocaleString('en-US')})`;
        e.power = () => (!sourcePower || sourcePower()) && r.paid;
        liveHint(e, () => !r.paid ? r.tip : sourcePower && !sourcePower() ? sourceHint() : '');
      } else {
        e.power = () => (!sourcePower || sourcePower()) && this.together(e);
        liveHint(e, () => sourcePower && !sourcePower() ? sourceHint() : raid.scavMode ? '与PMC合作以撤离' : '与Scav合作以撤离');
      }   // ch.json: EXFIL_Cooperate_Scav / _PMC
    }
  }
  together(e) { return this.raid.bots.some(b => b.alive && !b.boss && (this.raid.scavMode ? !!b.pmc : !b.pmc) && inZone(e, b)); }
  // 站在付费车旁边、还没付: 可以交钱
  get usable() { const at = this.raid.exitAt; return at?.open ? this.list.find(r => r.e === at && r.key && !r.paid) || null : null; }
  pay(r) {
    if (!r||r!==this.usable||this.raid.ended||this.raid.player?.body?.dead) return { ok: false, text: '' }; if (!takeCash(this.raid.loadout, r.key, r.n)) return { ok: false, text: `你需要 ${ITEMS[r.key].name} (${r.n.toLocaleString('en-US')}) 才能从这里撤离` };   // EXFIL_NEED_ITEM
    r.paid = true; if (r.solo) return { ok: true, text: `已移交 ${ITEMS[r.key].name}` };
    r.left = r.e.time ?? 60; return { ok: true, text: `已移交，${Math.round(r.left)} 秒后发车` };
  }
  // 每帧, 在撤离计时之前: 付费车从交钱那一刻起算, 中途走开再回来不重新计时
  update(dt) {
    this.flares.update(dt); if (!this.raid.map.switches?.handlesFlare && this.flares.immune && this.raid.hazards) { this.raid.hazards.snipe = null; this.raid.hazards.stepSniper = () => {}; }   // 分区 collector 由专属地图模块判断，不能关闭全图狙击。
    const R = this.raid; for (const r of this.list) if (r.paid && !r.solo && r.e.open) { r.left -= dt; if (R.exitAt === r.e) R.extractT = Math.max(R.extractT || 0, (r.e.time ?? 60) - r.left - dt); else if (r.left <= 0) { r.e.open = false; R.seeExit?.(); } }
  }
}
