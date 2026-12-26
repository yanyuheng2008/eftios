// starterKit.js - 默认仓库的满改枪和物资: 新档直接带, 旧存档按批补发一次 (profile.gifts 记着哪批发过)。
// 装法在 starterGuns.js (tools/build_starter_guns.mjs 生成), 「武器预设」里也列同一份 (weaponBuilds.js); 物资表在 starterSupplies.js。
import { ITEMS, makeItem } from './items.js';
import { renew } from './gearMods.js';
import { containerGrid, gridTree } from './inventory.js';
import { DEFAULT_KNIFE } from './melee.js';
import { MAG, fromTree, appendRounds, capacity, feed, treeOf } from './itemTree.js';
import { STARTER_GUNS } from './starterGuns.js';
import { SUPPLIES, KNIVES, ENEMY_KNIVES } from './starterSupplies.js';

// 每批一个标记。以后再加东西就加新的一批, 不要往发过的批里塞 (旧档收不到)
const BATCHES=[{flag:'fullGuns1',batch:1},{flag:'fullGuns2',batch:2,supplies:true},{flag:'allKnives',batch:3,knives:true},{flag:'labsCards',batch:4,cards:true}];
// 进实验室每局用掉一张, 先给 10 张方便测 (用户 2026-12-22)
const LABS_CARD='5c94bbff86f7747ee735c08f', LABS_CARDS=10;
const fill=(item,ammo)=>{appendRounds(item,[makeItem(ammo,capacity(item))]);return item;};
const piles=(id,n)=>{const size=ITEMS[id].stack || 1, out=[];for (let left=n;left>0;left-=size) out.push(makeItem(id,Math.min(left,size)));return out;};
// 某把枪出厂那种弹匣, 压满 ammo, n 只
export const fullMags=(gun,ammo,n)=>{const id=ITEMS[gun].build?.[MAG]?.[0];return id && !ITEMS[id].internal ? Array.from({length:n},()=>fill(makeItem(id),ammo)) : [];};
// 开局自带的 AK-74N 和 PM 各配两只压满的备用弹匣 (2026-12-23: 可拆弹匣的枪不能再拿散弹直接换弹, magload.js)。新档、旧档都只发一次, 返回发了几只
const SPARES=[['ak74n','a545',2],['pm','a9x18',2]];
export function grantSpareMags(profile) {
  if (profile.gifts?.spareMags) return 0;const mags=SPARES.flatMap(r=>fullMags(...r));profile.stash.receiveScav(mags);
  profile.gifts={...profile.gifts,spareMags:Date.now()};return mags.length;
}
// Scav 开局: 散弹之外给 n 只压满的备用弹匣, 口袋放不下就先给一件胸挂。返回放进去几只
export function scavMags(loadout,gun,ammo,n=2) {
  let done=0;for (const mag of fullMags(gun,ammo,n)) {if (loadout.add(mag)) {done++;continue;}if (!loadout.slots.rig && loadout.equip(makeItem('rig_scav')) && loadout.add(mag)) done++;}
  return done;
}
// 一把满改枪 + 一只压满的备用弹匣 + 散弹。batch 不写 = 全部
export function starterItems(batch=null) {
  const out=[];
  for (const row of STARTER_GUNS) {
    if (batch && (row.batch || 1)!==batch) continue;
    const gun=fromTree(row.gun,row.tree);if (ITEMS[row.gun].dur) gun.dur=ITEMS[row.gun].dur;
    out.push(fill(gun,row.ammo),fill(makeItem(feed(gun).id),row.ammo),...piles(row.ammo,row.spare));
  }
  return out;
}
const area=it=>ITEMS[it.id].w*ITEMS[it.id].h, bigFirst=(a,b)=>area(b)-area(a);
const packed=(id,items)=>{const box=makeItem(id), grid=containerGrid(box);return [box,...items.sort(bigFirst).filter(it=>!grid.add(it))];};
const take=(g,item)=>{if (!g.remove(item)) g.items.splice(g.items.findIndex(e=>e.item===item),1);};   // 锁住的格子也要拿得出来
// 物资: 有 box 的装进箱子 / 背包再发, 大件先放。装不下的直接摆出来, 不丢。rounds = 枪另给的散弹, 收进弹药箱
export function supplyItems(rounds=[]) {
  return SUPPLIES.flatMap(set=>{
    const items=[...(set.gunRounds?rounds:[]),...set.items.flatMap(([id,n])=>piles(id,n))];
    for (const it of items) renew(it);
    return set.box ? packed(set.box,items) : items;
  });
}
export const knifeItems=()=>KNIVES.map(id=>makeItem(id)).sort(bigFirst);
// 错发过的敌人专用刀收回一次: 每种最多一把, 不管挪到了哪 (箱子、仓库、整理台、身上); 「战局中找到」的是自己捡的, 不收。返回收了几把
const RECALLED='enemyKnives';
function recallKnives(profile) {
  const {gifts,stash,loadout}=profile;if (!gifts?.allKnives || gifts[RECALLED]) return 0;
  const grids=[stash,stash.table].filter(Boolean).flatMap(g=>[...gridTree(g)]).concat(loadout?[...loadout.deepGrids()]:[]), took=[];
  for (const id of ENEMY_KNIVES) {
    const hit=it=>it?.id===id && !it.foundInRaid, g=grids.find(g=>g.items.some(e=>hit(e.item)));
    if (g) {take(g,g.items.find(e=>hit(e.item)).item);took.push(id);continue;}
    if (!hit(loadout?.slots.scabbard)) continue;
    // 正挂在刀鞘里: 换回原来自带的那把, 先找散放在仓库里的; 找不到就空着, main.js 的 equipKnife 会补一把
    const own=DEFAULT_KNIFE[String(profile.side || 'usec').toLowerCase()], spare=grids.filter(g=>g.items.some(e=>e.item.id===own)).sort((a,b)=>(a===stash?0:1)-(b===stash?0:1))[0], knife=spare?.items.find(e=>e.item.id===own).item;
    if (knife) take(spare,knife);loadout.slots.scabbard=knife || null;took.push(id);
  }
  profile.gifts={...gifts,[RECALLED]:took};return took.length;
}
// 一开始刀是装在箱子里发的 (先 THICC 物品箱, 后普通物品箱): 把刀取出来散放, 箱子空了就收走; 里面还有别的东西就留着。只做一次
const LOOSE='knivesLoose', OLD_BOXES=['5c0a840b86f7742ffa4f2482','59fb042886f7746c5005a7b2'];
function unpackKnives(profile) {
  const {gifts,stash}=profile;if (!gifts?.allKnives || gifts[LOOSE]) return null;
  profile.gifts={...gifts,[LOOSE]:Date.now()};
  const isKnife=e=>ITEMS[e.item.id].cat==='knife', hit=[...stash.walk()].find(({item})=>OLD_BOXES.includes(item.id) && (item.contents?.items.filter(isKnife).length || 0)>=10);   // 10 把以上才是当初发的那只, 免得动了自己买的箱子
  if (!hit) return null;
  const g=hit.item.contents, knives=g.items.filter(isKnife).map(e=>e.item).sort(bigFirst);for (const it of knives) take(g,it);
  if (!g.items.length) take(hit.grid,hit.item);
  return {unpacked:knives.length,...stash.receiveScav(knives)};
}
// 2026-12-22 用户定: 满改枪都用斜握把, 手撞弹鼓靠换弹匣解决。旧档里还是我们发的样子 (最早那套, 或中间换过 RK-1 / SE-5 的那套) 的枪换成现在的配法, 只做一次;
// 换下来的弹鼓 (连同压不进新弹匣的子弹) 和握把放回仓库; 自己改过一件的都不碰。[枪, 发过的配法: [前握把, 弹匣] …], 弹匣 null = 没变过
const SLANT='slantGrips', RK1='5c1cd46f2e22164bef5cfedb', GIVEN=[
  ['mp5',['5c791e872e2216001219c40a','5a351711c4a282000b1521a4'],[RK1,'5a351711c4a282000b1521a4']],
  ['rpk16',['655df24fdf80b12750626d0a','5bed625c0db834001c062946'],[RK1,'5bed625c0db834001c062946']],
  ['saiga12',['655dccfdbdcc6b5df71382b6','5cf8f3b0d7f00c00217872ef'],['5b057b4f5acfc4771e1bd3e9','5cf8f3b0d7f00c00217872ef']],
  ['5ac66d2e5acfc43b321d4b53',['5b057b4f5acfc4771e1bd3e9','5c6175362e221600133e3b94'],[RK1,'5c6175362e221600133e3b94']],
  ['6165ac306ef05c2ce828ef74',['588226dd24597767ad33f789',null]],
];
const FORE='mod_foregrip', sorted=t=>Object.entries(t).sort(([a],[b])=>a<b?-1:1).map(([k,[id,sub]])=>[k,id,sorted(sub)]);
const foreIn=tree=>{for (const [,sub] of Object.values(tree)) {if (sub[FORE]) return sub;const hit=foreIn(sub);if (hit) return hit;}return null;};
const holderOf=item=>{for (const child of Object.values(item.mods || {})) {if (child.mods?.[FORE]) return child;const hit=holderOf(child);if (hit) return hit;}return null;};
// 从旧弹匣顶上往新弹匣里压, 压满为止, 剩下的留在旧弹匣里: 子弹总数不变
function moveRounds(from,to) {
  const take=[];let room=ITEMS[to.id].mag;
  while (room>0 && from.rounds?.length) {const top=from.rounds.at(-1), n=Math.min(room,top.count);take.unshift({...top,count:n});top.count-=n;room-=n;if (!top.count) from.rounds.pop();}
  to.rounds=take;
}
export function slantGrips(profile) {
  const {gifts={},stash,loadout}=profile;if (gifts[SLANT]) return 0;profile.gifts={...gifts,[SLANT]:Date.now()};
  const back=[], guns=[...stash.walk(),...(loadout?.walk(true,true) || [])].map(e=>e.item).filter(it=>GIVEN.some(([k])=>k===it.id));let n=0;
  for (const [gun,...sets] of GIVEN) {
    const now=STARTER_GUNS.find(r=>r.gun===gun).tree, grip=foreIn(now)[FORE][0], mag=now[MAG][0];
    const keys=sets.map(([g,m])=>{const t=JSON.parse(JSON.stringify(now));foreIn(t)[FORE]=[g,{}];if (m) t[MAG]=[m,t[MAG][1]];return JSON.stringify(sorted(t));});
    for (const it of guns) {
      if (it.id!==gun || !keys.includes(JSON.stringify(sorted(treeOf(it))))) continue;n++;
      const h=holderOf(it), g=h.mods[FORE], m=it.mods[MAG];
      if (g.id!==grip) {back.push(g);h.mods[FORE]=makeItem(grip);}
      if (m.id!==mag) {const next=makeItem(mag);moveRounds(m,next);it.mods[MAG]=next;back.push(m);}
    }
  }
  if (back.length) stash.receiveScav(back);return n;
}
// 仓库放不下的放整理台 (会自己加行, 随存档保存), 一件都不丢。返回 null = 早就发过
export function grantStarterGuns(profile) {
  slantGrips(profile);
  const recalled=recallKnives(profile), opened=unpackKnives(profile), todo=BATCHES.filter(b=>!profile.gifts?.[b.flag]);if (!todo.length) return recalled || opened ? {recalled,...opened} : null;
  const loose=it=>ITEMS[it.id].cat==='ammo', items=todo.flatMap(b=>{const kit=starterItems(b.batch);if (b.knives) return knifeItems();if (b.cards) return piles(LABS_CARD,LABS_CARDS);return b.supplies ? [...kit.filter(it=>!loose(it)),...supplyItems(kit.filter(loose))] : kit;}), gun=it=>STARTER_GUNS.some(r=>r.gun===it.id);
  const {moved,pending}=profile.stash.receiveScav(items);
  profile.gifts={...profile.gifts,...Object.fromEntries(todo.map(b=>[b.flag,Date.now()])),...(todo.some(b=>b.knives) && {[RECALLED]:[],[LOOSE]:Date.now()})};   // 现在发的没有敌人的刀, 也不装箱
  return {guns:items.filter(gun).length,supplies:todo.some(b=>b.supplies),knives:todo.some(b=>b.knives),cards:todo.some(b=>b.cards),recalled,moved,pending};
}
export function giftText(g) {
  const got=[g.guns && g.guns+' 把满配件的枪',g.supplies && '一批物资',g.knives && KNIVES.length+' 把近战武器',g.cards && LABS_CARDS+' 张实验室访问钥匙卡',g.mags && g.mags+' 只压满的备用弹匣（AK-74N、PM）'].filter(Boolean).join('、');
  const over=g.pending ? '，'+g.pending+' 件放不下，在整理台里' : '';
  return (got ? '仓库里多了 '+got+over+'。' : '')+(g.recalled ? '收回了 '+g.recalled+' 把首领和敌人专用的刀。' : '')+(g.unpacked ? '刀箱里的 '+g.unpacked+' 把刀摆到仓库里了'+(got ? '' : over)+'。' : '');
}
