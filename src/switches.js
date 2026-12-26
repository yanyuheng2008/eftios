// switches.js - 开关 / 警报, 和挂在它们上面的门 (PC 离线端 EFT.Interactive.Switch / DoorSwitch / InteractiveSubscriber)
// 数据: assets/maps/<map>/switches.json (tools/export_unity_switches.py; 格式和离线端字段写在那里)。
// 立交桥上的例子: KIBA 店外门、药房门 (通电后用钥匙), 21WS 集装箱门、安全屋门 (通电后在读卡器上刷卡, 安全屋的读卡器在二层厕所)。
// 规则 (离线端场景里连好的线):
//   * 门通电才能操作: 离线端门上的交互盒由电闸打开才启用, 没电时门边显示「没有电」。电闸合上以后不能再拉回来。
//   * 有读卡器的门禁门: 只能在读卡器那里刷卡开锁, 刷了门就开; 没电时读卡器和门都显示「没有电」。
//   * 门打开 → 警报节点打开 → 循环警报声; 关门不停。控制台「关闭警报」把警报节点锁上, 之后再开门也不响 (锁着的节点打不开); 开门前先去关也有效。
//   * 立交桥电闸同时打开商场警报 (Node_Alarm), 两个控制台都能关它, KIBA 的只有 Node_Alarm_Kiba_Console 能关。
// 取舍: 警报不引 Bot (场景里警报只连着灯和声源, 没有任何 AI 对象); 触发时机取「门打开」不取「开锁」(字段只有一条到节点的引用, 判定在 IL2CPP 代码里);
//   换灯、转灯、橱窗音乐没做。
import { Lids } from './lids.js';
import { MallRelay } from './mallRelay.js';
import { MallBasement, STATION_SAFE } from './mallBasement.js';
import { mechanismDoor } from './hearing.js';
import { ITEMS } from './items.js';
export const LOCKED = 1, SHUT = 2, OPEN = 4;   // _doorState
const OP = [OPEN, SHUT, SHUT, OPEN, LOCKED];    // EInteractionType: 开 / 关 / 开锁 / 踹 / 锁 → 之后的状态

export const NO_POWER = '没有电，要先去电站合上总闸';   // 离线端只写「没有电」, 后半句是给玩家的提示
const cardName = id => Object.values(ITEMS).find(d => d.id === id)?.name || '门禁卡';

// 手动机关沿用本地开关的线性衰减；仅消费已接受的动作，不回写状态或战局事件。
export function playMechanism(audio, cue, p, listener, max = 35, volume = 1) {
  if (!cue || !audio?.doorCue || !p || !(max > 0)) return;
  const d = listener ? Math.hypot((p.x ?? p[0]) - listener.x, (p.y ?? p[1]) - listener.y, (p.z ?? p[2]) - listener.z) : 0;
  const gain = volume * (1 - d / max);
  if (gain > 0) return audio.doorCue(cue, gain);
}

// 只给已核对的可操作节点补本地反馈。场景有自己的 open/squeak 时以场景为准。
// 街区没有单独导出的画框/暗钮录音，复用轻木铰链和实体按钮，不能把开锁当作开门。
const fallbackCue = new Map([
  ['outside_buffer_trigger', ['entity_industrial_button', .72]],
  ['inner_buffer_trigger', ['entity_industrial_button', .72]],
  ['234234', ['door_warehouse_wood_squeak', .55]],
  ['Safe_Switch_01', ['entity_industrial_button', .72]]
]);

// 空场景由导出器省去文件。仅跳过已核对的空图，新增地图仍会读取自己的机关。
export const noSwitchFile = key => /^(?:factory4_day|factory4_night|ground_zero|ground_zero_high|shoreline|woods)$/.test(key);
export async function loadSwitches(base, world, doors) {
  if (noSwitchFile(world?.mapKey)) return null;
  try { const r = await fetch(`${base}/switches.json`); if (!r.ok) return null; const j = await r.json(), S = new (j.terminal ? (await import('./terminalSwitches.js')).TerminalSwitches : j.icebreaker ? (await import('./icebreaker.js')).Icebreaker : j.streets ? (await import('./streets.js')).Streets : j.labyrinth ? (await import('./labyrinth.js')).Labyrinth : j.mech ? (await import('./mechs.js')).Mechs : Switches)(j, world, doors); if (j.train) S.train = new (await import('./train.js')).Train(j.train, world, doors); return S; }   // 每图源机关由专属模块处理；普通开关保留原实现。
  catch (e) { console.warn('switches', e); return null; }
}

// Unity AnimationCurve: 关键点之间按两端斜率 Hermite 插值, 两头之外取端点值
export function curveAt(keys, t) {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [t0, v0, , m0] = keys[i - 1], [t1, v1, m1] = keys[i]; if (t > t1) continue;
    const h = t1 - t0, u = (t - t0) / h, u2 = u * u, u3 = u2 * u;
    return (2 * u3 - 3 * u2 + 1) * v0 + (u3 - 2 * u2 + u) * h * m0 + (3 * u2 - 2 * u3) * v1 + (u3 - u2) * h * m1;
  }
  return keys[keys.length - 1][1];
}

export class Switches {
  // 只用于机关主动驱动的实体门。普通门仍由 DoorActions 单独上报。
  toggleLinkedDoor(door, raid) {
    const before = door.target;
    if (door.toggle() !== false && door.target !== before) mechanismDoor(raid, door.o);
  }
  constructor(data, world = null, doors = null) {
    this.nodes = data.nodes.map(n => ({ ...n, x: n.p[0], y: n.p[1], z: n.p[2], init: n.state }));
    this.alarms = data.alarms.map(a => ({ ...a, voice: null })); this.audio = null; this.lids = new Lids(world, data.nodes); this.doors = [];
    const on = i => () => this.nodes[i].state === OPEN; this.readers = []; this.exits = data.exits || [];
    for (const d of doors?.list || []) {
      const l = data.doors[d.id], r = data.readers?.find(x => x.door === d.id); if (!l && !r) continue;
      this.doors.push(d);
      if (l?.power !== undefined) d.powered = on(l.power);
      if (l?.alarm !== undefined) d.onOpen = () => this.operate(l.alarm, 0);
      if (r) { d.powered = on(r.node); d.reader = { ...r, door: d, x: r.p[0], y: r.p[1], z: r.p[2] }; this.readers.push(d.reader); }
    }
    const sr = this.readers.find(r => r.door.id === 'Shopping_Mall_DesignStuff_00051');
    const container = sr && doors.list.find(d => d.id === 'Shopping_Mall_DesignStuff_00048');
    if (container) this.mall = new MallRelay(this, sr, container);
    const safe = doors?.list?.find(d => d.id === STATION_SAFE);
    if (safe) this.basement = new MallBasement(this, safe);
  }
  reset(audio = this.audio) { this.stop(); this.audio = audio; this.listener = null; for (const n of this.nodes) n.state = n.init; this.lids.reset(); this.mall?.reset(); this.basement?.reset(); }
  // 可操作的: 有交互盒、还没打开的开关; 门还锁着的读卡器。card(钥匙 id) → 身上那张卡
  *usable(card = () => null, raid) {
    if (this.mall) yield* this.mall.usable();
    if (this.basement) yield* this.basement.usable(raid);
    for (const n of this.nodes) if (n.box && n.state === SHUT) yield n;
    for (const r of this.readers) if (r.door.locked) {
      if (this.mall?.reader === r && !this.mall.flush.done) continue;
      const it = card(r.door.key);
      r.tip = r.door.noPower ? '没有电' : it ? `用${cardName(r.door.key)}刷卡` : `读卡器 (需要${cardName(r.door.key)})`;
      yield r;
    }
  }
  // 要通电的撤离点 (海关 ZB-1013、立交桥安全屋): 按位置配上, 挂 power() / hint, raid 没电时不计时、给提示
  linkExits(list) {
    for (const e of list || []) {
      const x = (this.exits || []).find(x => Math.hypot(x.p[0] - e.x, x.p[2] - e.z) < 8 && Math.abs(x.p[1] - e.y) < 4);
      if (!x) continue;
      e.power = () => this.nodes[x.node].state === OPEN;
      Object.defineProperty(e, 'hint', { value: x.hint, configurable: true, enumerable: true, writable: true });
      this.mall?.link(e, x);
    }
    return list;
  }
  // 刷卡 → {ok, text}: 开锁并把门打开
  swipe(r, card = () => null, raid = null) {
    if (this.mall?.reader === r && !this.mall.flush.done) return { ok: false, text: '先冲水，露出读卡器' };
    if (r.door.noPower) return { ok: false, text: NO_POWER };
    if (!r.door.locked) return { ok: false, text: '' };
    if (!card(r.door.key)) return { ok: false, text: `需要${cardName(r.door.key)}` };
    r.door.locked = false; if (r.door.target < .5) this.toggleLinkedDoor(r.door, raid);
    // 实验室的读卡器由 Mechs.swipe 播放自身的授权/开锁声。
    if (r.door.id === 'Shopping_Mall_DesignStuff_00051' || r.door.id === 'Shopping_Mall_DesignStuff_00063')
      playMechanism(this.audio, 'entity_cardlock_swipe', r, this.listener);
    return { ok: true, text: `已用${cardName(r.door.key)}刷卡，门开了` };
  }
  // 门锁着时站在门前的提示 (只能刷卡的门)
  static lockHint(d) { return `锁住了，要用${cardName(d.key)}刷读卡器` + (d.reader.where ? `（在${d.reader.where}）` : ''); }
  use(n, raid) {
    if (this.basement?.buttons.includes(n)) return this.basement.use(n, raid);
    if (this.mall?.buttons.includes(n)) return this.mall.use(n);
    if (!n.box || n.state !== SHUT) return false;
    this.operate(n.id, 0); this.lids.open(n.id); this.cue(n); return true;
  }
  operate(id, op) {
    const n = this.nodes[id]; if (n.state === LOCKED && op !== 2) return;
    const was = n.state; n.state = OP[op]; if (n.state === OPEN && was !== OPEN) for (const [t, o] of n.ops) this.operate(t, o);
  }
  cue(n) {
    const list = n.snd?.open?.length ? n.snd.open : n.snd?.squeak;
    const fallback = !list?.length && fallbackCue.get(n.key);
    const cue = list?.length ? list[list.length === 1 ? 0 : Math.floor(Math.random() * list.length)] : fallback?.[0];
    playMechanism(this.audio, cue, n, this.listener, n.roll?.[0] || 35, fallback?.[1] ?? 1);
  }
  // 警报循环声: 按离线端声源自己的衰减曲线; 听不见时停掉不占资源。listener = {x, y, z}, yaw 同 Player
  update(dt, listener, yaw = 0, raid) {
    this.basement?.update(dt, raid);
    this.mall?.update(dt, raid);
    this.listener = listener; this.lids.update(dt, listener);
    for (const a of this.alarms) {
      const dx = a.p[0] - listener.x, dz = a.p[2] - listener.z, d = Math.hypot(dx, a.p[1] - listener.y, dz);
      const g = this.nodes[a.node].state === OPEN && d < a.max ? a.vol * Math.max(0, curveAt(a.curve, d / a.max)) : 0;
      if (g <= 0) { a.voice?.stop(); a.voice = null; continue; }
      a.voice ||= this.audio?.loop?.('doors', a.cue) || null;   // 音频还没解码完时返回 null, 下一帧再试
      a.voice?.set(g, .87 * (dx * Math.cos(yaw) - dz * Math.sin(yaw)) / Math.max(1, d));
    }
  }
  stop() { for (const a of this.alarms) { a.voice?.stop(); a.voice = null; } }
}
