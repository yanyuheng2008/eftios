// 战局背包 / 搜刮 / 摸尸照 PC 离线端还原（kit.js 的 bag / loot 模式）。
// 三栏位置 = CommonUIScene (level44) TransferItemsInRaidScreen 的 RectTransform：Left Panel（装备）、Containers Panel（胸挂 / 口袋 / 背包 / 安全箱）；
// 右栏 = 同场景 InventoryScreen 的 Stash Panel（普通容器 Simple Panel，尸体 Complex Loot Panel）。装备槽用 InventoryScreen 的 Gear Panel /
// Gear Panel Template，容器行用 Containers Panel 的 Slot Template（槽位 125×125 + 7 + 格子，行距 45，首行下移 120 与装备首行对齐）。
// 选中物品的操作照 PreloaderUI (level49) ItemContextMenu 显示在物品旁边。kit.js 的卡片、格子、搜索控件和拖放原样挂进这些节点。
// 手机大格子布局在 mobileRaidLayout.js，两者由 raidLayout.js 按屏幕切换；这里的 mountGear / mountSlotPanel / placeMenu 两边共用。
// 同 pcViewport.js（1920×1080 参考画布按宽高比扩展、等比缩放、双指缩放），多一个「背包界面大小」系数 factor()：
// < 1 时画布按比例变大（界面变小）；不能 > 1——原版三栏在宽度 < 1906 的画布上会互相重叠，放大改由 --pcu 放大按钮、菜单和文字
function raidViewport(outer,stage,onLayout,factor){
  let width=1920,height=1080,zoom=1,panX=0,panY=0,gesture=null,closed=false;
  function update(notify){
    if(closed)return;const css=getComputedStyle(outer),left=parseFloat(css.paddingLeft)||0,top=parseFloat(css.paddingTop)||0,right=parseFloat(css.paddingRight)||0,bottom=parseFloat(css.paddingBottom)||0;
    const w=Math.max(1,outer.clientWidth-left-right),h=Math.max(1,outer.clientHeight-top-bottom),base=Math.min(w/1920,h/1080)*Math.min(1,factor());
    const nw=w/base,nh=h/base,changed=Math.abs(nw-width)>.01||Math.abs(nh-height)>.01;width=nw;height=nh;
    stage.style.width=width+'px';stage.style.height=height+'px';const scale=base*zoom;
    const maxX=w*(zoom-1)/2,maxY=h*(zoom-1)/2;panX=Math.max(-maxX,Math.min(maxX,panX));panY=Math.max(-maxY,Math.min(maxY,panY));
    stage.style.transform='translate('+(left+w*(1-zoom)/2+panX)+'px,'+(top+h*(1-zoom)/2+panY)+'px) scale('+scale+')';stage.dataset.scale=scale;stage.dataset.canvasWidth=width;stage.dataset.canvasHeight=height;
    if(notify&&changed)onLayout();
  }
  function start(e){if(e.touches.length!==2)return;const [a,b]=e.touches,d=Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);if(d<1)return;gesture={d,z:zoom,x:(a.clientX+b.clientX)/2,y:(a.clientY+b.clientY)/2,px:panX,py:panY};outer.addEventListener('touchmove',move,{passive:false});}
  function move(e){if(!gesture||e.touches.length!==2)return;e.preventDefault();const [a,b]=e.touches;zoom=Math.max(1,Math.min(3,gesture.z*Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)/gesture.d));panX=gesture.px+(a.clientX+b.clientX)/2-gesture.x;panY=gesture.py+(a.clientY+b.clientY)/2-gesture.y;update(false);}
  function end(){gesture=null;outer.removeEventListener('touchmove',move);}   // 双指时才挂, 单指滚动不用等脚本
  const observer=new ResizeObserver(()=>update(true));observer.observe(outer);outer.addEventListener('touchstart',start,{passive:true});outer.addEventListener('touchend',end);outer.addEventListener('touchcancel',end);
  update(false);
  return {get width(){return width;},get height(){return height;},update:()=>update(true),close(){if(closed)return;closed=true;observer.disconnect();outer.removeEventListener('touchstart',start);outer.removeEventListener('touchmove',move);outer.removeEventListener('touchend',end);outer.removeEventListener('touchcancel',end);}};
}
import {mountPCUI,component,pcSpriteURL,loadPCCharacterUI} from './pcSourceUI.js';
import {treeAt,sourceDefaults,sourceText} from './pcCharacterUI.js';
import {el} from './ui.js';

const BASE=new URL('../assets/frontend/raid/pc-ui/',import.meta.url);
let raidPromise=null;
// 图片路径换成绝对地址，pcSourceUI.pcSpriteURL 原样使用
export const loadPCRaidUI=()=>raidPromise??=fetch(new URL('layout.json',BASE)).then(r=>{if(!r.ok)throw Error('PC 战局界面数据加载失败');return r.json();})
  .then(d=>{for(const s of Object.values(d.sprites))s.image=new URL(s.image,BASE).href;return d;}).catch(e=>{raidPromise=null;throw e;});
// 两份数据都到了就同步建界面（开包当帧就有内容）；进局前预载，角色界面数据主菜单已经载入
let ready=null;
export const raidUIReady=()=>ready;
export const loadRaidUI=()=>Promise.all([loadPCCharacterUI(),loadPCRaidUI()]).then(([char,raid])=>ready={char,raid});
if(globalThis.document)setTimeout(()=>loadRaidUI().catch(()=>{}),1500);

const FULL={anchorMin:[0,0],anchorMax:[1,1],pos:[0,0],size:[0,0],pivot:[.5,.5],scale:[1,1]};
export const LEFT='Items Panel/LeftSide/Left Panel';
const TEMPLATE='Items Panel/LeftSide/Containers Panel/Scrollview Parent/Containers Scrollview/Content/Slot Template';
const SLOT={headset:'Earpiece Slot',helmet:'Headwear Slot',face:'FaceCover Slot',armband:'Armband Slot',dogtag:'DogtagSlot',armor:'BodyArmor Slot',eyewear:'Eyewear Slot',primary:'On Belt Slot',holster:'Holster Slot',back:'On Back Slot',scabbard:'Scabbard Slot'};
const SLOT_LABEL={'Armband Slot':'臂带','DogtagSlot':'狗牌','Scabbard Slot':'刀鞘'};   // kit.js 没有对应槽位（尸体的臂带）时的原版槽名
// 通用 Slot Template 的 BackImage 在实例化时按容器类型替换（原图由 export_search_ui.py 导出）
const BACK={backpack:'Backpack',secure:'SecuredContainer','enemy-backpack':'Backpack'};
const searchSprite=name=>'url("./assets/frontend/eft/search/'+name+'.png")';
export const place=(n,b)=>Object.assign(n.style,{left:b.x+'px',top:b.y+'px',width:b.w+'px',height:b.h+'px'});
// 子树内某节点在画布上的位置（逐级累加 RectTransform 算出的父内位置）
export function absBox(view,path){
  let {x,y,w,h}=view.get('').box;const parts=path?path.split('/'):[];
  for(let i=1;i<=parts.length;i++){const b=view.get(parts.slice(0,i).join('/'))?.box;if(!b)return null;x+=b.x;y+=b.y;w=b.w;h=b.h;}
  return {x,y,w,h};
}

// 原版 sprite 作为 CSS 变量挂在 #overlay 上（pcRaid.css / mobileRaid.css 引用）。返回撤销函数
export function sourceVars(root,char,raid){
  const css=(d,id)=>d.sprites[id]?'url("'+pcSpriteURL(d,id)+'")':'none',keys=[];
  for(const [k,d,id] of [['--pc-grid',char,'resources.assets_5359'],['--pc-subbutton',raid,'sharedassets44.assets_462'],['--pc-submenu',raid,'sharedassets44.assets_737'],
    ['--pc-popup-shadow',raid,'sharedassets44.assets_700'],['--pc-discard',raid,'resources.assets_5429'],['--pc-separator',raid,'sharedassets44.assets_768'],
    ['--pc-close-button',raid,'sharedassets24.assets_11'],['--pc-close-x',raid,'resources.assets_5345'],['--pc-loot-header',char,'sharedassets44.assets_848'],
    ['--pc-sort',char,'resources.assets_5655'],['--pc-sort-icon',char,'sharedassets44.assets_754'],['--pc-border-shadow',raid,'resources.assets_5312'],['--pc-svh-l',char,'sharedassets44.assets_908'],
    ['--pc-svh-m',char,'sharedassets44.assets_913'],['--pc-svh-r',char,'sharedassets44.assets_914'],['--pc-svh-arrow',char,'sharedassets44.assets_765'],
    ['--pc-slot-fill',char,'resources.assets_5331'],['--pc-filter',char,'resources.assets_4989'],['--pc-filter-on',char,'sharedassets44.assets_716'],
    ['--pc-header-toggle',char,'sharedassets44.assets_898'],['--pc-stash-icon',char,'sharedassets44.assets_446'],
    ['--pc-tab-bar',raid,'sharedassets44.assets_776'],['--pc-tab-mask',raid,'sharedassets44.assets_569'],['--pc-tab-fill',raid,'sharedassets44.assets_480'],
    ['--pc-tab-outline',raid,'sharedassets44.assets_534'],['--pc-tab-on-fill',raid,'sharedassets44.assets_819'],['--pc-tab-on-outline',raid,'sharedassets44.assets_510'],
    ['--pc-tab-icon',raid,'resources.assets_4473'],['--pc-tab-on-icon',raid,'resources.assets_4443']]){root.style.setProperty(k,css(d,id));keys.push(k);}
  return ()=>keys.forEach(k=>root.style.removeProperty(k));
}
// 搬动 kit.js 的节点；关闭布局时放回原位（PC / 手机布局之间切换要用）
export function mover(){
  const moved=[];
  const move=(node,parent,before=null)=>{if(!node||!parent)return;if(!moved.some(m=>m[0]===node))moved.push([node,node.parentNode,node.nextSibling]);parent.insertBefore(node,before);};
  move.restore=()=>{for(const [node,parent,next] of moved.reverse())if(parent)parent.insertBefore(node,next?.parentNode===parent?next:null);moved.length=0;};
  return move;
}
// 装备槽：kit.js 画好的槽位卡片挂进原版 Gear Panel（本人）/ Gear Panel Template（尸体）
// menu = 标题条能点开「可用」窗 (仓库, slotMenu.js); 不能点的时候照离线端没有右边那个箭头
export function mountGear(char,kitGear,path,size=[494,650],menu=false){
  const slots=new Map([...kitGear.querySelectorAll('.kit-slotbox')].map(e=>[e.dataset.pos,{element:e.querySelector('.kit-slot'),label:e.querySelector('.kit-label span')?.textContent||''}]));
  const host=el('div','pc-source-gear kit-gear');host.style.width=size[0]+'px';host.style.height=size[1]+'px';
  const names=new Map([...slots].map(([key,s])=>[SLOT[key],s]));
  const tree=treeAt(char.roots.InventoryScreen,path);
  const view=mountPCUI(char,tree,host,{box:{x:0,y:0,w:size[0],h:size[1]},configure(n,p){
    sourceDefaults(n,char);if(p===tree.name)n.active=true;
    const slot=names.get(p.split('/')[1]);
    if(!menu&&n.name==='ArrowHolder')n.active=false;
    if(n.name==='SlotName')sourceText(n,slot?.label||SLOT_LABEL[p.split('/')[1]]||'');
    if(slot&&!slot.element.classList.contains('empty')&&['BackImage','Background','Empty Border'].includes(n.name))n.active=false;
  }});
  for(const [key,slot] of slots){
    const h=view.get(SLOT[key]);if(!h)continue;
    h.el.classList.add('kit-slotbox');h.el.dataset.pos=key;
    const head=menu&&view.get(SLOT[key]+'/SlotViewHeader');
    if(head){const hot=el('i','slot-hot');head.el.classList.add('slot-head');head.el.dataset.slotMenu=key;head.el.setAttribute('role','button');head.el.setAttribute('aria-label',(slot.label||SLOT_LABEL[SLOT[key]]||'')+'：看仓库里能用的');head.el.setAttribute('aria-expanded','false');head.el.tabIndex=0;
      const name=view.get(SLOT[key]+'/SlotViewHeader/SlotName')?.el;if(name){name.classList.add('slot-name');name.before(hot);}else head.el.append(hot);view.get(SLOT[key]+'/SlotViewHeader/ArrowHolder')?.el.classList.add('slot-arrow');}
    slot.element.classList.add('pc-live-slot');slot.element.querySelector(':scope>.kit-sil')?.remove();h.el.append(slot.element);
  }
  kitGear.replaceWith(host);return host;
}
// 容器槽位图：原版 Slot Template 的 Slot Panel（底纹 + 边框 + 类型剪影），卡片放在上面。手机布局按 scale 缩放
export function mountSlotPanel(char,tile,kind,scale=1){
  const host=el('div','pc-slot-panel'),inner=el('div','pc-slot-art');host.append(inner);tile.replaceWith(host);
  if(scale!==1)inner.style.transform='scale('+scale+')';
  const filled=!tile.classList.contains('empty')&&(!tile.classList.contains('kit-deco')||tile.classList.contains('has-box'));
  const v=mountPCUI(char,treeAt(char.roots.InventoryScreen,TEMPLATE+'/Slot Panel'),inner,{box:{x:0,y:0,w:125,h:125},configure(n){
    if(['Search Icon','Full Border'].includes(n.name))n.active=false;
    if(filled&&['BackImage','Background','Empty Border'].includes(n.name))n.active=false;
  }});
  const back=BACK[kind],g=v.get('BackImage')?.el.querySelector('.pc-graphic');
  if(back&&g)g.style.backgroundImage=searchSprite(back);
  tile.classList.add('pc-live-slot');tile.querySelector(':scope>.kit-sil')?.remove();host.append(tile);
  return host;
}
// ItemContextMenu：贴在选中物品右侧，放不下依次试左、下、上；都放不下就选空间最大的一侧并缩小，始终不盖住物品本身
export function placeMenu(root,selection,anchor,scale){
  const pad=getComputedStyle(root),l=parseFloat(pad.paddingLeft)||0,r=innerWidth-(parseFloat(pad.paddingRight)||0),t=parseFloat(pad.paddingTop)||0,b=innerHeight-(parseFloat(pad.paddingBottom)||0);
  const a=anchor?.(),box=a?.isConnected?a.getBoundingClientRect():null,W=selection.offsetWidth,H=selection.offsetHeight;
  const clamp=(v,lo,hi)=>Math.max(lo,Math.min(v,hi));let x,y;
  if(!box||!box.width){scale=Math.min(scale,(r-l)/W,(b-t)/H);x=(l+r-W*scale)/2;y=(t+b-H*scale)/2;}
  else{
    const room={right:[r-box.right-4,b-t],left:[box.left-4-l,b-t],below:[r-l,b-box.bottom-4],above:[r-l,box.top-4-t]};
    let side=Object.keys(room).find(k=>W*scale<=room[k][0]&&H*scale<=room[k][1]);
    if(!side){side=Object.keys(room).sort((p,q)=>Math.min(room[q][0]/W,room[q][1]/H)-Math.min(room[p][0]/W,room[p][1]/H))[0];scale=Math.max(.3,Math.min(room[side][0]/W,room[side][1]/H));}
    const w=W*scale,h=H*scale;
    if(side==='right'||side==='left'){x=side==='right'?box.right+4:box.left-4-w;y=clamp(box.top,t,b-h);}
    else{x=clamp(box.left,l,r-w);y=side==='below'?box.bottom+4:box.top-4-h;}
  }
  selection.style.setProperty('--menu-scale',scale);selection.style.left=x+'px';selection.style.top=y+'px';
}

export function createPCRaidLayout({char,raid,root,shell,content,gear,pack,remote,boxPane,selection,close,take,sort,other,corpse,loadout,stats,anchor,tabs=null,ui=()=>1}){
  root.classList.add('pc-raid');shell.classList.add('pc-stage','pc-raid-stage');shell.dataset.pcScreen='raid';
  const unvars=sourceVars(root,char,raid),move=mover();
  const chrome=el('div','pc-raid-chrome');shell.prepend(chrome);
  const health=el('div','pc-raid-health');gear.pane.append(health);
  const status=el('div','pc-raid-status'),capacity=el('span','pc-raid-capacity');content.append(status);move(sort,status);status.append(capacity);
  selection.classList.add('pc-raid-menu');move(selection,root);
  if(take)move(take,remote.pane.querySelector('.kit-bar'));
  const heading=remote.pane.querySelector('.kit-bar>.kit-label span'),headingText=heading?.textContent;heading?.replaceChildren('战利品');
  let viewport,closed=false,hp=null,boxes=null,raf=0;

  function frame(){
    if(closed)return;chrome.replaceChildren();const W=viewport.width,H=viewport.height;
    const v=mountPCUI(raid,raid.roots.TransferItemsInRaidScreen,chrome,{width:W,height:H,configure(n,p){
      sourceDefaults(n,raid);const local=p.split('/').slice(1).join('/');
      if(!local){n.active=true;n.rect=FULL;const c=component(n,'CanvasGroup');if(c)c.alpha=1;}
      // 右栏用 InventoryScreen 的 Stash Panel（战局搜刮）；左栏装备槽、生命参数用 InventoryScreen 的同名节点（和仓库一致）
      if(['Items Panel/TransferPanel','Items Panel/Left Panel/Gear Panel','Items Panel/Left Panel/Health Panel','Items Panel/Left Panel/Health Parameters'].includes(local))n.active=false;
      if(tabs&&local==='Tab Bar')n.active=false;   // 整排页签换成 InventoryScreen 的 Tab Bar (raidTabs.js)
      if(local.startsWith('Tab Bar/Tabs/Gear/')){if(n.name==='Normal')n.active=false;if(n.name==='Selected')n.active=true;if(n.name==='Text')sourceText(n,'装备');}
      if(local.startsWith('BackButton/')&&(n.name==='Label'||n.name==='SizeLabel'))sourceText(n,'返回');
    }});
    const back=v.get('BackButton')?.el;move(close,back);
    // 原版左边有个箭头图标, 这里没有: 字从里到外都撑满底框再居中, 不然偏右下、压着下边
    for(let e=back?.querySelector('.pc-text');e&&e!==back;e=e.parentElement)Object.assign(e.style,{left:'0',top:'0',width:'100%',height:'100%',opacity:'1'});
    const left=absBox(v,'Items Panel/Left Panel'),containers=absBox(v,'Items Panel/Containers Panel'),
      scroll=absBox(v,'Items Panel/Containers Panel/Scrollview Parent/Containers Scrollview');
    boxes={left,containers,scroll};
    place(gear.pane,left);place(pack.pane,scroll);place(boxPane.pane,left);
    if(tabs){place(tabs.health.pane,left);tabs.mountPC(char,chrome,{width:W,height:H,left});}
    place(status,{x:scroll.x,y:containers.y+containers.h+10,w:scroll.w,h:30});
    hp=mountPCUI(char,treeAt(char.roots.InventoryScreen,LEFT+'/Health Parameters'),(health.replaceChildren(),health),{width:left.w,height:left.h,configure(n,p){
      sourceDefaults(n,char);if(p==='Health Parameters')n.active=true;
      if(['Weight','Buff','Glow','StatusOkGlow'].includes(n.name))n.active=false;   // 本作没有负重系统
    }});
    if(other){
      const tree=treeAt(char.roots.InventoryScreen,'Items Panel/Stash Panel'),panel=corpse?'Complex Loot Panel':'Simple Panel';
      const s=mountPCUI(char,tree,chrome,{width:W,height:H,configure(n,p){
        sourceDefaults(n,char);const local=p.split('/').slice(1).join('/');
        if(local==='Complex Loot Panel')n.active=!!corpse;if(local==='Simple Panel')n.active=!corpse;
        // 页眉、搜索、遮罩、分类和滚动条由 kit.js 的活节点承担
        if(['TopPanel','Unsearched Panel','Filter Panel','BottomLeftPanel','Vertical Scrollbar','Horizontal Scrollbar','Loader','MoneyCount','Header'].includes(local.split('/')[1])&&local.split('/').length===2)n.active=false;
        if(local===panel+'/Container Name/Text')sourceText(n,(corpse?corpse.name:other.name)||'');
      }});
      const box=absBox(s,panel),inner=absBox(s,corpse?panel+'/Containers Scrollview':panel+'/Mask'),filter=absBox(s,'Simple Panel/Filter Panel');
      place(remote.pane,box);place(remote.body,{x:inner.x-box.x,y:inner.y-box.y,w:inner.w,h:inner.h});
      if(!corpse&&filter)remote.pane.style.setProperty('--filter-x',filter.x-box.x+'px');
      boxes.remote=inner;boxes.label=s.get(panel+'/Container Name')?.el;
    }
    paintStats();fit();
  }
  function paintStats(){
    const s=stats?.();
    if(s&&hp&&s.hp!=null){
      const set=(path,value)=>{const h=hp.get(path);if(h?.text)h.text.textContent=value;};
      set('Overall Health/Current',Math.round(s.hp));set('Overall Health/Max','/'+Math.round(s.max));
      set('Hydration/Current',Math.round(s.hyd));set('Hydration/Max','/100');set('Energy/Current',Math.round(s.energy));set('Energy/Max','/100');
      hp.root.classList.toggle('low-hydration',s.hyd<25);hp.root.classList.toggle('low-energy',s.energy<25);
    }
    if(s)capacity.textContent='容量 '+s.used+'/'+s.capacity+' · 价值 ₽'+s.worth;
  }
  viewport=raidViewport(root,shell,frame,ui);

  function fit(){
    if(closed||!boxes)return;
    for(const [k,v] of [['--cell','63px'],['--fs','14px'],['--label','20px'],['--empty-size','125px'],['--pcu',Math.max(1,ui())]])shell.style.setProperty(k,v);
    const room=boxes.scroll.w-12,own=[loadout.rigGrid,loadout.bpGrid,loadout.secure].filter(Boolean);
    const packCell=Math.min(63,...own.map(g=>Math.floor((room-132)/g.w)),Math.floor((room-48)/(loadout.pockets.w+3)));
    pack.pane.style.setProperty('--cell',packCell+'px');
    if(other&&!corpse)remote.pane.style.setProperty('--cell',Math.min(63,Math.floor((boxes.remote.w-2)/other.w))+'px');
    if(corpse){const room=boxes.remote.w-95-12;remote.pane.style.setProperty('--cell',Math.min(63,...corpse.grids().map(g=>Math.floor((room-(g===corpse.pockets||g===corpse.extra?0:132))/g.w)))+'px');}
    const inside=boxPane.body.querySelector('.kit-board')?.grid;
    if(inside)boxPane.pane.style.setProperty('--cell',Math.min(63,Math.floor((boxes.left.w-24)/inside.w))+'px');
    // 界面放大时这一行放不下「战利品 + 搜索 + 拿取 + 容器名」: 收起右边的容器名, 名字写到左边页眉里
    if(boxes.label&&heading){
      const bar=remote.pane.querySelector('.kit-bar'),k=shell.getBoundingClientRect().width/Math.max(1,viewport.width)||1,end=Math.max(0,...[...bar?.children||[]].filter(e=>e.getClientRects().length).map(e=>e.getBoundingClientRect().right)),name=boxes.label.getBoundingClientRect().left,tight=!corpse&&(boxes.tight||end>name-6*k&&name>0);
      boxes.tight=tight;boxes.label.style.visibility=tight?'hidden':'';heading.replaceChildren(tight?other.name||'战利品':'战利品');
    }
    menu();   // 画布尺寸变了，菜单立即跟到物品的新位置
  }
  function draw(part){   // part: 分几帧开包时只收拾刚画好的那一栏 (kit.js), 不给 = 全部
    if(closed)return;
    const own=gear.body.querySelector('.kit-gear');
    // Gear Panel：Left Panel 顶部居中下移 100（宽度随画布变，所以用 50% 定位）
    if(own&&(!part||part==='gear'))Object.assign(mountGear(char,own,LEFT+'/Gear Panel').style,{position:'absolute',left:'50%',marginLeft:'-247px',top:'100px'});
    if(part==='gear')return;
    const enemy=part!=='pack'&&corpse&&remote.body.querySelector(':scope>.kit-gear');
    if(enemy)mountGear(char,enemy,LEFT+'/Gear Panel Template');
    for(const pane of [part!=='rest'&&pack.body,part!=='pack'&&corpse&&remote.body].filter(Boolean))
      for(const tile of pane.querySelectorAll('.kit-row>.kit-tile'))mountSlotPanel(char,tile,tile.closest('.kit-sect')?.dataset.sect);
    if(part==='pack')return;
    const filters=remote.body.querySelector(':scope>.kit-filters');if(filters)remote.pane.append(filters);
    paintStats();fit();
  }
  function menu(){
    cancelAnimationFrame(raf);
    if(closed||selection.hidden)return;
    placeMenu(root,selection,anchor,Math.max(Number(shell.dataset.scale)||1,matchMedia('(pointer:coarse)').matches?1.6:.8)*Math.max(1,ui()));
  }
  const follow=()=>{if(!selection.hidden){cancelAnimationFrame(raf);raf=requestAnimationFrame(menu);}};
  shell.addEventListener('scroll',follow,true);window.addEventListener('resize',follow);
  frame();
  return {mode:'pc',fit,draw,menu,stats:paintStats,get scale(){return Number(shell.dataset.scale)||1;},
    close(){
      closed=true;cancelAnimationFrame(raf);viewport.close();shell.removeEventListener('scroll',follow,true);window.removeEventListener('resize',follow);
      move.restore();chrome.remove();health.remove();status.remove();unvars();heading?.replaceChildren(headingText||'');
      selection.classList.remove('pc-raid-menu');selection.style.cssText='';
      for(const n of [gear.pane,pack.pane,remote.pane,remote.body,boxPane.pane,tabs?.health.pane].filter(Boolean))n.style.cssText='';
      root.classList.remove('pc-raid');shell.classList.remove('pc-stage','pc-raid-stage');shell.style.cssText='';
      for(const k of ['pcScreen','scale','canvasWidth','canvasHeight'])delete shell.dataset[k];
    }};
}
