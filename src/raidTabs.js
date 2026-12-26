// raidTabs.js - 战局背包顶上的整排页签：总览 / 装备 / 健康 / 技能 / 地图 / 任务 / 成就（离线端 level44 InventoryScreen/Tab Bar/Tabs）。
// 装备和健康共用 Items Panel，只换左栏（Gear Panel ↔ Health Panel），随身和战利品栏不动，所以搜刮时也能切过去用药；
// 其余四页是整页，盖在上面，背包那边的搜索照常继续。kit.js 建一个、两种布局（pcRaidLayout / mobileRaidLayout）各自摆放。
// raid 是 raid.js 给的一组回调（见 Raid.tabsContext），这里不直接碰战局对象，测试可以用假的。
import {settings} from './settings.js';
import {mountPCUI,bindPCButton} from './pcSourceUI.js';
import {treeAt,sourceDefaults,sourceText} from './pcCharacterUI.js';
import {createHealthView} from './healthView.js';
import {medData,medKind,canUse,isFood} from './meds.js';
import {PART_NAMES} from './player.js';
import {ITEMS} from './items.js';
import {el,toast} from './ui.js';

export const RAID_TABS=[['overall','Overall','总览'],['gear','Gear','装备'],['health','Health','健康'],['skills','Skills','技能'],['map','Map','地图'],['tasks','Tasks','任务'],['achievements','Achievements','成就']];
const PAGES=new Set(['overall','skills','map','tasks','achievements']);
const HOTKEY={map:'map',health:'health'};   // settings.keys 里的动作 → 页签
// 药能不能用在这个部位上：全身起效的（止痛药、兴奋剂、饮食）拖到哪都行；其余要这个部位有它能治的伤
// reach: 正开着的箱子 / 尸体 / 地上的包里的东西也能直接用 (离线端一样, raid.js 的 reach)
export function healCheck(player,loadout,item,part,reach=null){
  if(!item)return {ok:false,why:''};const d=ITEMS[item.id],m=medData(item.id);
  if(!m)return {ok:false,why:'「'+(d.short||d.name).trim()+'」不是药品'};
  if(!loadout.allItems().includes(item)&&!reach?.(item))return {ok:false,why:'够不着这件东西，先放进自己的背包'};
  const all=['drug','stim'].includes(medKind(m))||isFood(m);
  return all||canUse(player.body,m,item,part)?{ok:true,all}:{ok:false,why:PART_NAMES[part]+'用不上'+(d.short||d.name).trim()};
}

export function createRaidTabs({root,shell,header,content,loadout,raid,initial='gear',finish,selected,clear,redraw,onVitals}){
  let opened=false,active='gear',page=null,pageHost=null,bar=null,closed=false,raf=0,last=0,paintT=0,mobile=false,char=null,token=0,vital='';
  const health=createHealthView({shown:()=>active==='health',player:raid.player,med:raid.med,root,onPart:part=>{
    const item=selected();if(!item)return;const r=healCheck(raid.player,loadout,item,part,raid.reach);if(!r.ok)return toast(r.why);heal(item,part);
  }});
  content.append(health.pane);
  // 手机页签条放在顶栏里；PC 布局的顶栏整个不显示，用原版 Tab Bar
  const strip=el('nav','raid-tabs');strip.setAttribute('aria-label','角色页签');
  for(const [id,,label] of RAID_TABS){const b=el('button');b.type='button';b.dataset.raidTab=id;b.textContent=label;b.onclick=()=>go(id);strip.append(b);}
  header.prepend(strip);root.dataset.tabs='';

  function heal(item,part){
    if(raid.med()?.t>0){toast('正在治疗中');return false;}
    if(!raid.heal(item,part))return false;
    clear();redraw();return true;
  }
  function paintBar(){
    for(const b of strip.children)b.setAttribute('aria-selected',String(b.dataset.raidTab===active));
    if(opened)strip.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});   // 刚打开时停在第一个页签, 不用滚
    if(!bar)return;bar.view?.remove();
    bar.view=mountPCUI(bar.char,treeAt(bar.char.roots.InventoryScreen,'Tab Bar'),bar.host,{width:bar.width,height:bar.height,configure:tabConfigure(bar.char,active)});
    bindTabs(bar.view,go);
  }
  function mark(){shell.dataset.tab=active;root.dataset.tab=active;const full=PAGES.has(active);shell.classList.toggle('paged',full);root.classList.toggle('raid-paged',full);}
  function closePage(){token++;page?.close();page=null;pageHost?.remove();pageHost=null;}
  function openPage(){
    closePage();if(!PAGES.has(active))return;const mine=token,id=active;
    pageHost=el('div','raid-page');pageHost.dataset.raidPage=id;pageHost.classList.toggle('m-page',mobile);(mobile?shell:root).append(pageHost);
    const host=pageHost;
    raid.open(id,{host,mobile,go:target=>target==='menu'?finish():go(target==='stash'?'gear':target)}).then(p=>{if(mine!==token){p?.close();return;}page=p;})
      .catch(e=>{console.error(e);if(mine===token)host.textContent='这一页载入失败：'+e.message;});
  }
  function go(id,quiet=false){   // quiet: 刚打开时用, 格子由 kit.js 接着分几帧画
    if(closed||id===active||!RAID_TABS.some(t=>t[0]===id))return;
    clear();active=id;opened=true;mark();paintBar();openPage();
    if(id==='health')health.paint();
    if(!quiet)redraw();
  }
  // M / H 直接到对应页；已经在那一页就关掉整个界面（和原版一样，再按一次收起）
  function key(ev){
    const act=Object.keys(HOTKEY).find(a=>settings.keys[a]===ev.code);if(!act)return false;
    if(!ev.repeat){if(active===HOTKEY[act])finish();else go(HOTKEY[act]);}return true;
  }
  function tick(now){
    if(closed)return;raf=requestAnimationFrame(tick);
    const dt=last&&!document.hidden?Math.min(.1,(now-last)/1000):0;last=now;if(!dt)return;
    if(raid.tickMed(dt)){health.paint();redraw();return;}
    if((paintT-=dt)>0)return;paintT=.1;
    // 战局没停: 挨打、流血、喝水时顶上的血量要跟着变 (只改数字, 不重建格子, 拖着东西也不受影响)
    const v=raid.vitals?.(),sign=v&&[v.hp,v.hyd,v.energy].map(Math.round).join('/');
    if(v&&sign!==vital){vital=sign;for(const [k,text] of [['health',Math.round(v.hp)+'/'+Math.round(v.max)],['water',Math.round(v.hyd)],['energy',Math.round(v.energy)]]){const b=root.querySelector('.kit-stat.'+k+' b');if(b)b.textContent=text;}onVitals?.();}
    if(active==='health')health.paint();page?.tick?.();
  }
  mark();paintBar();raf=requestAnimationFrame(tick);
  return {health,get active(){return active;},get paged(){return PAGES.has(active);},go,key,heal,
    check:(item,part)=>healCheck(raid.player,loadout,item,part,raid.reach),
    // 选中 / 拖着的物品变了：健康页上能治的部位发亮
    light(item){const m=item&&medData(item.id);health.light(m&&active==='health'?part=>healCheck(raid.player,loadout,item,part,raid.reach).ok:null);},
    mountPC(c,host,{width,height,left}){mobile=false;char=c;bar={char:c,host,width,height};health.mountPC(c,left.w,left.h);paintBar();if(pageHost&&pageHost.classList.contains('m-page'))openPage();},
    mountMobile(c){mobile=true;char=c;bar=null;health.mountMobile(c);paintBar();if(pageHost&&!pageHost.classList.contains('m-page'))openPage();},
    start(quiet){if(initial!=='gear')go(initial,quiet);},
    close(){if(closed)return;closed=true;cancelAnimationFrame(raf);closePage();health.close();strip.remove();delete root.dataset.tabs;delete root.dataset.tab;delete shell.dataset.tab;root.classList.remove('raid-paged');shell.classList.remove('paged');}};
}
// 原版 Tab Bar 的配置：选中的一个用 Selected；「转生」在战局里照原版置灰（ch.json Prestige/Levels/NotAvailableInRaid「战局中不可用」）
export function tabConfigure(char,active){
  return (n,p)=>{
    sourceDefaults(n,char);const parts=p.split('/'),i=parts.indexOf('Tabs'),name=i<0?null:parts[i+1];if(!name)return;
    const tab=RAID_TABS.find(t=>t[1]===name),on=tab?.[0]===active;
    if(!tab&&name!=='Prestige'){if(parts.length===i+2)n.active=false;return;}
    if(n.name==='Normal')n.active=!on;if(n.name==='Selected')n.active=on;if(n.name==='Text'||n.name==='SizeSample')sourceText(n,tab?.[2]||'转生');
  };
}
export function bindTabs(view,go){
  for(const [id,node,label] of RAID_TABS){const h=view.get('Tabs/'+node)||view.get('Tab Bar/Tabs/'+node);if(!h)continue;bindPCButton(h,()=>go(id),label);h.el.dataset.raidTab=id;}
  const p=view.get('Tabs/Prestige')||view.get('Tab Bar/Tabs/Prestige');if(p){p.el.setAttribute('aria-disabled','true');p.el.title='战局中不可用';}
}
