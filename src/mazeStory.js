// The three discovery flags (knossos, jaeger, labrys) predate the
// investigation. Keep them intact, including when a PMC brought a found pass.
import {area,createStock,commitChapter,stored,takeStored,fieldAction,present,pickup,onPerson} from './chapterOps.js';
import {PASS} from './ticketRoutes.js';
export const MAZE_ID='68e3a35002661eb2d30ce387';
export const LABRYS_CARD='679b9819a2f2dd4da9023512';
export const MAZE_TAPE='688897992f6b5b76380e6af9';
export const MAZE_ITEMS={
  [MAZE_TAPE]:{name:'已故科学家的录音带',short:'科学家录音',w:1,h:1,weight:.065},
};
// The local walkthrough confirms a wait but not its duration.
export const MAZE_WAIT=60000;
export const OFFICE='door_Labyrinth_Area_06_00003';
const m='labyrinth',desk='journal';
const spot=(x,y,z,r)=>({c:[x,y,z],r,y0:y-1,y1:y+1});
const room=(c,x,z,y=1.5)=>area(c,[x,0],[0,z],y);
// Workshop, commander and provisor use the supplied chapter_*_visit boxes.
// Remaining search radii are local placements. They can be adjusted without
// changing event IDs in existing saves.
export const MAZE_STEPS=[
  ['request','请猎人调查 Knossos 设施，申请两张访问卡',desk],
  ['cards','领取两张 Labrys 访问钥匙卡',desk],
  ['orders','在二号区蒸汽通道后找到饭盒，阅读 Leshy 的命令',m,spot(7.8,1.75,-31.7,3),'阅读','68d2fa018c12620073059932'],
  ['assembly','到中央集合区核查集结记录',m,room([7.798,1.47,28.56],3.78,6.395),'调查'],
  ['commander','在通往阿里阿德涅之线的路上检查指挥官遗体',m,room([-16.939,.036,4.687],1,1),'调查'],
  ['group12','阅读助理关于第 12 组的记录',m,room([-8.919,.628,3.661],1.64,1.79),'阅读','68d2fa3abe7c1493b90cd3f9'],
  ['group3','阅读助理关于第 3 组的记录',m,spot(-11.3,.6,3.7,1.9),'阅读','68d2fa6d4aae290cf704e371'],
  ['group8','阅读助理关于第 8 组的记录',m,spot(-12.6,.6,6.2,1.9),'阅读','68d2fa9b691b7c7b34046367'],
  ['prototype','查看实验品 #1156 旁的便条',m,spot(-10.2,.5,6,2),'阅读','68e63e8d94fb983cb7098d32'],
  ['tape','打开观察室，带出已故科学家的录音带',m,spot(-9.37,1.27,7.66,2.4),'拾取',MAZE_TAPE],
  ['handover','将录音带交给猎人',desk],
  ['report','到海岸线码头排污管附近带出设施研究报告','shoreline',spot(904,-58,262,6),'拾取',PASS.labrys],
  ['read','阅读迷宫设施研究报告',desk],
];
const id=k=>'maze-'+k;
export function readMaze(raw,events){
  if(!events.includes('jaeger')||!Array.isArray(raw?.steps))return;
  const s={steps:[]};
  for(const key of raw.steps){
    const row=MAZE_STEPS[s.steps.length];
    if(!row||row[0]!==key)break;
    if(key==='request'){
      if(!Number.isSafeInteger(raw.readyAt)||raw.readyAt<MAZE_WAIT||raw.readyAt>8640000000000000)break;
      s.readyAt=raw.readyAt;
    }
    if(row[2]===m&&!events.includes('labrys'))break;
    s.steps.push(key);
  }
  return s.steps.length?s:undefined;
}
function state(p){
  const story=p.quests?.story,events=story?.events;
  if(!events?.includes('knossos')||!events.includes('jaeger'))return;
  return readMaze(story.maze,events)||{steps:[]};
}
function next(p,s=state(p)){
  if(!s)return;
  const row=MAZE_STEPS[s.steps.length];
  if(row?.[2]===m&&!p.quests.story.events.includes('labrys'))return;
  return row;
}
function advance(p,key,now){
  const s=state(p);
  if(next(p,s)?.[0]!==key)return false;
  const maze={...s,steps:[...s.steps,key]};
  if(key==='request')maze.readyAt=now+MAZE_WAIT;
  p.quests.story={...p.quests.story,maze};
  return true;
}
export function mazeChapter(p,original){
  const s=state(p);
  if(!s)return original;
  const steps=MAZE_STEPS.map(([k,text])=>({id:id(k),text,done:s.steps.includes(k)}));
  const progress=[...original.steps.slice(0,2),...steps.slice(0,2),original.steps[2],...steps.slice(2)];
  return {...original,steps:progress,complete:progress.every(r=>r.done),active:true,
    hint:'Knossos 设施钥匙用于疗养院地下室。把访问卡带到下方的转移区，抵达后消耗一张。阅读记录保留，录音和报告需带出。'};
}
export function mazeOffer(p,now=Date.now()){
  const s=state(p),n=next(p,s);
  if(!n||n[2]!==desk)return;
  const [key,label]=n;
  const reason=key==='cards'&&now<s.readyAt?'猎人仍在准备，剩余 '+Math.ceil((s.readyAt-now)/1000)+' 秒。':
    key==='handover'&&!stored(p,MAZE_TAPE)?'需要已带出的录音带。':
    key==='read'&&!stored(p,PASS.labrys)?'需要带出设施研究报告。':'';
  const detail={request:'猎人确认后需要 1 分钟准备。领取时请在仓库或整理台留出两个空格。',
    cards:'两张卡一次领取。原有卡片和已经登记的抵达记录会保留。',
    handover:'交付一盘科学家录音带。猎人会告诉你下一份报告的位置。',
    read:'报告整理了迷宫设施的研究记录。阅读后可作为「船票」的主证据提交。'}[key];
  return {id:id(key),detail,label,reason,choices:[['confirm','确认']],readyAt:key==='cards'?s.readyAt:undefined};
}
export function confirmMaze(p,where,offerId,choice,save,now=Date.now()){
  const a=mazeOffer(p,now);
  if(where!==desk||choice!=='confirm'||!a||a.id!==offerId||a.reason||!Number.isSafeInteger(now)||now<0||now>8640000000000000-MAZE_WAIT)return false;
  const key=next(p)[0];
  return commitChapter(p,()=>{
    if(key==='cards'&&(!createStock(p,LABRYS_CARD)||!createStock(p,LABRYS_CARD)))return false;
    if(key==='handover'&&!takeStored(p,MAZE_TAPE))return false;
    return advance(p,key,now);
  },save)&&'主线记录 · '+a.label;
}
export class MazeStoryRaid{
  constructor(q,contains){this.q=q;this.contains=contains;}
  current(pl){
    const q=this.q;
    if(!present(q,pl))return;
    const n=next(q.p);
    if(!n||n[2]!==q.map||!n[3]||!this.contains(n[3],pl.x,pl.y,pl.z))return;
    const [key,text,,zone,verb,tpl]=n;
    if(verb==='拾取'&&(onPerson(q.raid.loadout,tpl)||stored(q.p,tpl)))return;
    return fieldAction(id(key),zone,verb,text);
  }
  start(entry){
    const q=this.q,live=this.current(q.raid?.player);
    if(!live||live.chapterKey!==entry.chapterKey)return false;
    const [key,label,,,verb,tpl]=next(q.p);
    if(key==='tape'){
      const d=q.raid.doors?.list?.find(x=>x.id===OFFICE);
      if(!d||d.locked||d.target!==1||d.k!==1){q.raid.hud?.message?.('需要先打开观察室的门',2);return false;}
    }
    if(verb==='拾取')return pickup(q,tpl,label);
    if(!advance(q.p,key))return false;
    q.note('主线记录 · '+label);
    return true;
  }
  settle(ok){
    const q=this.q,n=ok&&next(q.p);
    if(n&&n[2]===q.map&&n[4]==='拾取'&&stored(q.p,n[5])&&advance(q.p,n[0]))q.note('主线记录 · '+n[1]);
  }
}
