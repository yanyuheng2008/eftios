// workbenchView.js - 改装界面, 照 PC 离线端 CommonUIScene (level44) 的「Weapon Modding Screen」和「EditBuildScreen」还原。
// 布局数值来自 tools/eft_ui_layout.py 导出的 analysis/workbench/eft/*.json, 贴图来自 tools/export_modding_ui.py (assets/frontend/modding/)。
// 中间是可旋转缩放的枪, 每个槽: 枪上的挂点图标 + 连线 + 沿椭圆摆的 64×64 方块, 点方块弹出能装的件; 左下角属性面板, 选中一件时先显示属性变化。
// 画布按原版 1080 高缩放; 手机屏幕矮, 缩放不低于 .7 (移动端适配: 槽位要能用手指点)。属性和拆装规则在 gunstats.js / workshop.js。
import { el, fmt } from './ui.js';
import { ITEMS } from './items.js';
import { sockets, mounted, capacity, incomplete, signature, treeOf, withPart, feed, MAG, ammoType, buildIssue } from './itemTree.js';
import { benchModel, drawBench, benchAnchors } from './itemicons.js';
import { gunStats, conflictOf, RANGES } from './gunstats.js';
import { fitsSlot } from './workshop.js';
import { placeSlots, stations, connector, CELL } from './benchLayout.js';
import { loadWeights, WEIGHTS } from './weight.js';
import { openItemInfo, closeItemInfo } from './itemInfo.js';
import { INFO, infoOf, loadItemInfo } from './itemInfoRows.js';
import { gearSlotName } from './gearMods.js';
import { magAmount } from './magcheck.js';
import { loadBallistics, BALLISTICS } from './ballistics.js';
import { benchSound, warmBenchSounds } from './benchSounds.js';
import { loadBuilds, saveBuild, deleteBuild, stockBuild, fullBuilds } from './weaponBuilds.js';
import { loadAssembleUI, openAssemble } from './pcAssembleView.js';

const ART='./assets/frontend/modding/';
// 官方中文 (ch.json MOD_*), 本地化里没有的按同一叫法补
const names={magazine:'弹匣',stock:'枪托',pistol_grip:'握把',pistolgrip:'握把',barrel:'枪管',muzzle:'膛口',handguard:'护木',gas_block:'导气箍',reciever:'机匣',
  sight_rear:'照门',sight_front:'准星',scope:'瞄准镜',foregrip:'前握把',mount:'基座',bipod:'两脚架',charge:'拉机柄',tactical:'战术配件',trigger:'扳机',hammer:'击锤',catch:'卡笋',stock_axis:'枪托转轴',launcher:'榴弹发射器'};
const slotKey=slot=>slot.replace(/^mod_/,'').replace(/_akms$/,'').replace(/_\d+$/,'');
const label=slot=>names[slotKey(slot)] || gearSlotName(slot) || slotKey(slot);
const GLYPH=new Set(['barrel','bipod','catch','charge','flashlight','foregrip','gas_block','hammer','handguard','launcher','magazine','mount','muzzle','pistol_grip','pistolgrip','reciever','scope','sight_front','sight_rear','silencer','stock','tactical','trigger']);
const glyph=slot=>{const k=slotKey(slot);if (/_plate$/i.test(slot)) return './assets/frontend/iteminfo/icon_armor_plate.png';return ART+'mod_'+(GLYPH.has(k)?k:k==='stock_axis'?'stock':'mount')+'.png';};
const CLASSES=[['vital','基础部件','vital'],['func','功能模块','tactical'],['gear','装备配件','gear']];
const kindOf=d=>typeof d?.cls==='string' ? d.cls : 'gear';   // 插板 / 头盔附件的 cls 是防弹等级 (数字), 归「装备配件」
const classOf=s=>kindOf(ITEMS[s.child?.id || s.slot.allow[0]]);
const short=it=>ITEMS[it.id].short || ITEMS[it.id].name;
// “M4标准”等短名看不出是哪一层护木。装下挂时写全需要先拆的件。
const clashNote=([kept,incoming])=>ITEMS[incoming.id].tube ?
  '无法同时安装，请先拆下'+ITEMS[kept.id].name : '无法同时安装 '+short(kept)+' 和 '+short(incoming);
const route=s=>s.path.join('/');
const rounds=it=>magAmount(it);   // 战局里没检查过的弹匣不写准数
const partAmount=it=>ITEMS[it.id].tube ? (it.rounds?.length?'1/1':'0/1') : ITEMS[it.id].mag ? rounds(it) : '';
// 属性面板 [图标, 名称 (ch.json), 取值, 显示, 属性条范围, 越小越好]
const CHARS=[
  ['Weight','重量',s=>s.weight,v=>v.toFixed(2)+' kg',null,true],
  ['Ergonomics','人机工效',s=>s.ergo,v=>String(Math.round(v*10)/10),RANGES.ergo,false],
  ['CenterOfImpact','精准度',s=>s.moa,v=>v.toFixed(2)+' MOA',RANGES.moa,true],
  ['SightingRange','瞄准射程',s=>s.sight,v=>String(Math.round(v)),RANGES.sight,false],
  ['Recoil_Up','垂直后坐力',s=>s.up,v=>String(Math.round(v)),RANGES.up,true],
  ['Recoil_Back','水平后坐力',s=>s.back,v=>String(Math.round(v)),RANGES.back,true],
  ['Velocity','膛口初速',s=>s.velocity,v=>Math.round(v)+' 米/秒',RANGES.velocity,false],
];
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));

function text(tag,cls,copy){const node=el(tag,cls);node.textContent=copy;return node;}
function button(cmd,copy,fn,cls='',icon='') {
  const b=text('button','wbm-btn '+cls,copy);b.type='button';b.dataset.wb=cmd;b.onclick=fn;
  if (icon) {const i=el('i');i.style.backgroundImage='url('+ART+icon+'.png)';b.prepend(i);}
  return b;
}
const copyTree=tree=>JSON.parse(JSON.stringify(tree));
const draftOf=(gun,tree)=>{const grow=t=>Object.fromEntries(Object.entries(t).map(([slot,[id,sub]])=>[slot,{id,mods:grow(sub)}]));return {id:gun,mods:grow(tree)};};

export function openWorkbench({root,shell,item,bench,picture,balance,buyPart,partOffer,supply,presets=false,onChange,onClose}) {
  const def=ITEMS[item.id], raid=bench.raid;
  const toastBox=document.getElementById('toast');if (toastBox) toastBox.style.display='none';
  const panel=el('section','wbm');panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','true');panel.setAttribute('aria-label','武器改装');panel.dataset.place=raid?'raid':'stash';
  shell.inert=true;
  const view=el('div','wbm-view');
  const canvas=el('canvas','wbm-canvas');canvas.setAttribute('aria-label','拖动旋转模型');
  const lines=document.createElementNS('http://www.w3.org/2000/svg','svg');lines.setAttribute('class','wbm-lines');
  const bones=el('div','wbm-bones'), slots=el('div','wbm-slots');
  const head=el('header','wbm-head'), caption=el('div','wbm-cap'), sub=el('div','wbm-sub'), toggles=el('div','wbm-toggles');
  head.append(caption,sub,toggles);
  const ctx=el('div','wbm-ctx'), chars=el('aside','wbm-chars'), notice=el('div','wbm-attention'), ready=el('div','wbm-ready'), msg=el('div','wbm-msg'), menu=el('div','wbm-menu'), sheet=el('div','wbm-sheet'), ops=el('div','wbm-ops'), pop=el('div','wbm-pop');
  msg.setAttribute('role','status');menu.hidden=sheet.hidden=ready.hidden=notice.hidden=ops.hidden=pop.hidden=true;
  const money=text('span','wbm-money',''), loader=el('div','wbm-loader'), back=button('close','返回',()=>mode==='build'?leaveBuilds():finish(),'wbm-back');
  view.append(canvas,lines,bones,slots,chars,head,ctx,money,loader,notice,ready,msg,back,ops,menu,pop,sheet);panel.append(view);root.append(panel);

  const show={vital:true,func:true,gear:true}, coarse=matchMedia('(pointer: coarse)').matches;
  let mode='mod', draft=null, buildName='', buildId=null, savedTree='', onlyOwned=false, purchasing=false;
  let rec=null, anchors=new Map(), centers=new Map(), project=null, closed=false, angle=Math.PI, tilt=0, zoom=1, modelKey='', version=0;
  let chosen='', picked=null, preview=null, confirm='', touch=coarse, W=1920, H=1080, k=1, places=new Map(), msgTimer=0, panelOpen=null, shopOpen='';
  const subject=()=>mode==='build'?draft:item;
  const all=()=>Array.from(sockets(subject()));
  const visible=()=>all().filter(s=>show[classOf(s)]);

  // ---------- 尺寸 ----------
  function blocked() {
    const c=chars.getBoundingClientRect(), v=view.getBoundingClientRect(), box=n=>{const r=n.getBoundingClientRect();return {x:(r.left-v.left)/k,y:(r.top-v.top)/k,w:r.width/k,h:r.height/k};};
    const out=[box(back),{x:W/2-240,y:0,w:480,h:head.offsetHeight-22},box(ctx)];
    if (toggles.offsetWidth) out.push(box(toggles));
    if (c.width) out.push(box(chars));
    if (money.textContent) out.push(box(money));
    for (const n of [notice,ready]) if (!n.hidden) out.push(box(n));
    return out.filter(r=>r.w && r.h);
  }
  function fit() {
    const w=panel.clientWidth, h=panel.clientHeight;if (!w || !h) return;
    const n=visible().length;
    for (const min of [.7,.62,.55]) {   // 矮屏幕: 先按 .7, 槽位多得摆不下再缩小一点
      k=Math.max(h/1080,min);W=w/k;H=h/k;
      view.style.width=W+'px';view.style.height=H+'px';view.style.transform='scale('+k+')';
      panel.classList.toggle('compact',H<900);panel.classList.toggle('narrow',W<1000);panel.classList.toggle('tall',H>W);panel.classList.toggle('touch',coarse || H<900);
      if (panelOpen==null) panelOpen=H>=900 && W>=1000;
      chars.classList.toggle('closed',!panelOpen);
      // 密集配装优先给单圈让出空间，避免预设栏把第二圈挤到枪身上。
      if (h/1080>=min || stations(W,H,n,blocked(),[5,8],[1.36]).length>=n) break;
    }
    paint();arrange();
  }
  const resize=new ResizeObserver(fit);resize.observe(panel);

  // ---------- 枪 ----------
  function paint() {
    if (closed) return;
    project=drawBench(canvas,rec,angle,tilt,zoom,chosen || null,{res:k*Math.min(devicePixelRatio||1,2),fit:H<900?[.46,.3]:[.44,.36],dy:25/H}) || null;
    wire();
  }
  const boneAt=r=>{const a=anchors.get(r), p=a && project?.(a);return p ? [clamp(p[0],14,W-14),clamp(p[1],14,H-14)] : [W/2,H/2+25];};
  function wire() {
    lines.setAttribute('viewBox','0 0 '+W+' '+H);
    const list=[...bones.children];
    let path='', active='', ends='';
    for (const node of list) {
      const [x,y]=boneAt(node.dataset.route), s=places.get(node.dataset.route);
      node.style.transform='translate('+x+'px,'+y+'px)';
      if (!s) continue;
      const [sx,sy]=connector(s,x,y);
      const d='M'+x.toFixed(1)+' '+y.toFixed(1)+'L'+sx.toFixed(1)+' '+sy.toFixed(1);
      if (chosen?node.dataset.route===chosen:node.classList.contains('on')) active=d;
      else path+=d;
      ends+='<circle cx="'+sx.toFixed(1)+'" cy="'+sy.toFixed(1)+'" r="4"/>';
    }
    lines.innerHTML='<path d="'+path+'"/>'+(active?'<path class="on" d="'+active+'"/>':'')+ends;
  }
  function arrange() {
    // 方块放枪的上边还是下边, 看这件东西本身在枪身轴线的哪一侧 (弹匣、握把、前握把在下), 空槽看挂点
    const list=[...slots.children], at0=list.map(n=>boneAt(n.dataset.route)), axis=at0.length ? at0.map(p=>p[1]).sort((a,b)=>a-b)[at0.length>>1] : H/2;
    const points=list.map((n,i)=>{const c=centers.get(n.dataset.route), p=(c && project?.(c)) || at0[i];return {x:at0[i][0],y:at0[i][1],down:p[1]>axis+6};});
    const at=placeSlots(points,W,H,blocked());places=new Map();
    list.forEach((n,i)=>{const p=at[i];n.hidden=!p;if (p) {places.set(n.dataset.route,p);n.style.transform='translate('+p.x+'px,'+p.y+'px)';}});
    panel.dataset.hiddenSlots=String(at.filter(p=>!p).length);
    wire();if (!menu.hidden) placeMenu();
  }
  function model() {
    const it=subject(), key=signature(it);
    if (key===modelKey) {paint();arrange();return;}
    modelKey=key;const id=++version;
    panel.dataset.ready='false';loader.hidden=false;
    benchModel(it).then(r=>{
      if (closed || id!==version) return;
      rec=r;({anchors,centers}=benchAnchors(it,r));loader.hidden=true;paint();arrange();panel.dataset.ready='true';
      panel.dataset.triangles=String((r?.geo.index.count || 0)/3);
    }).catch(e=>{if (closed || id!==version) return;console.warn('workbench',e);rec=null;loader.hidden=true;modelKey='';paint();arrange();say('预览暂不可用',false);});
  }

  // ---------- 属性面板 ----------
  function drawChars() {
    const now=gunStats(subject()), next=preview ? gunStats(preview) : null, base=gunStats({id:item.id===subject().id?item.id:subject().id,mods:{}});
    if (!now) {chars.hidden=true;return;}
    const box=el('div','wbm-char-box');
    const dur=subject().dur ?? 100;
    const row=(icon,name,value,bar,delta='')=>{
      const r=el('div','wbm-char');r.dataset.char=icon;
      if (bar) r.append(...bar);
      const i=el('i');i.style.backgroundImage='url('+ART+icon+'.png)';
      const v=text('b','',value);if (delta) v.append(delta);
      r.append(i,text('span','',name),v);return r;
    };
    const seg=(cls,a,b)=>{const n=el('u',cls);n.style.left=Math.min(a,b)*100+'%';n.style.width=Math.abs(b-a)*100+'%';return n;};
    box.append(row('Durability','耐久度',Math.round(dur)+' / 100',[seg('full',0,dur/100)]));
    for (const [icon,name,get,show,range,less] of CHARS) {
      const v=get(now), b=icon==='CenterOfImpact' ? now.moaBase : get(base), n=next ? get(next) : v, at=x=>range ? clamp((x-range[0])/(range[1]-range[0]),0,1) : 0;
      const bars=range ? [seg('full',0,Math.min(at(v),at(b))),seg((less?v<=b:v>=b)?'plus':'minus',at(b),at(v))] : [];
      let delta='';
      if (next && show(n)!==show(v)) {
        const good=less ? n<v : n>v, d=n-v;
        if (range) bars.push(seg('compare '+(good?'plus':'minus'),at(v),at(n)));
        delta=text('em',good?'plus':'minus',' ('+(d>0?'+':'−')+show(Math.abs(d)).replace(/ .*/,'')+')');
      }
      box.append(row(icon,name,show(v),bars,delta));
    }
    const g=ITEMS[subject().id], ammo=now.ammo, pc=infoOf(subject()).a || {}, modes=pc.fire;   // 射击模式 / 射速和详情窗一样取离线端模板 (物品说明没载完先用目录里的)
    for (const [icon,name,value] of [['bFirerate','射击模式',modes ? modes.includes('fullauto') ? modes.length>1 ? '全自动 / 单发' : '全自动' : '单发' : g.auto?'全自动 / 单发':'单发'],['ammoCaliber','口径',(ammo?.name || '').match(/^[\d.,/]+\s*[xX×/]?\s*\S*?(毫米|mm|号|ACP|WM|BLK|TKM)?(?=\s)/)?.[0] || ammo?.short || g.ammo || '—'],
      ['bFirerate','射速',(pc.rpm || g.rpm || '—')+' 发/分'],['bEffDist','有效射程',(now.eff || '—')+' 米']]) {const r=row(icon,name,value);r.classList.add('small');box.append(r);}
    const flip=el('button','wbm-flip');flip.type='button';flip.dataset.wb='chars';flip.setAttribute('aria-label',panelOpen?'收起属性':'展开属性');
    flip.onclick=()=>{panelOpen=!panelOpen;chars.classList.toggle('closed',!panelOpen);drawChars();arrange();};
    chars.hidden=false;chars.replaceChildren(box,flip);
  }
  // 手机上属性面板常常收着: 弹出菜单底部用一行字说明变化
  function brief(next) {
    const a=gunStats(subject()), b=gunStats(next), out=el('p','wbm-brief');if (!a || !b) return out;   // 护甲、头盔没有枪的属性
    for (const [,name,get,show,,less] of CHARS) {
      const x=get(a), y=get(b);if (show(x)===show(y)) continue;
      out.append(text('span',(less?y<x:y>x)?'plus':'minus',name+' '+(y>x?'+':'−')+show(Math.abs(y-x))));
    }
    if (!out.children.length) out.append(text('span','','属性不变'));
    return out;
  }
  function look(next) {preview=next;drawChars();}

  // ---------- 消息 ----------
  function clearAction() {
    clearTimeout(msgTimer);msg.classList.remove('show');msg.textContent='';confirm='';
    for (const b of sheet.querySelectorAll('[data-wb=delete-build][data-confirm]')) {
      delete b.dataset.confirm;b.textContent='删除预设';
    }
  }
  function say(copy,ok=true) {
    msg.textContent=copy;msg.classList.toggle('warn',!ok);msg.classList.add('show');clearTimeout(msgTimer);
    msgTimer=setTimeout(()=>{if (mode==='build') clearAction();else msg.classList.remove('show');},4200);
  }
  // 装上 / 拆下以后枪会变大, 旁边有东西挡着 (workshop.js 的 rework)
  const noRoom=no=>{const tight=bench.tight;bench.tight=false;return tight?'改完以后占的格子变多，原地放不下，请先把旁边的东西挪开':no;};
  function result(ok,yes,no,sound='') {
    confirm='';
    if (ok) {if (sound) benchSound(sound);onChange(balance);closeMenu();render();}
    say(ok?yes:noRoom(no),!!ok);
  }

  // ---------- 弹出菜单 ----------
  const soundOf=id=>{const d=ITEMS[id];return d.cat==='magazine'?'mag':kindOf(d);};
  function closeMenu() {menu.hidden=pop.hidden=true;chosen='';picked=null;preview=null;for (const n of slots.children) n.setAttribute('aria-expanded','false');}
  function cell(cmd,d,it,{note='',icon='',lock=false,key=d?.key}={}) {
    const b=el('button','wbm-cell');b.type='button';b.dataset.wb=cmd;if (key) b.dataset.key=key;b.classList.toggle('locked',lock);
    if (d) {b.append(picture(d,false,it),text('span','wbm-name',it ? short(it) : d.short || d.name));b.title=d.name;}
    else b.append(text('span','wbm-name','空'));
    if (note) b.append(text('small','',note));
    if (icon) {const i=el('i');i.style.backgroundImage='url('+ART+icon+'.png)';b.append(i);}
    return b;
  }
  // 触屏先选中看属性变化, 再点一次 (或点下方按钮) 才动手; 鼠标悬停就能对比, 直接点就装
  function wireCell(b,act,{next=null,info='',verb='装上',ask=false,why=''}={}) {
    const select=()=>{
      picked=b;for (const n of menu.querySelectorAll('.wbm-cell')) n.classList.toggle('picked',n===b);
      const foot=menu.querySelector('.wbm-foot');foot.replaceChildren(text('strong','',b.title || '空槽'),text('span','',why || info));
      if (why) foot.lastChild.className='warn';
      if (next) {look(next);foot.append(brief(next));}
      if (act && !why) foot.append(button('apply',verb,act,'wbm-apply'));
      placeMenu();
    };
    b.onclick=()=>{
      if (why) {select();return say(why,false);}
      if ((touch || ask) && picked!==b) return select();
      act();
    };
    b.onpointerenter=e=>{if (e.pointerType==='mouse' && next) look(next);};
    b.onpointerleave=e=>{if (e.pointerType==='mouse' && next && picked!==b) look(null);};
    if (b.dataset.key) holdable(b,()=>inspect({id:b.dataset.key,mods:{}}));
    if (act && !why && !ask && b.dataset.wb==='install') draggable(b,act);
    return b;
  }
  // 右键 / 手机长按
  function holdable(node,fn) {
    let timer=0, from=null;const stop=()=>{clearTimeout(timer);timer=0;};
    node.oncontextmenu=e=>{e.preventDefault();stop();if (!touch) fn(e.clientX,e.clientY);};
    node.addEventListener('pointerdown',e=>{delete node.dataset.held;if (e.pointerType==='mouse') return;from=[e.clientX,e.clientY];stop();timer=setTimeout(()=>{timer=0;node.dataset.held='1';fn(from[0],from[1]);},450);});
    node.addEventListener('pointermove',e=>{if (timer && Math.hypot(e.clientX-from[0],e.clientY-from[1])>9) stop();});
    for (const t of ['pointerup','pointercancel','pointerleave']) node.addEventListener(t,stop);
    node.addEventListener('click',e=>{if (node.dataset.held) {delete node.dataset.held;e.stopImmediatePropagation();e.preventDefault();}},true);
  }
  // 把列表里的件拖到槽位或枪上就装 (触屏: 横着拖出来; 竖着划是滚动列表)
  function draggable(b,act) {
    let from=null, ghost=null;
    const end=()=>{ghost?.remove();ghost=null;from=null;panel.classList.remove('dragging');};
    b.addEventListener('pointerdown',e=>{if (e.button) return;from=[e.clientX,e.clientY,e.pointerId];});
    b.addEventListener('pointermove',e=>{
      if (!from || e.pointerId!==from[2]) return;
      if (!ghost) {
        if (Math.hypot(e.clientX-from[0],e.clientY-from[1])<8) return;
        b.setPointerCapture(e.pointerId);ghost=b.cloneNode(true);ghost.className='wbm-cell wbm-ghost';delete ghost.dataset.wb;view.append(ghost);panel.classList.add('dragging');benchSound('pick');
      }
      const v=view.getBoundingClientRect();ghost.style.transform='translate('+((e.clientX-v.left)/k-32)+'px,'+((e.clientY-v.top)/k-32)+'px)';
    });
    b.addEventListener('pointerup',e=>{
      if (!ghost) {from=null;return;}
      end();b.dataset.held='1';setTimeout(()=>delete b.dataset.held,60);
      const hit=document.elementFromPoint(e.clientX,e.clientY);
      if (hit===canvas || hit?.closest('.wbm-slot')?.dataset.route===chosen) act();
    });
    b.addEventListener('pointercancel',end);
  }
  function popup(x,y,rows) {
    const v=view.getBoundingClientRect();benchSound('context');
    pop.replaceChildren(...rows.map(([cmd,copy,fn,off])=>{const b=button(cmd,copy,()=>{pop.hidden=true;fn();});b.disabled=!!off;return b;}));pop.hidden=false;
    pop.style.left=clamp((x-v.left)/k,6,W-pop.offsetWidth-6)+'px';pop.style.top=clamp((y-v.top)/k,6,H-pop.offsetHeight-6)+'px';
  }
  function slotMenu(r,x,y) {
    const s=all().find(q=>route(q)===r);if (!s) return;
    const lock=mode==='mod' && bench.blocked(s);closeMenu();drawChars();
    popup(x,y,[['pop-inspect','查看',()=>inspect(s.child),!s.child],['pop-swap',s.child?'更换':'安装',()=>openSlot(r)],
      ['pop-remove','拆下',()=>mode==='build'?setDraft(s,null):result(bench.change(item,s),'已拆下 '+short(s.child),'空间不足，配件仍在原处',soundOf(s.child.id)),!s.child || lock]]);
  }
  // 检视: 和仓库、战局背包同一个详情窗 (itemInfo.js)
  const inspect=it=>openItemInfo(it,{picture,owned:()=>[...bench.rows()].map(r=>r.item)});
  function closeSheet() {clearAction();sheet.hidden=true;panel.scrollTop=panel.scrollLeft=0;}
  function openSlot(r) {
    if (chosen===r && !menu.hidden) {closeMenu();drawChars();paint();return;}
    const s=all().find(x=>route(x)===r);if (!s) return;
    if (r!==shopOpen) shopOpen='';ops.hidden=true;benchSound('list');
    closeMenu();chosen=r;menu.hidden=false;menu.replaceChildren();
    for (const n of slots.children) n.setAttribute('aria-expanded',String(n.dataset.route===r));
    const title=el('div','wbm-menu-head'), grid=el('div','wbm-grid'), foot=el('div','wbm-foot');
    title.append(text('strong','',label(s.name)+(s.slot.required?' · 必需':'')),text('span','',s.child?ITEMS[s.child.id].name:'空'));
    menu.append(title,grid,foot);
    if (mode==='build') buildCells(s,grid); else modCells(s,grid);
    if (!grid.children.length) grid.append(text('p','wbm-none',mode==='build'?'没有可用的零件':raid?'随身没有能装的配件':'仓库里没有能装的配件'));
    const lock=mode==='mod' && bench.blocked(s);
    if (lock) {foot.replaceChildren(text('span','warn',lock));}
    if (mode==='mod' && ITEMS[s.child?.id]?.tube) {
      if (raid) foot.append(text('span','','点当前武器切换下挂，按换弹装填'));
      else if (!s.child.rounds?.length && !grid.querySelector('[data-wb=tube-load]')) {
        const ammo=ITEMS[s.child.id].tube.ammo.map(id=>ITEMS[id]?.short).filter(Boolean);
        foot.replaceChildren(text('span','','缺少适用榴弹 · '+ammo.join(' / ')));
      }
    }
    placeMenu();drawChars();paint();
  }
  function tubeCells(part,grid) {
    const loaded=part.rounds?.[0], verb=loaded?'退弹':'装填';
    const ids=loaded?[loaded.id]:new Set(Array.from(bench.looseRounds(ITEMS[part.id].tube.ammo),row=>row.item.id));
    for (const id of ids) {
      const d=ITEMS[id];if (!d) continue;
      const b=cell(loaded?'tube-unload':'tube-load',d,null,{note:verb});
      grid.append(wireCell(b,()=>result(bench.changeTubeRound(item,part,loaded?null:id),
        short(part)+(loaded?' 已退出 ':' 已装入 ')+d.short,loaded?'空间不足或装配已变化，未退弹':'库存或装配已变化，未装填','mag'),
        {info:short(part)+' · '+partAmount(part),verb}));
    }
  }
  function modCells(s,grid) {
    const lock=bench.blocked(s);
    if (s.child) grid.append(wireCell(cell('remove',null,null),()=>result(bench.change(item,s),'已拆下 '+short(s.child),'空间不足，配件仍在原处',soundOf(s.child.id)),
      {next:withPart(item,s.path,null),info:'拆下 '+ITEMS[s.child.id].name,verb:'拆下',why:lock || ''}));
    if (!raid && ITEMS[s.child?.id]?.tube) tubeCells(s.child,grid);
    for (const row of bench.options(item,s).sort((a,b)=>!!(a.block||a.clash)-!!(b.block||b.clash) || (b.item.loaded||0)-(a.item.loaded||0))) {
      const part=row.item, d=ITEMS[part.id], from=row.path.length?short(row.path.at(-1)):row.grid.name || '仓库';
      const why=row.clash ? clashNote(row.clash) : row.block || '';
      grid.append(wireCell(cell('install',d,part,{note:partAmount(part),lock:!!why}),
        ()=>result(bench.change(item,s,part),'已装上 '+short(part),'无法替换，请检查旧件存放空间',soundOf(part.id)),{next:withPart(item,s.path,part),info:from,verb:s.child?'替换':'装上',why}));
    }
    if (!buyPart) return;
    const mine=grid.querySelectorAll('[data-wb=install]').length, offers=s.slot.allow.map(id=>ITEMS[id]).filter(d=>fitsSlot(item,s,{id:d.key})).map(d=>({d,q:partOffer?.(d.key),clash:conflictOf(item,s,{id:d.key})})).filter(r=>r.q && !r.q.locked && !r.q.soldOut);
    if (!offers.length) return;
    if (shopOpen!==route(s)) {   // 离线端这里只列自己有的件; 本作能直接买, 在售的收成一格, 点开再列
      const c=cell('shop',null,null,{note:offers.length+' 种',icon:'not_in_equipment_icon_customer'});c.querySelector('.wbm-name').textContent='商人在售';c.title='商人在售 '+offers.length+' 种';
      c.onclick=()=>{shopOpen=route(s);benchSound('pick');const r=chosen;chosen='';openSlot(r);};grid.append(c);
      if (!mine) menu.querySelector('.wbm-foot').replaceChildren(text('span','',raid?'':'仓库里没有能装的件'));
      return;
    }
    for (const {d,q,clash} of offers.sort((a,b)=>!!a.q.locked-!!b.q.locked || (a.d.mag||0)-(b.d.mag||0) || a.q.price-b.q.price)) {
      const why=clash?clashNote(clash):balance<q.price?'余额不足':'';
      grid.append(wireCell(cell('buy',d,null,{note:'₽'+fmt(q.price),icon:q.locked?'icon_lock_small':'not_in_equipment_icon_customer',lock:!!why}),()=>{
        const left=buyPart(d.key);
        if (left!=null) balance=left;
        result(left!=null,'已从 '+q.dealer+' 购入 '+(d.short||d.name)+'，在同一个槽里点它就能装上','仓库空间或余额不足，未扣款');
      },{next:withPart(item,s.path,{id:d.key,mods:{}}),info:q.dealer+' · ₽ '+fmt(q.price)+(d.mag?' · '+d.mag+' 发':''),verb:'购买',ask:true,why}));
    }
  }
  function placeMenu() {
    const s=places.get(chosen);if (!s || menu.hidden) return;
    const cols=Math.min(W<1000?5:8,Math.max(3,Math.ceil(Math.sqrt(menu.querySelectorAll('.wbm-cell').length*1.8))));
    menu.style.width=cols*69+15+'px';menu.style.maxHeight='';
    const w=menu.offsetWidth, cap=H<900?H:440, room=Math.min(cap,H-s.y-CELL.h-14), above=Math.min(cap,s.y-14), h=Math.min(menu.scrollHeight,Math.max(room,above)), below=room>=h || room>=above;
    menu.style.maxHeight=Math.max(Math.min(cap,H*.45),below?room:above)+'px';   // 桌面最多 440 高 (约 5 行), 别把枪全挡住
    const real=menu.offsetHeight;
    menu.style.left=clamp(s.x-5,8,W-w-8)+'px';menu.style.top=clamp(below?s.y+CELL.h+8:s.y-real-8,8,H-real-8)+'px';
  }

  // ---------- 预设 (EditBuildScreen) ----------
  const stockGuns=()=>[...bench.rows()].filter(r=>ITEMS[r.item.id].build);
  // 同型号有几把时: 正在改的那把优先, 不然取缺件最少的
  const bestGun=(id,tree)=>stockGuns().filter(r=>r.item.id===id && bench.isBuildGun(r.item)).map(r=>({gun:r.item,lack:bench.planBuild(r.item,tree).missing.length})).sort((a,b)=>a.lack-b.lack || (b.gun===item)-(a.gun===item))[0] || null;
  const target=()=>item.id===draft.id && bench.isBuildGun(item)?item:bestGun(draft.id,treeOf(draft))?.gun || null;
  const planNow=()=>{const gun=target(),tree=treeOf(draft);return gun ? {gun,...bench.planBuild(gun,tree)} : {gun:null,missing:[],invalid:buildIssue(draft.id,tree)};};
  function enterBuilds() {
    if (!bench.isBuildGun(item)) return say(bench.worn(item)?'您不能对装备中的武器编辑预设':'请先将武器放入仓库',false);
    clearAction();mode='build';draft=draftOf(item.id,treeOf(item));buildName='';buildId=null;savedTree='';closeMenu();render();fit();
  }
  function leaveBuilds() {clearAction();mode='mod';draft=null;sheet.hidden=true;confirm='';closeMenu();render();fit();}
  function loadDraft(b) {confirm='';draft=draftOf(b.gun,copyTree(b.tree));buildName=b.stock?'':b.name;buildId=b.stock?null:b.id;savedTree=signature(draft);closeSheet();closeMenu();render();}
  function setDraft(s,part) {
    clearAction();
    if (part && s.child?.id===part) {closeMenu();drawChars();paint();return;}   // 点击当前件不拆已装的子树
    confirm='';
    const owner=s.path.slice(0,-1).reduce((it,n)=>it.mods[n],draft);
    if (part) owner.mods[s.name]={id:part,mods:{}}; else delete owner.mods[s.name];
    benchSound(part?soundOf(part):'gear');closeMenu();render();
  }
  function buildCells(s,grid) {
    const held=new Map(),{gun,pulls}=planNow(),count=(it,n=1)=>{
      if (s.name===MAG && it.loaded && ammoType(it)!==ITEMS[draft.id].ammo) return;
      held.set(it.id,(held.get(it.id)||0)+n);
    };
    for (const r of bench.rows()) if (ITEMS[r.item.id].piece && r.grid?.canMove(r.item) && !bench.busy(r.item) &&
        ![...mounted(r.item)].some(p=>bench.busy(p))) count(r.item);
    if (gun) for (const it of mounted(gun)) count(it);
    if (pulls) for (const it of pulls.keys()) for (const child of mounted(it)) count(child);
    // 别的槽已选的件不再重复计数；替换当前槽时本槽的整棵树都可以取回。
    const free=new Set(s.child?[s.child,...mounted(s.child)]:[]);
    for (const it of mounted(draft)) if (!free.has(it)) count(it,-1);
    if (s.child) grid.append(wireCell(cell('remove',null,null),()=>setDraft(s,null),{next:withPart(draft,s.path,null),info:'留空',verb:'拆下'}));
    const list=s.slot.allow.map(id=>ITEMS[id]).filter(d=>d && fitsSlot(draft,s,{id:d.key})).map(d=>({d,n:Math.max(0,held.get(d.key)||0),q:partOffer?.(d.key)}));
    for (const {d,n,q} of list.sort((a,b)=>b.n-a.n || !!a.q?.locked-!!b.q?.locked || a.d.price-b.d.price)) {
      if (onlyOwned && !n) continue;
      const clash=conflictOf(draft,s,{id:d.key}), why=clash?clashNote(clash):'';
      grid.append(wireCell(cell('install',d,null,{note:n?'×'+n:'',icon:n?'':q && !q.locked && !q.soldOut?'not_in_equipment_icon_customer':'not_in_equipment_icon_no',lock:!!why}),()=>setDraft(s,d.key),
        {next:s.child?.id===d.key?draft:withPart(draft,s.path,{id:d.key,mods:{}}),info:n?'仓库 / 随身有 '+n+' 件':q && !q.locked && !q.soldOut?q.dealer+' 有售 · ₽ '+fmt(q.price):supply?'选入预设后可查询市场报价':'没有这个零件',verb:s.child?'替换':'装上',why}));
    }
  }
  function openSheet(title,rows,foot=[]) {
    clearAction();
    const box=el('div','wbm-sheet-box'), headline=el('div','wbm-sheet-head');
    headline.append(text('strong','',title),button('sheet-close','关闭',closeSheet));
    const list=el('div','wbm-sheet-list');list.append(...rows);box.append(headline,list,...foot);sheet.replaceChildren(box);sheet.hidden=false;
  }
  // 离线端 OpenBuildWindow: 450×575, 标题 → 搜索 → 按枪分组的预设 → 「打开」
  function pickBuild() {
    const own=loadBuilds(), full=fullBuilds(), guns=[...new Set([draft.id,...own.map(b=>b.gun),...full.map(b=>b.gun)])];let sel=null, query='';
    const find=el('input','wbm-find');find.type='text';find.placeholder='输入预设名称';find.dataset.wb='find-build';
    const go=button('load-build','打开',()=>sel && loadDraft(sel),'wbm-go');go.disabled=true;
    const fillList=()=>{
      const rows=[], q=query.trim().toLowerCase();
      for (const g of guns) {
        const list=[stockBuild(g),...full.filter(x=>x.gun===g),...own.filter(x=>x.gun===g)].filter(b=>!q || (b.name+' '+ITEMS[g].name+' '+ITEMS[g].short).toLowerCase().includes(q));if (!list.length) continue;
        rows.push(text('h4','wbm-group',ITEMS[g].name));
        for (const b of list) {
          const row=el('div','wbm-sheet-row'), best=bestGun(g,b.tree), gun=best?.gun, lack=best?.lack;
          const open=button('open-build','',()=>{clearAction();sel=b;go.disabled=false;benchSound('pick');for (const n of sheet.querySelectorAll('[data-wb=open-build]')) n.classList.toggle('sel',n===open);});open.dataset.key=b.id;open.ondblclick=()=>loadDraft(b);
          const sample=draftOf(g,copyTree(b.tree)),part=incomplete(sample);
          const detail=!gun?'仓库里没有这把枪':part?'草稿缺 '+label(part.name):lack?'缺 '+lack+' 件':'零件齐全';
          open.append(picture(ITEMS[g],false,sample),text('strong','',b.name),text('small',!gun||part||lack?'warn':'',detail));
          row.append(open);
          if (!b.stock) row.append(button('delete-build','删除预设',e=>{
            if (confirm!=='delete:'+b.id) {clearAction();confirm='delete:'+b.id;e.currentTarget.dataset.confirm='1';e.currentTarget.textContent='确认删除';say('您确定您想删除该预设吗？再点一次删除',false);return;}
            confirm='';try {deleteBuild(b.id);}catch (e) {closeSheet();return say(e.message||'删除失败',false);}if (buildId===b.id) {buildId=null;buildName='';savedTree='';}pickBuild();render();
          },'warn'));
          rows.push(row);
        }
      }
      return rows.length?rows:[text('p','wbm-none','没有匹配的预设')];
    };
    find.oninput=()=>{clearAction();query=find.value;sel=null;go.disabled=true;sheet.querySelector('.wbm-sheet-list').replaceChildren(...fillList());};
    openSheet('打开预设',fillList(),[go]);sheet.querySelector('.wbm-sheet-box').classList.add('wbm-open');sheet.querySelector('.wbm-sheet-head').after(find);
  }
  function pickGun() {
    const seen=new Set(), rows=[];
    for (const r of stockGuns()) {
      const id=r.item.id;if (seen.has(id) || !bench.isBuildGun(r.item)) continue;seen.add(id);
      const b=button('pick-gun','',()=>{clearAction();draft=draftOf(id,treeOf(r.item));buildId=null;buildName='';savedTree='';sheet.hidden=true;closeMenu();render();});b.dataset.key=id;
      b.append(picture(ITEMS[id],false,r.item),text('strong','',ITEMS[id].name));const row=el('div','wbm-sheet-row');row.append(b);rows.push(row);
    }
    openSheet('选择进行预设的武器本体',rows);
  }
  function store(asNew) {
    const name=buildName.trim();
    if (!name) {say('输入预设名称',false);ctx.querySelector('input')?.focus();return;}
    const same=loadBuilds().find(b=>b.name===name && b.id!==(asNew?null:buildId));
    if (same && asNew) return say('另存为请换一个预设名称',false);
    if (same && confirm!=='save') {confirm='save';return say('一个相同名称的预设将会被覆盖掉。再点一次保存',false);}
    confirm='';
    try {buildId=saveBuild(name,draft.id,treeOf(draft),asNew?null:buildId).id;}
    catch (e) {return say(e.message||'预设保存失败',false);}
    buildName=name;savedTree=signature(draft);render();say('预设 "'+name+'" 已保存。');
  }
  // 预设的装配提示和市场购买是两个独立的 PC 界面。成交后回到同一份草稿。
  let dismissParts=null, partsSession=0;
  function closeParts() {
    if (purchasing) return;
    partsSession++;
    dismissParts?.();dismissParts=null;
    view.inert=false;panel.inert=false;
    panel.scrollTop=panel.scrollLeft=0;
  }
  async function findParts(fromAssembly=false) {
    if (raid || !supply || purchasing || dismissParts) return;
    const {gun,missing,invalid}=planNow();
    if (invalid) return say(invalid,false);
    if (!gun) return say('先把适合的武器放进仓库',false);
    if (!missing.length) return say(incomplete(draft)?'草稿缺少关键部件，请先选择需要的配件':'你的库存中包含此预设所需的所有零件。',!incomplete(draft));
    if (!fromAssembly && savedTree!==signature(draft)) return say('在寻找零件前保存预设',false);
    closeMenu();clearAction();view.inert=true;
    panel.scrollTop=panel.scrollLeft=0;
    const session=++partsSession;
    dismissParts=()=>{};
    const valid=()=>!closed && session===partsSession;
    const fail=message=>{if(valid()){closeParts();render();say(message,false);}};
    const same=()=>{
      const plan=planNow();
      return plan.gun===gun && !plan.invalid && JSON.stringify(plan.missing)===JSON.stringify(missing);
    };
    try {
      const data=await loadAssembleUI();
      if(!valid())return;
      dismissParts=openAssemble({host:panel,data,draft,missing,picture,scale:()=>k,buy:startMarket,close:closeParts});
    } catch(err){fail(err.message);}
    let busy=false;
    async function startMarket(include,previous) {
      if(!valid() || busy || purchasing)return;
      if(!same())return fail('库存已变化，请重新检查缺件');
      busy=true;
      try {
        const held=include?[...mounted(draft)].map(part=>part.id):[];
        const [{rows,note},{openBuildMarket}]=await Promise.all([supply.quote(missing,held),import('./pcBuildMarketView.js')]);
        if(!valid())return;
        if(!same())return fail('库存已变化，请重新检查缺件');
        dismissParts();panel.inert=true;
        dismissParts=openBuildMarket({host:root,rows,note,draft,money:supply.money,picture,previous,
          refresh:state=>startMarket(include,state),submit,onClose:closeParts});
      } catch(err){fail(err.message);}
      finally{busy=false;}
    }
    async function submit(lines) {
      if (!valid() || purchasing || busy || !lines.length) return;
      if (!same()) return fail('库存已变化，请重新检查缺件');
      purchasing=true;
      let result;
      try {result=await supply.purchase(lines);}
      catch(err){result={count:0,error:err.message||'请核对仓库和消息'};}
      finally {purchasing=false;}
      if (!valid()) return;
      balance=supply.money;
      if (result.count) onChange(balance);
      closeParts();render();
      if (result.error) return say(result.error,false);
      const rest=planNow().missing.length;
      say('已购入 '+result.count+' 件，花费 ₽ '+fmt(result.spent)+(rest?'，还缺 '+rest+' 件':'。点击“装配”完成改装'),!rest);
    }
  }
  function assemble() {
    const {gun,missing,invalid}=planNow();
    if (invalid) return say(invalid,false);
    if (!gun) return say(stockGuns().some(r=>r.item.id===draft.id)?'请把装备中的武器放回仓库':'缺少适合的武器',false);
    const required=incomplete(draft);
    if (required) return say('预设无法组装，缺少必要配件：'+label(required.name),false);
    if (missing.length) return supply?findParts(true):say('还缺 '+missing.length+' 件配件，请先补齐',false);
    confirm='';
    if (!bench.assembleBuild(gun,treeOf(draft))) return say(noRoom('仓库空间不足，原装配已保留'),false);
    benchSound('assemble');onChange(balance);
    if (gun===item) leaveBuilds(); else render();
    say('已完成组装');
  }

  // ---------- 整页 ----------
  function drawHead() {
    const icon=el('i');icon.style.backgroundImage='url('+ART+(mode==='build'?'icon_builds_caption':'modding_icon')+'.png)';
    caption.replaceChildren(icon,document.createTextNode(mode==='build'?'武器构建':ITEMS[item.id].build?'武器改装':ITEMS[item.id].gear?'装备拆装':'配件拆装'));sub.textContent=ITEMS[subject().id].name;
    const toggle=(cmd,copy,on,fn)=>{const b=button(cmd,copy,fn,'wbm-toggle');b.setAttribute('aria-pressed',String(on));return b;};
    toggles.replaceChildren(...(def.gear?[]:CLASSES).map(([key,name])=>toggle('show-'+key,name,show[key],()=>{benchSound('check');show[key]=!show[key];closeMenu();render();fit();})));
    if (mode==='build') toggles.append(toggle('only-owned','仅使用可用零件',onlyOwned,()=>{benchSound('check');onlyOwned=!onlyOwned;closeMenu();render();}));
    money.textContent=buyPart?'₽ '+fmt(balance):'';
  }
  function drawContext() {
    const n=[...mounted(item)].length, out=[];
    if (mode==='build') {
      const input=el('input','wbm-name-input');input.type='text';input.maxLength=40;input.placeholder='输入预设名称';input.value=buildName;input.dataset.wb='build-name';input.oninput=()=>{buildName=input.value;confirm='';};
      out.push(input,button('new-build','新预设',()=>{clearAction();draft=draftOf(draft.id,{});buildName='';buildId=null;savedTree='';closeMenu();render();},'','new_build_icon'),button('open-builds','打开...',pickBuild,'','open_build_icon'),
        button('save-as','另存为...',()=>store(true),'','save_build_icon'),button('select-gun','选择武器',pickGun,'','selecti_weapon'));
      if (supply && !raid) out.push(button('find-parts','寻找零件',()=>findParts(),'','SearchParts'));
      const big=el('div','wbm-big');
      big.append(button('save-build','保存',()=>store(false),'big','save_build_icon_big'),button('assemble','装配',assemble,'big','assemble_build_icon_big'));out.push(big);
    } else {
      if (def.build) {
        const fill=button('fill','装填',()=>{const got=bench.fill(item);result(got,'已装入 '+got+' 发','没有兼容的散装弹药','mag');},'','ammoCaliber'), unload=button('unload','退弹',()=>{const got=bench.unload(item);result(got,'已取出 '+got+' 发','空间不足，弹量未变');},'','ammoCaliber');
        fill.disabled=!capacity(item) || item.loaded>=capacity(item);unload.disabled=!item.loaded;
        const ammo=text('span','wbm-ammo',capacity(item)?(ITEMS[feed(item)?.rounds?.at(-1)?.id]?.short || def.ammo)+' '+rounds(item):'无弹匣');out.push(ammo,...(raid?[]:[fill,unload]));   // 战局里装弹 / 退弹在背包里一发一发来 (magload.js)
      }
      if (!raid) {
        if (def.build) out.push(button('builds','武器预设',enterBuilds,'','open_build_icon'),button('rebuild','补齐原装件',()=>result(bench.rebuild(item),'已从库存补齐原装件','缺少原装件或没有空槽，已保留当前装配','assemble'),'','selecti_weapon'));
        const strip=button('strip',confirm==='strip'?'确认拆解':'拆解',()=>{
          if (confirm!=='strip') {confirm='strip';drawContext();return say('将 '+n+' 件部件分别放回库存，弹药留在弹匣内。再点一次拆解',false);}
          result(bench.strip(item),'已拆解 '+n+' 件','空间不足，原装配已保留','disassemble');
        },confirm==='strip'?'warn':'','delete_build_icon');strip.disabled=!n;out.push(strip);
      }
    }
    if (mode==='build') {ops.hidden=true;return ctx.replaceChildren(...out);}
    // 离线端改装界面左上角没有按钮列 (装弹、拆解在物品右键菜单里): 收进一个「操作」
    ops.replaceChildren(...out);
    const more=button('ops','操作',()=>{closeMenu();ops.hidden=!ops.hidden;more.setAttribute('aria-expanded',String(!ops.hidden));if (!ops.hidden) benchSound('context');},'more');more.setAttribute('aria-expanded',String(!ops.hidden));
    ctx.replaceChildren(...(out.length?[more]:[]));
  }
  function render() {
    if (mode==='mod') draft=null;
    const it=subject(), list=visible();
    drawHead();drawContext();
    bones.replaceChildren();slots.replaceChildren();
    for (const s of list) {
      const r=route(s), cls=classOf(s), icon=CLASSES.find(c=>c[0]===cls)[2], lock=mode==='mod' && bench.blocked(s);
      const bone=el('div','wbm-bone');bone.dataset.route=r;bone.style.backgroundImage='url('+ART+'icon_mod_'+icon+'_big_'+(s.child?'installed':'nomod')+'.png)';bone.append(text('span','',label(s.name)));bones.append(bone);
      const b=el('button','wbm-slot');b.type='button';b.dataset.wb='slot';b.dataset.route=r;b.setAttribute('aria-expanded','false');b.onclick=()=>openSlot(r);holdable(b,(x,y)=>slotMenu(r,x,y));
      b.setAttribute('aria-label',label(s.name)+'：'+(s.child?ITEMS[s.child.id].name:'空')+(s.slot.required?'，必需':''));b.title=label(s.name);
      const box=el('span','wbm-box');b.classList.toggle('missing',!s.child && !!s.slot.required);b.classList.toggle('empty',!s.child);b.classList.toggle('locked',!!lock);
      if (s.child) {
        const d=ITEMS[s.child.id];box.append(picture(d,false,mode==='build'?null:s.child),text('span','wbm-name',short(s.child)));
        if ((d.mag || d.tube) && mode==='mod') box.append(text('small','',partAmount(s.child)));
      } else {const g=el('span','wbm-glyph');g.style.backgroundImage='url('+glyph(s.name)+')';box.append(g,text('span','wbm-name',label(s.name)));}
      if (lock) {const i=el('i');i.style.backgroundImage='url('+ART+'icon_lock_small.png)';box.append(i);}
      const drop=el('span','wbm-drop');b.append(box,drop);
      b.onpointerenter=()=>{bone.classList.add('on');wire();};
      b.onpointerleave=()=>{bone.classList.remove('on');wire();};slots.append(b);
    }
    const missing=ITEMS[it.id].build && incomplete(it);
    notice.hidden=!missing;if (missing) notice.textContent='注意！你的武器缺少关键部件 '+label(missing.name)+'！';
    ready.hidden=mode!=='build';
    if (mode==='build') {
      const {gun,missing:lack,invalid}=planNow(),ok=!!gun && !invalid && !lack.length && !missing;
      ready.classList.toggle('bad',!ok);
      const why=invalid || (!gun?(stockGuns().some(r=>r.item.id===draft.id)?'请把装备中的武器放回仓库':'缺少适合的武器'):
        missing?'草稿缺少关键部件：'+label(missing.name):lack.length?(supply?'点击“寻找零件”查询商人和跳蚤市场':'还需补齐部分零件'):'你的库存中包含此预设所需的所有零件。');
      const details=invalid?'请检查配件兼容性':!gun?'把枪放回仓库后再装配':
        lack.length?'缺 '+lack.length+' 件：'+[...new Set(lack.map(id=>ITEMS[id].short||ITEMS[id].name))].slice(0,4).join('、')+(lack.length>4?' …':''):
        missing?'可保存草稿，装配后仍不可使用。':'按“装配”按钮进行装配并将武器放置在仓库中。';
      ready.replaceChildren(text('strong','',why),text('span','',details));
      if (missing) notice.hidden=true;
    }
    panel.dataset.mode=mode;panel.dataset.missing=missing?route(missing):'';
    drawChars();model();
  }
  // Esc 一层一层退: 弹窗 → 菜单 → 预设界面 → 关闭
  function stepBack() {
    if (dismissParts) closeParts();
    else if (!sheet.hidden) closeSheet();
    else if (!pop.hidden || !menu.hidden || !ops.hidden) {ops.hidden=true;closeMenu();drawChars();drawContext();paint();}
    else if (mode==='build') leaveBuilds();
    else return false;
    return true;
  }
  function finish(step=false) {
    if (closed || purchasing || step===true && stepBack()) return;
    closeParts();closeItemInfo();benchSound('close');
    closed=true;clearTimeout(msgTimer);resize.disconnect();panel.remove();shell.inert=false;onClose();
  }

  // ---------- 旋转 / 缩放 ----------
  const points=new Map();let pinch=0;
  panel.addEventListener('pointerdown',e=>{touch=e.pointerType!=='mouse';},true);
  canvas.onwheel=e=>{e.preventDefault();zoom=clamp(zoom*(e.deltaY<0?1.08:.92),.55,3);paint();arrange();};
  canvas.onpointerdown=e=>{
    if (!menu.hidden || !pop.hidden || !ops.hidden) {ops.hidden=true;closeMenu();drawChars();drawContext();paint();}
    if (points.size>=2) return;
    canvas.setPointerCapture(e.pointerId);points.set(e.pointerId,[e.clientX,e.clientY]);pinch=0;
  };
  canvas.onpointermove=e=>{
    const old=points.get(e.pointerId);if (!old) return;
    points.set(e.pointerId,[e.clientX,e.clientY]);
    if (points.size===2) {
      const [a,b]=[...points.values()], d=Math.hypot(a[0]-b[0],a[1]-b[1]);
      if (pinch) zoom=clamp(zoom*d/pinch,.55,3);pinch=d;
    } else {angle+=(e.clientX-old[0])*.012;tilt=clamp(tilt+(e.clientY-old[1])*.009,-1.5,1.5);}
    paint();
  };
  canvas.onlostpointercapture=e=>{if (points.delete(e.pointerId)) {pinch=0;if (!points.size) arrange();}};
  canvas.ondblclick=()=>{angle=Math.PI;tilt=0;zoom=1;paint();arrange();};
  // 大厅里这两张表可能还没载 (平时进战局才载): 重量、初速
  if (!WEIGHTS.ready || !BALLISTICS.ready || !INFO.ready) Promise.all([loadWeights(),loadBallistics(),loadItemInfo()]).then(()=>{if (!closed) drawChars();});
  warmBenchSounds();benchSound('open');
  if (presets && def.build && !raid) enterBuilds();
  else {render();fit();}
  back.focus({preventScroll:true});
  return finish;
}
