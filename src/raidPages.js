// raidPages.js - 战局背包里的整页页签：技能 / 任务 / 总览直接用大厅那几页（pcSkillsView / pcTasksView / pcOverallView 的 embed 模式），
// 地图在 raidMapView.js。大厅的页自己盖满屏幕、带任务栏；嵌进战局时画在给定的容器里、没有底色、页签由 raidTabs.js 管。
import {settleCareer} from './progression.js';
import {loadPCCharacterUI} from './pcSourceUI.js';
import {ITEMS} from './items.js';
const BY_ID_QUEST=it=>!!ITEMS[it.id]?.quest;   // 任务专用物品

// 本局实时的角色：把存档拷一份，按结算同一套算法 (settleCareer) 把到目前为止练的技能、熟练度加上去。只给人看，不写回存档。
// 经验要到结算才定（撤离状态决定系数），所以等级和经验仍显示开局时的数。
export function liveProfile(raid){
  const p=raid.quests?.p;if(!p)return null;
  raid.trainer.sync(raid.log,raid.t);
  const career=structuredClone(p.career),keep=c=>({xp:c.xp,totals:{...c.totals}}),before=[keep(career),keep(career.scav)],fence=career.dealers?.fence?.rep;
  settleCareer(career,{log:{...raid.log,skills:{...raid.trainer.gain}},kills:raid.kills,result:'live',survivedSec:raid.t},!!raid.scavMode);
  Object.assign(career,before[0]);Object.assign(career.scav,before[1]);if(career.dealers?.fence)career.dealers.fence.rep=fence;
  return {...p,career,loadout:raid.loadout};
}
// 嵌入用的画布。PC：1920×1080 参考画布等比缩放（和 pcViewport.js 一样）。手机：缩放不低于 min（文字才读得清），画布相应变小、内容照锚点收窄；
// 顶上原版页签栏那一条 (top 画布像素) 移出容器，因为手机顶栏已经有页签。（现在手机各页都另外排版，只有 PC 用默认参数。）
export function pageViewport({min=0,top=0}={}){
  return (outer,stage,onLayout=()=>{})=>{
    let width=1920,height=1080,closed=false;
    function update(notify){
      if(closed)return;const w=Math.max(1,outer.clientWidth),h=Math.max(1,outer.clientHeight),scale=Math.max(min,Math.min(w/1920,h/(1080-top)));
      const nw=w/scale,nh=h/scale+top,changed=Math.abs(nw-width)>.01||Math.abs(nh-height)>.01;width=nw;height=nh;
      stage.style.width=width+'px';stage.style.height=height+'px';stage.style.transform='translate(0px,'+(-top*scale)+'px) scale('+scale+')';stage.dataset.scale=scale;
      if(notify&&changed)onLayout();
    }
    const watch=new ResizeObserver(()=>update(true));watch.observe(outer);update(false);
    return {get width(){return width;},get height(){return height;},update:()=>update(false),close(){closed=true;watch.disconnect();}};
  };
}
export async function openRaidPage(raid,id,{host,mobile,go}){
  const embed={host,mobile,go,scav:!!raid.scavMode,viewport:pageViewport(),carried:raid.loadout.allItems().filter(it=>BY_ID_QUEST(it))},none=()=>{};
  go.raid=true;
  if(id==='map')return (await import('./raidMapView.js')).openRaidMap(raid,embed);
  const profile=liveProfile(raid);if(!profile)throw Error('没有角色存档');
  if(id==='achievements')return (await import('./pcAchievementsView.js')).openPCAchievements(profile,none,none,{embed,renderer:raid.renderer,chars:raid.chars,items:raid.items});
  if(mobile){
    const M=await import('./mobileRaidPages.js');
    if(id==='skills')return M.mobileSkills(profile,embed);
    if(id==='tasks')return M.mobileTasks(profile,{...embed,map:raid.quests.map});
    return M.mobileOverall(profile,{host,locale:(await loadPCCharacterUI()).locale});
  }
  if(id==='skills')return (await import('./pcSkillsView.js')).openPCSkills(profile,none,none,{embed});
  if(id==='tasks')return (await import('./pcTasksView.js')).openPCTasks(profile,none,none,{embed});
  return (await import('./pcOverallView.js')).openPCOverall(profile,none,none,{embed,renderer:raid.renderer,chars:raid.chars,items:raid.items});
}
