// A gun owns its mounted items. Only loose roots occupy grid cells. Never store parent pointers.
import { ITEMS, makeItem } from './items.js';
import { restoreGear } from './gearMods.js';
export const MAG = 'mod_magazine';
// A chamber belongs to the receiver, not the removable feed or the mod/preset tree.
// item.loaded / capacity always describe the feed alone. Missing = never readied
// (including legacy saves); null = deliberately empty, even with a full magazine.
export const CHAMBER = 'patron_in_weapon';
export const hasChamber = item => ITEMS[item?.id]?.chamberSlot === CHAMBER;
export const chamberRound = item => hasChamber(item) ? item[CHAMBER] || null : null;
export const feed = item => ITEMS[item?.id]?.mounts?.[MAG] ? item.mods?.[MAG] : item;
export const nextRound = item => chamberRound(item) || feed(item)?.rounds?.at(-1);
export const capacity = item => ITEMS[feed(item)?.id]?.mag || 0;
export const ammoType = item => ITEMS[item?.id]?.ammo || ITEMS[feed(item)?.rounds?.[0]?.id]?.type;
const firstAmmo=new Map();   // 每造一把枪都要查, 记住第一次找到的 (物品库重载后那条定义换了, 就重找)
export const ammoFor = type => {const a=firstAmmo.get(type);if (a && ITEMS[a.key]===a) return a;const d=Object.values(ITEMS).find(d=>d.cat==='ammo' && d.type===type);if (d?.key) firstAmmo.set(type,d);return d;};

export function* mounted(item) {
  for (const child of Object.values(item.mods || {})) {yield child; yield* mounted(child);}
}
export function markRaid(item) {
  item.foundInRaid=true;
  for (const child of Object.values(item.mods || {})) markRaid(child);
  if (chamberRound(item)) item[CHAMBER].foundInRaid=true;
  for (const stack of item.rounds || []) stack.foundInRaid=true;
  return item;
}
export function* sockets(item, path=[]) {
  for (const [name,slot] of Object.entries(ITEMS[item.id]?.mounts || {})) {
    const child=item.mods?.[name], route=path.concat(name);
    yield {owner:item,name,slot,child,path:route};
    if (child) yield* sockets(child,route);
  }
}
export function incomplete(item) {
  for (const s of sockets(item)) if (s.slot.required && !s.child) return s;
  return null;
}
export const signature = item => item.id+Object.keys(item.mods || {}).sort().map(s=>'|'+s+'('+signature(item.mods[s])+')').join('');
export function standard(item, build=ITEMS[item.id]?.build) {
  if (!build) return !Object.keys(item.mods || {}).length;
  return Object.keys(build).length===Object.keys(item.mods || {}).length && Object.entries(build).every(([slot,[id,,tree]])=>{
    const child=item.mods?.[slot]; return child?.id===id && standard(child,tree);
  });
}
// 只记「哪个槽装了什么」的装配树: {槽: [物品 key, 子树]}。改枪预设存的就是它
export const treeOf = item => Object.fromEntries(Object.entries(item?.mods || {}).map(([slot,child])=>[slot,[child.id,treeOf(child)]]));
export const stockTree = build => Object.fromEntries(Object.entries(build || {}).map(([slot,[id,,tree]])=>[slot,[id,stockTree(tree)]]));
// 预设可以有意留空必需槽（拆枪 / 未完成的草稿），但已装的每一件都得合法。
// 一次检查最终形态，不让准备拆掉的旧件和新件产生假冲突。
export function buildIssue(gun, tree) {
  if (typeof gun!=='string' || !ITEMS[gun]?.build) return '不是可改装的武器';
  const have=[gun], active=new Set();
  function walk(owner, node) {
    if (!node || typeof node!=='object' || Array.isArray(node) || active.has(node) || active.size>=32) return '预设结构不完整';
    active.add(node);
    for (const [key,pair] of Object.entries(node)) {
      const socket=ITEMS[owner].mounts?.[key];
      if (!Array.isArray(pair) || pair.length!==2 || typeof pair[0]!=='string') return '预设零件格式错误';
      const [id,children]=pair, def=ITEMS[id];
      if (!def || !socket?.allow?.includes(id)) return '配件与槽位不匹配：'+(def?.short||id)+' / '+key;
      if (have.length>=512) return '预设零件过多';
      for (const old of have) if (def.conflicts?.includes(old) || ITEMS[old].conflicts?.includes(id))
        return '配件互斥：'+(def.short||id)+' / '+(ITEMS[old].short||old);
      have.push(id);
      const problem=walk(id,children);if (problem) return problem;
    }
    active.delete(node);
    return null;
  }
  return walk(gun,tree);
}
// 换掉某个槽 (path = 槽名路径) 后的样子, 不动原物品; part 为空 = 拆下。给「装上前对比属性」用
export function withPart(item, path, part) {
  const [slot,...rest]=path, mods={...item.mods};
  if (rest.length) mods[slot]=withPart(mods[slot],rest,part);
  else if (part) mods[slot]=part; else delete mods[slot];
  return {id:item.id,dur:item.dur,rounds:item.rounds,[CHAMBER]:item[CHAMBER],mods};
}
// 按装配树造一把真的物品 (带 uid、弹匣是空的)
export function fromTree(id, tree) {
  const item=makeItem(id);
  if (ITEMS[id].mounts) item.mods=Object.fromEntries(Object.entries(tree || {}).map(([slot,[key,sub]])=>[slot,fromTree(key,sub)]));
  return item;
}
function spawn(tree) {
  const mods={};
  for (const [slot,[key,,children]] of Object.entries(tree)) {
    const child=makeItem(key);
    if (Object.keys(children).length) child.mods=spawn(children);
    mods[slot]=child;
  }
  return mods;
}
// A stack is a real ammo item, including its source flag. Rounds are consumed last-in first-out.
export function appendRounds(item, stacks) {
  const target=feed(item);
  if (!target?.rounds) return;
  for (const stack of stacks) {
    const prev=target.rounds.at(-1);
    if (prev && prev.id===stack.id && !!prev.foundInRaid===!!stack.foundInRaid) prev.count+=stack.count;
    else target.rounds.push(stack);
  }
}
function validRound(item, round) {
  const d=ITEMS[round?.id];
  return d?.cat==='ammo' && d.type===ammoType(item) && Number.isSafeInteger(round.count) && round.count>0;
}
// Move one real cartridge, never synthesize a default caliber when cycling.
export function chamberFromFeed(item) {
  if (!hasChamber(item) || item[CHAMBER]) return false;
  const stacks=feed(item)?.rounds, top=stacks?.at(-1);
  if (!validRound(item,top)) return false;
  if (top.count===1 && top.uid!=null) item[CHAMBER]=stacks.pop();
  else {
    const single=makeItem(top.id,1);
    if (top.foundInRaid) single.foundInRaid=true;
    item[CHAMBER]=single;
    if (--top.count===0) stacks.pop();
  }
  return true;
}
function readLoaded() {
  return feed(this)?.rounds?.reduce((n,it)=>n+it.count,0) || 0;
}
function writeLoaded(value) {
  const f=feed(this);
  if (!f || !Number.isFinite(value)) return;
  let delta=Math.min(capacity(this),Math.max(0,Math.floor(value)))-this.loaded;
  if (delta>0) {
    const ammo=ammoFor(ammoType(this) || ITEMS[f.id].types?.[0]);
    if (!ammo) return;
    const stack=makeItem(ammo.key,delta);
    if (this.foundInRaid) stack.foundInRaid=true;
    appendRounds(this,[stack]);
  }
  while (delta<0 && f.rounds.length) {
    const top=f.rounds.at(-1),n=Math.min(top.count,-delta);
    top.count-=n; delta+=n;
    if (!top.count) f.rounds.pop();
  }
}
// Legacy guns only had a numeric loaded count. An explicitly empty tree stays empty on every reload.
export function restoreItem(item) {
  const d=ITEMS[item?.id];
  if (d?.gear || d?.gearPart) { restoreGear(item); for (const child of Object.values(item.mods || {})) restoreItem(child); }   // 旧存档的护甲没有单独的插板 (gearMods.js)
  if (d?.dur>0 && item.dur>d.dur) item.dur=d.dur;   // 耐久上限按离线端改小了 (tools/apply_offline_items.py) 的旧档物品
  // Before 46221's rshg2_std fix, a saved instance held only loaded: 0 or 1.
  // Preserve a real child and its uid. Explicit null = spent. Never refill from the preset on load.
  if (d?.id === '676bf44c5539167c3603e869' && hasChamber(item)) {
    const key='67446fdd752be02c220f27b3';
    let round=item[CHAMBER];
    if (round === undefined) {
      round=Array.isArray(item.rounds) ? item.rounds.find(r=>r?.id===key && r.count===1) : null;
      if (item.loaded===1 && !round && !Array.isArray(item.rounds)) {
        round=makeItem(key,1);
        if (item.foundInRaid) round.foundInRaid=true;
      }
    }
    item[CHAMBER]=round?.id===key && round.count===1 ? round : null;
    item.loaded=0;
    delete item.rounds;
    return item;
  }
  if (!d || (!d.build && !d.piece)) return item;
  const legacy=item.loaded || 0, numericOnly=!Array.isArray(item.rounds);
  // Pre-three-slot AA-12 saves serialized just the magazine. Only that
  // schema receives the two formerly fixed parts. Preserve magazine state
  // (including an empty well) and never refill a deliberately stripped gun.
  if(d.aa12Rig&&item.aa12Slots==null){
    if(item.mods&&Object.keys(item.mods).every(k=>k===MAG)){
      for(const slot of ['mod_stock','mod_barrel']){
        const part=makeItem(d.build[slot][0]);
        item.mods[slot]=item.foundInRaid?markRaid(part):part;
      }
    }
    item.aa12Slots=1;
  }
  if (d.build && !item.mods) {
    item.mods=spawn(d.build);
    if (item.foundInRaid) markRaid(item);
  } else for (const child of Object.values(item.mods || {})) restoreItem(child);
  if (d.mounts) item.mods ||= {};
  if (d.cat==='magazine' || d.build && !d.mounts[MAG]) item.rounds ||= [];
  if (d.cat==='magazine' || d.build) {
    if (item[CHAMBER]!=null && (!hasChamber(item) || !validRound(item,item[CHAMBER]) || item[CHAMBER].count!==1))
      item[CHAMBER]=null;
    Object.defineProperty(item,'loaded',{get:readLoaded,set:writeLoaded,enumerable:true,configurable:true});
    if (legacy && numericOnly && item[CHAMBER]===undefined && !item.loaded && feed(item)) item.loaded=legacy;
  }
  return item;
}
export function partValue(item) {
  const d=ITEMS[item.id];
  let total=d.basePrice ?? d.price;
  for (const part of mounted(item)) total+=ITEMS[part.id].price;
  return total;
}
