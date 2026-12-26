// Authored offline version. Keep source timeline diagnostics separate from
// the local map camera, subtitles, encounter schedule and mission receipts.
import {TerminalStoryFilm} from './terminalStoryPlayer.js';
import {TerminalStoryView} from './terminalStoryView.js';
import {TerminalEncounters} from './terminalEncounters.js';
import {TERMINAL_STOPS,terminalProgress,terminalRendered} from './terminalRun.js';
import {TERMINAL_CAMPAIGN as bank} from './terminalCampaignData.js';
import {inTerminalExitZone} from './terminalCampaign.js';
import {openTerminalDoors} from './terminalEvents.js';

const directions=['↑','↗','→','↘','↓','↙','←','↖'];
const clamp=x=>Math.max(0,Math.min(1,x));
function aim(p,point){
  const dx=point.x-p.x,dz=point.z-p.z;
  const a=p.yaw-Math.atan2(-dx,-dz);
  return directions[(Math.round(a*4/Math.PI)%8+8)%8]+' '+Math.round(Math.hypot(dx,dz))+' m';
}

class PortStory extends TerminalStoryFilm{
  constructor(){
    super();this.completed=new Set();this.trace=[];this.hidden=new Map();
  }
  preflight(config,ctx){
    const {map,renderer}=ctx;
    if(!renderer?.getContext?.()||renderer.getContext().isContextLost()||!globalThis.document?.body)
      throw Error('码头场景渲染器尚未就绪');
    if(!map.spawns?.pmc?.length||!map.nav?.comp||!map.world||!(map.cover||map.moveCover&&map.shotCover))
      throw Error('码头场景、导航或出生点尚未载入');
    for(const step of TERMINAL_STOPS){
      const d=map.doors.list.find(d=>d.id===step.id);
      if(!d||d.noPower||Math.hypot(d.o.x-step.x,d.o.z-step.z)>1||
         !map.nearestNav(step.x,step.y,step.z,3))throw Error('码头场景缺少任务门 · '+step.label);
    }
    if(!map.nearestNav(...bank.exit.box.center,3))throw Error('码头撤离区尚未载入');
    this.manifests=this.sources(config);
    this.view=new TerminalStoryView(document);
    this.encounters=new TerminalEncounters(map);
    return {complete:true,timelines:config.timelines.length,manifests:this.manifests};
  }
  timeline(id,route,raid){
    this.raid=raid;this.route=route;
    const m=this.current=this.manifests[id];
    if(!m||this.completed.has(id)||m.index>1&&id!==route.id)throw Error('码头剧情路线冲突');
    this.view.mount(raid,m.title);
    this.saved={position:raid.camera.position.clone(),quaternion:raid.camera.quaternion.clone(),
      fov:raid.camera.fov,hide:raid.hideView,vm:raid.vm.visible};
    this.lens=false;this.clock=false;this.secured=false;this.shake=false;this.dark=false;
    this.voice='';this.season='';this.stamp=null;
    return {manifest:m,sceneHost:{
      now:()=>performance.now(),draw:(manifest,p,f)=>this.draw(manifest,p,f),
      acknowledge:p=>this.acknowledge(p),
    }};
  }
  hide(o){
    if(o&&'visible' in o){if(!this.hidden.has(o))this.hidden.set(o,o.visible);o.visible=false;}
  }
  restoreCamera(){
    const r=this.raid,s=this.saved;
    if(!s||!r)return;
    r.camera.position.copy(s.position);r.camera.quaternion.copy(s.quaternion);
    r.camera.fov=s.fov;r.camera.updateProjectionMatrix();
    r.hideView=s.hide;r.vm.visible=s.vm;r.terminalCamera=false;
    for(const [o,v] of this.hidden)o.visible=v;
    this.hidden.clear();this.saved=null;
  }
  release(){
    const r=this.raid;
    this.restoreCamera();
    if(!r||!this.locked)return;
    this.locked=false;
    if(!r.ended&&!r.player.body.dead&&!r.paused&&!r.inUI){
      r.input.setEnabled(true,true);r.hud.show(true);
    }
  }
  lock(){
    const r=this.raid;
    if(r.inUI){r.closeKit?.();r.closeMap?.();}
    if(r.inUI)return false;
    this.locked=true;r.input.setEnabled(false,true);r.hud.show(false);
    r.weapon?.resetTrigger();r.fireRequest=0;r.shootHeld=false;
    return true;
  }
  draw(m,p,f){
    const r=this.raid,c=r.camera;
    if(!this.lens||!this.clock||!this.locked||!this.secured||!this.saved||
        r.paused||r.ended||r.renderer.getContext().isContextLost())return false;
    const shot=m.clips[p.index],k=f*f*(3-2*f),time=p.time;
    const [x,y,z]=shot.a.map((a,i)=>a+(shot.b[i]-a)*k);
    const shock=this.shake?Math.max(...[5,21.4,39].map(t=>clamp(1-Math.abs(time-t)/1.2))):0;
    c.position.set(x+.12*shock*Math.sin(time*53),y+.08*shock*Math.sin(time*37),z);
    c.lookAt(...shot.target);c.fov=shot.fov-2.5*k;c.updateProjectionMatrix();
    const black=Math.max(clamp(1-time/.65),clamp(1-(m.duration-time)/.65),clamp(1-Math.min(f,1-f)*32)*.35);
    const cast=this.season==='冬'?'#709dc618':this.season?'#cd9b5d11':'transparent';
    const tone=shock>.7?'#f9b08255':this.weather?'linear-gradient(#30496644,'+cast+')':
      this.red?'radial-gradient(ellipse at top,#bb26102e,'+cast+')':cast;
    let caption=shot.text;
    if(m.index===0&&this.withCase&&p.index===3)caption='值班员  ·  Alpha-1 单独登记。去军械库时核对封条，亲手取回。';
    const who=this.voice||this.callsign;
    this.stamp=p;this.drawBefore=r.terminalDraws||0;
    return this.view.draw({title:'码头   /   '+m.title+'    ·    '+who,caption,tone,black,ratio:time/m.duration});
  }
  acknowledge(p){
    const r=this.raid;
    if(this.stamp!==p||r.terminalDraws!==this.drawBefore+1||r.renderer.getContext().isContextLost()||
       !this.view.root.isConnected||document.hidden||r.paused)return false;
    this.stamp=null;
    if(p.time===this.current.duration)this.completed.add(p.id);
    return true;
  }
  rendered(id){return this.completed.has(id);}
  survived(id){return this.survivor===id&&this.dark&&this.epilogue;}
  onAction(name,fn,ctx,r){
    if(r!==this.raid||ctx.id!==this.current.id||fn()===false)return false;
    this.trace.push({id:ctx.id,phase:ctx.phase,action:name});
    return true;
  }
  actions(){
    const s=this,r=()=>s.raid,m=()=>s.current;
    const gate=()=>r().doors.list.find(d=>d.id===r().terminalMission.events.config.opening.doorIds[0]);
    const camera=i=>()=>{if(Math.min(3,m().index+1)!==i)return false;r().hideView=true;r().vm.visible=false;r().terminalCamera=true;s.secured=true;};
    const origin=i=>()=>{if(Math.min(3,m().index+1)!==i)return false;s.restoreCamera();};
    const season=()=>{s.season=r().map.tod?.season==='winter'||r().map.world?.winter?'冬':'夏';};
    const handlers={
      dressLocalPlayer_1:()=>{s.callsign=(String(r().side||'PMC').toUpperCase())+' · '+(terminalProgress(r())?.label||'安检');},
      camera_reparent_1:camera(1),camera_reparent_2:camera(2),camera_reparent_3:camera(3),
      camera_to_origin_1:origin(1),camera_to_origin_2:origin(2),camera_to_origin_3:origin(3),
      pause_players_effetcs_1:()=>s.lock(),
      unpause_players_effetcs_1:()=>{if(m().index<2)s.release();else r().input.reset();},
      camera_ref_settings_dynamic:()=>{s.lens=true;r().camera.fov=m().clips[0].fov;r().camera.updateProjectionMatrix();},
      reset_camera_setting_to_gamessettings:()=>{s.lens=false;if(s.saved){r().camera.fov=s.saved.fov;r().camera.updateProjectionMatrix();}},
      cutscene_bots_deactivate:()=>{s.quiet=true;for(const b of r().bots)s.hide(b.mesh);},
      cutscene_bots_activate:()=>{s.quiet=false;s.reinforcements=true;},
      deactivate_objs_1_1:()=>{for(const item of r().loose||[])s.hide(item.mesh);s.hide(r().map.stationary?.group);},
      activate_door_after_1_1:()=>{if(!gate()?.locked||gate().target!==0)return false;s.inspect=true;},
      Red_light_room_on:()=>{s.red=true;},Red_light_room_off:()=>{s.red=false;},
      Green_light_room_off:()=>{s.green=false;},Green_light_room_on:()=>{s.green=true;},
      disable_camera_effects:()=>{r().terminalCamera=true;r().player.aim=false;r().aiming=false;},
      disable_equipment_lights:()=>{const lamp=r().equip?.torch;for(const o of [...lamp?.dots||[],...lamp?.beams||[]])s.hide(o);s.hide(r().flash);},
      manage_timeline_assets_1:()=>{s.withCase=s.route.intro.key===bank.exit.questId;},
      Final_trkv_1_subtitles_variants:()=>{if(s.withCase)s.callsign+=' · Alpha-1';},
      vsync_1:()=>{s.clock=true;r().nextFrame=0;},
      fade_out_1:()=>{s.view.fade.style.opacity='1';},
      fade_out_2:()=>{s.view.fade.style.opacity='1';s.view.film.hidden=false;},
      start_alarm_timer:()=>{s.alarm=true;s.view.status('安检室封锁  ·  30 秒','#cd573e');},
      shake_camer_ref:()=>{s.shake=true;},
      show_cutscene_uploaded_players_2:()=>{s.callsign='值班频道  /  在场 PMC  1';},
      activate_season_track_01_attack:season,
      enable_door_lamp_1:()=>{if(gate()?.target!==1)return false;s.lamp=true;},
      open_door_1_sound:()=>{
        // The real Door already emits its own cue when it opens. Caption
        // the signal in the local silent version without replaying that cue.
        if(!s.lamp)return false;
        r().hud.info?.notify?.('［安检门开启］  已放行');
        s.view.status('［安检门开启］  已放行','#7ab290');
      },
      deactivate_objects_ending_1:()=>{for(const item of r().loose||[])s.hide(item.mesh);s.hide(r().rain?.mesh);},
      terminal_eniding_weather_1:()=>{s.weather=true;s.hide(r().rain?.mesh);},
      grenade_effects_off_1:()=>{for(const b of r().throws?.bodies||[])s.hide(b.mesh);for(const o of r().scene.children)if(o.name==='shotfx'||o.name==='grenade')s.hide(o);},
      start_ending_subtitles:()=>{s.epilogue=true;r().quests.note('船票 · '+m().title+'  /  已完成登船');},
      exit_survived:()=>{if(!s.epilogue||!s.rendered(m().id))return false;s.survivor=m().id;},
      activate_black_screen_1:()=>{s.dark=true;s.view.fade.style.opacity='1';},
    };
    for(let i=0;i<4;i++){
      handlers['activate_player_voice_track_0'+i]=()=>{
        if(m().index!==i+2)return false;
        s.voice=(String(r().side||'PMC').toUpperCase())+'  /  '+['乘船记录','失联记录','证据交接记录','无线电记录'][i];
      };
      handlers['activate_season_track_ending_0'+i]=()=>{if(m().index!==i+2)return false;season();};
    }
    return Object.fromEntries(Object.entries(handlers).map(([name,fn])=>[name,(ctx,owner)=>s.onAction(name,fn,ctx,owner)]));
  }
  live(r){
    const {events,evacuation}=r.terminalMission;
    if(events.phase==='interlude'&&this.inspect&&this.alarm){
      this.view.status('安检室封锁  ·  '+Math.ceil(events.remaining)+' 秒',this.red?'#cd573e':'#aaa');
      return;
    }
    if(events.phase!=='complete'||!this.reinforcements||this.quiet)return;
    const state=terminalProgress(r);
    if(!state)return;
    this.encounters.tick(r,state.stage);
    const next=state.next,last=state.stage===TERMINAL_STOPS.length,p=r.player;
    let label=next.label+'    '+aim(p,next);
    if(last&&state.branch==='savior'&&!state.hasCase)label='撤离需要随身携带 Alpha-1 撤离箱';
    else if(last&&inTerminalExitZone(p)){
      // The dock panel is on the far side of the map. Restore the powered
      // gate if it was closed by hand after the authorized unlock.
      if(evacuation.state.reason==='gate-closed')openTerminalDoors(r.doors,[bank.exit.door]);
      label=evacuation.entered!=null?'气垫船撤离  ·  '+Math.ceil(evacuation.state.remaining)+' 秒':'等待登船门完全开启';
    }else if(!last&&Math.hypot(next.x-p.x,next.z-p.z)<3.1)label=next.label+'  ·  按「互动」';
    this.view.status(r.inUI?'':label,this.green&&this.lamp?'#7ab290':'#ceae6c');
  }
  dispose(){this.release();this.view?.dispose();}
}

export function portStoryHost(ctx){
  const film=new PortStory();
  return {
    film,actions:film.actions(),
    preflight:config=>film.preflight(config,ctx),
    timeline:(id,route,raid)=>film.timeline(id,route,raid),
    afterRendered:(id,raid)=>terminalRendered(raid,id),
    onBlocked:()=>{
      film.dispose();
      film.raid?.hud?.message?.('码头剧情中断，本局无法登船。可从暂停菜单离开，通行资格将保留。',12);
    },
    dispose:()=>film.dispose(),
  };
}
export const localStoryHost=host=>host?.film instanceof PortStory;
