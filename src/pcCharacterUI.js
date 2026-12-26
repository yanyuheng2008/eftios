// Shared PC character hierarchy and navigation. All skins use the same live profile.
import {mailButton} from './mailView.js';
import {mountPCUI,component,bindPCButton,setPCText} from './pcSourceUI.js';
export const treeAt=(root,path)=>path.split('/').filter(Boolean).reduce((n,key)=>n.children.find(c=>c.name===key),root);
export const sourceText=(n,value)=>{for(const c of n.comps||[])if(c.text!==undefined)c.text=String(value);};
export function sourceDefaults(n,data){
 const key=component(n,'LocalizedText')?.strings?.[0];if(data.locale?.[key])sourceText(n,data.locale[key]);
 if(['SizeSample','Loader','LoaderSpinner','Small Loader','NewInformation','UnreadWarning','UnreadTasksWarning','AvailablePrestigeWarning'].includes(n.name))n.active=false;
}
export function sourceButton(view,path,command,action,label){const h=view.get(path);if(!h)return;bindPCButton(h,action,label);h.el.dataset.pcCommand=command;return h;}
// 整页面板：页签 → InventoryScreen 下的节点名
const PANELS={stash:'Items Panel',health:'Items Panel',tasks:'Tasks Panel',overall:'Overall Panel',map:'Map Panel',skills:'SkillsAndMasteringPanel',achievements:'InventoryAchievementsTab',prestige:'InventoryPrestigeTab'},TAB_OF={stash:'Gear',health:'Health',skills:'Skills',tasks:'Tasks',overall:'Overall',map:'Map',achievements:'Achievements',prestige:'Prestige'};
const labels={Overall:'总览',Gear:'装备',Health:'健康',Skills:'技能',Map:'地图',Tasks:'任务',Achievements:'成就',Prestige:'转生'};   // 官方中文把 Prestige 叫「转生」
// go.raid = 嵌在战局背包里：健康、地图也能去，「转生」照离线端置灰，返回 = 回战局
export function characterFrame(data,host,viewport,tab,go,configure=()=>{}){
 const v=mountPCUI(data,data.roots.InventoryScreen,host,{width:viewport.width,height:viewport.height,configure(n,p){
  sourceDefaults(n,data);const local=p.slice('InventoryScreen/'.length);
  if(p==='InventoryScreen'){n.active=true;n.rect={anchorMin:[0,0],anchorMax:[1,1],pos:[0,0],size:[0,0],pivot:[.5,.5],scale:[1,1]};const c=component(n,'CanvasGroup');if(c)c.alpha=1;}
  if(p.split('/').length===2&&!['Tab Bar','BackButton','Left Glow','Right Glow'].includes(n.name))n.active=n.name===PANELS[tab];
  if(local.startsWith('Tab Bar/Tabs/')){const parts=local.split('/'),name=parts[2],selected=TAB_OF[tab]===name;if(n.name==='Normal')n.active=!selected;if(n.name==='Selected')n.active=selected;if(n.name==='Text'||n.name==='SizeSample')sourceText(n,labels[name]||name);}
  if(local.startsWith('BackButton/')&&(n.name==='Label'||n.name==='SizeLabel'))sourceText(n,'返回');
  configure(n,local);
 }});
 for(const name of Object.keys(labels)){const h=v.get('Tab Bar/Tabs/'+name),dest={Overall:'overall',Gear:'stash',Skills:'skills',Tasks:'tasks',Achievements:'achievements',Map:'map',...(go.raid?{Health:'health'}:{Prestige:'prestige'})}[name];if(dest)sourceButton(v,'Tab Bar/Tabs/'+name,'character-'+dest,()=>go(dest),labels[name]);else if(h){h.el.setAttribute('aria-disabled','true');h.el.title=go.raid?'战局中不可用':'当前移植版尚未接入'+labels[name];}}
 sourceButton(v,'BackButton','character-back',()=>go('menu'),go.raid?'返回战局':'返回大厅');return v;
}
// refresh：在消息里领了东西以后怎么重画这一页（仓库、总览、任务）
export function taskBar(data,host,viewport,active,go,refresh=null){
 const routes={MainMenu:['menu','主菜单'],Hideout:['hideout','藏身处'],Character:['stash','角色'],Merchants:['store','商人'],FleaMarket:['flea','跳蚤市场'],EditBuild:['presets','预设'],Handbook:['handbook','手册'],Settings:['settings','设置']};
 const v=mountPCUI(data,data.roots.TaskBar,host,{width:viewport.width,height:viewport.height,configure(n,p){
  sourceDefaults(n,data);if(p==='TaskBar')n.active=true;
  if(['NewInformation','UnreadWarning','BackToMatchingContainer'].includes(n.name))n.active=false;
  if(p==='TaskBar/Tabs')n.children=n.children.filter(c=>!['News','Expansions','GameObject'].includes(c.name));
  // level49 的两个队伍模板。仅在本次挂载的副本中展开，不注册联机邀请。
  if(p==='TaskBar/Tabs/GroupPanel'){
   const member=treeAt(n,'GroupContainer/GroupMemberTemplate'),empty=treeAt(n,'EmptyContainer/EmptyTamplate');
   component(n,'HorizontalLayoutGroup').spacing=component(treeAt(n,'EmptyContainer'),'HorizontalLayoutGroup').spacing;
   member.active=true;
   n.children=[member,...Array.from({length:4},(_,i)=>({...JSON.parse(JSON.stringify(empty)),name:'EmptySlot'+i,active:true}))];
  }
  // 离线端按图标和本地化后的文字宽度重排，导出的初始 Rect 可能为 0 或仍为英文宽度。
  const part=p.split('/')[2];
  if((routes[part]||part==='Chat')&&p.split('/').length===5){
   if(n.name==='Icon')n.rect.size[0]=28;
   if(n.name==='Text'){sourceText(n,routes[part]?.[1]||'消息');n.rect.size[0]=0;}
  }
  const canvas=component(n,'CanvasGroup');if(canvas)canvas.alpha=1;
 }});v.root.classList.add('pc-taskbar');
 for(const h of v.map.values())if(h.source.comps?.some(c=>c.type==='AnimatedToggle')){
  const name=h.source.name.replace(/Button$/,''),route=routes[name];
  if(route){bindPCButton(h,()=>go(route[0]),route[1]);h.el.dataset.pcNav=route[0];h.el.setAttribute('aria-current',String(route[0]===active||(route[0]==='stash'&&(active==='skills'||active==='tasks'||active==='overall'||active==='achievements'||active==='prestige'))));}
  else if(name==='Chat')mailButton(h,bindPCButton,refresh);
  else {h.el.setAttribute('aria-disabled','true');h.el.title='当前移植版尚未接入';}
 }
 return v;
}
export function fillSource(view,path,fraction){const h=view.get(path);if(h){h.el.style.width=Math.max(0,Math.min(1,fraction))*100+'%';h.el.style.left='0';}}
