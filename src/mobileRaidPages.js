// mobileRaidPages.js - 手机上战局背包的技能 / 任务 / 总览页。PC 原版这几页整块缩小后字只有 5–7 px、栏位还会互相压住，
// 所以按真实像素重排（和 mobileRaidLayout.js 同一个例外），数据、名称、图标和 PC 页用同一份。
import {SKILLS,SKILL_GROUPS,skillInfo,levelInfo,MASTERING,masteryInfo,weaponClass} from './progression.js';
import {skillLines} from './pcSkillsView.js';
import {activeRows} from './pcTasksView.js';
import {renderJournal} from './pcStoryJournal.js';
import {questDetail,mapText} from './pcQuestTab.js';
import {questState,QUEST_STATUS_TEXT} from './quests.js';
import {dashboard,STAT_GROUPS,LABELS,statRow,spaced,hoursText,clockText,pct,kdText} from './careerStats.js';
import {TRADER_SOURCE} from './traderSource.js';
import {TRADER_PORTRAITS} from './traderPortraits.js';
import {BY_ID,ITEMS} from './items.js';
import {settings} from './settings.js';
import {el,fmt} from './ui.js';

const ICONS=new URL('../assets/frontend/character/pc-ui/skills/',import.meta.url),TRADERS=new URL('../assets/frontend/traders/',import.meta.url);
const text=(tag,cls,value)=>{const n=el(tag,cls);n.textContent=value;return n;};
const bar=(ratio,cls='')=>{const b=el('div','mp-bar '+cls),i=el('i');i.style.width=Math.max(0,Math.min(1,ratio))*100+'%';b.append(i);return b;};
const picture=(src,cls)=>{const i=new Image();i.className=cls;i.src=src;i.alt='';i.draggable=false;i.loading='lazy';return i;};
const button=(label,run,on)=>{const b=text('button','mp-chip',label);b.type='button';b.onclick=run;if(on!=null)b.setAttribute('aria-pressed',String(on));return b;};
// 一页：上面一条工具栏，下面可以上下滑的内容
function page(host){const head=el('div','mp-head'),body=el('div','mp-body');body.dataset.pcScroll='page';host.append(head,body);return {head,body};}
function levelBox(actor,label){
  const info=levelInfo(actor.xp),base=info.base||0,box=el('div','mp-level');
  box.append(text('b','',info.level+' 级'),bar(info.next===null?1:(actor.xp-base)/(info.next-base)),text('small','',label+' · '+(info.next===null?'已达最高等级':'距离升级 '+fmt(info.next-actor.xp))));return box;
}

export function mobileSkills(profile,{host,scav}){
  const {head,body}=page(host),actor=scav?profile.career.scav:profile.career,points=id=>id==='Charisma'?profile.career.skills.Charisma:actor.skills[id];
  let tab='skills',group='',sort=1,open=null;
  function render(){
    head.replaceChildren(button('技能',()=>{tab='skills';render();},tab==='skills'),button('熟练度',()=>{tab='mastering';render();},tab==='mastering'),levelBox(actor,scav?'Scav':'PMC'));
    if(tab==='skills')head.append(button(group?Object.values(SKILLS).find(s=>s.group===group).groupName:'全部技能',()=>{const all=['',...SKILL_GROUPS];group=all[(all.indexOf(group)+1)%all.length];render();}),
      button(['按名称','按等级'][sort],()=>{sort=1-sort;render();}));
    const list=el('div','mp-grid');body.replaceChildren(list);
    if(tab==='skills'){
      const rows=Object.values(SKILLS).filter(s=>!group||s.group===group).sort((a,b)=>sort&&(points(b.id)||0)-(points(a.id)||0)||a.name.localeCompare(b.name,'zh'));
      for(const s of rows){
        const i=skillInfo(points(s.id)),row=el('button','mp-row'),mid=el('span','mp-mid');row.type='button';row.dataset.skill=s.id;row.dataset.level=i.level;
        mid.append(text('strong','',s.name),bar(i.cost?i.points/i.cost:1),text('small','',i.cost?i.points.toFixed(1)+' / '+i.cost:'MAX'));
        row.append(picture(new URL(s.icon,ICONS).href,'mp-icon'),mid,text('b','mp-lv',String(i.level)));
        if(open===s.id){row.classList.add('open');const more=el('span','mp-more');more.append(text('span','',s.desc));for(const l of skillLines({skills:{[s.id]:points(s.id)}},s.id))more.append(text('span',l.elite&&!l.active?'off':'',l.text+(l.live?'':'（本作暂无对应玩法）')));row.append(more);}
        row.setAttribute('aria-expanded',String(open===s.id));row.onclick=()=>{open=open===s.id?null:s.id;render();};list.append(row);
      }
    }else{
      const rows=MASTERING.map(m=>({m,guns:m.tpls.map(t=>BY_ID[t]).filter(Boolean),pts:actor.mastery?.[m.name]||0})).filter(r=>r.guns.length).sort((a,b)=>b.pts-a.pts||a.m.name.localeCompare(b.m.name));
      for(const {m,guns,pts} of rows){const i=masteryInfo(m,pts),row=el('div','mp-row'),mid=el('span','mp-mid');row.dataset.mastering=m.name;
        mid.append(text('strong','',guns.map(g=>(g.short||g.name).trim()).slice(0,2).join(' / ')),bar(i.next?pts/i.next:1),text('small','',(SKILLS[weaponClass(guns[0])]?.name||'')+' · '+(i.next?Math.floor(pts)+' / '+i.next:'MAX')));row.append(mid,text('b','mp-lv',String(i.level)));list.append(row);}
    }
  }
  render();return {close(){}};
}

export function mobileTasks(profile,{host,map,carried=[]}){
  const {head,body}=page(host);let open=null;
  const journal={};
  let story=false,sideTop=0;
  function switchTab(next){
    if(next===story)return;
    if(story){
      journal.listTop=body.querySelector('[data-pc-scroll="story-chapters"]')?.scrollTop;
      journal.detailTop=body.querySelector('[data-pc-scroll="story-detail"]')?.scrollTop;
    }else sideTop=body.scrollTop;
    story=next;render();body.scrollTop=story?0:sideTop;
  }
  function render(){
    const rows=activeRows(profile),here=t=>t.objectives.some(o=>(o.zones||[]).some(z=>z.m===map)||(o.spawns||[]).some(s=>s.m===map));
    rows.sort((a,b)=>here(b.t)-here(a.t));
    const kept=questState(profile).items,names=list=>list.map(it=>(ITEMS[it.id]?.short||ITEMS[it.id]?.name||it.id).trim()+' ×'+(it.n||it.count||1)).join('、');
    const main=button('主线任务',()=>switchTab(true),story),side=button('进行中的任务',()=>switchTab(false),!story);
    main.dataset.taskType='story';side.dataset.taskType='side';
    head.replaceChildren(main,side,text('small','','任务物品：'+(carried.length?'身上 '+names(carried):'身上没有')+(kept.length?' · 仓库 '+names(kept):'')));
    body.classList.toggle('mp-journal',story);
    if(story){body.replaceChildren();renderJournal(body,profile,journal);return;}
    const list=el('div','mp-list');body.replaceChildren(list);
    if(!rows.length)list.append(text('p','mp-empty','无进行中的任务'));
    for(const {t,s,pct:p} of rows){
      const row=el('button','mp-row mp-task'),mid=el('span','mp-mid'),dealer=TRADER_SOURCE.traders[t.trader],face=TRADER_PORTRAITS[t.trader]?.file||dealer?.portrait||'ui/default_avatar.png';row.type='button';row.dataset.quest=t.id;row.dataset.status=s;
      mid.append(text('strong','',t.name),text('small','',(dealer?.name||'')+' · '+mapText(t)+(here(t)?' · 本图有目标':'')));
      const right=el('span','mp-right');right.append(text('small',s==='ready'?'ready':'',QUEST_STATUS_TEXT[s]),bar(p),text('small','',Math.round(p*100)+'%'));
      row.append(picture(new URL(face,TRADERS).href,'mp-icon'),mid,right);row.setAttribute('aria-expanded',String(open===t.id));row.onclick=()=>{open=open===t.id?null:t.id;render();};list.append(row);
      if(open===t.id){const d=questDetail(profile,t,()=>{});d.classList.add('mp-detail');list.append(d);}
    }
  }
  render();return {close(){},render};
}

const MAPS={interchange:'立交桥',customs:'海关',factory4_day:'工厂',factory4_night:'工厂（夜间）',woods:'森林',labs:'实验室',shoreline:'海岸线',reserve:'储备站',ground_zero:'中心区',ground_zero_high:'中心区', streets:'塔科夫街区', lighthouse:'灯塔', icebreaker: '破冰船', labyrinth: '迷宫' };
const GROUP={'Common stats':'基本统计','Health and physical conditions':'健康和生理状况',LOOT:'物资',BattleCategory:'战斗'};
export function mobileOverall(profile,{host,locale={}}){
  const {head,body}=page(host);let tab='overall';
  function render(){
    const s=profile.stats,d=dashboard(s,tab);
    head.replaceChildren(...[['overall','总览'],['pmc','PMC'],['scav','SCAV']].map(([k,l])=>{const b=button(l,()=>{tab=k;render();},tab===k);b.dataset.pcCommand='overall-tab-'+k;return b;}),text('strong','mp-name',settings.nickname),levelBox(profile.career,profile.side||'PMC'));
    const cells=[['战局数',spaced(d.raids)],['幸存',spaced(d.survived)],['阵亡',spaced(d.kia)],['失踪',spaced(d.mia)],['擅离',spaced(d.left)],['击杀',spaced(d.kills)],['在线',hoursText(d.online)],
      ['匆匆逃离',spaced(d.runs)],['幸存率',pct(d.survivalRate)+'%'],['平均存活',clockText(d.avgLifetime)],['连续幸存',spaced(d.maxStreak)],['擅离率',pct(d.leaveRate)+'%'],['杀敌/死亡',kdText(d.kd)],['局内总时长',hoursText(d.lifetime)]];
    const board=el('div','mp-board');for(const [k,v] of cells){const c=el('span');c.append(text('b','',v),text('small','',k));board.append(c);}
    const cols=el('div','mp-cols');
    for(const [title,rows] of STAT_GROUPS){const sec=el('section');sec.append(text('h3','',GROUP[title]||title));
      for(const [key,type] of rows){const r=statRow(s,profile,key,type,{mapName:m=>MAPS[m]||m}),line=el('p');line.append(text('span','',locale[key]??LABELS[key]??key),text('b','',r.text));sec.append(line);}cols.append(sec);}
    body.replaceChildren(board,cols);
  }
  render();return {close(){}};
}
