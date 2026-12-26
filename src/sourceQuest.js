// Client scene condition notifications are narrower than campaign progression.
// Only imported, active, source-bound event/plant objectives can be advanced. A
// missing server task definition is unknown, never an implicit completed task.
const id = value => typeof value === 'string' && /^[0-9a-f]{24}$/.test(value);
const key = row => [row?.event, row?.quest, row?.condition, row?.sourceFlag].join('|');

export function sourceQuestPresence(profile, questId, definitions) {
  if (!id(questId) || !Object.hasOwn(definitions || {}, questId)) return {known:false, exists:null, reason:'missing-definition'};
  const row = profile?.quests?.tasks?.[questId];
  if (!row) return {known:true, exists:false};
  if (!['started','success','fail'].includes(row.s)) return {known:false, exists:null, reason:'unsupported-state'};
  return {known:true, exists:true, state:row.s};
}

export class SourceQuestBridge {
  constructor(map, handlers, host = {}) {
    if (typeof map !== 'string' || !Array.isArray(handlers)) throw Error('Invalid source quest bridge');
    this.map = map;
    this.host = host;
    this.handlers = new Map();
    for (const row of handlers) {
      if (!row.event || !id(row.quest) || !id(row.condition) || row.sourceFlag !== 1) throw Error('Unsupported source quest handler');
      this.handlers.set(key(row), {...row});
    }
    this.accepted = new Set();
  }

  reset() { this.accepted.clear(); }

  apply(notification) {
    const record = this.handlers.get(key(notification));
    if (!record) return {ok:false, reason:'unregistered-source-handler'};
    const q = this.host.questRaid?.();
    if (!q || q.map !== this.map || q.scav || !q.raid?.player || q.raid.ended || q.raid.player.body?.dead) return {ok:false, reason:'inactive-raid'};
    const state = q.p?.quests?.tasks?.[record.quest];
    if (state?.s !== 'started') return {ok:false, reason:'quest-not-active'};
    const identity = record.quest + ':' + record.condition;
    if (this.accepted.has(identity)) return {ok:true, applied:false};
    if (typeof q.objectives !== 'function' || typeof q.bump !== 'function') return {ok:false, reason:'missing-quest-consumer'};
    const match = q.objectives(['sourceEvent','plantItem','plantQuestItem']).find(([task, objective]) => task.id === record.quest &&
      objective.id === record.condition && objective.source?.event === record.event &&
      objective.source?.handler === 'HandlerCompleteQuestCondition' && objective.source?.map === this.map);
    // The normal quest engine checks prior objectives and map gates. Do not
    // manufacture a template from a notification. Source-bound repair/plant
    // objectives retain their ordinary type; a visit/kill with the same ID
    // never becomes an event objective merely because an event arrived.
    if (!match) return {ok:false, reason:'missing-or-gated-source-objective'};
    const [task, objective] = match;
    const goal = Math.max(1, objective.count ?? 1);
    if (!Number.isFinite(goal)) return {ok:false, reason:'invalid-objective-goal'};
    const current = state.obj?.[objective.id] || 0;
    if (current >= goal || this.accepted.has(identity)) return {ok:true, applied:false};
    q.bump(task, objective, goal - current, objective.text || '剧情目标已达成');
    if (state.obj?.[objective.id] !== goal) return {ok:false, reason:'quest-write-not-applied'};
    this.accepted.add(identity);
    return {ok:true, applied:true, quest:record.quest, condition:record.condition};
  }
}
