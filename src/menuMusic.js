// menuMusic.js - 大厅和战局结束界面的背景音乐: 离线端 Resources/audio/music/track1..track11 (tools/export_music.py → assets/music)
//   大厅、商人、仓库、选地点、部署等待时一直放；进战局 / 进藏身处淡出；战局结束出结算界面时开始 (设置「战局结束音乐」，关掉就等回到主菜单)
//   11 首打乱顺序，放完接下一首，一轮放完再打乱。离线端选曲的代码没查到，随机顺序是推断 (analysis/result_screen/REPORT.md §4)
// 用 <audio> 流式播放再接进 WebAudio: 一首整段解码要 80 MB 以上内存；iOS 的 <audio>.volume 改不动，所以音量走 audio.bus.music。
import { aac } from './offlineaudio.js';
const BASE = new URL('../assets/music/', import.meta.url);

// 新的一轮: 打乱 0..n-1，头一首不和上一轮最后一首相同
export function shuffled(n, last = -1, rnd = Math.random) {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  if (n > 1 && a[0] === last) [a[0], a[1]] = [a[1], a[0]];
  return a;
}

export class MenuMusic {
  constructor(audio) {
    this.audio = audio; this.on = false; this.queue = []; this.last = -1; this.el = null; this.ctx = null; this.token = null; this.tracks = null; this.fails = 0;
    audio.onLevels = () => this.sync();
    globalThis.document?.addEventListener?.('visibilitychange', () => this.sync());   // 切到后台就停，回来接着放
  }
  get audible() { const l = this.audio.levels; return this.on && l.music > 0 && l.master > 0 && !document.hidden; }
  start(fade = 1) { if (this.on) return; this.on = true; clearTimeout(this.pauseT); this.ramp(1, fade); this.sync(); }
  // 淡出后停下；下次开始换下一首
  stop(fade = 1) {
    if (!this.on) return; this.on = false; this.token = null; this.ramp(0, fade); clearTimeout(this.pauseT);
    this.pauseT = setTimeout(() => { if (!this.on) { this.el?.pause(); this.unload(); } }, fade * 1000 + 50);
  }
  ramp(to, sec) {
    if (!this.graph()) return; const g = this.gain.gain, t = this.ctx.currentTime;
    g.cancelScheduledValues(t); g.setValueAtTime(to ? Math.min(g.value, .001) : g.value, t); g.linearRampToValueAtTime(to, t + Math.max(.01, sec));
  }
  // 声音引擎还没启动 (没点过屏幕) 时先记着，引擎起来以后 sync 再接上；引擎换了新的 AudioContext 就重建
  graph() {
    const c = this.audio.ctx, bus = this.audio.bus?.music; if (!c || !bus || !c.createMediaElementSource) return false;
    if (this.ctx === c) return true;
    this.el?.pause(); this.unload(); this.ctx = c; const el = this.el = new Audio(); el.preload = 'auto';
    this.gain = c.createGain(); this.gain.gain.value = this.on ? 1 : 0; c.createMediaElementSource(el).connect(this.gain); this.gain.connect(bus);
    el.onended = () => { if (this.on) this.next(); }; el.onplaying = () => { this.fails = 0; };
    el.onpause = () => { if (this.audible && this.loaded && !el.ended) this.retry(); };   // 来电 / 别的 App 抢走声音: 不是我们停的，回来点一下屏幕就接着放
    el.onerror = () => { if (this.on && el.src && this.loaded) { if (new Audio().canPlayType('audio/ogg; codecs="opus"')) this.ogg = true; this.skip('播放失败'); } };
    return true;
  }
  sync() {
    if (!this.audible) { this.el?.pause(); return; }
    if (!this.graph()) return this.retry();
    if (!this.loaded) { if (!this.token) this.next(); return; }
    if (this.el.paused) this.play();
  }
  // 浏览器 / iOS 要先有一次点按才让出声: 被拒绝就等下一次点按
  retry() { if (this.waiting) return; this.waiting = true; addEventListener('pointerup', () => { this.waiting = false; setTimeout(() => this.sync(), 0); }, { once: true }); }
  play() { const p = this.el.play(); p?.catch?.(e => { if (e.name === 'NotAllowedError') this.retry(); else if (e.name !== 'AbortError' && !this.el.error) this.skip(e.message);   // 文件放不了的由 onerror 管, 别跳两回
    }); }
  skip(why) { this.unload(); if (++this.fails > 3) { console.warn('背景音乐停用', why); this.on = false; return; } this.next(); }
  unload() { this.loaded = null; if (this.url) { URL.revokeObjectURL(this.url); this.url = null; } }
  async next() {
    const token = this.token = {};
    try {
      this.tracks ??= (await fetch(new URL('index.json', BASE)).then(r => { if (!r.ok) throw Error('音乐清单 ' + r.status); return r.json(); })).tracks;
      if (!this.queue.length) this.queue = shuffled(this.tracks.length, this.last);
      const i = this.queue.shift(), t = this.tracks[i]; this.last = i; const file = this.ogg ||= !new Audio().canPlayType('audio/mp4; codecs="mp4a.40.2"') || aac.no, name = file ? t.file.replace(/\.m4a$/, '.ogg') : t.file;   // 解不了 AAC 的浏览器放旁边那份 Opus
      const blob = await fetch(new URL(name, BASE)).then(r => { if (!r.ok) throw Error(name + ' ' + r.status); return r.blob(); });   // 整个文件 (约 4 MB) 先取下来: App 里的本地文件服务不一定支持分段读取
      if (this.token !== token || !this.on) return; this.token = null;
      this.unload(); this.url = URL.createObjectURL(blob.type.startsWith('audio/') ? blob : new Blob([blob], { type: file ? 'audio/ogg' : 'audio/mp4' })); this.loaded = t.file; this.el.src = this.url;
      if (this.audible) this.play();
    } catch (e) { if (this.token === token) { this.token = null; if (this.on) this.skip(e.message); } }
  }
}
