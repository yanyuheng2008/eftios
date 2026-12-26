// Local, versioned rules for the missing chapter controller. Source identities
// are kept separate from story milestones, card readers and evacuation tasks.
import {stored,takeStored,createStock,inStock,onPerson,owns} from './chapterOps.js';
import {BTR_DRIVER} from './traderStanding.js';
import {TERMINAL_CAMPAIGN} from './terminalCampaignData.js';
import {INVESTIGATIONS} from './investigationData.js';
export const PASS=Object.freeze({
  letter:'68f213f8ea61d1803707cf7a',shipment:'67c049bf6df6ad43b3005fb6',
  finance:'67c034f0e7a5da1e070f6de8',research:'67c035140610e91bea05699a',
  people:'67c0351e354fca26a0008038',reports:'67c0352dd98287be7b0923d6',
  drive:'67c0497068e50a07b10d2576',mapsUSB:'67c04b8de7a5da1e070f6dec',
  spy:'68d3041818d70f97e704ad7b',conversation:'689b4f5f6035689a0c0724ce',
  catalyst:'689b5187665c386d9c007a43',arrs:'689b53ef987b304021088e95',
  witness:'688897e094cca0a80b070aed',labrys:'68d2fdbbf8817df4690db3d5',
  entryCase:TERMINAL_CAMPAIGN.transit.SecondItemID,exitCase:TERMINAL_CAMPAIGN.exit.itemId,
  mapPlant:'67c04b062669b12ac6034866',mapCity:'67c04b15e7a5da1e070f6dea',
  mapCustoms:'67c04b286df6ad43b3005fb9',mapWoods:'67c04b351becc43a45071286',
  mapLight:'67c04b420610e91bea05699c',
  charm1:'67c04c046df6ad43b3005fbb',charm2:'67c04c39354fca26a000803a',
  charm3:'67c04c429152fbdfa306cc68',charm4:'67c04c4d6df6ad43b3005fbd',
  charm5:'67c04c6024431537a80d6106',charm6:'67c04c6a24431537a80d6108',
});
const P=PASS;
const docKeys=['finance','research','people','reports'];
export const MAP_KEYS=['mapPlant','mapCity','mapCustoms','mapWoods','mapLight'];
export const CHARMS=['charm1','charm2','charm3','charm4','charm5','charm6'];
const mapLabels=['工厂','街区','海关','森林','灯塔'];
const docLabels=['财务','研发','人事','报告'];
const journal='journal';
export const PROOF=[
  ['reports','实验室项目报告','船票'],['drive','TerraGroup 证据 SSD','船票'],
  ['spy','特工网络部署报告','父亲'],['conversation','与 A 女士的谈话记录','未闻之声'],
  ['catalyst','燃料催化剂测试报告','蓝火'],['arrs','ARRS 系统规格','他们已在这里'],
  ['witness','证据录音带','意外目击者'],['labrys','设施研究报告','迷宫'],
];
const proofIds=PROOF.map(([k])=>P[k]);
export const ROUTE_ITEMS=Object.fromEntries([
  ['shipment','装有危险物品的箱子',3,3,6.2],['drive','TerraGroup 证据 SSD',1,1,.04],
  ['mapsUSB','地形情报军用闪存盘',1,1,.08],
  ...MAP_KEYS.map((k,i)=>[k,mapLabels[i]+'地形情报图',2,1,.27]),
  ...CHARMS.map((k,i)=>[k,'神圣护符 '+(i+1),1,1,.1]),
  ...docKeys.map((k,i)=>[k,'TerraGroup 档案 · '+docLabels[i],1,2,.33]),
  ...PROOF.slice(2).map(([k,name],i)=>[k,name,1,1,[.09,.005,.13,.12,.065,.043][i]]),
].map(([k,name,w,h,weight])=>[P[k],{name,short:name,w,h,weight}]));
export function regularPassItems(I){
  return Object.fromEntries([[P.letter,'Prapor 的港口通行信','barter',.105],[I.keeperCard,'无名 RFID 门卡','key',.01]]
    .map(([id,name,cat,weight])=>[id,{id,key:id,name,short:name,cat,sub:cat==='key'?'Electronic keys':'Info items',
      w:1,h:1,weight,price:0,noPool:true,noContainerFallback:true,discardLimit:0}]));
}
// The workspace does not contain the server's nine-chapter balance table.
// Keep local thresholds visible and independently replaceable.
export const TICKET_RULES=Object.freeze({letterFee:200000000,retainedFee:300000000,
  woodsKills:15,driver:.5,fence:400,replacement:100000});
const journalStep=(id,text)=>[id,text,journal];
export function branchOf(s){
  if(s?.job==='refuse')return 'survivor';
  if(s?.job!=='accept')return null;
  if(s.evidence==='refuse')return 'fallen';
  if(s.evidence!=='accept')return null;
  return s.allegiance==='continue'?'savior':s.allegiance==='leave'?'debtor':'evidence';
}
const lamp=['lamp','向灯塔商人交付军用闪存盘并领取六枚护符',journal];
const putCharm=CHARMS.map((k,i)=>[k,'在灯塔岛 '+['共用卧室','会议室','雷达站','东侧通道','南侧营房','北侧建筑'][i]+'放置第 '+(i+1)+' 枚护符','lighthouse']);
export const price=s=>s.origin==='retained'?TICKET_RULES.retainedFee:TICKET_RULES.letterFee;
const fmt=n=>n.toLocaleString('en-US')+' ₽';
export function appendRoute(list,s){
  const b=branchOf(s);
  if(!b)return list;
  if(b==='survivor')list.push(['letter','向 Prapor 支付 '+fmt(price(s))+'，领取港口通行信','prapor']);
  if(b==='fallen')list.push(
    ['cargo','在储备站地下 RB-PKPTS 区域带出危险物品箱','reserve'],
    ['praporHash','向 Prapor 交付危险物品箱，领取写卡 U 盘','prapor'],
    journalStep('praporCard','在情报中心写入 Prapor 的代码，领取并核对门卡'));
  if(['evidence','savior','debtor'].includes(b)){
    list.push(journalStep('firstProof','向 Kerman 提交两件不同的主证据'),
      ['allegiance','确定是否继续调查',journal,[['continue','继续调查'],['leave','退出委托，联络灯塔商人']]]);
  }
  if(b==='savior')list.push(journalStep('restProof','补交其余六件主证据'),
    journalStep('trust','确认 Fence 和 BTR 司机的信任，以及藏身处太阳能设施'),
    journalStep('kermanHash','向 Kerman 领取写卡 U 盘和 Alpha-1 证据箱'),
    journalStep('kermanCard','在情报中心写入 Kerman 的代码，领取并核对门卡'));
  if(b==='debtor')list.push(journalStep('intelMaps','收集工厂、街区、海关、森林和灯塔的地形情报图并交给灯塔商人'),
    ['usbIntel','在储备站地下带出地形情报军用闪存盘','reserve'],
    ['trial','在森林同局击杀 '+TICKET_RULES.woodsKills+' 名敌人并生还','woods'],
    lamp,...putCharm,['marked','在灯塔岛的共用卧室标记房间完成调查','lighthouse'],
    journalStep('keeperCard','向灯塔商人领取无名门卡'));
  if(b!=='evidence')list.push(['clearance',b==='survivor'?'携带通行信，在海岸线按对讲机上方按钮联系驻军':
    b==='savior'?'携带 Kerman 门卡并备齐入场证据箱，在海岸线读卡器核验':
    '携带'+(b==='fallen'?' Prapor ':'无名')+'门卡，在海岸线读卡器核验','shoreline']);
  return list;
}
// The submission ledger accepts only unique IDs. Unknown, repeated and
// unrelated ids cannot advance either threshold when reading an old save.
export function validProofIds(raw){
  return Array.isArray(raw)?[...new Set(raw.filter(id=>proofIds.includes(id)))]:[];
}
export const quota=key=>key==='firstProof'?2:key==='restProof'?8:0;
export const submitted=(s,key)=>s.proof?.includes(P[key])===true;
// A chapter may still need its document for the final reading. Do not
// consume a pending report and leave the player unable to close that chapter.
function releasable(p,k){
  if(k==='labrys'&&p.quests.story?.maze?.steps?.includes('report')&&!p.quests.story.maze.steps.includes('read'))return false;
  const c=INVESTIGATIONS.find(c=>c.proof===k);
  const progress=c&&p.quests.story?.cases?.[c.key]?.steps;
  if(progress?.length&&!c.steps.every((step,i)=>progress[i]===step.id))return false;
  return stored(p,P[k]);
}
export function proofHint(s,p){
  return PROOF.map(([k,label,chapter])=>[submitted(s,k)?'已交':releasable(p,k)?'可交':chapter,label].join(' · ')).join('，');
}
export function proofOffer(p,s,key){
  const choices=PROOF.filter(([k])=>!submitted(s,k)&&releasable(p,k)).map(([k,name])=>[P[k],name]);
  return {choices,detail:'每次交付一件，确认后从任务仓库扣除。已交 '+(s.proof?.length||0)+' / '+quota(key)+'。'+proofHint(s,p),
    reason:choices.length?'':'当前没有可以交付的新证据。'};
}
export function deliverProof(p,s,key,tpl){
  if(!quota(key)||(s.proof?.length||0)>=quota(key)||!proofIds.includes(tpl)||!releasable(p,PROOF.find(([k])=>P[k]===tpl)[0])||s.proof?.includes(tpl)||!takeStored(p,tpl))return false;
  s.proof=[...(s.proof||[]),tpl];
  if(s.proof.length<quota(key)){
    p.quests.story={...p.quests.story,ticket:s};
    return 'partial';
  }
  return 'threshold';
}
export function trustMissing(p){
  const req=TICKET_RULES,career=p.career;
  const f=career?.dealers?.fence?.rep,b=career?.serviceTraders?.[BTR_DRIVER]?.standing;
  const missing=[];
  if(!Number.isFinite(f)||f<req.fence)missing.push('Fence 好感 '+(req.fence/100).toFixed(2));
  if(!Number.isFinite(b)||b+1e-8<req.driver)missing.push('司机好感 '+req.driver.toFixed(2));
  if(!(p.hideout?.areas?.[18]?.level>=1))missing.push('太阳能设施');
  return missing.join('、');
}
export function routeOffer(p,s,key,I){
  if(quota(key))return proofOffer(p,s,key);
  const reason=(msg='')=>({reason:msg});
  switch(key){
    case 'letter':return {detail:'从余额扣除 '+fmt(price(s))+'，通行信将存入仓库。进入海岸线前请随身携带。',
      reason:!Number.isSafeInteger(p.money)||p.money<price(s)?'余额不足。':owns(p,P.letter)?'已经持有通行信。':''};
    case 'allegiance':return {detail:'退出后保留已交记录，关闭 Kerman 的调查路线。继续后将不再接受灯塔商人的委托。'};
    case 'praporHash':return {detail:'交付一个危险物品箱。领取后在情报中心准备空白 RFID、激活卡、加密装置和 U 盘。',
      reason:stored(p,P.shipment)?'':'任务仓库里缺少危险物品箱。'};
    case 'praporCard':case 'kermanCard':return {detail:'核实门卡已从情报中心领取，当前不扣卡。',reason:inStock(p,I[key])?'':'需要对应路线的成品门卡。'};
    case 'trust':return {detail:'同时检查商人关系和太阳能设施。',reason:trustMissing(p)?'还需要 '+trustMissing(p):''};
    case 'kermanHash':return {detail:'U 盘进入普通仓库，入场用的 Alpha-1 进入任务仓库。',
      reason:trustMissing(p)|| (stored(p,P.entryCase)?'已有证据箱，无法重复领取。':'')};
    case 'intelMaps':{
      const left=MAP_KEYS.flatMap((k,i)=>stored(p,P[k])?[]:[mapLabels[i]]);
      return {detail:'五张图一并交付，每张只扣一份。',reason:left.length?'还缺 '+left.join('、')+' 地形情报图。':''};
    }
    case 'lamp':return {detail:'交付地形情报军用闪存盘，六枚护符分别存入任务仓库。',reason:stored(p,P.mapsUSB)?'':'缺少军用闪存盘。'};
    case 'keeperCard':return {detail:'无名门卡进入普通仓库，前往海岸线前记得带上。',reason:owns(p,I.keeperCard)?'已有无名门卡。':''};
    default:return reason();
  }
}
export function performRoute(p,s,key,I){
  const add=tpl=>p.quests.items=[...p.quests.items,{id:tpl,n:1}];
  switch(key){
    case 'letter':
      if(!Number.isSafeInteger(p.money)||p.money<price(s)||!createStock(p,P.letter))return false;
      p.money-=price(s);break;
    case 'praporHash':return takeStored(p,P.shipment)&&createStock(p,I.praporHash);
    case 'kermanHash':
      if(owns(p,P.entryCase)||!createStock(p,I.kermanHash))return false;
      add(P.entryCase);break;
    case 'intelMaps':return MAP_KEYS.every(k=>takeStored(p,P[k]));
    case 'lamp':
      if(!takeStored(p,P.mapsUSB)||CHARMS.some(k=>stored(p,P[k])))return false;
      CHARMS.forEach(k=>add(P[k]));break;
    case 'keeperCard':return createStock(p,I.keeperCard);
  }
  return true;
}
export const credentials=I=>({survivor:P.letter,fallen:I.praporCard,debtor:I.keeperCard,savior:I.kermanCard});
export function checkPass(p,s,loadout,I){
  const b=branchOf(s),ids=credentials(I),tpl=ids[b];
  if(!tpl)return {ok:false,reason:'还没有选择通行路线。'};
  if(!onPerson(loadout,tpl))return {ok:false,reason:b==='survivor'?'需要随身携带 Prapor 的通行信。':'需要随身携带对应路线的门卡。'};
  if(Object.values(ids).some(other=>other!==tpl&&onPerson(loadout,other)))return {ok:false,reason:'同时携带了不同路线的凭据，请只带本次使用的一件。'};
  if(b==='savior'&&!stored(p,P.entryCase)&&!onPerson(loadout,P.entryCase))return {ok:false,reason:'缺少入场用的 Alpha-1 证据箱。'};
  return {ok:true,branch:b,tpl};
}
