// pcchars.js - PC 离线端 (EFT) 人物外观: tools/export_pc_characters.py → assets/characters/pc.json + pc/*.skb
//  * 网格 / 材质 / 贴图并进 Characters.meta (同一套 79 骨骼, 不另建骨架; 少数绑定姿态差得多的件带自己的逆绑定矩阵 binds)
//  * Bot 外观照 SPT 3.9.8 bots/types: 上衣 / 裤子 / 头按 appearance 权重各自抽 (SPT BotGenerator 也是独立抽);
//    装备槽按 chances.equipment 掷、池子按 inventory.equipment 权重 (只留本作物品库有的), 生成顺序与互斥照 SPT
//    BotInventoryGenerator: 先眼镜 / 背包, 再面罩 → 头盔 → 耳机 → 护甲 → 胸挂; 模板 Blocks* 双向互斥, 穿了护甲就不抽防弹胸挂。
//  * 变体照 EFT 防穿模 (TorsoSkin / HeadSkin / VestSkin / BackpackSkin): 穿护甲 → 上衣 armor 版, 只穿胸挂 → vest 版;
//    胸挂叠护甲 → armor 版; 背包按 armor / vest / armorvest; 戴面罩 → 头 facecover 版。
//  * 玩家 PMC 默认外观 = SPT profiles.json Standard 版 (USEC tshirt_usec_cryeac / BEAR tshirt_bear_turtleneck …)。
import { MARKSMAN_LOOK } from './marksmanLook.js';
import { wornParts } from './gearModel.js';

export async function loadPC(lib) {
  const r = await fetch(`${lib.base}/pc.json`).catch(() => null); if (!r?.ok) return null;
  const pc = await r.json(), M = lib.meta;
  Object.assign(M.meshes, pc.meshes); Object.assign(M.materials, pc.materials); Object.assign(M.textures, pc.textures);
  // 物品 key → 穿戴网格 (同一 prefab 可能对应几件物品)
  const byItem = {}; for (const [name, m] of Object.entries(pc.meshes)) if (!m.variantOf) for (const k of m.items || (m.item ? [m.item] : [])) byItem[k] ??= name;
  return { bots: pc.bots || {}, player: pc.player || {}, byItem };
}

export function pickWeighted(list, rng = Math.random) {
  let s = 0; for (const e of list) s += e[e.length - 1]; if (!(s > 0)) return null;
  let r = rng() * s; for (const e of list) { r -= e[e.length - 1]; if (r <= 0) return e; } return list[list.length - 1];
}

// 装备生成顺序 (SPT 3.9.8 BotInventoryGenerator.generateAndAddEquipmentToBot: 其它槽 → FaceCover → Headwear → Earpiece → ArmorVest → TacticalVest)
const ORDER = ['eyewear', 'backpack', 'face', 'helmet', 'headset', 'armor', 'rig'];
const conflicts = (M, name, chosen) => {
  const m = M[name]; if (!m) return true;
  for (const c of chosen) { const o = M[c]; if (o.slot === m.slot || (m.blocks || []).includes(o.slot) || (o.blocks || []).includes(m.slot)) return true; }
  return false;
};

// kind: 'scav' | 'usec' | 'bear' | 'killa' → { parts: 网格名 (未套变体), gear: [[槽, 物品 key]] }; opts.equip=false 只要身体
export function pcLook(lib, kind, rng = Math.random, opts = {}) {
  const b = kind === 'marksman' ? MARKSMAN_LOOK : lib.pc?.bots?.[kind], M = lib.meta.meshes; if (!b) return null;
  const parts = [];
  for (const k of ['body', 'feet', 'head']) { const e = pickWeighted((b[k] || []).filter(x => M[x[0]]), rng); if (e) parts.push(e[0]); }
  if (!parts.length) return null;
  const gear = [], chosen = [];
  if (opts.equip !== false) for (const slot of ORDER) {
    const e = b.equip?.[slot]; if (!e || !(rng() * 100 < e.chance)) continue;
    let pool = e.items.filter(([m]) => M[m]);
    if (slot === 'rig' && chosen.some(c => M[c].slot === 'armor')) pool = pool.filter(([m]) => !(M[m].blocks || []).includes('armor'));   // 已有护甲: 去掉防弹胸挂 (SPT filterRigsToThoseWithoutProtection)
    for (let tries = 0; tries < 8 && pool.length; tries++) {
      const pick = pickWeighted(pool, rng); if (!pick) break;
      if (conflicts(M, pick[0], chosen)) { pool = pool.filter(x => x !== pick); continue; }
      chosen.push(pick[0]); gear.push([slot, pick[1]]); break;
    }
  }
  return { parts: [...parts, ...chosen], gear };
}

// 玩家: PMC 默认外观 (阵营) 或 Scav 随机外观, 再按装备栏物品挂上对应的穿戴网格 (没有网格的物品不画)
export function pcPlayerParts(lib, loadout, side, scavLook) {
  const pc = lib.pc; if (!pc) return null; const M = lib.meta.meshes;
  let parts;
  if (scavLook) parts = scavLook.filter(p => M[p] && M[p].kind !== 'equip');
  else { const d = pc.player?.[String(side || 'USEC').toLowerCase()] || pc.player?.usec; if (!d) return null; parts = ['body', 'feet', 'head'].map(k => d[k]).filter(p => M[p]); }
  if (!parts.length) return null;
  const chosen = [], extra = [];
  for (const slot of ['armor', 'rig', 'backpack', 'helmet', 'headset', 'face', 'eyewear']) {
    const it = loadout?.slots?.[slot]; const m = it && pc.byItem[it.id];
    if (m && !conflicts(M, m, chosen)) { chosen.push(m); if (slot === 'helmet') extra.push(...wornParts(lib, it)); }   // 头盔上的面罩、护颚这些 (gearModel.js)
  }
  return [...parts, ...chosen, ...extra];
}

// 按穿戴组合换 EFT 的防穿模变体; 已经是变体名的先还原成本体再判断
export function resolveVariants(lib, parts) {
  const M = lib.meta.meshes; if (!lib.pc || !parts?.some(p => M[p]?.pc)) return parts;
  const base = parts.map(p => M[p]?.variantOf || p), has = s => base.some(p => M[p]?.slot === s);
  const armor = has('armor'), rig = has('rig'), face = has('face') || base.some(p => M[p]?.coversFace);   // coversFace: 上衣网格自带头套 (Shturman), 头也换细一圈的 facecover 版, 不从头套里戳出来
  return base.map(p => {
    const m = M[p], v = m?.variants; if (!v) return p;
    let want = null;
    if (m.kind === 'body') want = armor ? 'armor' : rig ? 'vest' : null;
    else if (m.kind === 'head') want = face ? 'facecover' : null;
    else if (m.slot === 'rig') want = armor ? 'armor' : null;
    else if (m.slot === 'backpack') want = armor && rig ? 'armorvest' : armor ? 'armor' : rig ? 'vest' : null;
    return (want && v[want] && M[v[want]]) ? v[want] : p;
  });
}
