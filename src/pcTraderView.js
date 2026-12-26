import { bindTradeSounds } from './tradeQuestSounds.js';
import {cashBalances} from './cashBalance.js';
import {createPCViewport} from './pcViewport.js';
import {storyVisit} from './story.js';
import {bindStoryDialogue} from './pcStoryExchange.js';
// PC merchant UI: source hierarchy and templates; existing local trading rules supply state.
// 2026-12-21 任务 29：整页骨架只搭一次，之后点选 / 改数量 / 换商人只换变了的那块；货架和仓库只建看得见的行 (pcGoodsGrid.js)；
// 只列现在能买的 (trading.shelf)；载入照离线端：图标没好之前只有转圈，好了格子和货一起出来。依据见 analysis/merchants/REPORT.md。
import {loadPCTraderUI,mountPCUI,groupRects,component,bindPCButton,setPCText,setPCImage,pcSpriteURL} from './pcSourceUI.js';
import {TRADER_SOURCE} from './traderSource.js';
import {TRADER_PORTRAITS} from './traderPortraits.js';
import {ITEMS} from './items.js';
import {sizeOf} from './itemSize.js';
import {streamItemIcon,itemIcon,iconNow,iconsReady,warmIcons,restoreIcons} from './itemicons.js';
import {overlay,toast,fmt} from './ui.js';
import {levelInfo} from './progression.js';
import {replenishment,restockText} from './traderStock.js';
import {refUnlocked,shelf,findOffer,offerItem,needs,loyalty,buy,sell,quoteSale} from './trading.js';
import {questTabConfigure,renderQuestTab} from './pcQuestTab.js';
import {goodsGrid,pack,CELL} from './pcGoodsGrid.js';
import {CATEGORIES,categoryOf,shelfOrder} from './traderCategories.js';
import {bindItemInfo,openItemInfo,closeItemInfo,refreshItemInfo} from './itemInfo.js';
import {picture as itemPicture} from './kit.js';
import {askAmount} from './splitDialog.js';
import {createFlea} from './pcFleaView.js';
import {toggleWish,wishLabel} from './wishlist.js';
import {mailChip} from './mailView.js';
const ASSET=new URL('../assets/frontend/traders/',import.meta.url);
const ROOT='Trader Screens Group',TRADE='TraderDealScreen',LEFT=TRADE+'/Left Person/Possessions Grid',RIGHT=TRADE+'/Right Person/SimpleStashPanel',CONTROL=TRADE+'/TradeControll';
const SCHEME=TRADE+'/Barter Scheme Panel',TABLE=TRADE+'/Sell Panel',CONTENT='Scroll View/Viewport/Content',PURCHASE=CONTENT+'/BarterPanel/To Purchase',REQ=CONTENT+'/ItemsPanel/Prepared Items';
const PLAYER='TopPanel/Container/Right Person',QUEST='TraderQuestsTab/MainArea/Center',LEVELS=['All','One','Two','Three','King'];
const roman=['','I','II','III','IV'];
const WAIT=400;   // 第一屏图标最多等这么久就开货架，没好的格子各自转小圈（和离线端一样）
const valueText=(n,value)=>{for(const c of n.comps||[])if(c.text!==undefined)c.text=String(value);};
const hasText=n=>n.comps.some(c=>c.text!==undefined);
function sourceDefaults(n,p,data){
 const local=component(n,'LocalizedText')?.strings?.[0],label=data.locale?.[local];if(label)valueText(n,label);
 if(n.name==='Loader'||n.name==='Small Loader'||n.name==='LoaderSpinner')n.active=false;
 if(n.name==='SizeSample')n.active=false;
}
function button(view,p,key,fn,label){const h=view.get(p);bindPCButton(h,fn,label);if(h)h.el.dataset.pcCommand=key;return h;}
function tabState(n,p,base,selected){if(p===base+'/Normal')n.active=!selected;if(p===base+'/Selected')n.active=selected;}
function subTree(root,p){return p.split('/').reduce((n,k)=>n.children.find(c=>c.name===k),root);}
const spinner=()=>{const e=document.createElement('span');e.className='pc-spinner small';return e;};
export function openPCTrading(profile,initialTab,save,onClose,market){
 const outer=overlay(true);outer.classList.add('pc-trading');const loading=document.createElement('span');loading.className='pc-loading';loading.textContent='载入 PC 商人界面…';outer.append(loading);const loadingBack=document.createElement('button');loadingBack.className='pc-load-back';loadingBack.textContent='返回';loadingBack.type='button';loadingBack.onclick=()=>{if(screen==='trade'){screen='select';render();}else exit();};outer.append(loadingBack);
 let data,stage,closed=false,screen=initialTab==='jobs'?'trade':initialTab==='flea'?'flea':'select',flea=null,tab=initialTab==='jobs'?'tasks':'trade',id='prapor',mode='buy',autoFill=true,selectedOffer=null,amount=1,levelFilter=0,category='',selected=new Set(),viewport;
 let page=null;   // 交易页骨架和它的零件；窗口尺寸不变就一直用同一份
 const life=new AbortController(),questCtx={profile,sel:null,showDone:false,showLocked:false};   // 原版任务页的选中项与筛选（pcQuestTab.js）
 bindTradeSounds(outer,life.signal);
 // Use the existing trader-card labels. Update only text while counting down;
 // build the grid again once at a rollover, never once a second.
 const clocks=new Map();
 const stockTimer=setInterval(()=>{
  if(!stage||closed||document.hidden||screen==='flea')return;
  const now=Date.now();let changed=false;
  for(const [dealer,label] of clocks){
   if(!label.isConnected)continue;
   const next=replenishment(profile,dealer,now);
   if(dealer===id&&+label.dataset.stockAt!==next)changed=true;
   label.dataset.stockAt=String(next);label.textContent=restockText(next,now);
  }
  if(changed && screen==='trade'&&tab==='trade'&&page){page.shelf(false);page.center();}
 },1000);
 life.signal.addEventListener('abort',()=>{clearInterval(stockTimer);clocks.clear();},{once:true});
 const scrollPositions=new Map(),offerItems=new Map(),opened=new Set();
 const remember=()=>{for(const e of stage?.querySelectorAll('[data-pc-scroll]')||[])scrollPositions.set(e.dataset.pcScroll,[e.scrollLeft,e.scrollTop]);};
 // 详情窗入口：货架 / 仓库 / 出售台的格子双击、右键、长按，中间那张图点一下
 const infoOpts=()=>({picture:itemPicture,actions:it=>[{id:'wish',label:wishLabel(it.id),run(){toast(toggleWish(it.id)?'已添加到愿望单':'已从愿望单中移除');refreshItemInfo();flea?.wish();if(screen==='trade'&&tab==='trade')page.center();}}],owned:()=>[...(profile.loadout?.allItems()||[]),...profile.stash.items.map(e=>e.item)]});
 function infoItem(node){const cell=node.closest?.('.pc-item-source')?.dataset.cell;if(!cell)return null;if(cell.startsWith('flea:'))return flea?.item(cell)||null;const own=/^(?:own|sell)(.+)$/.exec(cell);return own?profile.stash.items.find(e=>String(e.item.uid)===own[1])?.item:offerItems.get(cell)||null;}
 function exit(){if(closed)return;closed=true;closeItemInfo();viewport?.close();life.abort();page?.stop();removeEventListener('keydown',key);save();outer.classList.remove('pc-trading');overlay(false);onClose();}
 function key(e){if(market?.trading&&screen==='flea')return;if(e.key==='Escape'){e.preventDefault();e.stopPropagation();if(screen==='flea'&&flea?.escape())return;if(screen==='trade'){screen='select';render();}else exit();}else if(e.code==='Space'&&screen==='trade'&&tab==='trade'&&!e.target.closest('input,button,select,[role=button]')){e.preventDefault();deal();}}
 addEventListener('keydown',key);
 // 商人页没有任务栏：右上角放一个「消息」。领了东西以后重画余额和仓库
 const chip=()=>outer.append(mailChip(()=>{if(closed||!data)return;if(screen==='flea')flea?.refresh();else if(screen==='trade'&&tab==='trade'&&page){page.player();page.center();page.stash();}else render();}));chip();
 function choose(next){
  if(next==='ref'){if(!refUnlocked(profile))return;mode='buy';}
  const story=storyVisit(profile,next);
  if(story){save();toast(story);}
  const same=screen==='trade'&&tab==='trade';id=next;screen='trade';selectedOffer=null;selected.clear();amount=1;category='';scrollPositions.clear();   // 等级筛选照离线端保留，超过新商人的等级才回到「全部」
  if(!same)return render();page.cards();page.player();page.center();page.shelf(true);page.stash();
 }
 function dialogue(view){
  const service=view.get('Tab Bar/Tabs/Services')?.el;
  if(service){service.setAttribute('aria-disabled','true');service.title='原端动态内容尚未接入';}
  return bindStoryDialogue(view,outer,profile,()=>id,result=>{
   selected.clear();selectedOffer=null;amount=1;
   render();toast(result);
  },save);
 }
 function transact(result,before){
  if(!result.ok){toast(result.error);page?.center();return;}save();selected.clear();selectedOffer=null;amount=1;
  page.cards();page.player();page.center();page.stash();page.shelf(false);
  if(result.levelUp){const n=shelf(profile,id).length-before;toast(TRADER_SOURCE.traders[id].name+' 信任度提升至 '+roman[result.levelUp]+' 级'+(n>0?'，新上架 '+n+' 件商品':''));}
 }
 function deal(){
  if(tab!=='trade')return;const before=shelf(profile,id).length;
  if(mode==='buy'){if(selectedOffer&&autoFill)transact(buy(profile,id,selectedOffer,amount),before);}else if(selected.size)transact(sell(profile,id,[...selected]),before);
 }
 function setAvatar(h,key){
  if(!h)return;const portrait=TRADER_PORTRAITS[key],dealer=TRADER_SOURCE.traders[key];
  const file=portrait?.file||dealer.portrait||'ui/default_avatar.png';
  setPCImage(h,new URL(file,ASSET).href,dealer.name+' · '+(portrait?'模型大头照':'商人头像'));
  h.el.dataset.pcPortrait=key;h.el.dataset.portraitKind=portrait?.kind||'original-or-default';
 }
 // 中间一栏里的物品图标：好了直接放，没好先转圈
 function art(host,item,signal){
  host.querySelectorAll(':scope > .pc-graphic').forEach(e=>e.remove());
  const show=url=>{const img=document.createElement('img');img.className='pc-graphic pc-avatar';img.src=url;img.alt=ITEMS[item.id]?.name||'';img.draggable=false;host.querySelector(':scope > .pc-spinner')?.remove();host.prepend(img);},hit=iconNow(item);
  if(hit){host.dataset.iconState='ready';show(hit);return;}host.append(spinner());streamItemIcon(host,item,show,{signal});
 }
 // 返回一个刷新函数：等级、好感度、当前选中的商人
 function traderCards(view,containerPath,templateName){
  const order=refUnlocked(profile)?[...TRADER_SOURCE.order,'ref']:TRADER_SOURCE.order;
  const container=view.get(containerPath),template=data.roots[templateName],records=order.map(()=>structuredClone(template)),cards=[];
  const group=container.source.comps.find(c=>/LayoutGroup$/.test(c.type)&&c.enabled!==false);const boxes=groupRects(group,records,container.box.w,container.box.h);
  // Keep the old eight cards exactly as authored until Ref unlocks. Fit nine
  // whole templates in the old footprint; shrinking text alone clips hit targets.
  let cardScale=1;
  if(order.length>TRADER_SOURCE.order.length){
   const original=Array.from(groupRects(group,records.slice(0,-1),container.box.w,container.box.h).values());
   const x=Math.min(...original.map(b=>b.x)),y=Math.min(...original.map(b=>b.y));
   const w=Math.max(...original.map(b=>b.x+b.w))-x,h=Math.max(...original.map(b=>b.y+b.h))-y;
   const cw=original[0].w,ch=original[0].h;
   const cols=templateName==='Trader Card'?9:5, rows=Math.ceil(order.length/cols);
   const gap=templateName==='Trader Card'?4:8;
   cardScale=Math.min(1,(w-(cols-1)*gap)/(cols*cw),(h-(rows-1)*gap)/(rows*ch));
   records.forEach((r,i)=>{
    const row=Math.floor(i/cols),col=i%cols,n=Math.min(cols,records.length-row*cols);
    const left=x+(w-n*cw*cardScale-(n-1)*gap)/2,top=y+(h-rows*ch*cardScale-(rows-1)*gap)/2;
    boxes.set(r,{x:left+col*(cw*cardScale+gap),y:top+row*(ch*cardScale+gap),w:cw,h:ch});
   });
  }
  records.forEach((record,i)=>{const dealer=order[i],d=TRADER_SOURCE.traders[dealer],standing=loyalty(profile,dealer),isCard=templateName==='Trader Card';
   const v=mountPCUI(data,record,container.el,{box:boxes.get(record),configure(n,p){sourceDefaults(n,p,data);if(n===record||p===record.name)n.active=true;if(n.name==='Lock'||n.name==='QuestionMark'||n.name==='QuestsIcons'||n.name==='Elite Rank'||n.name==='Proceed Panel')n.active=false;if(n.name==='Avatar')n.active=true;if(n.name==='TimeText')valueText(n,'—');if(n.name==='TimeLeft')valueText(n,'—');if(n.name==='Rank')valueText(n,roman[standing.level]);if(n.name==='Nickname'||p.endsWith('TraderName/Label'))valueText(n,d.name);if(p.endsWith('AssortimentUpdate/Label'))valueText(n,'—');if(p.endsWith('Standing/Text')||p.endsWith('Standing/Label'))valueText(n,(standing.rep/100).toFixed(2));}});
   const clock=v.get(isCard?'AssortimentUpdate/Label':'Details/Time/TimeText')?.text;
   if(clock){
    const next=replenishment(profile,dealer);
    clock.dataset.stockAt=String(next);clock.textContent=restockText(next);
    clock.title=dealer==='fence'?'战局结束后补货':'距离下次补货';
    Object.assign(clock.style,{whiteSpace:'nowrap',overflow:'visible',fontVariantNumeric:'tabular-nums'});
    Object.assign(clock.style,{fontSize:'14px',fontFamily:'Arial, sans-serif',letterSpacing:'0',textShadow:'0 1px 2px #000'});
    clocks.set(dealer,clock);
   }
   setAvatar(v.get(isCard?'Trader Avatar Panel/Avatar':'BaseInfo/Avatar Panel/Avatar'),dealer);
   const h=v.get('');
   if(cardScale!==1)Object.assign(h.el.style,{transformOrigin:'0 0',scale:String(cardScale)});
   bindPCButton(h,()=>choose(dealer),dealer==='ref'?'Ref · GP 币与传奇奖章换购':d.name);h.el.dataset.dealer=dealer;cards.push({dealer,v,el:h.el});
  });
  const sync=()=>{for(const c of cards){const s=loyalty(profile,c.dealer),on=screen==='trade'&&id===c.dealer;c.el.setAttribute('aria-pressed',String(on));c.el.classList.toggle('pc-selected-trader',on);
   for(const [p,h] of c.v.map){if(h.source.name==='Rank')setPCText(h,roman[s.level]);if(p.endsWith('Standing/Text')||p.endsWith('Standing/Label'))setPCText(h,(s.rep/100).toFixed(2));}}};
  sync();return sync;
 }
 // 顶上一条：返回 + 「商人 / 跳蚤市场」页签，两页共用
 function header(active){
  const top=mountPCUI(data,data.roots['Trading Screen'],stage,{width:viewport.width,height:viewport.height,configure(n,p){sourceDefaults(n,p,data);if(p==='Trading Screen'){n.active=true;n.rect.size[0]=Math.min(n.rect.size[0],viewport.width);}if(n.name==='LockedIcon')n.active=false;if(p.includes('/Back Button /SizeLabel'))valueText(n,'返回');}});
  button(top,'Back Button ','back',exit,'返回大厅');
  for(const [path,key,title] of [['Toggles/Merchants Button Panel/Merchants Toggle Spawner','merchants','商人'],['Toggles/Rag Fair Button Panel/Rag Fair Toggle Spawner','flea','跳蚤市场']]){const host=top.get(path);host.el.replaceChildren();/* Replace the serialized preview toggle with its initialized source prefab. */const toggle=mountPCUI(data,data.roots.AnimatedToggle,host.el,{box:{x:0,y:0,w:host.box.w,h:host.box.h},animationState:key===active?'Pressed':'Normal',configure(n,p){sourceDefaults(n,p,data);if(n.name==='SizeLabel'||n.name==='Label')valueText(n,title);}});const h=toggle.get('');h.el.dataset.pcCommand=key;bindPCButton(h,()=>{if(key===active)return;screen=key==='flea'?'flea':'select';render();},title);h.el.setAttribute('aria-pressed',String(key===active));h.el.classList.toggle('pc-selected-trader',key===active);}
 }
 function selection(){
  header('merchants');
  const list=mountPCUI(data,data.roots['Merchants List'],stage,{width:viewport.width,height:viewport.height,configure(n,p){sourceDefaults(n,p,data);if(p==='Merchants List')n.active=true;}});traderCards(list,'Traders Container','Trader Panel Template');
 }

 // ---------- 货架和仓库的格子 ----------
 const displayItem=q=>{let it=offerItems.get(q.id);if(it?.id!==q.key)offerItems.set(q.id,it=offerItem(q,1));return it;};   // 同一条报价一直用同一件，格子才认得出「没变」
 function catalog(who,filtered=true){
  const rows=shelfOrder(shelf(profile,who),ITEMS).filter(q=>!filtered||(!levelFilter||q.need===levelFilter)&&(!category||categoryOf(ITEMS[q.key])===category));
  return pack(rows.map(q=>{const d=ITEMS[q.key],[w,h]=sizeOf(displayItem(q)),cost=q.barter?q.barter.map(([k,n])=>ITEMS[k.split('|')[0]].name+' ×'+n).join('、'):'₽ '+fmt(q.price);
   const remaining=q.soldOut?'已售罄':'本轮还可购买 '+fmt(q.left)+' 份';
   return {id:q.id,dim:q.soldOut,item:displayItem(q),w,h,price:q.barter?fmt(q.barter.reduce((s,r)=>s+r[1],0)):short(q.price,w),icon:q.barter?categoryIcon(ITEMS[q.barter[0][0].split('|')[0]]):'',note:w>1?d.short:'',count:q.soldOut?'售罄':q.count>1?'×'+q.count:'',title:d.name+(q.tree&&!Object.keys(q.tree).length?'（裸枪身）':'')+' · '+cost+' · '+remaining,chosen:q.id===selectedOffer};}));
 }
 const owned=()=>profile.stash.items.map(e=>{const [w,h]=profile.stash.dims(e),q=quoteSale(profile,id,e.item),d=ITEMS[e.item.id];return {id:'own'+e.item.uid,item:e.item,x:e.x,y:e.y,w,h,price:short(q.total||0,w),note:w>1?d.short:'',count:e.item.count>1?fmt(e.item.count):'',title:d.name+' · ₽ '+fmt(q.total||0),dim:!q.ok,why:q.error,chosen:selected.has(e.item)};});
 const categoryIcon=d=>pcSpriteURL(data,(CATEGORIES.find(c=>c[0]===categoryOf(d))||CATEGORIES[7])[2]),short=(n,w)=>w<2&&n>=1e5?Math.round(n/1000)+'k':fmt(n);   // 一格宽放不下六位数，离线端也用缩写
 const topLevel=()=>id==='fence'?1:loyalty(profile,id).level;   // Fence 的货不分等级
 const firstScreen=(cells,h=742)=>cells.filter(c=>c.y*CELL<h).map(c=>c.item);
 // 选商人的时候趁空闲把仓库和各家第一屏的图标先画好
 function warm(){const next=[()=>owned(),...TRADER_SOURCE.order.map(who=>()=>catalog(who,false))],step=()=>{if(closed||!next.length)return;warmIcons(firstScreen(next.shift()()),{signal:life.signal});setTimeout(step,30);};setTimeout(step,60);}

 // ---------- 交易页 ----------
 function buildPage(){
  const stop=new AbortController(),signal=stop.signal,parts=new Map();
  const off=new Set([SCHEME,TABLE,'TraderQuestsTab','ServicesScreen','Tab Bar/ALPHA']),both=[CONTROL+'/Tabs/PurchaseTab',CONTROL+'/Tabs/SellTab',...LEVELS.map(x=>LEFT+'/Loyalty Filter Panel/'+x)];
  const v=mountPCUI(data,data.roots[ROOT],stage,{width:viewport.width,height:viewport.height,configure(n,full){const p=full.slice(ROOT.length+1);sourceDefaults(n,p,data);if(full===ROOT||p===TRADE)n.active=true;if(off.has(p))n.active=false;
   if(p===TRADE+'/Left Person/Loader'||p===TRADE+'/Right Person/Loader')n.active=true;
   if(p==='Tab Bar/DialogueStartButton/Normal/AttentionBackground')n.active=false;
   tabState(n,p,'Tab Bar/Tabs/Trading',true);tabState(n,p,'Tab Bar/Tabs/Tasks',false);
   if(both.some(b=>p===b+'/Normal'||p===b+'/Selected')||p===CONTROL+'/Tabs/FillButton/Checkmark')n.active=true;   // 两种样子都建好，以后只切显隐
   for(const [path,text] of [['Tab Bar/Tabs/Trading','交易'],['Tab Bar/Tabs/Tasks','任务'],['Tab Bar/Tabs/Services','服务'],[CONTROL+'/Tabs/PurchaseTab','购买'],[CONTROL+'/Tabs/SellTab','出售']])if(p.startsWith(path+'/')&&hasText(n))valueText(n,text);
   if(p.includes('Back Button /SizeLabel'))valueText(n,'返回');if(p.includes('DialogueStartButton/SizeLabel'))valueText(n,'对话');
   playerConfigure(n,p);
   if(p.includes('/UpdateButton/')&&n.name.startsWith('Bg')&&n.name!=='BgDefault')n.active=false;
   if(p.startsWith(LEFT+'/UpdateButton/')&&hasText(n))valueText(n,'刷新');
   if(p===RIGHT+'/TopPanel/Header')n.active=true;if(p.startsWith(RIGHT+'/TopPanel/Header/')&&hasText(n))valueText(n,'仓库');
   if(p.startsWith(CONTROL+'/Deal Button/')&&n.name==='Label')valueText(n,'成交');if(p.startsWith(CONTROL+'/Deal Button/')&&n.name==='Price')valueText(n,'₽ 0');
  }});
  // 单独换掉骨架里的一块 (configure 收到的路径从这一块算起)。数量框有焦点时被换掉会补发一次 change，用 swapping 挡住
  let swapping=false;
  const part=(path,configure)=>{const h=v.get(path),old=parts.get(path)||h.el,base=ROOT+'/'+path,nv=mountPCUI(data,subTree(data.roots[ROOT],path),old.parentElement,{box:h.box,prefix:base.slice(0,base.lastIndexOf('/')),configure(n,full){sourceDefaults(n,full,data);configure(n,full.slice(base.length+1));}});swapping=true;old.replaceWith(nv.root);swapping=false;parts.set(path,nv.root);return nv;};
  const cards=traderCards(v,'TopPanel/Container/TraderCards','Trader Card'),face=h=>setPCImage(h,new URL('ui/default_avatar.png',ASSET).href,'原端默认头像');face(v.get(PLAYER+'/PlayerAvatar/Image'));
  button(v,'Back Button ','back',()=>{screen='select';render();},'返回商人列表');button(v,'Tab Bar/Tabs/Trading','trade',()=>{},'交易');button(v,'Tab Bar/Tabs/Tasks','tasks',()=>{tab='tasks';render();},'任务');
  const refreshDialogue=dialogue(v);
  const setMode=next=>{if(id==='ref'&&next==='sell'){toast('Ref 只提供 GP 币和传奇奖章换购');return;}mode=next;api.center();};
  button(v,CONTROL+'/Tabs/PurchaseTab','buy-mode',()=>setMode('buy'),'购买');button(v,CONTROL+'/Tabs/SellTab','sell-mode',()=>setMode('sell'),'出售');
  button(v,CONTROL+'/Tabs/ClearButton','clear',()=>{selected.clear();selectedOffer=null;amount=1;api.center();},'清空成交区');button(v,CONTROL+'/Tabs/FillButton','fill',()=>{autoFill=!autoFill;api.center();},'填充交易物品');
  const dealButton=button(v,CONTROL+'/Deal Button','deal',deal,'成交');
  button(v,LEFT+'/UpdateButton','refresh',()=>{api.shelf(false);api.stash();api.center();toast(id==='fence'?'战局结束后补货':'距下次补货 '+restockText(replenishment(profile,id)));},'刷新商品');
  LEVELS.forEach((name,i)=>button(v,LEFT+'/Loyalty Filter Panel/'+name,'loyalty-'+i,()=>{if(i>topLevel())return;levelFilter=i;api.shelf(true);},i?'商人等级 '+i:'全部等级'));
  const tile=pcSpriteURL(data,'resources.assets_5359');
  const left=goodsGrid(v.get(LEFT+'/Scroll Area').el,'catalog',10,{kind:'pc-offer',tile,signal,onPick:c=>{selectedOffer=c.id;mode='buy';amount=findOffer(profile,c.id)?.def||1;api.center();}});
  const right=goodsGrid(v.get(RIGHT+'/Mask/Scroll Area').el,'stash',profile.stash.w,{kind:'pc-owned',tile,signal,onPick:c=>{if(c.dim){toast(c.why);return;}mode='sell';selected.has(c.item)?selected.delete(c.item):selected.add(c.item);api.center();}});
  // 原版的滚动条是预制体里的 Handle：长度和位置跟着内容走，内容不超出就不显示
  for(const [g,path] of [[left,LEFT],[right,RIGHT]]){
   const bar=v.get(path+'/Vertical Scrollbar'),handle=v.get(path+'/Vertical Scrollbar/Sliding Area/Handle'),flat=v.get(path+'/Horizontal Scrollbar');if(flat)flat.el.style.visibility='hidden';
   const sync=()=>{const s=g.el,k=s.clientHeight/Math.max(1,s.scrollHeight),H=handle.el.parentElement.clientHeight,h=Math.max(16,H*k);bar.el.style.visibility=k<.999&&!s.hidden?'':'hidden';handle.el.style.height=h+'px';handle.el.style.top=(H-h)*(s.scrollTop/Math.max(1,s.scrollHeight-s.clientHeight))+'px';};
   g.el.addEventListener('scroll',sync,{passive:true});g.bar=bar&&handle?sync:()=>{};
  }
  // 载入照离线端：第一次打开这个商人只有转圈 (Left / Right Person 的 Loader)，没有空格子；第一屏图标齐了货架和仓库才出来。打开过的商人立刻出，没好的图标各自转小圈
  const reveal=(g,path)=>{const loader=v.get(path+'/Loader').el;loader.classList.add('pc-spin');let turn=0;
   return async(cells,rows,fresh,once)=>{const mine=++turn;let need=opened.has(once)?[]:firstScreen(cells).filter(it=>!iconsReady([it]));opened.add(once);
    if(need.length){g.el.hidden=true;loader.hidden=false;g.bar();await restoreIcons(need);need=need.filter(it=>!iconsReady([it]));
     await Promise.race([Promise.all(need.map(it=>itemIcon(it,{isCurrent:()=>mine===turn&&!signal.aborted,priority:()=>true}))),new Promise(r=>setTimeout(r,WAIT))]);if(mine!==turn||closed||signal.aborted)return;}
    loader.hidden=true;g.el.hidden=false;g.set(cells,rows,fresh);g.bar();};};
  const showLeft=reveal(left,TRADE+'/Left Person'),showRight=reveal(right,TRADE+'/Right Person');
  const strip=v.get(LEFT+'/Filter Panel'),tabTemplate=subTree(data.roots[ROOT],LEFT+'/Filter Panel/All');let stripKey='';
  // 货架右边那条分类 (HandbookFilterPanel)：只列这个商人现在有货的类
  function categories(){
   const have=new Set(shelf(profile,id).filter(q=>!levelFilter||q.need===levelFilter).map(q=>categoryOf(ITEMS[q.key])));if(category&&!have.has(category))category='';
   const list=[['','全部','resources.assets_5209'],...CATEGORIES.filter(c=>have.has(c[0]))],now=list.map(c=>c[0]).join()+'|'+category;if(now===stripKey)return;stripKey=now;strip.el.replaceChildren();
   list.forEach(([cat,name,sprite],i)=>{const t=mountPCUI(data,tabTemplate,strip.el,{box:{x:0,y:i*34,w:32,h:32},prefix:ROOT+'/'+LEFT+'/Filter Panel',configure(n,p){sourceDefaults(n,p,data);if(n.name==='All')n.active=true;if(n.name==='Selected')n.active=cat===category;if(n.name==='Normal')n.active=cat!==category;if(n.name==='Image')n.comps.find(c=>c.type==='Image').sprite=sprite;}}),h=t.get('');
    bindPCButton(h,()=>{category=cat;api.shelf(true);},name);h.el.dataset.pcCommand='category-'+(cat||'all');h.el.title=name;h.el.setAttribute('aria-pressed',String(cat===category));});
  }
  const api={root:v.root,width:viewport.width,height:viewport.height,cards,stop:()=>stop.abort(),
   // 从别的页回来：断开期间没画完的图标要重新排队
   back(){left.reset();right.reset();stage.append(v.root);
    for(const el of v.root.querySelectorAll('[data-dealer]')){const clock=el.querySelector('[data-stock-at]');if(clock)clocks.set(el.dataset.dealer,clock);}
   },
   player(){face(part(PLAYER,(n,p)=>playerConfigure(n,p?PLAYER+'/'+p:PLAYER)).get('PlayerAvatar/Image'));refreshDialogue();},
   shelf(reset){
    const level=topLevel();if(levelFilter>level)levelFilter=0;categories();
    LEVELS.forEach((name,i)=>{const base=LEFT+'/Loyalty Filter Panel/'+name,h=v.get(base).el;v.get(base+'/Selected').el.hidden=levelFilter!==i;h.setAttribute('aria-pressed',String(levelFilter===i));h.setAttribute('aria-disabled',String(i>level));});
    const cells=catalog(id);showLeft(cells,25,reset,id);warmIcons(cells.map(c=>c.item),{signal,first:true});
   },
   stash(){showRight(owned(),profile.stash.h,false,'stash');},
   // 中间一栏 + 成交按钮 + 两边的选中框
   center(){
    const q=selectedOffer?findOffer(profile,selectedOffer):null,buying=mode==='buy';
    if(q && !q.soldOut)amount=Math.min(q.max,Math.max(1,amount));
    const total=buying?(q?.price||0)*amount:[...selected].reduce((s,it)=>s+(quoteSale(profile,id,it).total||0),0),want=q?.barter?needs(profile,q,amount):[],lack=want.some(r=>r.have<r.need)||profile.money<(q?.price||0)*amount;
    for(const [base,on] of [[CONTROL+'/Tabs/PurchaseTab',buying],[CONTROL+'/Tabs/SellTab',!buying]]){v.get(base+'/Normal').el.hidden=on;v.get(base+'/Selected').el.hidden=!on;}
    v.get(CONTROL+'/Tabs/FillButton/Checkmark').el.hidden=!autoFill;
    for(const state of ['Default','Hover'])setPCText(v.get(CONTROL+'/Deal Button/'+state+'/Price'),buying&&q?.barter?'以物易物':'₽ '+fmt(total));
    dealButton.el.setAttribute('aria-disabled',String(buying?!q||q.soldOut||!autoFill||lack:!selected.size));
    scheme(q,total,want,lack);table();left.mark(c=>c.id===selectedOffer);right.mark(c=>selected.has(c.item));
   }
  };
  function table(){
   const t=part(TABLE,(n,p)=>{if(!p){n.active=mode==='sell';const cg=component(n,'CanvasGroup');if(cg)cg.alpha=1;}if(p==='Trading Table/Vertical Scrollbar'||p==='Trading Table/Horizontal Scrollbar')n.active=false;});if(mode!=='sell')return;
   const g=goodsGrid(t.get('Trading Table/Scroll Area').el,'sell',8,{kind:'pc-owned',tile,signal,minRows:11,onPick:c=>c.item.count>1?sellPart(c.item):(selected.delete(c.item),api.center())});
   // 成堆的点一下：调卖多少。0 = 拿下来；卖一部分就先在仓库里拆成两堆
   async function sellPart(item){
    const all=item.count,price=quoteSale(profile,id,item).total||0,n=await askAmount({title:'出售数量',min:0,max:all,value:all,note:n=>'₽ '+fmt(price*n/all)});
    if(n===null||closed||n===all||!selected.has(item))return;
    if(n){const before=new Set(profile.stash.items.map(e=>e.item));if(!profile.stash.split(item,n)){toast('仓库没有空格，拆不开');return;}selected.add(profile.stash.items.find(e=>!before.has(e.item)).item);save();}
    selected.delete(item);api.stash();api.center();
   }
   g.set(pack([...selected].map(item=>{const d=ITEMS[item.id],[w,h]=sizeOf(item),sum=quoteSale(profile,id,item).total||0;return {id:'sell'+item.uid,item,w,h,price:fmt(sum),note:w>1?d.short:'',count:item.count>1?fmt(item.count):'',title:d.name+' · ₽ '+fmt(sum)};}),8));
  }
  function scheme(q,total,want,lack){
   const s=part(SCHEME,(n,p)=>{
    if(!p){n.active=mode==='buy';const cg=component(n,'CanvasGroup');if(cg)cg.alpha=1;}
    if(p==='Scroll View/Vertical Scrollbar'||p==='Scroll View/Horizontal Scrollbar')n.active=false;   // 内容放得下，原版这时不显示滚动条
    if(p===CONTENT+'/BarterPanel/BuyRestrictionWarning')n.active=!!q&&(q.soldOut||!lack);
    // A positive quota is information, not a failure. Reserve the imported
    // red warning art for an actual sell-out, not every selected item.
    if(p.startsWith(CONTENT+'/BarterPanel/BuyRestrictionWarning/')&&q&&!q.soldOut&&n.name!=='Text')n.active=false;
    if(p===CONTENT+'/BarterPanel/BuyRestrictionWarning/Text'&&q){
     valueText(n,q.soldOut?(id==='fence'?'物品已断货，战局后补货':'已达限购数量，请等待补货'):'已购 '+fmt(q.purchased)+' 份，补货前还可购买 '+fmt(q.left)+' 份');
     n.rect.size[0]=370;
    }
    if(p===CONTENT+'/BarterPanel/ValidWarning')n.active=!!q&&!q.soldOut&&lack;if(p===CONTENT+'/BarterPanel/ValidWarning/Text')valueText(n,q?.barter?"你缺少完成交易所需的某些物品":'余额不足');
    if(p===CONTENT+'/BarterPanel/No Items Selected'){n.active=!q;valueText(n,'未选择物品');}if([PURCHASE,CONTENT+'/BarterPanel/Space',CONTENT+'/ItemsPanel'].includes(p))n.active=!!q;
    if(p===CONTENT+'/BarterPanel/Items Needed From Stash'){n.active=!!q;valueText(n,'仓库中需要的物品：');}
   });if(mode!=='buy'||!q)return;
   const stock=s.get(CONTENT+'/BarterPanel/BuyRestrictionWarning/Text');
   if(stock&&!q.soldOut)Object.assign(stock.el.parentElement.style,{background:'rgba(122,143,120,.12)',borderBlock:'1px solid rgba(185,199,166,.28)'});
   if(stock){stock.el.style.zIndex=2;if(stock.text){stock.text.style.color=q.soldOut?'#ffa483':'#e0d6b8';stock.text.dataset.offerLeft=String(q.left);}}
   const warn=s.get(CONTENT+'/BarterPanel/ValidWarning/Text');if(warn)warn.el.style.zIndex=1;   // 红色光晕在原版是叠加发光，这里盖住了字，把字提到上面
   const d=ITEMS[q.key],slot=s.get(PURCHASE+'/Item On Display'),picture=document.createElement('div'),quantity=s.get(PURCHASE+'/Item On Display/Quantity'),input=document.createElement('input');
   picture.className='pc-purchase-art';picture.title='查看详情';picture.style.cursor='pointer';picture.style.pointerEvents='auto';picture.onclick=()=>openItemInfo(displayItem(q),infoOpts());slot.el.prepend(picture);art(picture,displayItem(q),signal);setPCText(s.get(PURCHASE+'/Caption'),d.name+(q.count>1?' ×'+q.count:''));
   quantity.el.hidden=q.soldOut;
   Object.assign(input,{disabled:q.soldOut,className:'pc-quantity',type:'number',inputMode:'numeric',min:1,max:q.max,value:amount,onchange:()=>{if(swapping)return;amount=Math.max(1,Math.min(q.max,Math.floor(+input.value)||1));api.center();}});input.setAttribute('aria-label','购买数量');quantity.el.replaceChildren(input);
   // 点数量框 = 开拆分窗那个小窗调（和仓库同一个），不直接弹键盘
   input.onpointerdown=e=>{if(q.max<2)return;e.preventDefault();askAmount({title:'购买数量',max:q.max,value:amount,at:{x:e.clientX,y:e.clientY},note:q.barter?null:n=>'合计 ₽ '+fmt(q.price*n)}).then(n=>{if(n&&!closed&&selectedOffer===q.id){amount=n;api.center();}});};
   // 要交的东西：现金 = 一格卢布，换物 = 每样一格「有 / 要」
   const requisite=subTree(data.roots[ROOT],SCHEME+'/'+REQ+'/Requisite Template'),parent=s.get(REQ);
   const rows=q.barter?want.map(r=>({item:{id:r.key},ok:r.have>=r.need,text:fmt(Math.min(r.have,r.need))+'/'+fmt(r.need),level:r.level,title:ITEMS[r.key].name})):[{item:{id:'rouble'},ok:profile.money>=total,text:fmt(total),title:'卢布'}];
   rows.forEach((r,i)=>{const m=mountPCUI(data,requisite,parent.el,{box:{x:24+(i%4)*88,y:45+Math.floor(i/4)*84,w:63,h:63},configure(n,p){sourceDefaults(n,p,data);if(p===requisite.name||n.name==='Item Icon')n.active=true;if(n.name==='Side')n.active=false;if(n.name==='Level'){n.active=!!r.level;valueText(n,'等级 '+r.level);}if(n.name==='Yes')n.active=autoFill&&r.ok;if(n.name==='No')n.active=!autoFill||!r.ok;if(n.name==='Count')valueText(n,r.text);}});
    m.root.title=r.title;m.root.dataset.requisite=r.item.id;art(m.get('Item Icon').el,r.item,signal);});
  }
  return api;
 }
 let wallet;
 function playerConfigure(n,p){
  if(!p.startsWith(PLAYER))return;const status=loyalty(profile,id),currentLevel=levelInfo(profile.career.xp).level;
  if(p===PLAYER+'/Name')valueText(n,(profile.name||'PMC')+'（你）');
  if(p===PLAYER+'/Money'){
   const {rouble,euro,dollar}=cashBalances(profile);
   wallet={RUR:'₽ '+fmt(rouble),EUR:'€ '+fmt(euro),USD:'$ '+fmt(dollar)};
   const group=component(n,'HorizontalLayoutGroup');
   if(group&&Object.values(wallet).join('').length>34)group.spacing=8;
  }else if(p.startsWith(PLAYER+'/Money/')&&wallet?.[n.name]){
   valueText(n,wallet[n.name]);
   if(Object.values(wallet).join('').length>39)for(const c of n.comps||[])if(c.text!==undefined)c.size=14;
  }
  if(p===PLAYER+'/PlayerAvatar/Level/LevelLabel')valueText(n,currentLevel);
  for(const [part,next] of [['Loyalty Level Panel',false],['Next Loyalty Level Panel',true]])if(p.startsWith(PLAYER+'/'+part+'/')){if(n.name==='Rank')valueText(n,roman[Math.min(4,status.level+(next?1:0))]);if(n.name==='Current Level')valueText(n,next?status.next?.level??'—':currentLevel);if(n.name==='Standing')valueText(n,((next?status.next?.rep:status.rep)||0)/100);if(n.name==='Money Spent')valueText(n,fmt((next?status.next?.turnover:status.turnover)||0));}
 }
 function trade(){
  if(page&&page.width===viewport.width&&page.height===viewport.height){page.back();page.cards();page.player();}else{page?.stop();page=buildPage();}
  page.center();page.shelf(!scrollPositions.has('catalog'));page.stash();
 }
 // 任务页内容不多，沿用整页搭建
 function tasks(){
  const v=mountPCUI(data,data.roots[ROOT],stage,{width:viewport.width,height:viewport.height,configure(n,full){const p=full.slice(ROOT.length+1);sourceDefaults(n,p,data);if(full===ROOT||p==='TraderQuestsTab')n.active=true;
   if(p==='ServicesScreen'||p===TRADE||p==='Tab Bar/ALPHA'||p==='Tab Bar/DialogueStartButton/Normal/AttentionBackground')n.active=false;
   tabState(n,p,'Tab Bar/Tabs/Trading',false);tabState(n,p,'Tab Bar/Tabs/Tasks',true);
   for(const [path,text] of [['Tab Bar/Tabs/Trading','交易'],['Tab Bar/Tabs/Tasks','任务'],['Tab Bar/Tabs/Services','服务']])if(p.startsWith(path+'/')&&hasText(n))valueText(n,text);
   if(p.includes('Back Button /SizeLabel'))valueText(n,'返回');if(p.includes('DialogueStartButton/SizeLabel'))valueText(n,'对话');playerConfigure(n,p);
   if(p.startsWith(QUEST+'/')){questCtx.trader=id;questTabConfigure(n,p,questCtx);}
  }});
  traderCards(v,'TopPanel/Container/TraderCards','Trader Card');setPCImage(v.get(PLAYER+'/PlayerAvatar/Image'),new URL('ui/default_avatar.png',ASSET).href,'原端默认头像');
  button(v,'Back Button ','back',()=>{screen='select';render();},'返回商人列表');button(v,'Tab Bar/Tabs/Trading','trade',()=>{tab='trade';render();},'交易');button(v,'Tab Bar/Tabs/Tasks','tasks',()=>{},'任务');
  dialogue(v);
  questCtx.trader=id;questCtx.refresh=()=>render();questCtx.transact=r=>{if(!r.ok){toast(r.error);return;}save();render();};renderQuestTab(v,data,questCtx);
 }
 function render(){
  if(closed||!data)return;remember();if(screen!=='flea')flea?.pause?.();
  stage.dataset.pcReady='true';stage.setAttribute('aria-busy','false');stage.replaceChildren();stage.dataset.pcScreen=screen;stage.dataset.pcTab=tab;
  viewport.update();
  if(screen==='select')selection();else if(screen==='flea'){const old=flea;flea??=createFlea({profile,save,market,signal:life.signal,tile:pcSpriteURL(data,'resources.assets_5359'),openInfo:it=>openItemInfo(it,infoOpts())});if(old&&stage.dataset.last!=='flea')flea.refresh();header('flea');flea.mount(stage);}else if(tab==='trade')trade();else tasks();
  for(const e of stage.querySelectorAll('[data-pc-scroll]')){const pos=scrollPositions.get(e.dataset.pcScroll);if(pos){e.scrollLeft=pos[0];e.scrollTop=pos[1];}}
  stage.dataset.last=screen;loading.hidden=true;loadingBack.hidden=true;
 }
 Promise.all([loadPCTraderUI(),document.fonts.load('18px Bender')]).then(([source])=>{if(closed)return;data=source;stage=document.createElement('section');stage.className='pc-stage';stage.setAttribute('role','dialog');stage.setAttribute('aria-label','PC 商人界面');outer.append(stage);bindItemInfo(stage,infoItem,infoOpts);viewport=createPCViewport(outer,stage,render);render();warm();}).catch(e=>{if(!closed){loading.className='pc-ui-error';loading.textContent='PC 商人界面加载失败：'+e.message;console.error(e);}});
 return {close:exit};
}
