// pcStashLayout.js - 仓库 / 装备页照 PC 离线端 InventoryScreen (level44) 原位搭: 顶部页签、装备栏、容器栏、仓库栏、底部任务栏。
// 位置全部取自原树的 RectTransform (1920×1080 画布按宽高比扩展); 装备槽 / 容器槽 / 右键菜单和战局背包共用 pcRaidLayout.js 那几个零件。
// 仓库栏 = Stash Panel 里的 SimpleStashPanel: 比 Stash Panel 右移 37、窄 38, 格子 63, 左边 36 是分类按钮 32×32 (间距 2), 上面 2 像素是三个 120×20 的页签, 右上是现金。
// 样式在 pcStash.css。触屏 (body.touch) 按钮和角标字放大, 格子大小不变。逐项对照表见 analysis/stash_offline/REPORT.md
import {createPCViewport} from './pcViewport.js';
import {mountPCUI} from './pcSourceUI.js';
import {characterFrame,taskBar,treeAt,sourceDefaults} from './pcCharacterUI.js';
import {sourceVars,mover,mountGear,mountSlotPanel,placeMenu,absBox,place,LEFT} from './pcRaidLayout.js';
import {el,fmt} from './ui.js';
import {isTouch} from './input.js';
import {carried} from './weight.js';
const PANEL='Items Panel',HIDE=new Set([PANEL+'/Quick Use Panel',LEFT+'/Gear Panel',PANEL+'/LeftSide/Containers Panel/Scrollbar']);
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
export function createPCStashLayout({char,raid,root,shell,content,gear,pack,remote,tablePane,boxPane,selection,sort,loadout,other,finish,wallet,anchor,bag}){
 root.classList.add('pc-stash');shell.classList.add('pc-stage','pc-raid-stage','pc-stash-stage');shell.dataset.pcScreen='stash';
 const unvars=sourceVars(root,char,raid),move=mover(),chrome=el('div','pc-raid-chrome');shell.prepend(chrome);
 const health=el('div','pc-raid-health');gear.pane.append(health);
 const status=el('div','pc-raid-status'),capacity=el('span','pc-raid-capacity'),money=el('div','pc-stash-money');content.append(status);remote.pane.append(money);move(sort,status);status.append(capacity);
 selection.classList.add('pc-raid-menu');move(selection,root);
 let viewport,closed=false,boxes=null,hp=null,raf=0;const windows=[{pane:boxPane},{pane:tablePane,table:true}];let top=windows[0];
 const go=to=>{if(to!=='stash')finish(to);},scale=()=>Number(shell.dataset.scale)||1;
 function frame(){
  if(closed)return;chrome.replaceChildren();const W=viewport.width,H=viewport.height;
  const v=characterFrame(char,chrome,viewport,'stash',go,(n,p)=>{
   if(HIDE.has(p))n.active=false;
   if(p===PANEL+'/LeftSide' && W<1920){
    // Retain native 12px gutters and the right-hand stash rail instead of clipping the left edge.
    n.rect.anchorMin[0]=0;n.rect.anchorMax[0]=1;n.rect.pos[0]=12;n.rect.size[0]=-(12+680+12+4);
   }
  });
  taskBar(char,chrome,viewport,'stash',go,()=>finish('stash'));
  const left=absBox(v,LEFT),containers=absBox(v,PANEL+'/LeftSide/Containers Panel'),scroll=absBox(v,PANEL+'/LeftSide/Containers Panel/Scrollview Parent/Containers Scrollview'),s=absBox(v,PANEL+'/Stash Panel');
  const stash={x:s.x+37,y:s.y+4,w:s.w-38,h:s.h-4};boxes={left,containers,scroll,stash,W,H};
  shell.style.setProperty('--gear-top',clamp(left.h-650-85,8,100)+'px');
  place(gear.pane,left);place(pack.pane,scroll);place(remote.pane,stash);
  place(status,{x:scroll.x,y:containers.y+containers.h+8,w:scroll.w,h:30});
  // 生命参数: 大厅里都是满的, 重量是真的 (身上全部东西)
  hp=mountPCUI(char,treeAt(char.roots.InventoryScreen,LEFT+'/Health Parameters'),(health.replaceChildren(),health),{width:left.w,height:left.h,configure(n,p){
   sourceDefaults(n,char);if(p==='Health Parameters')n.active=true;if(['Buff','Glow','StatusOkGlow'].includes(n.name)||p==='Health Parameters/Weight/Max')n.active=false;
  }});
  ['Weight','Overall Health','Hydration','Energy'].forEach((k,i)=>{const h=hp.get(k);if(h)Object.assign(h.el.style,{left:left.w/4*i+'px',width:left.w/4+'px'});});   // 原树是四等分的横排
  for(const [k,a,b] of [['Overall Health','440','/440'],['Hydration','100','/100'],['Energy','100','/100']]){for(const [q,t] of [['Current',a],['Max',b]]){const h=hp.get(k+'/'+q);if(h?.text)h.text.textContent=t;}}
  paint();fit();
 }
 function paint(){
  const kg=hp?.get('Weight/Current');if(kg?.text)kg.text.textContent=carried(loadout).toFixed(1);
  const unit=hp?.get('Weight/KG');if(unit?.text)unit.text.textContent='千克';
  const [used,max]=bag(),{rouble,rows,detail}=wallet();
  capacity.textContent='随身 '+used+'/'+max+' 格 · 可用余额 ₽'+fmt(rouble);capacity.title=detail;
  money.replaceChildren(...rows.map(({id,count,symbol})=>{const n=el('span');n.dataset.cash=id;n.setAttribute('aria-label',symbol+fmt(count));n.append(el('i','cash-'+id),fmt(count));return n;}));
  const wide=money.scrollWidth,room=boxes?boxes.stash.w-(isTouch?368:352):280;money.style.transform=wide>room?'scaleX('+room/wide+')':'';   // 长金额仅压缩宽度，触屏保留字高
 }
 viewport=createPCViewport(root,shell,frame);
 function fit(){
  if(closed||!boxes)return;const k=scale(),W=boxes.W;shell.classList.remove('phone','narrow');shell.classList.toggle('by-touch',isTouch);
  // 角标字离线端 11 号; 画布缩小时保证屏幕上不小于 10.5 像素 (触屏名字 9), 上限防止盖住小格子
  const cap=isTouch?clamp(9/k,11,15):clamp(10.5/k,11,15),val=clamp(10.5/k,11,18);
  for(const [q,v] of [['--cell','63px'],['--rail','32px'],['--label','20px'],['--fs','14px'],['--empty-size','125px'],['--pcu','1'],['--cap',cap+'px'],['--val',val+'px']])shell.style.setProperty(q,v);
  const room=boxes.scroll.w-12,own=[loadout.rigGrid,loadout.bpGrid,loadout.secure].filter(Boolean);
  pack.pane.style.setProperty('--cell',Math.min(63,...own.map(g=>Math.floor((room-132)/g.w)),Math.floor((room-48)/(loadout.pockets.w+3)))+'px');
  remote.pane.style.setProperty('--cell',Math.min(63,Math.floor((boxes.stash.w-11)/other.w))+'px');
  // 浮在上面的小窗: 打开的箱子 (GridWindow, 按格子大小) 和整理台 (SortingTableWindow 465×486, 露出 7×7, 再多就滚动)
  for(const w of windows){
   const g=w.pane?.pane.isConnected&&!w.pane.pane.hidden&&w.pane.body.querySelector('.kit-board')?.grid;if(!g){w.spot=null;continue;}
   const wide=boxes.stash.x-60,cell=w.table?63:Math.min(63,Math.floor((wide-24)/g.w)),bar=isTouch?46:w.table?28:96,W1=w.table?465:Math.max(300,g.w*cell+24),H1=Math.min(boxes.H-130,w.table?442+16+bar:g.h*cell+bar);
   if(!w.spot)top=w;   // 刚打开的在最前面
   w.spot??=w.table?{x:(W-W1)/2-120,y:(boxes.H-H1)/2}:{x:Math.max(20,(wide-W1)/2+20),y:Math.max(56,(boxes.H-H1)/2-30)};
   w.spot.x=clamp(w.spot.x,0,W-80);w.spot.y=clamp(w.spot.y,44,boxes.H-80);w.pane.pane.style.setProperty('--cell',cell+'px');place(w.pane.pane,{x:w.spot.x,y:w.spot.y,w:W1,h:H1});
  }
  for(const w of windows)if(w.pane)w.pane.pane.style.zIndex=w===top?7:6;
  menu();
 }
 // 小窗: 拖标题栏挪动, 点一下提到前面
 let grab=null;const owner=e=>windows.find(w=>w.pane?.pane.contains(e.target)),hold=e=>{const w=owner(e);if(!w)return;if(top!==w){top=w;for(const q of windows)if(q.pane)q.pane.pane.style.zIndex=q===w?7:6;}if(e.button||!w.spot||e.target.closest('button,.kit-scroll'))return;grab={w,id:e.pointerId,x:e.clientX,y:e.clientY,sx:w.spot.x,sy:w.spot.y};e.target.setPointerCapture?.(e.pointerId);},
  drag=e=>{if(grab?.id!==e.pointerId||!grab.w.spot)return;const k=scale();grab.w.spot={x:grab.sx+(e.clientX-grab.x)/k,y:grab.sy+(e.clientY-grab.y)/k};fit();},drop=()=>{grab=null;};
 content.addEventListener('pointerdown',hold);content.addEventListener('pointermove',drag);content.addEventListener('pointerup',drop);content.addEventListener('pointercancel',drop);
 function draw(){
  if(closed)return;const own=gear.body.querySelector('.kit-gear');
  if(own)Object.assign(mountGear(char,own,LEFT+'/Gear Panel',undefined,true).style,{position:'absolute',left:'50%',marginLeft:'-247px',top:'var(--gear-top,100px)'});
  for(const tile of pack.body.querySelectorAll('.kit-row>.kit-tile'))mountSlotPanel(char,tile,tile.closest('.kit-sect')?.dataset.sect);
  paint();fit();
 }
 function menu(){
  cancelAnimationFrame(raf);if(closed||selection.hidden)return;
  placeMenu(root,selection,anchor,isTouch?1.8:Math.max(1,scale()));
 }
 const follow=()=>{if(!selection.hidden){cancelAnimationFrame(raf);raf=requestAnimationFrame(menu);}};
 shell.addEventListener('scroll',follow,true);
 frame();
 return {fit,draw,menu,get scale(){return scale();},close(){
  closed=true;cancelAnimationFrame(raf);viewport.close();shell.removeEventListener('scroll',follow,true);move.restore();unvars();selection.classList.remove('pc-raid-menu');selection.style.cssText='';root.classList.remove('pc-stash');
 }};
}
