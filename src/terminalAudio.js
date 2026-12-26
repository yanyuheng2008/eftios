// Original local cinematic audio only. No oscillator, generated soundtrack,
// timer-backed fake completion, or missing-track silence substitution.
export class TerminalAudio {
  constructor(context, destination=context.destination, route=null) {
    this.context=context;this.destination=destination;this.route=route;this.buffers=new Map();this.active=null;this.disposed=false;
  }
  async prepare(tracks) {
    for(const track of tracks) {
      if(this.buffers.has(track.url))continue;
      const response=await fetch(track.url);
      if(!response.ok)throw Error('Terminal source audio unavailable: '+track.url);
      const bytes=await response.arrayBuffer();
      if(track.sha256) {
        const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(v=>v.toString(16).padStart(2,'0')).join('');
        if(digest!==track.sha256)throw Error('Terminal source audio changed: '+track.url);
      }
      const buffer=await this.context.decodeAudioData(bytes);
      if(!buffer.length||!buffer.numberOfChannels||!Number.isFinite(buffer.duration))throw Error('Terminal source audio decode failed');
      this.buffers.set(track.url,buffer);
    }
    return !this.disposed;
  }
  start(tracks) {
    if(this.disposed||this.context.state!=='running'||!tracks.length)throw Error('Terminal real audio device is not running');
    this.active?.stop();
    const context=this.context,playing=new Set();
    let heldAt=0,anchor=0,paused=false,stopped=false,failed=false;
    const position=()=>paused||stopped?heldAt:heldAt+Math.max(0,context.currentTime-anchor);
    // Never suspend a shared AudioContext. Replace only this scene's
    // scheduled nodes and keep each original buffer and source clip in-point.
    const clear=()=>{
      for(const {source,gain,pan} of playing){
        source.onended=null;
        try{source.stop();}catch{}
        source.disconnect();gain.disconnect();pan.disconnect();
      }
      playing.clear();
    };
    const schedule=()=>{
      anchor=context.currentTime+.025;
      try {for(const track of tracks) {
        const buffer=this.buffers.get(track.url);
        if(!buffer)throw Error('Terminal source audio was not decoded');
        if(track.loop||track.timeScale!==1||track.spatialBlend!==0)throw Error('Unimplemented Terminal audio playback mode');
        const available=buffer.duration-track.clipIn,duration=Math.min(track.duration,available);
        if(!(duration>0)||![track.start,track.clipIn,duration].every(Number.isFinite)||track.start<0||track.clipIn<0)
          throw Error('Invalid source audio segment');
        const offset=Math.max(0,heldAt-track.start);
        if(offset>=duration)continue;
        const routing=this.route?this.route(track):{destination:this.destination,gain:1};
        if(!routing?.destination||!Number.isFinite(routing.gain))throw Error('Missing source audio routing: '+track.name);
        const source=context.createBufferSource(),gain=context.createGain(),pan=context.createStereoPanner();
        const row={source,gain,pan};playing.add(row);
        source.buffer=buffer;gain.gain.value=track.volume*routing.gain;pan.pan.value=track.pan;
        source.connect(gain);gain.connect(pan);pan.connect(routing.destination);
        source.onended=()=>{if(!playing.delete(row))return;source.disconnect();gain.disconnect();pan.disconnect();};
        source.start(anchor+Math.max(0,track.start-heldAt),track.clipIn+offset,duration-offset);
      }}catch(error){failed=true;clear();throw error;}
    };
    schedule();
    const transport={started:true,position,
      finished:()=>!stopped&&!paused&&!failed&&!playing.size,failed:()=>failed||context.state==='closed',
      pause(){if(stopped||paused)return false;heldAt=position();paused=true;clear();return true;},
      resume(){if(stopped||!paused)return false;schedule();paused=false;return true;},
      stop(){if(stopped)return;heldAt=position();stopped=true;clear();}};
    this.active=transport;return transport;
  }
  dispose(){this.disposed=true;this.active?.stop();this.buffers.clear();}
}
