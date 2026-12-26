// raidMapView.js - 「地图」页：战局背包里的（PC = 离线端 level44 InventoryScreen/Map Panel 的框，手机 = 整块铺满）和局外角色界面的。
// 用户 2026-12-21 定的：不用纸质地图物品，默认就能看，标自己、能走的撤离点、任务点和自己打的标记。底图、缩放、楼层都在 planmap.js。
import {loadPCCharacterUI} from './pcSourceUI.js';
import {characterFrame,taskBar} from './pcCharacterUI.js';
import {createPCViewport} from './pcViewport.js';
import {el,overlay} from './ui.js';
import {exitMarks} from './raidinfo.js';
import {loadPlan,PlanView,questPoints,COLORS} from './planmap.js';

const NONE='这张图还没有平面地图';
export const PLAN_MAPS=[['customs','海关'],['interchange','立交桥'],['factory4_day','工厂'],['woods','森林'],['labs','实验室'],['ground_zero','中心区'],['reserve','储备站'],['shoreline','海岸线'],['lighthouse','灯塔'],['labyrinth','迷宫']];   // 局外能看的
export {questPoints};

// 往原版地图框里放我们的图：原版的图例、标记窗口、缩放条都不用，换成自己的
const HIDE=['Text','Legend','LegendToggle','MarkersCountBlock','DropDownItem','MarkerWindowTemplate','Camera Link','ZoomScroll'].map(k=>'Map Panel/MapBlock/'+k).concat('Map Panel/EmptyBlock','Map Panel/Pocket Map Context');
function putInFrame(data,stage,viewport,go,wrap){
  const v=characterFrame(data,stage,viewport,'map',go,(n,p)=>{if(HIDE.includes(p))n.active=false;}),box=v.get('Map Panel/MapBlock/Scroll');box.el.append(wrap);box.el.style.pointerEvents='auto';
  stage.dataset.pcScreen='map';stage.dataset.pcReady='true';viewport.update();
}
// ＋ － 和「回到我的位置」
function zoomKeys(wrap,view,here){
  const bar=el('div','pm-keys');for(const [k,t,label,fn] of [['Plus','＋','放大',()=>view()?.zoom(1.5)],['Minus','－','缩小',()=>view()?.zoom(1/1.5)],...(here?[['Here','◎','回到我的位置',()=>view()?.center()]]:[])]){const b=el('button');b.type='button';b.textContent=t;b.dataset.zoom=k;b.setAttribute('aria-label',label);b.onclick=fn;bar.append(b);}
  wrap.append(bar);
}
const uiScale=host=>parseFloat(getComputedStyle(host).getPropertyValue('--ui'))||1;

export function openRaidMap(raid,{host,mobile,go,viewport:make}){
  let closed=false,viewport=null,view=null;const wrap=el('div','rm-wrap'),stage=el('section','pc-stage'),map=raid.map.base.split('/').filter(Boolean).pop(),p=raid.player;
  const scale=()=>mobile?1:Number(stage.dataset.scale)||1;
  loadPlan(map).then(plan=>{
    if(closed)return;if(!plan){const none=el('p','pm-none');none.textContent=NONE;wrap.append(none);return;}
    view=new PlanView(wrap,{plan,map,me:p,exits:()=>exitMarks(raid.extracts),quests:questPoints(raid.quests),scale,ui:()=>mobile?uiScale(host):Math.min(1.5,1/scale())});api.cam=view.cam;
  });
  zoomKeys(wrap,()=>view,true);
  if(mobile){wrap.classList.add('m');host.append(wrap);}
  else{host.append(stage);const frame=data=>{if(closed)return;stage.replaceChildren();putInFrame(data,stage,viewport,go,wrap);view?.refresh();};loadPCCharacterUI().then(data=>{if(closed)return;viewport=make(host,stage,()=>frame(data));frame(data);}).catch(e=>{if(!closed)stage.textContent='地图页载入失败：'+e.message;});}
  const api={cam:null,get view(){return view;},refresh:()=>view?.refresh(),close(){closed=true;view?.close();viewport?.close();}};return api;
}

// 局外：角色界面的「地图」页签。能换图、切楼层、看全部撤离点、先打好标记；quests(map) = 进行中任务在那张图上的点
let lastMap='customs';   // 上次看的图
export function openPCMap(onClose,{onSettings,quests=()=>[],small=()=>innerHeight<520||innerWidth<760}={}){
  const outer=overlay(true);outer.classList.add('pc-character','pc-trading');let closed=false,viewport=null,view=null,stage=null,phone=null,data=null,exits=null,token=0;
  const wrap=el('div','rm-wrap lobby'),bar=el('div','pm-maps'),scale=()=>phone?1:Number(stage?.dataset.scale)||1;
  for(const [id,name] of PLAN_MAPS){const b=el('button');b.type='button';b.textContent=name;b.dataset.map=id;b.onclick=()=>show(id);bar.append(b);}
  const go=target=>{if(target==='settings'&&onSettings)return onSettings();if(target!=='map')exit(target);};
  function exit(target='menu'){if(closed)return;closed=true;view?.close();viewport?.close();removeEventListener('resize',mode);removeEventListener('keydown',key);outer.classList.remove('pc-trading','pc-character');overlay(false);onClose(target);}
  function key(e){if(e.key==='Escape'&&document.getElementById('prefs')?.hidden!==false){e.preventDefault();exit();}}
  async function show(id){
    lastMap=id;const mine=++token;for(const b of bar.children)b.setAttribute('aria-pressed',String(b.dataset.map===id));view?.close();view=null;for(const c of [...wrap.children])if(c!==bar&&!c.classList.contains('pm-keys'))c.remove();
    exits??=fetch('./assets/quests/extracts.json').then(r=>r.ok?r.json():{}).catch(()=>({}));const [plan,all]=await Promise.all([loadPlan(id),exits]);if(closed||mine!==token)return;
    if(!plan){const none=el('p','pm-none');none.textContent=NONE;wrap.append(none);return;}
    const list=all[id]?.extracts||[],mineToo=new Set(list.filter(e=>e.faction!=='scav').map(e=>e.text)),marks=list.filter(e=>e.faction!=='scav'||!mineToo.has(e.text)).map(e=>({x:e.p[0],z:e.p[2],name:e.text+(e.faction==='scav'?'（Scav）':''),col:e.faction==='scav'?COLORS.scav:COLORS.exit}));
    view=new PlanView(wrap,{plan,map:id,exits:()=>marks,quests:quests(id),scale,ui:()=>phone?Math.max(.9,Math.min(1.1,innerHeight/390)):Math.min(1.5,1/scale())});
  }
  function render(){
    if(closed||!stage)return;stage.replaceChildren();
    if(phone){const head=el('nav','pm-head'),back=el('button');back.type='button';back.textContent='返回';back.dataset.pcCommand='character-back';back.onclick=()=>go('menu');head.append(bar,back);stage.append(head,wrap);}
    else{putInFrame(data,stage,viewport,go,wrap);wrap.append(bar);taskBar(data,stage,viewport,'stash',go);viewport.update();}
    stage.dataset.pcScreen='map';stage.dataset.pcReady='true';view?.refresh();
  }
  function mode(){const want=small();if(closed||want===phone)return;phone=want;viewport?.close();viewport=null;outer.replaceChildren();stage=el('section',phone?'pm-phone':'pc-stage');stage.setAttribute('role','dialog');stage.setAttribute('aria-label','地图');outer.append(stage);if(!phone)viewport=createPCViewport(outer,stage,render);render();}
  zoomKeys(wrap,()=>view,false);addEventListener('keydown',key);addEventListener('resize',mode);
  loadPCCharacterUI().then(d=>{if(closed)return;data=d;mode();show(lastMap);}).catch(e=>{if(!closed)outer.textContent='地图页载入失败：'+e.message;});
  return {close:exit,get view(){return view;}};
}
