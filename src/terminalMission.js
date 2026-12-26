import {TerminalEvents, openTerminalDoors} from './terminalEvents.js';
import {TerminalTimeline, TERMINAL_TIMELINES} from './terminalTimeline.js';
import {isStoryFilm,TerminalStoryPlayer} from './terminalStoryPlayer.js';
import {TerminalEvacuation, terminalRoute} from './terminalCampaign.js';
import {TERMINAL_CAMPAIGN} from './terminalCampaignData.js';

// level628 action 35316 activates GameObject 7905 (node 19570). Action
// 35931 then initializes its StartCutsceneByTimer component 36074.
const activateTimer = 'init_timer_betvween_1_2';
function checkBank(config, timelines) {
  const {opening:o, evidence:e} = config;
  const complete = timelines.get(o.first)?.onComplete || [];
  const once = id => complete.filter(name => name === id).length === 1;
  return config.timelines.length === TERMINAL_TIMELINES.length && TERMINAL_TIMELINES.every(id => timelines.has(id))
    && TERMINAL_CAMPAIGN.endings.every(row => timelines.get(row.id).sourceQuest === row.bankRef)
    && o.first === TERMINAL_TIMELINES[0] && o.second === TERMINAL_TIMELINES[1] && o.delaySeconds === 30
    && e?.level === 628 && e.timerMono === 36074 && e.initTimerMono === 35931
    && e.initReference?.[0] === 0 && e.initReference[1] === e.timerMono && o.timerAction === 'timer_1_2'
    && once(activateTimer) && once(o.timerAction) && complete.indexOf(activateTimer) < complete.indexOf(o.timerAction)
    && o.doorAction === 'open_door_1' && o.openTarget === 1 && o.doorIds?.length === 1
    && o.doorIds[0] === 'door_Terminal_Area_01_CutScene_00000'
    && timelines.get(o.second).onComplete.includes(o.doorAction)
    && timelines.get(o.second).onComplete.includes('enable_fianal_exit');
}

function validateSource(m, id) {
  if (m?.missionCallbacksAuthorized !== true || m.id !== id)
    throw Error('Terminal timeline is diagnostic-only or does not match the requested source: ' + id);
  if (m.durationContract?.productionStopVerified !== true || !m.durationContract.mode)
    throw Error('Unverified Terminal stop contract: ' + id);
  TerminalTimeline.validate(m);
}

// Terminal-only integration boundary. All scene mutations are named source
// actions. An unimplemented action/actor/audio track is a hard failure, never
// treated as a cosmetic no-op. The shared raid only needs start/update/rendered/
// dispose, and existing doors; it does not manufacture completion callbacks.
export class TerminalMission {
  constructor(config, host) {
    this.host = host;
    this.film = isStoryFilm(host.film) ? host.film : null;
    this.player = null;
    this.blocked = null;
    this.disposed = false;
    this.prepared = null;
    this.timer = 'inactive';
    this.renderTicket = null;
    this.evacuation = new TerminalEvacuation(host.campaign);
    this.events = new TerminalEvents(config, {
      requestCutscene: timeline => this.#requestCutscene(timeline),
      onAction: (name, context) => this.action(name, context),
      openDoors: (ids, target) => openTerminalDoors(host.doors, ids, target),
      onBlocked: reason => this.block(reason),
      authorizeEnding: timeline => this.evacuation.authorize(timeline),
    });
  }

  async preflight() {
    if (this.disposed || this.blocked || this.checking || this.prepared) return false;
    this.checking = true;
    const config = this.events.config;
    const campaign = this.host.campaign;
    const route = terminalRoute(campaign?.raid?.quests?.p, campaign?.questData);
    if (!route.allowed) return this.block('Terminal campaign unavailable: ' + route.reason);
    const required = new Set(config.timelines.flatMap(t => [...t.onStart, ...t.onComplete]));
    if (!checkBank(config, this.events.timelines)) return this.block('Invalid Terminal opening or ending bank');
    required.delete(activateTimer);
    required.delete(config.opening.timerAction);
    required.delete(config.opening.doorAction);
    required.delete('enable_fianal_exit');
    const missing = [...required].filter(id => typeof this.host.actions?.[id] !== 'function');
    if (missing.length) return this.block('Unimplemented Terminal source actions: ' + missing.join(', '));
    if (typeof this.host.timeline !== 'function') return this.block('Missing Terminal playback host');
    const profile = campaign.raid.quests.p;
    try {
      const proof = await this.host.preflight?.(config,route);
      if (this.disposed || this.blocked) return false;
      if (proof?.complete !== true || proof.timelines !== config.timelines.length)
        return this.block('Terminal mission source/assets are not complete');
      const sources = new Map();
      for (const id of TERMINAL_TIMELINES) {
        const manifest = proof.manifests?.[id];
        if(this.film)sources.set(id,this.film.validate(manifest,this.events.timelines.get(id)));
        else {
          validateSource(manifest, id);
          sources.set(id, manifest.source.sha256);
        }
      }
      this.prepared = {profile, questId:route.questId, sources};
      return !!this.activeRoute() || this.block('Terminal campaign changed during preflight');
    } catch (error) { return this.block(String(error)); }
  }

  activeRoute() {
    if (!this.prepared || this.disposed || this.blocked) return null;
    const {raid,questData} = this.host.campaign;
    if (raid.quests?.p !== this.prepared.profile || raid.quests.map !== 'terminal' ||
        raid.quests.scav !== false || raid.scavMode !== false || raid.ended || raid.player?.body?.dead) return null;
    const route = terminalRoute(raid.quests.p, questData, raid);
    return route.allowed && route.questId === this.prepared.questId ? route : null;
  }

  startRaid() {
    if (!this.activeRoute()) return false;
    return this.events.startRaid();
  }

  requestEnding(id) {
    if (!this.activeRoute()) return false;
    return this.events.requestEnding(id);
  }

  #requestCutscene(source) {
    if (this.events.phase !== 'requested' || this.events.current !== source?.id) return false;
    const route = this.activeRoute();
    if (!route) return this.block('Terminal campaign changed before playback');
    this.player?.dispose();
    this.player = null;
    // Request acknowledged now; started is emitted only after the real source
    // scene and its actual audio have successfully started in TerminalTimeline.
    this.loading = Promise.resolve(this.host.timeline(source.id,route,this.host.campaign.raid)).then(({manifest, sceneHost}) => {
      if (this.disposed || this.blocked) { sceneHost?.dispose?.(); return false; }
      try {
        if (!this.activeRoute()) throw Error('Terminal campaign changed during load');
        if(this.film)this.film.validate(manifest,source);
        else validateSource(manifest, source.id);
        if ((this.film?manifest:manifest.source.sha256) !== this.prepared.sources.get(source.id)) throw Error('Terminal source changed after preflight');
      } catch (error) {
        sceneHost?.dispose?.();
        return this.block(String(error));
      }
      const Player=this.film?TerminalStoryPlayer:TerminalTimeline;
      const player = new Player(manifest, {
        ...sceneHost,
        onStarted: id => {
          if (!this.activeRoute() || !this.events.cutsceneStarted(id)) this.block('Terminal source start actions failed');
        },
        onCompleted: id => {
          if (!this.activeRoute() || !this.events.cutsceneCompleted(id)) this.block('Terminal source completion actions failed');
        },
        onBlocked: reason => this.block(reason),
      });
      this.player = player;
      if(this.paused&&this.film)player.setPaused(true);
      const starting=player.start();
      if(this.paused&&!this.film)player.setPaused(true);
      return starting;
    }).catch(error => this.block(String(error)));
    return true;
  }

  action(id, context) {
    if (!this.activeRoute()) return false;
    const opening = this.events.config.opening;
    if (id === activateTimer || id === opening.timerAction) {
      if (context.id !== opening.first || context.phase !== 'complete' || this.events.phase !== 'completing') return false;
      if (id === activateTimer && this.timer === 'inactive') this.timer = 'active';
      else if (id === opening.timerAction && this.timer === 'active') this.timer = 'initialized';
      else return false;
      return true;
    }
    if (id === opening.doorAction) return context.id === opening.second && context.phase === 'complete';
    if (id === 'enable_fianal_exit') {
      return context.id === this.events.config.opening.second && context.phase === 'complete'
        && this.evacuation.enable();
    }
    const handler = this.host.actions?.[id];
    if (typeof handler !== 'function') return this.block('Missing Terminal action: ' + id);
    try {
      // Async actions need an explicit source sequencing adapter; a pending
      // Promise does not count as an applied action.
      if (handler(context,this.host.campaign.raid) !== true) return this.block('Unapplied Terminal action: ' + id);
      return true;
    } catch (error) { return this.block(id + ': ' + String(error)); }
  }

  setPaused(value){
    if(this.disposed||this.blocked)return;
    this.paused=!!value;
    if(this.paused)this.renderTicket=null;
    this.player?.setPaused(this.paused);
  }

  bindPause(raid,doc){
    const sync=()=>this.setPaused(raid.paused||doc?.hidden);
    this.unbindPause?.();
    doc?.addEventListener?.('visibilitychange',sync);
    this.unbindPause=()=>doc?.removeEventListener?.('visibilitychange',sync);
    sync();
  }

  update(dt) {
    if (!this.prepared || this.disposed || this.blocked || this.paused) return null;
    if (!this.activeRoute()) { this.block('Terminal campaign changed during playback'); return null; }
    if (this.events.phase === 'interlude' && this.timer !== 'initialized') {
      this.block('Terminal interlude timer not initialized'); return null;
    }
    this.events.update(dt); // Only the actual source 30s interlude uses dt.
    if (this.events.phase === 'complete') {
      const candidate = this.evacuation.update();
      if (candidate.allowed) this.requestEnding(candidate.id);
    }
    this.renderTicket = this.player?.update() || null;
    return this.renderTicket;
  }

  rendered(ticket) {
    if (!ticket || this.paused || !this.activeRoute() || ticket !== this.renderTicket) return false;
    this.renderTicket = null;
    const applied=this.player?.frameRendered(ticket.sequence) && !this.blocked;
    if(applied&&this.film&&this.host.afterRendered?.(ticket.id,this.host.campaign.raid)!==true)
      return this.block('码头剧情回执不完整');
    return applied;
  }

  block(reason) {
    if (this.disposed) return false;
    if (!this.blocked) {
      this.blocked = reason;
      this.renderTicket = null;
      this.evacuation.dispose();
      this.player?.dispose();
      this.host.onBlocked?.(reason);
    }
    return false;
  }

  dispose() {
    if (this.disposed) return;
    this.unbindPause?.();
    this.disposed = true; this.events.dispose(); this.player?.dispose(); this.evacuation.dispose();
    this.renderTicket = null; this.host.dispose?.();
  }
}
