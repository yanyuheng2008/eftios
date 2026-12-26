// Original solo encounter pacing. Coordinates and zone names are from the
// project's map. Only supported scav kits are used. No bonus kills are
// inferred for the scene's unsupported native squad roles.
const waves=[
  [0,0,'Zone1ScavEnterStorm4',2],
  [0,19,'Zone1ScavMiddleAmbush8',1],
  [1,0,'Zone1ScavStoreStorm9',1],
  [2,0,'Zone2ScavsColumns20',2],
  [3,0,'Zone2ScavContainers17',1],
  [4,0,'Zone2ScavContainers25',2],
  [5,0,'Zone2ScavContainers26',1],
];
export class TerminalEncounters {
  constructor(map){
    const s=map.spawns;
    this.pending=waves.map(([stage,delay,zone,count])=>{
      const zi=s.scavZones.indexOf(zone);
      if(zi<0)throw Error('码头战斗区域缺失 · '+zone);
      const points=s.scav.filter(p=>p[4]===zi).map(([x,y,z])=>map.nearestNav(x,y,z,4))
        .filter(p=>p&&map.nav.comp[p.poly]===map.nav.main);
      if(!points.length)throw Error('码头战斗区域不通 · '+zone);
      return {stage,delay,zone,count,points};
    });
  }
  tick(raid,stage){
    if(raid.botRules===null||raid.paused||raid.ended||raid.player.body.dead)return;
    if(this.stage!==stage){this.stage=stage;this.since=raid.t;}
    const p=raid.player,alive=raid.bots.filter(b=>b.alive).length;
    for(const [i,w] of this.pending.entries()){
      if(w.stage!==stage||raid.t-this.since<w.delay||alive+w.count>raid.map.spawns.director.botMax)continue;
      const at=w.points.find(a=>Math.hypot(p.x-a.x,p.z-a.z)>25);
      if(!at)continue;
      const wave={kind:'terminal',zone:w.zone,count:w.count,at,group:'port-'+w.zone,
        type:'assault',diff:raid.botRules.diff?.('normal')||'normal'};
      if(raid.directorStep(raid.t,wave))this.pending.splice(i,1);
      break;
    }
  }
}
