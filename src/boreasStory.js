// Optional boarding investigation supplied with the newer PvE task list.
// Its public save keys predate this implementation. Keep the nine ChapterIds
// and the ticket's evidence quota independent of these steps.
import {ITEMS} from './items.js';
import {readSky} from './fallingSkies.js';
import {area,commitChapter,fieldAction,onPerson,pickup,present,spendStock,stockCount,stored,
  takeStored,templateOf} from './chapterOps.js';
import {transaction} from './inventory.js';

export const BOREAS_ID='69d38381cea4b428690ea1d9';
export const FARE_ID='6a8b8266f47489e5720a63b7';
export const BOREAS=Object.freeze({
  tools:'590c2e1186f77425357b6124', folder:'69bb4499957ebbdeb600393f',
  filter:'5d0378d486f77420421a5ff4', oil:'699f09de81a6c812900a77b7',
  rounds:'5e023d34e8a400319a28ed44', reports:'boreas-skier-reports',
  friends:'67460662d0fbbc74ca0f7229', independent:['6744af0969a58fceba101fed','6745cbee909d2013670a4a55'],
});
export const BOREAS_ITEMS={
  [BOREAS.folder]:{name:'Paradigm 航运指示',short:'航运指示',w:1,h:2,weight:.003,desc:'三号货运站的调运通知。带出后可在破冰船外传中阅读。'},
  [BOREAS.reports]:{name:'Skier 的运输报告',short:'运输报告',w:1,h:2,weight:.08,desc:'司机要求在海关据点销毁这份报告。'},
};
const steps=['signal','mechanic','tower','repair','report','documents','read','transport',
  'reserveKills','flare','oil','driver','camp','driverReport','boreasTransportReported'];
const stepId=k=>'boreas-'+k;
const spot=(x,y,z,r,h=2)=>({c:[x,y,z],r,y0:y-h,y1:y+h});
// Both Woods triggers are the supplied cell_tower and fix_tower volumes.
// Remaining zones are local interaction placements on the current maps.
export const BOREAS_SPOTS={
  poster:spot(21.01,24.23,-25.1,4),
  tower:area([-226.97205,25.075,-712.33398],[-4.9157,-.91429],[-.91429,4.9157],10),
  repair:area([-226.97205,25.075,-712.33398],[-.21963,.97558],[.97558,.21963],1),
  // 北部车站大仓库，绿台灯前的木桌。半径只做粗筛，实际拾取检查视线和伸手距离。
  documents:spot(-35.625,12.8402,-846.005,1.95,.1),
  // 储备站 Mi-26 的机舱，紧邻机体原点 (123.38, 38.59)。
  // 含机尾、机身两侧和东侧油桶；inZone 另放宽上下各 1.5 m，不穿到地下掩体。
  flare:spot(122.48,-6,38.5,29,1.5),
  oil:spot(122.48,-6,38.5,24,1.5),
  driver:spot(44.43667,20.615,-251.50361,4,3),
  camp:spot(-203.194,1.982,-116.576,5),
  burn:spot(-204.497,2.355,-126.082,3),
};
// Local progression values. They are deliberately separate from the task
// identifier and the two location volumes present in this data revision.
export const BOREAS_RULES=Object.freeze({kills:30,filters:3,rounds:200,repair:10});
const S=BOREAS_SPOTS,R=BOREAS_RULES,B=BOREAS;
const driverPaths=['default','independent','friends'];
const praporPaths=['pending','give','keep'];
const mapKey=m=>m==='ground_zero_high'?'ground_zero':m;
const idAt=s=>steps[s.boreas.length];
const done=(p,k)=>p.quests?.tasks?.[k]?.s==='success';
const driverRoute=p=>done(p,B.friends)?'friends':B.independent.some(k=>done(p,k))?'independent':'default';
const crateRoute=p=>readSky(p.quests?.story?.falling)?.choice||'pending';

// Only a contiguous prefix can grant access. Partial counters are meaningful
// in their own step, and never replay a confirmation or mint an item.
export function readBoreas(data){
  const a=data?.boreas;
  if(!Array.isArray(a)||a[0]!==steps[0])return;
  const boreas=[];
  for(const k of steps){
    if(a[boreas.length]!==k)break;
    boreas.push(k);
  }
  const s={boreas};
  if(boreas.includes('transport')&&praporPaths.includes(data.boreasRoute))s.boreasRoute=data.boreasRoute;
  if(boreas.includes('driver')&&driverPaths.includes(data.boreasDriver))s.boreasDriver=data.boreasDriver;
  if(idAt(s)==='reserveKills'&&Number.isSafeInteger(data.boreasKills)&&data.boreasKills>0&&data.boreasKills<R.kills)
    s.boreasKills=data.boreasKills;
  return s;
}
const state=p=>readBoreas(p.quests?.story)||{boreas:[]};
function update(p,s){
  const story={...(p.quests.story||{v:1,events:[]})};
  delete story.boreasKills;
  p.quests.story={...story,...readBoreas(s)};
}
function record(p,k){
  const s=state(p);
  if(idAt(s)!==k)return false;
  s.boreas.push(k);
  if(k==='transport'){
    s.boreasRoute=crateRoute(p);
    if(s.boreasRoute==='give')s.boreas.push('reserveKills','flare','oil');
  }
  if(k==='driver'){
    s.boreasDriver=driverRoute(p);
    if(s.boreasDriver==='independent')s.boreas.push('camp','driverReport');
  }
  update(p,s);
  return true;
}

function labels(p,s){
  const route=s.boreasRoute||crateRoute(p),driver=s.boreasDriver||driverRoute(p);
  const cleared=route==='give',trusted=driver==='independent',burn=driver==='friends';
  return {
    signal:'在一级情报中心接收异常信号，或在中心区 TerraGroup 停车场查看航运海报',
    mechanic:'向 Mechanic 打听异常信号的来源',
    tower:'在森林西北部的 Scav 地堡旁找到通信塔',
    repair:'携带一套工具，修复塔上的设备并留在原地 '+R.repair+' 秒',
    report:'向 Mechanic 汇报通信塔已经修复',
    documents:'在灯塔北部火车站大仓库的木桌上找到并带出 Paradigm 航运指示（绿台灯旁的棕色文件夹）',
    read:'在外传日志里阅读航运指示',
    transport:route==='keep'?'向 Prapor 打听海上交通，交出 '+R.filters+' 个军用电源滤波器':'向 Prapor 询问前往破冰船的运输方式',
    reserveKills:cleared?'已交出装甲箱，免除储备站清剿':'在储备站消灭敌人  ·  '+(s.boreas.includes('reserveKills')?R.kills:(s.boreasKills||0))+' / '+R.kills,
    flare:cleared?'无需发射信号弹':'在储备站兵营中央直升机附近发射黄色信号弹（RSP-30 普通黄或特种黄，升空后再离开）',
    oil:cleared?'无需交付液压油':'在直升机附近找到并带出一桶 AMG-10 液压油，交给 Prapor',
    driver:'在森林中部遗失车队附近与 BTR 司机通话',
    camp:trusted?'司机已同意帮忙':burn?'在海关 Scav 据点取得 Skier 的运输报告，并在附近火桶销毁':'携带 '+R.rounds+' 发 7.62×54R 7BT1，到海关 Scav 据点交付',
    driverReport:trusted?'司机已提供航线':'返回森林遗失车队，听取司机的谈判结果',
    boreasTransportReported:'向 Mechanic 汇报前往破冰船的交通线索',
  };
}
export function boreasJournal(p){
  const s=state(p),text=labels(p,s),complete=s.boreas.length===steps.length;
  const fare=p.quests?.tasks?.[FARE_ID]?.s;
  const hint=!complete?'战局中以 PMC 身份靠近任务地点互动。与商人交谈请打开商人页的「对话」。':
    fare==='success'?'在 Ragman 的邮件里领取 10 个维修工具包。将一包装入特殊栏，前往海岸线栈桥 51 号转移区。':
      fare==='started'?'从战局中带出管道扳手、棘轮扳手和电钻各一件，交给 Ragman。':'在 Ragman 处接取「买票上船！」。';
  return {id:BOREAS_ID,name:'破冰船 · 登船线索',hint,active:true,complete,
    steps:steps.map((k,i)=>({id:stepId(k),text:text[k],done:i<s.boreas.length}))};
}

const whereFor={signal:'journal',mechanic:'mechanic',report:'mechanic',read:'journal',
  transport:'prapor',oil:'prapor',boreasTransportReported:'mechanic'};
export function boreasOffer(p,where){
  if(!p?.quests)return;
  const s=state(p),k=idAt(s);
  if(!k||where!==whereFor[k]||!where)return;
  const label=labels(p,s)[k],route=crateRoute(p);
  let detail='',reason='';
  switch(k){
    case 'signal':
      detail='收听沿海传来的消息。尚未建成情报中心时，可以从中心区的航运海报取得同一条线索。';
      if(!(p.hideout?.areas?.[11]?.level>=1))reason='需要一级情报中心，或前往中心区查看海报。';
      break;
    case 'mechanic':detail='通信塔已经离线。带上一套工具，到森林西北角的 Scav 地堡旁检查塔上的设备。';break;
    case 'report':detail='信号来自一艘船。灯塔北边铁路货场可能留有三号货运站的调运记录。';break;
    case 'read':
      detail='三号货运站的调运记录指向一艘停泊在近海的破冰船。去找 Prapor 了解交通线索。';
      if(!stored(p,B.folder))reason='先带出 Paradigm 航运指示。';
      break;
    case 'transport':
      detail=route==='give'?'你此前交出了装甲箱，Prapor 愿意直接介绍联络人。':
        'Prapor 需要你先在储备站清理敌人，发射黄色信号弹，并带回 AMG-10 液压油。';
      if(route==='keep'&&stockCount(p,B.filter)<R.filters)reason='仓库中缺少可交付的军用电源滤波器。';
      break;
    case 'oil':
      detail='优先交付任务专柜里的液压油。也可交付仓库的一桶 AMG-10。';
      if(!stored(p,B.oil)&&!stockCount(p,B.oil))reason='可前往储备站直升机旁搜索，带出后自动存入任务专柜。';
      break;
    case 'boreasTransportReported':
      detail='司机确认可以从海岸线栈桥前往破冰船。向 Ragman 打听船用维修工具包。';
      break;
  }
  const action={signal:'收听信号',read:'阅读航运指示',oil:'交付液压油',
    transport:route==='keep'?'交付滤波器':'询问运输方式',boreasTransportReported:'汇报交通线索'}[k]||'确认';
  return {id:stepId(k),label,detail,reason,chapter:'破冰船',choices:[[k==='transport'?route:'confirm',action]]};
}
export function confirmBoreas(p,where,id,choice,save){
  const a=boreasOffer(p,where);
  if(!a||a.reason||a.id!==id||a.choices[0][0]!==choice)return false;
  const key=idAt(state(p));
  return commitChapter(p,()=>{
    if(key==='transport'&&choice==='keep'&&!spendStock(p,B.filter,R.filters))return false;
    if(key==='oil'&&!takeStored(p,B.oil)&&!spendStock(p,B.oil))return false;
    return record(p,key);
  },save)&&'破冰船 · '+a.label;
}

// Inventory allocations are resolved again at the end of the action. A stack
// inside a locked case or an equipped magazine cannot be debited.
function takeCarried(l,tpl,count){
  const rows=[];
  for(const {grid,item,locked} of l.walk()){
    if(!grid||locked||templateOf(item)!==tpl||!grid.canMove(item))continue;
    const n=item.count??1;
    if(!Number.isSafeInteger(n)||n<1||n>(ITEMS[item.id]?.stack||1))continue;
    rows.push({grid,item,n});
    if(rows.reduce((sum,r)=>sum+r.n,0)>=count)break;
  }
  return transaction([...new Set(rows.map(r=>r.grid))],()=>{
    for(const {grid,item,n} of rows){
      if(n>count){item.count-=count;return true;}
      if(!grid.remove(item))return false;
      count-=n;
      if(!count)return true;
    }
    return false;
  });
}
// Prefer a standard yellow to the special variant. Never spend one while
// previewing the action, and let the normal raid launcher handle the fuse.
function carriedYellow(loadout){
  let special;
  for(const {item,grid,locked} of loadout.walk()){
    if(ITEMS[item.id]?.flare!=='yellow'||locked||!grid?.canMove(item))continue;
    if(item.id==='624c0b3340357b5f566e8766')return item;
    special??=item;
  }
  return special;
}
function field(q,s){
  const k=idAt(s),l=q.raid.loadout;
  switch(k){
    case 'signal':return ['ground_zero',S.poster,'查看','查看 Paradigm 航运海报'];
    case 'tower':return ['woods',S.tower,'检查','检查通信塔'];
    case 'repair':return ['woods',S.repair,'维修','修复通信塔 · 一套工具'];
    case 'documents':
    case 'read':if(!onPerson(l,B.folder)&&!stored(q.p,B.folder))return ['lighthouse',S.documents,'拾取','Paradigm 航运指示'];
      break;
    case 'flare':return ['reserve',S.flare,'发射'];
    case 'oil':if(!q.boreas?.foundOil&&!stored(q.p,B.oil)&&!onPerson(l,B.oil)&&!stockCount(q.p,B.oil))
      return ['reserve',S.oil,'拾取','AMG-10 液压油 · 任务专用'];
      break;
    case 'driver':case 'driverReport':return ['woods',S.driver,'通话',k==='driver'?'联络 BTR 司机':'询问谈判结果'];
    case 'camp':
      if(s.boreasDriver==='friends'){
        if(onPerson(l,B.reports)||stored(q.p,B.reports))return ['customs',S.burn,'销毁','销毁 Skier 的运输报告'];
        return ['customs',S.camp,'拾取','Skier 的运输报告'];
      }
      return ['customs',S.camp,'交付','交付 '+R.rounds+' 发 7BT1'];
  }
}
export class BoreasRaid{
  constructor(q,contains,makeItem){
    this.q=q;this.contains=contains;this.makeItem=makeItem;this.killed=new Set();
  }
  // setupLoot runs before attach. Leave the random roll intact and share the desk.
  reserveDesk(loadout){
    const q=this.q;
    if(q.map!=='lighthouse'||q.scav)return false;
    const k=idAt(state(q.p));
    return (k==='documents'||k==='read')&&!onPerson(loadout,B.folder)&&!stored(q.p,B.folder);
  }
  current(pl){
    const q=this.q;
    if(!present(q,pl)||this.closed)return;
    const s=state(q.p),row=field(q,s);
    if(!row||row[0]!==mapKey(q.map)||!this.contains(row[1],pl.x,pl.y,pl.z))return;
    const [_,zone,verb,label]=row;
    if(zone===S.flare){
      const r=q.raid;
      if(!r.useItem||r.exitReqs?.flares?.busy>0)return;
      const it=carriedYellow(r.loadout);
      if(!it)return;
      return {...fieldAction('boreas-flare-'+it.id,zone,verb,ITEMS[it.id].name),item:it};
    }
    if(zone===S.documents&&q.raid.boreasFolder&&pl===q.raid.player&&!q.raid.boreasFolder.aimed())return;
    return fieldAction(stepId(idAt(s))+'-'+verb,zone,verb,label);
  }
  start(entry){
    const q=this.q,r=q.raid,l=r?.loadout,live=this.current(r?.player);
    if(!live||q.action||live.chapterKey!==entry?.chapterKey)return false;
    const s=state(q.p),k=idAt(s);
    if(k==='flare'){
      // 只启动真实发射。拉弦期间死亡、丢掉信号弹等中断不记任务。
      if(!r.useItem(live.item))return this.message('未能发射，请检查随身的黄色信号弹');
      this.message('破冰船 · 请留在直升机附近，等信号弹升空');
      return true;
    }
    if(k==='repair'){
      if(!onPerson(l,B.tools))return this.message('需要随身携带一套工具');
      q.action={boreas:true,el:0,total:R.repair,zone:live.z};
      r.hud?.message?.('正在修复通信塔，请在原地等候 '+R.repair+' 秒。',R.repair);
      return true;
    }
    if(k==='documents'||k==='read'){
      const taken=pickup(q,B.folder,live.label);
      if(taken)r.boreasFolder?.update();
      return taken;
    }
    if(k==='oil'){
      if(this.foundOil)return false;
      const oil=this.makeItem(B.oil);
      // This is a consignment, never a free FIR drop for the five-oil task.
      oil.foundInRaid=false;oil.boreasConsignment=true;
      if(!l.add(oil))return this.message('背包空间不足');
      this.foundOil=oil;r.afterEquip?.();q.note('已拾取 AMG-10 液压油，带出后自动存入任务专柜。');return true;
    }
    if(k==='camp'){
      if(s.boreasDriver==='friends'){
        if(live.verb==='拾取')return pickup(q,B.reports,live.label);
        if(!takeStored(q.p,B.reports)&&!takeCarried(l,B.reports,1))return false;
      }else if(!takeCarried(l,B.rounds,R.rounds))return this.message('需要 '+R.rounds+' 发散装 7BT1');
      r.afterEquip?.();
    }
    return this.advance(k,live.label);
  }
  message(text){this.q.raid?.hud?.message?.(text,3);return false;}
  advance(k,text){
    if(!record(this.q.p,k))return false;
    this.q.note('破冰船 · '+text);return true;
  }
  repairTick(dt,pl){
    const q=this.q,a=q.action;
    if(!a?.boreas)return;
    if(!present(q,pl)||this.closed||idAt(state(q.p))!=='repair'||!this.contains(S.repair,pl.x,pl.y,pl.z)){
      q.action=null;return this.message('维修中断，未消耗工具');
    }
    if(!Number.isFinite(dt)||dt<=0)return;
    a.el+=dt;
    if(a.el+1e-8<a.total)return;
    q.action=null;
    if(!takeCarried(q.raid.loadout,B.tools,1))return this.message('工具不可用，维修中断');
    this.advance('repair','通信塔已修复');q.raid.afterEquip?.();
  }
  signal(item){
    const q=this.q,pl=q.raid?.player,color=ITEMS[item?.id]?.flare;
    if(!color||this.closed||q.map!=='reserve'||!present(q,pl))return false;
    const s=state(q.p),k=idAt(s);
    if(k!=='flare'&&k!=='reserveKills')return false;
    const inside=this.contains(S.flare,pl.x,pl.y,pl.z);
    if(k==='reserveKills'){
      if(inside&&color==='yellow')return this.message('破冰船 · 请先完成储备站清剿（'+(s.boreasKills||0)+' / '+R.kills+'）');
      return false;
    }
    if(color!=='yellow')return inside&&this.message('破冰船 · 颜色不符，请使用 RSP-30 黄色信号弹');
    if(!inside)return this.message('破冰船 · 未计入，请在兵营中央直升机旁的地面发射，升空后再离开');
    if(!this.advance('flare','直升机附近的信号已发出'))return false;
    const next=stored(q.p,B.oil)||stockCount(q.p,B.oil)?'返回后向 Prapor 交付 AMG-10':
      onPerson(q.raid.loadout,B.oil)?'带出 AMG-10 后交给 Prapor':'靠近机身或东侧油桶拾取 AMG-10 并带出';
    q.raid.hud?.message?.('破冰船 · 黄色信号已确认，'+next,5);
    return true;
  }
  kill(bot){
    const q=this.q;
    if(this.closed||q.map!=='reserve'||!bot||this.killed.has(bot)||!present(q,q.raid?.player))return false;
    const s=state(q.p);
    if(idAt(s)!=='reserveKills')return false;
    this.killed.add(bot);
    s.boreasKills=(s.boreasKills||0)+1;
    if(s.boreasKills>=R.kills)return this.advance('reserveKills','储备站清剿完成');
    update(q.p,s);q.note('破冰船 · 储备站击杀 '+s.boreasKills+' / '+R.kills);
    return true;
  }
  settle(ok,loadout,storeItem){
    const q=this.q;
    if(this.closed)return;
    this.closed=true;
    if(q.action?.boreas)q.action=null;
    // Transfer and inventory reload can reconstruct the stack as a new object.
    // A player's own AMG-10 may be in the same bag and must remain untouched.
    for(const oil of loadout?.allItems?.()||[]){
      if(oil.id!==B.oil||oil.boreasConsignment!==true)continue;
      if(loadout.remove(oil)&&ok&&idAt(state(q.p))==='oil'&&!stored(q.p,B.oil))storeItem(q.p,B.oil);
    }
    if(ok&&q.map==='lighthouse'&&stored(q.p,B.folder))this.advance('documents','已带出航运指示');
  }
}

// The folder only represents the chapter action. Never add ordinary loot:
// that would let a second player/quest path claim a duplicate.
export function bindBoreasFolder(raid,THREE,canReach){
  const q=raid.quests;
  if(q?.map!=='lighthouse'||q.scav||!q.boreas)return null;
  const [x,y,z]=S.documents.c;
  const angle=-.18,c=Math.cos(angle),s=Math.sin(angle);
  const target={x,y,z,boxes:[[x,y+.01,z,.158*c,0,-.158*s,0,.01,0,.112*s,0,.112*c]]};
  let mesh=null,disposed=false;
  function create(){
    // Local +X runs up the cover. A single draw for kraft covers, the
    // recessed paper edges, spine and crease. Anchor at the tabletop.
    const parts=[
      [.316,.003,.224,0,.0015,0,0x8c492b],
      [.306,.013,.213,0,.0095,.001,0xe3d2ad],
      [.316,.003,.224,0,.0175,0,0xb5734d],
      [.316,.019,.005,0,.0095,-.110,0x914725],
      [.314,.001,.002,0,.0195,-.096,0x844122],
      [.313,.001,.002,0,.0195,-.093,0xd39363],
      [.002,.001,.222,-.156,.0195,0,0x935333]
    ];
    const object=new THREE.InstancedMesh(new THREE.BoxGeometry(1,1,1),
      new THREE.MeshBasicMaterial({toneMapped:false}),parts.length);
    const matrix=new THREE.Matrix4(),color=new THREE.Color();
    parts.forEach(([w,h,d,a,b,c,tint],i)=>{
      object.setMatrixAt(i,matrix.makeScale(w,h,d).setPosition(a,b,c));
      object.setColorAt(i,color.setHex(tint));
    });
    object.name='boreas-shipping-folder';
    object.position.set(x,y,z);
    object.rotation.y=angle;
    raid.scene.add(object);
    return object;
  }
  function update(){
    if(disposed)return;
    const p=raid.player;
    const show=present(q,p)&&!q.boreas.closed&&Math.abs(p.x-x)<30&&Math.abs(p.z-z)<30&&
      field(q,state(q.p))?.[1]===S.documents;
    if(show&&!mesh)mesh=create();
    if(mesh)mesh.visible=show;
  }
  function dispose(){
    disposed=true;
    if(!mesh)return;
    mesh.removeFromParent();
    mesh.dispose();
    mesh.geometry.dispose();
    mesh.material.dispose();
    mesh=null;
  }
  // Direct hits on the cover take precedence over nearby touch-assisted loose loot.
  return {update,dispose,aimed:()=>!disposed&&canReach(target,false),
    directHit:()=>!!mesh?.visible&&canReach(target,true)};
}
