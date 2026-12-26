// Weapon timing is in seconds. Keep the sub-frame remainder only while holding auto.
import { ITEMS } from './items.js';
import { MAG, CHAMBER, hasChamber, chamberRound, chamberFromFeed, nextRound, capacity, feed, appendRounds, standard, incomplete, restoreItem, signature, ammoFor } from './itemTree.js';
import { Workshop, canFit } from './workshop.js';
import { looseReload } from './magload.js';
import { TUNING } from './weapondata.js';
import { Recoil, recoilSpec, POSE_POWER, RECOIL } from './recoil.js';
import { gunStats, gearPenalty } from './gunstats.js';
export { traceShot, spreadDir } from './flight.js';
export const AMMO_FOR = ammoFor;
const DEG = Math.PI / 180;

export class WeaponState {
  constructor(item) {
    this.item=restoreItem(item);this.def=ITEMS[item.id];
    this.syncBuild();
    // First equip migrates a legacy loaded gun by moving (not adding) its top round.
    // Rebuilding the view or restoring an explicitly empty chamber must not rack it.
    if (hasChamber(item) && item[CHAMBER]===undefined && !this.missing) {
      item[CHAMBER]=null;
      chamberFromFeed(item);
    }
    this.tune=TUNING[item.id] || this.def.tune || TUNING.ak74n;
    this.cooldown=this.reloading=this.recoil=this.pitch=this.yaw=0;   // recoil/pitch/yaw: 旧的程序化后坐, 已由 recoil.js 取代 (恒 0, 留给程序化手臂路径)
    this.trigger=false;this.over=0;this.buffer=0;
    this.rc=null;this.lastShotT=-1;this.shotN=0;   // 原版后坐状态块 (武器组件 +0xe70), 换枪不清 (原版每把枪一个)
  }
  syncBuild() {
    this.buildKey=signature(this.item);
    this.custom=!!this.def.build && !standard(this.item);
    this.missing=incomplete(this.item);
  }
  get capacity() { return capacity(this.item); }
  // 实际配件算出来的属性 (gunstats.js), 换件 / 弹量 / 护甲变了才重算。loadout 传进来时计入护甲对人机工效的惩罚
  stats(loadout=null) {
    const penalty=loadout?gearPenalty(loadout):0, key=this.buildKey+'|'+this.loaded+'|'+(nextRound(this.item)?.id||'')+'|'+penalty+'|'+Math.floor(this.item.dur??100);
    if (this.statsKey!==key) {this.statsKey=key;this.statsNow=gunStats(this.item,{penalty});}
    return this.statsNow;
  }
  magSlot() {
    const slot=this.def.mounts?.[MAG];
    if (!slot || ITEMS[this.item.mods?.[MAG]?.id]?.internal) return null;
    return {name:MAG,owner:this.item,slot,child:this.item.mods[MAG]};
  }
  spares(loadout) {
    const socket=this.magSlot();
    if (!socket || !loadout?.walk) return [];
    return Array.from(loadout.walk()).filter(({item,grid})=>ITEMS[item.id].cat==='magazine' && !ITEMS[item.id].internal &&
      item.loaded && grid?.canMove(item) && canFit(this.item,socket,item)).map(r=>r.item).sort((a,b)=>b.loaded-a.loaded);
  }
  get magLoaded() { return this.item.loaded || 0; }
  get chamber() { return chamberRound(this.item); }
  get loaded() { return this.magLoaded + (this.chamber ? 1 : 0); }
  get readyRound() { return hasChamber(this.item) ? !!this.chamber : this.magLoaded>0; }
  get needsCharge() { return hasChamber(this.item) && !this.chamber && this.magLoaded>0; }
  set loaded(v) {
    if (!Number.isFinite(v)) return;
    if (!hasChamber(this.item)) { this.item.loaded=v; return; }
    const n=Math.max(0,Math.floor(v));
    if (!n) this.item[CHAMBER]=null;
    if (n && !this.chamber && this.capacity) {
      if (!this.magLoaded) this.item.loaded=1;
      chamberFromFeed(this.item);
    }
    this.item.loaded=n-(this.chamber ? 1 : 0);
  }
  kind() { return this.def.pellets ? 'shotgun' : this.def.holster ? 'pistol' : 'rifle'; }
  // 离线端模板的射速 / 有没有全自动 (recoil.json)。手动上膛的枪 (栓动 / 泵动, 本作按每分钟 60 发以下写的) 由上膛动作决定, 不在这里改
  get fireSpec() { const s=RECOIL.items[this.def.id]; return s?.semi && !s.bolt && this.def.rpm>=90 && this.def.key!=='m3' ? s : null; }
  get fullAuto() { return !!this.def.auto && this.fireSpec?.automatic!==false; }
  get auto() { return this.fullAuto && !this.item.single; }
  // PC 1.0.6.5.46221 M3: single=1 (pump), semiauto=5. Old saves keep their existing semi behavior.
  get dualMode() { return this.item.id === 'm3'; }
  get fireMode() { return this.dualMode ? (this.item.fireMode === 1 ? 1 : 5) : (this.item.single ? 1 : 0); }
  get pump() { return this.dualMode && this.fireMode === 1; }
  get modeLabel() { return this.dualMode ? (this.pump ? '泵动' : '半自动') : this.fullAuto ? (this.auto ? '全自动' : '单发') : '半自动'; }
  get canSwitch() { return this.dualMode || (this.def.selectFire ?? !!this.def.auto) && (this.fullAuto || !this.def.auto); }
  canChangeMode(caught = (this.boltCatch ?? -1) >= 0) {
    // M3 template NoFiremodeOnBoltcatch + Hands IDLE Malfunction==0.
    return this.canSwitch && !(this.dualMode && (caught || this.malf || this.cooldown || this.reloading));
  }
  switchFireMode(caught) {
    if (!this.canChangeMode(caught)) return false;
    if (this.dualMode) this.item.fireMode = this.pump ? 5 : 1;
    else this.item.single = !this.item.single;
    this.resetTrigger(); return true;
  }
  get rpm() { if (this.pump) return 60; const s=this.fireSpec; return this.auto ? s?.rpm || this.def.rpm : s?.semi || this.def.semiRpm || this.def.rpm; }
  update(dt) {
    const rest=this.cooldown-dt;
    this.over=this.trigger && this.auto && this.cooldown>0 ? Math.max(0,-rest) : 0;
    this.cooldown=rest<1e-8?0:rest;
    this.buffer=Math.max(0,this.buffer-dt);
    if (this.reloading>0) {
      this.reloading=Math.max(0,this.reloading-dt);
      if(this.reloading<1e-8)this.finishReload();
    }
  }
  // The ammunition has already left the inventory. Settle it once before
  // saving a successful extraction, even if the animation was still playing.
  finishReload() {
    // 下挂弹已装进附件；中途撤离收尾不得把主枪弹匣的弹推入主枪膛。
    if (this.tube) { this.reloading=0; return; }
    const wasLoading=this.reloading>0 || this.cycleAfterReload;
    this.reloading=0;
    if(this.pending){
      if (this.pendingRounds?.length && feed(this.item)?.rounds) appendRounds(this.item,this.pendingRounds);
      else this.loaded=this.pending;
      this.pending=0;this.pendingRounds=null;
    }
    if (wasLoading) chamberFromFeed(this.item);
    this.cycleAfterReload=false;
  }
  canFire() { return !this.missing && !this.cooldown && !this.reloading && this.readyRound; }
  resetTrigger() { this.trigger=false;this.buffer=this.over=0; }
  // Buffer only a fresh press close to readiness. Never carry it across a menu or a reload.
  tryFire(held, pressed) {
    // Respect explicit input edges: holding through a blocked action isn't a new press.
    const edge=pressed ?? (held && !this.trigger);
    const continuous=held && this.auto && !edge;
    this.trigger=held;
    if (this.missing || this.reloading || !this.readyRound) { this.buffer=0;return false; }
    if (edge && this.cooldown>0 && this.cooldown<=.085) this.buffer=.095;
    if (!(edge || continuous || this.buffer>0) || !this.canFire()) return false;
    this.fired=nextRound(this.item)?.id || null;
    if (hasChamber(this.item)) {
      this.item[CHAMBER]=null;
      chamberFromFeed(this.item);
    } else this.loaded--;
    this.cooldown=60/this.rpm-(continuous ? this.over : 0);
    this.buffer=this.over=0;
    return true;
  }
  // 原版后坐状态 (recoil.js): rig = 第一人称动作 (转动中心跟动作走); 参数没载完 / 没有这把枪返回 null
  recoilState(rig=null) {
    const s=recoilSpec(this.def,rig); if(!s) return null;
    if(!this.rc || this.rc.key!==s.key || this.rc.piv!==s.piv || this.rc.build!==this.buildKey) {
      // 手转 / 手移的力按枪上实际配件算 (离线端 0x1ef9cd0, 见 gunstats.js); 其余弹簧参数是枪自己的模板
      const st=s.key.startsWith('eft:') && this.stats(), P=st ? {...s.P,rotPow:Math.fround(st.rotPow),posPow:Math.fround(st.posPow)} : s.P;
      this.rc={rec:new Recoil(P),piv:s.piv,pivRot:s.pivRot||s.piv,key:s.key,build:this.buildKey};
    }
    return this.rc;
  }
  // 每发 (离线端 0x377ec50): pose = 'stand' / 'crouch' / 'prone' (三轴强度 POSE_POWER; 也认旧的布尔「蹲下」), arf = 弹药后坐系数; 全自动时连发计数累加。镜头 / 手臂的响应在弹簧里 (raid.tickRecoil)
  kick(pose,arf=1,rig=null,t=0) {
    const rc=this.recoilState(rig); this.lastShotT=t; this.shotN++;
    if(rc) rc.rec.shot(POSE_POWER[pose] || !!pose,this.auto,arf);
  }
  spread(aim,moving,crouch) {
    // First round uses settled accuracy. Subsequent rounds add residual motion.
    const ads=Number(aim), stationary=this.tune.cone;
    return stationary+(1-ads)*this.def.spread*.58*(crouch ? .78:1)
      + Math.min(1.5,moving)*(.55-.4*ads) + this.recoil*(.46-.30*ads);
  }
  // durFn(got, loaded): 有原版第一人称动作时按动作序列算换弹时长 (raid.js / fpanim.reloadSeq), 返回 0 则用默认值
  // 换下来的弹匣身上放不下: 照离线端照样换上最满的那只, 旧的离身 (0xcf6bc0 找不到格子就传空, 0xcaa750 见空就整只移走)。drop(旧弹匣) = 丢到脚下; 没给就不换
  startReload(loadout, durFn, drop) {
    if (this.reloading>0 || this.missing) return false;
    const before=this.magLoaded, ready=this.readyRound ? this.loaded : 0;
    // R on a loaded feed with an empty chamber only runs the bolt, never swaps the magazine.
    if (this.needsCharge) {
      this.resetTrigger();this.reloadCount=0;this.reloadEmpty=true;this.cycleAfterReload=true;
      this.reloading=this.reloadTotal=durFn?.(0,0) || .65;
      return true;
    }
    if (this.capacity && before>=this.capacity) return false;
    let got=0, spilled=null;
    const bench=new Workshop(loadout);bench.reloading=true;   // 换弹匣是持枪动作, 不受改装界面的战局限制
    for (const mag of this.spares(loadout)) {
      if (mag.loaded<=before || !bench.change(this.item,this.magSlot(),mag,drop && (old=>spilled=old))) continue;
      this.syncBuild();this.modelDirty=true;got=mag.loaded;if (spilled) drop(spilled);break;
    }
    if (!got) {
      const need=this.capacity-before;
      if (need<=0 || !looseReload(this.item)) return false;   // 可拆弹匣的枪不能拿散弹换弹: 先在背包里压弹 (magload.js)
      const stacks=[];
      got=loadout.takeAmmo(this.def.ammo,need,stacks);
      if (!got) return false;
      this.pendingRounds=stacks;this.pending=before+got;
    }
    this.resetTrigger();this.reloadCount=got;this.reloadEmpty=!ready;this.cycleAfterReload=true;
    const def = this.kind() === 'pistol' ? 1.6 : this.def.pellets ? 0.6 * got : 2.4;
    this.reloading = (durFn && durFn(got,ready)) || def; this.reloadTotal = this.reloading; return true;
  }
}
