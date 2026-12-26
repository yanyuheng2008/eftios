// bottalk.js - 人机说话。照 PC 离线端 (GameAssembly.dll 的地址、数值出处和取舍: analysis/offline_audio/VOICES.md)
//  一句话从想说到响要过三关: Bot 自己 (0.15 秒内只留最要紧的一句, 两句之间隔 5 秒左右) → 小队 (谁都别接话 / 同一类话别重复) → 嘴 (正说着的话只能被更要紧的打断)。
//  录音: assets/audio/index.json 的 talk_<嗓子> 组 (tools/export_bot_voices.py)。用到才载, 有自己的一小块缓存, 不占枪声、脚步、搜索声的额度。
//  时间一律用战局秒数 (raid.t), 暂停时一起停。
import { earshot } from './audio.js';
import { hearingOf, GUNSHOT, GUNSHOT_SILENCED } from './hearing.js';

// 触发编号 = 离线端 EPhraseTrigger
export const SAY = { OnAgony: 9, OnEnemyGrenade: 11, OnGrenade: 22, OnFirstContact: 12, OnLostVisual: 13, OnFriendlyDown: 14, OnBeingHurt: 15, Dissapoinment: 16, OnEnemyDown: 18, OnEnemyShot: 19, OnRepeatedContact: 21, OnWeaponReload: 23,
  OnDeath: 26, OnFight: 27, OnMutter: 28, GetInCover: 45, HandBroken: 48, LegBroken: 49, HurtNearDeath: 56, Clear: 58, Scav: 70, UnderFire: 105 };
export const SAY_NAME = { 9: '断气', 11: '手雷！', 22: '扔雷了', 12: '发现敌人', 13: '敌人不见了', 14: '同伴倒下', 15: '挨打', 16: '挨打后骂', 18: '击倒敌人', 19: '打中敌人', 21: '又看见敌人', 23: '换弹', 26: '死亡', 27: '交火', 28: '嘟囔', 45: '找掩体', 48: '断手', 49: '断腿', 56: '濒死', 58: '安全了', 70: '警告离开', 105: '挨枪' };
// 0x22f6930: 同一瞬间几句抢着说时听谁的。没列的算 0
const PRIORITY = { 26: 199, 9: 198, 12: 96, 21: 95, 11: 93, 22: 86, 49: 92, 48: 91, 56: 90, 45: 89, 15: 88, 13: 84, 23: 83, 19: 82, 27: 78, 14: 66, 18: 50, 28: 42 };
// <角色>_BotGlobalSettings: [全队闭嘴秒, 同一类话最短隔, 最长隔, 巡逻嘟囔间隔]。嘟囔 = TALK_DELAY_BIG 夹在 MIN_TALK_DELAY 和 100 之间; 全部角色见 analysis/offline_audio/talk-settings.json
export const RULES = { assault: [1, 20, 60, 35], marksman: [-1, -1, 60, 35], pmcUSEC: [5, 20, 60, 45.1], pmcBEAR: [5, 20, 60, 45.1], pmcBot: [5, 20, 60, 45.1],
  bossKilla: [5, 30, 60, 45.1], bossTagilla: [5, 30, 60, 45.1], bossTagillaAgro: [5, 30, 60, 45.1], bossKillaAgro: [5, 30, 60, 45.1], bossKojaniy: [5, -1, 20, 34.1], followerKojaniy: [5, 20, 60, 55.1],
  exUsec: [5, 20, 60, 45.1], bossKnight: [5, 30, 60, 45.1], followerBigPipe: [5, 30, 60, 45.1], followerBirdEye: [5, 20, 60, 55.1], bossZryachiy: [5, 20, 60, 45.1], followerZryachiy: [5, 20, 60, 45.1],
  bossSanitar: [5, 30, 60, 45.1], followerSanitar: [5, 30, 60, 45.1], sectantPriest: [999999, 999999, 60, 100], sectantWarrior: [999999, 999999, 60, 100], bossGluhar: [5, 20, 60, 45.1], followerGluharAssault: [5, 20, 60, 45.1], followerGluharSecurity: [5, 20, 60, 45.1], followerGluharScout: [5, 20, 60, 45.1], bossKolontay: [5, 20, 20, 23.1], followerKolontaySecurity: [5, 20, 20, 45.1] };   // 邪教徒不说话
export const TALK_DELAY = 5, QUERY = .15;      // __BotGlobalSettings.TALK_DELAY; 候选等待 (0x1b3c430)
const LOST_CHANCE = 35, FIGHT_EVERY = 15, FIGHT_CHANCE = 50, COVER_EVERY = 20, BODY_RADIUS = 30, MATE_NEAR = 50;
const HIT_CHANCE = 30, KILL_CHANCE = 70, HOT_SHOT = 15, HOT_HURT = 20;
// 情绪标签 (ETagStatus)。一组里两边都写了又不沾边才算对不上 (0x264b0d0)
export const TAG = { Unaware: 1, Aware: 2, Combat: 4, Solo: 8, Coop: 16, Bear: 32, Usec: 64, Scav: 128, Healthy: 1024, Injured: 2048, BadlyInjured: 4096, Dying: 8192 };
const FIELDS = [7, 24, 224, 768, 15360];
export const tagsMatch = (clip, want) => FIELDS.every(f => !(clip & f) || !(want & f) || (clip & want & f) !== 0);

// 哪种角色用哪些嗓子: Scav 六种按离线端刷新档案的权重 (analysis/spt/bots/assault.json / marksman.json 的 appearance.voice), PMC 各用自己阵营的五种
const VOICES = { assault: [['Scav_1', 13], ['Scav_2', 14], ['Scav_3', 16], ['Scav_4', 14], ['Scav_5', 12], ['Scav_6', 13]],
  marksman: [['Scav_1', 9], ['Scav_2', 17], ['Scav_3', 11], ['Scav_4', 12], ['Scav_5', 8], ['Scav_6', 15]],
  USEC: ['Usec_1', 'Usec_2', 'Usec_3', 'Usec_4', 'Usec_5'].map(v => [v, 1]), BEAR: ['Bear_1', 'Bear_1_Eng', 'Bear_2', 'Bear_2_Eng', 'Bear_3'].map(v => [v, 1]) };
export function pickVoice(kind = 'assault', rng = Math.random) {
  const list = VOICES[kind] || VOICES.assault; let r = rng() * list.reduce((s, [, w]) => s + w, 0);
  for (const [v, w] of list) { r -= w; if (r < 0) return v; } return list[list.length - 1][0];
}

// 一种嗓子的录音。没放完一轮之前不重复 (0x38a7aa0), 记在嗓子上: 两个同嗓子的 Bot 也不会接连说同一句
export class Lines {
  constructor(groups) { this.groups = groups; this.played = new Map(); }
  bank(voice, trig) { return this.groups?.['talk_' + voice]?.settings.banks[trig] || null; }
  // ready(文件): 已经载好的。给了就在合适的里面优先挑载好的 (挨打、死亡要立刻响)
  pick(voice, trig, tags, rng = Math.random, ready = null) {
    const bank = this.bank(voice, trig); if (!bank) return null;
    const key = voice + ':' + trig; let used = this.played.get(key); if (!used) this.played.set(key, used = new Set());
    const fit = bank.c.map((c, i) => i).filter(i => bank.any || tagsMatch(bank.c[i][0], tags)); if (!fit.length) return null;
    let pool = fit.filter(i => !used.has(i));
    if (pool.length <= 1) { for (const i of fit) used.delete(i); if (!pool.length) pool = fit; }
    const near = ready && pool.filter(i => ready(this.file(voice, trig, i))); if (near?.length) pool = near;
    const i = pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))]; used.add(i);
    const [mask, vol, fall, len] = bank.c[i]; return { voice, trig, i, file: this.file(voice, trig, i), mask, vol, fall, len };
  }
  file(voice, trig, i) { return this.groups['talk_' + voice].cues[trig][i]; }
}

// 嘴 (播放器 0x1f07a20): 正说着的话只能被重要度更高的打断; 排着的那句 (晚一点说的 / 自己接的话) 等嘴空了再说
export class Mouth {
  constructor(lines, voice, rng = Math.random) { this.lines = lines; this.voice = voice; this.rng = rng; this.until = 0; this.importance = -1; this.wait = null; this.shut = false; }
  play(trig, tags, now, ready) {
    const bank = this.shut ? null : this.lines.bank(this.voice, trig); if (!bank || now < this.until && bank.i <= this.importance) return null;
    const line = this.lines.pick(this.voice, trig, tags, this.rng, ready); if (!line) return null;
    if (now < this.until) this.wait = null;
    this.until = now + line.len + .1; this.importance = bank.i;
    if (bank.chain && Math.floor(this.rng() * 100) < bank.chain[1]) this.wait = { trig: bank.chain[0], tags, at: now + line.len };
    return line;
  }
  later(trig, tags, at) { this.wait = { trig, tags, at }; }
  tick(now, ready) { const w = this.wait; if (now < this.until || !w || !(now > w.at)) return null; this.wait = null; return this.play(w.trig, w.tags, now, ready); }
}

// 小队的嘴 (BotsGroup +0x110)
export class Squad {
  constructor() { this.quiet = -1; this.same = new Map(); }
  can(trig, now) { return !(this.quiet > now) && !((this.same.get(trig) ?? 0) > now); }
  said(trig, now, rule, rng = Math.random) { this.quiet = now + rule[0]; this.same.set(trig, now + rule[1] + rng() * (rule[2] - rule[1])); }
}

// 「手雷」和扔雷两类话是另一份清单 (tools/export_bot_nade_voices.py): 主清单载好以后并进去; 以后正式并进 index.json 的话这里什么都不做
let nade = null;
export function mergeNade(meta) {
  if (!meta?.groups || meta.nadeLines || typeof document === 'undefined') return; meta.nadeLines = true;
  (nade ||= fetch('./assets/audio/bot-nade.json').then(r => r.ok ? r.json() : null).catch(() => nade = null)).then(j => addLines(meta, j));
}
export function addLines(meta, j) {
  for (const [k, g] of Object.entries(j?.groups || {})) { const G = meta.groups[k]; if (!G) continue; for (const t in g.cues) if (!G.cues[t]) { G.cues[t] = g.cues[t]; G.settings.banks[t] = g.settings.banks[t]; } } for (const f in j?.clips) meta.clips[f] ||= j.clips[f];
}

const ready = () => typeof performance === 'undefined' ? Date.now() : performance.now();
const roleOf = b => b.marksman ? 'marksman' : b.role || (b.boss ? 'bossKilla' : 'assault');
export const ruleOf = b => RULES[roleOf(b)] || RULES.assault;
const FRACTURE_PARTS = ['larm', 'rarm', 'lleg', 'rleg'];
const savage = b => !b.pmc;

export class Talk {
  constructor(raid, rng = Math.random) {
    this.raid = raid; this.rng = rng; this.bots = new Map(); this.squads = new Map(); this.throats = new Throats(raid); this.log = []; this.warmT = 0;
    this.lines = new Lines(null); this.has = f => this.throats.has(f);
  }
  get now() { return this.raid.t; }
  chance(p) { return p > this.rng() * 100; }
  squadOf(b) { const k = b.group ?? b; let s = this.squads.get(k); if (!s) this.squads.set(k, s = new Squad()); return s; }
  of(b) {
    let s = this.bots.get(b); if (s) return s;
    this.bots.set(b, s = { mouth: new Mouth(this.lines, b.voice, this.rng), next: -1, query: null, at: 0, sees: false, met: false, fight: -1, press: Infinity, cover: -1, mutter: -1, hot: -1, reload: b.reload || 0, loaded: b.loaded, calm: b.state === 'patrol', broken: new Set(), gone: false });
    return s;
  }
  // ---------- 标签 ----------
  enemyTag() { return this.raid.scavMode ? TAG.Scav : String(this.raid.side || '').toUpperCase() === 'BEAR' ? TAG.Bear : TAG.Usec; }
  // Bot 的处境 (0x2448d60)
  mood(b) {
    const mates = b.group != null && this.raid.bots.some(o => o !== b && o.alive && o.group === b.group);
    return (b.state === 'combat' ? TAG.Combat | this.enemyTag() : b.state === 'search' ? TAG.Aware : TAG.Unaware) | (mates ? TAG.Coop : TAG.Solo);
  }
  // 人物自己的状态 (0x403c200 / 0x404f830 / 0x4066290)
  body(b, s) {
    const B = b.body, k = B.total() / B.totalMax(), low = p => B.hp[p] < .15 * B.max[p]; let hurt = 0; for (const p in B.hp) if (low(p)) hurt++;
    const health = low('head') || low('thorax') || k < .2 ? TAG.Dying : hurt > 2 || k < .4 ? TAG.BadlyInjured : k < .9 ? TAG.Injured : TAG.Healthy;
    const near = savage(b) && this.raid.bots.some(o => o !== b && o.alive && savage(o) && Math.hypot(o.x - b.x, o.y - b.y, o.z - b.z) < MATE_NEAR);
    return health | (this.now < s.hot ? TAG.Combat : TAG.Unaware) | (near ? TAG.Coop : TAG.Solo);
  }
  // ---------- 想说 ----------
  // group: 先问小队能不能说。不给 = 有敌人时才问 (0xc01ba0)
  want(b, trig, { mask = 0, group = b.state === 'combat' } = {}) {
    const s = this.of(b); if (s.gone || !b.alive || group && !this.squadOf(b).can(trig, this.now)) return;
    if (!s.query) { s.query = { trig, tags: this.mood(b) | mask }; s.at = this.now + QUERY; }
    else if ((PRIORITY[trig] || 0) > (PRIORITY[s.query.trig] || 0)) s.query = { trig, tags: this.mood(b) | mask };
  }
  speak(b, s, trig, tags) { this.tell(b, s.mouth.play(trig, tags | this.body(b, s), this.now, this.has)); }
  tell(b, line) {
    if (!line) return; const p = this.raid.player, d = Math.hypot(b.x - p.x, b.y - p.y, b.z - p.z);
    this.log.push({ t: +this.now.toFixed(2), id: b.id, name: b.name, role: roleOf(b), group: b.group ?? null, voice: line.voice, trig: line.trig, say: SAY_NAME[line.trig], file: line.file.split('/').pop(), len: line.len, fall: line.fall, d: +d.toFixed(1), heard: this.throats.say(b, line, p) });
    if (this.log.length > 400) this.log.shift();
  }
  // ---------- 每帧 ----------
  update() {
    const R = this.raid, t = this.now, groups = R.audio?.recordings?.meta?.groups;
    if (groups && groups !== this.lines.groups) { this.lines.groups = groups; mergeNade(R.audio.recordings.meta); if (!groups.talk_Scav_1) R.audio.recordings.refresh?.(); }   // 页面开着时换了新清单: 重取
    for (const b of R.bots) {
      const s = this.of(b), rule = ruleOf(b);
      if (!b.alive) { if (!s.gone) { this.speak(b, s, SAY.OnAgony, 0); this.fell(b, s); } this.settle(b, s, t); continue; }   // 没人打它就死了 = 流血死
      const sees = b.state === 'combat' && !!b.sawLast;
      if (sees !== s.sees) {
        s.sees = sees; s.press = sees ? Infinity : t + 5 + this.rng() * 3;
        if (sees) { this.want(b, s.met ? SAY.OnRepeatedContact : SAY.OnFirstContact, s.met ? { group: true } : { group: true, mask: this.enemyTag() }); s.met = true; }
        else if (this.chance(LOST_CHANCE)) this.want(b, SAY.OnLostVisual, { group: true });
      }
      if (b.loaded < s.loaded) { s.hot = t + HOT_SHOT; if (sees && t > s.fight) { s.fight = t + FIGHT_EVERY; if (this.chance(FIGHT_CHANCE)) this.want(b, SAY.OnFight, { group: true }); } }
      s.loaded = b.loaded;
      if (t > s.press && b.state === 'combat') { s.press = t + 5 + this.rng() * 3; this.want(b, SAY.OnFight, { group: true }); }   // 看不见了还压着打 (0x2ee5d40): 每 5–8 秒想喊一次
      if (b.reload > s.reload) this.speak(b, s, SAY.OnWeaponReload, 0);   // 换弹是人物自己喊的, 不经过 Bot 那两关
      s.reload = b.reload;
      for (let i = 0; i < FRACTURE_PARTS.length; i++) {
        const p = FRACTURE_PARTS[i];
        if (b.body.fracture?.[p] && !s.broken.has(p)) { s.broken.add(p); this.want(b, p[1] === 'l' ? SAY.LegBroken : SAY.HandBroken); }
      }
      const calm = b.state === 'patrol'; if (calm && !s.calm) this.want(b, SAY.Clear, { group: true }); s.calm = calm;
      if (calm && t > s.mutter) { s.mutter = t + rule[3] * (.8 + this.rng() * .4); this.want(b, SAY.OnMutter, { group: true }); }
      if (s.query && t > s.at) {
        const q = s.query; s.query = null;
        if (t > s.next) { const S = this.squadOf(b); if (S.can(q.trig, t)) { S.said(q.trig, t, rule, this.rng); this.speak(b, s, q.trig, q.tags); } s.next = t + TALK_DELAY * (.8 + this.rng() * .4); }   // 小队不让说也重新计时 (0xeafa9c)
      }
      this.settle(b, s, t);
    }
    this.throats.update(R.player); if ((this.warmT -= 1) < 0) { this.warmT = 45; this.warm(); }
  }
  settle(b, s, t) { this.tell(b, s.mouth.tick(t, this.has)); }
  // 离得近的几个先把最急的几句载好 (挨打、死亡、发现敌人)
  warm() {
    const p = this.raid.player, near = this.raid.bots.filter(b => b.alive).map(b => [Math.hypot(b.x - p.x, b.z - p.z), b]).filter(([d]) => d < 80).sort((a, b) => a[0] - b[0]).slice(0, 5);
    const seen = new Set(); for (const [, b] of near) { if (seen.has(b.voice)) continue; seen.add(b.voice);
      for (const [trig, n] of [[SAY.OnBeingHurt, 2], [SAY.OnDeath, 1], [SAY.OnFirstContact, 1]]) { const bank = this.lines.bank(b.voice, trig), used = this.lines.played.get(b.voice + ':' + trig); if (!bank) continue;
        const fresh = bank.c.map((c, i) => i).filter(i => !used?.has(i)); for (const i of fresh.slice(0, n)) this.throats.load(this.lines.file(b.voice, trig, i)); } }
  }
  // ---------- 战局里发生的事 ----------
  // 玩家打伤 / 打死了它 (raid.resolveHit)
  hit(b, damage, part) {
    const s = this.of(b), t = this.now; if (s.gone || !(damage > 0)) return;
    if (b.body.dead) { if (part === 'head') { s.mouth.shut = true; this.throats.stop(b); } else this.speak(b, s, SAY.OnDeath, 0); this.fell(b, s); return; }   // 打中头: 来不及出声 (0x402eee0)
    this.speak(b, s, SAY.OnBeingHurt, 0); s.hot = Math.max(s.hot, t + HOT_HURT);
    this.want(b, SAY.UnderFire, { group: false }); if (b.body.total() / b.body.totalMax() < .2) this.want(b, SAY.HurtNearDeath); this.want(b, SAY.OnBeingHurt); this.cover(b, s);
  }
  fell(b, s) {
    s.gone = true; s.query = null; s.mouth.wait = null; if (b.group == null) return;
    const mate = this.nearest(b, BODY_RADIUS); if (mate) this.want(mate, SAY.OnFriendlyDown, { group: true });   // 尸体倒下的声音 30 米内听得见 (DEAD_BODY_SOUND_RAD)
  }
  nearest(b, max, from = b) { let best = null, far = max; for (const o of this.raid.bots) { if (o === b || !o.alive || o.body.dead || o.group !== b.group) continue; const d = Math.hypot(o.x - from.x, o.y - from.y, o.z - from.z); if (d <= far) { far = d; best = o; } } return best; }
  cover(b, s) { if (b.state === 'patrol' && this.now > s.cover) { s.cover = this.now + COVER_EVERY; this.want(b, SAY.GetInCover); } }
  // 玩家开了一枪: 子弹擦着谁过去 (0xf4a3a0, 离人 1 米以内, 听得见枪声)。离线端 100 米外还想喊「狙击手」, 但和前一句优先级一样、永远轮不到, 所以没做
  shot(eye, dir, quiet) {
    for (const b of this.raid.bots) {
      if (!b.alive || b.body.dead) continue; const x = b.x - eye.x, y = b.y + (b.crouch ? .7 : 1.1) - eye.y, z = b.z - eye.z, along = x * dir.x + y * dir.y + z * dir.z, d = Math.hypot(x, y, z);
      if (along <= 0 || d * d - along * along > 1 || d > (quiet ? GUNSHOT_SILENCED : GUNSHOT) * hearingOf(b).sense) continue;
      this.want(b, SAY.UnderFire, { group: false }); this.cover(b, this.of(b));
    }
  }
  // 它打中了玩家 (0x402afd0): 占掉小队的额度以后才掷概率, 晚 0–1 秒说
  struck(b, dead) {
    if (!b?.alive || !this.bots.has(b)) return; const s = this.of(b), S = this.squadOf(b), trig = dead ? SAY.OnEnemyDown : SAY.OnEnemyShot; if (!S.can(trig, this.now)) return;
    S.said(trig, this.now, ruleOf(b), this.rng); if (this.chance(dead ? KILL_CHANCE : HIT_CHANCE)) s.mouth.later(trig, this.enemyTag() | this.body(b, s), this.now + this.rng());
  }
  // 警告 Scav 玩家离远点: 离他最近的那个说 (0x222f980)
  warn(b) { const p = this.raid.player, o = this.nearest(b, Math.hypot(b.x - p.x, b.y - p.y, b.z - p.z), p) || b; this.want(o, SAY.Scav, { group: false }); }
  stop() { this.throats.stopAll(); }
}

// 出声的那一半: 载录音、放、跟着人走。同时最多 MAX 张嘴, 多出来的按重要度和远近让位 (这个上限是本作定的)
const MAX = 8, LATE = .8, LEVEL = 10 ** (-.5 / 20);   // 混音器: World +4 分贝, 里面的 ObservedPlayerSpeech −4.5 分贝
export class Throats {
  constructor(raid, limit = 12 * 1024 * 1024, meta = null) { this.raid = raid; this.limit = limit; this.meta = meta; this.cache = new Map(); this.loading = new Map(); this.bytes = 0; this.live = new Map(); this.late = 0; this.failed = 0; }
  has(file) { return this.cache.has(file); }
  load(file) {
    const got = this.cache.get(file); if (got) { this.cache.delete(file); this.cache.set(file, got); return Promise.resolve(got); }
    if (this.loading.has(file)) return this.loading.get(file);
    const bank = this.raid.audio?.recordings, meta = this.meta || bank?.meta, clip = meta?.clips[file]; if (!clip || !bank.read) return Promise.resolve(null);
    const job = bank.read(file, clip, meta.m4a).then(buffer => { const e = { buffer, bytes: buffer.length * buffer.numberOfChannels * 4 }; this.cache.set(file, e); this.bytes += e.bytes;
      for (const [k, v] of this.cache) { if (this.bytes <= this.limit) break; if (k !== file) { this.cache.delete(k); this.bytes -= v.bytes; } } return e; }, () => { this.failed++; return null; }).finally(() => this.loading.delete(file));
    this.loading.set(file, job); return job;
  }
  // 返回听不听得见 (超出这句话能传的距离就不放, 0xa6c770)
  say(bot, line, listener) {
    this.stop(bot); const A = this.raid.audio, d = Math.hypot(bot.x - listener.x, bot.y - listener.y, bot.z - listener.z);
    if (!A?.ctx || !A.levels?.alerts || !A.levels.master || d > line.fall * (A.rolloff || 1) + 2) return false;
    if (this.live.size >= MAX) { const quiet = [...this.live].sort((a, b) => b[1].d - a[1].d)[0]; if (quiet[1].d <= d) return false; this.stop(quiet[0]); }
    const job = { line, d, voice: null, off: false, from: ready(), until: this.raid.t + line.len + 1 }; this.live.set(bot, job);
    const play = e => {
      if (job.off || !e || this.raid.paused || this.raid.ended || (ready() - job.from) / 1000 > LATE) { if (e && !job.off) this.late++; if (this.live.get(bot) === job) this.live.delete(bot); return; }
      const s = this.place(bot, line, this.raid.player); if (!s || A.ctx.state && A.ctx.state !== 'running' && !A.ctx.startRendering) { this.live.delete(bot); return; }
      job.voice = A.sourceVoice({ buffer: e.buffer, offset: 0, duration: e.buffer.duration, key: 'talk_' + line.voice, action: String(line.trig), variant: line.i, file: line.file }, 'alerts', s.gain, undefined, s);
      if (!job.voice) this.live.delete(bot);
    };
    const got = this.cache.get(line.file); if (got) play(got); else void this.load(line.file).then(play); return true;
  }
  place(bot, line, listener) { const s = earshot(bot, listener, true, line.fall, this.raid.audio.rolloff); return s && { ...s, moving: true, gain: s.gain * line.vol * LEVEL }; }
  // 边走边说: 音量和左右跟着人 (和听的人) 走
  update(listener) {
    const t = this.raid.audio?.ctx?.currentTime;
    for (const [bot, job] of this.live) {
      if (this.raid.t > job.until || job.voice && !this.raid.audio.voices?.has(job.voice)) { this.live.delete(bot); continue; }
      const v = job.voice; if (!v?.gainNode) continue; const s = this.place(bot, job.line, listener); job.d = Math.hypot(bot.x - listener.x, bot.y - listener.y, bot.z - listener.z);
      v.gainNode.gain.setTargetAtTime(s ? s.gain : 0, t, .06); if (s) this.raid.audio.steer(v, s, t);
    }
  }
  stop(bot) { const job = this.live.get(bot); if (!job) return; job.off = true; this.live.delete(bot); const v = job.voice; if (v) { try { v.stop(); } catch {} this.raid.audio.voices?.delete(v); } }
  stopAll() { for (const b of [...this.live.keys()]) this.stop(b); }
}
