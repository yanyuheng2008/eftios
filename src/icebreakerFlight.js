// Visual-only local flight path. The map supplies an HH60 assembly in local
// space (two overlapping instances before Detail deduplication). The K32
// already has world-space placement and remains scenery.
import {Matrix4,Vector3} from '../lib/three.module.js';
const upright=new Matrix4().makeRotationX(Math.PI/2);
const hidden=new Matrix4().makeTranslation(0,-400,0);
const ease=t=>t<=0?0:t>=1?1:t*t*(3-2*t);
const template='Helicopter_Sikorsky_HH60_';
export class IcebreakerFlight{
  constructor(world,helicopter){
    this.world=world;this.h=helicopter;this.rows=[];this.phase='off';
    this.matrix=new Matrix4();this.spin=new Matrix4();this.root=new Matrix4();this.pos=new Vector3();
    if(!world?.setInstanceMatrix||!helicopter?.exit?.p)return;
    for(const e of world.meshes||[]){
      if(!e?.md?.name?.startsWith(template)||!e.mats||!e.md.bbox||!e.n)continue;
      const name=e.md.name.slice(template.length),bb=e.md.bbox;
      const center=new Vector3(...bb).add(new Vector3(...bb.slice(3))).multiplyScalar(.5);
      const half=new Vector3(...bb.slice(3)).sub(center);
      const rotor=/^top_(rotor|blades)/.test(name)?'main':/^back_(rotor|blades)/.test(name)?'tail':null;
      const group={e,name,center,half,rotor,agg:e.agg,instances:[]};
      for(let k=0;k<e.n;k++){
        const local=new Matrix4().fromArray(e.mats,k*16),a=local.elements;
        if(Math.hypot(a[12],a[13],a[14])>11)continue;
        group.instances.push({k,local,atom:e.atom?.[k],lit:e.lit?.[k],moved:e.moved?.[k],unbaked:e.unbaked?.[k]});
      }
      if(group.instances.length)this.rows.push(group);
    }
    // Leave future layouts untouched if a required source assembly is missing.
    if(!this.rows.some(r=>r.name.startsWith('cabin_'))||!this.rows.some(r=>r.rotor==='main')||
      !this.rows.some(r=>r.rotor==='tail')){this.rows.length=0;return;}
    for(const row of this.rows){
      row.e.agg=null;
      for(const inst of row.instances)this.place(row,inst.k,this.matrix.multiplyMatrices(hidden,inst.local));
    }
  }
  // setInstanceMatrix updates GPU transforms. Refresh the CPU culling box
  // as well so streaming, shadows and mobile frustum tests track the flight.
  place(row,k,mat){
    const {e,center,half}=row,p=this.pos.copy(center).applyMatrix4(mat);
    this.world.setInstanceMatrix(e.id,k,mat);
    e.cx[k]=p.x;e.cy[k]=p.y;e.cz[k]=p.z;
    const a=mat.elements;
    if(e.bounds)for(let i=0;i<3;i++)e.bounds[k*3+i]=Math.abs(a[i])*half.x+Math.abs(a[i+4])*half.y+Math.abs(a[i+8])*half.z;
  }
  update(elapsed,ride=0){
    if(!this.rows.length||!Number.isFinite(elapsed))return;
    const h=this.h,landing=h.landingDelay.seconds,ready=h.departureDelay.seconds;
    const away=1-ease((elapsed-landing+16)/16),down=1-ease((elapsed-landing)/(ready-landing||1));
    // A late step off the pad resets the gameplay countdown immediately.
    // Return the aircraft smoothly instead of snapping it to the deck.
    const dt=Math.max(0,elapsed-(this.previousTime??elapsed));
    this.previousTime=elapsed;
    const target=ease((ride-h.exit.seconds+3)/3);
    const lift=this.lift=Math.max(target,(this.lift||0)-dt*.72);
    if(elapsed<landing-16)return;
    this.phase=away>0?'approach':down>0?'descending':lift>target?'returning':lift>0?'leaving':'hover';
    const [x,y,z]=h.exit.p;
    const roll=.018*Math.sin(elapsed*.68)+.06*away;
    this.root.makeRotationY(.18+.09*away).multiply(this.spin.makeRotationZ(roll)).multiply(upright);
    this.root.setPosition(x+1.9+44*away+7*lift,y+1.6+16*away+3*down+8*lift+.06*Math.sin(elapsed*1.38),z-.8-88*away-13*lift);
    for(const row of this.rows){
      const {k,local}=row.instances[0];
      this.matrix.multiplyMatrices(this.root,local);
      if(row.rotor==='main')this.matrix.multiply(this.spin.makeRotationZ(elapsed*25.4));
      if(row.rotor==='tail')this.matrix.multiply(this.spin.makeRotationX(elapsed*119));
      this.place(row,k,this.matrix);
    }
  }
  dispose(){
    for(const row of this.rows){
      const e=row.e;
      for(const inst of row.instances){
        const k=inst.k;
        this.place(row,k,inst.local);
        for(const key of ['atom','lit','moved','unbaked'])if(e[key])e[key][k]=inst[key]??0;
      }
      e.agg=row.agg;
    }
    this.rows.length=0;
  }
}
