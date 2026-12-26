// spawns.js - 玩家出生点、Bot 波次刷新、首领出生 (照 PC 离线端)
// 数据: game/assets/maps/<map>/spawns.json, 由 tools/export_spawns.py 从 PC 离线端地点 base (resources.assets 的 bigmap1 / Interchange1:
// SpawnPointParams / waves / BossLocationSpawn / exits / Bot* 参数) 导出; 撤离点坐标借 Lite 同名撤离点 (只用来按位置配 tarkov.dev 撤离点)。
import { SpawnSchedule,prepareSpawns } from './spawnSchedule.js';
const cache = new Map();
export function loadSpawns(base) {
  if (!cache.has(base)) cache.set(base, fetch(`${base}/spawns.json`).then(r => r.ok ? r.json().then(data=>prepareSpawns(base,data)) : null).catch(() => null));
  return cache.get(base);
}
// Lite 的取整随机 (0x66daf98 / 0x67ddd44): (rand & 0xffffff) / 16777215 × n, 截到 n-1
export const randIndex = (rng, n) => n > 0 ? Math.min(n - 1, Math.floor(rng() * n)) : 0;
// 闭区间 [a, b] 的整数; b < a 时取 a
export const randRange = (rng, a, b) => b < a ? a : a + Math.min(b - a, Math.floor(rng() * (b - a + 1)));

// 点位落到导航网格主连通块 (孤岛 / 屋顶上的点不用)
export function navPoint(map, p, r = 6) {
  const l = map.nearestNav(p[0], p[1], p[2], r);
  return l && map.nav.comp?.[l.poly] === map.nav.main ? l : null;
}

// Scene-authored rooftop marksmen without walkable nav. Require a physical roof
// beneath the footprint and headroom; never project them onto ground nav.
export function sniperPost(map, p) {
  const cover = map.moveCover || map.shotCover || map.cover;
  if (!cover?.distance || !Array.isArray(p) || !p.slice(0, 3).every(Number.isFinite)) return null;
  let y = null;
  for (const [dx, dz] of [[0, 0], [.2, 0], [-.2, 0], [0, .2], [0, -.2]]) {
    const detail = {}, origin = { x: p[0] + dx, y: p[1] + .5, z: p[2] + dz };
    const d = cover.distance(origin, { x: 0, y: -1, z: 0 }, 1.5, detail);
    if (!Number.isFinite(d) || d < 0 || d > 1.5 || !(detail.normal?.y >= .7)) return null;
    const h = origin.y - d;
    if (y === null) y = h; else if (Math.abs(h - y) > .3) return null;
    if (cover.distance({ ...origin, y: h + .05 }, { x: 0, y: 1, z: 0 }, 1.8) < 1.8) return null;
  }
  return { x: p[0], y: y + .02, z: p[2], yaw: p[3] || 0, poly: -1, stationary: true };
}

// 出生点在孤岛上、孤岛表说能翻回主块的 (迷宫一号房: 和外面隔着毒水池, 要翻下去再爬上来)
const islePoint = (map, p) => { const l = map.nearestNav(p[0], p[1], p[2], 1.5), c = l ? map.nav.comp?.[l.poly] : undefined; return l && map.isles && map.isles[c >> 3] >> (c & 7) & 1 ? l : null; };

// 玩家出生: 在该阵营全部出生点里均匀随机取一个, 选中点的入场区 (PC base Infiltration) 就是本局入场区。
// PMC = PC base 里 Categories=Player、Sides=Pmc / All 的点; Scav = Sides=Savage 的 Bot 点 (线上 base 标成 player+bot)。
export function pickPlayerSpawn(map, data, side, rng = Math.random) {
  const scav = side === 'scav', list = scav ? data?.scav : data?.pmc;
  if (list?.length) {
    for (let t = 0; t < 12; t++) {
      const i = randIndex(rng, list.length), s = list[i], l = navPoint(map, s) || (!scav && data.pmcIsles ? islePoint(map, s) : null);
      if (!l) continue;
      return { x: l.x, y: l.y, z: l.z, poly: l.poly, yaw: s[3], index: i, side: scav ? 'scav' : 'pmc',
        entry: scav ? null : data.entries[s[4]], zone: scav ? data.scavZones[s[4]] : null };
    }
  }
  const p = map.playerSpawn();
  return { ...p, index: -1, side: scav ? 'scav' : 'pmc', entry: null, zone: null };
}

// 开局首领 (PC base BossLocationSpawn): 按 BossChance 掷骰, BossZone 里随机一个区域; 区域里没有 Boss 类点时用该区域的 Bot 点。
// 正数 Time / 显式 trigger 不属于开局。保留源数据给后续调度，不能把剧情 9999 秒或延时记录提前刷出。
// 旧数据未写 time 时沿用开局行为；坏时间字段不按开局处理。此函数不是延时 / 剧情调度器。
// 给了 player 就和 Bot 一样离玩家 ≥ MinDistToFreePoint (工厂只有一个区域, 不挡会刷在脸上)
// 本地客户端逐行初始化/调度: 0x1e8a770 / 0xa47a30，每行自己的概率写入 +0xb8。
// 本项目选组阶段同样逐行抽签、允许多组入选；不据此推定线上跨图轮换或最终刷出保证。
export function pickBosses(map, data, rng = Math.random, player = null) {
  const out = [];
  const far = l => !player || Math.hypot(l.x - player.x, l.z - player.z) >= (data.director?.minDist ?? 0);
  for (const b of data?.bosses || []) {
    if (b.trigger || b.time !== undefined && !(Number.isFinite(b.time) && b.time <= 0)) continue;
    if (rng() >= b.chance) continue;
    const zones = b.zones.slice();
    while (zones.length) {
      const zone = zones.splice(randIndex(rng, zones.length), 1)[0];
      const zi = data.scavZones.indexOf(zone);
      const pts = b.points[zone]?.length ? b.points[zone] : data.scav.filter(s => s[4] === zi).map(s => s.slice(0, 4));
      const ok = pts.map(p => [p, navPoint(map, p)]).filter(([, l]) => l && far(l));
      if (!ok.length) continue;
      const free = ok.filter(([, l]) => out.every(o => Math.hypot(o.x - l.x, o.z - l.z) >= 8)), use = free.length ? free : ok;   // 别和已经刷了的那组叠在同一个点 (海关 Knight 和邪教徒共用 3 个点)
      const [p, l] = use[randIndex(rng, use.length)];
      const amounts = String(b.escortAmount ?? '0').split(',').map(Number).filter(n => n >= 0);   // BossEscortAmount: "2" 或 "1,2,2" (等概率取一个)
      out.push({ role: b.role, zone, x: l.x, y: l.y, z: l.z, poly: l.poly, yaw: p[3], escort: b.escort, escorts: amounts.length ? amounts[randIndex(rng, amounts.length)] : 0, ...(b.supports ? { squad: b.supports.flatMap(([role, n]) => Array(n).fill(role)) } : {}) }); break;   // supports: 几种护卫各几名 (Glukhar)
    }
  }
  return out;
}
export const pickBoss = (...a) => pickBosses(...a)[0] || null;

// Bot 导演 (PC 离线端地点 base, tools/export_spawns.py; 逻辑在 IL2CPP 代码里拿不到, 按字段含义实现, 取舍写在 PLAN「战局玩法数据」④):
//  * 原始波次保留在资源里；loadSpawns 按 OfflineOldSpawn / OfflineNewSpawn 启用各入口。
//  * 持续补位在 spawnSchedule.js：检查空位、等待门槛、按组准备，逐次调用才实际入场。
//  * 非地点的自定义波次或旧格式存档没有入口标志，沿用自带导演参数。
//  * 点位: 离玩家水平距离 ≥ MinDistToFreePoint、离撤离点 ≥ MinDistToExitPoint、落在导航主连通块。BotMax 只算 AI Scav 和首领 (PMC Bot 补的是玩家名额)。
// MaxDistToFreePoint / DelayToCanSpawnSec / isPlayers / MinMaxBots 没用上 (含义不确定)。
// 开局波次: t0 = -1 的在 tick(0) 就到点。BotMax / MaxBotPerZone = 0 当不设上限 (工厂日版 BotMax 0、夜版 MaxBotPerZone 0, 波次照样配着; 推断, 代码里没核到)。
const cap = v => v > 0 ? v : Infinity;
const DIFF = ['easy', 'normal', 'hard', 'impossible'];
export class BotDirector {
  // opts: 开局前「游戏设置」(raidrules.js botsOf): k = 数量倍率 (全图上限最多放宽到 1.6 倍, 再多手机吃不消), diff(原难度) → 这局的难度
  constructor(data, map, rng = Math.random, { k = 1, amount = 'AsOnline', diff = d => d } = {}) {
    this.map = map; this.rng = rng; this.diffOf = diff;
    const source = data.director;
    const preset = ['factory4_day','factory4_night','ground_zero','ground_zero_high'].includes(source.location);
    // 工厂、中心区按离线端的数量档改总量。项目仍保留手机 1.6 倍上限。
    // BotSpawnCountStep 是满员后的缺口门槛，和数量档、每波人数分别处理。
    const kk = preset ? (amount === 'Horde' ? 1.6 : 1) : Math.min(1.6, Math.max(1, k));
    const c = this.cfg = { ...source, botMax: Math.ceil(cap(source.botMax) * kk),
      perZone: Math.ceil(cap(source.perZone) * (preset ? 1 : kk)),
      step: Math.max(1, Math.round(source.step * (preset ? 1 : k))) };
    this.zones = data.botZones;
    this.open = (data.openZones?.length ? data.openZones : Object.keys(this.zones)).filter(z => this.zones[z]?.length);
    this.exits = (data.exits || []).filter(e => e.p).map(e => ({ x: e.p[0], y: e.p[1], z: e.p[2] }));
    this.sniperPosts = data.sniperPosts || {};
    this.authored = typeof c.legacy === 'boolean';
    this.schedule = this.authored && c.periodic ? new SpawnSchedule(c,rng,k) : null;
    if(!preset && this.schedule && k<1)c.botMax=Math.max(1,Math.round(c.botMax*k));
    this.waves = []; this.skippedWaves = []; const diff_ = this.diffOf;
    for (const [t0, t1, n0, n1, z, type, diff, slots] of data.waves) {
      const raw = slots ? slots[amount] ?? slots.AsOnline : randRange(rng, n0, n1) * k;
      const count = Math.floor(raw) + (raw % 1 && rng() < raw % 1 ? 1 : 0);
      if (z && !this.zones[z]?.length && !(type === 'marksman' && this.sniperPosts[z]?.length)) {
        this.skippedWaves.push({ zone: z, type: type || 'assault', reason: 'missing-zone-points', time: [t0, t1], slots: [n0, n1] });
        continue;
      }
      if (count < 1) continue;
      this.waves.push({ time: this.authored ? randRange(rng,t0,Math.max(t0,t1-1)) : t0 + rng() * Math.max(0, t1 - t0), count, zone: z || null, type: type || 'assault', diff: diff_(diff || 'normal') });
    }
    this.waves.sort((a, b) => a.time - b.time);
    this.total = this.waves.reduce((s, w) => s + w.count, 0);
    this.windows = [];
    for (let t = c.start; !this.authored && t < c.stop;) {
      const on = c.on[0] + rng() * (c.on[1] - c.on[0]); this.windows.push([t, Math.min(c.stop, t + on)]);
      t += on + c.off[0] + rng() * (c.off[1] - c.off[0]);
    }
    this.nextCheck = c.start; this.pending = 0; this.group = 0;
    // 仅七张持续补位地图；工厂等纯波次地图不挂起。保留未满时的原刷新节奏和每批上限。
    const mapId = String(map.base || map.name || '').split(/[?#]/)[0].split('/').filter(Boolean).pop();
    this.refillGate = !this.authored && c.periodic !== false && c.stop > c.start && c.period > 0 &&
      ['customs','woods','interchange','ground_zero','ground_zero_high','shoreline','lighthouse'].includes(mapId);
    this.waitFull = false;
  }
  alive(ctx) { return ctx.bots.filter(b => b.alive && !b.pmc).length; }
  inWindow(t) { return this.windows.some(([a, b]) => t >= a && t < b); }
  zoneCount(zone, ctx) { return ctx.bots.filter(b => b.alive && b.zone === zone).length; }
  pointOk(p, ctx) {
    const c = this.cfg, pl = ctx.player;
    if ((p.x - pl.x) ** 2 + (p.z - pl.z) ** 2 < c.minDist ** 2) return false;
    for (const e of [...this.exits, ...(ctx.exits || [])]) if (Math.hypot(e.x - p.x, e.z - p.z) < c.exitDist && Math.abs(e.y - p.y) < 5) return false;
    return true;
  }
  // sniper: 狙击 Scav 站在山顶 / 屋顶这类和主路网不连的小块上 (原版就在那里不下来), 不要求主连通块
  pickIn(zone, ctx, sniper = false) {
    if (this.zoneCount(zone, ctx) >= this.cfg.perZone) return null;
    if (sniper && this.sniperPosts[zone]?.length) {
      if (this.zoneCount(zone, ctx) >= this.sniperPosts[zone].length) return null;
      for (const post of this.shuffled(this.sniperPosts[zone])) {
        const l = sniperPost(this.map, post.p);
        if (l && this.pointOk(l, ctx) && !ctx.bots.some(b => b.alive && Math.hypot(b.x - l.x, b.y - l.y, b.z - l.z) < 1)) return l;
      }
      return null; // Missing collision is not permission to use a ground point.
    }
    const pts = (this.zones[zone] || []).slice();
    while (pts.length) {
      const p = pts.splice(randIndex(this.rng, pts.length), 1)[0], l = navPoint(this.map, p, 4) || (sniper ? this.map.nearestNav(p[0], p[1], p[2], 4) : null);
      if (l && this.pointOk(l, ctx)) return l;
    }
    return null;
  }
  shuffled(list) { const a = list.slice(); for (let i = a.length - 1; i > 0; i--) { const j = randIndex(this.rng, i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
  difficulty() { return this.diffOf(this.roll()); }
  roll() { const d = this.cfg.difficulty || {}, w = DIFF.map(k => d[k] || 0), s = w.reduce((a, b) => a + b, 0) || 1; let r = this.rng() * s; for (let i = 0; i < w.length; i++) { r -= w[i]; if (r < 0) return DIFF[i]; } return 'normal'; }
  // ctx = { player: {x, y, z}, bots: [{x, y, z, alive, zone, pmc}], exits: [{x, y, z}] }; 返回 null 或 {kind, zone, at, count, group, type, diff}
  tick(now, ctx) {
    const c = this.cfg, room = c.botMax - this.alive(ctx);
    this.schedule?.poll(now,room);
    // 满员时清掉未消费的补位名额并推进检查钟，不能让过期波次抢走刚空出的单个位置。
    // 看检查时的空位而非累计击杀；等候期内不丢波次，也不按每帧反复延后检查。
    if (this.refillGate && (room <= 0 || this.waitFull)) {
      this.pending = 0;
      if (!this.waitFull || now >= this.nextCheck) {
        this.waitFull = room < Math.min(c.step, c.botMax);
        this.nextCheck = this.waitFull ? Math.max(c.start, now + c.period) : now;
      }
      if (this.waitFull) return null;
    }
    if (room <= 0) return null;
    for (let i = 0; i < this.waves.length && this.waves[i].time <= now; i++) {
      const w = this.waves[i];
      if (this.authored) {
        if (w.time >= 0 && now <= w.time) continue;
        if (w.retryAt != null && now < w.retryAt) continue;
        // An opening of one place cannot split an already prepared group.
        // Reconsider it on the next queue service, not on the kill itself.
        if (w.retryAt == null) { w.queuedAt=now; w.retryAt=now+3; }
        else { w.retryAt=now+3; if(now-w.queuedAt<=3)continue; }
        if (Math.min(w.count,c.perZone,c.botMax)>room) continue;
      }
      for (const zone of w.zone ? [w.zone] : this.shuffled(this.open)) {
        if(this.authored&&c.perZone-this.zoneCount(zone,ctx)<Math.min(w.count,c.perZone,c.botMax))continue;
        const at = this.pickIn(zone, ctx, w.type === 'marksman'); if (!at) continue;
        const n = Math.min(w.count, room, c.perZone - this.zoneCount(zone, ctx), at.stationary ? 1 : Infinity);
        if ((w.count -= n) <= 0) this.waves.splice(i, 1);
        return { kind: 'wave', zone, at, count: n, group: ++this.group, type: w.type, diff: w.diff };
      }
    }
    if(this.authored)return this.schedule?.take(this,ctx,room)??null;
    if (c.periodic !== false && now >= this.nextCheck && now >= c.start && now <= c.stop) { this.nextCheck = now + c.period; if (this.inWindow(now)) this.pending = Math.min(c.step, room); }
    if (this.pending > 0) {
      const g = c.group, size = g?.enabled && this.rng() < g.chance ? randRange(this.rng, g.min, g.max) : 1;
      for (const zone of this.shuffled(this.open)) {
        const snipe = c.snipe?.includes(zone); if (snipe && this.zoneCount(zone, ctx)) continue;   // 狙击区 (海岸线碉堡 / 水电站屋顶): 一次一个狙击 Scav
        const at = this.pickIn(zone, ctx, snipe); if (!at) continue;
        const n = snipe ? 1 : Math.max(1, Math.min(size, this.pending, room, c.perZone - this.zoneCount(zone, ctx)));
        this.pending -= n;
        return { kind: 'periodic', zone, at, count: n, group: ++this.group, type: snipe ? 'marksman' : 'assault', diff: this.difficulty() };
      }
      this.pending = 0;
    }
    return null;
  }
}
// 撤离点入场区 (PC base exits[].EntryPoints): 本局入场区不在列表里的撤离点不开放。
// 本作撤离点来自 tarkov.dev (map.loadExtracts), 按水平 15 m 内对上 base 撤离点 (坐标借 Lite 同名撤离点); 对不上的不加限制。
export function liteExit(data, e) {
  let best = null, bd = 15;
  for (const x of data?.exits || []) { if (!x.p) continue; const d = Math.hypot(x.p[0] - e.x, x.p[2] - e.z); if (d < bd) { bd = d; best = x; } }
  return best || data?.exits?.find(x => x.name && x.name === e.name) || null;   // 实验室两扇大门: 触发区在门外通道尽头, 离登记点二十多米, 按名字认
}
export function exitsForEntry(extracts, data, entry) {
  if (!entry || !data?.exits?.length || !extracts?.length) return extracts;
  const out = extracts.filter(e => { const x = liteExit(data, e); return !x || !x.entry.length || x.entry.includes(entry); });
  return out.length ? out : extracts;
}
// PMC 撤离点是否开放按 PC base 的 Chance (100 = 必开, 50 = 五五开); 对不上的按 100。至少留一个开着。
export function rollExits(extracts, data, rng = Math.random) {
  const out = (extracts || []).map(e => ({ ...e, open: rng() * 100 < (liteExit(data, e)?.chance ?? 100) }));
  if (out.length && !out.some(e => e.open)) out[randIndex(rng, out.length)].open = true;
  return out;
}
// 一组 Bot 在同一点刷, 围着点位错开 1.2 m (落不到导航网格的偏移跳过)
export function groupPoints(map, at, n) {
  if (at.stationary) return n > 0 ? [at] : [];
  const out = [at], offs = [[1.2, 0], [-1.2, 0], [0, 1.2], [0, -1.2], [1.2, 1.2], [-1.2, -1.2]];
  for (const [dx, dz] of offs) {
    if (out.length >= n) break;
    const l = map.locate(at.x + dx, at.z + dz, at.y, 1.5);
    if (l && Math.abs(l.y - at.y) < 1 && (!map.doorNav || at.poly === undefined || map.doorNav.joined(at.poly, l.poly))) out.push({ x: at.x + dx, y: l.y, z: at.z + dz, poly: l.poly });
  }
  while (out.length < n) out.push(at);
  return out;
}
