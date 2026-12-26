// The local chapter index supplies an id, not an inventory template or a
// merchant task. Keep the actual recipe inputs, products and moved cases apart.
import {readSky,boxRoute,SKY_ITEMS} from './fallingSkies.js';
import {stored,takeStored,inStock,stockCount,spendStock,stock,createStock,commitChapter,area,present,onPerson,fieldAction,pickup,owns} from './chapterOps.js';
import {PASS,MAP_KEYS,CHARMS,ROUTE_ITEMS,regularPassItems,appendRoute,branchOf,checkPass,validProofIds,
  submitted,quota,deliverProof,routeOffer,performRoute,TICKET_RULES} from './ticketRoutes.js';
import {openTicketCase} from './ammoPack.js';
import {ITEMS,BY_ID} from './items.js';
import {HIDEOUT} from './hideoutCatalog.js';
import {terminalTask,registerTerminalTask,hasTerminalResult} from './terminalQuestData.js';
export const TICKET_ID='68da33fe00868edcb6025ac4';
export const TICKET=Object.freeze({
  caseInput:'68fa8e253666e2fd5b00a626',caseOutput:'68dfc07da7cfeed3e60204e7',jammer:'67bdea3ecf0cc29475092196',
  blue:'6389c8c5dbfd5e4b95197e6b',kruglov:'67bdea8667098e658f064695',activated:'67bdf04d66ca1d79a2024637',
  master:'67bdf097600629c8f20322e5',coder:'67c0324acc87f341720274b6',key:'68e95d71a3d110355b03e529',
  blank:'67c031b79320f644db06f456',praporHash:'67c04a9bd98287be7b0923d8',kermanHash:'67c0345b354fca26a0008036',
  praporCard:'67c04a6f9152fbdfa306cc66',kermanCard:'67c033fd0610e91bea056998',keeperCard:'67c04dac9320f644db06f45c',
});
export const TICKET_REGULAR=regularPassItems(TICKET);
export const TICKET_TEMPLATES={...ROUTE_ITEMS,
  [TICKET.jammer]:{name:'实验型信号干扰器',short:'干扰器',w:1,h:2,weight:.3},
  [TICKET.master]:{name:'TerraGroup 实验室总钥匙卡',short:'总钥匙卡',w:1,h:1,weight:.01},
  [TICKET.coder]:{name:'RFID 钥匙卡加密装置',short:'加密装置',w:1,h:1,weight:.5},
};
const journal='journal';
const agree=[['accept','接受委托'],['refuse','拒绝委托']];
const intro=[
  ['laptop','在一级情报中心查阅 Kerman 的笔记本电脑',journal],
];
const recover=[
  ['camp','在灯塔调查 Prapor 的营地','lighthouse'],
  ['folder','转交 3 份 TerraGroup 蓝色文件夹，联系灯塔商人',journal],
  ['signal','在立交桥 ULTRA 信号区发射黄色信号弹，随后在同一局击杀 15 名敌人','interchange'],
  ['recover','向 Prapor 取回坠机装甲箱','prapor'],
];
const core=[
  ['jammer','从实验室带出实验型信号干扰器','labs'],
  ['prepare','在工作台核对并移交坠机装甲箱',journal],
  ['open','在工作台完成装甲箱配方，领取后取出克鲁格洛夫的钥匙卡',journal],
  ['instructions','阅读 RFID 说明',journal],
  ['job','回复 Kerman 的门卡委托',journal,agree],
];
const card=[
  ['reader','调查实验室的门卡设备','labs'],
  ['mechanic','向 Mechanic 询问 Elektronik 的房间并领取钥匙','mechanic'],
  ['coder','在街区找到 Elektronik 的钥匙卡加密装置并带出','streets'],
  ['master','在街区带出实验室总钥匙卡','streets'],
  ['activated','在情报中心激活克鲁格洛夫的钥匙卡，领取后核对',journal],
  ['intercom','携带激活卡在海岸线码头对讲机下方的读卡器试刷','shoreline'],
  ['evidence','回复 Kerman 的证据委托',journal,agree],
];
const route=choice=>choice==='keep'?'retained':choice==='give'?'recover':null;
function stages(s){
  const list=[...intro,...(s.origin==='recover'?recover:[]),...core];
  if(s.job==='accept')list.push(...card);
  return appendRoute(list,s);
}
// Replay an ordered prefix. Only read a choice at its own step. Once a case
// is exchanged, the recorded origin remains usable without needing a new box.
export function readTicket(raw,falling){
  const origin=route(readSky(falling)?.choice);
  if(!origin||raw?.origin!==origin||!Array.isArray(raw.steps))return;
  const s={origin,steps:[]},proof=validProofIds(raw.proof);
  for(const key of raw.steps){
    const node=stages(s)[s.steps.length];
    if(!node||key!==node[0])break;
    if(quota(key)){
      if(proof.length<quota(key))break;
      s.proof=proof.slice(0,quota(key));
    }
    if(node[3]){
      if(!node[3].some(([id])=>id===raw[key]))break;
      s[key]=raw[key];
    }
    s.steps.push(key);
  }
  const limit=quota(next(s)?.[0]);
  if(limit&&proof.length&&proof.length<limit)s.proof=proof;
  return s.steps.length?s:undefined;
}
function state(p){
  const story=p.quests?.story;
  const recorded=readTicket(story?.ticket,story?.falling);
  if(recorded)return recorded;
  const origin=boxRoute(p);
  return origin?{origin,steps:[]}:null;
}
function next(s){return s&&stages(s)[s.steps.length];}
function advance(p,s,key,choice){
  const n=next(s);
  if(!n||n[0]!==key||n[3]&&!n[3].some(([id])=>id===choice))return false;
  const ticket={...s,steps:[...s.steps,key]};
  if(n[3])ticket[key]=choice;
  p.quests.story={...p.quests.story,ticket};
  return true;
}
export const ticketBranch=p=>branchOf(state(p));
export function clearedTicketBranch(p){
  const s=state(p);
  return s?.steps.at(-1)==='clearance'&&p.quests.story.events?.includes('garrison')?branchOf(s):null;
}
export function ticketClearance(p,loadout=p?.loadout){
  const s=state(p);
  if(s?.steps.at(-1)!=='clearance'||!p.quests.story.events?.includes('garrison'))
    return {ok:false,reason:'尚未取得港口通行资格。'};
  return checkPass(p,s,loadout,TICKET);
}
export function ticketJournal(p){
  const s=state(p);
  const row={id:TICKET_ID,name:'船票',active:!!s,complete:false,steps:[]};
  if(!s)return {...row,hint:readSky(p.quests?.story?.falling)?.choice==='keep'
    ?'你已选择保留装甲箱，但任务物品专用仓库中缺少「坠机现场的装甲箱」。'
    :'完成第 2 章「坠落的天空」，在最后的对话中决定保留还是交出装甲箱。'};
  const branch=ticketBranch(p);
  const from=s.origin==='recover'?'已交出装甲箱，需要从营地线索开始找回。':'已保留装甲箱，跳过营地与找回任务。';
  const complete=s.steps.at(-1)==='clearance';
  const end=terminalTask(branch);
  const hint=complete&&hasTerminalResult(p.quests,end)?'已完成码头撤离 · '+end.label+'。':
    complete?'已核验本路线凭据。进入码头前将再次检查通行物品。':
    branch==='survivor'?'领取通行信后随身携带，使用上方通话按钮。':
    branch==='fallen'?'按 Prapor 的要求带出危险物品箱，领取 U 盘后在情报中心写卡。':
    branch==='evidence'?'在实验室管理办公室和机房寻找证据，也可以提交其他章节的证据。':
    branch==='savior'?'调查各章的主要线索，已提交的证据会保留。':
    branch==='debtor'?'地形图分布在工厂办公室、街区 Cardinal 公寓、海关宿舍、森林坠机点和灯塔营地。':
    s.steps.includes('prepare')?'开箱和写卡配方在藏身处生产。需要的工具在领取时返还。':from;
  return {...row,complete,origin:s.origin,branch,hint,steps:stages(s).map(([key,text,,choices])=>{
    const label=choices?.find(([id])=>s[key]===id)?.[1];
    return {id:'ticket-'+key,text:text+(label?' · '+label:''),done:s.steps.includes(key)};
  })};
}
const details={
  laptop:'根据笔记本里的线索，必须先取得装甲箱，再用实验型信号干扰器开箱。',
  folder:'交付仓库或整理台中 3 份未锁定的蓝色文件夹。完成后前往立交桥的信号区。',
  recover:'将找回的装甲箱存入任务仓库。',
  prepare:'将任务仓库中的坠机装甲箱转为工作台配方所需的加固手提箱，放到仓库。干扰器会保留。',
  open:'从已完成的工作台产物中取出克鲁格洛夫的钥匙卡。同时取出内附欧元、门禁卡和贵重物品。操作会消耗这个加固手提箱。',
  instructions:'门卡需要在情报中心激活。需要空白 RFID 卡、克鲁格洛夫的钥匙卡、实验室总钥匙卡和加密装置。',
  job:'接受将调查实验室门卡设备。拒绝将转到 Prapor 的路线。确认后会保存这项选择。',
  mechanic:'将 Elektronik 的钥匙放到仓库。进战局前请带上它。',
  activated:'核对仓库中的激活卡，不消耗门卡。下一步将卡带到海岸线对讲机。',
  evidence:'接受将开始收集证据。拒绝将转到 Prapor 的路线。确认后会保存这项选择。',
};
export function ticketOffer(p,where){
  const s=state(p),n=next(s);
  if(!n||where!==n[2]||![journal,'prapor','mechanic'].includes(where))return;
  const [key,label,,choices]=n;
  let reason='';
  if(key==='laptop'&&!(p.hideout?.areas?.[11]?.level>=1))reason='先在藏身处建造一级情报中心。';
  if(key==='folder'&&stockCount(p,TICKET.blue)<3)reason='需要 3 份蓝色文件夹，当前可交付 '+stockCount(p,TICKET.blue)+' 份。';
  if(key==='prepare'){
    if(!(p.hideout?.areas?.[10]?.level>=1))reason='先在藏身处建造一级工作台。';
    else if(!stored(p,SKY_ITEMS.box)||!stored(p,TICKET.jammer))reason='任务仓库里缺少坠机装甲箱或干扰器。';
  }
  if(key==='open'&&!inStock(p,TICKET.caseOutput))reason='请先在一级工作台完成加固手提箱配方并领取产物。';
  if(key==='activated'&&!inStock(p,TICKET.activated))reason='请先在情报中心完成激活配方并领取门卡。';
  return {chapter:'船票',id:'ticket-'+key,label,detail:details[key],choices:choices||[['confirm','确认']],reason,
    ...(!details[key]?routeOffer(p,s,key,TICKET):{})};
}
// Lost-property desk, scoped to the current objective. A production order
// reserves both its tools and its output until it is cancelled or collected.
// Rebuilding a written card still requires its original recipe and a blank.
export function ticketReplacements(p){
  const s=state(p);
  if(!s||p.stats?.active||p.transit)return [];
  const stage=next(s)?.[0]||'complete',b=branchOf(s),offers=[];
  if(hasTerminalResult(p.quests,terminalTask(b)))return [];
  const pending=new Set(Object.values(p.hideout?.prod||{}).flatMap(jobs=>
    jobs.map(j=>HIDEOUT.byId[j.id]?.out?.tpl)));
  const held=tpl=>pending.has(tpl)||owns(p,tpl);
  function offer(key,tpl=TICKET[key]){
    if(!tpl||held(tpl))return;
    const item=BY_ID[tpl]||ITEMS[tpl];
    if(!item)return;
    const cost=Math.max(TICKET_RULES.replacement,Math.ceil(item.price||0));
    const fee=cost.toLocaleString('en-US')+' ₽';
    offers.push({id:'ticket-replace-'+key+'-'+stage,label:item.name,tpl,cost,
      detail:'补领'+item.name+' · '+fee+'。物品放入仓库或整理台，保留当前任务进度。',
      reason:!Number.isSafeInteger(p.money)||p.money<cost?'补领余额不足。':'',
      choices:[['replace','补领'+item.name]]});
  }
  if(stage==='open'&&!held(TICKET.caseOutput))offer('caseInput');
  if(stage==='coder')offer('key');
  if(stage==='activated'&&!held(TICKET.activated))offer('kruglov');
  if(stage==='intercom')offer('activated');
  if(b==='survivor'&&s.steps.includes('letter'))offer('letter',PASS.letter);
  if(b==='debtor'&&s.steps.includes('keeperCard'))offer('keeperCard');
  const writer=b==='savior'?'kerman':b==='fallen'?'prapor':null;
  if(writer&&s.steps.includes(writer+'Hash')&&!held(TICKET[writer+'Card'])){
    offer('activated');offer(writer+'Hash');
  }
  return offers;
}
export function confirmTicket(p,where,id,choice,save){
  if(where===journal&&choice==='replace'){
    const offer=ticketReplacements(p).find(r=>r.id===id);
    if(!offer||offer.reason)return false;
    return commitChapter(p,()=>{
      if(!createStock(p,offer.tpl))return false;
      p.money-=offer.cost;
      return true;
    },save)&&'已补领 · '+offer.label;
  }
  const offer=ticketOffer(p,where);
  if(!offer||offer.reason||id!==offer.id||!offer.choices.some(a=>a[0]===choice))return false;
  const s=state(p),[key]=next(s);
  const ok=commitChapter(p,()=>{
    if(quota(key)){
      const delivered=deliverProof(p,s,key,choice);
      if(!delivered)return false;
      if(delivered==='partial')return true;
    }
    switch(key){
      case 'folder':if(!spendStock(p,TICKET.blue,3))return false;break;
      case 'recover':
        if(stored(p,SKY_ITEMS.box))return false;
        p.quests.items=[...p.quests.items,{id:SKY_ITEMS.box,n:1}];break;
      case 'prepare':if(!takeStored(p,SKY_ITEMS.box)||!createStock(p,TICKET.caseInput))return false;break;
      case 'open':
        // 68e2ecfeb88d405a420774f5：首次从加固箱取得克鲁格洛夫的钥匙卡时一并领取说明书。补领卡片不重复给。
        if(!openTicketCase(p.stash,stock(p,TICKET.caseOutput).next().value)||!createStock(p,'689b4f338dbf3fd40f0bc778'))return false;
        break;
      case 'mechanic':if(!createStock(p,TICKET.key))return false;break;
    }
    return performRoute(p,s,key,TICKET)&&advance(p,s,key,choice);
  },save);
  return ok&&'主线记录 · '+offer.label;
}
// Existing world-space markers. The room-sized jammer search is a local
// placement pending confirmation of its exact pickup transform.
const camp=area([-79.17262,23.18696,155.00503],[-12.58716,-1.82171],[-2.09729,14.49128],3.21687);
const ultra=area([-530.33002,32.86,82.37],[.14421,14.71529],[21.61496,-.21182],6.52);
const reader=area([265.22058,5.69013,-374.45038],[-3.36273,0],[0,2.0401],1.37797);
const sites={camp,reader,jammer:area([127.17961,4.60873,-305.21937],[-12.5,0],[0,25],3.5),
  coder:{c:[-226.52901,-3.993,56.992],r:1.6},master:{c:[-101.0773,5.1541,-22.3946],r:1.6}};
const goods={jammer:TICKET.jammer,coder:TICKET.coder,master:TICKET.master,cargo:PASS.shipment,usbIntel:PASS.mapsUSB};
const point=(c,r=2.3)=>({c,r,y0:c[1]-.95,y1:c[1]+.7});
// Provisional field placements based on nearby room, door and quest markers.
// Never expose them as unconditional loot or as original quest transforms.
const searches={
  reports:['labs',point([170.3091,6.01661,-343.07937],4.8)],
  drive:['labs',point([127.17961,4.60873,-305.21937],6)],
  mapPlant:['factory',point([-21.108,8.376,40.67])],
  mapCity:['streets',point([-118.09171,6.10441,-35.54],3.5)],
  mapCustoms:['customs',point([-180.66899,6.8506,183.72278],3.5)],
  mapWoods:['woods',point([252.79999,14.1,-30.20001],6)],
  mapLight:['lighthouse',camp],
};
Object.assign(sites,{
  cargo:point([99.60605,-13.483,16.55077],3),usbIntel:point([120.25194,-13.483,27.70419],3),
  charm1:point([-328.641,6.042,487.244]),charm2:point([-333.8,6.07,519.117]),
  charm3:point([-355.2,16.545,549.387]),charm4:point([-323,6,497],4),
  charm5:point([-332,6,491],4),charm6:point([-334,6,514],4),marked:point([-328.641,6.042,487.244]),
});
const matches=(map,id)=>map===id||id==='factory'&&['factory4_day','factory4_night'].includes(map);
function lookup(q,s,pl,contains){
  const n=next(s);
  if(!n)return;
  const [key,label,map]=n;
  const search=quota(key)?['reports','drive']:key==='intelMaps'?MAP_KEYS:[];
  for(const k of search){
    const [id,z]=searches[k],tpl=PASS[k];
    if(matches(q.map,id)&&!submitted(s,k)&&!stored(q.p,tpl)&&!onPerson(q.raid.loadout,tpl)&&contains(z,pl.x,pl.y,pl.z))
      return {key:k,z,tpl,label:TICKET_TEMPLATES[tpl].name};
  }
  const z=sites[key];
  if(!z||map!==q.map||!contains(z,pl.x,pl.y,pl.z))return;
  const tpl=goods[key];
  if(tpl&&(stored(q.p,tpl)||onPerson(q.raid.loadout,tpl)))return;
  return {key,z,tpl,label:TICKET_TEMPLATES[tpl]?.name||label};
}
export class TicketRaid{
  constructor(q,contains){this.q=q;this.contains=contains;this.ultraKills=null;this.woodsKills=new Set();}
  current(pl){
    const q=this.q;
    if(!present(q,pl))return;
    const row=lookup(q,state(q.p),pl,this.contains);
    if(row)return fieldAction('ticket-'+row.key,row.z,row.tpl?'拾取':CHARMS.includes(row.key)?'放置':'调查',row.label);
  }
  start(entry){
    const q=this.q,live=this.current(q.raid?.player);
    if(!live||live.chapterKey!==entry.chapterKey)return false;
    const s=state(q.p),{key,tpl}=lookup(q,s,q.raid.player,this.contains);
    if(key==='coder'&&!onPerson(q.raid.loadout,TICKET.key)){
      q.raid.hud?.message?.('需要携带 Elektronik 的钥匙',2);return false;
    }
    if(tpl)return pickup(q,tpl,live.label);
    if(CHARMS.includes(key)&&!takeStored(q.p,PASS[key]))return false;
    if(key==='marked'){
      const door=q.raid.doors?.list?.find(d=>d.id==='door_Lighthouse_Complex_00009');
      if(!door||door.locked||door.target!==1||door.k!==1){q.raid.hud?.message?.('先打开共用卧室的标记门',2);return false;}
    }
    if(!advance(q.p,s,key))return false;
    q.note('主线记录 · '+live.label);
    return true;
  }
  signal(item){
    const q=this.q,pl=q.raid?.player;
    if(q.map!=='interchange'||!present(q,pl)||ITEMS[item?.id]?.flare!=='yellow'||this.ultraKills)return false;
    const s=state(q.p);
    if(next(s)?.[0]!=='signal'||!this.contains(ultra,pl.x,pl.y,pl.z))return false;
    this.ultraKills=new Set();
    q.note('主线记录 · 已发出 ULTRA 信号，击杀进度 0 / 15');
    return true;
  }
  kill(bot){
    const q=this.q;
    if(!bot||!present(q,q.raid?.player))return false;
    if(q.map==='woods'){
      if(next(state(q.p))?.[0]!=='trial'||this.woodsKills.has(bot))return false;
      this.woodsKills.add(bot);
      q.note('主线记录 · 森林考验 '+this.woodsKills.size+' / '+TICKET_RULES.woodsKills);
      return true;
    }
    if(!this.ultraKills||this.ultraKills.has(bot))return false;
    const s=state(q.p);
    if(next(s)?.[0]!=='signal'||q.map!=='interchange')return false;
    this.ultraKills.add(bot);
    q.note('主线记录 · ULTRA 击杀 '+this.ultraKills.size+' / 15');
    if(this.ultraKills.size===15)return advance(q.p,s,'signal');
    return true;
  }
  settle(ok,status){
    if(!ok)return;
    const q=this.q,s=state(q.p),n=next(s);
    if(!n||n[2]!==q.map)return;
    if(n[0]==='trial'){
      if(status!=='Survived'||this.woodsKills.size<TICKET_RULES.woodsKills)return;
    }else if(!goods[n[0]]||!stored(q.p,goods[n[0]]))return;
    if(advance(q.p,s,n[0]))q.note('主线记录 · '+n[1]);
  }
}
export function passControl(q){
  if(q.map!=='shoreline'||!present(q,q.raid?.player)||!q.p.quests?.story?.events?.includes('garrison'))return;
  const s=state(q.p),key=next(s)?.[0];
  if(key==='intercom'&&onPerson(q.raid.loadout,TICKET.activated))return 'test';
  if(key==='clearance'&&checkPass(q.p,s,q.raid.loadout,TICKET).ok)return branchOf(s)==='survivor'?'speaker':'reader';
}
export function ticketIntercom(q,use=false){
  const mode=passControl(q);
  if(!mode)return false;
  if(!use)return true;
  const s=state(q.p);
  if(mode!=='test'){
    const before=q.p.quests.story;
    if(!advance(q.p,s,'clearance'))return false;
    if(!registerTerminalTask(q.p.quests,branchOf(s))){
      q.p.quests.story=before;
      return false;
    }
    q.note('主线记录 · 已核实港口通行资格');
    return true;
  }
  if(!advance(q.p,s,'intercom'))return false;
  q.note('主线记录 · 激活卡被拒绝，向 Kerman 回报');
  q.raid.hud?.message?.('验证失败，驻军拒绝放行。请在任务日志回复 Kerman。',5);
  return true;
}
