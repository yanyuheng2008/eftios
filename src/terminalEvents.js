// Source-driven opening sequence adapter. It does NOT play or auto-skip a
// cutscene. A real playback host must acknowledge started/completed callbacks.
// tools/export_terminal_events.py -> assets/maps/terminal/events.json.
export class TerminalEvents {
  constructor(config, host = {}) {
    if (config?.schema !== 1 || config.map !== 'terminal') throw new Error('Invalid Terminal event configuration');
    this.config = config;
    this.host = host;
    this.timelines = new Map(config.timelines.map(t => [t.id, t]));
    this.phase = 'idle';
    this.current = null;
    this.remaining = 0;
    this.done = new Set();
    this.disposed = false;
    for (const id of [config.opening.first, config.opening.second]) {
      if (!this.timelines.has(id)) throw new Error('Missing Terminal timeline: ' + id);
    }
  }

  get state() {
    return { phase: this.phase, current: this.current, remaining: this.remaining, completed: [...this.done] };
  }

  block(reason) {
    if (this.disposed) return false;
    this.phase = 'blocked';
    this.host.onBlocked?.(reason);
    return false;
  }

  request(id) {
    if (this.disposed || !['idle', 'interlude'].includes(this.phase) || typeof this.host.requestCutscene !== 'function') return false;
    const timeline = this.timelines.get(id);
    if (!timeline) return false;
    const opening = this.config.opening;
    if (this.phase === 'idle' && id !== opening.first) return false;
    if (this.phase === 'interlude' && (id !== opening.second || this.remaining > 0 || !this.done.has(opening.first))) return false;
    return this.#requestPlayback(timeline);
  }

  #requestPlayback(timeline) {
    this.phase = 'requested';
    this.current = timeline.id;
    try {
      if (this.host.requestCutscene(timeline) !== true) return this.block('Cutscene playback unavailable: ' + timeline.id);
    } catch (error) { return this.block('Terminal playback request failed: ' + String(error)); }
    return true;
  }

  // Four alternative source endings, not four consecutive movies. The source
  // campaign/exit consumer must authorize exactly one; quest IDs in a bank do
  // not by themselves prove the player's ending. No guessed default ending.
  requestEnding(id) {
    const { first, second } = this.config.opening;
    if (this.disposed || this.phase !== 'complete' || !this.done.has(first) || !this.done.has(second)) return false;
    const timeline = this.timelines.get(id);
    if (!timeline || id === first || id === second || typeof this.host.requestCutscene !== 'function') return false;
    let proof;
    try { proof = this.host.authorizeEnding?.(timeline); }
    catch (error) { return this.block('Terminal ending gate failed: ' + String(error)); }
    if (proof?.allowed !== true || proof.id !== id || proof.sourceQuest !== timeline.sourceQuest) return false;
    return this.#requestPlayback(timeline);
  }

  startRaid() {
    if (this.phase !== 'idle' || this.disposed) return false;
    return this.request(this.config.opening.first);
  }

  cutsceneStarted(id) {
    if (this.disposed || this.phase !== 'requested' || this.current !== id) return false;
    this.phase = 'playing';
    for (const action of this.timelines.get(id).onStart) {
      if (this.disposed || this.phase !== 'playing') return false;
      try {
        if (typeof this.host.onAction !== 'function' || this.host.onAction(action, { id, phase: 'start' }) === false) return this.block('Terminal start action is unavailable: ' + action);
      } catch (error) { return this.block('Terminal start action failed: ' + action + ': ' + String(error)); }
    }
    return true;
  }

  cutsceneCompleted(id) {
    if (this.disposed || this.phase !== 'playing' || this.current !== id || this.done.has(id)) return false;
    const opening = this.config.opening;
    if (id === opening.second && !this.done.has(opening.first)) return false;
    // The completing phase reserves this callback against reentrancy. Commit
    // completed only after every action succeeded: failed doors/actions must
    // not leave a false completed entry in diagnostics or saved progression.
    this.current = null;
    this.phase = 'completing';
    this.remaining = 0;
    for (const action of this.timelines.get(id).onComplete) {
      if (this.disposed || this.phase !== 'completing') return false;
      try {
        if (action === opening.doorAction) {
          const applied = this.host.openDoors?.([...opening.doorIds], opening.openTarget);
          if (applied !== true) return this.block('Terminal scripted opening door is unavailable');
        }
        if (typeof this.host.onAction !== 'function' || this.host.onAction(action, { id, phase: 'complete' }) === false) return this.block('Terminal completion action is unavailable: ' + action);
      } catch (error) { return this.block('Terminal completion action failed: ' + action + ': ' + String(error)); }
    }
    if (this.disposed || this.phase !== 'completing') return false;
    this.done.add(id);
    this.phase = id === opening.first ? 'interlude' : id === opening.second ? 'complete' : 'ended';
    this.remaining = id === opening.first ? opening.delaySeconds : 0;
    return true;
  }

  update(dt) {
    if (this.disposed || this.phase !== 'interlude' || !Number.isFinite(dt) || dt <= 0) return false;
    this.remaining = Math.max(0, this.remaining - dt);
    return this.remaining === 0 ? this.request(this.config.opening.second) : false;
  }

  dispose() {
    this.disposed = true;
    this.phase = 'disposed';
    this.current = null;
    this.remaining = 0;
    this.host = {};
  }
}

// Uses the existing Door setter/animation and dynamic navigation hooks. Never
// moves the player, edits static collision, or unlocks an unrelated door.
export function openTerminalDoors(doors, ids, target = 1) {
  if (target !== 1 || !Array.isArray(ids) || !ids.length) return false;
  const selected = ids.map(id => doors?.list?.find(door => door.id === id));
  if (selected.some(door => !door || door.noPower)) return false;
  for (const door of selected) {
    const closed = door.target < .5;
    door.locked = false;
    door.kicking = false;
    door.target = 1;
    if (closed) {
      door.lib?.sound?.(door, 'open');
      door.onOpen?.();
    }
  }
  return true;
}
