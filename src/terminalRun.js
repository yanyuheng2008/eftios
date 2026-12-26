// Single-player rules for this project. The transit credential is spent at
// deployment. The quest-stash original stays there until a *successful*
// handoff, so an interrupted attempt never destroys the only evidence.
// All other proof belongs to the particular Raid object and cannot be
// restored by loading a progress counter from disk.
import {TERMINAL_CAMPAIGN as bank} from './terminalCampaignData.js';
import {terminalTask,exclusiveTerminalTask} from './terminalQuestData.js';
import {clearedTicketBranch,ticketClearance} from './ticketStory.js';
import {templateOf,stored,takeStored,onPerson} from './chapterOps.js';
import {ITEMS,makeItem} from './items.js';
import {openTerminalDoors} from './terminalEvents.js';

import {post,SYSTEM} from './mail.js';
import {createStock} from './chapterOps.js';
// 5.0 database/templates/endings.json，以旧码头主线任务 ID 对应结局，仅成功时发一件。仓库和整理台都满时改发系统附件。
const TERMINAL_ARMS = Object.freeze({
  "67c9877aff0329206209cb67": "68d41fb0a1c275dbaa0798bf",
  "67c08f0268e50a07b10d25a6": "68d41e65a706eba9a204ed27",
  "67c862bd9f9b7ef9090651d8": "68d41f017cb8c03da8079004",
  "67bdf8c066ca1d79a202463a": "68d41fde2937f3f17c04864d"
});
const runs=new WeakMap(), receipts=new WeakMap();
const {SecondItemID:entryCase}=bank.transit;
const {itemId:exitCase}=bank.exit;
const gateId='Terminal_Zubr';
const door=(raid,id)=>raid.doors.list.find(d=>d.id===id);
const here=(p,{x,y,z})=>Math.abs(p.y-y)<2.3&&Math.hypot(p.x-x,p.z-z)<3.1;
export const TERMINAL_STOPS=Object.freeze([
  ['locker','军械库交接点','核对装备','door_Terminal_Area_05_Administration_Indoor_00004',-190.84,-60.31,-241.64],
  ['service','装卸区值班室','领取服务通行证','door_Terminal_Area_05_Administration_Indoor_00001',-68.96,-60.20,-156.34],
  ['power','燃料区配电柜','接通电源','door_Terminal_Area_07_OilStorage_Courtyard_00006',-81.29,-60.19,13.76],
  ['pump','泵站控制台','启动燃料泵','door_Terminal_Area_07_OilStorage_Courtyard_00001',-81.29,-60.19,61.25],
  ['dock','码头值守室','使用保险箱中的登船钥匙',bank.exit.door,258.76,-60.38,340.88],
].map(([key,label,verb,id,x,y,z])=>Object.freeze({key,label,verb,id,x,y,z})));
export const TERMINAL_ZONE=Object.freeze({label:'气垫船 Zubr 撤离区',x:298.9,y:-61.35,z:72.43});

export function terminalTicket(ticket){
  return ticket?.v===1 && ticket.id===25 && ticket.name==='SHO_TRANSIT_25' &&
    ticket.from==='shoreline' && ticket.to==='terminal';
}
// A rejected deployment must never strand the player in a transfer that
// cannot be resumed. Apply these inventory checks on both sides of the trip.
export function terminalAdmission(p){
  if(!p?.quests||!p.loadout?.allItems)return {ok:false,reason:'请先完成「船票」并取得通行资格。'};
  const clear=ticketClearance(p);
  if(!clear.ok)return clear;
  if(stored(p,exitCase)||onPerson(p.loadout,exitCase))
    return {ok:false,reason:'入场时不能携带码头内取得的 Alpha-1 撤离箱。'};
  if(clear.branch==='savior'&&!stored(p,entryCase))
    return {ok:false,reason:'请在任务仓库保留入场用的 Alpha-1 证据箱。'};
  const permit=p.loadout.allItems().find(it=>templateOf(it)===clear.tpl);
  if(!permit||(permit.count??1)!==1)return {ok:false,reason:'请检查随身通行凭据的数量。'};
  return {...clear,permit};
}
export function terminalDeployment(raid,ticket){
  const q=raid?.quests,p=q?.p,mission=raid?.terminalMission;
  if(!terminalTicket(ticket)||ticket!==p?.transit||!mission||mission.disposed||mission.blocked||
      !mission.host?.film||mission.host.campaign.raid!==raid||mission.events.phase!=='idle'||
      q.map!=='terminal'||q.raid!==raid||q.scav!==false||raid.scavMode!==false||raid.ended!==false||
      raid.player?.body?.dead!==false||raid.loadout!==p.loadout||runs.has(raid))return false;
  const route=mission.activeRoute(),clear=terminalAdmission(p),task=terminalTask(clear.branch);
  if(!route||!clear.ok||!task||task.id!==route.questId||!exclusiveTerminalTask(p.quests,task))return false;
  if(!raid.loadout.remove(clear.permit))return false;
  runs.set(raid,{mission,q,p,task,row:p.quests.tasks[task.id],loadout:raid.loadout,at:0,attack:false});
  return true;
}

export function admittedTerminal(raid,profile,task){
  const run=runs.get(raid);
  return !!run&&run.task===task&&run.p===profile&&run.q===raid.quests&&raid.quests.p===profile&&
    run.mission===raid.terminalMission&&run.loadout===raid.loadout&&run.loadout===profile.loadout&&
    profile.quests.tasks[task.id]===run.row&&run.row.s==='started'&&
    (task.branch!=='savior'||stored(profile,entryCase));
}

export function terminalHasCase(raid){
  const run=runs.get(raid);
  return !!run?.evidence&&run.evidence.id===exitCase&&run.loadout.allItems().includes(run.evidence);
}
export function terminalProgress(raid){
  const run=runs.get(raid);
  if(!run)return null;
  return {branch:run.task.branch,label:run.task.label,attack:run.attack,stage:run.at,
    next:TERMINAL_STOPS[run.at]||TERMINAL_ZONE,hasCase:terminalHasCase(raid)};
}
function nearStep(raid) {
  const run=runs.get(raid),step=TERMINAL_STOPS[run?.at];
  if(!step||!run.attack||raid.ended||raid.paused||raid.inUI||raid.player.body.dead||
      run.mission.events.phase!=='complete'||!run.mission.activeRoute()||!here(raid.player,step))return null;
  return step;
}
export function terminalAction(raid) {
  const step=nearStep(raid);
  if(!step)return;
  const verb=step.key==='locker'&&runs.get(raid).task.branch==='savior'?'取回 Alpha-1 撤离箱':step.verb;
  return {chapterKey:'terminal-'+step.key,verb,label:step.label,x:step.x,y:step.y,zz:step.z};
}
export function applyTerminalAction(raid,entry){
  const step=nearStep(raid),run=runs.get(raid);
  if(!step||entry?.chapterKey!=='terminal-'+step.key)return false;
  const d=door(raid,step.id);
  if(!d||d.noPower)return false;
  if(step.key==='locker'&&run.task.branch==='savior'){
    if(!stored(run.p,entryCase)||stored(run.p,exitCase)||onPerson(run.loadout,exitCase))return false;
    const it=makeItem(exitCase);
    if(!run.loadout.add(it)){
      raid.hud?.message?.('需要留出 2 × 2 的空间装入 Alpha-1 撤离箱',3);
      return false;
    }
    run.evidence=it;
    raid.afterEquip?.();
  }
  if(!openTerminalDoors(raid.doors,[step.id]))return false;
  // 三把章节钥匙只在对应剧情阶段使用，不能提前刷卡或跳过剧情。
  // 只有容器模板和门锁，没有同版实测的必掉记录，未拿到时保留原任务流程。
  const key=d.key && run.loadout.allItems().find(it=>ITEMS[it.id]?.missionOnly && ITEMS[it.id]?.id===d.key);
  if(key)run.loadout.remove(key);
  run.at++;
  const msg=step.key==='pump'?'燃料泵已启动，已领取登船钥匙':
    run.evidence&&step.key==='locker'?'已取回 Alpha-1 撤离箱，请随身携带':step.label+' · 已完成';
  run.q.note(msg);
  return true;
}

export function terminalReadyForExit(raid){
  const run=runs.get(raid);
  return run?.attack&&run.at===TERMINAL_STOPS.length&&
      (run.task.branch!=='savior'||terminalHasCase(raid));
}

// This gate also protects the generic extraction and currency awards, which
// run independently of quest settlement. No ordinary exit serves this map.
export function terminalCanFinish(raid,result,exit){
  if(!raid.terminalMission?.film||raid.player.body.dead||!['extracted','transit'].includes(result))return true;
  const run=runs.get(raid);
  return !!run&&result==='extracted'&&exit?.id===gateId&&run.mission===raid.terminalMission&&
    run.q===raid.quests&&run.loadout===raid.loadout&&receipts.get(run.q)===run;
}

// Invoked only after the player's final-frame receipt *and* the ordered
// completion action list. In particular exit_survived alone is insufficient.
export function terminalRendered(raid,id){
  const run=runs.get(raid),m=raid.terminalMission;
  if(!run||m!==run.mission||!m.activeRoute()||m.player?.state!=='complete'||m.player.manifest.id!==id||
      !m.events.done.has(id)||!m.host.film.rendered(id))return false;
  if(id===m.events.config.opening.first)return m.events.phase==='interlude';
  if(id===m.events.config.opening.second){
    if(run.attack||m.events.phase!=='complete'||!m.evacuation.enabled||
       door(raid,m.events.config.opening.doorIds[0])?.target!==1)return false;
    run.attack=true;
    return true;
  }
  if(id!==run.task.timeline||m.events.phase!=='ended'||m.events.done.size!==3||
      !terminalReadyForExit(raid)||receipts.has(run.q)||!m.host.film.survived(id)||
      !m.evacuation.authorize(m.events.timelines.get(id)).allowed)return false;
  receipts.set(run.q,run);
  raid.end('extracted',{id:gateId,name:'气垫船 Zubr · '+run.task.label});
  return true;
}

export function settleTerminal(q,r){
  const raid=q.raid,run=runs.get(raid);
  if(!run||q!==run.q)return false;
  const granted=receipts.get(q)===run;
  receipts.delete(q);runs.delete(raid);
  const {task,row,p,loadout,evidence}=run;
  if(evidence&&!loadout.remove(evidence))return false;
  if(!granted||r.result!=='extracted'||r.exit!==gateId||r.loadout!==loadout||raid.player.body.dead||
      raid.terminalMission!==run.mission||q.p!==p||q.scav||q.map!=='terminal'||
      terminalTask(clearedTicketBranch(p))!==task||!exclusiveTerminalTask(p.quests,task)||
      p.quests.tasks[task.id]!==row||row.s!=='started'||row.obj.permit!==1)return false;
  if(task.branch==='savior'&&(!evidence||!takeStored(p,entryCase)))return false;
  p.quests.tasks[task.id]={s:'success',t:row.t,fin:Math.max(Date.now(),row.t),
    obj:Object.fromEntries(task.objectives.map(o=>[o.id,1]))};
  const arm=TERMINAL_ARMS[task.id];
  if(arm&&ITEMS[arm]&&!createStock(p,arm))post(p,SYSTEM,{k:'sys',x:'码头撤离完成 · '+task.label+'。请领取结局臂带。'},{items:[makeItem(arm)]});
  q.note('码头撤离完成 · '+task.label);
  return true;
}
