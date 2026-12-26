// Terminal_Design_Main (629). These actions do not advance the separate five-stop campaign.
import { pickTarget } from './pick.js';
import { playMechanism } from './switches.js';
import { blastHeard, mechanismDoor } from './hearing.js';

// Anchors, movement and shot collider identities from analysis/interact_1225/bindings.mjs.
// Frame and moving gate share the same pivot. Never move a match on position alone.
const bindings = {
  gate: [
    ['Terminal_gates_01_gate_LOD0', [-122.3123,-60.3561,9.0059], [[0,47027,908,18],[1,61032,1457,12]]]
  ],
  bomb: [
    ['Terminal_gates_door_01_leaf_LOD0', [-119.957,-59.2339,9.002], [[0,47036,917,18],[1,61034,1460,12]]]
  ],
  charge: [
    ['item_spec_sz_1_LOD0', [-119.5535,-58.902,8.9705], []]
  ],
  drain: [
    [null, [-172.71,-57.721,257.7133], [[0,47051,1610,0],[0,47052,1611,0]]],
    ['Pumping_station_water_dirt_LOD0', [-154.9867,-60.272,261.0549], [[1,60961,2671,4]]],
    [null, [-155.055,-60.711,259.5433], [[1,61100,2682,4]]]
  ]
};
const matches = (p,m,k) => Math.hypot(p[0]-m[k],p[1]-m[k+1],p[2]-m[k+2])<.015;
const notify = (raid,text) => raid.hud?.info?.notify?.(text);

export class TerminalSwitches {
  constructor(data, world, doors, random = Math.random) {
    this.data=data;
    this.world=world;
    this.lib=doors;
    this.random=random;
    this.readers=[];
    this.alarms=[];
    this.nodes=data.nodes.map((n,id)=>({...n,id,x:n.p[0],y:n.p[1],z:n.p[2],box:true}));
    this.restore=[];
    this.sounds=new Set();
    this.reset();
  }
  reset(audio) {
    this.stop();
    this.audio=audio;
    this.powered=false;
    this.drained=false;
    this.opened=false;
    this.fuse=0;
    this.hideCharge();
    // The local game has one player. Source ElectricalCabinetSelector 4796
    // has a separate pool and required count for each group size.
    const group=this.data.groups.find(g=>g.party===1);
    const pool=group.candidates.slice();
    this.selected=new Set();
    for (let i=0;i<group.count;i++) this.selected.add(pool.splice(Math.floor(this.random()*pool.length),1)[0]);
    for (const n of this.nodes) n.done=false;
  }
  sound(r,n,cue) {
    const v=playMechanism(r.audio??this.audio,cue,n.p,r.player);
    if (!v?.stop) return;
    this.sounds.add(v);
    v.addEventListener?.('ended',()=>this.sounds.delete(v),{once:true});
    return v;
  }
  stopChargeSound() {
    if (this.sounds.delete(this.chargeSound)) this.chargeSound.stop();
    this.chargeSound=null;
  }
  stop() {
    for (const v of this.sounds) v.stop();
    this.sounds.clear();
    this.chargeSound=null;
    this.action=null;
    this.fuse=0;
    this.showCharge();
    for (const restore of this.restore.splice(0)) restore();
  }
  linkExits(list) { return list; }
  enabled(n) {
    if (!n || this.nodes[n.id]!==n || n.done || this.action) return false;
    switch(n.name) {
      case 'gate': case 'bomb': return !this.opened && !this.fuse;
      case 'repair': return !this.powered && this.selected.has(n.event.split('_').pop());
      case 'off': return !this.powered;
      case 'drain': return this.powered && !this.drained;
      default: return false;
    }
  }
  *usable() { for (const n of this.nodes) if (this.enabled(n)) yield n; }
  charge(r) { return r.keyItem(this.data.charge) || r.keyItem(this.data.chargeAlias); }
  hideCharge() { this.chargeRestore=[]; this.remove('charge',null,this.chargeRestore); }
  showCharge() { for (const restore of this.chargeRestore?.splice(0) || []) restore(); }
  use(n,r) {
    const p=r?.player;
    if (!p || p.body?.dead || r.ended || r.map?.switches!==this || !this.enabled(n)) return false;
    if (pickTarget(r.map,r.doors,p,[['switch',n]],true)?.ref!==n) return false;
    const deny=text=>{ notify(r,text); return false; };
    if (n.name==='off') return deny('需要先修复配电箱');
    if (n.name==='gate' && !r.eliteStrength) return deny('单人开门需要精英力量（51 级）');
    const charge=n.name==='bomb' && this.charge(r);
    if (n.name==='bomb' && !charge) return deny('需要 SZ-1 炸药');
    if (n.name==='drain') {
      this.remove('drain',r.map); this.drained=true; n.done=true;
      this.sound(r,n,'amb_terminal_interactive_waterpump_start');
      this.sound(r,n,'amb_terminal_interactive_water_reservoir_drain_out');
      notify(r,'已排水'); return true;
    }
    const safe=n.name==='repair' && !!r.keyItem(this.data.tool);
    this.action={n, safe, charge, x:p.x, y:p.y, z:p.z, remaining:this.data.seconds};
    if (n.name==='bomb') this.chargeSound=this.sound(r,n,'amb_terminal_interactive_c6_plant_activate');
    const label=n.name==='repair'&&!safe?'徒手维修，有触电风险':n.tip;
    notify(r,label+'，请原地停留 '+this.data.seconds+' 秒');
    return true;
  }
  update(dt,listener,yaw,r) {
    if (r?.map?.switches!==this || r.ended) return;
    if (this.fuse>0 && (this.fuse-=dt)<=1e-7) {
      this.fuse=0;
      this.stopChargeSound();
      this.remove('bomb',r.map);
      this.hideCharge();
      this.opened=true;
      const bomb=this.nodes.find(n=>n.name==='bomb');
      blastHeard(r,bomb.p);
      this.sound(r,bomb,'amb_terminal_interactive_c6_detonate');
      notify(r,'侧门已炸开');
    }
    const a=this.action;
    if (!a) return;
    const p=r.player;
    if (p.body.dead || Math.hypot(p.x-a.x,p.z-a.z,p.y-a.y)>.15) {
      this.action=null;
      if (a.n.name==='bomb') this.stopChargeSound();
      if (!p.body.dead) notify(r,'移动中断了操作');
      return;
    }
    if ((a.remaining-=dt)>1e-7) return;
    this.action=null;
    const {n}=a;
    if (n.name==='gate') {
      if (!r.eliteStrength) return;
      this.remove('gate',r.map);
      this.remove('bomb',r.map); // inset door is part of the moving gate
      this.opened=true;
      mechanismDoor(r,n.p);
      this.sound(r,n,'amb_terminal_interactive_gates_02_handle_open');
      notify(r,'闸门已打开');
    } else if (n.name==='bomb') {
      this.stopChargeSound();
      const it=a.charge;
      if (!r.loadout.allItems().includes(it) || ![this.data.charge,this.data.chargeAlias].some(id=>r.keyItem(id)===it)) return;
      if (it.count>1) it.count--; else if (!r.loadout.remove(it)) return;
      r.afterEquip?.();
      this.fuse=this.data.fuse;
      this.chargeSound=this.sound(r,n,'amb_terminal_interactive_c6_timer');
      this.showCharge();
      notify(r,'已安装，'+this.fuse+' 秒后起爆');
    } else if (n.name==='repair') {
      if (a.safe && !r.keyItem(this.data.tool)) return;
      if (!a.safe && this.random()<this.data.unsafeFail) {
        p.body.damage('larm',10); p.body.damage('rarm',10);
        notify(r,'触电，维修失败');
        return;
      }
      this.powered=true;
      this.sound(r,n,'amb_terminal_interactive_generator_start_electricity');
      notify(r,'配电箱已修复，排水面板已通电');
    }
    n.done=true;
  }
  // Apply the final pose of the removed gate / leaf / water. Keep the initial
  // matrix so cached maps restore the original geometry on the next raid.
  remove(key,map,restore=this.restore) {
    for (const [name,p,colliders] of bindings[key]) {
      for (const [shot,i,model,layer] of colliders) {
        const w=shot?map.shotCover:map.moveCover;
        if (w?.ids?.[i*38]!==model || w.ids[i*38+1]!==layer) continue;
        const m=w.matrixOf(i);
        if (!matches(p,m,9)) continue;
        const moved=m.slice(); moved[10]-=400;
        w.move(i,moved); restore.push(()=>w.move(i,m));
      }
      if (!name) continue;
      for (const e of this.world?.meshes || []) {
        if (!e?.mats || e.md?.name!==name) continue;
        for (let k=0;k<e.n;k++) {
          const m=e.mats.slice(k*16,k*16+16);
          if (!matches(p,m,12)) continue;
          const moved=m.slice(); moved[13]-=400;
          this.world.setInstanceMatrix(e.id,k,moved);
          restore.push(()=>this.world.setInstanceMatrix(e.id,k,m));
        }
      }
    }
  }
}
