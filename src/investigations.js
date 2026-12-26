// Save only ordered chapter events and the three bits of state which cannot be
// reconstructed from them. A saved profile never owns a live pickup or timer.
import {CASE_RULES as rules,CASE_ITEMS,KEYS,INVESTIGATIONS} from './investigationData.js';
import {PASS} from './ticketRoutes.js';
import {BY_ID} from './items.js';
import {skillLevel} from './progression.js';
import {stored,takeStored,commitChapter,createStock,owns,present,onPerson,fieldAction,pickup} from './chapterOps.js';

const label=(c,id)=>'case-'+c.key+'-'+id;
const template=(c,key)=>key==='proof'?PASS[c.proof]:CASE_ITEMS[key][0];
const stamp=n=>Number.isSafeInteger(n)&&n>=0&&n<=8640000000000000;
const next=(c,s)=>c.steps[s.steps.length];
const keyName=k=>BY_ID[KEYS[k]]?.name||'任务钥匙';
const itemName=(c,key)=>BY_ID[template(c,key)]?.name||'任务物品';
const validTime=t=>stamp(t)&&t>=rules.replyMs;

function parse(c,raw){
  const s={steps:[]};
  if(!Array.isArray(raw?.steps))return s;
  for(const step of c.steps){
    if(step.id!==raw.steps[s.steps.length])break;
    if(step.choices){
      if(!step.choices.some(([id])=>id===raw.choice))break;
      s.choice=raw.choice;
    }
    if(step.wait){
      if(!validTime(raw.readyAt))break;
      s.readyAt=raw.readyAt;
    }
    s.steps.push(step.id);
  }
  if(next(c,s)?.trial && Number.isInteger(raw.streak)&&raw.streak>0&&raw.streak<=rules.kills)s.streak=raw.streak;
  return s;
}
export function readInvestigations(raw){
  let out;
  for(const c of INVESTIGATIONS){
    const s=parse(c,raw?.[c.key]);
    if(s.steps.length)(out??={})[c.key]=s;
  }
  return out;
}
const state=(p,c)=>parse(c,p.quests?.story?.cases?.[c.key]);
function put(p,c,s){
  const q=p.quests,story=q.story||{v:1,events:[]};
  q.story={...story,cases:{...story.cases,[c.key]:s}};
}
// 只记录主线已处理／已阅读的任务凭证。旧档也必须先通过章节顺序校验。
const records = [
  ['unheard','process','68e7d1be6656898e78015bd9'], // 情报中心处理 A.P. 闪存盘
  ['here','return','6877c84d020406d3ea060551']      // 第二次进入 14-4 站阅读维修员便条
];
export function syncInvestigationItems(q){
  if(!q.story?.cases)return;
  for(const [key,step,id] of records){
    const c=INVESTIGATIONS.find(row=>row.key===key);
    if(!c||!parse(c,q.story.cases[key]).steps.includes(step))continue;
    if(!q.items?.some(row=>row.id===id&&row.n>0))q.items=[...(q.items||[]),{id,n:1}];
  }
}
function advance(p,c,step,choice,now){
  const s=state(p,c);
  if(!step||next(c,s)!==step)return false;
  if(step.choices)s.choice=choice;
  if(step.wait)s.readyAt=now+rules.replyMs;
  if(step.trial)delete s.streak;
  s.steps.push(step.id);
  put(p,c,s);
  syncInvestigationItems(p.quests);
  return true;
}
export function investigationJournal(p){
  return INVESTIGATIONS.map(c=>{
    const s=state(p,c);
    const steps=c.steps.map(({id,text,trial,choices},i)=>{
      if(trial&&next(c,s)?.trial)text+='  ·  '+(s.streak||0)+' / '+rules.kills;
      if(choices&&s.choice)text+='  ·  '+choices.find(([k])=>k===s.choice)[1];
      return {id:label(c,id),text,done:i<s.steps.length};
    });
    return {id:c.id,name:c.name,active:s.steps.length>0,complete:s.steps.length===steps.length,steps,hint:c.hint};
  });
}
function granted(p,c){
  return stored(p,PASS[c.proof])||p.quests?.story?.ticket?.proof?.includes(PASS[c.proof]);
}
function recordProof(p,c){
  if(granted(p,c))return true;
  p.quests.items=[...(p.quests.items||[]),{id:PASS[c.proof],n:1}];
  return true;
}
const guns=['Pistol','Revolver','SMG','Assault','Shotgun','Sniper','DMR','LMG'];
function blocked(p,c,s,n,now){
  if(n.delay&&s.readyAt>now)return '等待回电，剩余 '+Math.ceil((s.readyAt-now)/1000)+' 秒。';
  if(n.facility&&!(p.hideout?.areas?.[n.facility]?.level>=1))return '请先建造一级'+(n.facility===11?'情报中心':'工作台')+'。';
  if(n.training){
    const lv=k=>skillLevel(p.career,k);
    if(lv('Endurance')<rules.skill||lv('Strength')<rules.skill||!guns.some(k=>lv(k)>=rules.skill))
      return '当前耐力 '+lv('Endurance')+' 级，力量 '+lv('Strength')+' 级，最高枪械技能 '+Math.max(...guns.map(lv))+' 级。';
  }
  const missing=[...n.need||[],...n.consume||[]].filter(k=>k==='proof'?!granted(p,c):!stored(p,template(c,k)));
  return missing.length?'任务仓库缺少'+missing.map(k=>itemName(c,k)).join('、')+'。':'';
}
function offer(p,c,where,now){
  const s=state(p,c),n=next(c,s);
  if(!n?.where||n.where!==where)return;
  return {id:label(c,n.id),label:n.text,detail:n.detail,reason:blocked(p,c,s,n,now),
    readyAt:n.delay?s.readyAt:undefined,waitLabel:'等待回电',choices:n.choices||[['confirm',n.action||'确认']]};
}
export function investigationOffers(p,where,now=Date.now()){
  return INVESTIGATIONS.map(c=>offer(p,c,where,now)).filter(Boolean);
}
// A spare is offered only between issue and the last required lock. Check all
// ownership locations again at confirmation so keys in mail cannot be cloned.
function replacements(p,c){
  const i=state(p,c).steps.length,results=[];
  if(!i||i===c.steps.length)return results;
  for(const row of c.steps.slice(0,i))for(const k of row.give||[]){
    if(!c.steps.slice(i).some(n=>n.keys?.includes(k))||owns(p,KEYS[k]))continue;
    const labelText='补领'+keyName(k);
    results.push({id:label(c,'replace-'+k),label:labelText,detail:labelText+'，费用 '+rules.reissue.toLocaleString('en-US')+' ₽。',
      reason:Number.isSafeInteger(p.money)&&p.money>=rules.reissue?'':'卢布不足。',choices:[['replace','补领']],key:k});
  }
  return results;
}
export function investigationControls(p,id,now=Date.now()){
  const c=INVESTIGATIONS.find(c=>c.id===id);
  if(!c)return [];
  return [offer(p,c,'journal',now),...replacements(p,c)].filter(Boolean);
}
export function confirmInvestigation(p,where,id,choice,save,now=Date.now()){
  if(typeof id!=='string'||!stamp(now)||!stamp(now+rules.replyMs))return false;
  const c=INVESTIGATIONS.find(c=>id.startsWith(label(c,'')));
  if(!c)return false;
  const actions=where==='journal'?investigationControls(p,c.id,now):[offer(p,c,where,now)];
  const a=actions.find(x=>x?.id===id);
  if(!a||a.reason||!a.choices.some(([k])=>k===choice))return false;
  const n=next(c,state(p,c));
  const ok=commitChapter(p,()=>{
    if(a.key){
      if(owns(p,KEYS[a.key])||!createStock(p,KEYS[a.key]))return false;
      p.money-=rules.reissue;
      return true;
    }
    for(const k of n.consume||[])if(!takeStored(p,template(c,k)))return false;
    if(n.choices&&choice==='give'&&!takeStored(p,template(c,'fragment')))return false;
    for(const k of n.give||[])if(!owns(p,KEYS[k])&&!createStock(p,KEYS[k]))return false;
    if(n.grantProof)recordProof(p,c);
    return advance(p,c,n,choice,now);
  },save);
  return ok&&'主线记录 · '+a.label;
}

// On-person items are provisional until QuestRaid moves them to quest storage.
// Within one raid each additional find can be searched for immediately. Losing
// an earlier pickup makes its search available again, in the correct order.
const mapName=m=>m==='factory4_day'||m==='factory4_night'?'factory':m;
export function caseZones(n,map){
  if(!n?.map)return [];
  const i=Array.isArray(n.map)?n.map.indexOf(mapName(map)):n.map===mapName(map)?0:-1;
  if(i<0)return [];
  if(Array.isArray(n.map))return [n.zone[i]];
  return Array.isArray(n.zone)?n.zone:[n.zone];
}
export class InvestigationRaid{
  constructor(q,contains){
    this.q=q;
    this.contains=contains;
    this.seen=new Set();
    this.pending=new Set();
    this.settled=false;
    this.relevant=INVESTIGATIONS.filter(c=>c.steps.some(n=>caseZones(n,q.map).length));
  }
  goal(c){
    const q=this.q;
    if(this.settled||q.scav)return;
    const s=state(q.p,c);
    let i=s.steps.length;
    while(i<c.steps.length&&this.pending.has(c.steps[i])&&onPerson(q.raid?.loadout,template(c,c.steps[i].item)))i++;
    const n=c.steps[i];
    if(!n?.map||i!==s.steps.length&&!n.item)return;
    const existing=n.item&&(stored(q.p,template(c,n.item))||n.item==='proof'&&granted(q.p,c));
    if(existing&&i!==s.steps.length)return;
    return {c,n,zones:caseZones(n,q.map),existing};
  }
  readStationNote(){
    // 本地调查把阅读维修员便条记为 return，之后才有断开代理的目标。
    const c=this.relevant.find(c=>c.key==='here');
    return !!c&&this.goal(c)?.n.id==='disconnect';
  }
  points(){
    const out=[];
    for(const c of this.relevant){
      const goal=this.goal(c);
      if(goal)for(const z of goal.zones)out.push({x:z.c[0],z:z.c[2],name:c.name,text:goal.n.text});
    }
    return out;
  }
  candidate(c,pl){
    if(!present(this.q,pl))return;
    const goal=this.goal(c);
    const zone=goal?.zones.find(z=>this.contains(z,pl.x,pl.y,pl.z));
    if(zone)return {...goal,zone};
  }
  current(pl){
    const entries=[];
    for(const c of this.relevant){
      const hit=this.candidate(c,pl);
      if(hit)entries.push(fieldAction(label(c,hit.n.id),hit.zone,hit.existing?'核对':hit.n.verb,hit.n.text));
    }
    return entries;
  }
  validate(entry){
    const q=this.q;
    const c=this.relevant.find(c=>entry.chapterKey.startsWith(label(c,'')));
    const live=c&&this.candidate(c,q.raid?.player);
    if(!live||label(c,live.n.id)!==entry.chapterKey||entry.z!==live.zone)return;
    for(const k of live.n.keys||[]){
      const unlocked=q.raid.doors?.list?.some(d=>d.key===KEYS[k]&&!d.locked&&(d.k>=.99||d.opened===true));
      if(!unlocked){q.raid.hud?.message?.('请先开门，所需物品为'+keyName(k),2);return;}
    }
    if(blocked(q.p,c,state(q.p,c),live.n,Date.now()))return;
    return live;
  }
  start(entry,finish=false){
    const q=this.q;
    if(q.action)return false;
    const hit=this.validate(entry);
    if(!hit)return false;
    const {c,n,zone,existing}=hit;
    if(n.timed&&!finish){
      q.action={...entry,zone,investigation:true,el:0,total:n.timed};
      q.raid.hud?.message?.(n.verb+'中，请留在目标区域 '+n.timed+' 秒',1.1);
      return true;
    }
    if(n.item&&!existing){
      const id=template(c,n.item);
      if(!pickup(q,id,itemName(c,n.item)))return false;
      this.pending.add(n);
      return true;
    }
    if(!advance(q.p,c,n))return false;
    q.note('主线记录 · '+n.text);
    return true;
  }
  kill(bot){
    const q=this.q,c=INVESTIGATIONS[0];
    if(!bot||this.seen.has(bot)||this.settled||!present(q,q.raid?.player))return;
    const s=state(q.p,c);
    if(!next(c,s)?.trial||s.streak>=rules.kills)return;
    this.seen.add(bot);
    s.streak=(s.streak||0)+1;
    put(q.p,c,s);
    q.note('父亲 · 连续击杀 '+s.streak+' / '+rules.kills+'，请生还撤离');
  }
  settle(ok,status){
    if(this.settled)return;
    this.settled=true;
    const q=this.q;
    for(const c of INVESTIGATIONS){
      const s=state(q.p,c),n=next(c,s);
      if(!n)continue;
      if(n.trial){
        if(!ok&&s.streak){
          delete s.streak;put(q.p,c,s);q.note('父亲 · 连续击杀已重置');
        }else if(status==='Survived'&&s.streak===rules.kills&&advance(q.p,c,n))q.note('主线记录 · 生存考验通过');
        continue;
      }
      if(!ok)continue;
      if(n.depart===q.map&&status!=='Transit'&&advance(q.p,c,n))q.note('主线记录 · '+n.text);
      for(const row of c.steps.slice(s.steps.length)){
        if(!this.pending.has(row)||!stored(q.p,template(c,row.item))||!advance(q.p,c,row))break;
        q.note('主线记录 · '+row.text);
      }
    }
    this.pending.clear();
  }
}
