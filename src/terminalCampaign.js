import {TERMINAL_CAMPAIGN as source} from './terminalCampaignData.js';
import {terminalTask,exclusiveTerminalTask} from './terminalQuestData.js';
import {clearedTicketBranch} from './ticketStory.js';
import {admittedTerminal,terminalReadyForExit,terminalAdmission} from './terminalRun.js';
import {templateOf} from './chapterOps.js';

// Keep the two file identities even though their source names and art coincide.
// Story tasks live in QUEST_DATA.byId, outside the trader task list.
export function withTerminalQuestItems(data) {
  const questItems = {...data.questItems};
  for (const [id, item] of Object.entries(source.questItems)) {
    questItems[id] = {...item, ...questItems[id], w:item.w, h:item.h, weight:item.weight};
  }
  return {...data, questItems};
}

const denied = reason => ({allowed:false, reason});
const count = (list,id) => Array.isArray(list) && list.some(row =>
  row?.id === id && Number.isSafeInteger(row.n) && row.n > 0);
const carrying = (loadout,id) => loadout?.allItems?.().some(it =>
  templateOf(it) === id && (it.count === undefined || Number.isSafeInteger(it.count) && it.count > 0)) === true;

// A reference in FinalCutscenesByQuest cannot activate a task. Require a
// loaded, unblocked definition and one live task in the actual profile.
export function terminalRoute(profile, questData, raid) {
  if (!questData?.ready || !profile?.quests?.tasks) return denied('missing-quest-state');
  const live = source.endings.filter(row => profile.quests.tasks[row.questId]?.s === 'started');
  if (live.length !== 1) return denied(live.length ? 'ambiguous-route' : 'no-active-route');
  const route = live[0], task = questData.byId?.[route.questId];
  if (task?.id !== route.questId || task.block) return denied('missing-quest-definition');
  if (task.terminal) {
    const q=profile.quests, row=q.tasks[route.questId];
    if (terminalTask(clearedTicketBranch(profile))!==task || !exclusiveTerminalTask(q,task) ||
        !(Number.isSafeInteger(row.t) && row.t>0) || row.obj?.permit!==1 || row.fin)
      return denied('missing-ticket-clearance');
    if (!admittedTerminal(raid,profile,task) && !terminalAdmission(profile).ok) return denied('missing-ticket-items');
  }
  const intro = source.intro.variants.find(row => row.key === route.questId) || source.intro.variants[0];
  return {allowed:true, ...route, intro};
}

export function terminalIntroMuted(variant, trackId, original) {
  if (variant.mute.some(t => t.id === trackId)) return true;
  if (variant.enable.some(t => t.id === trackId)) return false;
  return original;
}

// Check the conditional item only. The client's two hour fields are both 15.
// Leave the time window, confirmation and any item exchange to the transit
// controller. The quest stash is separate from a normal stash or trade slot.
export function terminalTransitItems(profile, loadout) {
  if (typeof loadout?.allItems !== 'function') return {satisfied:false,reason:'missing-loadout'};
  const {FirstItemID:card, SecondItemID:evidence} = source.transit;
  const needsEvidence = carrying(loadout,card);
  const hasEvidence = count(profile?.quests?.items,evidence) || carrying(loadout,evidence);
  return {needsEvidence, hasEvidence, satisfied:!needsEvidence || hasEvidence};
}

export function inTerminalExitZone(player) {
  const {gameToBox,halfSize} = source.exit.box;
  if (!player || ![player.x,player.y,player.z].every(Number.isFinite)) return false;
  return gameToBox.every(([a,b,c,d],i) =>
    Math.abs(a*player.x + b*player.y + c*player.z + d) <= halfSize[i] + 1e-8);
}

// Eligibility alone never completes the mission.
export function terminalExitCandidate(raid, questData) {
  if (raid?.quests?.map !== 'terminal' || raid.ended !== false || raid.scavMode !== false ||
      raid.player?.body?.dead !== false) return denied('not-live-terminal-pmc');
  const profile = raid.quests.p, route = terminalRoute(profile,questData,raid);
  if (!route.allowed) return route;
  const task=questData.byId[route.questId];
  if(task.terminal&&(!admittedTerminal(raid,profile,task)||!terminalReadyForExit(raid)))
    return denied('terminal-mission-incomplete');
  const gate = raid.doors?.list?.find(d => d.id === source.exit.door);
  if (!gate || gate.locked || gate.noPower || gate.target !== 1 || gate.k !== 1) return denied('gate-closed');
  if (!inTerminalExitZone(raid.player)) return denied('outside-zone');
  if (route.questId === source.exit.questId && !count(profile.quests.items,source.exit.itemId)
      && !carrying(raid.loadout,source.exit.itemId)) return denied('missing-exit-case');
  return route;
}

// Offline adapter. FinalPlayers counts PMCs in the zone. The two
// FinalExitOverSeats strings describe an upper bound on occupancy. Bots,
// followers and passengers in a cinematic are not extra local players.
// Party capacity, if needed, must be supplied by the actual party controller.
// Use raid.t so pause, hidden tabs and skipped wall time cannot add progress.
export class TerminalEvacuation {
  constructor({raid,questData,party} = {}) {
    this.raid = raid;
    this.questData = questData;
    this.party = party;
    this.enabled = false;
    this.disposed = false;
    this.reset('awaiting-attack');
  }

  reset(reason) {
    this.entered = null;
    this.last = null;
    return this.state = {...denied(reason), remaining:source.exit.seconds};
  }

  enable() {
    if (this.disposed || this.enabled) return false;
    const route = terminalRoute(this.raid?.quests?.p,this.questData,this.raid);
    if (!route.allowed) return false;
    this.route = route;
    this.enabled = true;
    this.reset('awaiting-entry');
    return true;
  }

  update() {
    if (this.disposed || !this.enabled) return this.state;
    const raid = this.raid, route = terminalExitCandidate(raid,this.questData);
    if (!route.allowed || route.questId !== this.route.questId) return this.reset(route.reason || 'route-changed');
    if (!Number.isFinite(raid.t) || raid.t < 0 || this.last !== null && raid.t < this.last)
      return this.reset('invalid-raid-clock');
    if (raid.paused) return denied('paused');
    let players = 1, seats = null;
    if (this.party) {
      const members = this.party.pmcs?.(raid);
      seats = this.party.seats?.(raid);
      if (!Array.isArray(members) || !members.includes(raid.player) ||
          !Number.isSafeInteger(seats) || seats < 1) return this.reset('missing-party-occupancy');
      players = new Set(members.filter(p => p?.body?.dead === false && inTerminalExitZone(p))).size;
      if (players > seats) return this.state = {...this.reset('over-capacity'), players, seats};
    }
    this.entered ??= raid.t;
    this.last = raid.t;
    const remaining = Math.max(0, source.exit.seconds - (raid.t - this.entered));
    return this.state = {allowed:remaining === 0, id:route.id, questId:route.questId, remaining, players, seats};
  }

  authorize(timeline) {
    const result = this.update();
    if (!result.allowed) return result;
    if (timeline?.id !== result.id || timeline.sourceQuest !== this.route.bankRef) return denied('wrong-ending');
    return {allowed:true,id:result.id,questId:result.questId,sourceQuest:this.route.bankRef};
  }

  dispose() {
    this.enabled = false;
    this.disposed = true;
    this.reset('disposed');
  }
}
