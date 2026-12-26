// Local chapter controller. The quest IDs and their bank references are
// sourced independently from the user-supplied campaign. The route labels
// are our offline crosswalk: Alpha-1/Case, Agent, underwater, ordinary Zubr.
// No merchant can sell, accept or complete one of these four story tasks.
import {TERMINAL_CAMPAIGN as bank} from './terminalCampaignData.js';

const entries = [
  ['survivor','幸存者','67c08f0268e50a07b10d25a6','68e8f02ff3a1196d1a05f2cb','Prapor 的通行信'],
  ['fallen','陨落之人','67c862bd9f9b7ef9090651d8','68e8f042b8efa2bbeb009d89','Prapor 的门卡'],
  ['debtor','旧债沉疴','67c9877aff0329206209cb67','68e8f04eb841bc8ac305350a','灯塔商人的无名门卡'],
  ['savior','救星','67bdf8c066ca1d79a202463a','68e8f0575eb7e5ce5000ba0a','Kerman 的门卡和 Alpha-1 入场箱'],
];
export const TERMINAL_TASKS=Object.freeze(entries.map(([branch,label,id,achievement,pass])=>{
  const row=bank.endings.find(r=>r.questId===id);
  if(!row || !bank.transit.QuestTemplateIds.some(r=>r.questId===id) ||
      (branch==='savior')!==(bank.exit.questId===id))throw Error('码头结局任务表不一致');
  const steps=[
    ['permit','核验'+pass],
    ['arrival','经海岸线 25 号转入码头'],
    ['attack','前往港区，等待安检室放行'],
    ...(branch==='savior'?[['case','在军械库取回 Alpha-1 撤离箱']]:[]),
    ['evac','在气垫船撤离区坚持 '+bank.exit.seconds+' 秒并完成撤离'],
  ];
  return Object.freeze({id,terminal:true,sourceStrict:true,branch,label,achievement,pass,
    name:'船票 · '+label,timeline:row.id,bankRef:row.bankRef,
    objectives:Object.freeze(steps.map(([id,text])=>Object.freeze({id,text,type:'terminal',count:1,map:'terminal'})))});
}));

export function terminalTask(branch){
  return TERMINAL_TASKS.find(t=>t.branch===branch);
}
export function exclusiveTerminalTask(q,t) {
  return !!t && !!q?.tasks && TERMINAL_TASKS.every(other=>other===t || !q.tasks[other.id]);
}

// Called only after replaying the ordered Ticket steps and the garrison
// dialogue. Existing ambiguous saves are left unchanged for inspection.
export function registerTerminalTask(q,branch,now=Date.now()) {
  const t=terminalTask(branch);
  if(!exclusiveTerminalTask(q,t))return false;
  const existing=q.tasks[t.id];
  if(existing)return existing.s==='started'&&existing.obj?.permit===1;
  q.tasks[t.id]={s:'started',t:now,obj:{permit:1}};
  return true;
}
export function hasTerminalResult(q,task) {
  if(!exclusiveTerminalTask(q,task))return false;
  const state=q.tasks[task.id];
  return state?.s==='success' && Number.isSafeInteger(state.t) && state.t>0 &&
    Number.isSafeInteger(state.fin) && state.fin>=state.t && task.objectives.every(o=>state.obj?.[o.id]===1);
}
