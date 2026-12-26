// healthView.js - 战局「健康」页的左栏。PC：离线端 level44 InventoryScreen/Items Panel/LeftSide/Left Panel/Health Panel 原样挂载
// （剪影 + 骨骼 + 七个部位血条 + 状态图标 + 底部读数）；手机：同一份数据按真实像素排，卡片分列两边，人形在中间，受伤的部位标红。
// 药拖到部位上、或先点药再点部位 = 治这个部位（kit.js 认 data-heal-part）。数据只读 player，用药走 raid.useItem → meds.js。
import {mountPCUI,pcSpriteURL,setPCText} from './pcSourceUI.js';
import {treeAt,sourceDefaults,sourceText} from './pcCharacterUI.js';
import {PARTS,PART_NAMES} from './player.js';
import {bodyEffects,effectIcon,partColor,clock} from './healthModel.js';
import {skillName} from './quests.js';
import {el} from './ui.js';

const PANEL='Items Panel/LeftSide/Left Panel/Health Panel';
const NODE={head:'Head',thorax:'Chest',stomach:'Stomach',larm:'Left Arm',rarm:'Right Arm',lleg:'Left Leg',rleg:'Right Leg'};
const IMAGE={head:'HeadImage',thorax:'ChestImage',stomach:'StomachImage',larm:'LeftHandImage',rarm:'RightHandImage',lleg:'LeftLegImage',rleg:'RightLegImage'};
// 离线端这四项也是固定读数（人物存档 Temperature 36.6，血压写死）；本作没有对应玩法，照原版摆出来，悬停说明
const FIXED={Temperature:['36.6',null],Poisoning:['0','/100'],Radiation:['0','/100'],'Blood Pressure':['120/80',null]};
const FIXED_NAME={Temperature:'体温',Poisoning:'中毒',Radiation:'辐射','Blood Pressure':'血压'};
const text=(tag,cls,value)=>{const n=el(tag,cls);n.textContent=value;return n;};
const write=(node,value)=>{if(node&&node.textContent!==value)node.textContent=value;};

// 效果图标：同一批效果只更新时间，不重建节点（悬停提示不会闪）
function icons(host,list,size,tip,labels){
  const key=list.map(e=>e.key).join('|');
  if(host.dataset.key!==key){
    host.dataset.key=key;
    host.replaceChildren(...list.map(e=>{const b=el('span','hv-fx'+(e.good?' good':''));b.dataset.effect=e.key;b.setAttribute('role','img');
      const img=new Image(size,size);img.src=effectIcon(e.icon);img.alt='';img.draggable=false;b.append(img);
      if(labels)b.append(text('i','','')); tip.bind(b);return b;}));
  }
  list.forEach((e,i)=>{const b=host.children[i],left=e.left?clock(e.left):'';b.effect=e;b.setAttribute('aria-label',PART_NAMES[e.part]+' '+e.name+(left?' 剩 '+left:''));if(labels)write(b.lastChild,left);});
}
// 提示框：鼠标悬停显示，触屏点一下显示（再点别处或 4 秒后消失）
export function createTip(root){
  const box=el('div','hv-tip');box.hidden=true;box.setAttribute('role','tooltip');root.append(box);let at=null,timer=0,touch=false;
  const paint=()=>{const e=at?.effect;if(!e||!at.isConnected){hide();return;}
    write(box.children[0],e.name);write(box.children[1],e.text||'');box.children[1].hidden=!e.text;write(box.children[2],e.left?'剩余 '+clock(e.left):'');box.children[2].hidden=!e.left;};
  box.append(el('strong'),el('span'),el('em'));
  function show(node,byTouch){at=node;touch=byTouch;box.hidden=false;paint();if(box.hidden)return;clearTimeout(timer);if(byTouch)timer=setTimeout(hide,4000);
    const r=node.getBoundingClientRect(),w=box.offsetWidth,h=box.offsetHeight;box.style.left=Math.max(4,Math.min(innerWidth-w-4,r.left+r.width/2-w/2))+'px';box.style.top=(r.top-h-6>4?r.top-h-6:Math.min(innerHeight-h-4,r.bottom+6))+'px';}
  function hide(){at=null;box.hidden=true;clearTimeout(timer);}
  return {bind(node){node.addEventListener('pointerenter',e=>{if(e.pointerType==='mouse')show(node,false);});node.addEventListener('pointerleave',e=>{if(e.pointerType==='mouse')hide();});
    node.addEventListener('click',e=>{if(e.pointerType==='mouse'||e.detail===0&&!e.pointerType)return;if(at===node&&touch){hide();return;}show(node,true);});},
    paint(){if(at)paint();},hide,close(){hide();box.remove();}};
}

export function createHealthView({shown=()=>true,player,med,onPart,root}){
  const pane=el('section','kit-pane');pane.dataset.pane='health';pane.setAttribute('aria-label','健康');
  const message=el('span'), cancel=el('button','hv-cancel');cancel.type='button';cancel.textContent='取消';
  cancel.onclick=e=>{e.stopPropagation();med?.()?.cancel?.();paint();};
  const tip=createTip(root);let view=null,mode='',lit=null,parts={},readouts=null,status=null,stage=null;
  const press=(node,part)=>{node.dataset.healPart=part;node.setAttribute('role','button');node.tabIndex=0;node.addEventListener('click',e=>{if(!e.target.closest('.hv-fx'))onPart(part);});
    node.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();onPart(part);}});};

  // ---- PC 原版画布 ----
  function mountPC(char,w,h){
    mode='pc';stage=null;pane.replaceChildren();pane.classList.remove('m-health');parts={};
    view=mountPCUI(char,treeAt(char.roots.InventoryScreen,PANEL),pane,{box:{x:0,y:0,w,h},configure(n,p){
      sourceDefaults(n,char);const local=p.split('/').slice(1).join('/');
      if(!local)n.active=true;
      for(const q of PARTS){if(local===NODE[q])n.active=true;if(local===NODE[q]+'/Header/Text')sourceText(n,PART_NAMES[q]);}
      if(['Buff','BuffPane','Glow','StatusOkGlow'].includes(n.name)||local==='Legend'||n.name==='DamagePanel')n.active=false;   // 伤害记录和图例是整局的受伤明细，本作没有存
      if(n.name==='EffectsPanel')n.active=true;
    }});
    for(const q of PARTS){
      const h0=view.get(NODE[q]),bar=view.get(NODE[q]+'/ProgressBarImage'),fx=view.get(NODE[q]+'/EffectsPanel'),glow=view.get(NODE[q]+'/BackGlowImage'),img=view.get('Silhouette/PlayerBodyPartsPanel/'+IMAGE[q]);
      press(h0.el,q);h0.el.classList.add('hv-part');glow.el.classList.add('hv-glow');fx.el.classList.add('hv-icons');
      const work=el('i','hv-work');h0.el.append(work);
      const fill=bar.el.querySelector(':scope>.pc-graphic');fill.classList.add('hv-fill');fill.style.filter='';
      parts[q]={node:h0.el,fill,value:view.get(NODE[q]+'/ProgressBarImage/Value').text,broken:view.get(NODE[q]+'/ProgressBarImage/Broken').el,fx:fx.el,body:img?.el,work,size:24};
    }
    readouts={hp:v=>set('Overall Health',v),hyd:v=>set('Hydration',v),energy:v=>set('Energy',v)};
    for(const [k,[cur,max]] of Object.entries(FIXED)){setPCText(view.get('Parameters/'+k+'/Current'),cur);if(max)setPCText(view.get('Parameters/'+k+'/Max'),max);
      const n=view.get('Parameters/'+k)?.el;if(n){n.style.pointerEvents='auto';n.title=FIXED_NAME[k]+'：原版也是固定读数，本作没有对应玩法';}}
    pane.append(status=text('p','hv-hint hv-pc-hint',''));paint();
  }
  const set=(name,[v,max,low])=>{setPCText(view.get('Parameters/'+name+'/Current'),v);setPCText(view.get('Parameters/'+name+'/Max'),'/'+max);view.get('Parameters/'+name)?.el.classList.toggle('low',low);};

  // ---- 手机：卡片在人形两边（右手右脚在左边，和 PC 一样是面对面看）----
  function mountMobile(char){
    mode='mobile';view=null;parts={};pane.classList.add('m-health');
    const S=id=>'url("'+pcSpriteURL(char,id)+'")',field=el('div','hv-field'),figure=el('div','hv-figure');
    figure.style.setProperty('--hv-man',S('sharedassets44.assets_524'));figure.style.setProperty('--hv-bones',S('sharedassets44.assets_860'));
    // 部位图照原版 Silhouette 的 RectTransform 摆：剪影 512×768 左上角在 (−317, −19)，PlayerBodyPartsPanel 320×467 左上角在 (−135, 168)，都以同一个父节点的顶边中点为原点
    const body={},panel=treeAt(char.roots.InventoryScreen,PANEL+'/Silhouette/PlayerBodyPartsPanel');
    for(const q of PARTS){const n=panel.children.find(c=>c.name===IMAGE[q]),{pos:[x,y],size:[w,h]}=n.rect,i=body[q]=el('i','hv-limb'),url=S(n.comps.find(c=>c.type==='Image').sprite);
      Object.assign(i.style,{left:(182+x)/5.12+'%',top:(187+467-y-h)/7.68+'%',width:w/5.12+'%',height:h/7.68+'%',backgroundImage:url,webkitMaskImage:url,maskImage:url});i.dataset.limb=q;figure.append(i);}
    field.append(figure);
    for(const q of PARTS){
      const node=el('div','hv-card');press(node,q);
      const head=el('div','hv-head'),value=text('b','',''),bar=el('div','hv-bar'),fill=el('i','hv-fill'),broken=el('i','hv-broken'),fx=el('div','hv-icons'),work=el('i','hv-work');
      broken.style.backgroundImage=S('sharedassets44.assets_867');head.append(text('span','',PART_NAMES[q]),broken,value);bar.append(fill,work);node.append(head,bar,fx);field.append(node);
      parts[q]={node,fill,value,broken,fx,work,size:22,labels:true,body:body[q]};
    }
    const stats=el('div','hv-stats'),item=(cls,id,name)=>{const s=el('span','hv-stat '+cls),i=el('i');i.style.backgroundImage=S(id);s.setAttribute('role','img');s.append(i,el('b'),el('small'));stats.append(s);
      return ([v,max,low])=>{write(s.children[1],v);write(s.children[2],'/'+max);s.classList.toggle('low',low);s.setAttribute('aria-label',name+' '+v+' / '+max);};};
    readouts={hp:item('hv-hp','resources.assets_5068','生命'),hyd:item('hv-water','resources.assets_5670','水分'),energy:item('hv-power','resources.assets_4385','能量')};
    const lines=document.createElementNS('http://www.w3.org/2000/svg','svg');lines.setAttribute('class','hv-lines');figure.after(lines);
    stage={field,figure,lines};pane.replaceChildren(stats,field,status=text('p','hv-hint',''));paint();arrange();
  }
  // 卡片贴在对应部位旁边。坐标都在剪影的 512×768 里：[哪一边, 部位中心 x, y, 卡片想对齐的高度, 这一侧身体边缘 x]
  // 先按想要的高度放，挤在一起就往上下推开；矮屏上人形小，一侧的卡片统一靠身体最宽处对齐
  const SPOT={head:['R',338,122,112,384],larm:['R',428,300,300,468],lleg:['R',352,500,500,428],thorax:['L',318,212,190,170],rarm:['L',232,290,300,166],stomach:['L',318,325,410,170],rleg:['L',283,500,540,212]};
  function arrange(){
    if(mode!=='mobile'||!stage||!shown()||!stage.field.clientWidth)return;   // shown: 健康页没开着就不量 (量一次要排一遍版), 切过去时布局会叫
    const {field,figure,lines}=stage,W=field.clientWidth,H=field.clientHeight,ui=parseFloat(getComputedStyle(field).getPropertyValue('--ui'))||1,gap=10*ui;
    const s=Math.min(H/768,(W-2*(W<340*ui?96:118)*ui-gap*2-8)/302),x0=W/2-317*s,y0=(H-768*s)/2,wide=s>.6;   // 317 = 左右两边身体边缘的正中
    const w=Math.min(215*ui,Math.floor((W-302*s)/2-gap));
    Object.assign(figure.style,{left:x0+'px',top:y0+'px',width:512*s+'px',height:768*s+'px'});
    const put={};
    for(const side of ['L','R']){
      const list=PARTS.filter(q=>SPOT[q][0]===side).sort((a,b)=>SPOT[a][3]-SPOT[b][3]).map(q=>{const n=parts[q].node;n.style.width=w+'px';return {q,n,h:n.offsetHeight};}),m=5*ui;
      let y=0;for(const c of list){c.y=Math.max(y,y0+SPOT[c.q][3]*s-c.h/2);y=c.y+c.h+m;}
      y=H;for(const c of list.slice().reverse()){c.y=Math.max(0,Math.min(c.y,y-c.h));y=c.y-m;}
      for(const c of list){const edge=wide?SPOT[c.q][4]:side==='L'?166:468,x=side==='L'?x0+edge*s-gap-w:x0+edge*s+gap;c.x=Math.max(0,Math.min(W-w,x));c.n.style.left=c.x+'px';c.n.style.top=c.y+'px';put[c.q]=c;}
    }
    lines.replaceChildren(...PARTS.flatMap(q=>{const c=put[q],[side,px,py]=SPOT[q],x1=side==='L'?c.x+w:c.x,y1=c.y+Math.min(c.h/2,22*ui),x2=x0+px*s,y2=y0+py*s,l=document.createElementNS(lines.namespaceURI,'path'),d=document.createElementNS(lines.namespaceURI,'circle');
      l.setAttribute('d','M'+x1+' '+y1+'L'+x2+' '+y2);l.setAttribute('fill','none');for(const [k,v] of [['cx',x2],['cy',y2],['r',2.2*ui]])d.setAttribute(k,v);d.setAttribute('stroke','none');return [l,d];}));
  }

  function paint(){
    if(!readouts)return;const b=player.body,list=bodyEffects(player,skillName),m=med?.();
    for(const q of PARTS){
      const p=parts[q],hp=Math.max(0,b.hp[q]),max=b.max[q],r=max?hp/max:0,mine=list.filter(e=>e.part===q);
      p.fill.style.width=r*100+'%';p.fill.style.backgroundColor=partColor(r,mode==='pc');write(p.value,Math.ceil(hp)+'/'+max);p.broken.hidden=hp>0;
      p.node.classList.toggle('destroyed',hp<=0);p.node.dataset.hp=Math.ceil(hp);
      if(p.body){p.body.style.opacity=hp<=0?.85:Math.min(.8,(1-r)*1.1).toFixed(2);p.body.classList.toggle('hv-dead',hp<=0);}
      icons(p.fx,mine,p.size,tip,p.labels);
      const on=!!m&&m.t>0&&m.part===q;p.node.classList.toggle('treating',on);p.work.style.width=on?(1-m.t/m.total)*100+'%':'0';
      p.node.setAttribute('aria-label',PART_NAMES[q]+' '+Math.ceil(hp)+' / '+max+(mine.length?'，'+mine.map(e=>e.name).join('、'):''));
    }
    readouts.hp([String(Math.ceil(b.total())),Math.round(b.totalMax()),b.total()<130]);readouts.hyd([String(Math.round(player.hydration)),100,player.hydration<25]);readouts.energy([String(Math.round(player.energy)),100,player.energy<25]);
    const shape=list.map(e=>e.part+e.key).join();if(shape!==icons.shape){icons.shape=shape;arrange();}   // 图标多了卡片会变高
    const busy=!!m&&m.t>0;
    if(message.parentNode!==status)status.replaceChildren(message,cancel);
    cancel.hidden=!busy||!m.cancel;
    write(message,busy?(m.label||'治疗中')+' '+m.t.toFixed(1)+' 秒'+(m.part?' · '+PART_NAMES[m.part]:''):'把药拖到部位上，或先点药再点部位');status.classList.toggle('busy',busy);
    tip.paint();
  }
  // 拿着药时：能治的部位发亮，不能治的变暗。test(part) 返回能不能用；null = 没拿药
  function light(test){
    lit=test;for(const q of PARTS){const p=parts[q];if(!p)continue;const ok=test?!!test(q):null;p.node.classList.toggle('can-heal',ok===true);p.node.classList.toggle('no-heal',ok===false);}
  }
  return {pane,mountPC,mountMobile,arrange,paint,light,get mode(){return mode;},relight:()=>light(lit),close(){tip.close();pane.remove();}};
}
