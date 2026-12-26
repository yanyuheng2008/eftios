// Terminal-only Unity Timeline content evaluator. This is NOT a duration timer:
// completion requires decoded content, every active output applied by its host,
// an actually rendered final pose, and successful source-audio transport.
// Unsupported source bindings are rejected before controls can be acquired.

const finite = v => Number.isFinite(v);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function parseTerminalCurve(buffer) {
  const view=new DataView(buffer);
  if(view.byteLength<8||view.getUint32(0,true)!==0x31564354)throw Error('Invalid Terminal curve container');
  const size=view.getUint32(4,true),offset=(8+size+3)&~3;
  if(offset>view.byteLength||(view.byteLength-offset)%4)throw Error('Truncated Terminal curve container');
  const metadata=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,8,size)));
  const floats=new Float32Array(buffer,offset);
  const slice=(at,n)=>{if(!Number.isInteger(at)||!Number.isInteger(n)||at<0||n<0||at+n>floats.length)throw Error('Terminal curve section out of bounds');return floats.subarray(at,at+n);};
  return {...metadata,typedStreamed:metadata.streamed.map(([at,n])=>slice(at,n*5)),streamed:[],
    dense:{...metadata.dense,values:slice(metadata.dense.offset,metadata.dense.width*metadata.dense.frames)},
    constant:slice(metadata.constant.offset,metadata.constant.count)};
}

export function sampleTerminalCurve(clip, time) {
  if (!clip || !finite(time) || !Number.isInteger(clip.width) || clip.width < 0) throw Error('Invalid Terminal curve');
  const out = new Float64Array(clip.width);
  let offset = 0;
  for(const keys of clip.typedStreamed||[]) {
    const count=keys.length/5;if(!count)throw Error('Empty Terminal streamed curve');
    let lo=0,hi=count;while(lo<hi){const mid=(lo+hi)>>>1;if(keys[mid*5]<=time+1e-7)lo=mid+1;else hi=mid;}
    const at=Math.max(0,lo-1)*5,t=keys[at],d=finite(t)&&Math.abs(t)<1e20?Math.max(0,time-t):0;
    out[offset++]=((keys[at+1]*d+keys[at+2])*d+keys[at+3])*d+keys[at+4];
  }
  for (const keys of clip.streamed) {
    if (!keys.length) throw Error('Empty Terminal streamed curve');
    let lo = 0, hi = keys.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (Number(keys[mid][0]) <= time + 1e-7) lo = mid + 1; else hi = mid; }
    const key = keys[Math.max(0, lo - 1)], t = Number(key[0]);
    const d = finite(t) && Math.abs(t) < 1e20 ? Math.max(0, time - t) : 0;
    out[offset++] = ((key[1] * d + key[2]) * d + key[3]) * d + key[4];
  }
  const dense = clip.dense;
  if (dense.width) {
    const f = clamp((time - dense.begin) * dense.rate, 0, dense.frames - 1), a = Math.floor(f), blend = f - a;
    for (let i = 0; i < dense.width; i++) out[offset++] = dense.values[a * dense.width + i] * (1 - blend) + dense.values[Math.min(a + 1, dense.frames - 1) * dense.width + i] * blend;
  }
  for (const v of clip.constant) out[offset++] = v;
  if (offset !== clip.width || out.some(v => !finite(v))) throw Error('Terminal curve data is incomplete');
  return out;
}

// Unity Timeline's serialized scalar mix curve (weighted keys require a
// separately verified evaluator; never silently approximate weighted easing).
export function terminalMix(curve, time) {
  const keys = curve.keys;
  if (!keys?.length) throw Error('Missing Terminal mix curve');
  if (keys.some(k => k[4] !== 0)) throw Error('Unsupported weighted Timeline mixing');
  if (time <= keys[0][0]) return keys[0][1];
  if (time >= keys.at(-1)[0]) return keys.at(-1)[1];
  let i = 1; while (keys[i][0] < time) i++;
  const a = keys[i - 1], b = keys[i], duration = b[0] - a[0], t = (time - a[0]) / duration;
  if (!finite(a[3]) || !finite(b[2])) return a[1];
  const t2 = t * t, t3 = t2 * t;
  return (2*t3 - 3*t2 + 1)*a[1] + (t3 - 2*t2 + t)*duration*a[3] + (-2*t3 + 3*t2)*b[1] + (t3 - t2)*duration*b[2];
}

export function terminalClipTime(row, time, native) {
  const end = row.start + row.duration;
  let local = (time - row.start) * row.timeScale + row.clipIn;
  let mode = 0;
  if (time < row.start) {
    if (time < row.start - Number(row.preTime)) return null;
    mode = row.preMode;
  } else if (time > end) {
    if (time > end + Number(row.postTime)) return null;
    mode = row.postMode;
  }
  if ((time < row.start || time > end) && mode === 0) return null;
  // ClipExtrapolation: None=0, Hold=1, Loop=2, PingPong=3, Continue=4.
  if (mode === 1) local = time < row.start ? row.clipIn : row.clipIn + row.duration * row.timeScale;
  else if (mode === 2 || mode === 3) {
    const span = row.duration * row.timeScale, p = ((local-row.clipIn) % (mode===3 ? span*2 : span) + (mode===3 ? span*2 : span)) % (mode===3 ? span*2 : span);
    local = row.clipIn + (mode === 3 && p > span ? span*2-p : p);
  } else if (mode !== 0 && mode !== 4) throw Error('Unknown Terminal extrapolation mode');
  const loop=row.playable?.loop===1||row.playable?.loop!==2&&(native.loop??native.sourceLoop);
  if (loop && native.stop > native.start) local = native.start + ((local-native.start) % (native.stop-native.start) + native.stop-native.start) % (native.stop-native.start);
  else local = clamp(local, native.start, native.stop);
  let weight = 1;
  const elapsed = time - row.start, remaining = end - time;
  const mixIn = row.blendIn >= 0 ? row.blendIn : row.easeIn;
  const mixOut = row.blendOut >= 0 ? row.blendOut : row.easeOut;
  if (mixIn > 0 && elapsed < mixIn) weight *= terminalMix(row.mixIn, clamp(elapsed / mixIn, 0, 1));
  if (mixOut > 0 && remaining < mixOut) weight *= terminalMix(row.mixOut, clamp(1 - remaining / mixOut, 0, 1));
  return {time: local, weight: clamp(weight, 0, 1)};
}

export const TERMINAL_TIMELINES = Object.freeze(['Final_trkv_1','Final_trkv_2','Final_trkv_evac_1','Final_trkv_evac_2','Final_trkv_evac_3','Final_trkv_evac_4']);

export class TerminalTimeline {
  constructor(manifest, host) {
    this.manifest = manifest;
    this.host = host;
    this.state = 'idle'; this.time = 0; this.sequence = 0; this.rendered = -1;
    this.signals = new Set(); this.transport = null; this.pending = null;
  }

  static validate(m) {
      if (m?.schema !== 1 || !TERMINAL_TIMELINES.includes(m.id) || m.playable !== true || m.blockers?.length || !m.source?.sha256) throw Error('Terminal cinematic source is not fully supported');
      if (!finite(m.duration) || m.duration <= 0 || !m.tracks?.length || !m.audio?.length) throw Error('Terminal cinematic content missing');
      if(m.durationContract?.mode){
        const stop=m.durationContract;
        if(stop.mode!=='BasedOnClips'||stop.directorWrapMode!==2||stop.duration!==m.duration||
           stop.audioEnd>m.duration||stop.completion!=='final-rendered-frame-and-source-audio-end'||
           m.missionCallbacksAuthorized===true&&stop.productionStopVerified!==true)
          throw Error('Unsupported Terminal source stop contract');
      }
      const signalIds=new Set();
      for(const signal of m.signals||[]){
        if(!finite(signal.time)||signal.time<0||signal.time>m.duration||signalIds.has(signal.id))
          throw Error('Invalid Terminal signal interval or duplicate source ID');
        signalIds.add(signal.id);
      }
      for (const track of m.tracks) for (const clip of track.clips) {
        const native = m.curves[clip.source];
        if (!native) throw Error('Missing actual animation clip: ' + clip.source);
        sampleTerminalCurve(native, native.start);
        sampleTerminalCurve(native, native.stop);
      }
  }

  async start() {
    if (this.state !== 'idle') return false;
    this.state = 'loading';
    try {
      const m = this.manifest;
      TerminalTimeline.validate(m);
      const prepared = await this.host.prepare(m);
      if (this.state !== 'loading') return false;
      if (!prepared?.complete || prepared.sourceSHA !== m.source.sha256) throw Error('Terminal scene/audio prepare did not close');
      this.transport = await this.host.startAudio(m.audio);
      if (this.state !== 'loading') { this.transport?.stop(); return false; }
      if (!this.transport?.started || typeof this.transport.position !== 'function' || typeof this.transport.finished !== 'function') throw Error('Real source audio transport unavailable');
      this.state = 'playing';
      if (this.paused) {
        if (this.transport.pause?.()!==true) throw Error('Terminal transport cannot pause');
      } else this.announceStart();
      return true;
    } catch (error) { return this.fail(error); }
  }

  announceStart(){
    if(this.announced)return;
    this.announced=true;
    this.host.onStarted?.(this.manifest.id);
  }

  setPaused(value){
    if(this.state!=='loading'&&this.state!=='playing')return false;
    if(!!value===!!this.paused)return true;
    this.paused=!!value;
    // A stale WebGL receipt delivered after resume does not count.
    this.pending=null;
    if(this.state==='loading')return true;
    try{
      if((value?this.transport.pause?.():this.transport.resume?.())!==true)
        throw Error('Terminal audio pause/resume unavailable');
      if(!value)this.announceStart();
      return true;
    }catch(error){return this.fail(error);}
  }

  // Called from the render loop. AudioContext position, not a metadata-only
  // countdown, is authoritative. A missing/stalled audio device stalls playback.
  update() {
    if (this.state !== 'playing' || this.paused) return null;
    try {
      const time = this.transport.position();
      if (!finite(time) || time < this.time - 1e-6) throw Error('Invalid Terminal audio clock');
      if (this.transport.failed?.()) throw Error('Terminal source audio playback failed');
      this.time = Math.min(time, this.manifest.duration);
      const outputs = [];
      for (const track of this.manifest.tracks) {
        const layers = [];
        for (const row of track.clips) {
          const native = this.manifest.curves[row.source], active = terminalClipTime(row, this.time, native);
          if (active && active.weight > 0) layers.push({source: row.source, values: sampleTerminalCurve(native, active.time), weight: active.weight, time: active.time, playable: row.playable});
        }
        outputs.push({track: track.id, bindings: track.bindings, layers});
      }
      const sequence = ++this.sequence;
      const applied = this.host.applyFrame({id: this.manifest.id, sequence, time: this.time, outputs});
      if (!applied?.complete || applied.tracks !== outputs.length) throw Error('Terminal animated outputs were not applied');
      for (const signal of this.manifest.signals || []) if (signal.time <= this.time && !this.signals.has(signal.id)) {
        if (this.host.signal(signal) !== true) throw Error('Unimplemented actual Terminal signal: ' + signal.id);
        this.signals.add(signal.id);
      }
      this.pending = {sequence, time: this.time};
      return this.pending;
    } catch (error) { this.fail(error); return null; }
  }

  // Host calls ONLY after its renderer rendered this exact applied frame. Tests
  // can exercise this handshake, but cannot turn a timer into game acceptance.
  frameRendered(sequence) {
    if (this.state !== 'playing' || this.paused || !this.pending || sequence !== this.pending.sequence || sequence <= this.rendered) return false;
    this.rendered = sequence;
    if (this.pending.time < this.manifest.duration || !this.transport.finished()) return false;
    try {
      if(this.signals.size!==(this.manifest.signals?.length||0))throw Error('Missing Terminal signal receipts');
      if((this.host.completeOutputs||this.manifest.activations?.length||this.manifest.shaker)&&this.host.completeOutputs?.()!==true)
        throw Error('Terminal activation post-playback state was not applied');
    } catch(error){return this.fail(error);}
    this.state = 'complete';
    this.transport.stop();
    this.host.onCompleted?.(this.manifest.id);
    return true;
  }

  fail(error) {
    if (this.state === 'disposed') return false;
    this.state = 'blocked'; this.transport?.stop(); this.host.onBlocked?.(String(error)); return false;
  }

  dispose() {
    if (this.state === 'disposed') return;
    if (this.state === 'playing') this.transport?.stop();
    this.state = 'disposed'; this.host.dispose?.(); this.pending = null;
  }
}
