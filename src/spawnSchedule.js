// Source: offline location data (analysis/raid_data/pc_bases, six variants)
// plus three explicit story adapters. Raw location rows remain available to
// tooling; activation flags, not the mere presence of a table, control entry.
const modes={
  customs:[false,true,20],woods:[false,true,20],interchange:[false,true,0],
  shoreline:[false,true,20],lighthouse:[false,true,0],
  ground_zero:[false,true,0],ground_zero_high:[false,true,0],
  factory4_day:[true,false,0],factory4_night:[true,false,0],
  reserve:[true,false,0],labs:[true,false,0],streets:[true,true,20],
  terminal:[false,false,0],labyrinth:[false,false,0],icebreaker:[false,false,0],
};
// V7 PRELOAD: only the factory's source rows, before the random time draw.
// Template and prepared rows stay immutable across raids with different settings.
function factoryRow(row) {
  const lo=Math.trunc(1.5*row[2]), hi=Math.trunc(1.5*row[3]);
  const middle=Math.round((hi-lo)/2);
  return [...row,{AsOnline:middle,Low:lo,Medium:middle,High:hi,Horde:2*hi}];
}
export function prepareSpawns(base,data){
  if(!data)return data;
  const key=base.split(/[?#]/)[0].split('/').filter(Boolean).pop();
  if(!Object.hasOwn(modes,key))return data;
  const [legacy,periodic,marksman]=modes[key];
  const director={...data.director,location:key,legacy,periodic,marksmanChance:marksman/100};
  if(!legacy&&periodic){
    director.snipe=data.openZones.filter(z=>/Snip/i.test(z)&&
      (data.botZones[z]?.length||data.sniperPosts?.[z]?.length));
  }
  // Bosses, independently triggered enemies and player spawns are unaffected.
  const waves=!legacy?[]:key==='factory4_day'||key==='factory4_night'
    ? data.waves.map(factoryRow) : data.waves;
  return {...data,director,waves};
}
// Periodic controller: a gap is a budget for applications, not a guarantee of
// instantaneous spawns. Dispatch one request per director tick. A failed placement
// never increases later demand or reserves a phantom body.
export class SpawnSchedule {
  constructor(c,rng,amount=1){
    this.c=c;this.rng=rng;this.amount=amount;this.period=10;this.last=0;
    this.on=false;this.until=null;this.full=false;this.requests=[];
  }
  markFull(){
    this.requests.length=0;
    if(!this.full)this.filledAt=this.now;
    this.full=true;
  }
  poll(t,room) {
    const c=this.c,rng=this.rng,q=this.requests;
    if(!c.periodic||t<c.start||t>c.stop||!Number.isFinite(room)){q.length=0;return}
    this.now=t;
    if(room<=0)this.markFull();
    if(this.until==null||t>=this.until){
      this.on=!this.on;
      const [lo,hi]=this.on?c.on:c.off;
      this.until=t+lo+(hi-lo)*rng();
    }
    if(!this.on){q.length=0;return}
    if(t-this.last<this.period)return;
    if(this.filledAt!=null){
      // Preserve the regular check clock if it sees a full roster. Only a
      // vacancy before that check needs the dispatch time as a fallback.
      this.last=room<=0?t:this.filledAt;
      this.filledAt=null;
      this.period=Math.max(10,c.period);
      if(t-this.last<this.period)return;
    }
    this.last=t;
    const gap=room-q.reduce((sum,r)=>sum+r.count,0);
    if(this.full){
      if(gap<Math.min(c.botMax,c.step))return;
      this.full=false;this.period=10;
    }else if(gap<=0){
      this.period=Math.max(10,c.period);return;
    }
    let left=gap;
    const g=c.group;
    if(g?.enabled&&g.min>0&&g.max>=g.min&&left>=g.min){
      const tries=Math.max(1,Math.floor(left/g.max));
      for(let i=0;i<tries;i++){
        if(rng()>=g.chance)continue;
        const high=Math.min(left,g.max);
        const n=Math.min(high,g.min+Math.floor(rng()*(high+1-g.min)));
        q.push({count:n,sniper:false});left-=n;break;
      }
    }
    while(left-->0)q.push({count:1,sniper:rng()<c.marksmanChance});
  }
  take(d,ctx,room){
    const q=this.requests,c=this.c;
    while(q.length){
      const {count,sniper}=q.shift();
      if(count>room)continue;
      const special=c.snipe||[];
      // Only open, supported sniper posts. No synthetic snipers at arbitrary
      // patrol points and no duplicate rooftop occupants.
      const usePosts=sniper&&special.length>0;
      for(const zone of d.shuffled(usePosts?special:d.open)){
        if(!usePosts&&special.includes(zone))continue;
        if(d.zoneCount(zone,ctx)+count>(usePosts?1:c.perZone))continue;
        const at=d.pickIn(zone,ctx,usePosts);if(!at)continue;
        // A kill can happen before the next poll even sees the filled roster.
        if(count===room)this.markFull();
        return {kind:'periodic',zone,at,count,group:++d.group,type:sniper?'marksman':'assault',diff:d.difficulty()};
      }
    }
    return null;
  }
}
