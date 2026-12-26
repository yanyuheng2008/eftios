import { cashTransaction } from './cashBalance.js';
import { ITEMS } from './items.js';
import {readSky,skyJournal,skyOffer} from './fallingSkies.js';
import {readTicket,ticketJournal,ticketOffer,ticketIntercom,passControl} from './ticketStory.js';
import {MAZE_ID,readMaze,mazeChapter} from './mazeStory.js';
import {readBoreas,boreasOffer} from './boreasStory.js';
import {readInvestigations,investigationJournal,investigationOffers} from './investigations.js';
import {INVESTIGATIONS} from './investigationData.js';
import { walkGrid, canDiscard, transaction } from './inventory.js';
// Chapter IDs and the order of the known objectives come from the workspace's
// story_walkthrough/crosswalk.json and REPORT.md. A journal entry is not a
// trader quest, an ending ticket or permission to grant an item.
const tour='68cbd33676fe74b1e80bfd91', maze=MAZE_ID;
const chapters=[
  {id:tour,name:'旅程',steps:[
    ['groundZero','以 PMC 身份从中心区撤离'],
    ['therapist','拜访治疗师'],
    ['streetPass','与治疗师对话，支付 250,000 ₽ 解锁街区'],
    ['ragman','向 Ragman 打听立交桥'],
    ['interchange','从立交桥撤离或进入 3 次'],
    ['skier','向 Skier 打听海关'],
    ['customs','从海关撤离或进入 3 次'],
    ['materials','交给 Skier 5 件战局中找到的建筑材料'],
    ['mechanic','向 Mechanic 打听工厂'],
    ['factory','从工厂撤离或进入 3 次'],
    ['weapons','交给 Mechanic 2 把战局中找到的枪械'],
    ['prapor','向 Prapor 打听森林'],
    ['woodsKills','在森林击杀 3 名敌人'],
    ['woods','从森林撤离或进入 3 次'],
    ['portGate','在海岸线东南找到通往码头的入口'],
    ['intercom','在监视塔南侧找到对讲机'],
    ['garrison','对准对讲机上方的通话按钮，联系港口驻军'],
    ['shorelineExit','联系驻军后从海岸线撤离或再进入 3 次'],
    ['reservePass','向 Prapor 交付 5 枚 PMC 狗牌，取得储备站通行许可'],
    ['lighthousePass','向 Mechanic 支付 8,000 美元，取得灯塔通行许可'],
    ['labsTransit','携带实验室访问钥匙卡，从工厂或街区转移至实验室'],
    ['labSewer','在实验室地下找到排水系统撤离路线'],
    ['labServer','搜查实验室机房'],
    ['labOffice','搜查实验室二楼的管理办公室'],
  ],hint:'快速撤离也计入撤离目标。转移不计撤离。点击商人头像拜访，在「对话」中选择物品并确认交付。联系驻军后仍需通行许可才能进入码头。'},
  {id:'68cbcdc4c964ab83cc0c928e',name:'坠落的天空'},
  {id:'68da33fe00868edcb6025ac4',name:'船票'},
  ...INVESTIGATIONS.map(({id,name})=>({id,name})),
  {id:maze,name:'迷宫',steps:[
    ['knossos','在海岸线找到通往迷宫的转移区'],
    ['jaeger','前往商人界面拜访猎人'],
    ['labrys','从海岸线经转移区进入迷宫'],
  ],hint:'这里记录已确认的探索经历。拜访和进入迷宫不会代替对话、发卡或阅读文件。'},
];
const visits=['interchange','customs','factory','woods'];
// Boreas is from the newer PvE data, separate from the nine local ChapterIds.
// A partial import must not turn the last flag alone into a merchant unlock.
export function hasStoryEvent(profile,key){
  const story=readStory(profile?.quests?.story);
  if(key==='boreasTransportReported')return story?.boreas?.at(-1)===key;
  return !!story?.events.includes(key);
}
const mapKey=map=>['factory4_day','factory4_night'].includes(map)?'factory':map;
const labAreas=['labSewer','labServer','labOffice'];
function ready(events,key){
  if(events.includes(key))return false;
  if(key==='woods'||key==='woodsKills')return events.includes('prapor');
  if(key==='reservePass'||key==='lighthousePass')return events.includes('shorelineExit');
  if(labAreas.includes(key))return events.includes('labsTransit');
  return chapters.some(c=>c.steps?.find(([id])=>!events.includes(id))?.[0]===key);
}
function append(events,key) {
  if(events.includes(key)||!ready(events,key))return false;
  const step=chapters.flatMap(c=>c.steps||[]).find(([id])=>id===key);
  if(!step)return false;
  events.push(key);
  return step[1];
}
// Reading the journal never writes a legacy profile. Replay pending counts
// only for current objectives. A counter cannot itself grant paid access.
export function readStory(data){
  if(data?.v!==1 || !Array.isArray(data.events))return;
  const events=[];
  for(const key of data.events)if(typeof key==='string')append(events,key);
  const story={v:1,events};
  Object.assign(story,readBoreas(data));
  const falling=readSky(data.falling);
  if(falling)story.falling=falling;
  const ticket=readTicket(data.ticket,falling);
  if(ticket)story.ticket=ticket;
  const investigation=readMaze(data.maze,events);
  if(investigation)story.maze=investigation;
  const cases=readInvestigations(data.cases);
  if(cases)story.cases=cases;
  if(!events.length&&!story.boreas&&!story.falling&&!story.cases)return;
  for(const id of [...visits,'woodsKills','shorelineExit']){
    const n=data.counts?.[id];
    if(!events.includes(id)&&ready(events,id)&&Number.isInteger(n)&&n>0&&n<3)(story.counts??={})[id]=n;
  }
  return story;
}
export const streetAccess=profile=>!!readStory(profile?.quests?.story)?.events.includes('streetPass');
const allLabs=events=>labAreas.every(key=>events.includes(key));
export const tourComplete=profile=>allLabs(readStory(profile?.quests?.story)?.events||[]);
function record(profile,key,increment=false){
  if(!profile?.quests)return false;
  const story=readStory(profile.quests.story)||{v:1,events:[]};
  if(!ready(story.events,key)||story.events.includes(key))return false;
  if(increment){
    const counts=story.counts??={};
    const n=counts[key]=(counts[key]||0)+1;
    if(n<3){
      profile.quests.story=story;
      const label={interchange:'立交桥',customs:'海关',factory:'工厂',woods:'森林',woodsKills:'森林击杀',shorelineExit:'海岸线'}[key];
      return '主线记录 · '+label+' '+n+' / 3';
    }
  }
  const text=append(story.events,key);
  if(!text)return false;
  profile.quests.story=readStory(story);
  return '主线记录 · '+text;
}
export function storyJournal(profile){
  const {events=[],counts={}}=readStory(profile.quests?.story)||{};
  const last=events.at(-1);
  const rows=chapters.map(c=>({
    id:c.id,name:c.name,hint:c.hint||'本章尚未开放。',
    steps:(c.steps||[]).map(([id,text])=>({id,text:text+(counts[id]?'  ·  '+counts[id]+' / 3':''),done:events.includes(id)})),
    active:c.id===tour || (c.id===maze && events.includes('knossos')),
    complete:c.id===tour && allLabs(events),
  }));
  rows[1]=skyJournal(profile);
  rows[2]=ticketJournal(profile);
  rows.splice(3,INVESTIGATIONS.length,...investigationJournal(profile));
  rows[8]=mazeChapter(profile,rows[8]);
  const current=rows.slice(1,8).find(c=>c.active&&!c.complete);
  return {chapters:rows,activeId:current?.id||chapters.find(c=>c.steps?.some(([id])=>id===last))?.id||tour};
}
export function storySurvival(profile,map,scav,result,matchStatus){
  if(scav || result!=='extracted' || !['survived','runs'].includes(matchStatus))return false;
  if(map==='shoreline')return record(profile,'shorelineExit');
  if(map==='ground_zero'||map==='ground_zero_high')return record(profile,'groundZero');
  if(visits.includes(mapKey(map)))return record(profile,mapKey(map));
  return false;
}

// level29 ExperienceTriggers 7880 and 8124. World-space box centres and
// half-axes, projected to XZ in the same coordinate system as pick.json.
function volume(x,y,z,ax,az,by,cx,cz){
  return {y0:y-by,y1:y+by,poly:[[1,1],[1,-1],[-1,-1],[-1,1]].map(([a,c])=>[x+a*ax+c*cx,z+a*az+c*cz])};
}
const gateway=volume(917.16222,-54.88,382.61113,-32.94239,119.14982,7.5,41.28941,11.41564);
const handset=volume(913.474,-56.695,261.90698,-1.81639,.8371,2.5,.8371,1.81639);
// level516 Tour_10_*_visit. Use the chapter boxes, not the wider
// Marafon_2024/Server_room or a generic exit radius.
const tourLabBoxes={
  labOffice:volume(170.3091,6.01661,-343.07937,-9.55,0,1.97,0,6.76),
  labServer:volume(127.17961,4.60873,-305.21937,-12.5,0,3.5,0,25),
  labSewer:volume(131.52911,-3.40127,-263.09937,-5,0,2,0,5),
};
export function tourLabsOpen(profile){
  const events=readStory(profile?.quests?.story)?.events;
  return !!events?.includes('reservePass') && events.includes('lighthousePass') &&
    !allLabs(events);
}
export function surveyTourLabs(q,player,contains){
  const events=q.p.quests?.story?.events;
  if(!events?.includes('labsTransit') || !player || player.body?.dead || q.raid?.ended)return;
  for(const id of labAreas){
    if(events.includes(id)||!contains(tourLabBoxes[id],player.x,player.y,player.z))continue;
    const note=record(q.p,id);
    if(note)q.note(note);
  }
}
// Reuse the actual switch 8629 upper button, not the card reader below.
// First contact is the rejected call (8449), never the transit grant.
export class PortCall {
  constructor(quests,contains){
    this.q=quests;this.contains=contains;
    this.button={x:912.921,y:-57.627,z:262.416,tip:'联系港口驻军'};
    // Level 29 exports Speaker (7405) as a Switch. The lower reader uses
    // a separate interactive proxy (7390). A positional lookup within .4 m
    // would resolve both transforms to the speaker.
    this.cardButton={x:912.96412,y:-57.923,z:262.51546,tip:'验证激活卡',
      boxes:[[913.138,-57.017,262.435,-.071,0,.025,0,.1,0,-.034,0,-.099]]};
    this.letterButton={...this.button,tip:'出示通行信'};
    this.finalButton={...this.cardButton,tip:'核验港口门卡'};
  }
  inside(zone,p){
    return !!p && !p.body?.dead && !this.q.raid?.ended && this.contains(zone,p.x,p.y,p.z);
  }
  tick(p){
    const events=this.q.p.quests?.story?.events;
    if(!events?.includes('woods')||!events.includes('woodsKills')||events.includes('garrison'))return;
    for(const [key,zone] of [['portGate',gateway],['intercom',handset]]){
      if(events.includes(key)||!this.inside(zone,p))continue;
      const note=record(this.q.p,key);
      if(note)this.q.note(note);
    }
  }
  target(p){
    const events=this.q.p.quests?.story?.events;
    if(!this.inside(handset,p))return;
    if(events?.includes('intercom')&&!events.includes('garrison'))return this.button;
    if(events?.includes('garrison')){
      const mode=passControl(this.q);
      if(mode==='test')return this.cardButton;
      if(mode==='speaker')return this.letterButton;
      if(mode==='reader')return this.finalButton;
    }
  }
  use(button,p){
    if(!button||button!==this.target(p))return false;
    if(button!==this.button)return ticketIntercom(this.q,true);
    const note=record(this.q.p,'garrison');
    if(!note)return false;
    this.q.note(note);
    this.q.raid?.hud?.message?.('港口驻军拒绝放行，要求你离开。请从海岸线撤离。',5);
    return true;
  }
}
export function storyKill(profile,map,scav){
  return !scav && map==='woods' && record(profile,'woodsKills',true);
}
export function storyVisit(profile,trader){
  if(!['therapist','jaeger','ragman','skier','mechanic','prapor'].includes(trader))return false;
  return record(profile,trader);
}
const exchanges=[
  {id:'streetPass',trader:'therapist',label:'解锁塔科夫街区',cost:250000},
  {id:'materials',trader:'skier',label:'战局中找到的建筑材料',count:5},
  {id:'weapons',trader:'mechanic',label:'战局中找到的枪械',count:2},
  {id:'reservePass',trader:'prapor',label:'储备站通行许可 · PMC 狗牌',count:5},
  {id:'lighthousePass',trader:'mechanic',label:'灯塔通行许可',cost:8000,currency:'dollar'},
];
export function storyOffers(profile,trader){
  const events=readStory(profile.quests?.story)?.events||[];
  return [...exchanges.filter(x=>x.trader===trader&&ready(events,x.id)),skyOffer(profile,trader),ticketOffer(profile,trader),
    ...investigationOffers(profile,trader),boreasOffer(profile,trader)].filter(Boolean);
}
export const storyExchange=(profile,trader)=>storyOffers(profile,trader)[0];
function* availableRows(profile){
  for(const grid of [profile.stash,profile.stash?.table].filter(Boolean)){
    for(const row of walkGrid(grid)){
      if(!row.locked && row.grid.canMove(row.item) && canDiscard(row.item))yield row;
    }
  }
}
function candidateRows(profile,offer){
  if(!offer?.count)return [];
  return [...availableRows(profile)].filter(({item})=>{
    const d=ITEMS[item.id];
    if(offer.id==='reservePass')return d?.sub==='Dogtags' && ['BEAR','USEC'].includes(d.dogtagSide) &&
      item.dogtag?.side===d.dogtagSide && item.dogtag.level>0;
    return item.foundInRaid && (offer.id==='weapons'?d?.cat==='weapon':d?.sub==='Building materials');
  });
}
function dollars(profile){
  return [...availableRows(profile)].filter(({item})=>item.id==='dollar' &&
    Number.isSafeInteger(item.count) && item.count>0 && item.count<=ITEMS.dollar.stack);
}
export function storyBalance(profile,offer){
  if(offer.currency==='dollar')return dollars(profile).reduce((n,row)=>n+row.item.count,0);
  return Number.isFinite(profile.money)?profile.money:0;
}
export function storyCandidates(profile,trader){
  return candidateRows(profile,storyExchange(profile,trader)).map(row=>row.item);
}
// Resolve the selected instances again at confirmation. UIDs can recur after
// loading a profile. A different gun of the same type must never be consumed.
export function confirmExchange(profile,trader,id,selected=[],save){
  const offer=storyExchange(profile,trader);
  if(!offer || offer.choices || offer.id!==id || !Array.isArray(selected))return false;
  let rows=[];
  if(offer.cost){
    if(selected.length || storyBalance(profile,offer)<offer.cost)return false;
    if(offer.currency==='dollar')rows=dollars(profile);
  }else{
    if(selected.length!==offer.count||new Set(selected).size!==offer.count)return false;
    const candidates=candidateRows(profile,offer);
    rows=selected.map(item=>candidates.find(row=>row.item===item));
    if(rows.some(row=>!row))return false;
  }
  // record() creates a replacement journal. Roll its reference and the cash
  // balance back together with the grid transaction if the save is rejected.
  const q=profile.quests,prior=q.story,money=profile.money;
  let committed=false,note;
  try{
    committed=cashTransaction(profile,rows.map(r=>r.grid),()=>{
      if(offer.currency==='dollar'){
        let remaining=offer.cost;
        for(const {item,grid} of rows){
          const used=Math.min(item.count,remaining);
          if(used===item.count){
            if(!grid.remove(item))return false;
          }else item.count-=used;
          remaining-=used;
          if(!remaining)break;
        }
        if(remaining)return false;
      }else if(offer.cost)profile.money-=offer.cost;
      else if(!rows.every(row=>row.grid.remove(row.item)))return false;
      note=record(profile,id);
      return !!note && (save===undefined || save()===true);
    });
    return committed&&note;
  }finally{
    if(!committed){
      q.story=prior;
      if(offer.cost&&offer.currency!=='dollar')profile.money=money;
    }
  }
}
function mazeRoute(t){
  return t?.id===43 && t.name==='SHO_TRANSIT_43' && t.to==='labyrinth';
}
export function storyTransitZone(profile,map,scav,point){
  return !scav && map==='shoreline' && mazeRoute(point) && record(profile,'knossos');
}
export function storyArrival(profile,map,scav,ticket){
  if(scav)return false;
  if(map==='shoreline')return record(profile,'shorelineExit',true);
  if(map==='labs' && ticket?.v===1 && ticket.to==='labs'){
    const street=ticket.from==='streets' && ticket.id===5 && ticket.name==='STR_TRANSIT_5';
    const factory=['factory4_day','factory4_night'].includes(ticket.from) && ticket.id===14 && ticket.name==='FAC_TRANSIT_14';
    if(street || factory)return record(profile,'labsTransit');
  }
  if(visits.includes(mapKey(map)))return record(profile,mapKey(map),true);
  if(map==='labyrinth' && ticket?.from==='shoreline' && mazeRoute(ticket))return record(profile,'labrys');
  return false;
}
