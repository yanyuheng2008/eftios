// searchsound.js - 搜容器 / 尸体 / 没搜过的包时的声音。照 PC 离线端 (GameAssembly.dll 的 RVA, 全文 analysis/offline_audio/HEARING.md):
//   0x4028670 玩家「更新搜索声」: 正在搜的数量 > 0 就循环放这个容器模板 SearchSound 那条, 归零 (搜完 / 暂停 / 关界面) 立刻停。
//   搜出一件放那件的「放下」声 (itemsounds.js, kit.js 里调)。开盖声 = LootableContainer 自己的 OpenSound。
// 搜索进度由界面推进 (LootSearch.activeSeconds), 这里只看它有没有在走, 所以搜哪个包、暂停、切后台、搜完都自动对得上。
const EVERY = 60, IDLE = 350, PATIENT = 900;   // 毫秒: 多久看一次; 多久没走就算停了 (手机卡一下不能让声音断掉从头放); 要的那条过多久还没载好就先用别的

// 没有盖子的容器也有开的声音 (外套、尸体拉衣服, 运动包 / 医疗包拉链, 主机开侧板); 有盖子的由 lids.js 放。同一类容器在四张图里都是同一条
const OPEN = { jacket_looting: 'jacket_open', looting_body_extended: 'jacket_open', sportbag_looting: 'sportbag_open', techno_box_looting_01: 'plasticcase_light_open' };
const HEAR = 35;   // _openSoundRolloff
export function openSound(audio, container, player) {
  if (container.opened) return null;
  container.opened = true;
  const cue = OPEN[container.type], d = Math.hypot(container.x - player.x, (container.y ?? player.y) - player.y, container.z - player.z);
  return cue && d < HEAR ? audio.doorCue(cue, 1 - d / HEAR) : null;
}

function* searches(grids, seen = new Set()) {
  for (const g of grids) {
    if (!g || seen.has(g)) continue;
    seen.add(g);
    if (g.search) yield g.search;
    for (const e of g.items || []) yield* searches([e.contents, e.item?.contents], seen);
  }
}

export class SearchSound {
  // grids(): 现在界面里能搜的全部分区 (对方的 + 自己身上的)
  constructor(audio, grids, clock = () => performance.now()) {
    this.audio = audio; this.grids = grids; this.clock = clock; this.last = new WeakMap(); this.search = null; this.playing = null;
    for (const s of searches(grids())) this.last.set(s, s.activeSeconds);
    this.timer = setInterval(() => this.tick(), EVERY);
  }
  tick() {
    const now = this.clock();
    for (const s of searches(this.grids())) {
      const before = this.last.get(s); this.last.set(s, s.activeSeconds);
      if (before !== undefined && s.activeSeconds > before && !s.done) {
        if (this.search !== s) this.quiet();   // 换了一个包搜: 从头放它的声音
        if (this.search !== s) this.since = now;
        this.search = s; this.moved = now;
      }
    }
    const s = this.search;
    if (s && (s.done || now - this.moved > IDLE)) this.quiet();
    else if (s) {
      if (this.playing?.broken?.()) { this.playing.stop(); this.playing = null; }   // 来电 / 切后台打断过: 重放
      this.playing ||= this.audio.searching(s.type, now - this.since > PATIENT);
    }
  }
  quiet() { this.playing?.stop(); this.playing = this.search = null; }
  stop() { clearInterval(this.timer); this.quiet(); }
}
