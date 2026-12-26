import {QUEST_DATA} from './quests.js';
import {terminalRoute, terminalTransitItems} from './terminalCampaign.js';
import {TERMINAL_CAMPAIGN} from './terminalCampaignData.js';
import {TerminalMission} from './terminalMission.js';
import {terminalTicket} from './terminalRun.js';
import {portStoryHost,localStoryHost} from './terminalStoryHost.js';

// Constructing Raid is the synchronous point immediately before entry items
// are spent and the profile is saved. Keep asynchronous work on the near side
// of that boundary, scoped to one QuestRaid and one inventory.
const reservations = new WeakMap();

function entry(ctx) {
  const {map, quests, loadout, scavMode} = ctx;
  const key = map?.base?.split('/').filter(Boolean).pop();
  const world = map?.world?.mapKey;
  if (key !== 'terminal' && world !== 'terminal' && quests?.map !== 'terminal') return null;
  if (key !== 'terminal' || world && world !== key || quests?.map !== key)
    throw Error('码头地图与战局任务不匹配');
  if (scavMode !== false || quests.scav !== false) throw Error('码头剧情仅限 PMC');
  const route = terminalRoute(quests.p, QUEST_DATA);
  if (!route.allowed) throw Error('码头任务不可用 · ' + route.reason);
  if (quests.p.loadout !== loadout || !terminalTransitItems(quests.p, loadout).satisfied)
    throw Error('码头随身物品条件未满足');
  return route;
}

// The native evaluator and the local, silent storyboard have separate
// readiness contracts. Never grant native callbacks to diagnostic exports.
export async function prepareTerminalRaid(ctx, host) {
  const route = entry(ctx);
  if (!route) return null;
  const {map, quests, loadout} = ctx;
  host??=portStoryHost(ctx);
  const local=localStoryHost(host);
  if(local&&(!terminalTicket(ctx.arrive)||ctx.arrive!==quests.p.transit))
    throw Error('码头仅接受海岸线 25 号转移');
  if (reservations.has(quests)) throw Error('码头战局已在准备中');
  const ticket = {map, profile:quests.p, loadout, doors:map.doors, questId:route.questId};
  reservations.set(quests, ticket);
  const cancel = () => {
    if (reservations.get(quests) !== ticket) return;
    reservations.delete(quests);
    ticket.mission?.dispose();
  };
  try {
    const response = await fetch(new URL('../assets/maps/terminal/events.json', import.meta.url));
    if (!response.ok) throw Error('无法载入码头剧情');
    const config = await response.json();
    if (!local&&(config.readiness?.cutscenePlayback !== true || config.readiness?.campaignEnding !== true))
      throw Error('码头剧情与结局资源尚未完成');
    const ids = [...config.opening.doorIds, TERMINAL_CAMPAIGN.exit.door];
    if (ids.some(id => !map.doors?.list?.some(d => d.id === id))) throw Error('码头剧情门未载入');
    const campaign = {raid:ctx, questData:QUEST_DATA, party:host.party};
    ticket.mission = new TerminalMission(config, {...host, doors:map.doors, campaign});
    if (!await ticket.mission.preflight()) throw Error(ticket.mission.blocked || '码头剧情预检失败');
    ticket.ready = true;
    return cancel;
  } catch (error) { cancel(); throw error; }
}

export function takeTerminalMission(raid) {
  const ticket = reservations.get(raid.quests);
  try {
    const route = entry(raid);
    if (!route && !ticket) return null;
    if (!ticket?.ready || ticket.map !== raid.map || ticket.doors !== raid.map.doors ||
        ticket.profile !== raid.quests.p || ticket.loadout !== raid.loadout || ticket.questId !== route?.questId)
      throw Error('码头剧情未通过本局预检');
    reservations.delete(raid.quests);
    const mission = ticket.mission;
    mission.host.campaign.raid = mission.evacuation.raid = raid;
    mission.bindPause(raid,globalThis.document);
    return mission;
  } catch (error) {
    if (ticket?.ready) { reservations.delete(raid.quests); ticket.mission.dispose(); }
    throw error;
  }
}

// Called only on a due frame after deployment, outside the paused/hidden path.
// During the interlude and evacuation the ordinary raid owns movement and time.
export function renderTerminalFrame(raid, dt, now) {
  const mission = raid.terminalMission;
  if (raid.ended || raid.paused || mission.disposed || mission.blocked) return false;
  if(mission.paused)return true;
  if (raid.player.body.dead) { mission.dispose(); return false; }
  if (mission.events.phase === 'idle' && !mission.startRaid()) return mission.block('Terminal opening unavailable');
  const ticket = mission.update(dt);
  if (!ticket) {
    if(mission.events.phase==='requested'&&!mission.blocked)return true;
    if(!mission.blocked)mission.film?.live(raid);
    return false;
  }
  raid.renderFrame(now);
  if (!raid.ended && !raid.paused && !raid.player.body.dead) mission.rendered(ticket);
  return true;
}
