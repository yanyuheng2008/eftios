// 触点归属在按下时确定。拖动经过别的按钮不会交接或触发它。
import { Gyro, armGyro, spinAngle } from './gyro.js';
import { settings, MOBILE } from './settings.js';
import { keyAction, HELD } from './equipKeys.js';
import { perflog } from './perflog.js';
const q = s => document.querySelector(s);
// 操作方式只在设置里换 (settings.control: 0 触屏 / 1 键鼠)，点屏幕、动鼠标都不会切换 (用户 2026-12-21)。
// 没选过时按设备定：手机平板 = 触屏；触屏笔记本也有精确指针 = 键鼠。
const deviceTouch = MOBILE || !(globalThis.matchMedia?.('(pointer: fine)').matches ?? true) && ('ontouchstart' in globalThis || navigator.maxTouchPoints > 0);   // 单测 (Node) 里没有 matchMedia
export const wantsTouch = () => settings.control === 0 || settings.control !== 1 && deviceTouch;
export let isTouch = wantsTouch();

// 这些键按下就生效, 手指不抬接着拖 = 转视角; 摇杆、探头、医疗圈、倍率条的拖动另有用处
const DRAG_LOOK = new Set(['aim', 'reload', 'jump', 'crouch', 'prone', 'knife', 'sprint', 'interact', 'w1', 'w2', 'cycle', 'tac', 'goggles']), DRAG_START = 12;

const MOVES = ['forward','left','back','right','sprint','leanleft','leanright'];   // 只看按没按着的移动键
const BUTTON = [1,4,2];   // event.button (左、中、右) → event.buttons 位
const centerKey = e => e.code==='Backquote'||(!e.code&&(e.key==='~'||e.key==='\u0060'));

export class Input {
  constructor(canvas) {
    this.nadeOut = false; this.aimHeld = this.aimPressed = this.cancelAim = false;   // 拿着手雷 (raid.js 每帧写): 右键 / 开镜键按「按着没有」算, 不切换开镜
    this.mx = 0; this.mz = 0; this.sprint = false; this.fire = false; this.aim = false; this.lookX = 0; this.lookY = 0; this.headX = 0; this.headY = 0; this.eye = false; this.actions = []; this.keys = {}; this.enabled = false; this.sens = 0.0045;
    this.canvas = canvas;
    this.help = q('#mouse-help');
    this.mouseMode = 'idle';
    this.retry=this.help.querySelector('.mouse-retry');
    document.body.classList.add(isTouch ? 'touch' : 'nottouch');
    // 手指点过之后浏览器会补发鼠标事件 (WebKit 没有 sourceCapabilities 可认)，键鼠模式下不能当成鼠标左键。
    this.touchAt=-1e9;
    this.physicalDown=-1e9;
    this.mouseButtons=0;
    for(const type of ['pointerdown','pointerup'])document.addEventListener(type,e=>{
      if(e.pointerType!=='mouse'){this.touchAt=e.timeStamp;this.physicalDown=-1e9;}
      else this.physicalDown=e.timeStamp;
    },true);
    window.addEventListener('keydown', e => {
      if (!this.enabled || e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey ||
          e.target?.isContentEditable || e.target?.closest?.('input,textarea,select')) return;
      const action = e.code === 'Escape' ? 'esc' : keyAction(e, settings.keys, this.keys);   // 带 Alt 的组合、按着 Alt 屏息时的别的键 (equipKeys.js)
      // 没有原生锁时无法移动系统指针。按住 ~ 可以把鼠标移回中央，松开后从新位置接着转。
      if(!action && this.mouseMode==='free' && centerKey(e)){
        e.preventDefault();this.recenter(true);return;
      }
      if (!action) return;
      // 长按 Tab / 空格也要拦截浏览器的焦点切换和按钮激活。
      e.preventDefault(); if(e.repeat)return;
      if(action==='esc' && this.mouseMode!=='idle'){this.releaseMouse();this.reset();return;}
      this.pressKey(action);
    });
    window.addEventListener('keyup', e => {
      if(centerKey(e) && this.centering)this.recenter(false);
      for (const key in settings.keys) if (settings.keys[key] === e.code || settings.keys[key] === 'Alt' + e.code) this.keys[key] = false;
      if (/^Alt/.test(e.code) && this.enabled) e.preventDefault();   // Alt 松开时不让浏览器把焦点给菜单栏
    });
    const leave=()=>{this.resumeMouse=false;this.releaseMouse();this.reset();};
    window.addEventListener('blur',()=>{if(!isTouch)leave();});   // 触屏: iPad 分屏、弹通知也会失焦, 手指还按着, 不能清; 抬起由 pointercancel 和 audit 收
    window.addEventListener('pagehide',leave);
    document.addEventListener('visibilitychange',()=>document.hidden ? leave() : this.reset());
    // 陀螺仪 (gyro.js): 事件里只记转速, 每帧 poll 时取这一帧该转多少
    this.gyro = new Gyro(); this.turned = { x: 0, y: 0 }; this.motion = e => this.gyro.event(e);
    const spin = () => { const a = spinAngle(); if (a !== this.gyro.angle) { this.gyro.reset(); this.gyro.angle = a; } }; spin(); screen.orientation?.addEventListener?.('change', spin); window.addEventListener('orientationchange', spin); armGyro(() => isTouch && !!settings.gyro);
    this.points = new Map();
    this.stick = q('#stick'); this.knob = this.stick.querySelector('i');
    this.lockKey = q('#runlock'); this.runLock = false;   // 锁定自动奔跑: 摇杆推满后再往上滑到锁上松手
    this.reset();
    const down = e => this.begin(e);
    canvas.addEventListener('pointerdown',down);
    q('#battle-zone').addEventListener('pointerdown',down);
    window.addEventListener('pointermove',e=>this.move(e));
    for(const type of ['pointerup','pointercancel','lostpointercapture']) {
      window.addEventListener(type,e=>this.release(e),true);
    }
    // 对账: 系统手势 (三指截屏、四五指切换) 有时吞掉抬起事件, 程序会以为那根手指还按着, 摇杆就一直被占。每次有手指落下 / 抬起, 和屏幕上真正的手指核对
    for(const type of ['touchstart','touchend','touchcancel'])document.addEventListener(type,e=>this.audit(e.touches),{capture:true,passive:true});
    this.reconcileLock=()=>{
      if(this.hasMouseLock()){
        // 快速开关菜单时，退出和重新锁定的通知到达时都能读到新锁。
        if(this.enabled && !isTouch && this.mouseMode==='locked')return;
        // 切到触摸或弹出菜单后，旧的异步请求可能才成功。
        if(!this.enabled || isTouch || this.mouseMode!=='pending')return this.exitMouseLock();
        this.setMouseMode('locked');this.skipMoves=1;this.moveAvg=0;this.lastBig=false;
      }else{
        this.skipMoves=0;
        if(this.mouseMode==='locked'){this.setMouseMode('idle');this.reset();}
      }
    };
    for(const prefix of ['','webkit','moz']){
      document.addEventListener(prefix+'pointerlockchange',this.reconcileLock);
      document.addEventListener(prefix+'pointerlockerror',()=>{
        // Promise 版由当前请求自己的拒绝回调处理，旧请求的错误通知没有请求标识。
        if(this.request?.then || this.mouseMode!=='pending')return;
        if(this.retryPlain)this.retryPlain();
        else this.lockFailed();
      });
    }
    // 外接鼠标可能只有 PointerEvent。保留鼠标事件来处理左右键同时按下；
    // 同一次按下只处理一次，特别是锁定同步成功时随后补发的 mousedown。
    const mouseDown=e=>{
      if(!this.enabled || isTouch || this.centering || !this.fromMouse(e) || !BUTTON[e.button])return;
      if(e.type==='mousedown')e.preventDefault();
      const bit=BUTTON[e.button];
      if(this.mouseButtons&bit)return;
      this.mouseButtons|=bit;
      // 获得焦点的第一下只锁定，不能消耗子弹或改变开镜状态。
      if(this.mouseMode==='idle'){
        this.mouseAt={x:e.clientX,y:e.clientY};
        this.lockMouse();
        return;
      }
      if(this.mouseMode==='pending')return;
      if(e.button===1){if(this.mouseMode==='locked')this.mouseKey(true);return;}
      if(e.button===0){this.mouseFire=true;this.firePressed=true;}
      if(e.button===2){this.mouseAim=this.aimPressed=true;if(!settings.hold&&!this.nadeOut)this.latchedAim=!this.latchedAim;}
      this.sync();
    };
    // 禁止在 pointerdown 上 preventDefault，避免浏览器吞掉组合按键的 mousedown/up。
    canvas.addEventListener('pointerdown',e=>{
      if(e.pointerType==='mouse')mouseDown(e);
    });
    canvas.addEventListener('mousedown',mouseDown);
    const mouseUp=e=>{
      if(!(this.mouseButtons&BUTTON[e.button]) || !this.fromMouse(e))return;
      this.mouseButtons&=~BUTTON[e.button];
      if(e.button===1){this.mouseKey(false);return;}
      if(!this.mouseFire && !this.mouseAim)return;
      if(e.button===0)this.mouseFire=false;
      if(e.button===2)this.mouseAim=false;
      this.sync();
    };
    window.addEventListener('mouseup',mouseUp,true);
    window.addEventListener('pointerup',mouseUp,true);
    const cancelMouse=()=>{
      this.mouseButtons=0;this.mouseAt=this.pointerMove=null;this.mouseKey(false);
      if(this.mouseFire){this.firePressed=this.mouseFire=false;this.cancelFire=true;}
      if(this.mouseAim){this.aimPressed=this.latchedAim=this.mouseAim=false;this.cancelAim=true;}
      this.sync();
    };
    window.addEventListener('pointercancel',e=>{
      if(e.pointerType==='mouse' && this.mouseButtons)cancelMouse();
    },true);
    window.addEventListener('pointermove',e=>{
      if(e.pointerType!=='mouse')return;
      // 兼容模式下移出窗口后松键，浏览器可能没有收到抬起事件。
      if(this.mouseButtons && !e.buttons && e.button===-1 && e.isTrusted)cancelMouse();
      // 只发 PointerEvent 的设备在已有按键时用 pointermove 报告其余键的变化。
      if(this.mouseButtons && BUTTON[e.button]){
        if(!(e.buttons&BUTTON[e.button]))mouseUp(e);
        else if(e.target===canvas)mouseDown(e);
      }
      this.mouseMove(e);
    });
    window.addEventListener('mousemove',e=>this.mouseMove(e));
    for(const type of ['mouseleave','pointerleave'])canvas.addEventListener(type,e=>{
      if(this.fromMouse(e))this.mouseAt=this.pointerMove=null;
    });
    this.retry?.addEventListener('click',e=>{
      if(!this.enabled || isTouch || this.mouseMode!=='free')return;
      // 原始输入被拒或没有回应时，玩家主动重试只请求普通锁定。
      this.noRaw=true;
      e.stopPropagation();this.releaseMouse();this.reset();this.lockMouse();
    });
    canvas.addEventListener('wheel',e=>{
      if(!this.enabled || !e.deltaY || e.ctrlKey || e.metaKey || !['locked','free'].includes(this.mouseMode))return;
      e.preventDefault();
      if(this.looking)return;   // 按着中键时滚轮容易带到, 不切枪
      if(this.keys.leanleft||this.keys.leanright){this.leanMagnitude=Math.max(0,Math.min(5,(this.leanMagnitude??5)+(e.deltaY<0?.5:-.5)));return;}
      // 触控板的一次划动通常包含多条滚动事件。
      if(e.timeStamp<this.nextWheel)return;
      this.nextWheel=e.timeStamp+(this.aim ? 80 : 220);
      this.wheelUp=e.deltaY<0;
      this.actions.push(this.aim ? (e.deltaY<0 ? 'zoomin' : 'zoomout') : 'cycle');
    },{passive:false});
    canvas.addEventListener('contextmenu',e=>e.preventDefault());
    q('#battle-zone').addEventListener('contextmenu',e=>e.preventDefault());
  }
  // 自由查看 (freelook.js): 按着小眼睛或绑的键时, 滑动 / 鼠标 / 陀螺仪转的都是头。按发生的那一刻算, 松手前后的位移不会串到身体上
  get looking(){return this.eye||!!this.keys.freelook;}
  turnBy(x,y){if(this.looking){this.headX+=x;this.headY+=y;}else{this.lookX+=x;this.lookY+=y;}}
  // 鼠标中键当成一个键 (settings.keys 里写 Mouse2)
  pressKey(action){
    // 滚轮微调仅作用于本次按键。上次滚到零不能让后续两边的探头都失效。
    if(action==='leanleft'||action==='leanright')this.leanMagnitude=5;
    this.keys[action]=true;
    if(!HELD.has(action)&&!MOVES.includes(action))this.actions.push(action);
  }
  mouseKey(down){
    if(!down){for(const k in settings.keys)if(settings.keys[k]==='Mouse2')this.keys[k]=false;return;}
    const action=keyAction({code:'Mouse2'},settings.keys,this.keys);if(!action)return;
    this.pressKey(action);
  }
  // 改完设置后调用：换 HUD 和操作方式，立即生效
  applyDevice(){this.setTouch(wantsTouch());}
  setTouch(touch){
    if(touch===isTouch)return;
    isTouch=touch;
    document.body.classList.toggle('touch',touch);
    document.body.classList.toggle('nottouch',!touch);
    this.resumeMouse=false;this.releaseMouse();this.reset();
  }
  recenter(held){
    this.centering=held;
    this.canvas.classList.toggle('mouse-look',this.mouseMode==='locked'||(this.mouseMode==='free'&&!held));
  }
  setMouseMode(mode){
    if(mode!=='pending'){clearTimeout(this.lockTimer);this.request=this.retryPlain=null;}
    this.mouseMode=mode;this.help.dataset.state=mode;
    this.recenter(false);
    this.pointerMove=null;
    if(mode==='idle'||mode==='locked')this.mouseAt=null;
  }
  fromMouse(e){
    if(e.pointerType)return e.pointerType==='mouse';
    const touch=e.sourceCapabilities?.firesTouchEvents;
    return touch===false || (touch!==true && (e.timeStamp-this.touchAt>=800 || this.physicalDown>this.touchAt));
  }
  mouseMove(e){
    if(!this.enabled || isTouch || (this.mouseMode!=='locked' && this.mouseMode!=='free'))return;
    if(!this.fromMouse(e))return;
    const free=this.mouseMode==='free';
    if(free && e.target!==this.canvas){this.mouseAt=null;return;}
    // 同一次物理移动可能先后收到 pointermove 和 mousemove，只累加一次。
    const x=e.clientX,y=e.clientY,p=this.pointerMove;
    if(e.type==='mousemove'){
      this.pointerMove=null;
      if(p && Math.abs(p.x-x)<1 && Math.abs(p.y-y)<1 && Math.abs(p.t-e.timeStamp)<8)return;
    }
    let dx=e.movementX||e.webkitMovementX||e.mozMovementX||0;
    let dy=e.movementY||e.webkitMovementY||e.mozMovementY||0;
    if(free){
      // 没有原生锁定时，触控板和移动端 WebView 可能只给屏幕坐标。
      const last=this.mouseAt;
      this.mouseAt={x,y};
      if(!last || this.centering){
        if(e.type==='pointermove')this.pointerMove={x,y,t:e.timeStamp};
        return;
      }
      if(!dx && !dy){dx=x-last.x;dy=y-last.y;}
    }
    if(!dx&&!dy)return;
    if(e.type==='pointermove')this.pointerMove={x,y,t:e.timeStamp};
    if(this.spike(dx,dy))return;
    const k=.0022*settings.mouse/100;
    this.turnBy(dx*k,dy*k);
  }
  hasMouseLock(){
    return (document.pointerLockElement||document.webkitPointerLockElement||document.mozPointerLockElement)===this.canvas;
  }
  lockMouse(resume=false){
    if(!this.enabled || isTouch || this.mouseMode!=='idle')return;
    this.resuming=resume;
    this.setMouseMode('pending');
    const lock=this.canvas.requestPointerLock||this.canvas.webkitRequestPointerLock||this.canvas.mozRequestPointerLock;
    if(this.retry)this.retry.hidden=!lock;
    if(!lock)return this.lockFailed();
    // 部分浏览器不返回 Promise，且可能遗漏锁定结果。超时后也要能使用兼容转向。
    this.lockTimer=setTimeout(()=>{
      if(this.mouseMode!=='pending')return;
      if(this.hasMouseLock())this.reconcileLock();
      else this.lockFailed();
    },2200);
    // 要原始输入 (unadjustedMovement)：不经系统指针加速，也避开 Windows 上 Chromium 指针锁定偶发的大位移；不支持就退回普通锁定。
    const request=raw=>{
      let r;
      this.retryPlain=raw ? ()=>{this.noRaw=true;request(false);} : null;
      const previous=this.hasMouseLock();
      try{r=raw ? lock.call(this.canvas,{unadjustedMovement:true}) : lock.call(this.canvas);}
      catch{if(this.retryPlain)return this.retryPlain();return this.lockFailed();}
      if(this.mouseMode!=='pending')return;
      this.request=r;
      r?.then?.(()=>{
        if(this.request===r && this.hasMouseLock())this.reconcileLock();
      },err=>{
        if(this.request!==r || this.mouseMode!=='pending')return;
        if(this.retryPlain && (err?.name==='NotSupportedError'||err?.name==='TypeError'))return this.retryPlain();
        this.lockFailed();
      });
      if(!previous && this.hasMouseLock())this.reconcileLock();
    };
    request(!this.noRaw && !MOBILE && lock===this.canvas.requestPointerLock);
  }
  // 单帧异常大位移 (锁定瞬间、切窗口、驱动回报尖峰) 直接丢掉，否则视角会一下甩出去；正常快速甩枪是连续的大位移，不受影响。
  spike(dx,dy){
    const m=Math.max(Math.abs(dx),Math.abs(dy)), avg=this.moveAvg||0;
    if(this.skipMoves>0 && this.mouseMode==='locked'){this.skipMoves--;if(m>100)return true;}
    if(m>240 && m>8*(avg+6) && !this.lastBig){this.lastBig=true;return true;}
    this.lastBig=m>240;this.moveAvg=avg*.8+m*.2;return false;
  }
  lockFailed(){
    // 浏览器拒绝自动恢复时要等下一次显式点击，避免菜单关闭后的误射。
    if(this.mouseMode==='pending')this.setMouseMode(this.resuming ? 'idle' : 'free');
  }
  exitMouseLock(){
    if(!this.hasMouseLock())return;
    // 部分 WebView 同时暴露标准与旧版接口；要释放的是实际持有锁的那一套。
    const exit=document.pointerLockElement===this.canvas ? document.exitPointerLock :
      document.webkitPointerLockElement===this.canvas ? document.webkitExitPointerLock : document.mozExitPointerLock;
    (exit||document.exitPointerLock||document.webkitExitPointerLock||document.mozExitPointerLock)?.call(document);
  }
  releaseMouse(){
    this.setMouseMode('idle');this.exitMouseLock();
  }
  setEnabled(enabled,menu=false){
    this.applyDevice();
    // 背包、设置等会连续暂停输入。只在第一次暂停时记录状态，失焦/退出战局后不抢鼠标。
    const restore=enabled && menu && !this.enabled && this.resumeMouse;
    if(enabled||!menu)this.resumeMouse=false;
    else if(this.enabled)this.resumeMouse=this.mouseMode==='idle'?false:this.mouseMode;
    this.enabled=enabled;
    if(!enabled)this.releaseMouse();
    this.reset();
    if(restore==='free')this.setMouseMode('free');
    else if(restore)this.lockMouse(true);
  }
  // 真正还在屏幕上的手指 (touches) 比记着的少: 每根手指认走离它最近的一条记录, 剩下没人认的就是丢了抬起的
  audit(touches){
    const own=[...this.points].filter(([,p])=>p.touch);if(own.length<=touches.length)return;
    const left=new Set(own);for(const t of touches){let best=null,bd=Infinity;for(const o of left){const d=Math.hypot(o[1].cx-t.clientX,o[1].cy-t.clientY);if(d<bd){bd=d;best=o;}}left.delete(best);}
    let stick=false;for(const [id,p] of left){stick||=p.kind==='move';this.release({pointerId:id,type:'pointercancel',lost:true});}
    // 浏览器先报 pointerdown 再报 touchstart: 刚落下的这根在摇杆那半边、却因为旧的占着被当成转视角 → 重新认一次
    if(stick)for(const [id,p] of [...this.points])if(p.kind==='look'&&p.el===this.canvas&&performance.now()-p.at<80){this.points.delete(id);this.begin({pointerId:id,pointerType:'touch',target:this.canvas,clientX:p.cx,clientY:p.cy,preventDefault(){}});}
  }
  begin(e) {
    if(!this.enabled || this.points.has(e.pointerId))return;
    const el=e.target.closest('[data-action]') || (e.target===this.canvas ? this.canvas : null);
    // 触屏模式下鼠标左键当手指用 (电脑上也能试触屏)；键鼠模式下画面不收手指，HUD 按钮照常能点
    if(!el || el.disabled || (el===this.lockKey && !this.runLock) || (el===this.canvas && !isTouch) || (e.pointerType==='mouse' && e.button!==0))return;
    e.preventDefault();
    let kind=el.dataset.action;
    let x=e.clientX, y=e.clientY, radius=0;
    if(!kind || kind==='move'){
      const r=this.stick.getBoundingClientRect();
      const sx=r.left+r.width/2, sy=r.top+r.height/2;
      const inStick=Math.hypot(x-sx,y-sy)<r.width*.68;
      const wantsStick=settings.fixedStick ? inStick : (inStick || x<innerWidth*.43);
      if(wantsStick && this.moveId===null){
        this.setRunLock(false);this.moveId=e.pointerId; kind='move'; radius=Math.max(18,r.width*.39);
        if(settings.fixedStick){ x=sx; y=sy; }
        else {
          const area=this.stick.parentElement.getBoundingClientRect();
          this.stick.style.setProperty('--move-x',(x-area.left-r.width/2)+'px');
          this.stick.style.setProperty('--move-y',(y-area.top-r.height/2)+'px');
          this.stick.classList.add('moving');
        }
      } else kind='look';
    } else if(kind==='fire'){
      if(!this.fire)this.firePressed=true;
    } else if(kind==='aim'){
      this.aimPressed=true;if(!settings.hold&&!this.nadeOut)this.latchedAim=!this.latchedAim;
    } else if(kind==='leanleft'||kind==='leanright'){
      const sign=kind==='leanleft'?-1:1;this.leanTarget=settings.leanMode===0?sign*5:this.leanTarget*sign>0?0:sign*5;this.leanFine=false;
      this.leanPointer=e.pointerId;   // 换边时新按下的手指接管，旧手指的移动和松手不应覆盖它
    } else if(kind==='sprint'){if(this.runLock)this.setRunLock(false);else this.sprintToggle=!this.sprintToggle;}
    else if(kind==='runlock')this.setRunLock(false);
    else if(kind==='freelook'){}   // 小眼睛: 按着才算 (sync 里的 eye), 直接拖就转头
    else if(kind==='breath'){this.breathWas=this.breathLatch;this.breathLatch=false;this.breathHold=true;}   // 屏息键: 按住有效; 点一下 = 锁住, 再点松开 (equipTouch.js)
    else if(kind==='tac')this.tacHold=setTimeout(()=>{this.tacHold=0;this.actions.push('tactmode');},300);   // 手电 / 激光键: 点一下 = 开关 (松手时), 按住 = 换档
    else if(kind==='knife')this.knifeHold=setTimeout(()=>{this.knifeHold=0;this.actions.push('knifehold');},320);   // 近战键: 点一下 = 掏刀 / 收刀 (松手时), 按住 = 快速砍一刀再收回
    else if(kind==='med' && el.classList.contains('active'))kind='medcancel';   // 松手时即使治疗刚结束也不要误开新一轮
    else if(kind==='med'||kind==='nade'){const id=e.pointerId,hold=kind+'Hold';clearTimeout(this[hold]);this[hold]=setTimeout(()=>{this[hold]=0;const p=this.points.get(id);if(!p)return;p.wheel=true;p.x=p.lx??p.x;p.y=p.ly??p.y;this.wheel={x:0,y:0,kind};this.actions.push(kind+'wheel');},250);}   // 医疗键: 点一下 = 推荐的 (松手时), 按住 = 环形圈, 从手指现在的位置起算方向。手雷键: 点一下 = 拿出 / 收起 / 插回去, 按住 = 选种类
    else if(kind==='scope'){const id=e.pointerId;this.scopeHold=setTimeout(()=>{this.scopeHold=0;const p=this.points.get(id);if(!p)return;p.wheel=true;p.x=p.lx??p.x;p.y=p.ly??p.y;this.slide={x:p.x,y:p.y,x0:p.x,y0:p.y};this.actions.push('scopebar');},220);}   // 倍镜键: 点一下 = 下一档, 按住 = 竖条
    else this.actions.push(kind);
    if(kind==='crouch'||kind==='prone')this.setRunLock(false);
    this.points.set(e.pointerId,{el,kind,x,y,radius,lean:this.leanTarget,touch:e.pointerType!=='mouse',at:performance.now(),cx:e.clientX,cy:e.clientY,hx:e.clientX,hy:e.clientY});
    // 窗口级的收尾事件也覆盖 WebKit 丢失捕获、按钮被隐藏的情况。
    if(el.hasPointerCapture && !el.hasPointerCapture(e.pointerId)){
      try{el.setPointerCapture(e.pointerId);}catch(err){if(err.name!=='NotFoundError')throw err;}
    }
    if(kind==='move' && settings.fixedStick)this.move(e);
    this.sync();
  }
  move(e) {
    const p=this.points.get(e.pointerId); if(!this.enabled)return;
    // 手指按着、但中途被清过 (关背包、按键被藏起来): 落在画面上就接着用, 不用抬起重按
    if(!p){if(isTouch && e.pointerType==='touch' && e.buttons && e.target===this.canvas)this.begin(e);return;}
    { const n=performance.now(),far=Math.hypot(e.clientX-p.cx,e.clientY-p.cy); if(p.touch&&n-(p.seen||n)>110&&far>45)perflog.touch('gap',{kind:p.kind,ms:Math.round(n-p.seen),px:Math.round(far),n:this.points.size}); p.seen=n; }   // 只记录, 不改手感
    p.cx=e.clientX;p.cy=e.clientY;
    const dx=e.clientX-p.x,dy=e.clientY-p.y;
    if(p.kind==='move'){
      const dist=Math.hypot(dx,dy);this.offerLock(p,dx,dy);
      // 径向死区：轻碰不漂移，越过死区后仍可缓慢贴墙移动，斜向不加速。
      const ratio=Math.min(1,dist/p.radius), k=Math.max(0,(ratio-.085)/.915);
      const value=k*(.72+.28*k);
      this.mx=dx/(dist||1)*value;this.mz=-dy/(dist||1)*value;
      this.knob.style.transform='translate('+this.mx*p.radius+'px,'+(-this.mz*p.radius)+'px)';
      this.sprintTouch=settings.sprint===1 && (this.sprintTouch ?
        ratio>.81 && this.mz>.48 : ratio>.95 && this.mz>.65);
      if(settings.sprint===2){
        if(this.mz>.92)this.sprintToggle=true;
        if(this.mz<0)this.sprintToggle=false;
      }
      this.paintSprint();
    } else if(p.kind==='leanleft'||p.kind==='leanright'){
      if(Math.abs(dx)>3||p.leanDrag!=null){
        p.leanDrag=Math.max(-5,Math.min(5,p.lean+dx/Math.max(30,p.el.getBoundingClientRect().width)*5));
        if(this.leanPointer===e.pointerId){this.leanTarget=p.leanDrag;this.leanFine=true;}
      }
    } else if(p.kind==='med'||p.kind==='nade'||p.kind==='scope'){
      p.lx=e.clientX;p.ly=e.clientY;if(p.wheel&&p.kind!=='scope'&&this.wheel?.kind===p.kind){this.wheel.x=dx;this.wheel.y=dy;}else if(p.wheel&&this.slide){this.slide.x=e.clientX;this.slide.y=e.clientY;}
    } else if(p.kind==='aim' && settings.aimLock || p.kind==='fire' && settings.fireLock){   // 按着这个键不许滑动视角 (手游都有这个开关; 用户 2026-12-23: 点开镜屏幕乱飞, 「禁止开镜键转动视角」, 点按和按住都禁)
      p.x=e.clientX;p.y=e.clientY;
    } else if(p.kind==='look' || p.kind==='freelook' || (p.kind==='fire' && p.el.id==='fire')){
      this.turnBy(dx*this.sens*settings.turn/100,dy*this.sens*settings.turn/100);
      p.x=e.clientX;p.y=e.clientY;
    } else if(DRAG_LOOK.has(p.kind)){   // 从换弹 / 蹲 / 跳这些键上起手拖动: 过了一小段就照样转视角 (右手拇指常落在键上)
      if(!p.drag && Math.hypot(dx,dy)>DRAG_START){p.drag=true;p.hx=e.clientX;p.hy=e.clientY;if(p.kind==='tac'){clearTimeout(this.tacHold);this.tacHold=0;}}
      if(p.drag){this.turnBy((e.clientX-p.hx)*this.sens*settings.turn/100,(e.clientY-p.hy)*this.sens*settings.turn/100);p.hx=e.clientX;p.hy=e.clientY;}
    }
  }
  release(e) {
    const p=this.points.get(e.pointerId);if(!p)return;
    // 只是丢了捕获、按键还在屏幕上: 手指没抬, 接着用 (事件照样冒泡到窗口); 键被藏掉 / 变灰才当松手
    if(e.type==='lostpointercapture' && p.touch && p.el.isConnected && !p.el.disabled && p.el.getClientRects().length)return;
    if(p.touch&&e.type!=='pointerup')perflog.touch(e.lost?'lost':'cancel',{kind:p.kind,by:e.type,n:this.points.size,held:Math.round(performance.now()-p.at),x:Math.round(p.cx/innerWidth*100),y:Math.round(p.cy/innerHeight*100)});
    this.points.delete(e.pointerId);
    if(p.kind==='knife'&&this.knifeHold){clearTimeout(this.knifeHold);this.knifeHold=0;if(e.type==='pointerup')this.actions.push('knifetap');}
    if(p.kind==='medcancel'&&e.type==='pointerup')this.actions.push('medcancel');
    if(p.kind==='med'||p.kind==='nade'){const up=e.type==='pointerup',hold=p.kind+'Hold';if(this[hold]){clearTimeout(this[hold]);this[hold]=0;if(up)this.actions.push(p.kind);}else if(p.wheel&&this.wheel?.kind===p.kind)this.actions.push(p.kind+(up?'pick':'close'));}
    if(p.kind==='scope'){if(this.scopeHold){clearTimeout(this.scopeHold);this.scopeHold=0;if(e.type==='pointerup')this.actions.push('scopenext');}this.slide=null;}
    if(p.kind==='breath'){this.breathHold=false;this.breathLatch=e.type==='pointerup'&&!this.breathWas&&performance.now()-p.at<260;}
    if(p.kind==='tac'&&this.tacHold){clearTimeout(this.tacHold);this.tacHold=0;if(e.type==='pointerup'&&!p.drag)this.actions.push('tactical');}
    if(p.kind==='move'){const lock=p.lock&&e.type==='pointerup';this.resetStick();this.setRunLock(lock);}
    if(this.leanPointer===e.pointerId){
      this.leanPointer=null;
      if(settings.leanMode===0||e.type!=='pointerup'){this.leanTarget=0;this.leanFine=false;}
      // 按住模式先松新指时，恢复仍按着的上一个探头键及其微调量。
      if(settings.leanMode===0)for(const [id,q] of this.points){
        if(q.kind!=='leanleft'&&q.kind!=='leanright')continue;
        this.leanPointer=id;this.leanTarget=q.leanDrag??q.lean;this.leanFine=q.leanDrag!=null;
      }
    }
    if(e.type!=='pointerup'){
      if(p.kind==='fire') { this.firePressed=false;this.cancelFire=true; }
      if(p.kind==='aim'){this.latchedAim=this.aimPressed=false;this.cancelAim=true;}
      if(p.kind==='move' || p.kind==='sprint')this.sprintToggle=false;
    }
    this.sync();
  }
  paintSprint() { q('#sprintb').classList.toggle('on',this.sprintToggle || this.sprintTouch || this.runLock); }
  // 摇杆往前推满以后再往上推: 摇杆正上方出现小锁, 手指滑到锁上 (再往上也算) 就变亮, 这时松手 = 锁定
  offerLock(p,dx,dy){
    const K=this.lockKey,r=p.radius/.39,size=K.offsetWidth||44,area=this.stick.parentElement.getBoundingClientRect(),reach=Math.min(r*.5+17+size/2,p.y-area.top-size/2-4);
    const show=-dy>p.radius*1.02&&Math.abs(dx)<-dy*.8&&reach>p.radius*1.15;p.lock=show&&-dy>reach-size*.5&&Math.abs(dx)<size*.95;
    K.classList.toggle('show',show);K.classList.toggle('hot',p.lock);if(show){K.style.left=Math.round(p.x-area.left)+'px';K.style.top=Math.round(p.y-area.top-reach)+'px';}
  }
  setRunLock(on){
    on=!!on;const K=this.lockKey;K.classList.remove('show','hot');if(on===this.runLock)return;this.runLock=on;this.sprintToggle=false;K.classList.toggle('locked',on);K.setAttribute('aria-pressed',String(on));
    this.stick.classList.toggle('locked',on);
    if(on){const r=this.stick.getBoundingClientRect(),area=this.stick.parentElement.getBoundingClientRect();K.style.left=Math.round(r.left+r.width/2-area.left)+'px';K.style.top=Math.round(Math.max(K.offsetHeight/2+4,r.top-area.top-17-K.offsetHeight/2))+'px';this.knob.style.transform='translate(0,'+-Math.round(r.width*.39)+'px)';}
    else if(this.moveId===null)this.knob.style.transform='';
    this.paintSprint();
  }
  sync() {
    const down=new Set(); let held=this.mouseAim;
    this.fire=this.mouseFire;this.eye=false;
    for(const p of this.points.values()){
      if(p.kind==='freelook')this.eye=true;
      down.add(p.el);
      if(p.kind==='fire')this.fire=true;
      if(p.kind==='aim')held=true;
    }
    this.aimHeld=!!held;this.aim=settings.hold ? held : this.latchedAim;
    for(const b of document.querySelectorAll('#battle-zone button[data-action]')){
      b.classList.toggle('on',b.id==='aimb' && !this.knifeOut && !this.nadeOut ? this.aim : down.has(b));   // 拿着刀时开镜键 = 刺, 拿着手雷 = 低抛, 不按住就不亮
    }
    this.paintSprint();
  }
  resetStick(){
    this.moveId=null;this.mx=this.mz=0;this.sprintTouch=false;
    this.stick.classList.remove('moving');this.knob.style.transform='';
  }
  reset(){
    if(this.centering)this.recenter(false);
    this.mouseButtons=0;this.mouseAt=this.pointerMove=null;this.skipMoves=0;this.lastBig=false;this.moveAvg=0;
    const active=[...this.points];this.points.clear();clearTimeout(this.knifeHold);clearTimeout(this.medHold);clearTimeout(this.nadeHold);clearTimeout(this.scopeHold);clearTimeout(this.tacHold);this.tacHold=0;this.breathHold=this.breathLatch=false;this.knifeHold=this.medHold=this.nadeHold=this.scopeHold=0;this.wheel=this.slide=null;
    for(const [id,p] of active) if(p.el.hasPointerCapture?.(id))p.el.releasePointerCapture(id);
    this.leanTarget=0;this.leanFine=false;this.leanMagnitude=5;this.leanKeyDown=false;this.leanPointer=null;
    this.keys={}; this.actions=[]; this.lookX=this.lookY=this.headX=this.headY=0;
    this.cancelFire=this.cancelAim=true;this.aimPressed=false;this.nextWheel=0;this.help.hidden=!this.enabled;
    this.sprint=this.sprintToggle=this.latchedAim=this.mouseAim=this.mouseFire=this.firePressed=false;
    this.resetStick();this.setRunLock(false);this.sync();
    window.removeEventListener('devicemotion',this.motion);this.gyro.reset();this.gyro.angle=spinAngle();
    if(this.enabled && isTouch && settings.gyro && !document.hidden)window.addEventListener('devicemotion',this.motion);
  }
  poll(){
    const k=this.keys;
    if(this.moveId===null){this.mx=Number(!!k.right)-Number(!!k.left);this.mz=Number(!!k.forward)-Number(!!k.back);if(this.runLock){if(k.forward||k.back||k.left||k.right)this.setRunLock(false);else{this.mx=0;this.mz=1;}}}
    const leanKeys=!!(k.leanleft||k.leanright);if(leanKeys){this.leanTarget=(Number(!!k.leanright)-Number(!!k.leanleft))*this.leanMagnitude;this.leanFine=this.leanMagnitude<5;}else if(this.leanKeyDown)this.leanTarget=0;this.leanKeyDown=leanKeys;
    this.sprint=!!(k.sprint || this.sprintToggle || this.sprintTouch || this.runLock);
    // 快速点射可能在同一个渲染间隔内完成。按下沿只交给模拟一次。
    const g=this.gyro.take(this.turned);if(!settings.gyro)g.x=g.y=0;   // 「开镜时」由 raid.js 按真开没开镜判断 (拿刀时开镜键 = 刺)
    const packet={actions:this.actions,lookX:this.lookX,lookY:this.lookY,headX:this.headX,headY:this.headY,looking:this.looking,gyroX:g.x,gyroY:g.y,pressed:this.firePressed,
      shoot:this.fire||this.firePressed,cancelFire:this.cancelFire,
      aimHeld:this.aimHeld||this.aimPressed,cancelAim:this.cancelAim};
    this.actions=[];this.lookX=this.lookY=this.headX=this.headY=0;this.firePressed=this.cancelFire=this.aimPressed=this.cancelAim=false;return packet;
  }
}
