// 射击训练只在藏身处已打开的 3D 场景中运行。几何及相机取自本地场景，
// 等级能力来自区域说明。靶速、折返、30 秒轮次和计分是本地训练规则。
import * as THREE from '../lib/three.module.js';
import { AREA, areaLevel, hideoutState } from './hideout.js';
import { WeaponState } from './weapons.js';
import { chamberFromFeed } from './itemTree.js';
import { silenced } from './hearing.js';
import { settings } from './settings.js';
import { keyAction } from './equipKeys.js';

export function trainingWeapon(item) {
  // 首次拿枪也可能移动弹膛内的一发。必须先复制整棵配件树，不能动仓库或随身装备。
  const weapon=new WeaponState(JSON.parse(JSON.stringify(item)));
  if(!weapon.missing && weapon.needsCharge)chamberFromFeed(weapon.item);
  return weapon;
}

export function rangePanel(host,ui) {
  const {p,scene,line,title,row,btn,startActivity,toast}=ui;
  const lv=areaLevel(p,AREA.RANGE), stats=hideoutState(p).range;
  host.append(title('射击训练'),line('点击靶面射击。使用随身枪械和当前装弹的训练副本，不消耗实物和耐久。'));
  if(lv>=2)host.append(line('导轨纸靶可切换静止、慢速、中速、快速。'+(lv>=3?'计时模式：30 秒内命中弹起的铁靶，每个 1 分。':'')));
  if(stats.shots || stats.best)host.append(line('累计命中 '+stats.hits+' / '+stats.shots+(lv>=3?'　计时最高 '+stats.best+' 分':'')));
  if(!scene?.startRange){host.append(line('请载入三维藏身处后再进入靶场。'));return;}
  const guns=p.loadout?.guns||[];
  if(!guns.length){host.append(line('先在角色界面装备一把已装弹的枪械。'));return;}
  for(const item of guns){
    const gun=trainingWeapon(item), why=gun.missing?'缺少必要部件':!gun.readyRound?'请先装弹':'';
    const enter=btn('range','进入靶场',()=>startActivity('ho-range',(screen,stop)=>{
      const session=practice(ui,screen,item,lv,stats);
      if(!session){stop();toast('靶场尚未准备好');}
      return session;
    }),!!why);
    enter.dataset.item=item.id;
    host.append(row(enter,line((gun.def.short||gun.def.name)+' · '+(why||gun.modeLabel+' · '+gun.loaded+' 发'))));
  }
}

function practice(ui,screen,item,level,stats) {
  const {h,btn,scene,save}=ui, hs=scene.scene, lens=hs.camera;
  const parts=hs.groups.find(g=>g.area===AREA.RANGE && g.visible && g.rangeParts)?.rangeParts;
  if(!parts?.length)return null;
  const origins=new Map(), rails=[], steel=[], targets=[], pops=new Map();
  const p0=new THREE.Vector3(), a=new THREE.Matrix4(), b=new THREE.Matrix4();
  for(const part of parts) {
    origins.set(part,part.matrix.clone());
    const y=p0.copy(part.geometry.boundingSphere.center).applyMatrix4(part.matrix).y;
    const {x,z}=p0;
    // 倒在墙边的备用靶、折断的木架均不是训练目标。
    if(y<.28 || z<12 || x<-.25 || x>6.4)continue;
    if(/^Shooting_range_(?:target|target_rails)_|^Target_white_/i.test(part.name)){
      rails.push({part,z,x});
      if(/^Target_white_/i.test(part.name))targets.push(part);
    }else if(/^Shooting_range_popper/i.test(part.name)){
      if(level<3)continue;
      const pivot=new THREE.Vector3().setFromMatrixPosition(part.matrix);
      const pop={part,pivot,down:0,goal:0,hold:0,z,x};
      steel.push(pop);pops.set(part,pop);targets.push(part);
    }else targets.push(part);
  }
  if(!targets.length)return null;
  const lanes=rails.filter(r=>/^Target_white_/i.test(r.part.name)).sort((a,b)=>a.z-b.z);
  for(const r of rails)r.lane=lanes.find(l=>Math.abs(l.z-r.z)<.45);
  steel.sort((a,b)=>a.z-b.z || a.x-b.x);
  const head=h('div','ho-activity-head'), label=h('span',''), count=h('b','');
  head.append(label,count);
  const strip=h('div','ho-range-controls'), state=h('output','ho-range-feedback','点击靶面射击');
  state.setAttribute('aria-live','polite');
  const field=h('div','ho-range-field'), marker=h('i','ho-impact');
  marker.hidden=true;field.append(marker);strip.append(state);screen.append(field,head,strip);
  let w=trainingWeapon(item), speed=0, phase=0, timed=false, ended=false, points=0, until=0, popIndex=0;
  let shots=0, hits=0, previous=performance.now(), trigger=null, reloadEnd=0, zoom=false, dirty=false;
  const clock=h('span','ho-range-clock'), ray=new THREE.Raycaster(), ndc=new THREE.Vector2();
  const eye=hs.areas[AREA.RANGE].camera, fov=lens.fov, aim=new THREE.Vector3(...eye.d);
  const pivot=new THREE.Vector3(...eye.p);
  const baseDir=new THREE.Vector3(3-pivot.x,1.13-pivot.y,14).normalize();
  aim.copy(baseDir);
  const release=()=>{trigger=null;w.resetTrigger();};
  // 仅切换训练副本。部分转轮和双管枪有 selectFire 标记，但当前没有第二种可用射击模式。
  const mode=w.canSwitch && (w.fullAuto || w.dualMode) ? btn('firemode',w.modeLabel,changeMode) : null;
  function changeMode() {
    if(!mode || reloadEnd)return;
    if(!w.switchFireMode()){state.textContent='请在枪械就绪后切换';return;}
    release();
    state.textContent='已切换至'+w.modeLabel;
    display();
  }
  function onKey(e) {
    if(e.defaultPrevented || e.ctrlKey || e.metaKey || e.isComposing || e.target?.isContentEditable ||
       /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName) || keyAction(e,settings.keys)!=='firemode')return;
    e.preventDefault();
    if(!e.repeat)changeMode();
  }
  function refill() {
    release();
    // 重装或开新一轮时恢复入场弹药，不从原枪覆盖这次训练选好的模式。
    w=trainingWeapon({...item,single:w.item.single,fireMode:w.item.fireMode});
    reloadEnd=0;
  }
  const display=()=>{
    label.textContent=(w.def.short||w.def.name)+' · '+w.loaded+' 发';
    count.textContent=timed || ended?'计时 '+points+' 分':'命中 '+hits+' / '+shots;
    if(mode){
      mode.textContent=w.modeLabel;
      mode.setAttribute('aria-label','切换射击模式，当前'+w.modeLabel);
      mode.setAttribute('aria-disabled',String(!!reloadEnd));
    }
  };
  const reset=btn('reload','重装',()=>{
    if(reloadEnd)return;
    release();reloadEnd=performance.now()+Math.max(400,(w.def.reload||2)*1000);
    state.textContent='正在装弹…';display();
  });
  const zoomBtn=btn('magnify','放大',()=>{
    zoom=!zoom;zoomBtn.textContent=zoom?'全景':'放大';
    if(zoom && !marker.hidden)aim.copy(ray.ray.direction);else aim.copy(baseDir);
    control.revision++;
  });
  strip.append(reset);
  if(mode){mode.title='切换射击模式';strip.append(mode);}
  strip.append(zoomBtn);
  const rate=btn('speed','静止',()=>{
    speed=(speed+1)%4;rate.textContent=['静止','慢速','中速','快速'][speed];
    rate.classList.toggle('active',!!speed);
  });
  if(lanes.length && level>=2)strip.append(rate);
  const round=btn('timed','计时挑战',()=>{
    if(timed){finish(false);return;}
    refill();timed=true;ended=false;points=0;popIndex=0;
    until=performance.now()+30000;
    round.textContent='停止计时';round.classList.add('active');
    state.textContent='击倒弹起的铁靶';display();
    for(const s of steel){s.goal=1;s.hold=0;}
    raise();
  });
  if(level>=3 && steel.length)strip.append(round,clock);
  function raise() {
    // 每次只弹起一个。近、中、远轮换，避免一个前排目标永远挡住后排。
    const candidate=steel[(popIndex++*7)%steel.length];
    candidate.goal=0;candidate.hold=0;
  }
  function finish(scored) {
    release();timed=false;ended=true;clock.textContent='';
    round.textContent='再次挑战';round.classList.remove('active');
    for(const s of steel){s.goal=0;s.hold=0;}
    if(scored){stats.best=Math.max(stats.best,points);save();dirty=false;}
    state.textContent=(scored?'本轮 '+points+' 分':'计时已停止')+' · 最高 '+stats.best+' 分';
    display();
  }
  function fire(edge,t) {
    if(reloadEnd || (timed && t>=until))return;
    if(!w.tryFire(trigger!==null,edge)){
      if(!w.readyRound){state.textContent='弹匣已空，请重装';release();}
      return;
    }
    scene.audio?.shot(w.def,null,lens.position,undefined,silenced(w.item));
    if(!timed)ended=false;
    const w0=field.clientWidth, h0=field.clientHeight;
    const coord=trigger;
    if(!coord)return;
    ndc.set(coord.x*2-1,1-coord.y*2);
    ray.setFromCamera(ndc,lens);
    const inter=ray.intersectObjects(targets,false)[0];
    const pop=inter&&pops.get(inter.object);
    const valid=inter && (!/^Target_stand_/i.test(inter.object.name) || inter.face.materialIndex===1)
      && (!/^metal_target_/i.test(inter.object.name) || inter.point.y>.65)
      && (!pop || (pop.goal===0 && pop.down<.22));
    const hit=valid && (!timed || pop);
    dirty=true;stats.shots++;shots++;
    if(hit){
      hits++;stats.hits++;
      if(pop){
        pop.goal=1;
        if(timed){points++;raise();}else pop.hold=t+1200;
      }
    }
    marker.style.left=(coord.x*w0)+'px';marker.style.top=(coord.y*h0)+'px';
    marker.hidden=false;marker.classList.toggle('hit',!!hit);
    state.textContent=hit?'命中 · '+inter.distance.toFixed(1)+' 米':timed && valid?'请瞄准弹起的铁靶':'未命中';
    display();
  }
  function locate(e){
    const box=field.getBoundingClientRect();
    trigger={id:e.pointerId,x:(e.clientX-box.left)/box.width,y:(e.clientY-box.top)/box.height};
  }
  field.onpointerdown=e=>{
    if(e.button || trigger!==null || !ready)return;
    e.preventDefault();field.setPointerCapture(e.pointerId);locate(e);fire(true,performance.now());
  };
  field.onpointermove=e=>{if(e.pointerId===trigger?.id)locate(e);};
  field.onpointerup=field.onlostpointercapture=field.onpointercancel=e=>{if(e.pointerId===trigger?.id)release();};
  let ready=false;
  const control={
    revision:1,
    step(t) {
      const dt=Math.min(.08,Math.max(0,(t-previous)/1000));previous=t;
      if(timed){
        if(t>=until)finish(true);else clock.textContent=Math.ceil((until-t)/1000)+' s';
      }
      if(reloadEnd && t>=reloadEnd){
        refill();state.textContent='已装弹';display();
      }
      w.update(dt);if(trigger!==null)fire(false,t);
      if(speed){
        phase+=dt*[0,.42,.86,1.45][speed];
        for(const r of rails)if(r.lane){
          const m=origins.get(r.part);
          r.part.matrix.elements[12]=m.elements[12]+2.1*Math.sin(phase+Math.asin((r.lane.x-3)/2.1))+3-r.lane.x;
          r.part.matrixWorldNeedsUpdate=true;
        }
        control.revision++;
      }
      for(const pop of steel){
        if(pop.hold && t>=pop.hold){pop.hold=0;pop.goal=0;}
        if(pop.goal===pop.down)continue;
        pop.down+=THREE.MathUtils.clamp(pop.goal-pop.down,-dt*5,dt*5);
        const {part,pivot:{x,y,z}}=pop;
        a.makeTranslation(x,y,z).multiply(b.makeRotationX(pop.down*Math.PI*.49)).multiply(b.makeTranslation(-x,-y,-z));
        part.matrix.multiplyMatrices(a,origins.get(part));part.matrixWorldNeedsUpdate=true;control.revision++;
      }
    },
    place() {
      if(lens.view?.enabled)lens.clearViewOffset();
      lens.fov=(zoom?16:34)*Math.max(1,1.45/lens.aspect);
      lens.updateProjectionMatrix();lens.position.copy(pivot);lens.lookAt(p0.copy(pivot).add(aim));lens.updateMatrixWorld();ready=true;
    },
    restore() {
      release();
      for(const [part,m] of origins){part.matrix.copy(m);part.matrixWorldNeedsUpdate=true;}
      lens.fov=fov;lens.updateProjectionMatrix();
      removeEventListener('blur',release);document.removeEventListener('visibilitychange',release);
      if(mode)removeEventListener('keydown',onKey);
      if(dirty)save();
    }
  };
  display();
  const leave=scene.startRange(control);
  if(!leave)return null;
  if(mode)addEventListener('keydown',onKey);
  addEventListener('blur',release);document.addEventListener('visibilitychange',release);
  return leave;
}
