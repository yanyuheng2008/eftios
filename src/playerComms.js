// playerComms.js - 玩家的手势和主动语音 (键鼠: 打开语音指令菜单 / 快速语音指令; 触屏: 三条杠 → 交流)。面板在 commsView.js
// 照 PC 离线端, 出处和没做的: analysis/roadmap/comms/REPORT.md
//  手势: additional_hands 包 gestures_00–06, 只换左臂 (HandLayer, 和搜刮、开门同一层)。武器控制器里只有待机 / 检视能进左手动作, 用药的控制器没有这一条, 所以换弹、切枪、用药时做不了。
//  语音: 编号 = EPhraseTrigger, 嗓子照阵营。一张嘴: 正说着时只有更要紧的能打断 (bottalk.js Mouth); 挨打、死亡立刻住嘴。
//  Bot: 离线端喊话和手势不走脚步 / 枪声那条广播 (0x2f3df60), 不会暴露自己, 这里也不通知 Bot。
import { HandLayer } from './handsanim.js';
import { Lines, Throats } from './bottalk.js';

// [编号, 官方中文, 动作片段]
export const GESTURES = [
  ['ok', '拇指向上', 'gestures_04_ok'], ['no', '拇指向下', 'gestures_05_no'], ['there', '这里', 'gestures_00_there'],
  ['hold', '保持', 'gestures_01_hold'], ['follow', '跟我走', 'gestures_06_come_with_me'], ['friendly', '问候', 'gestures_02_friendly'], ['leave', '走开', 'gestures_03_get_off'],
];
export const GROUPS = [
  { id: 'reaction', label: '反应', items: [[67, '收到'], [62, '否定'], [57, '不知道'], [63, '准备'], [64, '已就位'], [59, '前往中'], [60, '掩护中'], [58, '区域安全'], [66, '干得漂亮']] },
  { id: 'command', label: '指令', items: [[31, '跟着我'], [30, '掩护我'], [38, '停止'], [36, '守原地'], [33, '向前进'], [32, '快撤退'], [42, '快停火'], [39, '请安静'], [44, '快散开'], [45, '找掩护'], [47, '来集合'], [34, '冲冲冲']] },
  { id: 'enemy', label: '敌情', items: [[73, '前方接敌'], [74, '背后接敌'], [69, '左翼接敌'], [72, '右翼接敌'], [71, '有狙击手'], [80, '有点动静'], [77, '丢失目标'], [75, '敌人倒下'], [78, '敌人中弹']] },
  { id: 'help', label: '求助', items: [[88, '需要帮助'], [90, '需要治疗'], [87, '需要弹药'], [89, '需要武器'], [50, '正在失血'], [101, '武器故障'], [99, '一起合作']] },
  { id: 'loot', label: '物资', items: [[96, '物资'], [94, '搜索身体'], [95, '搜索容器'], [92, '捡起钥匙'], [98, '捡起武器'], [97, '捡起钞票'], [93, '门已上锁'], [91, '已定位撤离点'], [102, '打开门']] },
];
export const MUMBLE = 104, MUMBLE_NAME = '自言自语', FIGHT = 27, MUTTER = 28, COOPERATE = 99;   // 104 不是录音: 离线端 Player.Say (0x403c200) 换成「交火」或「嘟囔」
const NAMES = new Map([...GROUPS.flatMap(g => g.items), [MUMBLE, MUMBLE_NAME]]);
const HOT = 15;   // 开枪 / 挨打后几秒内的自言自语用「交火」那组 (离线端按一个 0–1 的人物数值掷骰子, 那个数值没认出来, 这里自定)
export const playerVoice = raid => raid.scavMode ? 'Scav_1' : String(raid.side).toUpperCase() === 'BEAR' ? 'Bear_1' : 'Usec_4';
// 现在能不能抬左手; 空 = 能
export function gestureBlock(raid) {
  const p = raid.player;
  if (raid.ended || p?.body.dead) return '现在做不了手势';
  if (!raid.fpa || raid.map?.stationary?.using) return '现在腾不出手';
  if (raid.weapon?.reloading || raid.switching || raid.wop || raid.melee?.active && raid.melee.busy) return '先等手上的动作做完';
  if (raid.medT > 0 || raid.use?.busy) return '用药时做不了手势';
  if (p.vault || raid.doorActs?.busy || raid.searching || raid.hands?.busy || raid.throws?.busy) return '先等手上的动作做完';
  return '';
}

export class PlayerComms {
  constructor(raid) {
    this.raid = raid; this.gestures = new HandLayer('./assets/fpanim', 'gestures.fpa');
    this.lines = new Lines(null); this.throats = new Throats(raid, 4 * 1024 * 1024);
    this.epoch = 0; this.last = MUMBLE; this.until = 0; this.importance = -1; this.hot = -1; this.hurt = raid.log?.hurt || 0; this.disposed = false; this.view = null;
    this.onHidden = () => { if (document.hidden) this.hush(); }; globalThis.document?.addEventListener('visibilitychange', this.onHidden);
  }
  // 第一次打开时才载 (手势 75 KB + 清单 100 KB, 录音说到哪句载哪句); 断网失败的下次再试
  ready() {
    return this.loading ||= Promise.all([this.gestures.load(), fetch('./assets/audio/player-comms.json').then(r => { if (!r.ok) throw Error('HTTP ' + r.status); return r.json(); })]).then(([, meta]) => {
      if (!this.gestures.data) { this.gestures.loading = null; throw Error('gestures.fpa'); }
      this.lines.groups = meta.groups; this.throats.meta = meta; this.error = ''; return true;
    }).catch(e => { console.warn('player comms unavailable', e); this.loading = null; this.error = '手势和语音没载下来，再开一次重试'; return false; });
  }
  get voice() { return playerVoice(this.raid); }
  get inactive() { const r = this.raid; return this.disposed || r.ended || r.paused || r.inUI || r.player.body.dead || !!globalThis.document?.hidden; }
  can(trigger) { return trigger === MUMBLE ? !!(this.lines.bank(this.voice, FIGHT) || this.lines.bank(this.voice, MUTTER)) : !!this.lines.bank(this.voice, trigger); }   // Scav 的嗓子缺二十来句, 菜单里不列
  async key(action) {   // raid.js 主循环: 'comms' 打开 / 关掉面板, 'voice' 快速语音 (上次说的那句, 没说过 = 自言自语)
    if (this.inactive) return;
    if (action === 'voice') return void this.say(this.last);
    const { CommsView } = await import('./commsView.js'); if (!this.inactive) (this.view ||= new CommsView(this)).toggle();
  }
  async gesture(id, quiet = false) {
    const row = GESTURES.find(g => g[0] === id), epoch = this.epoch, blocked = () => { const why = gestureBlock(this.raid); if (why && !quiet) this.raid.hud?.message(why, 2); return !!why; };
    if (!row || this.inactive || blocked()) return false;
    if (!await this.ready() || epoch !== this.epoch || this.inactive || blocked()) return false;
    return this.gestures.play(row[2]);
  }
  async say(trigger) {
    const epoch = this.epoch, R = this.raid; if (this.inactive || this.pending || !NAMES.has(trigger)) return false; this.pending = true;
    try {
      if (!await this.ready() || epoch !== this.epoch || this.inactive) return false;
      const trig = trigger !== MUMBLE ? trigger : R.t < this.hot ? FIGHT : MUTTER, bank = this.lines.bank(this.voice, trig);
      if (!bank || R.t < this.until && bank.i <= this.importance) return false;   // 正在说话: 只有更要紧的能打断 (播放器 0x1f07a20)
      const line = this.lines.pick(this.voice, trig, 0);
      if (!line || !await this.throats.load(line.file) || epoch !== this.epoch || this.inactive) return false;   // 录音到手了才出声; 载到一半被打断就不冒声
      this.last = trigger; this.until = R.t + line.len + .1; this.importance = bank.i; this.throats.say(R.player, line, R.player);
      if (trigger === COOPERATE) void this.gesture('friendly', true);   // 离线端喊「合作」时顺手打个招呼 (0x403c25b)
      return true;
    } finally { this.pending = false; }
  }
  // 每帧: 开火、开镜或手上有别的事 → 收手; 挨打 → 住嘴 (挨打那声是必说的, 0x402e060)
  tick({ shoot = false, pressed = false } = {}) {
    const R = this.raid; if (this.inactive) { this.hush(); return; }
    const hurt = R.log?.hurt || 0; if (shoot || hurt > this.hurt) this.hot = R.t + HOT; if (hurt > this.hurt) this.quiet(); this.hurt = hurt;
    if (this.gestures.busy) { if (R.hands?.busy) this.gestures.cancel(); else if (shoot || pressed || R.player.aim || gestureBlock(R)) this.gestures.stop(); }
    this.throats.update(R.player); this.view?.update();
  }
  apply(anim, dt) { return this.gestures.apply(anim, dt); }
  quiet() { this.throats.stopAll(); this.until = 0; this.importance = -1; }
  hush() { this.epoch++; this.gestures.cancel(); this.quiet(); this.view?.close(false); }   // 暂停、开背包、切后台、死亡
  dispose() { this.disposed = true; this.hush(); globalThis.document?.removeEventListener('visibilitychange', this.onHidden); }
}
