// headset.js — 耳机听觉效果, 照 PC 版 EFT 的 AudioMixer「MasterMixer」(resources.assets, 暴露参数名按 CRC32 反查) 用 WebAudio 复刻。
// 参数: game/assets/items/headsets.json (tools/export_headsets.py 从客户端 TestItemTemplates 导出, 每副耳机 36 项)。
//
// 原版混音链 (只列本作有对应声音的部分):
//   Guns  组 ── 干声 (组音量) ─────────────────────────────────────────────┐
//          └─ 送出 @GunsCompressorSendLevel → GunCompressor: 失真 → 压缩器 ┐  │
//   ClientPlayer / NPC 组 (自己 / 别人的脚步、人声、受击) ── 干声 ──────────│──┤
//          └─ 送出 @ClientPlayer|NpcCompressorSendLevel → Compressor: 失真 → 压缩器 ┤  │
//   Headphones 组 (HeadphonesMixerVolume): 参数 EQ ×3 → 简易低通 → 高通 ◄──┘  ├→ 主音量
// 戴耳机时干声组压到 DryVolume (-50 / -60 dB), 听到的几乎全是压缩后的那路; 没戴时这条总线不接, 声音和以前完全一样。
// 换算: Unity (FMOD Ex) ParamEQ 的 Q 是倍频程宽度、增益是线性倍数; 压缩器 = 阈值 dB / 起音 ms / 释放 ms / 补偿增益 dB, 没有压缩比参数;
// 失真 = FMOD 的软削波 (1+k)x/(1+k|x|), k = 2·level/(1−level); 高通共振是线性 Q。
// 推断 / 近似 (PLAN.md 有说明): DryVolume 作用于干声组 (原版暴露参数里没有同名项, 按含义对应 GunsVolume / MainVolume);
// 压缩比取 WebAudio 上限 20 (FMOD Ex 压缩器没有压缩比); WebAudio 压缩器自带的自动补偿增益扣掉, 只留原版的 CompressorGain。
// 本作没有环境音 / 雨声 / 混响回送总线, AmbientVolume、PrecipitationVolume、EffectsReturns*、EnvCommon/Nature/Technical* 无对象。
const URL_ = new URL('../assets/items/headsets.json', import.meta.url);
let table = null, loading = null;
export function loadHeadsets(fetcher = globalThis.fetch) {
  if (table) return Promise.resolve(table);
  return loading ??= fetcher(URL_).then(r => { if (!r.ok) throw Error('headsets.json ' + r.status); return r.json(); }).then(d => (table = d)).catch(e => { loading = null; console.warn('headsets', e); return null; });
}
export const setHeadsetTable = d => { table = d; };
export const headsetParams = id => (id && table?.items?.[id]) || null;

export const RATIO = 20;
export const dbToGain = db => Math.pow(10, db / 20);
// 倍频程宽度 N → 峰值滤波器 Q
export const octaveQ = n => { const p = Math.pow(2, Math.max(0.05, n)); return Math.sqrt(p) / (p - 1); };
// FMOD 失真曲线
export function distortionCurve(level, n = 2049) {
  const L = Math.max(0, Math.min(0.999, level)), k = 2 * L / (1 - L), c = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = (1 + k) * x / (1 + k * Math.abs(x)); }
  return c;
}
// WebAudio DynamicsCompressor 规范里的自动补偿: makeup = (1 / fullRangeGain)^0.6, 硬拐点时 fullRangeGain(dB) = T·(1 − 1/R)
export const autoMakeupDb = (threshold, ratio = RATIO) => 0.6 * -threshold * (1 - 1 / ratio);
// 一组压缩器参数 → WebAudio 设定 (起音 / 释放毫秒 → 秒, 原版下限 10 / 20 ms)
export function compressorSetting(threshold, attack, release, gain) {
  return { threshold: Math.max(-100, Math.min(0, threshold)), attack: Math.max(10, attack) / 1000, release: Math.min(1000, Math.max(20, release)) / 1000, post: dbToGain(gain - autoMakeupDb(threshold)) };
}
// 送出量 (dB): 按声音类别。本作的 Bot 都按原版 NPC 组; 自己的声音 = ClientPlayer
export function sendDb(p, bus, remote) {
  if (bus === 'guns') return p.GunsCompressorSendLevel;
  if (bus === 'steps' || bus === 'alerts') return remote ? p.NpcCompressorSendLevel : p.ClientPlayerCompressorSendLevel;
  return null;   // interface (界面点击、开门) 不过耳机
}

export class HeadsetFX {
  constructor(ctx, out) {
    this.ctx = ctx; this.out = out; const c = ctx;
    const comp = () => { const n = c.createDynamicsCompressor(); n.knee.value = 0; n.ratio.value = RATIO; return n; };
    const shaper = () => { const n = c.createWaveShaper(); n.oversample = '2x'; return n; };
    this.lines = {};
    for (const name of ['main', 'guns']) {   // 原版 Compressor / GunCompressor 两条
      const input = c.createGain(), dist = shaper(), cmp = comp(), post = c.createGain();
      input.connect(dist); dist.connect(cmp); cmp.connect(post);
      this.lines[name] = { input, dist, cmp, post };
    }
    this.bus = c.createGain();   // Headphones 组
    this.eq = [0, 1, 2].map(() => { const f = c.createBiquadFilter(); f.type = 'peaking'; return f; });
    this.lp = c.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.Q.value = -3.0103;   // 简易低通: 无共振 (巴特沃斯 0.707 = −3.01 dB)
    this.hp = c.createBiquadFilter(); this.hp.type = 'highpass';
    this.lines.main.post.connect(this.bus); this.lines.guns.post.connect(this.bus);
    let n = this.bus; for (const f of [...this.eq, this.lp, this.hp]) { n.connect(f); n = f; }
    this.tail = n;
    this.sends = new Map(); this.dry = new Map(); this.levels = {}; this.params = null;
  }
  apply(p, levels) {
    const ny = this.ctx.sampleRate / 2 - 1;
    this.params = p;
    const set = (line, t, a, r, g) => { const s = compressorSetting(t, a, r, g), L = this.lines[line]; L.cmp.threshold.value = s.threshold; L.cmp.attack.value = s.attack; L.cmp.release.value = s.release; L.post.gain.value = s.post; L.dist.curve = distortionCurve(p.Distortion); };
    set('main', p.CompressorThreshold, p.CompressorAttack, p.CompressorRelease, p.CompressorGain);
    set('guns', p.GunsCompressorThreshold, p.GunsCompressorAttack, p.GunsCompressorRelease, p.GunsCompressorGain);
    this.bus.gain.value = dbToGain(p.HeadphonesMixerVolume);
    this.eq.forEach((f, i) => { const b = 'EQBand' + (i + 1); f.frequency.value = Math.min(ny, p[b + 'Frequency']); f.Q.value = octaveQ(p[b + 'Q']); f.gain.value = 20 * Math.log10(Math.max(1e-4, p[b + 'Gain'])); });
    this.lp.frequency.value = Math.min(ny, p.LowpassFreq);
    this.hp.frequency.value = Math.min(ny, p.HighpassFreq); this.hp.Q.value = 20 * Math.log10(Math.max(1e-4, p.HighpassResonance));
    for (const d of this.dry.values()) d.gain.value = dbToGain(p.DryVolume);
    this.setLevels(levels);
  }
  // 设置里的分类音量: 干声在总线后面 (照旧), 送出量在每个声音之后、总线之前, 所以这里乘上同一个分类音量
  setLevels(levels = this.levels) {
    this.levels = { ...levels };
    if (!this.params) return;
    for (const [key, s] of this.sends) { const [bus, who] = key.split(':'), db = sendDb(this.params, bus, who === 'remote'); s.gain.value = db == null ? 0 : dbToGain(db) * (this.levels[bus] ?? 100) / 100; }
  }
  send(bus, remote) {
    const key = bus + ':' + (remote ? 'remote' : 'local');
    let s = this.sends.get(key);
    if (!s) { s = this.ctx.createGain(); s.connect(this.lines[bus === 'guns' ? 'guns' : 'main'].input); this.sends.set(key, s); this.setLevels(); }
    return s;
  }
  // 每个声音 (sourceVoice 的最后一个节点) 另外接一路送出
  tap(node, bus, remote) { if (sendDb(this.params, bus, remote) == null) return false; node.connect(this.send(bus, remote)); return true; }
  // 分类总线 → 干声衰减 → 主音量 (代替原来的 总线 → 主音量)
  dryFor(name) {
    let d = this.dry.get(name);
    if (!d) { d = this.ctx.createGain(); d.gain.value = this.params ? dbToGain(this.params.DryVolume) : 1; d.connect(this.out); this.dry.set(name, d); }
    return d;
  }
  attach() { this.tail.connect(this.out); }
  detach() { try { this.tail.disconnect(); } catch {} }
}
