// 角色经验、原版技能（35 项，ESkillId）与武器熟练度。数据由 tools/build_progression.py 从 globals.json / ch.json 生成。
// 战局里 SkillTrainer 按原版疲劳规则实时把行动换算成技能点（存在 raid.log.skills），结算只入账一次。
import { CONTACTS, LEVEL_COSTS, REWARDS, SKILL_STEP, TRAINING, FENCE, SKILL_LIST, SKILL_RULES, MASTERING } from './progressionData.js';
import { exitStatus } from './careerStats.js';
import { restorePurchases } from './traderStock.js';
import { serviceTradersFrom } from './traderStanding.js';

const thresholds=[];
let xp=0;
for (const cost of LEVEL_COSTS) thresholds.push(xp+=cost);
const bounded=(x,limit=1e12)=>Number.isFinite(x)?Math.min(limit,Math.max(0,x)):0;
const round=x=>Math.round(x*1000)/1000;
export function levelInfo(points) {
  const next=thresholds.findIndex(n=>n>bounded(points));
  const level=next<0?thresholds.length:next;
  return {level,base:thresholds[level-1],next:thresholds[level]??null};
}
export function legacyXP(stats={}) {
  const lv=Math.floor(Math.sqrt(bounded(stats.raids)*3+bounded(stats.extracts)*10+bounded(stats.kills)*5));
  return thresholds[Math.min(lv,thresholds.length-1)];
}

export const SKILLS=Object.fromEntries(SKILL_LIST.map(s=>[s.id,s]));
export const SKILL_GROUPS=['Physical','Combat','Practical','Mental'];
export { MASTERING };
export const ELITE=51;
// 旧版 20 项本地技能 → 原版 id（急救 / 后坐力控制原版已移除，点数作废）
const LEGACY_SKILLS={endurance:'Endurance',strength:'Strength',health:'Health',metabolism:'Metabolism',vitality:'Vitality',search:'Search',
  attention:'Attention',charisma:'Charisma',magDrills:'MagDrills',aim:'AimDrills',rifle:'Assault',smg:'SMG',sniper:'Sniper',shotgun:'Shotgun',
  pistol:'Pistol',dmr:'DMR',lmg:'LMG',launcher:'Launcher'};
// 武器类别 → 原版武器技能
export function weaponClass(def) {
  if(def?.cat==='knife')return 'Melee';if(def?.cat==='grenade')return 'Throwing';
  const sub=(def?.sub||'').toLowerCase(),name=(def?.name||'')+(def?.model||'');
  if(/revolver/.test(sub)||/RSH12|MTs-255|Chiappa/i.test(name))return 'Revolver';
  for(const [word,key] of [['pistol','Pistol'],['shotgun','Shotgun'],['smg','SMG'],['submachine','SMG'],['sniper','Sniper'],['bolt','Sniper'],['marksman','DMR'],['machine','LMG'],['launcher','Launcher']])if(sub.includes(word))return key;
  return 'Assault';
}
const masteryIndex=new Map();for(const m of MASTERING)for(const t of m.tpls)masteryIndex.set(t,m);
export const masteryOf=def=>masteryIndex.get(def?.id)||null;
export function masteryInfo(m,points){
  const v=bounded(points);if(!m)return {level:0,points:v};
  const level=v>=m.l3?3:v>=m.l2?2:v>0?1:0;
  return {level,points:v,next:level<2?m.l2:level<3?m.l3:null};
}
// 声望以 0.01 为单位存入档案，查表档位最低 -7，最高 6。
export function fenceRules(c){
  const standing=c?.dealers?.fence?.rep??0;
  const tier=Math.min(6,Math.max(-7,Math.floor(standing/100)));
  return {tier,...FENCE[tier]};
}
export function scavHostile(rules,boss,provoked=false){
  return provoked || !rules || (boss?rules.HostileBosses:rules.HostileScavs);
}
// Scav 的撤离点照离线端 (ScavExfiltrationClaim 0x2f056b0 / 名单 0xe5b4f0): 个数 = Fence 档位的 AvailableExits；按离出生点从远到近排，
// 每次在前面 (int)(剩下个数 × .5 + .9) 个里随机抽一个。只有抽到的归这个 Scav，都开着；没抽到的不进名单。
// 没有 rules = 没有原版出生点数据的图上的 PMC：全列，随机关一个
export function selectExits(exits,rules,rng=Math.random,from=null){
  const out=exits.map(e=>({...e,open:true})),pick=n=>Math.min(n-1,Math.floor(rng()*n));
  if(!rules){if(out.length>1)out[pick(out.length)].open=false;return out;}
  const far=e=>from?Math.hypot(e.x-from.x,e.y-from.y,e.z-from.z):0,pool=out.slice().sort((a,b)=>far(b)-far(a)),mine=new Set();
  for(let i=0;i<rules.AvailableExits && pool.length;i++)mine.add(pool.splice(pick(Math.floor(pool.length*.5+.9)),1)[0]);
  return out.filter(e=>mine.has(e));
}
// 武器动作 → 该类武器技能的原始点数（命中 WeaponShotAction / 换弹 / 查膛）；熟练度每命中 1 点
export function weaponPractice(log,def,action,n=1){
  const key=weaponClass(def),values=SKILLS[key]?.actions||SKILLS.Assault.actions;
  log.classes[key]=(log.classes[key]||0)+(values[action]||0)*n;
  if(action==='WeaponShotAction'){const m=masteryOf(def);if(m)(log.mastery??={})[m.name]=(log.mastery[m.name]||0)+n;}
}
const skillCost=level=>Math.min(SKILL_STEP,10*(level+1));
const skillCap=Array.from({length:ELITE},(_,i)=>skillCost(i)).reduce((a,b)=>a+b,0);
export function skillInfo(value) {
  let points=bounded(value,skillCap),level=0;
  while(level<ELITE && points>=skillCost(level))points-=skillCost(level++);
  return {level,points:round(points),cost:level===ELITE?0:skillCost(level)};
}
export const skillLevel=(c,id)=>skillInfo(c?.skills?.[id]).level;
// 每项效果的当前数值（小数，0.05 = 5%），含精英加成
export function skillValues(c){
  const fx={},weapon={};
  for(const s of SKILL_LIST){
    const L=skillLevel(c,s.id),rows=[...s.effects.map(([k,v])=>[k,v*L]),...(L>=ELITE?s.elite.filter(e=>e[0]).map(([k,v])=>[k,v]):[])];
    for(const [k,v] of rows){if(!k)continue;if(s.weapon)(weapon[s.id]??={})[k]=((weapon[s.id]||{})[k]||0)+v;else fx[k]=(fx[k]||0)+v;}
  }
  return {fx,weapon};
}
export const isElite=(c,id)=>skillLevel(c,id)>=ELITE;
// 战局用的倍率（键名沿用旧接口：player.js / raid.js / trading.js 读这些）
export function skillEffects(career) {
  const {fx,weapon}=skillValues(career),f=k=>fx[k]||0;
  const out={endurance:1+f('stamina'),strength:1+f('jumpStamina'),jump:1+f('jumpHeight'),speed:1+f('moveSpeed'),
    metabolism:1+f('energyDrain'),hydrationDrain:1+f('hydrationDrain'),health:1,vitality:1,
    bleedChance:Math.max(0,1+f('bleedChance')),fractureChance:Math.max(0,1+f('fractureChance')),painChance:Math.max(0,1+f('painChance')),
    food:1+f('foodEffect'),painkiller:1+f('painkiller'),search:1/((1+f('lootSpeed'))*(1+f('searchSpeed'))),
    firstAid:1,surgery:1/(1+f('surgerySpeed')),magDrills:1/(1+f('magCheck')),aim:1+f('aimSpeed'),melee:f('melee'),throwForce:f('throw'),recoil:1,charisma:1,
    reload:{},switch:{},doubleMastery:{},attentionElite:isElite(career,'Attention'),charismaElite:isElite(career,'Charisma'),
    noDehydrationDamage:isElite(career,'Metabolism'),
    malfFix:1+f('malfFix'),malfElite:isElite(career,'TroubleShooting'),gunCare:-f('durLoss')};   // 排除故障速度 / 不用检视就认出类型、同类故障几率降低 / 武器耐久少掉
  for(const s of SKILL_LIST)if(s.weapon){const w=weapon[s.id]||{};out[s.id]=1+(w.recoil||0);out.reload[s.id]=1+(w.reload||0);out.switch[s.id]=1+(w.switch||0);out.doubleMastery[s.id]=isElite(career,s.id);}
  return out;
}
export function train(c,id,points) {
  if(SKILLS[id] && points>0)c.skills[id]=round(bounded((c.skills[id]||0)+points,skillCap));
}
// 任务奖励「技能 +N 级」：按当前等级往上补 N 级所需的点数（原版：低等级时领取得到的点数少）
export function addSkillLevels(c,id,n){
  if(!SKILLS[id]||!(n>0))return false;
  let {level}=skillInfo(c.skills[id]),add=0;
  for(let i=0;i<n && level+i<ELITE;i++)add+=skillCost(level+i);
  train(c,id,add);return true;
}
// 原版疲劳：每项技能在一个窗口内（200 s 没有获得点数就重置）首点 130%，之后 100%，4 点后迅速衰减
export class SkillTrainer {
  constructor(){this.prev={};this.win={};this.gain={};}
  add(id,points,t=0,rated=false){
    const s=SKILLS[id];if(!s||!(points>0))return 0;
    // rated = 依赖比例带来的点数（耐力→健康、专注→魅力…），已按主技能算过疲劳，直接入账
    let left=rated?0:points*(s.weapon?SKILL_RULES.weaponRate:SKILL_RULES.progressRate),got=rated?points:0;
    const w=this.win[id]??={n:0,last:-1e9};if(!rated && t-w.last>SKILL_RULES.fatigueReset)w.n=0;
    while(left>1e-12){
      const i=Math.floor(w.n),e=w.n<SKILL_RULES.freshPoints?SKILL_RULES.freshEffect:SKILL_RULES.fatigue[i-1]??SKILL_RULES.minEffect;
      const step=Math.min(left,i+1-w.n);got+=step*e;w.n+=step;left-=step;
      if(e<=SKILL_RULES.minEffect){got+=left*e;w.n+=left;left=0;}
    }
    if(!rated)w.last=t;this.gain[id]=(this.gain[id]||0)+got;
    for(const d of TRAINING.dependent[id]||[])this.add(d.SkillId,got*d.Ratio,t,true);
    return got;
  }
  // 由战局记录（累计计数）算出各技能的原始点数，和上次同步的差额按疲劳入账
  sync(log,t=0){
    const a=log,raw={
      Endurance:(a.distance-a.running)*TRAINING.walk+a.running*TRAINING.run,
      Vitality:a.hurt*TRAINING.damage+(a.bleedFx||0)*TRAINING.negative,
      StressResistance:(a.painFx||0)*TRAINING.painFx+(a.lowHP||0)*TRAINING.lowHP,
      Metabolism:a.water/TRAINING.hydration+a.food/TRAINING.energy,
      Attention:a.found*TRAINING.findSeen+a.picked*TRAINING.findNew,
      Perception:a.picked*TRAINING.uniqueLoot,
      Search:a.searches*TRAINING.search+a.found*TRAINING.find,
      MagDrills:a.checks*TRAINING.check+a.loaded*TRAINING.load+a.unloaded*TRAINING.unload,
      AimDrills:(a.aimHits||0)*TRAINING.aim,CovertMovement:(a.crouchDist||0)*TRAINING.covert,
      Strength:(a.meleeHits||0)*.25+(a.throws||0)*.25,   // 近战打中人 / 扔一颗手雷 (离线端 SkillsSettings.Strength.FistfightAction / ThrowAction)
      Throwing:(a.throws||0)*1.75,   // SkillsSettings.Throwing.ThrowAction
      Surgery:(a.surgeries||0)*TRAINING.surgery,TroubleShooting:(a.malfFixes||0)*35.2,...a.classes};   // 35.2 = 离线端 TroubleShooting.SkillPointsPerMalfFix
    for(const [id,v] of Object.entries(raw)){const d=bounded(v)-(this.prev[id]||0);if(d>1e-9){this.add(id,d,t);this.prev[id]=bounded(v);}}
  }
}
export const COUNTERS={kills:'击杀敌人',extracts:'成功撤离',searches:'完成搜索',found:'搜出物品',hits:'射击命中',distance:'行进距离（米）',scav:'Scav 撤离',healed:'恢复生命值',reloads:'完成换弹'};
function actorFrom(data,stats) {
  const c={xp:data?.xp==null?legacyXP(stats):bounded(data.xp),skills:{},totals:{},mastery:{}};
  for(const k of Object.keys(SKILLS))c.skills[k]=bounded(data?.skills?.[k],skillCap);
  for(const [old,id] of Object.entries(LEGACY_SKILLS))if(data?.skills && Object.hasOwn(data.skills,old) && !Object.hasOwn(data.skills,id))c.skills[id]=bounded(data.skills[old],skillCap);
  for(const k of Object.keys(COUNTERS))c.totals[k]=bounded(data?.totals?.[k]);
  for(const [k,v] of Object.entries(data?.mastery||{}))if(masteryIndex.size && bounded(v)>0)c.mastery[k]=bounded(v);
  return c;
}
// 旧档的经验、技能保留给 PMC。Scav 独立训练，共用商人和仓库。魅力在原版是 PMC / Scav 共用的。
export function careerFrom(data,stats={}) {
  const c={...actorFrom(data,stats),scav:actorFrom(data?.scav),dealers:{},serviceTraders:serviceTradersFrom(data?.serviceTraders)};
  for(const id of Object.keys(CONTACTS)){
    const s=data?.dealers?.[id];
    c.dealers[id]={turnover:bounded(s?.turnover),rep:id==='fence' && Number.isFinite(s?.rep)?Math.max(-700,Math.min(600,s.rep)):bounded(s?.rep,600),done:Math.floor(bounded(s?.done)),
      active:s?.active===true,baseline:bounded(s?.baseline)};
    const purchases=restorePurchases(s?.purchases,id);
    if(purchases)c.dealers[id].purchases=purchases;
  }
  return c;
}
// 一次击杀的经验，照离线端 0x1557fc0: 基础 + 爆头 (基础 × 倍率，取整) + 连杀 (基础 × combo[第几个 − 1]%，封顶最后一档，取整)
// k: {pmc, role, part}；n: 本局第几个击杀 (含这个)。首领 / 护卫的基础分是服务端 Bot 资料里的奖励值 (experience.reward)
// 迷宫: 塔吉拉 2450 = 离线端 SavagebossTagillaAgroProfile; 基拉那份写的 −1 (没填), 用普通基拉的
// SPT 3.9.8 bots/types/<角色>.json；Bot 资料是服务端数据，离线端客户端里没有。没列的角色按普通 Bot 55
export const KILL_REWARD = { bossGluhar: 2650, followerGluharAssault: 250, followerGluharSecurity: 325, followerGluharScout: 200,   // Glukhar 一伙这四个数是网页摘要读出的, 没逐字核对
  bossKilla: 2200, bossTagilla: 2450, bossTagillaAgro: 2450, bossKillaAgro: 2200, bossKojaniy: 2100, followerKojaniy: 300,
  exUsec: 225, bossKnight: 2300, followerBigPipe: 2100, followerBirdEye: 2100, bossZryachiy: 0, followerZryachiy: 0,
  bossSanitar: 2700, followerSanitar: 350, sectantPriest: 2900, sectantWarrior: 800, bossKolontay: 3000, followerKolontaySecurity: 450 };
export function killXP(k,n){
  const base=k.pmc?REWARDS.pmc:KILL_REWARD[k.role]??REWARDS.kill;
  const head=k.part==='head'?Math.trunc(base*(k.pmc?REWARDS.pmcHead:REWARDS.botHead)):0, streak=Math.trunc(REWARDS.combo[Math.max(0,Math.min(REWARDS.combo.length-1,n-1))]/100*base);
  return {base,head,streak};
}
// 本局全部击杀。list = RaidTally.victims (按先后)；没有明细时 (旧调用) 按 count 个普通 Bot、不算爆头
export function killsXP(list,count=0){
  const out={base:0,head:0,streak:0};
  (list||Array.from({length:count},()=>({}))).forEach((k,i)=>{const x=killXP(k,i+1);out.base+=x.base;out.head+=x.head;out.streak+=x.streak;});
  return out;
}
export function raidLog() {
  return {distance:0,running:0,crouchDist:0,jumps:0,hurt:0,healed:0,treated:0,water:0,food:0,found:0,searches:0,
    picked:0,checks:0,loaded:0,unloaded:0,aimShots:0,aimHits:0,friendlyKills:0,bossKills:0,reloads:0,shots:0,hits:0,
    painFx:0,bleedFx:0,lowHP:0,surgeries:0,classes:{},mastery:{}};
}
// HUD 只预览局内分。入账、撤离倍率与藏身处加成统一由 settleCareer 处理。
export function lootXP({found=0,searches=0,picked=0},attentionElite=false){
  return (found*12+searches*25+picked*8)*(attentionElite?2:1);
}
export function recoveryXP({healed=0,food=0,water=0},start=0){
  return start+healed*REWARDS.heal+food*REWARDS.food+water*REWARDS.water;
}
// 藏身处加成（hideout.js 的 xpRate / skillBoost，由 main.js 注入，避免循环依赖）：PMC 的额外经验（图书馆等 ExperienceRate）、技能组升级加速（射击场 / 空气过滤 / 图书馆…）
let HIDEOUT_BONUS=null;
export function bindHideoutBonus(fn){HIDEOUT_BONUS=fn;}
// 转移: 离线端 TestGlobals exp.match_end 的 transit_exp_reward / transit_mult, (局内经验 + 300) × 第几次转移的系数。表里的说明写着「先加奖励再乘系数」; 拿第几个系数没有反汇编到, 按「连着的第 n 次转移用第 n 个」定
export const TRANSIT_XP=300, TRANSIT_MULT=[1,2,2.8,3.5,4.2,4.8,5.4,6,6.5,7.1,7.6,8.1,8.5,9,9.5,10,10.6];
export function settleCareer(profile,raid,scav=false,victims=null) {
  const c=scav?profile.scav:profile;
  const a={...raidLog(),...raid.log}, survived=raid.result==='extracted', kills=bounded(raid.kills);
  const before=levelInfo(c.xp).level, old={...c.skills};
  const events={...a,kills,extracts:Number(survived),scav:Number(survived && scav)};
  for(const k of Object.keys(c.totals))c.totals[k]=round(c.totals[k]+bounded(events[k]));
  if(scav && survived)profile.totals.scav++;
  const fence=profile.dealers.fence,previous=fence.rep,fx=skillEffects(profile);
  // 撤离奖励和误杀扣分在本地平衡。精英魅力：Fence 声望惩罚减半（原版 FenceStandingLossDiscount）
  const penalty=(a.friendlyKills*10+a.bossKills*20)*(fx.charismaElite?.5:1);
  if(scav)fence.rep=Math.max(-700,Math.min(600,Math.round(previous+(survived?3:0)-penalty)));
  const standing=fence.rep-previous;
  const searchXP=lootXP(a,skillEffects(c).attentionElite);
  const kx=killsXP(victims,kills), killTotal=kx.base+kx.head+kx.streak;
  const action=recoveryXP(a,killTotal+searchXP)+Math.min(300,Math.floor(a.distance/5));
  const hb=!scav&&HIDEOUT_BONUS?HIDEOUT_BONUS:null;
  // 离线端 TestGlobals exp.match_end: 先定撤离状态，(局内经验 + 固定奖励) × 系数。幸存 +300 ×1.5 / 匆匆逃离 +200 ×.5 / 阵亡 ×.75 / 失踪 +200 ×.75
  const status=exitStatus(raid,action),[bonus,mult]={survived:[REWARDS.survived_exp_reward,REWARDS.survivedMult],runs:[REWARDS.runner_exp_reward,REWARDS.runnerMult],
    kia:[0,REWARDS.killedMult],mia:[REWARDS.mia_exp_reward,REWARDS.miaMult],left:[0,REWARDS.leftMult??0],transit:[TRANSIT_XP,TRANSIT_MULT[Math.max(1,Math.min(TRANSIT_MULT.length,raid.legs||1))-1]]}[status], extra=1+(hb?.xp()||0);
  const earned=Math.round((action+bonus)*mult*extra);
  c.xp+=earned;
  let gains=a.skills;
  if(!gains){const t=new SkillTrainer();t.sync(a,0);gains=t.gain;}
  // 魅力原版是 PMC 与 Scav 共用：记到 PMC
  for(const [id,n] of Object.entries(gains))train(id==='Charisma'?profile:c,id,n*(1+(hb?.skill(id)||0)));
  const fxSelf=skillEffects(c);
  for(const [name,n] of Object.entries(a.mastery||{})){
    const m=MASTERING.find(x=>x.name===name),cls=m&&weaponClass({id:m.tpls[0]});
    c.mastery[name]=round(bounded((c.mastery[name]||0)+n*SKILL_RULES.masteringRate*(fxSelf.doubleMastery[cls]?2:1)));
  }
  const raised=Object.keys(SKILLS).filter(k=>skillInfo(c.skills[k]).level>skillInfo(old[k]).level);
  // action = 局内经验 (不含撤离奖励, 判「匆匆逃离」用); exp = 角色总览统计的经验分项 (原版 expKill / expLoot / expHeal / expSurvive), careerStats.js
  const exp={kill:killTotal,killBase:kx.base,killHead:kx.head,killStreak:kx.streak,loot:searchXP,heal:recoveryXP(a)};exp.survive=Math.max(0,earned-action);
  return {earned,before,standing,level:levelInfo(c.xp).level,raised,action,exp,match:{status,bonus,mult,extra}};
}
