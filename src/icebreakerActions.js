// Source-backed repair / C4 / frozen-hatch action state machine. Rendering and inventory
// live in the adapter; no invented explosion damage or automatic quest grants.
import { ICEBREAKER_REPAIRS } from './icebreakerRepairData.js';
import { ICEBREAKER_QUEST_HOOKS } from './icebreakerQuestData.js';

// Keep the export of the older C4/torch mesh and animation tables intact.
export function withIcebreakerRepairs(data){
  const nodes=[...data.nodes], delays=[...data.delays], unlocks=[...data.unlocks], questConditions=[...data.questConditions];
  for(const r of ICEBREAKER_REPAIRS){
    const quest=ICEBREAKER_QUEST_HOOKS.handlers.find(q=>q.mono===r.questMono&&q.event===r.success);
    if(!quest)throw new Error('Missing Icebreaker repair handler '+r.questMono);
    nodes.push({...r,repair:true,quest,state:2,fire:[[4,r.tryEvent]],tip:'修理控制面板 · 需要一套工具'});
    for(const event of [r.failed,r.cancel])delays.push({event,seconds:r.reset,output:r.retry});
    unlocks.push({event:r.retry,target:[0,r.mono]});
    questConditions.push(quest);
  }
  return {...data,nodes,delays,unlocks,questConditions};
}

export class IcebreakerActions {
  constructor(data,host={}) { this.data=data;this.host=host;this.reset(); }
  reset(){this.time=0;this.seq=0;this.queue=[];this.log=[];this.plant=null;this.operation=null;this.done=new Set();this.nodes=new Map(this.data.nodes.map(n=>[n.mono,{...n,state:n.state}]));}
  event(name){const e={name,time:this.time};this.log.push(e);this.host.event?.(e);for(const d of this.data.delays)if(d.event===name)this.queue.push({at:this.time+d.seconds,seq:this.seq++,name:d.output});this.queue.sort((a,b)=>a.at-b.at||a.seq-b.seq);
    const c=this.data.c4,t=this.data.torch;
    if(name===c.explosionEvent)this.host.explosion?.(c.explosion);
    for(const u of this.data.unlocks)if(u.event===name){const n=this.nodes.get(u.target[1]);if(n){n.state=2;this.done.delete(n.mono);}else this.host.unlockDoor?.(u.targetId);}
    for(const g of this.data.objects)if(g.event===name)this.host.objects?.(g);
    // A condition notification is not a quest completion or a reward. The
    // host must validate the active source objective before accepting it.
    for(const q of this.data.questConditions)if(q.event===name)this.host.questCondition?.(q);
    if(name===t.finalInput)this.event(t.finalEvent);
  }
  usable(mono){const n=this.nodes.get(mono);return !!(n&&!this.done.has(mono)&&this.plant?.mono!==mono&&this.operation?.mono!==mono&&(n.state===2||n.state===1&&n.need)&&(!n.repair||this.host.repairEnabled?.(n)===true));}
  use(mono){
    const n=this.nodes.get(mono),c=this.data.c4,t=this.data.torch;
    if(!this.usable(mono)||this.host.canInteract?.(n)!==true)return {ok:false,reason:'not-interactable'};
    if(this.plant||this.operation)return {ok:false,reason:'already-operating'};
    if(n.repair&&this.host.hasItem?.(n.item)!==true){
      this.done.add(mono);this.event(n.tryEvent);this.event(n.failed);
      return {ok:false,reason:'missing-item',item:n.item};
    }
    if(n.need){
      if(this.host.hasItem?.(n.need)!==true)return {ok:false,reason:'missing-item',item:n.need};
      if(this.host.consumeKey?.(n.need)!==true)return {ok:false,reason:'item-consumption-failed'};
      n.state=2;this.done.add(mono);for(const [state,event] of n.fire)if(state===2)this.event(event);return {ok:true};
    }
    if(!(n.duration>=0)||!Number.isFinite(n.duration))throw new Error('Missing source Switch duration');
    n.state=8;this.operation={mono,at:this.time+n.duration};return {ok:true,operating:true};
  }
  finishOperation(){
    const {mono}=this.operation;this.operation=null;const n=this.nodes.get(mono),c=this.data.c4;
    n.state=4;this.done.add(mono);for(const [state,event] of n.fire)if(state===4)this.event(event);
    this.host.openSwitch?.(n);
    if(n.repair){
      if(!this.host.canInteract?.(n)||!this.host.repairEnabled?.(n)||!this.host.hasItem?.(n.item)){
        this.event(n.failed);this.host.plantEnded?.({ok:false,repair:true});return;
      }
      this.event(n.start);this.plant={mono,at:this.time+n.seconds,repair:true};this.host.plantStarted?.(this.plant);
      return;
    }
    if(mono===c.node){
      if(this.host.hasItem?.(c.item)!==true){this.event(c.requirementFailed);this.host.plantEnded?.({ok:false,reason:'missing-item',item:c.item});return;}
      this.event(c.plant.event);this.plant={mono,at:this.time+c.plant.seconds};this.host.plantStarted?.(this.plant);
    }
  }
  cancelPlant(reason='cancelled'){
    if(!this.plant)return false;
    const n=this.nodes.get(this.plant.mono);
    this.plant=null;this.event(n.repair?n.cancel:this.data.c4.plant.failed);
    this.host.plantEnded?.({ok:false,reason,...(n.repair?{repair:true}:{})});return true;
  }
  update(dt){
    if(!Number.isFinite(dt)||dt<0)throw new RangeError('Invalid Icebreaker action delta');
    const end=this.time+dt;
    if(this.plant&&this.host.canContinuePlant?.(this.nodes.get(this.plant.mono))!==true)this.cancelPlant('moved-or-left-interaction');
    while(true){
      const operationAt=this.operation?.at??Infinity,plantAt=this.plant?.at??Infinity,next=Math.min(operationAt,plantAt,this.queue[0]?.at??Infinity);
      if(next>end)break;this.time=next;
      if(operationAt<=next)this.finishOperation();
      else if(plantAt<=next){
        const p=this.plant;this.plant=null;const c=this.data.c4;
        if(p.repair){
          const n=this.nodes.get(p.mono);
          const ok=this.host.canContinuePlant?.(n)===true&&this.host.repairEnabled?.(n)===true&&
            this.host.hasItem?.(n.item)===true&&this.host.consumeItem?.(n.item)===true;
          this.event(ok?n.success:n.cancel);this.host.plantEnded?.({ok,repair:true});continue;
        }
        if(this.host.hasItem?.(c.item)!==true||this.host.consumeItem?.(c.item)!==true){this.event(c.plant.failed);this.host.plantEnded?.({ok:false,reason:'missing-item-at-completion'});continue;}
        this.done.add(p.mono);this.nodes.get(p.mono).state=4;this.event(c.plant.success);this.host.plantEnded?.({ok:true});
      }else this.event(this.queue.shift().name);
    }
    this.time=end;
  }
  stop(){this.plant=null;this.operation=null;this.queue.length=0;}
}
