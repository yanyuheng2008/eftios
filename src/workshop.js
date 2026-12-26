// Inventory transactions for owned equipment. Socket references are rechecked at commit time.
import { ITEMS, makeItem } from './items.js';
import { transaction, gridTree, bySize } from './inventory.js';
import { MAG, CHAMBER, hasChamber, chamberFromFeed, mounted, sockets, capacity, feed, ammoType, appendRounds, buildIssue } from './itemTree.js';
import { raidBlock, conflictOf } from './gunstats.js';
import { isPlate, WORN_PLATE, clashParts } from './gearMods.js';

// 槽位对得上 (兼容表、弹匣口径、不自己装自己), 不看冲突
export function fitsSlot(root, socket, part) {
  if (!part || !socket?.slot.allow.includes(part.id) || root===part) return false;
  if (socket.name===MAG && part.loaded && ammoType(part)!==ITEMS[root.id].ammo) return false;
  const incoming=[part,...mounted(part)];
  if (incoming.includes(root) || incoming.includes(socket.owner)) return false;
  const replacing=new Set(socket.child ? [socket.child,...mounted(socket.child)] : []);
  for (const kept of [root,...mounted(root)]) if (!replacing.has(kept) && incoming.includes(kept)) return false;
  return true;
}
export const canFit = (root, socket, part) => fitsSlot(root,socket,part) && !conflictOf(root,socket,part);
export function loadRounds(item, grids, type=ammoType(item)) {
  const target=feed(item), need=capacity(item)-(item.loaded||0);
  if (!target || need<=0 || !type || (ammoType(item) && ammoType(item)!==type)) return 0;
  if (ITEMS[target.id]?.types && !ITEMS[target.id].types.includes(type)) return 0;
  const stacks=[]; let count=0;
  for (const g of grids) {
    count+=g.takeAmmo(type,need-count,stacks);
    if (count>=need) break;
  }
  if (target.rounds) appendRounds(item,stacks);
  else if (count) item.loaded=(item.loaded||0)+count;
  return count;
}
export class Workshop {
  constructor(loadout,stash=null,busy=()=>false,onAmmo=null) {
    this.onAmmo=onAmmo;
    this.loadout=loadout;this.stash=stash;this.busy=busy;
  }
  *rows() {
    if (this.stash) yield* this.stash.walk();
    if (this.loadout) yield* this.loadout.walk();
  }
  owned(item) {
    for (const row of this.rows()) if (row.item===item && !this.busy(item) && (row.grid ? row.grid.canMove(item) : row.slot)) return row;
    return null;
  }
  inputs() {
    const grids=[];
    if (this.stash) grids.push(...gridTree(this.stash),...gridTree(this.stash.table));
    if (this.loadout) grids.push(...this.loadout.deepGrids());
    return grids;
  }
  // 战局里 (没有仓库) 才有离线端的拆装限制: 必需槽、RaidModdable 为假的件
  get raid() { return !this.stash; }
  // 穿在身上的护甲不能换插板 (仓库和战局都是)
  blocked(socket, part=null) {
    if (socket && ITEMS[socket.owner?.id]?.gear && isPlate(socket.name) && this.worn(socket.owner)) return WORN_PLATE;
    return this.raid && !this.reloading ? raidBlock(socket,part) : null;
  }
  worn(item) { return !!this.loadout && Object.values(this.loadout.slots).includes(item); }
  // 冲突的两件: 同一件东西里的, 加上戴着的头盔的附件和身上别的装备 (耳机、面罩)
  clashOf(root,socket,part) {
    const hit=conflictOf(root,socket,part); if (hit || !ITEMS[root.id].gear || !this.worn(root)) return hit;
    for (const other of Object.values(this.loadout.slots)) if (other && other!==root) {const c=clashParts(part,other);if (c) return [c[1],c[0]];}
    return null;
  }
  // 拖一件插板 / 附件到护甲、头盔上: 先找空槽, 没有就换下第一个装得上的 {socket, why}; 不是装得上的东西返回 null
  gearFit(root,part,want=null) {
    if (!ITEMS[root?.id]?.gear || !ITEMS[part?.id]) return null;
    const list=Array.from(sockets(root)).filter(s=>fitsSlot(root,s,part)); if (!list.length) return null;
    const socket=want ? list.find(s=>s.owner===want.owner && s.name===want.name) : list.find(s=>!s.child) || list[0]; if (!socket) return null; const hit=this.clashOf(root,socket,part);
    return {socket,why:this.blocked(socket,part) || (hit ? '无法同时安装 '+(ITEMS[hit[0].id].short||'')+' 和 '+(ITEMS[hit[1].id].short||'') : '')};
  }
  // Return to the candidate's vacated grid first. No invisible overflow onto the sorting table.
  outputs(grid) {
    return [...new Set([grid,...(this.stash?[this.stash]:this.loadout.grids())].filter(Boolean))];
  }
  candidates(root, socket) {
    return Array.from(this.rows()).filter(({item,grid})=>grid?.canMove(item) && !this.busy(item) && canFit(root,socket,item));
  }
  // 装 / 拆会改变这件东西占几格。照离线端 (0x40b1a10): 先换成新样子, 坐标和朝向不变, 原地放不下就整个不做 (tight = 是因为这个)。
  // touched = 配件表会变的物品; pull 拿走要装的件, edit 改配件表, put 放好拆下来的件; dry = 只试成不成, 全部退回原样
  rework(row,grids,touched,{pull=()=>true,edit,put=()=>true},dry=false) {
    const before=[...new Set(touched)].map(it=>[it,it.mods]);
    for (const [it,mods] of before) if (mods) it.mods={...mods};
    this.tight=false;
    const ok=transaction([...grids,row.grid].filter(Boolean),()=>{
      if (!pull()) return false;
      edit();
      if (row.grid && !row.grid.stays(row.item)) {this.tight=true;return false;}
      return put();
    },dry);
    if (!ok || dry) for (const [it,mods] of before) if (mods) it.mods=mods; else delete it.mods;
    return ok;
  }
  // 槽位能装的全部随身 / 仓库物品, 连同现在装不上的原因 (冲突件、战局限制)
  options(root, socket) {
    return Array.from(this.rows()).filter(({item,grid})=>grid?.canMove(item) && !this.busy(item) && fitsSlot(root,socket,item)).map(row=>{
      const clash=this.clashOf(root,socket,row.item);
      return {...row,clash,block:this.blocked(socket,row.item)};
    });
  }
  // spill(拆下来的件): 哪儿都放不下时问一声, 返回真 = 调用的人自己接着 (战局里换弹匣: 丢到脚下)。这是最后一步, 问过就一定换成
  change(root,socket,part=null,spill=null) {
    const row=this.owned(root);
    if (!row || !socket) return false;
    const live=Array.from(sockets(root)).find(s=>s.owner===socket.owner && s.name===socket.name);
    if (!live || live.child!==socket.child) return false;
    if (this.blocked(live,part)) return false;
    const src=part && this.owned(part)?.grid;
    if (part ? !src || !fitsSlot(root,live,part) || this.clashOf(root,live,part) : !live.child) return false;
    const grids=this.outputs(src || row.grid);
    return this.rework(row,grids,[live.owner],{
      pull:()=>!part || src.remove(part),
      edit() { if (part) live.owner.mods[live.name]=part; else delete live.owner.mods[live.name]; },
      put:()=>!live.child || grids.some(g=>g.add(live.child)) || !!spill?.(live.child)
    });
  }
  strip(root) {
    const row=this.owned(root), parts=Array.from(mounted(root)).sort(bySize);
    if (!row || !parts.length || this.raid) return false;
    const grids=this.outputs(row.grid);
    return this.rework(row,grids,[root,...parts],{
      edit() { for (const it of [root,...parts]) if (it.mods) it.mods={}; },
      put:()=>parts.sort(bySize).every(it=>grids.some(g=>g.add(it)))
    });
  }
  // Fill empty factory slots only, preserving user choices. Plan first, so an absent part
  // or a failed grid removal leaves both the gun and all candidate items unchanged.
  rebuild(root) {
    const spec=ITEMS[root.id].build;
    const home=this.owned(root);
    if (!spec || !home || this.raid) return false;
    const rows=Array.from(this.rows()).filter(r=>r.grid?.canMove(r.item) && !this.busy(r.item));
    const moves=[];
    function plan(owner,tree) {
      for (const [name,[id,,children]] of Object.entries(tree)) {
        let child=owner.mods?.[name];
        if (!child) {
          const socket={name,owner,slot:ITEMS[owner.id].mounts[name]};
          const idx=rows.findIndex(r=>r.item.id===id && canFit(root,socket,r.item));
          if (idx<0) return false;
          const [row]=rows.splice(idx,1);
          child=row.item; moves.push({...row,owner,name});
        }
        if (child.id===id && !plan(child,children)) return false;
      }
      return true;
    }
    if (!plan(root,spec) || !moves.length) return false;
    return this.rework(home,moves.map(r=>r.grid),moves.map(m=>m.owner),{
      pull:()=>moves.every(({grid,item})=>grid.remove(item)),
      edit() { for (const {owner,name,item} of moves) owner.mods[name]=item; }
    });
  }
  // 按预设装配 (离线端 EditBuildScreen 的「装配」): 枪上已有的件优先, 其余从仓库和随身拿, 多出来的件放回仓库。
  // 只从本枪、能移动的散件和本次确定取走的整件里配料。不拆另一把枪。
  planBuild(root, tree) {
    const own=new Map(), used=new Set(), pulls=new Map(), invalid=buildIssue(root?.id,tree);
    if (invalid) return {tree:[],missing:[],pulls,used,own,invalid};
    const scan=(item,path)=>{
      for (const [slot,child] of Object.entries(item.mods||{})) {
        const at=path+'/'+slot;own.set(child,at);scan(child,at);
      }
    };
    scan(root,'');
    const list=[],wanted=new Set(),loose=new Map(),extra=[];
    const plan=(t,path)=>Object.entries(t).map(([slot,[id,sub]])=>{
      const node={slot,part:null},at=path+'/'+slot;
      wanted.add(id);list.push({id,node,at,sub});
      node.children=plan(sub,at);
      return node;
    });
    const result=plan(tree,'');
    const fits=({node,id},it)=>it.id===id && !used.has(it) &&
      (node.slot!==MAG || !it.loaded || ammoType(it)===ITEMS[root.id].ammo);
    function take(request,part) {request.node.part=part;used.add(part);}
    // 先留住原槽的实物。相同 ID 的多个槽也不会抢走另一个槽上的带弹弹匣或附件。
    const parts=[...own.keys()];
    for (const req of list) {
      const it=parts.find(p=>own.get(p)===req.at && fits(req,p));
      if (it) take(req,it);
    }
    for (const req of list) if (!req.node.part) {
      const it=parts.find(p=>fits(req,p));if (it) take(req,it);
    }
    if (used.size===list.length) return {tree:result,missing:[],pulls,used,own};
    for (const {item,grid} of this.rows()) {
      if (item===root || !wanted.has(item.id) || !ITEMS[item.id]?.piece || own.has(item) ||
          !grid?.canMove(item) || this.busy(item)) continue;
      const children=[...mounted(item)];
      if (children.some(it=>this.busy(it))) continue;
      if (!loose.has(item.id)) loose.set(item.id,[]);
      loose.get(item.id).push({item,grid,children});
    }
    // 先拿带有目标子件的组合；相同弹匣仍优先有弹的。子件保留 uid，不复制成新物品。
    function match(it,sub) {
      let count=0;
      for (const [slot,[id,kids]] of Object.entries(sub)) {
        const child=it.mods?.[slot];
        if (child?.id===id) count+=1+match(child,kids);
      }
      return count;
    }
    for (const req of list) if (!req.node.part) {
      const it=extra.find(p=>fits(req,p));
      if (it) {take(req,it);continue;}
      let best,score=-1;
      for (const row of loose.get(req.id)||[]) if (fits(req,row.item)) {
        const rank=req.node.slot===MAG ? row.item.loaded||0 : match(row.item,req.sub);
        if (rank>score || rank===score && row.children.length<best.children.length) {score=rank;best=row;}
      }
      if (best) {
        take(req,best.item);pulls.set(best.item,best.grid);
        extra.push(...best.children);
      }
    }
    // 较早的空槽也可以用后面某个组件拆出的散件。
    const missing=[];
    for (const req of list) if (!req.node.part) {
      const it=extra.find(p=>fits(req,p));
      if (it) take(req,it);else missing.push(req.id);
    }
    return {tree:result,missing,pulls,used,own};
  }
  // Stash.walk 给仓库和整理台中嵌套的物品标出 root。随身背包虽有 grid，却不属于仓库。
  isBuildGun(item) {
    if (!this.stash || !ITEMS[item?.id]?.build || this.worn(item)) return false;
    const row=this.owned(item);
    return !!row?.root && (row.root===this.stash || row.root===this.stash.table);
  }
  // 预设可保存和预览未完成的草稿。仅在提交装配时检查每层必需槽，保留底层拆空事务。
  assembleBuild(root,tree) {
    if (!this.isBuildGun(root) || buildIssue(root.id,tree)) return false;
    function complete(id,parts) {
      for (const [name,slot] of Object.entries(ITEMS[id].mounts||{})) {
        if (slot.required && !Object.hasOwn(parts,name)) return false;
      }
      return Object.values(parts).every(([child,sub])=>complete(child,sub));
    }
    return complete(root.id,tree) && this.applyBuild(root,tree);
  }
  applyBuild(root, tree) {
    const row=this.owned(root);
    if (!row || this.raid) return false;
    const plan=this.planBuild(root,tree);
    if (plan.invalid || plan.missing.length) return false;
    // 从仓库拿的件自己身上可能还挂着子件: 没用到的也要拆下来放回去
    const spare=[...plan.own.keys()], sources=[...new Set(plan.pulls.values())];
    for (const it of plan.pulls.keys()) spare.push(...mounted(it));
    const left=[...new Set(spare)].filter(it=>!plan.used.has(it)).sort(bySize), grids=[...new Set([...sources,...this.outputs(row.grid)])];
    const attach=(owner,nodes)=>{if (owner.mods || nodes.length) owner.mods={};for (const n of nodes) {owner.mods[n.slot]=n.part;attach(n.part,n.children);}};
    return this.rework(row,grids,[root,...spare,...plan.used],{
      pull:()=>[...plan.pulls].every(([it,grid])=>grid.remove(it)),
      edit() { for (const it of left) if (it.mods) it.mods={}; attach(root,plan.tree); },
      put:()=>left.sort(bySize).every(it=>grids.some(g=>g.add(it)))
    });
  }
  fill(root,type) {
    if (!this.owned(root)) return 0;
    const choices=ITEMS[root.id].types || [];
    const n=loadRounds(root,this.inputs(),type || ammoType(root) || choices.find(t=>this.inputs().some(g=>g.items.some(e=>g.canMove(e.item) && ITEMS[e.item.id].type===t))));
    if(n)this.onAmmo?.('loaded',n);
    return n;
  }
  *looseRounds(ids) {
    for (const g of this.inputs()) for (const {item,pinLock} of g.items) {
      if (!ids.includes(item.id) || ITEMS[item.id]?.cat!=='ammo' || !(item.count>0) || pinLock==='lock' || !g.canMove(item) || g.hidden(item) || this.busy(item)) continue;
      yield {item,grid:g};
    }
  }
  // Stash only: in a raid the weapon action (R) owns the chamber and its timing.
  charge(root, ammoId=null) {
    if (!this.stash || !hasChamber(root) || root[CHAMBER] || !this.owned(root)) return false;
    if (!ammoId) return chamberFromFeed(root);
    if (ITEMS[ammoId]?.cat!=='ammo' || ITEMS[ammoId].type!==ammoType(root)) return false;
    const round=takeOne(this.looseRounds([ammoId]));
    if (!round) return false;
    root[CHAMBER]=round;
    return true;
  }
  // The launcher owns its round. Never load a preview, a detached part or the rifle feed.
  changeTubeRound(root,part,ammoId=null) {
    const tube=ITEMS[part?.id]?.tube, row=this.stash && this.owned(root);
    if (!tube || !row || this.busy(part) || !Array.from(sockets(root)).some(s=>s.name==='mod_launcher' && s.child===part && s.slot.allow.includes(part.id) && tube.hosts.includes(s.owner.id))) return false;
    if (ammoId) {
      if (part.rounds?.length || !tube.ammo.includes(ammoId)) return false;
      const round=takeOne(this.looseRounds([ammoId]));
      if (!round) return false;
      part.rounds=[round];
    } else {
      const round=part.rounds?.[0], grids=this.outputs(row.grid);
      if (part.rounds?.length!==1 || round?.count!==1 || !tube.ammo.includes(round.id) || ITEMS[round.id]?.cat!=='ammo') return false;
      if (!transaction(grids,()=>grids.some(g=>g.add(round)))) return false;
      part.rounds=[];
    }
    this.onAmmo?.(ammoId?'loaded':'unloaded',1);
    return true;
  }
  unchamber(root) {
    if (!this.stash || !hasChamber(root) || !root[CHAMBER]) return false;
    const row=this.owned(root);
    if (!row) return false;
    const grids=this.outputs(row.grid);
    if (!transaction(grids,()=>grids.some(g=>g.add(root[CHAMBER])))) return false;
    root[CHAMBER]=null;
    return true;
  }
  unload(root) {
    const row=this.owned(root), target=feed(root), n=root.loaded;
    if (!row || !target?.rounds?.length) return 0;
    const grids=this.outputs(row.grid);
    const ok=transaction(grids,()=>target.rounds.every(stack=>{
      const it=makeItem(stack.id,stack.count);
      if (stack.foundInRaid) it.foundInRaid=true;
      return grids.some(g=>g.add(it));
    }));
    if (!ok) return 0;
    target.rounds=[];this.onAmmo?.('unloaded',n);return n;
  }
}

function takeOne(rounds) {
  for (const {item,grid} of rounds) {
    if (item.count===1) return grid.remove(item) ? item : null;
    const round=makeItem(item.id,1);
    if (item.foundInRaid) round.foundInRaid=true;
    item.count--;
    return round;
  }
  return null;
}
