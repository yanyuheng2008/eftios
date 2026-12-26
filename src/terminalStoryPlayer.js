// Rendering player for the silent local storyboard. The native evaluator in
// terminalTimeline.js has its own distinct transport, assets and contract.
import {STORY_BANK,validStoryboard} from './terminalStoryBank.js';

const films=new WeakSet();
export const isStoryFilm=film=>films.has(film);
export class TerminalStoryFilm {
  constructor(){films.add(this);}
  validate(manifest,timeline){
    if(!validStoryboard(manifest,timeline))throw Error('码头本地分镜或动作顺序无效');
    return manifest;
  }
  sources(config){
    return Object.fromEntries(STORY_BANK.map(m=>[m.id,this.validate(m,config.timelines[m.index])]));
  }
}

export class TerminalStoryPlayer{
  constructor(manifest,host){
    this.manifest=manifest;
    this.host=host;
    this.state='idle';this.time=0;this.sequence=0;this.rendered=-1;this.seen=new Set();
  }
  start(){
    if(this.state!=='idle')return false;
    this.state='playing';
    if(!this.paused)this.announce();
    return this.state==='playing';
  }
  announce(){
    if(this.announced)return;
    this.announced=true;
    this.host.onStarted(this.manifest.id);
  }
  setPaused(v){
    this.paused=!!v;this.pending=null;this.at=null;
    if(!v&&this.state==='playing')this.announce();
  }
  update(){
    if(this.paused||this.state!=='playing')return null;
    try{
      const now=this.host.now(),m=this.manifest;
      if(!Number.isFinite(now)||this.at!=null&&now<this.at)throw Error('无效的场景时钟');
      // Never credit a hidden tab or an entire foreground stall. Allow
      // every shot to reach the WebGL renderer, including the last one.
      if(this.at!=null)this.time=Math.min(m.duration,this.time+Math.min(.25,(now-this.at)/1000));
      this.at=now;
      const t=this.time/m.duration*m.clips.length,index=Math.min(m.clips.length-1,Math.floor(t));
      const receipt={sequence:++this.sequence,id:m.id,time:this.time,index};
      if(!this.host.draw(m,receipt,t-index))throw Error('码头分镜绘制失败');
      return this.pending=Object.freeze(receipt);
    }catch(e){this.host.onBlocked(String(e));return null;}
  }
  frameRendered(n){
    const p=this.pending,m=this.manifest;
    if(this.state!=='playing'||this.paused||!p||n!==p.sequence||n<=this.rendered)return false;
    this.pending=null;
    if(!this.host.acknowledge(p)){this.host.onBlocked('码头画面未提交');return false;}
    this.rendered=n;this.seen.add(p.index);
    if(p.time<m.duration)return false;
    if(this.seen.size!==m.clips.length){this.host.onBlocked('码头分镜播放不完整');return false;}
    this.state='complete';
    this.host.onCompleted(m.id);
    return true;
  }
  dispose(){
    if(this.state==='disposed')return;
    this.state='disposed';this.pending=null;
    this.host.dispose?.();
  }
}
