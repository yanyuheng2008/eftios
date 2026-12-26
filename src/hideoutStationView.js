// 独立于大厅及战局，进入藏身处后才加载。设备、物资和维修都复用现有仓库实例。
import { AREA, areaLevel, hideoutState, vitals, fameBoost } from './hideout.js';
import { ITEMS } from './items.js';
import { SKILLS } from './progression.js';
import { itemIcon } from './itemicons.js';
import * as store from './hideoutStorage.js';
import * as use from './hideoutActivities.js';
import { rangePanel } from './hideoutRange.js';

export async function stations() {
  await store.loadStationRules();
  return create;
}
function create({p, root, scene, h, button, duration, now, act, save, render, toast}) {
  const rules=store.stationRules(), index={}, first={}, filters={};
  let activity=null, isClosed=false;
  if(use.onEnterBunker(p,now())) save();
  const row=(...nodes)=>{const r=h('div','ho-use-row');r.append(...nodes);return r;};
  const line=t=>h('p','ho-muted',t);
  const title=t=>h('h4','ho-h',t);
  const btn=(id,label,fn,off=false)=>{
    const b=button('ho-mini ho-use-act',label,fn,off);b.dataset.use=id;return b;
  };
  const thumb=(it,cls='')=>{
    const d=ITEMS[it.id], box=h('div','ho-use-icon '+cls);
    const name=d?.name||it.id;
    box.title=name;
    box.append(h('span','',d?.short||name));
    if(d)itemIcon(it,{isCurrent:()=>box.isConnected,priority:()=>true}).then(url=>{
      if(url&&box.isConnected){box.style.backgroundImage='url("'+url+'")';box.classList.add('has-icon');}
    });
    return box;
  };
  function confirm(b, message, callback) {
    // 确认只作用于这个仍在界面中的按钮；换架、切页、重新核价后均须重新确认。
    let armed=0;
    b.onclick=e=>{
      e.stopPropagation();
      if(!b.isConnected||b.getAttribute('aria-disabled')==='true')return;
      if(armed>performance.now()){armed=0;callback();return;}
      const prev=b.textContent;
      b.textContent=message;b.classList.add('armed');armed=performance.now()+5000;
      setTimeout(()=>{if(b.isConnected&&armed<=performance.now()){b.textContent=prev;b.classList.remove('armed');}},5100);
    };
    return b;
  }
  function catalog(host,ty,rows,action='放入') {
    const cap=h('div','ho-use-list'), field=h('input','ho-use-search'), panel=h('div','ho-use-picker');
    field.placeholder='按名称查找…';field.type='search';field.value=filters[ty]||'';
    field.setAttribute('aria-label','查找仓库物品');
    field.addEventListener('keydown',e=>{if(e.key!=='Escape')e.stopPropagation();});
    const page=()=>{
      const term=field.value.trim().toLowerCase();
      const list=term?rows.filter(r=>{
        const d=ITEMS[r.item.id];return [d.name,d.short,r.item.dogtag?.name].some(k=>k?.toLowerCase().includes(term));
      }):rows;
      const n=8, pos=first[ty]=Math.min(first[ty]||0,Math.max(0,Math.floor((list.length-1)/n)*n));
      const prev=btn('prev','‹',()=>{first[ty]=pos-n;page();},!pos);
      const next=btn('next','›',()=>{first[ty]=pos+n;page();},pos+n>=list.length);
      const counter=h('span','',list.length?String(pos+1)+'–'+Math.min(list.length,pos+n)+' / '+list.length:'0 / 0');
      cap.replaceChildren(prev,counter,next);panel.replaceChildren();
      for(const r of list.slice(pos,pos+n)){
        const it=r.item,d=ITEMS[it.id],tag=it.dogtag;
        const b=btn(r.repair?'repair':'put','',r.repair || (()=>act(store.putOnDisplay(p,ty,index[ty]||0,it),'已放入')),r.disabled);
        b.dataset.item=it.id;b.classList.add('ho-use-pick');b.title=d.name;
        const label=h('span','ho-use-label',d.short||d.name), path=(r.path||[]).map(x=>ITEMS[x.id]?.short).join(' / ');
        label.append(h('small','',tag?tag.name+' · Lv.'+tag.level:[r.where,path].filter(Boolean).join(' · ')));
        b.append(thumb(it),label,h('span','ho-use-verb',r.action||action));
        panel.append(b);
      }
      if(!list.length)panel.append(line(term?'没有匹配的物品':'仓库中没有可用的物品，或槽位已满。'));
    };
    field.oninput=()=>{filters[ty]=field.value;first[ty]=0;page();};
    const bar=row(h('b','',action==='维修'?'受损装备':'仓库'),field,cap);bar.classList.add('ho-use-filter');
    host.append(bar,panel);page();
  }
  function display(host,ty) {
    const n=store.pagesFor(p,ty), i=index[ty]=Math.min(n-1,index[ty]||0);
    if(!n)return;
    if(ty===AREA.WEAPON_RACK && scene?.bird)scene.focusArea(i?25:24);
    scene?.syncExhibits?.(ty,i);
    const take=it=>act(store.takeFromDisplay(p,ty,i,it),'已移回仓库');
    if(n>1){
      const tabs=row();
      for(let j=0;j<n;j++){
        const b=btn('page-'+j,ty===AREA.WEAPON_RACK?(j?'背面':'正面'):'装备架 '+(j+1),()=>{index[ty]=j;first[ty]=0;render();});
        b.classList.toggle('active',j===i);tabs.append(b);
      }
      host.append(tabs);
    }
    if(ty===AREA.FAME){
      const slots=store.fameSlots(p);
      host.append(line('展品可取回。狗牌提供战斗技能成长加成 +'+(100*fameBoost(p)).toFixed(2)+'%。'));
      for(const [k,label] of Object.entries(store.FAME_LABEL)){
        const group=slots.filter(v=>v.group===k), r=row();
        r.append(h('span','ho-use-group',label+' '+group.filter(v=>v.item).length+'/'+group.length));
        for(const {item,id} of group){
          const b=btn('take',item?'':'＋',()=>take(item),!item);
          b.dataset.slot=id;b.classList.add('ho-use-slot');
          if(item){b.append(thumb(item));b.setAttribute('aria-label','取回 '+ITEMS[item.id]?.name);}
          r.append(b);
        }
        host.append(r);
      }
    }else if(ty===AREA.GEAR_RACK){
      const stand=store.mannequin(p,i), slots=h('div','ho-use-stand');
      for(const [key,label] of Object.entries(store.STAND_LABEL)){
        const it=stand.slots[key], b=btn('take','',()=>take(it),!it);
        b.dataset.slot=key;b.append(h('span','',label));
        if(it)b.append(thumb(it));else b.append(h('span','','—'));
        slots.append(b);
      }
      host.append(slots);
      if(p.loadout){
        const swap=btn('swap','整套换装',()=>{},![...Object.values(stand.slots),...Object.values(p.loadout.slots)].some(Boolean));
        host.append(row(confirm(swap,'确认交换整套装备',()=>act(store.swapMannequin(p,i),'已交换装备')),line('口袋、安全箱与特殊槽不交换。')));
      }
    }else{
      const grid=store.stationGrid(p,ty,i);
      if(ty===AREA.CULTIST && ritual(host,grid))return;
      const board=h('div','ho-use-grid'), size=ty===AREA.CULTIST?34:40;
      board.style.cssText='--unit:'+size+'px;grid-template-columns:repeat('+grid.w+',1fr);grid-template-rows:repeat('+grid.h+',1fr);width:'+(grid.w*size)+'px;height:'+(grid.h*size)+'px';
      for(const e of grid.items){
        const [w,ht]=grid.dims(e), b=btn('take','',()=>take(e.item));
        b.style.gridArea=(e.y+1)+' / '+(e.x+1)+' / span '+ht+' / span '+w;
        if(e.rot){b.style.setProperty('--vertical-w',(size*ht-2)+'px');b.style.setProperty('--vertical-h',(size*w-2)+'px');}
        b.dataset.item=e.item.id;b.append(thumb(e.item,e.rot?'vertical':''));
        b.setAttribute('aria-label','取回 '+ITEMS[e.item.id]?.name);board.append(b);
      }
      host.append(row(board,line(grid.w+' × '+grid.h+' 格 · 已放 '+grid.items.length+' 件\n点击物品可取回')));
    }
    catalog(host,ty,store.candidates(p,ty,i),ty===AREA.CULTIST?'选入':'放入');
  }
  function ritual(host,grid) {
    const job=hideoutState(p).ritual.job;
    if(job){
      const wait=line(''), grab=btn('gifts','领取礼物',()=>act(use.collectRitual(p,now()),'仪式礼物已放入仓库'),!job.delivered);
      wait.dataset.useTimer='ritual';
      host.append(row(wait,grab));return true;
    }
    const quote=use.ritualQuote(p);
    const b=btn('offer','开始仪式',()=>{},!quote.ok);
    host.append(line('最多选 5 件。只接受未锁定、非堆叠且不装有其他物品的供品。确认后物品和已装配的部件都会消耗。'));
    const cost=quote.ok?'供品估值 ₽'+quote.value.toLocaleString('en-US')+' · '+duration(quote.seconds)+(quote.match?' · 特殊组合':' · 预计'):quote.error;
    host.append(row(line(cost),confirm(b,'确认消耗 '+grid.items.length+' 件',()=>act(use.startRitual(p,now()),'仪式已经开始'))));
    return false;
  }
  function repairs(host,ty) {
    const o=use.repairOptions(p,ty);if(!o)return;
    const block=h('details','ho-use-repair'), cap=h('summary','','使用'+(ty===AREA.LAVATORY?'防弹衣':'武器')+'维修套件 · '+o.rows.length+' 件受损');
    block.open=!!index['repair'+ty];block.ontoggle=()=>{index['repair'+ty]=block.open;};
    block.append(cap);host.append(block);
    const left=o.kits.map(k=>k.left.toFixed(0)+' / '+o.cfg.capacity);
    block.append(line('套件点数：'+(left.join('、')||'仓库中暂无')+'　效率加成：+'+(100*o.boost).toFixed(1)+'%'));
    if(o.rows.length)catalog(block,ty,o.rows.map(r=>({item:r.item,where:'恢复 '+Number(r.amount.toFixed(2))+' 耐久',
      action:'消耗 '+r.cost,disabled:!o.kits.some(k=>k.left>=r.cost),
      repair:()=>act(use.repairWithKit(p,ty,r.item,now()),'维修完成')})),'维修');
  }
  function startActivity(cls, init) {
    if(activity || isClosed)return;
    const screen=h('div','ho-activity '+cls);screen.setAttribute('role','dialog');screen.setAttribute('aria-modal','true');
    const stage=root.querySelector('.ho-stage');
    if(stage)stage.inert=true;
    root.classList.add('ho-training'); root.append(screen);
    let cleanup=null;
    const stop=(refresh=true)=>{
      if(!activity)return;
      activity=null;cleanup?.();screen.remove();root.classList.remove('ho-training');
      if(stage)stage.inert=false;
      if(refresh&&!isClosed)render();
    };
    activity=stop;
    const exit=btn('leave-activity','结束训练',()=>stop());exit.classList.add('ho-exit-activity');
    screen.append(exit);
    try{cleanup=init(screen,stop);}catch(err){stop();throw err;}
  }
  function gym(host) {
    const g=hideoutState(p).gym, status=use.gymStatus(p,now()), info=line('');
    info.dataset.useTimer='gym';
    const begin=btn('gym','开始训练',()=>{
      const r=use.startWorkout(p,now());if(!r.ok){toast(r.error);render();return;}
      startActivity('ho-workout',(screen,stop)=>workout(screen,stop,r.session));
    },!status.ok);
    host.append(title('力量与耐力'),row(info,begin));
    host.append(line('在收缩环进入绿色刻度时按下。训练消耗能量和水分，失误可能伤及手臂并结束训练。'));
    if(g.reps)host.append(line('上次成功 '+g.hits+' / '+g.reps+' 次'+(g.injury?' · 手臂受伤':'')));
  }
  function workout(screen,stop,session) {
    const header=h('div','ho-activity-head','健身房'), status=h('span','',''), result=h('b','','');
    const pad=btn('rep','',()=>{}), band=h('i','ho-band'), rim=h('i','ho-rim');
    pad.classList.add('ho-work-pad');pad.append(band,rim,status);pad.setAttribute('aria-label','健身动作');
    header.append(result);screen.append(header,pad);
    let frame=0, start=performance.now(), wait=0, input=false;
    const step=()=>{
      if(session.ended)return;
      const t=performance.now();
      if(t>=wait){
        const ring=use.workoutRing(session.index,(t-start)/1000);
        if(ring.expired)press(t);
        else {
          const radius=Math.max(.03,ring.radius);
          rim.style.transform='scale('+radius+')';rim.style.opacity=ring.waiting?'.35':'1';
          band.style.width=band.style.height=Math.max(2,100*(ring.center+ring.band))+'%';
          band.style.borderWidth=Math.max(2,pad.clientWidth*ring.band)+'px';
          pad.classList.toggle('hit',ring.hit);
          status.textContent=(session.index+1)+' / '+rules.gym.quickTimeEvents.length+(ring.waiting?' · 准备':'');
          input=!ring.waiting;
        }
      }
      if(!session.ended)frame=requestAnimationFrame(step);
    };
    const press=t=>{
      if(session.ended||t<wait)return;
      const index=session.index;
      const r=use.attemptRep(p,session,index,(t-start)/1000,now());
      if(!r.ok)return;
      input=false;save();
      result.textContent=r.hit?(SKILLS[r.skill]?.name||r.skill)+' +'+Number(r.points.toFixed(2)):'未命中';
      if(r.ended){
        status.textContent='成功 '+session.hits+' / '+session.index+' 次';band.hidden=rim.hidden=true;
        if(r.injury)result.textContent='手臂受伤 · 训练结束';
        screen.querySelector('.ho-exit-activity').textContent='返回';
      }else{wait=start=t+rules.gym.quickTimeEvents[index].endDelay*1000;}
    };
    pad.onpointerdown=e=>{e.preventDefault();if(input)press(performance.now());};
    const key=e=>{if(e.code==='Space'&&!e.repeat&&input){e.preventDefault();press(performance.now());}};
    addEventListener('keydown',key);frame=requestAnimationFrame(step);
    return ()=>{cancelAnimationFrame(frame);removeEventListener('keydown',key);use.endWorkout(p,session);};
  }
  function refresh() {
    const t=now(), state=hideoutState(p);
    for(const e of root.querySelectorAll('[data-use-timer]')){
      if(e.dataset.useTimer==='ritual'){
        const j=state.ritual.job;
        if(j)e.textContent=j.delivered?'礼物已送达':t<j.end?'仪式剩余 '+duration((j.end-t)/1000):'仪式结束，离开藏身处再回来领取。';
      }
      if(e.dataset.useTimer==='gym'){
        const v=vitals(p), status=use.gymStatus(p,t);
        e.textContent='能量 '+Math.floor(v.energy)+' · 水分 '+Math.floor(v.hydration)+(status.ok?'':' · '+status.error+(status.until?' '+duration((status.until-t)/1000):''));
        const b=e.parentNode.querySelector('[data-use=gym]');if(status.ok)b?.removeAttribute('aria-disabled');else b?.setAttribute('aria-disabled','true');
      }
    }
  }
  function current(host,ty) {
    if(!areaLevel(p,ty))return;
    if(store.pagesFor(p,ty))display(host,ty);
    if(ty===AREA.LAVATORY || ty===AREA.WORKBENCH)repairs(host,ty);
    if(ty===AREA.GYM)gym(host);
    if(ty===AREA.RANGE)rangePanel(host,{p,scene,line,title,row,h,btn,save,toast,startActivity});
  }
  return {current, refresh, hints:rules.sources,
    closeActivity(){if(!activity)return false;activity();return true;},
    destroy(){isClosed=true;activity?.(false);}};
}
