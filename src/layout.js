// 所有位置都以安全区为基准。已有存档仍用全屏归一化中心点，切换设备时只钳制显示位置。
export const controls = {
  prompt:'搜索 / 交互', runlock:'解除自动跑', 'battle-settings':'战局设置',
  fire:'开火', leftfire:'左开火', aimb:'开镜', reloadb:'换弹', crouchb:'下蹲', proneb:'趴下', leanleftb:'左探头', leanrightb:'右探头', jumpb:'跳跃', sprintb:'冲刺',
  invb:'背包', mapb:'地图', medb:'医疗', knifeb:'近战', nadeb:'手雷', scopeb:'倍镜', breathb:'屏息', tacb:'手电', nvgb:'夜视', eyeb:'自由查看', wmenub:'菜单', stick:'移动摇杆', minimap:'雷达', ammo:'武器栏', bodyp:'身体状态', stance:'姿态'
};
const clamp = (v,a,b) => Math.max(a, Math.min(v,b));
// 折叠屏窄窗下横屏的一行排不下武器栏和右手键。保留原操作组和准星位置，
// 把手电等放到背包下一行，底部改两排。只生成默认位置，不回写玩家的手动布局。
function narrowBoxes(w,h,size,radar) {
  const b={}, edge=Math.min(10,w*.02), key=Math.min(w/8.7,h/12,clamp(w*.117*size/100,34,52)), gap=key*.12;
  const at=(id,x,y,width=key,height=width)=>{b[id]={x,y,width,height};};
  const right=w-edge-key/2, pitch=key+gap, bottom=h-edge;
  const body=key*2.42, radarLeft=edge+body*.68+gap, mapSize=Math.min(body*radar/100,w-edge-3*pitch-radarLeft);
  at('bodyp',edge+body*.34,edge+body/2,body*.68,body);
  at('minimap',radarLeft+mapSize/2,edge+mapSize/2,mapSize);
  at('battle-settings',w-edge-21,edge+21,42);
  for(const [i,id] of ['invb','mapb','wmenub','tacb','nvgb','eyeb'].entries())
    at(id,right-i%3*pitch,edge+49+key/2+Math.floor(i/3)*pitch);
  const leanY=Math.min(h*.407,h/2-.71*key);
  at('leftfire',edge+.62*key,leanY,1.24*key);
  at('leanleftb',edge+1.86*key,leanY);
  at('leanrightb',edge+1.86*key+pitch,leanY);
  at('aimb',right,leanY);
  at('scopeb',right-pitch,leanY);
  at('prompt',w/2,h/2+48,Math.min(168,w*.49),48);
  const joy=1.78*key, jx=edge+joy/2, jy=bottom-2.58*key;
  at('stick',jx,jy,joy);
  at('runlock',jx,jy-joy/2-39,44);
  at('sprintb',edge+joy+gap+key/2,jy);
  at('breathb',b.sprintb.x+pitch,jy);
  at('medb',b.breathb.x+pitch,jy);
  at('jumpb',right,jy);
  at('fire',right-key*1.35,jy,key*1.42);
  at('nadeb',right,jy-pitch);
  at('stance',edge+key*.5,bottom-key*.735,key,key*1.47);
  for(const [i,id] of ['crouchb','proneb','reloadb','knifeb'].entries())at(id,right-i*pitch,bottom-key*.5);
  const left=edge+pitch, end=b.knifeb.x-key*.5-gap;
  at('ammo',(left+end)/2,bottom-key*.58,end-left,1.16*key);
  return b;
}
// radar = 雷达大小 (设置, 百分比)
// 姿势和体力条: 触屏和键鼠都照离线端放左下角 (用户 2026-12-22 定的), 摇杆往右让出位置; 不喜欢可以在布局编辑器里挪
export function boxes(w, h, size, touch = true, radar = 100) {
  if(w<500 && h>=375)return narrowBoxes(w,h,size,radar);
  // 右拇指区域上方给设置和背包留两行；超窄屏先限制放大倍率，再挤压交战视野。
  const edge = Math.min(14,Math.max(6,h*.022));
  // 开镜键上缘距底边 3.92 格；为齿轮行、最大工具键和 7px 留白预留空间。
  const maxRight=(h-2*edge-49-56-7)/3.92;
  const u = Math.min(clamp(h*.135,48,70)*size/100, maxRight, w/11.4);
  const key = Math.max(40,u), aux = clamp(key*.86,40,56);
  const joy=Math.min(key*1.95,h*.285,w*.15,150);
  const stanceW=clamp(Math.min(w*.078,h*.145),42,78), stanceH=stanceW*1.47;
  const jx=Math.max(edge+stanceW+7+joy/2,Math.min(w*.176,218)), jy=h-Math.max(h*.224,joy*.65+edge);
  // 武器栏三格 (吊索 / 背部 / 枪套): 屏幕够宽就放宽, 左边留出医疗键、不碰摇杆
  const cx0=w*.51; let belt=Math.max(Math.min(w*.283,Math.max(194,key*4.3),304),Math.min(w*.31,key*5.4,380,2*(cx0-key-14-(jx+joy/2)))), cx=cx0;
  // 近战键常驻在武器栏右端和换弹键之间 (手游习惯: 刀跟着武器栏走, 右拇指够得到), 位置不够就从武器栏右边让出来
  const proneX=w-edge-Math.max(key*1.9,w*.133);
  const reloadX=Math.min(w-edge-Math.max(key*2.82,w*.203),proneX-key*.93-3), blade=Math.max(40,Math.min(key*.92,reloadX-key*.5-cx-belt/2-14)), over=cx+belt/2+7+blade+7-(reloadX-key*.5);
  if(over>0){belt-=over;cx-=over/2;}
  const barH=clamp(key*.95,44,64), barY=h-edge-barH/2;
  const result={};
  const at=(id,x,y,width,height=width)=>{result[id]={x,y,width,height};};
  const bh=clamp(h*.246,70,127), bw=bh*.68;
  at('bodyp',edge+bw/2,edge+bh/2,bw,bh);
  at('stance',edge+stanceW/2,h-edge-stanceH/2,stanceW,stanceH);
  const secondary=key*1.29;
  at('leftfire',edge+secondary*.5,Math.max(edge+bh+secondary/2+5,h*.438),secondary);
  // 雷达: 左上角人形右边; 再大也不碰下面的左开火和探头键, 不过屏幕中线
  // Keep the lock target directly above the stick, including in Input.offerLock.
  const lockY=Math.max(26,jy-joy/2-39), tilt=key*.86;
  const leanY=Math.min(result.leftfire.y,lockY-22-tilt/2-4);
  const left=edge+bw+9, m=Math.max(40,Math.min(clamp(h*.235,76,150)*radar/100,result.leftfire.y-secondary/2-edge-5,leanY-tilt/2-edge-4,w/2-left-70));
  at('minimap',left+m/2,edge+m/2,m);
  at('stick',jx,jy,joy);
  at('sprintb',jx+joy*.5+key*.5+5,jy-joy*.61,key*.97);
  at('ammo',cx,barY,belt,barH);
  at('medb',cx-belt/2-key*.5-7,h-edge-key*.5,key);
  at('knifeb',reloadX-key*.5-7-blade/2,h-edge-key*.61,blade);
  at('nadeb',result.knifeb.x,result.knifeb.y-blade-8,blade);   // 手雷键: 近战键正上方 (胸挂和口袋里没有手雷时不显示, nadewheel.js)
  at('mapb',w-edge-aux*1.5-7,edge+49+aux/2,aux);
  at('invb',w-edge-aux*.5,edge+49+aux/2,aux);
  at('wmenub',w-edge-aux*2.5-14,edge+49+aux/2,aux);   // 三条杠: 地图左边, 面板往下展开
  const fireY=Math.min(h-edge-key*1.94,h*.785);
  at('aimb',w-edge-key*.61,Math.min(h-edge-key*3.35,h*.632),key*1.08);
  // 倍镜键: 开镜键左边, 开着镜右拇指往左一挪就到; 不碰下面的开火键 (枪上没有能调的镜子时不显示, sightControls.js)
  const zoomKey=clamp(key*.88,42,60);at('scopeb',result.aimb.x-result.aimb.width/2-8-zoomKey/2,Math.min(result.aimb.y,fireY-key*.775-6-zoomKey/2),zoomKey);
  // 装备键 (equipTouch.js, 身上没有就不显示): 手电 / 激光和夜视并排在开镜键正上方, 够不着误触, 拇指往上一挪就到; 屏息在冲刺键右边 (开着镜才出来, 这时左手不用跑)
  const gear=clamp(key*.88,42,60), gearY=Math.min(result.aimb.y-result.aimb.height/2,result.scopeb.y-zoomKey/2)-9-gear/2, tight=gearY-gear/2<result.invb.y+aux/2+6;   // 矮屏手机上面没空: 改排在倍镜键左边
  if(tight)for(const [i,id] of ['tacb','nvgb'].entries())at(id,result.scopeb.x-zoomKey/2-8-gear/2-i*(gear+8),result.scopeb.y,gear);else{at('tacb',w-edge-gear/2,gearY,gear);at('nvgb',w-edge-gear*1.5-8,gearY,gear);}
  // 小眼睛 (freelook.js): 按住拖着转头, 往右也要有地方拖, 所以不贴右边缘 (转满 40° 约 155 像素)。平板放在手电 / 夜视那一排的左边, 矮屏手机放在最上面一排、三条杠左边
  if(tight)at('eyeb',result.wmenub.x-aux/2-9-gear/2,result.wmenub.y,gear);else at('eyeb',w-edge-gear*2.5-16,gearY,gear);
  at('breathb',result.sprintb.x+key*.97/2+9+key*.48,result.sprintb.y,key*.96);
  at('fire',w-edge-Math.max(key*1.88,w*.123),fireY,key*1.55);
  at('reloadb',reloadX,h-edge-key*.61,key);
  at('crouchb',w-edge-Math.max(key*.91,w*.063),h-edge-key*.54,key);
  // 跳跃在右列开镜和下蹲之间、开火键右侧 (667×375 起与开火键仍留 9px)
  at('jumpb',w-edge-key*.5,h-edge-key*1.95,clamp(key*.86,44,60));
  at('proneb',proneX,h-edge-key*.54,key*.86);
  // 左右探头并排放在左开火键右边: 原来悬在准星右边, 挡视线
  const tx=edge+secondary+8+tilt/2;
  at('leanleftb',tx,leanY,tilt);at('leanrightb',tx+tilt+7,leanY,tilt);
  // 折叠屏转横后，交互热区收至冲刺键右侧，仍然对准屏幕中心。
  const promptW=w<568?clamp(w-2*(result.sprintb.x+result.sprintb.width/2+4),112,168):168;
  at('prompt',w/2,h/2+48,promptW,48);
  const breath=result.breathb;
  if (breath.x+breath.width/2+3>result.prompt.x-84 && breath.y-breath.height/2<result.prompt.y+27)
    breath.y=Math.min(breath.y,result.prompt.y-28-breath.height/2);
  // Narrow landscape: the search region used to swallow the left half of the grenade.
  // Leave it under the crosshair; move only the default grenade into the gap before fire.
  const nade=result.nadeb, prompt=result.prompt;
  if (Math.abs(nade.y-prompt.y)<(nade.height+prompt.height)/2 &&
      nade.x-blade/2<prompt.x+prompt.width/2) {
    const want=prompt.x+prompt.width/2+blade/2+3;
    if (want+blade/2<=result.fire.x-result.fire.width/2) nade.x=want;
  }
  at('battle-settings',w-edge-21,edge+21,42);
  at('runlock',jx,lockY,44);
  return result;
}
// 不改旧布局。交互行默认相对全屏准星，解锁按钮默认跟随已移动和缩放的摇杆。
export function touchBoxes(area,prefs) {
  const rects=boxes(area.width,area.height,prefs.size,true,prefs.radarSize);
  rects.prompt.x=innerWidth/2-area.left;
  rects.prompt.y=innerHeight/2-area.top+48;
  const stick=sized(rects.stick,area,prefs.layoutScale?.stick), xy=prefs.layout?.stick;
  const x=xy ? xy[0]*innerWidth-area.left : stick.x, y=xy ? xy[1]*innerHeight-area.top : stick.y;
  rects.runlock.x=clamp(x,stick.width/2,area.width-stick.width/2);
  rects.runlock.y=Math.max(26,clamp(y,stick.height/2,area.height-stick.height/2)-stick.height/2-39);
  return rects;
}
export function placeControl(el, box, area, xy) {
  const {width,height} = box;
  const x = clamp(xy ? xy[0]*innerWidth-area.left : box.x,width/2,area.width-width/2);
  const y = clamp(xy ? xy[1]*innerHeight-area.top : box.y,height/2,area.height-height/2);
  const px = n => Math.round(n)+'px';
  Object.assign(el.style,{left:px(x-width/2), top:px(y-height/2), width:px(width), height:px(height)});
  el.style.setProperty('--unit',px(Math.min(width,height)));
  return [(area.left+x)/innerWidth,(area.top+y)/innerHeight];
}
// 布局编辑器里单独调过大小的 (百分比, 乘在「按键大小」上面), 中心不动; 再大也不超出屏幕
export const SCALE = [50, 200];
// 按键统一值只影响操作键和摇杆；雷达/血量/姿态/武器栏仍跟随原 HUD 设置。
// 单独设置优先于统一值，0 = 全透明但触控区域不变；隐藏仍是另一项设置。
export const OPACITY = [0, 100];
const READOUTS = new Set(['minimap', 'ammo', 'bodyp', 'stance']);
export function opacityOf(prefs, id) {
  if (!Object.hasOwn(controls, id)) return 100;
  const own = prefs.layoutOpacity?.[id], base = READOUTS.has(id) ? 100 : prefs.keyOpacity;
  return clamp(Number.isFinite(own) ? own : Number.isFinite(base) ? base : 100, ...OPACITY);
}
export function sized(box, area, scale = 100) {
  const k = Math.min(scale/100, area.width/box.width, area.height/box.height); return k===1 ? box : {...box, width:box.width*k, height:box.height*k};
}
// 能隐藏的部件里, 这四样设置页本来就有开关, 编辑器直接改那个开关; 别的记在 layoutHide
const SWITCH = { leftfire:['leftFire',true,false], minimap:['hudMap',true,false], bodyp:['hudHealth',0,2], stance:['hudStance',0,2] };
export const isHidden = (prefs,id) => SWITCH[id] ? prefs[SWITCH[id][0]]===SWITCH[id][2] : !!prefs.layoutHide?.[id];
export function setHidden(prefs,id,hide) {
  const s=SWITCH[id]; if (s) { if (isHidden(prefs,id)!==hide) prefs[s[0]]=s[hide ? 2 : 1]; }
  else if (hide) prefs.layoutHide[id]=true; else delete prefs.layoutHide[id];
}
export function layoutBattle(prefs) {
  const zone=document.getElementById('battle-zone'), area=zone.getBoundingClientRect();
  if (!area.width || !area.height) return;
  const rects=touchBoxes(area,prefs);
  for(const id in controls) {
    const el=document.getElementById(id), box=sized(rects[id],area,prefs.layoutScale?.[id]);
    const alpha=opacityOf(prefs,id)/100, xy=prefs.layout[id];
    // 仅移动可点击的操作列表，准星、手型、物品名和键鼠菜单保持原位。
    if(id==='prompt'||id==='runlock'||id==='battle-settings'){
      const x=clamp(xy ? xy[0]*innerWidth-area.left : box.x,box.width/2,area.width-box.width/2);
      const y=clamp(xy ? xy[1]*innerHeight-area.top : box.y,box.height/2,area.height-box.height/2);
      const px=n=>Math.round(n)+'px', style=el.style;
      if(id==='runlock'){
        // 上滑目标仍由摇杆手势决定。只有锁定后的解除按钮能单独摆放。
        el.classList.toggle('placed',!!xy);
        style.setProperty('--unlock-x',px(x)); style.setProperty('--unlock-y',px(y));
        style.setProperty('--unlock-size',px(box.width));
        style.setProperty('--unlock-opacity',prefs.layoutOpacity?.runlock==null ? opacityOf(prefs,'stick')/100 : alpha);
        style.setProperty('--control-opacity',opacityOf(prefs,'stick')/100);
        continue;
      }
      style.setProperty('--key-left',px(area.left+x-box.width/2));
      style.setProperty('--key-top',px(area.top+y-box.height/2));
      style.setProperty('--key-width',px(box.width));
      if(id==='battle-settings'){
        el.classList.toggle('placed',!!xy||!!prefs.layoutScale?.[id]);
        continue;
      }
      const up=y>area.height/2 && area.height-y+box.height/2 < box.height*2.9;
      el.classList.toggle('above',up);
      el.classList.toggle('menu-off',!!prefs.layoutHide?.[id]);
      style.setProperty('--key-room',px((up ? y : area.height-y)+box.height/2));
      style.setProperty('--key-scale',box.width/168);
      style.setProperty('--control-opacity',alpha);
      continue;
    }
    el.classList.toggle('ctl-off',!!prefs.layoutHide?.[id]);
    el.style.setProperty('--control-opacity',alpha);
    placeControl(el,box,area,xy);
  }
  zone.classList.toggle('compact',area.width<780);
  zone.style.setProperty('--rail',Math.round(rects.invb.y+rects.invb.height/2+6)+'px');
  // 武器栏现在的位置 (可能被玩家挪过): 查弹匣那行字和撤离倒计时在它上面
  const bar=document.getElementById('ammo');zone.style.setProperty('--bar-top',Math.round(area.height-parseFloat(bar.style.top))+'px');zone.style.setProperty('--bar-right',Math.round(area.width-parseFloat(bar.style.left)-parseFloat(bar.style.width))+'px');
}
