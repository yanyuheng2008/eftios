// 战局 UI：只更新有变化的节点，渲染统计与模拟步长分离。
import { ITEMS } from './items.js';
import { settings, formatKey, MOBILE } from './settings.js';
import { layoutBattle } from './layout.js';
import { PARTS } from './player.js';
import { isTouch } from './input.js';
import { actionMenu } from './actionMenu.js';
import { itemIcon } from './itemicons.js';
import { GUN_SLOT_NAMES } from './itemSize.js';
import { RaidInfo, exitMarks } from './raidinfo.js';
import { Radar, planMarks, questPoints } from './planmap.js';
import { RaidMenu } from './raidmenu.js';
import { MedWheel } from './medwheel.js';
import { NadeWheel } from './nadewheel.js';
import { sightFrame } from './sightControls.js';
export { Input, isTouch } from './input.js';
const q=selector=>document.querySelector(selector);
const write=(el,value)=>{if(el.textContent!==value)el.textContent=value;};
// 只在变化看得出来 (1%) 时才写: 跑步时体力条每帧都在变, iPad Safari 重画带阴影滤镜的界面层会把旁边的小人闪成黑色 (用户 2026-12-22)
const meter=(el,ratio)=>{
  const scale='scaleX('+Math.max(0,Math.min(1,ratio)).toFixed(2)+')';
  if(el.style.transform!==scale)el.style.transform=scale;
};
const PERF_INTERVAL=100;
// 46221 StatsLooting / StatsSearching / StatsTreatment and their stat labels.
const xpLabels={
  '拾取物品':'掠夺经验 - 物品','发现物品':'掠夺经验 - 物品','搜索完成':'搜索经验 - 物品',
  '治疗':'治疗经验 - 治疗','进食':'治疗经验 - 消耗食品','补水':'治疗经验 - 消耗饮品',
  '补充能量和水分':'治疗经验 - 食品与饮品'
};
// 46221 resources.assets notification_exp. Decode once and reuse the UI mixer.
const xpSound=new URL('../assets/frontend/raid/hud/notification_exp.wav',import.meta.url);
let xpClip;
function experienceCue(feed,at){
  const audio=globalThis.sdc?.audio,ctx=audio?.ctx;
  const enabled=()=>ctx?.state==='running'&&ctx===audio.ctx&&audio.levels?.master&&audio.levels.interface&&audio.bus?.interface;
  if(!enabled())return;
  xpClip??=fetch(xpSound).then(r=>r.arrayBuffer()).then(data=>ctx.decodeAudioData(data))
    .catch(()=>{xpClip=null;return null;});
  xpClip.then(buffer=>{
    if(!buffer||!enabled()||!feed.childElementCount||performance.now()-at>600)return;
    audio.sourceVoice({buffer,offset:0,duration:buffer.duration,key:'notification_exp',file:xpSound.href},'interface',1);
  });
}
export class HUD {
  constructor(){
    this.el=q('#hud'); this.zone=q('#battle-zone'); this.mm=q('#minimap'); this.perf=q('#perf');
    this.msgT=0;this.feedItems=[];
    this.parts=PARTS.map(id=>({id,outline:q('[data-vital='+id+']')}));
    this.watch={};   // 自动隐藏：每块上次变化的时刻
    this.radar=new Radar(this.mm);new ResizeObserver(()=>this.radar.resize(this.mm.clientWidth)).observe(this.mm);
    this.slots=[...document.querySelectorAll('#ammo .weapon')].map(el=>({el,name:el.querySelector('.w'),state:el.querySelector('.state'),
      icon:el.querySelector('use'),pic:el.querySelector('img'),gun:null}));
    this.info=new RaidInfo(this.zone);this.menu=new RaidMenu(this.zone,q('#wmenu'),q('#wmenub'));this.wheel=new MedWheel(this.zone,q('#medb'));this.nades=new NadeWheel(this.zone,q('#nadeb'));
    this.resize=new ResizeObserver(()=>{
      layoutBattle(settings);
      // 视口宽度变化时立即换行，保留采样时钟和原始计数。
      if(this.lastStats)this.paintPerf();
    });
    this.resize.observe(this.zone);
    this.resetPerf();document.addEventListener('visibilitychange',()=>this.resetPerf());
  }
  updateBindings(){
    for(const el of this.zone.querySelectorAll('[data-binding]')){
      write(el,el.dataset.binding.split(' ').map(action=>formatKey(settings.keys[action])).join(' '));
    }
  }
  show(v){
    this.el.classList.toggle('show',v);this.resetPerf();this.menu.toggle(false);this.info.reset();this.wheel.close();this.nades.close();
    if(!v){
      this.feedItems=[];this.renderFeed();
      for(const row of this.xpFeed?.children||[])clearTimeout(row.expiry);
      this.xpFeed?.replaceChildren();
      this.xpLast=null;
    }
    this.vaultAt=this.vaultDue=null;
    this.message('',0);actionMenu.show(null);
    if(v)layoutBattle(settings);
  }
  // 搜索时 HUD 会隐藏，提示放在背包面板之外。每次日志增量独立显示、淡出。
  experience(label,points,count=1){
    if(!(points>0)||!this.el.classList.contains('show'))return;
    if(!this.xpFeed){
      const feed=this.xpFeed=document.createElement('div');
      feed.id='raid-xp';feed.setAttribute('role','status');
      document.body.append(feed);
    }
    const feed=this.xpFeed,repeat=[...feed.children].some(row=>row.dataset.action===label);
    if(feed.childElementCount>=3){
      clearTimeout(feed.lastChild.expiry);feed.lastChild.remove();
    }
    const row=document.createElement('div'),icon=document.createElement('img');
    Object.assign(row.dataset,{action:label,points,count});
    icon.src='./assets/frontend/raid/hud/notification-icon-alert-green.png';icon.alt='';
    row.append(icon,(xpLabels[label]||label)+' ('+points+')');
    row.setAttribute('aria-label',label+'，局内基础经验增加'+points);
    feed.prepend(row);
    // Several finds and their search-complete notification share one cue.
    const now=performance.now();
    if(!repeat&&(this.xpLast==null||now-this.xpLast>=900))experienceCue(feed,now);
    this.xpLast=now;
    row.expiry=setTimeout(()=>row.remove(),2600);
  }
  resetPerf(){
    this.perfStart=null;this.perfFrames=0;this.perfDue=0;this.lastStats=null;
    write(this.perf,settings.perf ? 'FPS —' : '');
  }
  sampleFrame(now,canvas,calls,triangles,cpu=0){
    if(!settings.perf || document.hidden)return;
    // 最近 5 秒里最慢的一帧 (看卡顿: 平均帧数看不出来)
    if(this.perfLast && now-this.perfLast<1000){ const ms=now-this.perfLast; if(!(this.worst>ms && now-this.worstAt<5000)){ this.worst=ms; this.worstAt=now; } } this.perfLast=now;
    if(this.perfStart===null || now<this.perfStart){
      this.perfStart=now;this.perfDue=now+PERF_INTERVAL;this.perfFrames=0;return;
    }
    this.perfFrames++;
    if(now<this.perfDue)return;
    const ms=(now-this.perfStart)/this.perfFrames;
    this.lastStats={ms,width:canvas.width,height:canvas.height,calls,triangles,cpu,worst:this.worst||0};
    this.paintPerf();
    // 下次截止时间基于原来的 100ms 网格，不在 60/90/120Hz 显示器上积累舍入误差。
    this.perfDue+=(1+Math.floor((now-this.perfDue)/PERF_INTERVAL))*PERF_INTERVAL;
    this.perfStart=now;this.perfFrames=0;
  }
  paintPerf(){
    const {ms,width,height,calls,triangles,cpu,worst}=this.lastStats;
    const line1=Math.round(1000/ms)+' FPS   '+ms.toFixed(1)+' ms';
    const join=this.zone.classList.contains('compact') ? '\n' : '   ';
    // 脚本 = 处理器这一帧花了几毫秒, 剩下的是显卡 / 等屏幕; 最慢 = 最近 5 秒最慢的一帧 (看卡顿)。不另起一行: 小屏上会压到下面的按钮
    const cost='脚本 '+cpu.toFixed(1), line2=this.zone.classList.contains('compact') ? width+'×'+height+' '+cost+join : '最慢 '+worst.toFixed(0)+'   '+cost+'   '+width+'×'+height+join;
    write(this.perf,line1+'\n'+line2+calls+' DC   '+(triangles/1000).toFixed(1)+'k △');
  }
  // 武器栏只写枪名和开火模式: 离线端战斗界面不显示余弹 (EFTBattleUIScreen 里没有这一项), 想知道只能检查弹匣 / 检查枪膛
  setWeapons(weapons,active){
    this.slots.forEach((slot,i)=>{
      const {el,name,state}=slot, w=weapons[i], selected=!!w && i===active;
      if(el.disabled!==!w)el.disabled=!w;
      el.classList.toggle('equipped',selected);
      write(name,w ? (w.def.short || w.def.name) : '');
      write(state,!w ? '' : w.missing ? '缺件' : selected && w.tube ? '切主枪' : !w.capacity ? '无弹匣' : selected && w.hasTube ? '切下挂' : '');
      this.setGunPicture(slot,w);
    });
    const w=weapons[active], mode=q('#fire-mode'), canSwitch=!!w?.canSwitch && !w.tube && !w.missing;
    if(mode.disabled===canSwitch){
      mode.disabled=!canSwitch;
      if(canSwitch)mode.title='切换开火模式';
      else mode.removeAttribute('title');
    }
    write(mode,w?.tube ? ITEMS[w.tube.id].short+(w.reloading?' · 装填中':w.tube.rounds?.length?' · 已装弹':' · 空膛') : w ? w.modeLabel : '空手');
    this.setReload(w);
  }
  // 换弹键: 发现故障以后先变成「检视武器」, 认出类型再变成「修复故障」(离线端是两个单独的键, 触屏并到这一个上; 顺序和规则不变)
  setReload(w){
    const b=q('#reloadb'),kind=!w?.malf || !w.malfSeen ? 'reload' : w.malfKnown ? 'checkchamber' : 'inspect';
    b.classList.toggle('active',w?.reloading>0);
    if(b.dataset.action===kind)return;
    const name={reload:'换弹',inspect:'检视武器',checkchamber:'修复故障'}[kind];
    b.dataset.action=kind;b.classList.toggle('malf',kind!=='reload');b.setAttribute('aria-label',name);write(b.querySelector('span'),name);
    b.querySelector('use').setAttribute('href',{reload:'#i-reload',inspect:'#i-inspect',checkchamber:'#i-wrench'}[kind]);
  }
  // 武器栏的图 = 这把枪现在的样子 (和背包格子同一张实物图)，换枪、换配件就重画；空枪位什么都不画。渲染不出来才退回通用剪影
  setGunPicture(slot,w){
    const key=w?.buildKey ?? null; if(slot.gun===key)return;
    const {el,pic,icon}=slot, same=!!w && slot.gun?.split('|')[0]===key.split('|')[0]; slot.gun=key;
    if(!same){pic.hidden=true;el.classList.remove('plain');}   // 只换了配件：旧图留到新图画好
    el.setAttribute('aria-label',GUN_SLOT_NAMES[this.slots.indexOf(slot)]+'：'+(w ? w.def.name : '空'));
    if(!w)return;
    itemIcon(w.item,{isCurrent:()=>slot.gun===key,priority:()=>true}).then(url=>{
      if(slot.gun!==key)return;
      if(url)pic.src=url;else icon.setAttribute('href',w.kind()==='pistol' ? '#i-pistol' : '#i-rifle');
      pic.hidden=!url;el.classList.toggle('plain',!url);
    });
  }
  // 近战键 (melee.js): 拿着刀时亮, 刀鞘空着时灰; 拿着刀时「射击模式」处写刀名
  setKnife(raid){
    const M=raid.melee,b=q('#knifeb'),d=M?.item&&ITEMS[M.item.id];if(b.disabled!==!d)b.disabled=!d;b.classList.toggle('active',!!M?.active);
    if(M?.active&&d)write(q('#fire-mode'),d.short||d.name);
    // 拿着刀: 开火键 = 砍, 开镜键 = 刺; 拿着手雷: 开火键 = 高抛, 开镜键 = 低抛。图标跟着换
    const on=!!M?.active,nade=!on&&!!raid.throws?.active,held=on?'knife':nade?'nade':'';if(raid.input)raid.input.knifeOut=on;
    if(nade){const c=raid.throws.chosen(),t=c&&ITEMS[c.item.id];write(q('#fire-mode'),t ? (t.short||t.name)+' ×'+c.count : '手雷');}
    if(this.heldKind===held)return;this.heldKind=held;
    for(const [id,icon,name] of on ? [['fire','slash','砍'],['leftfire','slash','左砍'],['aimb','stab','刺']] : nade ? [['fire','lob','高抛'],['leftfire','lob','左高抛'],['aimb','toss','低抛']] : [['fire','shot','开火'],['leftfire','shot','左开火'],['aimb','aim','开镜']]){
      const k=q('#'+id);k.classList.toggle('blade',on);k.classList.toggle('nade',nade);k.querySelector('use').setAttribute('href','#i-'+icon);k.setAttribute('aria-label',name);write(k.querySelector('span'),name.replace(/^左/,''));
    }
  }
  // 每帧: 药品 / 手雷的环形圈、倍率竖条跟着手指
  tools(raid){const p=raid.input.wheel;if(p){this.wheel.point(p.x,p.y);this.nades.point(p.x,p.y);}sightFrame(raid);}
  // 设置里三块各自的显示方式（文案照离线端「健康状况」「耐力和姿势」）：0 保持显示 / 1 自动隐藏（有变化才出现，4 秒不变就淡出）/ 2 保持隐藏。
  // 「纯净界面」打开时三块都不显示，不改各自的设置。返回 false = 不显示，调用方就不用更新了
  visible(key,mode,sign){
    const off=settings.clean || mode===2, w=this.watch[key]??={}, now=performance.now();
    if(w.sign!==sign){w.sign=sign;w.at=now;}
    const fade=!off && mode===1 && now-w.at>4000;
    if(w.off!==off){w.off=off;this.el.classList.toggle('hide-'+key,off);}
    if(w.fade!==fade){w.fade=fade;this.el.classList.toggle('fade-'+key,fade);}
    return !off;
  }
  setBody(p){
    const b=p.body;
    if(this.visible('health',settings.hudHealth??0,Math.ceil(b.total())+'|'+Object.keys(b.bleed)+Object.keys(b.fracture)+(b.inPain?.()?1:0)))this.paintBody(p,b);
    const pose=p.prone?'prone':p.crouch ? 'crouch' : p.sprint ? 'run' : 'stand';
    if(this.visible('stance',settings.hudStance??0,pose+Math.round(p.stamina/p.maxStamina*20)+(p.speedNow>.3?1:0)))this.paintStance(p,pose);
    q('#crouchb').classList.toggle('active',p.crouch);write(q('#crouchb span'),p.crouch?'起身':'下蹲');
    q('#proneb').classList.toggle('active',p.prone);write(q('#proneb span'),p.prone?'起身':'趴下');
    for(const [id,side] of [['leanleftb',-1],['leanrightb',1]]){const active=p.lean*side>.01,button=q('#'+id);button.classList.toggle('active',active);button.classList.toggle('dim',p.prone||!!p.poseTransition);write(button.querySelector('output'),active?Math.round(Math.abs(p.lean)*20)+'%':'');}
    q('#sprintb').classList.toggle('active',p.sprint);
    q('#jumpb').classList.toggle('active',!p.grounded || p.jumpT>=0);q('#jumpb').classList.toggle('dim',p.grounded && !p.crouch && !p.canJump());
  }
  // 左上角人形：各部位颜色、总血条、状态图标。具体数字、剩余时间和治疗在健康页（healthView.js）
  paintBody(p,b){
    for(const {id,outline} of this.parts){
      const value=Math.max(0,b.hp[id]), frac=value/b.max[id], bleed=b.bleed[id], broken=b.fracture[id];
      // 小图只按七区显示健康比例；异常图标不占用身体轮廓。
      const tint=!value ? '#81898b' : bleed || frac<.3 ? '#ff5147' : frac<.6 ? '#ff963e' : frac<.87 || broken ? '#f5d653' : '#65e578';
      if(outline.getAttribute('color')!==tint)outline.setAttribute('color',tint);
      const opacity=.08+Math.max(0,1-frac)*.78;
      if(outline.getAttribute('fill-opacity')!==opacity.toFixed(2))outline.setAttribute('fill-opacity',opacity.toFixed(2));
    }
    meter(q('.hp-line b'),b.total()/b.totalMax());
    q('[data-alert=bleed]').toggleAttribute('hidden',!Object.keys(b.bleed).length);
    q('[data-alert=fracture]').toggleAttribute('hidden',!Object.keys(b.fracture).length);
    q('[data-alert=water]').toggleAttribute('hidden',p.hydration>20);
    q('[data-alert=energy]').toggleAttribute('hidden',p.energy>20);
    // 离线端状态：疼痛 (骨折 / 损毁 / 中弹，止痛药压住)、手抖、止痛中、药剂增益、超重 (BaseOverweightLimits 起点)
    q('[data-alert=pain]')?.toggleAttribute('hidden',!b.inPain?.());
    q('[data-alert=tremor]')?.toggleAttribute('hidden',!b.tremor);
    q('[data-alert=painkiller]')?.toggleAttribute('hidden',!(b.analgesia>0));
    q('[data-alert=stim]')?.toggleAttribute('hidden',!p.buffs?.some(x=>!(x.delay>0)&&x.left>0));
    q('[data-alert=overweight]')?.toggleAttribute('hidden',!(p.load?.over>0));
    q('[data-alert=overweight]')?.classList.toggle('critical',p.load?.over>=1);
  }
  // 左下角：姿态人形、噪音、体力、能量
  paintStance(p,pose){
    const stance=q('#stance');
    if(stance.dataset.pose!==pose){
      stance.dataset.pose=pose;
      stance.setAttribute('aria-label',p.prone?'趴下':p.crouch ? '蹲姿' : p.sprint ? '冲刺' : '站立');
      const icon=stance.querySelector('.pose use');icon.setAttribute('href','#i-'+pose);
      icon.setAttribute('height',p.crouch ? 78 : p.sprint ? 84 : 104);
      icon.setAttribute('y',p.crouch ? 30 : p.sprint ? 24 : 4);
    }
    meter(q('#stance .stride b'),Math.min(1,p.speedNow/5));
    meter(q('#stance .endurance b'),p.stamina/p.maxStamina);
    meter(q('#stance .energy b'),p.energy/100);
  }
  updateRaid(raid,extract){
    const {player,searching,weapon,medT}=raid;
    this.setBody(player);this.setWeapons(raid.weapons,raid.melee?.active||raid.use?.active||raid.throws?.active?-1:raid.weaponIdx);this.setKnife(raid);
    q('#medb').classList.toggle('active',medT>0);this.wheel.update(raid);this.nades.update(raid);
    q('#hud').classList.toggle('ads',(raid.aimBlend||0)>.35);   // 开镜时隐藏屏幕中心的准星 (用户要求)，靠瞄具瞄准
    this.info.update(raid,player.body.dead ? null : extract);   // 离线端战斗界面: 换弹、治疗、搜索都没有进度条, 只有撤离有倒计时
    this.menu.update(raid);
    if(player.body.dead && this.menu.isOpen)this.menu.toggle(false);
    const target=!player.body.dead && !player.vault && !raid.doorActs?.busy && !searching && !(medT>0) && !(weapon?.reloading>0) && raid.nearestInteract();
    actionMenu.show(target||null);   // 交互菜单 (interactions.js 给选项)
    this.vaultDue=raid;   // 翻越提示放到下一帧 (tick), 不和这里的找交互目标挤在同一帧
  }
  message(t,dur=2.5){write(q('#msg'),t);this.msgT=dur;}
  // 面前能翻越 / 攀爬: 跳跃键换字并亮起来 (触屏); 键鼠在提示条的位置给一行字。
  // 完整判定很贵 (几十条射线, 还要模拟走回来), 提示不用那么勤: 没挪窝 (0.12 米 / 4° 以内) 就用上次的, 1 秒复查一次 (前面的门可能开了);
  // 挪了也至少隔 0.25 秒; 跑着 (3 米/秒以上) 和开着镜时不算。真正按跳跃时照旧当场判定 (player.tryVault)
  vaultHint(raid){
    const p=raid.player,b=q('#jumpb'),can=!p.body.dead && !raid.searching && !raid.doorActs?.busy && !p.vault && !(p.jumpT>=0),now=raid.t||0;
    let H=can ? this.vaultAt : null;const pose=(p.crouch?1:0)+(p.prone?2:0)+(p.poseTransition?4:0)+(p.grounded?8:0)+(p.free?16:0);
    const moved=!H || H.pose!==pose || Math.hypot(p.x-H.x,p.z-H.z)>.12 || Math.abs(p.y-H.y)>.12 || Math.abs(Math.atan2(Math.sin(p.yaw-H.yaw),Math.cos(p.yaw-H.yaw)))>.07;
    if(can && moved && (p.speedNow>3 || p.aim))H=null;
    else if(can && (!H || !(Math.abs(now-H.t)<(moved ? .25 : 1))))H={t:now,x:p.x,y:p.y,z:p.z,yaw:p.yaw,pose,kind:p.vaultTarget?.()?.kind||''};
    this.vaultAt=H;const t=H?.kind ? (H.kind==='vault' ? '翻越' : '攀爬') : '';
    if(b){b.classList.toggle('vault',!!t);write(b.querySelector('span'),t||'跳跃');if(b.getAttribute('aria-label')!==(t||'跳跃'))b.setAttribute('aria-label',t||'跳跃');}
    const h=q('#vault-hint');if(h){const s=t && !isTouch && q('#prompt').hidden;h.hidden=!s;if(s)write(h,t+' ['+formatKey(settings.keys.jump)+']');}
  }
  feed(t){this.feedItems.unshift({t,life:6});this.feedItems.length=Math.min(this.feedItems.length,3);this.renderFeed();}
  renderFeed(){q('#feed').replaceChildren(...this.feedItems.map(({t})=>{const d=document.createElement('div');d.textContent=t;return d;}));}
  tick(dt){
    if(this.vaultDue){const raid=this.vaultDue;this.vaultDue=null;this.vaultHint(raid);}
    if(this.msgT>0 && (this.msgT-=dt)<=0)write(q('#msg'),'');
    if(!this.info.showing&&!this.menu.isOpen)for(const f of this.feedItems)f.life-=dt;   // 名单、菜单开着时消息是藏着的，先不计时
    if(this.feedItems.at(-1)?.life<=0){this.feedItems.pop();this.renderFeed();}
  }
  // 雷达 (planmap.js Radar): 每帧叫一次, 平时只是把底图转一下; 撤离点、任务点、自己打的标记半秒查一次
  drawRadar(raid){
    if(!this.visible('map',settings.hudMap&&!settings.clean?0:2,'')||raid.inUI)return;
    if(MOBILE){const now=performance.now();if(now-(this.radarAt||0)<23)return;this.radarAt=now;}   // 手机上小地图最多 30 – 40 次 / 秒: 安卓上每次重画都要系统重新合成
    const r=this.radar;if(this.mapBase!==raid.map.base){this.mapBase=raid.map.base;this.mapName=raid.map.base.split('/').filter(Boolean).pop();}r.use(this.mapName);r.range=settings.radarRange;r.north=settings.radarNorth;
    if(!(Math.abs(raid.t-this.radarT)<.5)){this.radarT=raid.t;this.radarMarks={exits:exitMarks(raid.extracts),quests:questPoints(raid.quests),marks:planMarks(r.map).list};}
    const bots=this.radarBots||=[];bots.length=0;for(const b of raid.bots)if(b.alive&&b.visibleOnMap)bots.push(b);this.radarMarks.bots=bots;   // 每帧重填同一个数组
    r.update(raid.player,this.radarMarks);
  }
}
