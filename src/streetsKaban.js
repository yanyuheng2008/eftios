import {sniperPost,randIndex} from './spawns.js';

// Event-only row in the local Streets table. Treat the actual Kaban spawn
// as BossBoarBorn. Time 99999 is never turned into an opening timed wave.
// The same-role escort array cannot override the number of safe roof posts.
const delivered=new WeakSet();
const zone='ZoneSnipeCarShowroom',role='bossBoarSniper';
// The only surveyed points for this event. An edited source row must not
// cause a new roof, street, or basement to become a valid sniper nest.
const anchors=[[-58.61,11.904,309.91],[-55.02,11.904,297.38]];
const surveyed=p=>Array.isArray(p)&&p.length>=4&&p.slice(0,4).every(Number.isFinite)&&
  anchors.some(a=>a.every((v,i)=>Math.abs(v-p[i])<.01));
export function kabanBorn(raid,boss,spawn,rng=Math.random){
  const {map,bots,player}=raid||{};
  const key=map?.world?.mapKey??map?.base?.replace(/\/$/,'').split('/').pop();
  if(key!=='streets'||!Array.isArray(bots)||typeof spawn!=='function'||
     !Number.isFinite(player?.x)||!Number.isFinite(player?.z)||
     raid.ended||!raid.botRules||boss?.role!=='bossBoar'||!boss.alive||
     boss.zone!=='ZoneCarShowroom'||!bots.includes(boss)||delivered.has(raid))return 0;
  const data=map.spawns;
  if(!Array.isArray(data?.bosses))return 0;
  const rows=data.bosses.filter(b=>b?.role===role&&b.trigger==='BossBoarBorn'&&b.triggerName==='botEvent');
  if(rows?.length!==1)return 0;
  const row=rows[0],points=row.points?.[zone],cfg=raid.director?.cfg??data.director;
  const max=cfg?.botMax,min=cfg?.minDist;
  if(!row.zones?.includes(zone)||!Array.isArray(points)||!Number.isInteger(max)||max<=0||!Number.isFinite(min)||min<0||
      row.delay!==0||!Number.isFinite(row.chance)||row.chance<0||row.chance>1)return 0;
  delivered.add(raid);
  if(rng()>=row.chance)return 0;
  const alive=bots.filter(b=>b.alive);
  const amounts=row.escort===role?String(row.escortAmount).split(',').map(Number).filter(n=>Number.isInteger(n)&&n>=0):[];
  const count=Math.min(1+(amounts[randIndex(rng,amounts.length)]||0),max-alive.length);
  const pool=points.slice();
  let added=0;
  while(pool.length&&added<count){
    const p=pool.splice(randIndex(rng,pool.length),1)[0];
    if(!surveyed(p)||Math.hypot(p[0]-player.x,p[2]-player.z)<min)continue;
    const post=sniperPost(map,p);
    if(!post||Math.abs(post.y-p[1])>.3||
       alive.some(b=>Math.hypot(b.x-post.x,b.y-post.y,b.z-post.z)<1))continue;
    const b=spawn({...post,role,zone,group:boss.group});
    if(!b)continue;
    alive.push(b);added++;
  }
  return added;
}
