// Unity Timeline ActivationTrack semantics. Source clips are intervals; no
// generated geometry or effect replaces an absent bound source GameObject.
// Enum reference: docs.unity.cn/Packages/com.unity.timeline@1.6/api/
// UnityEngine.Timeline.ActivationTrack.PostPlaybackState.html
export class TerminalActivation {
  constructor(tracks, nodes) {
    this.rows = [];
    this.stopped = false;
    const seen = new Set();
    for (const track of tracks || []) {
      const node = nodes.get(track.node);
      if (!node || seen.has(track.node) || ![0,1,2,3].includes(track.postPlaybackState)) throw Error('Unresolved or conflicting Terminal activation binding');
      if (!Array.isArray(track.clips) || track.clips.some(c => !Number.isFinite(c.start) || c.start < 0 || !Number.isFinite(c.duration) || c.duration <= 0)) throw Error('Invalid Terminal activation interval');
      seen.add(track.node);
      this.rows.push({track, node, initial:node.visible, current:node.visible});
    }
  }

  apply(time) {
    if (this.stopped || !Number.isFinite(time) || time < 0) return false;
    for (const row of this.rows) {
      row.current = row.track.clips.some(c => time >= c.start && time < c.start + c.duration);
      row.node.visible = row.current;
    }
    return true;
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    for (const row of this.rows) {
      switch (row.track.postPlaybackState) {
        case 0: row.node.visible = true; break;
        case 1: row.node.visible = false; break;
        case 2: row.node.visible = row.initial; break;
        case 3: row.node.visible = row.current; break;
      }
    }
  }
}
