// 战局背包、战利品、仓库共用一套界面。布局照 PC 版：左栏装备槽，中栏胸挂 / 口袋 / 背包 / 安全箱（容器图在左、格子在右），
// 右栏仓库或战利品；格子里是原版模型渲染的实物图 (itemicons.js)。
// 单击在原顶栏显示操作；触屏双击转移、长按拖放，另一指点按旋转。
// 鼠标照离线端：双击打开容器或详情窗，中键详情，Ctrl 点快速转移，拖动时 R 旋转。
import { ITEMS, itemValue } from './items.js';
import { sizeOf, areaOf, gunSlots, GUN_SLOTS } from './itemSize.js';
import { el, fmt, describe, overlay, toast } from './ui.js';
import { streamItemIcon, iconNow } from './itemicons.js';
import { CorpseLoot } from './corpse.js';
import { dropOnItem, pourStack, emptyInto } from './stash.js';
import { packOf, unpack, lootAmmoAccess, hasRewardBox, openRewardBox } from './ammoPack.js';
import { createStashView } from './stashView.js';
import { createContainerView } from './containerView.js';
import { canDiscard, containerGrid, encloses, exchange, sameStack, unsearched, walkGrid } from './inventory.js';
import { bagSlot } from './groundloot.js';
import { clash } from './gearBlocks.js';
import { caseIcon } from './caseIcon.js';
import { MAG, hasChamber, chamberRound, capacity as magCapacity, feed, incomplete, ammoType, ammoFor, appendRounds, sockets } from './itemTree.js';
import { magAmount, magCheck } from './magcheck.js';
import { MagLoad, fitsRound as fits, removableMag, detachLootMag, TEXT as LOAD_TEXT } from './magload.js';
import { Workshop } from './workshop.js';
import { attachPart, partFit } from './attach.js';
import { MENU_POS, equipFromStash, openSlotMenu, slotOf } from './slotMenu.js';
import { openWorkbench } from './workbenchView.js';
import {createPCStashLayout} from './pcStashLayout.js';
import {itemTint} from './itemColors.js';
import {medCount} from './meds.js';
import {cornerMarks} from './itemMarks.js';
import {loadRaidUI,raidUIReady} from './pcRaidLayout.js';
import {createRaidLayout} from './raidLayout.js';
import {createRaidTabs} from './raidTabs.js';
import {itemSound,warmSounds} from './itemsounds.js';
import {askAmount,askConfirm,closeDialog,dialogOpen} from './splitDialog.js';
import {openItemInfo,closeItemInfo,refreshItemInfo,refreshItemRounds,infoOpen} from './itemInfo.js';
import { isWished, toggleWish, wishLabel } from './wishlist.js';
import { durability, gearSlotName } from './gearMods.js';

const slots = { scabbard:'刀鞘', primary:'主武器', secondary:'主武器（背部）', holster:'枪套', helmet:'头盔', armor:'护甲', rig:'胸挂', backpack:'背包', headset:'耳机', face:'面部装备', eyewear:'眼部装备' };
const titles = { primary:'主武器', secondary:'主武器（背部）', holster:'枪套', helmet:'头部装备', armor:'身体护甲', rig:'战术胸挂', backpack:'背包', headset:'耳机', face:'面部装备', eyewear:'眼部装备' };
const labels = {weapon:'武器', magazine:'弹匣', mod:'配件', ammo:'弹药', ammobox:'弹药包', med:'医疗', food:'补给', helmet:'头盔', armor:'护甲', rig:'胸挂', backpack:'背包', key:'钥匙', barter:'物资', money:'货币',case:'收纳箱', headset:'耳机', face:'面罩', eyewear:'眼镜'};
// 没有模型或图标还没渲染好时的轮廓；空装备槽的灰色剪影也用它。
const paths = {
  bandage:'M12 12l12-10q3-2 5 0l6 7q2 3-1 5l-11 9q-3 2-6-1l-5-6q-2-2 0-4zm6-1 6 7 6-5-6-7zm-3 3 1 2 2-1-1-2zm14-8 1 2 2-1-1-2z',
  splint:'M15 3h6v18h-6zm10 0h6v18h-6zm-12 4h20v3H13zm0 7h20v3H13z',
  tape:'M12 11a10 9 0 1 1 20 0c0 3-1 6-4 8h9v3H22c-6 0-10-5-10-11zm5 0a5 5 0 1 0 10 0 5 5 0 1 0-10 0z',
  weapon:'M1 10l10-1 3-2h14l1 1h6l1-3h1l1 4h8v-1h2v4h-2v-1h-8l-2 1h-8l-1 1h-3q1 5 5 7l-3 3q-5-4-6-10h-2l-1 2h-3l-1 5-3-1 2-6-3-1-7 5H1zm13 3v1h2l1-1zm12-4v1h8V9zM14 5h6v1h-6zM3 11v3l4-3z',
  pistol:'M12 5h2V4h2v1h17V4h2v1h2v5H25l-1 4h-5l-2 7h-6l3-10h-3zm8 5-1 3h4l1-3zm-7-3v1h21V7z',
  helmet:'M12 14C12 0 34-2 35 12l3 3H24l-1 4-8 2-1-5h-3zm4-1h6v-2h-6zm10 4h9l-1 3h-6z',
  armor:'M16 2h5l3 5 3-5h5l-1 6 4 4-3 10H16l-3-10 4-4zm3 9v2h10v-2zm0 5v2h10v-2z',
  backpack:'M20 4V1h8v3h2l2 4v13H16V8l2-4zm2 0h4V3h-4zm-3 7h10V9H19zm0 6h10v-3H19zM12 11h3v9h-3zm21 0h3v9h-3z',
  rig:'M15 2h4v7h10V2h4v7h2v12H13V9h2zm1 10v6h3v-6zm5 0v6h6v-6zm8 0v6h3v-6z',
  headset:'M14 13a10 10 0 0 1 20 0v2h-3v-2a7 7 0 0 0-14 0v2h-3zm-1 3h6v7h-6zm16 0h6v7h-6z',
  face:'M15 4q9-4 18 0l1 9q-1 8-10 10-9-2-10-10zm4 6v3h4v-3zm6 0v3h4v-3zm-3 7v2h4v-2z',
  eyewear:'M11 9h26v3l-2 1-1 5h-7l-2-4h-2l-2 4h-7l-1-5-2-1zm3 3 1 4h4l2-4zm13 0 2 4h4l1-4z',
  ammo:'M16 20V8l2-5 2 5v12zm6 0V6l2-5 2 5v14zm6 0V8l2-5 2 5v12zm-12 1h4v1h-4zm6 0h4v1h-4zm6 0h4v1h-4z',
  med:'M13 7l2-2h5V2h8v3h5l2 2v13l-2 2H15l-2-2zm9 1v4h-4v3h4v4h4v-4h4v-3h-4V8zm0-3h4V4h-4z',
  food:'M21 2h6v3h-6zm0 4h6l3 4v11l-2 1h-8l-2-1V10zm-1 6v5h8v-5z',
  can:'M16 5q8-5 16 0v14q-8 5-16 0zm2 2q6 3 12 0V5q-6 3-12 0zm0 9v2q6 3 12 0v-2q-6 3-12 0z',
  key:'M18 5a7 7 0 1 0 6 10h4v3h4v-3h4v-5H24a7 7 0 0 0-6-5zm-3 7a2.5 2.5 0 1 1 5 0 2.5 2.5 0 1 1-5 0z',
  money:'M11 4h26v14H11zm4 3v8h18V7zm9 1a3 3 0 1 0 0 6 3 3 0 1 0 0-6zm-11 12h22v2H13z',
  barter:'M13 7l11-5 11 5-11 5zm0 2 10 5v8l-10-5zm22 0-10 5v8l10-5z',
  gpu:'M7 5h33v14h-8v2H15v-2H7zm10 2a5 5 0 1 0 0 10 5 5 0 1 0 0-10zm13 0a5 5 0 1 0 0 10 5 5 0 1 0 0-10zM5 4h1v17H5z',
  pockets:'M12 4h24v13l-12 5-12-5zm2 5h20V7H14zm8 3v3h4v-3z',
  secure:'M17 10V8a7 7 0 1 1 14 0v2h2v12H15V10zm3 0h8V8a4 4 0 1 0-8 0zm3 4v5h2v-5z',
  health:'M20 3h8v7h7v8h-7v7h-8v-7h-7v-8h7z',
  water:'M24 2q9 11 9 15a9 9 0 0 1-18 0q0-4 9-15z',
  energy:'M27 1 15 14h8l-3 10 13-14h-8z',
  stash:'M11 5h26v16H11zm2 2v5h10V7zm12 0v5h10V7zm-12 7v5h10v-5zm12 0v5h10v-5z'
};
function icon(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox',kind==='weapon' || kind==='gpu' ? '0 0 48 24' : '10 0 28 24');
  svg.setAttribute('aria-hidden','true'); svg.setAttribute('class','kit-icon');
  const path = document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('fill-rule','evenodd'); path.setAttribute('d',paths[kind] || paths.barter);
  svg.append(path); return svg;
}
function glyph(d) {
  if (d.cat==='weapon' && d.holster) return 'pistol';
  if (d.cat==='food' && !d.hydr) return 'can';
  if (d.cat==='med' && d.use==='bleed') return 'bandage';
  return ['splint','tape','gpu'].includes(d.key) ? d.key : d.cat;
}
function text(tag,cls,value) {
  const node=el(tag,cls); node.textContent=value; return node;
}
function button(action,label,run,cls='') {
  const b=text('button',cls,label); b.type='button'; b.dataset.cmd=action;
  b.onclick=run; return b;
}
const capacity = d => d.parts ? d.parts.reduce((n,p)=>n+p[2]*p[3],0) : d.gw*d.gh;
// 没搜完的包不写装了多少，只写容量：不搜就不知道里面有没有东西
const known = it => it.contents && !unsearched(it.contents) ? it.contents : null;
const usedCells = g => g.items.reduce((n,{item})=>g.hidden(item) ? n : n+(g.single ? 1 : areaOf(item)),0);
const square = it => { const [w,h]=sizeOf(it); return w===h; };
// 提示里写清是哪一件、多大
const sized = it => { const d=ITEMS[it.id]; return '「'+(d.short||d.name).trim()+'」（'+sizeOf(it).join('×')+'）'; };
function amount(it) {
  const d=ITEMS[it.id];
  if (d.cat==='weapon' && incomplete(it)) return '缺件';
  if (d.cat==='weapon' || d.cat==='magazine') return magCapacity(it) ? magAmount(it)+(chamberRound(it)?'+1':'') : chamberRound(it)?'无匣 · 膛内 1':'无弹匣';
  const whole=durability(it); if (whole?.max) return whole.cur+'/'+whole.max;   // 护甲: 软甲和装着的插板合计
  if (it.dur!==undefined && d.dur) return it.dur+'/'+d.dur;
  if (d.cat==='med' || d.cat==='food') { const n=medCount(it); if (n) return n; }   // 剩余/上限 (离线端 0xc62de0)
  if (d.gw) { const c=known(it); return c?.used ? c.used+'/'+c.capacity : capacity(d)+'格'; }
  if (d.stack) return stackText(it.count);
  if (d.pack) return String(d.pack[1]);   // 弹药包：里面几发
  return '';
}
// 格子角标放不下千分位：一万以下直接写数，往上用 k
const stackText = n => n < 10000 ? String(n) : (n/1000).toFixed(n < 100000 ? 1 : 0).replace(/\.0$/,'')+'k';
function meter(used,max) {
  const bar=el('span','kit-meter'), fill=el('i');
  fill.style.width=Math.min(100,used*100/max)+'%'; bar.append(fill);
  if (used>=max) bar.classList.add('full');
  return bar;
}
function stat(kind,value,cls='') {
  const s=el('span','kit-stat '+kind+' '+cls); s.append(kind==='health' ? silhouette('health') : icon(kind),value); return s;
}
// 实物图：已渲染的直接用；否则先放轮廓，渲染完替换。图按物品原始朝向渲染，摆放旋转时整张转 90°。
export function picture(d, rot=false, item=null) {
  const box=el('span','kit-pic'); box.classList.toggle('rot',!!rot);
  const [w,h]=item ? sizeOf(item) : [d.w,d.h]; box.style.setProperty('--iw',w); box.style.setProperty('--ih',h);
  const show=url=>{const img=new Image(); img.alt=''; img.decoding='async'; img.draggable=false; img.src=url; box.replaceChildren(img); box.classList.remove('glyph');};
  const key=item || d.key, url=iconNow(key);
  if (url) show(url);
  else {
    // 收纳箱也有预烘焙图；矢量图仅在加载中或加载失败时兜底。
    if (d.cat==='case') show(caseIcon(d));
    else { box.classList.add('glyph'); box.append(icon(glyph(d))); }
    streamItemIcon(box,key,show);
  }
  return box;
}

const SPRITES = {
  headset:'Earpiece', helmet:'Headwear', face:'Face_cover', armband:'ArmBand', armor:'Bodyarmor',
  eyewear:'Eyewear', holster:'Holster', scabbard:'Scabbard', rig:'TacticalVest', backpack:'Backpack',
  primary:'On_belt', secure:'SecuredContainer', special:'SpecialSlot'
};
const spriteURL=name=>'url("./assets/frontend/eft/search/'+name+'.png")';
function silhouette(kind) {
  const i=el('i','kit-sil');
  if (SPRITES[kind]) i.style.backgroundImage=spriteURL(SPRITES[kind]);
  else { // 原版 T_RaidSlotAtlas 的狗牌和生命图标
    const health=kind==='health';
    i.classList.add('atlas');
    i.style.setProperty('--ax',health?2:6); i.style.setProperty('--ay',health?2:0);
  }
  return i;
}
// TransferItemsInRaidScreen / Simple Panel / Filters 按原顺序排列。缺少对应品类的图标保持暗色。
const FILTERS = [
  ['all','全部'], ['weapon','武器','weapon'], ['mags','弹匣','magazine'], ['ammo','弹药','ammo','ammobox'],
  ['meds','医疗','med'], ['food','食品','food'], ['knife','刀具','knife'], ['mod','配件','mod'], ['grenade','投掷物','grenade'],
  ['barter','交换物','barter','money'], ['gear_rig','战术装备','rig','helmet','headset'], ['gear_goggles','眼部装备','eyewear','face'],
  ['cont','容器','backpack','case'], ['gear_armor','身体护甲','armor'], ['info','情报'], ['keys','钥匙','key'],
  ['spec','特殊装备'], ['foundinraid','本次搜索']
];
// PC 版装备栏：三列，最后两行左边是两格宽的长枪槽。没有对应物品的槽位只画原版剪影。
// 三个枪槽：primary = 吊索，secondary = 背部 (界面位置叫 back)，holster = 枪套。
const GEAR = [
  ['headset','耳机'], ['helmet','头部装备'], ['face','面部装备'],
  [['armband','臂带'],['dogtag','狗牌']], ['armor','身体护甲'], ['eyewear','眼部装备'],
  ['primary','主武器（吊索）','wide'], ['holster','枪套'],
  ['back','主武器（背部）','wide'], ['scabbard','刀鞘']
];

export function openKit({loadout, other=null, stash=false, balance=0, cashBalance, packs, buyPart, partOffer, supply, repairItem, onSellTable, onClose, onChange, onUse, onDrop, busy=()=>false, canSearch=()=>true, hotkey, status=null, searchDelay=1, onFound, onSearched, onAmmo, tabs=null}) {
  const root=overlay(true), mode=stash?'stash':other?'loot':'bag';
  document.body.classList.add('kit-open');
  const previousToast=document.getElementById('toast');
  if (previousToast) previousToast.style.display='none';
  root.classList.add('kit'); root.dataset.mode=mode;
  const shell=el('section','kit-shell'); shell.setAttribute('role','dialog'); shell.setAttribute('aria-modal','true');
  const header=el('header','kit-header'), content=el('div','kit-content');
  const title=stash?'仓库配装':other?'搜刮物资':'战局背包';
  shell.setAttribute('aria-label',title);
  const tab=el('div','kit-tab'); tab.append(stash?icon('stash'):el('i','kit-gear-icon'),text('strong','kit-title',stash?'仓库':'装备'));
  const stats=el('div','kit-stats');
  const toggle=(to,label)=>button(to,label,()=>{
    shell.classList.toggle('show-gear',to==='gear'); clearSelection();
  },'kit-toggle');
  const sortOwn=button('sort','整理',()=>sort(loadout.grids()),'kit-sort');
  const close=button('close','返回',finish,'kit-close'); close.setAttribute('aria-label',stash?'返回大厅':'关闭');
  header.append(tab,stats,toggle('gear',tabs?'穿戴':'装备'),toggle('pack','随身'),sortOwn,close);
  const pane=(name,label)=>{
    const p=el('section','kit-pane'); p.dataset.pane=name; p.setAttribute('aria-label',label);
    const body=el('div','kit-scroll'); p.append(body); return {pane:p,body};
  };
  const corpse=other instanceof CorpseLoot ? other : null;
  const external=g=>!!g && (g===bins.grid ? bins.external : corpse ? corpse.sources().includes(g) : g===other || (stash && g===other.table));
  const gear=pane('gear','已穿戴'), pack=pane('pack','随身物品'), remote=pane('other',corpse?corpse.name+' 的装备':'外部容器');
  if (corpse) {
    remote.pane.classList.add('kit-corpse');
    shell.classList.add('looting-body');
  }
  const bar=el('div','kit-bar'); remote.pane.prepend(bar);
  const tablePane=stash ? pane('table','临时整理台') : null;
  const boxPane=pane('box','容器内容');
  if (tablePane) content.append(tablePane.pane);
  content.append(gear.pane,pack.pane); if (other) content.append(remote.pane);
  const info=el('div','kit-info'), actions=el('div','kit-actions');
  const selection=el('div','kit-selection'), deselect=button('deselect','×',clearSelection,'kit-deselect'); selection.hidden=true;   // 没选东西前就藏着, 不然搭骨架时会给空菜单找位置, 白排一遍版
  deselect.setAttribute('aria-label','取消选中');
  selection.append(deselect,info,actions); header.insertBefore(selection,stats);
  shell.append(header,content); root.replaceChildren(shell);
  let selected=null, confirmed=false, closed=false, drag=null, dragEnded=-Infinity,pcLayout=null;
  const loading=stash?text('div','pc-loading','准备仓库界面…'):null;
  const loadingBack=stash?button('cancel-stash-load','返回',finish,'pc-load-back'):null;
  if(stash){root.append(loading,loadingBack);shell.dataset.pcReady='false';shell.setAttribute('aria-busy','true');}
  const workshop=new Workshop(loadout,stash?other:null,busy,onAmmo);
  let closeBench=null, drawn=false, slotMenu=null;
  const buttons=new Map();
  const bins=createContainerView({pane:boxPane,content,shell,loadout,other,stash,corpse,redraw:draw,clear:clearSelection,refresh:changed,sort:grids=>askSort(grids)});
  const desk=stash ? createStashView({stash:other,remote,bar,tablePane,shell,filters:FILTERS,buttons,loadout,bins,picture,
    select:row=>{selected={item:row.item,grid:row.grid,slot:row.slot,menu:pointer!=='mouse'};confirmed=false;details();},
    clear:clearSelection,redraw:draw,refresh:changed,packs,sort:()=>askSort([other]),confirm:askConfirm,sell:onSellTable && (()=>{balance=onSellTable();})}) : null;
  // 战局里的整排页签 (raidTabs.js)：健康页是左栏的另一个面板，药可以拖到部位上
  const raidTabs=tabs && !stash ? createRaidTabs({root,shell,header,content,loadout,...tabs,finish,selected:()=>selected?.item,clear:clearSelection,redraw:()=>draw(),onVitals:()=>pcLayout?.stats?.()}) : null;
  const targetFor=grid=>grid && grid===bins.grid ? bins.parent : desk ? desk.dest(grid,loadout) : other ? (external(grid)?loadout:other) : grid;
  const search = stash ? null : other?.search;
  let activeGrid=search && !search.done ? other : null;
  let frame=0, lastTime=0, filter='all';
  const concealed=new Map(), controls=new Map();
  const filters=el('div','kit-filters');
  const takeButton=button('take-all','全部拿取',takeAll,'kit-take');
  const covered=(g=other)=>!!g?.search && !g.search.done && !g.search.index;   // 一件都没搜出来: 不能动里面的东西
  const veiled=g=>covered(g) && g!==activeGrid;   // 盖住整箱只在还没开始搜的时候。开搜以后格子就露出来, 第一件也照样转着圈搜 (用户 2026-12-23: 第一个没搜索就直接出来了)
  // 普通箱子共用顶部搜索条；尸体分区、连同内容换到身上的包、打开的包各自建控件，只推进当前正在搜的一处。
  function searchView(g) {
    const row=el('div','kit-search');
    const toggle=button('toggle-search','',()=>toggleSearch(g),'kit-search-button');
    const caption=el('span'), timer=el('time');
    caption.setAttribute('role','status');
    toggle.append(caption,el('i','kit-search-stop'));
    row.append(toggle,timer);
    const cover=el('div','kit-unsearched');
    cover.append(text('span','','尚未搜索'),el('i','scan-loader'));
    if (corpse || g!==other) cover.onclick=()=>{ if (activeGrid!==g) toggleSearch(g); };
    const view={row,toggle,caption,timer,cover};
    controls.set(g,view);
    return view;
  }
  const simple=mode==='loot' && !corpse ? searchView(other) : null;
  if (mode==='loot') {
    header.insertBefore(takeButton,sortOwn);
    const heading=labelBar('物资');
    heading.title=other.name||'物资';
    heading.prepend(corpse?el('i','kit-cube'):icon('barter'));
    bar.append(heading);
    if (simple) bar.append(simple.row);
    filters.setAttribute('role','group'); filters.setAttribute('aria-label','物资分类');
    if (!corpse) for (const [kind,label] of FILTERS) {
      const b=button('filter','',()=>{filter=filter===kind?'all':kind; paintFilters();});
      b.dataset.filter=kind; b.setAttribute('aria-label',label); b.title=label;
      const img=el('i');
      img.style.backgroundImage=spriteURL(kind==='keys'?kind:'icon_itemtype_'+kind);
      b.append(img); filters.append(b);
    }
  }
  function paintFilters() {
    const visible=other.items.filter(({item})=>!other.hidden(item));
    const matches=([kind,,...cats],item)=>kind==='all' || (kind==='foundinraid'
      ? search?.queue.some(q=>q.item===item) : cats.includes(ITEMS[item.id].cat));
    const available=FILTERS.filter(f=>f[0]==='all' || visible.some(({item})=>matches(f,item)));
    const active=available.find(f=>f[0]===filter) || FILTERS[0];
    filter=active[0];
    for (const [i,b] of Array.from(filters.children).entries()) {
      b.disabled=!available.includes(FILTERS[i]);
      b.setAttribute('aria-pressed',String(b.dataset.filter===filter));
    }
    for (const {item} of visible) buttons.get(item)?.classList.toggle('dimmed',!matches(active,item));
    takeButton.disabled=!visible.length;
    takeButton.textContent=search && !search.done?'拿取已搜':'全部拿取';
  }
  // 切到后台：战局本来就停着，手上的拖动作废（东西留在原处），滚动惯性和提示收掉；搜索和检查弹匣只是停表，回来接着走。
  // 只看页面在不在后台，不看窗口失焦：iPad 分屏点另一边、弹通知、电脑点第二块屏幕都会失焦，这时战局还在跑，不能打断（和 input.js 一样）。
  function letGo() { cancelDrag(); stopGlide(); untip(); }
  function visibility() { lastTime=loadLast=0; if (document.hidden) {letGo(); holdCheck();} else if (checking) runCheck(); }
  // 搬动正在搜的包（或装着它的包）：先停下，搜到哪算哪，要接着搜再点一次
  function halt(...moved) {
    if (!activeGrid || !moved.some(it=>it && encloses(it,activeGrid))) return;
    activeGrid=null; lastTime=0; cancelAnimationFrame(frame);
  }
  function toggleSearch(g) {
    if (closed || !g.search || g.search.done) return;
    activeGrid=activeGrid===g ? null : g;
    cancelAnimationFrame(frame);
    lastTime=0;
    paintSearch();
    if (activeGrid) frame=requestAnimationFrame(tick);
  }
  function tick(now) {
    frame=0;
    const g=activeGrid, search=g?.search;
    if (closed || !search || search.done) return;
    const start=search.index;
    const running=!document.hidden && canSearch();
    if (running && lastTime) search.advance((now-lastTime)/1000,searchDelay);
    lastTime=running ? now : 0;
    // 只替换新揭开的格子，避免打断正在进行的拖动、拆分、滚动和焦点。
    for (let i=start;i<search.index;i++) {
      const {item}=search.queue[i], cell=concealed.get(item);
      if (!cell) continue;
      const b=card(item,g,null,g.entry(item).rot);
      b.style.gridArea=cell.style.gridArea;
      b.classList.toggle('single',cell.classList.contains('single'));
      b.classList.add('just-found');
      cell.replaceWith(b); concealed.delete(item);
    }
    if (search.done) activeGrid=null;
    if (search.index!==start) { onFound?.(search.index-start);itemSound(search.queue.slice(start,search.index).map(e=>e.item),'drop');paintSearch(); }
    else paintTime(g);
    if (closed || !search.done && activeGrid!==g) return;
    if (!search.done) { frame=requestAnimationFrame(tick); return; }
    // 搜完才写「装了几格」
    for (const [it,b] of buttons) if (it.contents===g) { const a=b.querySelector(':scope>b'); if (a) a.textContent=amount(it); }
    const theirs=g===other || !!corpse?.grids().includes(g);
    if (!theirs && !drag) draw();
    if (theirs && (!corpse || corpse.searched)) onSearched?.();
  }
  function paintTime(g) {
    const {timer}=controls.get(g), t=Math.floor(g.search.activeSeconds);
    const value=Math.floor(t/60)+':'+String(t%60).padStart(2,'0');
    if (timer.textContent!==value) timer.textContent=value;
  }
  function paintSearch() {
    if (corpse) {
      takeButton.disabled=!corpse.sources().some(g=>!g.packed && g.items.some(({item})=>!g.hidden(item)));
      takeButton.textContent=corpse.searched?'全部拿取':'拿取已搜';
    } else if (simple) {
      const first=covered();
      remote.pane.classList.toggle('covered',veiled(other));
      filters.hidden=first;
      for (const action of actions.querySelectorAll('[data-cmd=transfer],[data-cmd=split]')) action.disabled=first;
      paintFilters();
    }
    for (const [g,{row,toggle,timer,caption,cover,board}] of controls) {
      const first=veiled(g), paused=g!==activeGrid;
      cover.hidden=!first;
      if (board) board.hidden=first;
      row.hidden=!g.search || g.search.done;
      if (row.hidden) continue;
      cover.classList.toggle('paused',paused);
      const cell=concealed.get(g.search.current.item);
      if (cell) {
        cell.classList.toggle('scanning',!first && !paused);
        cell.setAttribute('aria-label',paused?'未搜索':'搜索中');
      }
      const idle=(corpse || g!==other) && paused && !g.search.activeSeconds;
      caption.textContent=idle?'搜索':paused?'继续搜索':'搜索中';
      timer.hidden=!!idle;
      row.classList.toggle('paused',paused);
      toggle.setAttribute('aria-label',(corpse || g!==other?g.name+' ':'')+(paused?caption.textContent:'暂停搜索'));
      paintTime(g);
    }
  }
  // fit sets --ui, which changes the header height and thus the size of
  // kit-content itself. Finish the current resize delivery before writing.
  let resizeFrame=null;
  const resize=new ResizeObserver(()=>{
    if(!closed&&resizeFrame===null)resizeFrame=requestAnimationFrame(()=>{
      resizeFrame=null;
      fit();
    });
  });
  resize.observe(content);
  function finish(destination) {
    if (closed) return;
    closeBench?.();
    if (desk && shell.dataset.pcReady!=='false' && !desk.close()) return;
    closed=true; slotMenu?.close(); loader?.stop('closed'); cancelAnimationFrame(loadFrame); closeDialog(); closeItemInfo(); pcLayout?.close(); raidTabs?.close(); letGo(); stopChecking(); activeGrid=null; resize.disconnect();
    if(resizeFrame!==null)cancelAnimationFrame(resizeFrame);
    cancelAnimationFrame(frame); document.removeEventListener('visibilitychange',visibility);
    window.removeEventListener('keydown',key,true);
    window.removeEventListener('pagehide',letGo);
    document.body.classList.remove('kit-open');
    root.classList.remove('kit','kit-drag'); delete root.dataset.mode; overlay(false); onClose(typeof destination==='string'?destination:'menu');
  }
  function key(ev) {
    if (closeBench) {
      if (ev.code==='Escape' || ev.code===hotkey) {ev.preventDefault();ev.stopImmediatePropagation();if(!ev.repeat)closeBench(ev.code==='Escape');}   // Esc 先收菜单, 再关
      return;
    }
    if (slotMenu && ev.code==='Escape') { ev.preventDefault(); ev.stopImmediatePropagation(); if (!ev.repeat) slotMenu.close(); return; }
    if (slotMenu && document.activeElement?.closest?.('.sm-search')) return;   // 正在打字: 界面的快捷键不抢
    if (drag?.started && ev.code==='KeyR') { ev.preventDefault(); ev.stopImmediatePropagation(); if (!ev.repeat) spin(); return; }
    if (!drag && (desk?.key(ev) || bins.key(ev))) { ev.preventDefault(); ev.stopImmediatePropagation(); return; }
    if (!drag && raidTabs?.key(ev)) { ev.preventDefault(); ev.stopImmediatePropagation(); return; }
    if (!stash && ev.code==='Delete' && !drag && !slotMenu && !confirmed && selection.hidden &&
        !ev.isComposing && !ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey &&
        !ev.target?.closest?.('input,textarea,select,[contenteditable]') && mouseCard?.src && mouseCard.matches(':hover')) {
      ev.preventDefault(); ev.stopImmediatePropagation();
      if (!ev.repeat && !dialogOpen() && !infoOpen()) discardNow(mouseCard.src);
      return;
    }
    if (ev.code!=='Escape' && ev.code!==hotkey) return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    if (drag) return cancelDrag();
    if (!ev.repeat) finish();
  }
  window.addEventListener('keydown',key,true);
  window.addEventListener('pagehide',letGo);

  // 宽度只取安全区内的可用区域，物品格保持正方形。左栏四行只跟可用高度缩放。
  function fit() {
    if (closed) return;
    if(pcLayout){pcLayout.fit();return;}
    const W=content.clientWidth, H=content.clientHeight;
    if (!W || !H) return;
    const phone=shell.clientHeight<560 || W<800;
    shell.classList.toggle('phone',phone);
    const style=shell.style;
    const cols=Math.max(7,2+(loadout.rigGrid?.w||0),2+(loadout.bpGrid?.w||0));
    const rail=stash ? (phone?32:36) : mode==='loot' && !corpse ? (phone?28:32) : 0;
    const remoteCols=corpse ? corpse.columns : other?.w;
    // 每栏两侧留 5px，额外留 5px 给非浮动滚动条。特殊装备与口袋之间留 6px。
    const packExtra=15+6, otherExtra=corpse?19:15+rail;
    const full=other ? W-4 : W-2;
    const rightMin=other ? Math.max(mode==='loot'?172:0,otherExtra+remoteCols*(corpse?23:25)) : 0;
    const packMin=packExtra+cols*24;
    const gearMin=bins.item ? Math.max(206,15+bins.grid.w*22) : desk?.open ? 15+other.table.w*23 : 164;
    const narrow=!!other && full<gearMin+packMin+rightMin;
    shell.classList.toggle('narrow',narrow);
    const room=full+(narrow?2:0);
    const leftMin=narrow?0:gearMin;
    const right=other ? Math.floor(Math.min(room-leftMin-packMin,
      Math.max(rightMin,room*(stash ? .45 : corpse ? .33 : .30)))) : 0;
    const middle=narrow ? room-right : Math.floor(Math.max(packMin,
      Math.min(room-right-leftMin,room*(other ? (stash ? .29 : .35) : .53))));
    const ownCell=Math.floor((middle-packExtra)/cols);
    const remoteCell=other ? Math.floor((right-otherExtra)/remoteCols) : ownCell;
    const gridSize=Math.max(1,Math.min(ownCell,remoteCell,phone?45:76));
    // 手机四个标题、三个间隔及上下内边距，面板只占顶栏以下的可用空间。
    const available=H-(4*14+3*6+10)-1;
    const rows=3+(loadout.rigGrid?.h||0)+(loadout.bpGrid?.h||0);
    const empty=Number(!loadout.rigGrid)+Number(!loadout.bpGrid);
    const fitRows=Math.floor(available/(rows+empty*1.2));
    const cell=phone && !stash ? Math.min(gridSize,Math.max(27,fitRows)) : gridSize;
    const tile=phone && empty ? Math.max(28,Math.min(cell*2,Math.floor((available-rows*cell)/empty))) : cell*2;
    style.setProperty('--cell',gridSize+'px');
    style.setProperty('--rail',rail+'px');
    style.setProperty('--middle',middle+'px');
    style.setProperty('--right',right+'px');
    pack.pane.style.setProperty('--cell',cell+'px');
    pack.pane.style.setProperty('--empty-size',tile+'px');
    bins.fit(phone);
    if (desk) {
      remote.pane.style.setProperty('--cell',Math.max(1,Math.min(remoteCell,phone?48:76))+'px');
      if (desk.open) {
        const width=room-right-(narrow?0:middle)-15;
        tablePane.pane.style.setProperty('--cell',Math.max(1,Math.min(Math.floor(width/other.table.w),phone?45:76))+'px');
      }
    }
    if (corpse) {
      const size=Math.min(remoteCell,phone?45:76);
      remote.pane.style.setProperty('--cell',size+'px');
      // 两侧共用行高、宽度与首行起点。给首屏的胸挂搜索按钮留位置。
      const h=remote.body.clientHeight;
      const width=Math.min((bins.item?boxPane:gear).body.clientWidth-10,remote.body.clientWidth-12);
      const gearH=Math.floor(Math.max(200,Math.min(width*1.43,h-(phone?64:104))));
      style.setProperty('--worn-w',Math.floor(width*(phone?.98:.92))+'px');
      style.setProperty('--worn-h',gearH+'px');
      style.setProperty('--worn-gap',(phone?4:Math.max(4,Math.floor((h-gearH-112)*.35)))+'px');
    }
  }
  function changed(gearChanged=false,...moved) {
    halt(...moved); selected=null; confirmed=false; onChange?.(gearChanged); draw();
  }
  // 清空: 里面的东西全放回仓库, 放不下的留在原处 (用户 2026-12-22)
  function emptyBack(g,gear=false,...moved) {
    const all=g.items.map(e=>e.item); if (all.some(busy)) return toast('里面有东西正在使用');
    if (!emptyInto(g,other)) for (const it of all.sort((a,b)=>ITEMS[b.id].w*ITEMS[b.id].h-ITEMS[a.id].w*ITEMS[a.id].h)) g.transfer(it,other);
    const left=g.items.length, n=all.length-left; if (!n) return toast('仓库空间不足');
    itemSound(all[0],'pickup'); changed(gear,...moved); toast(left?'已取出 '+n+' 件，仓库放不下，剩 '+left+' 件':'已清空，'+n+' 件放回仓库');
  }
  const SHUT='没搜过的容器不能往里放东西';
  // 装备栏互相装得下：同类，或两把长枪
  const alike=(it,slot)=>loadout.slotFor(it)===slot || gunSlots(it).includes(slot);
  // 离线端枪套只收手枪类，长枪只进两个主武器栏 (itemSize.js)
  function wrongRack(item,node) {
    if (ITEMS[item.id].cat!=='weapon') return '';
    const at=node.dataset.slot || node.dataset.enemySlot;
    if (!GUN_SLOTS.includes(at) || gunSlots(item).includes(at)) return '';
    return at==='holster' ? '枪套只收手枪类，这把放主武器栏' : '手枪类只能放进枪套';
  }
  // 换装失败的原因：换下来的那件多大、哪里放不下
  function noSwap(grid,slot,item) {
    const old=loadout.slots[slot], hit=clash(loadout.slots,slot,item);
    if (hit) return hit.why;
    if (!old) return '装不上，请先腾出空间';
    if (grid?.shut) return SHUT;
    const outside=grid && !loadout.grids().includes(grid) ? '「'+grid.name+'」和随身' : '随身';
    return '换下来的'+sized(old)+'没地方放：'+outside+'都没有这么大的空位';
  }
  // 三条路（拖动、双击、菜单）都连同包里的东西一起搬
  function transfer() {
    if (covered()) return toast('先搜索容器');
    const {item,grid,slot}=selected;
    if (inUse(item)) return toast('物品正在使用');
    if (grid?.entry(item)?.pinLock==='lock') return toast('物品已锁定');
    const dest=targetFor(grid), bag=bagSlot(item), hit=!slot && dest===loadout && bag && clash(loadout.slots,bag,item), wear=!slot && mode==='loot' && dest===loadout && bag && !loadout.slots[bag] && !hit;
    const ok=wear ? loadout.equip(item,grid) : slot ? (corpse?corpse.storeSlot(loadout,slot):loadout.unequip(slot,dest)) : grid.transfer(item,dest);
    if (!ok) {
      if (dest?.shut) return toast(SHUT);
      if (hit) return toast(hit.why+'，随身也没有放'+sized(item)+'的空位');
      if (bag && mode==='loot') return toast((dest===loadout?'随身':'对方')+'没有放'+sized(item)+'的空位，拖到「'+titles[bag]+'」栏可以整个对调');
      return toast(dest===loadout?'随身空间不足，物品留在原处':'目标空间不足，物品留在原处');
    }
    itemSound(item,'pickup');changed(!!slot || !!wear,item);
  }
  function takeAll() {
    let n=0, left=0; const theirs=()=>(corpse?corpse.sources():[other]).flatMap(g=>g.items.map(e=>e.item)), before=theirs();
    if (corpse) ({taken:n,left}=corpse.takeAll(loadout));
    else {
      for (const {item} of other.items.slice()) if (!other.hidden(item) && other.transfer(item,loadout)) n++;
      left=other.items.filter(({item})=>!other.hidden(item)).length;
    }
    if (n) {const rest=new Set(theirs());itemSound(before.filter(it=>!rest.has(it)),'pickup');changed();}
    toast('已拿取 '+n+' 件'+(left?'，空间不足，剩余 '+left+' 件':''));
  }
  function equip(item=selected.item, grid=selected.grid, slot=null) {
    const at=slot||loadout.slotFor(item), old=loadout.slots[at];
    if (inUse(old) || inUse(item)) { toast('装备正在使用'); return false; }
    if (!loadout.equip(item,grid,slot)) { toast(noSwap(grid,at,item)); return false; }
    itemSound(item,'use');changed(true,item,old); return true;
  }
  function discard() {
    const {item}=selected;
    // 仓库里的丢弃是永久删除，仍要先清空；战局里是放到地上，连同内容整个放
    if (stash && !canDiscard(item)) return toast('请先清空容器，再丢弃');
    if (!confirmed) {confirmed=true; details(); return;}
    discardNow(selected);
  }
  // 快捷丢弃只替代战局里的确认手势。提交时重查来源，不能把已转移的容器或战利品当作自己身上的物品。
  function canDropHere(src) {
    if (stash || !onDrop || closed || !canSearch() || !sourceReady(src)) return false;
    const {item,grid,slot}=src;
    if (external(grid) || inUse(item)) return false;
    const row=workshop.owned(item);
    return !!row && (slot ? row.slot===slot : row.grid===grid);
  }
  function discardNow(src) {
    const {item,slot,grid}=src;
    if (!stash && !canDropHere(src)) return stale(src);
    if (!(slot ? loadout.detach(slot) : grid.remove(item))) return toast('物品已变动');
    itemSound(item,'drop');if (!stash) {untip();onDrop(item);}
    changed(!!slot,item);
  }
  // 仓库里的整理先问一句 (离线端 GridSortPanel 0x14a1b70, 文字是官方的)；战局里不挡手，直接整理
  async function askSort(grids) {
    if (!stash || await askConfirm('是否确实要自动对内部物品排序？') && !closed) sort(grids);
  }
  function sort(grids) {
    let failed=false;
    for (const g of grids) if (!g.sort()) failed=true;
    globalThis.sdc?.audio?.click();changed(); toast(failed?'未能对物品进行排序，已保留原位':'已整理');
  }
  // 一发一发压进弹匣 / 退出来：离线端每发一声，这里一下装完，放前几声
  const ammoSound=(type,action,n)=>{const a=ammoFor(type);if (a) for (let i=0;i<Math.min(n,4);i++) setTimeout(itemSound,i*110,{id:a.key},action);};
  // 装哪种子弹 (用户 2026-12-22: 菜单只写口径看不出是什么弹, 5.56 弹匣里的 .300 也让人糊涂): 现在够得着的每种子弹一行, 写短名、口径和发数
  const calibre=d=>(d.name||'').split(' ')[0].replace('毫米','');
  function ammoKinds(mag, single=false) {
    const kinds=new Map();
    for (const g of workshop.inputs()) for (const e of g.items) { const d=ITEMS[e.item.id]; if ((single ? d.cat==='ammo' && d.type===ammoType(mag) : fits(mag,d)) && g.canMove(e.item) && e.pinLock!=='lock' && !g.hidden(e.item)) kinds.set(d.key,(kinds.get(d.key)||0)+e.item.count); }
    return [...kinds];
  }
  // 从指定的几堆子弹往弹匣里压 (stacks = [[格子, 那一堆]]), 返回压了几发
  function loadFrom(mag,stacks) {
    const target=feed(mag); let need=magCapacity(mag)-(mag.loaded||0), got=0; const rounds=[];
    for (const [g,it] of stacks) {
      if (need<=0) break; const n=Math.min(need,it.count); if (n<=0 || !fits(mag,ITEMS[it.id])) continue;
      rounds.push({id:it.id,count:n,...(it.foundInRaid&&{foundInRaid:true})}); it.count-=n; need-=n; got+=n; if (!it.count) g.remove(it);
    }
    if (!got) return 0; if (target.rounds) appendRounds(mag,rounds); else mag.loaded=(mag.loaded||0)+got;
    workshop.onAmmo?.('loaded',got); return got;
  }
  function loadKind(mag,key) {
    if (loader) return startLoad('load',mag,{key});
    const stacks=[]; for (const g of workshop.inputs()) for (const e of g.items) if (e.item.id===key && g.canMove(e.item) && e.pinLock!=='lock' && !g.hidden(e.item)) stacks.push([g,e.item]);
    loaded(mag,loadFrom(mag,stacks));
  }
  function loaded(mag,n) { if (!n) return toast('没有对应的可用弹药'); magCheck()?.mark(feed(mag));ammoSound(ammoType(mag),'use',n);onChange?.(false);draw();toast('已装填 '+n+' 发'); }
  function fillMag() {
    const it=selected.item, need=magCapacity(it)-(it.loaded||0);
    if (!magCapacity(it)) return toast('请先装入兼容弹匣');
    if (need<=0) return toast('弹匣已满');
    if (loader) return startLoad('load',it);
    const got=workshop.fill(it);
    if (!got) return toast('没有对应的可用弹药');
    magCheck()?.mark(feed(it));ammoSound(ammoType(it),'use',got);onChange?.(false); draw(); toast('已装填 '+got+' 发');
  }
  // ---------- 战局里压弹 / 退弹: 一发一发来 (magload.js) ----------
  // 每发只改数字, 有格子增减才整个重画; 手指按着的时候先不画, 不然点不中
  let loadFrame=0, loadLast=0, loadDirty=false, loadKnown=false, lifted=-Infinity;
  const loader=stash?null:new MagLoad(workshop,{other,level:()=>magCheck()?.skill()||0,
    onStep:({id,fresh,kind,mag})=>{
      ammoSound(ITEMS[id].type,kind==='load'?'use':'drop',1);
      if (loadKnown) magCheck()?.mark(feed(mag));
      refreshItemRounds();
      if (fresh) {loadDirty=true;onChange?.(false);} else for (const [it,b] of buttons) if (it===mag || it.id===id) {const a=b.querySelector(':scope>b');if (a) a.textContent=amount(it);}
    },
    onEnd:({kind,mag,n,why})=>{
      if (loadKnown || !mag.loaded || mag.loaded>=magCapacity(mag)) magCheck()?.mark(feed(mag));
      const b=buttons.get(mag), did=kind==='load'?'装填 '+n+' 发':'取出 '+n+' 发';b?.classList.remove('mag-loading');b?.querySelector(':scope>.mag-load')?.remove();loadDirty=true;
      if (closed && !canSearch()) return;   // 死了 / 撤离了: 结算页上不弹
      if (why==='space') toast('空间不足，弹药放不下'+(n?'，已'+did:'')); else if (why==='ammo') toast(n?'已'+did+'，子弹用完了':LOAD_TEXT.ammo);
      else if (why!=='replaced') toast(why==='done'?'已'+did:'已停下，'+(!n?'弹量没变':kind==='load'?'装进了 '+n+' 发':'取出了 '+n+' 发'));
      if (n) onChange?.(false);
    }});
  function startLoad(kind,mag,only=null) {
    const known=!mag.loaded || !!magCheck()?.checked(mag), why=loader.start(kind,mag,only); if (why) return toast(why);
    loadKnown=known;stopChecking();clearSelection();paintLoad();loadLast=0;cancelAnimationFrame(loadFrame);loadFrame=requestAnimationFrame(loadTick);
  }
  function loadTick(now) {
    loadFrame=0; if (closed) return; const run=!document.hidden && canSearch();
    if (run && loadLast) loader.advance(Math.min(1,(now-loadLast)/1000)); loadLast=run?now:0; if (closed) return;
    if (loadDirty && !drag && now-lifted>250) {loadDirty=false; if (selected?.grid && !selected.grid.entry(selected.item)) {selected=null;confirmed=false;} draw();}
    paintLoad(); if (loader.job || loadDirty) loadFrame=requestAnimationFrame(loadTick);
  }
  // 转圈和中间的叉: 离线端 ItemViewLoadAmmoComponent。点这一格就停
  function loadRing(b) {
    const r=el('span','mag-load'); r.append(el('i','mag-load-fill'),el('i','mag-load-x')); b.classList.add('mag-loading'); b.append(r);
    b.setAttribute('aria-label',(loader.job.kind==='load'?'正在装弹':'正在退弹')+'，点一下停止'); return r;
  }
  function paintLoad() {
    const b=loader?.job && buttons.get(loader.mag); if (b) (b.querySelector(':scope>.mag-load') || loadRing(b)).style.setProperty('--p',(loader.progress*100).toFixed(1)+'%');
  }
  // 枪上的弹匣拆下来放到身上 (离线端右键「卸除弹匣」): 只带了枪上那一只时, 拆下来压满再按换弹键装回去
  function dropMag(gun,slot,source=null) {
    const at=Array.from(sockets(gun)).find(s=>s.owner===gun && s.name===MAG), mag=at?.child; if (!mag) return toast('物品已变动');
    const why=workshop.blocked(at); if (why) return toast(why);
    if (!(source ? detachLootMag(workshop,other,source,gun) : workshop.change(gun,at))) return toast('空间不足或物品已移动，弹匣仍在枪上');
    itemSound(mag,'pickup');changed(!!slot,mag);
  }
  // 检查弹匣 (离线端右键菜单): 要花几秒, 看清了格子上才写余量; 中途关掉背包就白查
  let checking=null, checkTimer=0, checkLeft=0, checkAt=0;
  function stopChecking() { clearTimeout(checkTimer); checkTimer=0; checking=null; }
  function runCheck() { clearTimeout(checkTimer); checkAt=performance.now(); checkTimer=setTimeout(checked,checkLeft); }
  function holdCheck() { if (!checkTimer) return; clearTimeout(checkTimer); checkTimer=0; checkLeft=Math.max(0,checkLeft-(performance.now()-checkAt)); }
  function checkMag(item) {
    if (closed || !canSearch() || !workshop.owned(item) || busy(item)) return;
    loader?.stop();checking=item;checkLeft=magCheck().seconds(item)*1000;itemSound(item,'use');details();runCheck();
  }
  function checked() {
    const item=checking; stopChecking(); if (closed) return;
    if (!canSearch() || !workshop.owned(item) || busy(item)) return details();   // 这几秒里弹匣丢了、放回箱子了、装枪了：白查
    magCheck()?.mark(feed(item));onAmmo?.('checks',1);draw();toast('弹匣已检查：'+magAmount(item));
  }
  function bench(item,slot) {
    if (closeBench) return;
    loader?.stop();
    closeBench=openWorkbench({root,shell,item,bench:workshop,picture,balance:stash?(cashBalance?.().rouble??balance):balance,buyPart,partOffer,supply:stash?supply:null,
      onChange:money=>{balance=money;onChange?.(!!slot);},
      onClose:()=>{closeBench=null;draw();buttons.get(item)?.focus({preventScroll:true});}});
  }
  // 插板 / 头盔附件: 装上 (拖过来)、拆下 (详情窗里点那一件)
  function fitGear(root,part,socket=null) {
    const fit=workshop.gearFit(root,part,socket), at=fit?.socket;
    if (!at || !workshop.owned(part)?.grid) return toast('这里装不上');
    if (fit.why) return toast(fit.why);
    const old=at.child; if (!workshop.change(root,at,part)) return toast(old?'换下来的「'+(ITEMS[old.id].short||'')+'」没有地方放':'装不上，请检查这件东西是不是锁住了');
    itemSound(part,'use');changed(Object.values(loadout.slots).includes(root),part);toast('已装上 '+(ITEMS[part.id].short||ITEMS[part.id].name).trim()+(gearSlotName(at.name)?'（'+gearSlotName(at.name)+'）':''));
  }
  // 弹匣 / 配件拖到枪上 (attach.js): 这件东西现在在哪、能不能动。自己的和仓库里的走 workshop; 正开着的箱子 / 尸体里搜出来的也行
  function seat(src) {
    const {item,grid,slot}=src||{}; if (!item || busy(item) || loader?.mag===item) return null;
    return external(grid) && !stash ? grid.canMove(item) ? {item,grid} : null : workshop.owned(item);
  }
  function modFit(to,src) { const host=seat(to), from=seat(src); return host && from?.grid ? partFit(workshop,host,from.grid,src.item) : null; }
  function fitMod(to,src) {
    const host=seat(to), from=seat(src); if (!host || !from?.grid) return stale(src);
    const r=attachPart(workshop,host,from.grid,src.item), nick=it=>(ITEMS[it.id].short||ITEMS[it.id].name).trim(); if (!r.ok) return toast(r.why);
    itemSound(src.item,'use');changed(Object.values(loadout.slots).includes(host.item),src.item);toast('已把「'+nick(src.item)+'」装到「'+nick(host.item)+'」上');
  }
  function gearOwner(part) { for (const row of workshop.rows()) if (ITEMS[row.item.id].gear) for (const s of sockets(row.item)) if (s.child===part) return {root:row.item,socket:s}; return null; }
  function partActions(part) {
    const at=gearOwner(part); if (!at || !workshop.owned(at.root)) return [];
    return [{id:'detach',label:'拆下',leave:true,run:()=>{
      const now=gearOwner(part); if (!now) return toast('物品已变动'); const why=workshop.blocked(now.socket); if (why) return toast(why);
      if (!workshop.change(now.root,now.socket)) return toast('空间不足，'+(ITEMS[part.id].short||'').trim()+' 仍在原处');
      itemSound(part,'pickup');changed(Object.values(loadout.slots).includes(now.root),part);toast('已拆下 '+(ITEMS[part.id].short||ITEMS[part.id].name).trim());
    }}];
  }
  // ---------- 详情窗 (itemInfo.js) ----------
  const roots=()=>[...(corpse?corpse.sources():other?[other]:[]),...(stash?[other.table]:[])].filter(Boolean);
  const inside=(top,item)=>top===item || Object.values(top.mods||{}).some(m=>inside(m,item));
  function* everything() {
    for (const row of loadout.walk()) yield row.item;
    for (const g of roots()) for (const row of walkGrid(g)) if (!g.hidden(row.item)) yield row.item;
  }
  // 窗口里的按钮 = 这件东西现在的操作菜单：借 details() 排一遍再放回原来的选中
  function choices(item) {
    const src=buttons.get(item)?.src; if (!src || busy(item)) return [];
    const keep=[selected,confirmed], list=[]; selected={...src,quiet:true}; confirmed=false; details();
    for (const b of actions.querySelectorAll('button')) if (b.dataset.cmd!=='inspect') list.push({id:b.dataset.cmd,label:b.textContent,red:b.classList.contains('red'),off:b.disabled,
      leave:['split','split-here','drop','open-box','show-contents','workbench','use','unpack','unseal'].includes(b.dataset.cmd),run:()=>{
        const now=buttons.get(item)?.src; if (!now) return;
        selected={...now,menu:true}; confirmed=false; details(); actions.querySelector('[data-cmd="'+b.dataset.cmd+'"]')?.click();
      }});
    [selected,confirmed]=keep; details(); return list;
  }
  function inspect(item) {
    if (!item || covered(buttons.get(item)?.src?.grid)) return;
    openItemInfo(item,{picture,actions:choices,partActions,fitSlot:it=>{const src=buttons.get(it)?.src; if (!src || !workshop.owned(it)) return toast('这件东西现在不能拆装'); closeItemInfo();bench(it,src.slot);},owned:()=>[...everything()],alive:it=>[...everything()].some(top=>inside(top,it))});
  }
  function clearSelection() {
    selected=null; confirmed=false; details();
  }
  function pick(item,grid,slot,ev) {
    const now=performance.now(), mouse=pointer==='mouse';
    if (now-dragEnded<450) return;
    if (loader?.mag===item) return loader.stop();   // 正在压 / 退的弹匣: 点一下就停
    if (desk && grid===other && desk.marking) return desk.applyMark(item);
    if (desk && grid?.entry(item)?.pinLock!=='lock') {
      if (ev.shiftKey && grid && grid!==other.table) {
        if (!grid.transfer(item,other.table)) return toast('整理台空间不足');
        if (!desk.open) desk.showTable(); else changed();
        return;
      }
    }
    if (other && (ev.ctrlKey || ev.metaKey) && !busy(item) && grid?.entry(item)?.pinLock!=='lock') {selected={item,grid,slot};confirmed=false;return transfer();}
    if (ev.altKey && !slot && loadout.slotFor(item) && !busy(item) && !grid?.sealed && grid?.entry(item)?.pinLock!=='lock') {selected={item,grid,slot};confirmed=false;return equip();}   // Alt 点：穿上
    // 两次必须是同一物品实例，且没有经过滚动、拖动或数量确认等其它操作。
    const twice=selected?.item===item && now-selected.tappedAt<=360 && !confirmed;
    if (twice && mouse) {
      selected.tappedAt=-Infinity;
      if (ITEMS[item.id].gw && !slot && !grid?.worn && !covered(grid) && bins.item!==item) return bins.show(item);
      clearSelection(); return inspect(item);   // 菜单收起，别压着旁边的东西
    }
    if (twice && other &&
        !covered() && !busy(item) && !confirmed) {
      selected.tappedAt=-Infinity;
      return transfer();
    }
    // 鼠标左键只选中，菜单要右键才出 (离线端)；触屏和键盘没有右键，点一下就出
    selected={item,grid,slot,tappedAt:now,menu:!mouse || !ev.detail};
    confirmed=false; details();
  }
  // 拆分 / 按量：离线端的拆分窗 (splitDialog.js)。从 1 到全部，先给一半；选了全部 = 整堆搬过去
  const alive=(item,grid)=>!closed && !!grid?.entry(item) && !busy(item);
  async function askSplit(item,grid,local=false) {
    const target=local?grid:targetFor(grid), a=buttons.get(item)?.getBoundingClientRect(), same=target===grid;
    const label=same?'拆分':grid===bins.grid?'取出':stash?(target===other?'入库':target===other.table?'暂存':'携带'):external(grid)?'拿取':'存放';
    clearSelection();
    const n=await askAmount({title:label,max:item.count,at:a && {x:a.right+20,y:a.bottom+20}});
    if (!n || !alive(item,grid) || same && n===item.count) return;
    if (!(n===item.count ? grid.transfer(item,target) : grid.split(item,n,target))) return toast(same?'该容器没有空格，请先腾出一格':'目标空间不足，数量未变');
    itemSound(item,'drop');changed();
  }
  // 战局里源和目标都可能在拖动或输入数量期间被占用。
  // 换走整包也会换走里面正在用的药、正在压退弹的弹匣和指定弹堆。
  // 仅检查当前物品树；搜索不锁包，换走时由 halt 暂停并保留进度。
  function inUse(it) {
    return !!it && (busy(it) || loader?.mag===it || loader?.job?.only?.item===it || checking===it ||
      (!stash && !!it.contents?.items.some(({item})=>inUse(item))));
  }
  const canCutTo=src=>!inUse(src.item) && src.grid?.canMove(src.item);
  // Ctrl 拖一堆东西松手 (触屏：拖着的时候另一指点一下)：问要多少，再放到松手的格子、并进那一堆或装进那个箱子
  async function dropSplit(target,{item,grid},rot,at) {
    const over=target.kind==='item' ? target.node.src : null;
    if (over && !canCutTo(over)) return stale(over);
    const inside=over && ITEMS[over.item.id].gw ? containerGrid(over.item) : null;
    const merge=over && !inside && sameStack(item,over.item), max=merge ? Math.min(item.count,ITEMS[item.id].stack-over.item.count) : item.count;
    if (over && !inside && !merge) return toast('拆出来的要放在空格或同类物品上');
    if (target.kind==='board' && target.left===undefined) return dropOn(target,{item,grid},rot);
    if (max<1) return toast('这一堆已经满了');
    if (target.kind==='board' && !target.g.fits(target.g.occupied(),target.left,target.top,target.w,target.h)) return toast('拆出来的要放在空格上');
    const n=await askAmount({title:'拆分',max,at}); if (!n || !alive(item,grid)) return;
    if (!grid.canMove(item) || inUse(item)) return stale({item});
    if (over && !canCutTo(over)) return stale(over);
    if (n===item.count) return dropOn(target,{item,grid},rot);
    if (!(merge ? pourStack(grid,item,over.item,n) : inside ? grid.split(item,n,inside) : grid.splitTo(item,n,target.g,target.left,target.top,rot))) return toast('这里放不下');
    itemSound(item,'drop');changed(false,item);
  }
  function details() {
    paintDetails();
    if (!selected || confirmed) return;
    const b=button('inspect','详情',()=>inspect(selected?.item)), drop=actions.querySelector('[data-cmd=drop]');
    if (pointer==='mouse') actions.prepend(b);   // 离线端右键菜单第一项；触屏放后面，常用的几项位置不动
    else if (drop) drop.before(b); else actions.append(b);
    const it=selected.item, w=button('wish',wishLabel(it.id),()=>{toast(toggleWish(it.id)?'已添加到愿望单':'已从愿望单中移除');draw();}); b.after(w);   // 愿望单 (wishlist.js)
  }
  info.onclick=()=>{if (selected && !confirmed) inspect(selected.item);};
  function paintDetails() {
    if (!selected?.quiet) queueMicrotask(()=>pcLayout?.menu?.());   // 战局 PC 布局：操作菜单贴到选中物品旁 (pcRaidLayout.js)
    raidTabs?.light(selected?.item);
    info.replaceChildren(); actions.replaceChildren();
    for (const [it,b] of buttons) b.setAttribute('aria-pressed',String(it===selected?.item));
    // 选中弹匣 (或装着弹匣的枪): 能装进去的子弹、装着这种子弹的弹药箱 / 收纳箱亮起来 (用户 2026-12-22)
    const mag=selected?.item && magCapacity(selected.item) ? selected.item : null;
    for (const [it,b] of buttons) b.classList.toggle('ammo-fit',!!mag && it!==mag && (fits(mag,ITEMS[it.id]) || !!it.contents?.items && !unsearched(it.contents) && [...walkGrid(it.contents)].some(r=>fits(mag,ITEMS[r.item.id]))));
    shell.classList.toggle('placing',!!selected?.grid && selected.grid.canMove(selected.item) && pointer!=='mouse' && !confirmed && !busy(selected.item));
    selection.hidden=!selected || !selected.menu && !selected.quiet && !confirmed;
    header.classList.toggle('choosing',!!selected);
    header.classList.toggle('confirming',confirmed);
    if (!selected) return;
    const {item,grid,slot}=selected, d=ITEMS[item.id], inbound=external(grid);
    const detail=labels[d.cat]+' · '+describe(item).slice(d.name.length).trim().replace(/^·\s*/, '');
    info.append(text('strong','',d.name),text('span','',detail));
    if (busy(item)) { actions.append(text('span','kit-busy','使用中')); return; }
    if (loader?.mag===item) { actions.append(text('span','kit-busy',loader.job.kind==='load'?'正在装弹…':'正在退弹…'),button('stop-load','停止',()=>loader.stop(),'prime')); return; }
    if (checking===item) { actions.append(text('span','kit-busy','正在检查弹匣…')); return; }
    if (grid?.sealed) {
      info.lastChild.textContent='外层容器已锁定 · 只读';
      if (d.gw) actions.append(button('open-box','查看',()=>bins.show(item)));
      return;
    }
    if (desk && grid===other && grid.entry(item)?.pinLock==='lock') {
      if (item.contents?.items.length) actions.append(button('open-box','查看',()=>bins.show(item)));
      info.lastChild.textContent='已锁定 · 先解锁才能操作';
      actions.append(button('unlock','解锁',()=>{other.setPinLock(item,'lock'); changed();},'prime'));
      return;
    }
    if (confirmed) {
      const n=known(item)?.items.length;
      info.firstChild.textContent=(stash?'永久删除 ':'丢在地上 ')+d.name+'？';
      if (n || unsearched(item.contents)) info.lastChild.textContent=n?'连同里面的 '+n+' 件':'连同没搜过的内容';   // 长名字会截断，写在第二行
      actions.append(button('cancel','取消',()=>{confirmed=false;details();}),button('confirm','确认丢弃',discard,'red')); return;
    }
    const inside=grid && grid===bins.grid;
    if (d.gw) {
      info.lastChild.textContent=unsearched(item.contents) ? capacity(d)+' 格 · 没搜完' :
        (item.contents?.used || 0)+' / '+(item.contents?.capacity || capacity(d))+' 格 · '+(item.contents?.items.length||0)+' 件';
      // 穿在身上的包（自己的、对方的）内容就在下面那一行，直接开始搜并滚过去
      if ((slot || grid?.worn) && unsearched(item.contents)) actions.append(button('show-contents','搜索',()=>{
        const g=item.contents; clearSelection();
        controls.get(g)?.row.closest('.kit-sect')?.scrollIntoView({block:'nearest'});
        if (activeGrid!==g) toggleSearch(g);
      }));
      // 清空: 里面的东西全放回仓库 (用户 2026-12-22)。身上穿的和仓库里的都行, 放不下的留在里面
      if (stash && item.contents?.items.length && !item.contents.sealed && !unsearched(item.contents)) actions.append(button('empty','清空',()=>emptyBack(item.contents,!!slot,item)));
      if (!slot && !grid?.worn) actions.append(button('open-box',item===bins.item?'收起':'打开',()=>bins.show(item===bins.item?null:item),'prime'));
    }
    if (bins.grid && !inside && grid && !bins.grid.sealed && !encloses(item,bins.grid)) {
      const put=button('put-in-box','装入',()=>{
        if (!grid.transfer(item,bins.grid)) return toast('物品类型不符或容器空间不足');
        changed();
      },'prime');
      put.disabled=!bins.grid.canAdd(item);actions.append(put);
    }
    if (other || inside) {
      const dest=targetFor(grid);
      const move=button('transfer',inside?'取出':stash?(dest===other?'入库':dest===other.table?'暂存':'携带'):(inbound?'拿取':'存放'),transfer,d.gw?'':'prime');
      move.disabled=!!covered(); actions.append(move);
      if (inside && stash && dest!==other) actions.append(button('to-stash','入库',()=>{
        if (!grid.transfer(item,other)) return toast('仓库空间不足');
        changed();
      }));
    }
    if (slot && !other) actions.append(button('unequip','卸下',()=>{
      if (loadout.unequip(slot)) changed(true); else toast('随身空间不足，请先腾出空间');
    },'prime'));
    if (!slot && loadout.slotFor(item)) actions.append(button('equip','装备',()=>equip(),other?'':'prime'));
    // 箱子、尸体、地上的包里的药和吃喝不用先拿到身上 (离线端 0x3852cc0 / 0x20eba20 只查能不能动这件东西, 不查在不在自己身上)
    if (onUse && (d.cat==='med' || d.cat==='food' || !inbound && d.flare)) actions.append(button('use','使用',()=>{
      if (onUse(item)===false) return;
      if (raidTabs?.active==='health') {clearSelection();draw();} else finish();   // 健康页里留在原处看治疗
    },inbound?'':'prime'));
    if (grid && d.stack && item.count>1) {
      const split=button('split',other?'按量':'拆分',()=>askSplit(item,grid));
      split.disabled=!!covered(); actions.append(split);
      if (stash) actions.append(button('split-here','拆分',()=>askSplit(item,grid,true)));
    }
    if (stash && grid===other && hasRewardBox(item)) actions.append(button('unseal','开启礼包',()=>{
      const n=openRewardBox(workshop,item);
      if (!n) return toast('物品不可用或仓库空间不足，礼包已保留');
      itemSound(item,'pickup'); clearSelection(); changed(); toast('礼包已开启，'+n+' 件物品已入库');
    },'prime'));
    // 弹药包：离线端右键「卸除弹药」，弹拿出来、盒子没了
    const lootAmmo=!stash && inbound && lootAmmoAccess(workshop,other,grid,item);
    if (packOf(item) && (lootAmmo || workshop.owned(item))) actions.append(button('unpack','卸除弹药',()=>{
      const n=unpack(workshop,item,lootAmmo?other:null,grid), type=ITEMS[packOf(item)[0]].type; if (!n) return toast('空间不足，弹药包没有拆开');
      ammoSound(type,'drop',n);clearSelection();changed();toast('已取出 '+n+' 发');
    },'prime'));
    // 修理 (离线端仓库右键菜单也有): 枪打多了掉耐久, 低于 93% 就会卡壳
    const fix=stash && (d.gear || item.dur<d.dur) ? repairItem?.(item) : null;
    if (fix) actions.append(button('repair','修理 ₽'+fmt(fix.total),()=>{
      const r=repairItem(item,true); if (!r?.ok) return toast(r?.error||'无法维修');
      balance=r.money;changed();toast(r.dealer+'修好了「'+(d.short||d.name).trim()+'」，花费 ₽'+fmt(r.total));
    }));
    if (lootAmmo && (d.build || d.cat==='magazine')) {
      if (removableMag(item)) actions.append(button('detach-mag','卸除弹匣',()=>dropMag(item,null,grid)));
      else if (item.loaded && feed(item)?.rounds) actions.append(button('unload','退弹',()=>startLoad('unload',item,{source:grid})));
    }
    if (magCheck() && (d.cat==='weapon' || d.cat==='magazine') && magCapacity(item) && workshop.owned(item) && !checking) actions.append(button('check-mag','检查弹匣',()=>checkMag(item)));
    if ((d.build || d.piece || d.gear) && workshop.owned(item)) {
      if (d.gear) actions.append(button('workbench','拆装',()=>bench(item,slot)));   // 插板、头盔附件
      else if (d.build || d.mounts) actions.prepend(button('workbench',d.build?'改枪':'拆装',()=>bench(item,slot),'prime'));
      if (d.build && removableMag(item)) actions.append(button('detach-mag','卸除弹匣',()=>dropMag(item,slot)));
      if (stash && hasChamber(item)) {
        const change=(out,key)=>{
          if (!(out ? workshop.unchamber(item) : workshop.charge(item,key))) return toast(out ? '空间不足，膛内弹仍保留' : '没有可用的弹药');
          ammoSound(ammoType(item),out?'drop':'use',1);onChange?.(false);draw();toast(out?'已取出膛内弹':'已上膛');
        };
        if (chamberRound(item)) actions.append(button('unchamber','取出膛内弹',()=>change(true)));
        else if (item.loaded) actions.append(button('chamber','从弹匣上膛',()=>change(false)));
        else for (const [key] of ammoKinds(item,true)) actions.append(button('chamber-'+key,'单发上膛 · '+(ITEMS[key].short||ITEMS[key].name),()=>change(false,key)));
      }
      // 战局里枪上可拆的弹匣要先卸下来; 固定弹仓的枪穿在身上按换弹键装, 放在包里的可以在这里装
      if (d.cat==='magazine' || d.build && (stash || !slot && magCapacity(item) && !removableMag(item))) {
        const kinds=magCapacity(item)>(item.loaded||0) ? ammoKinds(item) : [];
        if (kinds.length>1) for (const [key,n] of kinds) { const a=ITEMS[key]; actions.append(button('fill-'+key,'装 '+(a.short||a.name).trim()+'（'+calibre(a)+'，'+n+' 发）',()=>loadKind(item,key))); }
        else if (kinds.length) { const [key,n]=kinds[0], a=ITEMS[key]; actions.append(button('load','装填 '+(a.short||a.name).trim()+'（'+n+' 发）',()=>loadKind(item,key))); }
        else actions.append(button('load','装填',fillMag));
        if (item.loaded) actions.append(button('unload','退弹',()=>{
          if (loader) return startLoad('unload',item);
          const type=ammoType(item), n=workshop.unload(item);
          if (!n) return toast('空间不足，弹药仍保留在原处');
          ammoSound(type,'drop',n);onChange?.(false);draw();toast('已取出 '+n+' 发');
        }));
      }
    }
    if (grid && !grid.worn && !square(item)) actions.append(button('rotate','旋转',()=>{
      if (!grid.rotate(item)) return toast('空间不足，无法旋转');
      itemSound(item,'drop');onChange?.(false); draw();
    }));
    if (stash ? inbound && canDiscard(item) : !inbound) actions.append(button('drop','丢弃',discard,'red'));
  }
  function card(it,grid,slot,rot=false) {
    const d=ITEMS[it.id], pos=slot || grid?.worn;
    const b=button('pick','',ev=>pick(it,grid,slot,ev),pos?'kit-slot':'kit-item');
    buttons.set(it,b); b.src={item:it,grid,slot}; b.dataset.id=it.id; b.dataset.cat=d.cat;
    b.setAttribute('aria-label',(grid?.worn?'敌方 ':'')+(pos?slots[pos]+' ':'')+describe(it));
    if (slot) b.dataset.slot=slot;
    if (d.gw && !slot && !grid?.worn) {
      b.dataset.container='true'; b.classList.toggle('box-open',bins.item===it);
      if (known(it)?.items.length) b.classList.add('packed');
    }
    if (stash && grid===other) {
      const mark=grid.entry(it)?.pinLock;
      if (mark) {
        b.dataset.mark=mark;
        b.setAttribute('aria-label',(mark==='lock'?'已锁定 ':'已固定 ')+describe(it));
        b.append(text('i','stash-badge',mark==='lock'?'锁':'固'));
      }
    }
    b.style.setProperty('--tint',itemTint(d));
    b.append(picture(d,rot,it),text('span','kit-name',(d.short||d.name).trim()));
    const a=amount(it); if (a) b.append(text('b',a.length>6 && sizeOf(it)[rot ? 1 : 0]===1 ? 'tight' : '',a));   // 211/300 在一格宽的格子里缩小一点, 不截断
    b.append(...cornerMarks(it,d,!!a,stash));
    if (isWished(it.id)) {b.classList.add('wished');b.append(text('i','wish-mark',''));}
    if (loader?.mag===it) loadRing(b).style.setProperty('--p',(loader.progress*100).toFixed(1)+'%');
    return b;
  }
  // 空槽：原版斜纹底 + 灰色剪影。slot 为空表示只是摆样子的槽位 (臂带、狗牌还没有物品)。
  function emptySlot(slot,pos=slot) {
    const e=el('div','kit-slot empty'); if (slot) e.dataset.slot=slot; else e.classList.add('deco');
    e.append(silhouette(pos==='back' || pos==='secondary' ? 'primary' : pos)); return e;
  }
  function slotView(slot,cls='',enemy=null) {
    const from=enemy?.worn[slot];
    const it=from ? from.item : loadout.slots[slot];
    const node=it ? card(it,from||null,from?null:slot) : emptySlot(from?null:slot,slot);
    if (from) node.dataset.enemySlot=slot;
    if (cls) node.classList.add(cls);
    return node;
  }
  function labelBar(title,hint) {
    const row=el('div','kit-label'); row.append(text('span','',title));
    if (hint) row.append(text('small','',hint)); return row;
  }
  function drawGrid(g,kind) {
    const wrap=el('div','kit-grid'); wrap.dataset.grid=kind;
    const board=el('div','kit-board'); board.grid=g;
    board.style.setProperty('--cols',g.w); board.style.setProperty('--rows',g.h);
    if (g.parts) {
      board.classList.add('parted');
      for (const [x,y,w,h] of g.parts) { const part=el('i','kit-part'); if (g.single) part.append(silhouette('special')); part.style.gridArea=(y+1)+' / '+(x+1)+' / span '+h+' / span '+w; board.append(part); }
    }
    for (const entry of g.items) {
      const [w,h]=g.dims(entry);
      let b;
      if (g.hidden(entry.item)) {
        b=el('div','kit-item unknown'); b.setAttribute('role','img');
        b.setAttribute('aria-label','未搜索'); b.append(el('i','scan-loader'));
        concealed.set(entry.item,b);
      } else b=card(entry.item,g,null,entry.rot);
      b.style.gridArea=(entry.y+1)+' / '+(entry.x+1)+' / span '+h+' / span '+w;
      b.classList.toggle('single',w===1 && h===1);
      board.append(b);
    }
    board.onclick=ev=>{
      if (ev.target.closest('.kit-item') || !selected?.grid || busy(selected.item) || confirmed) return;
      if (pointer==='mouse') return clearSelection();   // 点物品再点空格 = 挪过去，只给手指用；鼠标拖就行，离线端点空格什么都不做
      if (!selected.grid.canMove(selected.item)) return toast('物品已锁定');
      const rect=board.getBoundingClientRect();
      const x=Math.floor((ev.clientX-rect.left)*g.w/rect.width), y=Math.floor((ev.clientY-rect.top)*g.h/rect.height);
      const {item,grid}=selected;
      if (g.place(item,grid,x,y)) {itemSound(item,'drop');changed(false,item);} else toast('这里放不下');
    };
    wrap.append(board);
    return wrap;
  }
  function section(name,title,hint,...parts) {
    const s=el('section','kit-sect'); s.dataset.sect=name;
    const row=el('div','kit-row'), head=labelBar(title,hint); row.append(...parts.filter(Boolean));
    if (stash && MENU_POS.includes(name)) {head.dataset.slotMenu=name;head.tabIndex=0;head.setAttribute('role','button');head.setAttribute('aria-label',title+'：看仓库里能用的');head.setAttribute('aria-expanded','false');}
    s.append(head,row); return s;
  }
  // 一行容器：装备图 + 格子。没搜完的包多一条搜索按钮和「尚未搜索」遮罩——原版自己这一栏的 Slot Template 也带 SearchPanel / Unsearched Panel。
  function bagRow(id,title,tile,g,always=false) {
    if (!g || !(always || unsearched(g))) return section(id,title,'',tile,g && drawGrid(g,id));
    const s=section(id,title,'',tile), view=searchView(g), heading=el('div','kit-container-head');
    heading.append(s.firstChild,view.row); s.prepend(heading);
    view.board=drawGrid(g,id); s.lastChild.append(view.cover,view.board);
    return s;
  }
  // 打开的包（左侧容器栏）
  function drawBox(g) {
    if (!unsearched(g)) return drawGrid(g,'inside');
    const box=el('div','kit-box-search'), view=searchView(g);
    view.board=drawGrid(g,'inside'); box.append(view.row,view.cover,view.board);
    return box;
  }
  // Gear Panel Template：左右同一套槽位。右栏永远以外部来源读写，不绑定本人的 data-slot。
  function gearPanel(enemy=null) {
    const panel=el('div','kit-gear');
    const slotAt=pos=>pos==='back' ? 'secondary' : slots[pos] ? pos : null;
    const slotBox=([pos,name,cls=''])=>{
      const box=el('div','kit-slotbox '+cls); box.dataset.pos=pos;
      const slot=slotAt(pos), node=slot ? slotView(slot,'',enemy) : emptySlot(null,pos);
      if (!slot && enemy?.appearance[pos]) {
        node.classList.add('worn-look');
        node.append(text('span','kit-name','已穿戴'));
        node.setAttribute('aria-label',name+'（外观）');
      }
      box.append(labelBar(name),node); return box;
    };
    for (const entry of GEAR) {
      if (!Array.isArray(entry[0])) { panel.append(slotBox(entry)); continue; }
      const stack=el('div','kit-slotcol');
      if (!enemy) for (const part of entry) stack.append(slotBox(part));
      panel.append(stack);
    }
    return panel;
  }
  function drawCorpse() {
    const bags=el('div','kit-pack');
    const addSection=(kind,title,g,tile)=>bags.append(bagRow('enemy-'+kind,title,tile,g,true));
    addSection('rig',titles.rig,corpse.worn.rig.contents,slotView('rig','kit-tile',corpse));
    addSection('pockets','口袋',corpse.pockets);
    addSection('backpack',titles.backpack,corpse.worn.backpack.contents,slotView('backpack','kit-tile',corpse));
    if (corpse.extra) addSection('extra',corpse.extra.name,corpse.extra);
    remote.body.replaceChildren(gearPanel(corpse),bags);
  }
  // 每次重绘读一次可用金额，仓库顶栏和底栏用同一份；没有玩家账户的预览仍用仓库实物。
  let wallet;
  function readWallet() {
    const c=cashBalance?.();
    if (!c) return {rouble:balance,rows:other.cash(),detail:''};
    const rows=[['rouble','₽'],['euro','€'],['dollar','$']].map(([id,symbol])=>({id,symbol,count:c[id]}));
    const detail='可用余额 ₽'+fmt(c.rouble)+'（含随身 ₽'+fmt(c.carried)+(c.pending?'、待入库 ₽'+fmt(c.pending):'')+'）';
    return {rouble:c.rouble,rows,detail};
  }
  // 顶栏上的容量、价值、血水能量
  function paintHead() {
    const grids=loadout.grids(), used=grids.reduce((n,g)=>n+usedCells(g),0), max=grids.reduce((n,g)=>n+g.capacity,0);
    if (stash) wallet=readWallet();
    const worth=stash?wallet.rouble:loadout.allItems().reduce((n,it)=>n+itemValue(it),0);
    stats.replaceChildren(stat('pockets',text('b','',used+'/'+max),'cap'),text('b','kit-money','₽ '+fmt(worth)));
    stats.children[0].append(meter(used,max));
    if (stash) {
      stats.children[1].textContent='可用余额 ₽'+fmt(worth);
      stats.children[1].title=wallet.detail;
      const cash=el('span','stash-cash');cash.append('现金');
      for (const {id,symbol,count} of wallet.rows) {
        const tag=text('b','',symbol+fmt(count)); tag.dataset.cash=id;cash.append(tag);
      }
      stats.append(cash);
    }
    const s=status?.();
    if (s) stats.append(stat('health',text('b','',Math.round(s.hp)+'/'+Math.round(s.max)),'hp'),
      stat('water',text('b','',Math.round(s.hyd)),s.hyd<25?'low':''),stat('energy',text('b','',Math.round(s.energy)),s.energy<25?'low':''));
  }
  // 整页的页签 (地图 / 任务 / 总览…) 盖着时格子一个都看不见, 不画; 切回装备 / 健康页时 raidTabs.go 会叫一次 draw
  const covering=()=>!stash && !!pcLayout && !!raidTabs?.paged;
  function draw() {
    if (covering()) {paintHead(); details(); return;}
    startDraw();
    const panes=[gear,pack,remote,tablePane].filter(Boolean);
    const before=drawn?panes.map(p=>[p.body.scrollTop,p.body.scrollLeft]):null; drawn=true;   // 第一次画没有滚动位置要留, 不去读 (读一次就要排一遍版)
    gear.body.replaceChildren(gearPanel());
    paintPack(); paintRest();
    before?.forEach(([top,left],i)=>{const {body}=panes[i];body.scrollTop=top;body.scrollLeft=left;});
  }
  function startDraw() {
    buttons.clear(); concealed.clear(); controls.clear();
    if (simple) controls.set(other,simple);
    paintHead();
  }
  function paintPack() {
    // 中栏：容器装备图 + 它的格子
    const tile=slot=>slotView(slot,'kit-tile');
    const deco=el('div','kit-tile kit-deco');
    // 安全箱: 最高档版本 (edition.js) 自带的 Gamma, 图由 tools/export_secure_icon.* 用离线端模型画。仓库里点它 = 清空
    if (loadout.secure) {
      const pic=el('span','kit-pic'), img=new Image(); img.src=new URL('../assets/frontend/eft/search/secure_gamma_tue.png',import.meta.url).href; img.alt=''; img.draggable=false; pic.append(img);
      deco.classList.add('has-box'); deco.append(pic,text('b','kit-name','Gamma安全箱')); deco.title='Gamma 安全箱 3×3，死亡不掉落';
      if (stash && loadout.secure.items.length) { deco.dataset.cmd='empty-secure'; deco.onclick=async()=>{ if (await askConfirm('把安全箱里的 '+loadout.secure.items.length+' 件放回仓库？') && !closed) emptyBack(loadout.secure); }; }
    } else deco.append(silhouette('secure'));
    const pockets=el('div','kit-pockets');
    pockets.append(...[section('pockets','口袋','',drawGrid(loadout.pockets,'pockets')),
      loadout.special && section('special','特殊装备栏','',drawGrid(loadout.special,'special'))].filter(Boolean));
    const packView=el('div','kit-pack');
    packView.append(...[
      bagRow('rig',titles.rig,tile('rig'),loadout.rigGrid),
      pockets,
      bagRow('backpack',titles.backpack,tile('backpack'),loadout.bpGrid),
      loadout.secure && section('secure','安全箱栏','',deco,drawGrid(loadout.secure,'secure'))].filter(Boolean));
    pack.body.replaceChildren(packView);
  }
  function paintRest(part) {
    bins.render(drawBox);
    if (corpse) drawCorpse();
    else if (other) {
      const board=drawGrid(other,'other');
      if (stash) {
        remote.body.replaceChildren(board);
        desk.render(drawGrid);
      } else {
        board.classList.add('kit-loot-grid');
        remote.body.replaceChildren(simple.cover,filters,board);
      }
      if (!other.items.length) board.append(text('div','kit-empty',stash?'仓库为空':'已搜空'));
    }
    refreshItemInfo();
    if (activeGrid && !controls.has(activeGrid)) {activeGrid=null; cancelAnimationFrame(frame);}
    paintSearch();
    details(); if(pcLayout)pcLayout.draw(part);else fit();   // 各布局的 draw 自己会排, 这里再排一次就是白排
    if(stash&&pcLayout){loading.hidden=true;loadingBack.hidden=true;shell.dataset.pcReady='true';shell.setAttribute('aria-busy','false');}
  }

  // ---------- 栏位标题点开的「可用」窗 (slotMenu.js) ----------
  function showSlotMenu(header) {
    const again=slotMenu?.header===header; slotMenu?.close(); if (again || !stash || closed || closeBench) return;
    const pos=header.dataset.slotMenu, slot=slotOf(pos); cancelDrag(); clearSelection();
    slotMenu=openSlotMenu({root,header,slot,title:titles[pos]||header.textContent.trim(),loadout,stash:other,picture,amount,onClose:()=>{slotMenu=null;},onPick:row=>{
      if (busy(loadout.slots[slot]) || busy(row.item)) {toast('物品正在使用'); return false;}
      const r=equipFromStash(loadout,other,slot,row); if (!r.ok) {toast(r.why); return false;}
      itemSound(row.item,'use'); toast('已换上「'+(ITEMS[row.item.id].short||ITEMS[row.item.id].name).trim()+'」'+(r.old?'，换下来的放回了仓库':'')); queueMicrotask(()=>changed(true,row.item,r.old)); return true;
    }});
  }
  if (stash) {
    shell.addEventListener('click',ev=>{
      if (performance.now()-dragEnded<450) return; const head=ev.target.closest('[data-slot-menu]'); if (head) return showSlotMenu(head);
      // 手指点空栏也开: 手机上标题条太小 (离线端只有标题条能点)
      const empty=pointer!=='mouse' && ev.target.closest('.kit-slot.empty'), h=empty && (empty.closest('.kit-slotbox') || empty.closest('.kit-sect'))?.querySelector('[data-slot-menu]'); if (h && !confirmed) showSlotMenu(h);
    });
    shell.addEventListener('keydown',ev=>{const head=(ev.key==='Enter' || ev.key===' ') && ev.target.closest?.('[data-slot-menu]'); if (head) {ev.preventDefault();showSlotMenu(head);}});
  }

  // ---------- 拖动 ----------
  // 触屏长按 260ms 起拖 (之前移动超过 10px 视为滚动)，鼠标移动 5px 起拖。目标：格子 (按手指所在分块贴齐)、装备槽。
  function cancelDrag() {
    if (!drag) return;
    clearTimeout(drag.timer); cancelAnimationFrame(drag.raf);
    window.removeEventListener('pointermove',move,true); window.removeEventListener('pointerup',up,true); window.removeEventListener('pointercancel',up,true);
    drag.ghost?.remove(); drag.rail?.remove(); mark(null); shell.classList.remove('dragging'); root.classList.remove('kit-drag');
    if (drag.started) dragEnded=performance.now();
    drag=null;
  }
  function size() {
    const [w,h]=sizeOf(drag.src.item); return drag.rot ? [h,w] : [w,h];
  }
  function startDrag() {
    if (!drag || closed || !sourceReady(drag.src)) return cancelDrag();
    const {item,grid}=drag.src, d=ITEMS[item.id];
    drag.started=true; drag.rot=grid ? !!grid.entry(item)?.rot : false;
    selected={item,grid,slot:drag.src.slot}; confirmed=false; details();
    drag.ghost=el('div','kit-ghost'); drag.ghost.dataset.cat=d.cat; drag.ghost.style.setProperty('--tint',itemTint(d)); (pcLayout?root:shell).append(drag.ghost);
    shell.classList.add('dragging'); root.classList.add('kit-drag'); navigator.vibrate?.(12); itemSound(item,'pickup');
    if (!drag.mouse && canDropHere(drag.src)) {
      drag.rail=text('div','kit-discard-rail','拖到这里丢弃');
      root.append(drag.rail);
    }
    paintGhost(); hover();
    const tick=()=>{ if (!drag?.started) return; autoscroll(); drag.raf=requestAnimationFrame(tick); };
    drag.raf=requestAnimationFrame(tick);
  }
  function paintGhost() {
    const d=ITEMS[drag.src.item.id], cell=(parseFloat(shell.style.getPropertyValue('--cell'))||40)*(pcLayout?.scale||1), [w,h]=size();
    drag.ghost.style.setProperty('--cell',cell+'px');drag.ghost.replaceChildren(picture(d,drag.rot,drag.src.item),...(drag.cut?[text('b','kit-cut','拆分')]:[]));
    Object.assign(drag.ghost.style,{width:w*cell+'px',height:h*cell+'px',left:drag.x-w*cell/2+'px',top:drag.y-h*cell/2+'px'});
  }
  function spin(touch=false) {
    const d=ITEMS[drag.src.item.id];
    if (touch && d.stack && drag.src.item.count>1 && square(drag.src.item)) {drag.cut=!drag.cut; navigator.vibrate?.(8); paintGhost(); return;}   // 成堆的都是 1×1，转了没用：另一指点一下 = 拆着放
    if (square(drag.src.item)) return; drag.rot=!drag.rot; paintGhost(); hover();
  }
  let pointer='mouse';   // 最近一次按下的是鼠标还是手指：双击的意思不一样
  let lastDown=null;
  function down(ev) {
    stopGlide(); lastDown=ev.pointerId;
    pointer=ev.pointerType||'mouse';
    if (selected && ev.target.closest('[data-cmd=pick]')?.src?.item!==selected.item) selected.tappedAt=-Infinity;
    if (drag?.started && ev.pointerId!==drag.id) { ev.preventDefault(); spin(true); return; }
    if (drag || ev.button>0 || closed) return;
    const node=ev.target.closest('.kit-item,.kit-slot:not(.empty)'), mouse=ev.pointerType==='mouse';
    const blocked=!node?.src || busy(node.src.item) || node.src.grid?.sealed || confirmed ||
      (desk && node.src.grid===other && (desk.marking || !other.canMove(node.src.item)));
    if (blocked) {
      // 卡片上是 touch-action:none (kit.css)，不能拖的卡片 (未搜索、使用中…) 也要能用手指滑动滚动列表
      if (node && !mouse && node.closest('.kit-scroll')) {
        drag={src:null,panOnly:true,node,id:ev.pointerId,x0:ev.clientX,y0:ev.clientY,x:ev.clientX,y:ev.clientY,mouse:false,started:false};
        window.addEventListener('pointermove',move,true); window.addEventListener('pointerup',up,true); window.addEventListener('pointercancel',up,true);
      }
      return;
    }
    drag={src:node.src,node,id:ev.pointerId,x0:ev.clientX,y0:ev.clientY,x:ev.clientX,y:ev.clientY,mouse,started:false};
    if (!drag.mouse) drag.timer=setTimeout(()=>{ if (drag && !drag.started) startDrag(); },260);
    window.addEventListener('pointermove',move,true); window.addEventListener('pointerup',up,true); window.addEventListener('pointercancel',up,true);
  }
  function move(ev) {
    if (!drag || ev.pointerId!==drag.id) return;
    if (drag.mouse && !ev.buttons) return cancelDrag();   // 拖着时切走窗口，松开那一下收不到：回来时鼠标没按着，就当没拖
    drag.x=ev.clientX; drag.y=ev.clientY;
    if (!drag.started) {
      const far=Math.hypot(drag.x-drag.x0,drag.y-drag.y0);
      if (drag.mouse && far>5) startDrag(); else if (!drag.mouse && (drag.pan || far>10) && !panBy()) cancelDrag();
      return;
    }
    ev.preventDefault(); paintGhost(); hover();
  }
  // 触屏：卡片上不交给浏览器滚动 (iOS WebKit 在 pan-y 下会中途接管手势、发 pointercancel 取消拖放)。
  // 长按 260ms 之前就滑动 = 滚动卡片所在的列表，由这里跟手滚动，松手后带一点惯性。
  function panBy() {
    if (!drag.pan) {
      drag.pan=drag.node?.closest('.kit-scroll'); if (!drag.pan) return false;
      clearTimeout(drag.timer); drag.px=drag.x0; drag.py=drag.y0; drag.vt=performance.now(); drag.vx=drag.vy=0;
    }
    const now=performance.now(), dt=Math.max(1,now-drag.vt), dx=drag.x-drag.px, dy=drag.y-drag.py;
    const k=pcLayout?.scale||1;   // PC 画布整体缩放：手指位移换回列表自身的像素
    drag.pan.scrollTop-=dy/k; drag.pan.scrollLeft-=dx/k;
    drag.vx=.75*drag.vx+.25*dx/dt; drag.vy=.75*drag.vy+.25*dy/dt; drag.px=drag.x; drag.py=drag.y; drag.vt=now;
    return true;
  }
  let glideFrame=0;
  function stopGlide() { cancelAnimationFrame(glideFrame); glideFrame=0; }
  function glide(node,vx,vy) {
    stopGlide();
    let last=performance.now(); const k=pcLayout?.scale||1; vx/=k; vy/=k;
    const step=t=>{
      const dt=Math.min(40,t-last); last=t; const k=Math.pow(.994,dt); vx*=k; vy*=k;
      if (closed || document.hidden || !node.isConnected || Math.abs(vx)+Math.abs(vy)<.03) { glideFrame=0; return; }
      node.scrollTop-=vy*dt; node.scrollLeft-=vx*dt; glideFrame=requestAnimationFrame(step);
    };
    glideFrame=requestAnimationFrame(step);
  }
  function up(ev) {
    if (!drag || ev.pointerId!==drag.id) return;
    lifted=performance.now();
    if (drag.pan || drag.panOnly) {
      const pan=drag.pan, vx=drag.vx||0, vy=drag.vy||0, fresh=performance.now()-(drag.vt||0)<80;
      cancelDrag(); if (pan && fresh && ev.type==='pointerup') glide(pan,vx,vy);
      return;
    }
    if (closed || !sourceReady(drag.src)) { const {started,src}=drag; cancelDrag(); if (started && !closed) stale(src); return; }
    // 长按后原地松手只是选中 (详情已显示)，不算一次放置
    const moved=Math.hypot(drag.x-drag.x0,drag.y-drag.y0)>8, rotated=drag.rot!==(drag.src.grid ? !!drag.src.grid.entry(drag.src.item)?.rot : false);
    const started=drag.started,src=drag.src,rot=drag.rot;
    const overRail=drag.rail && inRail(ev.clientX,ev.clientY);
    if (overRail || drag.armed) {
      const drop=ev.type==='pointerup' && moved && !drag.cut && drag.armed && overRail;
      cancelDrag();
      if (drop) discardNow(src);
      return;
    }
    const target=ev.type==='pointerup' && started && (moved || rotated) ? targetAt(drag.x,drag.y) : null;
    const cut=(drag.cut || ev.ctrlKey || ev.metaKey) && src.grid && src.item.count>1 && ITEMS[src.item.id].stack, at={x:drag.x,y:drag.y};   // Ctrl 拖 = 拆分 (离线端 0x26ed760 看左右 Ctrl)
    cancelDrag();
    if (target && cut && (target.kind==='board' || target.kind==='item')) dropSplit(target,src,rot,at);
    else if (target) dropOn(target,src,rot);
  }
  function autoscroll() {
    if (drag.armed) return;
    const node=document.elementFromPoint(drag.x,drag.y)?.closest('.kit-scroll'); if (!node) return;
    const r=node.getBoundingClientRect(), edge=Math.min(36,r.height/5);
    const v=drag.y<r.top+edge ? -(r.top+edge-drag.y) : drag.y>r.bottom-edge ? drag.y-(r.bottom-edge) : 0;
    if (v) { node.scrollTop+=v*.35; hover(); }
  }
  // 穿戴栏互拖不分方向：指定自己的栏和对方的栏，不能代收进背包。
  function wornTarget(node,slot,dest) {
    const mine=loadout.slots[slot], other=dest.item;
    if (!mine || !other || (drag.src.slot ? mine : other)!==drag.src.item) return {kind:'worn',node,ok:false,why:'装备已变动'};
    // 拖入的整包已在 targetAt 入口检查，悬停时不重复遍历两棵物品树。
    const why=inUse(drag.src.slot ? other : mine) ? '装备正在使用' :
      !alike(other,slot) || !dest.takes(mine) ? '这两件装备不能互换栏位' :
      !dest.canMove(other) ? '对方装备已锁定' :
      (clash(loadout.slots,slot,other) || dest.clash(mine))?.why;
    return {kind:'worn',node,slot,dest,mine,other,ok:!why && loadout.equip(other,dest,slot,true),why:why || '这两件装备不能原位互换'};
  }
  // 手指所在格决定分块，物品以手指为中心贴齐到分块内。
  function targetAt(x,y) {
    const node=document.elementFromPoint(x,y);
    const hole=node?.closest('.iw-slot')?.gearSlot;   // 详情窗里的插板槽 / 附件槽
    if (hole && workshop.owned(drag.src.item)?.grid) {
      const s=Array.from(sockets(hole.root)).find(q=>q.owner===hole.owner && q.name===hole.name), item=drag.src.item, ok=!!s && !!workshop.owned(hole.root), fit=ok && workshop.gearFit(hole.root,item,s), why=fit ? fit.why : '这个槽装不了它'; return {kind:'fit',node:node.closest('.iw-slot'),root:hole.root,socket:s,ok:ok && !why,why};
    }
    if (!node || !shell.contains(node)) return null;
    const cover=node.closest('.kit-unsearched'); if (cover) return {kind:'cover',node:cover,ok:false,why:SHUT};
    if (inUse(drag.src.item)) {
      return {kind:'slot',node:node.closest('[data-enemy-slot],[data-slot],.kit-item,.kit-board')||node,ok:false,why:'装备正在使用'};
    }
    const over=node.closest('.kit-item');
    const wear=over || node.closest('.kit-slot:not(.empty)');   // 指着的东西: 格子里的, 或穿在身上的
    // 子弹拖到弹匣 (或装着弹匣的枪) 上 = 用这一堆装填 (用户 2026-12-22)
    if (wear?.src && drag.src.grid && ITEMS[drag.src.item.id].cat==='ammo' && (magCapacity(wear.src.item) || ITEMS[wear.src.item.id].build) && workshop.owned(wear.src.item) && !busy(wear.src.item)) {
      const mag=wear.src.item, room=magCapacity(mag)-(mag.loaded||0), why=!magCapacity(mag)?'枪上没有弹匣，先把弹匣装上去':!fits(mag,ITEMS[drag.src.item.id])?'这种子弹装不进去':
        room<=0?'弹匣已满':loader?.why('load',mag,drag.src) || (!stash && wear.src.slot?'拿着枪按换弹键装弹':'');   // 战局里穿在身上的固定弹仓枪走换弹键 (magload.js)
      return {kind:'load',node:wear,ok:!why,why};
    }
    // 插板 / 附件拖到护甲、头盔上 (格子里的、穿着的都行) = 装进空槽; 弹挂的插板槽满了就当成往里放东西
    const fit=wear?.src && workshop.owned(drag.src.item)?.grid && wear.src.item!==drag.src.item && workshop.owned(wear.src.item) && !busy(wear.src.item) ? workshop.gearFit(wear.src.item,drag.src.item) : null;
    if (fit && (!fit.socket.child || !ITEMS[wear.src.item.id].gw)) return {kind:'fit',node:wear,root:wear.src.item,socket:fit.socket,ok:!fit.why,why:fit.why};
    // 弹匣 / 配件拖到枪 (或带槽的散件) 上 = 装进空槽; 槽里有东西就不让放, 写明为什么
    const mod=wear?.src && drag.src.grid ? modFit(wear.src,drag.src) : null;
    if (mod?.match) return {kind:'mod',node:wear,to:wear.src,ok:!!mod.socket,why:mod.why};
    // 背包、已打开的容器、敌人的搜刮格和仓库共用同一套落点判定。
    // 拖到箱面仍是装入；战局中不把装不上枪的配件意外换成整把枪。
    if (over?.src?.grid && drag.src.grid && over.src.item!==drag.src.item && (desk || over.dataset.container || !mod)) {
      const blocked=inUse(drag.src.item) || inUse(over.src.item);
      const op=!blocked && dropOnItem(drag.src.grid,drag.src.item,over.src.grid,over.src.item,drag.rot);
      return {kind:'item',node:over,ok:!!op,why:blocked?'物品正在使用':unsearched(over.src.item.contents)?SHUT:mod?.why || null};
    }
    // 穿着的装备拖到对方格子里的同类上 = 整个对调
    if (over?.src?.grid && drag.src.slot && over.src.item!==drag.src.item && alike(over.src.item,drag.src.slot)) {
      const {item,grid}=over.src, slot=drag.src.slot;
      if (inUse(item)) return {kind:'swap',node:over,ok:false,why:'装备正在使用'};
      return {kind:'swap',node:over,item,grid,slot,ok:grid.canMove(item) && loadout.equip(item,grid,slot,true),why:noSwap(grid,slot,item)};
    }
    const limb=raidTabs && node.closest('[data-heal-part]');
    if (limb) { const r=raidTabs.check(drag.src.item,limb.dataset.healPart); return {kind:'heal',node:limb,part:limb.dataset.healPart,ok:r.ok,why:r.why}; }
    if (mod) return {kind:'mod',node:wear,to:wear.src,ok:false,why:mod.why};   // 这两件对不上
    const board=node.closest('.kit-board');
    if (board) {
      const g=board.grid, r=board.getBoundingClientRect(), c=r.width/g.w, fx=(x-r.left)/c, fy=(y-r.top)/c;
      const cx=Math.min(g.w-1,Math.max(0,Math.floor(fx))), cy=Math.min(g.h-1,Math.max(0,Math.floor(fy))), z=g.zone(cx,cy);
      if (z<0) return {kind:'board',board,g,ok:false};
      const [bx,by,bw,bh]=g.parts ? g.parts[z] : [0,0,g.w,g.h], [W,H]=g.single ? [1,1] : size();
      const {item,grid}=drag.src, occ=g.occupied(grid===g ? g.entry(item) : undefined);
      const aim=(w,h,rot)=>{
        const left=Math.max(bx,Math.min(Math.round(fx-w/2),bx+bw-w)), top=Math.max(by,Math.min(Math.round(fy-h/2),by+bh-h));
        return {kind:'board',board,g,left,top,w,h,rot,ok:w<=bw && h<=bh && g.allowsAt(item,left,top) && g.fits(occ,left,top,w,h)};
      }, now=aim(W,H,drag.rot);
      // 优先手动选的朝向；鼠标和触屏都只在放不下时尝试转向。
      const turned=!now.ok && W!==H && aim(H,W,!drag.rot);
      return turned?.ok ? turned : now;
    }
    const enemyNode=node.closest('[data-enemy-slot]');
    if (enemyNode) {
      const dest=corpse.worn[enemyNode.dataset.enemySlot], now=dest.item, {item,grid,slot}=drag.src, rack=wrongRack(item,enemyNode);
      if (rack) return {kind:'slot',node:enemyNode,dest,ok:false,why:rack};
      if (!now || now===item || !dest.takes(item)) return {kind:'slot',node:enemyNode,dest,ok:dest.accepts(item),why:!now && dest.takes(item) ? dest.clash(item)?.why : null};
      if (slot) return wornTarget(enemyNode,slot,dest);
      if (inUse(now)) return {kind:'slot',node:enemyNode,dest,ok:false,why:'装备正在使用'};
      return {kind:'slot',node:enemyNode,dest,ok:exchange(grid,item,dest,now,true),
        why:dest.clash(item)?.why || '换下来的'+sized(now)+'没地方放：「'+(grid?.name||'随身')+'」没有这么大的空位'};
    }
    const slotNode=node.closest('[data-slot]');
    if (slotNode) {
      const want=slotNode.dataset.slot, {item,slot}=drag.src, rack=wrongRack(item,slotNode), back=slot && loadout.slots[want];
      if (rack && slot!==want) return {kind:'slot',node:slotNode,slot:want,ok:false,why:rack};
      if (drag.src.grid?.worn && loadout.slots[want]) return wornTarget(slotNode,want,drag.src.grid);
      if (loadout.slots[want]?.contents && inUse(loadout.slots[want])) return {kind:'slot',node:slotNode,slot:want,ok:false,why:'装备正在使用'};
      const fit=slot ? slot!==want && gunSlots(item).includes(want) && (!back || gunSlots(back).includes(slot)) : gunSlots(item).includes(want) || loadout.slotFor(item)===want;
      return {kind:'slot',node:slotNode,slot:want,ok:fit && (!!slot || loadout.equip(item,drag.src.grid,want,true)),why:fit && !slot ? noSwap(drag.src.grid,want,item) : null};
    }
    return null;
  }
  function mark(target) {
    shell.querySelectorAll('.kit-drop').forEach(n=>n.remove());
    document.querySelectorAll('.drop-ok,.drop-bad').forEach(n=>n.classList.remove('drop-ok','drop-bad'));
    if (!target) return;
    if (target.kind!=='board') return target.node.classList.add(target.ok?'drop-ok':'drop-bad');
    if (target.left===undefined) return;
    const hint=el('i','kit-drop'+(target.ok?'':' bad'));
    hint.style.gridArea=(target.top+1)+' / '+(target.left+1)+' / span '+target.h+' / span '+target.w;
    target.board.append(hint);
  }
  function inRail(x,y) {
    const r=drag.rail.getBoundingClientRect();
    return x>=r.left && x<=r.right && y>=r.top && y<=r.bottom;
  }
  function hover() {
    if (!drag?.started) return;
    const {rail,x,y}=drag;
    if (rail) {
      const inside=inRail(x,y);
      if (!inside) drag.outside=true;
      const armed=inside && !!drag.outside && !drag.cut;
      if (armed!==drag.armed) {
        drag.armed=armed;
        rail.classList.toggle('armed',armed);
        rail.textContent=armed?'松手丢弃':'拖到这里丢弃';
      }
      if (inside) return mark(null);
    }
    mark(targetAt(x,y));
  }
  // 战局没停：拖着的时候药可能用完了、枪可能在换弹。东西还在原处、没在用，才算数；锁没锁、放不放得下由各格子自己判断。
  function sourceReady({item,grid,slot}={}) { return !!item && !busy(item) && (slot ? loadout.slots[slot]===item : !!grid?.entry(item)); }
  const stale=({item})=>toast(busy(item)?'物品正在使用':'物品已变动');
  function dropOn(target,{item,grid,slot},rot) {
    if (closed) return; if (!sourceReady({item,grid,slot})) return stale({item});
    if (!target.ok) return toast(target.why || (target.kind==='slot'?'这个位置不能装备该物品':'这里放不下'));
    if (target.kind==='swap') return equip(target.item,target.grid,target.slot);
    if (target.kind==='worn') {
      const {slot:own,dest,mine,other}=target;
      if (loadout.slots[own]!==mine || dest.item!==other) return toast('装备已变动');
      if (inUse(mine) || inUse(other)) return toast('装备正在使用');
      return equip(other,dest,own);
    }
    if (target.kind==='heal') return raidTabs.heal(item,target.part);
    if (target.kind==='fit') return fitGear(target.root,item,target.socket);
    if (target.kind==='mod') return fitMod(target.to,{item,grid});
    if (target.kind==='load' && loader) return startLoad('load',target.node.src.item,{grid,item});
    if (target.kind==='load') return loaded(target.node.src.item,loadFrom(target.node.src.item,[[grid,item]]));
    if (target.kind==='item') {
      const dest=target.node.src;
      if (inUse(item) || inUse(dest.item)) return toast('物品正在使用');
      if (!dropOnItem(grid,item,dest.grid,dest.item,rot,true)) return toast('物品已变动');
      itemSound(item,'drop');return changed(false,item,dest.item);
    }
    if (target.kind==='slot') {
      if (target.dest) {
        const now=target.dest.item;
        const ok=now ? (!slot && exchange(grid,item,target.dest,now)) :
          slot ? corpse.storeSlot(loadout,slot,target.dest) : grid.transfer(item,target.dest);
        if (!ok) return toast('装备位置已占用');
        itemSound(item,'use');return changed(!!slot,item,now);
      }
      if (!slot) return equip(item,grid,target.slot);
      // 吊索和背上的两把互换
      const a=loadout.slots[slot], b=loadout.slots[target.slot];
      if (busy(a) || busy(b)) return toast('当前装备正在使用');
      loadout.slots[slot]=b; loadout.slots[target.slot]=a; itemSound(a,'use');return changed(true);
    }
    const g=target.g;
    if (slot) {
      // 卸下：卸到外部容器 (仓库/战利品) 用 unequip 的整体转移；随身则先自动放好再挪到松手的位置
      if (busy(item)) return toast('当前装备正在使用');
      const outside=loadout.grids().includes(g) ? null : g;
      if (!loadout.unequip(slot,outside)) return toast((outside?'「'+g.name+'」':'随身')+'没有放'+sized(item)+'的空位');
      // 背包拖进自己原来的格子时，那个格子已随卸下脱离身上，不能再往里放
      const live=external(g) || loadout.grids().includes(g), now=[g,...loadout.grids()].find(q=>q.entry(item));
      if (live && now) g.place(item,now,target.left,target.top,[target.rot]);
      itemSound(item,'drop');return changed(true,item);
    }
    if (busy(item)) return toast('物品正在使用');
    if (g.place(item,grid,target.left,target.top,[target.rot])) {itemSound(item,'drop');changed(false,item);} else toast('这里放不下');
  }
  shell.addEventListener('click',ev=>{
    if (!selected || performance.now()-dragEnded<450 || ev.target.closest('button,.kit-board,.kit-selection,[data-heal-part]')) return;
    clearSelection();
  });
  shell.addEventListener('scroll',()=>{if (selected) selected.tappedAt=-Infinity;},true);
  shell.addEventListener('pointerdown',down,true);
  shell.addEventListener('touchmove',ev=>{ if (drag?.started) ev.preventDefault(); },{passive:false});
  // 系统手势（三指截屏、四五指切换）有时吞掉抬起事件：屏幕上明明只剩刚落下的这根手指，却还记着上一根在拖，就作废（input.js 的 audit 同理）
  shell.addEventListener('touchstart',ev=>{ if (drag && !drag.mouse && drag.id!==lastDown && ev.touches.length===1) cancelDrag(); },{passive:true});
  shell.addEventListener('contextmenu',ev=>{
    ev.preventDefault(); const src=ev.target.closest('[data-cmd=pick]')?.src;
    if (pointer!=='mouse' || drag) return;
    if (src) {selected={...src,tappedAt:-Infinity,menu:true};confirmed=false;details();} else clearSelection();
  });
  // 鼠标停在物品上：全名 (离线端 ItemTooltip)。按下、拖动、滚动就收起
  let tip=null, tipTimer=0,mouseCard=null;
  const untip=()=>{clearTimeout(tipTimer);tip?.remove();tip=null;};
  shell.addEventListener('pointerover',ev=>{
    untip(); mouseCard=ev.pointerType==='mouse' && !drag ? ev.target.closest?.('[data-cmd=pick]') : null;
    const src=mouseCard?.src; if (!src) return;
    let {clientX:x,clientY:y}=ev; const follow=e=>{x=e.clientX;y=e.clientY;if (tip) spot();}, spot=()=>{tip.style.left=Math.min(x+14,innerWidth-tip.offsetWidth-4)+'px';tip.style.top=Math.min(y+18,innerHeight-tip.offsetHeight-4)+'px';};
    ev.target.addEventListener('pointermove',follow);ev.target.addEventListener('pointerleave',()=>ev.target.removeEventListener('pointermove',follow),{once:true});
    tipTimer=setTimeout(()=>{if (closed || drag || !selection.hidden) return;tip=text('div','kit-tip',ITEMS[src.item.id].name+(canDropHere(src)?' · Del 丢弃':''));root.append(tip);spot();},350);
  });
  for (const type of ['pointerdown','pointerleave','wheel','scroll']) shell.addEventListener(type,untip,{capture:true,passive:true});
  // 滚轮一格滚 63 (离线端 ScrollRectNoDrag 的灵敏度，正好一格)，没有惯性；触控板的细小滚动照系统的来
  shell.addEventListener('wheel',ev=>{
    const n=ev.wheelDeltaY, pane=ev.target.closest?.('.kit-scroll'); if (!n || n%120 || ev.ctrlKey || !pane || pcLayout?.mode==='mobile' || pane.scrollHeight<=pane.clientHeight+1) return;
    ev.preventDefault(); pane.scrollTop-=n/120*63;
  },{passive:false});
  shell.addEventListener('auxclick',ev=>{const src=ev.button===1 && ev.target.closest('[data-cmd=pick]')?.src; if (src && !drag) {ev.preventDefault();inspect(src.item);}});
  shell.addEventListener('mousedown',ev=>{if (ev.button===1 && ev.target.closest('[data-cmd=pick]')) ev.preventDefault();});   // 中键不要变成自动滚动
  shell.addEventListener('dragstart',ev=>ev.preventDefault());

  let stepped=false;
  if(stash){
    Promise.all([loadRaidUI(),document.fonts.load('18px Bender')]).then(([{char,raid}])=>{
      if(closed)return;pcLayout=createPCStashLayout({char,raid,root,shell,content,gear,pack,remote,tablePane,boxPane,selection,sort:sortOwn,loadout,other,finish,
        wallet:()=>wallet||readWallet(),anchor:()=>selected && buttons.get(selected.item),bag:()=>{const g=loadout.grids();return [g.reduce((n,q)=>n+usedCells(q),0),g.reduce((n,q)=>n+q.capacity,0)];}});
      draw();
    }).catch(e=>{if(!closed&&e.name!=='AbortError'){loading.textContent='仓库界面载入失败：'+e.message+'（Esc 返回）';console.error(e);}});
  }else{
    // 战局背包 / 搜刮 / 摸尸：PC 离线端原版布局 (pcRaidLayout.js)。数据通常已预载；载入前不显示，失败时退回旧布局。
    const raidStats=()=>{const grids=loadout.grids();
      return {...(status?.()||{}),used:grids.reduce((n,g)=>n+usedCells(g),0),capacity:grids.reduce((n,g)=>n+g.capacity,0),worth:fmt(loadout.allItems().reduce((n,it)=>n+itemValue(it),0))};};
    // PC 原版 / 手机大格子由 raidLayout.js 按屏幕选，窗口变了就地切换后重画
    const build=({char,raid})=>{pcLayout=createRaidLayout({char,raid,root,shell,header,content,gear,pack,remote,boxPane,selection,close,take:mode==='loot'?takeButton:null,sort:sortOwn,
      other,corpse,loadout,finish,tabs:raidTabs,stats:raidStats,anchor:()=>selected&&buttons.get(selected.item),redraw:()=>draw()});};
    const cached=raidUIReady();
    if(cached && document.fonts.check('18px Bender')){
      // 分几帧开: 外壳 → 骨架 → 装备栏 → 随身 → 对方和收尾。挤在一帧里要三十来毫秒 (iPad 更久), 画面会顿一下 (2026-12-22 用户日志)。画好之前不显示; 页面在后台时没有下一帧, 就一口气做完
      // 直接开到地图 / 任务这类整页的, 格子盖在底下看不见, 不画 (以前画了两遍)。中途有别的地方叫了整个 draw 就不用再分步
      stepped=true;shell.dataset.pcReady='false';
      const next=f=>document.hidden?f():requestAnimationFrame(()=>{if(!closed)f();});
      next(()=>{try{build(cached);}catch(e){console.error(e);}
        const show=()=>{if (!drawn && !covering()) draw();shell.dataset.pcReady='true';close.focus({preventScroll:true});};
        next(()=>{
          raidTabs?.start(true); if (covering()) draw();   // 只画顶栏
          if (drawn || !pcLayout || covering()) return show();
          if (raidTabs?.active==='health') pcLayout.fit();   // 健康页的分栏不一样, 趁里面还空着先定好
          startDraw(); gear.body.replaceChildren(gearPanel()); pcLayout.draw('gear');
          next(()=>{
            if (drawn || covering()) return show();
            paintPack(); pcLayout.draw('pack');
            next(()=>{if (!drawn && !covering()) {drawn=true; paintRest('rest');} show();});
          });
        });});
    }else{
      shell.dataset.pcReady='false';
      Promise.all([loadRaidUI(),document.fonts.load('18px Bender')]).then(([data])=>{if(!closed)build(data);})
        .catch(e=>{if(!closed)console.error(e);}).finally(()=>{
          if(closed)return;draw();shell.dataset.pcReady='true';close.focus({preventScroll:true});
        });
    }
  }
  if(!stepped)close.focus({preventScroll:true});
  document.addEventListener('visibilitychange',visibility);
  if (activeGrid) frame=requestAnimationFrame(tick);
  warmSounds([...loadout.allItems(),...(corpse?corpse.sources():[other]).flatMap(g=>g?.items.map(e=>e.item)||[])]);
  if(!stepped)raidTabs?.start();
  return finish;
}
