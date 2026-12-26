// transit.js - 地图之间的转移 (离线端 TransitPoint)。说明、出处和落盘时机: analysis/labyrinth/TRANSIT.md
//   规则 (GameAssembly.dll 1.0.6.5.46221 反汇编):
//     * 走进触发盒只出提示; 目的地有入场钥匙的先看身上有没有 (0x7148a0, 只找身上, 仓库不算; Scav 直接不行) → 没有就提示「无目的地进入许可」
//     * 站住不动, 按住「互动」2 秒 (0x27ef0c0: 当前状态要是站立不动, Plant(2f)) → 开始读秒, 秒数 = TransitPoint.time (场景里 30)
//     * 读秒时能动能开枪, 挨打不中断; 走出触发盒 (0x17a0ee0) 或死亡就清零, 回来重新按
//     * 到点 = 这一局以 ExitStatus.Transit 结束 (0x4018450), 直接进下一张图, 没有结算界面
//   加一条转移线: 在 TRANSITS 里加一行、把 on 打开; 目的地要在 main.js 的 MAPS 里、地图包要在。
import { ITEMS, SUDAK_TUDAK } from './items.js';
import { usableKey, spendKey, consumeOne } from './keyUsage.js';
import { inZone } from './exitreq.js';
import { QUEST_DATA, objectiveDone, status } from './quests.js';
import { tourLabsOpen } from './story.js';
import { LABRYS_CARD } from './mazeStory.js';
import { terminalRoute,terminalTransitItems } from './terminalCampaign.js';
import { terminalAdmission,terminalDeployment } from './terminalRun.js';

export const HOLD = 2;                       // 按住「互动」的秒数 (0x27ef0c0 里的 2f)
export const LABRYS = LABRYS_CARD;   // Labrys 访问钥匙卡, MaximumNumberOfUsage 1 = 用一次就没
// 触发盒 = 离线端场景 level29 (Shoreline_DesignMain) TRANSITS/* 的 BoxCollider, analysis/labyrinth/transit/box.py; time = 组件上的 30
// after 是原有海岸线的未核实设置，本次不动。七处新线使用 openTicks（场景值，未提供同编号替换表）。
// level534 Factory_Rework_DesignMain, Road_to_Labs 1362 (both variants).
const factoryLabs = () => ({
  id:14, name:'FAC_TRANSIT_14', to:'labs', text:'前往实验室', time:30, openTicks:999,
  on:true, tourLabs:true, keys:['5c94bbff86f7747ee735c08f'],
  zone:{poly:[[30.0139,-44.5142],[30.0139,-40.9918],[24.0018,-40.9918],[24.0018,-44.5142]],y0:-4.085,y1:-2.085},
});
export const TRANSITS = {
  factory4_day:[factoryLabs()],
  factory4_night:[factoryLabs()],
  streets: [
    // City_Design_Main level396, TransitPoint 13634 / BoxCollider 11532.
    // 「旅程」和「街区之下」共用普通实验室入口。只消耗一张白卡。
    { id: 5, name: 'STR_TRANSIT_5', to: 'labs', text: '前往实验室', tourLabs: true, time: 30, openTicks: 999, on: true,
      quest: '66aba85403e0ee3101042877', keys: ['5c94bbff86f7747ee735c08f'],
      zone: { poly: [[-206.9388,80.4163],[-207.0307,84.5005],[-212.096,84.3865],[-212.0042,80.3023]], y0: -8.382, y1: -6.382 } },
  ],
  customs: [
    {"id":9,"name":"CUS_TRANSIT_9","to":"reserve","text":"前往储备站","time":30,"on":true,"openTicks":999,"zone":{"poly":[[-639.8876,122.7746],[-640.4997,129.1172],[-661.4023,127.1001],[-660.7902,120.7575]],"y0":0.2602,"y1":2.9207}},
    {"id":10,"name":"CUS_TRANSIT_10","to":"factory4_day","text":"前往工厂","time":30,"on":true,"openTicks":999,"zone":{"poly":[[-347.6168,-194.5476],[-346.4833,-188.2772],[-361.0032,-185.6524],[-362.1367,-191.9228]],"y0":0.9798,"y1":3.6402}},
    {"id":42,"name":"CUS_TRANSIT_42","to":"shoreline","text":"前往海岸线","time":30,"on":true,"openTicks":999,"zone":{"poly":[[-18.8689,133.3341],[-19.7943,146.1112],[-23.0198,145.8776],[-22.0943,133.1005]],"y0":-2.7302,"y1":1.5746}},
  ],
  woods: [
    {"id":16,"name":"WOO_TRANSIT_16","to":"reserve","text":"前往储备站","time":30,"on":true,"openTicks":999,"zone":{"poly":[[-241.6301,364.4466],[-263.8283,371.1484],[-266.9653,360.7576],[-244.7671,354.0558]],"y0":-11.1857,"y1":-6.2245}},
    {"id":17,"name":"WOO_TRANSIT_17","to":"lighthouse","text":"前往灯塔","time":30,"on":true,"openTicks":999,"zone":{"poly":[[-483.2044,341.2983],[-482.3902,353.5172],[-508.8745,355.2819],[-509.6887,343.063]],"y0":-19.5418,"y1":-13.9189}},
  ],
  lighthouse: [
    {"id":21,"name":"LIG_TRANSIT_21","to":"shoreline","text":"前往海岸线","time":30,"on":true,"openTicks":999,"zone":{"poly":[[389.25,-206.2646],[399.3111,-188.6333],[287.4434,-124.7971],[277.3822,-142.4285]],"y0":3.7897,"y1":31.2897}},
  ],
  reserve: [
    {"id":19,"name":"REZ_TRANSIT_19","to":"woods","text":"前往森林","time":30,"on":true,"openTicks":999,"zone":{"poly":[[-210.8845,-206.2618],[-214.1101,-196.2176],[-221.0859,-198.4579],[-217.8603,-208.502]],"y0":-7.3442,"y1":-5.3442}},
  ],
  shoreline: [
    { id: 43, name: 'SHO_TRANSIT_43', to: 'labyrinth', text: '前往迷宫', time: 30, after: 60, on: true, keys: [LABRYS], zone: { poly: [[196.67, -80.45], [193.67, -80.4], [193.58, -85.4], [196.58, -85.45]], y0: -11.33, y1: -8.33 } },
    // level29 TRANSITS/Road_to_Ice. PvE accessKeys + 1.1.5.0 one-use kit.
    { id: 51, name: 'SHO_TRANSIT_51', to: 'icebreaker', text: '前往破冰船', time: 30, openTicks: 999, on: true, keys: [SUDAK_TUDAK], special: true, zone: { poly: [[323.7198,521.2868],[312.4345,534.2668],[307.6802,530.1333],[318.9655,517.1532]], y0: -68.61, y1: -58.71 } },
    // Local solo sailing. The authored 15→15 is a scheduled 15:00 arrival,
    // with the existing 60 s Shoreline delay. Its native time rule is unknown.
    { id: 25, name: 'SHO_TRANSIT_25', to: 'terminal', text: '前往码头 · 15:00 班次', time: 30, after: 60, on: true, terminal:true, zone: { poly: [[973.31, 378.64], [961.53, 382], [957.81, 368.94], [969.59, 365.58]], y0: -60.29, y1: -54.67 } },
    { id: 24, name: 'SHO_TRANSIT_24', to: 'lighthouse', text: '前往灯塔', time: 30, after: 60, on: false, zone: { poly: [[-365.07, -272.76], [-351.72, -257.47], [-468.49, -155.54], [-481.84, -170.83]], y0: -69.81, y1: -42.31 } },
  ],
};
export const TIP = { denied: '无目的地进入许可', closed: '无法使用移动功能', moving: '无法在移动时交互', act: '互动', hold: '你在转移区里。按住「互动」启动转移。' };   // 前四条 = 离线端中文 (Transit/AccessNotGranted、InactivePoint、Generator/NeedIdle、Transit/Interaction); 最后一条离线端只有英文 (Transit/LONG_TAP_TO_INTERACT), 自译

// 身上 (不算仓库) 有没有入场钥匙
function admissionItem(loadout,keys,special){
  const entries=special ? loadout?.special?.items : loadout?.walk?.(true);
  for(const {item,locked} of entries||[])if(!locked && keys.some(id=>usableKey(item,id)))return item;
}
export const carries = (loadout, keys, special=false) => !keys?.length || !!admissionItem(loadout,keys,special);
// Use the live route for both admission and consumption. Neither the stash
// nor an old ticket's cached list of keys is a source of admission items.
function questAllows(t, profile, arriving = false) {
  if(t.terminal)return terminalRoute(profile,QUEST_DATA).allowed&&terminalTransitItems(profile,profile.loadout).satisfied;
  if (t.tourLabs && tourLabsOpen(profile)) return true;
  if (!t.quest) return !t.tourLabs;
  const task = QUEST_DATA.byId[t.quest];
  if (!task?.linkedRaid || task.block || profile?.quests?.tasks?.[t.quest]?.s !== 'started' || status(profile, task) !== 'started') return false;
  const leg = task.objectives.find(o => o.exitRoute === t.name && o.routeId === t.id && o.toMap === t.to);
  return !!leg && objectiveDone(profile, task, leg) === arriving;
}
function route(o, profile){
  if(!o || o.v!==1 || typeof o.from!=='string' || !Object.hasOwn(TRANSITS,o.from))return null;
  return TRANSITS[o.from].find(t=>t.on&&t.id===o.id&&t.name===o.name&&t.to===o.to&&questAllows(t,profile,true))||null;
}
export function canArrive(loadout,o,profile){
  const t=route(o,profile);
  return !!t && (!t.terminal||profile?.loadout===loadout) && carries(loadout,t.keys,t.special);
}
export function consumeTransit(loadout,o,profile,raid){
  const t=route(o,profile);
  if(!t)return false;
  if(t.terminal)return loadout===profile?.loadout&&raid?.quests?.p===profile&&terminalDeployment(raid,o);
  if(!t.keys?.length)return true;
  const item=admissionItem(loadout,t.keys,t.special);
  return !!item && (ITEMS[item.id].cat==='key' ? spendKey(loadout,item)!==null : consumeOne(loadout,item));
}

// 一局一个。raid.js 每帧调 tick(dt), 返回 true = 读完了
export class Transits {
  constructor(raid, list, nowMs = () => performance.now()) {
    this.nowMs = nowMs; this.lastPulse = null; this.pulses = 0;
    // A PMC may finish the intercom while already in this Shoreline raid.
    this.raid = raid; this.list = (raid.scavMode ? [] : list || []).filter(t => t.on && (t.terminal||questAllows(t, raid.quests?.p)) && (t.openTicks === undefined ? Number.isFinite(t.after) : Number.isInteger(t.openTicks) && t.openTicks > 0));
    this.at = null; this.hold = -1; this.left = null;
  }
  isOpen(t) { return t.openTicks === undefined ? this.elapsed >= t.after : this.pulses >= t.openTicks; }
  get ready() { return !!this.at && this.isOpen(this.at); }
  get elapsed() { return this.raid.raidTime - this.raid.time; }
  allowed(t = this.at) { return !!t && (!t.terminal||this.raid.quests?.map==='shoreline'&&this.raid.quests.p?.loadout===this.raid.loadout) && questAllows(t, this.raid.quests?.p) && carries(this.raid.loadout, t.keys,t.special); }
  // 「互动」菜单: 站在区里、能用、还没开始读秒
  get usable() { return this.at && this.left === null && this.ready && this.allowed() ? this.at : null; }
  // 按 O 的名单: 有钥匙才列 (hideIfNoKey, 0x14ef750)
  listed() { return this.list.filter(t => this.allowed(t)).map(t => ({ name: t.text, open: true, transit: t, power: () => this.isOpen(t), hint: t.openTicks ? "本图开始后约 " + Math.floor(t.openTicks / 60) + " 分 " + t.openTicks % 60 + " 秒开放" : `开局 ${t.after} 秒后开放` })); }
  begin() {
    if (!this.usable) return ''; if (!this.still()) return TIP.moving;
    this.hold = 0; return '';
  }
  still() { const p = this.raid.player; return p.grounded && !p.vault && !p.prone && !(p.speedNow > .15); }
  held() { const I = this.raid.input; if (I.keys?.interact) return true; for (const p of I.points?.values() || []) if (String(p.kind).startsWith('interact')) return true; return false; }
  // 屏幕上那一行字 (raidinfo.js); null = 不显示
  get line() { return this.left !== null ? Math.max(0, this.left).toFixed(1) + ' 后转移' : this.hold >= 0 ? '正在启动 ' + Math.max(0, HOLD - this.hold).toFixed(1) : null; }   // 「{0:F1} 后转移」= Transition in {0:F1}
  tick(dt) {
    // 同图普通点同时启用；新图新建实例。首帧减一次，之后至少间隔一秒，卡顿不补减。
    // 离线场景分支 0x397e650 → 0x7197d0，与进入触发区、按住和转移倒计时分开。
    if (this.list.some(t => t.openTicks > this.pulses)) {
      const now = this.nowMs();
      if (this.lastPulse === null || now - this.lastPulse >= 1000) {
        this.lastPulse = now; this.pulses++;
      }
    }
    const R = this.raid, p = R.player, dead = p.body.dead, at = dead ? null : this.list.find(t => inZone(t, p)) || null;
    if (at !== this.at) {
      this.at = at; this.hold = -1; this.left = null; this.told = null;
      if (at) R.quests?.enterTransitZone?.(at);
    }
    if (!at) return false;
    // 进来先说清楚能不能用; 到点开放、捡到 / 丢掉钥匙都重新说一次
    const say = !this.allowed() ? 'denied' : !this.ready ? 'closed' : 'hold';
    if (say !== this.told) {
      this.told = say;
      const message=at.name==='STR_TRANSIT_5' && say==='denied' ? '「街区之下」需要随身携带实验室访问钥匙卡'
        : at.name==='STR_TRANSIT_5' && say==='hold' ? '按住「互动」前往实验室，进入时消耗 1 张访问钥匙卡'
        : at.terminal && say==='denied' ? terminalAdmission(R.quests?.p).reason||'先完成「船票」路线，在对讲机取得放行并随身携带本路线凭据'
        : at.terminal && say==='hold' ? '按住「互动」确认前往码头，入场消耗本路线的一件凭据'
        : at.special && say==='denied' ? '请在特殊装备栏放入 Sudak-Tudak 船用维修工具包'
        : at.special && say==='hold' ? '按住「互动」前往破冰船，登船消耗 1 个维修工具包' : TIP[say];
      R.hud?.info?.notify?.(message);
      if (say !== 'hold') { this.hold = -1; this.left = null; }
    }
    if (this.hold >= 0) {
      if (R.inUI || !this.held()) this.hold = -1; else if (!this.still()) { this.hold = -1; R.hud?.info?.notify?.(TIP.moving); }
      else if ((this.hold += dt) >= HOLD) {
        this.hold=-1;
        if(at.terminal&&(!globalThis.confirm?.('确认搭乘 15:00 班次前往码头？完成载入后消耗一件通行凭据。进入后须完成剧情和气垫船撤离。')||
            !this.allowed()||R.ended||p.body.dead||!inZone(at,p)))return false;
        this.left=at.time;return false;
      }
    }
    return this.left !== null && (this.left -= dt) <= 0;
  }
}

// ---- 身体状态: 离线端 TransitSettings 里 ClearAllPlayerEffectsOnTransit = false、三个「恢复缺失百分比」都是 0 → 原样带过去 ----
const BODY = ['hp', 'fracture'], NUM = ['pain', 'analgesia', 'painT', 'tremorT'];
const copy = v => JSON.parse(JSON.stringify(v));
export function bodyOf(player) {
  const b = player.body, out = { effects: copy(b.effects || []), tremor: !!b.tremor, buffs: copy(player.buffs || []), energy: player.energy, hydration: player.hydration };
  for (const k of BODY) out[k] = copy(b[k] || {}); for (const k of NUM) out[k] = +b[k] || 0; return out;
}
export function putBody(player, s) {
  if (!s || !player?.body) return; const b = player.body, num = (v, d) => Number.isFinite(+v) ? +v : d;
  for (const k in b.hp) if (s.hp?.[k] != null) b.hp[k] = Math.max(k === 'head' || k === 'thorax' ? 1 : 0, Math.min(b.max[k], num(s.hp[k], b.max[k])));   // 坏掉的手脚照样是 0
  b.fracture = copy(s.fracture || {}); b.effects = copy(s.effects || []).filter(e => e && e.type && e.part in b.hp); b.syncBleed?.(); b.tremor = !!s.tremor; for (const k of NUM) b[k] = Math.max(0, num(s[k], 0));
  player.buffs = copy(s.buffs || []); player.energy = Math.max(0, Math.min(100, num(s.energy, 100))); player.hydration = Math.max(0, Math.min(100, num(s.hydration, 100)));
}

// ---- 存档里的「正在转移」(profile.transit) ----
// 上一局结算完那一次存盘写进去, 下一局建成那一次存盘清掉; 中间断了 (刷新 / 崩溃 / 读图失败) 靠它知道人停在哪。装备始终只在 profile.loadout 里一份, 这里不放物品
export function ticket(t, from, { count = 1, body = null, now = Date.now() } = {}) { return { v: 1, id: t.id, name: t.name, from, to: t.to, keys: t.keys?.slice() || null, count, body, at: now }; }
export function transitFrom(o,profile) {
  const t=route(o,profile);
  if(!t || ((t.quest || t.tourLabs) && !carries(profile?.loadout, t.keys, t.special)))return null;
  const body=o.body&&typeof o.body==='object'&&!Array.isArray(o.body)?{...o.body}:null;
  if(body)for(const k of ['effects','buffs'])if(!Array.isArray(body[k]))delete body[k];
  return ticket(t,o.from,{count:Number.isSafeInteger(o.count)&&o.count>0?o.count:1,body,now:Number.isFinite(o.at)?o.at:0});
}

// 上次转移没走完: 问一句, 盖住整个大厅, 必须选一个。返回 'go' | 'stay'
export function askTransit({ from, to, why = '' }) {
  return new Promise(done => {
    const mk = (tag, css, text) => { const e = document.createElement(tag); e.style.cssText = css; if (text) e.textContent = text; return e; };
    const box = mk('div', 'position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:#000c;padding:16px;font-family:Bender,system-ui,"PingFang SC","Microsoft YaHei",sans-serif'), card = mk('div', 'max-width:520px;background:#0e0f0f;border:1px solid #54585a;padding:22px 24px;color:#c7c5b3;font-size:16px;line-height:1.6'), row = mk('div', 'display:flex;gap:12px;margin-top:18px;flex-wrap:wrap');
    box.id = 'transit-ask'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', '转移没有走完');
    card.append(mk('div', 'font-size:20px;color:#fff;margin-bottom:8px', '转移没有走完'), mk('div', '', (why ? why + ' ' : '') + `从${from}前往${to}的路上断了。${from}那一局已经结算，随身物品和伤势都已保留，尚未扣除入场所需的物品。`), row);
    const block = e => { if (e.key !== 'Tab' && e.key !== 'Enter' && e.key !== ' ') { e.preventDefault(); } e.stopPropagation(); };
    const pick = (id, text, v, main) => { const b = mk('button', `flex:1;min-width:150px;min-height:46px;font:inherit;cursor:pointer;border:1px solid #6b7073;background:${main ? '#c7c5b3' : '#1b1d1e'};color:${main ? '#111' : '#c7c5b3'}`, text); b.type = 'button'; b.id = id; b.onclick = () => { removeEventListener('keydown', block, true); box.remove(); done(v); }; row.append(b); return b; };
    const go = pick('transit-go', '继续前往' + to, 'go', true); pick('transit-stay', '留在大厅', 'stay');
    box.append(card); addEventListener("keydown", block, true); document.body.append(box); go.focus();
  });
}
