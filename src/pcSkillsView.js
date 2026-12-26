import {loadPCCharacterUI,mountPCUI,component,setPCText,setPCImage,bindPCButton} from './pcSourceUI.js';
import {createPCViewport} from './pcViewport.js';
import {characterFrame,taskBar,treeAt,sourceText,sourceDefaults,sourceButton,fillSource} from './pcCharacterUI.js';
import {SKILLS,SKILL_GROUPS,ELITE,skillInfo,levelInfo,MASTERING,masteryInfo,weaponClass} from './progression.js';
import {BY_ID} from './items.js';
import {overlay,fmt} from './ui.js';
// 原版 35 项技能（ESkillId）+ 武器熟练度。图标：tools/export_skill_icons.py 从 PC 端 resources.assets「Skill Icons」图集导出。
const PANEL='SkillsAndMasteringPanel',SKILL=PANEL+'/BottomPanel/SkillsPanel',SCROLL=SKILL+'/Lower Part/Scrollview',CONTENT=SCROLL+'/Content';
const MASTER=PANEL+'/BottomPanel/MasteringPanel',MSCROLL=MASTER+'/Lower Part/Scrollview',MCONTENT=MSCROLL+'/Content';
const ICONS=new URL('../assets/frontend/character/pc-ui/skills/',import.meta.url);
// 本地化文案里的 {0:0.#%} / {0:0.#} 占位
export function effectText(text,value){
 const pct=Math.abs(value*100),s=(Math.round(pct*10)/10).toString();
 return text.replace(/\[?\{0:0\.#%\}\]?/,s+'%').replace(/\[?\{0:0\.#\}\]?/,s).replace(/^\[|\]$/g,'');
}
export function skillLines(actor,id){
 const s=SKILLS[id],L=skillInfo(actor.skills?.[id]).level,out=[];
 const hideout=s.id==='HideoutManagement'||s.id==='Crafting';   // 藏身处已移植（hideout.js）：这两项技能的效果都生效
 for(const [key,per,text,live] of s.effects)out.push({text:effectText(text,per*L),live:live||hideout,key});
 for(const [key,v,text,live] of s.elite)out.push({text:'精英：'+effectText(text,v),live:live||hideout,elite:true,active:L>=ELITE});
 return out;
}
// embed = 嵌在战局背包里 (raidPages.js)：{host 容器, viewport, go, scav 本局身份}
export function openPCSkills(profile,save,onClose,{data:provided,onSettings,embed}={}){
 const outer=embed?embed.host:overlay(true);outer.classList.add('pc-character');if(!embed)outer.classList.add('pc-trading');const stage=document.createElement('section');stage.className='pc-stage';stage.setAttribute('role','dialog');stage.setAttribute('aria-label','角色技能');outer.append(stage);
 let data=provided,closed=false,scav=!!embed?.scav,grid=false,group='',sort=0,viewport,scrollTop=0,tab='skills';
 const go=embed?embed.go:target=>{if(target==='settings'&&onSettings){onSettings();return;}if(target==='skills')return;exit(target);};
 function exit(target='menu'){if(closed)return;closed=true;viewport.close();if(embed)return;removeEventListener('keydown',key);save();outer.classList.remove('pc-trading','pc-character');overlay(false);onClose(target);}
 function key(e){if(e.key==='Escape'&&document.getElementById('prefs')?.hidden!==false){e.preventDefault();exit();}}
 if(!embed)addEventListener('keydown',key);viewport=(embed?.viewport||createPCViewport)(outer,stage,render);
 function render(){if(closed||!data)return;scrollTop=stage.querySelector('.pc-skills-scroll')?.scrollTop??scrollTop;stage.replaceChildren();
  const actor=scav?profile.career.scav:profile.career,info=levelInfo(actor.xp),base=info.base||0;
  // 魅力在原版是 PMC / Scav 共用，记在 PMC 档里
  const skillsOf=id=>id==='Charisma'?profile.career.skills.Charisma:actor.skills[id];
  const v=characterFrame(data,stage,viewport,'skills',go,(n,p)=>{
   if(p===SKILL)n.active=tab==='skills';if(p===MASTER)n.active=tab==='mastering';
   if(p===CONTENT||p===MCONTENT)n.children=[];
   if(p===MASTER+'/SearchInputField')n.active=false;
   if(p.endsWith('/Bar/New Fill')||p.endsWith('/Bar/New Glow'))n.active=false;
   if(p.endsWith('/Options/Sort/Element')||p.endsWith('/Options/Filter/Element')||p.endsWith('/Open Panel'))n.active=false;
   for(const [name,key] of [['Skills','skills'],['Mastering','mastering']])if(p.startsWith(PANEL+'/Caption Bar/Tabs/'+name+'/')||p===PANEL+'/Caption Bar/Tabs/'+name){if(n.name==='Normal')n.active=tab!==key;if(n.name==='Selected')n.active=tab===key;if(component(n,'CustomTextMeshProUGUI')||n.comps?.some(c=>c.text!==undefined))sourceText(n,name==='Skills'?'技能':'熟练度');}
   if(p===SKILL+'/Options/Sort/Text')sourceText(n,['按名称','按等级','按进度'][sort]);
   if(p===SKILL+'/Options/Filter/Text')sourceText(n,group?SKILLS[Object.keys(SKILLS).find(k=>SKILLS[k].group===group)].groupName:'全部技能');
  });
  const pr=PANEL+'/TopPanel/Progress Panel';
  setPCText(v.get(pr+'/Current Level Panel/Level'),info.level);setPCText(v.get(pr+'/Next Level Panel/Level'),info.next===null?'MAX':info.level+1);
  setPCText(v.get(pr+'/Current Text'),(scav?'Scav':'PMC')+'  当前经验：'+fmt(actor.xp));setPCText(v.get(pr+'/Remaining Text'),info.next===null?'已达最高等级':'距离升级：'+fmt(info.next-actor.xp));fillSource(v,pr+'/Bar/Base Fill',info.next===null?1:(actor.xp-base)/(info.next-base));
  const roles=document.createElement('div');roles.className='pc-skill-roles';
  if(!embed)for(const [role,label] of [[false,'PMC'],[true,'Scav']]){const b=document.createElement('button');b.type='button';b.dataset.pcRole=label;b.textContent=label;b.setAttribute('aria-pressed',String(scav===role));b.onclick=()=>{scav=role;scrollTop=0;render();};roles.append(b);}stage.append(roles);
  for(const [name,key] of [['Skills','skills'],['Mastering','mastering']])sourceButton(v,PANEL+'/Caption Bar/Tabs/'+name,'skills-tab-'+key,()=>{tab=key;scrollTop=0;render();},name==='Skills'?'技能':'熟练度');
  if(tab==='mastering')mastering(v,actor);else{
  for(const [path,key,fn] of [['Tabs/List Tab','skills-list',()=>{grid=false;render();}],['Tabs/Grid Tab','skills-grid',()=>{grid=true;render();}],['Sort','skills-sort',()=>{sort=(sort+1)%3;render();}],['Filter','skills-filter',()=>{const groups=['',...SKILL_GROUPS];group=groups[(groups.indexOf(group)+1)%groups.length];scrollTop=0;render();}]])sourceButton(v,SKILL+'/Options/'+path,key,fn,key);
  const host=v.get(SCROLL),scroll=document.createElement('div');scroll.className='pc-grid-scroll pc-skills-scroll';scroll.dataset.pcScroll='skills';host.el.append(scroll);
  const list=document.createElement('div');list.className='pc-skills-list';scroll.append(list);
  const listTemplate=treeAt(data.roots.InventoryScreen,CONTENT+'/Skill List/Detailed Skill Panel'),gridTemplate=treeAt(data.roots.InventoryScreen,CONTENT+'/Skill Grid/Skill Icon');
  const entries=Object.values(SKILLS).filter(s=>!group||s.group===group);
  if(sort===0)entries.sort((a,b)=>a.name.localeCompare(b.name,'zh'));else if(sort===1)entries.sort((a,b)=>skillInfo(skillsOf(b.id)).level-skillInfo(skillsOf(a.id)).level);else entries.sort((a,b)=>(skillsOf(b.id)||0)-(skillsOf(a.id)||0));
  const cell=grid?120:824,columns=Math.max(1,Math.floor(host.box.w/cell)),rowHeight=grid?144:104;
  entries.forEach((sk,i)=>{const id=sk.id,s=skillInfo(skillsOf(id)),template=grid?gridTemplate:listTemplate,lines=skillLines({skills:{[id]:skillsOf(id)}},id);
   const row=mountPCUI(data,template,list,{box:{x:i%columns*cell,y:Math.floor(i/columns)*rowHeight,w:grid?96:824,h:grid?96:100},configure(n,p){sourceDefaults(n,data);if(p===template.name)n.active=true;if(n.name==='Mastering'||n.name==='Current Fill'||n.name==='Glow')n.active=false;if(n.name==='Elite Icon')n.active=s.level===ELITE;if(p.endsWith('/Skill Class Icon/Name'))sourceText(n,sk.name);if(p.endsWith('/Background/Symbol'))sourceText(n,sk.groupName[0]);if(n.name==='Progress'||n.name==='Points'){sourceText(n,s.cost?s.points.toFixed(1)+' / '+s.cost:'MAX');if(n.rect)n.rect.size[0]=130;}if(n.name==='Level')sourceText(n,p===template.name+'/Level'?'等级 '+s.level:s.level);}});
   setPCImage(row.get(grid?'IconContainer/Skill Image':'Skill Icon/IconContainer/Skill Image'),new URL(sk.icon,ICONS).href,sk.name);
   const effect=lines.map(l=>l.text+(l.live?'':'（本作暂无对应玩法）')).join('\n');
   row.root.dataset.skill=id;row.root.dataset.level=s.level;row.root.title=sk.name+' · '+sk.groupName+'\n'+sk.desc+'\n'+effect+'\n'+sk.how;row.root.classList.add('pc-skill-entry');
   if(!grid){const description=document.createElement('span');description.className='pc-skill-effect';description.textContent=lines.filter(l=>!l.elite).map(l=>l.text+(l.live?'':' *')).join(' · ')+(s.level===ELITE?' · '+lines.filter(l=>l.elite).map(l=>l.text.slice(3)).join(' · '):'');row.root.append(description);}
   fillSource(row,'Fill Bar/Base Fill',s.cost?s.points/s.cost:1);
   if(grid){const label=document.createElement('span');label.className='pc-skill-caption';label.textContent=sk.name;row.root.append(label);}
  });list.style.height=Math.ceil(entries.length/columns)*rowHeight+'px';scroll.scrollTop=scrollTop;
  const note=document.createElement('span');note.className='pc-skill-effect pc-skill-note';note.textContent='* 本作暂无对应玩法（投掷物、武器故障等），效果照原版列出。';Object.assign(note.style,{position:'absolute',top:'auto',bottom:'0',left:'0',right:'0',padding:'2px 8px',background:'#0b0c0ccc'});scroll.style.bottom='26px';host.el.append(note);}
  if(!embed)taskBar(data,stage,viewport,'skills',go);stage.dataset.pcScreen='skills';stage.dataset.pcTab=tab;stage.dataset.pcReady='true';viewport.update();
 }
 // 熟练度：原版 72 组，命中 1 点（× globals WeaponSkillProgressRate），Level2 / Level3 阈值；只列本作物品库里有武器的组
 function mastering(v,actor){
  const host=v.get(MSCROLL),tpl=treeAt(data.roots.InventoryScreen,MCONTENT+'/Mastering List/Detailed Mastering Panel');if(!host||!tpl)return;
  const scroll=document.createElement('div');scroll.className='pc-grid-scroll pc-skills-scroll';scroll.dataset.pcScroll='mastering';host.el.append(scroll);
  const list=document.createElement('div');list.className='pc-skills-list';scroll.append(list);
  const rows=MASTERING.map(m=>({m,guns:m.tpls.map(t=>BY_ID[t]).filter(Boolean),pts:actor.mastery?.[m.name]||0})).filter(r=>r.guns.length).sort((a,b)=>b.pts-a.pts||a.m.name.localeCompare(b.m.name));
  const cell=824,columns=Math.max(1,Math.floor(host.box.w/cell)),rowHeight=104;
  rows.forEach(({m,guns,pts},i)=>{const info=masteryInfo(m,pts),cls=SKILLS[weaponClass(guns[0])];
   const row=mountPCUI(data,tpl,list,{box:{x:i%columns*cell,y:Math.floor(i/columns)*rowHeight,w:824,h:100},configure(n,p){sourceDefaults(n,data);if(p===tpl.name)n.active=true;if(n.name==='New Fill'||n.name==='Pointer'||n.name==='Button Image')n.active=false;
    if(p===tpl.name+'/Name')sourceText(n,guns.map(g=>g.short||g.name).slice(0,3).join(' / '));if(p===tpl.name+'/Type')sourceText(n,(cls?.name||'')+' · '+m.name);if(p===tpl.name+'/Level')sourceText(n,'等级 '+info.level);
    if(p===tpl.name+'/Progress')sourceText(n,info.next?Math.floor(pts)+' / '+info.next:'MAX');}});
   fillSource(row,'Fill Bar/Current Fill',info.next?Math.min(1,pts/info.next):1);row.root.dataset.mastering=m.name;row.root.dataset.level=info.level;row.root.title=m.name+'：Level 2 '+m.l2+' 点 / Level 3 '+m.l3+' 点（原版：Level 2 / 3 解锁新的换弹动作，Level 3 可开镜换弹；本作没有这些动作）';
  });list.style.height=Math.ceil(rows.length/columns)*rowHeight+'px';
 }
 if(data)render();else loadPCCharacterUI().then(d=>{data=d;render();}).catch(e=>{if(!closed)stage.textContent='角色界面载入失败：'+e.message;});return {close:exit};
}
