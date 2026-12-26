// Source WAVs are copied byte-for-byte. Cache decoded clips, not whole weapon sprites.
// Active cue first-variants stay resident; loading a new variant never substitutes a synth.
//
// 压缩版 (tools/compress_audio.py → assets/audio/m4a/, 安装包里只有它和少数留 WAV 的): 每条录音前面垫了 [静音][对时脉冲][静音]。
// 各家解码器去掉 AAC 开头填充的办法不一样 (0 / 1024 / 2112 个采样), 所以不猜, 解码后找到脉冲再按 index.json 的 m4a 说明裁出录音。
// 听对比: localStorage.sdc_audio = 'wav' 后重开网页就播原件 (安装包里没有原件, 只在开发机上有用)。
const packed = file => 'm4a/' + file.replace(/^clips\//, '').replace(/\.wav$/, '.m4a');
// 备用的 Opus (tools/build_opus.py): 有的浏览器不带 AAC (线上实测安卓 Edge 基本都解不了), Opus 各家都自带。前垫和对时脉冲一样, 裁法相同
const spare = path => path.replace(/(^|\/)m4a\//, '$1opus/').replace(/\.m4a$/, '.ogg');
// 这个浏览器解不了 AAC: 记在本机, 下次直接要 Opus。浏览器更新 (名字变了) 就重新试
const NOAAC = 'sdc_noaac', agent = () => globalThis.navigator?.userAgent || '';
export const aac = {
  no: (() => { try { return !!agent() && globalThis.localStorage?.getItem(NOAAC) === agent(); } catch { return false; } })(), ok: 0, bad: 0,
  won() { this.ok++; },
  lost(sure = false) { if (this.ok || ++this.bad < 3 && !sure) return; this.no = true; try { if (agent()) globalThis.localStorage?.setItem(NOAAC, agent()); } catch { /* 存不了就只管这一次 */ } },
  // 开头先拿一条 2 KB 的小声音试一次: 解不了 AAC、又解得了同一条的 Opus 才算数。第一条声音起、下载整张地图时就用对格式。取不到 (断网) 就当没试过
  check() {
    if (!globalThis.document || this.no || this.ok || !globalThis.OfflineAudioContext) return null;
    return this.job ||= (async () => {
      const ctx = new OfflineAudioContext(1, 1, 44100), get = async t => { const stop = new AbortController(), late = setTimeout(() => stop.abort(), 6000); try { const r = await fetch(new URL('../assets/frontend/messenger/audio/message.' + t, import.meta.url), { signal: stop.signal }); if (!r.ok) throw Error(r.status); return await r.arrayBuffer(); } finally { clearTimeout(late); } };
      const data = await get('m4a'); try { await decodeWith(ctx, data, 'm4a'); this.won(); return; } catch { /* 解不了, 再看 Opus */ } await decodeWith(ctx, await get('ogg'), 'ogg'); this.lost(true);
    })().catch(() => { this.job = null; });
  },
};
// 老 Safari 只认回调, 出错时给的是 null
const decodeWith = (context, data, name) => new Promise((ok, no) => { const bad = e => no(e || Error(name + ': 解码失败')), p = context.decodeAudioData(data, ok, bad); p?.then?.(ok, bad); });
// 零散的 .m4a (成就、消息、死亡心跳): 解不了就换旁边那份 .ogg
import { resultURL } from './resultAssets.js';
export async function decodeClip(context, url) {
  // Resolve only after choosing the codec: a Blob URL has no file extension.
  const one = async u => { const r = await fetch(resultURL(u)); if (!r.ok) throw Error(u + ' ' + r.status); const data = await r.arrayBuffer(); return decodeWith(context, data, String(u)).catch(e => { throw Object.assign(e instanceof Error ? e : Error(String(e)), { decode: true }); }); };
  url = String(url); if (!/\.m4a$/.test(url)) return one(url);
  if (!aac.no) try { const b = await one(url); aac.won(); return b; } catch (e) { if (!e.decode) throw e; }
  const b = await one(url.replace(/\.m4a$/, '.ogg')); if (!aac.no) aac.lost(); return b;
}
// 脉冲中心在第几个采样 (带小数); 找第一个够高的地方, 不找最高的, 后面的枪声更响。scale = 解码采样率 / 录音采样率
const SLACK = 4500;   // 解码器一点填充都不去掉时, 脉冲会晚这么多 (AAC 的填充 1024 / 2112, 有的再多一帧)。脉冲前面全是静音, 往后多找不会认错
export function locatePulse(data, spec, scale) {
  const end = Math.min(data.length - 1, Math.ceil((spec.click + SLACK) * scale)), level = spec.level * .4;
  let i = 0;
  while (i < end && Math.abs(data[i]) <= level) i++;
  if (i >= end || !i) return -1;
  for (let k = i, stop = Math.min(end, i + Math.ceil(24 * scale)); k < stop; k++) if (Math.abs(data[k]) > Math.abs(data[i])) i = k;
  const [a, b, c] = [data[i - 1], data[i], data[i + 1]].map(v => Math.log(Math.max(Math.abs(v), 1e-9))), bend = a - 2 * b + c;
  return i + (bend ? .5 * (a - c) / bend : 0);
}
export function cutRecording(context, decoded, clip, spec) {
  const scale = decoded.sampleRate / clip.rate, at = locatePulse(decoded.getChannelData(0), spec, scale);
  const first = Math.round(at + (clip.loop ? spec.loopGap : spec.gap) * scale), length = Math.round(clip.frames * scale);
  const short = first + length - decoded.length;   // 有的解码器会多裁掉结尾: 单发的录音末尾缺一小段就补静音, 循环声前后垫得更长, 不会缺
  if (at < 0 || short > (clip.loop ? 0 : 2400 * scale)) throw Error('sync pulse not found');
  const out = context.createBuffer(decoded.numberOfChannels, length, decoded.sampleRate);
  for (let c = 0; c < decoded.numberOfChannels; c++) out.copyToChannel(decoded.getChannelData(c).subarray(first, first + length), c);
  return out;
}
// 自己的枪声不能等 (用户 2026-12-23「听不见枪声」): 断了马上再取, RUSH 毫秒没取完就同时再要一份, 谁先到用谁
const RUSH=5000, RUSH_GAP=[150,400,1000], LANES=9;
const SPARE=1/8, now=()=>performance.now(), sleep=ms=>new Promise(r=>setTimeout(r,ms));
// doors 还收了装甲列车、固定机枪、实验室机房和电梯的长录音。按实际加载的机关判定,
// 只记声音名和标志，不能让常驻音频引用整张已卸载的地图。
export function sceneSounds(map, all=false) {
  const sw=map?.switches, scope={all,train:!!sw?.train,mechs:!!sw?.sounds,mounted:!!map?.stationary};
  // 未指定地图的完整音库准备仍可用于工具/预览。进入具体地图时，长机关声只在所属图解码。
  const data=sw?.data || sw;
  scope.scoped=!!(map?.base || map?.mapKey || sw?.nodes || data?.terminals);
  scope.ice=!!data?.icebreaker;
  scope.terminal=!!data?.terminal;
  scope.bufferGate=!!sw?.nodes?.some(n=>n.key==='outside_buffer_trigger');
  scope.mall=!!(sw?.basement || sw?.mall || sw?.nodes?.some(n=>n.name==='Node_Keycard_Saferoom'));
  for(const n of sw?.nodes||[])for(const c of n.snd?.open?.length?n.snd.open:n.snd?.squeak||[])scope['control:'+c]=true;
  if(scope.bufferGate || data?.streets)scope['control:entity_industrial_button']=true;
  if(data?.streets)scope['control:door_warehouse_wood_squeak']=true;
  for(const s of sw?.sounds||[])if(/^(?:announcer_|alarm)/.test(s.cue))scope['signal:'+s.cue]=true;
  for(const a of sw?.alarms||[])if(a.cue)scope['signal:'+a.cue]=true;
  if(sw?.train)scope['signal:train_horn2']=true;
  if(sw?.siren?.cue)scope['siren:'+sw.siren.cue]=true;
  return scope;
}
function mechanismGroup(c) {
  if(c.startsWith('amb_terminal_interactive_'))return 'terminal';
  if(c.startsWith('keeper_roller_shutter_door_'))return 'bufferGate';
  if(/^(?:IB_blow_torch_|IB_chain_door_|chain_door_try_open|frozen_door_open_|electric_shield_repair_done|passcode_correct)/.test(c))return 'ice';
  if(c==='entity_cardlock_swipe'||c==='toilet_secret_move'||c==='switcher_generator_on')return 'mall';
}
function unusedDoorCue(c,scope,mounted) {
  if(c.startsWith('train_'))return !scope.train;
  if(/^(?:amb_|announcer_|lab_slide_|entity_(?:elevator_|rollerdoor_))/.test(c))return !scope.mechs;
  // ags_explosion* 也给手持榴弹用 (throw.boom40), 不能一起跳过。
  return !mounted && /^(?:kord_|ags_outdoor_|utes_outdoor_)/.test(c);
}
export class OfflineAudioBank {
  constructor(context, base='./assets/audio/', limit=128*1024*1024) {
    this.context=context; this.base=base; this.limit=limit;
    this.cache=new Map(); this.loading=new Map(); this.errors=new Map();
    this.banks=new Map(); this.preparing=new Map(); this.pinned=new Set();
    this.bytes=0; this.picks=new Map(); this.credit=0;
    this.original=globalThis.localStorage?.getItem?.('sdc_audio')==='wav';   // 只播 WAV 原件
    this.sources={m4a:0,opus:0,wav:0,orig:0,fallback:0,retry:0,rush:0};   // orig = 有压缩版却只能读原件的
    this.waits=[0,250,800,2000];   // 毫秒: 网络出错隔多久再取一次
    this.failed=new Map();         // 录音 → 上次没载成的时间和次数, 免得每帧重试
    this.keep=[];                  // [组, cue]: 不属于常驻组、但要一直留着的 (当替补用)
    this.first=[];                 // [组, cue]: 最先载、载不到就一直试的 (自己的枪开火声)
    this.turn=0;this.job=null;     // 第几次 prepare: 新的来了旧的就不再往下排, 免得两份名单抢网
  }
  // 取文件。断线 / 被拒 / 太久没回应 (20 秒, 以后每次多等 20 秒) 就隔一会儿再取; 404 这类再问也没有, 不重试。重试时绕过缓存
  async get(path,type,cache='default',rush=false) {
    if(rush&&cache!=='reload')return this.race(path,type);
    let last,late=false;
    for(const [i,ms] of (cache==='reload'?[0]:this.waits).entries()){   // 绕过缓存核对内容的只试一次: 断网时别白等
      if(ms)await sleep(ms);if(i)this.sources.retry++;
      const stop=new AbortController(),timer=setTimeout(()=>{late=true;stop.abort();},20000*(i+1)),again=i&&!(late&&i===1);   // 第一次是等太久: 那份多半还在路上 (assetCache.js 不会真停), 接着等它, 别另开一份把慢网堵得更死
      try{
        const r=await fetch(this.base+path,{cache:again?'reload':cache,signal:stop.signal});clearTimeout(timer);
        if(r.ok)return await r[type]();
        last=Error(path+': HTTP '+r.status);last.status=r.status;if(r.status>=400&&r.status<500)break;
      }catch(e){last=e instanceof Error?e:Error(path+': '+e);}
      finally{clearTimeout(timer);}
    }
    last.network=true;throw last;
  }
  // 急着要的 (自己的枪声)
  race(path,type) {
    return new Promise((ok,no)=>{
      let n=0,live=0,done=false,timer=0;const stops=[],end=(f,v)=>{if(done)return;done=true;clearTimeout(timer);for(const s of stops)s.abort();f(v);};
      const fail=e=>{e.network=true;end(no,e);},most=RUSH_GAP.length+1;
      const go=()=>{
        const i=n++,stop=new AbortController();stops.push(stop);live++;if(i)this.sources.rush++;clearTimeout(timer);
        timer=setTimeout(n<most?go:()=>fail(Error(path+': 一直没回应')),n<most?RUSH:20000);
        fetch(this.base+path,{cache:i?'reload':'default',signal:stop.signal}).then(async r=>{if(r.ok)return end(ok,await r[type]());throw Object.assign(Error(path+': HTTP '+r.status),{status:r.status});}).catch(x=>{
          if(done)return;live--;const e=x instanceof Error?x:Error(path+': '+x);if(e.status>=400&&e.status<500)return fail(e);
          if(n<most){clearTimeout(timer);timer=setTimeout(go,RUSH_GAP[n-1]);}else if(!live)fail(e);
        });
      };go();
    });
  }
  async decode(path,cache,rush) {
    const data=await this.get(path,'arrayBuffer',cache,rush);
    return decodeWith(this.context,data,path);
  }
  // 取到了但内容不对 (旧缓存、只传了一半): 绕过缓存再取一次
  async checked(path,make,rush) {
    try{return make(await this.decode(path,undefined,rush));}
    catch(e){
      if(e?.network)throw e;
      // 重取时断网: 还是按「解不了」报 (stale = 可能只是这份缓存坏了, 不算数), 让 read 接着试本机存着的 Opus
      try{return make(await this.decode(path,'reload'));}catch(n){throw n?.network&&!(n.status>=400&&n.status<500)?Object.assign(e instanceof Error?e:Error(String(e)),{stale:true}):n;}
    }
  }
  // 有压缩版就用压缩版 (AAC); 解不了换 Opus; 都不行才读原件 (线上没有原件, 只有开发机有)。
  // 断网、超时不算「解不了」: 直接报错等下次再取, 不去要别的格式
  async read(file,clip,spec,rush=false) {
    // 一条压缩版都解不了、WAV 又确实有: 后面直接读 WAV, 不再每条白试一遍
    // (只数本来有压缩版的; 清单里有一百多条本来就只有 WAV, 不能算进来, 不然会抢在 Opus 前面)
    const deaf=!this.sources.m4a&&!this.sources.opus&&this.sources.orig>2;
    if(clip.m4a&&spec&&!this.original&&!deaf){
      const cut=d=>cutRecording(this.context,d,clip,spec),gone=e=>e?.network&&!(e.status>=400&&e.status<500);
      if(!aac.no)try{const b=await this.checked(packed(file),cut,rush);this.sources.m4a++;aac.won();return b;}
      catch(e){if(gone(e))throw e;if(!this.sources.fallback++)console.warn('AAC 声音用不了, 改用 Opus:',file,e);var undecoded=!e?.network&&!e?.stale;}
      try{const b=await this.checked(spare(packed(file)),cut,rush);this.sources.opus++;if(undecoded)aac.lost();return b;}
      catch(e){if(gone(e))throw e;if(!this.sources.opus)console.warn('Opus 声音也用不了, 改读 WAV:',file,e);}
    }
    const b=await this.checked(file,d=>{if(Math.abs(d.duration-clip.frames/clip.rate)>.05)throw Error(file+': duration mismatch');return d;},rush);this.sources.wav++;if(clip.m4a&&spec)this.sources.orig++;return b;
  }
  async index() {
    if (!this.indexPromise) this.indexPromise=(async()=>{
      await aac.check();
      return this.meta=this.valid(await this.get('index.json','json','no-cache'));   // 清单每次都问服务器有没有变
    })().catch(e=>{this.indexPromise=null;throw e;});
    return this.indexPromise;
  }
  // 清单没取到一条声音都没有: 隔一会儿再要, 前后约 1 分钟
  async manifest() {
    for(let i=0;;i++)try{return await this.index();}catch(e){if(i>=8)throw e;await sleep(Math.min(8000,500*2**i));}
  }
  valid(data) {
    if(data.schema!==3 || !data.groups?.movement || !data.clips)throw Error('Invalid source audio index');
    return data;
  }
  // 要用的那组录音清单里没有 = 清单是旧的 (页面开着时换了新的): 绕过缓存重取, 最多 10 秒一次
  refresh() {
    if(now()-(this.refreshed??-1e9)<1e4)return;
    this.refreshed=now();this.get('index.json','json','reload').then(d=>{this.meta=this.valid(d);this.indexPromise=Promise.resolve(d);return this.keys&&this.prepare(this.keys,this.first,this.scope);}).catch(()=>{});   // 新清单里多出来的常驻录音也补上
  }
  // 常驻的录音 (脚步、门、本局的枪) 自己就可能顶到上限; 临时用的 (搜索声、拿东西的声音) 总留上限的 SPARE (16 MB), 不然刚载好就被挤掉、放不出来
  trim(keep) {
    if(this.bytes<=this.limit)return;
    let fixed=0;for(const file of this.pinned)fixed+=this.cache.get(file)?.bytes||0;
    const limit=Math.max(this.limit,fixed+this.limit*SPARE+this.credit);
    for(const [file,value] of this.cache){
      if(this.bytes<=limit)break;
      if(file===keep || this.pinned.has(file))continue;
      this.cache.delete(file);this.bytes-=value.bytes;
    }
  }
  touch(file) {
    const b=this.cache.get(file);
    if(b&&!this.pinned.has(file)){this.cache.delete(file);this.cache.set(file,b);}
    return b;
  }
  // rush: 急着要 (自己的枪开火声)。别人已经在慢慢取这一条时另外急取一份, 哪份先到都行
  async clip(file,rush=false) {
    if(this.cache.has(file))return this.touch(file);
    const was=this.loading.get(file);if(was&&(!rush||was.rush))return was;
    const bad=this.failed.get(file);if(!was&&bad&&now()-bad.at<(rush?Math.min(1500,250*2**bad.n):Math.min(15000,500*2**bad.n)))return null;
    const p=(async()=>{
      const meta=await this.index(), expected=meta.clips[file];
      if(!expected)throw Error('Unknown recording '+file);
      const buffer=await this.read(file,expected,meta.m4a,rush);if(this.cache.has(file))return this.touch(file);
      const entry={buffer,bytes:buffer.length*buffer.numberOfChannels*4};
      this.cache.set(file,entry);this.bytes+=entry.bytes;this.trim(file);this.errors.delete(file);this.failed.delete(file);return entry;
    })().catch(e=>{this.errors.set(file,String(e));this.failed.set(file,{at:now(),n:(this.failed.get(file)?.n||0)+1});return null;}).finally(()=>{if(this.loading.get(file)===p)this.loading.delete(file);});
    p.rush=rush;this.loading.set(file,p);return p;
  }
  ready(key) {
    const group=this.meta?.groups[key];
    return !!group&&Object.values(group.cues).every(v=>!v.length||this.cache.has(v[0]));
  }
  async load(key) {
    if(this.preparing.has(key))return this.preparing.get(key);
    const p=(async()=>{
      const meta=await this.index(),group=meta.groups[key];if(!group)return null;
      this.banks.set(key,group);
      const queue=[...new Set(Object.values(group.cues).map(v=>v[0]).filter(Boolean))];
      let next=0;
      await Promise.all(Array.from({length:3},async()=>{while(next<queue.length)await this.clip(queue[next++]);}));
      return {group};
    })().finally(()=>this.preparing.delete(key));
    this.preparing.set(key,p);return p;
  }
  // BEAR 玩家自己的嗓子另有一份清单 (tools/export_bear_voice.py): 用到才取, 并进主清单
  async side(meta) {
    const j=await this.get('voice-bear1.json','json','no-cache').catch(()=>null);
    for(const [k,g] of Object.entries(j?.groups||{}))meta.groups[k]??=g;for(const [f,c] of Object.entries(j?.clips||{}))meta.clips[f]??=c;
  }
  file(group,cue) { return this.meta?.groups[group]?.cues[cue]?.[0]; }
  // 常驻录音按要紧的先后一条条载 (以前按组的先后: 脚步、全部地图的门声排在枪前面, 网慢时枪声最后才到):
  // 自己的枪开火 → 替补 → 每把枪一条开火 → 脚步、受击、嗓子 → 自己换弹 → 别的开火录音 → 其余 → 门。first = [[组, cue]…]: 自己的枪, 载不到就一直试
  order(keys,first,scope) {
    const G=this.meta.groups,rank=[[],[],[],[],[],[],[],[]],own=new Set(first.map(([k])=>k.replace(/~$/,'')));
    const skip=new Set(),mounted=scope?.mounted||keys.includes('utes')||keys.includes('ags');
    const put=(r,k,c)=>{
      const f=G[k]?.cues[c]?.[0];if(!f)return;
      const location=r===7&&scope?.scoped&&mechanismGroup(c);
      if(location&&!scope[location])return; // 新增的非本图音频不计入可借用内存
      if(r===7&&scope?.['signal:'+c])rank[3].push(f);
      else if(location || (r===7&&scope?.['control:'+c]))rank[6].push(f);
      else if(r===7&&scope&&!scope.all&&unusedDoorCue(c,scope,mounted))skip.add(f);
      else rank[r].push(f);
    };
    for(const [k,c] of first)put(0,k,c);for(const [k,c] of this.keep)put(1,k,c);
    if(scope)for(const c in G.laby?.cues)if(scope['siren:'+c])put(3,'laby',c);
    for(const k of keys){const cues=G[k]?.cues||{},gun=!!cues.shot;for(const c in cues)put(gun?c==='shot'?2:c.startsWith('shot')?5:6:['movement','common'].includes(k)||k.startsWith('voice_')?3:k.endsWith('@')&&own.has(k.slice(0,-1))?4:k==='doors'?7:6,k,c);}
    // 原本上限只给没钉住的声音留 16 MiB。战斗中脚步、弹壳、枪声轮换会一直相互挤掉。
    // 只借回本局省下的解码内存, 不提高旧版的最坏上限。小内存机型多留些空间给贴图。
    const files=new Set(rank.flat()),rate=this.context.sampleRate;
    let freed=0;
    if(rate)for(const f of skip)if(!files.has(f)){
      const clip=this.meta.clips[f];
      if(clip?.rate&&clip.frames&&clip.channels)freed+=Math.floor(clip.frames*rate/clip.rate)*clip.channels*4;
    }
    const ram=globalThis.navigator?.deviceMemory||4;
    this.credit=Math.min(freed,this.limit*(ram<=3 ? .1875 : ram<=4 ? .375 : .625));
    return [...files];
  }
  prepare(keys,first=[],scope=null) { return this.job=this.fill(keys,first,++this.turn,scope); }
  async fill(keys,first,turn,scope) {
    const meta=await this.manifest();if(keys.includes('voice_bear1')&&!meta.groups.voice_bear1)await this.side(meta);if(turn!==this.turn)return this.job;
    const queue=[...new Set(keys.filter(Boolean))];this.keys=keys;this.first=first;for(const k of queue)if(meta.groups[k])this.banks.set(k,meta.groups[k]);
    this.scope=scope;
    const files=this.order(queue,first,scope);this.pinned=new Set(files);const urgent=new Set(first.map(([k,c])=>this.file(k,c)).filter(Boolean));void this.insist(urgent,turn);
    let next=0;await Promise.all(Array.from({length:LANES},async()=>{while(next<files.length&&turn===this.turn){const f=files[next++];await this.clip(f,urgent.has(f));}}));
    if(turn!==this.turn)return this.job;
    this.trim();return this;
  }
  // 自己的枪声没载到就每秒再试, 直到有了 / 换了名单 / 服务器上确实没有
  async insist(files,turn) {
    for(let i=0;i<600&&turn===this.turn;i++){const left=[...files].filter(f=>!this.cache.has(f)&&!/HTTP 4\d\d/.test(this.errors.get(f)||''));if(!left.length)return;await Promise.all(left.map(f=>this.clip(f,true)));await sleep(1000);}
  }
  // 先把下一次要播的那条载进来 (不常驻的声音用)
  warm(key,action) {
    const choices=this.meta?.groups[key]?.cues[action];if(!choices?.length)return;
    void this.clip(choices[(this.picks.get(key+':'+action)||0)%choices.length]);
  }
  // 载好了的里面随便挑一条 (要的那条取不到时的替补)。wanted: 先后顺序
  spare(key,wanted=[]) {
    const cues=this.meta?.groups[key]?.cues||{},ok=c=>cues[c]?.some(f=>this.cache.has(f));
    return wanted.find(ok)||Object.keys(cues).find(ok)||null;
  }
  // 只拿已经载好的, 不去取 (枪声替补用)
  loaded(key,action) {
    const list=this.meta?.groups[key]?.cues[action],n=list?list.findIndex(f=>this.cache.has(f)):-1;if(n<0)return null;
    const entry=this.touch(list[n]);return {buffer:entry.buffer,offset:0,duration:entry.buffer.duration,key,action,variant:n,file:list[n]};
  }
  cue(key,action,rush=false) {
    const choices=this.meta?.groups[key]?.cues[action];
    if(!choices?.length){if(!this.meta)void this.load(key);return null;}
    const id=key+':'+action,n=this.picks.get(id)||0;this.picks.set(id,n+1);
    const wanted=n%choices.length;
    const next=choices[(wanted+1)%choices.length];if(!this.touch(next))void this.clip(next);
    let variant=wanted,entry=this.touch(choices[wanted]);
    if(!entry){void this.clip(choices[wanted],rush);variant=choices.findIndex(f=>this.cache.has(f));entry=this.touch(choices[variant]);}
    if(!entry)return null;
    return {buffer:entry.buffer,offset:0,duration:entry.buffer.duration,key,action,variant,file:choices[variant]};
  }
  gun(def,action,room,far) {
    const key=def?.key||def?.id;if(!key)return null;
    const wanted=action||(far?(room?'shotFarRoom':'shotFar'):(room?'shotRoom':'shot'));
    return this.cue(key,wanted);
  }
  layers(def,room,distance=0,key=def?.key||def?.id,rush=false) {
    const group=this.meta?.groups[key];if(!group)return [];
    const values=group.settings?.blend?.Values||[5,40,60,100];
    const ramp=(a,b)=>b<=a?Number(distance>=b):Math.max(0,Math.min(1,(distance-a)/(b-a)));
    const near=ramp(values[0],values[1]),far=ramp(values[2],values[3]);
    const suffix=room?'Room':'';
    const out=[['shot'+suffix,1-near],['shotFar'+suffix,near*(1-far)],['shotDistant'+suffix,far]]
      .filter(([,gain])=>gain>0).map(([action,gain])=>({recording:this.cue(key,action,rush),gain})).filter(x=>x.recording);
    const sum=out.reduce((s,x)=>s+x.gain,0);if(sum>0&&sum<.999)for(const x of out)x.gain/=sum;   // 近声远声只到了一样: 用它撑满, 不然可能轻得听不见
    return out;
  }
}
