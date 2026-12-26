// Chapter two. Keep the story box separate from the workbench and Keeper variants.
// Positions come from the project's achiv_plane, Ticket_gelik, Ticket_fish_house
// and huntsman_024_1 triggers. A zone supplies an interaction, not a free item.
import {transaction,walkGrid,canDiscard} from './inventory.js';
export const SKY_ID='68cbcdc4c964ab83cc0c928e';
export const SKY_ITEMS=Object.freeze({
  suv:'67bde1dc5678472f2a0e6167',recorder:'67bde22566ca1d79a202462f',
  usb:'67bde548cf0cc29475092192',box:'67bde59edb4b617a6c0d69f8',
  transcript:'689b4d39987b304021088e8d',
});
export const SKY_TEMPLATES=Object.fromEntries([
  ['suv','越野车里的闪存盘',1,1,.1],['recorder','坠机飞行记录仪',3,2,4.7],
  ['transcript','机组通话记录',1,1,.095],['usb','Elektronik 的闪存盘',1,1,.1],
  ['box','坠机现场的装甲箱',4,4,7],
].map(([key,name,w,h,weight])=>[SKY_ITEMS[key],{name,short:name,w,h,weight,desc:'坠落的天空 · 任务物品'}]));
// Walkthrough rules missing from the local chapter index. Keep version-sensitive
// values apart from the native item templates and map geometry.
export const SKY_RULES=Object.freeze({rep:20,delay:12*3600000,parts:Object.freeze({
  '590c2e1186f77425357b6124':1,'590a3b0486f7743954552bdb':4,'590a358486f77429692b2790':1
})});
function zone(x,y,z,ax,az,hy,bx,bz){
  return {c:[x,y,z],y0:y-hy,y1:y+hy,poly:[[1,1],[1,-1],[-1,-1],[-1,1]].map(([a,b])=>[x+a*ax+b*bx,z+a*az+b*bz])};
}
const plane=zone(252.8,14.1,-30.2,-10.45677,-10.75435,7.5,-14.33913,13.94236);
const car=zone(-336.42536,-58.89879,317.90634,-2.91713,-.00509,1.27575,-.00453,2.59337);
const island=zone(-248.7029,-63.30563,438.20544,-2.08817,.3306,1.86913,.37492,2.36806);
const house={c:[-405.94,-51.93,-44.5],y0:-53.93,y1:-49.93,poly:[[-403.35,-48.77],[-402.57,-40.81],[-408.54,-40.23],[-409.32,-48.19]]};
const steps=[
  ['plane','调查森林坠机现场','woods',plane],
  ['contact','向 Prapor 报告坠机，关系需达到 0.20'],
  ['suv','从海岸线隧道附近的越野车取出闪存盘并带出','shoreline',car],
  ['handSuv','交给 Prapor 越野车里的闪存盘'],
  ['recorder','从森林的坠机现场带出飞行记录仪','woods',plane],
  ['deposit','在海岸线渔岛的屋内放置飞行记录仪','shoreline',island],
  ['repair','交给 Prapor 一套工具、4 块印制电路板和 1 节可充电电池'],
  ['wait','等候 Prapor 修复记录仪，回来确认消息'],
  ['transcript','在海岸线村庄主席家找到机组通话记录并带出','shoreline',house],
  ['usb','从主席家带出 Elektronik 的闪存盘','shoreline',house],
  ['read','在 Prapor 处核对通话记录和闪存盘'],
  ['box','在森林坠机现场搜寻装甲箱并带出','woods',plane],
  ['decide','与 Prapor 对话，决定装甲箱的归属'],
];
const has=(p,key)=>p.quests?.items?.some(a=>a.id===SKY_ITEMS[key]&&Number.isSafeInteger(a.n)&&a.n>0);
const take=(p,key)=>{
  if(!has(p,key))return false;
  const id=SKY_ITEMS[key],row=p.quests.items.find(a=>a.id===id&&a.n>0);
  p.quests.items=p.quests.items.flatMap(a=>a!==row?[a]:a.n===1?[]:[{...a,n:a.n-1}]);
  return true;
};
export function readSky(raw){
  if(!Array.isArray(raw?.steps))return;
  const s={steps:[]};
  for(const [key] of steps){
    if(raw.steps[s.steps.length]!==key)break;
    if(key==='repair'){
      if(!Number.isSafeInteger(raw.readyAt)||raw.readyAt<SKY_RULES.delay||raw.readyAt>8640000000000000)break;
      s.readyAt=raw.readyAt;
    }
    if(key==='decide'){
      if(!['give','keep'].includes(raw.choice))break;
      s.choice=raw.choice;
    }
    s.steps.push(key);
  }
  return s.steps.length?s:undefined;
}
const progress=p=>readSky(p.quests?.story?.falling)||{steps:[]};
const next=s=>steps[s.steps.length];
function set(p,s,key){
  if(next(s)?.[0]!==key)return false;
  const story=p.quests.story??{v:1,events:[]};
  p.quests.story={...story,falling:{...s,steps:[...s.steps,key]}};
  return true;
}
export function boxRoute(p){
  const branch=progress(p).choice;
  if(branch==='give')return 'recover';
  if(branch==='keep'&&has(p,'box'))return 'retained';
  return null;
}
export function skyJournal(p){
  const s=progress(p);
  const hint=s.choice==='keep'?'已保留装甲箱。接下来可在「船票」中继续。':s.choice==='give'?'已交出装甲箱。「船票」中需先找回它。':
    next(s)?.[0]==='wait'?'维修完成时间 '+new Date(s.readyAt).toLocaleString('zh-CN'):'调查坠机现场开始本章。找到任务物品后，成功带出才计入进度。';
  return {id:SKY_ID,name:'坠落的天空',active:!!s.steps.length,complete:!!s.choice,hint,
    steps:steps.map(([id,text])=>({id:'sky-'+id,text,done:s.steps.includes(id)}))};
}
function supplies(p){
  const left=new Map(Object.entries(SKY_RULES.parts)),rows=[];
  for(const grid of [p.stash,p.stash?.table].filter(Boolean))for(const row of walkGrid(grid)){
    const it=row.item,n=left.get(it.id);
    if(!n||row.locked||!row.grid.canMove(it)||!canDiscard(it))continue;
    rows.push(row);left.set(it.id,n-1);
  }
  return {rows,full:[...left.values()].every(n=>n===0)};
}
export function skyOffer(p,trader,now=Date.now()){
  if(trader!=='prapor')return;
  const s=progress(p),step=next(s);
  if(!step||step[2])return;
  const [key,label]=step;
  let reason='';
  if(key==='contact'&&!(p.career?.dealers?.prapor?.rep>=SKY_RULES.rep))reason='与 Prapor 的关系还未达到 0.20。';
  if(key==='handSuv'&&!has(p,'suv'))reason='任务仓库缺少越野车里的闪存盘。';
  if(key==='read'&&(!has(p,'transcript')||!has(p,'usb')))reason='还需带出通话记录与闪存盘。';
  if(key==='repair'&&!supplies(p).full)reason='仓库中可交付的维修材料不足。';
  if(key==='wait'&&now<s.readyAt)reason='请在 '+new Date(s.readyAt).toLocaleString('zh-CN')+' 后返回。';
  if(key==='decide'&&!has(p,'box'))reason='任务仓库中没有坠机现场的装甲箱。';
  const detail=key==='repair'?'从仓库或整理台扣除所列材料。锁定的物品不会被使用。维修需要 12 小时。':
    key==='read'?'记录把线索指向驾驶舱附近。提交闪存盘后，回到森林搜寻装甲箱。':
    key==='decide'?'交出后需要在下一章找回装甲箱。保留会跳过找回任务。确认后本章选择将写入存档。':'确认后记录本次调查进度。';
  return {id:'sky-'+key,chapter:'坠落的天空',label,detail,reason,choices:key==='decide'?[['give','交出装甲箱'],['keep','保留装甲箱']]:[['confirm','确认']]};
}
export function confirmSky(p,trader,id,choice,save,now=Date.now()){
  const offer=skyOffer(p,trader,now);
  if(!offer||offer.reason||offer.id!==id||!offer.choices.some(c=>c[0]===choice))return false;
  const s=progress(p),[key]=next(s),q=p.quests,prior=q.story,items=q.items;
  const parts=key==='repair'?supplies(p):null;
  let ok=false;
  try{
    ok=transaction(parts?.rows.map(r=>r.grid)||[],()=>{
      if(parts){
        if(!parts.full||!parts.rows.every(r=>r.grid.remove(r.item)))return false;
        s.readyAt=now+SKY_RULES.delay;
      }
      if(key==='handSuv'&&!take(p,'suv'))return false;
      if(key==='read'&&!take(p,'usb'))return false;
      if(key==='decide'){
        if(choice==='give'&&!take(p,'box'))return false;
        s.choice=choice;
      }
      if(!set(p,s,key))return false;
      return save()===true;
    });
    return ok&&('主线记录 · '+(key==='decide'?offer.choices.find(c=>c[0]===choice)[1]:offer.label));
  }finally{
    if(!ok){q.story=prior;q.items=items;}
  }
}
export class SkyRaid{
  constructor(q,contains,make){this.q=q;this.contains=contains;this.make=make;this.pending=new Set();this.collected=new Set();}
  current(pl){
    const {p,map,scav,raid}=this.q;
    if(scav||!pl||pl.body?.dead||raid?.ended||!raid?.loadout)return;
    const s=progress(p);
    // Re-evaluate the two clues in story order, even if the transcript was
    // dropped and only the USB survived a previous raid.
    for(const k of ['transcript','usb']){
      if(k!==next(s)?.[0])continue;
      if(!has(p,k)&&!(this.pending.has(k)&&raid.loadout.allItems().some(it=>it.id===SKY_ITEMS[k])))break;
      s.steps.push(k);
    }
    const step=next(s);
    if(!step||step[2]!==map||!this.contains(step[3],pl.x,pl.y,pl.z))return;
    const [key,label,,z]=step;
    if(this.pending.has(key)&&raid.loadout.allItems().some(it=>it.id===SKY_ITEMS[key]))return;
    if(key==='deposit'&&!has(p,'recorder'))return;
    const verb=key==='plane'?'调查':key==='deposit'?'放置':'拾取';
    return {sky:key,label:SKY_TEMPLATES[SKY_ITEMS[key]]?.name||label,verb,z,item:true,x:z.c[0],y:z.c[1],zz:z.c[2]};
  }
  start(entry){
    const {q}=this,live=this.current(q.raid?.player);
    if(!live||entry.sky!==live.sky)return false;
    const key=live.sky,s=progress(q.p);
    if(key==='plane'||key==='deposit'){
      if(key==='deposit'&&!take(q.p,'recorder'))return false;
      if(!set(q.p,s,key))return false;
      q.note('主线记录 · '+live.label);
      return true;
    }
    const id=SKY_ITEMS[key],l=q.raid.loadout;
    if(!id||has(q.p,key)||l.allItems().some(it=>it.id===id))return false;
    const it=this.make(id);
    it.foundInRaid=true;
    if(!l.add(it)){q.raid.hud?.message?.('背包空间不足',2);return false;}
    this.pending.add(key);
    this.collected.add(it);
    q.note('已拾取 · '+live.label+'，请带出');
    q.raid.afterEquip?.();
    return true;
  }
  settle(ok,loadout){
    const {p}=this.q;
    if(ok){
      for(const [key] of steps){
        if(!this.pending.has(key)&&!['transcript','usb'].includes(key))continue;
        if(has(p,key)&&set(p,progress(p),key))this.q.note('主线记录 · '+SKY_TEMPLATES[SKY_ITEMS[key]].name);
      }
    }else if(loadout){
      for(const it of this.collected)loadout.remove(it);
    }
    this.collected.clear();
    this.pending.clear();
  }
}
