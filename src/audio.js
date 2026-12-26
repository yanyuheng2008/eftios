import { OfflineAudioBank, sceneSounds } from './offlineaudio.js';
import { MOBILE } from './platform.js';
import { gunProfile, renderGunBuffer } from './gunsounds.js';
import { HeadsetFX, headsetParams } from './headset.js';
import { silenced, stockSilenced as stockQuiet } from './hearing.js';
import { ITEMS } from './items.js';
import {terminalListenerRoom,setTerminalListenerRoom} from './terminalEnvironment.js';

const previewRifle = { key:'ak74n', ammo:'545', model:'AK74N' };
const maxVoices = 32;
const up = {x:0,y:1,z:0};
const roofs = new WeakMap();
// 每类枪留一条常驻的开火声 (一共不到 1 MB): 手里那把还没载好时先用它顶上
const SPARES = ['ak74n','m4a1','pm','mp5','mp153','mosin','ak74n~'].map(k => [k,'shot']);
const near = room => room ? ['shotRoom','shot','shotFarRoom','shotFar','shotDistantRoom','shotDistant'] : ['shot','shotRoom','shotFar','shotFarRoom','shotDistant','shotDistantRoom'];
const away = room => room ? ['shotDistantRoom','shotDistant','shotFarRoom','shotFar','shotRoom','shot'] : ['shotDistant','shotDistantRoom','shotFar','shotFarRoom','shot','shotRoom'];
// iPhone / iPad: 网页的声音默认跟着侧面的静音键走, 大厅里有音乐 (<audio>) 时不受影响, 进局音乐一停就全哑了。大厅本来就占着播放的那几位, 局里也按播放算;
// 把音乐音量调成 0 的不动 (多半在听自己的歌)。打电话 / 语音时系统不让占: 退回跟着静音键的那种, 至少能响。localStorage.sdc_session = 'auto' 关掉
const session = () => { try { return globalThis.localStorage?.getItem('sdc_session') === 'auto' ? null : globalThis.navigator?.audioSession || null; } catch { return null; } };

// One upward query per listening position, never once per pellet or frame.
export function hasRoof(listener, map = listener?.map, sourceOverride = true) {
  const room=sourceOverride&&listener?terminalListenerRoom(listener):undefined;
  if(typeof room==='boolean')return room;
  const cover = map?.shotCover ?? map?.cover;   // 渲染离线端场景时 = 离线端碰撞包 (shotworld.js), 否则 Lite shapes.bin
  if (!cover?.distance) return false;
  const { x,y,z } = listener, last = roofs.get(listener);
  if (last && last.cover === cover && (x-last.x)**2+(y-last.y)**2+(z-last.z)**2 < 2.25) return last.inside;
  const inside = Number.isFinite(cover.distance(listener.camPos?.() || {x:listener.x,y:(listener.y||0)+1.5,z:listener.z}, up, 18));
  roofs.set(listener,{x,y,z,inside,cover});
  return inside;
}

// World right is (cos(yaw), 0, -sin(yaw)), as in Player.update.
// rolloff: 耳机的 RolloffMultiplier (headset.js), 听到的距离按倍率缩短 = 同样的声音能从更远处听到; 没戴耳机为 1
export function earshot(source, listener, mechanical = false, maxDistance, rolloff = 1) {
  const x = source.x - listener.x, z = source.z - listener.z;
  // Actor coordinates are feet-to-feet. A 2D emitter has no known floor offset.
  const y = (source.y ?? listener.y ?? 0) - (listener.y ?? 0);
  const d = Math.hypot(x,y,z), e = d / (rolloff > 0 ? rolloff : 1);
  const far = maxDistance ?? (mechanical ? 22 : 155);
  if (e >= far) return null;
  const gain = .88 * (1 - e / far) / (1 + e / (mechanical ? 6 : 19));
  const origin={x:source.x,y:source.y,z:source.z};
  return localize({gain,cutoff:11500/(1+e/17),origin,dir:[0,0,0]},listener,x,y,z,d);
}

// Head coordinates for the binaural renderer. Keep the extra floor cue tied to
// world height so looking down a corridor never puts a level footstep upstairs.
function localize(s,listener,x,y,z,d) {
  const yaw=(listener.yaw||0)+(listener.headYaw||0), pitch=(listener.pitch||0)+(listener.headPitch||0);
  const sin=Math.sin(yaw),cos=Math.cos(yaw),a=Math.sin(pitch),b=Math.cos(pitch);
  const right=x*cos-z*sin,back=x*sin+z*cos,n=Math.max(.001,d);
  s.pan=.87*right/Math.max(1,d);
  s.dir[0]=right/n; s.dir[1]=(y*b+back*a)/n; s.dir[2]=(back*b-y*a)/n;
  s.rear=Math.max(0,back/n);
  // Ignore small steps. A storey remains audible at an oblique angle.
  const height=Math.max(0,Math.min(1,(Math.abs(y)-.45)/2.25));
  s.floor=Math.sign(y)*height*Math.min(1,Math.abs(y)/n*2.6);
  return s;
}

// Two bounded, broad bands: rear loses presence, below gains lower mids,
// above gains articulation. No echo, delay, extra voices or range changes.
function tone(v,s,t,k) {
  if(!v.presence)return;
  const floor=s.floor||0,rear=s.rear||0;
  const high=Math.max(-9,3.5*floor-6.5*rear),mid=-3*floor+1.25*rear;
  if(k){
    v.presence.gain.setTargetAtTime(high,t,k);
    v.bodyTone.gain.setTargetAtTime(mid,t,k);
  }else{v.presence.gain.value=high;v.bodyTone.gain.value=mid;}
}

const HRTF = (() => { try { return globalThis.localStorage?.getItem('sdc_hrtf') !== '0'; } catch { return true; } })();
function place(p, [x, y, z], t, k) {   // 摆双耳定位的声源; k > 0 = 平滑过去 (说话的人在走)
  if (p.positionX) { if (k) { p.positionX.setTargetAtTime(x, t, k); p.positionY.setTargetAtTime(y, t, k); p.positionZ.setTargetAtTime(z, t, k); } else { p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; } }
  else p.setPosition?.(x, y, z);
}

export class Audio {
  terminalEnvironment(listener,value,owner,inspect=false){
    if(inspect)return {indoor:hasRoof(listener,listener?.map,false)};
    return setTerminalListenerRoom(listener,owner,value);
  }
  constructor(context) {
    this.ctx = null;
    this.levels = { master:60, guns:100, steps:100, alerts:100, interface:85, music:50 };   // music: 大厅 / 结算背景音乐 (menuMusic.js)
    this.profiles = new WeakMap();
    this.samples = new Map();
    this.reflections = new WeakMap();
    this.voices = new Set();
    this.sequence = 0;
    this.voiceActors=new WeakMap();
    this.stats = { offline:0, fallback:0, missing:0, movement:0, common:0 };
    // 开火记账 (perflog.js 发回来): n 开了几枪, sub 用别的录音顶上, synth 用合成声顶上, lost 没出声, why 原因; 前一份是自己的枪, 后一份是人机的
    this.shots = { me:{n:0,sub:0,synth:0,lost:0}, bot:{n:0,sub:0,synth:0,lost:0}, why:{} }; this.tries = 0; this.rebuilt = 0;
    // 耳机 (headset.js): headsetOf() 返回当前戴着的耳机物品 (main.js 开局时接到战局的 loadout, 结算时清掉); 每次出声前对一下, 局内换耳机立即生效
    this.headsetOf = null; this.headsetKey = null; this.rolloff = 1; this.fx = null;
    if (context) this.connect(context);
  }
  syncHeadset() {
    const it = this.headsetOf?.(), id = it && headsetParams(it.id) ? it.id : null;
    if (id !== this.headsetKey) this.setHeadset(id);
  }
  // 戴上: 枪声 / 脚步 / 提示 三条分类总线改走「干声衰减」, 每个声音另送一路进耳机压缩器; 摘下: 恢复 总线 → 主音量 (和没有耳机功能时完全一样)
  setHeadset(id) {
    const p = headsetParams(id); this.headsetKey = p ? id : null; this.rolloff = p?.RolloffMultiplier || 1;
    if (!this.ctx?.createDynamicsCompressor || !this.bus) return;
    const buses = ['guns', 'steps', 'alerts'];
    if (p) {
      this.fx ||= new HeadsetFX(this.ctx, this.master); this.fx.apply(p, this.levels);
      for (const b of buses) { this.bus[b].disconnect(); this.bus[b].connect(this.fx.dryFor(b)); }
      this.fx.attach();
    } else {
      this.fx?.detach();
      for (const b of buses) { this.bus[b].disconnect(); this.bus[b].connect(this.master); }
    }
  }
  configure(values) {
    for (const name in this.levels) {
      if (Number.isFinite(values[name])) this.levels[name] = Math.max(0, Math.min(100, values[name]));
    }
    if (!this.ctx) return;
    if (!this.levels.master || !this.levels.guns) this.stopGuns();
    this.master.gain.value = this.levels.master / 100;
    for (const name in this.bus) this.bus[name].gain.value = this.levels[name] / 100;
    this.fx?.setLevels(this.levels); this.onLevels?.();
  }
  connect(c) {
    this.ctx = c;
    try { this.master?.disconnect(); } catch { /* 旧设备已经没了 */ }   // 旧设备万一又活过来, 不许跟新的一起响
    if (this.recordings?.cache) this.recordings.context = c;   // 换了新的音频设备: 解好的录音照用, 不重新下载
    else { this.recordings = new OfflineAudioBank(c); this.recordings.keep = [...SPARES,['loot','looting_body_extended'],['items','generic_pickup'],['items','generic_drop']]; }   // 替补, 一直留着
    this.master = c.createGain();
    this.master.connect(c.destination);
    this.bus = {};
    for (const name of ['guns','steps','interface','alerts','music']) {
      const gain = c.createGain(); gain.connect(this.master); this.bus[name] = gain;
    }
    // Unity source amplitudes reach the bus unchanged; limit overload only.
    this.gunMix=c.createDynamicsCompressor();
    this.gunMix.threshold.value=-1;this.gunMix.knee.value=0;
    this.gunMix.ratio.value=20;this.gunMix.attack.value=.002;this.gunMix.release.value=.08;
    this.gunMix.connect(this.bus.guns);
    this.fx = null; this.headsetKey = null;   // 新的 AudioContext: 耳机效果下次出声时按当前耳机重建
    this.configure(this.levels);
    if (!c.startRendering) c.onstatechange = () => {
      if (c !== this.ctx) return;
      // The suspended notification can arrive *after* a new gesture. Stop
      // old voices without discarding a fresh trigger waiting for resume.
      if (c.state !== 'running') { this.breaks = (this.breaks||0) + 1; return this.stopVoices(); }
      const from = c.currentTime; setTimeout(() => { if (c === this.ctx && c.currentTime > from) this.tries = 0; }, 300);   // 写着 running 不算, 时钟真的在走才算好了
      const pending = this.pendingGun;
      this.pendingGun = null;
      this.resumeUntil = 0;
      if (pending && performance.now() <= pending.until) this.gunVoice(pending.def, pending.action, null, pending.listener, undefined, pending.quiet, pending.event);
    };
  }
  init() {
    if (!this.ctx || this.ctx.state === 'closed') {
      const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Context) return;
      this.stopGuns();
      try { this.connect(new Context()); this.audioReady = null; }
      catch { this.ctx = null; return; } // retry at the next gesture
    }
    this.audioReady ||= this.recordings?.prepare(this.activeKeys||['movement','common','doors','breach','vault_gear','impact','shell','aim','ak74n','voice_'+(this.voice||'usec4')],this.firstCues||[],this.activeKeys?this.sceneSounds:MOBILE?sceneSounds(null):null);
    this.audioReady?.catch?.(()=>{this.audioReady=null;});   // 清单没取到: 下次触摸再来
    this.claim();
    this.wake(true); this.warmLoadout();
  }
  // 静音键那一项 (见上面 session)。音乐或总音量调成 0 就还回去, 别再占着播放
  claim() {
    const S=session(), want=this.levels.music>0 && this.levels.master>0 && !this.sessionBad ? 'playback' : 'auto';
    if (S && S.type!==want && (S.type==='auto' || S.type==='playback' && this.claimed)) try { S.type=want; this.claimed=want==='playback'; } catch { /* 老系统 */ }
  }
  // 大厅里: 身上那几把枪的开火声先载进内存 (每把两条, 约 0.1 MB), 不等进局和地图抢网。每次点屏幕看一眼, 换了枪 / 装拆了消音器才动
  warmLoadout() {
    const R=globalThis.sdc,slots=R?.profile?.loadout?.slots,B=this.recordings; if (!slots || R.raid || !B?.meta) return;
    for (const slot of ['primary','secondary','holster']) { const it=slots[slot],def=ITEMS[it?.id]; if (def?.cat!=='weapon') continue; const k=this.gunBank(def,silenced(it)); for (const c of ['shot','shotRoom']) { const f=B.file(k,c); if (f && !B.cache.has(f)) void B.clip(f); } }
  }
  // 叫醒音频。gesture: 点屏幕 / 从后台回来; 开枪时也会来一次。只有真的点了 (tap) 才算一次「叫不醒」、才许新建音频设备:
  // 从后台回来那两下本来就叫不醒, 算进去的话头一次点屏幕就会白换一个
  wake(gesture = false) {
    const c=this.ctx, t=performance.now(); if (!c || c.startRendering || c.state==='closed') return;
    const tap=gesture && (globalThis.navigator?.userActivation?.isActive ?? true);
    // iPad 来电 / Siri / 切后台回来后, 有时 state 还写着 running, 时钟却停了, 什么都不响: 过 400 毫秒时钟没动就挂起再恢复
    const seen=this.clockSeen;
    if (seen?.ctx!==c || c.currentTime!==seen.time) { this.clockSeen={ctx:c,at:t,time:c.currentTime}; if (c.state==='running' && seen?.ctx===c) this.tries=0; }
    else if (c.state==='running' && t-seen.at>400) { this.clockSeen=null; if (!tap || !this.renew(t)) c.suspend?.().then(()=>c.resume()).catch(()=>{}); return; }
    else if (gesture && c.state==='running') this.clockSeen={ctx:c,at:t,time:c.currentTime};
    if (c.state === 'running') return;
    if (tap && this.renew(t)) return;
    this.resumeUntil = t + 350;
    if (gesture || !(t-(this.askedAt||-1e9)<300)) { this.askedAt=t; c.resume?.()?.catch?.(()=>{}); }
  }
  // 点了好几下、过了 3 秒还是起不来 (iOS 打断后偶尔再也恢复不了): 换一个新的音频设备, 最多 10 秒换一次
  renew(t) {
    if (!this.tries++) this.triedAt=t; if (this.tries<2) return false;
    if (t-this.triedAt<3000 || t-(this.renewedAt??-1e9)<1e4) return false;
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext, old=this.ctx; if (!Context) return false;
    const S=session(); if (S?.type==='playback') { this.sessionBad=true; try { S.type='auto'; } catch { /* 同上 */ } }
    this.stopGuns(); try { this.connect(new Context()); } catch { this.ctx=old; return false; }
    this.renewedAt=t; this.tries=0; this.rebuilt++; this.clockSeen=null; old.onstatechange=null; old.close?.().catch(()=>{}); this.ctx.resume?.()?.catch?.(()=>{}); return true;
  }
  noise(dur) { const c = this.ctx; const b = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate); const d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; const s = c.createBufferSource(); s.buffer = b; return s; }
  profile(def) {
    if (!this.profiles.has(def)) this.profiles.set(def, gunProfile(def, this.assemblies));
    return this.profiles.get(def);
  }
  sample(name, variant) {
    const key = name + variant;
    if (!this.samples.has(key)) this.samples.set(key, renderGunBuffer(this.ctx, name, variant));
    return this.samples.get(key);
  }
  // 这把枪现在用哪组枪声。装 / 拆了消音器、和出厂配置不一样时是「<枪>~」那组 (export_offline_audio.py); 不给 quiet = 出厂配置 (Bot)
  gunBank(def, quiet = def?.held ? silenced(def.held) : undefined) {   // held: Bot 手里那把真枪 (botkit.js)
    const key=def?.key||def?.id, groups=this.recordings?.meta?.groups, own=groups?.[key];
    return own&&quiet!==undefined&&quiet!==!!own.quiet&&groups[key+'~'] ? key+'~' : key;
  }
  // 开得出声 (自己的录音, 或者有能顶上的)。raid.js 用它决定要不要先等一下再让开火: 网慢时换把枪不能一直打不响
  gunReady(weapon) { const quiet=silenced(weapon.item); return !!this.standIn(weapon.def,this.gunBank(weapon.def,quiet),quiet,false,0); }
  // 这一枪自己的录音还没载好: 从载好的里挑最接近的。同一把枪的别的远近 / 室内外 → 一样消音 (或都不消音) 的同类枪 → 任何一样消音的枪 → 同一把枪的另一套 → 随便一把
  standIn(def,shots,quiet,room,distance) {
    const B=this.recordings,G=B?.meta?.groups;if(!G)return null;
    const order=distance>40?away(room):near(room),any=k=>{for(const a of order){const r=B.loaded(k,a);if(r)return r;}return null;};
    const own=any(shots);if(own)return own;
    const base=def?.key||def?.id,kind=ITEMS[base]?.ammo,sub=String(ITEMS[base]?.sub||'').split(/[ _-]/)[0],score=k=>{const d=ITEMS[k.replace(/~$/,'')];return (d?.ammo===kind?2:0)+(String(d?.sub||'').split(/[ _-]/)[0]===sub?1:0);};
    let best=null,top=-1;for(const k in G){if(!G[k].cues.shot||!G[k].quiet!==!quiet)continue;const v=score(k);if(v>top){const r=any(k);if(r){best=r;top=v;}}}
    return best||any(shots.endsWith('~')?shots.slice(0,-1):shots+'~')||SPARES.reduce((r,[k])=>r||any(k),null);
  }
  // guns: 玩家的枪给 WeaponState (按实际配件挑枪声), Bot 的给物品定义
  prepareGuns(guns, assemblies, map) {
    if (assemblies !== this.assemblies) {
      this.assemblies = assemblies;
      this.profiles = new WeakMap();
    }
    const own=guns.filter(g=>g?.def),keys=()=>this.activeKeys=['movement','common','doors','breach','vault_gear','impact','shell','aim','voice_'+(this.voice||'usec4'),   // 只有玩家自己的嗓子常驻; 人机的按需载 (bottalk.js)
      ...guns.filter(Boolean).flatMap(g=>g.def?[g.def.key||g.def.id,(g.def.key||g.def.id)+'@',this.gunBank(g.def,silenced(g.item))]:[g.key||g.id,this.gunBank(g)])];   // @: 自己的枪换弹时每一下的声音
    // 最先载、载不到一直试的: 自己每把枪现在这套开火声 (室外、室内), 没子弹的「咔」
    const first=()=>this.firstCues=[...own.flatMap(g=>{const k=this.gunBank(g.def,silenced(g.item));return [[k,'shot'],[k,'shotRoom']];}),...own.map(g=>[g.def.key||g.def.id,'dry'])];
    keys();first();this.sceneSounds=map?sceneSounds(map,!MOBILE):null;
    if (!this.ctx) return;   // 还没点过屏幕: 名单先记着, init 时照它载
    const bank=this.recordings;if(!bank)return this.audioReady=bank;
    const all=bank.meta?bank.prepare(this.activeKeys,this.firstCues,this.sceneSounds):bank.manifest().then(()=>bank.prepare(keys(),first(),this.sceneSounds));let late;
    const mine=this.audioReady=Promise.race([all,new Promise(r=>{late=setTimeout(r,8000);})]).finally(()=>clearTimeout(late));   // 网慢时别让人一直等
    all.catch(()=>{if(this.audioReady===mine)this.audioReady=null;});   // 清单一直没取到: 下次点屏幕再照名单载
    return mine;
  }
  stopGuns(keep) {
    this.pendingGun = null;
    this.resumeUntil = 0;
    this.stopVoices(keep);
  }
  // keep: 不停的分类。打开搜刮界面时战局暂停, 但刚响的开盖声 (interface) 要放完
  stopVoices(keep) {
    for (const voice of [...this.voices]) if (!keep || voice.bus !== keep) { voice.stop(); this.voices.delete(voice); }
    this.nextBreath=this.nextPain=this.nextImpact=0;
    this.voiceActors=new WeakMap();
  }
  shot(def = previewRifle, source, listener, at, quiet) {
    return this.playGun(def, null, source, listener, at, quiet);
  }
  // event: 离线端动作里的声音名 (guncues.reloadCues)。有它就放这把枪自己的那一条 (<枪>@ 组, tools/export_reload_audio.py), name 只在还没载好时顶一下
  mechanism(name, def, source, listener, at, event) {
    return this.playGun(def, name, source, listener, at, undefined, event);
  }
  // 开了一枪: 记下有没有出声、为什么没有
  playGun(def, action, source, listener, at, quiet, event) {
    if(action||event)return this.gunVoice(def,action,source,listener,at,quiet,event);
    this.reason='';const v=this.gunVoice(def,action,source,listener,at,quiet,event),S=this.shots,o=source?S.bot:S.me,why=this.reason;
    if(why!=='far'){o.n++;if(!v&&!(why==='wait')){o.lost++;S.why[why||'?']=(S.why[why||'?']||0)+1;}else if(why==='sub'||why==='synth')o[why]++;}
    return v;
  }
  gunVoice(def, action, source, listener, at, quiet, event) {
    const c = this.ctx;
    if (!c || !this.levels.guns || !this.levels.master) { this.reason=c?'volume':'noctx'; return; }
    if(!source&&!action)this.wake();
    if (!c.startRendering && c.state !== 'running') {
      this.reason=c.state;
      // The click / first shot can precede the running event by one audio
      // quantum. Keep only that local trigger, never a backlog of enemy fire.
      const now = performance.now();
      if (!source && now <= this.resumeUntil && (!this.pendingGun || now > this.pendingGun.until)) {
        this.pendingGun = {def, action, listener, quiet, event, until:this.resumeUntil}; this.reason='wait';
      }
      return;
    }
    const key=def?.key||def?.id, group=this.recordings?.meta?.groups[key], shots=action||event?key:this.gunBank(def,quiet);
    if(!group&&action||!group&&event){this.stats.missing++;if(this.recordings)void this.recordings.load(key).catch(()=>{});return;}
    if(!group){if(this.recordings){if(this.recordings.meta)this.recordings.refresh();else void this.recordings.index().catch(()=>{});}return this.synth(def,source,listener,at,quiet);}   // 清单没取到 / 太旧
    this.syncHeadset();
    if(event){
      const own=this.recordings.meta.groups[key+'@'];
      if(own&&!own.cues[event])return;   // 离线端这把枪的这一下也没有录音
      const recording=own&&this.recordings.cue(key+'@',event);
      if(recording){
        const s=own.settings.actions[event],spatial=source&&earshot(source,listener,true,s.RollOff||30,this.rolloff);if(source&&!spatial)return;
        this.sequence++;const voice=this.sourceVoice(recording,'guns',s.Volume*(spatial?.gain??1),at,spatial);if(voice)this.stats.offline++;return voice;
      }
      if(!action){this.stats.missing++;return;}
    }
    const room=hasRoof(source||listener,source?.map||listener?.map);
    const settings=shots===key?group.settings||{}:{...group.settings,...this.recordings.meta.groups[shots].settings}, config=settings.weapon?._templateSettings||{};
    const setting=(room?'Indoor':'Outdoor')+(quiet??group.quiet?'Silenced':'')+'Config';
    const range=action?(settings.actions?.[action]?.RollOff||30):(config[setting]?.MaxDistance||settings.Rolloff||600);
    const spatial=source&&earshot(source,listener,!!action,range,this.rolloff);
    if(source&&!spatial){this.reason='far';return;}
    const distance=source?Math.hypot(source.x-listener.x,(source.y||0)-(listener.y||0),source.z-listener.z):0;
    const layers=action?[{recording:this.recordings.cue(key,action),gain:1}]:this.recordings.layers(def,room,distance,shots,!source);
    if(!action&&!layers.length){const r=this.standIn(def,shots,!!(quiet??this.recordings.meta.groups[shots].quiet),room,distance);if(!r)return this.synth(def,source,listener,at,quiet);this.reason='sub';layers.push({recording:r,gain:1});}
    if(!layers.length || layers.some(x=>!x.recording)){this.stats.missing++;return;}
    const playback=settings.weapon?._playbackSettings||{};
    const volume=action?(settings.actions?.[action]?.Volume??1):Math.max(0,(settings.BaseVolume??1)+(Math.random()*2-1)*(settings.DeltaVolume||0));
    let pitch=action?1:(settings.BasePitch??1)+(Math.random()*2-1)*(settings.DeltaPitch||0);
    if(!action){
      pitch+=(playback.MinRandomPitch||0)+Math.random()*((playback.MaxRandomPitch||0)-(playback.MinRandomPitch||0));
      pitch=Math.max(playback.MinClampPitch??.01,Math.min(playback.MaxClampPitch??8,pitch));
    }
    let first;this.sequence++;
    for(const {recording,gain} of layers){
      const level=gain*volume*(action?1:(config[setting]?.Volume??1))*(spatial?.gain??1);
      const voice=this.sourceVoice(recording,'guns',level,at,spatial,pitch);
      if(voice){this.stats.offline++;first ||= voice;}
    }
    if(!first&&!action)this.reason='voices';
    return first;
  }
  // 一条录音都没有 (清单都没取到 / 全都解不了): 用 gunsounds.js 现算的枪声, 总比没声音强
  synth(def,source,listener,at,quiet=stockQuiet(def)) {
    const p=gunProfile({...def,suppressed:!!quiet},null),range=quiet?300:600,spatial=source&&earshot(source,listener,false,range,this.rolloff);if(source&&!spatial){this.reason='far';return;}
    this.reason='synth';this.stats.missing++;this.sequence++;const buffer=this.sample(p.name,this.sequence%3);
    return this.sourceVoice({buffer,offset:0,duration:buffer.duration,key:'synth',action:p.name},'guns',p.gain*(spatial?.gain??1),at,spatial,p.rate) || void (this.reason='voices');
  }
  // 给 perflog.js: 有枪没按自己的录音响、或者音频没在跑, 才有内容。all: 一局结束的总账
  soundLog(all = false) {
    const S=this.shots,sum=S.me.lost+S.me.sub+S.me.synth+S.bot.lost+S.bot.sub+S.bot.synth,state=this.ctx?.state||'none',br=(this.breaks||0)-(this.breaks0||0),key=[sum,state,br,this.rebuilt].join();
    if(!all&&(key===this.logged||!sum&&state==='running'&&!br&&!this.rebuilt))return;this.logged=key;const list=o=>[o.n,o.sub,o.synth,o.lost],B=this.recordings,out={st:state,me:list(S.me),bot:list(S.bot),why:sum?{...S.why}:undefined,br:br||undefined,re:this.rebuilt||undefined};
    if(!all)return out;const own=(this.firstCues||[]).map(([k,c])=>B?.file(k,c)).filter(Boolean);
    return {...out,vol:[this.levels.master,this.levels.guns],hs:this.headsetKey||undefined,ses:session()?.type,rate:this.ctx?.sampleRate,own:[own.filter(f=>B.cache.has(f)).length,own.length],have:B&&[[...B.pinned].filter(f=>B.cache.has(f)).length,B.pinned.size],mb:B&&Math.round(B.bytes/1e6),src:B&&{...B.sources},bad:B?.errors.size||undefined,badOne:B?.errors.size?String([...B.errors.values()][0]).slice(0,80):undefined};
  }
  newShotLog(raid) { if(raid&&this.logRaid?.deref?.()===raid)return;this.logRaid=raid&&globalThis.WeakRef?new WeakRef(raid):null;this.shots={me:{n:0,sub:0,synth:0,lost:0},bot:{n:0,sub:0,synth:0,lost:0},why:{}}; this.logged=''; this.breaks0=this.breaks||0; this.rebuilt=0; }
  // Shots, impacts and footfalls stay at the place they happened. Speech
  // follows the actor via Talk.update, including its changing distance gain.
  updateListener(p) {
    if(!this.ctx||!this.voices.size)return;
    const t=this.ctx.currentTime;
    if(t>=this.lastSteer&&t-this.lastSteer<1/35)return;
    const yaw=(p.yaw||0)+(p.headYaw||0),pitch=(p.pitch||0)+(p.headPitch||0);
    if(this.earYaw===yaw&&this.earPitch===pitch&&this.earX===p.x&&this.earY===p.y&&this.earZ===p.z)return;
    this.lastSteer=t;this.earYaw=yaw;this.earPitch=pitch;this.earX=p.x;this.earY=p.y;this.earZ=p.z;
    for(const v of this.voices){
      const s=v.point;if(!s)continue;
      const o=s.origin,x=o.x-p.x,y=(o.y??p.y??0)-(p.y??0),z=o.z-p.z;
      this.steer(v,localize(s,p,x,y,z,Math.hypot(x,y,z)),t,.023);
    }
  }
  steer(voice,spatial,t,k=.06) {
    const p=voice?.panNode;if(!voice||!spatial)return;
    if(p?.pan)p.pan.setTargetAtTime(spatial.pan,t,k);else if(p&&spatial.dir)place(p,spatial.dir,t,k);
    tone(voice,spatial,t,k);
  }
  sourceVoice(recording,bus,gain,at,spatial,pitch=1) {
    const c=this.ctx;
    if(this.voices.size>=maxVoices){
      let victim;
      for(const v of this.voices)if(v.remote&&(!victim||v.volume<victim.volume))victim=v;
      if(spatial&&(!victim||victim.volume>=gain))return null;
      if(!victim)for(const v of this.voices)if(!v.announcement){victim=v;break;}
      victim ||= this.voices.values().next().value;victim.stop();this.voices.delete(victim);
    }
    const voice=c.createBufferSource(),volume=c.createGain(),nodes=[voice,volume];
    voice.buffer=recording.buffer;voice.playbackRate.value=pitch;
    voice.recording={key:recording.key,action:recording.action,variant:recording.variant,file:recording.file};
    volume.gain.value=gain;let node=voice.connect(volume);voice.gainNode=volume;
    // Remote emitters are mono points; local recordings retain source stereo.
    if(spatial?.dir){
      // A new cue may start mid-turn, between two throttled listener updates.
      if(spatial.origin&&!spatial.moving){voice.point=spatial;this.earYaw=undefined;}
      if(c.createBiquadFilter){
        const f=c.createBiquadFilter(),m=c.createBiquadFilter();
        f.type='highshelf';f.frequency.value=2450;
        m.type='peaking';m.frequency.value=790;m.Q.value=.82;
        voice.presence=f;voice.bodyTone=m;tone(voice,spatial,0,0);
        node=node.connect(m).connect(f);nodes.push(m,f);
      }
    }
    // sdc_hrtf=0 keeps the stereo fallback with the same floor/rear cues.
    if(spatial&&spatial.dir&&c.createPanner&&HRTF){
      volume.channelCount=1;volume.channelCountMode='explicit';
      const p=c.createPanner();p.panningModel='HRTF';p.distanceModel='linear';p.rolloffFactor=0;p.refDistance=1;p.maxDistance=1e4;   // 远近的音量照旧由 earshot 的 gain 管
      node=node.connect(p);nodes.push(p);voice.panNode=p;place(p,spatial.dir,c.currentTime,0);
    }
    else if(spatial&&c.createStereoPanner){
      volume.channelCount=1;volume.channelCountMode='explicit';
      const pan=c.createStereoPanner();pan.pan.value=spatial.pan;node=node.connect(pan);nodes.push(pan);voice.panNode=pan;
    }
    node.connect(bus==='guns'?this.gunMix:this.bus[bus]);
    this.syncHeadset();if(this.headsetKey)this.fx?.tap(node,bus,!!spatial);   // 耳机: 另送一路进压缩器 (headset.js)
    voice.bus=bus;voice.remote=!!spatial;voice.volume=gain;this.voices.add(voice);
    voice.onended=()=>{this.voices.delete(voice);for(const n of nodes)n.disconnect();};
    voice.start(at??c.currentTime,recording.offset,recording.duration);return voice;
  }
  recorded(group, action, bus, gain, at, spatial, pitch=1) {
    const c = this.ctx;
    if (!c || !this.levels.master || !this.levels[bus] || (!c.startRendering && c.state !== 'running')) return null;
    const recording = this.recordings?.cue(group, action);
    if (!recording) return null;
    const voice=this.sourceVoice(recording,bus,gain,at,spatial,pitch);
    if(voice)this.stats[group==='movement'?'movement':'common']++;
    return voice;
  }
  // 地面号: 离线端碰撞包按 BallisticCollider 材质查表 (shotworld.SURFACE_BY_MATERIAL), Lite 包按表面材质号
  surfaceOf(at, map = at?.map) {
    const terrain = map?.terrainHeight?.(at.x,at.z);
    const fallback = Number.isFinite(terrain) && Math.abs(terrain-at.y)<.5 ? 6 : 0;
    const surface = (map?.shotCover ?? map?.cover)?.surfaceAt?.(at.x,at.y,at.z,fallback) ?? fallback;
    return Number.isInteger(surface) && surface>=0 && surface<=20 ? surface : fallback;
  }
  step(run = false, player = null, action = null, at, listener = null) {
    const id = this.surfaceOf(player);
    const bank=this.recordings?.meta?.groups.movement;
    if(!bank)return null;
    let actions=[[action||(run?'sprint':player?.prone?'prone':player?.crouch?'duck':'walk'),1]];
    if(!action&&!run&&!player?.crouch&&!player?.prone&&Number.isFinite(player?.speedNow)&&bank.settings?.cues?.['walk'+id]?.blend?.Values?.length===4){
      // RunSoundBank has a silent low layer, walk middle layer and run high layer.
      const v=bank.settings.cues['walk'+id].blend.Values;
      const speed=Math.min(1,player.speedNow/Math.max(.01,player.target?.v||player.walkSpeed||2.7));
      const ramp=(a,b)=>b<=a?Number(speed>=b):Math.max(0,Math.min(1,(speed-a)/(b-a)));
      const mid=ramp(v[0],v[1]),high=ramp(v[2],v[3]);
      actions=[['walk',mid*(1-high)],['run',high]];
    }
    let first;
    const randomPitch=Math.random()*2-1,randomVolume=Math.random()*2-1;
    for(const [name,weight] of actions){
      if(weight<=0)continue;
      const cue=name+id,settings=bank.settings?.cues?.[cue]||{};
      this.syncHeadset();const spatial=listener&&player!==listener?earshot(player,listener,true,settings.Rolloff||50,this.rolloff):null;
      if(listener&&player!==listener&&!spatial)continue;
      const volume=Math.max(0,(settings.BaseVolume??.68)+randomVolume*(settings.DeltaVolume||0))*weight*(spatial?.gain??1);
      const pitch=(settings.BasePitch??1)+randomPitch*(settings.DeltaPitch||0);
      const voice=this.recorded('movement',cue,'steps',volume,at,spatial,pitch);
      first ||= voice;
    }
    return first;
  }
  // 翻越 (离线端 VaultSoundSet / SprintVaultSoundSet / ClimbSoundSet, tools/export_vault_audio.py)。set: vault | sprint | climb; event: start | grab | slide | end;
  // at = 取材质的位置: 手扶 / 滑过给障碍物顶上那一点, 起跳 / 落地不用给 (= 脚下)。草地这类当不了障碍物, 没有手扶 / 滑过, 退到水泥。
  // 音量 = BaseVolume × VolumeRange 上限 (离线端在上下限之间怎么取没查到)
  vault(set,event,player,at=player) {
    const bank=this.recordings?.meta?.groups.vault;if(!bank||!player)return null;
    const id=this.surfaceOf(at,at.map||player.map),pick=(e,n)=>[set+'_'+e+n,set+'_'+e+0].find(c=>bank.cues[c]);
    // 只有起跳那条和脚步共用、常驻内存; 后面几段在起跳时先载, 到点就能响
    if(event==='start')for(const e of ['grab','slide','end']){const c=pick(e,id);if(c)this.recordings.warm('vault',c);}
    if(event==='start')this.play('vault_gear',set);
    const cue=pick(event,id);return cue?this.play('vault',cue):null;
  }
  play(group,cue) {
    const s=this.recordings.meta.groups[group].settings.cues[cue],spread=k=>(Math.random()*2-1)*(s[k]||0);
    return this.recorded(group,cue,'steps',Math.max(0,s.BaseVolume+spread('DeltaVolume'))*(s.range?.[1]??1),undefined,null,s.BasePitch+spread('DeltaPitch'));
  }
  breath(k = 1) {
    // Each original breath WAV already contains 6–7 seconds of breathing.
    // Re-triggering every 1.15 seconds stacked six simultaneous performances.
    const t=this.ctx?.currentTime;if(t===undefined||t<(this.nextBreath||0))return null;
    const group='voice_'+(this.voice||'usec4');
    const v=this.recorded(this.recordings?.ready(group)?group:'movement','breath','steps',.12*k);
    if(v)this.nextBreath=t+v.buffer.duration/v.playbackRate.value;
    return v;
  }
  voiceLine(action,source=null,listener=null) {
    if(!this.ctx)return null;
    const owner=source||this,actor=source?.voice||this.voice||'usec4',group='voice_'+actor;
    let entry=this.voiceActors.get(owner);if(!entry){entry={until:0,dead:false,voice:null};this.voiceActors.set(owner,entry);}
    const t=this.ctx.currentTime;if(entry.dead||action!=='death'&&t<entry.until)return null;
    const bank=this.recordings?.meta?.groups[group];
    const cue=bank?.cues[action]?action:action==='hurtHeavy'?'hurt':action;
    this.syncHeadset();const spatial=source&&listener?earshot(source,listener,true,80,this.rolloff):null;
    if(source&&listener&&!spatial)return null;
    let v=this.recorded(group,cue,'alerts',spatial?.gain??1,undefined,spatial);
    // Retain compatibility with pre-voice manifests, using only the same USEC actor.
    if(!v&&!bank&&actor==='usec4'&&['hurt','hurtHeavy'].includes(cue))v=this.recorded('common',cue,'alerts',spatial?.gain??1,undefined,spatial);
    if(v){if(action==='death'){entry.voice?.stop();entry.dead=true;}entry.voice=v;entry.until=t+v.buffer.duration/v.playbackRate.value;}
    return v;
  }
  hit(source,listener,options=false) {
    if(!this.ctx||!source||!listener)return;
    const armor=typeof options==='boolean'?options:options.armor,part=options.part;
    const at=this.impact(armor?(part==='head'?'Helmet':'BodyArmor'):'Body',source,listener); if(at||this.recordings?.meta?.groups.impact)return at;   // 音量和传多远照离线端的声音表 (打肉 0.8 / 110 米, 护甲 0.8 / 100 米, 头盔 1 / 100 米)
    const cue=armor?(part==='head'?'impactHelmetRemote':'impactArmorRemote'):'impactBody';
    this.syncHeadset();const spatial=earshot(source,listener,true,80,this.rolloff);
    if(spatial)return this.recorded('common',cue,'alerts',spatial.gain,undefined,spatial);
  }
  hurt({armor=false,part='',damage=0,dead=false,critical=false}={}) {
    if(!this.ctx)return;
    const t=this.ctx.currentTime;
    if(dead)this.voiceLine('death');
    // A shotgun volley is one impact/pain event, not one scream per pellet.
    if(t<(this.nextImpact||0))return;
    this.nextImpact=t+.08;
    const impact=this.recorded('common',armor?(part==='head'?'impactHelmet':'impactArmor'):'impactBody','alerts',1);
    if(!dead&&damage>0)this.voiceLine(critical?'nearDeath':damage>=35?'hurtHeavy':'hurt');
    return impact;
  }
  // 弹着点 / 弹壳落地 (离线端 effects.bundle / weaponsounds.bundle 的声音库, tools/export_impact_audio.py; impacts.js / shells.js 给音量系数)
  impact(cue,at,listener,k=1,group='impact') {
    const s=this.recordings?.meta?.groups[group]?.settings?.cues?.[cue];if(!s||!this.ctx||!listener||!(k>0))return null;
    this.syncHeadset();const spatial=earshot(at,listener,true,s.Rolloff||50,this.rolloff);if(!spatial)return null;const r=()=>Math.random()*2-1;
    return this.recorded(group,cue,'guns',Math.max(0,s.BaseVolume+r()*s.DeltaVolume)*k*spatial.gain,undefined,spatial,s.BasePitch+r()*s.DeltaPitch);
  }
  shell(cue,at,listener,k=1){return this.impact(cue,at,listener,k,'shell');}
  click(){return this.recorded('common','click','interface',1);}
  backpackOpen(){return this.recorded('common','backpackOpen','interface',1);}
  backpackClose(){return this.recorded('common','backpackClose','interface',1);}
  keyUse(){return this.recorded('common','keyUse','interface',1);}   // 用钥匙开锁: 钥匙物品自己的使用声 keys_use
  door(open,dist=0){return this.recorded('common',open?'doorOpen':'doorClose','interface',Math.max(0,1-dist/30));}
  // 广播不走主界面音量或门声距离衰减。null=尚未就绪，false=按玩家设置跳过。
  announce(parts, earliest=0) {
    if (!this.levels.master || !this.levels.alerts) return false;
    const c=this.ctx, bank=this.recordings;
    if (!c || !bank || (!c.startRendering && c.state!=='running')) return null;
    if (!bank.meta) { void bank.index().catch(()=>{}); return null; }
    const clips=parts.map(({cue})=>{
      const clip=bank.loaded('doors',cue);
      if (!clip) bank.warm('doors',cue);
      return clip;
    });
    if (clips.some(r=>!r)) return null;
    // 保留每段相对起点；多处开关接连动作时整句串行，低帧率不吞后缀。
    const start=Math.max(c.currentTime+.015,earliest), sources=[];
    let end=start;
    for (let i=0;i<parts.length;i++) {
      const at=Math.max(end,start+parts[i].delay[0]);
      const v=this.sourceVoice(clips[i],'alerts',parts[i].vol,at);
      v.announcement=true; sources.push(v);
      end=at+clips[i].duration;
    }
    return {end,stop:()=>{for(const v of sources)if(this.voices.delete(v))v.stop();}};
  }
  doorCue(cue,gain=1){
    const group=this.recordings?.meta?.groups.breach?.cues[cue]?'breach':'doors';
    const bus=/^(?:alarm|train_horn|announcer_)/.test(cue)?'alerts':'interface';
    return this.recorded(group,cue,bus,gain);
  }
  // 循环声源 (警报, switches.js): 返回 {set(音量, 左右), stop()}; 音频还没解码好 / 没开声时返回 null, 调用方每帧再试
  loop(group,cue,bus='alerts') {
    const c=this.ctx;if(!c||(!c.startRendering&&c.state!=='running'))return null;
    const r=this.recordings?.cue(group,cue);if(!r)return null;
    const src=c.createBufferSource(),vol=c.createGain(),pan=c.createStereoPanner?.(),nodes=[src,vol];
    src.buffer=r.buffer;src.loop=true;vol.gain.value=0;vol.channelCount=1;vol.channelCountMode='explicit';
    let node=src.connect(vol);if(pan){node=node.connect(pan);nodes.push(pan);}
    node.connect(this.bus[bus]);this.syncHeadset();if(this.headsetKey)this.fx?.tap(node,bus,true);src.start();
    return {cue,
      set(g,p=0){const t=c.currentTime;vol.gain.setTargetAtTime(g,t,.05);pan?.pan.setTargetAtTime(p,t,.05);this.gain=g;},
      stop(){try{src.stop();}catch{}for(const n of nodes)n.disconnect();}};
  }
  // 搜刮时翻东西的声音 (searchsound.js): 循环、立体声、不定位, 战局暂停也照放。录音没载好时返回 null, 调用方接着试
  // any: 要的那条等太久 / 取不到, 先拿载好的别的顶上
  searching(type,any=false) {
    const c=this.ctx;if(!c||(!c.startRendering&&c.state!=='running'))return null;
    const bank=this.recordings,cues=bank?.meta?.groups.loot?.cues;if(!cues){bank?.meta?bank.refresh():void bank?.index().catch(()=>{});return null;}
    let cue=cues[type]?type:'woodbox_looting',r=bank.cue('loot',cue);
    if(!r&&(any||bank.failed.has(cues[cue][0]))){const other=bank.spare('loot',['looting_body_extended']);if(other){cue=other;r=bank.cue('loot',other);}}
    if(!r)return null;
    const breaks=this.breaks;
    const loud=10**(4/20);   // 离线端这一路走混音器的 World 组 (+4 分贝), 界面声不走
    const src=c.createBufferSource(),vol=c.createGain();vol.gain.value=loud;src.buffer=r.buffer;src.loop=true;src.connect(vol).connect(this.bus.interface);src.start();
    // broken: 中途音频被系统打断过 / 换了新的音频设备, 这个声源不可靠了, 调用方要重新要一个
    return {cue,broken:()=>this.ctx!==c||this.breaks!==breaks,stop(){const t=c.currentTime;vol.gain.setValueAtTime(loud,t);vol.gain.linearRampToValueAtTime(0,t+.012);src.onended=()=>vol.disconnect();try{src.stop(t+.015);}catch{}}};   // 离线端是直接切断 (Release(0)), 这里留 12 毫秒免得「啪」一声
  }
  tone(freq, dur = 0.15, vol = 0.2) { if (!this.ctx) return; const c = this.ctx, t = c.currentTime; const o = c.createOscillator(); o.frequency.value = freq; const g = c.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur); o.connect(g).connect(this.bus.alerts); o.start(t); o.stop(t + dur); }
}
