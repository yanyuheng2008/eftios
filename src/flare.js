// flare.js - 信号弹 (RSP-30 绿 / 黄 / 红 / 蓝、ROP-30 白): 打出去的光和声音, 以及绿色的打在信号区里的作用
// 规则 (离线端场景 FlareShootDetectorZone + PlayersWithImmuneToSniperFireFlareCollector): 人站在信号区的盒子里往天上打绿色信号弹 → 这局边界狙击手不再打他 (中心区 Mira 大道)。
// 数据: spawns.json 的 flareZones = [[中心 3, 三条半轴 9]…] (tools/export_unity_botzones.py --flares)。物品定义带 flare: 颜色。
// 取舍: 离线端是拿在手上当武器打的 (拧盖、拉弦约 2 秒); 这里从背包里用, 先放拧盖和拉弦的声音, 再打出去, 手上没有动作。
import * as THREE from '../lib/three.module.js';
import { ITEMS } from './items.js';
import { boxAt } from './hazards.js';
const OPEN = 1.3, FUSE = .35, RISE = 2.6, BURN = 7, HIGH = 95;   // 拧盖、拉弦、升空、燃烧 (秒), 高度 (米)
const TINT = { green: [[.75, 1, .75], [.1, .85, .2]], red: [[1, .75, .7], [1, .12, .08]], yellow: [[1, .95, .7], [1, .7, .1]], blue: [[.75, .85, 1], [.15, .35, 1]], white: [[1, 1, 1], [.8, .85, .9]] };   // [芯, 光晕]
export class Flares {
  constructor(raid) { this.raid = raid; this.zones = raid.map.spawns?.flareZones || []; this.supply = !raid.coop && raid.map.loot?.weaponAir ? new SupplyCases(raid) : null; this.shots = []; this.busy = 0; this.immune = false; }
  inZone(p) { return this.zones.some(b => boxAt(b, p.x, p.y + .9, p.z)); }
  use(it) {
    const R = this.raid; if (this.busy > 0 || !R.loadout.allItems().includes(it)) return false;
    void R.audio.recordings?.load?.('flare'); this.busy = OPEN + FUSE; R.audio.impact?.('open', R.player, R.player, 1, 'flare');
    this.shots.push({ it, t: 0, fuse: false, up: false }); R.hud.info?.flash(ITEMS[it.id].name); return true;
  }
  update(dt) {
    this.supply?.update(dt);
    this.busy = Math.max(0, this.busy - dt); const R = this.raid, p = R.player;
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const s = this.shots[i]; s.t += dt;
      if (!s.up && (p.body.dead || !R.loadout.allItems().includes(s.it))) { this.shots.splice(i, 1); continue; }
      if (!s.fuse && s.t >= OPEN) { s.fuse = true; R.audio.impact?.('fuse', p, p, 1, 'flare'); }
      if (!s.up && s.t >= OPEN + FUSE) this.launch(s);
      if (s.up) { const u = s.t - OPEN - FUSE; if (u > RISE + BURN) { this.drop(s); this.shots.splice(i, 1); } else this.fly(s, u); }
    }
  }
  launch(s) {
    const R = this.raid, p = R.player; s.up = true; R.loadout.remove(s.it); const roof = R.map.indoor?.(p) ?? false; R.audio.impact?.(roof ? 'fireIn' : 'fire', p, p, 1, 'flare');
    const color = ITEMS[s.it.id].flare, tint = TINT[color] || TINT.green; s.x = p.x; s.y = p.y + 1.8; s.z = p.z; s.a = Math.random() * 6.28;
    s.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, uniforms: { k: { value: 1 }, size: { value: 1 }, c1: { value: new THREE.Vector3(...tint[0]) }, c2: { value: new THREE.Vector3(...tint[1]) } },
      vertexShader: 'uniform float size; varying vec2 q; void main(){ q = position.xy * 2.0; vec4 p = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0); p.xy += position.xy * size; gl_Position = projectionMatrix * p; }',
      fragmentShader: 'uniform float k; uniform vec3 c1, c2; varying vec2 q; void main(){ float d = length(q); if (d > 1.0) discard; float core = smoothstep(.16, .0, d), halo = pow(1.0 - d, 3.0); gl_FragColor = vec4((c1 * core + c2 * halo * .7) * k, 1.0); }' }));
    s.mesh.frustumCulled = false; s.mesh.renderOrder = 5; s.mesh.name = 'flare'; R.scene.add(s.mesh); this.fly(s, 0);
    if (!roof && color==='red' && this.supply && !this.supply.request(true))
      R.hud?.feed?.('本次信号未分配到武器补给箱');
    R.map.switches?.flareLaunched?.(color, { origin: { x:s.x, y:s.y, z:s.z }, player:p, roof });
    if (!R.map.switches?.handlesFlare && color === 'green' && this.inZone(p) && !this.immune) { this.immune = true; R.hud.info?.notify?.('信号已发出，狙击手不会再开火'); }
    R.quests?.used?.(s.it);   // 任务「在某处发射信号弹」
    for (const b of R.bots) if (b.alive && Math.hypot(b.x - p.x, b.z - p.z) < 100) b.listen?.({ at: { x: p.x, y: p.y, z: p.z }, come: false, delay: .4 });
  }
  fly(s, u) {
    const up = Math.min(1, u / RISE), h = HIGH * (1 - (1 - up) ** 2) - Math.max(0, u - RISE) * 3, k = u < RISE ? .6 + .4 * up : Math.max(0, 1 - ((u - RISE) / BURN) ** 3);
    s.mesh.position.set(s.x + Math.cos(s.a) * u * .8, s.y + h, s.z + Math.sin(s.a) * u * .8); s.mesh.material.uniforms.k.value = k * (.92 + .08 * Math.sin(u * 47)); s.mesh.material.uniforms.size.value = u < RISE ? 2 + 6 * up : 9;
  }
  drop(s) { if (s.mesh) { s.mesh.removeFromParent(); s.mesh.geometry.dispose(); s.mesh.material.dispose(); s.mesh = null; } }
  dispose() { this.supply?.dispose(); this.supply=null; for (const s of this.shots) this.drop(s); this.shots.length = 0; }
}


// This raid-local addition implements only the weapon-case portion of the
// 5.0 supply table. It never rolls normal loot or creates a case at raid start.
import {fallbackCrates} from './lootmodels.js';
import {Grid} from './inventory.js';
import {makeItem, pickWeighted} from './items.js';
import {markRaid} from './itemTree.js';
const caseIds=["64897ffc3656831810043165","64898e9db18e646e992aba47","648990314b4d2b31b63a46fc","648996987063b903ff4b8561","6489981f7063b903ff4b8565","64899a35fc093676bb0f57e3","64899ec0a236de328b12db52","64899f4189de40533661a0c0","6489a0a4fc493c59d15fec05","6489a233a236de328b12db56","6489a344fc493c59d15fec0f","6489a7d87063b903ff4b85cc","6489a97645f9ca4ba51c4dd0","6489aa584b6fc03d00374e59","6489ab9645f9ca4ba51c4dd7","6489b2b131a2135f0d7d0fcb","6489b73cebac5a4a1b73cab7","6489b88bcf0cd80b7e749069","6489b91dd0c36c0a4925c4b4","6489b99eebac5a4a1b73cabc","6489ba157c07471efa3e03b4","6489ba92a74e43447b64d5e2","6489bbd6d0c36c0a4925c4b8","6489bd7b79295b4f753d486a","6489bed4a53c8c047c3dc361","6489bfa844d98e01bc4c420e","6489c03c8bc5233fdc78e788","6489c0508bc5233fdc78e78c","6489c0df7c07471efa3e03b8","6489c0f731a2135f0d7d0fd5","6489c12f8bc5233fdc78e790","6489c164a53c8c047c3dc365","6489c200cf0cd80b7e74906d","6489c2aad0c36c0a4925c4bc","6489c30331a2135f0d7d0fd9","6489c46eebac5a4a1b73cac0","6489c5cb44d98e01bc4c4212","6489c65cd0c36c0a4925c4c0","6489c753a74e43447b64d5e6","6489c80e7c07471efa3e03bc","6489c8a1a53c8c047c3dc369","6489c8dba53c8c047c3dc36d","6489c99f7c07471efa3e03c0","6489ca66d0c36c0a4925c4c4","6489cad98bc5233fdc78e794","6489cb4fa74e43447b64d5ea","6489cc4379295b4f753d486e","6489cca131a2135f0d7d0fdd","6489d812cf0cd80b7e749071","6489d89debac5a4a1b73caf7"],airTypes=[[["mixed",1,2],6],[["weaponArmor",0,2],759],[["foodMedical",0,0],710],[["barter",0,0],735],[["toiletPaper",0,0],2.0091]];
export class SupplyCases {
  constructor(raid,rng=Math.random){
    this.raid=raid;this.random=rng;this.data=raid.map.loot.weaponAir;
    this.used=[];this.clock=0;this.drop=null;this.trace=[];
    const p=this.data.config;
    this.next=this.range(p.PlaneAirdropStartMin,p.PlaneAirdropStartMax);
  }
  range(min,max){return min+Math.floor(this.random()*(max-min+1))}
  request(byFlare=false){
    const R=this.raid, P=this.data.config, now=this.clock;
    const delay=this.data.duration+(byFlare?this.data.flareWait:0);
    if(this.drop||R.ended||R.coop||this.used.length>=P.PlaneAirdropMax||R.time<=delay)return false;
    if(!byFlare && now>P.PlaneAirdropEnd)return false;
    const dist=(a,b)=>Math.hypot(a[0]-b[0],a[2]-b[2]),from=[R.player.x,R.player.y,R.player.z];
    const free=this.data.points.filter(pos=>!this.used.some(prev=>dist(pos,prev)<P.AirdropPointDeactivateDistance));
    if(!free.length)return false;
    if(byFlare)free.sort((a,b)=>dist(a,from)-dist(b,from));
    const pos=free[byFlare?0:this.range(0,free.length-1)];
    const [kind,min,max]=pickWeighted(airTypes,this.random),count=this.range(min,max);
    if(!count){
      // A successful non-weapon roll still consumes a flight, not a retry.
      this.used.push(pos);
      this.next=now+this.range(P.PlaneAirdropCooldownMin,P.PlaneAirdropCooldownMax);
      return false;
    }
    const templates=Array.from({length:count},()=>caseIds[this.range(0,caseIds.length-1)]);
    if(templates.some(id=>!ITEMS[id]))return false;
    const [x,y,z]=pos, c={idx:-1-this.used.length,x,y,z,type:'crate',id:'weapon_air_'+this.used.length,
      label:'空投补给箱 · 密封武器箱',name:'空投补给箱',stocked:true,items:null,searched:false};
    const model=fallbackCrates([c],R.map);
    if(!model)return false;
    this.used.push(pos);
    const due=now+delay;
    this.drop={due,templates,model,c,kind};
    this.next=now+this.range(P.PlaneAirdropCooldownMin,P.PlaneAirdropCooldownMax);
    R.hud?.feed?.('发现武器补给空投，请留意落点');
    return true;
  }
  update(dt){
    const R=this.raid,P=this.data.config;
    if(!(dt>0)||R.ended||R.coop)return;
    this.clock+=dt;
    if(this.drop){
      const {due,templates,model,c}=this.drop,left=due-this.clock;
      if(left>this.data.duration)return;
      if(!model.parent){R.scene.add(model);this.trace.push(model)}
      model.position.y=Math.max(0,left)*3;
      if(left>0)return;
      c.items=Grid.loot(10,2,c.label,templates.map(id=>markRaid(makeItem(id))));
      R.containers.push(c);
      this.drop=null;
      const dx=c.x-R.player.x,dz=c.z-R.player.z;
      R.hud?.feed?.('武器补给箱已着陆，距离约 '+Math.round(Math.hypot(dx,dz))+' 米');
    }else if(this.clock>=this.next && this.clock<=P.PlaneAirdropEnd && this.used.length<P.PlaneAirdropMax){
      this.next=this.clock+Math.max(1,P.UnsuccessfulTryPenalty);
      if(this.random()<P.PlaneAirdropChance)this.request();
    }
  }
  dispose(){
    const models=new Set(this.trace);
    if(this.drop)models.add(this.drop.model);
    for(const m of models){
      m.removeFromParent();
      const geos=new Set();
      for(const child of m.children){geos.add(child.geometry);child.material?.dispose();child.dispose?.()}
      for(const g of geos)g?.dispose();
    }
    this.drop=null;this.trace=[];
  }
}
