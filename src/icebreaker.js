// Icebreaker adapter for the existing real interaction picker and door library.
// Server-only values remain missing until configurePasscodes receives a source.
import { IcebreakerLogic } from './icebreakerLogic.js';
import { pickTarget } from './pick.js';
import { playMechanism } from './switches.js';
import { blastHeard, mechanismDoor } from './hearing.js';
import { IcebreakerHints } from './icebreakerHints.js';
import { IcebreakerActions, withIcebreakerRepairs } from './icebreakerActions.js';
import { IcebreakerActionWorld } from './icebreakerActionWorld.js';
import { ITEMS } from './items.js';
import { consumeOne, spendKey } from './keyUsage.js';
import { SourceQuestBridge } from './sourceQuest.js';
import { ICEBREAKER_QUEST_HOOKS } from './icebreakerQuestData.js';
import { IcebreakerWaves } from './icebreakerWaves.js';
import { IcebreakerFlight } from './icebreakerFlight.js';
import { ICE_ACTOR_ROWS, ICE_SCENE } from './icebreakerSceneRows.js';

// Icebreaker scene 704: only the four local handle/chain operations.
const handleCues={
  22827:'chain_door_try_open',23046:'chain_door_try_open_after_explosion',
  23191:'frozen_door_open_1',23024:'frozen_door_open_2'
};

export class Icebreaker {
  constructor(data, world=null, doors=null) {
    this.data=data; this.world=world; this.lib=doors; this.nodes=[]; this.readers=[]; this.alarms=[];
    this.sounds=new Set();
    this.fired=new Map(); this.raid=null; this.dialog=null;this.handlesFlare=true;
    this.waves=new IcebreakerWaves();
    this.terminals=data.terminals.map(t=>{const {door,...rest}=t;return {...t,pickNode:{...rest,targetDoor:door,x:t.p[0],y:t.p[1],z:t.p[2],boxes:[t.box],tip:'输入门禁密码'}};});
    this.logic=new IcebreakerLogic(data,{
      event:e=>this.fired.set(e.name,e.time),
      exfilStatus:()=>this.raid?.seeExit?.(),
      canInteract:t=>this.canInteract(t.mono),
      unlockDoor:(id,terminal)=>{
        const d=this.lib?.list.find(d=>d.id===id); if(!d)return false;
        // The door plays its own opening sound; only the reader needs feedback.
        if(d.locked)this.playAction('passcode_correct',terminal);
        d.locked=false;
        if(d.target<.5 && d.toggle())mechanismDoor(this.raid,d.o);
        return true;
      }
    });
    const actions=data.actions&&withIcebreakerRepairs(data.actions);
    this.actionNodes=(actions?.nodes||[]).map(n=>({...n,x:n.p[0],y:n.p[1],z:n.p[2],boxes:[n.box],tip:n.tip||({22827:'尝试打开链条门',23117:'安装聚能炸药',23046:'打开链条门',23019:'使用喷灯融雪',23191:'转动舱门手柄',23024:'打开舱门'})[n.mono]}));
    this.questBridge=new SourceQuestBridge('icebreaker',ICEBREAKER_QUEST_HOOKS.handlers,{questRaid:()=>this.raid?.quests});
    this.doorQuestHooks=[];
    if(actions)this.actions=new IcebreakerActions(actions,{
      event:e=>{this.fired.set(e.name,e.time);this.actionWorld?.event(e);},
      canInteract:n=>this.canInteract(n.mono),hasItem:id=>!!this.raid?.keyItem?.(id),
      repairEnabled:n=>this.repairEnabled(n),
      openSwitch:n=>{if(handleCues[n.mono])this.playAction(handleCues[n.mono],n);},
      consumeItem:id=>this.consumeActionItem(id,false),consumeKey:id=>this.consumeActionItem(id,true),
      canContinuePlant:n=>{const p=this.raid?.player,s=this.plantStart;return !!(p&&s&&!p.body.dead&&Math.hypot(p.x-s.x,p.y-s.y,p.z-s.z)<.02&&this.canInteract(n.mono));},
      plantStarted:plant=>{const p=this.raid?.player;if(p){this.plantStart={x:p.x,y:p.y,z:p.z,mono:plant.mono};this.showProgress();}},
      plantEnded:r=>{
        if(r.ok&&r.repair)this.playAction('electric_shield_repair_done',this.actions.nodes.get(this.plantStart?.mono));
        this.plantStart=null;this.removeProgress();this.raid?.hud?.info?.flash?.(r.repair?(r.ok?'控制面板已修复':'修理已中止'):(r.ok?'炸药已安装':'安装已中止'));
      },
      unlockDoor:id=>{const d=this.lib?.list.find(d=>d.id===id);if(d)d.locked=false;},
      objects:g=>this.actionWorld?.objects(g),
      questCondition:q=>this.notifyQuestCondition(q),
      explosion:q=>{
        this.explosionEvidence={...q,time:this.actions.time};
        const n=this.actions.nodes.get(this.actions.data.c4.node);
        blastHeard(this.raid,n?.p);
        // The chain recording includes its own delayed response to the blast.
        this.playAction('IB_chain_door_explosion',n);
        this.playAction('IB_chain_door_explosion_reaction',n);
      }
    });
    this.setupActionWorld();
    // The solo raid never plays Icebreaker_cutscene_01. Its skinned actors are
    // absent, but their rigid child renderers were packed with the static map.
    // Own just those rows for the lifetime of this map, not a single raid.
    if (world?.mapKey === 'icebreaker' && world.setHiddenRows &&
        !world.setHiddenRows(this, ICE_ACTOR_ROWS, ICE_SCENE)) {
      console.warn('Icebreaker cast rows do not match the map; leaving static instances unchanged');
    }
  }
  get time(){return this.logic.time;}
  playAction(cue,n){
    const r=this.raid;
    if(!n||!r||r.ended||r.player?.body?.dead)return;
    const v=playMechanism(r.audio??this.audio,cue,n.p,r.player);
    if(!v?.stop)return;
    this.sounds.add(v);
    v.addEventListener?.('ended',()=>this.sounds.delete(v),{once:true});
  }
  configurePasscodes(config){this.logic.configurePasscodes(config);}
  reset(audio){this.stop();this.audio=audio;this.raid=null;this.fired.clear();this.logic.reset();this.actions?.reset();this.questBridge?.reset();this.questEvents=[];this.explosionEvidence=null;this.setupActionWorld();this.hints?.update(this.logic.raidPasscodes);}
  setupActionWorld(){if(this.data.actions&&!this.actionWorld&&this.world)this.actionWorld=new IcebreakerActionWorld(this.data.actions,this.world,this.lib?.nav?.map);}
  notifyQuestCondition(q){const result=this.questBridge.apply(q);(this.questEvents||=[]).push({...q,time:this.actions?.time??this.time,result});return result;}
  attachQuestDoors(){
    if(this.doorQuestHooks.length)return;
    for(const row of ICEBREAKER_QUEST_HOOKS.doors){
      const door=this.lib?.list.find(d=>d.id===row.door);if(!door)continue;
      const previous=door.onOpen,owner=this;
      const hook=function(...args){
        previous?.apply(this,args);
        if(!owner.raid||owner.raid.ended||owner.raid.player?.body?.dead)return;
        for(const event of row.events)for(const q of ICEBREAKER_QUEST_HOOKS.handlers)if(q.event===event)owner.notifyQuestCondition(q);
      };
      door.onOpen=hook;this.doorQuestHooks.push({door,previous,hook});
    }
  }
  detachQuestDoors(){for(const {door,previous,hook} of this.doorQuestHooks)if(door.onOpen===hook)door.onOpen=previous;this.doorQuestHooks.length=0;}
  consumeActionItem(id,key){
    const R=this.raid,it=R?.keyItem?.(id);if(!it||!R.loadout.allItems().includes(it))return false;
    if(R.ended||R.player?.body?.dead)return false;
    return key ? ITEMS[it.id]?.uses>0 && spendKey(R.loadout,it)!==null : consumeOne(R.loadout,it);
  }
  repairEnabled(n){
    const R=this.raid,q=R?.quests;
    if(!R||R.ended||R.player?.body?.dead||q?.scav||q?.map!=='icebreaker'||q.raid!==R)return false;
    return q.objectives(['plantItem']).some(([t,o])=>t.id===n.quest.quest&&o.id===n.quest.condition&&
      o.source?.event===n.success&&o.source.map===q.map&&o.source.handler==='HandlerCompleteQuestCondition'&&o.items?.includes(n.item));
  }
  canInteract(mono){
    const R=this.raid,n=this.terminals.find(t=>t.mono===mono)?.pickNode||this.actionNodes.find(n=>n.mono===mono);
    return !!(R && n && !R.ended && !R.player.body.dead && (n.go===undefined||this.actionWorld?.active(n.go,n.path)!==false) && pickTarget(R.map,this.lib,R.player,[['switch',n]],false)?.ref===n);
  }
  *usable(){
    for(const n of this.actionNodes)if(this.actions.usable(n.mono)&&(n.go===undefined||this.actionWorld?.active(n.go,n.path)!==false))yield n;
    for(const t of this.terminals){
      const d=this.lib?.list.find(d=>d.id===t.door);
      if(d?.locked){
        // `door` denotes a keycard reader to shared interaction code. Keep
        // the source door identifier separate for passcode terminals.
        t.pickNode.tip=this.logic.terminalStatus(t.mono).ok?'输入门禁密码':'门禁密码（缺少源口令配置）';
        yield t.pickNode;
      }
    }
  }
  use(n){
    if(this.dialog || !this.canInteract(n.mono))return false;
    if(this.actions?.nodes.has(n.mono)){
      const result=this.actions.use(n.mono),R=this.raid;
      // Torch consumption is immediate, unlike the delayed handle operations.
      if(result.ok&&n.mono===this.actions.data.torch.node)this.playAction('IB_blow_torch_oneshot',n);
      if(!result.ok){const name=Object.values(ITEMS).find(d=>d.id===result.item)?.name||'源任务物品';R.hud?.info?.flash?.(result.reason==='missing-item'?'需要 '+name:'当前无法进行此交互');}
      return result.ok;
    }
    const R=this.raid, check=this.logic.terminalStatus(n.mono);
    const root=document.createElement('div'),card=document.createElement('form'),title=document.createElement('h3'),info=document.createElement('p'),input=document.createElement('input'),submit=document.createElement('button'),cancel=document.createElement('button');
    root.id='icebreaker-passcode';root.setAttribute('role','dialog');root.setAttribute('aria-modal','true');root.setAttribute('aria-label','门禁密码');
    root.style.cssText='position:fixed;inset:0;z-index:65;display:grid;place-items:center;background:#000b;padding:16px';
    card.style.cssText='width:min(380px,90vw);padding:20px;background:#151819;color:#ddd;border:1px solid #777;font:16px system-ui';
    title.textContent='门禁密码';info.textContent=check.ok?'请输入门禁密码。':'终端暂时离线，门仍处于锁定状态。';
    input.type='password';input.inputMode='numeric';input.autocomplete='off';input.setAttribute('aria-label','密码');input.disabled=!check.ok;
    input.style.cssText='box-sizing:border-box;width:100%;min-height:44px;font:20px monospace;margin:8px 0';
    submit.type='submit';submit.textContent='确认';submit.disabled=!check.ok;cancel.type='button';cancel.textContent='取消';
    for(const b of [submit,cancel])b.style.cssText='min-height:44px;min-width:90px;margin:8px;font:inherit';
    const key=e=>{if(e.key==='Escape'){e.preventDefault();close();}e.stopPropagation();};
    const close=()=>{root.remove();document.removeEventListener('keydown',key,true);this.dialog=null;if(!R.ended)R.uiMode(false);};
    card.onsubmit=e=>{e.preventDefault();const result=this.logic.submitPasscode(n.mono,input.value,true);input.value='';if(result.ok){close();R.hud?.info?.flash?.('门禁已解锁');}else info.textContent=({'incorrect-passcode':'密码不正确','not-interactable':'已离开终端或被遮挡','missing-target-door':'门锁没有响应','missing-source-passcode':'终端暂时离线'})[result.reason] || '开锁失败，请重试';};
    cancel.onclick=close;card.append(title,info,input,submit,cancel);root.append(card);document.body.append(root);document.addEventListener('keydown',key,true);
    this.dialog={close};R.uiMode(true);(check.ok?input:cancel).focus();return true;
  }
  sourceExtracts(map){
    const e=this.data.helicopter.exit,source={p:e.p,poly:e.poly,y0:e.y0,y1:e.y1};
    const p=map.zoneNav(source)||map.nearestNav(...e.p,6);
    if(!p)return {pmc:[],scav:[]};
    // Individual TransferItem, not a shared vehicle countdown.
    return {pmc:[{id:e.name,name:'直升机',x:p.x,y:p.y,z:p.z,poly:p.poly,zone:{poly:e.poly,y0:e.y0,y1:e.y1},
      flags:['pay'],pay:[e.payment.item,e.payment.count],waitT:e.seconds,individualTransfer:true}],scav:[]};
  }
  linkExits(list){
    for(const e of list||[])if(e.id===this.data.helicopter.exit.name){
      e.power=()=>this.logic.helicopterReady;e.hint='需集合并发射绿色信号弹，等待直升机抵达';e.icebreaker=true;
      // The nav marker is off-centre. Clear the entire helipad (notification
      // box projected onto XZ), including the approach to the payment zone.
      const b=this.data.helicopter.notification.box;
      const reach=i=>Math.abs(b[i]-(i===0?e.x:e.z))+Math.abs(b[i+3])+Math.abs(b[i+6])+Math.abs(b[i+9]);
      e.beamNear=Math.ceil(Math.hypot(reach(0),reach(2)));
      e.beamRadius=1;
    }
  }
  flareLaunched(color,context){return this.logic.flare(color==='green'?2:color,context);}
  rally(player){
    if(!player||player.body?.dead||!this.logic.rally([{x:player.x,y:player.y+.9,z:player.z,alive:true}]))return false;
    // Scene 704, HandlerInteractable 22875 ties the onward bulkhead (23012)
    // to the rally. The cutscene is absent in solo play. Release the latch
    // on assembly and let the player open the door normally. Do not affect
    // the keyed engine-room entrance or transfer any items here.
    const door=this.lib?.list.find(d=>d.id==='door_Icebreaker_Indoor_02_00073');
    if(door?.locked&&!door.key)door.locked=false;
    this.raid?.hud?.message?.('集合完成。前往甲板，发射绿色信号弹呼叫直升机。',5);
    return true;
  }
  update(dt,listener,yaw,raid){
    if(!raid || raid.ended)return;this.raid=raid;this.attachQuestDoors();
    if(!this.hints){this.hints=new IcebreakerHints(this.data,raid.map.group);this.hints.update(this.logic.raidPasscodes);}
    this.logic.update(dt);
    const h=this.data.helicopter;
    if(this.world&&!this.flight)this.flight=new IcebreakerFlight(this.world,h);
    const calledAt=this.fired.get(h.conjunction.output);
    if(calledAt!=null)this.flight?.update(this.logic.time-calledAt,raid.countingExit?.id===h.exit.name?raid.extractT:0);
    this.waves.update(raid);
    this.actionWorld?.attachRaid(raid);this.actions?.update(dt);this.actionWorld?.update(this.actions.time,raid.map);
    if(this.progress&&this.actions.plant)this.progress.textContent=(this.actions.plant.repair?'修理控制面板':'安装聚能炸药')+' · '+Math.max(0,this.actions.plant.at-this.actions.time).toFixed(1)+' 秒（移动中止）';
    const p=raid.player;this.rally(p);
    this.logic.notificationParticipants([
      {id:p,x:p.x,y:p.y+.9,z:p.z,alive:!p.body.dead},
      ...(raid.bots||[]).map(b=>({id:b,x:b.x,y:b.y+.9,z:b.z,alive:!!b.alive,bot:true}))
    ]);
    if(this.dialog && p.body.dead)this.dialog.close();
  }
  showProgress(){if(typeof document==='undefined')return;this.removeProgress();const p=this.progress=document.createElement('div');p.id='icebreaker-plant-progress';p.style.cssText='position:fixed;left:50%;bottom:22%;transform:translateX(-50%);z-index:55;background:#111c;color:#fff;padding:12px;font:16px system-ui;pointer-events:none';document.body.append(p);}
  removeProgress(){this.progress?.remove();this.progress=null;}
  stop(){
    for(const v of this.sounds)v.stop();
    this.sounds.clear();
    this.flight?.dispose();this.flight=null;this.waves.reset();this.detachQuestDoors();this.raid=null;this.dialog?.close();this.logic?.queue.splice(0);this.actions?.stop();this.removeProgress();this.plantStart=null;this.actionWorld?.dispose();this.actionWorld=null;
  }
  dispose(){this.stop();this.world?.restoreHiddenRows?.(this);this.hints?.dispose();this.hints=null;}
}
