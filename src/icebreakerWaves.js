// Icebreaker AIPlace events. The scene contains exact boxes and names. The
// cached PvE rows omit the server joins, so the local matching stays explicit.
import { Bot } from './ai.js';
import { BOSSES, bossOpts } from './bosses.js';
import { groupPoints, navPoint } from './spawns.js';
import { insideIcebreakerBox } from './icebreakerLogic.js';
import { ICEBREAKER_WAVES } from './icebreakerWaveData.js';

export function icebreakerEvent(region, humans) {
  if (typeof region.events === 'string') return region.events;
  return region.events.find(([min, max]) => humans >= min && humans <= max)?.[2];
}

function layout(raid, groups) {
  const { map, player } = raid, planned = [], occupied = raid.bots.filter(b => b.alive);
  const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const free = p => (Math.abs(p.y - player.y) > 1.8 || distance(p, player) >= 2) &&
    occupied.every(b => Math.abs(p.y - b.y) > 1.8 || distance(p, b) >= .9);
  for (const { role, zone, escort, count = 0 } of groups) {
    if (!BOSSES[role] || (count && !BOSSES[escort])) return null;
    const anchors = [];
    for (const source of ICEBREAKER_WAVES.points[zone]) {
      const p = navPoint(map, source, 1);
      if (p && Math.abs(p.y - source[1]) < .6) anchors.push({ ...p, yaw: source[3] });
    }
    // Use distinct scene points first. Some small zones have fewer points
    // than escorts, so use the normal squad offsets on the same walkable deck.
    const choices = anchors.filter(free);
    if (choices.length < count + 1) {
      for (const p of anchors) {
        for (const q of groupPoints(map, p, 7).slice(1)) {
          if (q !== p && map.nav.comp[q.poly] === map.nav.main) choices.push({ ...q, yaw: p.yaw });
        }
      }
    }
    for (let n = 0; n <= count; n++) {
      const pos = choices.find(free);
      if (!pos) return null;  // reserve the full wave before creating any bots
      occupied.push(pos);
      planned.push({ ...pos, role: n ? escort : role, zone });
    }
  }
  return planned;
}

export class IcebreakerWaves {
  constructor() { this.reset(); }
  reset() {
    this.events = new Map();
    this.pending = new Map();
    this.remaining = ICEBREAKER_WAVES.regions.slice();
  }
  update(raid) {
    const p = raid?.player;
    if (!p || raid.ended || p.body?.dead || raid.scavMode || !raid.botRules ||
        !raid.rules?.bosses || raid.rules.amount === 'NoBots') return;
    const center = { x: p.x, y: p.y + .9, z: p.z };
    for (let i = this.remaining.length - 1; i >= 0; i--) {
      const region = this.remaining[i];
      // This game has one human participant. AI allies and enemies do not count.
      const name = icebreakerEvent(region, 1);
      if (this.events.has(name)) { this.remaining.splice(i, 1); continue; }
      if (!insideIcebreakerBox(region.box, center)) continue;
      const groups = ICEBREAKER_WAVES.inferredGroups[name];
      const entry = { t: raid.t, kind: 'icebreaker', event: name, mono: region.mono, n: 0 };
      if (groups) {
        const retry = this.pending.get(name);
        if (retry && raid.t < retry.at) continue;
        const positions = layout(raid, groups);
        if (!positions) {
          this.pending.set(name, { at: raid.t + 1, reason: 'no-safe-layout' });
          continue;
        }
        this.pending.delete(name);
        entry.inferred = true;
        entry.sourceRows = groups.map(g => g.index);
        for (const pos of positions) {
          const opts = bossOpts(pos.role, raid.chars);
          const bot = new Bot(raid.map, raid, pos, opts);
          bot.bossGear = opts.gear;
          bot.yaw = pos.yaw;
          bot.role = pos.role;
          bot.group = 'icebreaker-' + name;
          bot.zone = pos.zone;
          bot.syncMesh();
          raid.bots.push(bot);
          entry.n++;
        }
        raid.tuneBots?.();
        raid.newBotGuns?.();
      } else {
        // T2 has no matching PvE row. Engine ambush roles lack exact presets.
        entry.unbound = true;
      }
      this.events.set(name, entry);
      this.remaining.splice(i, 1);
      (raid.spawnLog ??= []).push(entry);
    }
  }
}
