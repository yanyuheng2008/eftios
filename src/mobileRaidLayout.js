// 手机布局（战局背包 / 搜刮 / 摸尸）。PC 原版布局（pcRaidLayout.js）整块缩小后手机上一格只有 19–23 px，
// 这里按真实像素排版，手机默认「中等」：一格 30–38 px、按钮 36 px（用户：「按中等做吧 手机空间就那么点 还搞超大图标的话 压根看不到啥东西了」），
// 设置「背包界面大小」80–140% 整体缩放（--ui）。属于移动端适配的例外，素材、槽位图、标签、搜索控件和操作菜单仍用原版
// （Gear Panel 按高度整体缩放，容器槽位 = Slot Template 的 Slot Panel，菜单 = ItemContextMenu）。
// 搜刮 / 摸尸：放得下就三栏（装备 | 随身 | 容器或尸体，844×390 是三栏）；放不下（568×320）两栏，左栏「随身 / 装备」两个页签切换，
// 拖着物品停在页签上 0.3 s 也会切。只开背包：左装备右随身。功能全部是 kit.js 原有的，这里只管排版。
import {mountGear,mountSlotPanel,placeMenu,sourceVars,mover,LEFT} from './pcRaidLayout.js';
import {el} from './ui.js';

const GAP=6, PAD=6, BAR=8, GEAR_W=544, clamp=(v,a,b)=>Math.max(a,Math.min(b,v));

export function createMobileRaidLayout({char,raid,root,shell,content,gear,pack,remote,boxPane,selection,take,other,corpse,loadout,anchor,tabs=null,ui=()=>1}){
  root.classList.add('m-raid');shell.classList.add('m-raid-stage');
  const unvars=sourceVars(root,char,raid),move=mover();
  selection.classList.add('pc-raid-menu','m-raid-menu');move(selection,root);
  if(take)move(take,remote.pane.querySelector('.kit-bar'));
  const heading=remote.pane.querySelector('.kit-bar>.kit-label span'),headingText=heading?.textContent;heading?.replaceChildren('战利品');
  if(other)shell.classList.remove('show-gear');   // 搜刮时左栏默认是随身物品
  tabs?.mountMobile(char);
  let closed=false,raf=0,hoverTab=null,hoverTimer=0,tight=false;

  // 随身栏的几种排法（单位：格 + 固定像素 px）。tile = 容器图占几格。
  //   stack 一列到底；inline = 口袋和特殊装备栏同一行；split 分两列：左 胸挂 + 口袋，右 背包 + 安全箱（宽而矮的手机横屏用，一屏看全）
  function plans(tile,U){
    const {rigGrid:r,bpGrid:b,secure:q,pockets:p}=loadout,L=20*U+2,G=8*U,w=g=>tile+(g?.w||0),h=g=>Math.max(tile,g?.h||0);
    const wide=Math.max(w(r),w(b),w(q),p.w),A=Math.max(w(r),p.w,3),B=Math.max(w(b),w(q)),tall=(H,rows,labels)=>(H-labels*L-(labels-1)*G-6)/rows;
    return [
      {id:'inline',tile,cols:Math.max(wide,p.w+3),px:26,ch:H=>tall(H,h(r)+p.h+h(b)+h(q),4)},
      {id:'stack',tile,cols:wide,px:9,ch:H=>tall(H,h(r)+p.h+1+h(b)+h(q),5)},
      {id:'split',tile,cols:A+B,px:34,A,B,ch:H=>Math.min(tall(H,h(r)+p.h+1,3),tall(H,h(b)+h(q),2))},
    ];
  }
  // split 排法要两列各排各的（背包比胸挂 + 口袋矮时，安全箱紧跟着背包），所以把四段分进两个竖列；换回一列时拆掉
  function splitPack(on){
    const box=pack.body.querySelector('.kit-pack');if(!box)return;const cols=[...box.querySelectorAll(':scope>.m-col')];if(!!cols.length===on)return;
    if(!on){for(const col of cols)col.replaceWith(...col.children);return;}
    const parts=[...box.children],A=el('div','m-col'),B=el('div','m-col');A.append(...parts.slice(0,2));B.append(...parts.slice(2));box.append(A,B);
  }
  // 按内容分栏（用户在 iPad 上看：「左右空间比例太差了」）：先看随身栏怎么排、一格多大才能一屏放完，剩下的宽度正好给装备栏放大；
  // 两边都到顶了还有富余就对半分，不会全堆在一边。手机一格 30–38 px，平板按高度放大。
  // 量一次记住：刚塞完格子就读宽高会逼浏览器当场把整页排一遍，改完格子大小又要再排一遍（iPad 上开背包最久的一步，2026-12-22）。
  // 宽高只跟窗口和界面大小有关，窗口变了 / ResizeObserver 报了才重量
  let area=null;
  function measure(){const pad=getComputedStyle(pack.body);return area={W:content.clientWidth,H0:content.clientHeight,pad:(parseFloat(pad.paddingTop)||PAD)+(parseFloat(pad.paddingBottom)||PAD)};}
  function fit(keep=false){
    if(closed)return;
    const {W,H0,pad}=keep&&area?.W?area:measure();if(!W||!H0)return;
    const u=ui(),U=u*clamp(Math.min(W/1000,H0/700),1,1.25);   // U：标签、按钮、读数的大小，平板再大一点
    shell.style.setProperty('--ui',U);selection.style.setProperty('--ui',U);shell.style.setProperty('--page-ui',u*clamp(Math.min(W/860,H0/560),1,1.45));
    const H=H0-pad;   // 面板铺到屏幕底，内容让开系统安全边距
    const cap=Math.round(38*u*clamp(H/330,1,2.4)),cmin=Math.round(30*u),frame=PAD*2+BAR,gearH=clamp((H-12*U)/650,.25,1.6);
    const need=(pl,c)=>Math.ceil(pl.cols*c+pl.px)+frame,all=[...plans(2,U),...plans(1,U)],health=tabs?.active==='health';
    let plan,c,gk=gearH,cols,three=false,left=0,packW=0;
    if(other&&!health){
      const n=corpse?corpse.columns:other.w,rail=corpse?0:Math.round(38*U),otherMin=Math.round((corpse?210:260)*u),room=W-GAP*2;
      const otherW=(k,g)=>Math.ceil(Math.max(otherMin,n*k+frame+rail+(corpse?GAP:0),corpse?GEAR_W*g+frame:0));
      // 三栏：装备槽和格子同一比例（原版槽位 125 对两格 126），从大到小找第一个三栏都放得下的格子
      for(const tile of [2,1]){const pl=plans(tile,U)[1],top=Math.min(cap,Math.max(38*u,pl.ch(H)));
        for(let k=Math.floor(top);k>=cmin&&!three;k--){const g=Math.max(.36*u,Math.min(gearH,k/63)*.85);if(Math.ceil(GEAR_W*g)+frame+need(pl,k)+otherW(k,g)<=room){three=true;plan=pl;c=k;gk=g;}}
        if(three)break;}
      if(three){
        packW=need(plan,c);const best=Math.min(gearH,c/63*1.1),share=corpse?2:1,spare=room-packW-otherW(c,0);   // 还有富余：先放大装备槽
        gk=Math.max(gk,Math.min(best,corpse?(room-packW-frame*2)/2/GEAR_W:(spare-frame)/GEAR_W));
        left=Math.ceil(GEAR_W*gk)+frame;let rest=room-left-packW-otherW(c,gk);
        if(rest>0){const each=Math.floor(rest/(corpse||W<1000?share+1:3));left+=each;if(!corpse&&W>=1000)packW+=each;}
        cols=[left,packW,room-left-packW];
      }else{
        // 两栏：左边随身（和装备页签切换），右边对方
        for(const tile of [2,1]){plan=plans(tile,U)[1];c=Math.floor((W-GAP-frame*2-rail-plan.px-(corpse?GAP:0))/(plan.cols+n));if(c>=cmin)break;}
        tight=c<cmin;c=clamp(c,cmin,Math.min(cap,Math.round(38*u*Math.max(1,H/330))));packW=need(plan,c);left=packW;cols=[packW,W-packW-GAP];
      }
    }else{
      // 左栏最少要多宽：装备栏 = 填满高度的八成；健康页 = 人形 + 两边的部位卡片
      const body=(H-46*U)/768*290,least=health?Math.min(W*.6,body+2*113*U+30):GEAR_W*gearH*.8+frame,avail=W-GAP;let best=-1;
      for(const pl of all){
        const top=Math.floor(Math.min(cap,pl.ch(H),(Math.min(avail-least,pl.id==='split'?avail:avail*.56)-frame-pl.px)/pl.cols));
        for(let k=top;k>=31*u;k--){   // 格子小一点能让装备槽大一点：挑两边加起来最划算的
          const g=Math.min(gearH,(avail-need(pl,k)-frame)/GEAR_W),score=k/cap+(health?0:g/gearH)+(pl.tile===2?.2:0)-(pl.id==='split'?.06:0);
          if(score>best){best=score;plan=pl;c=k;}
        }
      }
      if(!plan){   // 一屏放不完（小手机）：格子用正常大小，上下滚动
        const room=avail-(health?Math.min(W*.54,least):GEAR_W*Math.min(gearH,.39*u)+frame);
        for(const pl of [all[0],all[1],all[4]]){plan=pl;c=Math.floor(Math.min(cap,(room-frame-pl.px)/pl.cols));if(c>=(pl.id==='inline'?36:30)*u)break;}
        c=Math.max(c,cmin);
      }
      packW=need(plan,c);
      const most=health?body+2*215*U+44:GEAR_W*gearH+frame,rest=avail-packW-most;if(rest>0)packW+=Math.floor(rest/2);   // 两边都到顶了：多出来的对半分
      left=avail-packW;gk=Math.min(gearH,(left-frame)/GEAR_W);cols=[left,packW];
    }
    if(three||!other||health)tight=false;
    splitPack(plan.id==='split');
    content.style.gridTemplateColumns=cols.map((v,i)=>i===cols.length-1?'minmax(0,1fr)':v+'px').join(' ');
    shell.classList.toggle('m-tight',tight);shell.classList.toggle('m-three',three);shell.classList.toggle('m-split',plan.id==='split');
    const lastW=three?cols[2]:W-packW-GAP,ownW=other&&!three&&!health?packW:left,tile=plan.tile;
    for(const [k,v] of [['--cell',c+'px'],['--tile',tile*c+'px'],['--tile-k',tile*c/125],['--gk',Math.max(.25,Math.min(gk,(ownW-frame)/GEAR_W))],['--ek',Math.max(.25,Math.min(three?gk:gearH,(lastW-frame)/GEAR_W))],
      ['--fs',Math.round(clamp(c*.28,9,17))+'px'],['--label',Math.round(20*U)+'px'],['--empty-size',tile*c+'px'],['--pack-w',Math.ceil(plan.cols*c+plan.px)+'px'],['--split',plan.A?Math.ceil(plan.A*c+9)+'px '+Math.ceil(plan.B*c+9)+'px':'none']])shell.style.setProperty(k,v);
    for(const p of [pack.pane,remote.pane,boxPane.pane])p.style.setProperty('--cell',c+'px');
    if(health)tabs.health.arrange();
    menu();
  }
  function draw(part){   // part: 分几帧开包时只收拾刚画好的那一栏 (kit.js), 不给 = 全部
    if(closed)return;
    const own=gear.body.querySelector('.kit-gear'),wrap=(host,cls)=>{const w=el('div','m-gear '+cls);host.replaceWith(w);w.append(host);};
    if(own&&(!part||part==='gear'))wrap(mountGear(char,own,LEFT+'/Gear Panel'),'own');if(part==='gear')return;
    const enemy=part!=='pack'&&corpse&&remote.body.querySelector(':scope>.kit-gear');
    if(enemy)wrap(mountGear(char,enemy,LEFT+'/Gear Panel Template'),'enemy');
    for(const pane of [part!=='rest'&&pack.body,part!=='pack'&&corpse&&remote.body].filter(Boolean))
      for(const t of pane.querySelectorAll('.kit-row>.kit-tile'))mountSlotPanel(char,t,t.closest('.kit-sect')?.dataset.sect);
    if(part==='pack')return;
    const filters=remote.body.querySelector(':scope>.kit-filters');if(filters)remote.pane.insertBefore(filters,remote.body);
    fit(true);
  }
  // 手机上菜单不跟画布缩放：真实像素、行高 36×界面大小（mobileRaid.css）；竖着放不下就排成两列，保证不用缩小
  function menu(){
    cancelAnimationFrame(raf);if(closed||selection.hidden)return;
    const pad=getComputedStyle(root),room=innerHeight-(parseFloat(pad.paddingTop)||0)-(parseFloat(pad.paddingBottom)||0)-8;
    selection.classList.remove('m-two-col');if(selection.offsetHeight>room)selection.classList.add('m-two-col');
    placeMenu(root,selection,anchor,1);
  }
  const follow=()=>{if(!selection.hidden){cancelAnimationFrame(raf);raf=requestAnimationFrame(menu);}};
  // 拖着物品停在「装备 / 随身」页签上 0.3 s 切换左栏，可以直接拖到另一页的槽位或格子里
  function dragHover(ev){
    const t=shell.classList.contains('dragging')?document.elementFromPoint(ev.clientX,ev.clientY)?.closest('.kit-header :is(.kit-toggle,.raid-tabs button)'):null;
    if(t===hoverTab)return;clearTimeout(hoverTimer);hoverTab=t;
    if(t?.dataset.cmd)hoverTimer=setTimeout(()=>{if(shell.classList.contains('dragging'))shell.classList.toggle('show-gear',t.dataset.cmd==='gear');},300);
  }
  shell.addEventListener('scroll',follow,true);window.addEventListener('pointermove',dragHover,true);
  fit();   // 趁里面还空着先把尺寸定下来：顶栏高度跟 --ui 走，定完再量一次才准
  measure();
  return {mode:'mobile',fit:()=>fit(),draw,menu,get scale(){return 1;},
    close(){
      closed=true;cancelAnimationFrame(raf);clearTimeout(hoverTimer);shell.removeEventListener('scroll',follow,true);window.removeEventListener('pointermove',dragHover,true);
      move.restore();unvars();heading?.replaceChildren(headingText||'');
      selection.classList.remove('pc-raid-menu','m-raid-menu','m-two-col');selection.style.cssText='';content.style.cssText='';
      for(const n of [gear.pane,pack.pane,remote.pane,remote.body,boxPane.pane])n.style.cssText='';
      root.classList.remove('m-raid');shell.classList.remove('m-raid-stage','m-tight','m-three','m-split');shell.style.cssText='';
    }};
}
