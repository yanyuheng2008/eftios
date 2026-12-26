// The battle canvas owns the world. This layer is limited to story text,
// light cues and a waypoint in live play. Settings always stay above it.
const style=(node,css)=>node.style.cssText=css;
const set=(node,text)=>{if(node.textContent!==text)node.textContent=text;};
export class TerminalStoryView{
  constructor(doc){
    const node=(parent,tag,css)=>{
      const e=doc.createElement(tag);style(e,css);parent?.append(e);return e;
    };
    const root=this.root=node(null,'div','position:fixed;inset:0;z-index:12;pointer-events:none;color:#f0efe8;font-family:system-ui,sans-serif;letter-spacing:.05em;text-shadow:0 1px 4px #000');
    root.id='terminal-story';
    const film=this.film=node(root,'div','position:absolute;inset:0;background:linear-gradient(to bottom,#06090b 0 7%,#06090baa 7%,transparent 25% 68%,#06090bb8 86%,#06090b 93%)');
    this.tone=node(film,'div','position:absolute;inset:7% 0');
    this.fade=node(film,'div','position:absolute;inset:0;background:#050709');
    this.title=node(film,'div','position:absolute;left:6%;top:9%;font-size:clamp(12px,1.6vw,21px);color:#d7c39a;font-weight:650');
    this.caption=node(film,'div','position:absolute;bottom:10%;left:10%;right:10%;text-align:center;line-height:1.6;font-size:clamp(14px,2.2vw,25px);text-wrap:balance');
    this.bar=node(film,'div','position:absolute;bottom:6%;height:2px;background:#ceb586;left:6%;width:88%;transform-origin:left');
    this.pause=node(film,'button','position:absolute;right:5%;top:7%;pointer-events:auto;min-width:60px;min-height:44px;border:none;color:#e9dfcf;background:#1119;cursor:pointer;font-size:14px');
    this.pause.type='button';set(this.pause,'暂停');
    this.badge=node(root,'div','position:absolute;top:max(12%,env(safe-area-inset-top));left:50%;transform:translateX(-50%);background:#0c1216df;padding:.55em 1em;max-width:60%;text-align:center;white-space:pre-line;font-size:clamp(12px,1.4vw,17px);line-height:1.5');
    this.badge.hidden=true;
  }
  mount(raid,scene){
    const doc=this.root.ownerDocument;
    if(!this.root.isConnected)doc.body.append(this.root);
    this.pause.onclick=()=>{if(!raid.paused&&!raid.ended)raid.onSettings();};
    this.film.hidden=false;this.badge.hidden=true;
    this.fade.style.opacity='1';
    set(this.title,scene);set(this.caption,'');
  }
  draw({title,caption,tone,black,ratio}){
    set(this.title,title);set(this.caption,caption);
    this.tone.style.background=tone;
    this.fade.style.opacity=String(black);
    this.bar.style.transform='scaleX('+ratio+')';
    return this.root.isConnected&&!this.film.hidden&&this.caption.textContent===caption;
  }
  status(text,color){
    this.film.hidden=true;this.badge.hidden=!text;
    this.badge.style.borderLeft='3px solid '+color;
    set(this.badge,text);
  }
  dispose(){
    this.pause.onclick=null;
    this.root.remove();
  }
}
